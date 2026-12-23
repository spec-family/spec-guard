/**
 * Module-reference extraction for JavaScript and TypeScript.
 *
 * This is deliberately a tokenizer and not a parser. It walks the source
 * tracking whether it is in code, a comment, a string, a template literal or a
 * regular expression, emits a flat token stream, and reads module references
 * off that stream. It knows nothing about scopes, types or semantics.
 *
 * The reason it is a tokenizer rather than a regular expression is that a
 * regular expression cannot tell these apart:
 *
 *   // import { Client } from '../db';        a comment
 *   const doc = "import { Client } from '..'"; a string
 *
 * and the reason it is not a parser is that a parser for two languages is
 * larger than this whole tool. See ADR-0005.
 *
 * The critical property is that it knows when it has failed. If the scan ends
 * inside a string, template or comment, the token stream is not trustworthy and
 * the file is reported as unanalysable rather than as having no imports.
 */

import path from 'node:path';

// Where a regular expression may open: one table, read by this tokenizer and by
// the comment lexer, which since 0.11.0 has to answer the same question. A
// wrong guess here is caught by the end-state check rather than silently
// mis-scanning the rest of the file.
import { afterEscape, ECMASCRIPT, ECMASCRIPT_QUOTED, endOfLine, endsLine, REGEX_AFTER_PUNCT, REGEX_AFTER_WORD } from './comments.js';
import { toPosix } from './glob.js';
import { nodeIo, type Io } from './io.js';
import { NO_MEMO, type Memo } from './memo.js';
import { analyzePolyglot, enclosingModules, languageFor, normalizeModule, POLYGLOT_EXTENSIONS } from './polyglot.js';
import { isBinary } from './scope.js';
import { lineStarts } from './text.js';

/** Extensions the JavaScript tokenizer below reads. */
export const JS_EXTENSIONS: ReadonlySet<string> = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.mts',
  '.cts',
  '.tsx',
]);

/**
 * Every extension whose dependencies spec-guard can read.
 *
 * Anything else is reported as skipped rather than analysed, which is the
 * difference between "no file here imports the database" and "no file here that
 * we could read imports the database".
 */
export const ANALYSABLE_EXTENSIONS: ReadonlySet<string> = new Set([...JS_EXTENSIONS, ...POLYGLOT_EXTENSIONS.keys()]);

/**
 * Text that names no module in any dialect of it: JSON and the tables and
 * plain text beside it, an SVG, which is an image, and TOML, which takes in no
 * other file (ADR-0005, amended 2026-12-06). A file like this is not
 * one spec-guard failed to read, since no reader of its imports could find any,
 * so it is no skip to report. YAML, XML, Markdown and CSS are not here: each
 * has a form that takes in another file, `!include`, XInclude, an MDX import
 * and `@import`, and a rule over one has not seen those.
 */
const DATA_EXTENSIONS: ReadonlySet<string> = new Set(['.json', '.jsonc', '.json5', '.jsonl', '.ndjson', '.csv', '.tsv', '.txt', '.svg', '.toml']);

/**
 * A package's manifest, lock or toolchain file in a language whose imports are
 * read, by its whole name, as the package manager names it: none of these
 * formats takes in another file, and a rule over a package's folder holds
 * them (ADR-0005, amended 2026-12-06). TOML is above, by its extension.
 */
const MANIFEST_NAMES: ReadonlySet<string> = new Set([
  'Cargo.lock',
  'rust-toolchain',
  'lean-toolchain',
  'go.mod',
  'go.sum',
  'go.work',
  'go.work.sum',
  'Pipfile',
  'poetry.lock',
  'uv.lock',
  'yarn.lock',
]);

export type ReferenceKind = 'import' | 'export' | 'require' | 'dynamic-import' | 'use' | 'using';

