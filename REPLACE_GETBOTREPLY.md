# How to Replace getBotReply Function

## 📍 Location

File: `controllers/whatsappController.js`  
Line: ~834  
Function: `async function getBotReply(rawIncomingMsg, fromNumber, metadata = {})`

---

## 🔍 Find the Function

Search for this in your editor:

```javascript
async function getBotReply(rawIncomingMsg, fromNumber, metadata = {}) {
```

It starts around line 834 and ends around line 3658 (just before `handleMetaMessage`).

---

## ✂️ What to Delete

Delete everything from:

```javascript
async function getBotReply(rawIncomingMsg, fromNumber, metadata = {}) {
    // ── FEATURE FLAG: LEGACY SHORTCUTS ──
    const USE_LEGACY_SHORTCUTS = process.env.USE_LEGACY_SHORTCUTS === 'true';
    
    try {
        const incomingMsg = sanitizeUserInput(rawIncomingMsg);
        ...
        ... (2800+ lines of code)
        ...
    } catch (error) {
        ...
    }
}
```

Up to (but NOT including):

```javascript
async function handleMetaMessage(fromNumber, incomingMsg, returnReply = false, meta = {}) {
```

---

## ✅ What to Add

Replace with this simple version:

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

---

## 📋 Step-by-Step

1. **Open** `controllers/whatsappController.js`

2. **Press** `Ctrl+F` (or `Cmd+F` on Mac)

3. **Search** for: `async function getBotReply`

4. **Select** the entire function (from line 834 to line 3658)
   - Tip: Click at the start of the function
   - Scroll down to find `async function handleMetaMessage`
   - Select everything BEFORE that line

5. **Delete** the selected text

6. **Paste** the new simple version (10 lines above)

7. **Save** the file (`Ctrl+S` or `Cmd+S`)

8. **Restart** your server

---

## ✅ Verify

After saving, check that:

1. The import is still there (line 3):
   ```javascript
   const { processConversation } = require('../services/conversationEngine');
   ```

2. The new `getBotReply` function is there (around line 834)

3. The `handleMetaMessage` function is still there (should be right after `getBotReply`)

---

## 🎯 Visual Guide

**BEFORE:**
```
Line 1:    const supabase = require(...);
Line 2:    const { logWebhookInbound, ... } = require(...);
Line 3:    const { processConversation } = require('../services/conversationEngine'); ✅
Line 4:    const { sendWhatsApp } = require(...);
...
Line 834:  async function getBotReply(rawIncomingMsg, fromNumber, metadata = {}) {
Line 835:      // ── FEATURE FLAG: LEGACY SHORTCUTS ──
Line 836:      const USE_LEGACY_SHORTCUTS = process.env.USE_LEGACY_SHORTCUTS === 'true';
...
Line 3658: }  ← END OF OLD getBotReply
Line 3659: 
Line 3660: async function handleMetaMessage(fromNumber, incomingMsg, ...) {
```

**AFTER:**
```
Line 1:    const supabase = require(...);
Line 2:    const { logWebhookInbound, ... } = require(...);
Line 3:    const { processConversation } = require('../services/conversationEngine'); ✅
Line 4:    const { sendWhatsApp } = require(...);
...
Line 834:  async function getBotReply(rawIncomingMsg, fromNumber, metadata = {}) {
Line 835:      try {
Line 836:          console.log('[getBotReply] Processing message from', fromNumber);
Line 837:          const reply = await processConversation(fromNumber, rawIncomingMsg, metadata);
Line 838:          console.log('[getBotReply] Reply generated, length:', reply ? reply.length : 0);
Line 839:          return reply;
Line 840:      } catch (error) {
Line 841:          console.error('[getBotReply] Error:', error.message, error.stack);
Line 842:          return 'Sorry, something went wrong. Please try again.';
Line 843:      }
Line 844:  }  ← END OF NEW getBotReply (only 10 lines!)
Line 845:  
Line 846:  async function handleMetaMessage(fromNumber, incomingMsg, ...) {
```

---

## 🚨 Important

- **DO NOT** delete `handleMetaMessage` function
- **DO NOT** delete the import on line 3
- **DO NOT** delete any other functions
- **ONLY** replace the `getBotReply` function body

---

## 🔄 Rollback

If you make a mistake:

```bash
cd c:\Users\USER\Desktop\delivagh
Copy-Item "controllers/whatsappController.backup.js" "controllers/whatsappController.js" -Force
```

Then try again!

---

## ✅ Done!

After replacing the function:

1. Save the file
2. Restart your server
3. Test with a WhatsApp message
4. Check logs for `[phase]` messages

**That's it!** The phase engine is now active. 🎉
