'use strict';
/* GenBench no-code benchmark builder.
   Every form control edits one JSON config object (the same structure as the YAML file), so
   non-technical users never need to write YAML, while the YAML stays available as an
   "advanced" view. Depends on helpers from app.js: api, esc, store, lid, drawPrefilter, builder. */

const STEPS = [
  ['basics', '1. Basics'], ['data', '2. Test data'], ['output', '3. Expected answer'], ['options', '4. Options to compare'],
  ['checks', '5. Automatic checks'], ['criteria', '6. Quality criteria'], ['reviewers', '7. Judges and reviewers'], ['launch', '8. Scoring and launch'],
];

const METRIC_TYPES_UI = [
  ['schema_valid', 'Answer is in the right format', 'Counts an answer as usable only if it has every required field in the right form.'],
  ['qwk', 'Agreement with reference marks (QWK)', 'Chance-corrected agreement between the model\'s marks and the reference marks. Best for grading.'],
  ['within_tolerance', 'Close to the reference value', 'Share of answers within a set distance of the reference (0 = exact match).'],
  ['numeric_error', 'Distance from the reference value', 'How far numbers are from the reference; closer is better.'],
  ['bias', 'Too generous or too harsh (information only)', 'Average signed difference from the reference. Shown in the report, not used for ranking.'],
  ['field_match', 'Matches the reference answer', 'Share of values that equal (or are in) the reference.'],
  ['count', 'Number of items within range', 'Whether a list in the answer has between a minimum and maximum number of items.'],
  ['grounding', 'Based on the input text', 'How much of the answer\'s wording comes from the input. Checked against reviewers before it counts.'],
  ['distinct_ratio', 'No repeated items', 'Penalises near-duplicate items in a list. Checked against reviewers before it counts.'],
  ['length', 'Length within range', 'Whether the number of words is within a range. Checked against reviewers before it counts.'],
  ['regex', 'Follows a text pattern', 'Share of texts matching a pattern, e.g. questions ending with "?".'],
  ['enum_coverage', 'Covers expected categories', 'Share of expected categories that appear in the answer.'],
];

const OUTPUT_KINDS = [['text', 'Text'], ['integer', 'Whole number'], ['number', 'Decimal number'], ['boolean', 'Yes / No'], ['choice', 'Choice from a list'], ['texts', 'List of texts'], ['items', 'List of items (each with fields)']];
const PROVIDERS = [['mock', 'Offline demo model (no key needed)'], ['openai', 'OpenAI'], ['anthropic', 'Anthropic'], ['gemini', 'Google Gemini'], ['compat', 'Local / OpenAI-compatible (e.g. Ollama)']];
const CRITERIA_TEMPLATES = [
  { id: 'relevance', description: 'The answer addresses what was asked and stays on topic.', anchors: { 1: 'Off topic.', 3: 'Partly on topic.', 5: 'Fully on topic.' } },
  { id: 'correctness', description: 'The answer is factually correct.', anchors: { 1: 'Mostly wrong.', 3: 'Minor errors.', 5: 'Fully correct.' } },
  { id: 'clarity', description: 'The answer is clear and easy to understand.', anchors: { 1: 'Confusing.', 3: 'Understandable with effort.', 5: 'Very clear.' } },
  { id: 'completeness', description: 'The answer covers everything it should.', anchors: { 1: 'Misses most points.', 3: 'Misses some points.', 5: 'Covers every point.' } },
  { id: 'helpfulness', description: 'A student or user could act on the answer.', anchors: { 1: 'Not useful.', 3: 'Somewhat useful.', 5: 'Very useful.' } },
];

const B = { cfg: null, items: null, example: null, exampleInfo: null, step: 'basics', csv: null, media: {}, health: null, yaml: '' };

