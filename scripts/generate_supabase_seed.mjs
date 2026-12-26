#!/usr/bin/env node
// Turns the live cloud-save data into one SQL file (supabase/seed_data.sql)
// that loads it into the new Supabase tables.
//
//   git fetch origin main cloud-data
//   node scripts/generate_supabase_seed.mjs
//   supabase db query --remote --yes --file supabase/seed_data.sql
//
// Reads straight from `origin/main` and `origin/cloud-data` via `git show`
// / `git ls-tree` — NOT from the local working copy. Code.gs wrote most
// files to `main`, but every progress save (and its leaderboard summary,
// which we no longer need — the API derives that live) went to a separate
// `cloud-data` branch to keep main's commit log clean (see progressBranch_
// in scripts/apps-script/Code.gs). A local checkout can easily be behind
// one or both of those, silently dropping real signups/progress if this
// script just read the filesystem — run `git fetch` first, always.
//
// Why generate SQL instead of calling the Supabase API directly (as an
// earlier version of this script did): running it through `supabase db
// query --remote` uses the CLI's own linked access token, which means this
// never needs the service_role key at all — one less secret anyone has to
// handle. supabase/seed_data.sql is gitignored (it contains real password
// hashes and user data) and gets deleted/regenerated each run; never commit
// it.
//
// Re-running: safe (overwrites in place, no duplicates) for users,
// progress, user_titles, jumpscare_config, blueprints, ratings, and
// time_records — each has a real-world key to upsert on. NOT safe for
// proposed_questions, reported_questions, testimonial_submissions, and
// site_feedback — those have no natural key in the source JSON, so running
// this twice after those have landed would duplicate them (truncate those
// four tables first if you need to re-run after that point).
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(ROOT, 'supabase/seed_data.sql');

const MAIN = 'origin/main';
const PROGRESS_BRANCH = 'origin/cloud-data';

function gitShow(ref, relPath, fallback) {
  try {
    const text = execFileSync('git', ['show', `${ref}:${relPath}`], { cwd: ROOT, encoding: 'utf8' });
    return JSON.parse(text);
  } catch (e) {
    return fallback;
  }
}
function gitLsTree(ref, relDir) {
  try {
    const out = execFileSync('git', ['ls-tree', '-r', '--name-only', ref, '--', relDir], { cwd: ROOT, encoding: 'utf8' });
    return out.split('\n').filter(Boolean);
  } catch (e) {
    return [];
  }
}

// ---------- SQL literal helpers ----------
function str(v) {
  if (v === null || v === undefined) return 'null';
  return `'${String(v).replace(/'/g, "''")}'`;
}
function num(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return 'null';
  return String(Number(v));
}
function bool(v) { return v ? 'true' : 'false'; }
function json(v) { return `'${JSON.stringify(v ?? {}).replace(/'/g, "''")}'::jsonb`; }
function textArray(arr) {
  if (!Array.isArray(arr) || !arr.length) return "'{}'::text[]";
  return `ARRAY[${arr.map((s) => str(s)).join(',')}]::text[]`;
}
// checkCredentials_ in the old Code.gs returned the ORIGINAL-case username
// (as typed at signup), not the lowercased lookup key — so every field that
// references users(username) (our primary key, always lowercase) needs
// lowercasing here: author, proposed_by, reported_by, submitted_by.
function lc(v) { return v === null || v === undefined ? v : String(v).toLowerCase(); }

const lines = [];
function insert(sql) { lines.push(sql.trim() + ';'); }

// --- users (main) ---
const users = gitShow(MAIN, 'db/cloud_save/users.json', {});
for (const u of Object.values(users)) {
  insert(`insert into users (username, legacy_sha256_hash, created_at)
    values (${str(u.username.toLowerCase())}, ${str(u.passwordHash)}, ${str(u.createdAt || new Date().toISOString())})
    on conflict (username) do update set legacy_sha256_hash = excluded.legacy_sha256_hash`);
}

// --- progress: cloud-data branch is authoritative; main's copies are only
// a fallback for saves that predate that branch's existence (see
// handleLoad_'s fallback in Code.gs) — only used for a user missing from
// cloud-data entirely.
const progressFromBranch = new Map();
for (const file of gitLsTree(PROGRESS_BRANCH, 'db/cloud_save/progress/')) {
  const username = path.basename(file, '.json').toLowerCase();
  const data = gitShow(PROGRESS_BRANCH, file, null);
  if (data) progressFromBranch.set(username, data);
}
for (const file of gitLsTree(MAIN, 'db/cloud_save/progress/')) {
  const username = path.basename(file, '.json').toLowerCase();
  if (progressFromBranch.has(username)) continue; // cloud-data wins
  const data = gitShow(MAIN, file, null);
  if (data) progressFromBranch.set(username, data);
}
for (const [username, data] of progressFromBranch) {
  insert(`insert into progress (username, data)
    values (${str(username)}, ${json(data)})
    on conflict (username) do update set data = excluded.data, updated_at = now()`);
}

// --- user_titles (main) ---
const titles = gitShow(MAIN, 'db/user_titles.json', {});
for (const [id, t] of Object.entries(titles)) {
  insert(`insert into user_titles (id, text, emoji, color, reason, users)
    values (${str(id)}, ${str(t.text || id)}, ${str(t.emoji || '⭐')}, ${str(t.color || '#1f5f56')}, ${str(t.reason || '')}, ${textArray((t.users || []).map((u) => String(u).toLowerCase()))})
    on conflict (id) do update set text = excluded.text, emoji = excluded.emoji, color = excluded.color, reason = excluded.reason, users = excluded.users`);
}

