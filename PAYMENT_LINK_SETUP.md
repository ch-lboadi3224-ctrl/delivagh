# Payment Link Fallback - Setup Guide

## ✅ What's Been Deployed

The payment link fallback system is now live on Railway. Here's what was implemented:

### Code Changes
1. ✅ Network detection utility (`utils/detectNetwork.js`)
2. ✅ Payment router (`utils/paymentRouter.js`)
3. ✅ WhatsApp controller integration (2 locations updated)
4. ✅ Webhook handler updated to track payment method
5. ✅ Documentation created

### What Works Now
- **MTN customers**: Continue using STK push (no changes)
- **AirtelTigo/Telecel customers**: Receive payment link via WhatsApp

## 🔧 Required Setup Steps

### Step 1: Run Database Migration

You need to add 3 new columns to the `orders` table in Supabase:

1. Go to **Supabase Dashboard** → Your Project → **SQL Editor**
2. Run this SQL:

```sql
-- Add payment link columns to orders table
ALTER TABLE orders 
ADD COLUMN IF NOT EXISTS payment_link TEXT,
ADD COLUMN IF NOT EXISTS payment_link_sent_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

-- Add comments
COMMENT ON COLUMN orders.payment_link IS 'Paystack payment link URL for non-MTN networks';
COMMENT ON COLUMN orders.payment_link_sent_at IS 'When payment link was sent to customer';
COMMENT ON COLUMN orders.paid_at IS 'When payment was confirmed';

-- Create index for efficient queries
CREATE INDEX IF NOT EXISTS idx_orders_payment_link_status 
ON orders(payment_status, payment_link_sent_at) 
WHERE payment_status = 'pending_link';
```

3. Click **Run** to execute

### Step 2: Verify Environment Variables

Check that these are set in Railway:
- ✅ `PAYSTACK_SECRET_KEY` (already configured)
- ✅ `API_BASE_URL` (should be `https://api.delivagh.app`)

If `API_BASE_URL` is not set, add it:
1. Go to Railway → Your Project → Variables
2. Add: `API_BASE_URL=https://api.delivagh.app`

### Step 3: Test the System

#### Test MTN (Should Work as Before)
1. Place an order
2. Enter MTN number: `0244123456`
3. Should receive STK push on phone
4. Enter PIN
5. Payment confirmed ✅

#### Test AirtelTigo (New Flow)
1. Place an order
2. Enter AirtelTigo number: `0271234567`
3. Should receive WhatsApp message with payment link
4. Click link → Opens Paystack payment page
5. Complete payment
6. Receive confirmation message ✅

#### Test Telecel (New Flow)
1. Place an order
2. Enter Telecel number: `0201234567`
3. Should receive WhatsApp message with payment link
4. Click link → Opens Paystack payment page
5. Complete payment
6. Receive confirmation message ✅

## 📊 Monitoring

### Check Railway Logs

Look for these log messages:

**Payment Routing:**
```
[Payment] Network: MTN Method: stk_push Order: abc123
[Payment] Network: AIRTELTIGO Method: payment_link Order: def456
[Payment] Network: TELECEL Method: payment_link Order: ghi789
```

**Payment Link Generation:**
```
[Paystack] Link generated successfully for order: abc123
```

**Webhook Confirmation:**
```
Order marked as paid: abc123 amount GHS: 25.00 method: momo_link
```

### Check Supabase Orders Table

After a successful payment link transaction, you should see:
- `payment_status`: `paid`
- `payment_method`: `momo` (for MTN) or `momo_link` (for AirtelTigo/Telecel)
- `payment_link`: The Paystack URL (for non-MTN)
- `payment_link_sent_at`: Timestamp when link was sent
- `paid_at`: Timestamp when payment was confirmed
- `paystack_reference`: Paystack transaction reference

## 🐛 Troubleshooting

### Issue: Payment link not generated
**Check:**
1. Railway logs for `[payment-link] Generation failed: <error>`
2. Verify `PAYSTACK_SECRET_KEY` is correct
3. Check Paystack API status: https://status.paystack.com/

### Issue: Webhook not firing
**Check:**
1. Paystack Dashboard → Settings → Webhooks
2. Verify webhook URL: `https://api.delivagh.app/payment/webhook`
3. Check webhook logs in Paystack dashboard

### Issue: Customer not receiving link
**Check:**
1. Railway logs for WhatsApp send confirmation
2. Verify customer phone number format
3. Check Twilio logs for message delivery

## 📈 Next Steps (Optional Enhancements)

These features are NOT yet implemented but can be added later:

### 1. Link Expiry Cleanup Job
- Automatically mark links as expired after 30 minutes
- Send customer option to request fresh link

### 2. Vendor Dashboard Updates
- Show payment method in orders table
- Add "Resend Link" button for pending/expired links
- Display link status badges

### 3. Customer Link Resend
- Allow customers to reply "YES" to get a fresh link
- Track link resend attempts

## 🎯 Success Criteria

✅ MTN customers can pay via STK push (existing flow works)
✅ AirtelTigo customers receive payment link and can complete payment
✅ Telecel customers receive payment link and can complete payment
✅ Webhook confirms payments and notifies customer + vendor
✅ Orders are marked as paid with correct payment method

## 📞 Support

If you encounter issues:
1. Check Railway logs first
2. Check Supabase orders table
3. Check Paystack dashboard for transaction details
4. Review `PAYMENT_LINK_FALLBACK.md` for technical details

---

**Status**: ✅ Deployed to Railway, waiting for database migration
