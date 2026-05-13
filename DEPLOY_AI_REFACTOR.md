# 🚀 Deploy AI Refactor - Quick Guide

## Pre-Deployment Checklist

✅ **All changes verified**:
- [x] detectNetwork path fixed (`../utils/detectNetwork`)
- [x] USE_LEGACY_SHORTCUTS feature flag added
- [x] All shortcuts wrapped in feature flag
- [x] isAffirmative false positive fixed
- [x] AI system prompt updated with button handling
- [x] [BUTTONS: ...] parser added

---

## Deployment Steps

### 1. Commit Changes
```bash
cd delivagh
git add .
git commit -m "refactor: migrate to fully AI-driven conversation flow with rollback flag

- Fix detectNetwork require path (critical bug fix)
- Add USE_LEGACY_SHORTCUTS feature flag for instant rollback
- Wrap all shortcuts in feature flag (disabled by default)
- Fix order-again false positive on 'yes, show me' responses
- Update AI system prompt with button response handling
- Add [BUTTONS: ...] directive parser for AI-driven buttons
- Improve context awareness and conversation consistency"
git push origin main
```

### 2. Deploy to Railway
Railway will auto-deploy from the main branch.

**Monitor deployment**:
```
Railway Dashboard → deployagh → Deployments → View Logs
```

### 3. Verify Environment Variables
In Railway dashboard, ensure these are set:

**Required** (should already exist):
- `GROQ_API_KEY` ✓
- `GROQ_API_KEY_2` ✓
- `CEREBRAS_API_KEY` ✓
- `GOOGLE_AI_KEY` ✓
- `META_PHONE_NUMBER_ID` ✓
- `META_ACCESS_TOKEN` ✓

**New** (optional, defaults to false):
- `USE_LEGACY_SHORTCUTS` = `false` (or leave unset)

---

## Post-Deployment Testing

### Test 1: Basic Order Flow (5 min)
1. Send "Hi" to bot
2. Select business
3. Confirm name
4. Say "Menu"
5. Select item from list
6. Reply with quantity (e.g., "1")
7. Say "Checkout"
8. Click "Delivery" button
9. Send address (e.g., "Osborn")
10. Click "MoMo" button
11. Send MoMo number
12. Click "Same number" button
13. **Verify**: Order saved successfully

### Test 2: Button Response Handling (3 min)
1. At checkout, click "Pickup" button
2. **Verify**: Bot doesn't interpret "Pickup" as menu item
3. Click "MoMo" button
4. **Verify**: Bot asks for MoMo number (not treating "MoMo" as item)

