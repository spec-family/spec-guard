/**
 * Command line entrypoint.
 *
 * Exit codes are the contract CI depends on:
 *   0 - every assertion held
 *   1 - an assertion failed, a directive was invalid, or under --strict no
 *       assertion was executed
 *   2 - spec-guard could not run (bad usage, no spec files, a spec pattern
 *       that matched none beside others that did, missing engine), or met an
 *       error it did not expect, whose stack is on stderr
 */

import { createRequire } from 'node:module';
import path from 'node:path';
import type { Readable } from 'node:stream';

import { ClaimsError, findClaimsReport, type ClaimsConfig } from './claims.js';
import { CitesError, findCitations } from './cites.js';
import { CONFIG_KEYS, ConfigError, engineNamed, findConfig, grammarOf, type ConfigKey, type ProjectConfig } from './config.js';
import { formatImpact, formatImpactJson, impactOf } from './impact.js';
import { excludeListError, expandSpecs, patternListError, specPatternError, toPosix } from './glob.js';
import { nodeIo, readText, watchTree } from './io.js';
import { literal } from './literal.js';
import { createMcpHandler, serveStdio } from './mcp.js';
import { formatQuery, formatQueryJson, queryRules, resolveQueryPath } from './query.js';
import { proveSpecGuard } from './prove.js';
import { BaseError, baseMismatch, readBase, type BaseReport } from './base.js';
import { LENIENT } from './grammar.js';
import {
  citesAnnotations,
  claimsAnnotations,
  formatBaselines,
  formatCites,
  formatCitesJson,
  formatCitesSarif,
  formatClaims,
  formatClaimsJson,
  formatClaimsSarif,
  formatConfigUse,
  formatGithub,
  formatGitlab,
  formatJson,
  formatProve,
  formatProveJson,
  formatProveSarif,
  formatReport,
  formatSarif,
  proveAnnotations,
  runAnnotations,
  shouldUseAscii,
  shouldUseColor,
  unmatchedClause,
  unreadFamilyClause,
} from './reporter.js';
import { DEFAULT_CONCURRENCY, DEFAULT_MAX_SNIPPETS, runSpecGuard, splitList, type RunOptions } from './runner.js';
import type { IgnoreStatus } from './specs.js';
import { createSession, runWatch } from './watch.js';
import type { EnginePreference } from './engine.js';
import type { CiteFamily, ConfigUse, Grammar } from './types.js';

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_ERROR = 2;

export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  env: NodeJS.ProcessEnv;
  cwd: string;
  isTTY: boolean;
  /**
   * Where `spec-guard mcp` reads its messages, and where a watch session hears
   * Enter. Nothing else reads input.
   */
  stdin?: Readable;
  /** Writes to stdout as it is, with no newline added: a watch session redraws. */
  write?: (text: string) => void;
  /** Starts a recursive watch on a directory; a test passes one it drives itself. */
  watch?: typeof watchTree;
  /** Registers what Ctrl+C and SIGTERM do, and returns how to unregister it. */
  onInterrupt?: (handler: () => void) => () => void;
}

/**
 * What the command line asked for: a run, a query, a server, a proof that the
 * rules can fail, the citations of specs in code comments, or who depends on a
 * path.
 */
export type Command = 'check' | 'query' | 'mcp' | 'prove' | 'cites' | 'claims' | 'impact';

/** The words that name a command when they come first. */
const COMMANDS: ReadonlySet<string> = new Set<Command>(['query', 'mcp', 'prove', 'cites', 'claims', 'impact']);

/** How a finished run is written out. */
export type OutputFormat = 'human' | 'json' | 'sarif' | 'github' | 'gitlab';

/**
 * The formats each command writes. A command that lists rules rather than
 * findings has nothing to put on a line of code, so it has no SARIF, GitHub or
 * GitLab form; `mcp` writes the protocol, and refuses `--format` altogether.
 */
const FORMATS: Readonly<Record<Exclude<Command, 'mcp'>, readonly OutputFormat[]>> = {
  check: ['human', 'json', 'sarif', 'github', 'gitlab'],
  prove: ['human', 'json', 'sarif', 'github', 'gitlab'],
  cites: ['human', 'json', 'sarif', 'github', 'gitlab'],
  claims: ['human', 'json', 'sarif', 'github', 'gitlab'],
  query: ['human', 'json'],
  impact: ['human', 'json'],
};

/** What a command without line-level formats lists instead of results, for the message refusing one. */
const LISTS: Readonly<Partial<Record<Command, string>>> = { query: 'rules', impact: 'files and rules' };

/** `a or b`, `a, b or c`: every command that takes a format has at least two. */
function either(words: readonly string[]): string {
  return `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]!}`;
}

export interface CliOptions {
  command: Command;
  patterns: string[];
  /** The paths `spec-guard query` and `spec-guard impact` ask about, and the ones `spec-guard cites` reads. */
  paths: string[];
  /** How many imports away `spec-guard impact` follows dependents; all of them when absent. */
  depth?: number;
  /** The run report `spec-guard prove` takes as its base, resolved: only the rules changed since it are proved. */
  base?: string;
  /** The documents comments cite, from a configuration; derived from the specs when absent. */
  cites?: CiteFamily[];
  /** The claims check's entry, from the configuration alone. */
  claims?: ClaimsConfig;
  root: string;
  verbose: boolean;
  failFast: boolean;
  format: OutputFormat;
  /** Kept as its own field so `--json` remains exactly what it always was. */
  json: boolean;
  engine: EnginePreference;
  allowMissingTargets: boolean;
  defaultSkips: boolean;
  /** A file's comment syntax, by extension or file name; the configuration's alone, with no flag. */
  comments?: Record<string, string>;
  /** The folders where module names start, from a configuration; there is no flag. */
  roots?: string[];
  /** The configuration's `grammar`. */
  grammar?: Grammar;
  /**
   * `--strict-grammar`: the strict grammar whatever the configuration says,
   * with the configuration's `allow` when it is strict there too. Its own
   * field, since a flag that set `grammar` would override the configuration
   * and drop that list.
   */
  strictGrammar: boolean;
  /** Paths no assertion looks at, beside each directive's own exclude. */
  exclude: string[];
  /** `--ignore-status` either way, or the configuration's `ignoreStatus`, a list of spec patterns among its values. */
  ignoreStatus: IgnoreStatus;
  strictTargets: boolean;
  allowEmptyScope: boolean;
  printBaseline: boolean;
  includeSpecs: boolean;
  allowEmpty: boolean;
  maxSnippets: number;
  concurrency: number;
  color?: boolean;
  /**
   * How a report's marks are drawn, where the command line said: true for
   * `--ascii`, false for `--no-ascii`, and undefined for neither, which
   * leaves it to the environment. ADR-0014.
   */
  ascii?: boolean;
  /** Re-run as the tree changes, until stopped. ADR-0014. */
  watch: boolean;
  help: boolean;
  version: boolean;
  /**
   * The configurable options the command line set, either way.
   *
   * A configuration fills in only what is not here, so a flag always wins - and
   * `--strict` given alongside `"strict": true` is still reported as the command
   * line's doing, not the file's.
   */
  fromCommandLine: Set<ConfigKey>;
}

export class UsageError extends Error {}

/**
 * The installed version, or `0.0.0` when the manifest cannot say.
 *
 * The manifest is a parameter so the fallback can be tested: it is what a
 * broken install reports instead of crashing, and a fallback nothing runs is a
 * fallback nobody knows still works.
 */
