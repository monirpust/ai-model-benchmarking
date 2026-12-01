'use strict';
// Layer 7 for non-technical readers: a self-contained HTML report document with SVG charts
// and plain-language explanations generated from the run's results. Print it to PDF from
// any browser. No external assets: it can be emailed or archived as one file.
const { mean, quantile } = require('../util/stats');
const { rng } = require('../util/core');
const { levelId } = require('../space/space');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : '–');
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : '–');
const pct = (x) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : '–');
const big = (n) => { try { return BigInt(n).toLocaleString('en-US'); } catch (_) { return String(n); } };
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const BLUE = '#3b5bdb'; const GREY = '#868e96'; const LIGHT = '#e9ecef'; const GREEN = '#2b8a3e'; const ORANGE = '#e8590c'; const INK = '#1d2433';

const METRIC_PLAIN = {
  schema_valid: 'The model gave a usable answer in the required format.',
  count: 'The number of items produced was within the allowed range.',
  field_match: 'Share of answers that matched the reference key.',
  numeric_error: 'How far the model\'s numbers were from the reference (closer is better).',
  within_tolerance: 'Share of answers within the allowed distance of the reference.',
  qwk: 'Agreement with the reference marks, corrected for chance (1 = perfect, 0 = no better than chance).',
  grounding: 'How much of the output is supported by the input text.',
  distinct_ratio: 'How different the produced items are from each other (no repeats).',
  length: 'Whether the length of the output was within the expected range.',
  regex: 'Share of outputs following the required pattern.',
  enum_coverage: 'Share of expected categories that appeared.',
  bias: 'Average signed difference from the reference: above 0 means too generous, below 0 too harsh.',
};

function plainFailure(mode) {
  const m = String(mode).toLowerCase();
  if (m.startsWith('schema')) return 'Answer was in the wrong format (a required field was missing or invalid)';
  if (m.startsWith('unparseable')) return 'Reply could not be read (it was not in the required structured format)';
  if (m.startsWith('range')) return "Score was outside the question's allowed range";
  if (m.startsWith('provider')) return 'The AI service returned an error or was not configured';
  return mode;
}

function heat(v) {
  if (!Number.isFinite(v)) return { bg: '#f8f9fa', fg: GREY };
  const t = Math.max(0, Math.min(1, v));
  const mix = (a, b) => Math.round(a + (b - a) * t);
  const [r1, g1, b1] = [241, 243, 245]; const [r2, g2, b2] = [59, 91, 219];
  return { bg: `rgb(${mix(r1, r2)},${mix(g1, g2)},${mix(b1, b2)})`, fg: t > 0.55 ? '#fff' : INK };
}

/** Horizontal bars with optional interval whiskers. rows: {label, value, lo, hi, highlight, note} on 0..1. */
function barChart(rows, { width = 760, max = 1, threshold, thresholdLabel, valueFmt = f2 } = {}) {
  const left = 230; const right = 70; const rowH = 30; const top = 24; const plotW = width - left - right;
  const h = top + rows.length * rowH + 30;
  const X = (v) => left + (Math.max(0, Math.min(max, v)) / max) * plotW;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  let s = `<svg viewBox="0 0 ${width} ${h}" width="100%" role="img" aria-label="bar chart" font-family="system-ui,sans-serif" font-size="12">`;
  for (const t of ticks) s += `<line x1="${X(t)}" x2="${X(t)}" y1="${top - 6}" y2="${h - 24}" stroke="${LIGHT}"/><text x="${X(t)}" y="${h - 8}" text-anchor="middle" fill="${GREY}">${valueFmt(t)}</text>`;
  rows.forEach((r, i) => {
    const y = top + i * rowH;
    const col = r.highlight ? BLUE : '#adb5bd';
    s += `<text x="${left - 10}" y="${y + 18}" text-anchor="end" fill="${INK}">${esc(r.label)}</text>`;
    s += `<rect x="${left}" y="${y + 6}" width="${Math.max(1, X(r.value) - left)}" height="16" rx="3" fill="${col}" fill-opacity="${r.highlight ? 0.9 : 0.75}"/>`;
    if (Number.isFinite(r.lo) && Number.isFinite(r.hi)) s += `<line x1="${X(r.lo)}" x2="${X(r.hi)}" y1="${y + 14}" y2="${y + 14}" stroke="${INK}" stroke-width="1.5"/><line x1="${X(r.lo)}" x2="${X(r.lo)}" y1="${y + 9}" y2="${y + 19}" stroke="${INK}"/><line x1="${X(r.hi)}" x2="${X(r.hi)}" y1="${y + 9}" y2="${y + 19}" stroke="${INK}"/>`;
    s += `<text x="${Math.max(X(r.value), Number.isFinite(r.hi) ? X(r.hi) : 0) + 6}" y="${y + 18}" fill="${INK}" font-weight="600">${valueFmt(r.value)}${r.note ? ` <tspan font-weight="400" fill="${GREY}">${esc(r.note)}</tspan>` : ''}</text>`;
  });
  if (Number.isFinite(threshold)) s += `<line x1="${X(threshold)}" x2="${X(threshold)}" y1="${top - 10}" y2="${h - 24}" stroke="${ORANGE}" stroke-dasharray="4 3" stroke-width="1.5"/><text x="${X(threshold) + 4}" y="${top - 12}" fill="${ORANGE}">${esc(thresholdLabel || `threshold ${valueFmt(threshold)}`)}</text>`;
  return s + '</svg>';
}

