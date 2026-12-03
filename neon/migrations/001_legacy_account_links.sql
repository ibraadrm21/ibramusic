-- Private account links used by the server after validating a Neon Auth session.
begin;

create schema if not exists ibramusic_private;
revoke all on schema ibramusic_private from public;

create table if not exists ibramusic_private.legacy_account_links (
  legacy_user_id uuid primary key,
  verified_email text not null unique
    check (verified_email <> '' and verified_email = lower(btrim(verified_email))),
  neon_user_id text unique,
  linked_at timestamptz,
  check ((neon_user_id is null) = (linked_at is null))
);
revoke all on ibramusic_private.legacy_account_links from public;

create or replace function ibramusic_private.claim_legacy_account(authenticated_user_id text)
returns uuid
language plpgsql
set search_path = pg_catalog
as $$
declare
  legacy_id uuid;
begin
  select link.legacy_user_id into legacy_id
  from ibramusic_private.legacy_account_links link
  where link.neon_user_id = authenticated_user_id;

  if found then
    return legacy_id;
  end if;

  update ibramusic_private.legacy_account_links link
  set neon_user_id = authenticated_user_id, linked_at = now()
  from neon_auth."user" account
  where account.id::text = authenticated_user_id
    and account."emailVerified" is true
    and link.verified_email = lower(btrim(account.email))
    and (link.neon_user_id is null or link.neon_user_id = authenticated_user_id)
  returning link.legacy_user_id into legacy_id;

  return legacy_id;
end;
$$;

revoke all on function ibramusic_private.claim_legacy_account(text) from public;

commit;
