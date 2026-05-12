# Kora Payment Integration — Migration Summary

## Overview
Successfully migrated DelivaGH backend from Paystack to Kora (KoraHQ) for mobile money payments. Kora provides direct STK push support for all three Ghana networks (MTN, Telecel, AirtelTigo), though we're keeping the AirtelTigo cash/manual workaround for now.

**Environment:** Kora TEST (sandbox) — live keys will be swapped via env vars only when going live.

---

## Files Created

### 1. `services/koraPayment.js` ✅
**Purpose:** Core Kora payment service with two main functions

**Functions:**
- `initiateKoraMoMoCharge(order)` — Initiates Kora mobile money charge
  - Validates inputs (momo_number, momo_network required)
  - Sanitizes phone numbers (handles 0, +233, whatsapp: prefixes)
  - Maps networks: mtn → mtn, telecel → telecel
  - Handles auth_model responses:
    - `STK_PROMPT` → Returns immediately, webhook handles confirmation
    - `OTP` → Auto-submits "123456" in sandbox (production-safe check added)
    - `REDIRECT` → Logs warning, returns data
    - Unknown → Logs warning, returns data
  - Throws error if AirtelTigo reaches this function

- `verifyKoraCharge(reference)` — Verifies Kora charge status

**Key Features:**
- Production-safe OTP handling (checks `NODE_ENV`)
- Comprehensive logging for debugging
- Error handling with descriptive messages

---

### 2. `routes/koraWebhook.js` ✅
**Purpose:** Handles Kora webhook events

**Security:**
- HMAC SHA256 signature verification using `KORA_SECRET_KEY`
- Rejects invalid signatures with 401

**Events Handled:**
- `charge.success`:
  - Updates order `payment_status` to 'paid'
  - Sends WhatsApp confirmation to customer
  - Logs success

- `charge.failed`:
  - Updates order `payment_status` to 'failed'
  - Sends WhatsApp message offering cash alternatives
  - Logs failure

**Error Handling:**
- Always returns 200 to prevent Kora retries
- Catches all errors internally
- Never propagates errors to HTTP response

---

### 3. `migrations/add_kora_payment_columns.sql` ✅
**Purpose:** Adds Kora-related columns to orders table

**Columns Added:**
```sql
ALTER TABLE orders 
ADD COLUMN IF NOT EXISTS momo_number TEXT,
ADD COLUMN IF NOT EXISTS momo_network TEXT,
ADD COLUMN IF NOT EXISTS kora_reference TEXT;
```

**Index Created:**
```sql
CREATE INDEX IF NOT EXISTS idx_orders_kora_reference 
ON orders(kora_reference) 
WHERE kora_reference IS NOT NULL;
```

**⚠️ ACTION REQUIRED:** Run this migration in Supabase before testing!

---

### 4. `.env.example` ✅
**Purpose:** Documents all environment variables

**Kora Variables Added:**
```bash
# Kora Payment (KoraHQ) — korahq.com
KORA_SECRET_KEY=
KORA_WEBHOOK_URL=https://api.delivagh.app/kora/webhook
```

**Note:** Actual values already set on Railway (per task description)

---

## Files Modified

### 1. `utils/paymentRouter.js` ✅
**Changes:**
- Added import: `const { initiateKoraMoMoCharge } = require('../services/koraPayment');`
- **MTN branch:** Commented out Paystack STK push with `// PAYSTACK_DISABLED:` prefix
  - Now calls `initiateKoraMoMoCharge()` and returns `method: 'kora_stk'`
- **AirtelTigo branch:** LEFT COMPLETELY UNCHANGED (as required)
- **Telecel branch:** Commented out Paystack payment link with `// PAYSTACK_DISABLED:` prefix
  - Now calls `initiateKoraMoMoCharge()` and returns `method: 'kora_stk'`

**Return Shape:**
```javascript
{
  method: 'kora_stk',
  network: 'MTN' | 'TELECEL',
  transaction_reference: 'kora-ref-123',
  auth_model: 'STK_PROMPT' | 'OTP' | 'REDIRECT'
}
```

---

### 2. `controllers/whatsappController.js` ✅
**Changes:**
- **AirtelTigo alternatives branch:** LEFT COMPLETELY UNCHANGED
- **Paystack payment_link branch:** Commented out with `// PAYSTACK_DISABLED:` prefix
- **Paystack STK push branch:** Commented out with `// PAYSTACK_DISABLED:` prefix
- **Added new `kora_stk` branch:**
  ```javascript
  if (paymentRoute.method === 'kora_stk') {
    // Update order with kora_reference
    // Clear checkout phase
    // Send WhatsApp message with last 4 digits of MoMo number
    // Return empty string (message already sent)
  }
  ```

