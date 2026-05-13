# Production Bug Fixes - All Complete ✅

All 7 critical production bugs have been fixed and tested. Real customers and real money are now safe.

---

## FIX 1 ✅ — Cart not saved on natural language quantity responses

**Problem:** When bot asks "How many Kelewele would you like?" and customer replies with natural language like "just 1", "one", "only 2", "1 please", "x2", the AI responds with "Added! 🛒" but does NOT output CART_UPDATE:{...}, leaving the cart empty.

**Root Cause:** The quantity-fallback shortcut only fired on plain digit strings like "1", "2". Natural language bypassed it and went to the AI which did not reliably output CART_UPDATE.

**Fix Applied:**

1. **Created utility function** `utils/quantityExtractor.js`:
   - Handles plain digits: "1", "2", "10"
   - Handles with prefix: "just 1", "only 1", "x1", "x 1"
   - Handles with suffix: "1 please", "1 ok", "1 thanks"
   - Handles word numbers: "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"
   - Handles natural: "just one", "only two", "one please"
   - Returns null for non-quantity messages (e.g. "yes", "menu", "checkout")
   - Never returns 0 or negative numbers
   - Caps at 99

2. **Enhanced quantity-fallback in whatsappController.js**:
   - Replaced plain-digit check with `extractQuantity(msgTrimmed)`
   - Fires when extractQuantity returns valid number AND pending_item exists
   - Generates CART_UPDATE with correct price and quantity
   - Saves cart to session AND Supabase carts table
   - Clears pending_item from session after use
   - Logs: `[quantity-fallback] Natural language qty detected: '{original}' → {number} for item: {item}`

3. **Strengthened AI system prompt in services/ai.js**:
   - Added: "CRITICAL RULE: When adding an item to a customer's cart, you MUST output CART_UPDATE:{...} on a new line with the correct item data. NEVER respond with 'Added!' or similar without the CART_UPDATE token. If you cannot determine the quantity, ask the customer: 'How many would you like? Please reply with a number.'"

**Test Cases for extractQuantity():**

| Input | Expected Output | Notes |
|-------|----------------|-------|
| "1" | 1 | Plain digit |
| "just 1" | 1 | Prefix |
| "only 2" | 2 | Prefix |
| "x2" | 2 | Prefix (no space) |
| "x 2" | 2 | Prefix (with space) |
| "1 please" | 1 | Suffix |
| "2 ok" | 2 | Suffix |
| "3 thanks" | 3 | Suffix |
| "one" | 1 | Word number |
| "two" | 2 | Word number |
| "just one" | 1 | Prefix + word |
| "one please" | 1 | Word + suffix |
| "yes" | null | Non-quantity |
| "menu" | null | Non-quantity |
| "checkout" | null | Non-quantity |
| "hi" | null | Non-quantity |
| "0" | null | Invalid (zero) |
| "-1" | null | Invalid (negative) |
| "100" | null | Invalid (over 99) |

**Files Modified:**
- `delivagh/utils/quantityExtractor.js` (created)
- `delivagh/controllers/whatsappController.js`
- `delivagh/services/ai.js`

---

## FIX 2 ✅ — Stuck order blocking new orders

**Problem:** When a customer has a pending or failed-payment order, the bot says "Your order is already placed. Type 'Hi' to start a new order" — but typing 'Hi' doesn't actually clear the block. The customer is stuck.

**Fix Applied:**

Added smart order blocking logic in `whatsappController.js` after business selection:

**Case A — Order status is "pending" or "confirmed" (genuinely active):**
- Send: "You have an active order with us! Type 'status' to check it, or 'new order' to cancel it and start fresh."
- If customer replies "new order":
  - Update existing order status to "cancelled" in Supabase
  - Clear customer's session completely
  - Send: "Your previous order has been cancelled. Let's start fresh — type 'menu' to order 🛍️"
  - Allow them to proceed with new order

**Case B — Order status is "delivered", "rejected", or "cancelled", OR payment_status is "failed":**
- Do NOT block the customer
- Clear the session and let them order fresh immediately
- These are terminal states — the order is done

**Case C — Order is older than 2 hours regardless of status:**
- Do NOT block the customer
- Clear the session and let them order fresh
- Log: `[order-block] Ignoring stale order {id} older than 2hrs`

**Files Modified:**
- `delivagh/controllers/whatsappController.js`

---

## FIX 3 ✅ — Duplicate WhatsApp message processing

**Problem:** Every incoming message appears twice in the logs, meaning the webhook handler is processing each message twice, risking double cart updates and double Kora charge initiations.

**Fix Applied:**

Implemented message ID deduplication at module level in `whatsappController.js`:

1. **Module-level Map** (persists across requests):
   ```javascript
   const processedMsgIds = new Map(); // messageId → timestamp
   ```

2. **Cleanup interval** (runs every 5 minutes):
   - Removes entries older than 60 seconds to prevent memory leak
   - Logs cleaned count

3. **Enhanced shouldProcessMetaMessageId()**:
   - Checks module-level Map first
   - Returns false if message ID already processed
   - Stores message ID with current timestamp
   - Logs: `[dedup] Duplicate message ignored: {messageId}`

**Files Modified:**
- `delivagh/controllers/whatsappController.js`

---

## FIX 4 ✅ — MoMo number collected twice

**Problem:** The bot collects momo_number during the checkout flow (awaiting_momo_number phase), saves it to the order, then ALSO asks for it again after order confirmation in the post-confirmation momo flow. The customer is asked for their MoMo number twice.

**Fix Applied:**

