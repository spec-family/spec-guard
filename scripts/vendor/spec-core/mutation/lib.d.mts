// Types for the tests that import scripts/mutation/lib.mjs, as far as they read it.

export interface Location {
  file: string;
  sl: number;
  sc: number;
  el: number;
  ec: number;
}

export interface Mutant extends Location {
  mutator: string;
  replacement: string;
  status?: string | undefined;
  reason?: string | undefined;
  confirm?: Confirm | undefined;
}

/** How a shard's confirm pass left a mutant it was to rerun, beside its first result. */
export interface Confirm {
  first: { status: string; statusReason: string | null };
  factor: number;
  outcome: 'rerun' | 'unfinished';
}

/** A mutant a shard's confirm pass reruns, by mutantKey, with its first result. */
export interface ConfirmEntry {
  key: string;
  status: string;
  reason: string | null;
}

/** As much of Stryker's JSON report as the confirm pass reads and writes. */
export interface StrykerReport {
  files: Record<string, { mutants: Array<Record<string, unknown>>; [field: string]: unknown }>;
  [field: string]: unknown;
}

export interface Piece {
  kind: 'unit' | 'tree';
  root: Location;
  locations: Location[];
  mutants: Mutant[];
}

export interface Shard {
  pieces: Piece[];
  size: number;
  cost: number;
}

export interface Share {
  shard: number;
  mutate: string[];
  keep: string[];
  units: string[];
}

export interface Directive {
  file: string;
  line: number;
  target: number;
  mutator: string;
  original: string;
  replacement: string;
  reason: string;
}

export interface Tally {
  Killed: number;
  Timeout: number;
  HitLimit: number;
  Clock: number;
  Survived: number;
  NoCoverage: number;
  Ignored: number;
  CompileError: number;
  RuntimeError: number;
  Pending: number;
}

export type BaselineKind = 'unexplained' | 'clock' | 'crash';

export interface BaselineEntry {
  file: string;
  mutator: string;
  original: string;
  replacement: string;
  kind: BaselineKind;
  count: number;
}

export interface Baseline {
  schemaVersion: 2;
  entries: BaselineEntry[];
}

/** A run's mutants of one kind that a baseline entry of one kind holds, under one baseline key. */
export interface Held {
  key: string;
  run: BaselineKind;
  entry: BaselineKind | 'unexplained or clock';
  count: number;
}

export interface ReportTest {
  id: string;
  name: string;
  location?: { start: { line: number; column: number } } | undefined;
}

export interface ShardReport {
  testFiles?: Record<string, { tests: ReportTest[]; [field: string]: unknown }> | undefined;
  [field: string]: unknown;
}

export const SHARD_IGNORE_REASON: string;
export const SHARD_IGNORER: string;
export const PLAN_REPORTER: string;
export const SHARD_FILE_ENV: string;
export const PLAN_OUT_ENV: string;
export const MUTATE_FILE_ENV: string;
export const MAX_SHARDS: number;
export const SHARD_MINUTES: number;
export const CONCURRENCY: number;
export const PIECE_LIMIT: number;
export const MUTATOR_NAMES: string[];
export const HIT_LIMIT_REASON: RegExp;
export const CONFIRM_FILE_ENV: string;
export const LIMIT_FACTOR_ENV: string;
export const CONFIRM_FACTOR: number;
export const CONFIRM_CONCURRENCY: number;
export const FIRST_REPORT: string;
export const CONFIRM_REPORT: string;
export const STRYKER_TIMEOUT_MS: number;
export const STRYKER_TIMEOUT_FACTOR: number;
export const TIME_LIMIT_REASON: RegExp;
export type WorkerCrash = 'child process' | 'vitest worker' | 'out of memory';
export const WORKER_CRASH_REASONS: Readonly<Record<WorkerCrash, RegExp>>;
export const CONFIG_FILE: string;
export const EQUIVALENT_DIRECTIVE: string;
export const EQUIVALENT_REASON_PREFIX: string;
export const BASELINE_KINDS: BaselineKind[];
export const V1_KIND: 'unexplained or clock';
export const HELD_BY: Readonly<Record<BaselineKind, ReadonlyArray<BaselineKind | 'unexplained or clock'>>>;