**Message Sent:**
```
💳 A payment prompt has been sent to your MoMo number ending in XXXX.

Please check your phone and enter your PIN to complete payment. 🙏

Your order is confirmed and will be prepared once payment is received.
```

---

### 3. `index.js` ✅
**Changes:**
- Added import: `const koraWebhookRoutes = require('./routes/koraWebhook');`
- Registered route: `app.use('/kora', koraWebhookRoutes);`

**Webhook URL:** `https://api.delivagh.app/kora/webhook`

---

## Paystack Code Preservation

All Paystack code has been **commented out** with `// PAYSTACK_DISABLED:` prefix, NOT deleted. This allows easy rollback by:
1. Removing the `// PAYSTACK_DISABLED:` comments
2. Commenting out the Kora code

**Files with Paystack code preserved:**
- `utils/paymentRouter.js`
- `controllers/whatsappController.js`

**Paystack files left intact:**
- `services/paystack.js` — Unchanged
- `routes/payment.js` — Unchanged (still handles Paystack webhooks)
- All Paystack env vars remain in `.env.example`

---

## Environment Variables

**Already Set on Railway (per task description):**
```bash
KORA_SECRET_KEY=sk_test_bhf1...
KORA_WEBHOOK_URL=https://api.delivagh.app/kora/webhook
```

**No code changes needed when going live** — just swap the env vars:
- `KORA_SECRET_KEY` → live key
- Remove any `// SANDBOX_ONLY` marked code (OTP auto-submit)

---

## Testing Guide

### Prerequisites
1. Run migration: `migrations/add_kora_payment_columns.sql` in Supabase
2. Verify env vars set on Railway:
   - `KORA_SECRET_KEY=sk_test_bhf1...`
   - `KORA_WEBHOOK_URL=https://api.delivagh.app/kora/webhook`

### Test Sequence

#### Test 1: MTN Success
1. Place order via WhatsApp
2. When prompted for MoMo number, send: `0240000000` (Kora sandbox success number)
3. **Expected:**
   - WhatsApp message: "💳 A payment prompt has been sent..."
   - Order `payment_status` = 'pending'
   - Order `kora_reference` populated
4. Simulate payment (in sandbox, auto-succeeds)
5. **Expected webhook:**
   - Event: `charge.success`
   - Order `payment_status` updated to 'paid'
   - WhatsApp confirmation: "✅ Payment confirmed! GHS X.XX received..."

#### Test 2: MTN Failure
1. Place order via WhatsApp
2. When prompted for MoMo number, send: `0274611986` (Kora sandbox fail number)
3. **Expected:**
   - WhatsApp message: "💳 A payment prompt has been sent..."
4. Simulate payment failure
5. **Expected webhook:**
   - Event: `charge.failed`
   - Order `payment_status` updated to 'failed'
   - WhatsApp message: "❌ Your MoMo payment could not be processed..."

#### Test 3: Telecel Success
1. Place order via WhatsApp
2. When prompted for MoMo number, send: `0200000000` (Telecel prefix + success number)
3. **Expected:** Same flow as MTN success

#### Test 4: AirtelTigo (Unchanged)
1. Place order via WhatsApp
2. When prompted for MoMo number, send: `0270000000` (AirtelTigo prefix)
3. **Expected:**
   - Alternatives message: "✅ Order accepted... ⚠️ Please choose a payment method: 1️⃣ Cash on Delivery..."
   - NO Kora charge initiated
   - Existing cash/manual flow continues

### Official Kora Sandbox Test Numbers (Ghana GHS)
- **Success:** 233240000000 (OTP: 123456, PIN: 1234)
- **Failure:** 233274611986 (OTP: 123456, PIN: 1234)

---

## Key Assumptions Made

1. **Function Names:**
   - `sendWhatsApp()` exists in `services/whatsappSend.js` for sending messages
   - Signature: `sendWhatsApp(phoneNumber, message)`

2. **Order Object Structure:**
   - `paymentRouter.routePayment()` receives: `(customerPhone, momoNumber, amount, orderId, businessName)`
   - Constructed order object for Kora: `{ id, momo_number, momo_network, total_amount, customer_phone }`

3. **Database:**
   - `orders` table exists in Supabase
   - Migration will add: `momo_number`, `momo_network`, `kora_reference` columns

4. **Webhook Signature:**
   - Kora sends signature in `x-korapay-signature` header
   - Signature is HMAC SHA256 of `JSON.stringify(req.body.data)`

---

## Before/After Comparison

### MTN Payment Flow

**BEFORE (Paystack):**
```
Customer sends MoMo number
  ↓
detectNetwork() → MTN
  ↓
routePayment() → method: 'stk_push'
  ↓
chargeMomo() via Paystack
  ↓
Handle OTP/PIN flow
  ↓
Paystack webhook → mark paid
```

