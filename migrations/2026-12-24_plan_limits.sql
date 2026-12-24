-- Monthly limits per plan, and the count of what each shop has used.
-- ADDITIVE ONLY and safe to run more than once. Run before the backend deploy.
--
-- order_limit: orders a month, not counting cancelled or rejected ones.
-- reply_limit: messages the smart assistant writes to customers a month. Each one
--              costs Delivagh AI and WhatsApp money, also when nobody orders.
-- null = no limit.
alter table public.plans add column if not exists order_limit integer;
alter table public.plans add column if not exists reply_limit integer;
update public.plans p set order_limit = v.orders, reply_limit = v.replies
from (values ('starter', 50, 500), ('business', 120, 1000), ('growth', 180, 1500)) as v(id, orders, replies)
where p.id = v.id and p.order_limit is null and p.reply_limit is null;

-- Which warnings went out, so each is sent once. The limit is part of the key:
-- a shop that moves to a bigger plan is warned again near the new limit.
create table if not exists public.plan_limit_alerts (
  business_name text not null,
  month date not null,
  kind text not null,                           -- orders | replies
  level smallint not null,                      -- 80 | 100 (percent of the limit)
  limit_value integer not null,
  created_at timestamptz not null default now(),
  primary key (business_name, month, kind, level, limit_value)
);
alter table public.plan_limit_alerts enable row level security;

-- Counted from the orders and messages themselves, so there is no counter to drift.
create or replace function public.plan_usage(p_from timestamptz, p_to timestamptz)
returns table (business_name text, orders bigint, replies bigint)
language sql stable set search_path = '' as $$
  select b.name::text, coalesce(o.n, 0), coalesce(m.n, 0)
  from public.businesses b
  left join (select x.business_name, count(*) as n from public.orders x
             where x.created_at >= p_from and x.created_at < p_to
               and coalesce(x.status, '') not in ('cancelled', 'rejected')
             group by 1) o on o.business_name = b.name
  left join (select x.business_name, count(*) as n from public.messages x
             where x.created_at >= p_from and x.created_at < p_to and x.sender = 'bot'
             group by 1) m on m.business_name = b.name;
$$;
revoke all on function public.plan_usage(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.plan_usage(timestamptz, timestamptz) to service_role;