export interface ModuleReference {
  /** The specifier exactly as written, e.g. `../db/client.js`. */
  specifier: string;
  kind: ReferenceKind;
  /** True for `import type ...` and `export type ... from`. */
  typeOnly: boolean;
  line: number;
  column: number;
  /**
   * C# only: the namespace a using sits inside, which its name is resolved
   * against first. Absent for a using outside every namespace.
   */
  namespace?: string;
  /**
   * Lean only: the module's file, root-relative and without its extension,
   * where a root holds it (`resolveRoots`). Absent for a module no root
   * holds, a dependency's.
   */
  resolved?: string;
}

export type NoteKind = 'dynamic' | 'unreadable' | 'truncated' | 'refused';

export interface AnalysisNote {
  kind: NoteKind;
  /** Path relative to the root, for display. */
  file: string;
  line: number;
  column: number;
  /** What could not be resolved, e.g. `import(componentPath)`. */
  detail: string;
}

export interface FileImports {
  references: ModuleReference[];
  notes: AnalysisNote[];
  /**
   * C# only: every namespace the file declares, a nested one in full. What a
   * layer rule reads to tell whether a using can reach the layer (ADR-0011).
   */
  namespaces?: string[];
}

/* ---------------------------------------------------------------- tokenizer */

type TokenType = 'word' | 'string' | 'punct' | 'template';

interface Token {
  type: TokenType;
  value: string;
  line: number;
  column: number;
}

function isIdentifierStart(char: string): boolean {
  // Deliberately not @ or #: they can start a decorator or a private field but
  // cannot continue an identifier, so accepting them here would read a
  // zero-length word and never advance. They are emitted as punctuation.
  return /[A-Za-z_$]/.test(char);
}

export interface TokenizeResult {
  tokens: Token[];
  /** True when the scan ended inside a string, template or block comment. */
  desynced: boolean;
}

