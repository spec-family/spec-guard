/**
 * The base `prove --base` reads: a run's `--json` report from the commit a
 * change starts from, whose `directives` say what was read there and what
 * became of it (ADR-0021). A rule whose directive the base read and passed,
 * written the same, was proved by that commit's own proof, and is not proved
 * again (ADR-0016, amended 2026-12-06).
 *
 * The caller makes the base, in CI from the pull request's base commit:
 * nothing here runs git, and only the engine spawns (ADR-0001).
 */

import type { AttributeQuoting, Grammar, WrittenAttribute } from './types.js';

/** A directive a run at the base read and passed, as its report writes it. */
export interface BaseDirective {
  /** The spec's path from the root, as the report writes it. */
  file: string;
  kind: string;
  /** In written order, as the report writes them. */
  attributes: readonly WrittenAttribute[];
}

/** What a base report says, read and checked. */
export interface BaseReport {
  toolVersion: string;
  grammar: Grammar;
  /** The directives it read and passed. */
  passed: BaseDirective[];
}

/** A base report that cannot be read as one: the command line exits 2. */
export class BaseError extends Error {}

const QUOTINGS: readonly AttributeQuoting[] = ['double', 'single', 'unquoted', 'bare'];

const isQuoting = (value: unknown): value is AttributeQuoting => QUOTINGS.some((quoting) => quoting === value);

// An array passes too, and is refused by the keys it does not have.
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** An attribute as a report writes it, or undefined when it is not one. */
function attributeOf(value: unknown): WrittenAttribute | undefined {
  if (!isRecord(value)) return undefined;
  const { name, value: text, quoting } = value;
  if (typeof name !== 'string' || typeof text !== 'string' || !isQuoting(quoting)) return undefined;
  return { name, value: text, quoting };
}

/** A directive's file, kind, attributes and outcome as a report writes them, or undefined when it is not one. */
function directiveOf(value: unknown): (BaseDirective & { outcome: string }) | undefined {
  if (!isRecord(value) || !isRecord(value['spec'])) return undefined;
  const file = value['spec']['file'];
  const { kind, attributes, outcome } = value;
  if (typeof file !== 'string' || typeof kind !== 'string' || typeof outcome !== 'string' || !Array.isArray(attributes)) return undefined;
  const read = attributes.map(attributeOf);
  if (read.some((attribute) => attribute === undefined)) return undefined;
  return { file, kind, attributes: read as WrittenAttribute[], outcome };
}

/** The grammar a report writes, or undefined when it is not one. */
function grammarOf(value: unknown): Grammar | undefined {
  if (!isRecord(value)) return undefined;
  if (value['mode'] === 'lenient') return { mode: 'lenient', allow: [] };
  const allow = value['allow'];
  if (value['mode'] !== 'strict' || !Array.isArray(allow) || !allow.every((name) => typeof name === 'string')) return undefined;
  return { mode: 'strict', allow: allow as string[] };
}

/**
 * Reads a base report, refusing whatever is not a run's `--json` with
 * `directives`: a base that cannot say what was read there cannot say what is
 * unchanged, and a proof that guessed would skip a rule nobody proved.
 */
export function readBase(text: string, file: string): BaseReport {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new BaseError(`the base report ${file} is not JSON: ${(error as Error).message}`);
  }
  if (!isRecord(json) || json['tool'] !== 'spec-guard' || json['command'] !== 'check') {
    throw new BaseError(`the base report ${file} is not what spec-guard --json writes for a run`);
  }
  const { directives, toolVersion } = json;
  if (!Array.isArray(directives)) {
    throw new BaseError(`the base report ${file} lists no directives, as a run's report has since the strict grammar came: write it again with this release`);
  }
  const grammar = grammarOf(json['grammar']);
  if (typeof toolVersion !== 'string' || grammar === undefined) {
    throw new BaseError(`the base report ${file} names no release or no grammar, as a run's report does`);
  }
  const read = directives.map(directiveOf);
  const wrong = read.findIndex((directive) => directive === undefined);
  if (wrong !== -1) throw new BaseError(`the base report ${file} holds a directive that is not as a run's report writes one: entry ${wrong + 1}`);
  const passed = (read as Array<BaseDirective & { outcome: string }>)
    .filter((directive) => directive.outcome === 'passed')
    .map(({ file: spec, kind, attributes }) => ({ file: spec, kind, attributes }));
  return { toolVersion, grammar, passed };
}

/** A grammar as a line says it. */
function grammarWords(grammar: Grammar): string {
  if (grammar.mode === 'lenient') return 'lenient';
  return grammar.allow.length === 0 ? 'strict' : `strict, allowing ${grammar.allow.join(', ')}`;
}

/**
 * Why a base cannot say which rules are unchanged, or undefined when it can.
 *
 * Another release may read a directive written the same into another rule,
 * and another grammar reads or refuses other comments: either way the base's
 * proof proved other rules than these, so every rule is proved.
 */
export function baseMismatch(base: BaseReport, current: { version: string; grammar: Grammar }): string | undefined {
  if (base.toolVersion !== current.version) return `the base report is from spec-guard ${base.toolVersion} and this is ${current.version}, so every rule is proved`;
  const was = grammarWords(base.grammar);
  const is = grammarWords(current.grammar);
  return was === is ? undefined : `the base report read the directives with the ${was} grammar and this proof reads them with the ${is} grammar, so every rule is proved`;
}

/** What makes two directives the same: the spec, the kind and every attribute as written, in order. */
export function directiveKey(directive: BaseDirective): string {
  return JSON.stringify([directive.file, directive.kind, directive.attributes.map(({ name, value, quoting }) => [name, value, quoting])]);
}
