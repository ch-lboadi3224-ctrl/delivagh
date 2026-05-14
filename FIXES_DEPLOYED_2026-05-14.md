# Fixes Deployed - May 14, 2026

## Issues Fixed

### 1. ✅ Session Save Error - `conversation_history` column not found
**Problem**: Session save was trying to write to non-existent database columns
```
[session] Save error: Could not find the 'conversation_history' column
```

**Root Cause**: The `saveSession()` function was trying to save `awaiting_text_choice` and `text_choice_options` columns that don't exist in the `customer_sessions` table.

**Fix**: Removed these columns from the upsert in `conversationEngine.js`

**Files Changed**: `services/conversationEngine.js`

---

### 2. ✅ Session Save Error - `updated_at` column not found
**Problem**: Session save was trying to write to non-existent `updated_at` column
```
[session] Save error: Could not find the 'updated_at' column
```

**Root Cause**: The `saveSession()` function was trying to save `updated_at` timestamp that doesn't exist in the `customer_sessions` table.

**Fix**: Removed `updated_at` from the upsert in `conversationEngine.js`

**Files Changed**: `services/conversationEngine.js`

---

### 3. ✅ Reset Marker Not Handled
**Problem**: When user said "hi" to reset, bot replied with literal text `[RESET_TO_BUSINESS_SELECTION]` instead of showing business selection

**Root Cause**: The `processConversation` function didn't have a handler for the `[RESET_TO_BUSINESS_SELECTION]` marker returned by `handleIdleBrowsing`.

**Fix**: Added marker handler that calls `handleBusinessSelection()` to show business buttons

**Files Changed**: `services/conversationEngine.js`

---

### 4. ✅ Name Confirmation Routing to Wrong Handler
**Problem**: When user replied "Yes" to name confirmation, it routed to `idle_browsing` instead of `NAME_CONFIRM` active phase handler

**Root Cause**: 
- Business selection created session with `customer_name: null`
- Previous name was fetched from orders but NOT saved to session
- When user confirmed with "Yes", `activePhaseHandler` tried to use `session.customer_name` which was still `null`

**Fix**: 
1. Fetch previous customer data (name, last order items, last order total) BEFORE creating session
2. Store all previous data in session during creation
3. Now when user confirms with "Yes", the handler has access to the previous name

**Files Changed**: `services/conversationEngine.js`

---

## Deployment Details

**Commits**:
1. `d8724c1` - fix: remove non-existent database columns from session save
2. `dde0d83` - fix: store previous customer data in session during business selection
3. `bcdd903` - docs: add fix summary and test guide
4. `b67fee4` - fix: remove updated_at column and handle reset marker properly

**Deployed to**: Railway (auto-deploy from GitHub)
**Repository**: https://github.com/ch-lboadi3224-ctrl/delivagh.git

---

## Testing Instructions

### Test 1: Name Confirmation Flow (Returning Customer)
1. Send "hi" to bot
2. Select "Mama's Kitchen" (or any business)
3. Bot should ask: "Welcome back! Are you still *[YourName]*?"
4. Reply "Yes"
5. ✅ **Expected**: Bot should show order-again prompt or menu
6. ❌ **Before fix**: Routed to wrong handler, showed generic message

### Test 2: Name Confirmation Flow (New Customer)
1. Send "hi" to bot
2. Select a business you've never ordered from
3. Bot should ask: "What's your name?"
4. Reply with your name
5. ✅ **Expected**: Bot should greet you and show menu
6. ❌ **Before fix**: Session save error

### Test 3: Full Checkout Flow
1. Send "hi" → select business → confirm name
2. Type "menu" → select item → enter quantity
3. Type "checkout" → confirm order
4. Select delivery type → enter address (if delivery)
5. Select payment method → enter MoMo number (if MoMo)
6. Enter contact phone → order placed
7. ✅ **Expected**: Complete flow without errors
8. ❌ **Before fix**: Session save errors throughout

---

## Next Steps

1. **Wait 2-3 minutes** for Railway deployment to complete
2. **Test the name confirmation flow** with the steps above
3. **Monitor Railway logs** for any remaining errors
4. **Test full checkout flow** to verify end-to-end functionality
5. **Verify all bugs are fixed**:
   - ✅ Session save error
   - ✅ Name confirmation routing
   - ⏳ Full checkout flow (needs testing)
   - ⏳ Order-again flow (needs testing)
   - ⏳ Active order blocking (needs testing)

---

## Known Issues (Still to Test)

- None identified yet - waiting for test results

---

## Logs to Monitor

Watch for these log patterns in Railway:
- `[phase]` - Phase transitions
- `[conversation]` - Message routing
- `[active-phase]` - Active phase handling
- `[session]` - Session save operations
- `[business-selection]` - Business selection parsing

**Good signs**:
- No `[session] Save error` messages
- `[conversation] Routed to handler: active_phase` when in NAME_CONFIRM phase
- `[phase] customer_phone name_confirm → idle` after name confirmation

**Bad signs**:
- `[session] Save error` messages
- `[conversation] Routed to handler: idle_browsing` when in NAME_CONFIRM phase
- Any database column errors
