# Quick Deploy: Add Cerebras Fallback

## ✅ What Was Done

1. **Kept Groq as primary AI:**
   - Still using Groq SDK
   - llama-3.3-70b-versatile model
   - Handles most traffic (fast, high-quality)

2. **Added Cerebras as fallback:**
   - Activates when Groq hits rate limits (429)
   - llama3.1-8b model
   - Ensures zero downtime

3. **Simplified fallback logic:**
   - Removed Gemini (403 errors)
   - Removed OpenRouter (free models unavailable)
   - Clean two-provider system

4. **Updated documentation:**
   - `CEREBRAS_SETUP.md` - Setup guide
   - `AI_FALLBACK_GUIDE.md` - System documentation
   - `DEPLOY_CEREBRAS.md` - This file

---

## 🚀 Deploy Steps

### 1. Get Cerebras API Key (2 minutes)

1. Go to: [https://cloud.cerebras.ai/](https://cloud.cerebras.ai/)
2. Sign up / Log in
3. Navigate to **API Keys**
4. Click **Create API Key**
5. Copy the key (starts with `csk-...`)

### 2. Add to Railway (1 minute)

1. Go to: [https://railway.app](https://railway.app)
2. Open your **delivagh** project
3. Click on the **delivagh** service
4. Go to **Variables** tab
5. Verify `GROQ_API_KEY` exists (should already be there)
6. Click **+ New Variable**
7. Add:
   - Name: `CEREBRAS_API_KEY`
   - Value: `csk-your-key-here` (paste your key)
8. Click **Add**

Railway will automatically redeploy (takes ~2 minutes).

**Important:** Keep your `GROQ_API_KEY` - it's still the primary AI!

### 3. Push Code to GitHub (1 minute)

```bash
cd delivagh
git add .
git commit -m "Add Cerebras as fallback AI (Groq primary + Cerebras fallback)"
git push
```

Railway will detect the push and redeploy automatically.

### 4. Verify It's Working (1 minute)

After Railway finishes deploying:

1. Send a WhatsApp message to your bot: "hi"
2. Go to Railway → Deployments → View Logs
3. Look for normal operation:
   ```
   [ai] Calling Groq...
   [ai] Response received
   ```

4. When Groq hits rate limits, you'll see:
   ```
   [ai] Groq rate limited, falling back to Cerebras
   [ai] Calling Cerebras API...
   [ai] Cerebras response received successfully
   ```

✅ If you see Groq working, you're good! Cerebras will activate automatically when needed.

---

## 🔍 Troubleshooting

### Bot returns "high demand" message

**This means both Groq AND Cerebras failed.**

**Check:**
1. Is `GROQ_API_KEY` set in Railway variables?
2. Is `CEREBRAS_API_KEY` set in Railway variables?
3. Are both API keys valid?
4. Did Railway finish redeploying?

**Fix:**
- Go to Railway → Variables → Verify both keys exist
- Try redeploying manually: Railway → Deployments → Redeploy

### Railway logs show "Groq rate limited, falling back to Cerebras"

✅ **This is NORMAL!** The fallback system is working as designed.

- Groq hit its rate limit
- Cerebras took over automatically
- Customer still got a response
- No action needed

### Railway logs show "Cerebras error" or "Both failed"

**Check logs for:**
- `401 Unauthorized` → Cerebras API key is invalid
- `429 Rate Limited` → Both providers hit limits (very rare)
- `500 Server Error` → Provider API issue

**Fix:**
- For 401: Double-check Cerebras API key in Railway variables
- For 429: Both providers exhausted (upgrade to paid tier or wait)
- For 500: Check provider status pages

### Code didn't deploy

**Check:**
1. Did you push to GitHub?
2. Is Railway connected to your GitHub repo?
3. Check Railway → Deployments for errors

**Fix:**
```bash
git status  # Check what's staged
git add .
git commit -m "Add Cerebras fallback AI"
git push origin main  # or 'master' depending on your branch
```

---

## 📊 Expected Performance

### Before (Groq Only)
- ❌ Rate limited at 100K tokens/day (~40 conversations)
- ❌ Frequent "high demand" messages when limit hit
- ❌ Downtime until rate limit reset (24 hours)

### After (Groq + Cerebras)
- ✅ Groq handles most traffic (fast, high-quality)
- ✅ Cerebras takes over when Groq hits limits
- ✅ Combined capacity: Hundreds of conversations/day
- ✅ Near-zero downtime
- ✅ Seamless customer experience

---

## 🎯 Next Steps

After successful deployment:

1. **Monitor for 24 hours:**
   - Check Railway logs periodically
   - Look for `[ai]` messages
   - Note when fallback activates (if at all)

2. **Test edge cases:**
   - Send complex orders
   - Test during peak hours
   - Verify checkout flow works

3. **Optional: Test fallback manually**
   - Wait for Groq to hit rate limit naturally
   - Or temporarily set invalid `GROQ_API_KEY` to force fallback
   - Verify Cerebras takes over seamlessly

---

## 💰 Cost Comparison

| Provider | Role | Free Tier | Cost After Free |
|----------|------|-----------|-----------------|
| **Groq** | Primary | 100K tokens/day (~40 convos) | $0.27 per 1M tokens |
| **Cerebras** | Fallback | Very generous | Competitive pricing |

**Combined:** Should handle all traffic on free tiers!

**If you need more:**
- Upgrade Groq to paid: $0.27 per 1M tokens (very affordable)
- Cerebras will still provide backup capacity

---

## 📝 Files Changed

- ✅ `services/ai.js` - Added Cerebras fallback (kept Groq primary)
- ✅ `CEREBRAS_SETUP.md` - Setup guide
- ✅ `AI_FALLBACK_GUIDE.md` - Updated documentation
- ✅ `DEPLOY_CEREBRAS.md` - This file
- ✅ `MIGRATION_SUMMARY.md` - Migration details

---

## ✅ Deployment Checklist

- [ ] Groq API key exists in Railway (should already be there)
- [ ] Cerebras API key obtained
- [ ] Cerebras API key added to Railway variables
- [ ] Code pushed to GitHub
- [ ] Railway redeployed successfully
- [ ] Test message sent to bot
- [ ] Logs show Groq working normally
- [ ] Bot responds correctly
- [ ] Monitor for 24 hours

---

**Ready to deploy?** Follow steps 1-4 above. Total time: ~5 minutes.

**Questions?** Check `CEREBRAS_SETUP.md` for detailed setup instructions.