export function timeoutKind(m: { status?: string | undefined; reason?: string | undefined }): 'hit-limit' | 'clock';
export function limitFactor(env: Readonly<Record<string, string | undefined>>): number;
export function isTimeLimitKill(m: { status?: string | undefined; reason?: string | undefined }): boolean;
export function toConfirm(m: Mutant, equivalentKeys: ReadonlySet<string>): boolean;
export function killEvidence(m: { status?: string | undefined; reason?: string | undefined; confirm?: Confirm | undefined }): 'assertion' | 'test limit' | 'rerun' | 'confirmed-time' | undefined;
export function confirmSet(report: StrykerReport, equivalentKeys: ReadonlySet<string>): ConfirmEntry[];
export function withoutMutants(report: StrykerReport, keys: readonly string[]): StrykerReport;
export function mergeConfirmed(first: StrykerReport, second: StrykerReport | undefined, set: readonly ConfirmEntry[], factor: number): StrykerReport;
export function workerCrash(m: { status?: string | undefined; reason?: string | undefined }): WorkerCrash | undefined;
export function isWorkerCrash(m: { status?: string | undefined; reason?: string | undefined }): boolean;
export function relative(root: string, file: string): string;
export function fromReport(file: string, m: unknown): Mutant;
export function locKey(l: Location): string;
export function mutantKey(m: Mutant): string;
export function within(inner: Location, outer: Location): boolean;
export function overlaps(a: Location, b: Location): boolean;
export function configProblems(config: Record<string, unknown>): string[];
export function loadConfig(file: string): Promise<Record<string, unknown>>;
export function loadConfigAt(root: string, commit: string): Promise<Record<string, unknown>>;
export function mutatesWith(patterns: string[], root?: string): Promise<(file: string) => boolean>;
export function mutatedFiles(root: string, patterns: string[]): Promise<string[]>;
export function strykerDirectives(mutator?: Record<string, unknown>): Promise<{ directive: RegExp; comments(text: string, file: string): Promise<Array<{ type: 'CommentLine' | 'CommentBlock'; value: string; loc: { start: { line: number; column: number } } }>> }>;
export function directiveProblems(root: string, files: string[], mutator?: Record<string, unknown>): Promise<string[]>;
export function normalizeCode(text: string): string;
export function printedCode(replacement: string): string;
export function storedCode(replacement: string): string;
export function codeSpan(text: string, i: number): { value: string; end: number } | undefined;
export function parseEquivalentComment(line: string): { mutator: string; original: string; replacement: string; reason: string } | { problem: string };
export function equivalentDirectives(root: string, files: string[]): { directives: Directive[]; problems: string[] };
export function originalText(lines: string[], m: Location): string;
export function matchEquivalent(root: string, mutants: Mutant[], directives: Directive[]): { named: Map<string, Directive>; unmatched: Directive[] };
export function instrument(root: string, mutator: Record<string, unknown>, files: Map<string, true | Location[]>, ignorers?: unknown[]): Promise<Mutant[]>;
export function hunkLines(diffText: string): Set<number>;
export function inDiff(lines: Map<string, Set<number>>, m: Location): boolean;
export function parsePatterns(text: string, files: string[]): Map<string, true | Location[]>;
export function pieces(all: Mutant[], inScope: (m: Mutant) => boolean, limit: number): Piece[];
export function dealPieces(list: Piece[], count: number, costOf: (m: Mutant) => number): Shard[];
export function share(index: number, shard: Shard): Share;
export function shareRanges(s: Share): Location[];
export function shardIgnorer(root: string, s: Share | undefined): { shouldIgnore(nodePath: unknown): string | undefined };
export function tally(list: Array<{ status?: string | undefined; reason?: string | undefined }>): Tally;
export function undetected(m: { status?: string | undefined; reason?: string | undefined }): boolean;
export function countProblems(expected: string[], actual: string[]): string[];
export function baselineKey(lines: string[], m: Mutant): string;
export function entryKey(key: string, kind: string): string;
export function baselineKind(m: { status?: string | undefined; reason?: string | undefined }): BaselineKind | undefined;
export function baselineFile(counts: Map<string, number>): Baseline;
export function readBaseline(json: unknown): Map<string, number>;
export function matchKinds(
  run: Partial<Record<string, number>>,
  baseline: Partial<Record<string, number>>,
): { run: Record<string, number>; baseline: Record<string, number>; pairs: Array<[string, string, number]> };
export function compareBaseline(baseline: Map<string, number>, current: Map<string, number>): { added: Array<[string, number]>; gone: Array<[string, number]>; held: Held[] };
export function testKey(file: string, test: ReportTest): string;
export function mergeTests(reports: Array<ShardReport | undefined>): { testFiles: Record<string, { tests: ReportTest[] }>; local: Array<Map<string, string>> };
