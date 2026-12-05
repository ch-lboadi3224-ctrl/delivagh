-- Multi-business WhatsApp assistant: tenants, industries, catalogue, chats,
-- support, bookings, bookkeeping, marketing, plans. ADDITIVE ONLY and safe to
-- run more than once. Nothing the current (legacy) bot reads is renamed or
-- removed: every table keeps its business_name column, and business_id is added
-- beside it.
--
-- Run after 2026-12-05_rls_lockdown.sql, in the Supabase SQL editor.

-- ─────────────────────────────────────────────────────────────
-- 1. Businesses: industry, engine, WhatsApp routing, plan and fees
-- ─────────────────────────────────────────────────────────────
alter table public.businesses add column if not exists industry text not null default 'restaurant';
alter table public.businesses add column if not exists ai_engine text not null default 'legacy';      -- legacy | agent
alter table public.businesses add column if not exists timezone text not null default 'Africa/Accra';
alter table public.businesses add column if not exists owner_phone text;                              -- owner's WhatsApp, for owner mode and alerts
alter table public.businesses add column if not exists whatsapp_phone_number_id text;                 -- set when the shop has its own WhatsApp number
alter table public.businesses add column if not exists description text;
alter table public.businesses add column if not exists modules jsonb not null default '{"sales":true,"support":true}'::jsonb;
alter table public.businesses add column if not exists plan text not null default 'starter';
alter table public.businesses add column if not exists transaction_fee_pct numeric not null default 2;
create unique index if not exists businesses_wa_number_uidx
  on public.businesses (whatsapp_phone_number_id) where whatsapp_phone_number_id is not null;

do $$ begin
  alter table public.businesses add constraint businesses_ai_engine_chk check (ai_engine in ('legacy','agent'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.businesses add constraint businesses_industry_chk
    check (industry in ('restaurant','grocery','pharmacy','boutique','salon','other'));
exception when duplicate_object then null; end $$;

-- Existing shops: map the old bot_type onto an industry. They stay on the legacy engine.
update public.businesses set industry = case
    when bot_type in ('grocery') then 'grocery'
    when bot_type in ('retail') then 'boutique'
    else 'restaurant' end
where industry = 'restaurant' and bot_type is not null and bot_type not in ('food','food_fast','chop_bar','bakery');
update public.businesses set owner_phone = coalesce(owner_phone, phone) where owner_phone is null;

-- ─────────────────────────────────────────────────────────────
-- 2. business_id on every per-business table, backfilled from the name.
--    Its type follows businesses.id (uuid or bigint), whatever it is.
-- ─────────────────────────────────────────────────────────────
do $$
declare
  id_type text;
  t text;
begin
  select format_type(a.atttypid, a.atttypmod) into id_type
  from pg_attribute a
  where a.attrelid = 'public.businesses'::regclass and a.attname = 'id';

  foreach t in array array['menus','orders','business_settings','customer_sessions','conversation_history','registered_businesses','customer_favorites'] loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I add column if not exists business_id %s', t, id_type);
      execute format(
        'update public.%I x set business_id = b.id from public.businesses b
           where x.business_id is null and x.business_name is not null
             and (b.name = x.business_name or b.business_name = x.business_name)', t);
      execute format('create index if not exists %I on public.%I (business_id)', t || '_business_id_idx', t);
    end if;
  end loop;
end $$;

-- ─────────────────────────────────────────────────────────────
-- 3. Catalogue: menus becomes products AND services
-- ─────────────────────────────────────────────────────────────
alter table public.menus add column if not exists item_type text not null default 'product';   -- product | service
alter table public.menus add column if not exists duration_minutes integer;                    -- services: how long a booking takes
alter table public.menus add column if not exists stock integer;                               -- null = not tracked
alter table public.menus add column if not exists requires_prescription boolean not null default false;
alter table public.menus add column if not exists sizes text;                                  -- boutique: "S, M, L, XL"

-- ─────────────────────────────────────────────────────────────
-- 4. New tables. Each carries business_name (what the bot joins on today)
--    and business_id (what it will join on).
-- ─────────────────────────────────────────────────────────────
create table if not exists public.faqs (
  id uuid primary key default gen_random_uuid(),
  business_name text not null,
  business_id text,
  question text not null,
  answer text not null,
  created_at timestamptz not null default now()
);
create index if not exists faqs_business_idx on public.faqs (business_name);

create table if not exists public.plans (
  id text primary key,
  name text not null,
  price_ghs numeric not null,
  modules jsonb not null,
  description text
);
insert into public.plans (id, name, price_ghs, modules, description) values
  ('starter',  'Starter',  100, '{"sales":true,"support":true}', 'Sales and customer support'),
  ('business', 'Business', 200, '{"sales":true,"support":true,"bookings":true,"bookkeeping":true}', 'Adds bookings and bookkeeping'),
  ('growth',   'Growth',   300, '{"sales":true,"support":true,"bookings":true,"bookkeeping":true,"marketing":true}', 'Adds follow-ups, marketing and broadcasts')
on conflict (id) do update set name = excluded.name, price_ghs = excluded.price_ghs, modules = excluded.modules, description = excluded.description;

-- One thread per customer per business; kept permanently (unlike conversation_history).
create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  business_name text not null,
  business_id text,
  customer_phone text not null,
  customer_name text,
  status text not null default 'bot',          -- bot | human (owner has taken over)
  handoff_reason text,
  last_message_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (business_name, customer_phone)
);
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid references public.conversations(id) on delete cascade,
  business_name text not null,
  customer_phone text not null,
  direction text not null,                      -- in | out
  sender text not null,                         -- customer | bot | owner | system
  body text,
  meta jsonb,
  created_at timestamptz not null default now()
);
create index if not exists messages_conv_idx on public.messages (conversation_id, created_at);
create index if not exists messages_business_idx on public.messages (business_name, created_at desc);

create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  business_name text not null,
  business_id text,
  customer_phone text not null,
  kind text not null default 'handoff',         -- handoff | complaint | question
  summary text,
  status text not null default 'open',          -- open | closed
  created_at timestamptz not null default now(),
  closed_at timestamptz
);