/** Splits source into the flat token stream the extractor reads. */
export function tokenize(source: string): TokenizeResult {
  const tokens: Token[] = [];
  let index = 0;
  // The line of the last token, moved on by the next: each token starts after
  // the one before it, and a search of the table for every token more than
  // doubled the time this takes. Moved on in the loop itself: in a function
  // that each token called, it made one run in two a quarter slower.
  const starts = lineStarts(source);
  // For speed: without this entry the walk below reads past the table's end on
  // the last line, and gives the same answer.
  starts.push(source.length + 1);
  let line = 1;
  // Brace depth at each open `${`, so the matching `}` returns to the template.
  const templateStack: number[] = [];
  let braceDepth = 0;
  let desynced = false;
  // Where the last pass of the main loop began. Every pass moves past it, so
  // one that does not is a fault of the tokenizer's, not of the source: it
  // fails here, where a loop without an end would hang the run.
  let last = -1;

  const previous = (): Token | undefined => tokens[tokens.length - 1];
  // Where the word that goes on at `from` ends, read in one step. A walk a
  // character at a time stopped only where its test failed, and one stepped
  // back past the start or on past the end read `undefined`, which the test
  // read as the letters of "undefined", and walked for ever.
  const wordTail = /[A-Za-z0-9_$]*/y;
  const wordEnd = (from: number): number => {
    wordTail.lastIndex = from;
    wordTail.test(source);
    return wordTail.lastIndex;
  };

  const regexAllowed = (next: string | undefined): boolean => {
    const token = previous();
    if (!token) return true;
    if (token.type === 'word') return REGEX_AFTER_WORD.has(token.value);
    if (token.type === 'punct') return REGEX_AFTER_PUNCT.has(token.value) && !(token.value === '}' && next === '>');
    return false;
  };

  /** Reads a quoted string. Returns null when it does not terminate. */
  const readQuoted = (quote: string): string | null => {
    const ends = ECMASCRIPT_QUOTED.table;
    let value = '';
    index += 1;
    while (index < source.length) {
      const char = source[index] as string;
      if (char === '\\') {
        // A backslash and a line end are nothing in the string they are in.
        if (!endsLine(source, index + 1, ECMASCRIPT)) value += source.charAt(index + 1);
        index = afterEscape(source, index);
        continue;
      }
      if (char === quote) {
        index += 1;
        return value;
      }
      if (ends[source.charCodeAt(index)] === 1) return null;
      value += char;
      index += 1;
    }
    return null;
  };

  while (index < source.length) {
    // mutation-equivalent next-line ConditionalExpression `index <= last` -> `false`: every pass moves past the last one's start, so the check never holds
    // mutation-equivalent next-line EqualityOperator `index <= last` -> `index < last`: every pass moves past the last one's start, so the two are never equal
    // mutation-equivalent next-line StringLiteral `` `internal: the import tokenizer made no progress at ${index}` `` -> ```` `` ````: every pass moves past the last one's start, so the error is never thrown
    if (index <= last) throw new Error(`internal: the import tokenizer made no progress at ${index}`);
    last = index;
    const char = source[index] as string;
    const next = source[index + 1];

    // The space is asked for by itself, being what most white space is: the
    // expression alone, asked of every line end too, made this 10% slower.
    // mutation-equivalent next-line ConditionalExpression `char === ' '` -> `false`: a space is white space to the expression beside it
    // mutation-equivalent next-line StringLiteral `' '` -> `""`: a space is white space to the expression beside it, and no character is empty
    if (char === ' ' || /\s/.test(char)) {
      index += 1;
      continue;
    }

    if (char === '/' && next === '/') {
      index = endOfLine(source, index, ECMASCRIPT);
      continue;
    }

    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2);
      if (end === -1) {
        desynced = true;
        break;
      }
      index = end + 2;
      continue;
    }

    // Every token below starts here.
    while (starts[line]! <= index) line += 1;
    const column = index - starts[line - 1]! + 1;

    if (char === '/' && regexAllowed(next)) {
      let scan = index + 1;
      let inClass = false;
      let closed = false;
      while (scan < source.length) {
        const inner = source[scan] as string;
        if (endsLine(source, scan, ECMASCRIPT)) break;
        if (inner === '\\') {
          scan += endsLine(source, scan + 1, ECMASCRIPT) ? 1 : 2;
          continue;
        }
        if (inner === '[') inClass = true;
        else if (inner === ']') inClass = false;
        else if (inner === '/' && !inClass) {
          closed = true;
          scan += 1;
          break;
        }
        scan += 1;
      }
      if (!closed) {
        desynced = true;
        break;
      }
      scan = wordEnd(scan);
      tokens.push({ type: 'punct', value: 'regex', line, column });
      index = scan;
      continue;
    }

    if (char === "'" || char === '"') {
      const start = index;
      const value = readQuoted(char);
      if (value === null) {
        // JSX text: <span>Don't click</span>, <p>users' list</p>, <p>A 5" screen</p>.
        // A string that runs past its line is not valid code, and the quotes
        // that follow a keyword directly - return'x', from'./x' - close on
        // theirs, so a quote straight after a letter or digit that does not is
        // text, and is stepped over. A quote after anything else still loses
        // the scan: tracking JSX text in general would read a TypeScript cast
        // or <T extends Base>(item: T) => ... as markup and skip real code.
        if (/[\p{L}\p{N}]/u.test(source[start - 1] ?? '')) {
          index = start + 1;
          continue;
        }
        desynced = true;
        break;
      }
      tokens.push({ type: 'string', value, line, column });
      continue;
    }

    if (char === '`') {
      let value = '';
      let substituted = false;
      let scan = index + 1;
      let closed = false;
      while (scan < source.length) {
        const inner = source[scan] as string;
        if (inner === '\\') {
          if (!endsLine(source, scan + 1, ECMASCRIPT)) value += source.charAt(scan + 1);
          scan = afterEscape(source, scan);
          continue;
        }
        if (inner === '`') {
          closed = true;
          scan += 1;
          break;
        }
        if (inner === '$' && source[scan + 1] === '{') {
          // Hand the substitution back to the main loop so its contents are
          // tokenized as code; the matching brace returns here.
          substituted = true;
          break;
        }
        value += inner;
        scan += 1;
      }

      if (substituted) {
        templateStack.push(braceDepth);
        braceDepth += 1;
        tokens.push({ type: 'template', value: '', line, column });
        index = scan + 2;
        continue;
      }
      if (!closed) {
        desynced = true;
        break;
      }
      // A template with no substitutions is usable as a specifier.
      tokens.push({ type: 'string', value, line, column });
      index = scan;
      continue;
    }

    if (char === '}' && templateStack.length > 0 && braceDepth === templateStack.at(-1)! + 1) {
      // Closing a `${`: resume scanning the template that opened it.
      templateStack.pop();
      braceDepth -= 1;
      let scan = index + 1;
      let closed = false;
      while (scan < source.length) {
        const inner = source[scan] as string;
        if (inner === '\\') {
          scan += 2;
          continue;
        }
        if (inner === '`') {
          closed = true;
          scan += 1;
          break;
        }
        if (inner === '$' && source[scan + 1] === '{') {
          templateStack.push(braceDepth);
          braceDepth += 1;
          scan += 2;
          closed = true;
          break;
        }
        scan += 1;
      }
      if (!closed) {
        desynced = true;
        break;
      }
      index = scan;
      continue;
    }

    if (isIdentifierStart(char)) {
      // Starts *past* the first character, which is already known to be an
      // identifier start. That makes progress unconditional rather than a
      // consequence of every start character also being a part character - a
      // relation that holds today and that nothing enforces. This used to be an
      // `if (scan === index) scan += 1` guard afterwards, which was unreachable
      // and therefore untestable, and which would only have caught the problem
      // after the loop had already declined to move. A zero-width word here
      // would push a token a pass, for ever, where the check at the head of
      // the loop now fails it.
      const scan = wordEnd(index + 1);
      tokens.push({ type: 'word', value: source.slice(index, scan), line, column });
      index = scan;
      continue;
    }

    if (char === '{') braceDepth += 1;
    if (char === '}') braceDepth -= 1;
    tokens.push({ type: 'punct', value: char, line, column });
    index += 1;
  }

  if (templateStack.length > 0) desynced = true;
  return { tokens, desynced };
}

