# Delivagh demo

Three shops on the Claude agent: Auntie Ama's Kitchen (chop bar), GoodHealth Pharmacy and Kente & Co (boutique).

```
npm run demo
```

Then open http://localhost:3556. The shops keep real opening hours, so late at night they refuse orders. Run `npm run demo:open` instead to keep every shop open all day. You need `ANTHROPIC_API_KEY` in `.env`; nothing else is read from it. The real bot runs, but the database, WhatsApp and MoMo (Kora) are faked in memory, so nothing real is touched and a restart starts fresh.

- Left: pick who you are. Two customers, or one of the three shop owners (owner mode: sales, expenses, open chats, replying to customers).
- Middle: the WhatsApp chat. Buttons and lists are clickable. 🎤 sends a voice note: type what it says, or leave it empty to see the "please type it" fallback.
- Right: what the shops see (orders, bookings, chats handed to a person, bookkeeping). "Simulate MoMo payment success" sends a signed Kora webhook for the latest unpaid order.

`npm run seed:demo` puts the same three shops into a real Supabase project (needs `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and both migrations applied). Set `DEMO_OWNER_CHOPBAR`, `DEMO_OWNER_PHARMACY` and `DEMO_OWNER_BOUTIQUE` to real WhatsApp numbers to try owner mode on a phone.
