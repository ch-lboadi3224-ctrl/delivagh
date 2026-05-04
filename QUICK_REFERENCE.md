# MoMo Payment - Quick Reference Card

## 🚀 Quick Start

### Deploy in 5 Steps
1. Run `supabase_momo_session_columns.sql` in Supabase
2. Add `PAYSTACK_SECRET_KEY` to Railway
3. Configure webhook in Paystack: `https://api.delivagh.app/payment/webhook`
4. Push code to deploy
5. Test with test key first, then switch to live

### Test Locally
```bash
node test_momo_detection.js  # Should show: 20 passed, 0 failed
```

## 📱 Network Prefixes

| Network | Code | Prefixes |
|---------|------|----------|
| MTN | `mtn` | 024, 054, 055, 059, 025, 053 |
| Telecel | `tgo` | 020, 050 |
| AirtelTigo | `att` | 026, 056, 027, 057 |

## 🔄 Payment Flow States

```
awaiting_momo_number → awaiting_momo_network → processing_momo_payment → [cleared]
```

## 🔍 Key Functions

### Detect Network
```javascript
const { detectMomoNetwork } = require('./services/paystack');
const network = detectMomoNetwork('0244123456'); // Returns: 'mtn'
```

### Normalize Phone
```javascript
const { normalizePhoneTo233 } = require('./services/paystack');
const phone = normalizePhoneTo233('0244123456'); // Returns: '233244123456'
```

### Charge MoMo
```javascript
const { chargeMomo } = require('./services/paystack');
const result = await chargeMomo(email, amount, momoNumber, network, orderId, businessName, customerPhone);
```

## 📊 Database Queries

### Check Pending Payments
```sql
SELECT customer_phone, checkout_phase, pending_order_id, momo_number
FROM customer_sessions
WHERE checkout_phase LIKE '%momo%';
```

### Check Recent MoMo Orders
```sql
SELECT id, payment_status, paystack_reference, total_amount, created_at
FROM orders
WHERE payment_method = 'momo'
ORDER BY created_at DESC
LIMIT 10;
```

### Verify Migration
```sql
SELECT column_name FROM information_schema.columns 
WHERE table_name = 'customer_sessions' 
AND column_name IN ('pending_order_id', 'momo_number', 'momo_network');
```

## 🐛 Debug Commands

### Check Logs (Railway)
```bash
# Look for these patterns:
[momo-flow]        # Payment flow events
[paystack-momo]    # Paystack API calls
[webhook]          # Webhook processing
```

### Test Network Detection
```bash
node test_momo_detection.js
```

### Verify Webhook Signature
```javascript
const crypto = require('crypto');
const hash = crypto.createHmac('sha512', PAYSTACK_SECRET_KEY)
    .update(rawBody)
    .digest('hex');
console.log(hash === req.headers['x-paystack-signature']);
```

## ⚠️ Common Issues

| Issue | Solution |
|-------|----------|
| Network not detected | Check prefix matches table above |
| Charge fails | Verify PAYSTACK_SECRET_KEY is set |
| Webhook not firing | Check Paystack dashboard → Webhooks → Logs |
| Duplicate notifications | Already handled - checks payment_status |

## 📝 Log Patterns

### Success Flow
```
[momo-flow] Set session to awaiting_momo_number for order: abc123
[momo-flow] Customer sent MoMo number: 0244123456, detected network: mtn
[paystack-momo] Charging: { ... }
[paystack-momo] Response: { status: true, ... }
Paystack webhook event: charge.success
Order marked as paid: abc123 amount GHS: 50.00
[webhook] Vendor notified: whatsapp:+233244123456
```

### Error Flow
```
[momo-flow] Network not detected, asking for confirmation
[paystack-momo] Error: Invalid amount
[webhook] Invalid Paystack webhook signature — rejected
```

## 🧪 Test Numbers (Test Mode)

```
MTN:       0244123456
Telecel:   0201234567
AirtelTigo: 0261234567
```

## 🔐 Environment Variables

```env
# Required
PAYSTACK_SECRET_KEY=sk_live_...  # or sk_test_... for testing

# Already configured
META_PHONE_NUMBER_ID=...
META_ACCESS_TOKEN=...
SUPABASE_URL=...
SUPABASE_KEY=...
```

## 📞 API Endpoints

### Paystack Charge
```
POST https://api.paystack.co/charge
Authorization: Bearer {PAYSTACK_SECRET_KEY}
Content-Type: application/json

{
  "email": "233244123456@delivagh.com",
  "amount": 5000,  // 50.00 GHS in pesewas
  "currency": "GHS",
  "mobile_money": {
    "phone": "233244123456",
    "provider": "mtn"
  },
  "metadata": {
    "order_id": "abc123",
    "business_name": "Test Business",
    "customer_phone": "whatsapp:+233244123456"
  }
}
```

### Webhook
```
POST https://api.delivagh.app/payment/webhook
x-paystack-signature: {hmac_sha512_signature}
Content-Type: application/json

{
  "event": "charge.success",
  "data": {
    "reference": "...",
    "amount": 5000,
    "metadata": { ... }
  }
}
```

## 📚 Documentation Files

- `MOMO_PAYMENT_FLOW.md` - Complete technical flow
- `DEPLOYMENT_GUIDE.md` - Step-by-step deployment
- `IMPLEMENTATION_SUMMARY.md` - Overview and specs
- `QUICK_REFERENCE.md` - This file

## 🎯 Success Checklist

- [ ] Database migration completed
- [ ] Environment variable set
- [ ] Webhook configured in Paystack
- [ ] Test mode works
- [ ] Live mode works
- [ ] Customer receives payment prompt
- [ ] Vendor receives payment notification
- [ ] No errors in logs

## 🆘 Emergency Contacts

- **Paystack Support:** support@paystack.com
- **Paystack Docs:** https://paystack.com/docs/
- **Paystack Status:** https://status.paystack.com/

## 💡 Pro Tips

1. Always test with `sk_test_...` key first
2. Monitor Paystack dashboard during first transactions
3. Check Railway logs in real-time during testing
4. Keep webhook URL in sync between environments
5. Use test_momo_detection.js to verify changes

---

**Last Updated:** May 2026  
**Version:** 1.0.0  
**Status:** Production Ready ✅
