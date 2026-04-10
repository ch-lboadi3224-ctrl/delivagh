-- Run in Supabase SQL editor if orders.contact_phone is missing (vendor call / pickup number).
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS contact_phone text;
