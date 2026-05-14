# Phase Engine Quick Reference

## Phase Enum

```javascript
idle                  // No active flow
name_confirm          // Confirming customer name
browsing              // Browsing menu
item_qty              // Waiting for quantity
checkout_confirm      // Order summary confirmation
delivery_type         // Pickup or delivery
address               // Delivery address input
payment_method        // MoMo or cash
momo_number           // MoMo number choice
momo_number_input     // MoMo number text input
contact_phone         // Contact phone choice
contact_phone_input   // Contact phone text input
order_placed          // Terminal state
```

## Button Slugs

| Slug | Action |
|------|--------|
| `order_again_yes` | Rebuild cart from last order |
| `order_again_no` | Show menu |
| `confirm_order` | Go to delivery type |
| `change_items` | Show menu, keep cart |
| `cancel_order` | Clear cart, go to idle |
| `pickup` | Set pickup, go to payment |
| `delivery` | Set delivery, go to address |
| `pay_momo` | Go to MoMo number |
| `pay_cash` | Go to contact phone |
| `momo_same` | Use WhatsApp number |
| `momo_diff` | Ask for MoMo number text |
| `contact_same_wa` | Use WhatsApp, place order |
| `contact_same_momo` | Use MoMo number, place order |
| `contact_diff` | Ask for contact text |
| `keep_order` | Keep active order |
| `check_status` | Show order status |
| `cancel_and_reorder` | Cancel order, show menu |

## Session Fields

```javascript
// Identity
phone_number          // "whatsapp:+233241234567"
business_name         // "Test Restaurant"
order_name            // "John"

// Phase state
phase                 // Current phase (see enum above)
cart                  // [{ item_name, item_price, quantity }]
pending_item          // { item_name, item_price }

// Checkout state
delivery_type         // "pickup" | "delivery"
delivery_address      // "Platinum"
momo_number           // "0241234567"
contact_phone         // "0241234567"

// Order history
last_order_items      // "1x Water - GHS 1.00, 2x Kelewele - GHS 30.00"
last_order_total      // 31.00
last_order_name       // "John"

// Conversation
conversation_history  // [{ role, content, created_at }]
awaiting_text_choice  // true | false
text_choice_options   // [{ id, title }]
```

## Common Commands

| Command | Action |
|---------|--------|
| `hi` | Reset session (if no recent activity) |
| `menu` | Show menu list |
| `checkout` | Go to checkout confirm |
| `status` | Check order status |
| `back` | Go to business selection |

## Routing Priority

1. **Button payload** (`ai_btn_*`) → `handleButtonPayload`
2. **Text choice** (`awaiting_text_choice = true`) → `handleTextChoice`
3. **Active phase** (not idle/browsing/name_confirm) → `handleActivePhase`
4. **Idle/browsing** → `handleIdleBrowsing`

## Phase Transitions

```
idle → browsing (menu command)
browsing → item_qty (item selected)
item_qty → browsing (quantity provided)
browsing → checkout_confirm (checkout command)
checkout_confirm → delivery_type (confirm order)
delivery_type → address (delivery selected)
delivery_type → payment_method (pickup selected)
address → payment_method (address provided)
payment_method → momo_number (MoMo selected)
payment_method → contact_phone (cash selected)
momo_number → contact_phone (MoMo number provided)
momo_number → momo_number_input (different number)
momo_number_input → contact_phone (number validated)
contact_phone → order_placed (phone provided)
contact_phone → contact_phone_input (different number)
contact_phone_input → order_placed (number validated)
order_placed → idle (order confirmed)
```

## Validation Rules

### Phone Number
- Regex: `/^(0\d{9}|233\d{9})$/`
- Valid: `0241234567`, `233241234567`
- Invalid: `241234567`, `+233241234567`, `024-123-4567`

### Quantity
- Range: 1-20
- Valid: `1`, `2`, `just 1`, `2 please`, `one`, `two`
- Invalid: `0`, `21`, `abc`, `-1`

### Address
- Any non-empty string
- Valid: `platinum`, `osborn`, `KT Hall`, `behind school`, `room 12`
- Invalid: `` (empty string)

## Error Messages

| Scenario | Message |
|----------|---------|
| Invalid quantity | "Please reply with a number (e.g. 1, 2, 3)" |
| Invalid phone | "Please enter a valid Ghanaian number (e.g. 0241234567)" |
| Empty address | "Please type your delivery address." |
| Empty cart | "Your cart is empty! Type 'menu' to browse." |
| Active order | "You already have an active order with us!" |

## Debugging

### Check current phase
```sql
SELECT phone_number, phase, cart, delivery_type 
FROM customer_sessions 
WHERE phone_number = 'whatsapp:+233241234567';
```

