# ASAP-SAS replication (Jiang & Bosch, 2024)

Replicates *Short answer scoring with GPT-4* (Jiang & Bosch, ACM Learning@Scale 2024), which
reported a mean quadratic weighted kappa (QWK) of 0.677 over the 10 ASAP-SAS questions.

`data/demo_items.jsonl` is **synthetic** (two invented questions, generated from
`test/fixtures/asap_synthetic.tsv`) so the example runs out of the box. It is not ASAP data.

## Run the real replication

1. Accept the competition rules and download ASAP-SAS from Kaggle
   (https://kaggle.com/competitions/asap-sas). Keep the data private; do not commit it.
2. Copy `questions.template.json` to `questions.json` and paste each question's prompt text,
   scoring rubric and score range (check the ranges against the official rubric documents).
3. Build the items (reproduces the paper's sampling: 100 random responses per question, topped
   up to at least 10 per score level; scored examples come only from responses outside the sample):

   ```bash
   node scripts/import_asap.js --train /path/to/train.tsv --questions examples/asap-sas/questions.json \
        --out examples/asap-sas/data/items.jsonl
   ```

   If the paper's exact response IDs are available, pass them with `--ids ids.json`.
   The script also writes `data/ceiling.json` with the human-human QWK (Score1 vs Score2).
4. In `config.yaml` (or in the web builder) set `inputs.dataset: data/items.jsonl`, add API keys
   in `.env`, and run. The paper's configuration is pinned, so it is always tested.
5. Open the run's **report document**: section 3 compares our results with the paper's.
