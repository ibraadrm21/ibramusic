create or replace function public.preserve_listening_archive()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.data::jsonb ? 'listeningArchive'
     and not coalesce(new.data::jsonb ? 'listeningArchive', false) then
    new.data := jsonb_set(coalesce(new.data::jsonb, '{}'::jsonb),
                          '{listeningArchive}', old.data::jsonb -> 'listeningArchive');
  end if;
  return new;
end;
$$;

create trigger preserve_listening_archive
before update of data on public.user_sync
for each row execute function public.preserve_listening_archive();
