-- Run in Supabase SQL editor (idempotent). Adds feedback scheduling, ratings, reminders.

alter table public.orders add column if not exists delivered_at timestamptz;
alter table public.orders add column if not exists feedback_prompt_sent_at timestamptz;
alter table public.orders add column if not exists rating smallint;
alter table public.orders add column if not exists feedback_comment text;
alter table public.orders add column if not exists awaiting_feedback_comment boolean default false;
alter table public.orders add column if not exists payment_reminder_sent_at timestamptz;

alter table public.carts add column if not exists abandon_nudge_sent_at timestamptz;

alter table public.customer_sessions add column if not exists feedback_pending_order_id uuid;

comment on column public.orders.rating is '1-5 from post-delivery feedback prompt';
comment on column public.orders.feedback_comment is 'Optional text after rating (experience notes)';
comment on column public.orders.awaiting_feedback_comment is 'True while waiting for optional comment after rating';

update public.orders set awaiting_feedback_comment = false where awaiting_feedback_comment is null;
