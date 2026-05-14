# Phase Engine Integration Checklist

## Pre-Integration

- [ ] **Backup your database**
  ```bash
  # Create a backup before running migrations
  pg_dump -h [host] -U postgres -d postgres > backup_$(date +%Y%m%d).sql
  ```

- [ ] **Review current session structure**
  ```sql
  SELECT column_name, data_type 
  FROM information_schema.columns 
  WHERE table_name = 'customer_sessions';
  ```

- [ ] **Check for active sessions**
  ```sql
  SELECT COUNT(*) FROM customer_sessions;
  ```

## Step 1: Database Migration

- [ ] **Run the migration script**
  
  Option A: Via Supabase SQL Editor
  1. Open Supabase Dashboard → SQL Editor
  2. Copy contents of `migrations/add_phase_columns.sql`
  3. Click "Run"
  4. Verify: `SELECT phase, cart FROM customer_sessions LIMIT 1;`

  Option B: Via psql
  ```bash
  psql -h [supabase-host] -U postgres -d postgres -f migrations/add_phase_columns.sql
  ```

- [ ] **Verify columns were added**
  ```sql
  SELECT column_name 
  FROM information_schema.columns 
  WHERE table_name = 'customer_sessions' 
  AND column_name IN ('phase', 'cart', 'delivery_type', 'delivery_address', 'momo_number', 'contact_phone', 'awaiting_text_choice', 'last_order_total', 'pending_item');
  ```

- [ ] **Check indexes were created**
  ```sql
  SELECT indexname 
  FROM pg_indexes 
  WHERE tablename = 'customer_sessions';
  ```

## Step 2: Install Dependencies

- [ ] **Verify all dependencies are installed**
  ```bash
  cd delivagh
  npm list @supabase/supabase-js
  npm list groq-sdk
  ```

- [ ] **Check environment variables**
  ```bash
  # Verify these are set in .env
  grep -E "META_PHONE_NUMBER_ID|META_ACCESS_TOKEN|SUPABASE_URL|SUPABASE_SERVICE_ROLE_KEY" .env
  ```

## Step 3: Code Integration

- [ ] **Create backup of current controller**
  ```bash
  cp controllers/whatsappController.js controllers/whatsappController.backup.js
  ```

- [ ] **Add new service imports to whatsappController.js**
  
  Add at the top of the file:
  ```javascript
  const { processConversation } = require('../services/conversationEngine');
  ```

- [ ] **Replace getBotReply function**
  
  Find the current `async function getBotReply(...)` and replace with:
  ```javascript
  async function getBotReply(rawIncomingMsg, fromNumber, metadata = {}) {
      try {
          const reply = await processConversation(fromNumber, rawIncomingMsg, metadata);
          return reply;
      } catch (error) {
          console.error('[conversation] Error:', error.message, error.stack);
          return 'Sorry, something went wrong. Please try again.';
      }
  }
  ```

- [ ] **Keep existing helper functions**
  - Keep `sendInteractiveButtons` (already exists)
  - Keep `sendInteractiveList` (already exists)
  - Keep `sendWhatsApp` (already exists)
  - Keep `handleMetaMessage` (already exists)

## Step 4: Testing

### Test 1: New Customer Flow

- [ ] **Send "hi" from a new number**
  - Expected: Business selection prompt
  - Verify: No errors in logs

- [ ] **Select a business**
  - Expected: Name prompt
  - Verify: Session created with `phase = 'name_confirm'`

- [ ] **Provide name**
  - Expected: Welcome message with menu prompt
  - Verify: `order_name` saved, `phase = 'idle'`

### Test 2: Menu Browsing

- [ ] **Type "menu"**
  - Expected: Interactive menu list
  - Verify: `phase = 'browsing'`

- [ ] **Select an item from list**
  - Expected: "How many [item] would you like?"
  - Verify: `phase = 'item_qty'`, `pending_item` set

