# 🤖 Google Gemini - 4th AI Fallback

## Overview
Google Gemini (gemini-2.0-flash) has been added as the **4th and final fallback** in the AI provider chain. This ensures maximum uptime even when all other providers are rate-limited or down.

## AI Fallback Chain (Complete)

```
1. Groq Main (GROQ_API_KEY)
   ↓ (on 429 rate limit)
2. Cerebras (CEREBRAS_API_KEY)
   ↓ (on any error)
3. Groq Backup (GROQ_API_KEY_2)
   ↓ (on any error)
4. Google Gemini (GOOGLE_AI_KEY) ← NEW!
   ↓ (on any error)
5. Canned response: "Sorry, I'm having trouble right now. Please try again in a moment 🙏"
```

## Gemini Implementation Details

### API Configuration
- **Model**: `gemini-2.0-flash`
- **Endpoint**: `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent`
- **Method**: POST
- **Headers**: `{ "Content-Type": "application/json" }`
- **Environment Variable**: `GOOGLE_AI_KEY`

### Request Format
Gemini uses a different message format than OpenAI-compatible APIs:

```javascript
{
  system_instruction: {
    parts: [{ text: systemPrompt }]
  },
  contents: [
    {
      role: "user",  // or "model" for assistant
      parts: [{ text: messageContent }]
    }
  ]
}
```

### Critical Differences from Groq/Cerebras

| Feature | Groq/Cerebras | Gemini |
|---------|---------------|--------|
| **System message** | In messages array | Separate `system_instruction` field |
| **Assistant role** | `"assistant"` | `"model"` ⚠️ CRITICAL |
| **Message format** | `{ role, content }` | `{ role, parts: [{ text }] }` |
| **Response path** | `choices[0].message.content` | `candidates[0].content.parts[0].text` |

### Role Conversion
**CRITICAL**: Gemini will reject requests with `"assistant"` role. The code automatically converts:
- `"assistant"` → `"model"` ✅
- `"user"` → `"user"` (unchanged)
- `"system"` → Moved to `system_instruction` field

## When Gemini is Triggered

Gemini is called when:
1. **Groq Main** returns 429 (rate limit)
2. **Cerebras** fails with any error
3. **Groq Backup** fails with any error OR is not configured

### Trigger Conditions
- HTTP 429 (rate limit)
- HTTP 500, 502, 503 (server errors)
- Network timeout
- Empty or null response
- Any other error from previous providers

## Logging

### When Gemini is Used
```
[ai] Groq (Account 1) rate limited, falling back to Cerebras
[ai] Cerebras failed, trying Groq Account 2
[ai] Groq Account 2 failed, trying Gemini
[ai] Falling back to Gemini for business: Kelewele Corner
[ai] Gemini response received successfully
```

### When All Providers Fail
```
[ai] Groq (Account 1) rate limited, falling back to Cerebras
[ai] Cerebras failed, trying Groq Account 2
[ai] Groq Account 2 failed, trying Gemini
[ai] Falling back to Gemini for business: Kelewele Corner
[ai] Gemini error: API error...
[ai] All providers failed (Groq 1, Cerebras, Groq 2, Gemini)
```

## Environment Setup

### Add to Railway
1. Go to Railway dashboard
2. Select your `delivagh` service
3. Go to **Variables** tab
4. Add new variable:
   - **Key**: `GOOGLE_AI_KEY`
   - **Value**: Your Google AI Studio API key