/* ---------- small helpers ---------- */
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'my-benchmark';
const ident = (s) => String(s || '').trim().replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'field';
function getP(obj, path) { return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }
function setP(obj, path, val) {
  const ks = path.split('.'); let o = obj;
  ks.slice(0, -1).forEach((k, i) => { if (o[k] == null) o[k] = /^\d+$/.test(ks[i + 1]) ? [] : {}; o = o[k]; });
  o[ks[ks.length - 1]] = val;
}
function levels(spec) { return Array.isArray(spec) ? spec : (spec && Array.isArray(spec.levels) ? spec.levels : []); }
function setLevels(name, lv) {
  const f = B.cfg.space.factors; const cur = f[name];
  if (cur && !Array.isArray(cur)) cur.levels = lv; else f[name] = { levels: lv };
}
function saveDraft() { try { localStorage.setItem('gb-draft', JSON.stringify({ cfg: B.cfg, example: B.example, items: B.items && B.items.length < 2000 ? B.items : null })); } catch (_) { /* storage full or blocked */ } }
function field(label, inner, help) { return `<label class="fld"><span>${esc(label)}</span>${inner}${help ? `<small>${esc(help)}</small>` : ''}</label>`; }
function inp(path, { type = 'text', ph = '', cls = '', kind } = {}) {
  const v = getP(B.cfg, path);
  return `<input type="${type}" data-bind="${esc(path)}" ${kind ? `data-kind="${kind}"` : ''} value="${esc(v ?? '')}" placeholder="${esc(ph)}" class="${cls}">`;
}
function area(path, { rows = 3, ph = '' } = {}) { return `<textarea rows="${rows}" data-bind="${esc(path)}" placeholder="${esc(ph)}">${esc(getP(B.cfg, path) ?? '')}</textarea>`; }
function chk(path, label) { return `<label class="chk"><input type="checkbox" data-bind="${esc(path)}" data-kind="bool" ${getP(B.cfg, path) ? 'checked' : ''}> ${esc(label)}</label>`; }
function sel(path, options, { rerender = false } = {}) {
  const v = getP(B.cfg, path);
  return `<select data-bind="${esc(path)}" ${rerender ? 'data-rerender="1"' : ''}>${options.map(([k, l]) => `<option value="${esc(k)}" ${String(v) === String(k) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
}

function ensureShape(c) {
  c.benchmark = c.benchmark || {}; c.task = c.task || {};
  c.inputs = c.inputs || {}; c.inputs.fields = c.inputs.fields || []; c.inputs.strata = c.inputs.strata || [];
  c.inputs.split = c.inputs.split || { by: 'source', test_fraction: 1.0, seed: 42 };
  c.output = c.output || {}; c.output.schema = c.output.schema || { type: 'object', required: [], properties: {} };
  c.output.schema.properties = c.output.schema.properties || {}; c.output.schema.required = c.output.schema.required || [];
  c.space = c.space || {}; c.space.factors = c.space.factors || {};
  if (!c.space.factors.model) c.space.factors.model = { levels: [{ id: 'mock:strong', supports: ['text'] }] };
  c.space.prefilter = c.space.prefilter || { enabled: true, provider: 'mock', model: 'planner', target_size: 10 };
  c.prompts = c.prompts || {};
  c.run = c.run || { repeats: 2, seed: 42 };
  c.metrics = c.metrics || []; c.rubric = c.rubric || {}; c.rubric.criteria = c.rubric.criteria || [];
  c.judge = c.judge || { enabled: true, provider: 'mock', model: 'judge', recheck_fraction: 0.2 };
  c.human = c.human || {}; c.human.junior = c.human.junior || { raters_per_item: 2, sample_fraction: 0.2, include_flagged: true, min_per_stratum: 1 };
  c.human.senior = c.human.senior || { adjudicate: 'disagreements', disagreement_threshold: 2 };
  if (c.human.agreement_threshold === undefined) c.human.agreement_threshold = 0.6;
  c.calibration = c.calibration || { judge_human_threshold: 0.6, metric_human_threshold: 0.3, min_items: 8 };
  c.aggregation = c.aggregation || {}; c.aggregation.weights = c.aggregation.weights || {};
  if (c.aggregation.min_meaningful_gap === undefined) c.aggregation.min_meaningful_gap = 0.05;
  if (!c.aggregation.cluster_by) c.aggregation.cluster_by = 'source';
  return c;
}

function blankConfig() {
  return ensureShape({
    benchmark: { id: 'my-benchmark', name: 'My benchmark', version: '1.0.0', decision: '' },
    task: { description: '' },
    inputs: { fields: [{ name: 'question', type: 'text' }], strata: [] },
    output: { schema: { type: 'object', required: ['answer'], properties: { answer: { type: 'string' } } } },
    space: { factors: { model: { levels: [{ id: 'mock:strong', supports: ['text'] }, { id: 'mock:weak', supports: ['text'] }] }, prompt: { levels: [{ id: 'default' }] }, temperature: { levels: [0] } } },
    prompts: { default: 'Task: {{task}}\n\nQUESTION:\n{{question}}\n\n{{output_instructions}}\nSchema:\n{{output_schema}}' },
    metrics: [{ id: 'valid', type: 'schema_valid' }],
    rubric: { criteria: [JSON.parse(JSON.stringify(CRITERIA_TEMPLATES[0]))].map((c) => ({ ...c, scale: [1, 5] })) },
  });
}

/* ---------- output schema <-> simple field list ---------- */
function schemaToFields(schema) {
  const props = schema.properties || {}; const req = schema.required || [];
  return Object.entries(props).map(([name, p]) => {
    const f = { name, required: req.includes(name), description: p.description || '' };
    if (p.enum) { f.kind = 'choice'; f.options = p.enum.join(', '); }
    else if (p.type === 'integer' || p.type === 'number') { f.kind = p.type; f.min = p.minimum; f.max = p.maximum; }
    else if (p.type === 'boolean') f.kind = 'boolean';
    else if (p.type === 'array' && p.items && p.items.type === 'object') { f.kind = 'items'; f.minItems = p.minItems; f.maxItems = p.maxItems; f.sub = schemaToFields(p.items); }
    else if (p.type === 'array') { f.kind = 'texts'; f.minItems = p.minItems; f.maxItems = p.maxItems; }
    else { f.kind = 'text'; f.minLength = p.minLength; }
    return f;
  });
}
function fieldsToSchema(fields) {
  const properties = {}; const required = [];
  for (const f of fields) {
    if (!f.name) continue;
    const num = (x) => (x === '' || x === undefined || x === null || Number.isNaN(Number(x)) ? undefined : Number(x));
    let p;
    if (f.kind === 'choice') p = { type: 'string', enum: String(f.options || '').split(',').map((s) => s.trim()).filter(Boolean) };
    else if (f.kind === 'integer' || f.kind === 'number') p = { type: f.kind, minimum: num(f.min), maximum: num(f.max) };
    else if (f.kind === 'boolean') p = { type: 'boolean' };
    else if (f.kind === 'texts') p = { type: 'array', items: { type: 'string' }, minItems: num(f.minItems), maxItems: num(f.maxItems) };
    else if (f.kind === 'items') p = { type: 'array', items: fieldsToSchema(f.sub || []), minItems: num(f.minItems), maxItems: num(f.maxItems) };
    else p = { type: 'string', minLength: num(f.minLength) };
    if (f.description) p.description = f.description;
    Object.keys(p).forEach((k) => p[k] === undefined && delete p[k]);
    properties[f.name] = p;
    if (f.required) required.push(f.name);
  }
  return { type: 'object', required, properties };
}
function outputPaths() {
  const out = [];
  for (const f of schemaToFields(B.cfg.output.schema)) {
    if (f.kind === 'items') for (const s of f.sub || []) out.push(`${f.name}[].${s.name}`);
    else if (f.kind === 'texts') out.push(`${f.name}[]`);
    out.push(f.name);
  }
  return out;
}
function referenceKeys() {
  const keys = new Set(B.exampleInfo?.referenceKeys || []);
  for (const it of (B.items || []).slice(0, 200)) Object.keys(it.reference || {}).forEach((k) => keys.add(k));
  return [...keys];
}
function strataKeys() {
  const keys = new Set(B.exampleInfo?.strata || []);
  for (const it of (B.items || []).slice(0, 200)) Object.keys(it.strata || {}).forEach((k) => keys.add(k));
  (B.cfg.inputs.strata || []).forEach((k) => keys.add(k));
  return [...keys];
}
function spaceSize() {
  return Object.values(B.cfg.space.factors).reduce((a, f) => a * BigInt(Math.max(1, levels(f).length)), 1n);
}
function weightIds() { return [...B.cfg.metrics.filter((m) => m.type !== 'bias').map((m) => m.id), ...B.cfg.rubric.criteria.map((c) => c.id)].filter(Boolean); }

/* ---------- CSV parsing and mapping ---------- */
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  const delim = (text.split('\n')[0].match(/\t/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? '\t' : ',';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((c) => c !== '')) rows.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell); if (row.some((c) => c !== '')) rows.push(row);
  const header = rows.shift() || [];
  return { header: header.map((h) => h.trim()), rows };
}
function guessRole(col) {
  const c = col.toLowerCase();
  const fields = B.cfg.inputs.fields.map((f) => f.name.toLowerCase());
  if (c === 'id') return 'id';
  if (c === 'source' || c === 'group_id' || c === 'cluster') return 'source';
  if (fields.includes(c)) return `input:${B.cfg.inputs.fields[fields.indexOf(c)].name}`;
  if (/score|mark|label|answer_key|reference|gold|expected|^min$|^max$|_min$|_max$|^range/.test(c)) return 'reference';
  if (/subject|level|grade|type|topic|category|question_id|set/.test(c)) return 'stratum';
  return 'input:new';
}
function applyCsvMapping() {
  const { header, rows, roles } = B.csv;
  // create any new input fields requested by the mapping
  header.forEach((h, i) => {
    if (roles[i] === 'input:new') { const name = ident(h); if (!B.cfg.inputs.fields.some((f) => f.name === name)) B.cfg.inputs.fields.push({ name, type: 'text' }); roles[i] = `input:${name}`; }
  });
  const numeric = (v) => (v !== '' && !Number.isNaN(Number(v)) ? Number(v) : v);
  B.items = rows.map((r, n) => {
    const it = { id: '', source: '', strata: {}, input: {}, reference: {} };
    header.forEach((h, i) => {
      const v = r[i] ?? ''; const role = roles[i];
      if (role === 'id') it.id = v;
      else if (role === 'source') it.source = v;
      else if (role === 'stratum') it.strata[ident(h)] = v;
      else if (role === 'reference') it.reference[ident(h)] = numeric(v);
      else if (role.startsWith('input:')) { const name = role.slice(6); it.input[name] = B.media[v] || v; }
    });
    it.id = it.id || `item_${n + 1}`; it.source = it.source || it.id;
    return it;
  });
  B.cfg.inputs.strata = [...new Set(header.filter((h, i) => roles[i] === 'stratum').map(ident))];
  delete B.cfg.inputs.dataset;
}
function relinkMedia() {
  if (!B.items) return;
  for (const it of B.items) for (const [k, v] of Object.entries(it.input || {})) if (typeof v === 'string' && B.media[v]) it.input[k] = B.media[v];
}

/* ---------- step renderers ---------- */
function stepBasics() {
  return `<h2>Basics</h2><p class="sub">Say what decision this benchmark should help with. Everything later is judged against this.</p>
  <div class="grid2">${field('Benchmark name', inp('benchmark.name', { ph: 'e.g. Short-answer grading' }))}${field('Short id (no spaces)', inp('benchmark.id'), 'Used in file names. Filled in from the name if left as is.')}</div>
  ${field('Which decision should the results support?', area('benchmark.decision', { rows: 2, ph: 'e.g. Which AI set-up should teachers use to propose first-pass marks?' }))}
  ${field('Task, in plain words', area('task.description', { rows: 4, ph: 'Describe what the AI receives and what it must produce. The automatic planner and the AI judge read this.' }))}
  <div class="grid2">${field('Who will read the results?', inp('benchmark.audience', { ph: 'e.g. teachers, exam committee' }))}${field('Version', inp('benchmark.version'))}</div>`;
}

