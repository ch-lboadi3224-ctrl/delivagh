# Second Groq Account Setup

## ✅ What Was Implemented

Added a second Groq account as the third fallback to increase capacity from 33 to 57 orders/weekend.

## 🔑 Your Second API Key

```
gsk_b30Qdfk6dWkMRHIBA4JlWGdyb3FYo5Mbb5Mlk23klm602BcBswU
```

**IMPORTANT:** Keep this key secure! Don't share it publicly.

---

## 🚀 Setup Steps

### Step 1: Add API Key to Railway

1. Go to: **https://railway.app**
2. Open your **delivagh** project
3. Click on the **delivagh** service
4. Go to **Variables** tab
5. Click **+ New Variable**
6. Add:
   - **Variable Name:** `GROQ_API_KEY_2`
   - **Value:** `gsk_b30Qdfk6dWkMRHIBA4JlWGdyb3FYo5Mbb5Mlk23klm602BcBswU`
7. Click **Add**

Railway will automatically redeploy (~2 minutes).

### Step 2: Verify Deployment

After Railway redeploys:
1. Check Railway logs
2. Look for: `[ai] Groq Account 2 succeeded` (when fallback is used)

---

## 🔄 How It Works

### Fallback Chain

```
Customer Message
      ↓
┌─────────────────────────┐
│  1. Groq Account 1      │
│  (Primary)              │
│  100,000 tokens/day     │
└─────────────────────────┘
      ↓ (if rate limited)
┌─────────────────────────┐
│  2. Cerebras            │
│  (Second fallback)      │
│  Limited queue          │
└─────────────────────────┘
      ↓ (if failed)
┌─────────────────────────┐
│  3. Groq Account 2      │
│  (Third fallback)       │
│  100,000 tokens/day     │
└─────────────────────────┘
      ↓ (if all failed)
"High demand" message
```

### Log Messages

**Normal operation (Groq 1):**
```
[ai] Calling Groq...
[ai] Response received
```

**First fallback (Cerebras):**
```
[ai] Groq (Account 1) rate limited, falling back to Cerebras
[ai] Calling Cerebras API...
[ai] Cerebras response received successfully
```

**Second fallback (Groq 2):**
```
[ai] Groq (Account 1) rate limited, falling back to Cerebras
[ai] Cerebras failed, trying Groq Account 2
[ai] Groq Account 2 succeeded
```

**All failed:**
```
[ai] All providers failed (Groq 1, Cerebras, Groq 2)
```

---

## 📊 Capacity Breakdown

### Per Day Capacity

| Provider | Tokens/Day | Orders/Day | When Used |
|----------|------------|------------|-----------|
| **Groq 1** | 100,000 | 8 | Primary (always first) |
| **Cerebras** | ~37,500 | 3 | When Groq 1 exhausted |
| **Groq 2** | 100,000 | 8 | When Cerebras fails |
| **Total** | ~237,500 | **19** | Combined |

### Weekend Capacity

| Day | Groq 1 | Cerebras | Groq 2 | Total |
|-----|--------|----------|--------|-------|
| **Friday** | 8 | 3 | 8 | **19** |
| **Saturday** | 8 | 3 | 8 | **19** |
| **Sunday** | 8 | 3 | 8 | **19** |
| **Weekend** | 24 | 9 | 24 | **57** 🎉 |

**Improvement:** From 33 orders → 57 orders (+73% capacity)

---

## 🧪 Testing

### Test Normal Operation
1. Place an order
2. Check logs: Should use Groq Account 1
3. No fallback messages

### Test First Fallback (Cerebras)
1. Wait until Groq 1 hits rate limit (~8 orders)
2. Place another order
3. Check logs: Should see "falling back to Cerebras"

### Test Second Fallback (Groq 2)
1. Wait until both Groq 1 and Cerebras exhausted (~11 orders)
2. Place another order
3. Check logs: Should see "trying Groq Account 2"
4. Should see "Groq Account 2 succeeded"

---

## 📈 Expected Usage Pattern

### Typical Weekend