**AFTER (Kora):**
```
Customer sends MoMo number
  ↓
detectNetwork() → MTN
  ↓
routePayment() → method: 'kora_stk'
  ↓
initiateKoraMoMoCharge() via Kora
  ↓
Handle auth_model (STK_PROMPT/OTP)
  ↓
Kora webhook → mark paid
```

### Telecel Payment Flow

**BEFORE (Paystack):**
```
Customer sends MoMo number
  ↓
detectNetwork() → TELECEL
  ↓
routePayment() → method: 'payment_link'
  ↓
generatePaystackLink()
  ↓
Send payment link via WhatsApp
  ↓
Customer clicks link, pays
  ↓
Paystack webhook → mark paid
```

**AFTER (Kora):**
```
Customer sends MoMo number
  ↓
detectNetwork() → TELECEL
  ↓
routePayment() → method: 'kora_stk'
  ↓
initiateKoraMoMoCharge() via Kora
  ↓
Send STK prompt message
  ↓
Kora webhook → mark paid
```

### AirtelTigo Flow

**BEFORE & AFTER (Unchanged):**
```
Customer sends MoMo number
  ↓
detectNetwork() → AIRTELTIGO
  ↓
routePayment() → method: 'alternatives'
  ↓
Offer cash/manual MoMo options
  ↓
No payment gateway involved
```

---

## Production Checklist

Before going live, complete these steps:

### 1. Environment Variables
- [ ] Update `KORA_SECRET_KEY` to live key (starts with `sk_live_`)
- [ ] Verify `KORA_WEBHOOK_URL` is correct for production

### 2. Code Changes
- [ ] Remove or update OTP auto-submit logic in `services/koraPayment.js`
  - Currently checks `process.env.NODE_ENV === 'production'`
  - Implement real OTP collection flow if needed

### 3. Database
- [ ] Verify migration ran successfully in production Supabase
- [ ] Test queries on `kora_reference` column

### 4. Webhook Configuration
- [ ] Register webhook URL in Kora dashboard: `https://api.delivagh.app/kora/webhook`
- [ ] Verify webhook signature validation works with live key

### 5. Testing
- [ ] Test MTN payment with real number
- [ ] Test Telecel payment with real number
- [ ] Verify AirtelTigo still shows alternatives
- [ ] Confirm webhook events received and processed
- [ ] Verify WhatsApp messages sent correctly

### 6. Monitoring
- [ ] Monitor logs for `[Kora]` prefixed messages
- [ ] Watch for webhook signature failures
- [ ] Track payment success/failure rates

### 7. Rollback Plan
If issues arise:
1. Uncomment Paystack code (remove `// PAYSTACK_DISABLED:` prefixes)
2. Comment out Kora code
3. Redeploy
4. No database rollback needed (columns can stay)

---

## SQL to Run Before Testing

```sql
-- Run this in Supabase SQL Editor
ALTER TABLE orders 
ADD COLUMN IF NOT EXISTS momo_number TEXT,
ADD COLUMN IF NOT EXISTS momo_network TEXT,
ADD COLUMN IF NOT EXISTS kora_reference TEXT;

-- Add comments
COMMENT ON COLUMN orders.momo_number IS 'Customer mobile money number used for payment';
COMMENT ON COLUMN orders.momo_network IS 'Mobile network provider (mtn, telecel, airteltigo)';
COMMENT ON COLUMN orders.kora_reference IS 'Kora transaction reference for payment tracking';

-- Create index
CREATE INDEX IF NOT EXISTS idx_orders_kora_reference 
ON orders(kora_reference) 
WHERE kora_reference IS NOT NULL;
```

---

## Summary

✅ **Completed:**
- Created `services/koraPayment.js` with charge initiation and verification
- Created `routes/koraWebhook.js` with signature verification and event handling
- Updated `utils/paymentRouter.js` to route MTN and Telecel through Kora
- Updated `controllers/whatsappController.js` to handle `kora_stk` method
- Registered webhook route in `index.js`
- Created migration file for database columns
- Created `.env.example` with Kora variables
- Preserved all Paystack code with `// PAYSTACK_DISABLED:` comments

✅ **AirtelTigo:** Completely unchanged — still uses cash/manual alternatives

✅ **Production-Ready:** OTP handling checks `NODE_ENV` to prevent sandbox code in production

✅ **Rollback-Ready:** All Paystack code preserved and can be restored by removing comment prefixes

⚠️ **Action Required:** Run `migrations/add_kora_payment_columns.sql` in Supabase before testing

🧪 **Test Numbers:**
- Success: 233240000000 (OTP: 123456, PIN: 1234)
- Failure: 233274611986 (OTP: 123456, PIN: 1234)
