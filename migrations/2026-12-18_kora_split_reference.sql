-- Kora split payments: the shop's split rule reference (KPY-SAS-...), created on the
-- Kora dashboard with the shop's share going to its settlement account.
-- Empty = no split: the whole payment settles to Delivagh, as before.
-- Safe to run before or after deploying: the backend treats a missing column as "no split".
alter table public.businesses add column if not exists kora_split_reference text;

-- Only Delivagh may set it: a shop pointing it at another shop's rule would redirect money.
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
    new.kora_split_reference := null;
    return new;
  end if;
  if new.status is distinct from old.status
     or new.user_id is distinct from old.user_id
     or to_jsonb(new) ->> 'commission_type' is distinct from to_jsonb(old) ->> 'commission_type'
     or to_jsonb(new) ->> 'commission_value' is distinct from to_jsonb(old) ->> 'commission_value'
     or to_jsonb(new) ->> 'plan' is distinct from to_jsonb(old) ->> 'plan'
     or to_jsonb(new) ->> 'transaction_fee_pct' is distinct from to_jsonb(old) ->> 'transaction_fee_pct'
     or new.whatsapp_phone_number_id is distinct from old.whatsapp_phone_number_id
     or new.kora_split_reference is distinct from old.kora_split_reference then
    raise exception 'Only Delivagh can change status, owner, plan, fees, payouts or the WhatsApp number';
  end if;
  return new;
end;
$$;