// --- jumpscare_config (singleton, main) ---
const jumpscare = gitShow(MAIN, 'db/jumpscare_config.json', { enabled: true, users: [] });
insert(`insert into jumpscare_config (id, enabled, users)
  values (true, ${bool(jumpscare.enabled !== false)}, ${textArray((jumpscare.users || []).map((u) => String(u).toLowerCase()))})
  on conflict (id) do update set enabled = excluded.enabled, users = excluded.users`);

// --- blueprints (main) ---
const blueprints = gitShow(MAIN, 'db/cloud_save/blueprints.json', []);
for (const b of blueprints) {
  insert(`insert into blueprints (code, name, view, author, created_at, data, likes, views)
    values (${str(b.code)}, ${str(b.name)}, ${json(b.view)}, ${str(lc(b.author))}, ${str(b.createdAt || new Date().toISOString())}, ${json(b.data)}, ${num(b.likes || 0)}, ${num(b.views || 0)})
    on conflict (code) do update set likes = excluded.likes, views = excluded.views`);
}

// --- proposed_questions (main) ---
const proposed = gitShow(MAIN, 'db/staging/proposed_questions.json', []);
for (const r of proposed) {
  insert(`insert into proposed_questions (question_id, record, proposed_by, proposed_at)
    values (${str(r.id)}, ${json(r)}, ${str(lc(r.proposed_by))}, ${str(r.proposed_at || new Date().toISOString())})`);
}

// --- reported_questions (open + resolved, main) ---
const openReports = gitShow(MAIN, 'db/staging/reported_questions.json', []);
const resolvedReports = gitShow(MAIN, 'db/staging/resolved_reports.json', []);
function reportInsert(r, resolved) {
  insert(`insert into reported_questions (qid, short_id, reason, note, reported_by, reported_at, resolved)
    values (${str(r.qid)}, ${str(r.shortId || r.qid)}, ${str(r.reason)}, ${str(r.note || '')}, ${str(lc(r.reported_by))}, ${str(r.reported_at || new Date().toISOString())}, ${bool(resolved)})`);
}
openReports.forEach((r) => reportInsert(r, false));
resolvedReports.forEach((r) => reportInsert(r, true));

// --- testimonials (staged + approved, main) ---
const stagedTestimonials = gitShow(MAIN, 'db/staging/testimonials.json', []);
for (const t of stagedTestimonials) {
  insert(`insert into testimonial_submissions (rating, quote, author, submitted_by, submitted_at, status)
    values (${num(t.rating)}, ${str(t.quote)}, ${str(t.author)}, ${str(lc(t.submitted_by))}, ${str(t.submitted_at || new Date().toISOString())}, 'pending')`);
}
const approvedTestimonials = gitShow(MAIN, 'db/testimonials.json', []);
for (const t of approvedTestimonials) {
  insert(`insert into testimonials (rating, quote, author) values (${num(t.rating)}, ${str(t.quote)}, ${str(t.author)})`);
}

// --- site_feedback (open + resolved, main) ---
const openFeedback = gitShow(MAIN, 'db/staging/site_feedback.json', []);
const resolvedFeedback = gitShow(MAIN, 'db/staging/resolved_site_feedback.json', []);
function feedbackInsert(f, resolved) {
  insert(`insert into site_feedback (type, message, contact, username, page, submitted_at, resolved)
    values (${str(f.type || 'other')}, ${str(f.message)}, ${str(f.contact || '')}, ${str(f.username || '')}, ${str(f.page || '')}, ${str(f.submitted_at || new Date().toISOString())}, ${bool(resolved)})`);
}
openFeedback.forEach((f) => feedbackInsert(f, false));
resolvedFeedback.forEach((f) => feedbackInsert(f, true));

// --- ratings (main) ---
const ratings = gitShow(MAIN, 'db/ratings/aggregate.json', {});
for (const [questionId, r] of Object.entries(ratings)) {
  insert(`insert into ratings (question_id, votes, official_rating, status)
    values (${str(questionId)}, ${json(r.votes || {})}, ${r.officialRating === null || r.officialRating === undefined ? 'null' : num(r.officialRating)}, ${str(r.status || 'unrated')})
    on conflict (question_id) do update set votes = excluded.votes, official_rating = excluded.official_rating, status = excluded.status`);
}

// --- time_records / competition (main) ---
const competition = gitShow(MAIN, 'db/competition/time_records.json', {});
for (const [username, records] of Object.entries(competition)) {
  for (const r of records) {
    const idExpr = r.id ? str(r.id) : 'gen_random_uuid()';
    insert(`insert into time_records (id, username, name, description, seconds, created_at)
      values (${idExpr}, ${str(username.toLowerCase())}, ${str(r.name)}, ${str(r.description || '')}, ${num(r.seconds)}, ${str(r.createdAt || new Date().toISOString())})
      on conflict (id) do nothing`);
  }
}

fs.writeFileSync(OUT, lines.join('\n') + '\n');
console.log(`Wrote ${lines.length} statements to ${path.relative(ROOT, OUT)} (sourced from ${MAIN} and ${PROGRESS_BRANCH})`);
console.log('Next: supabase db query --remote --yes --file supabase/seed_data.sql');
