// The two Stryker plugins of the family's mutation gate, which the vendored configuration
// (stryker.mjs beside this file) adds to a tool's own (docs/adr/0010-the-family-mutation-gate.md).
//
// - The ignorer `mutation-shard` keeps a shard to the mutants its plan dealt it. MUTATION_SHARD_FILE
//   names the shard's share; without it, as in any other run, it ignores nothing. A mutant it
//   ignores is reported as Ignored with the reason "mutation-shard: dealt to another shard", which
//   the report drops: another shard runs it.
// - The reporter `mutation-plan` writes Stryker's own plan in the plan job's dry run, and stops the
//   run before any mutant runs. MUTATION_PLAN_OUT names the file; without it, as in a shard, it
//   does nothing. The plan holds each mutant's estimated time if it survived (`netTime`: the dry
//   run's time of the tests that cover it, or of every test for a static mutant), which is what
//   the plan deals the shards by, and the dry run's overhead, which each static mutant pays again
//   in a fresh worker. Stryker makes the plan only after its dry run, and only in a run that would
//   go on to test mutants, so this is a dry run that also says what each mutant costs.

import fs from 'node:fs';
import { PluginKind, declareValuePlugin } from '@stryker-mutator/api/plugin';
import { PLAN_OUT_ENV, PLAN_REPORTER, SHARD_FILE_ENV, SHARD_IGNORER, fromApi, shardIgnorer } from './lib.mjs';

const root = process.cwd();
const shardFile = process.env[SHARD_FILE_ENV];
const share = shardFile ? JSON.parse(fs.readFileSync(shardFile, 'utf8')) : undefined;
const planOut = process.env[PLAN_OUT_ENV];

/** The plan reporter: `out` names the file it writes, and `stop` ends the run once it has. */
export function planReporter(out, stop) {
  let timing;
  return {
    onDryRunCompleted(event) {
      timing = { net: event.timing.net, overhead: event.timing.overhead, tests: event.result.tests.length };
    },
    onMutationTestingPlanReady(event) {
      if (!out) return;
      const mutants = event.mutantPlans.map((p) => ({
        ...fromApi(root, p.mutant),
        plan: p.plan,
        netTime: typeof p.netTime === 'number' ? p.netTime : 0,
        static: p.mutant.static === true,
        tests: p.runOptions?.testFilter === undefined ? null : p.runOptions.testFilter.length,
      }));
      fs.writeFileSync(out, `${JSON.stringify({ complete: true, timing: timing ?? null, mutants })}\n`);
      stop();
    },
  };
}

// Stryker answers SIGTERM by disposing of its workers and exiting with 143; the plan job reads the
// file, not the status.
const stop = () => process.kill(process.pid, 'SIGTERM');

export const strykerPlugins = [
  declareValuePlugin(PluginKind.Ignore, SHARD_IGNORER, shardIgnorer(root, share)),
  declareValuePlugin(PluginKind.Reporter, PLAN_REPORTER, planReporter(planOut, stop)),
];
