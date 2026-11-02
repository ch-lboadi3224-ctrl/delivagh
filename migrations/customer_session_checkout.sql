-- Run in Supabase SQL editor: checkout phase tracking for address / call-number flows
ALTER TABLE public.customer_sessions ADD COLUMN IF NOT EXISTS checkout_phase text;
ALTER TABLE public.customer_sessions ADD COLUMN IF NOT EXISTS draft_delivery_address text;
