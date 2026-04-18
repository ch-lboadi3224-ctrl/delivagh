-- Inbound WhatsApp webhook audit trail for admin debugging (e.g. "Kelewele" not answered).
-- Run in Supabase SQL editor. Enable Realtime for this table: Database → Replication → webhook_inbound_logs.

CREATE TABLE IF NOT EXISTS public.webhook_inbound_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    source text NOT NULL DEFAULT 'meta',
    customer_phone text NOT NULL,
    message_id text,
    body text NOT NULL,
    business_name text,
    outcome text NOT NULL,
    skip_reason text,
    reply_preview text,
    error_message text,
    meta_timestamp timestamptz
);

CREATE INDEX IF NOT EXISTS idx_webhook_inbound_logs_created_at ON public.webhook_inbound_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_webhook_inbound_logs_customer ON public.webhook_inbound_logs (customer_phone);

ALTER TABLE public.webhook_inbound_logs ENABLE ROW LEVEL SECURITY;

-- Admin dashboard uses the anon key (same pattern as other tables in this project).
CREATE POLICY "webhook_inbound_logs_select" ON public.webhook_inbound_logs FOR SELECT USING (true);

-- Backend should use the service role key (bypasses RLS). If your API uses the anon key instead, add:
-- CREATE POLICY "webhook_inbound_logs_insert" ON public.webhook_inbound_logs FOR INSERT WITH CHECK (true);

COMMENT ON TABLE public.webhook_inbound_logs IS 'Live-debug feed: inbound customer messages and processing outcomes.';
