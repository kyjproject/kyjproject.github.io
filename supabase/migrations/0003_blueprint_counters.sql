-- Atomic view/like counters for blueprints — called by the Edge Function's
-- handleLoadBlueprint/handleLikeBlueprint, since the Supabase JS client has
-- no "set column = column + 1" syntax for a plain .update() call.
create or replace function increment_blueprint_views(p_code text)
returns blueprints
language sql
as $$
  update blueprints set views = views + 1 where code = p_code returning *;
$$;

create or replace function increment_blueprint_likes(p_code text)
returns blueprints
language sql
as $$
  update blueprints set likes = likes + 1 where code = p_code returning *;
$$;
