// KYJ-SAT cloud save API — replaces scripts/apps-script/Code.gs.
//
// Same action-routed shape as the old doPost(e): the client POSTs
// {action, ...}, this dispatches to one handler, every handler returns
// {ok: true, ...} or {ok: false, error}. That means site/index.template.html
// barely has to change — mostly just CLOUD_SAVE_URL pointing here instead
// of the Apps Script /exec URL.
//
// What's different, and why:
//  - No GitHub Contents API, no git commits, no optimistic-concurrency
//    "GET sha, PUT, retry on conflict" dance. A real database makes most of
//    those read-modify-write races a single atomic SQL statement instead.
//  - Passwords are bcrypt (password_hash) instead of unsalted SHA-256.
//    legacy_sha256_hash lets an existing account log in once without being
//    forced to reset — see checkCredentials() below — but every password
//    that was ever committed to the (public) GitHub repo should still be
//    treated as already exposed; this isn't an undo button for that.
//  - The leaderboard reads straight off the `progress` table instead of a
//    hand-maintained per-user summary file — one query, no separate file to
//    keep in sync.
//
// Deploy: `supabase functions deploy cloud-api`
// Secrets this needs (`supabase secrets set NAME=value`):
//   ADMIN_SECRET   — same purpose as Code.gs's: gates admin_reset_password/
//                    admin_list_users. Pick any long random string.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically by
// Supabase into every Edge Function — nothing to set for those.

import { createClient } from 'npm:@supabase/supabase-js@2';
import bcrypt from 'npm:bcryptjs@2.4.3';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, authorization, apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

// ---------- auth ----------

