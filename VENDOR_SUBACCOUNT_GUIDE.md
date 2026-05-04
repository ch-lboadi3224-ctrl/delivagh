# Vendor Subaccount Setup Guide

## Overview

Vendor subaccounts allow payments to be automatically split to individual vendor Paystack accounts. When a customer pays via MoMo, the payment goes directly to the vendor's Paystack account, and the vendor bears the Paystack transaction fees.

## Benefits

✅ **Automatic Splits** - No manual transfers needed  
✅ **Vendor Bears Fees** - Platform doesn't pay transaction fees  
✅ **Transparent** - Vendors see transactions in their own dashboard  
✅ **Optional** - Works with or without subaccounts (graceful fallback)  
✅ **Secure** - Vendors manage their own Paystack accounts  

## How It Works

### Without Subaccount
```
Customer pays → Main Paystack account → Manual transfer to vendor
Platform bears fees
```

### With Subaccount
```
Customer pays → Vendor's Paystack subaccount (automatic)
Vendor bears fees
```

## Setup Process

### Step 1: Vendor Creates Paystack Account

1. Vendor signs up at https://paystack.com
2. Completes KYC verification
3. Activates their account

### Step 2: Create Subaccount on Main Account

**Option A: Via Paystack Dashboard (Recommended)**

1. Log in to your main Paystack account (platform account)
2. Go to **Settings** → **Subaccounts**
3. Click **Create Subaccount**
4. Fill in vendor details:
   - **Business Name:** Vendor's business name
   - **Settlement Bank:** Vendor's bank
   - **Account Number:** Vendor's account number
   - **Percentage Charge:** 0% (vendor gets 100% minus Paystack fees)
5. Click **Create**
6. Copy the **Subaccount Code** (format: `ACCT_xxxxx` or `SA_xxxxx`)

**Option B: Via Paystack API**

```bash
curl https://api.paystack.co/subaccount \
  -H "Authorization: Bearer YOUR_SECRET_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "business_name": "Vendor Business Name",
    "settlement_bank": "044",
    "account_number": "0123456789",
    "percentage_charge": 0
  }'
```

Response will include `subaccount_code`.

### Step 3: Add Subaccount Code to Database

**Via Supabase Dashboard:**

1. Go to Supabase → Table Editor → `businesses`
2. Find the vendor's row
3. Edit `subaccount_code` column
4. Paste the subaccount code (e.g., `ACCT_xxxxx`)
5. Save

**Via SQL:**

```sql
UPDATE businesses 
SET subaccount_code = 'ACCT_xxxxx'
WHERE name = 'Vendor Business Name';
```

**Verify:**

```sql
SELECT name, subaccount_code 
FROM businesses 
WHERE subaccount_code IS NOT NULL;
```

### Step 4: Test the Setup

1. Place a test order with the vendor
2. Select MoMo payment
3. Complete payment
4. Check Railway logs for:
   ```
   [momo-flow] Vendor subaccount: ACCT_xxxxx
   [paystack-momo] Using vendor subaccount: ACCT_xxxxx
   ```
5. Verify in Paystack dashboard:
   - Main account: Transaction shows split to subaccount
   - Vendor's view: Transaction appears in their account

## Bank Codes (Nigeria/Ghana)

Common bank codes for Ghana:

| Bank | Code |
|------|------|
| Access Bank | 044 |
| Ecobank | 050 |
| Fidelity Bank | 070 |
| First National Bank | 085 |
| GCB Bank | 040 |
| GTBank | 058 |
| Stanbic Bank | 190 |
| Standard Chartered | 020 |
| UBA | 033 |
| Zenith Bank | 057 |

Full list: https://paystack.com/docs/api/miscellaneous/#bank

## Troubleshooting

### Issue: Subaccount not found

**Symptoms:** Error in logs: "Subaccount not found"

**Solution:**
1. Verify subaccount code is correct (copy from Paystack dashboard)
2. Ensure subaccount is active in Paystack
3. Check subaccount belongs to your main Paystack account

### Issue: Payment goes to main account instead of subaccount

**Symptoms:** Logs show "No subaccount - charging to main account"

