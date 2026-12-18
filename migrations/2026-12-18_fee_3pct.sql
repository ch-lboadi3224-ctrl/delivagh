-- Delivagh's fee on paid orders goes from 2% to 3% (decided 18 Dec 2026).
-- New shops get 3%. Shops still on the old 2% default move to 3%; a fee the
-- admin set to anything else for a shop is left alone.
-- Safe to run more than once.
alter table public.businesses alter column transaction_fee_pct set default 3;
update public.businesses set transaction_fee_pct = 3 where transaction_fee_pct = 2;
