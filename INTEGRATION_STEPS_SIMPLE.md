# Simple Integration Steps

## ✅ Step 1: Database Migration (DONE)

The migration script has been fixed to use `customer_phone` instead of `phone_number`.

**Run this in Supabase SQL Editor:**

```sql
-- Copy the contents of migrations/add_phase_columns.sql and run it
```

The file is already open in your editor. Just copy and paste it into Supabase SQL Editor and click "Run".

---

## ✅ Step 2: Replace getBotReply Function

You have 2 options:

### Option A: Manual Replacement (Recommended)

1. Open `controllers/whatsappController.js`
2. Find the `async function getBotReply(rawIncomingMsg, fromNumber, metadata = {})` function (around line 834)
3. Replace the ENTIRE function (all ~2800 lines) with this simple version:

```javascript
async function getBotReply(rawIncomingMsg, fromNumber, metadata = {}) {
    try {
        console.log('[getBotReply] Processing message from', fromNumber);
        const reply = await processConversation(fromNumber, rawIncomingMsg, metadata);
        console.log('[getBotReply] Reply generated, length:', reply ? reply.length : 0);
        return reply;
    } catch (error) {
        console.error('[getBotReply] Error:', error.message, error.stack);
        return 'Sorry, something went wrong. Please try again.';
    }
}
```

**That's it!** The import is already there on line 3:
```javascript
const { processConversation } = require('../services/conversationEngine');
```

### Option B: Use the New File

1. Delete the old `getBotReply` function from `controllers/whatsappController.js`
2. Add this line at the top:
```javascript
const { getBotReply } = require('./getBotReply_new');
```

---

## ✅ Step 3: Test

1. Restart your server:
```bash
npm restart
# or
pm2 restart delivagh
```

2. Send a test message to your WhatsApp bot:
   - Send "hi"
   - You should see business selection

3. Watch the logs:
```bash
tail -f logs/app.log | grep "\[phase\]"
```

You should see phase transitions like:
```
[phase] whatsapp:+233241234567 idle → browsing
[phase] whatsapp:+233241234567 browsing → item_qty
```

---

## 🔄 Rollback (If Needed)

If something goes wrong:

```bash
cd c:\Users\USER\Desktop\delivagh
Copy-Item "controllers/whatsappController.backup.js" "controllers/whatsappController.js" -Force
npm restart
```

---

## 📝 What Changed

**Before:**
- 2800+ lines of complex logic in `getBotReply`
- AI-based routing decisions
- Hard to debug

**After:**
- 10 lines in `getBotReply` (just a wrapper)
- Phase-based routing (deterministic)
- Easy to debug with phase logs

---

## 🎯 Next Steps

After integration works:

1. Test all flows (see `INTEGRATION_CHECKLIST.md`)
2. Monitor logs for errors
3. Check that orders are being placed correctly
4. Verify phase transitions are logged

---

## 💡 Tips

- The backup is at `controllers/whatsappController.backup.js`
- All the new code is in `services/` folder
- The phase engine is already imported (line 3)
- Just replace the function body!

---

**Need help?** Check:
- `PHASE_ENGINE_README.md` - Overview
- `INTEGRATION_CHECKLIST.md` - Detailed testing
- `PHASE_ENGINE_QUICK_REFERENCE.md` - Debugging