function isValidUsername(u: unknown): u is string {
  return typeof u === 'string' && /^[a-zA-Z0-9_-]{3,32}$/.test(u);
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

type AuthResult = { ok: true; username: string } | { ok: false; error: string };

// Checks username/password against `users`. If the account still has only a
// legacy_sha256_hash (pre-migration), verifies against that once and then
// upgrades it to a bcrypt password_hash in place — a lazy, one-time, no-
// action-needed migration for existing accounts.
async function checkCredentials(username: unknown, password: unknown): Promise<AuthResult> {
  if (!isValidUsername(username)) return { ok: false, error: 'Invalid username' };
  if (!password) return { ok: false, error: 'Invalid password' };

  const { data: rec } = await supabase
    .from('users')
    .select('username, password_hash, legacy_sha256_hash')
    .eq('username', username.toLowerCase())
    .maybeSingle();
  if (!rec) return { ok: false, error: 'Wrong username or password' };

  if (rec.password_hash) {
    const match = await bcrypt.compare(String(password), rec.password_hash);
    if (!match) return { ok: false, error: 'Wrong username or password' };
    return { ok: true, username: rec.username };
  }

  if (rec.legacy_sha256_hash) {
    const hex = await sha256Hex(String(password));
    if (hex !== rec.legacy_sha256_hash) return { ok: false, error: 'Wrong username or password' };
    const upgraded = await bcrypt.hash(String(password), 10);
    await supabase
      .from('users')
      .update({ password_hash: upgraded, legacy_sha256_hash: null })
      .eq('username', rec.username);
    return { ok: true, username: rec.username };
  }

  return { ok: false, error: 'Wrong username or password' };
}

function requireAdmin(body: any): { ok: true } | { ok: false; error: string } {
  const adminSecret = Deno.env.get('ADMIN_SECRET');
  if (!adminSecret) return { ok: false, error: 'ADMIN_SECRET is not configured' };
  if (!body || body.adminSecret !== adminSecret) return { ok: false, error: 'Not authorized' };
  return { ok: true };
}

// ---------- handlers ----------

async function handleSignup(body: any) {
  const username = body?.username;
  const password = body?.password;
  if (!isValidUsername(username)) {
    return { ok: false, error: 'Username must be 3-32 characters: letters, numbers, - or _' };
  }
  if (!password || String(password).length < 4) {
    return { ok: false, error: 'Password must be at least 4 characters' };
  }
  const key = username.toLowerCase();
  const passwordHash = await bcrypt.hash(String(password), 10);
  const { error } = await supabase
    .from('users')
    .insert({ username: key, password_hash: passwordHash });
  if (error) {
    if (error.code === '23505') return { ok: false, error: 'That username is taken' };
    throw error;
  }
  return { ok: true, username: key };
}

// Returns the user's progress data alongside the credential check — the
// client used to always follow a successful login with a separate `load`
// call (see site/index.template.html), meaning every login paid for two
// sequential round trips and two full bcrypt verifications. Piggybacking
// the progress fetch onto this same call/invocation removes one of each.
async function handleLogin(body: any) {
  const check = await checkCredentials(body?.username, body?.password);
  if (!check.ok) return check;
  const { data: rec } = await supabase
    .from('progress')
    .select('data')
    .eq('username', check.username)
    .maybeSingle();
  return { ok: true, username: check.username, data: rec ? rec.data : null };
}

async function handleSave(body: any) {
  const check = await checkCredentials(body?.username, body?.password);
  if (!check.ok) return check;
  if (!body.data) return { ok: false, error: 'Missing data' };

  const { error } = await supabase
    .from('progress')
    .upsert({ username: check.username, data: body.data, updated_at: new Date().toISOString() });
  if (error) throw error;
  return { ok: true };
}

async function handleLoad(body: any) {
  const check = await checkCredentials(body?.username, body?.password);
  if (!check.ok) return check;

  const { data: rec } = await supabase
    .from('progress')
    .select('data')
    .eq('username', check.username)
    .maybeSingle();
  return { ok: true, data: rec ? rec.data : null };
}

// Badges come from user_titles, same shape as Code.gs's badgesForUser_.
async function loadUserTitles(): Promise<Record<string, any>> {
  const { data } = await supabase.from('user_titles').select('*');
  const titles: Record<string, any> = {};
  (data || []).forEach((t) => { titles[t.id] = t; });
  return titles;
}

function badgesForUser(titles: Record<string, any>, username: string) {
  const lower = username.toLowerCase();
  const badges: any[] = [];
  for (const id of Object.keys(titles)) {
    const t = titles[id];
    const users = (t.users || []).map((u: string) => u.toLowerCase());
    if (!users.includes(lower)) continue;
    badges.push({
      type: 'custom',
      text: t.text || id,
      emoji: t.emoji || '⭐',
      color: t.color || '#1f5f56',
      reason: t.reason || 'Custom title, set by the site owner',
    });
  }
  return badges;
}

// Public: no login required, same as Code.gs's handleLeaderboard_. Reads
// straight off `progress` (joined with `users`) instead of a separate
// per-user summary file.
async function handleLeaderboard(_body: any) {
  const [{ data: users }, { data: progressRows }, titles] = await Promise.all([
    supabase.from('users').select('username'),
    supabase.from('progress').select('username, data'),
    loadUserTitles(),
  ]);

  const progressByUser: Record<string, any> = {};
  (progressRows || []).forEach((r) => { progressByUser[r.username] = r.data; });

  const entries: any[] = [];
  for (const u of users || []) {
    const data = progressByUser[u.username] || {};
    const profile = data.profile || {};
    if (profile.leaderboardOptOut) continue;

    const progressMap = data.progress || {};
    const totalDone = Object.values(progressMap).filter((v) => v === 'done').length;
    entries.push({
      username: u.username,
      name: profile.name || u.username,
      badges: badgesForUser(titles, u.username),
      completionLog: data.completionLog || {},
      dailyGoal: data.dailyGoal || 10,
      mockCount: (data.mockHistory || []).length,
      totalDone,
    });
  }
  return { ok: true, entries };
}

async function handleGetJumpscareStatus(body: any) {
  const check = await checkCredentials(body?.username, body?.password);
  if (!check.ok) return check;

  const { data: conf } = await supabase
    .from('jumpscare_config')
    .select('enabled, users')
    .eq('id', true)
    .maybeSingle();
  const users = (conf?.users || []).map((u: string) => u.toLowerCase());
  const enabled = conf?.enabled !== false && users.includes(check.username.toLowerCase());
  return { ok: true, enabled };
}

async function handleAdminResetPassword(body: any) {
  const admin = requireAdmin(body);
  if (!admin.ok) return admin;

  const username = body.username;
  const newPassword = body.newPassword;
  if (!isValidUsername(username)) return { ok: false, error: 'Invalid username' };
  if (!newPassword || String(newPassword).length < 4) {
    return { ok: false, error: 'New password must be at least 4 characters' };
  }
  const key = username.toLowerCase();
  const passwordHash = await bcrypt.hash(String(newPassword), 10);
  const { data, error } = await supabase
    .from('users')
    .update({ password_hash: passwordHash, legacy_sha256_hash: null })
    .eq('username', key)
    .select('username')
    .maybeSingle();
  if (error) throw error;
  if (!data) return { ok: false, error: 'No such user' };
  return { ok: true, username: data.username };
}

async function handleAdminListUsers(body: any) {
  const admin = requireAdmin(body);
  if (!admin.ok) return admin;

  const { data, error } = await supabase
    .from('users')
    .select('username, created_at')
    .order('username', { ascending: true });
  if (error) throw error;
  const users = (data || []).map((u) => ({ username: u.username, createdAt: u.created_at }));
  return { ok: true, users };
}

// Image uploads (a proposed question can include one) go to Supabase
// Storage instead of a git-committed binary file. Bucket must exist first
// (see README note in the migration guide) — "proposed-images", public read.
async function uploadProposedImage(relPath: string, base64Content: string) {
  const bytes = Uint8Array.from(atob(base64Content), (c) => c.charCodeAt(0));
  const { error } = await supabase.storage
    .from('proposed-images')
    .upload(relPath, bytes, { upsert: true });
  if (error) throw error;
}

async function handlePropose(body: any) {
  const check = await checkCredentials(body?.username, body?.password);
  if (!check.ok) return check;

  const record = body?.record;
  if (!record || typeof record !== 'object' || !record.id || !record.category) {
    return { ok: false, error: 'Missing or malformed record' };
  }
  record.proposed_by = check.username;
  record.proposed_at = new Date().toISOString();

  const { error } = await supabase.from('proposed_questions').insert({
    question_id: String(record.id),
    record,
    proposed_by: check.username,
  });
  if (error) throw error;

  if (body.image_base64 && body.image_rel_path) {
    await uploadProposedImage(body.image_rel_path, body.image_base64);
  }

  const { count } = await supabase
    .from('proposed_questions')
    .select('id', { count: 'exact', head: true });
  return { ok: true, count };
}

async function handleReportQuestion(body: any) {
  const check = await checkCredentials(body?.username, body?.password);
  if (!check.ok) return check;

  const reports = body?.reports;
  if (!Array.isArray(reports) || !reports.length) return { ok: false, error: 'Missing or empty reports' };
  const rows = reports
    .filter((r: any) => r && typeof r === 'object' && r.qid && r.reason)
    .map((r: any) => ({
      qid: String(r.qid),
      short_id: r.shortId ? String(r.shortId) : String(r.qid),
      reason: String(r.reason).slice(0, 100),
      note: r.note ? String(r.note).slice(0, 500) : '',
      reported_by: check.username,
    }));
  if (!rows.length) return { ok: false, error: 'No valid reports in batch' };

  const { error } = await supabase.from('reported_questions').insert(rows);
  if (error) throw error;

  const { count } = await supabase
    .from('reported_questions')
    .select('id', { count: 'exact', head: true });
  return { ok: true, count };
}

async function handleSubmitTestimonial(body: any) {
  const check = await checkCredentials(body?.username, body?.password);
  if (!check.ok) return check;

  const r = body?.record;
  if (!r || typeof r !== 'object' || !r.quote) return { ok: false, error: 'Missing testimonial text' };
  let rating = Number(r.rating);
  if (!(rating >= 1 && rating <= 5)) rating = 5;

  const { error } = await supabase.from('testimonial_submissions').insert({
    rating,
    quote: String(r.quote).slice(0, 500),
    author: r.author ? String(r.author).slice(0, 40) : check.username,
    submitted_by: check.username,
  });
  if (error) throw error;

  const { count } = await supabase
    .from('testimonial_submissions')
    .select('id', { count: 'exact', head: true });
  return { ok: true, count };
}

// Public: whatever's been approved into `testimonials` — the Home tab reads
// this with no login, same as Code.gs's handleListTestimonials_.
async function handleListTestimonials(_body: any) {
  const { data, error } = await supabase
    .from('testimonials')
    .select('rating, quote, author')
    .order('approved_at', { ascending: false });
  if (error) throw error;
  return { ok: true, testimonials: data };
}

async function handleSiteFeedback(body: any) {
  const r = body?.record;
  if (!r || typeof r !== 'object' || !r.message) return { ok: false, error: 'Missing feedback message' };
  const type = ['bug', 'feature', 'other', 'account_recovery'].includes(r.type) ? r.type : 'other';

  const { error } = await supabase.from('site_feedback').insert({
    type,
    message: String(r.message).slice(0, 1000),
    contact: r.contact ? String(r.contact).slice(0, 80) : '',
    username: r.username ? String(r.username).slice(0, 32) : '',
    page: r.page ? String(r.page).slice(0, 40) : '',
  });
  if (error) throw error;

  const { count } = await supabase
    .from('site_feedback')
    .select('id', { count: 'exact', head: true });
  return { ok: true, count };
}

// ---------- blueprints ----------

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
function randomCode(): string {
  let out = '';
  for (let i = 0; i < 6; i++) out += CODE_CHARS.charAt(Math.floor(Math.random() * CODE_CHARS.length));
  return out;
}

// The client expects createdAt (camelCase); Postgres gives created_at.
function mapBlueprintRow(row: any) {
  const { created_at, ...rest } = row;
  return { ...rest, createdAt: created_at };
}

async function handleSaveBlueprint(body: any) {
  const check = await checkCredentials(body?.username, body?.password);
  if (!check.ok) return check;

  const blueprint = body?.blueprint;
  if (!blueprint || typeof blueprint !== 'object' || !blueprint.name || !blueprint.view) {
    return { ok: false, error: 'Missing or malformed blueprint' };
  }

  // A unique-constraint violation on `code` just means we rolled a
  // collision — retry with a fresh random code, no read-modify-write race
  // to worry about (each insert is atomic).
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomCode();
    const { error } = await supabase.from('blueprints').insert({
      code,
      name: String(blueprint.name).slice(0, 80),
      view: blueprint.view,
      author: check.username,
      data: blueprint,
    });
    if (!error) return { ok: true, code };
    if (error.code !== '23505') throw error;
  }
  return { ok: false, error: 'Could not generate a unique code, try again' };
}

