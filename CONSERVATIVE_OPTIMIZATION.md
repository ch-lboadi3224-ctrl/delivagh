# Conservative Token Optimization

## ✅ What Was Implemented

Added rule-based shortcuts for 3 unambiguous cases to reduce AI calls from 8 → 5 per order.

## 🎯 Shortcuts Implemented

### 1. Checkout Keywords
**Triggers:** "checkout", "done", "that's all", "finish", "complete", "ready"

**What it does:**
- Checks if cart is empty → Ask to see menu
- If cart has items → Show order summary with Pickup/Delivery buttons
- **Bypasses AI completely**

**Example:**
```
Customer: checkout
Bot: Order summary:
1x Water - GHS 1.00
Total: GHS 1.00

Pickup or Delivery?
[Pickup] [Delivery]
```

### 2. Delivery/Pickup Choice
**Triggers:** "delivery", "pickup", "1", "2" (when last bot asked "Pickup or Delivery?")

**What it does:**
- If "delivery" or "1" → Ask for delivery address, set phase
- If "pickup" or "2" → Ask for payment method with buttons
- **Bypasses AI completely**

**Example:**
```
Customer: delivery
Bot: What's your delivery address?
```

### 3. Payment Method Choice
**Triggers:** "momo", "cash", "1", "2" (when last bot asked about payment)

**What it does:**
- If "momo" or "1" → Ask for MoMo number with "Same/Different" buttons
- If "cash" or "2" → Ask for special requests
- **Bypasses AI completely**

**Example:**
```
Customer: momo
Bot: MoMo it is! 📱 What's your MoMo number or would you like to use the same number on your WhatsApp?
[Same number] [Different number]
```

## 📊 Impact

### Token Reduction
- **Before:** 8 AI calls × 2,500 tokens = 20,000 tokens/order
- **After:** 5 AI calls × 2,500 tokens = 12,500 tokens/order
- **Savings:** 37.5% reduction

### Capacity Improvement

| Provider | Before | After | Improvement |
|----------|--------|-------|-------------|
| **Groq** | 5 orders/day | 8 orders/day | +60% |
| **Cerebras** | ~3 orders/day | ~5 orders/day | +67% |
| **Combined** | ~8 orders/day | ~13 orders/day | +63% |

**Realistic estimate:** 10-11 orders/day (accounting for Cerebras limits)

## 🔍 What Still Uses AI

These cases are kept with AI because they're ambiguous or complex:

1. **Greetings** ("Yes", "Hi", "Hello") - Could be greeting, confirmation, or answer
2. **Item selection** ("water", "jollof") - Needs fuzzy matching, typo handling
3. **Quantity** ("1", "2", "3") - Ambiguous - could be quantity, payment, or delivery choice
4. **Address** ("Osborn", "Room 12") - Complex, already optimized with phase hint
5. **"Same"** - Ambiguous - could be MoMo number, contact phone, or something else

## 🛡️ Safety Features

### Context Checking
Each shortcut checks the last bot message to ensure it's the right context:
- Checkout: No context needed (always safe)
- Delivery/Pickup: Only if last bot asked "Pickup or Delivery?"
- Payment: Only if last bot asked about payment method

### Fallback to AI
If any shortcut fails or conditions aren't met, the message goes to AI as normal.

### Button Fallback
If button sending fails, the bot sends the message as plain text instead.

## 🧪 Testing

### Test Checkout Shortcut
```
1. Add item to cart
2. Type: "checkout"
3. Should see order summary immediately (no AI delay)
4. Check logs for: [shortcut] Checkout keyword detected, bypassing AI
```

### Test Delivery/Pickup Shortcut
```
1. At "Pickup or Delivery?" prompt
2. Type: "delivery"
3. Should see "What's your delivery address?" immediately
4. Check logs for: [shortcut] Delivery/Pickup choice detected, bypassing AI
```

### Test Payment Shortcut
```
1. At payment method prompt
2. Type: "momo"
3. Should see MoMo number question immediately
4. Check logs for: [shortcut] Payment method choice detected, bypassing AI
```

## 📈 Expected Results

### Before Optimization
```
Customer: checkout
[AI call - 2,500 tokens]
Bot: Order summary...

Customer: delivery
[AI call - 2,500 tokens]
Bot: What's your delivery address?

Customer: momo
[AI call - 2,500 tokens]
Bot: What's your MoMo number?

Total: 7,500 tokens wasted on simple keywords
```

### After Optimization
```
Customer: checkout
[Rule-based - 0 tokens]
Bot: Order summary...

Customer: delivery
[Rule-based - 0 tokens]
Bot: What's your delivery address?

Customer: momo
[Rule-based - 0 tokens]
Bot: What's your MoMo number?

Total: 0 tokens - all handled by rules
```

## 🚀 Deployment

1. **Code is ready** - Already committed
2. **Railway auto-deploys** - Wait ~2 minutes
3. **Test with real order** - Place an order and check logs
4. **Monitor capacity** - Track how many orders you can handle per day

## 📊 Monitoring

### Check Logs for Shortcuts
Look for these messages in Railway logs:
```
[shortcut] Checkout keyword detected, bypassing AI
[shortcut] Delivery/Pickup choice detected, bypassing AI
[shortcut] Payment method choice detected, bypassing AI
```

### Track AI Calls
Count `[ai] Calling` messages per order:
- Should see 5 AI calls per order (down from 8)
- Shortcuts should handle 3 messages without AI

### Monitor Capacity
- Track total orders per day
- Should reach 10-11 orders before both providers fail
- Up from 6-7 orders previously

## 🔜 Next Steps

If you still hit limits after this optimization:

**Option 1: Aggressive Optimization** (Free)
- Add shortcuts for quantity and "same"
- Reduces to 3 AI calls per order
- Capacity: 16-18 orders/day
- Risk: Medium (need careful context checking)

**Option 2: Upgrade Groq** ($10/month)
- Keep current optimization (5 AI calls)
- Unlimited capacity (within reason)
- Risk: None

**Option 3: Both** (Best)
- Aggressive optimization + Groq upgrade
- Cost: ~$4/month (with 3 AI calls per order)
- Capacity: Hundreds of orders/day

---

**Status:** ✅ Implemented
**Priority:** High
**Risk:** Low (safe, unambiguous shortcuts)
**Expected Result:** 10-11 orders/day (up from 6-7)
