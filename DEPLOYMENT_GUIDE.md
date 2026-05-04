# MoMo Payment Flow - Deployment Guide

## Prerequisites

- Access to Supabase SQL Editor
- Access to Railway environment variables
- Access to Paystack dashboard
- PAYSTACK_SECRET_KEY (from Paystack dashboard)

## Step-by-Step Deployment

### 1. Database Migration

Run the SQL migration in Supabase SQL Editor:

```bash
# File: supabase_momo_session_columns.sql
```

This adds columns to support MoMo payment flow:

**customer_sessions table:**
- `pending_order_id` (UUID) - Tracks order awaiting payment
- `momo_number` (TEXT) - Temporarily stores MoMo number
- `momo_network` (TEXT) - Stores network provider (mtn/tgo/att)

**businesses table:**
- `subaccount_code` (TEXT) - Paystack subaccount for split payments (optional)

**Verification:**
```sql
-- Check customer_sessions columns
SELECT column_name, data_type 
FROM information_schema.columns 
WHERE table_name = 'customer_sessions' 
AND column_name IN ('pending_order_id', 'momo_number', 'momo_network');

-- Check businesses column
SELECT column_name, data_type 
FROM information_schema.columns 
WHERE table_name = 'businesses' 
AND column_name = 'subaccount_code';
```

Expected output: 4 rows total (3 from customer_sessions, 1 from businesses)

### 2. Environment Variables

Add to Railway (or your deployment platform):

```env
PAYSTACK_SECRET_KEY=sk_live_your_secret_key_here
```

**For testing, use test key:**
```env
PAYSTACK_SECRET_KEY=sk_test_your_test_key_here
```

**Verification:**
```bash
# In Railway dashboard, check Environment Variables tab
# Ensure PAYSTACK_SECRET_KEY is set and not empty
```

### 3. Paystack Webhook Configuration

1. Go to Paystack Dashboard → Settings → Webhooks
2. Add webhook URL:
   ```
   https://api.delivagh.app/payment/webhook
   ```
3. Ensure these events are enabled:
   - ✅ `charge.success`
   - ✅ `charge.failed`

**Verification:**
- Send a test webhook from Paystack dashboard
- Check Railway logs for: `Paystack webhook event: charge.success`

### 4. Deploy Code

Push changes to your repository:

```bash
git add .
git commit -m "Implement Paystack MoMo direct charge"
git push origin main
```

Railway will automatically deploy.

**Verification:**
```bash
# Check Railway logs for successful deployment
# Look for: "Server running on port 3000"
```

### 5. Test the Flow

#### Test Mode (Recommended First)

1. **Create a test order with MoMo payment:**
   - Use WhatsApp bot to place an order
   - Select "MoMo" as payment method

2. **Accept order from dashboard:**
   - Log in to vendor dashboard
   - Click "Accept" on the pending order

3. **Customer receives message:**
   ```
   Your order has been accepted! 🎉
   To complete your order, please reply with your MoMo number so we can send you a payment prompt.
   ```

4. **Send test MoMo number:**
   - MTN: `0244123456`
   - Telecel: `0201234567`
   - AirtelTigo: `0261234567`

5. **Bot detects network and initiates charge:**
   ```
   We've sent a payment prompt to 0244123456. Enter your MoMo PIN to confirm payment 🔐. This may take a moment.
   ```

6. **Check Paystack dashboard:**
   - Go to Transactions
   - Look for the charge with status "pending" or "success"

7. **Webhook fires:**
   - Customer receives: "Payment received ✅ Your vendor has been notified..."
   - Vendor receives: "💰 Payment of GHS X.XX received for order #..."

#### Production Mode

1. Switch to live Paystack key in Railway
2. Test with real MoMo number
3. Complete actual payment with MoMo PIN

### 6. Monitoring

**Check Railway Logs:**
```bash
# Look for these log patterns:

# Order acceptance
[momo-flow] Set session to awaiting_momo_number for order: {orderId}

# Network detection
[momo-flow] Customer sent MoMo number: 0244123456, detected network: mtn

# Subaccount handling
[momo-flow] Vendor subaccount: SA_xxxxx (or 'none (will use main account)')

# Charge initiation
[paystack-momo] Charging: { email, amountPesewas, phone233, network, orderId, hasSubaccount: true/false }
[paystack-momo] Using vendor subaccount: SA_xxxxx (or 'No subaccount - charging to main account')
[paystack-momo] Response: { status: true, ... }

# Webhook processing
Paystack webhook event: charge.success
Order marked as paid: {orderId} amount GHS: {amount}
[webhook] Vendor notified: {vendorPhone}
```