function stepData() {
  const f = B.cfg.inputs.fields;
  const usingExample = !B.items && B.example && B.exampleInfo;
  const preview = B.items ? B.items.slice(0, 5) : (B.exampleInfo?.preview || []);
  return `<h2>Test data</h2><p class="sub">The inputs every option will receive. Each row of your file is one test item.</p>
  <h3>What goes into each test item</h3>
  <table class="ed"><thead><tr><th>Input name</th><th>Kind</th><th>Optional</th><th>Description</th><th></th></tr></thead><tbody>
  ${f.map((x, i) => `<tr><td>${inp(`inputs.fields.${i}.name`, { kind: 'ident' })}</td><td>${sel(`inputs.fields.${i}.type`, [['text', 'Text'], ['image', 'Image'], ['audio', 'Audio']])}</td>
    <td>${chk(`inputs.fields.${i}.optional`, '')}</td><td>${inp(`inputs.fields.${i}.description`)}</td><td><button class="danger" data-act="del-field" data-i="${i}">Remove</button></td></tr>`).join('')}
  </tbody></table><button data-act="add-field">+ Add input</button>
  <h3>Where the test items come from</h3>
  ${usingExample ? `<div class="msg info">Using the example's data: <b>${B.exampleInfo.count}</b> items. Upload a file below to use your own instead.</div>` : ''}
  ${B.items ? `<div class="msg good">Your data is loaded: <b>${B.items.length}</b> items. <button data-act="clear-items">Remove my data</button></div>` : ''}
  <div class="grid2">
    ${field('Upload a spreadsheet (CSV or TSV) or JSONL file', '<input type="file" id="datafile" accept=".csv,.tsv,.txt,.jsonl,.json">', 'Spreadsheet: first row must be column names. Save Excel files as CSV first.')}
    ${field('Upload images or audio used in the data (optional)', '<input type="file" id="mediafiles" multiple accept="image/*,audio/*">', 'If a cell contains a file name (e.g. diagram1.png), the uploaded file is used for it.')}
  </div>
  ${Object.keys(B.media).length ? `<p class="small">${Object.keys(B.media).length} media file(s) attached: ${Object.keys(B.media).map(esc).join(', ')}</p>` : ''}
  ${B.csv ? `<h3>Tell us what each column is</h3><table class="ed"><thead><tr><th>Column</th><th>First value</th><th>This column is…</th></tr></thead><tbody>
    ${B.csv.header.map((h, i) => `<tr><td><b>${esc(h)}</b></td><td class="small">${esc(String(B.csv.rows[0]?.[i] ?? '').slice(0, 70))}</td><td><select data-csv-role="${i}">${[
      ['ignore', 'Not used'], ['id', 'Item ID'], ['source', 'Source (items from the same source are kept together)'], ['stratum', 'Group (results are broken down by it)'],
      ['reference', 'Expected answer / reference value'], ...f.map((x) => [`input:${x.name}`, `Input: ${x.name}`]), ['input:new', 'New input with this name'],
    ].map(([k, l]) => `<option value="${esc(k)}" ${B.csv.roles[i] === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></td></tr>`).join('')}
    </tbody></table><button class="primary" data-act="apply-csv">Use this data (${B.csv.rows.length} rows)</button>` : ''}
  ${preview.length ? `<h3>Preview</h3><table><thead><tr><th>ID</th><th>Inputs</th><th>Groups</th><th>Reference</th></tr></thead><tbody>${preview.map((it) => `<tr><td class="mono">${esc(it.id)}</td><td class="small">${Object.entries(it.input || {}).map(([k, v]) => `<b>${esc(k)}</b>: ${esc(String(v).startsWith('data:') ? '[file]' : String(v).slice(0, 90))}`).join('<br>')}</td><td class="small">${esc(JSON.stringify(it.strata || {}))}</td><td class="small">${esc(JSON.stringify(it.reference || {}))}</td></tr>`).join('')}</tbody></table>` : ''}
  <h3>Break results down by</h3>
  <div class="row">${strataKeys().length ? strataKeys().map((k) => `<label class="chk"><input type="checkbox" data-stratum="${esc(k)}" ${B.cfg.inputs.strata.includes(k) ? 'checked' : ''}> ${esc(k)}</label>`).join('') : '<span class="small">No group columns yet. Mark a column as "Group" above.</span>'}</div>`;
}

function stepOutput() {
  const fields = schemaToFields(B.cfg.output.schema);
  const ir = B.cfg.output.item_range;
  const numeric = fields.filter((f) => f.kind === 'integer' || f.kind === 'number');
  const row = (f, i, prefix) => `<tr><td><input data-of="${prefix}${i}" data-k="name" value="${esc(f.name)}"></td>
    <td><select data-of="${prefix}${i}" data-k="kind" data-rerender="1">${OUTPUT_KINDS.filter(([k]) => !prefix || !['items'].includes(k)).map(([k, l]) => `<option value="${k}" ${f.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
    <td class="c"><input type="checkbox" data-of="${prefix}${i}" data-k="required" ${f.required ? 'checked' : ''}></td>
    <td>${f.kind === 'integer' || f.kind === 'number' ? `from <input class="num" data-of="${prefix}${i}" data-k="min" value="${esc(f.min ?? '')}"> to <input class="num" data-of="${prefix}${i}" data-k="max" value="${esc(f.max ?? '')}">`
      : f.kind === 'choice' ? `<input data-of="${prefix}${i}" data-k="options" value="${esc(f.options || '')}" placeholder="option 1, option 2">`
        : f.kind === 'texts' || f.kind === 'items' ? `between <input class="num" data-of="${prefix}${i}" data-k="minItems" value="${esc(f.minItems ?? '')}"> and <input class="num" data-of="${prefix}${i}" data-k="maxItems" value="${esc(f.maxItems ?? '')}"> items`
          : f.kind === 'text' ? `at least <input class="num" data-of="${prefix}${i}" data-k="minLength" value="${esc(f.minLength ?? '')}"> characters` : ''}</td>
    <td><input data-of="${prefix}${i}" data-k="description" value="${esc(f.description || '')}"></td>
    <td><button class="danger" data-act="del-out" data-path="${prefix}${i}">Remove</button></td></tr>`;
  return `<h2>Expected answer</h2><p class="sub">The fixed shape every option's answer must have. Answers that don't fit are retried once, then counted as zero.</p>
  <table class="ed"><thead><tr><th>Field</th><th>Kind</th><th>Required</th><th>Limits</th><th>Description</th><th></th></tr></thead><tbody>
  ${fields.map((f, i) => row(f, i, '') + (f.kind === 'items' ? `<tr><td colspan="6" class="nest"><b>Fields of each item in "${esc(f.name)}"</b><table class="ed"><tbody>${(f.sub || []).map((s, j) => row(s, j, `${i}.`)).join('')}</tbody></table><button data-act="add-sub" data-i="${i}">+ Add field to each item</button></td></tr>` : '')).join('')}
  </tbody></table><button data-act="add-out">+ Add answer field</button>
  ${field('Instructions added to every prompt about the answer format', area('output.instructions', { rows: 2, ph: 'e.g. Return only a JSON object with "score" and "rationale".' }))}
  <h3>Allowed range per item (optional)</h3>
  <p class="small">Use this when the allowed range differs between items, e.g. some questions are marked 0–2 and others 0–3. The limits are read from each item's reference values.</p>
  <div class="row"><label class="chk"><input type="checkbox" id="ir-on" ${ir ? 'checked' : ''}> Check each answer against its item's own range</label>
  ${ir ? `field <select data-bind="output.item_range.path">${numeric.map((f) => `<option ${ir.path === f.name ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select>
    minimum from <input class="num2" data-bind="output.item_range.min_field" value="${esc(ir.min_field || 'min')}"> maximum from <input class="num2" data-bind="output.item_range.max_field" value="${esc(ir.max_field || 'max')}">` : ''}</div>`;
}

function stepOptions() {
  const f = B.cfg.space.factors;
  const models = levels(f.model);
  const prompts = levels(f.prompt);
  const fields = B.cfg.inputs.fields.map((x) => x.name);
  const custom = Object.keys(f).filter((k) => !['model', 'prompt', 'temperature'].includes(k));
  const pf = B.cfg.space.prefilter;
  const st = B.health?.providers || {};
  return `<h2>Options to compare</h2><p class="sub">Every combination of the choices below is one option. The planner then picks the most promising ones to test.</p>
  <div class="msg info">Possible combinations right now: <b>${spaceSize().toLocaleString()}</b></div>
  <h3>AI models</h3>
  <table class="ed"><thead><tr><th>Provider</th><th>Model name</th><th>Can read</th><th>Size</th><th></th></tr></thead><tbody>
  ${models.map((m, i) => { const id = lid(m); const [prov, ...rest] = String(id).split(':'); const sup = (typeof m === 'object' && m.supports) || ['text']; return `<tr>
    <td><select data-model="${i}" data-k="provider">${PROVIDERS.map(([k, l]) => `<option value="${k}" ${prov === k ? 'selected' : ''}>${l}</option>`).join('')}</select> ${prov === 'mock' ? '<span class="pill muted">no key needed</span>' : st[prov] ? '<span class="pill good">key set</span>' : '<span class="pill warn">no key</span>'}</td>
    <td><input data-model="${i}" data-k="name" value="${esc(rest.join(':'))}" placeholder="e.g. gpt-4.1"></td>
    <td>${['text', 'image', 'audio'].map((t) => `<label class="chk"><input type="checkbox" data-model="${i}" data-k="sup-${t}" ${sup.includes(t) ? 'checked' : ''}>${t}</label>`).join(' ')}</td>
    <td><select data-model="${i}" data-k="tier">${[['', '–'], ['small', 'small / cheap'], ['mid', 'medium'], ['frontier', 'large / best']].map(([k, l]) => `<option value="${k}" ${(m.tier || '') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
    <td><button class="danger" data-act="del-model" data-i="${i}">Remove</button></td></tr>`; }).join('')}
  </tbody></table><button data-act="add-model">+ Add model</button>
  <p class="small">Models without an API key are skipped by the planner. Add keys in the server's .env file.</p>
  <h3>Prompts (instructions sent to the model)</h3>
  ${prompts.map((p, i) => { const id = lid(p); return `<div class="card-ed"><div class="row"><b>Prompt</b> <input class="num2" data-prompt="${i}" data-k="id" value="${esc(id)}"> <input data-prompt="${i}" data-k="description" value="${esc(p.description || '')}" placeholder="short description" style="flex:1"> <button class="danger" data-act="del-prompt" data-i="${i}">Remove</button></div>
    <div class="row chips">Insert: ${[...fields, 'task', 'output_instructions', 'output_schema', ...custom.map((c) => `factors.${c}`)].map((v) => `<button class="chip" data-insert="${esc(v)}" data-target="prompt-${i}">{{${esc(v)}}}</button>`).join('')}</div>
    <textarea rows="6" id="prompt-${i}" data-bind="prompts.${esc(id)}">${esc(B.cfg.prompts[id] || '')}</textarea></div>`; }).join('')}
  <div class="row"><button data-act="add-prompt">+ Add prompt</button><button data-act="starter-prompt">Create a starter prompt from the task</button></div>
  ${field('System message (optional)', area('prompts.system', { rows: 2, ph: 'e.g. You are an experienced examiner.' }))}
  <h3>Temperature (randomness)</h3>
  ${field('Values to try, separated by commas', `<input data-levels="temperature" value="${esc(levels(f.temperature).map(lid).join(', '))}" placeholder="0, 0.3">`, '0 gives the most consistent answers.')}
  <h3>Other things to vary (optional)</h3>
  ${custom.map((k) => `<div class="row"><input class="num2" value="${esc(k)}" data-rename-factor="${esc(k)}"> values: <input style="flex:1" data-levels="${esc(k)}" value="${esc(levels(f[k]).map(lid).join(', '))}"> <button class="danger" data-act="del-factor" data-k="${esc(k)}">Remove</button></div>`).join('')}
  <button data-act="add-factor">+ Add something to vary</button>
  <h3>Always test these baselines (optional)</h3>
  <p class="small">Use this for a published or current set-up you want to compare against. Settings left on "planner decides" are filled in automatically.</p>
  ${(B.cfg.space.pinned || []).map((p, i) => `<div class="row">${Object.keys(f).map((k) => `<label class="small">${esc(k)} <select data-pin="${i}" data-k="${esc(k)}"><option value="">planner decides</option>${levels(f[k]).map((l) => `<option ${String(p[k]) === String(lid(l)) ? 'selected' : ''}>${esc(lid(l))}</option>`).join('')}</select></label>`).join('')}<button class="danger" data-act="del-pin" data-i="${i}">Remove</button></div>`).join('')}
  <button data-act="add-pin">+ Add baseline</button>
  <h3>Automatic planner</h3>
  <div class="row">${chk('space.prefilter.enabled', 'Narrow down the options before testing')}
    <label>Test at most ${inp('space.prefilter.target_size', { type: 'number', cls: 'num', kind: 'num' })} options</label>
    <label>Planner ${sel('space.prefilter.provider', PROVIDERS)}</label>${pf.provider !== 'mock' ? `<label>model ${inp('space.prefilter.model', { cls: 'num2' })}</label>` : ''}
    ${chk('space.prefilter.require_available_providers', 'Skip models without an API key')}</div>
  ${field('Advice for the planner (optional)', area('space.prefilter.guidance', { rows: 2, ph: 'e.g. Keep low temperatures. Keep one cheap model.' }))}`;
}

function stepChecks() {
  const paths = outputPaths(); const refs = referenceKeys(); const strata = strataKeys(); const fields = B.cfg.inputs.fields.map((x) => x.name);
  const opt = (list, v, blank) => `${blank ? `<option value="">${blank}</option>` : ''}${list.map((x) => `<option ${String(v) === String(x) ? 'selected' : ''}>${esc(x)}</option>`).join('')}`;
  return `<h2>Automatic checks</h2><p class="sub">Checks the computer can do on every answer, without a judge. Checks marked "checked against reviewers" only count if they agree with people.</p>
  ${B.cfg.metrics.map((m, i) => { const t = METRIC_TYPES_UI.find((x) => x[0] === m.type) || [m.type, m.type, '']; const P = `metrics.${i}`; return `<div class="card-ed">
    <div class="row"><b>${esc(t[1])}</b> <span class="small">${esc(t[2])}</span><span style="flex:1"></span><button class="danger" data-act="del-metric" data-i="${i}">Remove</button></div>
    <div class="row">
      <label>Name ${inp(`${P}.id`, { cls: 'num2', kind: 'ident' })}</label>
      <label>Type ${sel(`${P}.type`, METRIC_TYPES_UI.map(([k, l]) => [k, l]), { rerender: true })}</label>
      ${m.type !== 'schema_valid' ? `<label>Answer field <select data-bind="${P}.path">${opt(paths, m.path, '–')}</select></label>` : ''}
      ${['qwk', 'within_tolerance', 'numeric_error', 'bias', 'field_match'].includes(m.type) ? `<label>Compare with <input class="num2" list="refkeys" data-bind="${P}.reference" value="${esc(m.reference || '')}"></label>` : ''}
      ${m.type === 'within_tolerance' ? `<label>Allowed distance ${inp(`${P}.tolerance`, { type: 'number', cls: 'num', kind: 'num' })}</label>` : ''}
      ${m.type === 'qwk' ? `<label>Compute separately for each <select data-bind="${P}.group_by">${opt(strata, m.group_by, 'no grouping')}</select></label>` : ''}
      ${['qwk', 'numeric_error'].includes(m.type) ? `<label>Scale from <input class="num" data-scale="${i}" data-k="0" value="${esc(m.scale?.[0] ?? '')}"> to <input class="num" data-scale="${i}" data-k="1" value="${esc(m.scale?.[1] ?? '')}"></label>` : ''}
      ${m.type === 'count' ? `<label>Between ${inp(`${P}.min`, { type: 'number', cls: 'num', kind: 'num' })} and ${inp(`${P}.max`, { type: 'number', cls: 'num', kind: 'num' })}</label>` : ''}
      ${m.type === 'length' ? `<label>Words from <input class="num" data-range="${i}" data-k="0" value="${esc(m.range?.[0] ?? '')}"> to <input class="num" data-range="${i}" data-k="1" value="${esc(m.range?.[1] ?? '')}"></label>` : ''}
      ${m.type === 'regex' ? `<label>Pattern ${inp(`${P}.pattern`, { cls: 'num2', ph: '\\?$' })}</label>` : ''}
      ${m.type === 'grounding' ? `<label>Compare with inputs ${fields.map((x) => `<label class="chk"><input type="checkbox" data-against="${i}" data-k="${esc(x)}" ${(m.against || []).includes(x) ? 'checked' : ''}>${esc(x)}</label>`).join('')}</label>` : ''}
      ${m.type === 'enum_coverage' ? `<label>Expected values <input data-csvlist="${P}.expected" value="${esc((m.expected || []).join(', '))}"></label>` : ''}
    </div>${field('Plain description (shown in the report)', inp(`${P}.description`))}</div>`; }).join('')}
  <datalist id="refkeys">${refs.map((k) => `<option>${esc(k)}</option>`).join('')}</datalist>
  <div class="row"><select id="newmetric">${METRIC_TYPES_UI.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select><button data-act="add-metric">+ Add check</button></div>`;
}

function stepCriteria() {
  return `<h2>Quality criteria</h2><p class="sub">Qualities that need judgement. The AI judge and human reviewers score each one using the descriptions and examples you write here. Clear examples for each score level make scores more consistent.</p>
  ${B.cfg.rubric.criteria.map((c, i) => { const P = `rubric.criteria.${i}`; const sc = c.scale || [1, 5]; const lv = []; for (let s = Number(sc[0]); s <= Number(sc[1]) && lv.length < 11; s++) lv.push(s); return `<div class="card-ed">
    <div class="row"><label>Name ${inp(`${P}.id`, { cls: 'num2', kind: 'ident' })}</label><label>Scale from <input class="num" data-cscale="${i}" data-k="0" value="${sc[0]}"> to <input class="num" data-cscale="${i}" data-k="1" value="${sc[1]}"></label><span style="flex:1"></span><button class="danger" data-act="del-crit" data-i="${i}">Remove</button></div>
    ${field('What does this criterion mean?', area(`${P}.description`, { rows: 2 }))}
    <table class="ed"><thead><tr><th style="width:70px">Score</th><th>What an answer at this level looks like (optional but recommended)</th></tr></thead><tbody>
    ${lv.map((s) => { const a = c.anchors?.[s]; const txt = a && typeof a === 'object' ? a.description : (a || ''); return `<tr><td class="c"><b>${s}</b></td><td><input data-anchor="${i}" data-k="${s}" value="${esc(txt)}"></td></tr>`; }).join('')}</tbody></table></div>`; }).join('')}
  <div class="row"><button data-act="add-crit">+ Add criterion</button> <span class="small">or add a common one:</span>${CRITERIA_TEMPLATES.map((t) => `<button class="chip" data-act="tpl-crit" data-id="${t.id}">${t.id}</button>`).join('')}</div>`;
}

function stepReviewers() {
  return `<h2>Judges and reviewers</h2><p class="sub">The AI judge scores every answer. People check a sample: two junior reviewers per item, and a senior reviewer settles their disagreements. The AI judge's scores are only used where they agree with people.</p>
  <h3>AI judge</h3>
  <div class="row">${chk('judge.enabled', 'Use an AI judge')}<label>Provider ${sel('judge.provider', PROVIDERS, { rerender: true })}</label>${B.cfg.judge.provider !== 'mock' ? `<label>Model ${inp('judge.model', { cls: 'num2' })}</label>` : ''}
    <label>Re-check ${inp('judge.recheck_fraction', { type: 'number', cls: 'num', kind: 'num' })} of answers for consistency (0–1)</label>${chk('judge.include_reference', 'Show the judge the reference answer')}</div>
  <p class="small">Tip: use a judge from a different provider than the models being tested, to avoid it favouring its own family.</p>
  <h3>Human reviewers</h3>
  <div class="row"><label>Junior reviewers per item ${inp('human.junior.raters_per_item', { type: 'number', cls: 'num', kind: 'num' })}</label>
    <label>Share of items to review ${inp('human.junior.sample_fraction', { type: 'number', cls: 'num', kind: 'num' })} (0–1)</label>
    ${chk('human.junior.include_flagged', 'Also review every item the AI judge was unsure about')}</div>
  <div class="row"><label>Senior reviewer checks ${sel('human.senior.adjudicate', [['disagreements', 'only disagreements'], ['all', 'every reviewed item']])}</label>
    <label>Juniors disagree when scores differ by ${inp('human.senior.disagreement_threshold', { type: 'number', cls: 'num', kind: 'num' })} points or more</label>
    ${chk('human.show_reference', 'Show reviewers the reference answer')}</div>
  <h3>Trust thresholds</h3>
  <div class="row"><label>Minimum agreement between reviewers ${inp('human.agreement_threshold', { type: 'number', cls: 'num', kind: 'num' })}</label>
    <label>Minimum agreement between AI judge and reviewers ${inp('calibration.judge_human_threshold', { type: 'number', cls: 'num', kind: 'num' })}</label>
    <label>Reviewed items needed before trusting the judge ${inp('calibration.min_items', { type: 'number', cls: 'num', kind: 'num' })}</label></div>
  <p class="small">Agreement runs from 0 (chance) to 1 (perfect); 0.6 is a common minimum.</p>`;
}

function stepLaunch() {
  const ids = weightIds(); const w = B.cfg.aggregation.weights;
  const total = ids.reduce((a, k) => a + Number(w[k] || 0), 0) || 1;
  return `<h2>Scoring and launch</h2>
  <h3>How much each check counts</h3><p class="small">Drag the sliders. Shares are recalculated to add up to 100%. Decide these before seeing any results.</p>
  <table class="ed"><tbody>${ids.map((k) => `<tr><td style="width:200px"><b>${esc(k)}</b></td><td><input type="range" min="0" max="100" data-weight="${esc(k)}" value="${Math.round(Number(w[k] ?? 0) * 100)}" style="width:100%"></td><td class="num" style="width:60px">${Math.round((Number(w[k] || 0) / total) * 100)}%</td></tr>`).join('')}</tbody></table>
  <div class="row"><button data-act="equal-weights">Make all equal</button></div>
  <h3>Run settings</h3>
  <div class="row"><label>Ask each option ${inp('run.repeats', { type: 'number', cls: 'num', kind: 'num' })} time(s) per item</label>
    <label>Smallest difference that counts ${inp('aggregation.min_meaningful_gap', { type: 'number', cls: 'num', kind: 'num' })}</label>
    <label>Keep together when estimating ranges ${sel('aggregation.cluster_by', [['source', 'items from the same source'], ['item', 'each item separately']])}</label>
    <label>Random seed ${inp('run.seed', { type: 'number', cls: 'num', kind: 'num' })}</label></div>
  <h3>Check and launch</h3>
  <div class="row"><button class="primary" data-act="validate">Check my benchmark</button><button data-act="prefilter">Preview the options to test</button><button data-act="download">Download settings file</button><button data-act="yaml">Show settings as YAML (advanced)</button></div>
  <div id="bres"></div><div id="pfres"></div>
  <div class="row" style="margin-top:12px"><label class="chk"><input type="checkbox" id="bsim"> Add simulated reviewer ratings (demo only)</label><button class="primary" data-act="launch">Launch benchmark</button></div><div id="blaunch"></div>`;
}

const RENDER = { basics: stepBasics, data: stepData, output: stepOutput, options: stepOptions, checks: stepChecks, criteria: stepCriteria, reviewers: stepReviewers, launch: stepLaunch };

/* ---------- main view ---------- */
async function viewBuilder() {
  if (!B.health) B.health = await api('/api/health').catch(() => ({ providers: {} }));
  const examples = await api('/api/examples');
  if (!B.cfg) {
    let draft = null; try { draft = JSON.parse(localStorage.getItem('gb-draft') || 'null'); } catch (_) { draft = null; }
    if (draft && draft.cfg) { B.cfg = ensureShape(draft.cfg); B.example = draft.example; B.items = draft.items; }
    else { const ex = examples.find((e) => e.name === 'asap-sas') || examples[0]; await loadExample(ex); }
    if (B.example) B.exampleInfo = await api(`/api/examples/${encodeURIComponent(B.example)}/items`).catch(() => null);
  }
  $app.innerHTML = `
    <div class="row" style="justify-content:space-between"><div><h1>Benchmark builder</h1><p class="sub">Set up a benchmark step by step. No code or settings files needed.</p></div>
      <div class="row"><label>Start from <select id="bex"><option value="">(choose)</option>${examples.map((e) => `<option value="${esc(e.name)}">${esc(e.title)}</option>`).join('')}<option value="__blank">Blank benchmark</option></select></label>
      <label class="btn">Open settings file <input type="file" id="bopen" accept=".yaml,.yml,.json" style="display:none"></label><a class="btn" href="#/yaml">Advanced YAML editor</a></div></div>
    <div class="tabs">${STEPS.map(([k, l]) => `<button data-step="${k}" class="${B.step === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="panel" id="bstep">${RENDER[B.step]()}</div>
    <div class="row" style="justify-content:space-between"><button data-nav="-1" ${B.step === STEPS[0][0] ? 'disabled' : ''}>Back</button><span class="small">Your progress is saved in this browser.</span><button class="primary" data-nav="1" ${B.step === STEPS[STEPS.length - 1][0] ? 'disabled' : ''}>Next</button></div>`;
  wire(examples);
}

async function loadExample(ex) {
  if (!ex) { B.cfg = blankConfig(); B.example = null; return; }
  const { config } = await api('/api/config/parse', { method: 'POST', body: { configText: ex.configText } });
  B.cfg = ensureShape(config); B.example = ex.name; B.items = null; B.csv = null;
  B.exampleInfo = await api(`/api/examples/${encodeURIComponent(ex.name)}/items`).catch(() => null);
}

function rerender() { saveDraft(); const y = window.scrollY; document.getElementById('bstep').innerHTML = RENDER[B.step](); window.scrollTo(0, y); }

function readFile(file, asDataUrl) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; if (asDataUrl) r.readAsDataURL(file); else r.readAsText(file); });
}

function wire(examples) {
  document.querySelectorAll('[data-step]').forEach((b) => { b.onclick = () => { B.step = b.dataset.step; viewBuilder(); }; });
  document.querySelectorAll('[data-nav]').forEach((b) => { b.onclick = () => { const i = STEPS.findIndex((s) => s[0] === B.step) + Number(b.dataset.nav); if (STEPS[i]) { B.step = STEPS[i][0]; viewBuilder(); window.scrollTo(0, 0); } }; });
  document.getElementById('bex').onchange = async (e) => {
    if (!e.target.value) return;
    if (!confirm('Replace the current benchmark with this starting point?')) { e.target.value = ''; return; }
    if (e.target.value === '__blank') { B.cfg = blankConfig(); B.example = null; B.items = null; B.exampleInfo = null; } else await loadExample(examples.find((x) => x.name === e.target.value));
    B.step = 'basics'; saveDraft(); viewBuilder();
  };
  document.getElementById('bopen').onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const text = await readFile(file);
    try { const { config } = await api('/api/config/parse', { method: 'POST', body: { configText: text } }); B.cfg = ensureShape(config); B.example = null; B.items = Array.isArray(config.inputs?.items) ? config.inputs.items : null; saveDraft(); viewBuilder(); } catch (err) { alert(`Could not read the settings file: ${err.message}`); }
  };
  const root = document.getElementById('bstep');
  root.addEventListener('input', onEdit);
  root.addEventListener('change', onEdit);
  root.addEventListener('click', onClick);
}

function onEdit(e) {
  const t = e.target; const c = B.cfg;
  if (t.dataset.bind) {
    let v = t.type === 'checkbox' ? t.checked : t.value;
    if (t.dataset.kind === 'num') v = v === '' ? undefined : Number(v);
    if (t.dataset.kind === 'ident' && e.type === 'change') v = ident(v);
    const old = getP(c, t.dataset.bind);
    if (t.dataset.bind.startsWith('prompts.') || t.dataset.kind !== 'ident' || e.type === 'change') setP(c, t.dataset.bind, v);
    if (t.dataset.bind === 'benchmark.name' && (!c.benchmark.id || c.benchmark.id === slug(old) || c.benchmark.id === 'my-benchmark')) { c.benchmark.id = slug(v); const idEl = document.querySelector('[data-bind="benchmark.id"]'); if (idEl) idEl.value = c.benchmark.id; }
    if (/^metrics\.\d+\.id$|^rubric\.criteria\.\d+\.id$/.test(t.dataset.bind) && e.type === 'change' && old !== v && c.aggregation.weights[old] !== undefined) { c.aggregation.weights[v] = c.aggregation.weights[old]; delete c.aggregation.weights[old]; }
    if (t.dataset.rerender && e.type === 'change') return rerender();
    return saveDraft();
  }
  if (t.dataset.of !== undefined && (e.type === 'change' || t.tagName === 'INPUT')) {
    const fields = schemaToFields(c.output.schema); const [i, j] = t.dataset.of.split('.').map(Number);
    const target = Number.isInteger(j) ? fields[i].sub[j] : fields[i];
    const k = t.dataset.k; let v = t.type === 'checkbox' ? t.checked : t.value;
    if (k === 'name') { if (e.type !== 'change') return; v = ident(v); }
    target[k] = v;
    if (k === 'kind' && v === 'items' && !target.sub) target.sub = [{ name: 'text', kind: 'text', required: true }];
    c.output.schema = fieldsToSchema(fields);
    if (k === 'kind' || k === 'name') return rerender();
    return saveDraft();
  }
  if (t.dataset.model !== undefined) {
    const lv = levels(c.space.factors.model).map((m) => (typeof m === 'object' ? { ...m } : { id: m }));
    const m = lv[Number(t.dataset.model)]; const [prov, ...rest] = String(m.id).split(':');
    if (t.dataset.k === 'provider') m.id = `${t.value}:${rest.join(':') || 'model'}`;
    else if (t.dataset.k === 'name') m.id = `${prov}:${t.value.trim()}`;
    else if (t.dataset.k === 'tier') { if (t.value) m.tier = t.value; else delete m.tier; }
    else if (t.dataset.k.startsWith('sup-')) { const ty = t.dataset.k.slice(4); const s = new Set(m.supports || ['text']); if (t.checked) s.add(ty); else s.delete(ty); m.supports = [...s]; }
    setLevels('model', lv);
    if (t.dataset.k === 'provider' && e.type === 'change') return rerender();
    return saveDraft();
  }
  if (t.dataset.prompt !== undefined) {
    const lv = levels(c.space.factors.prompt).map((p) => (typeof p === 'object' ? { ...p } : { id: p }));
    const p = lv[Number(t.dataset.prompt)];
    if (t.dataset.k === 'id') { if (e.type !== 'change') return; const nid = ident(t.value); if (nid !== p.id) { c.prompts[nid] = c.prompts[p.id] || ''; delete c.prompts[p.id]; (c.space.pinned || []).forEach((pin) => { if (pin.prompt === p.id) pin.prompt = nid; }); p.id = nid; setLevels('prompt', lv); return rerender(); } }
    else p.description = t.value;
    setLevels('prompt', lv); return saveDraft();
  }
  if (t.dataset.levels !== undefined) {
    if (e.type !== 'change') return;
    const name = t.dataset.levels; const old = levels(c.space.factors[name]);
    const vals = t.value.split(',').map((s) => s.trim()).filter(Boolean).map((s) => (name === 'temperature' && !Number.isNaN(Number(s)) ? Number(s) : s));
    setLevels(name, vals.map((v) => old.find((o) => String(lid(o)) === String(v)) ?? v));
    return rerender();
  }
  if (t.dataset.renameFactor !== undefined && e.type === 'change') {
    const old = t.dataset.renameFactor; const nn = ident(t.value);
    if (nn && nn !== old && !c.space.factors[nn]) { c.space.factors[nn] = c.space.factors[old]; delete c.space.factors[old]; }
    return rerender();
  }
  if (t.dataset.pin !== undefined) {
    const p = c.space.pinned[Number(t.dataset.pin)]; if (t.value) p[t.dataset.k] = t.value; else delete p[t.dataset.k]; return saveDraft();
  }
  if (t.dataset.scale !== undefined || t.dataset.range !== undefined) {
    const key = t.dataset.scale !== undefined ? 'scale' : 'range'; const m = c.metrics[Number(t.dataset.scale ?? t.dataset.range)];
    const arr = m[key] ? [...m[key]] : ['', '']; arr[Number(t.dataset.k)] = t.value === '' ? '' : Number(t.value);
    if (arr.every((x) => x === '')) delete m[key]; else m[key] = arr; return saveDraft();
  }
  if (t.dataset.cscale !== undefined) {
    if (e.type !== 'change') return;
    const cr = c.rubric.criteria[Number(t.dataset.cscale)]; const arr = [...(cr.scale || [1, 5])]; arr[Number(t.dataset.k)] = Number(t.value); cr.scale = arr; return rerender();
  }
  if (t.dataset.anchor !== undefined) {
    const cr = c.rubric.criteria[Number(t.dataset.anchor)]; cr.anchors = cr.anchors || {};
    if (t.value.trim()) cr.anchors[t.dataset.k] = t.value; else delete cr.anchors[t.dataset.k]; return saveDraft();
  }
  if (t.dataset.against !== undefined) {
    const m = c.metrics[Number(t.dataset.against)]; const s = new Set(m.against || []); if (t.checked) s.add(t.dataset.k); else s.delete(t.dataset.k); m.against = [...s]; return saveDraft();
  }
  if (t.dataset.csvlist) { setP(c, t.dataset.csvlist, t.value.split(',').map((s) => s.trim()).filter(Boolean)); return saveDraft(); }
  if (t.dataset.stratum !== undefined) { const s = new Set(c.inputs.strata); if (t.checked) s.add(t.dataset.stratum); else s.delete(t.dataset.stratum); c.inputs.strata = [...s]; return saveDraft(); }
  if (t.dataset.weight !== undefined) { c.aggregation.weights[t.dataset.weight] = Number(t.value) / 100; if (e.type === 'change') rerender(); else saveDraft(); return undefined; }
  if (t.dataset.csvRole !== undefined) { B.csv.roles[Number(t.dataset.csvRole)] = t.value; return undefined; }
  if (t.id === 'ir-on') { if (t.checked) { const num = schemaToFields(c.output.schema).find((f) => f.kind === 'integer' || f.kind === 'number'); c.output.item_range = { path: num ? num.name : '', min_field: 'min', max_field: 'max' }; } else delete c.output.item_range; return rerender(); }
  if (t.id === 'datafile' && e.type === 'change') return onDataFile(t.files[0]);
  if (t.id === 'mediafiles' && e.type === 'change') return onMediaFiles(t.files);
  return undefined;
}

async function onDataFile(file) {
  if (!file) return;
  const text = await readFile(file);
  try {
    if (/\.jsonl?$/i.test(file.name)) {
      const items = file.name.endsWith('.json') ? JSON.parse(text) : text.split(/\r?\n/).filter((l) => l.trim()).map((l, i) => { try { return JSON.parse(l); } catch (e) { throw new Error(`line ${i + 1}: ${e.message}`); } });
      B.items = items.map((it, n) => ({ id: String(it.id ?? `item_${n + 1}`), source: String(it.source ?? it.id ?? `item_${n + 1}`), strata: it.strata || {}, input: it.input || {}, reference: it.reference || {} }));
      relinkMedia(); B.csv = null; delete B.cfg.inputs.dataset;
    } else {
      const parsed = parseCsv(text);
      if (!parsed.header.length || !parsed.rows.length) throw new Error('the file has no rows');
      B.csv = { ...parsed, roles: parsed.header.map(guessRole) };
    }
    rerender();
  } catch (err) { alert(`Could not read ${file.name}: ${err.message}`); }
}

async function onMediaFiles(files) {
  for (const f of files) B.media[f.name] = await readFile(f, true);
  relinkMedia(); rerender();
}

async function onClick(e) {
  const t = e.target.closest('button'); if (!t) return;
  const c = B.cfg; const act = t.dataset.act;
  if (t.dataset.insert) { const ta = document.getElementById(t.dataset.target); const ins = `{{${t.dataset.insert}}}`; const s = ta.selectionStart ?? ta.value.length; ta.value = ta.value.slice(0, s) + ins + ta.value.slice(ta.selectionEnd ?? s); ta.dispatchEvent(new Event('input', { bubbles: true })); ta.focus(); return; }
  if (!act) return;
  e.preventDefault();
  const fields = () => schemaToFields(c.output.schema);
  switch (act) {
    case 'add-field': c.inputs.fields.push({ name: `input${c.inputs.fields.length + 1}`, type: 'text' }); break;
    case 'del-field': c.inputs.fields.splice(Number(t.dataset.i), 1); break;
    case 'clear-items': B.items = null; B.csv = null; break;
    case 'apply-csv': applyCsvMapping(); B.csv = null; break;
    case 'add-out': { const f = fields(); f.push({ name: `field${f.length + 1}`, kind: 'text', required: true }); c.output.schema = fieldsToSchema(f); break; }
    case 'add-sub': { const f = fields(); f[Number(t.dataset.i)].sub.push({ name: `part${f[Number(t.dataset.i)].sub.length + 1}`, kind: 'text', required: true }); c.output.schema = fieldsToSchema(f); break; }
    case 'del-out': { const f = fields(); const [i, j] = t.dataset.path.split('.').map(Number); if (Number.isInteger(j)) f[i].sub.splice(j, 1); else f.splice(i, 1); c.output.schema = fieldsToSchema(f); break; }
    case 'add-model': setLevels('model', [...levels(c.space.factors.model), { id: 'openai:gpt-4o-mini', supports: ['text', 'image'], tier: 'small' }]); break;
    case 'del-model': { const lv = levels(c.space.factors.model).slice(); lv.splice(Number(t.dataset.i), 1); setLevels('model', lv); break; }
    case 'add-prompt': { let n = levels(c.space.factors.prompt).length + 1; while (c.prompts[`prompt${n}`]) n++; const id = `prompt${n}`; c.space.factors.prompt = c.space.factors.prompt || { levels: [] }; setLevels('prompt', [...levels(c.space.factors.prompt), { id }]); c.prompts[id] = starterPrompt(); break; }
    case 'del-prompt': { const lv = levels(c.space.factors.prompt).slice(); const [p] = lv.splice(Number(t.dataset.i), 1); delete c.prompts[lid(p)]; if (lv.length) setLevels('prompt', lv); else { delete c.space.factors.prompt; } break; }
    case 'starter-prompt': { const lv = levels(c.space.factors.prompt); if (!lv.length) { c.space.factors.prompt = { levels: [{ id: 'default' }] }; c.prompts.default = starterPrompt(); } else c.prompts[lid(lv[0])] = starterPrompt(); break; }
    case 'add-factor': { let n = 1; while (c.space.factors[`setting${n}`]) n++; c.space.factors[`setting${n}`] = { levels: ['a', 'b'] }; break; }
    case 'del-factor': delete c.space.factors[t.dataset.k]; (c.space.pinned || []).forEach((p) => delete p[t.dataset.k]); break;
    case 'add-pin': c.space.pinned = [...(c.space.pinned || []), {}]; break;
    case 'del-pin': c.space.pinned.splice(Number(t.dataset.i), 1); break;
    case 'add-metric': { const type = document.getElementById('newmetric').value; let id = type; let n = 2; while (c.metrics.some((m) => m.id === id)) id = `${type}_${n++}`; const m = { id, type }; const paths = outputPaths(); if (type !== 'schema_valid') m.path = paths[0]; if (type === 'within_tolerance') m.tolerance = 0; c.metrics.push(m); if (type !== 'bias' && Object.keys(c.aggregation.weights).length) c.aggregation.weights[id] = 0.1; break; }
    case 'del-metric': { const [m] = c.metrics.splice(Number(t.dataset.i), 1); delete c.aggregation.weights[m.id]; break; }
    case 'add-crit': { let n = c.rubric.criteria.length + 1; while (c.rubric.criteria.some((x) => x.id === `criterion${n}`)) n++; c.rubric.criteria.push({ id: `criterion${n}`, description: '', scale: [1, 5], anchors: {} }); if (Object.keys(c.aggregation.weights).length) c.aggregation.weights[`criterion${n}`] = 0.1; break; }
    case 'tpl-crit': { const tp = CRITERIA_TEMPLATES.find((x) => x.id === t.dataset.id); if (!c.rubric.criteria.some((x) => x.id === tp.id)) { c.rubric.criteria.push({ ...JSON.parse(JSON.stringify(tp)), scale: [1, 5] }); if (Object.keys(c.aggregation.weights).length) c.aggregation.weights[tp.id] = 0.1; } break; }
    case 'del-crit': { const [cr] = c.rubric.criteria.splice(Number(t.dataset.i), 1); delete c.aggregation.weights[cr.id]; break; }
    case 'equal-weights': { const ids = weightIds(); c.aggregation.weights = Object.fromEntries(ids.map((k) => [k, Number((1 / ids.length).toFixed(3))])); break; }
    case 'validate': return doValidate();
    case 'prefilter': return doPrefilter();
    case 'download': return doDownload();
    case 'yaml': return doYaml();
    case 'launch': return doLaunch();
    default: return;
  }
  rerender();
}

function starterPrompt() {
  const c = B.cfg;
  const parts = c.inputs.fields.map((f) => (f.type === 'text' ? `${f.name.toUpperCase()}:\n{{${f.name}}}` : `(The ${f.type} "${f.name}" is attached.)`));
  return `${c.task.description || 'Complete the task.'}\n\n${parts.join('\n\n')}\n\n{{output_instructions}}\nReturn only JSON matching this schema:\n{{output_schema}}`;
}

/** Remove weights for things that no longer exist and drop empty optional values before sending. */
function cleanConfig() {
  const c = JSON.parse(JSON.stringify(B.cfg));
  const ids = new Set([...c.metrics.map((m) => m.id), ...c.rubric.criteria.map((x) => x.id)]);
  for (const k of Object.keys(c.aggregation.weights)) if (!ids.has(k) || !(c.aggregation.weights[k] > 0)) delete c.aggregation.weights[k];
  for (const m of c.metrics) { for (const k of Object.keys(m)) if (m[k] === '' || m[k] === undefined) delete m[k]; if (m.group_by === '') delete m.group_by; }
  c.space.pinned = (c.space.pinned || []).filter((p) => Object.keys(p).length);
  if (!c.space.pinned.length) delete c.space.pinned;
  return c;
}

function body() { return { config: cleanConfig(), items: B.items || undefined, example: B.items ? undefined : (B.example || undefined) }; }

async function doValidate() {
  const box = document.getElementById('bres');
  try {
    const v = await api('/api/config/validate', { method: 'POST', body: body() });
    box.innerHTML = `${v.ok ? '<div class="msg good">Everything needed is in place. You can preview the options or launch.</div>' : `<div class="msg bad"><b>Please fix these first:</b>\n${v.errors.map(esc).join('\n')}</div>`}
      ${v.warnings.length ? `<div class="msg warn"><b>Worth checking:</b><br>${v.warnings.map(esc).join('<br>')}</div>` : ''}
      ${v.space ? `<p class="small">${esc(v.space.sizeFormatted)} possible combinations.</p>` : ''}`;
    return v.ok;
  } catch (e) { box.innerHTML = `<div class="msg bad">${esc(e.message)}</div>`; return false; }
}

async function doPrefilter() {
  const box = document.getElementById('pfres');
  if (!(await doValidate())) return;
  box.innerHTML = '<p class="small">Working out which options to test…</p>';
  try {
    builder.prefilter = await api('/api/prefilter', { method: 'POST', body: body() });
    builder.selected = new Set(builder.prefilter.candidates.map((x) => x.id));
    drawPrefilter();
    box.insertAdjacentHTML('afterbegin', '<h3>Options that will be tested</h3><p class="small">Untick any you do not want before launching.</p>');
  } catch (e) { box.innerHTML = `<div class="msg bad">${esc(e.message)}</div>`; }
}

async function doDownload() {
  const { yaml } = await api('/api/config/yaml', { method: 'POST', body: { config: cleanConfig() } });
  const blob = new Blob([yaml], { type: 'text/yaml' }); const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `${B.cfg.benchmark.id || 'benchmark'}.yaml`; a.click(); URL.revokeObjectURL(a.href);
  if (B.items) {
    const blob2 = new Blob([B.items.map((i) => JSON.stringify(i)).join('\n') + '\n'], { type: 'application/x-ndjson' });
    const a2 = document.createElement('a'); a2.href = URL.createObjectURL(blob2); a2.download = `${B.cfg.benchmark.id || 'benchmark'}-data.jsonl`; a2.click(); URL.revokeObjectURL(a2.href);
  }
}

async function doYaml() {
  const box = document.getElementById('bres');
  const { yaml } = await api('/api/config/yaml', { method: 'POST', body: { config: cleanConfig() } });
  box.innerHTML = `<p class="small">This is the same benchmark written as a settings file. Experts can edit it here and apply the changes back to the form.</p>
    <textarea id="byaml" class="code" spellcheck="false">${esc(yaml)}</textarea><div class="row"><button id="bapply">Apply changes to the form</button></div>`;
  document.getElementById('bapply').onclick = async () => {
    try { const { config } = await api('/api/config/parse', { method: 'POST', body: { configText: document.getElementById('byaml').value } }); if (typeof config.inputs?.items === 'string') config.inputs.items = B.items || undefined; B.cfg = ensureShape(config); saveDraft(); viewBuilder(); } catch (e) { alert(`The YAML has an error: ${e.message}`); }
  };
}

async function doLaunch() {
  const out = document.getElementById('blaunch');
  if (!(await doValidate())) { out.innerHTML = '<div class="msg bad">Fix the problems above before launching.</div>'; return; }
  try {
    const candidates = builder.prefilter ? builder.prefilter.candidates.filter((x) => builder.selected.has(x.id)) : undefined;
    if (candidates && !candidates.length) throw new Error('Select at least one option to test.');
    const { runId } = await api('/api/runs', { method: 'POST', body: { ...body(), candidates, simulateHumans: document.getElementById('bsim').checked } });
    location.hash = `#/run/${runId}`;
  } catch (e) { out.innerHTML = `<div class="msg bad">${esc(e.message)}</div>`; }
}

window.viewBuilder = viewBuilder;
window.__builderInternals = { schemaToFields, fieldsToSchema, parseCsv, ensureShape };
