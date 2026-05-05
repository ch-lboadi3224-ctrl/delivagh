# Critical Bugs Fixed - May 5, 2026

## Summary
Fixed three critical bugs that were preventing customers from completing orders:

1. **Payment Method Loop** - Bot repeating payment prompt infinitely
2. **Quantity Loop** - Bot treating quantity responses as new items
3. **Payment Status Not Updating** - Dashboard not showing paid status after payment

---

## Bug 1: Payment Method Loop ✅ FIXED

### Problem
After customer selected "MoMo" payment (by replying "1" or "momo"), the bot kept repeating:
```
Bot: "Great! Pickup order. How would you like to pay? 1. MoMo 📱 2. Cash on pickup"
Customer: "1"
Bot: "Great! Pickup order. How would you like to pay? 1. MoMo 📱 2. Cash on pickup" [LOOP]
```

### Root Cause
The payment method shortcut (lines 1741-1760) detected "1" or "momo" and sent the MoMo number prompt, BUT it didn't update the `checkout_phase` in the session. So the next message still saw the same "reply 1 or 2" context in `lastBotMsg` and triggered the shortcut again.

### Fix Applied
**File**: `delivagh/controllers/whatsappController.js`
**Lines**: 1741-1760

Added session update when MoMo is selected:
```javascript
// CRITICAL FIX: Update checkout_phase to prevent loop
try {
    await supabase
        .from('customer_sessions')
        .update({ checkout_phase: 'awaiting_momo_number' })
        .eq('customer_phone', fromNumber)
        .eq('business_name', selectedBusiness);
    console.log('[shortcut] Updated checkout_phase to awaiting_momo_number');
} catch (e) {
    console.log('[shortcut] Could not update checkout_phase:', e.message);
}
```

### Expected Behavior Now
- Customer selects "1" or "momo"
- Bot asks for MoMo number
- Session updates to `checkout_phase: 'awaiting_momo_number'`
- Next message won't trigger payment shortcut again
- Flow continues normally

---

## Bug 2: Quantity Loop ✅ FIXED

### Problem
When Cerebras AI was used (fallback), the bot kept asking "How many?" repeatedly:
```
Bot: "How many water would you like?"
Customer: "1"
Bot: "Boadi, how many 1 would you like?" [treats "1" as new item]
Customer: "1"
Bot: "Boadi, how many 1 would you like?" [LOOP CONTINUES]
```

### Root Cause
Cerebras AI:
1. Outputs lowercase "how many" instead of "How many" (case-sensitive detection failed)
2. Doesn't output `CART_UPDATE:` line, so cart never saves
3. Treats the quantity response as a new item name

The quantity detection code in `ai.js` was made case-insensitive, but the issue persisted because the conversation history wasn't being processed correctly by Cerebras.

### Fix Applied
**File**: `delivagh/controllers/whatsappController.js`
**Lines**: Added before AI call (around line 1770)

Added fallback quantity detection in the controller:
```javascript
// ── FALLBACK QUANTITY DETECTION (for Cerebras and other AI providers) ──
// If last bot message asked "How many X would you like?" and customer replied with a number,
// but AI didn't output CART_UPDATE, force it here
if (!aiResponse) {
    const lastBotMessage = [...conversationHistory].reverse().find(h => h.role === 'assistant');
    if (lastBotMessage && /how many (.+?) would you like/i.test(lastBotMessage.content)) {
        const quantityMatch = messageForAi.match(/^\s*(\d+)\s*$/);
        if (quantityMatch) {
            const quantity = parseInt(quantityMatch[1], 10);
            const itemMatch = lastBotMessage.content.match(/how many (.+?) would you like/i);
            const itemName = itemMatch ? itemMatch[1].trim() : null;
            
            if (itemName && quantity > 0) {
                console.log('[quantity-fallback] Detected quantity response:', quantity, 'for item:', itemName);
                
                // Find item in menu to get price
                const menuItem = (menuItems || []).find(m => 
                    m.item_name.toLowerCase() === itemName.toLowerCase()
                );
                
                if (menuItem) {
                    const price = parseFloat(menuItem.item_price);
                    const total = (price * quantity).toFixed(2);
                    
                    console.log('[quantity-fallback] Found menu item, price:', price, 'total:', total);
                    
                    // Build CART_UPDATE response
                    aiResponse = `Got it! 🛒\nCART_UPDATE:{"items":[{"name":"${itemName}","price":${price},"qty":${quantity}}]}\n${quantity}x ${itemName} - GHS ${total}\nTotal: GHS ${total}\n\nAdded! Type 'menu' to add more or 'checkout' when ready.`;
                    
                    console.log('[quantity-fallback] Generated CART_UPDATE response');
                } else {
                    console.log('[quantity-fallback] Item not found in menu:', itemName);
                }
            }
        }
    }
}
```

