# Changelog

## 1.1.0 (2026-12-01)

All changes are additive: configs written for 1.0.0 produce the same results.

### For non-technical users
- **Benchmark builder** (web app, "New benchmark"): an 8-step form to set up a benchmark with no
  YAML: upload a CSV/TSV/JSONL file and say what each column is, attach images or audio, describe the
  expected answer, choose models/prompts/variations, add automatic checks, write quality criteria
  with examples per score level, set up judges and reviewers, and set weights with sliders.
  The YAML editor remains available as an advanced view, and settings files can be opened and downloaded.
- **Report document**: every run produces a self-contained, printable report with charts and
  plain-language explanations (winner and ties, strengths per check, comparison with a published
  study, how options were narrowed down, whether the AI judge can be trusted, results by group,
  failures, too generous/harsh). Open it from the run page, or `genbench report <runId> --html out.html`.

### Framework (general capabilities, added while replicating Jiang & Bosch 2024)
- `qwk` metric: `group_by` computes kappa separately per group (e.g. per question) and averages.
- `output.item_range`: per-item allowed range read from each item's reference values.
- `bias` metric: signed difference from the reference, reported for information only.
- `space.pinned`: configurations that are always tested (e.g. a published baseline);
  skipped with a warning if their provider has no API key.
- `reference_results`: published numbers shown next to ours in the report.
- Run rows now include per-group metric details and diagnostics (mean raw metric values).

### Adapters and examples
- `scripts/import_asap.js`: ASAP-SAS to GenBench items, reproducing the paper's sampling, leakage-safe
  scored examples, and the human-human ceiling.
- `examples/asap-sas`: replication config (synthetic demo data included).

## 1.0.0 (2026-11-23)
- Initial release: configuration-driven eight-layer benchmarking, LLM pre-filter, three scoring lanes,
  two-tier human evaluation, calibration, statistical aggregation, web UI, CLI.
