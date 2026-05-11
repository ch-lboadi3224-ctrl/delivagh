# 🔍 Test Split Code - Debugging Guide

## What I Just Deployed
Enhanced logging to see exactly what's happening with the split_code. This will help us figure out why the split isn't being applied.

## Test Now
1. Wait 1-2 minutes for Railway deployment to complete
2. Place a new test order with MoMo payment
3. Complete the payment
4. Check Railway logs immediately

## What to Look For in Logs

### Step 1: Business Name
```
[momo-flow] Fetching split_code for business: [BUSINESS_NAME]
```
**Check**: Is this the correct business name from your admin dashboard?

### Step 2: Database Query Result
```
[momo-flow] Business data: {"split_code":"SPL_xxxxx","name":"Business Name"}
```
**Check**: 
- Does it show the split_code?
- Is the split_code value correct (starts with SPL_)?
- Or does it show `null` or empty?

### Step 3: Split Code Detection
**If split_code found**:
```
[momo-flow] Vendor split_code: SPL_xxxxx
[paystack-momo] ✅ Using vendor split_code: SPL_xxxxx
[paystack-momo] Split will be applied to this charge
```

**If split_code NOT found**:
```
[momo-flow] Vendor split_code: none (will use main account)
[momo-flow] WARNING: No split_code found for business: [BUSINESS_NAME]
[momo-flow] Check admin dashboard to ensure split_code is saved
[paystack-momo] ⚠️ No split_code - charging to main account
[paystack-momo] Vendor will NOT receive split for this payment
```

### Step 4: Paystack Payload
```
[paystack-momo] Final charge payload: {
  "email": "...",
  "amount": 100,
  "currency": "GHS",
  "mobile_money": {...},
  "metadata": {...},
  "split_code": "SPL_xxxxx"  <-- Should be here if split is working
}
```

## Possible Issues & Solutions

### Issue 1: Business Name Mismatch
**Symptom**: Logs show `Business data: null`

**Cause**: The business name in the order doesn't match the name in the businesses table

**Solution**: 
1. Check the order's `business_name` field
2. Check the businesses table `name` field
3. They must match exactly (case-sensitive)

### Issue 2: Split Code Not Saved
**Symptom**: Logs show `Business data: {"name":"..."}` but no `split_code` field

**Cause**: Split code wasn't saved in admin dashboard, or saved to wrong field

**Solution**:
1. Go to admin dashboard
2. Find the business
3. Check if split_code field has a value
4. Should be format: `SPL_xxxxxxxxxx`
5. Re-save if needed

### Issue 3: Split Code Empty String
**Symptom**: Logs show `Business data: {"split_code":"","name":"..."}`

**Cause**: Split code field exists but is empty

**Solution**:
1. Go to admin dashboard
2. Enter the correct split code from Paystack
3. Save

### Issue 4: Wrong Field Name in Database
**Symptom**: Split code is visible in admin dashboard but logs show `null`

**Cause**: Admin dashboard might be saving to different field name

**Solution**:
1. Check what field name admin dashboard uses
2. Might be `subaccount_code` instead of `split_code`
3. Or might be in different table

## After Testing

### If Split Code IS Found in Logs
- Check Paystack dashboard → Transactions
- Find the transaction
- Should see "Split" section
- If split section is missing, the split_code might be invalid or inactive in Paystack

### If Split Code NOT Found in Logs
- Share the logs with me
- I'll need to see:
  - `[momo-flow] Fetching split_code for business: ...`
  - `[momo-flow] Business data: ...`
  - `[momo-flow] Vendor split_code: ...`

## Quick Checklist

Before testing, verify in admin dashboard:
- [ ] Business exists in businesses table
- [ ] Business has `split_code` field
- [ ] Split code value starts with `SPL_`
- [ ] Split code is from Paystack (not made up)
- [ ] Split code is active in Paystack dashboard

## Next Steps

1. **Test now** with a new order
2. **Copy the Railway logs** from the payment
3. **Share the logs** so I can see what's happening
4. I'll tell you exactly what's wrong and how to fix it

---

**The enhanced logging is deployed - test now!** 🚀
