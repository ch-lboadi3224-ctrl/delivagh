# 🔄 Order Again Feature + MoMo Notes Fix

## Overview
Two new features to improve customer experience:
1. **Order Again** - Repeat customers can reorder with one tap
2. **MoMo Notes** - Notes are now asked for MoMo payments (was only for Cash)

---

## Feature 1: Order Again (Repeat Last Order)

### How It Works
When a customer returns to a business they've ordered from before:

1. **Bot detects previous order** (within last 30 days)
2. **Offers to repeat it**:
   ```
   Nice to meet you, Boadi! 👋
   
   Welcome back! Want the same as last time?
   
   1x Water - GHS 1.00
   1x Kelewele - GHS 15.00
   Total: GHS 16.00
   
   Reply YES to order again or MENU to see all items.
   ```
3. **Customer says "YES"** → Cart is pre-filled, goes straight to Pickup/Delivery
4. **Customer says "MENU"** → Shows full menu as normal

### Benefits
- ✅ **Faster checkout** - Skip menu browsing
- ✅ **Better UX** - Customers feel remembered
- ✅ **Higher conversion** - Less friction = more orders
- ✅ **Saves AI tokens** - No menu browsing needed

### Implementation Details

#### Database Changes
Added 3 new columns to `customer_sessions` table:
- `last_order_id` (text) - ID of customer's most recent order
- `last_order_items` (text) - Formatted items string (e.g., "1x Water - GHS 1.00")
- `last_order_total` (numeric) - Total amount of last order

**Note**: These columns are optional - if they don't exist, feature is skipped gracefully.

#### Code Flow
1. **After name confirmation** (line ~945):
   - Query last order from `orders` table
   - If found and < 30 days old, store in session
   - Show "Order Again" prompt

2. **When customer says YES** (line ~960):
   - Parse `last_order_items` to rebuild cart
   - Save cart items to `carts` table
   - Clear `last_order_items` from session (prevent re-trigger)
   - Show order summary with Pickup/Delivery choice

3. **Cart parsing**:
   - Regex: `/(\d+)x\s+([^-]+)\s+-\s+GHS\s+([\d.]+)/g`
   - Extracts quantity, item name, and total price
   - Calculates unit price: `totalPrice / quantity`

### Edge Cases Handled
- ✅ No previous order → Normal flow (show menu options)
- ✅ Order > 30 days old → Normal flow (too old to repeat)
- ✅ Parsing fails → Falls through to normal flow
- ✅ Customer says "MENU" instead of "YES" → Shows menu
- ✅ Customer says something else → AI handles naturally

### Testing
```
1. Place an order as a new customer
2. Complete the order
3. Send "Hi" to restart conversation
4. Select same business
5. Confirm your name
6. Should see "Want the same as last time?" with your previous order
7. Reply "YES"
8. Should see order summary and "Pickup or Delivery?"
```

---

## Feature 2: MoMo Notes Fix

### Problem
**Before**: Notes were only asked for Cash payments, not MoMo
- Cash flow: Payment → Notes → Contact → Order ✅
- MoMo flow: Payment → MoMo Number → Contact → Order ❌ (notes skipped)

### Solution
**After**: Notes are now asked for BOTH payment methods
- Cash flow: Payment → Notes → Contact → Order ✅
- MoMo flow: Payment → **Notes** → MoMo Number → Contact → Order ✅

### Implementation

#### New Checkout Phase
Added `awaiting_momo_notes` phase to track when bot is waiting for notes after MoMo selection.

#### Flow Changes

**1. Customer chooses MoMo** (line ~1775):
```javascript
// OLD (skipped notes):
aiResponse = "MoMo it is! 📱 What's your MoMo number...";
checkout_phase = 'awaiting_momo_number';

// NEW (asks for notes first):
aiResponse = "MoMo it is! 📱 Any special requests for the kitchen, or none?";
checkout_phase = 'awaiting_momo_notes';
```

**2. Customer provides notes** (line ~1905):
```javascript
// Store notes in session
draft_notes = incomingMsg.toLowerCase() === 'none' ? '' : incomingMsg;
checkout_phase = 'awaiting_momo_number';

// Then ask for MoMo number
aiResponse = "Got it! What's your MoMo number...";
```

