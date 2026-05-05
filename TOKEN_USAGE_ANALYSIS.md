# Token Usage Analysis - Single Conversation

## 🔍 Problem Discovered

**ONE conversation exhausted BOTH Groq AND Cerebras!**

From the logs (2026-05-05 11:29-11:33), a single order flow made:
- **10+ AI calls** in 4 minutes
- Exhausted Groq's 100K daily tokens
- Exhausted Cerebras queue
- Result: "Both Groq and Cerebras failed"

## 📊 AI Calls Breakdown (Single Order)

| Step | Message | AI Called? | Should Need AI? |
|------|---------|------------|-----------------|
| 1 | "Hi" | ❌ No (business selection) | ❌ No |
| 2 | "Yes" (greeting) | ✅ Yes | ⚠️ Maybe (could be rule-based) |
| 3 | Menu request | ❌ No (interactive list) | ❌ No |
| 4 | "water" (item selection) | ✅ Yes (Cerebras) | ✅ Yes (NLU needed) |
| 5 | "1" (quantity) | ✅ Yes (Cerebras fallback) | ❌ No (simple number) |
| 6 | "Checkout" | ✅ Yes (Cerebras fallback) | ⚠️ Maybe (keyword match) |
| 7 | "delivery" | ✅ Yes (Cerebras fallback) | ❌ No (keyword match) |
| 8 | "Osborn" (address) | ✅ Yes (Cerebras) | ❌ No (phase-based) |
| 9 | "momo" (payment) | ✅ Yes (Cerebras fallback) | ❌ No (keyword match) |
| 10 | "same" (MoMo number) | ✅ Yes (Cerebras fallback) | ❌ No (keyword match) |
| 11 | "0593709856" (MoMo #) | ❌ No (MoMo flow) | ❌ No |
| 12 | "952014" (OTP) | ✅ Yes (BOTH FAILED) | ❌ No (should ignore) |

**Result:** 8 AI calls when only 2-3 were actually needed!

## 💰 Token Cost Per Call

Assuming ~2,500 tokens per AI call:
- 8 AI calls × 2,500 tokens = **20,000 tokens per order**
- Groq limit: 100,000 tokens/day
- **Capacity: Only 5 orders per day!** 😱

## 🎯 Root Causes

### 1. No Rule-Based Shortcuts
Every message goes to AI, even simple ones like:
- "1", "2" (numbers)
- "delivery", "pickup" (keywords)
- "momo", "cash" (keywords)
- "same" (keyword)
- "checkout", "done" (keywords)

### 2. Phase Detection Not Working
The code HAS phase hints (`delivery_address`, `payment_method`, etc.) but still calls AI for every message in those phases.

### 3. OTP Messages Calling AI
After order is placed, OTP entry ("952014") shouldn't even reach the bot - it's for Paystack, not the bot!

## ✅ Solutions

### Immediate Fix (Reduce by 50%)

Add rule-based shortcuts BEFORE AI call for:

```javascript
// Quantity responses
if (/How many/i.test(lastBotMsg) && /^\d+$/.test(message)) {
    // Handle quantity without AI
}

// Delivery/Pickup
if (/pickup or delivery/i.test(lastBotMsg) && /^(delivery|pickup|1|2)$/i.test(message)) {
    // Handle without AI
}

// Payment method
if (/momo or cash/i.test(lastBotMsg) && /^(momo|cash|1|2)$/i.test(message)) {
    // Handle without AI
}

// "Same" responses
if (/same number/i.test(lastBotMsg) && /^same$/i.test(message)) {
    // Handle without AI
}
```

**Expected reduction:** 8 AI calls → 4 AI calls (50% reduction)

### Medium-Term Fix (Reduce by 70%)

Implement proper state machine:
- Track conversation state explicitly
- Only call AI for:
  - Natural language understanding (item requests, questions)
  - Complex queries
  - Ambiguous input
- Use rules for everything else

**Expected reduction:** 8 AI calls → 2-3 AI calls (70% reduction)

### Long-Term Fix (Reduce by 80%)

- Cache common responses
- Use smaller, faster models for simple tasks
- Implement intent classification before AI
- Add conversation templates

**Expected reduction:** 8 AI calls → 1-2 AI calls (80% reduction)

## 📈 Impact of Fixes

### Current State
- **Tokens per order:** 20,000
- **Orders per day (Groq free):** 5
- **Orders per day (both providers):** Maybe 10 before both fail

### After Immediate Fix (50% reduction)
- **Tokens per order:** 10,000
- **Orders per day (Groq free):** 10
- **Orders per day (both providers):** 20+

### After Medium-Term Fix (70% reduction)
- **Tokens per order:** 6,000
- **Orders per day (Groq free):** 16
- **Orders per day (both providers):** 30+

### After Long-Term Fix (80% reduction)
- **Tokens per order:** 4,000
- **Orders per day (Groq free):** 25
- **Orders per day (both providers):** 50+

## 🚨 Why This Matters

**Current situation:**
- 1 order = 20,000 tokens
- 5 orders = 100,000 tokens (Groq limit)
- **Bot becomes unusable after 5 orders per day!**

**This is NOT sustainable for a production food ordering bot.**

## 🎯 Recommended Action

**Priority 1 (NOW):** Implement rule-based shortcuts
- Takes: 1-2 hours
- Impact: 50% reduction
- Gets you to 10 orders/day

**Priority 2 (THIS WEEK):** Implement state machine
- Takes: 4-6 hours
- Impact: 70% reduction
- Gets you to 16+ orders/day

**Priority 3 (OPTIONAL):** Upgrade Groq to paid
- Cost: $0.27 per 1M tokens
- At 20K tokens/order: $0.004 per order
- 100 orders/day = $0.40/day = **$12/month**
- Still need to optimize, but removes immediate pressure

## 📝 Files to Modify

1. `controllers/whatsappController.js` - Add rule-based shortcuts before AI call
2. `services/ai.js` - Already has phase hints, but need to use them better
3. Consider: New file `services/conversationState.js` for state machine

---

**Bottom Line:** The bot is calling AI 8 times per order when it should only call it 2-3 times. This is why one conversation exhausted both providers.