/** Paired horizontal bars per row (two series), with a threshold line. */
function pairedBars(rows, series, { width = 760, threshold, thresholdLabel } = {}) {
  const left = 200; const right = 60; const rowH = 46; const top = 40; const plotW = width - left - right;
  const h = top + rows.length * rowH + 28;
  const X = (v) => left + Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0)) * plotW;
  const cols = [BLUE, '#91a7ff'];
  let s = `<svg viewBox="0 0 ${width} ${h}" width="100%" role="img" aria-label="agreement chart" font-family="system-ui,sans-serif" font-size="12">`;
  series.forEach((name, j) => { s += `<rect x="${left + j * 190}" y="6" width="12" height="12" rx="2" fill="${cols[j]}"/><text x="${left + j * 190 + 18}" y="16" fill="${INK}">${esc(name)}</text>`; });
  for (const t of [0, 0.2, 0.4, 0.6, 0.8, 1]) s += `<line x1="${X(t)}" x2="${X(t)}" y1="${top - 6}" y2="${h - 24}" stroke="${LIGHT}"/><text x="${X(t)}" y="${h - 8}" text-anchor="middle" fill="${GREY}">${t.toFixed(1)}</text>`;
  rows.forEach((r, i) => {
    const y = top + i * rowH;
    s += `<text x="${left - 10}" y="${y + 22}" text-anchor="end" fill="${INK}">${esc(r.label)}</text>`;
    r.values.forEach((v, j) => {
      const yy = y + 4 + j * 18;
      s += `<rect x="${left}" y="${yy}" width="${Math.max(1, X(v) - left)}" height="14" rx="3" fill="${cols[j]}"/><text x="${X(v) + 6}" y="${yy + 11}" fill="${INK}">${Number.isFinite(v) ? v.toFixed(2) : 'not enough data'}</text>`;
    });
  });
  if (Number.isFinite(threshold)) s += `<line x1="${X(threshold)}" x2="${X(threshold)}" y1="${top - 6}" y2="${h - 24}" stroke="${ORANGE}" stroke-dasharray="4 3" stroke-width="1.5"/><line x1="${left + 2 * 190}" x2="${left + 2 * 190 + 14}" y1="12" y2="12" stroke="${ORANGE}" stroke-dasharray="4 3" stroke-width="1.5"/><text x="${left + 2 * 190 + 20}" y="16" fill="${ORANGE}">${esc(thresholdLabel)}</text>`;
  return s + '</svg>';
}