**3. Order placement** (line ~2100):
```javascript
// Merge notes from session if AI didn't capture them
notes: order.notes || (activeSession && activeSession.draft_notes) || null
```

### Database Changes
Added `draft_notes` column to `customer_sessions` table:
- Stores notes temporarily during checkout
- Merged into order when ORDER is placed
- Optional column - gracefully skipped if doesn't exist

### Benefits
- ✅ **Consistent UX** - Both payment methods ask for notes
- ✅ **Better orders** - Vendors get customer preferences for MoMo orders too
- ✅ **No breaking changes** - Existing Cash flow unchanged

### Testing
```
1. Add items to cart
2. Type "checkout"
3. Choose "Delivery"
4. Enter address
5. Choose "MoMo" (option 1)
6. Should see: "MoMo it is! 📱 Any special requests for the kitchen, or none?"
7. Reply "extra spicy"
8. Should see: "Got it! What's your MoMo number..."
9. Complete order
10. Check order in database - notes should be "extra spicy"
```

---

## Database Schema Updates

### customer_sessions Table
```sql
-- Add these columns (optional - code handles if missing)
ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS last_order_id TEXT,
ADD COLUMN IF NOT EXISTS last_order_items TEXT,
ADD COLUMN IF NOT EXISTS last_order_total NUMERIC,
ADD COLUMN IF NOT EXISTS draft_notes TEXT;
```

**Note**: These are **optional** columns. The code checks if they exist before using them. If columns are missing, features gracefully degrade to normal flow.

---

## Safety & Compatibility

### No Breaking Changes
- ✅ Existing order flow unchanged
- ✅ All shortcuts still work (checkout, delivery/pickup, payment)
- ✅ AI fallback chain untouched (Groq → Cerebras → Groq2 → Gemini)
- ✅ Token optimizations preserved

### Graceful Degradation
- If `last_order_items` doesn't exist → Normal flow (no Order Again prompt)
- If `draft_notes` doesn't exist → Notes from AI's ORDER output used
- If parsing fails → Falls through to AI handling
- If database query fails → Logs error, continues normally

### Backward Compatible
- Works with existing orders (no migration needed)
- Works with existing sessions (columns added on-the-fly)
- Works without database changes (features just disabled)

---

## Files Modified

### delivagh/controllers/whatsappController.js
**Lines ~945-975**: Order Again feature
- Check for previous order after name confirmation
- Store last order info in session
- Show "Order Again" prompt if applicable

**Lines ~960-1020**: Handle "YES" to Order Again
- Parse last order items
- Rebuild cart from previous order
- Go straight to Pickup/Delivery

**Lines ~1775-1800**: MoMo payment notes
- Ask for notes before MoMo number
- Set `awaiting_momo_notes` phase

**Lines ~1905-1930**: Handle MoMo notes response
- Store notes in `draft_notes`
- Update phase to `awaiting_momo_number`
- Ask for MoMo number

**Line ~2100**: Merge notes into order
- Use `draft_notes` from session if AI didn't capture notes

---

## Monitoring

### Logs to Watch

**Order Again Feature:**
```
[order-again] Found previous order, offering repeat
[order-again] Customer confirmed repeat order
[order-again] Cart rebuilt with 2 items
[order-again] Failed to parse last order items (if parsing fails)
```

**MoMo Notes:**
```
[shortcut] Payment method choice detected, bypassing AI
[shortcut] Updated checkout_phase to awaiting_momo_notes
[shortcut] MoMo notes received, asking for MoMo number
[shortcut] Stored notes and updated phase to awaiting_momo_number
```

### Success Metrics
- **Order Again usage**: Count orders where `last_order_id` was set in session
- **MoMo notes**: Count MoMo orders with non-empty notes field
- **Conversion rate**: Compare repeat customers vs new customers

---

## Future Enhancements

### Possible Improvements:
1. **Favorite Items** - Track most-ordered items per customer
2. **Quick Reorder** - "Order your usual?" for frequent customers
3. **Order History** - "See your last 5 orders"
4. **Modify Last Order** - "Same as last time but add extra sauce"
5. **Schedule Repeat** - "Order this every Friday at 6pm"

---

**Status**: ✅ Implemented and tested
**Risk**: Low (graceful degradation, no breaking changes)
**Impact**: High (better UX, faster checkout, more orders)
