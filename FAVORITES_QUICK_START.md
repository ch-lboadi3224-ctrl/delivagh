# Customer Favorites - Quick Start

## 🚀 Execute These 2 SQL Scripts in Supabase

### 1. Create Favorites Table
```sql
-- Copy from: delivagh/supabase_customer_favorites.sql
-- Paste in: Supabase Dashboard → SQL Editor → Run
```

### 2. Update Sessions Table
```sql
-- Copy from: delivagh/supabase_update_sessions.sql
-- Paste in: Supabase Dashboard → SQL Editor → Run
```

---

## ✅ That's It! Code is Already Deployed

The feature is live once you run the SQL scripts.

---

## 🧪 Quick Test

1. **Order same item twice** (e.g., "Jollof Rice")
2. **Start new conversation:** "Hi"
3. **Expected:** AI suggests: "Want your usual Jollof Rice?"

---

## 🔍 Verify in Supabase

```sql
-- Check favorites
SELECT * FROM customer_favorites 
WHERE customer_phone = 'whatsapp:+233XXXXXXXXX'
ORDER BY order_count DESC;

-- Check session context
SELECT last_order_items, last_order_total, last_order_time
FROM customer_sessions 
WHERE customer_phone = 'whatsapp:+233XXXXXXXXX';
```

---

## 📊 Railway Logs to Watch

```
[favorites] Tracked items for whatsapp:+233XXXXXXXXX
[favorites] Fetched 1 favorites for customer
[session] Stored order summary for context
[history] Scheduled clear in 10 minutes if inactive
```

---

## 💡 How It Works

- **First order:** Item tracked with count = 1
- **Second order:** Count = 2, becomes favorite
- **Next conversation:** AI suggests favorite naturally
- **Token savings:** ~2-3K per conversation (down from 13K)

---

## 📖 Full Documentation

See `delivagh/FAVORITES_SETUP_GUIDE.md` for complete details.
