-- KYJ-SAT cloud save: initial schema.
--
-- Replaces scripts/apps-script/Code.gs, which used the GitHub Contents API
-- to read-modify-write JSON files in this repo as a makeshift database.
-- Every table here corresponds to one of those files (see the comment above
-- each table). All access goes through the "cloud-api" Edge Function using
-- the service-role key — RLS is enabled with NO policies on every table, so
-- the anon/authenticated keys (the ones that end up in client-side JS) have
-- zero direct access. That's the enforcement mechanism; there is nothing
-- else to configure.
--
-- Passwords: bcrypt going forward (password_hash). legacy_sha256_hash exists
-- only to let existing accounts log in once without being forced to reset —
-- see handleLogin in the Edge Function for the lazy-upgrade path. Every
-- password that was ever committed to the (public) GitHub repo should be
-- treated as already exposed regardless of this migration.

create extension if not exists pgcrypto;

-- Was: db/cloud_save/users.json
create table users (
  username text primary key,
  password_hash text,
  legacy_sha256_hash text,
  created_at timestamptz not null default now()
);

-- Was: db/cloud_save/progress/<username>.json
-- Whole progress blob kept as one JSONB column (answers, mockHistory,
-- profile, dailyGoal, completionLog, etc.) — same shape the client already
-- sends/expects, so the frontend payload format doesn't need to change.
create table progress (
  username text primary key references users(username) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

-- Was: db/user_titles.json (hand-edited, cosmetic leaderboard badges)
create table user_titles (
  id text primary key,
  text text not null,
  emoji text not null default '⭐',
  color text not null default '#1f5f56',
  reason text not null default '',
  users text[] not null default '{}'
);

-- Was: db/jumpscare_config.json — single-row table (id is always true).
create table jumpscare_config (
  id boolean primary key default true check (id),
  enabled boolean not null default true,
  users text[] not null default '{}'
);
insert into jumpscare_config (id, enabled, users) values (true, true, '{}');

-- Was: db/cloud_save/blueprints.json
create table blueprints (
  code text primary key,
  name text not null,
  view jsonb,
  author text not null references users(username),
  created_at timestamptz not null default now(),
  data jsonb not null,
  likes integer not null default 0,
  views integer not null default 0
);

-- Was: db/staging/proposed_questions.json
create table proposed_questions (
  id bigint generated always as identity primary key,
  question_id text not null,
  record jsonb not null,
  proposed_by text not null references users(username),
  proposed_at timestamptz not null default now()
);

-- Was: db/staging/reported_questions.json (+ resolved_reports.json)
create table reported_questions (
  id bigint generated always as identity primary key,
  qid text not null,
  short_id text not null,
  reason text not null,
  note text not null default '',
  reported_by text not null references users(username),
  reported_at timestamptz not null default now(),
  resolved boolean not null default false
);

-- Was: db/staging/testimonials.json (unreviewed submissions)
create table testimonial_submissions (
  id bigint generated always as identity primary key,
  rating integer not null check (rating between 1 and 5),
  quote text not null,
  author text not null,
  submitted_by text not null references users(username),
  submitted_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected'))
);

-- Was: db/testimonials.json (approved, publicly listed)
create table testimonials (
  id bigint generated always as identity primary key,
  rating integer not null,
  quote text not null,
  author text not null,
  approved_at timestamptz not null default now()
);

-- Was: db/staging/site_feedback.json (+ resolved_site_feedback.json)
create table site_feedback (
  id bigint generated always as identity primary key,
  type text not null check (type in ('bug', 'feature', 'other', 'account_recovery')),
  message text not null,
  contact text not null default '',
  username text not null default '',
  page text not null default '',
  submitted_at timestamptz not null default now(),
  resolved boolean not null default false
);

-- Was: db/ratings/aggregate.json
create table ratings (
  question_id text primary key,
  votes jsonb not null default '{}',
  official_rating integer check (official_rating between 0 and 10),
  status text not null default 'unrated' check (status in ('unrated', 'pending', 'approved'))
);

-- Was: db/competition/time_records.json
create table time_records (
  id uuid primary key default gen_random_uuid(),
  username text not null references users(username),
  name text not null,
  description text not null default '',
  seconds integer not null check (seconds > 0 and seconds <= 100 * 3600),
  created_at timestamptz not null default now()
);

-- Lock every table down: RLS on, zero policies. The anon/public key (the one
-- that ends up visible in the frontend) can now touch none of this directly;
-- only the Edge Function's service-role key can, same as how only the old
-- Apps Script held the GitHub token.
alter table users enable row level security;
alter table progress enable row level security;
alter table user_titles enable row level security;
alter table jumpscare_config enable row level security;
alter table blueprints enable row level security;
alter table proposed_questions enable row level security;
alter table reported_questions enable row level security;
alter table testimonial_submissions enable row level security;
alter table testimonials enable row level security;
alter table site_feedback enable row level security;
alter table ratings enable row level security;
alter table time_records enable row level security;
