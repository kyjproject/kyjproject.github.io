-- One atomic helper for folding a single difficulty vote into ratings.votes,
-- so the Edge Function doesn't need a GitHub-style "GET, merge in JS, PUT,
-- retry on conflict" dance just to update one key for one question — a
-- single UPDATE under Postgres is already atomic.
create or replace function merge_difficulty_vote(p_question_id text, p_username text, p_rating integer)
returns void
language plpgsql
as $$
begin
  if p_rating = 0 then
    -- 0 is the client's "I un-voted this" sentinel.
    update ratings
      set votes = votes - p_username,
          status = case when (votes - p_username) = '{}'::jsonb and status = 'pending' then 'unrated' else status end
      where question_id = p_question_id;
    return;
  end if;

  insert into ratings (question_id, votes, status)
    values (p_question_id, jsonb_build_object(p_username, p_rating), 'pending')
  on conflict (question_id) do update
    set votes = ratings.votes || jsonb_build_object(p_username, p_rating),
        status = case when ratings.status = 'unrated' then 'pending' else ratings.status end;
end;
$$;
