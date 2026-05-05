# Quick Start: Cerebras Fallback Setup

## ✅ What You Have Now

**Primary AI:** Groq (llama-3.3-70b-versatile)
- Fast, high-quality responses
- Handles most of your traffic
- Already configured and working

**Fallback AI:** Cerebras (llama3.1-8b) 
- Activates when Groq hits rate limits
- Ensures zero downtime
- **Needs setup** (5 minutes)

---

## 🚀 Setup in 3 Steps

### Step 1: Get Cerebras API Key (2 minutes)

1. Go to: **https://cloud.cerebras.ai/**
2. Sign up (free account)
3. Navigate to **API Keys**
4. Click **Create API Key**
5. Copy the key (starts with `csk-...`)

### Step 2: Add to Railway (1 minute)

1. Go to: **https://railway.app**
2. Open your **delivagh** project
3. Click **Variables** tab
4. Click **+ New Variable**
5. Add:
   - Name: `CEREBRAS_API_KEY`
   - Value: (paste your `csk-...` key)
6. Click **Add**

Railway will automatically redeploy (~2 minutes).

### Step 3: Verify (1 minute)

1. Send a WhatsApp message to your bot: "hi"
2. Check Railway logs:
   - Should see: `[ai] Calling Groq...` (normal operation)
   - When Groq hits limits: `[ai] Groq rate limited, falling back to Cerebras`

✅ **Done!** Your bot now has automatic fallback.

---

## 📊 What This Gives You

**Before (Groq only):**
- ❌ ~40 conversations/day before rate limit
- ❌ "High demand" messages when limit hit
- ❌ Downtime until reset (24 hours)

**After (Groq + Cerebras):**
- ✅ Groq handles most traffic (fast, high-quality)
- ✅ Cerebras takes over when needed (automatic)
- ✅ Combined capacity: Hundreds of conversations/day
- ✅ Near-zero downtime

---

## 🔍 Monitoring

### Normal Operation
```
[ai] Calling Groq...
[ai] Response received
```
✅ Everything working normally

### Fallback Activated
```
[ai] Groq rate limited, falling back to Cerebras
[ai] Calling Cerebras API...
[ai] Cerebras response received successfully
```
✅ Fallback working as designed

### Both Failed (Rare)
```
[ai] Both Groq and Cerebras failed
```
❌ Check both API keys in Railway

---

## 💰 Cost

**Groq (Primary):**
- Free: 100K tokens/day (~40 conversations)
- Paid: $0.27 per 1M tokens (very affordable)

**Cerebras (Fallback):**
- Free: Very generous limits
- Only used when Groq is rate-limited

**Combined:** Should handle all traffic on free tiers!

---

## 📚 More Info

- **Detailed setup:** See `CEREBRAS_SETUP.md`
- **System architecture:** See `AI_FALLBACK_GUIDE.md`
- **Deployment guide:** See `DEPLOY_CEREBRAS.md`
- **Migration details:** See `MIGRATION_SUMMARY.md`

---

## ❓ FAQ

**Q: Will this slow down my bot?**
A: No! Groq is still primary (fast). Cerebras only activates when Groq hits limits.

**Q: Do I need to remove my Groq API key?**
A: No! Keep it. Groq is still the primary AI.

**Q: What if I don't add Cerebras key?**
A: Bot will work normally until Groq hits rate limit, then show "high demand" message (like before).

**Q: Can I test the fallback?**
A: Yes! Wait for Groq to hit rate limit naturally, or temporarily set invalid `GROQ_API_KEY` to force fallback.

**Q: How much will this cost?**
A: Both providers have generous free tiers. Combined should handle all your traffic for free.

---

**Ready?** Just follow the 3 steps above. Takes 5 minutes total.
