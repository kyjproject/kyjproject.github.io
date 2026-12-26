-- A proposed question can include an image (see handlePropose in the Edge
-- Function) — it used to be committed straight into this git repo via the
-- GitHub Contents API; now it goes to Supabase Storage instead. Public
-- read so the review tools (and eventually the live site once approved)
-- can just load the URL directly, same as the images currently under
-- images/ in this repo. Writes still only ever happen through the
-- service-role key inside the Edge Function — RLS on storage.objects is
-- untouched here, so the anon key still can't write to it.
insert into storage.buckets (id, name, public)
values ('proposed-images', 'proposed-images', true)
on conflict (id) do nothing;
