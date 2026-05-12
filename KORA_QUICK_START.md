# Kora Integration — Quick Start

## 🚀 Deploy Now

### 1. Run Database Migration
```sql
-- Copy/paste into Supabase SQL Editor
ALTER TABLE orders 
ADD COLUMN IF NOT EXISTS momo_number TEXT,
ADD COLUMN IF NOT EXISTS momo_network TEXT,
ADD COLUMN IF NOT EXISTS kora_reference TEXT;

CREATE INDEX IF NOT EXISTS idx_orders_kora_reference 
ON orders(kora_reference) 
WHERE kora_reference IS NOT NULL;
```

### 2. Verify Environment Variables (Railway)
Already set per task description:
```bash
KORA_SECRET_KEY=sk_test_bhf1...
KORA_WEBHOOK_URL=https://api.delivagh.app/kora/webhook
```

### 3. Deploy
```bash
git add .
git commit -m "Migrate to Kora payment gateway"
git push
```

---

## 🧪 Test Immediately

### Test MTN Payment
1. Send WhatsApp message to bot
2. Place an order
3. When asked for MoMo number, send: **0240000000**
4. Check phone for STK prompt
5. Enter PIN: **1234**
6. Verify payment confirmation received

### Test Telecel Payment
1. Place an order
2. When asked for MoMo number, send: **0200000000**
3. Same flow as MTN

### Test AirtelTigo (Should Show Alternatives)
1. Place an order
2. When asked for MoMo number, send: **0270000000**
3. Should receive: "⚠️ Please choose a payment method: 1️⃣ Cash on Delivery..."

---

## 📊 Monitor Logs

Watch for these log prefixes:
- `[Kora]` — Payment initiation
- `[Kora Webhook]` — Webhook events
- `[kora]` — WhatsApp controller handling

---

## 🔄 Rollback (If Needed)

1. In `utils/paymentRouter.js`:
   - Remove `// PAYSTACK_DISABLED:` comments
   - Comment out Kora code

2. In `controllers/whatsappController.js`:
   - Remove `// PAYSTACK_DISABLED:` comments
   - Comment out `kora_stk` branch

3. Redeploy

---

## 📞 Kora Sandbox Test Numbers

**Ghana (GHS):**
- ✅ Success: **233240000000** (OTP: 123456, PIN: 1234)
- ❌ Failure: **233274611986** (OTP: 123456, PIN: 1234)

---

## ✅ What Changed

| Network | Before (Paystack) | After (Kora) |
|---------|-------------------|--------------|
| MTN | STK push | STK push ✅ |
| Telecel | Payment link | STK push ✅ |
| AirtelTigo | Cash alternatives | Cash alternatives (unchanged) |

---

## 🎯 Key Files

**Created:**
- `services/koraPayment.js` — Core payment logic
- `routes/koraWebhook.js` — Webhook handler
- `migrations/add_kora_payment_columns.sql` — Database schema

**Modified:**
- `utils/paymentRouter.js` — Routes MTN & Telecel to Kora
- `controllers/whatsappController.js` — Handles `kora_stk` method
- `index.js` — Registers webhook route

**Preserved:**
- All Paystack code (commented with `// PAYSTACK_DISABLED:`)

---

## 🔐 Production Checklist

- [ ] Run migration in production Supabase
- [ ] Update `KORA_SECRET_KEY` to live key
- [ ] Register webhook in Kora dashboard
- [ ] Test with real phone numbers
- [ ] Monitor webhook events
- [ ] Update OTP handling (remove sandbox auto-submit)

---

## 📖 Full Documentation

See `KORA_MIGRATION_SUMMARY.md` for complete details.
