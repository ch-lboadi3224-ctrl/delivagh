# Paystack MoMo Direct Charge Implementation

This document describes the complete implementation of Paystack Mobile Money (MoMo) direct charge in the DelivaGH WhatsApp bot.

## Overview

The MoMo payment flow allows customers to pay for orders directly through their mobile money accounts (MTN, Telecel, AirtelTigo) via Paystack's direct charge API. The payment is initiated after the vendor accepts the order.

## Flow Steps

### Step 1: Vendor Accepts Order

**Location:** `controllers/whatsappController.js` → `notifyCustomer()`

When a vendor clicks "Accept" on the dashboard, the `/whatsapp/notify` endpoint is called with `status: 'confirmed'`.

**Behavior:**
- **Cash orders:** Send message: "Your order has been accepted! Please have GHS {amount} ready on {delivery_type}. We'll keep you updated!"
- **MoMo orders:** Send message: "Your order has been accepted! 🎉 To complete your order, please reply with your MoMo number so we can send you a payment prompt."
  - Sets `customer_sessions.checkout_phase = 'awaiting_momo_number'`
  - Sets `customer_sessions.pending_order_id = {orderId}`

### Step 2: Customer Replies with MoMo Number

**Location:** `controllers/whatsappController.js` → `getBotReply()`

When the customer sends their MoMo number, the bot detects the session is in `awaiting_momo_number` phase.

**Network Detection:**
```javascript
function detectMomoNetwork(phone) {
    const normalized = phone.replace(/\D/g, '').replace(/^233/, '0');
    if (/^0(24|54|55|59|25|53)/.test(normalized)) return 'mtn';
    if (/^0(20|50)/.test(normalized)) return 'tgo';
    if (/^0(26|56|27|57)/.test(normalized)) return 'att';
    return null;
}
```

**Behavior:**
- **Network detected:** Proceed to Step 3 (charge)
- **Network not detected:** 
  - Set `checkout_phase = 'awaiting_momo_network'`
  - Store `momo_number` in session
  - Send interactive buttons: "Sorry, we couldn't detect your network. Please confirm — are you on MTN, Telecel, or AirtelTigo?"
    - Button 1: MTN
    - Button 2: Telecel
    - Button 3: AirtelTigo

### Step 2B: Network Confirmation (if needed)

**Location:** `controllers/whatsappController.js` → `getBotReply()`

If network wasn't auto-detected, customer selects their network from buttons.

**Behavior:**
- Parse network selection (mtn/tgo/att)
- Retrieve stored `momo_number` from session
- Proceed to Step 3 (charge)

### Step 3: Paystack Charge API Call

**Location:** `services/paystack.js` → `chargeMomo()`

**API Endpoint:** `POST https://api.paystack.co/charge`

**Request:**
```javascript
{
    email: "{customerPhone}@delivagh.com",
    amount: {totalAmountInPesewas}, // GHS × 100, integer
    currency: "GHS",
    mobile_money: {
        phone: "{momoNumber with 233 prefix}",
        provider: "{network}" // mtn, tgo, or att
    },
    subaccount: "{vendorSubaccountCode}", // Optional - only if vendor has one
    bearer: "subaccount", // Vendor bears Paystack fees (only if subaccount present)
    metadata: {
        order_id: "{orderId}",
        business_name: "{businessName}",
        customer_phone: "{customerPhone}"
    }
}
```

**Subaccount Handling:**
- Fetches vendor's `subaccount_code` from `businesses` table
- If subaccount exists: includes `subaccount` and `bearer: "subaccount"` in request
- If subaccount missing: charges to main account (graceful fallback)
- **Never fails payment due to missing subaccount**

**After Initiating:**
- Update `orders.paystack_reference` with the charge reference
- Clear session state:
  - `checkout_phase = null`
  - `pending_order_id = null`
  - `momo_number = null`
  - `momo_network = null`
- Send customer: "We've sent a payment prompt to {momoNumber}. Enter your MoMo PIN to confirm payment 🔐. This may take a moment."

### Step 4: Paystack Webhook

**Location:** `routes/payment.js` → `POST /payment/webhook`

**Important:** Raw body middleware is applied BEFORE `express.json()` in `index.js`:
```javascript
app.use('/payment/webhook', express.raw({ type: 'application/json' }));
app.use(express.json());
```

