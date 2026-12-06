// The shared parts of the family's mutation gate (docs/adr/0010-the-family-mutation-gate.md): the
// identity of a Stryker mutant across a listing, a plan and a report; the rules a configuration
// and a comment are held to; the listing itself; the scope of a run; the pieces and the shards;
// the ignorer that keeps a shard to its share; the outcomes, the baseline and the merged report.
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
 */
export async function strykerDirectives() {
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
    if (['.js', '.jsx', '.mjs', '.cjs'].includes(extension)) return { parserOpts: { plugins: js }, sourceType: 'module' };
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
 * stand above a line of code.
 */
export async function directiveProblems(root, files) {
  const { directive, comments } = await strykerDirectives();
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
// <original> with <replacement>, both compared with each run of whitespace read as one space. The
// plan fails on a comment that does not read so or that names no mutant; the shards run the
// mutants it names; the report counts each as Ignored while it survives, and fails when one of
// them is Killed or times out, of either kind, since the comment's reason then does not hold.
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
      if (normalizeCode(d.replacement) !== normalizeCode(m.replacement)) return;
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
// and the replacement, each run of whitespace read as one space, never the line, which every edit
// above it moves: the maintainer's survivor-diff keys a survivor so too, but by the first 80 and 60
// characters. Two mutants with one key are counted.

/** The baseline key of a mutant, given its file's source lines. */
export function baselineKey(lines, m) {
  return JSON.stringify([m.file, m.mutator, normalizeCode(originalText(lines, m)), normalizeCode(m.replacement)]);
}

/** A baseline as a file holds it, from a map of key to count. */
export function baselineFile(counts) {
  const entries = [...counts]
    .filter(([, n]) => n > 0)
    .map(([key, count]) => {
      const [file, mutator, original, replacement] = JSON.parse(key);
      return { file, mutator, original, replacement, count };
    })
    .sort((a, b) => a.file.localeCompare(b.file) || a.mutator.localeCompare(b.mutator) || a.original.localeCompare(b.original) || a.replacement.localeCompare(b.replacement));
  return { schemaVersion: 1, entries };
}

/** A baseline file read back into a map of key to count; a file that does not read as one throws. */
export function readBaseline(json) {
  if (json === null || typeof json !== 'object' || json.schemaVersion !== 1 || !Array.isArray(json.entries)) throw new Error('the baseline is no { schemaVersion: 1, entries: [...] }');
  const counts = new Map();
  for (const e of json.entries) {
    if (typeof e.file !== 'string' || typeof e.mutator !== 'string' || typeof e.original !== 'string' || typeof e.replacement !== 'string' || !Number.isInteger(e.count) || e.count < 1) {
      throw new Error(`the baseline entry ${JSON.stringify(e)} is no { file, mutator, original, replacement, count }`);
    }
    const key = JSON.stringify([e.file, e.mutator, e.original, e.replacement]);
    counts.set(key, (counts.get(key) ?? 0) + e.count);
  }
  return counts;
}

/** What a run's undetected mutants add to a baseline, and what they leave of it: { added, gone } of [key, count]. */
export function compareBaseline(baseline, current) {
  const added = [];
  const gone = [];
  for (const [key, n] of current) if (n > (baseline.get(key) ?? 0)) added.push([key, n - (baseline.get(key) ?? 0)]);
  for (const [key, n] of baseline) if (n > (current.get(key) ?? 0)) gone.push([key, n - (current.get(key) ?? 0)]);
  return { added: added.sort(), gone: gone.sort() };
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