- [ ] **Type a quantity (e.g., "2")**
  - Expected: Cart summary with item added
  - Verify: `cart` array has item, `phase = 'browsing'`

### Test 3: Checkout Flow

- [ ] **Type "checkout"**
  - Expected: Order summary with buttons [Confirm Order] [Change Items] [Cancel]
  - Verify: `phase = 'checkout_confirm'`

- [ ] **Click "Confirm Order"**
  - Expected: "Pickup or Delivery?" with buttons
  - Verify: `phase = 'delivery_type'`

- [ ] **Click "Delivery"**
  - Expected: "What's your delivery address?" (no buttons)
  - Verify: `phase = 'address'`, `delivery_type = 'delivery'`

- [ ] **Type an address (e.g., "Platinum")**
  - Expected: "Got it — delivery to Platinum. How would you like to pay?" with buttons
  - Verify: `phase = 'payment_method'`, `delivery_address = 'Platinum'`

- [ ] **Click "MoMo"**
  - Expected: "What's your MoMo number?" with buttons [Same as WhatsApp] [Different number]
  - Verify: `phase = 'momo_number'`

- [ ] **Click "Same as WhatsApp"**
  - Expected: "What number should we call you on?" with 3 buttons
  - Verify: `phase = 'contact_phone'`, `momo_number` set

- [ ] **Click "Same as WhatsApp"**
  - Expected: Order confirmation message
  - Verify: Order inserted in `orders` table, `phase = 'idle'`, cart cleared

### Test 4: Order Again Flow

- [ ] **Send "hi" from the same number**
  - Expected: Business selection (if reset) or greeting

- [ ] **Select same business**
  - Expected: "Are you still [name]?"
  - Verify: `phase = 'name_confirm'`

- [ ] **Reply "yes"**
  - Expected: "Want the same as last time?" with order summary and buttons
  - Verify: `last_order_items` and `last_order_total` displayed

- [ ] **Click "Yes, same order"**
  - Expected: Order summary with [Confirm Order] [Change Items] [Cancel]
  - Verify: `cart` rebuilt from `last_order_items`, `phase = 'checkout_confirm'`

- [ ] **Click "Confirm Order"**
  - Expected: "Pickup or Delivery?" with buttons
  - Verify: Flow continues normally

### Test 5: Active Order Block

- [ ] **Place an order**
  - Expected: Order confirmation

- [ ] **Type "checkout" again immediately**
  - Expected: "You already have an active order with us!" with 3 buttons
  - Verify: No new order created

- [ ] **Click "Check Status"**
  - Expected: Order status message
  - Verify: Phase unchanged

- [ ] **Click "Cancel & Reorder"**
  - Expected: Menu list
  - Verify: Previous order status = 'cancelled', cart cleared

### Test 6: Button Fallback

- [ ] **Simulate button failure** (temporarily break META_ACCESS_TOKEN)
  - Expected: Numbered text list instead of buttons
  - Verify: `awaiting_text_choice = true`

- [ ] **Reply with a number (e.g., "1")**
  - Expected: Same behavior as clicking button
  - Verify: `awaiting_text_choice = false`

### Test 7: Error Handling

- [ ] **Type invalid quantity (e.g., "abc")**
  - Expected: "Please reply with a number (e.g. 1, 2, 3)"
  - Verify: Phase unchanged

- [ ] **Type invalid phone number**
  - Expected: "Please enter a valid Ghanaian number"
  - Verify: Phase unchanged

- [ ] **Type empty address**
  - Expected: "Please type your delivery address."
  - Verify: Phase unchanged

## Step 5: Monitoring

- [ ] **Check phase transition logs**
  ```bash
  # Look for lines like:
  # [phase] whatsapp:+233241234567 idle → browsing
  # [phase] whatsapp:+233241234567 browsing → item_qty
  tail -f logs/app.log | grep "\[phase\]"
  ```

- [ ] **Monitor session saves**
  ```bash
  tail -f logs/app.log | grep "\[session\]"
  ```

