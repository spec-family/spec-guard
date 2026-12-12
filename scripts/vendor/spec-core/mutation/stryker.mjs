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
//   replaces; the score never breaks a run;
// - in a shard's confirm pass alone, when MUTATION_CONFIRM_FILE names the first pass's report less
//   the mutants to rerun: an incremental run from that file, so Stryker reruns exactly those among
//   the same mutants placed, and its JSON report apart from the first pass's (confirm.mjs). No
//   other run is incremental;
// - Stryker's clock, `timeoutMS` and `timeoutFactor`, times MUTATION_LIMIT_FACTOR where it is
//   set, as each tool's vitest.mutation.config.ts multiplies a test's own limit by it: four in the
//   confirm pass, and unset, one, in every other run.
//
//   npx --no-install stryker run scripts/vendor/spec-core/mutation/stryker.mjs
//
// A tool's own `npx --no-install stryker run` reads its own configuration and none of this.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CONFIG_FILE,
  CONFIRM_FILE_ENV,
  CONFIRM_REPORT,
  FIRST_REPORT,
  MUTATE_FILE_ENV,
  PLAN_REPORTER,
  SHARD_IGNORER,
  STRYKER_TIMEOUT_FACTOR,
  STRYKER_TIMEOUT_MS,
  limitFactor,
} from './lib.mjs';

const { default: base } = await import(pathToFileURL(path.join(process.cwd(), CONFIG_FILE)).href);

const mutateFile = process.env[MUTATE_FILE_ENV];
const confirmFile = process.env[CONFIRM_FILE_ENV] || undefined;
const factor = limitFactor(process.env);

export default {
  ...base,
  ...(mutateFile ? { mutate: JSON.parse(fs.readFileSync(mutateFile, 'utf8')) } : {}),
  appendPlugins: [...(base.appendPlugins ?? []), fileURLToPath(new URL('./plugins.mjs', import.meta.url))],
  ignorers: [SHARD_IGNORER],
  reporters: ['json', 'clear-text', 'progress', PLAN_REPORTER],
  jsonReporter: { fileName: confirmFile ? CONFIRM_REPORT : FIRST_REPORT },
  clearTextReporter: { ...(base.clearTextReporter ?? {}), allowColor: false, maxTestsToLog: 0, reportScoreTable: true },
  thresholds: { ...(base.thresholds ?? { high: 80, low: 60 }), break: null },
  incremental: confirmFile !== undefined,
  ...(confirmFile ? { incrementalFile: confirmFile } : {}),
  timeoutMS: (base.timeoutMS ?? STRYKER_TIMEOUT_MS) * factor,
  timeoutFactor: (base.timeoutFactor ?? STRYKER_TIMEOUT_FACTOR) * factor,
};
