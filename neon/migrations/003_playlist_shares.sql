create table if not exists ibramusic_private.playlist_shares (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  playlist_id text not null check (length(playlist_id) between 1 and 300),
  name text not null check (length(name) between 1 and 200),
  tracks jsonb not null check (jsonb_typeof(tracks) = 'array' and octet_length(tracks::text) < 4194304),
  cover_url text not null default '',
  visibility text not null check (visibility in ('private', 'link', 'public')),
  revision integer not null default 1,
  updated_at timestamptz not null default now(),
  modified_by uuid,
  unique (owner_id, playlist_id)
);

create table if not exists ibramusic_private.playlist_editors (
  share_id uuid references ibramusic_private.playlist_shares(id) on delete cascade,
  user_id uuid not null,
  primary key (share_id, user_id)
);

revoke all on ibramusic_private.playlist_shares, ibramusic_private.playlist_editors from public;
