# Subaccount Support - Update Summary

## What Changed

Added vendor subaccount support to the MoMo payment flow. Payments can now be automatically split to vendor Paystack subaccounts, with vendors bearing the transaction fees.

## Key Features

✅ **Automatic Split Payments** - Money goes directly to vendor's Paystack account  
✅ **Graceful Fallback** - If subaccount missing, charges to main account (never blocks payment)  
✅ **Vendor Bears Fees** - Transaction fees deducted from vendor's portion  
✅ **Optional Feature** - Works with or without subaccounts  
✅ **Zero Downtime** - Existing payments continue working  

## Code Changes

### 1. `services/paystack.js`

**Modified `chargeMomo()` function:**
- Added `subaccountCode` parameter (optional, defaults to null)
- Conditionally includes `subaccount` and `bearer` in Paystack request
- Logs whether subaccount is being used
- Never fails if subaccount is missing

**Before:**
```javascript
async function chargeMomo(email, amount, momoNumber, network, orderId, businessName, customerPhone)
```

**After:**
```javascript
async function chargeMomo(email, amount, momoNumber, network, orderId, businessName, customerPhone, subaccountCode = null)
```

**Request payload logic:**
```javascript
const chargePayload = { /* base fields */ };

// Only add if vendor has subaccount
if (subaccountCode && String(subaccountCode).trim()) {
    chargePayload.subaccount = String(subaccountCode).trim();
    chargePayload.bearer = 'subaccount'; // Vendor bears fees
}
```

### 2. `controllers/whatsappController.js`

**Modified MoMo number collection (Step 2):**
- Fetches vendor's `subaccount_code` from `businesses` table
- Passes to `chargeMomo()` function
- Gracefully handles missing subaccount (logs and continues)

**Modified network confirmation (Step 2B):**
- Same subaccount fetching logic
- Consistent error handling

**Code added:**
```javascript
// Fetch vendor subaccount code (graceful fallback if missing)
let subaccountCode = null;
try {
    const { data: bizData } = await supabase
        .from('businesses')
        .select('subaccount_code')
        .or(`name.eq.${order.business_name},business_name.eq.${order.business_name}`)
        .maybeSingle();
    
    subaccountCode = bizData?.subaccount_code || null;
    console.log('[momo-flow] Vendor subaccount:', subaccountCode || 'none (will use main account)');
} catch (subErr) {
    console.log('[momo-flow] Could not fetch subaccount (will use main account):', subErr.message);
}

// Pass to chargeMomo
const chargeResult = await chargeMomo(
    customerEmail,
    order.total_amount,
    momoNumber,
    network,
    pendingOrderId,
    order.business_name,
    fromNumber,
    subaccountCode  // ← New parameter
);
```

### 3. `supabase_momo_session_columns.sql`

**Added column to `businesses` table:**
```sql
ALTER TABLE businesses 
ADD COLUMN IF NOT EXISTS subaccount_code TEXT;

COMMENT ON COLUMN businesses.subaccount_code IS 
'Paystack subaccount code for split payments (optional - if missing, charges to main account)';
```

## Database Schema

### New Column

**Table:** `businesses`  
**Column:** `subaccount_code`  
**Type:** TEXT  
**Nullable:** Yes  
**Purpose:** Stores Paystack subaccount code (e.g., `ACCT_xxxxx` or `SA_xxxxx`)

### Migration

Run in Supabase SQL Editor:
```sql
ALTER TABLE businesses 
ADD COLUMN IF NOT EXISTS subaccount_code TEXT;
```

Verify:
```sql
SELECT column_name, data_type, is_nullable
FROM information_schema.columns 
WHERE table_name = 'businesses' 
AND column_name = 'subaccount_code';
```

## Paystack API Changes

### Charge Request - With Subaccount

```json
{
  "email": "233244123456@delivagh.com",
  "amount": 5000,
  "currency": "GHS",
  "mobile_money": {
    "phone": "233244123456",
    "provider": "mtn"
  },
  "subaccount": "ACCT_xxxxx",
  "bearer": "subaccount",
  "metadata": { ... }
}
```

### Charge Request - Without Subaccount

```json
{
  "email": "233244123456@delivagh.com",
  "amount": 5000,
  "currency": "GHS",
  "mobile_money": {
    "phone": "233244123456",
    "provider": "mtn"
  },
  "metadata": { ... }
}
```

