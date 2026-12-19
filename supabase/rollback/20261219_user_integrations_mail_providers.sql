-- Rollback for 20261219_user_integrations_mail_providers.sql.
-- Dry run by default. To apply: set coffeetide.mail_providers_rollback_apply = 'true'; in the same session.
-- Refuses while naver/kakao rows exist, because the old constraint would reject them.
begin;
set local statement_timeout = '30s';
set local lock_timeout = '5s';

do $$
declare
  dry_run boolean := coalesce(current_setting('coffeetide.mail_providers_rollback_apply', true), 'false') <> 'true';
  mail_rows bigint;
begin
  select count(*) into mail_rows
  from public.user_integrations
  where provider in ('naver', 'kakao');
  if mail_rows > 0 then
    raise exception 'Mail provider rollback refused: % naver/kakao rows exist. Disconnect those accounts first.', mail_rows;
  end if;
  if dry_run then
    raise notice 'DRY_RUN=true. No naver/kakao rows found; no schema changes made.';
    return;
  end if;
  alter table public.user_integrations
    drop constraint if exists user_integrations_provider_check;
  alter table public.user_integrations
    add constraint user_integrations_provider_check
    check (provider in ('google', 'outlook', 'notion'));
end $$;

commit;