async function handleLoadBlueprint(body: any) {
  const code = String(body?.code || '').trim().toUpperCase();
  if (!code) return { ok: false, error: 'Missing code' };
  // Supabase JS can't express "views = views + 1" directly in .update(), so
  // the increment is a small SQL function (see migration 0003) instead.
  const { data: entry, error } = await supabase
    .rpc('increment_blueprint_views', { p_code: code })
    .maybeSingle();
  if (error) throw error;
  if (!entry) return { ok: false, error: 'No blueprint found for code ' + code };
  return { ok: true, entry: mapBlueprintRow(entry) };
}

async function handleLikeBlueprint(body: any) {
  const code = String(body?.code || '').trim().toUpperCase();
  if (!code) return { ok: false, error: 'Missing code' };
  const { data: entry, error } = await supabase
    .rpc('increment_blueprint_likes', { p_code: code })
    .maybeSingle();
  if (error) throw error;
  if (!entry) return { ok: false, error: 'No blueprint found for code ' + code };
  return { ok: true, likes: entry.likes };
}

async function handleDeleteBlueprint(body: any) {
  const check = await checkCredentials(body?.username, body?.password);
  if (!check.ok) return check;

  const code = String(body?.code || '').trim().toUpperCase();
  if (!code) return { ok: false, error: 'Missing code' };

  const { data: entry } = await supabase.from('blueprints').select('author, name').eq('code', code).maybeSingle();
  if (!entry) return { ok: false, error: 'No blueprint found for code ' + code };
  if (String(entry.author).toLowerCase() !== check.username.toLowerCase()) {
    return { ok: false, error: `Only ${entry.author} can unshare this blueprint` };
  }
  const { error } = await supabase.from('blueprints').delete().eq('code', code);
  if (error) throw error;
  return { ok: true };
}