create table if not exists public.availability (
  id uuid primary key default gen_random_uuid(),
  business_name text not null,
  business_id text,
  weekday smallint not null,                    -- 0 = Sunday … 6 = Saturday
  opens time not null,
  closes time not null
);
create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  business_name text not null,
  business_id text,
  customer_phone text not null,
  customer_name text,
  service_item_id text,
  service_name text,
  starts_at timestamptz not null,
  duration_minutes integer not null default 60,
  status text not null default 'booked',        -- booked | cancelled | done | no_show
  notes text,
  reminder_sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists bookings_business_time_idx on public.bookings (business_name, starts_at);

create table if not exists public.ledger_entries (
  id uuid primary key default gen_random_uuid(),
  business_name text not null,
  business_id text,
  kind text not null,                           -- sale | expense
  amount numeric not null,
  category text,
  description text,
  order_id text,
  source text,                                  -- auto | whatsapp | dashboard
  entry_date date not null default (now() at time zone 'Africa/Accra')::date,
  created_at timestamptz not null default now()
);
create index if not exists ledger_business_date_idx on public.ledger_entries (business_name, entry_date);
create unique index if not exists ledger_sale_order_uidx on public.ledger_entries (order_id) where kind = 'sale' and order_id is not null;

create table if not exists public.message_templates (
  id uuid primary key default gen_random_uuid(),
  business_name text,                           -- null = shared Delivagh template
  name text not null,                           -- the name approved in Meta
  language text not null default 'en',
  category text not null default 'utility',     -- utility | marketing
  body_preview text,
  status text not null default 'pending'        -- pending | approved | rejected
);
create table if not exists public.broadcasts (
  id uuid primary key default gen_random_uuid(),
  business_name text not null,
  template_name text,
  body text,
  audience text not null default 'opted_in',
  sent integer not null default 0,
  status text not null default 'draft',         -- draft | sending | sent
  created_at timestamptz not null default now()
);
create table if not exists public.customer_optins (
  business_name text not null,
  customer_phone text not null,
  opted_in boolean not null default true,
  source text,
  updated_at timestamptz not null default now(),
  primary key (business_name, customer_phone)
);

-- ─────────────────────────────────────────────────────────────
-- 5. Orders: platform fee and which engine took the order
-- ─────────────────────────────────────────────────────────────
alter table public.orders add column if not exists platform_fee numeric;
alter table public.orders add column if not exists source text;           -- legacy | agent

-- ─────────────────────────────────────────────────────────────
-- 6. RLS for the new tables: owners read their own rows in the dashboard;
--    the bot and backend use the service role key.
-- ─────────────────────────────────────────────────────────────
create or replace function public.owns_business(p_name text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.businesses b
                 where b.user_id = auth.uid() and (b.name = p_name or b.business_name = p_name));
$$;
revoke all on function public.owns_business(text) from public;
grant execute on function public.owns_business(text) to authenticated;

do $$
declare t text;
begin
  foreach t in array array['faqs','conversations','messages','support_tickets','availability','bookings',
                           'ledger_entries','broadcasts','customer_optins'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.owns_business(business_name))', t || '_owner_select', t);
  end loop;
  -- FAQs, opening hours and bookings are edited from the dashboard directly.
  foreach t in array array['faqs','availability','bookings'] loop
    execute format('drop policy if exists %I on public.%I', t || '_owner_write', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.owns_business(business_name)) with check (public.owns_business(business_name))', t || '_owner_write', t);
  end loop;
  alter table public.plans enable row level security;
  drop policy if exists plans_read on public.plans;
  create policy plans_read on public.plans for select using (true);
  alter table public.message_templates enable row level security;
end $$;
