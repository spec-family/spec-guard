// The shared parts of the family's mutation gate (spec-core's docs/rules/mutation-gate.md): the
// identity of a Stryker mutant across a listing, a plan and a report; the rules a configuration
// and a comment are held to; the listing itself; the scope of a run; the pieces and the shards;
// the ignorer that keeps a shard to its share; the outcomes, the worker crashes a full run's
// baseline may hold, the baseline and the merged report.
//
// Ported from unbound-logic/logic-spec's scripts/mutation/lib.mjs (main 198f4e6), which runs
// Stryker's command runner with coverage off. The tools run the vitest runner with perTest
// coverage, so a mutant's cost is its own (Stryker's estimate, read in the dry run), NoCoverage is
// a real outcome, and a Timeout is one of two kinds: Stryker's hit counter, which stops a mutant
// that loops in synchronous code where vitest's own test timeout cannot, and the clock.
//
// The report needs none of Stryker's packages, so this module imports them only when a listing
// or a pattern match is asked for. Nothing here reads the environment but what its caller passes.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** The reason the shard ignorer gives a mutant that the plan dealt to another shard. */
export const SHARD_IGNORE_REASON = 'mutation-shard: dealt to another shard';
/** The ignorer's name, which the vendored Stryker configuration adds. */
export const SHARD_IGNORER = 'mutation-shard';
/** The reporter that writes Stryker's plan in the plan job's dry run. */
export const PLAN_REPORTER = 'mutation-plan';
/** The environment variable that names a shard's share for the ignorer. */
export const SHARD_FILE_ENV = 'MUTATION_SHARD_FILE';
/** The environment variable that names the file the plan reporter writes, and so turns it on. */
export const PLAN_OUT_ENV = 'MUTATION_PLAN_OUT';
/** The environment variable that names a JSON array of Stryker `mutate` patterns for a run. */
export const MUTATE_FILE_ENV = 'MUTATION_MUTATE_FILE';
/** The most shards a run takes: the organization runs 60 jobs at once, and five repositories share them. */
export const MAX_SHARDS = 16;
/** The time the plan gives one shard's mutants, in minutes, if every one of them survived. */
export const SHARD_MINUTES = 30;
/** The mutants a shard runs at once: a public repository's hosted runner has four vCPUs. */
export const CONCURRENCY = 4;
/**
 * The most mutants a piece dealt whole may hold. Small pieces spread a costly region over the
 * shards; logic-spec once dealt one function's 1,180 mutants whole to one shard.
 */
export const PIECE_LIMIT = 16;
/** Stryker 10's mutator names, which a comment may name. */
export const MUTATOR_NAMES = [
  'ArithmeticOperator',
  'ArrayDeclaration',
  'ArrowFunction',
  'AssignmentOperator',
  'BlockStatement',
  'BooleanLiteral',
  'CallExpression',
  'ConditionalExpression',
  'EqualityOperator',
  'LogicalOperator',
  'MethodExpression',
  'ObjectLiteral',
  'OptionalChaining',
  'Regex',
  'StringLiteral',
  'UnaryOperator',
  'UpdateOperator',
];

/**
 * The reason Stryker's test runners give a Timeout that its hit counter called: a mutant that ran
 * more than a hundred times as often as the dry run ran its code (`determineHitLimitReached` in
 * @stryker-mutator/api). It counts, it does not time, so it calls the same mutant the same way on
 * any runner, and it is the only way a mutant that loops in synchronous code ends under vitest.
 */
export const HIT_LIMIT_REASON = /^Hit limit reached \(\d+\/\d+\)$/;

/** Whether a Timeout is the hit counter's (`hit-limit`), counted as caught, or the clock's (`clock`), never caught. */
export function timeoutKind(m) {
  return m.status === 'Timeout' && typeof m.reason === 'string' && HIT_LIMIT_REASON.test(m.reason) ? 'hit-limit' : 'clock';
}

/**
 * The reasons Stryker gives a mutant whose test runner died under it twice, an allowlist of three.
 * Each starts with Stryker's retry's `ERROR_MESSAGE` (dist/src/test-runner/retry-rejected-decorator.js
 * in @stryker-mutator/core), then the last error as @stryker-mutator/util's errorToString writes it:
 *
 * - `child process`: a ChildProcessCrashedError (dist/src/child-proxy/child-process-proxy.js),
 *   Stryker's own child process gone, with a positive exit code and no signal, or code null and the
 *   signal the system killed it with, as for memory. Its output follows, free text. This is the
 *   crash the family has recorded: vitest's worker exits between two of its tasks, vitest emits
 *   "Worker exited unexpectedly" with nothing listening, and that kills the child with code 1.
 * - `vitest worker`: vitest's own error for that exit ("Worker exited unexpectedly", in vitest's
 *   dist), as Stryker writes a run that rejects with it: the child's errorToString inside a
 *   StrykerError, so `Error: Error: `. A positive exit code or a signal, one of vitest's runner
 *   states, and the files it ran.
 * - `out of memory`: Stryker's OutOfMemoryError (dist/src/child-proxy/out-of-memory-error.js), a
 *   child whose output says the heap ran out, whose message is `Process ` and nothing else.
 *
 * An exit code of 0 is a process that ended as it meant to, and no crash. Each pattern is anchored
 * at the start and holds every word of its template, so a "Test runner crashed" over any other
 * error, a suite that did not load, is no crash.
 *
 * They are written here, not read from Stryker's and vitest's files when a report runs, because the
 * report job installs no package (.github/workflows/mutation.yml). tests/mutation-gate.test.ts makes
 * each message from its template as the installed packages hold it, holds these patterns to them,
 * and holds Stryker to 10.1.1 and vitest to 5.1.2, so an upgrade that changes a template fails there.
 */
export const WORKER_CRASH_REASONS = Object.freeze({
  'child process':
    /^Test runner crashed\. Tried twice to restart it without any luck\. Last time the error message was: Error: Child process \[pid \d+\] exited unexpectedly with exit code (?:[1-9]\d* \(without signal\)|null \(SIG[A-Z0-9]+\))\./,
  'vitest worker':
    /^Test runner crashed\. Tried twice to restart it without any luck\. Last time the error message was: Error: Error: Worker exited unexpectedly with (?:exit code [1-9]\d*|signal SIG[A-Z0-9]+) during (?:idle|starting|started|start_failure|stopping|stopped) state(?: while running test files? [^\n]+)?\n/,
  'out of memory': /^Test runner crashed\. Tried twice to restart it without any luck\. Last time the error message was: Error: Process \n/,
});

/**
 * Which of WORKER_CRASH_REASONS a mutant's reason is, where it is a RuntimeError, or undefined. A
 * full run's baseline may hold such a mutant as kind `crash`; the pull request's gate fails it as
 * every error, since a crash says nothing of a verdict.
 */
export function workerCrash(m) {
  if (m.status !== 'RuntimeError' || typeof m.reason !== 'string') return undefined;
  return Object.keys(WORKER_CRASH_REASONS).find((name) => WORKER_CRASH_REASONS[name].test(m.reason));
}

