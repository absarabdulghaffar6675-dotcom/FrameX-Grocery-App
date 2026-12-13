-- Required alongside the Storage RLS policies created in 003.
grant usage on schema storage to authenticated;
grant select, insert on storage.objects to authenticated;