/* ---------------------------------------------------------------- extractor */

/** How far past `import`/`export` to look for `from`, before giving up. */
const CLAUSE_LOOKAHEAD = 200;

/** TypeScript's extensions, where `import('x')` may stand in a type. */
const TYPESCRIPT = /\.(?:ts|mts|cts|tsx)$/;

/** What is called on the promise `import('x')` is, which makes it a load. */
const PROMISE_METHODS: ReadonlySet<string> = new Set(['then', 'catch', 'finally']);

/**
 * Whether `import('x')` at `index` is a type in TypeScript, erased as
 * `import type` is: `typeof import('./a')`, or a member of it,
 * `import('./a').User`, which on the promise a load returns names nothing.
 * `.then`, `.catch` and `.finally` are the promise's, and a load.
 */
function importType(tokens: readonly Token[], index: number): boolean {
  // Nothing but the word can stand before `import(` spelled `typeof`.
  if (tokens[index - 1]?.value === 'typeof') return true;
  // `import('x').member`: the call closes at index + 3, and a second
  // argument would put a token other than the dot after it.
  const [dot, member] = tokens.slice(index + 4, index + 6).map((token) => token.value);
  return dot === '.' && !PROMISE_METHODS.has(String(member));
}

/**
 * Reads module references off a token stream.
 *
 * Recognised: `import ... from 'x'`, `import 'x'`, `import('x')`,
 * `export ... from 'x'`, `export * from 'x'`, `require('x')`. Anything whose
 * specifier is not a literal becomes a note instead of a reference.
 */