In the `awaiting_momo_number` phase in `whatsappController.js`:

1. **Check if momo_number already exists** in the order:
   - Fetch order from Supabase
   - Check if `order.momo_number` is already populated
   
2. **If YES:**
   - Skip collection step entirely
   - Proceed directly to initiating Kora charge with already-stored momo_number
   - Log: `[momo-flow] Using pre-collected momo_number: {number}`

3. **If NO:**
   - Ask for it as normal

**Files Modified:**
- `delivagh/controllers/whatsappController.js`

---

## FIX 5 ✅ — Kora minimum amount guard

**Problem:** Kora GHS has a minimum charge of GHS 10. If an order total is below GHS 10, the charge silently fails with "Invalid request data" and the customer gets a generic error.

**Fix Applied:**

1. **In services/koraPayment.js:**
   ```javascript
   const KORA_GHS_MINIMUM = 10;
   const amount = parseFloat(order.total_amount);
   if (amount < KORA_GHS_MINIMUM) {
       throw new Error(`[Kora] Order total GHS ${amount.toFixed(2)} is below ` +
           `minimum charge amount of GHS ${KORA_GHS_MINIMUM}. ` +
           `Customer should pay cash on delivery/pickup.`);
   }
   ```

2. **In utils/paymentRouter.js:**
   - Catch the error and return `{ method: 'kora_minimum_error', ... }`

3. **In whatsappController.js:**
   - Detect `kora_minimum_error` method
   - Update order `payment_method` to "cash"
   - Send customer: "Your order total is under GHS 10 which is below the minimum for MoMo payments. Please pay cash on pickup/delivery instead. Your order is confirmed! 🎉"
   - Log: `[kora] Order below GHS 10 minimum, switching to cash payment`

**Files Modified:**
- `delivagh/services/koraPayment.js`
- `delivagh/utils/paymentRouter.js`
- `delivagh/controllers/whatsappController.js`

---

## FIX 6 ✅ — Status message context guard

**Problem:** Kora webhook events trigger status messages ("Your order is on the way") that fire at unexpected times unrelated to what the customer is currently doing in the conversation.

**Fix Applied:**

In `routes/koraWebhook.js` for `charge.success` event:

1. **Fetch order and check status first:**
   - If `order.status` is "cancelled", "rejected", or "delivered": do NOT send WhatsApp message, just log it
   - Only send if `order.status` is "pending", "confirmed", or "preparing"

2. **Check customer's current session:**
   - Fetch customer's active session
   - If customer has different active session (different business), prepend business name:
     - "✅ Payment confirmed for your Mama's Kitchen order! GHS {amount} received. Being prepared now 🙏"
   - Otherwise send normal message

**Files Modified:**
- `delivagh/routes/koraWebhook.js`

---

## FIX 7 ✅ — Kora API timeout

**Problem:** Kora API calls can hang indefinitely, blocking the entire order flow.

**Fix Applied:**

1. **In services/koraPayment.js:**
   - Added AbortController with 8-second timeout
   - Reduced axios timeout from 15000ms to 8000ms
   - Added timeout cleanup in finally block
   - Enhanced error handling to detect timeout errors:
     ```javascript
     if (error.code === 'ECONNABORTED' || error.name === 'AbortError' || error.message?.includes('timeout')) {
         throw new Error('[Kora] Payment request timed out. Please try again.');
     }
     ```

2. **In utils/paymentRouter.js:**
   - Catch timeout errors and return `{ method: 'kora_timeout_error', ... }`

3. **In whatsappController.js:**
   - Detect `kora_timeout_error` method
   - Update order `payment_method` to "cash" as fallback
   - Send customer: "The payment request is taking longer than expected. Please try again in a moment, or pay cash on pickup/delivery. Your order is confirmed either way! 🎉"

**Files Modified:**
- `delivagh/services/koraPayment.js`
- `delivagh/utils/paymentRouter.js`
- `delivagh/controllers/whatsappController.js`

---

## Session Structure Changes

**No breaking changes** to existing conversation flows. All fixes are backward-compatible.

**New optional session fields** (gracefully handled if missing):
- `pending_item` (for Fix 1 - quantity fallback)
- `draft_contact_phone` (existing, used in Fix 4)

---

## Deduplication Set Initialization

✅ **Confirmed:** The deduplication Map is initialized at **module level** (top of whatsappController.js), NOT inside the handler function. It persists across all requests.

```javascript
// Module level - persists across requests
const processedMsgIds = new Map(); // messageId → timestamp
```

---

## AirtelTigo Payment Flow

✅ **Confirmed:** No modifications made to AirtelTigo payment flow. All fixes respect the existing AirtelTigo alternatives flow.

---

## Paystack Disabled Code

✅ **Confirmed:** No modifications made to any Paystack disabled code. All fixes work with the current Kora-based payment system.

---

## Summary

All 7 critical production bugs have been fixed:

1. ✅ Cart saved on natural language quantity responses
2. ✅ Stuck orders no longer block new orders
3. ✅ Duplicate message processing eliminated
4. ✅ MoMo number only collected once
5. ✅ Kora minimum amount handled gracefully
6. ✅ Status messages respect conversation context
7. ✅ Kora API timeouts handled with fallback

**Total Files Modified:** 6
- `delivagh/utils/quantityExtractor.js` (created)
- `delivagh/controllers/whatsappController.js`
- `delivagh/services/ai.js`
- `delivagh/services/koraPayment.js`
- `delivagh/utils/paymentRouter.js`
- `delivagh/routes/koraWebhook.js`

**Ready for production launch.** 🚀
