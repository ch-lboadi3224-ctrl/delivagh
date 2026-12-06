-- Shops on their own WhatsApp number (Meta Embedded Signup).
-- One row per shop: the number's ids and the shop's access key, encrypted by the
-- server (services/secretBox.js, key WA_TOKEN_KEY). Only the server reads it:
-- RLS is on with no policies, so the dashboard's anon and vendor logins see nothing.
-- Safe to run more than once. Run after 2026-12-05_multi_tenant_assistant.sql.

create table if not exists public.whatsapp_accounts (
  id uuid primary key default gen_random_uuid(),
  business_name text not null unique,
  business_id text,
  waba_id text not null,
  phone_number_id text not null,
  display_phone_number text,
  verified_name text,
  coexistence boolean not null default false,   -- the number stays on the WhatsApp Business app too
  access_token text,                            -- encrypted; cleared on disconnect
  pin text,                                     -- encrypted two-step PIN, only for numbers we registered
  status text not null default 'connected',     -- connected | disconnected
  connected_at timestamptz,
  disconnected_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists whatsapp_accounts_phone_uidx on public.whatsapp_accounts (phone_number_id);
create index if not exists whatsapp_accounts_waba_idx on public.whatsapp_accounts (waba_id);

do $$ begin
  alter table public.whatsapp_accounts add constraint whatsapp_accounts_status_chk check (status in ('connected','disconnected'));
exception when duplicate_object then null; end $$;

alter table public.whatsapp_accounts enable row level security;
revoke all on public.whatsapp_accounts from anon, authenticated;

-- Only the server sets which WhatsApp number a shop answers on (after Embedded
-- Signup), so a vendor cannot point another shop's number at their own shop.
-- Same guard as 2026-12-05_rls_lockdown.sql, plus whatsapp_phone_number_id.
create or replace function public.businesses_guard()
returns trigger
language plpgsql
as $$
begin
  if coalesce(auth.role(), '') = 'service_role' or current_user in ('postgres', 'supabase_admin') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.status := 'pending';
    new.whatsapp_phone_number_id := null;
    return new;
  end if;
  if new.status is distinct from old.status
     or new.user_id is distinct from old.user_id
     or to_jsonb(new) ->> 'commission_type' is distinct from to_jsonb(old) ->> 'commission_type'
     or to_jsonb(new) ->> 'commission_value' is distinct from to_jsonb(old) ->> 'commission_value'
     or to_jsonb(new) ->> 'plan' is distinct from to_jsonb(old) ->> 'plan'
     or to_jsonb(new) ->> 'transaction_fee_pct' is distinct from to_jsonb(old) ->> 'transaction_fee_pct'
     or new.whatsapp_phone_number_id is distinct from old.whatsapp_phone_number_id then
    raise exception 'Only Delivagh can change status, owner, plan, fees or the WhatsApp number';
  end if;
  return new;
end;
$$;
