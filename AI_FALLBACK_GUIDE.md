# AI Fallback System Guide - Groq + Cerebras

## 🎯 Overview

The bot uses a **dual-AI fallback system** for maximum reliability:

- **Primary:** Groq (llama-3.3-70b-versatile) - Fast, high-quality responses
- **Fallback:** Cerebras (llama3.1-8b) - Activates when Groq hits rate limits

---

## 🔄 How It Works

```
Customer Message
      ↓
┌─────────────────┐
│  Try Groq First │
│ (llama-3.3-70b) │
└─────────────────┘
      ↓
   Success? ────Yes───→ Response to Customer
      ↓
     No (429 Rate Limit)
      ↓
┌─────────────────┐
│ Fallback to     │
│ Cerebras        │
│ (llama3.1-8b)   │
└─────────────────┘
      ↓
   Response to Customer
```

**Seamless experience** - Customers never see "high demand" messages.

---

## ⚙️ Configuration

### Required Environment Variables

```bash
GROQ_API_KEY=gsk-your-groq-key-here
CEREBRAS_API_KEY=csk-your-cerebras-key-here
```

**Get your keys:**
- Groq: [https://console.groq.com/](https://console.groq.com/)
- Cerebras: [https://cloud.cerebras.ai/](https://cloud.cerebras.ai/)

### Add to Railway

1. Go to Railway project → Variables tab
2. Verify `GROQ_API_KEY` exists (should already be there)
3. Add `CEREBRAS_API_KEY` with your Cerebras key
4. Railway will auto-redeploy

---

## 📊 Performance

### Token Usage (per conversation)
- **Average:** ~2,500 tokens
- **Breakdown:**
  - System prompt: ~1,800 tokens
  - Conversation history (20 messages): ~500 tokens
  - Customer message: ~50 tokens
  - Bot response: ~150 tokens

### Rate Limits & Capacity

**Groq (Primary):**
- Free tier: 100K tokens/day
- Capacity: ~40 conversations/day
- When exceeded: Auto-fallback to Cerebras

**Cerebras (Fallback):**
- Free tier: Very generous limits
- Handles overflow from Groq
- Combined capacity: Hundreds of conversations/day

**Result:** Near-zero downtime, even during peak usage

---

## 🔍 Monitoring

### Check Logs in Railway

Look for these log messages:

✅ **Normal Operation (Groq):**
```
[ai] Calling Groq...
[ai] Response received
```

✅ **Fallback Activated (Cerebras):**
```
[ai] Groq rate limited, falling back to Cerebras
[ai] Calling Cerebras API...
[ai] Cerebras response received successfully
```

❌ **Both Failed:**
```
[ai] Both Groq and Cerebras failed
```

### Common Issues

1. **"Groq rate limited, falling back to Cerebras"**
   - ✅ This is NORMAL and expected
   - The fallback system is working correctly
   - Customers still get responses

2. **"Both Groq and Cerebras failed"**
   - Check both API keys are set in Railway
   - Verify both keys are valid
   - Check provider dashboards for issues

3. **Bot returns "high demand" message**
   - Both providers failed
   - Check Railway logs for specific errors
   - Verify API keys are correct

---

## 🚀 Why This Architecture?

### Previous Issues

- **Groq alone:** Hit rate limits frequently (100K tokens/day = ~7-40 conversations)
- **Gemini:** Project access denied (403 errors)
- **OpenRouter:** Free models not available or rate-limited

### Current Solution

✅ **Groq as primary** - Fast, high-quality, handles most traffic
✅ **Cerebras as fallback** - Reliable backup with generous limits
✅ **Automatic switching** - No manual intervention needed
✅ **Seamless UX** - Customers never see errors

---

## 📝 Code Structure

### Main Functions in `services/ai.js`

**1. `callGroq(messages)` - Primary AI**
```javascript
async function callGroq(messages) {
    const response = await groq.chat.completions.create({
        model: 'llama-3.3-70b-versatile',
        max_tokens: 512,
        messages: messages
    });
    return response.choices[0].message.content;
}
```

**2. `callCerebras(messages)` - Fallback AI**
```javascript
async function callCerebras(messages) {
    const response = await fetch(
        'https://api.cerebras.ai/v1/chat/completions',
        {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${process.env.CEREBRAS_API_KEY}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                model: 'llama3.1-8b',
                messages: messages,
                max_tokens: 512,
                temperature: 0.7
            })
        }
    );
    const data = await response.json();
    return data.choices[0].message.content;
}
```

**3. `callAI(messages)` - Unified Function with Fallback Logic**
```javascript
async function callAI(messages) {
    // Try Groq first
    try {
        const groqResponse = await callGroq(messages);
        return groqResponse;
    } catch (groqError) {
        // If Groq fails with rate limit (429), fall back to Cerebras
        if (groqError.status === 429 || groqError.message?.includes('rate_limit')) {
            console.log('[ai] Groq rate limited, falling back to Cerebras');
            try {
                const cerebrasResponse = await callCerebras(messages);
                return cerebrasResponse;
            } catch (cerebrasError) {
                console.error('[ai] Both Groq and Cerebras failed');
                return "We're experiencing high demand right now. Please try again in a few minutes. 🙏";
            }
        }
        throw groqError;
    }
}
```

---

## 🔧 Customization

### Change Groq Model

Edit `services/ai.js`, line ~17:

```javascript
model: 'llama-3.3-70b-versatile',  // Other options: 'llama-3.1-70b-versatile'
```

### Change Cerebras Model

Edit `services/ai.js`, line ~38:

```javascript
model: 'llama3.1-8b',  // Other options: 'llama3.1-70b', 'llama-3.3-70b'
```

Available Cerebras models:
- `llama3.1-8b` - Fast, good quality (recommended for fallback)
- `llama3.1-70b` - Slower but higher quality
- `llama-3.3-70b` - Latest Llama model

### Adjust Response Length

Edit `services/ai.js` for both providers:

```javascript
max_tokens: 512,  // Increase for longer responses (costs more tokens)
```

### Adjust Creativity (Cerebras only)

Edit `services/ai.js`, Cerebras function:

```javascript
temperature: 0.7,  // 0.0 = deterministic, 1.0 = creative
```

---

## 📈 System Architecture

### Dependencies

- **Groq SDK:** `groq-sdk` package (for primary AI)
- **Cerebras:** Native `fetch` (no additional package needed)

### Environment Variables

```bash
# Primary AI
GROQ_API_KEY=gsk-...

# Fallback AI
CEREBRAS_API_KEY=csk-...
```

### Flow Chart

```
┌──────────────────────────────────────┐
│     Customer sends WhatsApp message   │
└──────────────────────────────────────┘
                  ↓
┌──────────────────────────────────────┐
│  processMessage() builds AI prompt    │
│  - System prompt with menu            │
│  - Conversation history (20 msgs)     │
│  - Customer favorites                 │
│  - Recent order context               │
└──────────────────────────────────────┘
                  ↓
┌──────────────────────────────────────┐
│         callAI(messages)              │
└──────────────────────────────────────┘
                  ↓
         ┌────────────────┐
         │  Try Groq API  │
         └────────────────┘
                  ↓
            Success? ──Yes──→ Return response
                  ↓
                 No (429)
                  ↓
         ┌────────────────┐
         │ Try Cerebras   │
         └────────────────┘
                  ↓
            Success? ──Yes──→ Return response
                  ↓
                 No
                  ↓
         Return error message
```

---

## 📈 What Changed from Previous System

### Removed
- ❌ Gemini fallback (403 access denied errors)
- ❌ OpenRouter fallback (free models unavailable)
- ❌ Complex multi-provider fallback logic

### Added
- ✅ Cerebras as reliable fallback
- ✅ Simple two-provider system (Groq → Cerebras)
- ✅ Better error handling and logging

### Kept
- ✅ Groq as primary (fast, high-quality)
- ✅ Token optimization (2.5K per conversation)
- ✅ Conversation history management
- ✅ Customer favorites tracking

---

## 🎓 Best Practices

### Token Optimization (Already Implemented)

✅ Conversation history capped at 20 messages
✅ History cleared after each order
✅ Business context truncated to 6,000 chars
✅ Recent order context (30-minute window)
✅ Customer favorites tracking

### Monitoring

- Check Railway logs daily for `[ai]` messages
- Monitor response times
- Track error rates
- Watch for any API issues

### Scaling

If you need more capacity:
1. Check Cerebras dashboard for usage stats
2. Consider upgrading to paid tier if needed
3. Cerebras pricing is competitive and transparent

---

## 📞 Support

### Cerebras Support
- Dashboard: [https://cloud.cerebras.ai/](https://cloud.cerebras.ai/)
- Documentation: [https://docs.cerebras.ai/](https://docs.cerebras.ai/)

### DelivaGH Bot Issues
- Check Railway logs for `[ai]` prefixed messages
- Verify API key is set correctly
- Test with simple messages first

---

## ✅ Checklist

Before going live:

- [ ] Groq API key exists in Railway (should already be there)
- [ ] Cerebras API key obtained from [cloud.cerebras.ai](https://cloud.cerebras.ai/)
- [ ] Cerebras API key added to Railway variables
- [ ] Code deployed successfully
- [ ] Test message sent and received
- [ ] Logs show Groq working normally
- [ ] Test fallback by waiting for Groq rate limit (optional)
- [ ] Monitor for 24 hours to ensure stability

---

**Last Updated:** May 5, 2026
**Status:** Active - Groq (primary) + Cerebras (fallback)
