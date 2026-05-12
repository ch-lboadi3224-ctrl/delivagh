# 🚀 Kora Payment Deployment Checklist

## ✅ Step 1: Code Deployment (COMPLETED)
- [x] All files committed to git
- [x] Pushed to GitHub repository
- [x] Railway will auto-deploy from GitHub

**Status:** Code is now deploying to Railway automatically!

---

## ⚠️ Step 2: Database Migration (ACTION REQUIRED)

### Run this SQL in Supabase SQL Editor:

1. Go to: https://supabase.com/dashboard/project/qcgulipchbqqhfntgosm/sql
2. Click "New Query"
3. Copy and paste this SQL:

```sql
-- Add Kora payment columns to orders table
ALTER TABLE orders 
ADD COLUMN IF NOT EXISTS momo_number TEXT,
ADD COLUMN IF NOT EXISTS momo_network TEXT,
ADD COLUMN IF NOT EXISTS kora_reference TEXT;

-- Add comments
COMMENT ON COLUMN orders.momo_number IS 'Customer mobile money number used for payment';
COMMENT ON COLUMN orders.momo_network IS 'Mobile network provider (mtn, telecel, airteltigo)';
COMMENT ON COLUMN orders.kora_reference IS 'Kora transaction reference for payment tracking';

-- Create index for efficient queries on Kora references
CREATE INDEX IF NOT EXISTS idx_orders_kora_reference 
ON orders(kora_reference) 
WHERE kora_reference IS NOT NULL;
```

4. Click "Run" or press Ctrl+Enter
5. Verify success message appears

---

## ✅ Step 3: Verify Environment Variables (ALREADY SET)

According to your task description, these are already set on Railway:
- `KORA_SECRET_KEY=sk_test_bhf1...`
- `KORA_WEBHOOK_URL=https://api.delivagh.app/kora/webhook`

**No action needed** — these were set previously.

---

## 🧪 Step 4: Test the Integration

### Test 1: MTN Payment (Success)
1. Open WhatsApp and message your bot
2. Place an order
3. When asked for MoMo number, send: **0240000000**
4. **Expected:**
   - Message: "💳 A payment prompt has been sent to your MoMo number ending in 0000..."
   - Check Railway logs for: `[Kora] Charge initiated`
5. In sandbox, payment auto-succeeds
6. **Expected:**
   - Webhook log: `[Kora Webhook] Event received: charge.success`
   - WhatsApp message: "✅ Payment confirmed! GHS X.XX received..."

### Test 2: Telecel Payment (Success)
1. Place an order
2. When asked for MoMo number, send: **0200000000**
3. Same flow as MTN test above

### Test 3: AirtelTigo (Should Show Alternatives)
1. Place an order
2. When asked for MoMo number, send: **0270000000**
3. **Expected:**
   - Message: "✅ Order accepted... ⚠️ Please choose a payment method: 1️⃣ Cash on Delivery..."
   - NO Kora charge initiated
   - Existing cash/manual flow continues

### Test 4: MTN Payment (Failure)
1. Place an order
2. When asked for MoMo number, send: **0274611986**
3. **Expected:**
   - Initial message: "💳 A payment prompt has been sent..."
   - Webhook log: `[Kora Webhook] Event received: charge.failed`
   - WhatsApp message: "❌ Your MoMo payment could not be processed..."

---

## 📊 Step 5: Monitor Logs

### Railway Logs to Watch:
```bash
# Payment initiation
[Kora] Phone sanitized: 0240000000 → 233240000000
[Kora] Initiating charge: {...}
[Kora] Charge initiated | order: xxx | network: mtn | auth_model: STK_PROMPT

# Webhook events
[Kora Webhook] Event received: charge.success | ref: DELIVAGH-xxx
[Kora Webhook] Order xxx marked as paid ✅

# WhatsApp controller
[kora] STK push initiated for MTN | ref: xxx
```

### How to Access Railway Logs:
1. Go to Railway dashboard
2. Select your DelivaGH project
3. Click on the service
4. Click "Deployments" tab
5. Click on the latest deployment
6. View logs in real-time

---

## 🔍 Step 6: Verify Database Updates

After a successful test payment, check Supabase:

1. Go to Table Editor → orders
2. Find your test order
3. Verify these columns are populated:
   - `momo_number` = "233240000000"
   - `momo_network` = "mtn"
   - `kora_reference` = "DELIVAGH-[order-id]"
   - `payment_status` = "paid"

---

## ⚠️ Troubleshooting

### Issue: "Column does not exist" error
**Solution:** Run the database migration SQL (Step 2)

### Issue: Webhook signature validation fails
**Symptoms:** Log shows `[Kora Webhook] Invalid signature — rejected`
**Solution:** 
- Verify `KORA_SECRET_KEY` is correct in Railway
- Check Kora dashboard webhook configuration

### Issue: Payment not marked as paid
**Check:**
1. Railway logs for webhook receipt
2. Kora dashboard for webhook delivery status
3. Verify `KORA_WEBHOOK_URL` is correct

### Issue: "Cannot read property 'transaction_reference'"
**Solution:** Check Railway logs for Kora API errors during charge initiation

---

## 🎯 Success Criteria

✅ **Deployment Successful When:**
- [ ] Railway deployment shows "Success" status
- [ ] Database migration completed without errors
- [ ] MTN test payment completes successfully
- [ ] Telecel test payment completes successfully
- [ ] AirtelTigo shows alternatives (no Kora charge)
- [ ] Webhook events received and processed
- [ ] WhatsApp confirmations sent
- [ ] Database columns populated correctly

---

## 📞 Kora Sandbox Test Numbers

**Ghana (GHS):**
- ✅ **Success:** 233240000000 (OTP: 123456, PIN: 1234)
- ❌ **Failure:** 233274611986 (OTP: 123456, PIN: 1234)

**Format for WhatsApp:**
- MTN Success: `0240000000`
- MTN Failure: `0274611986`
- Telecel Success: `0200000000`
- AirtelTigo: `0270000000`

---

## 🔄 Rollback Plan (If Needed)

If critical issues arise:

1. **Quick Rollback:**
   ```bash
   cd delivagh
   git revert HEAD
   git push origin main
   ```

2. **Manual Rollback:**
   - In `utils/paymentRouter.js`: Remove `// PAYSTACK_DISABLED:` comments
   - In `controllers/whatsappController.js`: Remove `// PAYSTACK_DISABLED:` comments
   - Comment out Kora code
   - Commit and push

3. **Database:** No rollback needed (new columns don't break existing functionality)

---

## 📝 Next Steps After Successful Testing

1. **Monitor for 24-48 hours:**
   - Watch payment success rates
   - Monitor webhook delivery
   - Check for any error patterns

2. **Prepare for Production:**
   - Get live Kora API key
   - Update `KORA_SECRET_KEY` in Railway
   - Remove/update OTP auto-submit code
   - Register webhook in Kora production dashboard

3. **Documentation:**
   - Update team on new payment flow
   - Document any issues encountered
   - Share test results

---

## 🎉 Deployment Status

**Current Status:** Code deployed to Railway ✅

**Waiting on:** Database migration (Step 2)

**Next Action:** Run SQL in Supabase, then test!
