# 🔧 OTP Payment Issue - Fix Guide

## 🐛 Problem
Customer entered OTP "672460" but got: **"Payment could not be completed"**

## 🎯 Root Cause
The `paystack_reference` column doesn't exist in the `customer_sessions` table yet.

When the code tries to save the Paystack reference:
```javascript
await supabase
    .from('customer_sessions')
    .update({ 
        checkout_phase: 'awaiting_otp',
        paystack_reference: chargeResult.data.reference,  // ❌ Column doesn't exist
        pending_order_id: pendingOrderId
    })
```

This fails silently, so when the customer enters the OTP, there's no reference to submit to Paystack.

---

## ✅ Solution: Run Database Migration

### Step 1: Go to Supabase Dashboard
1. Open: https://supabase.com/dashboard
2. Select your project
3. Click **SQL Editor** in the left sidebar

### Step 2: Run This SQL
Copy and paste this into the SQL Editor:

```sql
-- Add paystack_reference column to customer_sessions
ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS paystack_reference text;

-- Add comment for documentation
COMMENT ON COLUMN customer_sessions.paystack_reference 
IS 'Paystack transaction reference for OTP verification';

-- Verify the column was added
SELECT column_name, data_type 
FROM information_schema.columns 
WHERE table_name = 'customer_sessions' 
AND column_name = 'paystack_reference';
```

### Step 3: Click "Run" Button
You should see:
```
column_name         | data_type
--------------------|-----------
paystack_reference  | text
```

---

## 🧪 Test the Fix

### Test Flow:
1. **Start a new order** (send "Hi" to the bot)
2. **Select a business**
3. **Order an item** (e.g., "Jollof Rice")
4. **Checkout** (say "checkout" or "done")
5. **Choose delivery** (say "delivery" or "1")
6. **Enter address** (e.g., "Osborn, Boadi")
7. **Choose MoMo payment** (say "momo" or "1")
8. **Enter MoMo number** (e.g., "0593709856")
9. **Wait for OTP prompt** ✅ Should say: "We've sent an OTP to your phone..."
10. **Enter OTP** (e.g., "672460")
11. **Check result** ✅ Should say: "Payment confirmed ✅ Your vendor has been notified!"

---

## 🔍 How to Debug If Still Failing

### Check Railway Logs
Look for these log lines after entering OTP:

**Success:**
```
[momo-flow] Customer sent OTP: 672460 for reference: ref_xyz123
[momo-flow] OTP submission response: { status: true, data: { status: "success" } }
[momo-flow] OTP verified, payment successful
```

**Invalid OTP:**
```
[momo-flow] OTP submission response: { status: true, data: { status: "send_otp" } }
[momo-flow] Invalid OTP, asking to retry
```

**Missing Reference (before fix):**
```
[momo-flow] No paystack_reference in session for OTP
```

**Paystack Error:**
```
[momo-flow] OTP submission failed: { status: false, message: "..." }
```

### Check Database Session
In Supabase SQL Editor:
```sql
SELECT 
    customer_phone,
    checkout_phase,
    paystack_reference,
    pending_order_id,
    momo_number,
    momo_network
FROM customer_sessions
WHERE customer_phone = 'whatsapp:+233593709856';
```

**Expected when awaiting OTP:**
- `checkout_phase`: `'awaiting_otp'`
- `paystack_reference`: `'ref_...'` (should have value)
- `pending_order_id`: `'uuid...'` (should have value)
- `momo_number`: `'0593709856'`
- `momo_network`: `'vodafone'` or `'mtn'` or `'airteltigo'`

**If `paystack_reference` is NULL:**
- The column might not exist (run migration again)
- Or Paystack didn't return a reference (check Paystack dashboard)

### Check Paystack Dashboard
1. Go to: https://dashboard.paystack.com/
2. Click **Transactions**
3. Search for the customer's phone number or amount
4. Check the transaction status:
   - **Pending** = Waiting for OTP
   - **Success** = Payment completed
   - **Failed** = Payment failed (check reason)

---

## 🚨 Common Issues After Migration

### Issue 1: "No paystack_reference in session"
**Cause:** Column exists but reference wasn't saved  
**Fix:** Check Paystack API response in logs - Paystack might not be returning a reference

### Issue 2: "Invalid OTP" (repeatedly)
**Cause:** Customer entering wrong OTP  
**Fix:** Customer should check their phone for the correct OTP from their mobile money provider

### Issue 3: "Payment could not be completed" (after correct OTP)
**Cause:** Paystack API returned an error  
**Fix:** Check Railway logs for the exact Paystack error message

### Issue 4: OTP never arrives on customer's phone
**Cause:** Mobile money provider issue or wrong number  
**Fix:** 
- Verify the MoMo number is correct
- Try a different mobile money provider (MTN vs Vodafone)
- Check Paystack dashboard for transaction status

---

## 📊 Expected Database State

### Before OTP (after entering MoMo number):
```sql
checkout_phase: 'awaiting_otp'
paystack_reference: 'ref_abc123xyz'
pending_order_id: 'uuid-here'
momo_number: '0593709856'
momo_network: 'vodafone'
```

### After Successful OTP:
```sql
checkout_phase: NULL
paystack_reference: NULL
pending_order_id: NULL
momo_number: NULL
momo_network: NULL
```

### Order Status After Successful OTP:
```sql
payment_status: 'paid'
order_status: 'confirmed'
paystack_reference: 'ref_abc123xyz'
```

---

## 🎯 Next Steps

1. **Run the SQL migration** in Supabase (Step 1-3 above)
2. **Test with a new order** (complete flow from start to OTP)
3. **Check Railway logs** if it fails (look for `[momo-flow]` lines)
4. **Check Paystack dashboard** to see transaction status
5. **Report back** with:
   - What the bot said after entering OTP
   - Railway logs (the `[momo-flow] OTP submission response:` line)
   - Database session state (run the SQL query above)

---

## 💡 Alternative: Use Pay on Delivery

If OTP keeps failing, customers can use **Pay on Delivery** instead:
- No OTP needed
- Customer pays when food arrives
- Works immediately
- Just say "cash" or "2" when asked for payment method

---

**Ready to fix?** Run the SQL migration in Supabase now! 🚀