### Get Google AI API Key
1. Go to [Google AI Studio](https://aistudio.google.com/app/apikey)
2. Click **Get API Key**
3. Create new key or use existing
4. Copy the key (starts with `AIza...`)

### Local Development (.env)
```bash
# Add to delivagh/.env
GOOGLE_AI_KEY=AIzaSy...your_key_here
```

## Testing

### Test Gemini Fallback
To force Gemini to be used, temporarily disable other providers:

```javascript
// In delivagh/services/ai.js (TESTING ONLY)
async function callGroq(messages) {
    throw new Error('Testing Gemini fallback');
}
```

Then place an order and check logs for:
```
[ai] Falling back to Gemini for business: [business_name]
[ai] Gemini response received successfully
```

**IMPORTANT**: Remove the test error after testing!

### Test Complete Chain
1. Place an order during high traffic (when Groq is likely rate-limited)
2. Check Railway logs for fallback sequence
3. Verify order completes successfully
4. Check which provider was used

## Capacity Impact

### Before Gemini (3 Providers)
- **Groq Main**: ~6,000 requests/day
- **Cerebras**: ~1,000 requests/day
- **Groq Backup**: ~6,000 requests/day
- **Total**: ~13,000 requests/day
- **Orders**: ~50-60 orders/day (at 5 AI calls per order)

### After Gemini (4 Providers)
- **Groq Main**: ~6,000 requests/day
- **Cerebras**: ~1,000 requests/day
- **Groq Backup**: ~6,000 requests/day
- **Gemini**: ~1,500 requests/day (free tier)
- **Total**: ~14,500 requests/day
- **Orders**: ~60-70 orders/day (at 5 AI calls per order)

### Gemini Free Tier Limits
- **Requests per minute**: 15 RPM
- **Requests per day**: 1,500 RPD
- **Tokens per minute**: 1 million TPM
- **Tokens per day**: Unlimited

**Note**: Gemini's 15 RPM limit means it can handle ~300 requests in a 20-minute window, which is sufficient as a final fallback.

## Error Handling

### Gemini-Specific Errors
```javascript
// Empty response
if (!geminiReply) {
    throw new Error('Gemini returned empty response');
}

// API error
if (!response.ok) {
    throw new Error(`Gemini API error: ${JSON.stringify(data)}`);
}
```

### Final Fallback Message
If all 4 providers fail (extremely rare):
```
"Sorry, I'm having trouble right now. Please try again in a moment 🙏"
```

## Code Changes

### File Modified
- `delivagh/services/ai.js`

### Functions Added
- `callGemini(messages, businessName)` - New Gemini API caller

### Functions Modified
- `callAI(messages, businessName)` - Added Gemini as 4th fallback, added businessName parameter
- `processMessage(...)` - Passes businessName to callAI
- `forceOrderCompletionGroq(...)` - Passes businessName to callAI

### No Breaking Changes
- Existing Groq and Cerebras logic unchanged
- Backward compatible (works without GOOGLE_AI_KEY, just skips to canned response)
- All existing functionality preserved

## Monitoring

### Check Provider Usage
Monitor Railway logs to see which provider is being used most:

```bash
# Count Groq usage
grep "[ai] Groq (Account 1)" logs | wc -l

# Count Cerebras usage
grep "[ai] Calling Cerebras" logs | wc -l

# Count Groq Backup usage
grep "[ai] Groq Account 2 succeeded" logs | wc -l

# Count Gemini usage
grep "[ai] Falling back to Gemini" logs | wc -l
```

### Expected Distribution (Normal Traffic)
- **Groq Main**: 95% of requests
- **Cerebras**: 4% of requests (when Groq rate limited)
- **Groq Backup**: 0.5% of requests (when both fail)
- **Gemini**: 0.5% of requests (when all three fail)

### Expected Distribution (High Traffic)
- **Groq Main**: 60% of requests
- **Cerebras**: 30% of requests
- **Groq Backup**: 8% of requests
- **Gemini**: 2% of requests

## Advantages of Gemini

### Why Gemini as Final Fallback?
1. **Different Provider** - Google infrastructure, independent of Groq/Cerebras
2. **Fast Model** - gemini-2.0-flash is optimized for speed
3. **Generous Free Tier** - 1,500 requests/day free
4. **High Quality** - Google's latest model, good at following instructions
5. **Reliable** - Google's infrastructure is very stable

### Gemini vs Other Options
| Provider | Free Tier | Speed | Quality | Reliability |
|----------|-----------|-------|---------|-------------|
| **Gemini 2.0 Flash** | 1,500 RPD | ⚡⚡⚡ | ⭐⭐⭐⭐ | ⭐⭐⭐⭐⭐ |
| Claude Haiku | 0 RPD | ⚡⚡ | ⭐⭐⭐⭐⭐ | ⭐⭐⭐⭐⭐ |
| GPT-3.5 Turbo | 0 RPD | ⚡⚡ | ⭐⭐⭐ | ⭐⭐⭐⭐ |
| Llama 3.2 (local) | Unlimited | ⚡ | ⭐⭐⭐ | ⭐⭐⭐ |

**Winner**: Gemini 2.0 Flash - Best balance of free tier, speed, and quality

## Deployment

### Steps
1. ✅ Code updated in `delivagh/services/ai.js`
2. ⏳ Add `GOOGLE_AI_KEY` to Railway environment variables
3. ⏳ Push to Railway (auto-deploys)
4. ⏳ Test with real order during high traffic
5. ⏳ Monitor logs for Gemini usage

### Rollback Plan
If Gemini causes issues:
1. Remove `GOOGLE_AI_KEY` from Railway
2. Bot will skip Gemini and go straight to canned response
3. No code changes needed

## Related Files
- `delivagh/services/ai.js` - AI provider implementation
- `delivagh/CEREBRAS_SETUP.md` - Cerebras fallback documentation
- `delivagh/AI_FALLBACK_GUIDE.md` - Complete fallback chain guide
- `delivagh/CONSERVATIVE_OPTIMIZATION.md` - Token optimization strategies

---

**Status**: ✅ Implemented
**Priority**: High
**Risk**: Low (final fallback, doesn't affect existing providers)
**Expected Result**: 99.9%+ uptime with 4-provider chain
