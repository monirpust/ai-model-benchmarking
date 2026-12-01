'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.GENBENCH_RUNS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'genbench-test-'));
process.env.GENBENCH_AUTOSTART = '0';

const stats = require('../src/util/stats');
const { extractJson, renderTemplate } = require('../src/util/core');
const { validate } = require('../src/util/jsonschema');
const { loadConfigFile, validateConfig, normalizeConfig } = require('../src/config/loader');
const { describeSpace, candidateAt, sampleCandidates, violates } = require('../src/space/space');
const { prefilter } = require('../src/space/prefilter');
const { itemMetric } = require('../src/lanes/metrics');
const { humanStatus } = require('../src/lanes/human');
const runner = require('../src/pipeline/runner');
const store = require('../src/store/runstore');

const QG = path.join(__dirname, '..', 'examples', 'question-generation', 'config.yaml');
const GR = path.join(__dirname, '..', 'examples', 'ai-grading', 'config.yaml');

test('weighted kappa: perfect, chance and partial agreement', () => {
  assert.strictEqual(stats.cohenKappa([1, 2, 3, 4, 5], [1, 2, 3, 4, 5], { min: 1, max: 5 }), 1);
  const k = stats.cohenKappa([1, 2, 3, 4, 5, 1, 2], [2, 2, 3, 5, 5, 1, 3], { min: 1, max: 5 });
  assert.ok(k > 0.7 && k < 1, `kappa ${k}`);
  assert.ok(stats.cohenKappa([1, 5, 1, 5], [5, 1, 5, 1], { min: 1, max: 5 }) < 0);
});

test('spearman and holm', () => {
  assert.ok(Math.abs(stats.spearman([1, 2, 3, 4], [10, 20, 30, 40]) - 1) < 1e-9);
  const adj = stats.holm([0.01, 0.04, 0.03]);
  assert.deepStrictEqual(adj.map((x) => +x.toFixed(2)), [0.03, 0.06, 0.06]);
});

test('cluster bootstrap CI contains the mean', () => {
  const m = new Map([['a', [0.8, 0.9]], ['b', [0.7]], ['c', [0.95, 0.85, 0.9]]]);
  const ci = stats.clusterBootstrapCI(m, { iterations: 300 });
  assert.ok(ci.lo <= ci.mean && ci.mean <= ci.hi);
});

test('extractJson handles fences and chatter; templates render nested vars', () => {
  assert.deepStrictEqual(extractJson('Sure!\n```json\n{"a":1}\n```').value, { a: 1 });
  assert.deepStrictEqual(extractJson('Result: {"b":[1,2]} done').value, { b: [1, 2] });
  assert.strictEqual(extractJson('nope').ok, false);
  assert.strictEqual(renderTemplate('{{x}}-{{factors.p}}', { x: 1, factors: { p: 'q' } }), '1-q');
});

test('json schema validation enforces fixed outputs', () => {
  const s = { type: 'object', required: ['score'], properties: { score: { type: 'integer', minimum: 0, maximum: 10 } } };
  assert.deepStrictEqual(validate(s, { score: 7 }), []);
  assert.ok(validate(s, { score: 11 }).length === 1);
  assert.ok(validate(s, {}).length === 1);
});

test('example configs are valid and their spaces exceed one million', () => {
  for (const f of [QG, GR]) {
    const cfg = loadConfigFile(f);
    const v = validateConfig(cfg);
    assert.ok(v.ok, v.errors.join('\n'));
    assert.ok(describeSpace(cfg.space.factors).size > 1000000n);
  }
});

test('invalid config is rejected with useful errors', () => {
  const v = validateConfig(normalizeConfig({ benchmark: { id: 'x' }, inputs: { fields: [{ name: 'a', type: 'video' }] } }));
  assert.strictEqual(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('decision')));
  assert.ok(v.errors.some((e) => e.includes('invalid type "video"')));
});

test('space indexing decodes without enumeration; constraints exclude combinations', () => {
  const { dims, size } = describeSpace({ model: ['a', 'b'], t: [0, 1, 2], p: ['x', 'y'] });
  assert.strictEqual(size, 12n);
  assert.deepStrictEqual(candidateAt(dims, 0), { model: 'a', t: 0, p: 'x' });
  assert.deepStrictEqual(candidateAt(dims, 11), { model: 'b', t: 2, p: 'y' });
  const cons = [{ if: { model: 'b' }, then_not: { p: 'y' } }];
  assert.ok(violates({ model: 'b', t: 0, p: 'y' }, cons));
  const s = sampleCandidates(dims, 20, { constraints: cons });
  assert.strictEqual(s.length, 9);
});

test('pre-filter prunes >1M combinations to the target with rationale', async () => {
  const cfg = loadConfigFile(QG);
  const pf = await prefilter(cfg, { target: 10 });
  assert.strictEqual(pf.originalSize, '1555200');
  assert.strictEqual(pf.candidates.length, 10);
  assert.ok(Object.keys(pf.rationale).length >= 10);
  assert.ok(new Set(pf.candidates.map((c) => c.choice.model.id)).size >= 2, 'keeps several models');
  assert.ok(pf.candidates.every((c) => c.choice.language.id === 'english'), 'drops irrelevant language level');
});

