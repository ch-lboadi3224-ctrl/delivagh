-- Set-up bookings from the website, used while sign-ups are closed.
-- ADDITIVE ONLY and safe to run more than once. Run before the backend deploy.
-- Only the backend (service role) reads and writes this table: RLS is on, no policies.
create table if not exists public.setup_bookings (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  name text not null,
  business_name text not null,
  phone text not null,                          -- 0XXXXXXXXX
  preferred_day date,                           -- null = any day
  preferred_time text,                          -- morning | afternoon | evening, null = any time
  plan text,
  status text not null default 'new' check (status in ('new', 'done'))
);
-- One open booking per number: booking again updates it.
create unique index if not exists setup_bookings_open_phone on public.setup_bookings (phone) where status = 'new';
create index if not exists setup_bookings_status_created on public.setup_bookings (status, created_at desc);
alter table public.setup_bookings enable row level security;
revoke all on public.setup_bookings from anon, authenticated;