**Solution:**
1. Check `subaccount_code` is set in database:
   ```sql
   SELECT name, subaccount_code FROM businesses WHERE name = 'Vendor Name';
   ```
2. Ensure subaccount_code is not empty or null
3. Verify business name matches exactly

### Issue: Vendor doesn't see transaction

**Symptoms:** Payment successful but vendor can't see it

**Solution:**
1. Vendor needs to log in to main Paystack account (not their own)
2. Or: Set up subaccount with vendor's own Paystack account email
3. Check Paystack dashboard → Transactions → Filter by subaccount

## Bulk Setup

To add subaccounts for multiple vendors:

```sql
-- Template
UPDATE businesses 
SET subaccount_code = CASE name
    WHEN 'Vendor A' THEN 'ACCT_aaaa'
    WHEN 'Vendor B' THEN 'ACCT_bbbb'
    WHEN 'Vendor C' THEN 'ACCT_cccc'
    ELSE subaccount_code
END
WHERE name IN ('Vendor A', 'Vendor B', 'Vendor C');

-- Verify
SELECT name, subaccount_code 
FROM businesses 
WHERE name IN ('Vendor A', 'Vendor B', 'Vendor C');
```

## Removing Subaccount

To remove a vendor's subaccount (payment will go to main account):

```sql
UPDATE businesses 
SET subaccount_code = NULL
WHERE name = 'Vendor Business Name';
```

## Fee Structure

### Without Subaccount
- Customer pays: GHS 100
- Paystack fee: GHS 1.95 (1.95%)
- Platform receives: GHS 98.05
- Platform transfers to vendor: GHS 98.05 (manual)

### With Subaccount (bearer: "subaccount")
- Customer pays: GHS 100
- Paystack fee: GHS 1.95 (1.95%)
- Vendor receives: GHS 98.05 (automatic)
- Platform receives: GHS 0

**Note:** With `bearer: "subaccount"`, the vendor bears all Paystack fees.

## API Reference

### Charge Request with Subaccount

```javascript
{
  "email": "customer@example.com",
  "amount": 10000, // GHS 100.00 in pesewas
  "currency": "GHS",
  "mobile_money": {
    "phone": "233244123456",
    "provider": "mtn"
  },
  "subaccount": "ACCT_xxxxx",
  "bearer": "subaccount", // Vendor bears fees
  "metadata": {
    "order_id": "abc123",
    "business_name": "Vendor Name"
  }
}
```

### Charge Request without Subaccount

```javascript
{
  "email": "customer@example.com",
  "amount": 10000,
  "currency": "GHS",
  "mobile_money": {
    "phone": "233244123456",
    "provider": "mtn"
  },
  // No subaccount or bearer fields
  "metadata": {
    "order_id": "abc123",
    "business_name": "Vendor Name"
  }
}
```

## Best Practices

1. **Always test first** - Use test subaccounts before going live
2. **Verify bank details** - Double-check vendor's bank account before creating subaccount
3. **Document subaccounts** - Keep a spreadsheet of vendor → subaccount mappings
4. **Monitor splits** - Regularly check Paystack dashboard for split transactions
5. **Communicate with vendors** - Explain how they'll receive payments
6. **Graceful degradation** - System works without subaccounts (don't block payments)

## Security Notes

- ✅ Subaccount codes are safe to store in database (not secret keys)
- ✅ Vendors cannot access main account funds
- ✅ Platform controls subaccount creation and deletion
- ✅ Each subaccount is isolated from others
- ⚠️ Never share your main Paystack secret key with vendors

## Support

- **Paystack Subaccounts Docs:** https://paystack.com/docs/payments/split-payments/
- **Paystack Support:** support@paystack.com
- **Bank Codes:** https://paystack.com/docs/api/miscellaneous/#bank

## Checklist

Before going live with subaccounts:

- [ ] Main Paystack account is verified and active
- [ ] Subaccounts created for all vendors
- [ ] Subaccount codes added to database
- [ ] Test transaction completed successfully
- [ ] Logs show subaccount being used
- [ ] Vendor confirmed they see transaction
- [ ] Fee structure explained to vendors
- [ ] Backup plan if subaccount fails (graceful fallback works)

---

**Last Updated:** May 2026  
**Version:** 1.0.0