test('metrics: failures score 0, numeric error is lower-is-better', () => {
  const fail = itemMetric({ id: 'g', type: 'grounding', path: 'x' }, { ok: false }, { input: {} });
  assert.strictEqual(fail.score, 0);
  const m = itemMetric({ id: 'e', type: 'numeric_error', path: 'score', reference: 'score', scale: [0, 10] }, { ok: true, output: { score: 7 } }, { reference: { score: 9 }, input: {} });
  assert.strictEqual(m.value, 2); assert.ok(Math.abs(m.score - 0.8) < 1e-9);
});

test('two-tier human logic: disagreement routes to senior, senior score is final', () => {
  const cfg = loadConfigFile(QG);
  const sample = [{ recordId: 'r1', inRandom: true }, { recordId: 'r2', inRandom: true }];
  const all4 = Object.fromEntries(cfg.rubric.criteria.map((c) => [c.id, 4]));
  const all2 = Object.fromEntries(cfg.rubric.criteria.map((c) => [c.id, 2]));
  const ratings = [
    { recordId: 'r1', role: 'junior', rater: 'a', scores: all4 }, { recordId: 'r1', role: 'junior', rater: 'b', scores: all4 },
    { recordId: 'r2', role: 'junior', rater: 'a', scores: all4 }, { recordId: 'r2', role: 'junior', rater: 'b', scores: all2 },
  ];
  let st = humanStatus(cfg, sample, ratings);
  assert.ok(st[0].complete && !st[0].needsSenior);
  assert.ok(st[1].needsSenior && !st[1].complete);
  st = humanStatus(cfg, sample, [...ratings, { recordId: 'r2', role: 'senior', rater: 's', scores: all2 }]);
  assert.ok(st[1].complete); assert.strictEqual(st[1].final.relevance, 2);
});

for (const [name, file] of [['question generation', QG], ['AI grading', GR]]) {
  test(`end-to-end mock run: ${name}`, async () => {
    const cfg = loadConfigFile(file);
    cfg.aggregation.bootstrap_iterations = 100;
    const { runId, promise } = runner.startRun({ config: cfg, baseDir: cfg._baseDir, simulateHumans: true });
    await promise;
    const status = store.read(runId, 'status.json');
    assert.strictEqual(status.state, 'complete', status.error);
    const report = store.read(runId, 'report.json');
    assert.strictEqual(report.aggregation.leaderboard.length, 10);
    assert.ok(report.human.complete && report.human.simulated);
    const lb = report.aggregation.leaderboard;
    assert.ok(lb.every((r, i) => i === 0 || r.overall <= lb[i - 1].overall + 1e-12), 'sorted');
    assert.ok(lb.every((r) => r.ci[0] <= r.overall + 1e-9 && r.overall <= r.ci[1] + 1e-9), 'point inside CI');
    const top = lb[0].choice.model.id;
    assert.strictEqual(top, 'mock:strong', 'strong mock model should lead');
    const pkg = runner.reproPackage(runId);
    assert.ok(pkg.unblindingKey && pkg.records.length > 0 && pkg.config.benchmark.id);
  });
}