async function handleListBlueprints(_body: any) {
  const { data, error } = await supabase
    .from('blueprints')
    .select('code, name, view, author, created_at, likes, views')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return { ok: true, entries: (data || []).map(mapBlueprintRow) };
}

// ---------- ratings ----------

async function handleGetRatings(_body: any) {
  const { data, error } = await supabase.from('ratings').select('*');
  if (error) throw error;
  const ratings: Record<string, any> = {};
  (data || []).forEach((r) => {
    ratings[r.question_id] = { votes: r.votes, officialRating: r.official_rating, status: r.status };
  });
  return { ok: true, ratings };
}

async function handleSubmitDifficultyVotes(body: any) {
  const check = await checkCredentials(body?.username, body?.password);
  if (!check.ok) return check;

  const votes = body?.votes;
  if (!votes || typeof votes !== 'object' || Array.isArray(votes) || !Object.keys(votes).length) {
    return { ok: false, error: 'Missing or empty votes' };
  }
  for (const qid of Object.keys(votes)) {
    const rating = Number(votes[qid]);
    if (rating !== 0 && !(rating >= 1 && rating <= 10)) continue;
    const { error } = await supabase.rpc('merge_difficulty_vote', {
      p_question_id: qid,
      p_username: check.username,
      p_rating: rating,
    });
    if (error) throw error;
  }
  return { ok: true, count: Object.keys(votes).length };
}