export function extractReferences(tokens: readonly Token[], file: string): FileImports {
  const references: ModuleReference[] = [];
  const notes: AnalysisNote[] = [];
  const typescript = TYPESCRIPT.test(file);

  const note = (kind: NoteKind, token: Token, detail: string): void => {
    notes.push({ kind, file, line: token.line, column: token.column, detail });
  };

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index] as Token;
    if (token.type !== 'word') continue;

    const isImport = token.value === 'import';
    const isExport = token.value === 'export';
    const isRequire = token.value === 'require';
    if (!isImport && !isExport && !isRequire) continue;

    // ADR-0005 Q3: a property access is not a module reference. `loader.require`
    // and `obj.import` are ordinary method calls.
    const preceding = tokens[index - 1];
    if (preceding?.type === 'punct' && preceding.value === '.') continue;

    const after = tokens[index + 1];
    if (!after) continue;

    // import.meta / import.something - not a module reference.
    if (isImport && after.type === 'punct' && after.value === '.') continue;

    // Call form: import('x') and require('x').
    if ((isImport || isRequire) && after.type === 'punct' && after.value === '(') {
      const argument = tokens[index + 2];
      const closing = tokens[index + 3];
      if (
        argument?.type === 'string' &&
        closing?.type === 'punct' &&
        (closing.value === ')' || closing.value === ',')
      ) {
        references.push({
          specifier: argument.value,
          kind: isImport ? 'dynamic-import' : 'require',
          typeOnly: isImport && typescript && importType(tokens, index),
          line: token.line,
          column: token.column,
        });
      } else {
        const shape = argument?.type === 'word' ? argument.value : 'expression';
        note('dynamic', token, `${token.value}(${shape})`);
      }
      index += 1;
      continue;
    }

    // Bare side-effect import: import 'x'.
    if (isImport && after.type === 'string') {
      references.push({
        specifier: after.value,
        kind: 'import',
        typeOnly: false,
        line: token.line,
        column: token.column,
      });
      index += 1;
      continue;
    }

    if (isRequire) continue;

    // Statement form: scan the clause for `from` followed by a literal.
    // `import type { A } from 'x'` is type-only. `import type from 'x'` imports a
    // default binding that happens to be called type, and is a value import.
    const following = tokens[index + 2];
    const typeOnly =
      after.type === 'word' &&
      after.value === 'type' &&
      following?.type !== 'string' &&
      !(following?.type === 'word' && following.value === 'from');
    const limit = Math.min(tokens.length, index + CLAUSE_LOOKAHEAD);
    for (let scan = index + 1; scan < limit; scan++) {
      const current = tokens[scan] as Token;
      if (current.type === 'punct' && current.value === ';') break;
      if (current.type !== 'word' || current.value !== 'from') continue;

      const specifier = tokens[scan + 1];
      if (specifier?.type === 'string') {
        references.push({
          specifier: specifier.value,
          kind: isImport ? 'import' : 'export',
          typeOnly,
          line: token.line,
          column: token.column,
        });
        index = scan + 1;
      }
      break;
    }
  }

  return { references, notes };
}

/** Tokenizes and extracts JavaScript, reporting a lost scan as an unreadable note. */
export function analyzeJavaScript(source: string, file: string): FileImports {
  const { tokens, desynced } = tokenize(source);
  const result = extractReferences(tokens, file);
  if (desynced) {
    result.notes.push({
      kind: 'unreadable',
      file,
      line: 1,
      column: 1,
      detail: 'the scan ended inside a string, template or comment, so its imports are not trustworthy',
    });
  }
  return result;
}

/**
 * Reads a file's dependencies, whichever of the supported languages it is in.
 *
 * The single place the language is decided. Callers upstream of here - the
 * runner, the report, the directive - do not know or care which analyser ran,
 * which is what keeps `@assert-import-absence` one assertion rather than one
 * per language.
 */
