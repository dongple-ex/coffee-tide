begin;

alter table public.user_profiles
  add column if not exists settings jsonb not null default '{}'::jsonb;

commit;
