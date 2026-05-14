# Quick Test Guide - Phase Engine

## 🚀 Before Testing

**Wait 2-3 minutes** after pushing to GitHub for Railway to deploy the changes.

Check Railway logs to confirm deployment:
```
[inf] Starting Container
[inf] Server running on port 8080
[inf] Supabase connected successfully!
```

---

## ✅ Test 1: Name Confirmation (Returning Customer)

**Steps**:
1. Send: `hi`
2. Click: `Mama's Kitchen` button
3. Bot asks: "Welcome back! Are you still *[YourName]*?"
4. Reply: `Yes`

**Expected Result**:
- Bot should show order-again prompt with buttons:
  - "Yes, same order"
  - "No, see menu"
- OR if no previous order: "Welcome back, [Name]! Type 'menu' to see what we have!"

**Logs to Check**:
```
[conversation] Routed to handler: active_phase
[active-phase] Handling phase: name_confirm
[phase] customer_phone name_confirm → idle
```

**❌ Before Fix**:
```
[conversation] Routed to handler: idle_browsing
[session] Save error: Could not find the 'conversation_history' column
```

---

## ✅ Test 2: Name Confirmation (New Name)

**Steps**:
1. Send: `hi`
2. Click: `Mama's Kitchen` button
3. Bot asks: "Welcome back! Are you still *[YourName]*?"
4. Reply: `John` (or any new name)

**Expected Result**:
- Bot should say: "Nice to meet you, John! 👋 Type 'menu' to see what we have!"

**Logs to Check**:
```
[active-phase] Handling phase: name_confirm
[phase] customer_phone name_confirm → idle
```

---

## ✅ Test 3: Full Checkout Flow

**Steps**:
1. Send: `hi` → select business → confirm name
2. Send: `menu` → click item → reply `2` (quantity)
3. Send: `checkout` → click `Confirm Order`
4. Click: `Delivery` → type address: `123 Main St`
5. Click: `MoMo` → click `Same as WhatsApp`
6. Click: `Same as WhatsApp` (for contact phone)

**Expected Result**:
- Order placed successfully
- Bot shows: "Order placed! 🎉 Order #[ID]..."

**Logs to Check**:
```
[phase] customer_phone browsing → item_qty
[phase] customer_phone item_qty → browsing
[phase] customer_phone browsing → checkout_confirm
[phase] customer_phone checkout_confirm → delivery_type
[phase] customer_phone delivery_type → address
[phase] customer_phone address → payment_method
[phase] customer_phone payment_method → momo_number
[phase] customer_phone momo_number → contact_phone
[phase] customer_phone contact_phone → order_placed
```

---

## ✅ Test 4: Order Again Flow

**Steps**:
1. Complete Test 3 first (place an order)
2. Send: `hi` → select same business → confirm name with `Yes`
3. Bot should show: "Want the same as last time? [order details]"
4. Click: `Yes, same order`
5. Click: `Confirm Order`
6. Complete delivery/payment steps

**Expected Result**:
- Cart pre-filled with previous order items
- Checkout flow completes successfully

---

## 🐛 What to Look For

### ✅ Good Signs:
- No `[session] Save error` messages
- Phase transitions logged correctly
- Buttons appear and work
- No database errors

### ❌ Bad Signs:
- `[session] Save error` messages
- `Could not find the 'conversation_history' column`
- Wrong handler routing (e.g., `idle_browsing` when should be `active_phase`)
- Missing buttons
- Generic error messages

---

## 📊 Railway Logs Commands

**View recent logs**:
```bash
railway logs
```

**Follow logs in real-time**:
```bash
railway logs --follow
```

**Filter logs**:
```bash
railway logs | grep "[phase]"
railway logs | grep "[session]"
railway logs | grep "error"
```

---

## 🔧 If Something Goes Wrong

1. **Check Railway logs** for error messages
2. **Copy the full log output** (from "Starting Container" to the error)
3. **Note which step failed** (business selection, name confirm, checkout, etc.)
4. **Share the logs** so we can diagnose the issue

---

## 📝 Test Results Template

Copy this and fill it out:

```
## Test Results - [Date/Time]

### Test 1: Name Confirmation (Returning Customer)
- Status: ✅ PASS / ❌ FAIL
- Notes: 

### Test 2: Name Confirmation (New Name)
- Status: ✅ PASS / ❌ FAIL
- Notes: 

### Test 3: Full Checkout Flow
- Status: ✅ PASS / ❌ FAIL
- Notes: 

### Test 4: Order Again Flow
- Status: ✅ PASS / ❌ FAIL
- Notes: 

### Issues Found:
1. 
2. 

### Logs:
[Paste relevant log snippets here]
```