/** Diverging bars around zero (for bias). */
function divergingBars(rows, { width = 760, span } = {}) {
  const left = 230; const right = 60; const rowH = 28; const top = 22; const plotW = width - left - right;
  const m = span || Math.max(0.5, ...rows.map((r) => Math.abs(r.value || 0))) * 1.15;
  const X = (v) => left + ((v + m) / (2 * m)) * plotW;
  const h = top + rows.length * rowH + 30;
  let s = `<svg viewBox="0 0 ${width} ${h}" width="100%" role="img" aria-label="bias chart" font-family="system-ui,sans-serif" font-size="12">`;
  s += `<text x="${X(-m)}" y="14" fill="${GREY}">too harsh</text><text x="${X(m)}" y="14" text-anchor="end" fill="${GREY}">too generous</text>`;
  s += `<line x1="${X(0)}" x2="${X(0)}" y1="${top - 4}" y2="${h - 24}" stroke="${INK}"/>`;
  rows.forEach((r, i) => {
    const y = top + i * rowH; const v = r.value || 0;
    s += `<text x="${left - 10}" y="${y + 17}" text-anchor="end" fill="${INK}">${esc(r.label)}</text>`;
    s += `<rect x="${Math.min(X(0), X(v))}" y="${y + 5}" width="${Math.max(1, Math.abs(X(v) - X(0)))}" height="15" rx="3" fill="${v >= 0 ? ORANGE : BLUE}" fill-opacity="0.8"/>`;
    s += `<text x="${v >= 0 ? X(v) + 6 : X(v) - 6}" y="${y + 17}" text-anchor="${v >= 0 ? 'start' : 'end'}" fill="${INK}">${v >= 0 ? '+' : ''}${v.toFixed(2)}</text>`;
  });
  s += `<text x="${X(0)}" y="${h - 8}" text-anchor="middle" fill="${GREY}">0 = no systematic difference</text>`;
  return s + '</svg>';
}

/** Funnel of option counts on a log scale. */
function funnel(stages, { width = 760 } = {}) {
  const vals = stages.map((s) => Math.max(1, Number(s.value)));
  const maxL = Math.log10(Math.max(...vals)) || 1;
  const rowH = 54; const h = stages.length * rowH + 10;
  let s = `<svg viewBox="0 0 ${width} ${h}" width="100%" role="img" aria-label="funnel" font-family="system-ui,sans-serif" font-size="13">`;
  stages.forEach((st, i) => {
    const w = Math.max(70, ((Math.log10(vals[i]) + 0.3) / (maxL + 0.3)) * (width - 330));
    const x = (width - 290 - w) / 2; const y = i * rowH + 6;
    s += `<rect x="${x}" y="${y}" width="${w}" height="40" rx="6" fill="${i === stages.length - 1 ? BLUE : '#91a7ff'}"/>`;
    s += `<text x="${x + w / 2}" y="${y + 26}" text-anchor="middle" fill="#fff" font-weight="700">${esc(big(st.value))}</text>`;
    s += `<text x="${width - 280}" y="${y + 18}" fill="${INK}" font-weight="600">${esc(st.label)}</text><text x="${width - 280}" y="${y + 34}" fill="${GREY}" font-size="12">${esc(st.sub || '')}</text>`;
  });
  return s + '</svg>';
}