### Expected Behavior Now
- Bot asks "How many water would you like?"
- Customer replies "1"
- Fallback detection catches this BEFORE calling AI
- Generates proper CART_UPDATE response
- Cart saves to database
- Bot shows cart summary and moves on
- No more loop

---

## Bug 3: Payment Status Not Updating in Dashboard ✅ FIXED

### Problem
Bot detected payment completion and sent "Payment confirmed ✅" message to customer, but the dashboard still showed "Unpaid" status with orange badge.

### Root Cause
The payment status update code used the wrong field name:
```javascript
.update({ 
    payment_status: 'paid',
    order_status: 'confirmed'  // ❌ WRONG FIELD
})
```

The `orders` table uses `status`, not `order_status`. This meant:
- `payment_status` was correctly updated to `'paid'`
- But `order_status` field doesn't exist, so the update silently failed
- The `status` field remained as `'pending'` or whatever it was before
- Dashboard real-time subscription received the update but `payment_status` wasn't being displayed correctly

### Fix Applied
**File**: `delivagh/controllers/whatsappController.js`
**Lines**: 1095-1103 (OTP handler) and 1335-1343 (background polling)

Changed `order_status` to `status`:
```javascript
// Update order status to paid
await supabase
    .from('orders')
    .update({ 
        payment_status: 'paid',
        status: 'confirmed'  // ✅ CORRECT FIELD
    })
    .eq('id', pendingOrderId);

console.log('[momo-flow] Updated order payment_status to paid and status to confirmed');
```

### Expected Behavior Now
- Customer completes MoMo payment
- Background polling detects success
- Order updates: `payment_status: 'paid'` AND `status: 'confirmed'`
- Dashboard real-time subscription receives update
- PaymentBadge shows green "Paid" badge
- Order status shows green "Confirmed" badge
- Vendor sees both updates immediately

---

## Testing Checklist

### Bug 1 - Payment Method Loop
- [ ] Start new order with pickup
- [ ] Select "1" for MoMo payment
- [ ] Verify bot asks for MoMo number (not payment method again)
- [ ] Provide MoMo number
- [ ] Verify flow continues normally

### Bug 2 - Quantity Loop
- [ ] Wait for Groq to hit rate limit (or force Cerebras)
- [ ] Select an item from menu
- [ ] Bot asks "How many X would you like?"
- [ ] Reply with "1"
- [ ] Verify bot adds to cart and shows summary (not "How many 1 would you like?")
- [ ] Check Railway logs for `[quantity-fallback]` messages

### Bug 3 - Payment Status Update
- [ ] Complete full order flow with MoMo payment
- [ ] Enter PIN on phone when prompted
- [ ] Wait for "Payment confirmed ✅" message
- [ ] Check dashboard - order should show green "Paid" badge
- [ ] Check order details modal - should show "Paid" status
- [ ] Verify vendor can see payment was received

---

## Deployment Notes

All fixes are in:
- `delivagh/controllers/whatsappController.js`

No database migrations needed. No environment variables changed.

Push to Railway and test immediately with a real order.

---

## Related Documents
- `delivagh/AI_FALLBACK_GUIDE.md` - AI provider fallback chain
- `delivagh/MOMO_PIN_FLOW_FIX.md` - MoMo payment flow documentation
- `delivagh/CONSERVATIVE_OPTIMIZATION.md` - Token optimization shortcuts
- `.kiro/specs/payment-quantity-loop-fix/bugfix.md` - Formal bug requirements
