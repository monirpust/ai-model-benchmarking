#!/usr/bin/env node
'use strict';
/*
 * Adapter: ASAP-SAS (Hewlett Foundation Short Answer Scoring, Kaggle) -> GenBench items.
 *
 * Reproduces the sampling of Jiang & Bosch (2024): per question, 100 random responses,
 * then extra random responses until every score level has at least 10. Scored examples for
 * the prompt are drawn ONLY from responses outside the test sample (prevents leakage).
 * Also writes the human-human agreement (Score1 vs Score2) per question as a ceiling.
 *
 * Usage:
 *   node scripts/import_asap.js --train path/train.tsv --questions path/questions.json \
 *     --out examples/asap-sas/data/items.jsonl [--seed 42] [--per-question 100] \
 *     [--min-per-level 10] [--examples-per-level 1] [--sets 1,2,3] [--ids sample_ids.json]
 *
 * questions.json: { "1": { "question": "...", "rubric": "...", "min": 0, "max": 3 }, ... }
 * --ids (optional): { "1": [id, id, ...], ... } to use an exact published sample instead.
 * This script is an adapter: it only translates one dataset's format. No core code depends on it.
 */
const fs = require('fs');
const path = require('path');
const { rng, shuffle } = require('../src/util/core');
const { cohenKappa } = require('../src/util/stats');

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def;
}

function parseTsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const header = lines.shift().split('\t').map((h) => h.trim());
  const col = (n) => {
    const i = header.findIndex((h) => h.toLowerCase() === n.toLowerCase());
    if (i < 0) throw new Error(`train file is missing column "${n}" (found: ${header.join(', ')})`);
    return i;
  };
  const iId = col('Id'); const iSet = col('EssaySet'); const iS1 = col('Score1'); const iS2 = col('Score2'); const iText = col('EssayText');
  return lines.map((l, n) => {
    const f = l.split('\t');
    if (f.length < header.length) throw new Error(`line ${n + 2}: expected ${header.length} tab-separated fields, got ${f.length}`);
    const text = f.slice(iText, f.length - (header.length - 1 - iText)).join('\t'); // tolerate tabs inside the answer
    return { id: f[iId].trim(), set: f[iSet].trim(), score1: Number(f[iS1]), score2: Number(f[iS2]), text: text.trim() };
  });
}

/** Jiang & Bosch sampling: n random, then top up each score level to minPerLevel (if available). */
function sampleQuestion(rows, { n, minPerLevel, seed }) {
  const rand = rng(seed);
  const order = shuffle(rows, rand);
  const chosen = new Set(order.slice(0, n).map((r) => r.id));
  const levels = [...new Set(rows.map((r) => r.score1))].sort((a, b) => a - b);
  for (const lv of levels) {
    const have = order.filter((r) => chosen.has(r.id) && r.score1 === lv).length;
    const extra = order.filter((r) => !chosen.has(r.id) && r.score1 === lv).slice(0, Math.max(0, minPerLevel - have));
    extra.forEach((r) => chosen.add(r.id));
  }
  return rows.filter((r) => chosen.has(r.id));
}

function scoredExamples(pool, perLevel, seed) {
  const rand = rng(`examples-${seed}`);
  const byLevel = new Map();
  for (const r of shuffle(pool, rand)) {
    if (!byLevel.has(r.score1)) byLevel.set(r.score1, []);
    if (byLevel.get(r.score1).length < perLevel) byLevel.get(r.score1).push(r);
  }
  return [...byLevel.entries()].sort((a, b) => a[0] - b[0])
    .flatMap(([lv, rs]) => rs.map((r) => `Example answer (score ${lv}): ${r.text}`)).join('\n\n');
}

function main() {
  const train = arg('train'); const qfile = arg('questions'); const out = arg('out');
  if (!train || !qfile || !out) {
    console.error('Usage: node scripts/import_asap.js --train train.tsv --questions questions.json --out items.jsonl [--seed 42]');
    process.exit(1);
  }
  const seed = Number(arg('seed', 42));
  const n = Number(arg('per-question', 100));
  const minPerLevel = Number(arg('min-per-level', 10));
  const perLevel = Number(arg('examples-per-level', 1));
  const questions = JSON.parse(fs.readFileSync(qfile, 'utf8'));
  const fixedIds = arg('ids') ? JSON.parse(fs.readFileSync(arg('ids'), 'utf8')) : null;
  const rows = parseTsv(fs.readFileSync(train, 'utf8'));
  const sets = (arg('sets') || Object.keys(questions).join(',')).split(',').map((s) => s.trim());

  const items = []; const ceiling = {};
  for (const set of sets) {
    const q = questions[set];
    if (!q) throw new Error(`questions.json has no entry for set ${set}`);
    if (!Number.isFinite(q.min) || !Number.isFinite(q.max)) throw new Error(`questions.json set ${set} needs numeric "min" and "max"`);
    const all = rows.filter((r) => r.set === set && Number.isFinite(r.score1));
    if (!all.length) { console.warn(`warning: no responses for set ${set}`); continue; }
    const sample = fixedIds?.[set]
      ? all.filter((r) => fixedIds[set].map(String).includes(r.id))
      : sampleQuestion(all, { n, minPerLevel, seed: `${seed}-${set}` });
    const sampleIds = new Set(sample.map((r) => r.id));
    const pool = all.filter((r) => !sampleIds.has(r.id)); // examples never come from test items
    const examples = scoredExamples(pool, perLevel, `${seed}-${set}`);
    const both = sample.filter((r) => Number.isFinite(r.score2));
    ceiling[set] = {
      humanHumanQwk: cohenKappa(both.map((r) => r.score1), both.map((r) => r.score2), { min: q.min, max: q.max, weights: 'quadratic' }),
      n: both.length, sampled: sample.length, available: all.length,
    };
    for (const r of sample) {
      items.push({
        id: `asap-q${set}-${r.id}`,
        source: `q${set}`,
        strata: { question: `q${set}`, score_level: String(r.score1) },
        input: { question: q.question, rubric: q.rubric, scored_examples: examples, student_answer: r.text },
        reference: { score1: r.score1, score2: r.score2, min: q.min, max: q.max },
      });
    }
    console.log(`set ${set}: sampled ${sample.length} of ${all.length}; human-human QWK ${ceiling[set].humanHumanQwk.toFixed(3)}`);
  }
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, items.map((i) => JSON.stringify(i)).join('\n') + '\n');
  const vals = Object.values(ceiling).map((c) => c.humanHumanQwk).filter(Number.isFinite);
  const summary = { seed, perQuestion: n, minPerLevel, examplesPerLevel: perLevel, fixedIds: Boolean(fixedIds), questions: ceiling, meanHumanHumanQwk: vals.reduce((a, b) => a + b, 0) / (vals.length || 1) };
  fs.writeFileSync(path.join(path.dirname(path.resolve(out)), 'ceiling.json'), JSON.stringify(summary, null, 2));
  console.log(`Wrote ${items.length} items to ${out}; mean human-human QWK ${summary.meanHumanHumanQwk.toFixed(3)} (ceiling.json)`);
}

if (require.main === module) {
  try { main(); } catch (e) { console.error(`Error: ${e.message}`); process.exit(1); }
}

module.exports = { parseTsv, sampleQuestion, scoredExamples };
