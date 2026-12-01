/**
 * Fit the Failure Forecast weights for a new election cycle.
 *
 *   npm run risk:train -- --csv data/history.csv --out risk-weights.json
 *   npm run risk:train -- --synthetic 2000          # dry run, prints only
 *
 * CSV columns: hist_late_opening_rate, bvas_failures_prior, flooded_prior,
 * distance_km, ward_pvc_coverage_pct, opened_late (label). One row per unit per
 * past election. Then set RISK_WEIGHTS_FILE=risk-weights.json and restart.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parseTrainingCsv, syntheticRows, trainRiskModel } from '../services/riskTraining.js';

const { values } = parseArgs({
  options: {
    csv: { type: 'string' },
    synthetic: { type: 'string' },
    out: { type: 'string' },
    epochs: { type: 'string' },
    l2: { type: 'string' },
  },
});

if (!values.csv && !values.synthetic) {
  console.error('Usage: train-risk --csv <file> [--out risk-weights.json] | --synthetic <n>');
  process.exit(1);
}

const rows = values.csv ? parseTrainingCsv(readFileSync(values.csv, 'utf8')) : syntheticRows(Number(values.synthetic));
const result = trainRiskModel(rows, {
  epochs: values.epochs ? Number(values.epochs) : undefined,
  l2: values.l2 ? Number(values.l2) : undefined,
});

console.log(`Rows: ${rows.length} (${rows.filter((r) => r.label).length} late)`);
console.table({ train: result.train, holdout: result.holdout, 'current weights on holdout': result.baselineHoldout });
console.log('Fitted weights:', result.weights);

if (result.holdout && result.baselineHoldout && result.holdout.auc < result.baselineHoldout.auc - 0.01) {
  console.warn('WARNING: fitted model ranks the holdout worse than the current weights. Check the data before using it.');
}

if (values.out) {
  if (!values.csv) {
    console.error('Refusing to write weights trained on synthetic data.');
    process.exit(1);
  }
  writeFileSync(
    values.out,
    JSON.stringify({ trainedAt: new Date().toISOString(), source: values.csv, rows: rows.length, metrics: { train: result.train, holdout: result.holdout }, weights: result.weights }, null, 2),
  );
  console.log(`Wrote ${values.out}. Set RISK_WEIGHTS_FILE=${values.out} and restart the API and worker.`);
}