/** Whether a mutant ended because its worker crashed, as workerCrash reads its reason. */
export function isWorkerCrash(m) {
  return workerCrash(m) !== undefined;
}

// --------------------------------------------------------------------------------- time stops

// A verdict on time alone is a question, not an answer (dev-method 1.8.0, mutation-testing part 1;
// [[stops-on-time-are-rerun]]). A full run ends a few mutants on
// Stryker's clock, a different few each run, though each dies within a second when it runs alone:
// how long a run takes depends on the runner, on the three mutants beside it and on which worker
// it lands in. So a shard reruns each of its time stops before it reports, alone, in the same
// instrumented code, with every limit four times wider, and the rerun's result is the mutant's.

/** The environment variable that names the confirm pass's incremental file, set only in that pass. */
export const CONFIRM_FILE_ENV = 'MUTATION_CONFIRM_FILE';
/** The environment variable that multiplies every time limit: Stryker's clock here, a test's in each tool's vitest.mutation.config.ts. */
export const LIMIT_FACTOR_ENV = 'MUTATION_LIMIT_FACTOR';
/** How much wider the confirm pass makes every limit, as `CONFIRM_FACTOR` in .github/workflows/mutation.yml: dev-method's example. */
export const CONFIRM_FACTOR = 4;
/** The mutants the confirm pass runs at once, as `CONFIRM_CONCURRENCY` in the workflow: one, so no rerun shares the runner. */
export const CONFIRM_CONCURRENCY = 1;
/** Where a shard's first pass writes Stryker's JSON report, relative to the tool's root. */
export const FIRST_REPORT = 'reports/mutation-run/mutation.json';
/** Where the confirm pass writes its own, so the first pass's stays until the two are merged. */
export const CONFIRM_REPORT = 'reports/mutation-confirm/mutation.json';
/** Stryker's defaults, which a tool's configuration may leave unset. */
export const STRYKER_TIMEOUT_MS = 5000;
export const STRYKER_TIMEOUT_FACTOR = 1.5;

/**
 * vitest's message for a test or a hook stopped by its own limit (`run.*.js` in vitest's dist),
 * which Stryker's vitest runner reports as Killed with that message as the reason: a failed test,
 * whatever failed it (`convertTaskStateToTestStatus` in @stryker-mutator/vitest-runner,
 * `toMutantRunResult` in @stryker-mutator/api). tests/mutation-gate.test.ts holds it to the
 * template in the installed vitest.
 */
export const TIME_LIMIT_REASON = /^(?:Test|Hook) timed out in \d+ms\b/;

/** The factor every time limit is multiplied by, from the environment: a whole number from 1, and 1 where none is set. */
export function limitFactor(env) {
  const value = env[LIMIT_FACTOR_ENV];
  if (value === undefined || value === '') return 1;
  if (!/^[1-9]\d{0,2}$/.test(value)) throw new Error(`${LIMIT_FACTOR_ENV} must be a whole number from 1 to 999, and is ${JSON.stringify(value)}`);
  return Number(value);
}

/** Whether a mutant was killed by a test's or a hook's own time limit, with no assertion failing. */
export function isTimeLimitKill(m) {
  return m.status === 'Killed' && typeof m.reason === 'string' && TIME_LIMIT_REASON.test(m.reason);
}

/**
 * Whether a shard's first pass leaves a mutant to confirm: a Timeout of the clock, which would fail
 * the gate or stand undetected, and a kill on a test's time limit of a mutant a precise
 * equivalence comment names, which would refute the comment. The other kills on a time limit stay
 * kills, unconfirmed and listed: they change no verdict, and rerunning each at four times its
 * limit would cost about an hour of a harness run.
 */
export function toConfirm(m, equivalentKeys) {
  return (m.status === 'Timeout' && timeoutKind(m) === 'clock') || (isTimeLimitKill(m) && equivalentKeys.has(mutantKey(m)));
}

/**
 * What a Killed mutant's kill rests on: `assertion`; `test limit`, a test's own limit and no
 * assertion, unconfirmed; `rerun`, a time stop of the first pass that the rerun killed by an
 * assertion; `confirmed-time`, one the rerun stopped on a limit four times wider. Undefined for
 * every other status.
 */
export function killEvidence(m) {
  if (m.status !== 'Killed') return undefined;
  const timed = isTimeLimitKill(m);
  if (m.confirm?.outcome === 'rerun') return timed ? 'confirmed-time' : 'rerun';
  return timed ? 'test limit' : 'assertion';
}

/** A Stryker JSON report's mutants, each with its file's name, by mutantKey. */
function reportMutants(report) {
  const byKey = new Map();
  for (const [name, entry] of Object.entries(report.files ?? {})) {
    for (const raw of entry.mutants ?? []) byKey.set(mutantKey(fromReport(name, raw)), { name, raw });
  }
  return byKey;
}

/**
 * The confirm set of a shard's first-pass report: the key of each mutant to confirm, with its
 * first result. `equivalentKeys` holds the mutantKey of each mutant a precise comment names.
 */