### Test 3: Photo Offer (2 min)
1. Select item with image
2. Bot asks "Would you like to see a picture?"
3. Reply "Yes, show me"
4. **Verify**: Bot shows picture (doesn't trigger order-again)

### Test 4: Natural Language (3 min)
1. Say "I want kelewele"
2. Bot asks "How many?"
3. Reply "Just 1 please"
4. **Verify**: Item added to cart (not "You haven't selected an item")

---

## Monitoring (First 24 Hours)

### Key Metrics to Watch

1. **Order Completion Rate**
   - Check Supabase `orders` table
   - Compare to previous 24h average
   - **Target**: ≥ 95% of previous rate

2. **Error Logs**
   - Railway logs: Search for `[ERROR]`, `Cannot find module`
   - **Target**: No detectNetwork errors

3. **AI Fallback Usage**
   - Search logs for: `[ai] Groq (Account 1) rate limited`
   - **Expected**: Occasional fallbacks to Cerebras/Groq2/Gemini

4. **Shortcut Usage**
   - Search logs for: `[shortcut]`
   - **Expected**: Zero occurrences (shortcuts disabled)

5. **Button Parsing**
   - Search logs for: `[BUTTONS:`
   - **Expected**: Appears in AI responses

---

## Rollback Procedures

### Instant Rollback (No Redeploy) ⚡
**If AI flow has issues, enable legacy shortcuts immediately:**

1. Go to Railway Dashboard
2. Navigate to: deployagh → Variables
3. Add/Update: `USE_LEGACY_SHORTCUTS` = `true`
4. Click "Deploy" (restarts service with new variable)
5. **Result**: Shortcuts re-enabled in ~30 seconds

**Verify rollback**:
```bash
# Check logs for:
[shortcut] Checkout keyword detected, bypassing AI
[shortcut] Delivery/Pickup choice detected, bypassing AI
```

### Full Rollback (If Needed) 🔄
**If feature flag doesn't work:**

```bash
git log --oneline  # Find commit hash before refactor
git revert <commit-hash>
git push origin main
# Railway auto-deploys reverted code
```

---

## Success Criteria (1 Week)

After 1 week of stable operation, consider the refactor successful if:

- ✅ Order completion rate ≥ 95% of pre-refactor average
- ✅ Zero detectNetwork errors
- ✅ Customer feedback ratings stable or improved
- ✅ No rollback to legacy shortcuts needed
- ✅ AI fallback chain working smoothly

**If all criteria met**: Remove legacy shortcut code entirely in next release.

---

## Troubleshooting

### Issue: Orders not completing
**Symptoms**: Customers reach checkout but order not saved

**Check**:
1. Railway logs for `ORDER:{` - should appear
2. Supabase `orders` table - verify inserts
3. AI response includes `ORDER:` token

**Fix**:
- If AI not outputting ORDER: Check system prompt in ai.js
- If ORDER present but not saved: Check order processing code
- **Quick fix**: Enable `USE_LEGACY_SHORTCUTS=true`

### Issue: Buttons not appearing
**Symptoms**: AI outputs `[BUTTONS: ...]` but customer sees text

**Check**:
1. Railway logs for `[buttons] sending to`
2. Meta API errors in logs
3. Button parser executing

**Fix**:
- Check `sendInteractiveButtons()` function
- Verify Meta API credentials
- **Fallback**: Text responses still work

### Issue: "Pickup" interpreted as menu item
**Symptoms**: Customer clicks "Pickup", bot says "We don't have Pickup"

**Check**:
1. AI system prompt has "BUTTON RESPONSES — CRITICAL" section
2. Button response handling in ai.js

**Fix**:
- Verify ai.js system prompt updated
- **Quick fix**: Enable `USE_LEGACY_SHORTCUTS=true`

### Issue: High AI fallback rate
**Symptoms**: Logs show frequent Cerebras/Gemini usage

**Check**:
1. Groq API rate limits
2. Groq API key validity
3. Request volume

**Fix**:
- This is expected behavior (fallback working as designed)
- If Groq1 always fails: Check `GROQ_API_KEY`
- If Groq2 always fails: Check `GROQ_API_KEY_2`

---

## Communication Plan

### Internal Team
**Before deployment**:
- Notify team of deployment window
- Share this guide
- Assign monitoring duties

**After deployment**:
- Post status update in team chat
- Share test results
- Report any issues immediately

### Customers
**No announcement needed** - changes are transparent to users.

**If issues arise**:
- Post status update on social media
- Enable legacy shortcuts immediately
- Communicate ETA for fix

---

## Next Steps After Successful Deployment

1. **Week 1**: Monitor metrics daily
2. **Week 2**: Analyze conversation logs for improvements
3. **Week 3**: Gather customer feedback
4. **Week 4**: If stable, plan removal of legacy shortcut code
5. **Month 2**: Optimize AI system prompt based on learnings

---

## Support Contacts

**For deployment issues**:
- Check Railway logs first
- Review this guide
- Enable rollback if needed

**For AI behavior issues**:
- Review ai.js system prompt
- Check conversation_history table
- Adjust prompt as needed

---

## Files Modified (Reference)

1. `delivagh/controllers/whatsappController.js`
   - Line 835: Feature flag
   - Line 2970: detectNetwork path fix
   - Lines 2491-2764: Shortcuts wrapped
   - Lines 1215-1221: isAffirmative fix
   - Lines 2857-2883: Button parser

2. `delivagh/services/ai.js`
   - Lines 488-498: Button response handling
   - Lines 506-511: Button sending instructions
   - Line 530: MoMo number clarification

---

## Deployment Timestamp

**Deployed**: [TO BE FILLED]
**Deployed by**: [TO BE FILLED]
**Railway Deployment ID**: [TO BE FILLED]
**Status**: ✅ Ready to deploy

---

**Good luck with the deployment! 🚀**
