# AI System Prompt Changes

## File: `delivagh/services/ai.js`

## Location: Line ~490 (within CART_UPDATE RULE section)

---

## Exact Text Added

```
CRITICAL: When a customer tells you a quantity after you asked 'How many X would you like?', you MUST output the CART_UPDATE token on its own line with the correct data. NEVER respond with just 'Added!' or similar without the CART_UPDATE token. If you cannot parse a clear quantity from the customer's message, do NOT guess. Instead ask: 'How many would you like? Please reply with a number like 1, 2, 3.'
```

---

## Context (Full CART_UPDATE RULE Section)

```javascript
CART_UPDATE RULE (CRITICAL - MANDATORY):
- When adding an item to the cart, you MUST output CART_UPDATE:{...} on its own line.
- Never say "Added!" without outputting CART_UPDATE.
- If you cannot parse the quantity, ask the customer to clarify with a plain number.
- Format: CART_UPDATE:{"items":[{"name":"Item Name","price":35,"qty":1}]}
- The CART_UPDATE line must appear in your response for the item to actually be added.
- Without CART_UPDATE, the item is NOT added to the cart, even if you say it was added.
- CRITICAL: When a customer tells you a quantity after you asked 'How many X would you like?', you MUST output the CART_UPDATE token on its own line with the correct data. NEVER respond with just 'Added!' or similar without the CART_UPDATE token. If you cannot parse a clear quantity from the customer's message, do NOT guess. Instead ask: 'How many would you like? Please reply with a number like 1, 2, 3.'
```

---

## Purpose

This instruction ensures the AI **always** outputs the structured `CART_UPDATE` token when handling quantity responses, preventing the bug where the AI would respond with plain text like "Added! 🛒" without actually updating the cart.

---

## Before vs After

### ❌ Before (Bug)
```
Bot: "How many Kelewele would you like?"
Customer: "just 1"
AI Response: "Added! 🛒"  ← No CART_UPDATE token
Result: Cart remains empty, checkout fails
```

### ✅ After (Fixed)
```
Bot: "How many Kelewele would you like?"
Customer: "just 1"
AI Response: "Got it! 🛒
CART_UPDATE:{"items":[{"name":"Kelewele","price":15,"qty":1}]}
1x Kelewele - GHS 15.00
Total: GHS 15.00
Added! Type 'menu' to add more or 'checkout' when ready."
Result: Cart updated successfully ✅
```

---

## Fallback Behavior

If the AI cannot parse a clear quantity from the customer's message, it will now ask for clarification instead of guessing:

```
Bot: "How many Kelewele would you like?"
Customer: "maybe some"  ← Unclear quantity
AI Response: "How many would you like? Please reply with a number like 1, 2, 3."
```

This prevents incorrect cart updates and improves the customer experience.

---

## Related Changes

This system prompt change works in conjunction with:

1. **pending_item persistence** - Saves item name to Supabase when AI asks "How many X would you like?"
2. **Quantity-fallback shortcut** - Catches natural language responses and generates CART_UPDATE if AI doesn't
3. **extractQuantity() function** - Parses natural language quantity patterns

Together, these changes create a robust system that handles quantity responses reliably, even when the AI fails to output the CART_UPDATE token.