**Check Supabase:**
```sql
-- Verify order payment status
SELECT id, payment_status, paystack_reference, total_amount
FROM orders
WHERE payment_method = 'momo'
ORDER BY created_at DESC
LIMIT 10;

-- Check session states (should be cleared after payment)
SELECT customer_phone, checkout_phase, pending_order_id, momo_number
FROM customer_sessions
WHERE checkout_phase LIKE '%momo%';

-- Check vendor subaccounts
SELECT name, subaccount_code
FROM businesses
WHERE subaccount_code IS NOT NULL;
```

### 7. Troubleshooting

#### Issue: Network not detected

**Symptoms:** Customer gets "Sorry, we couldn't detect your network" even for valid numbers

**Solution:**
1. Check logs for: `[momo-flow] Customer sent MoMo number: X, detected network: null`
2. Verify number format matches Ghana prefixes
3. Test with `test_momo_detection.js`:
   ```bash
   node test_momo_detection.js
   ```

#### Issue: Charge fails

**Symptoms:** Customer gets "Sorry, we couldn't process your payment"

**Solution:**
1. Check logs for: `[paystack-momo] Error: ...`
2. Common causes:
   - Invalid Paystack secret key
   - Insufficient balance in test account
   - Network provider issues
   - Invalid phone number format
3. Verify Paystack API response in logs

#### Issue: Webhook not firing

**Symptoms:** Payment succeeds but customer/vendor not notified

**Solution:**
1. Check Paystack dashboard → Webhooks → Logs
2. Verify webhook URL is correct
3. Check Railway logs for: `Invalid Paystack webhook signature`
4. Ensure raw body middleware is before express.json():
   ```javascript
   app.use('/payment/webhook', express.raw({ type: 'application/json' }));
   app.use(express.json());
   ```

#### Issue: Duplicate webhooks

**Symptoms:** Customer receives multiple payment notifications

**Solution:**
- Already handled in code - checks `payment_status === 'paid'` before processing
- Logs: `Order already paid — skipping duplicate webhook`

### 8. Rollback Plan

If issues occur in production:

1. **Disable MoMo payments temporarily:**
   ```javascript
   // In notifyCustomer(), change:
   if (paymentMethod === 'momo') {
       // Temporarily use payment link instead
       message = 'Your order has been accepted! Please pay here: [link]';
   }
   ```

2. **Revert database changes:**
   ```sql
   ALTER TABLE customer_sessions 
   DROP COLUMN IF EXISTS pending_order_id,
   DROP COLUMN IF EXISTS momo_number,
   DROP COLUMN IF EXISTS momo_network;
   
   -- Note: Keep subaccount_code in businesses table as it doesn't affect existing functionality
   ```

3. **Revert code:**
   ```bash
   git revert HEAD
   git push origin main
   ```

## Vendor Subaccount Setup

### Adding Subaccount Codes

Vendors can have their Paystack subaccount codes added to receive split payments:

1. **Get subaccount code from Paystack:**
   - Vendor creates subaccount in Paystack dashboard
   - Copy subaccount code (format: `ACCT_xxxxx` or `SA_xxxxx`)

2. **Add to database:**
   ```sql
   UPDATE businesses 
   SET subaccount_code = 'SA_xxxxx'
   WHERE name = 'Vendor Business Name';
   ```

3. **Verify:**
   ```sql
   SELECT name, subaccount_code 
   FROM businesses 
   WHERE name = 'Vendor Business Name';
   ```

### Subaccount Benefits

- **Automatic splits:** Payment automatically goes to vendor's account
- **Fee handling:** Vendor bears Paystack fees (not platform)
- **Transparent:** Vendor sees transactions in their Paystack dashboard
- **Optional:** If missing, payment goes to main account (no disruption)

### Testing Subaccounts

1. Add test subaccount code to a test business
2. Place order with that business
3. Complete MoMo payment
4. Check logs for: `[paystack-momo] Using vendor subaccount: SA_xxxxx`
5. Verify split in Paystack dashboard

## Success Criteria

✅ Database migration completed without errors  
✅ Environment variables set in Railway  
✅ Paystack webhook configured and verified  
✅ Test order flow completes successfully  
✅ Customer receives payment prompt  
✅ Webhook fires and updates order status  
✅ Customer and vendor receive notifications  
✅ No errors in Railway logs  

## Support Contacts

- **Paystack Support:** support@paystack.com
- **Paystack Docs:** https://paystack.com/docs/
- **Railway Support:** https://railway.app/help

## Next Steps

After successful deployment:

1. Monitor first 10-20 transactions closely
2. Collect user feedback on payment experience
3. Optimize error messages based on common issues
4. Consider adding retry logic for failed charges
5. Implement payment analytics dashboard
