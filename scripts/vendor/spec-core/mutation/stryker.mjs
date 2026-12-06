// The Stryker configuration every run of the family's mutation gate uses: the tool's own
// stryker.config.mjs, in the directory Stryker runs in, the tool's root, with what the gate needs
// on top
// (docs/adr/0010-the-family-mutation-gate.md):
//
// - the two plugins beside this file, the shard ignorer and the plan reporter, and the ignorer
//   alone (the tool's configuration may name none, which the plan checks);
// - `mutate` from the JSON array of patterns MUTATION_MUTATE_FILE names, when it names one: a
//   shard's ranges can pass the length the kernel allows one argument;
// - the JSON report where the workflow collects it, and no HTML report, which the merged report
//   replaces; the score never breaks a run, and no run is incremental.
//
//   npx --no-install stryker run scripts/vendor/spec-core/mutation/stryker.mjs
//
// A tool's own `npx --no-install stryker run` reads its own configuration and none of this.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONFIG_FILE, MUTATE_FILE_ENV, PLAN_REPORTER, SHARD_IGNORER } from './lib.mjs';

const { default: base } = await import(pathToFileURL(path.join(process.cwd(), CONFIG_FILE)).href);

const mutateFile = process.env[MUTATE_FILE_ENV];

export default {
  ...base,
  ...(mutateFile ? { mutate: JSON.parse(fs.readFileSync(mutateFile, 'utf8')) } : {}),
  appendPlugins: [...(base.appendPlugins ?? []), fileURLToPath(new URL('./plugins.mjs', import.meta.url))],
  ignorers: [SHARD_IGNORER],
  reporters: ['json', 'clear-text', 'progress', PLAN_REPORTER],
  jsonReporter: { fileName: 'reports/mutation-run/mutation.json' },
  clearTextReporter: { ...(base.clearTextReporter ?? {}), allowColor: false, maxTestsToLog: 0, reportScoreTable: true },
  thresholds: { ...(base.thresholds ?? { high: 80, low: 60 }), break: null },
  incremental: false,
};
