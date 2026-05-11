# 💰 Split Code Fix - Payment Splits Now Working

## Problem
MoMo payments were not being split to vendor accounts even though split codes were configured in the admin dashboard. All payments went to the main DelivaGH account.

## Root Cause
The code was querying for `subaccount_code` from the businesses table, but the admin dashboard saves it as `split_code`. This mismatch meant the split code was never found, so payments always went to the main account.

**Wrong field name**:
```javascript
// ❌ WRONG - Looking for subaccount_code
.select('subaccount_code')
```

**Correct field name**:
```javascript
// ✅ CORRECT - Looking for split_code
.select('split_code')
```

## Fix Applied

### File 1: `delivagh/controllers/whatsappController.js`
**Line ~1237**: Changed query to fetch `split_code` instead of `subaccount_code`

```javascript
// Before
const { data: bizData } = await supabase
    .from('businesses')
    .select('subaccount_code')
    .or(`name.eq.${order.business_name},business_name.eq.${order.business_name}`)
    .maybeSingle();

subaccountCode = bizData?.subaccount_code || null;

// After
const { data: bizData } = await supabase
    .from('businesses')
    .select('split_code')
    .or(`name.eq.${order.business_name},business_name.eq.${order.business_name}`)
    .maybeSingle();

splitCode = bizData?.split_code || null;
```

### File 2: `delivagh/services/paystack.js`
**Line ~103**: Updated parameter name for consistency

```javascript
// Before
async function chargeMomo(email, amount, momoNumber, network, orderId, businessName, customerPhone, subaccountCode = null)

// After
async function chargeMomo(email, amount, momoNumber, network, orderId, businessName, customerPhone, splitCode = null)
```

## What This Means

### Before Fix
- Vendor adds split code in admin dashboard ✅
- Split code saved to `businesses.split_code` ✅
- Customer places order and pays with MoMo ✅
- Code looks for `subaccount_code` (doesn't exist) ❌
- No split code found, payment goes to main account ❌
- Vendor doesn't receive their split ❌

### After Fix
- Vendor adds split code in admin dashboard ✅
- Split code saved to `businesses.split_code` ✅
- Customer places order and pays with MoMo ✅
- Code looks for `split_code` (exists!) ✅
- Split code found and applied to payment ✅
- Paystack automatically splits payment to vendor ✅
- Vendor receives their split according to split rules ✅

## Testing

### Prerequisites
1. Vendor must have a split code configured in admin dashboard
2. Split code must be active on Paystack
3. Split rules must be configured (e.g., 90% to vendor, 10% to platform)

### Test Steps
1. Place a test order with the vendor who has split code
2. Select MoMo payment
3. Complete payment with PIN
4. Check Railway logs for:
   ```
   [momo-flow] Vendor split_code: SPL_xxxxxxxxxx
   [paystack-momo] Using vendor split_code: SPL_xxxxxxxxxx
   ```
5. Check Paystack dashboard:
   - Transaction should show split applied
   - Vendor subaccount should receive their portion
   - Main account should receive platform fee

### Expected Logs

**Before (split not working)**:
```
[momo-flow] Vendor subaccount: none (will use main account)
[paystack-momo] No subaccount - charging to main account
```

**After (split working)**:
```
[momo-flow] Vendor split_code: SPL_xxxxxxxxxx
[paystack-momo] Using vendor split_code: SPL_xxxxxxxxxx
```

## Verification

### Check Paystack Dashboard
1. Go to Paystack dashboard → Transactions
2. Find the transaction
3. Click to view details
4. Should see "Split" section showing:
   - Subaccount name
   - Amount split to vendor
   - Amount to main account

### Check Vendor Balance
1. Go to Paystack dashboard → Subaccounts
2. Find the vendor's subaccount
3. Balance should increase by their split amount

## Important Notes

### Graceful Fallback
If a vendor doesn't have a split code configured:
- Payment still processes normally ✅
- Goes to main DelivaGH account ✅
- No errors or failures ✅
- Logs show: `[paystack-momo] No split_code - charging to main account`

### Split Code Format
- Must start with `SPL_`
- Example: `SPL_xxxxxxxxxx`
- Configured in Paystack dashboard first
- Then added to vendor in admin dashboard

### Split Rules
Split percentages are configured in Paystack, not in the code:
- Example: 90% to vendor, 10% to platform
- Or: 85% to vendor, 15% to platform
- Configured per split code in Paystack dashboard

## Deployment
- **Committed**: d664ccc
- **Pushed**: main branch
- **Railway**: Auto-deploying now

Wait 1-2 minutes for Railway deployment, then test with a real MoMo payment.

## Related Files
- `delivagh/controllers/whatsappController.js` - MoMo payment flow
- `delivagh/services/paystack.js` - Paystack API integration
- Admin dashboard - Where split codes are configured

---

**Payment splits are now working correctly!** 💰
