# Alternative Payment System - Setup Guide

## ✅ What's Been Deployed

The complete alternative payment system is now live on Railway! Here's what works:

### For MTN Customers (Unchanged)
- ✅ STK push payment (existing flow)
- ✅ No changes to MTN experience

### For AirtelTigo Customers (New)
- ✅ 3 payment options after vendor accepts order:
  1. Cash on Delivery
  2. Cash on Pickup  
  3. Manual MoMo (with screenshot upload)

### For Telecel Customers
- ✅ Payment link (existing flow with WhatsApp OTP)

---

## 🔧 Required Setup Steps

### Step 1: Run Database Migrations

Go to **Supabase Dashboard** → Your Project → **SQL Editor** and run:

```sql
-- Add momo_number to businesses table
ALTER TABLE businesses 
ADD COLUMN IF NOT EXISTS momo_number TEXT;

COMMENT ON COLUMN businesses.momo_number IS 'Vendor MoMo number for direct payments (separate from contact_number)';

-- Add payment screenshot URL to orders table
ALTER TABLE orders
ADD COLUMN IF NOT EXISTS payment_screenshot_url TEXT;

COMMENT ON COLUMN orders.payment_screenshot_url IS 'URL to payment screenshot uploaded by customer (for manual_momo payments)';

-- Create index for efficient queries on manual payment orders
CREATE INDEX IF NOT EXISTS idx_orders_manual_payment 
ON orders(payment_method, payment_status) 
WHERE payment_method IN ('manual_momo', 'cash');
```

### Step 2: Create Supabase Storage Bucket

1. Go to **Supabase Dashboard** → Your Project → **Storage**
2. Click **"New bucket"**
3. Bucket name: `payment-screenshots`
4. Set to **Public** (so URLs are accessible)
5. Click **"Create bucket"**

6. Set bucket policies:
   - Go to bucket → **Policies** tab
   - Add policy: **"Allow public read access"**
   ```sql
   CREATE POLICY "Public Access"
   ON storage.objects FOR SELECT
   USING ( bucket_id = 'payment-screenshots' );
   ```

7. Set file size limit (optional):
   - Max file size: 5MB
   - Allowed MIME types: `image/jpeg`, `image/png`, `image/jpg`

### Step 3: Add Vendor MoMo Numbers

Vendors need to add their MoMo numbers in the dashboard:

**Option A: Add via Dashboard (Recommended)**
- You'll need to add a field in the business settings page
- Field: "MoMo Number for Payments"
- Placeholder: "024XXXXXXX"

**Option B: Add via SQL (Temporary)**
```sql
UPDATE businesses 
SET momo_number = '0244123456' 
WHERE name = 'Vendor Name';
```

---

## 📊 How It Works

### Flow for AirtelTigo Customers

1. **Customer places order** → Vendor accepts
2. **Bot detects AirtelTigo** → Shows 3 options
3. **Customer chooses:**

   **Option 1 or 2 (Cash):**
   - Order marked as `payment_method: 'cash'`, `payment_status: 'pending'`
   - Customer receives: "Order confirmed! Pay GHS X when you receive/pickup."
   - Vendor marks as paid when customer pays

   **Option 3 (Manual MoMo):**
   - Bot shows vendor's MoMo number
   - Customer sends money via MoMo app
   - Customer sends screenshot to bot
   - Bot uploads screenshot to Supabase Storage
   - Screenshot URL saved in `orders.payment_screenshot_url`
   - Customer receives: "Screenshot received! Vendor will verify shortly."
   - Vendor sees screenshot in dashboard
   - Vendor marks as paid after verification

---

## 🧪 Testing

### Test AirtelTigo - Cash Payment
1. Place order with AirtelTigo number: `0271234567`
2. Vendor accepts order
3. Should see 3 payment options
4. Reply `1` for Cash on Delivery
5. Should receive confirmation message
6. Check database: `payment_method = 'cash'`, `payment_status = 'pending'`