test('web API: health, validate, prefilter', async () => {
  const app = require('../server/server');
  const srv = app.listen(0);
  const base = `http://localhost:${srv.address().port}`;
  try {
    const h = await (await fetch(`${base}/api/health`)).json();
    assert.ok(h.ok && h.providers.mock);
    const ex = await (await fetch(`${base}/api/examples`)).json();
    const qg = ex.find((e) => e.name === 'question-generation');
    const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
    const v = await post('/api/config/validate', { configText: qg.configText, example: qg.name });
    assert.ok(v.ok); assert.strictEqual(v.space.size, '1555200');
    const pf = await post('/api/prefilter', { configText: qg.configText, example: qg.name, target: 5 });
    assert.strictEqual(pf.candidates.length, 5);
    const bad = await fetch(`${base}/api/config/validate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ configText: 'benchmark: {id: x}', example: '../etc' }) });
    assert.strictEqual(bad.status, 400);
  } finally { srv.close(); }
});

// ---------------- v1.1: Paper 2 features, builder API, report document ----------------
const ASAP = path.join(__dirname, '..', 'examples', 'asap-sas', 'config.yaml');
const { candidateMetric } = require('../src/lanes/metrics');
const { checkItemRange } = require('../src/pipeline/generate');
const { parseTsv, sampleQuestion } = require('../scripts/import_asap');
const { renderReportDocument } = require('../src/report/document');

test('QWK per group uses each group\'s own range and averages groups', () => {
  const cfg = { output: { item_range: { path: 'score', min_field: 'min', max_field: 'max' } } };
  const items = {};
  const recs = [];
  const add = (id, g, ref, got, max) => { items[id] = { id, source: g, strata: { question: g }, reference: { s: ref, min: 0, max } }; recs.push({ itemId: id, ok: true, output: { score: got } }); };
  [[0, 0], [1, 1], [2, 2], [3, 3], [1, 1]].forEach(([r, g], i) => add(`a${i}`, 'q1', r, g, 3)); // perfect on q1
  [[0, 2], [2, 0], [1, 1], [0, 2], [2, 0]].forEach(([r, g], i) => add(`b${i}`, 'q2', r, g, 2)); // reversed on q2
  const m = { id: 'qwk', type: 'qwk', path: 'score', reference: 's', group_by: 'question' };
  const res = candidateMetric(m, recs, items, cfg);
  assert.strictEqual(res.groups.q1.kappa, 1);
  assert.ok(res.groups.q2.kappa < 0);
  assert.ok(Math.abs(res.value - (res.groups.q1.kappa + res.groups.q2.kappa) / 2) < 1e-12);
});

test('per-item range rejects a mark above the item maximum', () => {
  const cfg = { output: { item_range: { path: 'score', min_field: 'min', max_field: 'max' } } };
  assert.ok(checkItemRange(cfg, { reference: { min: 0, max: 2 } }, { score: 3 }));
  assert.strictEqual(checkItemRange(cfg, { reference: { min: 0, max: 2 } }, { score: 2 }), null);
});

test('ASAP importer parses TSV and reproduces Jiang & Bosch sampling (n, then >= k per level)', () => {
  const rows = parseTsv(fs.readFileSync(path.join(__dirname, 'fixtures', 'asap_synthetic.tsv'), 'utf8')).filter((r) => r.set === '1');
  const s = sampleQuestion(rows, { n: 20, minPerLevel: 6, seed: 'x' });
  assert.ok(s.length >= 20);
  for (const lv of [0, 1, 2, 3]) assert.ok(s.filter((r) => r.score1 === lv).length >= 6, `level ${lv}`);
  assert.deepStrictEqual(sampleQuestion(rows, { n: 20, minPerLevel: 6, seed: 'x' }).map((r) => r.id), s.map((r) => r.id), 'deterministic');
});

test('ASAP example: pinned baseline is tested, grouped QWK and bias reported, report document renders', async () => {
  const cfg = loadConfigFile(ASAP);
  assert.ok(validateConfig(cfg).ok);
  cfg.aggregation.bootstrap_iterations = 100;
  const { runId, promise } = runner.startRun({ config: cfg, baseDir: cfg._baseDir, simulateHumans: true });
  await promise;
  const pf = store.read(runId, 'prefilter.json');
  assert.ok(pf.pinned.length >= 1, 'mock baseline pinned');
  assert.ok(pf.candidates.some((c) => pf.pinned.includes(c.id)));
  assert.ok(!pf.candidates.some((c) => String(c.choice.model.id).startsWith('openai:')), 'pinned model without API key is skipped');
  const report = store.read(runId, 'report.json');
  const top = report.aggregation.leaderboard[0];
  assert.ok(top.groupDetails.qwk.q1 && top.groupDetails.qwk.q2);
  assert.ok('bias' in top.diagnostics);
  assert.strictEqual(report.calibration.metricStatus.bias.diagnostic, true);
  assert.ok(!report.aggregation.components.some((c) => c.id === 'bias'), 'bias never enters the ranking');
  const html = runner.reportDocument(runId);
  for (const s of ['<svg', 'Which option is best?', 'Comparison with the published study', 'Can we trust the scores?', 'Too generous or too harsh?']) assert.ok(html.includes(s), s);
});

test('invalid pinned level is caught by validation', () => {
  const cfg = loadConfigFile(ASAP);
  cfg.space.pinned = [{ prompt: 'does_not_exist' }];
  const v = validateConfig(cfg);
  assert.ok(!v.ok && v.errors.some((e) => e.includes('pinned')));
});

test('builder API: YAML <-> JSON round trip, JSON config with inline items validates, example preview', async () => {
  const app = require('../server/server');
  const srv = app.listen(0);
  const base = `http://localhost:${srv.address().port}`;
  const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
  try {
    const text = fs.readFileSync(ASAP, 'utf8');
    const { config } = await post('/api/config/parse', { configText: text });
    assert.strictEqual(config.benchmark.id, 'asap-sas-replication');
    const { yaml } = await post('/api/config/yaml', { config });
    const again = await post('/api/config/parse', { configText: yaml });
    assert.deepStrictEqual(again.config.metrics, config.metrics);
    const items = fs.readFileSync(path.join(__dirname, '..', 'examples', 'asap-sas', 'data', 'demo_items.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const v = await post('/api/config/validate', { config, items });
    assert.ok(v.ok, JSON.stringify(v.errors));
    const prev = await fetch(`${base}/api/examples/asap-sas/items`).then((r) => r.json());
    assert.strictEqual(prev.count, items.length);
    assert.ok(prev.referenceKeys.includes('score1'));
  } finally { srv.close(); }
});
