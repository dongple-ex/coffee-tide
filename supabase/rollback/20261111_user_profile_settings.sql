begin;

alter table public.user_profiles
  drop column if exists settings;

commit;
