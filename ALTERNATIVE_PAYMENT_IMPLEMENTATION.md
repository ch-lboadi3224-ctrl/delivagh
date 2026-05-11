# Alternative Payment Implementation - Status

## ✅ What's Been Implemented

### 1. Database Schema
- Added `momo_number` column to `businesses` table
- Added `payment_screenshot_url` column to `orders` table
- Migration file: `migrations/add_alternative_payment_columns.sql`

### 2. Payment Router
- **MTN**: STK push (unchanged) ✅
- **AirtelTigo**: Offer alternatives immediately ✅
- **Telecel**: Try payment link first ✅
- File: `utils/paymentRouter.js`

### 3. Alternative Payment Flow
- After vendor accepts order, detect AirtelTigo
- Show 3 options: Cash on Delivery, Cash on Pickup, Manual MoMo
- Handle customer choice (1, 2, or 3)
- File: `controllers/whatsappController.js`

### 4. Cash Payment
- Customer chooses option 1 or 2
- Order marked as `payment_method: 'cash'`, `payment_status: 'pending'`
- Confirmation message sent
- ✅ Fully implemented

### 5. Manual MoMo Payment
- Customer chooses option 3
- Bot shows vendor's MoMo number
- Bot asks for screenshot
- Order marked as `payment_method: 'manual_momo'`, `payment_status: 'pending'`
- ✅ Partially implemented (awaiting screenshot handler)

---

## ⏳ What Still Needs to Be Done

### 1. Screenshot Handler (CRITICAL)
**Status**: Not yet implemented

**What's needed:**
1. Modify `collectWhatsAppTextMessagesFromPayload()` to also collect `image` messages
2. When customer sends image and `checkout_phase === 'awaiting_payment_screenshot'`:
   - Download image from WhatsApp Media API
   - Upload to Supabase Storage
   - Store URL in `orders.payment_screenshot_url`
   - Check if vendor has active WhatsApp session (within 24hrs)
   - If yes: Send WhatsApp with screenshot URL
   - If no: Vendor sees in dashboard only
   - Send customer: "Screenshot received! Vendor will verify shortly."
   - Clear `checkout_phase`

**Files to modify:**
- `controllers/whatsappController.js`:
  - Update `collectWhatsAppTextMessagesFromPayload()` to handle `message.type === 'image'`
  - Add handler for `sessionPhase === 'awaiting_payment_screenshot'`
  - Add Supabase Storage upload logic
  - Add vendor notification logic

**WhatsApp Media API:**
```javascript
// 1. Get media URL from webhook
const mediaId = message.image.id;

// 2. Download media
const mediaResponse = await fetch(
    `https://graph.facebook.com/v18.0/${mediaId}`,
    {
        headers: {
            'Authorization': `Bearer ${process.env.META_ACCESS_TOKEN}`
        }
    }
);
const mediaData = await mediaResponse.json();
const mediaUrl = mediaData.url;

// 3. Download actual file
const fileResponse = await fetch(mediaUrl, {
    headers: {
        'Authorization': `Bearer ${process.env.META_ACCESS_TOKEN}`
    }
});
const fileBuffer = await fileResponse.buffer();

// 4. Upload to Supabase Storage
const { data, error } = await supabase.storage
    .from('payment-screenshots')
    .upload(`${orderId}.jpg`, fileBuffer, {
        contentType: 'image/jpeg',
        upsert: true
    });

// 5. Get public URL
const { data: { publicUrl } } = supabase.storage
    .from('payment-screenshots')
    .getPublicUrl(`${orderId}.jpg`);
```

---

### 2. Vendor Dashboard - MoMo Number Field
**Status**: Not yet implemented

**What's needed:**
- Add input field in business settings page
- Field label: "MoMo Number for Payments"
- Placeholder: "024XXXXXXX"
- Validation: Ghana phone number format
- Save to `businesses.momo_number`

**File to modify:**
- Dashboard admin panel (business settings page)

---

### 3. Vendor Dashboard - Screenshot Display
**Status**: Not yet implemented

**What's needed:**
- Show `payment_screenshot_url` in order details
- Display image inline or as clickable link
- Show for orders with `payment_method === 'manual_momo'`

**File to modify:**
- Dashboard orders page

---

### 4. Mark as Paid - Customer Notification
**Status**: Partially implemented

**What's needed:**
- When vendor clicks "Mark as Paid" button
- Send WhatsApp to customer:
  ```
  ✅ Payment confirmed!
  
  Your order is being prepared. Thank you! 🎉
  ```

**File to modify:**
- Dashboard API endpoint for marking as paid
- Add WhatsApp notification call

---

### 5. Supabase Storage Setup
**Status**: Not yet done

**What's needed:**
1. Go to Supabase Dashboard → Storage
2. Create new bucket: `payment-screenshots`
3. Set bucket to **public** (so URLs are accessible)
4. Set file size limit: 5MB
5. Allowed MIME types: `image/jpeg`, `image/png`, `image/jpg`

---

## 🧪 Testing Checklist

### MTN Flow (Should Work as Before)
- [ ] Place order with MTN number
- [ ] Receive STK push
- [ ] Enter PIN
- [ ] Payment confirmed

### AirtelTigo - Cash Payment
- [ ] Place order with AirtelTigo number
- [ ] Vendor accepts
- [ ] See 3 payment options
- [ ] Choose option 1 (Cash on Delivery)
- [ ] Receive confirmation
- [ ] Order shows `payment_method: 'cash'`, `payment_status: 'pending'`

### AirtelTigo - Manual MoMo
- [ ] Place order with AirtelTigo number
- [ ] Vendor accepts
- [ ] See 3 payment options
- [ ] Choose option 3 (Manual MoMo)
- [ ] See vendor's MoMo number
- [ ] Send screenshot
- [ ] Receive "Screenshot received" message
- [ ] Vendor receives WhatsApp with screenshot URL (if within 24hr window)
- [ ] Vendor sees screenshot in dashboard
- [ ] Vendor marks as paid
- [ ] Customer receives "Payment confirmed" message

---

## 📋 Summary

**Implemented:**
- ✅ Database schema
- ✅ Payment routing logic
- ✅ Alternative payment options display
- ✅ Cash payment flow
- ✅ Manual MoMo initial flow

**Not Implemented:**
- ⏳ Screenshot upload and handling
- ⏳ Vendor dashboard MoMo number field
- ⏳ Vendor dashboard screenshot display
- ⏳ Mark as paid customer notification
- ⏳ Supabase Storage setup

**Next Steps:**
1. Set up Supabase Storage bucket
2. Implement screenshot handler
3. Add vendor dashboard fields
4. Test end-to-end flow
