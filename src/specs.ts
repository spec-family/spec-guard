/**
 * Reading the spec documents: which files, what they declare, whether they are
 * in force.
 *
 * One function, used by every consumer of a spec - the run, the query and the
 * MCP server. It used to be the first half of `runSpecGuard`, and the second
 * consumer of it would otherwise have been a copy. A copy of the status rule is
 * a second opinion on which documents are in force, and ADR-0010's whole
 * argument is that withholding a rule must never happen by accident.
 */

import path from 'node:path';

import { MAX_CONCURRENT_READS } from './engine.js';
import { expandSpecs, toPosix } from './glob.js';
import { nodeIo, type Io } from './io.js';
import { createMemo, NO_MEMO, type Memo } from './memo.js';
import { parseDocument } from './parser.js';
import type { Directive, DirectiveComment, DirectiveError, MaskedDirective, SpecStatus, SpecWarning } from './types.js';

/**
 * A document's text, from its bytes.
 *
 * UTF-8, as before, unless a byte order mark says UTF-16: Windows PowerShell
 * 5.1 writes UTF-16LE with one for `>` and `Out-File`, and read as UTF-8 such
 * a spec held no directive and said nothing (round 29). A UTF-16 file with no
 * mark cannot be told from UTF-8 by its bytes alone, but its NUL bytes can be
 * seen, and UTF-8 text holds none: `nul` says so, for the run to warn.
 */
export function decodeDocument(bytes: Buffer): { text: string; nul: boolean } {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: bytes.subarray(2).toString('utf16le'), nul: false };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    // Swapped in a copy: `swap16` swaps in place, and the bytes are the
    // memo's key. An odd last byte is no character, and is dropped.
    const swapped = Buffer.from(bytes.subarray(2, 2 + ((bytes.length - 2) & ~1)));
    return { text: swapped.swap16().toString('utf16le'), nul: false };
  }
  return { text: bytes.toString('utf8'), nul: bytes.includes(0) };
}

/** What the run says of a document with a NUL byte and no byte order mark. */
const NUL_MESSAGE =
  'holds NUL bytes, which UTF-8 text never does, so its directives may not have been read: a file Windows PowerShell 5.1 writes with > or Out-File is UTF-16';
const NUL_HINT = 'save it as UTF-8, or as UTF-16 with a byte order mark, which is read';

/** One spec document, as read. */
export interface SpecDocument {
  /** Absolute path. */
  file: string;
  /** Path relative to the root, forward slashes. */
  relativeFile: string;
  /** Its first level-one heading, when it has one. */
  title?: string;
  /**
   * The lifecycle status it declares, when it declares one. Absent from a
   * document a list in `ignoreStatus` matches, whose status is not read.
   */
  status?: SpecStatus;
  /** Its directive-shaped comments as written, when it has one (ADR-0021). */
  comments?: DirectiveComment[];
  /**
   * Whether the document is in force by its own account: it declares no status,
   * or a status that does not withhold it, or its status is not read.
   * `--ignore-status` is the caller's business and is deliberately not folded
   * in here - a query that lists a draft's rules still has to say the draft is
   * a draft.
   */
  inForce: boolean;
  /** Syntactically valid directives, in source order. */
  directives: Directive[];
}

export interface SpecSet {
  /** Every file the patterns matched, absolute, sorted. */
  files: string[];
  /** The documents that could be read, in file order. */
  documents: SpecDocument[];
  /** Unreadable files and malformed directives. Resolution errors are not here. */
  errors: DirectiveError[];
  /** What changed how a document was read, in file order: see `SpecWarning`. */
  warnings: SpecWarning[];
  /** Directive-shaped comments in text no directive is read from, in file order. */
  masked: MaskedDirective[];
  /**
   * The patterns that matched no file, as written, in the order given. Absent
   * from a set a caller built, which is read as none.
   */
  unmatched?: string[];
}

