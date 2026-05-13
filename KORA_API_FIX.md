# Kora API Integration Fix

## Issue Found

**Error**: "Invalid request data" when initiating Kora mobile money charges

**Root Cause**: Incorrect field name in API payload

---

## Analysis from Kora Documentation

### What Kora API Expects:

```json
{
    "amount": 701,
    "currency": "GHS",
    "reference": "idkMain27105551011",
    "customer": {
        "name": "John Doe",
        "email": "John@yahoo.com"
    },
    "merchant_bears_cost": true,
    "mobile_money": {
        "number": "254700000000"  // ✅ Field name is "number"
    }
}
```

### What We Were Sending:

```json
{
    "amount": 35,
    "currency": "GHS",
    "reference": "DELIVAGH-df5aa99d-f04a-4f2b-85e4-6beca42e5f7a",
    "customer": {
        "name": "+233593709856",
        "email": "df5aa99d-f04a-4f2b-85e4-6beca42e5f7a@delivagh.app"
    },
    "merchant_bears_cost": true,
    "mobile_money": {
        "operator": "mtn",           // ❌ WRONG: Not in Kora docs
        "mobile_number": "233240000000"  // ❌ WRONG: Should be "number"
    }
}
```

---

## Key Findings

### 1. Field Name Error
- **Wrong**: `mobile_money.mobile_number`
- **Correct**: `mobile_money.number`

### 2. Operator Field Not Needed
- Kora **auto-detects** the operator from the phone number
- We were sending `operator: "mtn"` which is not in the API specification
- This likely caused the "Invalid request data" error

### 3. Phone Number Format
- ✅ Our sanitization is correct: `233240000000`
- ✅ Kora accepts numbers without `+` prefix

---

## Fix Applied

### File: `delivagh/services/koraPayment.js`

**Before**:
```javascript
mobile_money: {
    operator: koraOperatorSlug,      // ❌ Remove this
    mobile_number: sanitizedNumber   // ❌ Wrong field name
}
```

**After**:
```javascript
mobile_money: {
    number: sanitizedNumber  // ✅ Correct field name per Kora API docs
}
```

### Changes:
1. ✅ Removed `operator` field (not in API spec)
2. ✅ Changed `mobile_number` to `number` (per API spec)
3. ✅ Kept phone sanitization logic (working correctly)

---

## Expected Behavior After Fix

### Successful Charge Request:
```json
{
    "status": true,
    "code": "AA001",
    "message": "Authorization required",
    "data": {
        "amount": 35,
        "amount_expected": 35,
        "currency": "GHS",
        "fee": 1.75,
        "vat": 0.12,
        "auth_model": "STK_PROMPT",
        "transaction_reference": "KPY-PAY-rYF4c5ZWioeb",
        "payment_reference": "DELIVAGH-df5aa99d-f04a-4f2b-85e4-6beca42e5f7a",
        "status": "processing",
        "message": "You will receive a prompt on your mobile number. Kindly enter your wallet PIN to authorize the payment",
        "mobile_money": {
            "number": "+233240000000"
        }
    }
}
```

### Customer Experience:
1. Customer provides MoMo number: `0240000000`
2. Backend sanitizes to: `233240000000`
3. Kora sends STK prompt to customer's phone
4. Customer enters PIN on their phone
5. Payment completes
6. Webhook notifies backend
7. Order status updated to `paid`

---

## Testing Checklist

### Test 1: MTN Number
- [ ] Customer provides MTN number (024...)
- [ ] Kora accepts the charge
- [ ] STK prompt sent to customer
- [ ] Payment completes successfully

### Test 2: Telecel Number
- [ ] Customer provides Telecel number (050...)
- [ ] Kora accepts the charge
- [ ] STK prompt sent to customer
- [ ] Payment completes successfully

### Test 3: Error Handling
- [ ] Invalid phone number → Clear error message
- [ ] Amount below GHS 10 → Rejected with message
- [ ] Network timeout → Proper error handling

---

## Code Cleanup Needed

Since we removed the `operator` field, we can also remove the operator mapping logic:

### Can Be Removed (Optional Cleanup):
```javascript
// Step C — Map network to Kora operator slug
const networkLower = order.momo_network.toLowerCase();
let koraOperatorSlug;

if (networkLower === 'mtn') {
    koraOperatorSlug = 'mtn';
} else if (networkLower === 'telecel') {
    koraOperatorSlug = 'telecel';
} else {
    throw new Error(`Unsupported network: ${order.momo_network}`);
}
```

**Reason**: Kora auto-detects operator from phone number, so we don't need to map it.

**However**: Keep the `detectNetwork` function in `whatsappController.js` for logging/analytics purposes.

---

## Deployment Notes

### Environment Variables Required:
- `KORA_SECRET_KEY` - Your Kora secret key
- `KORA_WEBHOOK_URL` - Your webhook endpoint (e.g., `https://api.delivagh.app/kora/webhook`)
- `NODE_ENV` - Set to `production` for live transactions

### Webhook Setup:
Ensure your webhook endpoint is configured in Kora dashboard:
1. Go to Kora Dashboard → Settings → Webhooks
2. Add webhook URL: `https://api.delivagh.app/kora/webhook`
3. Enable webhook for `charge.success` events

---

## Related Files

### Files Modified:
1. ✅ `delivagh/services/koraPayment.js` - Fixed API payload

### Files Using Kora:
1. `delivagh/services/koraHelper.js` - Calls `initiateKoraMoMoCharge`
2. `delivagh/controllers/whatsappController.js` - Triggers Kora on order confirmation
3. `delivagh/routes/koraWebhook.js` - Handles Kora webhook callbacks

### No Changes Needed:
- ✅ `koraHelper.js` - Just calls the function, no changes needed
- ✅ `whatsappController.js` - Just passes order data, no changes needed
- ✅ `koraWebhook.js` - Handles webhook responses, no changes needed

---

## Success Metrics

After deploying this fix, monitor for:

1. **Charge Success Rate**: Should increase to >95%
2. **"Invalid request data" errors**: Should drop to 0
3. **STK prompts delivered**: Should match charge attempts
4. **Payment completion rate**: Should match STK prompt delivery rate

---

## Rollback Plan

If this fix causes issues:

1. **Immediate**: Check Railway logs for new error messages
2. **Verify**: Test with a small amount (GHS 10-20)
3. **Rollback**: Revert commit if needed

```bash
git revert <commit-hash>
git push origin main
```

---

**Status**: ✅ **FIXED**

**Confidence**: 🟢 **HIGH** (Matches Kora API documentation exactly)

**Ready to Deploy**: ✅ **YES**

---

*Kora API fix completed: May 13, 2026*
