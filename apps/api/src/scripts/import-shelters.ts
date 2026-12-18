/**
 * npm run import:shelters -w @alaav/api -- ../../data/shelters.csv
 * Validates the CSV and replaces data/shelters.delhi.demo.json (the dataset the demo reset loads).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { rowsToShelters } from './shelterCsv.js';

const input = process.argv[2];
if (!input) {
  console.error('Usage: npm run import:shelters -w @alaav/api -- <path/to/shelters.csv>');
  process.exit(2);
}
const { shelters, errors } = rowsToShelters(readFileSync(resolve(input), 'utf8'));
for (const e of errors) console.error('  ✗ ' + e);
if (shelters.length === 0) {
  console.error('No valid rows — nothing written.');
  process.exit(1);
}
const out = resolve(import.meta.dirname, '../../../../data/shelters.delhi.demo.json');
writeFileSync(
  out,
  JSON.stringify(
    {
      _note: `Imported ${new Date().toISOString().slice(0, 10)} from ${input}. Names, codes and capacities from DUSIB public night-shelter pages; free-bed counts are simulated unless the CSV supplied them.`,
      shelters,
    },
    null,
    1,
  ),
);
console.log(`Wrote ${shelters.length} shelters to ${out}${errors.length ? ` (${errors.length} rows skipped)` : ''}. Re-run the tests, then deploy.`);
