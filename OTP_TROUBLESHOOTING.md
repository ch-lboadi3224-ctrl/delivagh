# OTP Payment Troubleshooting

## 🐛 Issue: "Payment could not be completed"

This message appears when the OTP submission to Paystack fails.

---

## 🚨 **QUICK FIX: See [OTP_PAYMENT_FIX.md](./OTP_PAYMENT_FIX.md) for step-by-step solution!**

---

## ✅ Checklist

### 1. Database Column Added? ⚠️ **MOST LIKELY ISSUE**

**Check if `paystack_reference` column exists:**

Go to Supabase → SQL Editor → Run:

```sql
SELECT column_name 
FROM information_schema.columns 
WHERE table_name = 'customer_sessions' 
AND column_name = 'paystack_reference';
```

**If empty result, run this:**
```sql
ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS paystack_reference text;
```

**Then test again with a new order!**

### 2. Check Railway Logs

Look for this line after OTP entry:
```
[momo-flow] OTP submission response: {...}
```

**Possible responses:**

**Success:**
```json
{
  "status": true,
  "data": {
    "status": "success",
    "reference": "..."
  }
}
```

**Invalid OTP:**
```json
{
  "status": true,
  "data": {
    "status": "send_otp",
    "message": "Invalid OTP"
  }
}
```

**Failed:**
```json
{
  "status": false,
  "message": "..."
}
```

### 3. Common Causes

| Issue | Cause | Fix |
|-------|-------|-----|
| **Column missing** | SQL not run | Run migration in Supabase |
| **Invalid OTP** | Wrong code entered | Customer should retry with correct OTP |
| **OTP expired** | Took too long | Customer should request new payment |
| **Network issue** | Paystack API down | Retry later |
| **Wrong reference** | Session data lost | Start new order |

---

## 🔍 Debug Steps

### Step 1: Check Database

In Supabase, run:
```sql
SELECT checkout_phase, paystack_reference, pending_order_id
FROM customer_sessions
WHERE customer_phone = 'whatsapp:+233593709856';
```

**Expected when awaiting OTP:**
- `checkout_phase`: `'awaiting_otp'`
- `paystack_reference`: `'ref_...'` (should have value)
- `pending_order_id`: `'uuid...'` (should have value)

**If `paystack_reference` is NULL:**
- The column might not exist
- Or the charge didn't return a reference

### Step 2: Check Railway Logs

Search for:
```
[momo-flow] OTP required for payment
[momo-flow] Customer sent OTP: 672460
[momo-flow] OTP submission response:
```

The response will tell you exactly what Paystack returned.

### Step 3: Test Again

1. Start a new order
2. Choose MoMo payment
3. Enter MoMo number
4. Check if you get OTP prompt
5. Enter OTP
6. Check logs for the response

---

## 🔧 Quick Fixes

### Fix 1: Add Missing Column

**In Supabase SQL Editor:**
```sql
ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS paystack_reference text;
```

### Fix 2: Clear Stuck Session

**If customer is stuck in OTP phase:**
```sql
UPDATE customer_sessions
SET checkout_phase = NULL,
    paystack_reference = NULL
WHERE customer_phone = 'whatsapp:+233593709856';
```

Then customer can start a new order.

### Fix 3: Check Paystack Dashboard

1. Go to: https://dashboard.paystack.com/
2. Check **Transactions** for the payment
3. Look for the reference
4. See the actual status

---

## 📊 Expected Flow

### Normal OTP Flow

```
1. Customer enters MoMo number
   → Bot: "We've sent an OTP to your phone..."
   → Session: checkout_phase = 'awaiting_otp'
   → Session: paystack_reference = 'ref_xyz123'

2. Customer enters OTP (e.g., "672460")
   → Bot submits to Paystack: POST /charge/submit_otp
   → Paystack validates OTP

3a. If OTP correct:
   → Paystack: { status: "success" }
   → Bot: "Payment confirmed ✅"
   → Order status: 'paid'
   → Session cleared

3b. If OTP wrong:
   → Paystack: { status: "send_otp" }
   → Bot: "Invalid OTP. Please check and try again 🔐"
   → Customer can retry

3c. If other error:
   → Paystack: { status: false, message: "..." }
   → Bot: "Payment could not be completed..."
   → Session cleared
```

---

## 🚨 Most Likely Cause

Based on your screenshot, the most likely issue is:

**The `paystack_reference` column doesn't exist in the database yet.**

**Solution:**
Run this in Supabase SQL Editor:
```sql
ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS paystack_reference text;
```

Then test again with a new order.

---

## 📝 Testing Checklist

After adding the column:

- [ ] Run SQL migration in Supabase
- [ ] Restart Railway deployment (or wait for auto-deploy)
- [ ] Place a new test order
- [ ] Choose MoMo payment
- [ ] Enter MoMo number
- [ ] Check for OTP prompt
- [ ] Enter OTP from phone
- [ ] Check if payment confirms

---

## 💡 Alternative: Skip OTP for Now

If OTP keeps failing, you can:

1. **Use "Pay on Delivery" instead**
   - No OTP needed
   - Customer pays when food arrives
   - Works immediately

2. **Test with different MoMo provider**
   - Try MTN instead of Vodafone (or vice versa)
   - Some providers handle OTP differently

3. **Contact Paystack Support**
   - If issue persists
   - They can check their logs
   - Might be account-specific issue

---

**Next step:** Run the SQL migration in Supabase, then test again!
