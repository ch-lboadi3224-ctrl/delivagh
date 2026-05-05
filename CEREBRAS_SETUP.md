# Cerebras AI Fallback Setup Guide

## Why Cerebras as Fallback?

When Groq hits rate limits (429 error), the bot automatically falls back to Cerebras:

- **Primary:** Groq (llama-3.3-70b-versatile) - Fast, high-quality
- **Fallback:** Cerebras (llama3.1-8b) - Reliable backup with generous free tier
- **Benefits:** No downtime, seamless customer experience

## How It Works

```
Customer Message
      ↓
┌─────────────────┐
│  Try Groq First │
└─────────────────┘
      ↓
   Success? ────Yes───→ Response
      ↓
     No (429)
      ↓
┌─────────────────┐
│ Fallback to     │
│ Cerebras        │
└─────────────────┘
      ↓
   Response
```

## Setup Steps

### 1. Get Your Cerebras API Key

1. Go to [https://cloud.cerebras.ai/](https://cloud.cerebras.ai/)
2. Sign up for a free account (or log in)
3. Navigate to **API Keys** section
4. Click **Create API Key**
5. Copy your API key (starts with `csk-...`)

### 2. Add API Key to Railway

1. Go to your Railway project: [https://railway.app](https://railway.app)
2. Select your **delivagh** service
3. Go to **Variables** tab
4. Click **+ New Variable**
5. Add:
   - **Variable Name**: `CEREBRAS_API_KEY`
   - **Value**: Your Cerebras API key (paste the `csk-...` key)
6. Click **Add**
7. Railway will automatically redeploy with the new key

**Note:** Keep your existing `GROQ_API_KEY` - it's still the primary AI provider!

### 3. Verify It's Working

After Railway redeploys (takes ~2 minutes):

1. Send a WhatsApp message to your bot
2. Check Railway logs for: `[ai] Calling Groq...` (normal operation)
3. If Groq is rate-limited, you'll see:
   - `[ai] Groq rate limited, falling back to Cerebras`
   - `[ai] Calling Cerebras API...`
   - `[ai] Cerebras response received successfully`

## What This Adds

- **Keeps**: Groq as primary AI (fast, high-quality)
- **Adds**: Cerebras as automatic fallback (when Groq hits limits)
- **Result**: No more "high demand" messages to customers

## Available Models

**Primary (Groq):** `llama-3.3-70b-versatile`
**Fallback (Cerebras):** `llama3.1-8b`

You can change the Cerebras model in `services/ai.js` if needed:
- `llama3.1-8b` - Fast, good quality (recommended for fallback)
- `llama3.1-70b` - Slower but higher quality
- `llama-3.3-70b` - Latest Llama model

## Rate Limits

**Groq (Primary):**
- Free tier: 100K tokens/day
- With optimization: ~40 conversations/day
- When exceeded: Automatic fallback to Cerebras

**Cerebras (Fallback):**
- Free tier: Very generous limits
- Should handle overflow from Groq easily
- Combined capacity: Hundreds of conversations/day

## Troubleshooting

### "Groq rate limited, falling back to Cerebras" in logs

✅ **This is normal!** The fallback system is working as designed.

### "Both Groq and Cerebras failed" in logs

1. Check that both API keys are set in Railway:
   - `GROQ_API_KEY` (primary)
   - `CEREBRAS_API_KEY` (fallback)
2. Verify both keys are valid
3. Check Cerebras dashboard for any account issues

### Bot returns "high demand" message

This means both Groq AND Cerebras failed. Check:
1. Are both API keys set in Railway variables?
2. Are the keys valid?
3. Check Railway logs for specific error messages

## Cost

**Groq (Primary):**
- Free tier: 100K tokens/day (should cover most traffic)
- Paid tier: $0.27 per 1M tokens (very affordable)

**Cerebras (Fallback):**
- Free tier: Very generous limits
- Only used when Groq is rate-limited
- Paid tier: Available if needed

**Combined:** Should handle all your traffic on free tiers!

## Support

If you encounter issues:
1. Check Railway logs for `[ai]` prefixed messages
2. Verify API key is correctly set in Railway
3. Test API key directly at [https://cloud.cerebras.ai/](https://cloud.cerebras.ai/)