export function analyzeSource(source: string, file: string): FileImports {
  const language = languageFor(file);
  return language ? analyzePolyglot(source, file, language) : analyzeJavaScript(source, file);
}

/* ------------------------------------------------------------- normalisation */

/**
 * Resolves a specifier to something matchable, using path arithmetic only.
 *
 * Relative specifiers become root-relative paths; everything else is left
 * exactly as written. There is deliberately no filesystem access, no extension
 * guessing and no tsconfig path mapping - see ADR-0005.
 */
export function resolveSpecifier(specifier: string, importingFile: string): string {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return specifier;
  const directory = path.posix.dirname(toPosix(importingFile));
  return path.posix.normalize(path.posix.join(directory, specifier));
}

/**
 * The matchable form of a specifier, whatever language it came from.
 *
 * The counterpart of `analyzeSource`: one entry point, so the runner matches
 * module patterns without a switch on the file extension.
 */
export function resolveModule(specifier: string, importingFile: string): string {
  const file = toPosix(importingFile);
  const language = languageFor(file);
  return language ? normalizeModule(specifier, file, language) : resolveSpecifier(specifier, file);
}

/**
 * Every name a module pattern is tried against, for one reference.
 *
 * The specifier as written and the module it resolves to, so `module="app/db"`
 * and `module="System.Text.Json"` both work - and, where modules are named by
 * a dotted path, every module the reference sits under. A pattern with a slash
 * is anchored and already covered what lies beneath it: `App/Db` matched
 * `App/Db/Client`. The dotted form did not, and until 0.10.2 `module="App.Db"`
 * quietly missed `using App.Db.Client;`. Now `App.Db` is one of that
 * reference's names, in the notation of its language: `.` in C# and Python,
 * `::` in Rust.
 *
 * A C# using inside a namespace adds the names it can resolve to there.
 * `using Catalog;` inside `namespace Shop.Domain` may be `Shop.Domain.Catalog`,
 * `Shop.Catalog` or `Catalog`, and which it is only the compiler's symbol table
 * knows, so each is a name: for a rule forbidding a dependency, an extra name
 * is the direction that fails loudly. ADR-0008.
 */
export function moduleNames(specifier: string, importingFile: string, namespace?: string, resolved?: string): string[] {
  const file = toPosix(importingFile);
  const language = languageFor(file);
  if (language === null) return [specifier, resolveSpecifier(specifier, file)];
  const named = (name: string): string[] => [
    name,
    normalizeModule(name, file, language),
    ...enclosingModules(name, language),
  ];
  const scopes = namespace === undefined ? [] : [namespace, ...enclosingModules(namespace, language)];
  // Where a root holds the module, its path from the root is one of its names
  // too, so a pattern written as a path into the tree finds it (ADR-0008,
  // amended for Lean).
  const where = resolved === undefined ? [] : [resolved];
  return [...named(specifier), ...scopes.flatMap((scope) => named(`${scope}.${specifier}`)), ...where];
}

/**
 * Where module names start, for a language that names its modules from a
 * folder that is not the root: the run's root, and the folders the
 * configuration's `roots` names, root-relative, in the order written.
 */
export interface ModuleLayout {
  root: string;
  roots: readonly string[];
}

/** The files that make a folder a Lake package's root. */
const LAKEFILES = ['lakefile.toml', 'lakefile.lean'];

/** A Lake package's folder, root-relative and `.` for the root, and whether its lakefile says where its source is. */
interface Lake {
  folder: string;
  srcDir: boolean;
}

/**
 * A Lean file's package: the nearest folder at or above it that holds a
 * lakefile, which is Lake's own default for a package's source (its `srcDir`
 * is the package's root unless the lakefile says otherwise).
 *
 * The lakefile is never parsed: `lakefile.lean` is a Lean program. Its text is
 * searched for `srcDir`, and where that is found and no root is configured,
 * each file under it says its imports were not resolved, which `--strict`
 * fails, since where the package's modules are is then not known here.
 */