export function confirmSet(report, equivalentKeys) {
  const set = [];
  for (const [key, { name, raw }] of reportMutants(report)) {
    const m = fromReport(name, raw);
    if (m.status !== 'Ignored' && toConfirm(m, equivalentKeys)) set.push({ key, status: m.status, reason: m.reason ?? null });
  }
  return set.sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * The first pass's report less the mutants of `keys`, as the confirm pass's incremental file:
 * Stryker reuses the result of every mutant it finds there and runs each it does not, so the
 * confirm pass runs exactly those, among the same mutants placed in the same code. An ignorer
 * could not narrow it: Stryker places no mutant an ignorer ignores, which would change the code.
 */
export function withoutMutants(report, keys) {
  const drop = new Set(keys);
  const files = {};
  for (const [name, entry] of Object.entries(report.files ?? {})) {
    files[name] = { ...entry, mutants: (entry.mutants ?? []).filter((raw) => !drop.has(mutantKey(fromReport(name, raw)))) };
  }
  return { ...report, files };
}

/**
 * The shard's report with each confirmed mutant's result taken from the confirm pass, marked with
 * its first result. A mutant the confirm pass left no result for (it was stopped at its step's
 * limit, failed, or left the mutant Pending) keeps its first result, marked `unfinished`: the
 * confirm pass turns a time stop into a verdict or leaves it as it was, and never hides one. A
 * result taken from the confirm pass names its tests as the shard's report lists them.
 */
export function mergeConfirmed(first, second, set, factor) {
  const rerun = second ? reportMutants(second) : new Map();
  const tests = second ? confirmedTests(first, second) : undefined;
  const renamed = (ids) => (Array.isArray(ids) ? ids.map((id) => tests.ids.get(id) ?? id) : ids);
  const wanted = new Map(set.map((s) => [s.key, s]));
  const files = {};
  for (const [name, entry] of Object.entries(first.files ?? {})) {
    files[name] = {
      ...entry,
      mutants: (entry.mutants ?? []).map((raw) => {
        const key = mutantKey(fromReport(name, raw));
        if (!wanted.has(key)) return raw;
        const firstResult = { status: raw.status, statusReason: raw.statusReason ?? null };
        const again = rerun.get(key)?.raw;
        if (!again || again.status === 'Pending' || again.status === 'Ignored') return { ...raw, confirm: { first: firstResult, factor, outcome: 'unfinished' } };
        return { ...again, id: raw.id, coveredBy: renamed(again.coveredBy), killedBy: renamed(again.killedBy), confirm: { first: firstResult, factor, outcome: 'rerun' } };
      }),
    };
  }
  return { ...first, files, ...(tests ? { testFiles: tests.testFiles } : {}) };
}

/**
 * The first pass's tests, and for each of the confirm pass's test ids the id that test has among
 * them. Stryker numbers tests afresh in every run, so one id may stand for two tests in the two
 * reports; a test is the same by testKey. One the first pass does not list is added under an id no
 * test has. Two tests with one key are left for the report to refuse, as mergeTests does.
 */
function confirmedTests(first, second) {
  const testFiles = {};
  const known = new Map();
  const taken = new Set();
  for (const [file, entry] of Object.entries(first.testFiles ?? {})) {
    testFiles[file] = { ...entry, tests: [...(entry.tests ?? [])] };
    for (const test of testFiles[file].tests) {
      known.set(testKey(file, test), test.id);
      taken.add(test.id);
    }
  }
  const ids = new Map();
  let next = 0;
  for (const [file, entry] of Object.entries(second.testFiles ?? {})) {
    for (const test of entry.tests ?? []) {
      let id = known.get(testKey(file, test));
      if (id === undefined) {
        while (taken.has(String(next))) next += 1;
        id = String(next);
        taken.add(id);
        testFiles[file] ??= { ...entry, tests: [] };
        testFiles[file].tests.push({ ...test, id });
      }
      ids.set(test.id, id);
    }
  }
  return { testFiles, ids };
}

// ---------------------------------------------------------------------------------- locations

// A location is { file, sl, sc, el, ec }: lines from 1 and columns from 0, as Babel's node.loc and
// Stryker's --mutate ranges read them. Stryker's API counts lines from 0; its JSON report counts
// columns from 1.

/** A path relative to `root`, with forward slashes. */
export function relative(root, file) {
  return path.relative(root, path.resolve(root, file)).split(path.sep).join('/');
}

/** The location and identity of a mutant from Stryker's API: the instrumenter's, or a plan's. */
export function fromApi(root, m) {
  return {
    file: relative(root, m.fileName),
    sl: m.location.start.line + 1,
    sc: m.location.start.column,
    el: m.location.end.line + 1,
    ec: m.location.end.column,
    mutator: m.mutatorName,
    replacement: m.replacement,
    status: m.status,
    reason: m.statusReason,
  };
}

/** The location and identity of a mutant from Stryker's JSON report. */
export function fromReport(file, m) {
  return {
    file,
    sl: m.location.start.line,
    sc: m.location.start.column - 1,
    el: m.location.end.line,
    ec: m.location.end.column - 1,
    mutator: m.mutatorName,
    replacement: m.replacement,
    status: m.status,
    reason: m.statusReason,
    // A shard's confirm pass marks the mutants it reran, with their first result (mergeConfirmed).
    ...(m.confirm === undefined ? {} : { confirm: m.confirm }),
  };
}

/** A location as a --mutate range, and as the key of its group. */
export const locKey = (l) => `${l.file}:${l.sl}:${l.sc}-${l.el}:${l.ec}`;
/** A mutant's identity: its location, mutator and replacement. */
export const mutantKey = (m) => `${locKey(m)} ${m.mutator} ${JSON.stringify(m.replacement)}`;

const notAfter = (al, ac, bl, bc) => al < bl || (al === bl && ac <= bc);
/** Whether location `inner` lies within `outer`, as Stryker decides it for a --mutate range. */
export function within(inner, outer) {
  return notAfter(outer.sl, outer.sc, inner.sl, inner.sc) && notAfter(inner.el, inner.ec, outer.el, outer.ec);
}
/** Whether two locations share any position. */
export function overlaps(a, b) {
  return notAfter(a.sl, a.sc, b.el, b.ec) && notAfter(b.sl, b.sc, a.el, a.ec);
}

// ----------------------------------------------------------------------------- configuration

/** The Stryker configuration file every tool keeps at its root. */
export const CONFIG_FILE = 'stryker.config.mjs';

/**
 * What a tool's Stryker configuration may not hold, one message a breach. An exclusion of a
 * mutator, an ignorer, `ignoreStatic` or the incremental file would leave mutants out of a run
 * where no comment beside a line says so; the vendored configuration adds the one ignorer, the
 * shard's. A `break` would gate on the score, which is reported, never a gate.
 */
export function configProblems(config) {
  const problems = [];
  if (!Array.isArray(config.mutate) || config.mutate.length === 0 || !config.mutate.every((p) => typeof p === 'string')) problems.push('mutate must list the patterns of the files to mutate');
  if ((config.mutator?.excludedMutations ?? []).length > 0) problems.push('mutator.excludedMutations must be empty: an equivalent mutant gets a comment beside its line');
  if ((config.ignorers ?? []).length > 0) problems.push('ignorers must be unset: the vendored configuration adds the shard ignorer alone');
  if (config.ignoreStatic) problems.push('ignoreStatic must be off');
  if (config.incremental || config.incrementalFile !== undefined) problems.push('incremental must be off: every run mutates its whole scope');
  if (config.thresholds?.break !== undefined && config.thresholds.break !== null) problems.push('thresholds.break must be null: the score is reported, never a gate');
  if (config.coverageAnalysis !== undefined && config.coverageAnalysis !== 'perTest') problems.push('coverageAnalysis must be perTest, as the plan estimates each mutant by the tests that cover it');
  return problems;
}

/** A Stryker configuration module's default export. */
export async function loadConfig(file) {
  const module = await import(`${pathToFileURL(path.resolve(file)).href}?t=${Date.now()}`);
  return module.default;
}

/**
 * The Stryker configuration as it stood at `commit`, which the plan lists a pull request's mutants
 * with, so that a pull request cannot widen an exclusion to leave out the code it changes. It is
 * read from git into a directory of its own and imported there, so it may import nothing beside it.
 */
export async function loadConfigAt(root, commit) {
  let text;
  try {
    text = execFileSync('git', ['show', `${commit}:${CONFIG_FILE}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    throw new Error(`${commit.slice(0, 12)} has no ${CONFIG_FILE}`);
  }
  if (/^\s*import\s[^;]*from\s*['"]\.{1,2}\//m.test(text)) throw new Error(`${CONFIG_FILE} at ${commit.slice(0, 12)} imports a file beside it, which the plan cannot read from git`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mutation-config-'));
  const file = path.join(dir, CONFIG_FILE);
  fs.writeFileSync(file, text);
  try {
    return await loadConfig(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Whether Stryker's `mutate` patterns take `file`, read as Stryker's project reader reads them: each
 * pattern and each file resolved to an absolute path with forward slashes, matched with `dot: false`,
 * in order, a `!` pattern taking back what an earlier one took. A pattern written `./src/**` takes
 * what `src/**` takes, and neither takes a file under a directory whose name starts with a dot.
 */
export async function mutatesWith(patterns, root = process.cwd()) {
  const { minimatch } = await import('minimatch');
  const absolute = (name) => path.resolve(root, name).split(path.win32.sep).join('/');
  const rules = patterns.map((pattern) => (pattern.startsWith('!') ? { take: false, glob: absolute(pattern.slice(1)) } : { take: true, glob: absolute(pattern) }));
  return (file) => {
    const name = absolute(file);
    let included = false;
    for (const rule of rules) if (included !== rule.take && minimatch(name, rule.glob, { dot: false })) included = rule.take;
    return included;
  };
}

/** The files git tracks under `root` that `mutate`'s patterns take, sorted. */
export async function mutatedFiles(root, patterns) {
  const takes = await mutatesWith(patterns, root);
  const listed = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter((f) => f !== '');
  return listed.filter((f) => fs.existsSync(path.join(root, f)) && takes(f)).sort();
}

// --------------------------------------------------------------------------------- comments

/**
 * Stryker's own reader of comment directives, so that no spelling reaches Stryker unread here: the
 * comments of a file as its instrumenter parses them (Babel, resolved from the instrumenter's own
 * package, with the presets and plugins its parsers pass), and the regular expression its
 * DirectiveBookkeeper tests a comment's value with, read from the instrumenter's source. A Stryker
 * whose source no longer holds that expression fails here, on the pull request that moves it.
 * Stryker reads only a node's leading comments; every comment of the file is read here.
 *
 * `mutator` is the configuration's `mutator` options. Stryker's JavaScript parser takes its
 * `plugins`, where set, in place of its own list of parser plugins, and so does the JavaScript
 * branch here; its TypeScript parser takes none, and neither does that branch.
 */
export async function strykerDirectives(mutator = {}) {
  const { createRequire } = await import('node:module');
  const { fileURLToPath } = await import('node:url');
  const entry = import.meta.resolve('@stryker-mutator/instrumenter');
  const from = createRequire(entry);
  const bookkeeper = path.join(path.dirname(fileURLToPath(entry)), 'transformers', 'directive-bookkeeper.js');
  const held = /^\s*strykerCommentDirectiveRegex = \/(.+)\/([a-z]*);\s*$/m.exec(fs.readFileSync(bookkeeper, 'utf8'));
  if (!held) throw new Error(`Stryker's directive expression is not where the gate reads it: ${bookkeeper}`);
  const directive = new RegExp(held[1], held[2]);
  const babel = await import(pathToFileURL(from.resolve('@babel/core')).href);
  const ts = [[from.resolve('@babel/preset-typescript'), { ignoreExtensions: true }]];
  const plugins = [[from.resolve('@babel/plugin-proposal-decorators'), { version: 'legacy' }], from.resolve('@babel/plugin-transform-explicit-resource-management')];
  const js = ['doExpressions', 'exportDefaultFrom', 'functionBind', 'functionSent', 'importMeta', ['pipelineOperator', { proposal: 'fsharp' }], 'throwExpressions', 'v8intrinsic', 'partialApplication', 'decorators', 'jsx'];
  const options = (file) => {
    const extension = path.extname(file).toLowerCase();
    if (['.ts', '.mts', '.cts'].includes(extension)) return { parserOpts: { ranges: true }, configFile: false, babelrc: false, presets: ts, plugins };
    if (extension === '.tsx') return { parserOpts: { ranges: true }, configFile: false, babelrc: false, presets: [...ts, from.resolve('@babel/preset-react')], plugins };
    if (['.js', '.jsx', '.mjs', '.cjs'].includes(extension)) return { parserOpts: { plugins: [...(mutator.plugins ?? js)] }, sourceType: 'module' };
    throw new Error(`the gate reads the comments of JavaScript and TypeScript files only, not ${file}`);
  };
  const comments = async (text, file) => {
    const ast = await babel.parseAsync(text, { filename: file, ...options(file) });
    return ast?.comments ?? [];
  };
  return { directive, comments };
}

/**
 * Every comment directive in the mutated files that breaks the rule. A Stryker directive must read
 * `// Stryker disable next-line <Mutator>: <reason>`: one mutator, one line, a reason, in a `//`
 * comment of its own line, right above the line of code it is for. Stryker 10.1 itself applies a
 * disable over a blank line, and applies two stacked above one line; the rule is the family's, so
 * that each disable a review reads stands beside the one line it reaches and names one mutant's
 * mutator. A comment is a directive when Stryker would read it as one: every comment Stryker's
 * parser finds is tested with Stryker's own expression (strykerDirectives), so a block comment, a
 * directive split over lines, or one after code is read as Stryker reads it, and prose that Stryker
 * reads as none is none. A precise equivalence comment must read as parseEquivalentComment says and
 * stand above a line of code. `mutator` is the configuration's `mutator` options, which Stryker's
 * JavaScript parser reads its plugins from.
 */
export async function directiveProblems(root, files, mutator = {}) {
  const { directive, comments } = await strykerDirectives(mutator);
  const strict = new RegExp(`^ Stryker disable next-line (${MUTATOR_NAMES.join('|')}): \\S.*$`);
  const problems = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const lines = text.split(/\r\n?|[\n\u2028\u2029]/);
    for (const comment of await comments(text, path.resolve(root, file))) {
      if (!directive.test(comment.value)) continue;
      const at = comment.loc.start.line;
      const line = lines[at - 1] ?? '';
      const alone = line.slice(0, comment.loc.start.column).trim() === '';
      const shown = comment.type === 'CommentLine' ? line.trim() : `/* ${normalizeCode(comment.value)} */`;
      if (comment.type !== 'CommentLine' || !alone || !strict.test(comment.value)) {
        problems.push(`${file}:${at}: ${shown}`);
        continue;
      }
      const next = (lines[at] ?? '').trim();
      if (next === '' || next.startsWith('//') || next.startsWith('/*')) problems.push(`${file}:${at}: a Stryker disable stands right above the line of code it is for, one to a line: ${shown}`);
    }
  }
  problems.push(...equivalentDirectives(root, files).problems);
  return problems;
}

// A Stryker disable comment ignores every mutant of its mutator on the line it leads, so it cannot
// single out one equivalent mutant beside a killed one of the same mutator. A precise equivalence
// comment names one:
//
//   // mutation-equivalent next-line <Mutator> `<original>` -> `<replacement>`: <reason>
//
// It names the mutants of <Mutator> that start on the first line of code below it (the next line
// that is neither blank nor a // comment, so such comments stack), that replace the source text
// <original> with <replacement>, both compared with each run of whitespace read as one space.
// Stryker prints a node's leading comments before its replacement, so where the comments lead the
// mutated expression itself, inside a statement, those it prints first are left out of the
// comparison (printedCode). The plan fails on a comment that does not read so or that names no
// mutant; the shards run the mutants it names; the report counts each as Ignored while it
// survives, and fails when one of them is Killed or times out, of either kind, since the
// comment's reason then does not hold.
//
// <original> and <replacement> are code spans, as in Markdown: a run of N backticks opens one and
// the next run of exactly N backticks closes it; when a span's text starts and ends with a space
// and is not all spaces, one space is taken from each end. Neither may be empty, and the reason
// follows the closing backticks of <replacement> after ": ".

/** The word that marks a precise equivalence comment. */
export const EQUIVALENT_DIRECTIVE = 'mutation-equivalent';
/** How the report's Ignored reason starts for a mutant a precise equivalence comment names. */
export const EQUIVALENT_REASON_PREFIX = 'mutation-equivalent: ';
const EQUIVALENT_MENTION = /mutation-equivalent/i;

/** Text with each run of whitespace read as one space, as the comments compare code. */
export const normalizeCode = (text) => String(text).replace(/\s+/g, ' ').trim();

/**
 * A replacement as Stryker prints it, less the comments it prints first: the leading comments of
 * the node it replaces, which Babel's generator writes before the code. Code never starts with a
 * comment otherwise, and a comment is no code, so nothing a mutant does is left out. A node that
 * was in parentheses and whose first leading comment is a block comment is printed inside
 * parentheses, comments and all; that stays as printed, and a comment written for it names no
 * mutant, which fails the plan rather than passing it.
 */
export function printedCode(replacement) {
  let code = String(replacement).trimStart();
  for (;;) {
    if (code.startsWith('//')) {
      const end = code.indexOf('\n');
      code = end === -1 ? '' : code.slice(end + 1).trimStart();
    } else if (code.startsWith('/*')) {
      const end = code.indexOf('*/', 2);
      if (end === -1) return code;
      code = code.slice(end + 2).trimStart();
    } else {
      return code;
    }
  }
}

/** The code span that starts at `text[i]`, or undefined: { value, end } with `end` after it. */
export function codeSpan(text, i) {
  const open = /^`+/.exec(text.slice(i));
  if (!open) return undefined;
  const n = open[0].length;
  const body = i + n;
  const close = new RegExp(`(?<!\`)\`{${n}}(?!\`)`, 'g');
  close.lastIndex = body;
  const m = close.exec(text);
  if (!m) return undefined;
  let value = text.slice(body, m.index);
  if (value.length >= 2 && value.startsWith(' ') && value.endsWith(' ') && value.trim() !== '') value = value.slice(1, -1);
  return { value, end: m.index + n };
}

/** A precise equivalence comment read from one line: { mutator, original, replacement, reason }, or { problem }. */
export function parseEquivalentComment(line) {
  const head = /^(\s*)\/\/ mutation-equivalent next-line ([A-Za-z]+) /.exec(line);
  if (!head) return { problem: 'a precise equivalence comment must start "// mutation-equivalent next-line <Mutator> "' };
  const mutator = head[2];
  if (!MUTATOR_NAMES.includes(mutator)) return { problem: `"${mutator}" is no Stryker mutator` };
  const original = codeSpan(line, head[0].length);
  if (!original) return { problem: 'the original is no closed code span' };
  if (line.slice(original.end, original.end + 4) !== ' -> ') return { problem: 'the original must be followed by " -> "' };
  const replacement = codeSpan(line, original.end + 4);
  if (!replacement) return { problem: 'the replacement is no closed code span' };
  const rest = /^: (\S.*)$/.exec(line.slice(replacement.end));
  if (!rest) return { problem: 'the replacement must be followed by ": " and a reason' };
  if (normalizeCode(original.value) === '') return { problem: 'the original is empty' };
  if (normalizeCode(replacement.value) === '') return { problem: 'the replacement is empty' };
  return { mutator, original: original.value, replacement: replacement.value, reason: rest[1].trim() };
}

/** The precise equivalence comments of the mutated files, and one problem a comment that does not read as one. */
export function equivalentDirectives(root, files) {
  const directives = [];
  const problems = [];
  for (const file of files) {
    const lines = fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (!EQUIVALENT_MENTION.test(line)) return;
      const parsed = parseEquivalentComment(line);
      if (parsed.problem) {
        problems.push(`${file}:${i + 1}: ${parsed.problem}: ${line.trim()}`);
        return;
      }
      let target = i + 1;
      while (target < lines.length && (lines[target].trim() === '' || lines[target].trim().startsWith('//'))) target += 1;
      if (target >= lines.length) {
        problems.push(`${file}:${i + 1}: a precise equivalence comment stands above no line of code`);
        return;
      }
      directives.push({ file, line: i + 1, target: target + 1, ...parsed });
    });
  }
  return { directives, problems };
}

/** The source text a mutant replaces, read from its file's `lines`. */
export function originalText(lines, m) {
  if (m.sl === m.el) return (lines[m.sl - 1] ?? '').slice(m.sc, m.ec);
  return [(lines[m.sl - 1] ?? '').slice(m.sc), ...lines.slice(m.sl, m.el - 1), (lines[m.el - 1] ?? '').slice(0, m.ec)].join('\n');
}

/** The mutants each precise equivalence comment names, among those no Stryker comment ignores. */
export function matchEquivalent(root, mutants, directives) {
  const sources = new Map();
  const linesOf = (file) => {
    if (!sources.has(file)) sources.set(file, fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/));
    return sources.get(file);
  };
  const named = new Map();
  const hits = directives.map(() => 0);
  for (const m of mutants) {
    if (m.status === 'Ignored') continue;
    directives.forEach((d, k) => {
      if (d.file !== m.file || d.target !== m.sl || d.mutator !== m.mutator) return;
      if (normalizeCode(d.replacement) !== normalizeCode(printedCode(m.replacement))) return;
      if (normalizeCode(d.original) !== normalizeCode(originalText(linesOf(m.file), m))) return;
      named.set(mutantKey(m), d);
      hits[k] += 1;
    });
  }
  return { named, unmatched: directives.filter((_, k) => hits[k] === 0) };
}

// ---------------------------------------------------------------------------------- listing

const silent = () => {};
const logger = {
  trace: silent,
  debug: silent,
  info: silent,
  warn: silent,
  error: silent,
  fatal: silent,
  isTraceEnabled: () => false,
  isDebugEnabled: () => false,
  isInfoEnabled: () => false,
  isWarnEnabled: () => false,
  isErrorEnabled: () => false,
  isFatalEnabled: () => false,
};

/**
 * The mutants Stryker's own instrumenter makes, as `stryker run` would: `files` maps each file to
 * `true` or to its ranges (locations), `mutator` is the configuration's `mutator` options, and
 * `ignorers` are Stryker ignorer objects. A mutant a comment or an ignorer leaves out comes back
 * with `status` "Ignored" and its `reason`.
 */
export async function instrument(root, mutator, files, ignorers = []) {
  const { Instrumenter } = await import('@stryker-mutator/instrumenter');
  const input = [...files].map(([file, mutate]) => ({
    name: path.resolve(root, file),
    content: fs.readFileSync(path.join(root, file), 'utf8'),
    mutate: mutate === true ? true : mutate.map((l) => ({ start: { line: l.sl - 1, column: l.sc }, end: { line: l.el - 1, column: l.ec } })),
  }));
  const options = { plugins: null, excludedMutations: [], ...mutator, ignorers };
  const result = await new Instrumenter(logger).instrument(input, options);
  return result.mutants.map((m) => fromApi(root, m));
}

// ------------------------------------------------------------------------------------ scopes

/**
 * The changed lines of one file's `git diff -U0`, in the file as it is at HEAD. A deletion marks the
 * lines on both sides of it, so the mutants that span the place it was are in the diff.
 *
 * The file is the caller's: the diff is of one path, so no header line names it. Only a hunk's own
 * header is read, and the lines each header counts are passed over by that count, so a line of the
 * file whose text starts as a header does (`+++ `, `@@ `) is never read as one.
 */
export function hunkLines(diffText) {
  const lines = new Set();
  let old = 0;
  let added = 0;
  for (const line of diffText.split('\n')) {
    if (old > 0 || added > 0) {
      if (line.startsWith('-') && old > 0) old -= 1;
      else if (line.startsWith('+') && added > 0) added -= 1;
      else if (!line.startsWith('\\')) throw new Error(`a hunk of the diff ends before the lines its header counts: ${JSON.stringify(line)}`);
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk) continue;
    old = hunk[1] === undefined ? 1 : Number(hunk[1]);
    const start = Number(hunk[2]);
    added = hunk[3] === undefined ? 1 : Number(hunk[3]);
    if (added > 0) for (let n = start; n < start + added; n += 1) lines.add(n);
    else for (const n of [start, start + 1]) if (n >= 1) lines.add(n);
  }
  if (old > 0 || added > 0) throw new Error('the diff ends inside a hunk');
  return lines;
}

/** Whether a mutant spans a changed line. */
export function inDiff(lines, m) {
  const set = lines.get(m.file);
  if (!set) return false;
  for (let n = m.sl; n <= m.el; n += 1) if (set.has(n)) return true;
  return false;
}

/**
 * Stryker --mutate patterns, comma-separated: a file, or a file with a range
 * `startLine[:startColumn]-endLine[:endColumn]` (lines from 1, columns from 0).
 */
export function parsePatterns(text, files) {
  const out = new Map();
  for (const raw of text.split(',').map((p) => p.trim()).filter((p) => p !== '')) {
    const m = /^(.*?):((\d+)(?::(\d+))?-(\d+)(?::(\d+))?)$/.exec(raw);
    const file = m ? m[1] : raw;
    if (!files.includes(file)) throw new Error(`the pattern ${raw} names no file Stryker mutates`);
    if (!m) {
      out.set(file, true);
      continue;
    }
    const loc = { file, sl: Number(m[3]), sc: Number(m[4] ?? 0), el: Number(m[5]), ec: m[6] === undefined ? Number.MAX_SAFE_INTEGER : Number(m[6]) };
    const prev = out.get(file);
    if (prev !== true) out.set(file, [...(prev ?? []), loc]);
  }
  return out;
}

// ----------------------------------------------------------------------------------- dealing

/**
 * Pieces of the run's mutants that a shard can run alone. A --mutate range selects every mutant
 * whose location lies within it, so the mutants of one syntax node cannot be split by ranges: a
 * piece is either a "unit", every mutant within one location (all in scope, at most `limit`), or
 * a "tree", the own mutants of locations too large or not wholly in scope, which a shard runs by
 * the range of the tree's root while the shard ignorer leaves out what lies within them and was
 * dealt elsewhere.
 */
export function pieces(all, inScope, limit) {
  const byFile = new Map();
  for (const m of all) {
    const groups = byFile.get(m.file) ?? new Map();
    const key = locKey(m);
    const group = groups.get(key) ?? { loc: { file: m.file, sl: m.sl, sc: m.sc, el: m.el, ec: m.ec }, own: [], children: [], scope: inScope(m) };
    if (group.scope !== inScope(m)) throw new Error(`the mutants at ${key} are partly in scope`);
    group.own.push(m);
    groups.set(key, group);
    byFile.set(m.file, groups);
  }
  const out = [];
  for (const groups of byFile.values()) {
    const sorted = [...groups.values()].sort((a, b) => a.loc.sl - b.loc.sl || a.loc.sc - b.loc.sc || b.loc.el - a.loc.el || b.loc.ec - a.loc.ec);
    const roots = [];
    const stack = [];
    for (const g of sorted) {
      while (stack.length > 0 && !within(g.loc, stack.at(-1).loc)) {
        if (overlaps(g.loc, stack.at(-1).loc) && !within(stack.at(-1).loc, g.loc) && !touching(g.loc, stack.at(-1).loc)) {
          throw new Error(`the locations ${locKey(g.loc)} and ${locKey(stack.at(-1).loc)} overlap without one holding the other`);
        }
        stack.pop();
      }
      (stack.length > 0 ? stack.at(-1).children : roots).push(g);
      stack.push(g);
    }
    const measure = (g) => {
      g.size = g.own.length;
      g.whole = g.scope;
      for (const c of g.children) {
        measure(c);
        g.size += c.size;
        g.whole &&= c.whole;
      }
    };
    roots.forEach(measure);
    const collect = (g, acc) => {
      acc.push(...g.own);
      g.children.forEach((c) => collect(c, acc));
      return acc;
    };
    const deal = (g, tree) => {
      if (g.scope && g.whole && g.size <= limit) {
        out.push({ kind: 'unit', root: g.loc, locations: [g.loc], mutants: collect(g, []) });
        return;
      }
      let next = tree;
      if (g.scope) {
        if (!next) {
          next = { kind: 'tree', root: g.loc, locations: [], mutants: [] };
          out.push(next);
        }
        next.locations.push(g.loc);
        next.mutants.push(...g.own);
      }
      g.children.forEach((c) => deal(c, next));
    };
    roots.forEach((g) => deal(g, undefined));
  }
  return out;
}

function touching(a, b) {
  return (a.el === b.sl && a.ec === b.sc) || (b.el === a.sl && b.ec === a.sc);
}

const sourceOrder = (a, b) => a.root.file.localeCompare(b.root.file) || a.root.sl - b.root.sl || a.root.sc - b.root.sc || b.root.el - a.root.el || b.root.ec - a.root.ec;

/**
 * The run's pieces dealt to `count` shards by their estimated cost, `costOf(mutant)` in
 * milliseconds: the costliest piece first, each to the shard with the least cost so far, so the
 * shards end within one piece of each other in time rather than in count. A piece of equal cost
 * goes in source order, so the same plan deals the same way.
 */
export function dealPieces(list, count, costOf) {
  const shards = Array.from({ length: count }, () => ({ pieces: [], size: 0, cost: 0 }));
  const costed = list.map((piece) => ({ piece, cost: piece.mutants.reduce((n, m) => n + costOf(m), 0) }));
  costed.sort((a, b) => b.cost - a.cost || sourceOrder(a.piece, b.piece));
  for (const { piece, cost } of costed) {
    let target = shards[0];
    for (const s of shards) if (s.cost < target.cost || (s.cost === target.cost && s.size < target.size)) target = s;
    target.pieces.push(piece);
    target.size += piece.mutants.length;
    target.cost += cost;
  }
  for (const s of shards) s.pieces.sort(sourceOrder);
  return shards;
}

/** A shard's share as the shard reads it: the --mutate ranges, the locations it keeps, and its unit roots. */
export function share(index, shard) {
  const mutate = [...new Map(shard.pieces.map((p) => [locKey(p.root), p.root])).values()];
  return {
    shard: index,
    mutate: mutate.map(locKey),
    keep: shard.pieces.flatMap((p) => p.locations).map(locKey),
    units: shard.pieces.filter((p) => p.kind === 'unit').map((p) => locKey(p.root)),
  };
}

const parseLoc = (key) => {
  const m = /^(.*):(\d+):(\d+)-(\d+):(\d+)$/.exec(key);
  if (!m) throw new Error(`no location: ${key}`);
  return { file: m[1], sl: Number(m[2]), sc: Number(m[3]), el: Number(m[4]), ec: Number(m[5]) };
};
/** A shard's --mutate ranges as locations. */
export const shareRanges = (s) => s.mutate.map(parseLoc);

/**
 * The Stryker ignorer of a shard. Within its ranges, it ignores a node, with all that lies within
 * it, when the node holds no location the shard keeps and lies within no unit of the shard: what
 * the node holds was dealt to other shards. With no share, it ignores nothing.
 */
export function shardIgnorer(root, s) {
  if (!s) return { shouldIgnore: () => undefined };
  const byFile = (keys) => {
    const map = new Map();
    for (const l of keys.map(parseLoc)) map.set(l.file, [...(map.get(l.file) ?? []), l]);
    return map;
  };
  const keep = byFile(s.keep);
  const units = byFile(s.units);
  return {
    shouldIgnore(nodePath) {
      const loc = nodePath.node?.loc;
      const name = nodePath.hub?.file?.opts?.filename;
      if (!loc || typeof name !== 'string') return undefined;
      const file = relative(root, name);
      const here = { file, sl: loc.start.line, sc: loc.start.column, el: loc.end.line, ec: loc.end.column };
      if ((keep.get(file) ?? []).some((l) => within(l, here))) return undefined;
      if ((units.get(file) ?? []).some((u) => within(here, u))) return undefined;
      return SHARD_IGNORE_REASON;
    },
  };
}

// ------------------------------------------------------------------------------------- tallies

/** Counts of a list of mutants by status, with the Timeouts split by kind. */
export function tally(list) {
  const t = { Killed: 0, Timeout: 0, HitLimit: 0, Clock: 0, Survived: 0, NoCoverage: 0, Ignored: 0, CompileError: 0, RuntimeError: 0, Pending: 0 };
  for (const m of list) {
    t[m.status] = (t[m.status] ?? 0) + 1;
    if (m.status === 'Timeout') {
      if (timeoutKind(m) === 'hit-limit') t.HitLimit += 1;
      else t.Clock += 1;
    }
  }
  return t;
}

/** Whether a mutant is undetected: Survived, NoCoverage, or a Timeout of the clock's. */
export function undetected(m) {
  return m.status === 'Survived' || m.status === 'NoCoverage' || (m.status === 'Timeout' && timeoutKind(m) === 'clock');
}

/** Each name counted as often as it stands: one message a name whose counts differ. */
export function countProblems(expected, actual) {
  const count = new Map();
  for (const n of expected) count.set(n, (count.get(n) ?? 0) + 1);
  for (const n of actual) count.set(n, (count.get(n) ?? 0) - 1);
  return [...count]
    .filter(([, c]) => c !== 0)
    .map(([n, c]) => (c > 0 ? `${n}: expected ${c} more time(s)` : `${n}: found ${-c} more time(s) than expected`))
    .sort();
}

// ------------------------------------------------------------------------------------ baseline

// The baseline holds the undetected mutants a full run knows of, so that a full run's alarm means
// one that is new. An entry is keyed by the file, the mutator, the whole source text it replaces
// and the replacement less the comments Stryker prints before it, each run of whitespace read as
// one space, never the line, which every edit above it moves: the maintainer's survivor-diff keys a
// survivor so too, but by the first 80 and 60 characters. Two mutants with one key are counted.
//
// Since schemaVersion 2 each entry also says what kind of undetected mutant it is: `unexplained`
// (Survived or NoCoverage), `clock` (a Timeout of the clock) or `crash` (a worker's crash, as
// isWorkerCrash reads it), one entry for each kind a key has. A run's mutant is held by an entry of
// its own key whose kind may stand for it: unexplained and clock for each other, as before kinds
// were kept, since a survivor that sometimes meets the clock is one mutant; crash and clock for
// each other, since a crash is the clock's kind of non-verdict; never unexplained and crash, since
// a crash must not pass where a survivor was known. An entry of schemaVersion 1 has no kind and is
// read as `unexplained or clock`: it may have been a survivor, so it never holds a crash.

/** The kinds an entry of a schemaVersion 2 baseline records. */
export const BASELINE_KINDS = ['unexplained', 'clock', 'crash'];
/** The kind an entry of a schemaVersion 1 baseline is read as. */
export const V1_KIND = 'unexplained or clock';
/** For each kind of a run's mutant, the kinds of baseline entry that may hold it. */
export const HELD_BY = Object.freeze({
  unexplained: Object.freeze(['unexplained', V1_KIND, 'clock']),
  crash: Object.freeze(['crash', 'clock']),
  clock: Object.freeze(['clock', 'unexplained', V1_KIND, 'crash']),
});

/**
 * The baseline key of a mutant, given its file's source lines. Its replacement is the code Stryker
 * prints, less the node's own comments it prints first (printedCode), so a comment reworded or
 * added over the node, a precise one among them, leaves the key as it was.
 */
export function baselineKey(lines, m) {
  return JSON.stringify([m.file, m.mutator, normalizeCode(originalText(lines, m)), normalizeCode(printedCode(m.replacement))]);
}

/**
 * A baseline file's replacement keyed as baselineKey keys a run's, for an entry written before the
 * key left out the comments. The file holds it as normalizeCode wrote it, every line end a space, so
 * the block comments it starts with go, and a line comment stays, whose end the file no longer
 * shows: that entry is gone and its mutant new once, until the next baseline writes it again.
 */
export function storedCode(replacement) {
  let code = normalizeCode(replacement);
  while (code.startsWith('/*')) {
    const end = code.indexOf('*/', 2);
    if (end === -1) break;
    code = code.slice(end + 2).trimStart();
  }
  return code;
}

/** A baseline entry's key: a mutant's baseline key and the kind it is recorded as. */
export const entryKey = (key, kind) => JSON.stringify([...JSON.parse(key), kind]);

/** The kind a run's mutant is undetected as, or undefined where it is detected, ignored or ended otherwise. */
export function baselineKind(m) {
  if (m.status === 'Survived' || m.status === 'NoCoverage') return 'unexplained';
  if (m.status === 'Timeout') return timeoutKind(m) === 'clock' ? 'clock' : undefined;
  return isWorkerCrash(m) ? 'crash' : undefined;
}

const byEntry = (a, b) =>
  a.file.localeCompare(b.file) || a.mutator.localeCompare(b.mutator) || a.original.localeCompare(b.original) || a.replacement.localeCompare(b.replacement) || a.kind.localeCompare(b.kind);

/** A baseline as a file holds it, schemaVersion 2, from a map of entry key (entryKey) to count. */
export function baselineFile(counts) {
  const entries = [...counts]
    .filter(([, n]) => n > 0)
    .map(([key, count]) => {
      const [file, mutator, original, replacement, kind] = JSON.parse(key);
      if (!BASELINE_KINDS.includes(kind)) throw new Error(`a baseline entry's kind is one of ${BASELINE_KINDS.join(', ')}, not ${JSON.stringify(kind)}`);
      return { file, mutator, original, replacement, kind, count };
    })
    .sort(byEntry);
  return { schemaVersion: 2, entries };
}

/**
 * A baseline file, schemaVersion 1 or 2, read back into a map of entry key to count; a file that
 * does not read as one throws. A schemaVersion 1 entry has no kind and reads as V1_KIND. A
 * schemaVersion 2 file holds one entry for a key and kind, as baselineFile writes it: a second is
 * refused, where its count belongs in the first. Each replacement is keyed as baselineKey keys a
 * run's (storedCode), and two entries that differ only by the comments it leaves out are one.
 */
export function readBaseline(json) {
  const version = json !== null && typeof json === 'object' ? json.schemaVersion : undefined;
  if ((version !== 1 && version !== 2) || !Array.isArray(json.entries)) throw new Error('the baseline is no { schemaVersion: 1 or 2, entries: [...] }');
  const shape = version === 1 ? '{ file, mutator, original, replacement, count }' : `{ file, mutator, original, replacement, kind (${BASELINE_KINDS.join(', ')}), count }`;
  const counts = new Map();
  const written = new Set();
  for (const e of json.entries) {
    const fields = e !== null && typeof e === 'object' && ['file', 'mutator', 'original', 'replacement'].every((f) => typeof e[f] === 'string') && Number.isInteger(e.count) && e.count >= 1;
    const kind = version === 1 ? !Object.hasOwn(e ?? {}, 'kind') : BASELINE_KINDS.includes(e?.kind);
    if (!fields || !kind) throw new Error(`the baseline entry ${JSON.stringify(e)} is no ${shape}`);
    const as = version === 1 ? V1_KIND : e.kind;
    const raw = JSON.stringify([e.file, e.mutator, e.original, e.replacement, as]);
    if (version === 2 && written.has(raw)) throw new Error(`the baseline holds the entry ${JSON.stringify(e)} twice, where one entry holds both counts`);
    written.add(raw);
    const key = JSON.stringify([e.file, e.mutator, e.original, storedCode(e.replacement), as]);
    counts.set(key, (counts.get(key) ?? 0) + e.count);
  }
  return counts;
}

/**
 * One key's run counts `run` and baseline counts `baseline`, by kind, matched as HELD_BY allows:
 * the unexplained take their own entries, then V1_KIND's, then the clock's; the crashes their own,
 * then what is left of the clock's; the clock's Timeouts, which an entry of any kind may hold,
 * whatever is left. A clock entry is the only one both the unexplained and the crashes may use, so
 * each takes it only after its own, and no matching holds more of the run (tests/mutation-gate.test.ts
 * holds this against every matching, over every count to two of each kind). Returns what is left
 * of each, and the pairs: [run kind, entry kind, count].
 */
export function matchKinds(run, baseline) {
  const left = { run: { ...run }, baseline: { ...baseline } };
  const pairs = [];
  for (const kind of ['unexplained', 'crash', 'clock']) {
    for (const entry of HELD_BY[kind]) {
      const n = Math.min(left.run[kind] ?? 0, left.baseline[entry] ?? 0);
      if (n === 0) continue;
      left.run[kind] -= n;
      left.baseline[entry] -= n;
      pairs.push([kind, entry, n]);
    }
  }
  return { ...left, pairs };
}

/**
 * A run's undetected mutants set beside a baseline, both maps of entry key to count, matched key by
 * key with matchKinds: { added, gone, held }. `added` is what the baseline does not hold and `gone`
 * what it held that the run no longer has, each [entry key, count]; `held` is each pair, as
 * { key, run, entry, count } with the baseline key.
 */
export function compareBaseline(baseline, current) {
  const keys = new Map();
  const count = (map, side) => {
    for (const [k, n] of map) {
      const parts = JSON.parse(k);
      const kind = parts.pop();
      const key = JSON.stringify(parts);
      const at = keys.get(key) ?? { run: {}, baseline: {} };
      at[side][kind] = (at[side][kind] ?? 0) + n;
      keys.set(key, at);
    }
  };
  count(baseline, 'baseline');
  count(current, 'run');
  const added = [];
  const gone = [];
  const held = [];
  for (const [key, at] of keys) {
    const left = matchKinds(at.run, at.baseline);
    for (const [kind, n] of Object.entries(left.run)) if (n > 0) added.push([entryKey(key, kind), n]);
    for (const [kind, n] of Object.entries(left.baseline)) if (n > 0) gone.push([entryKey(key, kind), n]);
    for (const [run, entry, n] of left.pairs) held.push({ key, run, entry, count: n });
  }
  const order = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return { added: added.sort(order), gone: gone.sort(order), held };
}

// -------------------------------------------------------------------------------- merged tests

/**
 * A test's identity across shards: its file, its name, and the line and column it starts on.
 * Stryker numbers tests afresh in every run, and two tests may share a name in one file (an
 * `it.each` table's rows start where the table's call does, a describe's name repeats), so the
 * name alone is not enough; two tests with one name at one place cannot be told apart and throw.
 */
export const testKey = (file, test) => JSON.stringify([file, test.name, test.location?.start?.line ?? null, test.location?.start?.column ?? null]);

/**
 * The shards' tests as one `testFiles`, and for each shard a map from its own test ids to the
 * merged ones. Every shard runs the same suite, so a test any shard reports is one test.
 */
export function mergeTests(reports) {
  const testFiles = {};
  const ids = new Map();
  const local = reports.map(() => new Map());
  reports.forEach((report, k) => {
    const seen = new Set();
    for (const [file, entry] of Object.entries(report?.testFiles ?? {})) {
      for (const test of entry.tests ?? []) {
        const key = testKey(file, test);
        if (seen.has(key)) {
          const place = test.location?.start ? ` at line ${test.location.start.line}, column ${test.location.start.column}` : ' with no location';
          throw new Error(`shard ${k} has two tests named "${test.name}" in ${file}${place}, so its tests cannot be told apart`);
        }
        seen.add(key);
        if (!ids.has(key)) {
          const id = String(ids.size);
          ids.set(key, id);
          testFiles[file] ??= { ...entry, tests: [] };
          testFiles[file].tests.push({ ...test, id });
        }
        local[k].set(test.id, ids.get(key));
      }
    }
  });
  return { testFiles, local };
}