**Signature Verification:**
```javascript
const hash = crypto
    .createHmac('sha512', PAYSTACK_SECRET_KEY)
    .update(req.body) // raw Buffer
    .digest('hex');

if (hash !== req.headers['x-paystack-signature']) {
    return res.status(401).send('Unauthorized');
}
```

**Event: `charge.success`**
1. Extract `metadata.order_id`, `metadata.customer_phone`, `metadata.business_name`
2. Double-verify with Paystack API: `GET /transaction/verify/{reference}`
3. Check order exists and `payment_status !== 'paid'`
4. Verify amount matches (allow 1 GHS tolerance)
5. Update order:
   - `payment_status = 'paid'`
   - `paystack_reference = {reference}`
6. Notify customer: "Payment received ✅ Your vendor has been notified and will prepare your order shortly."
7. Notify vendor: "💰 Payment of GHS {amount} received for order #{orderId}."

**Event: `charge.failed`**
- Notify customer: "Payment was not completed. Please try again by sending your MoMo number, or contact your vendor directly."

## Database Schema

### New Columns in `customer_sessions`

Run `supabase_momo_session_columns.sql` to add:

```sql
ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS pending_order_id UUID;

ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS momo_number TEXT;

ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS momo_network TEXT;
```

### New Column in `businesses`

```sql
ALTER TABLE businesses 
ADD COLUMN IF NOT EXISTS subaccount_code TEXT;
```

**Purpose:** Stores vendor's Paystack subaccount code for split payments. If present, payment is split to vendor's subaccount and vendor bears Paystack fees. If missing, payment goes to main account (graceful fallback).

### Existing Column in `orders`

The `paystack_reference` column already exists (text, nullable).

## Environment Variables

Required in Railway/deployment:

```env
PAYSTACK_SECRET_KEY=sk_live_...
```

## Network Provider Codes

| Network | Paystack Code | Prefixes |
|---------|---------------|----------|
| MTN | `mtn` | 024, 054, 055, 059, 025, 053 |
| Telecel | `tgo` | 020, 050 |
| AirtelTigo | `att` | 026, 056, 027, 057 |

## Phone Number Normalization

All MoMo numbers are normalized to 233 format:
- Input: `0244123456` → Output: `233244123456`
- Input: `244123456` → Output: `233244123456`
- Input: `233244123456` → Output: `233244123456`

## Error Handling

1. **Network detection fails:** Ask customer to select network manually
2. **Charge API fails:** Notify customer to try again or contact vendor
3. **Webhook signature invalid:** Reject with 401
4. **Order not found:** Log error, skip processing
5. **Amount mismatch:** Log error, skip processing
6. **Duplicate webhook:** Check `payment_status`, skip if already paid

## Testing

### Test MoMo Numbers (Paystack Test Mode)

Use test secret key: `sk_test_...`

Test numbers:
- MTN: `0244123456`
- Telecel: `0201234567`
- AirtelTigo: `0261234567`

### Webhook Testing

Use ngrok or similar to expose local server:
```bash
ngrok http 3000
```

Configure webhook URL in Paystack dashboard:
```
https://your-ngrok-url.ngrok.io/payment/webhook
```

## Files Modified

1. **`services/paystack.js`**
   - Added `detectMomoNetwork()`
   - Added `normalizePhoneTo233()`
   - Added `chargeMomo()`
   - Exported new functions

2. **`controllers/whatsappController.js`**
   - Modified `notifyCustomer()` to handle MoMo flow on order acceptance
   - Added MoMo number collection logic in `getBotReply()`
   - Added network confirmation logic in `getBotReply()`

3. **`routes/payment.js`**
   - Updated webhook handler to process `charge.success` and `charge.failed` events
   - Added vendor notification on successful payment
   - Added customer notification on failed payment

4. **`supabase_momo_session_columns.sql`** (new)
   - SQL migration to add session tracking columns

## Deployment Checklist

- [ ] Run `supabase_momo_session_columns.sql` in Supabase SQL Editor
- [ ] Add `PAYSTACK_SECRET_KEY` to Railway environment variables
- [ ] Configure Paystack webhook URL in Paystack dashboard
- [ ] Test with Paystack test mode first
- [ ] Switch to live mode and test with real MoMo number
- [ ] Monitor logs for any errors

## Support

For issues or questions, check:
- Paystack API docs: https://paystack.com/docs/api/
- Paystack MoMo guide: https://paystack.com/docs/payments/mobile-money/
- DelivaGH logs in Railway dashboard
