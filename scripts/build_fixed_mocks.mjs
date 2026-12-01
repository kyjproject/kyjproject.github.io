#!/usr/bin/env node
// Build fixed, mutually exclusive English mock exams from one question batch.
//
//   node scripts/build_fixed_mocks.mjs db/batches/2026-11 [--force]
//
// Questions are picked by the website's own mock engine: its functions are read
// straight out of site/index.template.html (pickWeighted per skill, with the
// Module 1 / harder / easier difficulty weights). Writes <batch>/mocks.json and
// stamps each used question with {form, slot, order}; then run
// `./scripts/kyj-sat rebuild`. An existing mocks.json is kept unless --force,
// because replacing it changes exams people may already have taken.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const folder = path.resolve(process.argv[2] || '');
const out = path.join(folder, 'mocks.json');
if (!process.argv[2] || !fs.existsSync(path.join(folder, 'batch.json'))) { console.error('usage: build_fixed_mocks.mjs db/batches/<id> [--force]'); process.exit(1); }
if (fs.existsSync(out) && !process.argv.includes('--force')) { console.error(`${out} exists; pass --force to replace it`); process.exit(1); }

const template = fs.readFileSync(path.join(ROOT, 'site', 'index.template.html'), 'utf8');
function grab(start) { // a top-level (2-space indented) declaration of the site script
  const from = template.indexOf('\n  ' + start);
  if (from < 0) throw new Error('engine piece not found: ' + start);
  const firstLine = template.slice(from + 1, template.indexOf('\n', from + 1));
  if (firstLine.trimEnd().endsWith(';')) return firstLine;
  const end = template.slice(from + 1).match(/\n  (\}|\];|\};)\n/);
  return template.slice(from + 1, from + 1 + end.index + end[0].length);
}
const engine = ['const MOCK_BLUEPRINT = [', 'const SKILL_BUCKET = {', 'const MOCK_BUCKET_STATS = {', 'const MOCK_WEIGHTS_M1', 'const MOCK_WEIGHTS_HARDER', 'const MOCK_WEIGHTS_EASIER', 'const WEIGHT_PRESETS', 'function normalizeWeights(', 'function shuffleInPlace(', 'function pickWeighted('].map(grab).join('\n');
const { MOCK_BLUEPRINT, MOCK_BUCKET_STATS, SKILL_BUCKET, WEIGHT_PRESETS, pickWeighted } =
  new Function(engine + '\nreturn { MOCK_BLUEPRINT, MOCK_BUCKET_STATS, SKILL_BUCKET, WEIGHT_PRESETS, pickWeighted };')();

const dir = path.join(folder, 'questions');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort();
const questions = files.flatMap(f => JSON.parse(fs.readFileSync(path.join(dir, f))))
  .filter(q => q.test === 'Reading and Writing');
const have = {};
questions.forEach(q => { have[q.skill] = (have[q.skill] || 0) + 1; });

const SLOTS = ['m1', 'm2easier', 'm2harder'];
const LEN = 27;

// Per-module skill counts. Start from the engine's blueprint and move only as
// far as the batch forces: every section stays inside MOCK_BUCKET_STATS's
// real-test range and no skill is asked for more questions than exist.
function skillCounts(modules) {
  const rows = MOCK_BLUEPRINT.map(r => r.skill);
  const base = Object.fromEntries(MOCK_BLUEPRINT.map(r => [r.skill, r.m1]));
  for (const s of rows) if (SKILL_BUCKET[s] === 'Grammar') base[s] = 3; // real modules carry 6-7
  const plan = Array.from({ length: modules }, () => ({ ...base }));
  const used = s => plan.reduce((n, m) => n + m[s], 0);
  const bucket = (m, b) => rows.reduce((n, s) => n + (SKILL_BUCKET[s] === b ? m[s] : 0), 0);
  const total = m => rows.reduce((n, s) => n + m[s], 0);
  // 1) take scarce skills down to what exists, spreading cuts across modules
  for (const s of rows) {
    while (used(s) > (have[s] || 0)) {
      const m = plan.filter(m => m[s] > 0).sort((a, b) => b[s] - a[s] || total(b) - total(a))[0];
      m[s]--;
    }
  }
  // 2) fill short modules from skills with questions to spare, keeping ranges
  for (const m of [...plan].sort((a, b) => total(a) - total(b))) {
    while (total(m) < LEN) {
      const options = rows.filter(s => used(s) < have[s] && bucket(m, SKILL_BUCKET[s]) < MOCK_BUCKET_STATS[SKILL_BUCKET[s]].max)
        .sort((a, b) => (m[a] - base[a]) - (m[b] - base[b]) || (have[b] - used(b)) - (have[a] - used(a)));
      if (!options.length) return null;
      m[options[0]]++;
    }
    while (total(m) > LEN) { const s = rows.filter(s => m[s] > base[s])[0]; if (!s) return null; m[s]--; }
  }
  const inRange = plan.every(m => total(m) === LEN && Object.entries(MOCK_BUCKET_STATS).every(([b, r]) => bucket(m, b) >= r.min && bucket(m, b) <= r.max));
  return inRange ? plan : null;
}