async function handleAdminSetRating(body: any) {
  const admin = requireAdmin(body);
  if (!admin.ok) return admin;

  const questionId = body.questionId;
  const officialRating = Number(body.officialRating);
  if (!questionId || typeof questionId !== 'string') return { ok: false, error: 'Missing questionId' };
  if (!(officialRating >= 0 && officialRating <= 10)) return { ok: false, error: 'officialRating must be 0-10' };

  const { error } = await supabase.from('ratings').upsert({
    question_id: questionId,
    official_rating: officialRating,
    status: 'approved',
  }, { onConflict: 'question_id', ignoreDuplicates: false });
  if (error) throw error;
  return { ok: true, questionId, officialRating };
}

// ---------- competition ----------

const COMPETITION_USERS = ['hamin', 'kyjv9981'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

function requireCompetitionUser(username: string) {
  if (!COMPETITION_USERS.includes(username.toLowerCase())) {
    return { ok: false, error: 'The competition tab is limited to specific accounts' };
  }
  return null;
}

async function handleAddTimeRecord(body: any) {
  const check = await checkCredentials(body?.username, body?.password);
  if (!check.ok) return check;
  const deny = requireCompetitionUser(check.username);
  if (deny) return deny;

  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const description = typeof body?.description === 'string' ? body.description.trim() : '';
  const seconds = Math.floor(Number(body?.seconds));
  if (!name || name.length > 120) return { ok: false, error: 'Name must be 1-120 characters' };
  if (description.length > 500) return { ok: false, error: 'Description is too long' };
  if (!(seconds > 0 && seconds <= 100 * 3600)) return { ok: false, error: 'Duration must be between 1 second and 100 hours' };

  const { data, error } = await supabase
    .from('time_records')
    .insert({ username: check.username.toLowerCase(), name, description, seconds })
    .select()
    .single();
  if (error) throw error;
  return { ok: true, record: { id: data.id, name: data.name, description: data.description, seconds: data.seconds, createdAt: data.created_at } };
}

function pad2(n: number) { return n < 10 ? '0' + n : String(n); }

function totalsForPeriod(records: Record<string, any[]>, users: string[], inPeriod: (d: Date) => boolean) {
  const totals: Record<string, number> = {};
  users.forEach((u) => {
    const list = records[u] || [];
    totals[u] = list.reduce((sum, r) => (inPeriod(new Date(r.created_at)) ? sum + (Number(r.seconds) || 0) : sum), 0);
  });
  return totals;
}

function resultFromTotals(users: string[], totals: Record<string, number>) {
  const [a, b] = users;
  if (totals[a] === totals[b]) return { winner: null, tie: true, diffSeconds: 0 };
  const winner = totals[a] < totals[b] ? a : b;
  return { winner, tie: false, diffSeconds: Math.abs(totals[a] - totals[b]) };
}

async function handleGetCompetition(body: any) {
  const check = await checkCredentials(body?.username, body?.password);
  if (!check.ok) return check;
  const deny = requireCompetitionUser(check.username);
  if (deny) return deny;

  const lower = check.username.toLowerCase();
  const { data: allRecords, error } = await supabase
    .from('time_records')
    .select('*')
    .in('username', COMPETITION_USERS);
  if (error) throw error;

  const byUser: Record<string, any[]> = {};
  COMPETITION_USERS.forEach((u) => { byUser[u] = []; });
  (allRecords || []).forEach((r) => { (byUser[r.username] ||= []).push(r); });

  // Internal math below stays on created_at; only the client-facing
  // ownRecords list needs the camelCase createdAt the frontend expects.
  const ownRecords = (byUser[lower] || []).slice()
    .sort((x, y) => new Date(y.created_at).getTime() - new Date(x.created_at).getTime())
    .map((r) => ({ id: r.id, name: r.name, description: r.description, seconds: r.seconds, createdAt: r.created_at }));

  const now = new Date();
  const currentMonthKey = `${now.getUTCFullYear()}-${pad2(now.getUTCMonth() + 1)}`;
  const currentYear = now.getUTCFullYear();
  const currentYearCloses = Date.UTC(currentYear, 11, 31);

  const monthKeys = new Set<string>();
  const yearKeys = new Set<number>();
  COMPETITION_USERS.forEach((u) => {
    (byUser[u] || []).forEach((r) => {
      const d = new Date(r.created_at);
      monthKeys.add(`${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`);
      yearKeys.add(d.getUTCFullYear());
    });
  });

  const monthlyResults = [...monthKeys].filter((k) => k < currentMonthKey).sort().map((key) => {
    const [yStr, mStr] = key.split('-');
    const y = Number(yStr), m = Number(mStr);
    const totals = totalsForPeriod(byUser, COMPETITION_USERS, (d) => d.getUTCFullYear() === y && d.getUTCMonth() + 1 === m);
    const result = resultFromTotals(COMPETITION_USERS, totals) as any;
    result.period = key;
    result.label = `${MONTH_NAMES[m - 1]} ${y}`;
    return result;
  });

  const yearlyResults = [...yearKeys].filter((y) => Date.UTC(y, 11, 31) <= now.getTime()).sort().map((y) => {
    const totals = totalsForPeriod(byUser, COMPETITION_USERS, (d) =>
      d.getUTCFullYear() === y && Date.UTC(y, 0, 1) <= d.getTime() && d.getTime() < Date.UTC(y, 11, 31));
    const result = resultFromTotals(COMPETITION_USERS, totals) as any;
    result.period = String(y);
    result.label = String(y);
    return result;
  });

  return {
    ok: true,
    ownRecords,
    monthlyResults,
    yearlyResults,
    currentMonthLabel: `${MONTH_NAMES[now.getUTCMonth()]} ${currentYear}`,
    currentYearLabel: String(currentYear),
    currentYearClosed: currentYearCloses <= now.getTime(),
  };
}

// ---------- router ----------

const ACTIONS: Record<string, (body: any) => Promise<any>> = {
  signup: handleSignup,
  login: handleLogin,
  save: handleSave,
  load: handleLoad,
  leaderboard: handleLeaderboard,
  get_jumpscare_status: handleGetJumpscareStatus,
  admin_reset_password: handleAdminResetPassword,
  admin_list_users: handleAdminListUsers,
  propose_question: handlePropose,
  report_question: handleReportQuestion,
  submit_testimonial: handleSubmitTestimonial,
  list_testimonials: handleListTestimonials,
  submit_site_feedback: handleSiteFeedback,
  save_blueprint: handleSaveBlueprint,
  load_blueprint: handleLoadBlueprint,
  list_blueprints: handleListBlueprints,
  delete_blueprint: handleDeleteBlueprint,
  like_blueprint: handleLikeBlueprint,
  get_ratings: handleGetRatings,
  submit_difficulty_votes: handleSubmitDifficultyVotes,
  admin_set_rating: handleAdminSetRating,
  add_time_record: handleAddTimeRecord,
  get_competition: handleGetCompetition,
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405);

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  const action = body?.action || 'save';
  const handler = ACTIONS[action];
  if (!handler) return json({ ok: false, error: 'Unknown action: ' + action });

  try {
    const result = await handler(body);
    return json(result);
  } catch (err) {
    return json({ ok: false, error: String((err as any)?.message || err) });
  }
});