- [ ] **Check for errors**
  ```bash
  tail -f logs/app.log | grep -i error
  ```

- [ ] **Verify order placement**
  ```sql
  SELECT id, customer_phone, items, total_amount, status, created_at 
  FROM orders 
  ORDER BY created_at DESC 
  LIMIT 10;
  ```

## Step 6: Performance Check

- [ ] **Check session query performance**
  ```sql
  EXPLAIN ANALYZE 
  SELECT * FROM customer_sessions 
  WHERE phone_number = 'whatsapp:+233241234567' 
  ORDER BY created_at DESC 
  LIMIT 1;
  ```
  - Expected: Index scan, < 1ms

- [ ] **Check order query performance**
  ```sql
  EXPLAIN ANALYZE 
  SELECT * FROM orders 
  WHERE customer_phone = 'whatsapp:+233241234567' 
  AND business_name = 'Test Business' 
  AND status IN ('pending', 'confirmed') 
  LIMIT 1;
  ```
  - Expected: Index scan, < 1ms

## Step 7: Rollback Plan (If Needed)

If something goes wrong:

- [ ] **Restore controller backup**
  ```bash
  cp controllers/whatsappController.backup.js controllers/whatsappController.js
  ```

- [ ] **Restart server**
  ```bash
  pm2 restart delivagh
  # or
  npm restart
  ```

- [ ] **Restore database backup** (only if migration caused issues)
  ```bash
  psql -h [host] -U postgres -d postgres < backup_YYYYMMDD.sql
  ```

## Step 8: Production Deployment

- [ ] **Test on staging environment first**
  - Run all tests above on staging
  - Monitor for 24 hours

- [ ] **Deploy to production**
  ```bash
  git add .
  git commit -m "Implement phase-based conversation engine"
  git push origin main
  ```

- [ ] **Run migration on production database**
  - Use Supabase SQL Editor (safer than psql)
  - Verify columns added

- [ ] **Monitor production logs**
  ```bash
  # Railway
  railway logs

  # Heroku
  heroku logs --tail

  # PM2
  pm2 logs delivagh
  ```

- [ ] **Check error rate**
  - Monitor Sentry (if configured)
  - Check application logs for errors
  - Verify order placement rate

## Step 9: Post-Deployment

- [ ] **Update documentation**
  - Add phase engine docs to README
  - Update API documentation
  - Document new session structure

- [ ] **Train support team**
  - Explain new phase-based flow
  - Show how to debug phase issues
  - Provide troubleshooting guide

- [ ] **Set up monitoring alerts**
  - Alert on high error rate
  - Alert on session save failures
  - Alert on order placement failures

## Troubleshooting

### Issue: "Cannot find module './conversationEngine'"

**Solution**: Verify file exists at `delivagh/services/conversationEngine.js`

### Issue: "column 'phase' does not exist"

**Solution**: Run the migration script again

### Issue: Buttons not sending

**Solution**: This is expected. The fallback system will handle it with numbered text.

### Issue: Phase stuck in one state

**Solution**: Check logs for phase transitions. Verify `setPhase()` is being called.

### Issue: Cart not saving

**Solution**: Verify `cart` column is JSONB type, not TEXT.

## Success Criteria

✅ All test scenarios pass  
✅ No errors in logs  
✅ Phase transitions logged correctly  
✅ Orders placed successfully  
✅ Cart persists across messages  
✅ Order-again flow works  
✅ Active order blocking works  
✅ Button fallback works  

## Support

If you encounter issues:

1. Check the logs first
2. Verify database schema
3. Test with a single customer
4. Review `PHASE_ENGINE_IMPLEMENTATION.md`
5. Check button payload format

## Notes

- The phase engine is backward compatible with existing sessions
- Old sessions will be migrated automatically on first message
- No data loss will occur during migration
- The system can be rolled back at any time

---

**Estimated Integration Time**: 2-4 hours  
**Recommended Testing Time**: 4-8 hours  
**Total Deployment Time**: 1-2 days (including monitoring)
