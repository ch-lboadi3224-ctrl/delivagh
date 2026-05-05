# OTP Implementation for MoMo Payments

## ✅ What Was Implemented

Added proper OTP handling for Paystack MoMo payments to reduce unnecessary AI calls and improve payment flow.

## 🔧 Changes Made

### 1. OTP Detection & Storage
**File:** `controllers/whatsappController.js`

When Paystack returns `status: 'send_otp'` after charge initiation:
- Store `paystack_reference` in `customer_sessions`
- Set `checkout_phase` to `'awaiting_otp'`
- Return message: "We've sent an OTP to your phone. Please reply with the code to complete payment 🔐"

### 2. OTP Submission Handler
**File:** `controllers/whatsappController.js`

Added new phase handler (runs BEFORE AI call):
- Detects when `checkout_phase === 'awaiting_otp'`
- Submits OTP to Paystack API: `POST /charge/submit_otp`
- Handles responses:
  - `success` → Payment confirmed, clear session, update order
  - `send_otp` → Invalid OTP, ask to retry
  - Other → Payment failed, clear session

**Key benefit:** OTP messages NO LONGER call AI! Saves ~2,500 tokens per OTP.

### 3. Database Migration
**File:** `supabase_add_paystack_reference.sql`

```sql
ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS paystack_reference text;
```

**Action required:** Run this SQL in Supabase dashboard.

### 4. Fixed Subaccount Handling
**File:** `services/paystack.js`

Changed from:
```javascript
chargePayload.subaccount = subaccountCode;
chargePayload.bearer = 'subaccount';
```

To:
```javascript
chargePayload.split_code = subaccountCode;
// No bearer field
```

**Why:** Paystack's MoMo API uses `split_code` for transaction splitting, not `subaccount`.

### 5. Improved Subaccount Validation
**File:** `services/paystack.js`

```javascript
const hasSubaccount = subaccountCode && String(subaccountCode).trim() !== '';
```

**Why:** Prevents empty strings from being treated as valid subaccounts.

## 📊 Impact on Token Usage

### Before
- OTP entry ("952014") → Called AI → 2,500 tokens wasted
- Result: "Both Groq and Cerebras failed"

### After
- OTP entry → Handled by rule-based logic → 0 tokens
- Immediate Paystack API call
- No AI involved

## 🔄 Payment Flow

### Normal Flow (No OTP)
```
1. Customer enters MoMo number
2. Paystack charge initiated
3. Response: { status: true, data: { status: 'success' } }
4. Customer receives prompt on phone
5. Customer enters PIN
6. Webhook confirms payment
```

### OTP Flow (New)
```
1. Customer enters MoMo number
2. Paystack charge initiated
3. Response: { status: true, data: { status: 'send_otp', reference: 'xyz' } }
4. Bot stores reference, sets phase to 'awaiting_otp'
5. Bot asks: "We've sent an OTP to your phone. Please reply with the code..."
6. Customer replies with OTP (e.g., "952014")
7. Bot submits OTP to Paystack (NO AI CALL)
8. Paystack validates OTP
9. Payment confirmed or retry
```

## 🧪 Testing

### Test OTP Flow
1. Place an order with MoMo payment
2. If Paystack requires OTP, you'll see:
   - "We've sent an OTP to your phone. Please reply with the code..."
3. Enter the OTP code
4. Should see: "Payment confirmed ✅ Your vendor has been notified!"

### Check Logs
Look for:
```
[momo-flow] OTP required for payment
[momo-flow] Customer sent OTP: 952014 for reference: xyz
[momo-flow] OTP verified, payment successful
```

## 📝 Database Setup

**IMPORTANT:** Run this SQL in Supabase before deploying:

```sql
ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS paystack_reference text;
```

## 🚀 Deployment

1. **Run SQL migration** in Supabase
2. **Push code** to GitHub
3. **Railway auto-deploys**
4. **Test** with a real MoMo payment

## 🐛 Troubleshooting

### OTP not working
- Check Railway logs for `[momo-flow] OTP` messages
- Verify `PAYSTACK_SECRET_KEY` is set
- Check Paystack dashboard for transaction status

### "Invalid OTP" message
- Customer entered wrong code
- OTP expired (usually 10 minutes)
- Ask customer to retry or use different payment method

### Payment stuck
- Check `customer_sessions` table for stuck `checkout_phase`
- Manually clear: `UPDATE customer_sessions SET checkout_phase = NULL WHERE customer_phone = 'whatsapp:+233...'`

## 📈 Expected Results

### Token Savings
- Before: 8 AI calls per order = 20,000 tokens
- After: 7 AI calls per order = 17,500 tokens (OTP bypassed)
- **Savings: 12.5% per order with OTP**

### Capacity Improvement
- Before: 5 orders/day (Groq limit)
- After: 5.7 orders/day
- **Not huge, but every bit helps!**

### Better UX
- Faster OTP handling (no AI delay)
- Clearer error messages
- Proper payment confirmation

## 🔜 Next Steps

This is just ONE optimization. To get to 30+ orders/day, we still need:
1. Rule-based shortcuts for quantity, delivery/pickup, payment method
2. State machine for conversation flow
3. Reduce AI calls from 8 → 3 per order

See `TOKEN_USAGE_ANALYSIS.md` for full optimization plan.

---

**Status:** ✅ Implemented, ready to deploy
**Priority:** High (fixes payment flow + reduces tokens)
**Risk:** Low (graceful fallback if OTP not needed)