export function version(manifest = '../package.json'): string {
  try {
    const require = createRequire(import.meta.url);
    const pkg = require(manifest) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const HELP = `spec-guard - hold your code to what your Markdown says about it

Usage
  spec-guard [patterns...] [options]     execute the directives in the specs
  spec-guard query <paths...> [options]  list the rules in force for files or directories
  spec-guard mcp [options]               serve the rules to an AI agent over MCP on stdio
  spec-guard prove [patterns...] [options]
                                         show each rule a violation of itself, in memory, and report any that pass
  spec-guard cites [paths...] [options]  check that each spec a code comment cites exists and is in force
  spec-guard claims [options]            hold each claim a specification labels to the evidence its label asks for
  spec-guard impact <paths...> [options] the files that depend on each path, and the rules in play there

Patterns
  Globs or paths to the Markdown specs to execute. A directory expands to the
  Markdown files inside it. Defaults to "docs/**/*.md" when omitted. query,
  mcp, cites and impact take theirs from --spec.

Options
  -r, --root <path>       Codebase root that assertions are resolved against, a directory (default: cwd)
      --spec <pattern>    A spec glob or path; repeatable (default: "docs/**/*.md")
      --verbose           Print passing assertions too
      --watch             Run again as the tree changes, until Ctrl+C (human output only)
      --fail-fast         Stop at the first failing assertion
      --json              Emit a machine-readable JSON report (same as --format json)
      --format <name>     human (or pretty) | json | sarif | github | gitlab  (sarif uploads to code scanning,
                          github annotates a pull request from the log, gitlab is Code Quality)
      --engine <name>     auto | rg | js  (default: auto - scanner for small trees, ripgrep for big ones)
                          ripgrep is rg on PATH, or the program SPEC_GUARD_RG names; where that
                          is no ripgrep that runs, rg is exit 2 and auto leaves it to the scanner
      --strict            Treat analysis that could not be completed, and a run that
                          executed no assertion, as a failure
      --allow-missing-targets
                          Tolerate target paths that do not exist (they fail by default)
      --allow-empty-scope Tolerate assertions whose scope holds no files (they fail by default)
      --print-baseline    Print the baseline="..." that would exempt today's violations, and exit
      --no-default-skips  Search .git, .hg, .svn and node_modules too, and the other git work trees
                          below the root
      --exclude <globs>   Paths no assertion looks at, beside each directive's exclude; repeatable
      --ignore-status     Execute directives in documents not in force too (see Directives)
      --include-specs     Also count matches inside the spec files themselves
      --strict-grammar    Read a directive only as name="value" pairs written one way, and
                          refuse the rest (see Configuration)
      --max-snippets <n>  Failure snippets per assertion (default: ${DEFAULT_MAX_SNIPPETS})
      --concurrency <n>   Assertions executed, or rules proved, in parallel, 1 or more (default: ${DEFAULT_CONCURRENCY})
      --depth <n>         impact: follow dependents at most n imports away (default: all)
      --base <file>       prove: prove only the rules whose directive changed since the run report
                          (--json) in file. A rule skipped as unchanged is not proved again
                          against code changed since the base
      --allow-empty       Let a run, prove or impact through when no spec file matched, or when
                          one pattern matched none beside others that did (not an assertion)
      --color/--no-color  Force colour on or off (NO_COLOR, FORCE_COLOR and TERM=dumb are honoured)
      --ascii/--no-ascii  Write a report in ASCII, its marks as + x ! o, or with their Unicode
                          forms, on any platform. Without either, SPEC_GUARD_ASCII asks for
                          ASCII unless it is empty, 0 or false
  -h, --help              Show this help
  -v, --version           Print the version; -v only alone on the line

  An option that is set and names nothing is refused, exit 2, never read as if
  it were not there: an empty --root or spec pattern, --exclude "," (--exclude=
  with nothing clears the list), --concurrency 0, a root that is no directory,
  and a value given to an option that takes none, as in --strict=false.

  An option given beside its own opposite is refused the same way, in either
  order, since one of the two would go unread: --strict beside --no-strict,
  --color beside --no-color, and each other pair. The same option given twice
  is read as once.

  So is an option that takes one value and is given two, since the first of
  them would go unread: --root a --root b, --format json --format sarif, and
  --json beside a --format that names another format. The same value given
  twice is read as once, as --json beside --format json is, and on Windows
  a drive letter names its volume in either case, so --root C:\\x beside
  --root c:\\x is one root. --spec and --exclude are lists, and each use adds
  to its list. Such a line is refused with --help or --version on it too, as
  a line with a pair is. And --help beside --version is refused, in either
  order: a line gets one answer.

  A spec pattern that matches no file, beside others that do, is refused the
  same way and by name, since none of its rules was read: a run, prove, impact
  and query exit 2. --allow-empty lets the first three through and still names
  it; --watch and mcp carry on, and say which pattern it is; cites names it
  and goes on, and exits 1 for it under --strict (see cites, below).

Configuration
  package.json in the root can hold specs, exclude, engine, strict,
  allowMissingTargets, allowEmptyScope, ignoreStatus, includeSpecs, defaultSkips,
  comments, roots, grammar, maxSnippets and concurrency under "specGuard"; a root with no package.json can
  keep them in .spec-guard.json instead, but not in both. A flag wins over the
  file, every on/off option there also takes its opposite (--no-strict,
  --default-skips, ...), and --exclude= with nothing clears exclude.
  "cites": [{ "id": "ADR-{n}", "files": "docs/adr/{n}-*.md" }] names the
  documents code comments cite; without it, cites reads them off the titles of
  numbered specs. A record named by its file or heading is cited by name:
  { "id": "[[{slug}]]", "files": "docs/records/{slug}.md" }, or "headings":
  "docs/rules/*.md" with "level" (2 when absent). "claims": { "files": ["spec/*.md"], "labels": { "Implemented":
  { "evidence": "test" } }, "testPrefixes": ["fn test_"] } names the claims spec-guard
  claims holds to their evidence. "comments": { ".dsl": "c-like", "LICENSE-MIT": "none" } names
  the comment syntax of a file the built-in table does not know, by extension or
  file name, as one of c-like, javascript, c#, rust, go, hash, shell, yaml,
  sql-like, lean, php, markup or none. "roots": ["formal"] names the folders where
  Lean's module names start, when a lakefile beside them is not where they do.
  "grammar": "strict" reads each directive only as lowercase name="value" pairs,
  each once, with no backslash, and refuses the rest; { "mode": "strict", "allow":
  ["regex", "ignore-case"] } lets a rule write those two, which widen a match.

Directives
  <!-- @assert-absence target="src/" symbol="LegacyGateway" exclude="src/legacy/**" -->
  <!-- @assert-count   target="src/" symbol="SessionManager" expected="1" -->
  <!-- @assert-present file="SECURITY.md" -->
  <!-- @assert-import-cycle target="src/" types="ignore" -->
  <!-- @assert-layers target="src/" order="domain, application, infrastructure" -->
  <!-- @assert-structure target="src/" exclude="*.test.ts" partner="[name].test.ts" -->

  Matches inside comments do not count; add comments="include" to count them.
  An assertion whose scope holds no files fails; add allow-empty="true" to allow it.
  A document whose status is draft, proposed, rejected, deprecated, superseded,
  archived or deferred is reported and not executed; --ignore-status runs it
  anyway.
  "ignoreStatus": ["specs/**/*.md"] in the configuration reads the documents it
  matches with no status, so they are in force: for Spec Kit's specifications,
  which are all Draft.
  The status is read in English, whatever language the document is written in:
  status: superseded.

prove adds, changes or removes files in memory only - never on disk - to make
the violation each rule forbids, and runs the rule over that tree. A rule that
still passes survived, and exits 1; one no violation could be made for is
unprovable, and exits 1 under --strict. With --base, a rule whose directive the
base report's run read and passed, written the same in the same spec, is
skipped as unchanged: the base's own proof proved it, against the code as it
was there, and a change to its target's code alone does not prove it again. A
base from another release or grammar has every rule proved, and says why.

cites reads comment text only - not strings, not Markdown - for ids such as
ADR-0007, ADR-7 and ADR-007, which are one document, and for record names
such as [[use-postgres]]. A ghost citation names no document, and exits 1; so
does an ambiguous one, a name two documents hold, and a malformed one, text in
the citation's shape that is no record's name. A stale one names a document
superseded, deprecated, rejected, archived or deferred, and exits 1 under
--strict. A family whose files match no document exits 2, and so does a file
under a {slug} pattern that names no record. A spec pattern that matches no
file beside others that do is named on stderr. Without "cites" in the
configuration the families are read off the specs, so one kept under that
pattern was not read and no citation of it was looked for: exit 1 under
--strict. Families "cites" names lose nothing.

impact follows the import graph backwards: relative JavaScript, TypeScript and
Python imports that name a file. Go, Rust, C# and absolute Python imports name
modules, and are counted rather than followed; an import that names no file is
listed, never guessed at.

query answers from the specs alone, without reading the codebase, so it works
for a file that does not exist yet. mcp offers the same answer, a check,
impact's and the claims check, as the tools get_architectural_rules,
check_architecture, get_dependents and check_claims.

Exit codes
  0 all assertions passed   1 an assertion failed, or none ran under --strict
  2 spec-guard could not run   130 a --watch session was stopped`;

/**
 * Takes the next argv element as a value.
 *
 * A leading dash means the value was omitted and the next option got swallowed
 * ("--root --verbose"). That heuristic only applies here: in the `--opt=value`
 * form there is nothing ambiguous about a leading dash, so "--max-snippets=-1"
 * should be told it wants a non-negative integer rather than that it is missing
 * a value.
 */
function requireValue(name: string, value: string | undefined): string {
  if (value === undefined || value.startsWith('-')) {
    throw new UsageError(`Option ${name} requires a value.`);
  }
  return value;
}

function positiveInteger(name: string, value: string): number {
  if (!/^\d+$/.test(value)) throw new UsageError(`Option ${name} expects a non-negative integer, got "${value}".`);
  return Number.parseInt(value, 10);
}

/**
 * Options that mean nothing to a command, by command.
 *
 * Refused rather than ignored: `spec-guard query --strict` accepting the flag
 * and doing nothing with it would tell someone their query was strict. A query
 * takes `--no-color`, which is true of its output already and is what a script
 * passes to every command it runs; `--color` it refuses, since it would promise
 * colour a query never prints.
 *
 * `--ascii` and `--no-ascii` go the same way. A query and `impact` draw no
 * mark, so `--ascii` is true of what they write and is taken, and `--no-ascii`
 * would promise marks neither draws and is refused. The server takes neither,
 * as it takes neither of the colour pair (ADR-0014, amended 2026-10-12).
 */
const NOT_FOR: Record<Exclude<Command, 'check'>, ReadonlySet<string>> = {
  query: new Set([
    '--strict-grammar',
    '--verbose',
    '--watch',
    '--fail-fast',
    '--engine',
    '--strict',
    '--no-strict',
    '--allow-missing-targets',
    '--no-allow-missing-targets',
    '--allow-empty-scope',
    '--no-allow-empty-scope',
    '--print-baseline',
    '--allow-empty',
    '--max-snippets',
    '--concurrency',
    '--color',
    '--no-ascii',
  ]),
  // Who depends on a path is answered from the graph, and the rules from the
  // specs, as a query answers them: nothing is run, so nothing about running
  // applies. `--allow-empty` does: the dependents are an answer without specs.
  impact: new Set([
    '--strict-grammar',
    '--verbose',
    '--watch',
    '--fail-fast',
    '--engine',
    '--strict',
    '--no-strict',
    '--allow-missing-targets',
    '--no-allow-missing-targets',
    '--allow-empty-scope',
    '--no-allow-empty-scope',
    '--print-baseline',
    '--max-snippets',
    '--concurrency',
    '--color',
    '--no-ascii',
  ]),
  mcp: new Set(['--verbose', '--watch', '--fail-fast', '--json', '--format', '--print-baseline', '--allow-empty', '--color', '--no-color', '--ascii', '--no-ascii']),
  // A proof runs every rule, one at a time, with the scanner reading through a
  // door ripgrep cannot see through, and prints no snippets.
  prove: new Set(['--watch', '--fail-fast', '--print-baseline', '--engine', '--max-snippets']),
  // Citations are read from comments, not from rules: nothing is executed, so
  // nothing about how rules run applies, and a document's status is the
  // answer rather than something to ignore.
  cites: new Set([
    '--strict-grammar',
    '--verbose',
    '--watch',
    '--fail-fast',
    '--engine',
    '--allow-missing-targets',
    '--no-allow-missing-targets',
    '--allow-empty-scope',
    '--no-allow-empty-scope',
    '--print-baseline',
    '--ignore-status',
    '--no-ignore-status',
    '--include-specs',
    '--no-include-specs',
    '--max-snippets',
    '--concurrency',
    '--allow-empty',
  ]),
  // Claims are read from the documents the configuration names, and their
  // evidence proved as `prove` proves a rule, so no spec is named. A
  // document's status decides whether its rule is evidence, unless
  // `ignoreStatus` says otherwise, which the command line can override as it
  // can for every other command (ADR-0010, amended 2026-11-11).
  claims: new Set([
    '--strict-grammar',
    '--spec',
    '--allow-missing-targets',
    '--no-allow-missing-targets',
    '--allow-empty-scope',
    '--no-allow-empty-scope',
    '--watch',
    '--fail-fast',
    '--engine',
    '--print-baseline',
    '--include-specs',
    '--no-include-specs',
    '--max-snippets',
    '--concurrency',
    '--allow-empty',
  ]),
};

/**
 * Options a watch session refuses, and why.
 *
 * Each makes sense only for one run whose output or exit code something reads:
 * a session prints for a person, never exits on its own, and scans in-process
 * so it can see what each rule read (ADR-0014).
 */
const NOT_WITH_WATCH: ReadonlyArray<[option: string, reason: string]> = [
  ['--json', 'a session prints reports for a person, not one document'],
  ['--format', 'a session prints reports for a person, not one document'],
  ['--print-baseline', 'it prints once and exits'],
  ['--fail-fast', 'a session runs every rule, so each report can be compared with the last'],
  ['--allow-empty', 'a session has no exit code to relax'],
  ['--engine', 'a session always scans in-process, where it can see what each rule reads'],
];

/** The long name of an option, whichever way it was spelled. */
// No `-v`: it is read only alone on the line, where its long name decides
// nothing, as no other option is there to clash with it or not apply.
const LONG_NAMES: Readonly<Record<string, string>> = { '-r': '--root', '-h': '--help' };

/**
 * Why `-v` with anything else on the line is refused. It is `--version`, as
 * in the family's other tools, since round 30; until then it was `--verbose`,
 * and a script that still writes it so, `spec-guard check -v`, must stop with
 * exit 2 rather than print a version and pass (spec-core's ADR-0005).
 */
export const V_NOT_ALONE = '-v is --version, and is read only alone on the line; for passing assertions too, write --verbose';

/**
 * A resolved root as two of them are compared. On Windows a drive letter
 * names its volume in either case, so `--root C:\x` beside `--root c:\x` is
 * one directory asked for twice (spec-core's ADR-0005, amended 2026-10-19).
 * A resolved path starts with its drive letter there, and with a separator,
 * which has no case, everywhere else and for a UNC path: so the first
 * character is the one folded, on every host. The rest of the path is the
 * disk's to tell apart, and is compared as resolved. Folded down instead of
 * up, two letters compare alike, so that mutant is equivalent. So is the
 * whole path folded with the rest of it added as resolved, `.charAt(0)`
 * taken off: two keys made so are equal exactly where the first characters
 * fold alike and the rest is the same, as two made by this line are.
 */
export function comparedRoot(resolved: string): string {
  return `${resolved.charAt(0).toUpperCase()}${resolved.slice(1)}`;
}

/** Minimal, dependency-free argv parser. Supports `--flag value` and `--flag=value`. */
export function parseArgs(argv: readonly string[], cwd: string): CliOptions {
  const command: Command = COMMANDS.has(argv[0] as string) ? (argv[0] as Command) : 'check';
  const specs: string[] = [];
  const options: CliOptions = {
    command,
    patterns: [],
    paths: [],
    root: cwd,
    verbose: false,
    failFast: false,
    format: 'human',
    json: false,
    engine: 'auto',
    allowMissingTargets: false,
    defaultSkips: true,
    exclude: [],
    ignoreStatus: false,
    strictTargets: false,
    strictGrammar: false,
    allowEmptyScope: false,
    printBaseline: false,
    includeSpecs: false,
    allowEmpty: false,
    maxSnippets: DEFAULT_MAX_SNIPPETS,
    concurrency: DEFAULT_CONCURRENCY,
    watch: false,
    help: false,
    version: false,
    fromCommandLine: new Set(),
  };
  const set = options.fromCommandLine;
  /** Every option given, by its long name, for the refusals that depend on another option. */
  const given = new Set<string>();
  /**
   * What each thing that is one value was first asked to be: as the option
   * stood on the command line, for the refusal, and as it was read, since
   * `--root .` and `--root ./` name one directory and ask for one thing.
   */
  const asked = new Map<string, { written: string; read: string | number }>();
  /** The first two options that ask for one thing as two values, as each was written. */
  let unread: [first: string, second: string] | undefined;

  let onlyPositional = false;

  for (let index = command === 'check' ? 0 : 1; index < argv.length; index++) {
    const argument = argv[index] as string;

    if (onlyPositional || !argument.startsWith('-') || argument === '-') {
      if (command === 'mcp') throw new UsageError(`spec-guard mcp takes no arguments, got "${argument}". Name specs with --spec.`);
      if (command === 'claims') throw new UsageError(`spec-guard claims takes no arguments, got "${argument}". Name the documents in the configuration's "claims".`);
      (command === 'query' || command === 'cites' || command === 'impact' ? options.paths : options.patterns).push(argument);
      continue;
    }
    if (argument === '--') {
      onlyPositional = true;
      continue;
    }

    const equals = argument.indexOf('=');
    const name = equals === -1 ? argument : argument.slice(0, equals);
    const inlineValue = equals === -1 ? undefined : argument.slice(equals + 1);
    let valueTaken = false;
    const nextValue = (): string => {
      valueTaken = true;
      if (inlineValue !== undefined) return inlineValue;
      index += 1;
      return requireValue(name, argv[index]);
    };

    if (name === '-v' && argv.length !== 1) throw new UsageError(V_NOT_ALONE);
    const long = LONG_NAMES[name] ?? name;
    if (command !== 'check' && NOT_FOR[command].has(long)) {
      throw new UsageError(`Option ${name} does not apply to spec-guard ${command}.`);
    }
    given.add(long);
    // Called by an option that takes one value, with what it read: the same
    // thing asked twice is asked once, and a second value is kept for the
    // refusal below. An option is the thing it asks for, by its long name;
    // `--json` asks for a format.
    const asks = (read: string | number, value?: string, thing = long): void => {
      const written = value === undefined ? name : `${name} ${JSON.stringify(value)}`;
      const first = asked.get(thing);
      if (first === undefined) asked.set(thing, { written, read });
      else if (first.read !== read) unread ??= [first.written, written];
    };

    switch (name) {
      // A line gets one answer, and each of these asks for one: given both,
      // in either order, one would go unread (ADR-0014, amended 2026-10-18).
      case '-h':
      case '--help':
        options.help = true;
        asks(long, undefined, 'an answer');
        break;
      case '-v':
      case '--version':
        options.version = true;
        asks(long, undefined, 'an answer');
        break;
      case '--verbose':
        options.verbose = true;
        break;
      case '--watch':
        options.watch = true;
        break;
      case '--fail-fast':
        options.failFast = true;
        break;
      case '--json':
        options.json = true;
        options.format = 'json';
        asks('json', undefined, '--format');
        break;
      case '--format': {
        const raw = nextValue();
        const written = raw.toLowerCase();
        // `pretty` is `human`, the word spec-graph uses for the same report:
        // either is read by both until the family settles on one after the
        // format freeze (spec-core's ADR-0005, amended 2026-11-12).
        // Whether it is a format at all is decided just below, by the lists.
        const named = written === 'pretty' ? 'human' : written;
        const value = named as OutputFormat;
        // mcp refused --format above, so every command that gets here writes one.
        const formats = FORMATS[command as Exclude<Command, 'mcp'>];
        if (!formats.includes(value)) {
          // Only a command that lists leaves out one of check's formats, so
          // one refused here is refused by a command LISTS names.
          throw new UsageError(
            FORMATS.check.includes(value)
              ? `spec-guard ${command} has no ${value} format: it lists ${LISTS[command] as string}, not results. Expected ${either(formats)}.`
              : `Unknown format "${value}". Expected ${either(formats)}.`,
          );
        }
        options.format = value;
        options.json = value === 'json';
        asks(value, raw);
        break;
      }
      case '--strict':
      case '--no-strict':
        options.strictTargets = name === '--strict';
        set.add('strict');
        break;
      case '--allow-missing-targets':
      case '--no-allow-missing-targets':
        options.allowMissingTargets = name === '--allow-missing-targets';
        set.add('allowMissingTargets');
        break;
      case '--allow-empty-scope':
      case '--no-allow-empty-scope':
        options.allowEmptyScope = name === '--allow-empty-scope';
        set.add('allowEmptyScope');
        break;
      case '--print-baseline':
        options.printBaseline = true;
        break;
      case '--default-skips':
      case '--no-default-skips':
        options.defaultSkips = name === '--default-skips';
        set.add('defaultSkips');
        break;
      // Repeatable, each value a list as exclude="..." takes one. Given at all, it
      // replaces the configuration's list, and --exclude= with nothing clears it.
      case '--exclude': {
        const value = nextValue();
        const patterns = splitList(value);
        // Nothing at all clears the list, as docs/reference/cli.md says.
        // Separators with nothing between them are a list somebody built from
        // values that were not there, and clearing the configuration's for it
        // widened the run.
        if (patterns.length === 0 && value.trim() !== '') {
          throw new UsageError(`Option --exclude names no path in ${JSON.stringify(value)}. Give it paths or globs, or --exclude= with nothing to clear the list.`);
        }
        const error = excludeListError(patterns);
        if (error !== null) throw new UsageError(`Option --exclude has an ${error}.`);
        options.exclude.push(...patterns);
        set.add('exclude');
        break;
      }
      case '--ignore-status':
      case '--no-ignore-status':
        options.ignoreStatus = name === '--ignore-status';
        set.add('ignoreStatus');
        break;
      case '--include-specs':
      case '--no-include-specs':
        options.includeSpecs = name === '--include-specs';
        set.add('includeSpecs');
        break;
      case '--strict-grammar':
        options.strictGrammar = true;
        break;
      case '--allow-empty':
        options.allowEmpty = true;
        break;
      case '--color':
        options.color = true;
        break;
      case '--no-color':
        options.color = false;
        break;
      case '--ascii':
        options.ascii = true;
        break;
      case '--no-ascii':
        options.ascii = false;
        break;
      case '-r':
      case '--root': {
        const value = nextValue();
        // An empty path resolves to the working directory: `--root "$DIR"` with
        // the variable unset ran there, and reported on a tree nobody had named.
        // Shown as JSON, where a tab or a line break in it can be seen.
        if (value.trim() === '') {
          throw new UsageError(`Option ${name} expects a directory, got ${JSON.stringify(value)}. Name one, or leave the option out to run in the working directory.`);
        }
        options.root = path.resolve(cwd, value);
        asks(comparedRoot(options.root), value);
        break;
      }
      case '--spec':
        specs.push(nextValue());
        break;
      case '--engine': {
        const raw = nextValue();
        const value = raw.toLowerCase();
        try {
          options.engine = engineNamed(value);
        } catch (error) {
          throw new UsageError((error as ConfigError).message);
        }
        set.add('engine');
        asks(options.engine, raw);
        break;
      }
      case '--max-snippets': {
        const value = nextValue();
        options.maxSnippets = positiveInteger(name, value);
        set.add('maxSnippets');
        asks(options.maxSnippets, value);
        break;
      }
      case '--concurrency': {
        // Refused as the configuration's key refuses it. Made 1, it was a run
        // somebody had asked something else of.
        const value = nextValue();
        const concurrency = positiveInteger(name, value);
        if (concurrency === 0) throw new UsageError('Option --concurrency expects 1 or more: a concurrency of 0 would run no search.');
        options.concurrency = concurrency;
        set.add('concurrency');
        asks(concurrency, value);
        break;
      }
      case '--base': {
        if (command !== 'prove') throw new UsageError('Option --base applies only to spec-guard prove.');
        const value = nextValue();
        if (value.trim() === '') throw new UsageError(`Option ${name} expects a run report written by --json, got ${JSON.stringify(value)}.`);
        options.base = path.resolve(cwd, value);
        asks(options.base, value);
        break;
      }
      case '--depth': {
        if (command !== 'impact') throw new UsageError('Option --depth applies only to spec-guard impact.');
        const value = nextValue();
        const depth = positiveInteger(name, value);
        if (depth === 0) throw new UsageError('Option --depth expects 1 or more: a depth of 0 would follow no import.');
        options.depth = depth;
        asks(depth, value);
        break;
      }
      default:
        throw new UsageError(`Unknown option "${name}". Run spec-guard --help.`);
    }
    // An option that is on when it is given was on whatever came after its
    // "=": `--strict=false` was strict, `--default-skips=false` skipped, and
    // `--allow-empty=false` let an empty run through.
    if (inlineValue !== undefined && !valueTaken) {
      throw new UsageError(
        `Option ${name} takes no value, got "${inlineValue}". Give it alone or leave it out; an option a configuration can set has an opposite that turns it off, as --no-strict is to --strict.`,
      );
    }
  }

  // An option beside its own opposite, in either order: one of the two would
  // go unread, and a line that asks for both was not meant. The last of them
  // won, with no word of the other, for every pair but the one that draws the
  // marks (ADR-0014, amended 2026-10-12). Named by the option that turns
  // something on, whichever came first. The same option twice asks for one
  // thing and is read as once, and an opposite alone is what overrides a
  // configuration.
  for (const off of given) {
    // `--no-strict` is `--strict` turned off. An option that begins any other
    // way reads back as itself, and is no pair with itself.
    const on = off.replace('--no-', '--');
    if (on !== off && given.has(on)) {
      throw new UsageError(`Option ${on} is given beside ${off}, and one of the two would go unread. Give one of the two.`);
    }
  }

  // Two values for a thing that is one: the later was read and the earlier
  // went unread, with no word of it, for each option that takes one value and
  // for `--json` beside a `--format` that names another format (ADR-0014,
  // amended 2026-10-14), and the help was printed for `--help` beside
  // `--version` (amended 2026-10-18). Named in the order they were given, each
  // as it was written. Refused with `--help` or `--version` on the line too,
  // as the pair above is: both are a wrong command line, and one tool does not
  // answer the two first for some wrong lines and after others.
  if (unread !== undefined) {
    throw new UsageError(`Option ${unread[0]} is given beside ${unread[1]}, and one of the two would go unread. Give one of the two.`);
  }

  if (options.watch) {
    for (const [option, reason] of NOT_WITH_WATCH) {
      if (given.has(option) && !(option === '--format' && options.format === 'human')) {
        throw new UsageError(`Option ${option} does not apply to spec-guard --watch: ${reason}.`);
      }
    }
  }

  options.patterns.push(...specs);
  if (options.patterns.length > 0) set.add('specs');
  if (options.patterns.length === 0) options.patterns = ['docs/**/*.md'];
  if (command === 'query' && options.paths.length === 0 && !options.help && !options.version) {
    throw new UsageError('spec-guard query needs a path to ask about, e.g. spec-guard query src/domain/user.ts.');
  }
  if (command === 'impact' && options.paths.length === 0 && !options.help && !options.version) {
    throw new UsageError('spec-guard impact needs a path to ask about, e.g. spec-guard impact src/db/client.ts.');
  }
  return options;
}

/** The configurable options a query reads; the rest are about running rules. */
const QUERY_KEYS: ReadonlySet<ConfigKey> = new Set<ConfigKey>(['specs', 'exclude', 'ignoreStatus', 'includeSpecs', 'defaultSkips']);

/** The configurable options a citation check reads: which specs, what to leave out, and how strictly. */
const CITES_KEYS: ReadonlySet<ConfigKey> = new Set<ConfigKey>(['specs', 'exclude', 'strict', 'defaultSkips', 'comments', 'cites']);

/**
 * The configurable options a claims check reads: its own entry, and what
 * decides whether a count under a claim finds its test. A missing target or an
 * empty scope fails a count of at least one either way, so neither is read.
 */
const CLAIMS_KEYS: ReadonlySet<ConfigKey> = new Set<ConfigKey>(['exclude', 'ignoreStatus', 'defaultSkips', 'comments', 'claims']);

/** The configurable options a proof reads: what decides whether a rule passes, and not how a run is scheduled. */
const PROVE_KEYS: ReadonlySet<ConfigKey> = new Set<ConfigKey>([
  'specs',
  'exclude',
  'strict',
  'allowMissingTargets',
  'allowEmptyScope',
  'ignoreStatus',
  'includeSpecs',
  'defaultSkips',
  'comments',
  'roots',
  'grammar',
]);

/** Where each key of a configuration lands on the command line's options. */
const SETTERS: { [Key in ConfigKey]-?: (options: CliOptions, value: NonNullable<ProjectConfig[Key]>) => void } = {
  specs: (options, value) => {
    options.patterns = [...value];
  },
  exclude: (options, value) => {
    options.exclude = [...value];
  },
  engine: (options, value) => {
    options.engine = value;
  },
  strict: (options, value) => {
    options.strictTargets = value;
  },
  allowMissingTargets: (options, value) => {
    options.allowMissingTargets = value;
  },
  allowEmptyScope: (options, value) => {
    options.allowEmptyScope = value;
  },
  ignoreStatus: (options, value) => {
    options.ignoreStatus = value;
  },
  includeSpecs: (options, value) => {
    options.includeSpecs = value;
  },
  defaultSkips: (options, value) => {
    options.defaultSkips = value;
  },
  comments: (options, value) => {
    options.comments = { ...value };
  },
  roots: (options, value) => {
    options.roots = [...value];
  },
  grammar: (options, value) => {
    options.grammar = grammarOf(value);
  },
  maxSnippets: (options, value) => {
    options.maxSnippets = value;
  },
  concurrency: (options, value) => {
    options.concurrency = value;
  },
  cites: (options, value) => {
    options.cites = value.map((family) => ({ ...family }));
  },
  claims: (options, value) => {
    options.claims = value;
  },
};

/**
 * Fills in what the command line left unset from a configuration, and says what
 * it took.
 *
 * A key the command does not read is neither applied nor overridden: `strict`
 * is written for the runs, and a query that ignores it has not been told
 * anything about strictness. A watch session scans in-process, so `engine` is
 * not one of its keys either. Returns nothing when the configuration had
 * nothing to say to this command, so a report says nothing about it.
 */
export function applyConfig(options: CliOptions, config: ProjectConfig, file = 'package.json'): ConfigUse | undefined {
  const applied: ConfigKey[] = [];
  const overridden: ConfigKey[] = [];
  for (const key of CONFIG_KEYS) {
    const value = config[key];
    if (value === undefined) continue;
    const reads =
      options.command === 'query' || options.command === 'impact'
        ? QUERY_KEYS.has(key)
        : options.command === 'prove'
          ? PROVE_KEYS.has(key)
          : options.command === 'cites'
            ? CITES_KEYS.has(key)
            : options.command === 'claims'
              ? CLAIMS_KEYS.has(key)
              : key !== 'cites' && key !== 'claims' && !(options.watch && key === 'engine');
    if (!reads) continue;
    if (options.fromCommandLine.has(key)) {
      overridden.push(key);
      continue;
    }
    (SETTERS[key] as (target: CliOptions, given: unknown) => void)(options, value);
    applied.push(key);
  }
  return applied.length + overridden.length === 0 ? undefined : { file, applied, overridden };
}

/** Reads the root's configuration from disk and applies it, or says why it cannot. */
async function configure(options: CliOptions, io: CliIO): Promise<{ use: ConfigUse | undefined } | null> {
  try {
    const found = await findConfig(options.root, (file) => readText(nodeIo, file));
    return { use: applyConfig(options, found.config, found.file) };
  } catch (error) {
    // Everything loadConfig throws is a ConfigError: a read that fails is turned
    // into one, and parsing throws nothing else. A test for any other kind of
    // error would be a test of a branch no input can reach.
    io.stderr(`spec-guard: ${(error as Error).message}`);
    return null;
  }
}

/** The grammar a run reads: `--strict-grammar` turns strict on and keeps a strict configuration's `allow`. */
export function grammarFor(options: CliOptions): Grammar | undefined {
  if (!options.strictGrammar) return options.grammar;
  return { mode: 'strict', allow: options.grammar?.mode === 'strict' ? options.grammar.allow : [] };
}

/** The run a set of command-line options asks for. */
function runOptionsOf(options: CliOptions): Omit<RunOptions, 'patterns' | 'root' | 'select'> {
  return {
    engine: options.engine,
    failFast: options.failFast,
    allowMissingTargets: options.allowMissingTargets,
    allowEmptyScope: options.allowEmptyScope,
    defaultSkips: options.defaultSkips,
    comments: options.comments,
    roots: options.roots,
    grammar: grammarFor(options),
    exclude: options.exclude,
    ignoreStatus: options.ignoreStatus,
    strictTargets: options.strictTargets,
    includeSpecs: options.includeSpecs,
    concurrency: options.concurrency,
    maxSnippets: options.maxSnippets,
  };
}

/**
 * What a refusal offers besides removing the pattern: `refused` is a command
 * `--allow-empty` would let through, and `final` one that takes no such
 * option, a query. Each is looked up by its name, where a comparison with one
 * of them read any other word as the second.
 */
const WAY_THROUGH = literal({
  refused: ', or give --allow-empty where a pattern is meant to match nothing',
  final: '',
});

/**
 * What is said of spec patterns that matched no file beside ones that did,
 * or null when every pattern matched.
 *
 * Only a pattern somebody wrote gets here. The one spec-guard reads when none
 * is given is alone, so it matches or leaves no spec at all, which each
 * command answers as it always has. A pattern written and matching nothing
 * is most often a directory that was renamed: every rule in it stopped
 * running, and the run reported on the rest as if that were all of them. So
 * each is named, with where it was written and what to do about it, and the
 * caller decides whether the command goes on (ADR-0014, amended 2026-10-11).
 *
 * `allowed` is for a command `--allow-empty` let through, and the other two
 * for one that refuses: see `WAY_THROUGH`. `lost` is what a command that
 * goes on says the pattern cost it, a clause that follows the naming: `cites`
 * takes no `--allow-empty` either, and names the pattern as a query does.
 */
function unmatchedLine(
  unmatched: readonly string[] | undefined,
  use: ConfigUse | undefined,
  as: 'allowed' | keyof typeof WAY_THROUGH,
  lost = '',
): string | null {
  if (unmatched === undefined) return null;
  const named = `spec-guard: ${unmatchedClause(unmatched)}${lost}`;
  if (as === 'allowed') return `${named}, which --allow-empty lets through.`;
  const where = use?.applied.includes('specs') ? ` from "specs" in ${use.file}` : '';
  return `${named}. Remove ${unmatched.length === 1 ? 'it' : 'them'}${where}${WAY_THROUGH[as]}.`;
}

/**
 * That no spec matched, and where they would have, when the root lies inside a
 * repository whose top is above it and the patterns match there: run from a
 * subdirectory, `docs/**\/*.md` is read from the subdirectory (round 29).
 */
async function noSpecsMatched(patterns: readonly string[], root: string): Promise<string> {
  const said = `spec-guard: no spec files matched ${patterns.map((p) => `"${p}"`).join(', ')}`;
  const top = await repositoryAbove(root);
  if (top === null) return said;
  const found = await expandSpecs(patterns, top);
  if (found.files.length === 0) return said;
  const relative = toPosix(path.relative(root, top));
  return `${said} here; the repository starts at ${relative}, where ${found.files.length === 1 ? '1 spec matches' : `${found.files.length} specs match`}: run from there, or pass --root ${relative}`;
}

/** The nearest directory above `root` that holds a `.git`, or null when `root` holds one or none above does. */
export async function repositoryAbove(root: string): Promise<string | null> {
  const start = path.resolve(root);
  if ((await nodeIo.stat(path.join(start, '.git'))) !== null) return null;
  for (let current = path.dirname(start); ; current = path.dirname(current)) {
    if ((await nodeIo.stat(path.join(current, '.git'))) !== null) return current;
    if (path.dirname(current) === current) return null;
  }
}

/** The process's own streams, signals and filesystem watcher. */
export function defaultIO(): CliIO {
  return {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    env: process.env,
    cwd: process.cwd(),
    isTTY: Boolean(process.stdout.isTTY),
    stdin: process.stdin,
    write: (text) => process.stdout.write(text),
    watch: watchTree,
    // Unregistered as soon as a session starts to stop, so a second Ctrl+C
    // meets Node's own handler and ends the process at once.
    onInterrupt: (handler) => {
      process.on('SIGINT', handler);
      process.on('SIGTERM', handler);
      return () => {
        process.off('SIGINT', handler);
        process.off('SIGTERM', handler);
      };
    },
  };
}

/**
 * `spec-guard --watch`: a session over the root until Ctrl+C. ADR-0014.
 *
 * Each run reads the configuration again, through the session's door, from the
 * options as the command line left them - so an edit to package.json is a
 * changed fact like any other, and the command line still wins.
 */
async function runWatchSession(commandLine: CliOptions, io: CliIO): Promise<number> {
  const session = createSession({
    root: commandLine.root,
    settings: async (door) => {
      const options: CliOptions = { ...commandLine, patterns: [...commandLine.patterns] };
      const found = await findConfig(commandLine.root, (file) => readText(door, file));
      const config = applyConfig(options, found.config, found.file);
      return { patterns: options.patterns, run: runOptionsOf(options), config };
    },
  });
  const stdin = io.stdin;
  return runWatch({
    root: commandLine.root,
    session,
    watch: (listener, onError) => (io.watch ?? watchTree)(commandLine.root, (type, filename) => listener({ type, filename }), onError),
    write: io.write ?? ((text) => io.stdout(text.replace(/\n$/, ''))),
    isTTY: io.isTTY,
    reporter: {
      color: shouldUseColor({ isTTY: io.isTTY }, commandLine.color, io.env),
      verbose: commandLine.verbose,
      ascii: commandLine.ascii ?? shouldUseAscii(io.env),
    },
    onInterrupt: io.onInterrupt ?? (() => () => {}),
    ...(stdin === undefined
      ? {}
      : {
          onLine: (handler: () => void) => {
            const listener = (chunk: Buffer | string): void => {
              if (String(chunk).includes('\n')) handler();
            };
            stdin.on('data', listener);
            return () => {
              stdin.off('data', listener);
              // Paused, so a stdin that is a terminal stops holding the process
              // open once the session is over.
              stdin.pause();
            };
          },
        }),
  });
}

/** `spec-guard query`: prints the rules governing each path. */
async function runQuery(options: CliOptions, io: CliIO, use: ConfigUse | undefined): Promise<number> {
  let report;
  try {
    report = {
      ...(await queryRules({
        patterns: options.patterns,
        root: options.root,
        paths: options.paths,
        includeInactive: options.ignoreStatus === true,
        ignoreStatus: options.ignoreStatus,
        includeSpecs: options.includeSpecs,
        defaultSkips: options.defaultSkips,
        exclude: options.exclude,
      })),
      config: use,
    };
  } catch (error) {
    io.stderr(`spec-guard: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_ERROR;
  }

  if (report.specFiles.length === 0) {
    if (options.format === 'json') io.stdout(formatQueryJson(report, { version: version() }));
    else io.stderr(await noSpecsMatched(options.patterns, options.root));
    return EXIT_ERROR;
  }

  // The rules of a pattern that matched nothing are not in the answer, and
  // "no rules govern this path" would read the same with them and without:
  // refused, as no spec at all is. The document is still written for a script,
  // with the patterns in it; a person is told in the line alone.
  const unmatched = unmatchedLine(report.unmatchedSpecs, use, 'final');
  if (unmatched !== null) {
    if (options.format === 'json') io.stdout(formatQueryJson(report, { version: version() }));
    io.stderr(unmatched);
    return EXIT_ERROR;
  }

  io.stdout(options.format === 'json' ? formatQueryJson(report, { version: version() }) : formatQuery(report));
  return EXIT_OK;
}

/**
 * `spec-guard mcp`: serves until the client closes stdin.
 *
 * The configuration is read again for every request, from the options as the
 * command line left them. ADR-0012 refused to cache the rules in the server,
 * and a cached configuration is a cached rule: `"ignoreStatus": true` added
 * while an agent's session is open has to reach the next answer it gets.
 */
async function runMcp(options: CliOptions, commandLine: CliOptions, io: CliIO, use: ConfigUse | undefined): Promise<number> {
  if (!io.stdin) {
    io.stderr('spec-guard: mcp needs a readable stdin.');
    return EXIT_ERROR;
  }
  const handler = createMcpHandler({
    root: options.root,
    patterns: options.patterns,
    version: version(),
    run: runOptionsOf(options),
    claims: options.claims,
    settings: async () => {
      const fresh: CliOptions = { ...commandLine, patterns: [...commandLine.patterns] };
      const found = await findConfig(options.root, (file) => readText(nodeIo, file));
      const config = applyConfig(fresh, found.config, found.file);
      return { patterns: fresh.patterns, run: runOptionsOf(fresh), config, claims: fresh.claims };
    },
  });
  // stderr is the one channel the stdio binding leaves free for people.
  const from = use === undefined || use.applied.length === 0 ? '' : `, ${formatConfigUse({ ...use, overridden: [] }, options.exclude)}`;
  io.stderr(`spec-guard ${version()}: MCP server on stdio, rules from ${options.patterns.join(', ')} under ${options.root}${from}`);
  await serveStdio(io.stdin, io.stdout, handler);
  return EXIT_OK;
}

/**
 * `spec-guard prove`: each rule shown a violation of itself, in memory. ADR-0016.
 *
 * Exit 1 when a rule survived, or a directive could not be read; under
 * `--strict`, when a rule is unprovable too, since a rule nobody can show
 * failing is analysis that could not be completed.
 */
async function runProve(options: CliOptions, io: CliIO, use: ConfigUse | undefined): Promise<number> {
  let base: BaseReport | undefined;
  if (options.base !== undefined) {
    // A base that cannot be read cannot say what is unchanged: exit 2, never
    // a proof that skipped what it guessed was proved.
    try {
      base = readBase(await readText(nodeIo, options.base), path.relative(io.cwd, options.base) || options.base);
    } catch (error) {
      io.stderr(`spec-guard: ${error instanceof BaseError ? error.message : `the base report ${options.base} cannot be read: ${error instanceof Error ? error.message : String(error)}`}`);
      return EXIT_ERROR;
    }
    const mismatch = baseMismatch(base, { version: version(), grammar: grammarFor(options) ?? LENIENT });
    if (mismatch !== undefined) {
      io.stderr(`spec-guard: ${mismatch}`);
      base = undefined;
    }
  }
  let report;
  try {
    report = {
      ...(await proveSpecGuard({
        ...(base === undefined ? {} : { base: base.passed }),
        patterns: options.patterns,
        root: options.root,
        allowMissingTargets: options.allowMissingTargets,
        strictTargets: options.strictTargets,
        allowEmptyScope: options.allowEmptyScope,
        includeSpecs: options.includeSpecs,
        defaultSkips: options.defaultSkips,
        comments: options.comments,
        roots: options.roots,
        grammar: grammarFor(options),
        exclude: options.exclude,
        ignoreStatus: options.ignoreStatus,
        concurrency: options.concurrency,
      })),
      config: use,
    };
  } catch (error) {
    io.stderr(`spec-guard: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_ERROR;
  }

  if (report.summary.specs === 0 && (options.format === 'human' || options.format === 'github')) {
    io.stderr(await noSpecsMatched(options.patterns, options.root));
    return options.allowEmpty ? EXIT_OK : EXIT_ERROR;
  }
  // A pattern that matched nothing beside ones that did is refused as a run
  // refuses it. No spec at all is answered above and below, as it was, before
  // this line is reached: asking here whether any spec matched decides nothing.
  const unmatched = unmatchedLine(report.unmatchedSpecs, use, options.allowEmpty ? 'allowed' : 'refused');
  if (unmatched !== null && !options.allowEmpty && (options.format === 'human' || options.format === 'github')) {
    io.stderr(unmatched);
    return EXIT_ERROR;
  }
  const written =
    options.format === 'sarif'
      ? formatProveSarif(report, { version: version() })
      : options.format === 'json'
        ? formatProveJson(report, { version: version() })
        : options.format === 'gitlab'
          ? formatGitlab(proveAnnotations(report))
          : options.format === 'github'
            ? formatGithub(proveAnnotations(report))
            : formatProve(report, {
                color: shouldUseColor({ isTTY: io.isTTY }, options.color, io.env),
                verbose: options.verbose,
                ascii: options.ascii ?? shouldUseAscii(io.env),
              });
  // GitHub's commands are one per finding, and a proof with none has no line to write.
  if (written !== '') io.stdout(written);
  if (report.summary.specs === 0) return options.allowEmpty ? EXIT_OK : EXIT_ERROR;
  if (unmatched !== null) {
    io.stderr(unmatched);
    if (!options.allowEmpty) return EXIT_ERROR;
  }
  return report.ok && !(options.strictTargets && report.summary.unprovable > 0) ? EXIT_OK : EXIT_FAILED;
}

/**
 * `spec-guard impact`: the files that depend on each path, and the rules in
 * play there. ADR-0018. Exit 2 for a path outside the root or not there, and
 * when no spec matched, as a query does: the dependents are written, but "no
 * rules" over no specs is nothing measured, which the family contract says is
 * not clean. `--allow-empty` asks for the dependents alone.
 */
async function runImpact(options: CliOptions, io: CliIO, use: ConfigUse | undefined): Promise<number> {
  let report;
  try {
    report = await impactOf({
      patterns: options.patterns,
      root: options.root,
      paths: options.paths,
      // Absent and undefined are one answer to impactOf: every dependent.
      depth: options.depth,
      includeInactive: options.ignoreStatus === true,
      ignoreStatus: options.ignoreStatus,
      includeSpecs: options.includeSpecs,
      defaultSkips: options.defaultSkips,
      exclude: options.exclude,
    });
  } catch (error) {
    io.stderr(`spec-guard: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_ERROR;
  }
  const answered = { ...report, config: use };
  io.stdout(options.format === 'json' ? formatImpactJson(answered, { version: version() }) : formatImpact(answered));
  if (report.specFiles.length === 0) {
    if (options.format !== 'json') io.stderr(await noSpecsMatched(options.patterns, options.root));
    return options.allowEmpty ? EXIT_OK : EXIT_ERROR;
  }
  // The dependents are an answer whatever the specs are, and are written.
  // The rules of a pattern that matched nothing are missing from the rest of
  // it, which is refused as no spec at all is.
  const unmatched = unmatchedLine(report.unmatchedSpecs, use, options.allowEmpty ? 'allowed' : 'refused');
  if (unmatched === null) return EXIT_OK;
  io.stderr(unmatched);
  return options.allowEmpty ? EXIT_OK : EXIT_ERROR;
}

/**
 * `spec-guard cites`: the specs code comments cite, and whether each is still
 * there and in force. ADR-0017.
 *
 * Exit 1 for a ghost, and under `--strict` for a stale citation, a file
 * whose comments could not all be read, or a family that may have gone
 * unread with a spec pattern that matched no file; 2 when the answer could
 * not be trusted - a family whose files match no document, a path outside
 * the root.
 */
async function runCites(options: CliOptions, io: CliIO, use: ConfigUse | undefined): Promise<number> {
  let report;
  try {
    const paths = await Promise.all(options.paths.map((entry) => resolveQueryPath(entry, options.root)));
    for (const entry of paths) {
      if (!entry.exists) throw new CitesError(`"${entry.path}" does not exist, so there are no comments in it to read`);
    }
    report = {
      ...(await findCitations({
        root: options.root,
        patterns: options.patterns,
        // Undefined, as absent, derives the families from the specs.
        families: options.cites,
        ...(paths.length === 0 ? {} : { paths: paths.map((entry) => entry.path) }),
        exclude: options.exclude,
        defaultSkips: options.defaultSkips,
        comments: options.comments,
        strict: options.strictTargets,
      })),
      config: use,
    };
  } catch (error) {
    io.stderr(`spec-guard: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_ERROR;
  }
  const written =
    options.format === 'json'
      ? formatCitesJson(report, { version: version() })
      : options.format === 'sarif'
        ? formatCitesSarif(report, { version: version() })
        : options.format === 'gitlab'
          ? formatGitlab(citesAnnotations(report))
          : options.format === 'github'
            ? formatGithub(citesAnnotations(report))
            : formatCites(report, {
                color: shouldUseColor({ isTTY: io.isTTY }, options.color, io.env),
                verbose: false,
                ascii: options.ascii ?? shouldUseAscii(io.env),
              });
  if (written !== '') io.stdout(written);
  // A spec pattern that matched no file beside others that did is named
  // after the report, which is written as the check made it, in every
  // format: no spec at all is exit 0 and a note here, so one such pattern is
  // a note too, and the exit code is the report's. That is 1 under --strict
  // where the families were read off the specs, since one kept under the
  // pattern was not, and the line says so. Families `cites` names are found
  // by their own globs: the pattern is named, and cost the check nothing.
  // Under --strict the report and each format's findings say it as well, in
  // the clause this line has.
  const lost = options.cites === undefined ? unreadFamilyClause(report.unmatchedSpecs, options.strictTargets) : '';
  const unmatched = unmatchedLine(report.unmatchedSpecs, use, 'final', lost);
  if (unmatched !== null) io.stderr(unmatched);
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

/**
 * `spec-guard claims`: each claim the configured documents label, held to the
 * evidence its label asks for. ADR-0020.
 *
 * Exit 1 for a finding; 2 where nothing can be answered - no `claims` in the
 * configuration, or documents it names that match no file.
 */
async function runClaims(options: CliOptions, io: CliIO, use: ConfigUse | undefined): Promise<number> {
  let report;
  try {
    if (options.claims === undefined) {
      throw new ClaimsError('no claims are configured: name the documents and the labels in "claims", in .spec-guard.json or "specGuard" in package.json');
    }
    report = {
      ...(await findClaimsReport({
        root: options.root,
        config: options.claims,
        exclude: options.exclude,
        ignoreStatus: options.ignoreStatus,
        defaultSkips: options.defaultSkips,
        comments: options.comments,
      })),
      config: use,
    };
  } catch (error) {
    io.stderr(`spec-guard: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_ERROR;
  }
  const written =
    options.format === 'json'
      ? formatClaimsJson(report, { version: version() })
      : options.format === 'sarif'
        ? formatClaimsSarif(report, { version: version() })
        : options.format === 'gitlab'
          ? formatGitlab(claimsAnnotations(report))
          : options.format === 'github'
            ? formatGithub(claimsAnnotations(report))
            : formatClaims(report, {
                color: shouldUseColor({ isTTY: io.isTTY }, options.color, io.env),
                // Where each label in prose is.
                verbose: options.verbose,
                ascii: options.ascii ?? shouldUseAscii(io.env),
              });
  if (written !== '') io.stdout(written);
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

/**
 * Runs the CLI and resolves to the process exit code, for an error nothing
 * below expected too.
 *
 * Such an error is neither a finding nor a refusal: the answer cannot be
 * trusted, which is the family contract's 2 (spec-core's ADR-0005). Rejected
 * instead, it reached the launcher as Node's uncaught error, exit 1, which a
 * script reads as an assertion that failed. The stack is what makes a report
 * of it something to act on, and it goes to stderr alone: a script that reads
 * a document from stdout is handed no part of one.
 *
 * A write its reader had closed the pipe for is not such an error: the answer
 * was not delivered, which is still 2, and nothing in spec-guard is at fault,
 * so it is said in a line and no stack sends a person looking for a defect.
 * The process's own streams report it as an event, which the launcher answers
 * in the same words; here it is a caller's stream that throws it. It is read
 * by its code: stdout and stderr are the only pipes spec-guard writes to.
 */
export async function main(argv: readonly string[] = process.argv.slice(2), io: CliIO = defaultIO()): Promise<number> {
  try {
    return await run(argv, io);
  } catch (error) {
    if (!(error instanceof Error)) io.stderr(`spec-guard: unexpected error: ${String(error)}`);
    else if ((error as { code?: unknown }).code === 'EPIPE') io.stderr('spec-guard: stdout was closed before all of the output was written');
    else io.stderr(`spec-guard: unexpected error: ${error.stack ?? error.message}`);
    return EXIT_ERROR;
  }
}

/** One run of the command line, which rejects on an error it did not expect. */
async function run(argv: readonly string[], io: CliIO): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArgs(argv, io.cwd);
  } catch (error) {
    // The line alone, by name as every other refusal is. The whole help
    // used to follow it, a hundred lines, and a log is read from its end:
    // the reason was the one line nobody saw.
    io.stderr(`spec-guard: ${error instanceof UsageError ? error.message : String(error)}`);
    return EXIT_ERROR;
  }

  if (options.help) {
    io.stdout(HELP);
    return EXIT_OK;
  }
  if (options.version) {
    io.stdout(version());
    return EXIT_OK;
  }
  // Before any command starts, so a server, a watch session and a proof refuse
  // a pattern as a run does, rather than each answering with fewer documents.
  // The configuration's are refused where it is read, naming the file.
  const patternError = patternListError(options.patterns, specPatternError);
  if (patternError !== null) {
    io.stderr(`spec-guard: ${patternError}`);
    return EXIT_ERROR;
  }
  // A root that is a file, or is not there, holds no spec and no code, and
  // each command said so in its own way or not at all: `cites` found nothing
  // to look for and exited 0, the server served it, and `--allow-empty` made a
  // mistyped root a clean run. One refusal, before any of them starts.
  if (!(await nodeIo.stat(options.root))?.isDirectory()) {
    io.stderr(`spec-guard: the root ${toPosix(options.root)} is not a directory. Give --root one that exists, or leave it out to run in the working directory.`);
    return EXIT_ERROR;
  }
  // Read after --help and --version, which must work in a project whose
  // package.json is broken, and before anything that runs a rule.
  const commandLine: CliOptions = { ...options, patterns: [...options.patterns] };
  const configured = await configure(options, io);
  if (configured === null) return EXIT_ERROR;
  const { use } = configured;

  if (options.command === 'query') return runQuery(options, io, use);
  if (options.command === 'cites') return runCites(options, io, use);
  if (options.command === 'claims') return runClaims(options, io, use);
  if (options.command === 'impact') return runImpact(options, io, use);
  if (options.command === 'mcp') return runMcp(options, commandLine, io, use);
  if (options.command === 'prove') return runProve(options, io, use);
  if (options.watch) return runWatchSession(commandLine, io);

  let report;
  try {
    report = {
      ...(await runSpecGuard({ ...runOptionsOf(options), patterns: options.patterns, root: options.root })),
      // Undefined when nothing came from a configuration, which every report
      // reads as "say nothing" and JSON leaves out.
      config: use,
    };
  } catch (error) {
    io.stderr(`spec-guard: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_ERROR;
  }

  if (report.summary.specs === 0) {
    // A document a script reads is still written, empty, for the script to
    // read. GitHub's commands have nothing to annotate, and the person reading
    // the job's log is told why, as a person at a terminal is.
    if (options.format === 'sarif' || options.format === 'json' || options.format === 'gitlab') {
      io.stdout(
        options.format === 'sarif' ? formatSarif(report, { version: version() }) : options.format === 'gitlab' ? formatGitlab([]) : formatJson(report, { version: version() }),
      );
    } else {
      io.stderr(await noSpecsMatched(options.patterns, options.root));
    }
    return options.allowEmpty ? EXIT_OK : EXIT_ERROR;
  }

  // Some specs matched, and a pattern somebody wrote matched none: its rules
  // did not run, and "every spec assertion holds" over the rest is the green
  // check this refuses. As with no spec at all, a document a script reads is
  // still written, with the patterns in it where the format has a place for
  // them, and a person is told in the line alone; `--allow-empty` lets the
  // run through, and the line is still said, after the report.
  const unmatched = unmatchedLine(report.unmatchedSpecs, use, options.allowEmpty ? 'allowed' : 'refused');
  const ended = (code: number): number => {
    if (unmatched === null) return code;
    io.stderr(unmatched);
    return options.allowEmpty ? code : EXIT_ERROR;
  };
  if (unmatched !== null && !options.allowEmpty && (options.printBaseline || options.format === 'human' || options.format === 'github')) {
    return ended(EXIT_ERROR);
  }

  if (options.printBaseline) {
    // Printed, never written. See formatBaselines for why that distinction is
    // the whole design and not a missing feature.
    io.stdout(formatBaselines(report));
    return ended(report.ok ? EXIT_OK : EXIT_FAILED);
  }

  if (options.format === 'sarif') {
    io.stdout(formatSarif(report, { version: version() }));
  } else if (options.format === 'json') {
    io.stdout(formatJson(report, { version: version() }));
  } else if (options.format === 'gitlab') {
    io.stdout(formatGitlab(runAnnotations(report)));
  } else if (options.format === 'github') {
    const annotations = formatGithub(runAnnotations(report));
    if (annotations !== '') io.stdout(annotations);
  } else {
    io.stdout(
      formatReport(
        report,
        {
          color: shouldUseColor({ isTTY: io.isTTY }, options.color, io.env),
          verbose: options.verbose,
          ascii: options.ascii ?? shouldUseAscii(io.env),
        },
        options.maxSnippets,
      ),
    );
  }

  return ended(report.ok ? EXIT_OK : EXIT_FAILED);
}
