-- Run in Supabase SQL editor before deploying Option B MoMo flow
ALTER TABLE orders ADD COLUMN IF NOT EXISTS kora_transaction_ref text;
ALTER TABLE customer_sessions ADD COLUMN IF NOT EXISTS pending_order_id text;
ALTER TABLE customer_sessions ADD COLUMN IF NOT EXISTS replacing_momo_for_order text;