/**
 * A report's `unmatchedSpecs`: the patterns of a spec set that matched no
 * file. The key is there only when there is a pattern to name, as `config`
 * is there only when something came from a configuration, so the document a
 * script reads of a run whose every pattern matched is the one it always was.
 */
export function unmatchedSpecs(specs: Pick<SpecSet, 'unmatched'>): { unmatchedSpecs?: string[] } {
  return specs.unmatched === undefined || specs.unmatched.length === 0 ? {} : { unmatchedSpecs: [...specs.unmatched] };
}

/** The root-relative display path of a spec file. */
export function specPath(root: string, file: string): string {
  // A spec outside the root keeps its absolute path rather than becoming an
  // empty string, which is what `path.relative` makes of the root itself.
  return toPosix(path.relative(root, file)) || toPosix(file);
}

/**
 * The configuration's `ignoreStatus`: `true` runs the rules of every document,
 * whatever its status, as `--ignore-status` does, and a list of spec patterns
 * names the documents whose status is not read at all.
 */
export type IgnoreStatus = boolean | readonly string[];

/**
 * Expands the patterns and reads every document they match.
 *
 * A document a list in `ignoreStatus` matches is read with no status: it is
 * in force, and a status it writes is neither reported nor warned about. That
 * is for a document whose status means nothing about whether it is in force,
 * such as a Spec Kit specification, which is written `Draft` and stays so
 * (ADR-0010, amended 2026-11-11). Its patterns are read as `patterns` are, so
 * a directory names its Markdown files. `true` reads every status, as
 * `false` and nothing do: what a status withholds is the caller's to run.
 */
export async function readSpecs(
  patterns: readonly string[],
  root: string,
  io: Io = nodeIo,
  memo: Memo = NO_MEMO,
  ignoreStatus?: IgnoreStatus,
): Promise<SpecSet> {
  const { files, unmatched } = await expandSpecs(patterns, root, undefined, io);
  return { ...parseSpecs(root, files, await readSources(files, io), memo, await statusless(ignoreStatus, root, io)), unmatched };
}

/** The warnings that are about a document's status alone, and go unsaid where its status is not read. */
const STATUS_WARNINGS: ReadonlySet<SpecWarning['kind']> = new Set<SpecWarning['kind']>(['unreadable-status', 'unclosed-front-matter']);

/** The files whose status is not read: those a list matches, absolute, as the specs are. */
async function statusless(ignoreStatus: IgnoreStatus | undefined, root: string, io: Io): Promise<ReadonlySet<string>> {
  if (typeof ignoreStatus !== 'object') return new Set();
  return new Set((await expandSpecs(ignoreStatus, root, undefined, io)).files);
}

/**
 * Parsed spec documents, kept from one read of the specs to the next.
 *
 * For a process that reads the specs again for every request - the MCP server
 * - where parsing them is most of what a request costs (ADR-0012's amendment
 * of 2026-09-27). Every file is still found and read on every request, so an
 * edit is seen by the next one; only a document whose bytes are the ones it
 * was parsed from is not parsed again. It is the watch session's memo
 * (ADR-0014), keyed as a spec is there: by the SHA-256 of the bytes and both
 * paths, which the directives' locations carry. It cannot serve a stale rule,
 * because nothing is kept under bytes a file no longer has.
 *
 * A one-shot run gains nothing from it and passes none: `readSpecs` then
 * parses every document and hashes none.
 */
export interface DocumentMemo {
  /** `readSpecs`, with every document parsed before from the same bytes and paths served from memory. */
  read(patterns: readonly string[], root: string, io?: Io, ignoreStatus?: IgnoreStatus): Promise<SpecSet>;
  /** Documents held: the readable ones of the spec set read last. */
  readonly size: number;
}

