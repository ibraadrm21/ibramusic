create table if not exists ibramusic_private.library_upload_chunks (
  owner_id uuid not null,
  upload_id uuid not null,
  chunk_index integer not null check (chunk_index between 0 and 63),
  payload text not null check (octet_length(payload) <= 1400000),
  created_at timestamptz not null default now(),
  primary key (owner_id, upload_id, chunk_index)
);
revoke all on ibramusic_private.library_upload_chunks from public;