function heatTable(rowsLabel, rows, cols, cell) {
  return `<table class="heat"><thead><tr><th>${esc(rowsLabel)}</th>${cols.map((c) => `<th class="c">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${
    rows.map((r) => `<tr><td><b>${esc(r.label)}</b>${r.sub ? `<div class="sub">${esc(r.sub)}</div>` : ''}</td>${cols.map((c) => { const v = cell(r, c); const k = heat(v); return `<td class="c" style="background:${k.bg};color:${k.fg}">${f2(v)}</td>`; }).join('')}</tr>`).join('')
  }</tbody></table>`;
}

/** Bootstrap CI of a mean over groups (e.g. per-question kappas). */
function groupMeanCI(values, seed = 1, B = 2000) {
  const v = values.filter(Number.isFinite);
  if (v.length < 2) return [NaN, NaN];
  const rand = rng(seed); const stats = [];
  for (let b = 0; b < B; b++) { let s = 0; for (let i = 0; i < v.length; i++) s += v[Math.floor(rand() * v.length)]; stats.push(s / v.length); }
  stats.sort((a, b) => a - b);
  return [quantile(stats, 0.025), quantile(stats, 0.975)];
}

function renderReportDocument({ cfg, report, status }) {
  const agg = report.aggregation; const cal = report.calibration; const lb = agg.leaderboard;
  const varying = lb.length ? Object.keys(lb[0].choice).filter((k) => new Set(lb.map((x) => JSON.stringify(x.choice[k]))).size > 1) : [];
  const fixed = lb.length ? Object.keys(lb[0].choice).filter((k) => !varying.includes(k)) : [];
  const nameOf = (x) => `Option ${LETTERS[lb.indexOf(x)] || lb.indexOf(x) + 1}`;
  const descOf = (x) => varying.map((k) => `${k}: ${levelId(x.choice[k])}`).join(' · ');
  const metricDef = Object.fromEntries((cfg.metrics || []).map((m) => [m.id, m]));
  const critDef = Object.fromEntries(((cfg.rubric && cfg.rubric.criteria) || []).map((c) => [c.id, c]));
  const plainOf = (id) => (critDef[id] ? critDef[id].description : (metricDef[id]?.description || METRIC_PLAIN[metricDef[id]?.type] || id));
  const tied = lb.filter((x) => x.tiedWithLeader);
  const leader = lb[0];
  const simulated = report.human.simulated;
  const provisional = Object.values(cal.scoreSource || {}).some((s) => s.provisional);
  const date = new Date(report.generatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

  // ---------- plain-language answer ----------
  let answer;
  if (!leader) answer = 'No options were tested.';
  else if (tied.length > 1) answer = `${tied.length} options performed equally well within the precision of this test: ${tied.map(nameOf).join(', ')}. The data cannot separate them, so choose among them on cost, speed or convenience.`;
  else answer = `${nameOf(leader)} performed best, ahead of every other option by more than the minimum difference that matters (${agg.tests?.length ? `gap ≥ ${cfg.aggregation.min_meaningful_gap}` : ''}).`;
  if (agg.sensitivity && !agg.sensitivity.stable && tied.length === 1) answer += ' However, the winner changes if the importance weights are adjusted slightly, so treat this result with caution.';

  const css = `body{font:15px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:${INK};max-width:900px;margin:0 auto;padding:32px 28px;background:#fff}
  h1{font-size:28px;margin:0 0 6px}h2{font-size:21px;margin:36px 0 8px;padding-top:8px;border-top:2px solid ${LIGHT}}h3{font-size:16px;margin:18px 0 6px}
  .muted{color:${GREY};font-size:13px}.answer{background:#edf2ff;border-left:5px solid ${BLUE};padding:14px 18px;font-size:17px;margin:18px 0;border-radius:0}
  .warn{background:#fff4e6;border-left:5px solid ${ORANGE};padding:10px 14px;margin:10px 0;border-radius:0}
  .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:14px 0}.card{background:#f8f9fa;border-radius:8px;padding:10px 12px}.card b{display:block;font-size:22px}
  table{width:100%;border-collapse:collapse;font-size:13.5px;margin:8px 0}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid ${LIGHT};vertical-align:top}th{font-size:12px;color:${GREY};text-transform:uppercase;letter-spacing:.03em}
  td.c,th.c{text-align:center}.heat td.c{font-weight:600}.sub{font-size:12px;color:${GREY};font-weight:400}
  .what{background:#f8f9fa;border-radius:8px;padding:10px 14px;margin:10px 0}.what>b:first-child{display:block;margin-bottom:2px}
  .pill{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;font-weight:600}.ok{background:#d3f9d8;color:${GREEN}}.no{background:#ffe8cc;color:${ORANGE}}.diag{background:${LIGHT};color:${GREY}}
  .toolbar{position:sticky;top:0;background:#fff;padding:8px 0;margin-bottom:8px;border-bottom:1px solid ${LIGHT}}button{font:inherit;padding:6px 14px;border-radius:8px;border:1px solid ${BLUE};background:${BLUE};color:#fff;cursor:pointer}
  @media print{.toolbar{display:none}h2{break-before:page;border-top:none}body{padding:0}}`;

  let html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(report.benchmark.name)} – benchmark report</title><style>${css}</style></head><body>
  <div class="toolbar"><button onclick="window.print()">Print or save as PDF</button> <span class="muted">This report is one self-contained file. You can email or archive it.</span></div>
  <div class="muted">Benchmark report · ${esc(date)}</div>
  <h1>${esc(report.benchmark.name)}</h1>
  <div class="muted">Version ${esc(report.benchmark.version)} · run ${esc(status?.runId || '')}</div>
  <p><b>Question this benchmark answers:</b> ${esc(report.benchmark.decision)}</p>
  <div class="answer"><b>Answer.</b> ${esc(answer)}</div>
  ${simulated ? '<div class="warn"><b>Demo data.</b> The human ratings in this run were simulated by the software. Do not report them as real human evaluation.</div>' : ''}
  ${provisional ? '<div class="warn"><b>Provisional.</b> Human evaluation is not complete yet, so the automatic judge has not been fully checked against people. Results may change as more ratings arrive.</div>' : ''}
  <div class="cards">
    <div class="card"><b>${esc(big(report.prefilter.originalSize))}</b>possible set-ups</div>
    <div class="card"><b>${lb.length}</b>set-ups tested</div>
    <div class="card"><b>${report.dataset.testItems}</b>test items</div>
    <div class="card"><b>${report.human.completed}/${report.human.sampled}</b>items checked by people</div>
    <div class="card"><b>${leader ? f2(leader.overall) : '–'}</b>best overall score (0–1)</div>
  </div>
  <div class="what"><b>How to read this report</b>Each tested set-up is called an "Option" (A, B, C…). Scores run from 0 (worst) to 1 (best). Bars show each option's score; the thin black line across a bar shows the range the true score probably lies in (95% confidence). When two ranges overlap a lot, the options cannot be told apart. Every option was tested on the same items, without knowing which option produced which answer.</div>`;

  // ---------- 1. ranking ----------
  html += `<h2>1. Which option is best?</h2>
  <p>Overall score for each option, combining all checks with the importance weights decided before the test. Highlighted bars are the options statistically tied for first place.</p>
  ${barChart(lb.map((x) => ({ label: nameOf(x), value: x.overall, lo: x.ci[0], hi: x.ci[1], highlight: x.tiedWithLeader, note: x.failureRate > 0.2 ? `${pct(x.failureRate)} unusable answers` : '' })))}
  <table><thead><tr><th>Option</th><th>What is different about it</th><th class="c">Overall</th><th class="c">Likely range</th><th class="c">Unusable answers</th><th class="c">Rank</th></tr></thead><tbody>
  ${lb.map((x) => `<tr><td><b>${nameOf(x)}</b> <span class="muted">${esc(x.blind)}</span></td><td>${esc(descOf(x)) || '–'}</td><td class="c"><b>${f2(x.overall)}</b></td><td class="c">${f2(x.ci[0])}–${f2(x.ci[1])}</td><td class="c">${pct(x.failureRate)}</td><td class="c">${x.rank}${x.tiedWithLeader && tied.length > 1 ? ' (tie)' : ''}</td></tr>`).join('')}
  </tbody></table>
  ${fixed.length ? `<p class="muted">Kept the same for every option: ${fixed.map((k) => `${esc(k)} = ${esc(levelId(lb[0].choice[k]))}`).join(' · ')}.</p>` : ''}
  <div class="what"><b>What this means</b>${tied.length > 1
    ? `The top ${tied.length} options differ by less than ${cfg.aggregation.min_meaningful_gap} points, or the difference is not statistically reliable. Reporting one of them as "the winner" would overstate the evidence.`
    : `${leader ? nameOf(leader) : 'The leader'} is ahead by a margin larger than the pre-agreed minimum (${cfg.aggregation.min_meaningful_gap}), and the difference holds up statistically.`}
    ${agg.sensitivity ? (agg.sensitivity.stable ? ' The ranking stays the same when the importance weights are changed slightly.' : ` Changing some importance weights slightly changes the leader (${agg.sensitivity.flips.length} case(s)), so the order at the top depends on how much each check matters.`) : ''}</div>`;

  // ---------- 2. strengths ----------
  const top = lb.slice(0, Math.min(6, lb.length));
  html += `<h2>2. What each option is good at</h2>
  <p>Score on each individual check (0–1, darker = better). The weight shows how much each check counts towards the overall score.</p>
  ${heatTable('Check', agg.components.map((c) => ({ id: c.id, label: `${c.id} (weight ${c.weight.toFixed(2)})`, sub: plainOf(c.id) })), top.map((x) => ({ x, label: nameOf(x) })), (r, c) => c.x.components[r.id])}
  <div class="what"><b>What this means</b><ul>${agg.components.map((c) => {
    const best = top.slice().sort((a, b) => (b.components[c.id] ?? -1) - (a.components[c.id] ?? -1))[0];
    const worst = top.slice().sort((a, b) => (a.components[c.id] ?? 2) - (b.components[c.id] ?? 2))[0];
    return `<li><b>${esc(c.id)}</b>: best is ${best ? nameOf(best) : '–'} (${f2(best?.components[c.id])}); lowest among those shown is ${worst ? nameOf(worst) : '–'} (${f2(worst?.components[c.id])}).</li>`;
  }).join('')}</ul></div>`;

  // ---------- 3. published comparison ----------
  const ref = cfg.reference_results;
  if (ref && ref.metric) {
    const mid = ref.metric;
    const pinnedIds = new Set(report.prefilter.pinned || []);
    const baseline = lb.find((x) => pinnedIds.has(x.candidateId));
    const best = lb.slice().sort((a, b) => (b.components[mid] ?? -1) - (a.components[mid] ?? -1))[0];
    const ciFor = (x) => groupMeanCI(Object.values(x?.groupDetails?.[mid] || {}).map((g) => g.kappa));
    const rows = [{ label: 'Published result', value: ref.overall, highlight: false, note: '' }];
    if (baseline) { const c = ciFor(baseline); rows.push({ label: `Paper's set-up (${nameOf(baseline)})`, value: baseline.components[mid], lo: c[0], hi: c[1], highlight: true }); }
    if (best && best !== baseline) { const c = ciFor(best); rows.push({ label: `Best found (${nameOf(best)})`, value: best.components[mid], lo: c[0], hi: c[1], highlight: true }); }
    const bci = baseline ? ciFor(baseline) : [NaN, NaN];
    const verdict = !baseline ? 'The paper\'s own set-up was not tested in this run (it may have been skipped because its provider has no API key), so a direct replication check is not possible.'
      : (Number.isFinite(bci[0]) && ref.overall >= bci[0] && ref.overall <= bci[1]) ? `The published value (${f3(ref.overall)}) lies inside the likely range of our run of the paper's set-up (${f3(bci[0])}–${f3(bci[1])}): <b>the published result is reproduced</b>.`
        : baseline.components[mid] > ref.overall ? `Our run of the paper's set-up scored higher (${f3(baseline.components[mid])}) than published (${f3(ref.overall)}).` : `Our run of the paper's set-up scored lower (${f3(baseline.components[mid])}) than published (${f3(ref.overall)}). Likely causes: a different model version, different sample of items, or different example answers.`;
    const groups = Object.keys(ref.groups || {});
    const mockUsed = lb.some((x) => String(levelId(x.choice.model)).startsWith('mock:'));
    html += `<h2>3. Comparison with the published study</h2>
    ${mockUsed ? '<div class="warn"><b>Demonstration only.</b> Some options use simulated (mock) models and/or demo data, so this comparison only shows how the report works. Run with real models and the real dataset before drawing conclusions.</div>' : ''}
    <p>${esc(ref.label || 'Published result')}. Measure compared: <b>${esc(mid)}</b> — ${esc(plainOf(mid))}</p>
    ${barChart(rows, { valueFmt: f3 })}
    <div class="what"><b>What this means</b>${verdict}${best && baseline && best !== baseline ? ` The best set-up found by the search (${nameOf(best)}) reached ${f3(best.components[mid])}, ${best.components[mid] - baseline.components[mid] >= 0 ? 'above' : 'below'} the paper's set-up by ${f3(Math.abs(best.components[mid] - baseline.components[mid]))}.` : ''}</div>
    ${groups.length ? `<h3>Per group</h3><table><thead><tr><th>Group</th><th class="c">Published</th>${baseline ? `<th class="c">Paper's set-up (ours)</th>` : ''}${best && best !== baseline ? `<th class="c">Best found (ours)</th>` : ''}</tr></thead><tbody>${groups.map((g) => `<tr><td>${esc(g)}</td><td class="c">${f3(ref.groups[g])}</td>${baseline ? `<td class="c">${f3(baseline.groupDetails?.[mid]?.[g]?.kappa)}</td>` : ''}${best && best !== baseline ? `<td class="c">${f3(best.groupDetails?.[mid]?.[g]?.kappa)}</td>` : ''}</tr>`).join('')}</tbody></table><p class="muted">"–" means this group was not in the data used for this run.</p>` : ''}`;
  }

  // ---------- 4. funnel ----------
  const n = ref ? 4 : 3;
  html += `<h2>${n}. How the options were narrowed down</h2>
  <p>Testing every possible combination of settings would have been far too expensive, so an automatic planner first removed settings that did not fit the task. The planner never saw the test answers or results.</p>
  ${funnel([
    { value: report.prefilter.originalSize, label: 'All possible set-ups', sub: 'every combination of settings' },
    { value: report.prefilter.prunedSize, label: 'After removing poor fits', sub: 'unsuitable settings dropped' },
    { value: report.prefilter.candidates, label: 'Tested', sub: (report.prefilter.pinned || []).length ? `includes ${(report.prefilter.pinned || []).length} baseline(s) always kept` : 'selected for testing' },
  ])}
  <table><thead><tr><th>Setting</th><th>Why the planner kept what it kept</th></tr></thead><tbody>${Object.entries(report.prefilter.rationale || {}).map(([k, v]) => `<tr><td><b>${esc(k)}</b></td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>`;

  // ---------- 5. trust ----------
  const crit = Object.keys(cal.scoreSource || {});
  html += `<h2>${n + 1}. Can we trust the scores?</h2>
  <p>Quality checks that need judgement were scored by an AI judge on every answer and by people on a sample. Before the AI judge's scores are used, they are compared with the people's scores. Agreement is shown from 0 (none beyond chance) to 1 (perfect); the dashed line is the minimum required.</p>
  ${crit.length ? pairedBars(crit.map((k) => ({ label: k, values: [cal.humanHuman[k]?.kappa, cal.judgeHuman[k]?.kappa] })), ['People agree with each other', 'AI judge agrees with people'], { threshold: cfg.calibration.judge_human_threshold, thresholdLabel: `minimum ${cfg.calibration.judge_human_threshold}` }) : '<p class="muted">No judgement-based checks in this benchmark.</p>'}
  ${crit.length ? `<table><thead><tr><th>Check</th><th>Whose scores were used</th><th>Why</th></tr></thead><tbody>${crit.map((k) => {
    const s = cal.scoreSource[k]; const hh = cal.humanHuman[k]; const jh = cal.judgeHuman[k];
    const why = s.provisional ? 'Not enough human ratings yet; AI judge used for now.'
      : !hh.reliable ? `People disagreed with each other (${f2(hh.kappa)}), so the description of this check needs to be made clearer before trusting any scores.`
        : jh.ok ? `The AI judge agreed well with people (${f2(jh.kappa)}).` : `The AI judge did not agree well enough with people (${f2(jh.kappa)}), so people's scores were used instead.`;
    return `<tr><td><b>${esc(k)}</b><div class="sub">${esc(plainOf(k))}</div></td><td><span class="pill ${s.source === 'judge' && !s.provisional ? 'ok' : 'no'}">${s.source === 'judge' ? 'AI judge' : 'People'}${s.provisional ? ' (provisional)' : ''}</span></td><td>${esc(why)}</td></tr>`;
  }).join('')}</tbody></table>` : ''}
  <h3>Automatic checks</h3>
  <table><thead><tr><th>Check</th><th>Status</th><th>Meaning</th></tr></thead><tbody>${Object.entries(cal.metricStatus || {}).map(([k, s]) => `<tr><td><b>${esc(k)}</b><div class="sub">${esc(plainOf(k))}</div></td><td><span class="pill ${s.diagnostic ? 'diag' : s.included ? 'ok' : 'no'}">${s.diagnostic ? 'for information' : s.included ? 'counted' : 'not counted'}</span></td><td>${esc(s.diagnostic ? 'Shown for information; does not affect the ranking.' : s.included ? (s.provisional ? 'Counted for now; not yet checked against people.' : 'Counted in the overall score.') : 'Removed from the score because it did not match what people judged.')}</td></tr>`).join('')}</tbody></table>
  ${(cal.warnings || []).map((w) => `<div class="warn">${esc(w)}</div>`).join('')}
  ${(cal.loopBacks || []).length ? `<div class="warn"><b>Action needed.</b><ul>${cal.loopBacks.map((l) => `<li>${esc(l.criterion)}: ${esc(l.action)}</li>`).join('')}</ul></div>` : ''}`;

  // ---------- 6. groups ----------
  const strataKeys = lb.length ? Object.keys(lb[0].strata || {}) : [];
  if (strataKeys.length) {
    html += `<h2>${n + 2}. Results by group</h2><p>Overall score for each group of test items. Use this to see whether an option is strong everywhere or only on some kinds of items.</p>`;
    for (const sk of strataKeys) {
      const vals = Object.keys(lb[0].strata[sk]).sort();
      html += `<h3>By ${esc(sk)}</h3>${heatTable(sk, vals.map((v) => ({ id: v, label: v })), top.map((x) => ({ x, label: nameOf(x) })), (r, c) => c.x.strata[sk][r.id])}`;
    }
  }

  // ---------- 7. errors ----------
  const biasId = (cfg.metrics || []).find((m) => m.type === 'bias')?.id;
  html += `<h2>${n + (strataKeys.length ? 3 : 2)}. Mistakes and failures</h2>
  <p>Share of answers that could not be used (wrong format, out of range, or no answer). Unusable answers count as zero in the scores; they are never ignored.</p>
  ${barChart(lb.map((x) => ({ label: nameOf(x), value: x.failureRate, highlight: x.failureRate > 0.1 })), { valueFmt: pct })}
  ${report.errorAnalysis.failureModes.length ? `<table><thead><tr><th>Type of failure</th><th class="c">Count</th></tr></thead><tbody>${report.errorAnalysis.failureModes.map((f) => `<tr><td>${esc(plainFailure(f.mode))}</td><td class="c">${f.count}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No unusable answers.</p>'}
  ${biasId ? `<h3>Too generous or too harsh?</h3><p>${esc(plainOf(biasId))}</p>${divergingBars(lb.map((x) => ({ label: nameOf(x), value: x.diagnostics?.[biasId] })))}` : ''}`;

  // ---------- cost ----------
  if (lb.some((x) => x.costUsd > 0)) {
    html += `<h3>Cost</h3><table><thead><tr><th>Option</th><th class="c">Overall</th><th class="c">Cost per item (USD)</th><th class="c">Average response time</th></tr></thead><tbody>${lb.map((x) => `<tr><td>${nameOf(x)}</td><td class="c">${f2(x.overall)}</td><td class="c">$${x.costPerItem.toFixed(4)}</td><td class="c">${(x.meanLatencyMs / 1000).toFixed(1)} s</td></tr>`).join('')}</tbody></table>`;
  }

  // ---------- method & glossary ----------
  html += `<h2>How this benchmark was run</h2>
  <ol>
    <li><b>Rules fixed first.</b> The question, the checks, their importance weights and the pass thresholds were written down and locked before any test.</li>
    <li><b>Same test items for everyone.</b> ${report.dataset.testItems} items from ${report.dataset.sources.test} sources were frozen with a digital fingerprint.</li>
    <li><b>Options narrowed down.</b> From ${big(report.prefilter.originalSize)} possible set-ups to ${report.prefilter.candidates}, as explained above.</li>
    <li><b>Answers collected.</b> Each option answered every item ${cfg.run.repeats} time(s). Option names were hidden from everyone who scored them.</li>
    <li><b>Three kinds of scoring.</b> Automatic checks on every answer; an AI judge on every answer; people on a sample (two junior reviewers per item, with a senior reviewer settling disagreements).</li>
    <li><b>Trust check.</b> The AI judge and automatic checks were compared with people's scores; anything that did not match was not used.</li>
    <li><b>Fair ranking.</b> Scores were combined with the locked weights, with likely ranges and tie detection.</li>
  </ol>
  <table><thead><tr><th>Setting</th><th>Value</th></tr></thead><tbody>
    <tr><td>Importance weights</td><td>${agg.components.map((c) => `${esc(c.id)} ${c.weight.toFixed(2)}`).join(' · ')}</td></tr>
    <tr><td>Smallest difference that counts</td><td>${cfg.aggregation.min_meaningful_gap} points</td></tr>
    <tr><td>Minimum agreement to trust a judge</td><td>${cfg.calibration.judge_human_threshold}</td></tr>
    <tr><td>Fingerprints</td><td class="muted">settings ${esc((report.hashes.config || '').slice(0, 16))} · data ${esc((report.hashes.dataset || '').slice(0, 16))}</td></tr>
  </tbody></table>
  <h2>Glossary</h2>
  <table><tbody>
    <tr><td><b>Option</b></td><td>One complete set-up being tested (a model plus its settings).</td></tr>
    <tr><td><b>Overall score</b></td><td>Weighted combination of all checks, from 0 to 1.</td></tr>
    <tr><td><b>Likely range (95% confidence)</b></td><td>The range the true score probably lies in, given the number of test items. Wider ranges mean less certainty.</td></tr>
    <tr><td><b>Tie</b></td><td>Options whose scores are too close to tell apart with this data.</td></tr>
    <tr><td><b>Agreement (kappa)</b></td><td>How often two scorers agree, after removing agreement expected by chance. Above about 0.6 is generally considered good.</td></tr>
    <tr><td><b>AI judge</b></td><td>An AI model that scores answers using the same written criteria as people.</td></tr>
    <tr><td><b>Junior / senior reviewer</b></td><td>People who check a sample of answers; the senior reviewer decides when juniors disagree.</td></tr>
  </tbody></table>
  <p class="muted">Generated by GenBench ${esc(report.genbenchVersion || '')} on ${esc(date)}.</p></body></html>`;
  return html;
}

module.exports = { renderReportDocument, barChart, groupMeanCI };