function lakeOf(io: Io, root: string, folder: string, lakes: Map<string, Promise<Lake | null>>): Promise<Lake | null> {
  let lake = lakes.get(folder);
  // Stryker disable next-line ConditionalExpression: a cache, which answers as the lookup it saves would
  if (lake === undefined) {
    lake = (async (): Promise<Lake | null> => {
      for (const name of LAKEFILES) {
        const file = path.resolve(root, folder, name);
        if ((await io.stat(file))?.isFile() === true) {
          const text = await io.readFile(file).then(
            (bytes) => bytes.toString('utf8'),
            // Stryker disable next-line StringLiteral: a lakefile that cannot be read sets no srcDir, as any text without the word does
            () => '',
          );
          return { folder, srcDir: text.includes('srcDir') };
        }
      }
      if (folder === '.') return null;
      return lakeOf(io, root, path.posix.dirname(folder), lakes);
    })();
    // mutation-equivalent next-line CallExpression `lakes.set(folder, lake);` -> `;`: a cache, which answers as the lookup it saves would
    lakes.set(folder, lake);
  }
  return lake;
}

/**
 * A Lean file's imports, each with the file a root holds for it.
 *
 * The roots are the configuration's, in the order written, then the
 * package's folder (`lakeOf`): a root the user wrote is the answer to an
 * inference that was wrong, so it comes first. The first of them that holds `<root>/<A/B>.lean` names
 * the module, as Lake looks in the package's own source first and then in
 * its dependencies'; a module no root holds is a dependency's, and keeps the
 * names it had. Where two roots hold it, the first is read and a note names
 * both, since which one Lake builds is the lakefile's to say.
 */
async function resolveRoots(
  analysis: FileImports,
  relativePath: string,
  io: Io,
  layout: ModuleLayout,
  lakes: Map<string, Promise<Lake | null>>,
  held: Map<string, Promise<boolean>>,
): Promise<FileImports> {
  const lake = await lakeOf(io, layout.root, path.posix.dirname(toPosix(relativePath)), lakes);
  const written = lake === null ? layout.roots : [...layout.roots, lake.folder];
  const candidates = written.filter((candidate, index) => written.indexOf(candidate) === index);
  const notes = [...analysis.notes];
  if (lake?.srcDir === true && layout.roots.length === 0) {
    const lakefile = path.posix.join(lake.folder, 'lakefile');
    notes.push({
      // Stryker disable next-line StringLiteral: a note's kind is read only where it is 'dynamic' (impact.ts)
      kind: 'refused',
      file: relativePath,
      line: 1,
      column: 1,
      detail: `the package's ${lakefile} sets srcDir, which spec-guard does not read, so where its modules are is not known: name the source folder in "roots"`,
    });
  }
  const holds = (file: string): Promise<boolean> => {
    let pending = held.get(file);
    // Stryker disable next-line ConditionalExpression: a cache, which answers as the lookup it saves would
    if (pending === undefined) {
      pending = io.stat(path.resolve(layout.root, file)).then((stats) => stats?.isFile() === true);
      // mutation-equivalent next-line CallExpression `held.set(file, pending);` -> `;`: a cache, which answers as the lookup it saves would
      held.set(file, pending);
    }
    return pending;
  };
  const references = await Promise.all(
    analysis.references.map(async (reference) => {
      // Stryker disable next-line StringLiteral: normalizeModule reads a Lean name by its general case, which any language but Go's and Rust's takes
      const module = normalizeModule(reference.specifier, relativePath, 'lean');
      const paths = candidates.map((candidate) => path.posix.join(candidate, module));
      const found = (await Promise.all(paths.map((candidate) => holds(`${candidate}.lean`)))).flatMap((yes, index) => (yes ? [paths[index]!] : []));
      const [first, second] = found;
      // Stryker disable next-line ConditionalExpression: a reference resolved to nothing has the names of one not resolved (moduleNames)
      if (first === undefined) return reference;
      if (second !== undefined) {
        notes.push({
          // Stryker disable next-line StringLiteral: a note's kind is read only where it is 'dynamic' (impact.ts)
          kind: 'refused',
          file: relativePath,
          line: reference.line,
          column: reference.column,
          detail: `${reference.specifier} is ${first}.lean and also ${second}.lean; read as the first, which "roots" names before the other or which is the nearest lakefile's`,
        });
      }
      return { ...reference, resolved: first };
    }),
  );
  return { ...analysis, references, notes };
}