### Check phase transitions
```bash
tail -f logs/app.log | grep "\[phase\]"
```

### Check button payloads
```bash
tail -f logs/app.log | grep "\[button\]"
```

### Check session saves
```bash
tail -f logs/app.log | grep "\[session\]"
```

### Check order placement
```sql
SELECT id, customer_phone, items, total_amount, status, created_at 
FROM orders 
WHERE customer_phone = 'whatsapp:+233241234567' 
ORDER BY created_at DESC 
LIMIT 5;
```

## Common Issues

### Issue: Phase stuck
**Cause**: `setPhase()` not called  
**Fix**: Use `setPhase(session, PHASES.NEW_PHASE)` instead of `session.phase = 'new_phase'`

### Issue: Cart not saving
**Cause**: Cart is string instead of array  
**Fix**: Ensure `cart` column is JSONB type

### Issue: Buttons not sending
**Cause**: WhatsApp API error  
**Fix**: This is expected. Fallback to numbered text will handle it.

### Issue: Order-again not showing
**Cause**: `last_order_items` or `last_order_total` is null  
**Fix**: Ensure `placeOrder()` saves both fields

### Issue: Address not saved
**Cause**: Phase skipped address step  
**Fix**: Ensure `delivery_type = 'delivery'` triggers `phase = address`

## Performance Tips

### Use indexes
```sql
CREATE INDEX idx_customer_sessions_phase ON customer_sessions(phase);
CREATE INDEX idx_customer_sessions_phone_business ON customer_sessions(phone_number, business_name);
CREATE INDEX idx_orders_customer_status ON orders(customer_phone, status);
```

### Cache sessions
```javascript
// Redis cache
const session = await redis.get(`session:${fromNumber}`);
if (!session) {
    session = await loadSession(fromNumber);
    await redis.set(`session:${fromNumber}`, JSON.stringify(session), 'EX', 3600);
}
```

### Batch session saves
```javascript
// Save session only after final phase transition
if (result.finalPhase) {
    await saveSession(session);
}
```

## Testing Checklist

- [ ] New customer flow
- [ ] Menu browsing
- [ ] Item selection
- [ ] Quantity input
- [ ] Checkout flow
- [ ] Delivery address
- [ ] Payment method
- [ ] MoMo number
- [ ] Contact phone
- [ ] Order placement
- [ ] Order-again flow
- [ ] Active order block
- [ ] Button fallback
- [ ] Error handling

## Useful SQL Queries

### Reset a customer session
```sql
DELETE FROM customer_sessions WHERE phone_number = 'whatsapp:+233241234567';
DELETE FROM conversation_history WHERE customer_phone = 'whatsapp:+233241234567';
DELETE FROM carts WHERE customer_phone = 'whatsapp:+233241234567';
```

### Check all active sessions
```sql
SELECT phone_number, business_name, phase, 
       jsonb_array_length(cart) as cart_items,
       delivery_type, updated_at
FROM customer_sessions
WHERE phase != 'idle'
ORDER BY updated_at DESC;
```

### Check orders by phase
```sql
SELECT cs.phase, COUNT(*) as count
FROM customer_sessions cs
GROUP BY cs.phase
ORDER BY count DESC;
```

### Find stuck sessions
```sql
SELECT phone_number, business_name, phase, updated_at
FROM customer_sessions
WHERE updated_at < NOW() - INTERVAL '1 hour'
AND phase NOT IN ('idle', 'order_placed');
```

## Environment Variables

```bash
# WhatsApp
META_PHONE_NUMBER_ID=your_phone_number_id
META_ACCESS_TOKEN=your_access_token

# Supabase
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your_service_role_key

# AI (optional)
GROQ_API_KEY=your_groq_key
CEREBRAS_API_KEY=your_cerebras_key
```

## File Structure

```
delivagh/
├── services/
│   ├── conversationEngine.js      # Main entry point
│   ├── phaseRouter.js              # Phase enum and routing
│   ├── buttonHandler.js            # Button payload handler
│   ├── activePhaseHandler.js       # Free-text input handler
│   ├── orderHandler.js             # Order placement
│   └── whatsappHelpers.js          # WhatsApp API helpers
├── migrations/
│   └── add_phase_columns.sql       # Database schema
└── controllers/
    └── whatsappController.js       # Integration point
```

## Support

For issues or questions:
1. Check logs first
2. Verify database schema
3. Review `PHASE_ENGINE_IMPLEMENTATION.md`
4. Check `INTEGRATION_CHECKLIST.md`

---

**Last Updated**: 2026-05-14  
**Version**: 1.0.0  
**Status**: Production Ready