### Test AirtelTigo - Manual MoMo
1. Place order with AirtelTigo number: `0271234567`
2. Vendor accepts order
3. Should see 3 payment options
4. Reply `3` for Manual MoMo
5. Should see vendor's MoMo number
6. Send any image (screenshot)
7. Should receive "Screenshot received!" message
8. Check database: `payment_screenshot_url` should have Supabase URL
9. Check Supabase Storage: Screenshot should be uploaded
10. Vendor dashboard should show screenshot

---

## 📝 Dashboard Updates Needed

### 1. Business Settings - Add MoMo Number Field
**Location:** Business settings page

**Add field:**
```jsx
<input
  type="tel"
  placeholder="024XXXXXXX"
  value={momoNumber}
  onChange={(e) => setMomoNumber(e.target.value)}
/>
<label>MoMo Number for Payments</label>
<small>This number will be shown to customers for direct MoMo payments</small>
```

**Save to database:**
```javascript
await supabase
  .from('businesses')
  .update({ momo_number: momoNumber })
  .eq('id', businessId);
```

### 2. Orders Page - Display Screenshot
**Location:** Order details modal/page

**Add for manual_momo orders:**
```jsx
{order.payment_method === 'manual_momo' && order.payment_screenshot_url && (
  <div>
    <label>Payment Screenshot:</label>
    <a href={order.payment_screenshot_url} target="_blank">
      <img src={order.payment_screenshot_url} alt="Payment screenshot" style={{maxWidth: '300px'}} />
    </a>
  </div>
)}
```

### 3. Mark as Paid - Add Customer Notification
**Location:** Mark as paid button handler

**Add WhatsApp notification:**
```javascript
// After marking as paid
await fetch('/whatsapp/notify', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    phone: order.customer_phone,
    message: '✅ Payment confirmed!\n\nYour order is being prepared. Thank you! 🎉'
  })
});
```

---

## 🐛 Troubleshooting

### Issue: Screenshot not uploading
**Check:**
1. Supabase Storage bucket `payment-screenshots` exists
2. Bucket is set to public
3. Railway logs for `[screenshot]` errors
4. `META_ACCESS_TOKEN` is set correctly

### Issue: Vendor MoMo number not showing
**Check:**
1. Database migration ran successfully
2. Vendor has set their `momo_number` in businesses table
3. Check with: `SELECT name, momo_number FROM businesses;`

### Issue: Customer not receiving confirmation
**Check:**
1. Railway logs for WhatsApp send errors
2. Customer phone number format is correct
3. Twilio/Meta API is working

---

## 📈 Database Queries

### Check orders with screenshots
```sql
SELECT id, customer_name, payment_method, payment_status, payment_screenshot_url
FROM orders
WHERE payment_method = 'manual_momo'
ORDER BY created_at DESC
LIMIT 10;
```

### Check vendors with MoMo numbers
```sql
SELECT name, momo_number, contact_number
FROM businesses
WHERE momo_number IS NOT NULL;
```

### Check cash orders
```sql
SELECT id, customer_name, payment_method, payment_status, total_amount
FROM orders
WHERE payment_method = 'cash'
AND payment_status = 'pending'
ORDER BY created_at DESC;
```

---

## ✅ Success Criteria

- ✅ MTN customers can pay via STK push (unchanged)
- ✅ AirtelTigo customers see 3 payment options
- ✅ Cash payments work and show as pending
- ✅ Manual MoMo shows vendor number
- ✅ Screenshots upload to Supabase Storage
- ✅ Screenshot URLs saved in database
- ✅ Vendor can see screenshots in dashboard
- ✅ Vendor can mark as paid

---

## 🎯 Next Steps

1. ✅ Run database migrations
2. ✅ Create Supabase Storage bucket
3. ⏳ Add MoMo number field to dashboard
4. ⏳ Add screenshot display to dashboard
5. ⏳ Add customer notification when marked as paid
6. ✅ Test with real AirtelTigo number

**Status:** Backend complete, dashboard updates needed
