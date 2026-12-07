-- Website on/off switch for the admin page. Stored with the bot switch (row id 1).
-- Rerunnable.
alter table public.bot_settings add column if not exists site_active boolean not null default true;
alter table public.bot_settings add column if not exists site_message text;
