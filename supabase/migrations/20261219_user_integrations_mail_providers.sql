-- Allow Naver/Kakao IMAP mail credentials in user_integrations.provider.
-- Idempotent: every CHECK constraint on provider is replaced by one named constraint.
begin;
set local statement_timeout = '30s';
set local lock_timeout = '5s';

do $$
declare
  existing record;
begin
  for existing in
    select conname
    from pg_constraint
    where conrelid = 'public.user_integrations'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%provider%'
  loop
    execute format('alter table public.user_integrations drop constraint %I', existing.conname);
  end loop;
end $$;

alter table public.user_integrations
  add constraint user_integrations_provider_check
  check (provider in ('google', 'outlook', 'notion', 'naver', 'kakao'));

commit;
