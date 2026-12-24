-- Owner alerts and the assistant stepping back in. Safe to run more than once.
-- human_since:     when the chat was handed to the owner
-- bot_resumed_at:  when the assistant started helping again because the owner
--                  had not replied; the chat still counts as waiting for the owner
-- owner_last_seen_at: last time the owner wrote to the Delivagh number. WhatsApp
--                  delivers ordinary messages for 24 hours after that.
alter table public.conversations add column if not exists human_since timestamptz;
alter table public.conversations add column if not exists bot_resumed_at timestamptz;
alter table public.businesses add column if not exists owner_last_seen_at timestamptz;
