// @ts-check
/**
 * Mutation testing configuration.
 *
 * Coverage says a line ran; mutation testing says a line's behaviour is
 * actually pinned down by an assertion. For a tool whose whole premise is
 * "assertions that really catch drift", that distinction is the product.
 *
 * spec-core's ADR-0010 is the family's gate, which runs Stryker with this
 * configuration and its own plugins on top; docs/adr/0003-mutation-testing.md
 * has what it replaced here, and why vitest was held on 4 until Stryker's
 * runner read 5.
 *
 * @type {import('@stryker-mutator/api/core').PartialStrykerOptions}
 */
export default {
  packageManager: 'npm',
  testRunner: 'vitest',

  // The e2e suite is excluded: it spawns `node bin/spec-guard.js`, which loads
  // the built dist/ rather than the mutated source, so it can never kill a
  // mutant and would only add process-spawn time to every run.
  //
  // `related: false` runs the whole suite in the initial test run, where
  // vitest's default runs only the test files that import a mutated file. The
  // family's workflow hands each run of Stryker a few ranges of a few files (a
  // pull request's changed lines, or one shard's share of every mutant), and
  // "related" would then depend on which files a run holds: a test that
  // reaches a file other than through its imports could drop out of one run
  // and not out of another. Coverage still narrows each mutant to the tests
  // that reach it, and the configuration runs a mutant's quickest test files
  // first.
  vitest: { configFile: 'vitest.mutation.config.ts', related: false },

  // perTest is what makes this practical: ~12 relevant tests per mutant
  // instead of all 248.
  coverageAnalysis: 'perTest',

  // types.ts is type-only and index.ts is pure re-exports: nothing to mutate.
  // src/vendor is spec-core's copy, measured by spec-core's own sweep under a
  // higher gate; mutating it here would pad or dilute this score with code this
  // repository does not own, and a fix would have to be made there anyway
  // (ADR-0015). The family's plan lists its mutants by these patterns, read
  // from the configuration of a pull request's merge base.
  mutate: ['src/**/*.ts', '!src/types.ts', '!src/index.ts', '!src/vendor/**'],

  // Stryker's sandbox rewrites relative paths in a tsconfig that reaches
  // outside the project. Ours does not (no external `extends` or
  // `references`), and the rewriter calls ts.parseConfigFileTextToJson, which
  // TypeScript 7's native port no longer exposes. Pointing it at a file that
  // is not part of the project makes that step a no-op.
  tsconfigFile: 'tsconfig.stryker-noop.json',

  // Stryker prepends "// @ts-nocheck" to every file it copies, because a
  // mutant can easily produce a type error. Its default glob covers tests/ as
  // well, which rewrites the fixture codebase and shifts every line number the
  // suite asserts on. Only the mutated sources need it, and they all sit
  // directly in src: the copy of spec-core below it is verified by hash, and
  // a prepended line fails tests/vendor.test.ts in every sandbox.
  disableTypeChecks: 'src/*.ts',

  reporters: ['html', 'clear-text', 'progress'],
  htmlReporter: { fileName: 'reports/mutation/index.html' },
  clearTextReporter: { allowColor: false, maxTestsToLog: 0 },

  // A mutant that hangs is a real detection when Stryker's hit counter ends
  // it, and not when this clock does (spec-core's ADR-0010): a loop that no
  // longer ends runs until the hit limit, a count that is the same on any
  // runner. Every other Timeout is this clock's, `timeoutFactor` (1.5) times
  // the covering tests' own time plus this, and fails the gate. Under the old
  // sweeps Stryker counted every Timeout a kill, and the clock was a dial that
  // set the score: dropping it from 60s to 15s moved 220 mutants from
  // "survived" to "timed out" and lifted the score from 88.76% to 94.48%
  // without adding a single test (ADR-0003). 60s is roughly five times the
  // whole suite, so reaching it means a mutant hangs, and it sits above the
  // mutation suite's own bound on a test and a hook, 30 seconds in
  // vitest.mutation.config.ts: a mutant that leaves a test waiting on what
  // never comes fails that test, a kill, before the clock ends the mutant.
  // tests/mutation-order.test.ts holds the two bounds in that order.
  timeoutMS: 60000,
  // No concurrency here: the family's workflow runs four mutants at once, one
  // to each of the hosted runner's four cores (`--concurrency 4`), and any
  // other run is left to Stryker, which sizes it to the host.
  // The score is reported and never a gate: a pull request fails on a mutant
  // of a line it changed that is undetected and unexplained, and the weekly
  // run on one new against mutation-baseline.json (spec-core's ADR-0010;
  // ADR-0003, amended 2026-12-06). The family's plan refuses a `break`. The
  // last `break`, 97, stood under a measured 97.65% whose 101 survivors were
  // each run through a behavioural fingerprint (ADR-0003).
  thresholds: { high: 98, low: 95, break: null },
};
