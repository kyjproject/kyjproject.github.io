-- Tables created by hand through the SQL Editor don't automatically pick up
-- Supabase's default privilege grants the way tables created through a
-- tracked migration push normally would — the Edge Function's service_role
-- key got "permission denied" on every table until this ran. Captured here
-- so the full schema history reflects what's actually live, even though it
-- was originally run ad hoc via `supabase db query --remote`.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