let seed = 20261201;
Math.random = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

let forms = Math.floor(questions.length / (LEN * SLOTS.length)), plan = null;
while (forms > 0 && !(plan = skillCounts(forms * SLOTS.length))) forms--;
if (!plan) { console.error('not enough questions for one full mock'); process.exit(1); }

const RANK = { Easy: 0, Medium: 1, Hard: 2 };
const level = qs => qs.reduce((n, q) => n + RANK[q.difficulty_label], 0) / qs.length;
// The engine picks skill by skill. Try many pick orders and keep the split
// whose modules are most alike from form to form and ordered easier < M1 < harder.
function attempt() {
  const order = plan.map((_, i) => i).sort(() => Math.random() - 0.5);
  const slotOf = i => SLOTS[i % SLOTS.length];
  const skills = plan.map((m, i) => ({}));
  const assigned = plan.map((_, i) => i).sort(() => Math.random() - 0.5); // which skill-count row each module gets
  const counts = new Array(plan.length); order.forEach((module, k) => { counts[module] = plan[assigned[k]]; });
  const used = new Set();
  for (const row of MOCK_BLUEPRINT) {
    for (const i of [...order].sort(() => Math.random() - 0.5)) {
      const n = counts[i][row.skill];
      if (!n) continue;
      const pool = questions.filter(q => q.category === row.category && q.skill === row.skill && !used.has(q.id));
      const picked = pickWeighted(pool, n, WEIGHT_PRESETS[{ m1: 'balanced', m2easier: 'easier', m2harder: 'harder' }[slotOf(i)]]);
      if (picked.length < n) return null;
      picked.forEach(q => used.add(q.id));
      skills[i][row.skill] = picked;
    }
  }
  const modules = skills.map(s => MOCK_BLUEPRINT.flatMap(r => s[r.skill] || []));
  let score = 0;
  SLOTS.forEach((slot, s) => {
    const levels = Array.from({ length: forms }, (_, f) => level(modules[f * 3 + s]));
    const mean = levels.reduce((a, b) => a + b, 0) / forms;
    score += levels.reduce((n, l) => n + (l - mean) ** 2, 0) * 20;
  });
  for (let f = 0; f < forms; f++) {
    const [m1, easy, hard] = [0, 1, 2].map(s => level(modules[f * 3 + s]));
    score -= Math.min(m1 - easy, 0.6) + Math.min(hard - m1, 0.6); // reward separation
  }
  return { score, modules };
}
let best = null;
for (let t = 0; t < 4000; t++) { const a = attempt(); if (a && (!best || a.score < best.score)) best = a; }
if (!best) { console.error('no exclusive split found'); process.exit(1); }

const mocks = Array.from({ length: forms }, (_, f) => ({
  form: f + 1,
  modules: Object.fromEntries(SLOTS.map((slot, s) => [slot, best.modules[f * 3 + s].map(q => q.id)])),
}));
fs.writeFileSync(out, JSON.stringify({ built: '2026-12-01', mocks }, null, 2) + '\n');

const where = new Map();
mocks.forEach(m => SLOTS.forEach(slot => m.modules[slot].forEach((id, order) => where.set(id, { form: m.form, slot, order }))));
for (const f of files) {
  const p = path.join(dir, f);
  const records = JSON.parse(fs.readFileSync(p));
  records.forEach(r => { if (where.has(r.id)) r.mock = where.get(r.id); else delete r.mock; });
  fs.writeFileSync(p, JSON.stringify(records, null, 2));
}
const byId = new Map(questions.map(q => [q.id, q]));
for (const m of mocks) for (const slot of SLOTS) {
  const qs = m.modules[slot].map(id => byId.get(id));
  const d = ['Easy', 'Medium', 'Hard'].map(x => qs.filter(q => q.difficulty_label === x).length);
  const b = Object.keys(MOCK_BUCKET_STATS).map(k => `${k} ${qs.filter(q => SKILL_BUCKET[q.skill] === k).length}`).join(', ');
  console.log(`Mock ${m.form} ${slot.padEnd(8)} ${qs.length}q  E/M/H ${d.join('/')}  ${b}`);
}
console.log(`${forms} mocks, ${where.size} questions used, ${new Set(where.keys()).size} unique, ${questions.length - where.size} left over`);