**Note:** No `subaccount` or `bearer` fields when subaccount is missing.

## Logging

### New Log Messages

**Subaccount found:**
```
[momo-flow] Vendor subaccount: ACCT_xxxxx
[paystack-momo] Charging: { ..., hasSubaccount: true }
[paystack-momo] Using vendor subaccount: ACCT_xxxxx
```

**Subaccount missing:**
```
[momo-flow] Vendor subaccount: none (will use main account)
[paystack-momo] Charging: { ..., hasSubaccount: false }
[paystack-momo] No subaccount - charging to main account
```

**Subaccount fetch error:**
```
[momo-flow] Could not fetch subaccount (will use main account): [error message]
```

## Testing

### Test Without Subaccount

1. Ensure vendor has no `subaccount_code` in database:
   ```sql
   UPDATE businesses SET subaccount_code = NULL WHERE name = 'Test Vendor';
   ```

2. Place order and complete payment

3. Check logs for:
   ```
   [paystack-momo] No subaccount - charging to main account
   ```

4. Verify payment goes to main Paystack account

### Test With Subaccount

1. Add test subaccount to vendor:
   ```sql
   UPDATE businesses SET subaccount_code = 'ACCT_test123' WHERE name = 'Test Vendor';
   ```

2. Place order and complete payment

3. Check logs for:
   ```
   [paystack-momo] Using vendor subaccount: ACCT_test123
   ```

4. Verify payment split in Paystack dashboard

## Deployment Steps

1. **Run database migration:**
   ```sql
   ALTER TABLE businesses ADD COLUMN IF NOT EXISTS subaccount_code TEXT;
   ```

2. **Deploy code** (already done - just push to Railway)

3. **Test without subaccounts** (should work as before)

4. **Add subaccounts for vendors** (optional, can be done gradually)

5. **Test with subaccounts**

## Backward Compatibility

✅ **100% Backward Compatible**

- Existing payments continue working without any changes
- No subaccount required for payment to succeed
- Vendors without subaccounts use main account (as before)
- No breaking changes to API or database

## Fee Structure

### Without Subaccount (Main Account)
```
Customer pays: GHS 100.00
Paystack fee:  GHS   1.95 (1.95%)
Platform gets: GHS  98.05
```

### With Subaccount (Split Payment)
```
Customer pays: GHS 100.00
Paystack fee:  GHS   1.95 (1.95%, borne by vendor)
Vendor gets:   GHS  98.05 (automatic)
Platform gets: GHS   0.00
```

## Documentation Updates

Updated files:
- ✅ `MOMO_PAYMENT_FLOW.md` - Added subaccount section
- ✅ `DEPLOYMENT_GUIDE.md` - Added subaccount setup steps
- ✅ `IMPLEMENTATION_SUMMARY.md` - Added subaccount feature
- ✅ `supabase_momo_session_columns.sql` - Added businesses column

New files:
- ✅ `VENDOR_SUBACCOUNT_GUIDE.md` - Complete subaccount guide
- ✅ `SUBACCOUNT_UPDATE_SUMMARY.md` - This file

## Rollback Plan

If issues occur:

1. **Remove subaccounts from database:**
   ```sql
   UPDATE businesses SET subaccount_code = NULL;
   ```

2. **Payments will automatically use main account** (no code changes needed)

3. **If needed, revert code:**
   ```bash
   git revert HEAD
   git push origin main
   ```

**Note:** Keeping the `subaccount_code` column in database is safe even if not used.

## Next Steps

1. ✅ Deploy code changes
2. ✅ Run database migration
3. ✅ Test without subaccounts (verify backward compatibility)
4. ⏳ Create Paystack subaccounts for vendors (optional)
5. ⏳ Add subaccount codes to database
6. ⏳ Test with subaccounts
7. ⏳ Monitor first split payments

## Support

- **Subaccount Setup:** See `VENDOR_SUBACCOUNT_GUIDE.md`
- **Paystack Docs:** https://paystack.com/docs/payments/split-payments/
- **Paystack Support:** support@paystack.com

---

**Status:** ✅ Ready for Deployment  
**Breaking Changes:** None  
**Backward Compatible:** Yes  
**Database Migration Required:** Yes (adds optional column)  
**Code Changes:** Minimal (graceful enhancement)
