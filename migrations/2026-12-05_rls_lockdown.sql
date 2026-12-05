-- Row level security lock-down. Safe to run more than once.
--
-- After this runs:
--   * The public (publishable/anon) key can read and write NOTHING.
--   * A logged-in vendor can read and edit only their own business, menu and
--     settings, and can only READ their own orders (status and payment changes
--     go through the backend API, /api/vendor/...).
--   * The bot and the backend use SUPABASE_SERVICE_ROLE_KEY, which bypasses RLS.
--
-- Before running it: the backend must have SUPABASE_SERVICE_ROLE_KEY set, and the
-- dashboard version that uses /api/vendor and /admin/overview must be deployed.
-- Run it in the Supabase SQL editor.

-- 1. Helper: does the logged-in user own the business with this name?
create or replace function public.owns_business(p_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.businesses b
    where b.user_id = auth.uid()
      and (b.name = p_name or b.business_name = p_name)
  );
$$;
revoke all on function public.owns_business(text) from public;
grant execute on function public.owns_business(text) to authenticated;

-- 2. Link admin-created vendors to their login (they were created without user_id).
update public.businesses b
set user_id = u.id
from auth.users u
where b.user_id is null
  and coalesce(u.raw_user_meta_data->>'business_name', '') <> ''
  and (b.name = u.raw_user_meta_data->>'business_name'
       or b.business_name = u.raw_user_meta_data->>'business_name');

-- 3. Turn RLS on for every table in the public schema. Tables with no policy
--    below are reachable only with the service role key.
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
  end loop;
end $$;

-- 4. Drop every existing policy on the tables we manage, so old "allow all"
--    policies cannot survive alongside the new ones.
do $$
declare p record;
begin
  for p in
    select policyname, tablename from pg_policies
    where schemaname = 'public'
      and tablename in ('businesses','menus','business_settings','orders','registered_businesses',
                        'customers','customer_sessions','conversation_history','bot_settings',
                        'webhook_inbound_logs','processed_messages','carts','customer_favorites','bot_learnings')
  loop
    execute format('drop policy if exists %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

-- 5. businesses: owner reads, creates (as pending) and edits their own row.
create policy businesses_owner_select on public.businesses
  for select to authenticated using (user_id = auth.uid());
create policy businesses_owner_insert on public.businesses
  for insert to authenticated with check (user_id = auth.uid());
create policy businesses_owner_update on public.businesses
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Vendors must not approve themselves or change what Delivagh charges them.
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
    return new;
  end if;
  if new.status is distinct from old.status
     or new.user_id is distinct from old.user_id
     or to_jsonb(new) ->> 'commission_type' is distinct from to_jsonb(old) ->> 'commission_type'
     or to_jsonb(new) ->> 'commission_value' is distinct from to_jsonb(old) ->> 'commission_value'
     or to_jsonb(new) ->> 'plan' is distinct from to_jsonb(old) ->> 'plan'
     or to_jsonb(new) ->> 'transaction_fee_pct' is distinct from to_jsonb(old) ->> 'transaction_fee_pct' then
    raise exception 'Only Delivagh can change status, owner, plan or fees';
  end if;
  return new;
end;
$$;
drop trigger if exists businesses_guard on public.businesses;
create trigger businesses_guard before insert or update on public.businesses
  for each row execute function public.businesses_guard();

-- 6. menus and business_settings: owner has full control of their own rows.
create policy menus_owner_all on public.menus
  for all to authenticated
  using (public.owns_business(business_name))
  with check (public.owns_business(business_name));

create policy business_settings_owner_all on public.business_settings
  for all to authenticated
  using (public.owns_business(business_name))
  with check (public.owns_business(business_name));

-- 7. orders: owner can READ (dashboard list + realtime). No browser writes.
create policy orders_owner_select on public.orders
  for select to authenticated using (public.owns_business(business_name));

-- 8. Storage: vendors upload menu photos and logos to the delivagh-media bucket;
--    anyone can view them (they are shown on WhatsApp).
do $$
begin
  if exists (select 1 from storage.buckets where id = 'delivagh-media') then
    if not exists (select 1 from pg_policies where schemaname = 'storage' and policyname = 'delivagh_media_auth_write') then
      create policy delivagh_media_auth_write on storage.objects
        for insert to authenticated with check (bucket_id = 'delivagh-media');
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'storage' and policyname = 'delivagh_media_auth_update') then
      create policy delivagh_media_auth_update on storage.objects
        for update to authenticated using (bucket_id = 'delivagh-media' and owner = auth.uid());
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'storage' and policyname = 'delivagh_media_public_read') then
      create policy delivagh_media_public_read on storage.objects
        for select using (bucket_id = 'delivagh-media');
    end if;
  end if;
end $$;

-- 9. Check: this should list RLS on for every table, and the policies above.
select c.relname as table_name, c.relrowsecurity as rls_on,
       (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by 1;
