# Payment Link Fallback for AirtelTigo & Telecel

## Problem Solved

AirtelTigo and Telecel customers were not receiving OTP/STK push notifications due to network infrastructure issues (confirmed by Paystack support). This caused orders to fail silently, resulting in lost sales.

## Solution

Implemented a **payment routing system** that:
- **MTN customers**: Continue using STK push (existing flow, unchanged)
- **AirtelTigo/Telecel/Unknown**: Receive a Paystack payment link via WhatsApp

## How It Works

### 1. Network Detection
When customer enters their MoMo number, the system detects the network:
- `024, 054, 055, 059, 025, 053` → MTN
- `027, 057, 026, 056` → AirtelTigo
- `020, 050` → Telecel

### 2. Payment Routing
**MTN Flow (Unchanged):**
1. Customer enters MoMo number
2. System initiates STK push via Paystack
3. Customer receives prompt on phone
4. Customer enters PIN
5. Payment confirmed

**AirtelTigo/Telecel/Unknown Flow (New):**
1. Customer enters MoMo number
2. System generates Paystack payment link
3. Customer receives link via WhatsApp
4. Customer clicks link → Opens Paystack payment page
5. Customer completes payment on Paystack
6. Paystack webhook confirms payment
7. System notifies customer and vendor

### 3. WhatsApp Messages

**For Payment Link:**
```
To complete your order, please make payment of GHS 25.00 using the secure link below 👇

https://paystack.com/pay/xyz123

Your order will be confirmed automatically once payment is received. 😊

Link expires in 30 minutes.
```

**After Payment Success:**
```
✅ Payment received!

Your order has been confirmed. Thank you for ordering with us! 🎉
```

## Files Created

### 1. `/utils/detectNetwork.js`
- Detects mobile network from phone number
- Returns: `MTN`, `AIRTELTIGO`, `TELECEL`, or `UNKNOWN`

### 2. `/utils/paymentRouter.js`
- Routes payment based on network
- Generates Paystack payment links for non-MTN networks
- Returns payment method and link (if applicable)

### 3. `/migrations/add_payment_link_columns.sql`
- Adds `payment_link`, `payment_link_sent_at`, `paid_at` columns to orders table

## Files Modified

### 1. `/controllers/whatsappController.js`
- Integrated payment router before calling `chargeMomo()`
- Added payment link message flow
- MTN flow remains completely unchanged

### 2. `/routes/payment.js`
- Updated webhook to track payment method (`momo` vs `momo_link`)
- Added `paid_at` timestamp tracking

## Database Schema

```sql
ALTER TABLE orders 
ADD COLUMN IF NOT EXISTS payment_link TEXT,
ADD COLUMN IF NOT EXISTS payment_link_sent_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
```

## Environment Variables

No new environment variables needed. Uses existing:
- `PAYSTACK_SECRET_KEY` (already configured)
- `API_BASE_URL` (defaults to `https://api.delivagh.app`)

## Testing

### Test MTN Flow (Should Work Exactly as Before)
1. Place order with MTN number (024XXXXXXX)
2. Should receive STK push
3. Enter PIN on phone
4. Payment confirmed

### Test AirtelTigo/Telecel Flow (New)
1. Place order with AirtelTigo number (027XXXXXXX) or Telecel (020XXXXXXX)
2. Should receive payment link via WhatsApp
3. Click link → Opens Paystack page
4. Complete payment
5. Receive confirmation message

## Logging

All payment routing decisions are logged:
```
[Payment] Network: AIRTELTIGO Method: payment_link Order: abc123
[payment-link] Generation failed: <error>
[Paystack] Link generated successfully for order: abc123
```

## Error Handling

If payment link generation fails:
```
Sorry, payment link generation failed. Please try again or contact the vendor directly. 🙏
```

## Future Enhancements

### Link Expiry Handling (Not Yet Implemented)
- Cleanup job to mark expired links (30 minutes)
- Allow customers to request fresh links
- Vendor dashboard "Resend Link" button

### Vendor Dashboard Updates (Not Yet Implemented)
- Show payment method: "MTN MoMo (STK)" vs "MoMo Link"
- Display link status: "Pending Link", "Link Expired"
- Add "Resend Link" button for expired/pending links

## Support

- **Paystack Docs**: https://paystack.com/docs/payments/accept-payments/
- **Network Issues**: Confirmed by Paystack support (AirtelTigo/Telecel OTP delivery delays)

## Status

✅ **Implemented and Ready for Testing**
- Network detection
- Payment routing
- Payment link generation
- Webhook handling
- WhatsApp messaging

⏳ **Not Yet Implemented**
- Link expiry cleanup job
- Vendor dashboard updates
- Resend link functionality