export function createDocumentMemo(): DocumentMemo {
  const memo = createMemo();
  return {
    async read(patterns, root, io = nodeIo, ignoreStatus) {
      const { files, unmatched } = await expandSpecs(patterns, root, undefined, io);
      const specs = { ...parseSpecs(root, files, await readSources(files, io), memo, await statusless(ignoreStatus, root, io)), unmatched };
      // What bounds it. A sweep drops every entry this read did not ask for, so
      // what is held afterwards is one parse of each document the current spec
      // set names: a document that left the set, or whose bytes changed, is
      // gone with the read that did not ask for it. The sweep follows the
      // parse with no await between them, so a request the server answers
      // concurrently cannot sweep away entries another has just asked for.
      memo.sweep();
      return specs;
    },
    get size() {
      return memo.size;
    },
  };
}

/**
 * Every file's bytes, or why it could not be read, in file order.
 *
 * Read in batches the size of the engine's read limit. One read at a time
 * took 0.9s over 1,200 specs, and an unbounded Promise.all over that many
 * files is an EMFILE on a system with the usual limit of 1,024 open
 * descriptors. Batches rather than a pool of readers sharing a cursor, because
 * a cursor that is advanced wrongly still reads every file - which is a defect
 * no test can see.
 */
async function readSources(files: readonly string[], io: Io): Promise<Array<Buffer | Error>> {
  const sources: Array<Buffer | Error> = [];
  while (sources.length < files.length) {
    const batch = files.slice(sources.length, sources.length + MAX_CONCURRENT_READS);
    sources.push(...(await Promise.all(batch.map((file) => io.readFile(file).catch((error: unknown) => error as Error)))));
  }
  return sources;
}

/**
 * What each document declares, in file order, parsed through `memo`; one in
 * `statusless` with no status. Its status is dropped after the parse rather
 * than kept from it, so the memo holds one parse of each document whatever
 * the configuration says of it.
 */
function parseSpecs(root: string, files: string[], sources: ReadonlyArray<Buffer | Error>, memo: Memo, statusless: ReadonlySet<string>): SpecSet {
  const documents: SpecDocument[] = [];
  const errors: DirectiveError[] = [];
  const warnings: SpecWarning[] = [];
  const masked: MaskedDirective[] = [];

  files.forEach((file, index) => {
    const relativeFile = specPath(root, file);
    const source = sources[index] as Buffer | Error;
    if (source instanceof Error) {
      errors.push({
        location: { file, relativeFile, line: 1, column: 1 },
        raw: '',
        message: `Unable to read spec file: ${source.message}`,
      });
      return;
    }

    const parsed = memo.remember(source, [file, relativeFile], () => {
      const { text, nul } = decodeDocument(source);
      const document = parseDocument(text, { file, relativeFile });
      if (!nul) return document;
      const warning: SpecWarning = { location: { file, relativeFile, line: 1, column: 1 }, kind: 'unreadable-encoding', message: NUL_MESSAGE, hint: NUL_HINT };
      return { ...document, warnings: [warning, ...(document.warnings ?? [])] };
    });
    const status = statusless.has(file) ? undefined : parsed.status;
    errors.push(...parsed.errors);
    // A status that is not read cannot be one that could not be read, and
    // front matter is read for nothing but the status. A block never closed
    // hides directives, and is said whatever the status.
    warnings.push(...(parsed.warnings ?? []).filter((warning) => !(STATUS_WARNINGS.has(warning.kind) && statusless.has(file))));
    masked.push(...(parsed.masked ?? []));
    documents.push({
      file,
      relativeFile,
      ...(parsed.title === undefined ? {} : { title: parsed.title }),
      ...(status === undefined ? {} : { status }),
      // Stryker disable next-line ConditionalExpression: a document whose comments are undefined is read as one with none (`document.comments ?? []`)
      ...(parsed.comments === undefined ? {} : { comments: parsed.comments }),
      inForce: status?.active ?? true,
      directives: parsed.directives,
    });
  });

  return { files, documents, errors, warnings, masked };
}
