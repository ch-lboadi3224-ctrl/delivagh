-- Dynamic AI "identity" per vendor: tone, location, what you sell, boundaries.
-- Run in Supabase SQL editor. Safe to run multiple times.

ALTER TABLE public.businesses ADD COLUMN IF NOT EXISTS business_context text;

COMMENT ON COLUMN public.businesses.business_context IS 'Free-form instructions injected into the WhatsApp AI system prompt (persona, location, product focus, hours, what to refuse).';