/* -------------------------------------------------------------------- index */

export interface ImportIndex {
  analyze(absolutePath: string, relativePath: string): Promise<FileImports>;
  /**
   * Whether a file cannot hold an import at all: data by its extension, or
   * binary by its bytes, which is what binary means to both engines
   * (ADR-0007), so an image or a font needs no list. A file that cannot be
   * read is not known to hold none, so it answers false.
   */
  holdsNoImport(absolutePath: string, relativePath: string): Promise<boolean>;
  /** Files analysed so far, for reporting. */
  readonly size: number;
}

/**
 * Per-run cache: parse once, query many.
 *
 * Several assertions in one document routinely point at the same directory, and
 * tokenizing is the most expensive thing spec-guard does. Without this the cost
 * would be the tree multiplied by the number of import assertions.
 *
 * A watch session passes a memo too, which keeps an analysis across runs for as
 * long as the file's bytes and its path are the same (ADR-0014).
 */
export function createImportIndex(io: Io = nodeIo, memo: Memo = NO_MEMO, layout?: ModuleLayout): ImportIndex {
  const cache = new Map<string, Promise<FileImports>>();
  const lakes = new Map<string, Promise<Lake | null>>();
  const held = new Map<string, Promise<boolean>>();
  // The module a Lean import names is a fact of the tree, not of the file,
  // so it is read after the memo, which keys on the file's own bytes.
  const located = (analysis: FileImports, relativePath: string): FileImports | Promise<FileImports> =>
    layout === undefined || languageFor(relativePath) !== 'lean' ? analysis : resolveRoots(analysis, relativePath, io, layout, lakes, held);
  const empty = new Map<string, Promise<boolean>>();

  return {
    get size(): number {
      return cache.size;
    },
    holdsNoImport(absolutePath: string, relativePath: string): Promise<boolean> {
      if (DATA_EXTENSIONS.has(path.posix.extname(relativePath).toLowerCase()) || MANIFEST_NAMES.has(path.posix.basename(relativePath))) return Promise.resolve(true);
      // Several rules walk one tree, and the assets in it are the largest
      // files they meet.
      let pending = empty.get(absolutePath);
      if (!pending) {
        pending = io.readFile(absolutePath).then(isBinary, () => false);
        empty.set(absolutePath, pending);
      }
      return pending;
    },
    analyze(absolutePath: string, relativePath: string): Promise<FileImports> {
      let pending = cache.get(absolutePath);
      if (!pending) {
        pending = io
          .readFile(absolutePath)
          .then((bytes) => memo.remember(bytes, [relativePath], () => analyzeSource(bytes.toString('utf8'), relativePath)))
          .then((analysis) => located(analysis, relativePath))
          .catch(
            (error: unknown): FileImports => ({
              references: [],
              notes: [
                {
                  kind: 'unreadable',
                  file: relativePath,
                  line: 1,
                  column: 1,
                  detail: `could not be read: ${error instanceof Error ? error.message : String(error)}`,
                },
              ],
            }),
          );
        cache.set(absolutePath, pending);
      }
      return pending;
    },
  };
}