**Friday (10 orders):**
- Orders 1-8: Groq 1 ✅
- Orders 9-10: Cerebras ✅
- Groq 2: Unused (saved for emergency)

**Saturday (13 orders):**
- Orders 1-8: Groq 1 ✅ (fresh tokens)
- Orders 9-11: Cerebras ✅
- Orders 12-13: Groq 2 ✅ (kicks in)

**Sunday (10 orders):**
- Orders 1-8: Groq 1 ✅ (fresh tokens)
- Orders 9-10: Cerebras ✅
- Groq 2: Unused

**Total: 33 orders, well within 57 capacity** ✅

---

## 🔒 Security Notes

### API Key Management

**Current keys in Railway:**
```bash
GROQ_API_KEY=gsk-zLtDAJicX7515rut1StBWGdyb3FY04TMa7F4ZAzV0pri6fzACGtq  # Account 1
GROQ_API_KEY_2=gsk_b30Qdfk6dWkMRHIBA4JlWGdyb3FYo5Mbb5Mlk23klm602BcBswU  # Account 2
CEREBRAS_API_KEY=csk-...  # Cerebras
```

**Best practices:**
- ✅ Never commit API keys to Git
- ✅ Only store in Railway environment variables
- ✅ Rotate keys if compromised
- ✅ Monitor usage in provider dashboards

### Account Separation

- Account 1: Primary email
- Account 2: Different email
- Both accounts are independent
- Each has its own 100K token/day limit

---

## 🐛 Troubleshooting

### "Groq 2 not configured" in logs

**Problem:** `GROQ_API_KEY_2` not set in Railway

**Fix:**
1. Go to Railway → Variables
2. Add `GROQ_API_KEY_2` with the key above
3. Wait for redeploy

### Groq 2 never used

**This is normal!** Groq 2 only activates when:
1. Groq 1 is rate limited (after 8 orders)
2. AND Cerebras fails or is exhausted

**If you're not hitting 11+ orders/day, you won't see Groq 2 in action.**

### All providers still failing

**Possible causes:**
1. All three providers exhausted (57+ orders in one day)
2. API keys invalid
3. Network issues

**Fix:**
- Check all API keys are valid
- Check provider dashboards for status
- Wait for daily token reset (midnight UTC)

---

## 💰 Cost Analysis

### Current Setup (All Free)

| Provider | Cost | Capacity |
|----------|------|----------|
| Groq 1 | FREE | 8 orders/day |
| Cerebras | FREE | 3 orders/day |
| Groq 2 | FREE | 8 orders/day |
| **Total** | **$0** | **19 orders/day** |

### If You Outgrow Free Tier

**Option 1: Upgrade Groq 1 to Paid**
- Cost: $0.27 per 1M tokens
- 50 orders/weekend = 625K tokens = **$0.17/weekend**
- Monthly: **$0.68/month**
- Keep Groq 2 and Cerebras as free backups

**Option 2: Upgrade Both Groq Accounts**
- Cost: $0.27 per 1M tokens each
- Unlimited capacity
- Monthly: ~$1-2/month for typical usage

---

## 🎯 Monitoring

### Daily Checks

Check Railway logs for:
- Which provider is being used most
- How often fallbacks activate
- Any error patterns

### Weekly Review

Track:
- Total orders per day
- Peak usage times
- Provider distribution (Groq 1 vs Cerebras vs Groq 2)

### Monthly Analysis

Evaluate:
- Are you consistently hitting limits?
- Is Groq 2 being used regularly?
- Should you upgrade to paid tier?

---

## 🚀 Next Steps

1. **Add `GROQ_API_KEY_2` to Railway** (see Step 1 above)
2. **Wait for deployment** (~2 minutes)
3. **Test with an order** to verify it works
4. **Monitor logs** over the weekend
5. **Track capacity** to see if 57 orders/weekend is enough

---

**Status:** ✅ Code ready, waiting for Railway variable
**Priority:** High (increases capacity by 73%)
**Risk:** Low (graceful fallback if not configured)
**Expected Result:** 57 orders/weekend capacity (up from 33)
