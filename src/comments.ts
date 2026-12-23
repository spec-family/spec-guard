/**
 * Comment classification.
 *
 * A documented codebase defeats a plain text search in the most ironic way
 * available: the comment recording that a symbol was deleted is itself a match
 * for that symbol. `@assert-absence symbol="LegacyThing"` then fails on
 *
 *   // LegacyThing was removed; do not reintroduce it
 *
 * which is the sentence proving the assertion true. So matches are classified
 * and, by default, those inside comments do not count.
 *
 * The scanner tracks strings as well as comments, and it has to: a `//` inside
 * a string literal is not a comment, and misreading one is the dangerous
 * direction. Consider
 *
 *   const url = "http://example.com"; const x = LegacyThing;
 *
 * Treating `//` in that URL as a comment start would hide a real use of
 * LegacyThing and turn a violation into a silent pass. Every uncertainty here
 * therefore resolves the same way: **when in doubt, it is code**. A match
 * wrongly kept is a visible failure someone can argue with; a match wrongly
 * dropped is a lie.
 *
 * Languages it does not recognise get no comment ranges at all, so their
 * matches all count - and the result says so rather than implying the file was
 * understood.
 */

import path from 'node:path';

/**
 * The characters that end a line as one compiler of a language reads it, or
 * several that agree. A lone CR ends a line in most languages and none in Go,
 * Rust or a shell, and JavaScript and C# have ends of their own. So no line
 * end is written out below this table: whatever asks where a line ends is
 * told which reading it asks for.
 *
 * CRLF needs no entry. The CR or the LF of it ends the line, and
 * `endOfLine` reads the pair as one end.
 */
export interface LineEnds {
  /** Each a single UTF-16 unit. */
  readonly characters: string;
  /** The same as a class, global so that it can start anywhere: how the end of a comment is found. */
  readonly pattern: RegExp;
  /**
   * The same by character code, 1 for each: how a literal asks of every
   * character it holds. `characters.includes` there made JavaScript 12%
   * slower to read, and one array read costs what one comparison did.
   */
  readonly table: Uint8Array;
}

// Stryker disable next-line BlockStatement: a set that is nothing fails this module as it loads, and with it every test file that imports it, and Stryker reports an error, never a verdict
function lineEnds(characters: string): LineEnds {
  const table = new Uint8Array(0x202a);
  for (const character of characters) table[character.charCodeAt(0)] = 1;
  return { characters, pattern: new RegExp(`[${characters}]`, 'g'), table };
}

/** Whether a line ends at the character at `at`. None does past the end of a source. */
export function endsLine(source: string, at: number, { table }: LineEnds): boolean {
  return table[source.charCodeAt(at)] === 1;
}

const NEL = '\u{85}';
const SEPARATORS = '\u{2028}\u{2029}';

/**
 * Go, Rust, a shell, Lean, Ruby and more: a CR is one more character of the
 * comment. So GHC reads Haskell, whose Report has more line ends.
 */
const LF = lineEnds('\n');
/** Java, Kotlin, Swift, Python, PHP and more. */
const LF_CR = lineEnds('\n\r');
/** ECMAScript's LineTerminator. */
export const ECMASCRIPT = lineEnds(`\n\r${SEPARATORS}`);
/** What a quoted string of ECMAScript cannot hold: since ES2019 it may hold U+2028 and U+2029. */
export const ECMASCRIPT_QUOTED = LF_CR;
/** C#'s New_Line, and YAML 1.1's b-char, where 1.2 has LF and CR alone. */
const LF_CR_NEL_LS_PS = lineEnds(`\n\r${NEL}${SEPARATORS}`);
/** WGSL's line_break, and what solc ends a comment at. */
const UNICODE = lineEnds(`\n\v\f\r${NEL}${SEPARATORS}`);

/**
 * The line ends a file may be read with: one for each way that the compilers
 * of its language read one. Most languages have one reading. The compilers of
 * C disagree about a lone CR, and so do those of SQL, YAML and more; a file
 * does not say which of them reads it, and code for one of them is code
 * (ADR-0006, amended 2026-12-23).
 *
 * Made by `readBy` alone, so that `differ` answers for what `all` holds.
 */
export interface Readings {
  readonly all: readonly [LineEnds, ...LineEnds[]];
  /** Whether the source holds a character that ends a line in one reading and not in another. A file without one reads the same in each. */
  readonly differ: (source: string) => boolean;
}

/**
 * Whether the source holds a CR without its LF. `includes` answers for a file
 * of LFs in a fifth of the time the expression takes, which made the profiles
 * with several readings a tenth slower to read.
 */
function holdsLoneCr(source: string): boolean {
  // mutation-equivalent next-line StringLiteral `'\r'` -> `""`: the expression beside it answers alone, and slower
  return source.includes('\r') && /\r(?!\n)/.test(source);
}

export function readBy(...all: readonly [LineEnds, ...LineEnds[]]): Readings {
  const every = [...new Set(all.map(({ characters }) => characters).join(''))];
  const some = every.filter((character) => !all.every(({ characters }) => characters.includes(character)));
  // Every reading ends a line at the LF of a CRLF, so the CR of one is no
  // question, and a file of them is read once.
  return { all, differ: (source) => some.some((character) => (character === '\r' ? holdsLoneCr(source) : source.includes(character))) };
}

/**
 * Where the line that `from` is on ends: at its line end, which a comment
 * does not hold, or at the end of the source. A CRLF ends it at its LF, as it
 * always has here, so the ranges of a CRLF file are what they were.
 */
export function endOfLine(source: string, from: number, { pattern }: LineEnds): number {
  pattern.lastIndex = from;
  if (!pattern.test(source)) return source.length;
  const at = pattern.lastIndex - 1;
  return source.startsWith('\r\n', at) ? at + 1 : at;
}

/** Past the backslash at `at` and what it escapes, a CRLF being one line end. */
export function afterEscape(source: string, at: number): number {
  return source.startsWith('\r\n', at + 1) ? at + 3 : at + 2;
}

interface StringRule {
  open: string;
  close: string;
  /** Backslash escapes apply inside. */
  escape: boolean;
  /**
   * The opener is a run of its character at least `open` long, and only a run
   * of the same length closes it: C#'s raw strings, which take `"""` or as many
   * more quotes as their text needs to hold a `"""` of its own.
   */
  run?: boolean;
  /**
   * Rust's raw strings: `open`, any number of `#` and a quote, closed only by a
   * quote and as many `#` - `r"…"`, `r#"…"#`, `r##"…"##`, as many as the text
   * needs to hold a `"#` of its own. Without the quote it is no string at all:
   * `r#match` is a raw identifier, and the `r` in `for` is a letter.
   */
  hashes?: boolean;
  /**
   * The literal cannot hold a line break, so reaching one means it was never
   * closed. A Rust character literal holds a single character, and rustc stops
   * reading one at the end of its line. So a rule that says so says which
   * characters those are.
   */
  lineEnds?: LineEnds;
  /**
   * A doubled closing delimiter is an escaped one rather than the end: YAML
   * writes a quote inside a single-quoted scalar as `''`, and `'it''s'` is one
   * scalar. Without this the scalar ends at the first of the pair and the rest
   * of the line becomes text, where a `#` would open a comment.
   */
  doubled?: boolean;
}

export interface CommentSyntax {
  name: string;
  /**
   * What ends a line, and a line comment with it, for each compiler of the
   * language that reads it otherwise. A comment is what every one of them
   * reads as a comment.
   */
  readings: Readings;
  /** Prefixes that comment out the rest of the line. */
  line: readonly string[];
  /** Delimiter pairs for block comments. */
  block: ReadonlyArray<readonly [string, string]>;
  /** Block comments nest, as in Rust. */
  nested: boolean;
  /**
   * A quote before an identifier that no quote closes is a lifetime or a loop
   * label, as in Rust - `'a`, `'static`, `'_`, `'outer` - and is code.
   */
  lifetimes: boolean;
  /**
   * A quote straight after a number is part of it: C++14 and C23 separate
   * digits with one, `100'000`.
   */
  digitSeparators: boolean;
  /**
   * A literal whose opener is a quote or a letter does not open straight after
   * an identifier character: there it belongs to the word, as in Lean, whose
   * identifiers take `'`, so `x'`, `h''` and `Nat.rec'` are names, and whose
   * raw string's `r` opens one only at a token's start, so `bar"x"` is a name
   * and a string. And a quote that does not close a character at once opens
   * none: Lean reads one only as a whole `'a'` or `'\n'`, so the quote of a
   * token that ends in one, `xs[i]'h` or `α ×' β`, is code.
   */
  primes: boolean;
  /**
   * A `#` line comment does not open where a `[` follows it: in PHP 8
   * `#[Route('/x')]` is an attribute, code whose contents, strings included,
   * are read as any code is. Asked only once a `#` has opened a comment.
   */
  attributes: boolean;
  /**
   * A line comment opens only where a word could start - at the start of a
   * line, or after a space or a tab - as in a shell, where `${#items[@]}` and
   * `$#` are code, and in YAML, where `a#b` is text.
   */
  wordComments: boolean;
  /**
   * A quote opens a literal only where a word could start, as in YAML, whose
   * plain scalars are unquoted text: `name: the decoder's artefact` holds an
   * apostrophe, not the opening of a string.
   */
  wordQuotes: boolean;
  /**
   * `/` may open a regular expression, which is a literal that can hold a
   * quote or a comment marker: `/'/`, `replace(/\/\//g, '')`.
   */
  regexLiterals: boolean;
  /**
   * A block comment does not open directly after `>`, which in JSX is the end
   * of a tag and the start of text that may say anything: `<div>/*</div>`.
   */
  jsxText: boolean;
  /** Literal forms that may contain comment-looking text. */
  strings: readonly StringRule[];
}

/**
 * Words after which a `/` opens a regular expression rather than dividing.
 *
 * The remaining ambiguity is `)` and `}`, where this follows the usual
 * heuristic. Both tables are shared with the import tokenizer in `imports.ts`,
 * which is where they were written and proved: two copies would be two answers
 * to "is this a regular expression", and the only thing worse than one
 * heuristic is two of them disagreeing about the same file.
 */
export const REGEX_AFTER_WORD: ReadonlySet<string> = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
]);

/**
 * `<` is deliberately absent: in JSX every closing tag is `</`, and reading that
 * as the start of a regular expression loses the scan for the rest of the line.
 * The cost is that `a < /re/.test(b)` is misread instead, which is a shape that
 * does not occur in practice.
 *
 * `}` stays, for a regular expression that opens a statement after a block,
 * except before `/>`. That is a JSX element closing after an expression
 * attribute, `<App x={y} />`. `/>` after anything else is still one - `/>/` is a
 * regular expression, and HTML escaping is full of `replace(/>/g, ...)`.
 */
export const REGEX_AFTER_PUNCT: ReadonlySet<string> = new Set([
  '(',
  ',',
  '=',
  ':',
  '[',
  '!',
  '&',
  '|',
  '?',
  '{',
  '}',
  ';',
  '+',
  '-',
  '*',
  '/',
  '%',
  '^',
  '~',
  '>',
]);

/** For a language whose compilers disagree about a lone CR, and for one whose are not known. */
const EITHER = readBy(LF, LF_CR);

const QUOTES: readonly StringRule[] = [
  { open: '"', close: '"', escape: true },
  { open: "'", close: "'", escape: true },
];

// Every profile writes the same keys in the same order, flags included where
// they are false, so the lexer's reads of them stay monomorphic. With the
// flags left off where unused, each profile was a shape of its own, and a run
// that had seen four of them read C about a fifth slower than 0.10.2 did. The
// scan reads a profile once per file now rather than once per character, which
// makes this cheaper to get wrong than it was - and no less wrong.

const C_LIKE: CommentSyntax = {
  name: 'c-like',
  // MSVC reads a comment on past a lone CR; clang and GCC end it there.
  readings: EITHER,
  line: ['//'],
  block: [['/*', '*/']],
  nested: false,
  lifetimes: false,
  // C++ and C23 write them, and nothing else read with this profile puts a
  // quote straight after a number. Nor does JavaScript, C# or Go, which is why
  // they set it false: a rule no valid file of theirs can reach would only
  // change which wrong answer a misread file gets.
  digitSeparators: true,
  primes: false,
  attributes: false,
  wordComments: false,
  wordQuotes: false,
  regexLiterals: false,
  jsxText: false,
  strings: QUOTES,
};

/**
 * A quoted string in JavaScript cannot hold a line break - only a template
 * can - so one that reaches the end of its line was never a string.
 *
 * The same backstop Rust's character literal got in 0.10.3, for the same
 * reason: whatever this table misreads next, it costs a line rather than a
 * file. It is also what JSX text costs. `<p>Don't click</p>` opens a literal
 * that no quote closes, and bounded to its line that literal is read as code -
 * which is what the text is.
 */
const JS_QUOTES: readonly StringRule[] = [
  { open: '"', close: '"', escape: true, lineEnds: ECMASCRIPT_QUOTED },
  { open: "'", close: "'", escape: true, lineEnds: ECMASCRIPT_QUOTED },
];

const JS_LIKE: CommentSyntax = {
  ...C_LIKE,
  name: 'javascript',
  readings: readBy(ECMASCRIPT),
  digitSeparators: false,
  // Until 0.11.0 no profile read a regular expression, so a quote inside one -
  // `/'/`, `/["']/` - opened a string that closed on some later quote, and the
  // comments in between were read as code. See ADR-0006.
  regexLiterals: true,
  jsxText: true,
  strings: [...JS_QUOTES, { open: '`', close: '`', escape: true }],
};

export const C_SHARP: CommentSyntax = {
  ...C_LIKE,
  name: 'c#',
  readings: readBy(LF_CR_NEL_LS_PS),
  digitSeparators: false,
  // Longest opener first, so a raw string's """ wins over an empty "" and a
  // verbatim string's @" - or @$", the interpolated one - over ".
  //
  // Neither of the first two was here before 0.10.2. A raw string holding a
  // quote read as a string that closed early, and one of four quotes ran to the
  // end of the file; @$"C:\" read its closing quote as escaped and did the same,
  // so every using after it went unread.
  strings: [
    { open: '"""', close: '"""', escape: false, run: true },
    { open: '@$"', close: '"', escape: false },
    { open: '@"', close: '"', escape: false },
    { open: '"', close: '"', escape: true },
    // The apostrophe of `#region it's` opened a character that ran to the next
    // one, over the code between. A character cannot leave its line, as Rust's
    // cannot; a string can, in the holes of an interpolated one.
    { open: "'", close: "'", escape: true, lineEnds: LF_CR_NEL_LS_PS },
  ],
};

export const RUST: CommentSyntax = {
  name: 'rust',
  readings: readBy(LF),
  line: ['//'],
  block: [['/*', '*/']],
  // Rust block comments nest, so /* /* */ */ is one comment, not one and a half.
  nested: true,
  // Until 0.10.3 every `'` opened a character literal, so `&'static str` read
  // on to the next quote in the file - often an apostrophe in a comment - and
  // every use in between went unread, without a word. See ADR-0006.
  lifetimes: true,
  digitSeparators: false,
  primes: false,
  attributes: false,
  wordComments: false,
  wordQuotes: false,
  regexLiterals: false,
  jsxText: false,
  strings: [
    // Before 0.10.3 only r"…" and r#"…"# were known, and r##"…"## read as an
    // ordinary string that closed at the first quote inside it.
    { open: 'r', close: '"', escape: false, hashes: true },
    { open: '"', close: '"', escape: true },
    { open: "'", close: "'", escape: true, lineEnds: LF },
  ],
};

export const GO: CommentSyntax = {
  ...C_LIKE,
  name: 'go',
  readings: readBy(LF),
  digitSeparators: false,
  strings: [...QUOTES, { open: '`', close: '`', escape: false }],
};

const HASH: CommentSyntax = {
  name: 'hash',
  // No one language's: what a language without a row of its own is read with.
  readings: EITHER,
  line: ['#'],
  block: [],
  nested: false,
  lifetimes: false,
  digitSeparators: false,
  primes: false,
  attributes: false,
  wordComments: false,
  wordQuotes: false,
  regexLiterals: false,
  jsxText: false,
  // Triple quotes first: a Python docstring is a string, not a comment, and
  // treating it as code is the conservative reading.
  strings: [
    { open: '"""', close: '"""', escape: true },
    { open: "'''", close: "'''", escape: true },
    ...QUOTES,
  ],
};

/**
 * Shell scripts: `#` comments, but only where a word starts.
 *
 * POSIX says so. A shell ignores a word *beginning* with `#`, so `${path##*.}`,
 * `${#items[@]}` and `$#` are code; read as Python reads `#`, each of those hid
 * the rest of its line. (The basename expansion, whose pattern ends in a star
 * and a slash, is the commonest of them, and cannot be written in a comment
 * like this one without closing it.)
 *
 * A comment written straight after code, as in `x;# note`, is read as code
 * here, which is the direction that fails loudly.
 */
const SHELL: CommentSyntax = {
  name: 'shell',
  readings: readBy(LF),
  line: ['#'],
  block: [],
  nested: false,
  lifetimes: false,
  digitSeparators: false,
  primes: false,
  attributes: false,
  wordComments: true,
  // A shell quote opens anywhere, and has to: in `dir='C:\'` and `echo a'b'`
  // the quote is mid-word, and a `#` inside one it did not open would comment
  // out the rest of the line.
  wordQuotes: false,
  regexLiterals: false,
  jsxText: false,
  strings: [
    // ANSI-C quoting, the one single-quoted form a backslash escapes in.
    { open: "$'", close: "'", escape: true },
    { open: '"', close: '"', escape: true },
    // Nothing escapes inside single quotes: 'C:\' is a complete string.
    { open: "'", close: "'", escape: false },
  ],
};

/**
 * YAML: a shell's `#` rule, and quotes only where a value starts.
 *
 * YAML needs whitespace before a comment, so `https://example.com/#top` is one
 * value - the rule a shell shares. What it does not share is the quoting. Most
 * YAML scalars are plain, which is to say unquoted, and a plain scalar may hold
 * an apostrophe: `- name: Build the decoder's artefact` is a sentence, not a
 * string opening. Read as a shell reads it, that apostrophe opened a literal
 * that closed on the next one in the file - often lines away, in another
 * sentence - and every `#` between them stopped being a comment.
 *
 * So a quote here opens a scalar only where a word could start, which is where
 * YAML puts one: after `key:`, after `- `, or at the start of a line. A quote
 * anywhere else is text. The limit is a quote in the middle of a plain scalar
 * with a space in front of it, `title: the 'quoted' word`, which is still read
 * as a string - harmlessly, because such quotes come in pairs, and it is the
 * unpaired apostrophe that used to run away.
 */
const YAML: CommentSyntax = {
  name: 'yaml',
  // The npm package yaml, YAML 1.2, and the many readers that keep 1.1's.
  readings: readBy(LF, LF_CR, LF_CR_NEL_LS_PS),
  line: ['#'],
  block: [],
  nested: false,
  lifetimes: false,
  digitSeparators: false,
  primes: false,
  attributes: false,
  wordComments: true,
  wordQuotes: true,
  regexLiterals: false,
  jsxText: false,
  strings: [
    { open: '"', close: '"', escape: true },
    // A single-quoted scalar has no backslash escapes. The one escape it has is
    // a doubled quote, `'it''s'`, and reading that as two scalars would leave
    // `s` outside a string - with a `#` after it free to open a comment.
    { open: "'", close: "'", escape: false, doubled: true },
  ],
};

const SQL_LIKE: CommentSyntax = {
  name: 'sql-like',
  // SQLite and MySQL read a comment on past a lone CR, and PostgreSQL ends it.
  readings: EITHER,
  line: ['--'],
  block: [['/*', '*/']],
  nested: false,
  lifetimes: false,
  digitSeparators: false,
  primes: false,
  attributes: false,
  wordComments: false,
  wordQuotes: false,
  regexLiterals: false,
  jsxText: false,
  strings: QUOTES,
};

/**
 * PHP: `//` and `#` to the end of the line, block comments unnested, and strings
 * in `"`, `'` and backticks that take escapes and run over lines, as a PHP
 * single-quoted string does where C's character literal does not. `#[` opens
 * an attribute, not a comment: the `attributes` rule (ADR-0006, amended for
 * PHP). A heredoc's body, a `?>` that ends a line comment and the HTML around
 * `<?php` are not read as PHP reads them, and ADR-0006 says so.
 */
const PHP: CommentSyntax = {
  name: 'php',
  readings: readBy(LF_CR),
  line: ['//', '#'],
  block: [['/*', '*/']],
  nested: false,
  lifetimes: false,
  digitSeparators: false,
  primes: false,
  attributes: true,
  wordComments: false,
  wordQuotes: false,
  regexLiterals: false,
  jsxText: false,
  strings: [...QUOTES, { open: '`', close: '`', escape: true }],
};

/**
 * Lean 4, as its own tokenizer reads it (`src/Lean/Parser/Basic.lean` and
 * `src/Init/Meta/Defs.lean`; ADR-0006, amended for Lean).
 *
 * `--` comments to the end of its line, and `/-` opens a block that nests,
 * `/--` and `/-!` among them: Lean reads those two as doc comments, which are
 * text to a reader all the same. A string takes backslash escapes, a raw
 * string `r#"…"#` none, and a character literal is one character or one
 * escape: it opens only where a whole one follows (`LEAN_CHARACTER`), so it
 * never reaches past its line. `«…»` is an identifier with anything in it, a
 * line break too: code that holds no comment, as SQL's quoted identifier is.
 *
 * A quote after an identifier character is part of the name, `x'`, and so is
 * an `r` before a quote, `bar"x"`: the `primes` rule.
 */
export const LEAN: CommentSyntax = {
  name: 'lean',
  readings: readBy(LF),
  line: ['--'],
  block: [['/-', '-/']],
  nested: true,
  lifetimes: false,
  digitSeparators: false,
  primes: true,
  attributes: false,
  wordComments: false,
  wordQuotes: false,
  regexLiterals: false,
  jsxText: false,
  strings: [
    { open: 'r', close: '"', escape: false, hashes: true },
    { open: '"', close: '"', escape: true },
    { open: "'", close: "'", escape: true },
    { open: '«', close: '»', escape: false },
  ],
};

const MARKUP: CommentSyntax = {
  name: 'markup',
  readings: readBy(LF_CR),
  line: [],
  block: [['<!--', '-->']],
  nested: false,
  lifetimes: false,
  digitSeparators: false,
  primes: false,
  attributes: false,
  wordComments: false,
  wordQuotes: false,
  regexLiterals: false,
  jsxText: false,
  strings: [],
};

/**
 * Formats with no comments at all.
 *
 * Worth naming rather than leaving unknown: "this file has no comments" is
 * something we know about JSON, and saying "I could not read it" instead would
 * attach a caveat to every match in a package.json. Dialects that do allow
 * comments in practice - tsconfig.json and its `//` lines - simply have them
 * counted as code, which is the direction that fails loudly.
 */
const NO_COMMENTS: CommentSyntax = {
  name: 'none',
  readings: readBy(LF_CR),
  line: [],
  block: [],
  nested: false,
  lifetimes: false,
  digitSeparators: false,
  primes: false,
  attributes: false,
  wordComments: false,
  wordQuotes: false,
  regexLiterals: false,
  jsxText: false,
  strings: [],
};

/** Extension to comment syntax. Anything absent is left unclassified. */
const BY_EXTENSION = new Map<string, CommentSyntax>();

/** A whole file name to comment syntax: the files with no extension of their own, and one whose extension misleads. */
const BY_FILE_NAME = new Map<string, CommentSyntax>();

/** The program a script's `#!` line runs, to the syntax its scripts are written in. */
const BY_INTERPRETER = new Map<string, CommentSyntax>();

/**
 * The same profiles, addressed by name instead of by extension.
 *
 * For callers that already know what language they are looking at and must not
 * re-derive it from the path. Two ways of answering "which language is this"
 * is one more than the number that can be right, so this is filled from the
 * same calls rather than from a second list.
 */
const BY_NAME = new Map<string, CommentSyntax>();

/**
 * Records the files one profile covers.
 *
 * A call per language rather than a table of rows, and the shape is chosen for
 * a specific reason. This table has been written three ways: ten spread
 * `.map()` calls, then an array of `[extensions, syntax]` pairs, and now this.
 * The first two share a failure mode - a mutation inside the callback, or a row
 * emptied to `[]`, makes this module throw while it is loading, and a mutant
 * that stops a module loading produces no test results at all, which the
 * mutation runner reads as "no test killed it". Twenty such mutants have sat in
 * this table across the two earlier shapes, looking like untested code while
 * the suite caught every one of them.
 *
 * Emptying an argument list here cannot throw. It produces a table that is
 * simply *wrong* - `syntaxFor('a.cs')` answers null - which is something a test
 * can see, and one does. See ADR-0003.
 */
function register(syntax: CommentSyntax, extensions: readonly string[]): void {
  if (!BY_NAME.has(syntax.name)) BY_NAME.set(syntax.name, syntax);
  for (const extension of extensions) BY_EXTENSION.set(extension, syntax);
}

/**
 * A profile for a language that shares its comments and strings and not its
 * line ends. The name stays the profile's, and names the profile itself: a
 * project that maps an extension to `hash` has not said which language it is.
 */
// Stryker disable next-line ArrowFunction: an arrow that returns nothing hands `register` no profile as this module loads, and every test file that imports it fails with it, and Stryker reports an error, never a verdict
const readAs = (syntax: CommentSyntax, ...readings: Parameters<typeof readBy>): CommentSyntax => ({ ...syntax, readings: readBy(...readings) });

register(JS_LIKE, ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx']);
register(C_LIKE, ['.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.m', '.mm', '.zig']);
/** The languages of the C family whose compilers agree. */
const JVM_LIKE = readAs(C_LIKE, LF_CR);
register(JVM_LIKE, ['.java', '.kt', '.kts', '.scala', '.swift', '.dart']);
register(C_SHARP, ['.cs', '.csx']);
register(RUST, ['.rs']);
register(GO, ['.go']);
register(HASH, ['.toml', '.r']);
export const PYTHON = readAs(HASH, LF_CR);
register(PYTHON, ['.py', '.pyi']);
/** Ruby, Perl, HCL and CMake, whose compilers read a comment on past a lone CR. */
const RUBY_LIKE = readAs(HASH, LF);
register(RUBY_LIKE, ['.rb', '.tf', '.pl']);
register(SHELL, ['.sh', '.bash', '.zsh']);
register(YAML, ['.yaml', '.yml']);
register(SQL_LIKE, ['.sql']);
const LUA = readAs(SQL_LIKE, LF_CR);
register(LUA, ['.lua']);
register(readAs(SQL_LIKE, LF), ['.hs', '.elm']);
// Added in round 30: a `.lean` file was read as code, so a theorem named only
// in a doc comment passed `@assert-count` (ADR-0006, amended for Lean).
register(LEAN, ['.lean']);

// Added in round 30: PHP was read as C, so a `#` comment was code and a
// single-quoted string ended at its line (ADR-0006, amended for PHP).
register(PHP, ['.php']);
register(MARKUP, ['.html', '.htm', '.xml', '.svg', '.vue', '.svelte', '.md', '.markdown']);
// MSBuild's files, and the rest of .NET's XML. A project file is where a
// ProjectReference or a <Using Include> says what a project depends on, and a
// reference commented out there is not one.
register(MARKUP, ['.csproj', '.fsproj', '.vbproj', '.props', '.targets', '.slnx', '.nuspec', '.resx', '.xaml']);
// .jsonc is named for the comments it allows, so it gets the C-style reader.
// Its readers have no specification: some end a line where JavaScript does.
register(readAs(C_LIKE, LF, LF_CR, ECMASCRIPT), ['.jsonc']);
register(NO_COMMENTS, ['.json', '.txt', '.csv', '.tsv', '.lock', '.log']);

// Added 2026-11-07, each a language whose comments and strings a profile above
// reads as it is written (ADR-0006, amended again 2026-11-07). Left out on
// purpose, because a profile here would read code as a comment: Verilog and
// VHDL, where a quote is also an operator; Elixir and Julia, whose `?#` and
// adjoint `'` open nothing; Nix, whose '' strings hold shell `#` lines; CSS
// and SCSS, where `url(//cdn)` is unquoted; fish, whose single quotes escape;
// and .properties, where a `#` after a value is part of it.
register(C_LIKE, ['.glsl', '.vert', '.frag', '.hlsl', '.cu', '.cuh', '.ino']);
register(JVM_LIKE, ['.groovy', '.gradle']);
register(readAs(C_LIKE, LF), ['.proto']);
register(readAs(C_LIKE, ECMASCRIPT), ['.json5']);
register(readAs(C_LIKE, UNICODE), ['.sol', '.wgsl']);
// Bazel reads a comment on past a lone CR, and the Starlark of Go and of Rust ends it.
register(HASH, ['.bzl', '.bazel', '.star']);
register(readAs(HASH, LF_CR), ['.graphql', '.gql']);
register(RUBY_LIKE, ['.cmake', '.pm', '.rake', '.gemspec']);
// A Makefile's `#` comments anywhere and a shell's only where a word starts,
// so the shell's rule reads `a#b` as code, the direction that fails loudly,
// and `\#` as code, which it is.
register(SHELL, ['.ksh', '.mk', '.dockerfile']);
register(MARKUP, ['.xhtml', '.xsd', '.xsl', '.xslt', '.plist', '.wsdl']);
register(NO_COMMENTS, ['.jsonl', '.ndjson', '.geojson']);

/** Records the files one profile covers by their whole names, as `register` does by extension. */
function registerNames(syntax: CommentSyntax, names: readonly string[]): void {
  for (const name of names) BY_FILE_NAME.set(name, syntax);
}

registerNames(RUBY_LIKE, ['Gemfile', 'Rakefile', 'Podfile', 'Vagrantfile', 'Brewfile', 'CMakeLists.txt']);
registerNames(SHELL, ['Dockerfile', 'Containerfile', 'Makefile', 'makefile', 'GNUmakefile']);

/** Records the programs whose scripts one profile reads, as `register` does by extension. */
function registerInterpreters(syntax: CommentSyntax, programs: readonly string[]): void {
  for (const program of programs) BY_INTERPRETER.set(program, syntax);
}

registerInterpreters(SHELL, ['sh', 'bash', 'zsh', 'ksh', 'dash', 'ash']);
registerInterpreters(PYTHON, ['python', 'pypy']);
registerInterpreters(HASH, ['rscript']);
registerInterpreters(RUBY_LIKE, ['ruby', 'perl']);
registerInterpreters(JS_LIKE, ['node', 'nodejs', 'deno', 'bun', 'tsx', 'ts-node']);
registerInterpreters(PHP, ['php']);
registerInterpreters(LUA, ['lua']);

/** Every name the table answers to, for the test that holds each to its readings. */
export const REGISTERED: Readonly<Record<'extensions' | 'names' | 'interpreters', ReadonlyMap<string, CommentSyntax>>> = {
  extensions: BY_EXTENSION,
  names: BY_FILE_NAME,
  interpreters: BY_INTERPRETER,
};

/** The profiles a project may name, in the order they are documented. */
export const COMMENT_PROFILES: readonly string[] = [...BY_NAME.keys()];

/** The same names, asked of a value that may be no string at all. */
const PROFILE_NAMES: ReadonlySet<unknown> = new Set<unknown>(COMMENT_PROFILES);

/**
 * What a project's configuration says of the files the table above does not
 * know, or knows otherwise: an extension, `.dsl`, or a whole file name,
 * `LICENSE-MIT`, each given one of the profiles above by its name. A file
 * name is read before an extension, and both before the built-in table, so a
 * project that writes `.m` for MATLAB rather than Objective-C can say so
 * (ADR-0006, amended 2026-11-07). The profiles are this module's: a new
 * language's strings and escapes are a lexer, not a line of configuration.
 */
export interface CommentTable {
  readonly extensions: ReadonlyMap<string, CommentSyntax>;
  readonly names: ReadonlyMap<string, CommentSyntax>;
  /**
   * The same entries as one text, for what remembers a scan: a file read
   * under another table is another answer (ADR-0014).
   */
  readonly key: string;
}

/** No entries: the built-in table alone. */
export const BUILT_IN_ONLY: CommentTable = { extensions: new Map(), names: new Map(), key: '' };

/**
 * What is wrong with one entry of a project's `comments`, or null. A key is an
 * extension, a dot and one segment, or a file name; a path or a pattern would
 * read as a name no file has, and match nothing without a word.
 */
export function commentEntryError(key: string, value: unknown): string | null {
  if (key.startsWith('.') ? !/^\.[^./\\*?[\s]+$/.test(key) : key === '' || /[/\\]/.test(key) || /[*?[]/.test(key)) {
    return `"${key}", which is neither an extension, such as ".dsl", nor a file name, such as "LICENSE-MIT"`;
  }
  if (!PROFILE_NAMES.has(value)) {
    return `"${key}" for ${typeof value === 'string' ? `"${value}", which is no profile` : 'no profile'}; a profile is one of ${COMMENT_PROFILES.join(', ')}`;
  }
  return null;
}

/**
 * The table of a project's `comments`, its entries checked by
 * `commentEntryError` first. An extension is read in any case, as the built-in
 * table reads it, so two keys that differ only in case are one key named
 * twice, and refused.
 */
export function commentTable(entries: Readonly<Record<string, string>>): CommentTable {
  const extensions = new Map<string, CommentSyntax>();
  const names = new Map<string, CommentSyntax>();
  for (const [key, value] of Object.entries(entries)) {
    const error = commentEntryError(key, value);
    if (error !== null) throw new Error(error);
    const syntax = BY_NAME.get(value)!;
    if (!key.startsWith('.')) {
      names.set(key, syntax);
      continue;
    }
    const extension = key.toLowerCase();
    if (extensions.has(extension)) throw new Error(`"${key}", which names the extension ${extension} a second time`);
    extensions.set(extension, syntax);
  }
  const key = JSON.stringify([[...extensions].map(([k, v]) => [k, v.name]).sort(), [...names].map(([k, v]) => [k, v.name]).sort()]);
  return extensions.size + names.size === 0 ? BUILT_IN_ONLY : { extensions, names, key };
}

/**
 * The comment syntax for a path, or null when the language is unknown. The
 * more specific answer first: a whole file name, the project's and then the
 * table's, before an extension, the project's and then the table's.
 */
export function syntaxFor(filePath: string, table: CommentTable = BUILT_IN_ONLY): CommentSyntax | null {
  const name = path.basename(filePath);
  const extension = path.extname(filePath).toLowerCase();
  return table.names.get(name) ?? BY_FILE_NAME.get(name) ?? table.extensions.get(extension) ?? BY_EXTENSION.get(extension) ?? null;
}

/**
 * The syntax a script's `#!` line names, or null. The program is the line's
 * first word, or, after `env`, the first word that is neither an option nor a
 * variable it sets, with its directory and a trailing version left off:
 * `#!/usr/bin/env -S python3.12 -u` runs `python`.
 */
export function shebangSyntax(source: string): CommentSyntax | null {
  if (!source.startsWith('#!')) return null;
  const end = source.indexOf('\n');
  const words = source.slice(2, end === -1 ? source.length : end).trim().split(/\s+/);
  const base = (word: string): string => word.slice(word.lastIndexOf('/') + 1);
  let program = base(words[0]!);
  if (program === 'env') {
    const named = words.slice(1).find((word) => !word.startsWith('-') && !word.includes('='));
    if (named === undefined) return null;
    program = base(named);
  }
  return BY_INTERPRETER.get(program.toLowerCase().replace(/[\d.]+$/, '')) ?? null;
}

/**
 * The comment syntax of a file whose text is in hand: as `syntaxFor` reads its
 * path, and for a file with no extension the path says nothing of, as its
 * `#!` line says, which is how a script in `bin/` names its language. A file
 * with an extension is not read for one: `.dsl` beginning `#!/bin/sh` is a
 * question for the project's configuration, not for a guess.
 */
export function syntaxOf(filePath: string, source: string, table: CommentTable = BUILT_IN_ONLY): CommentSyntax | null {
  const known = syntaxFor(filePath, table);
  return known !== null || path.extname(filePath) !== '' ? known : shebangSyntax(source);
}

export function syntaxNamed(name: string): CommentSyntax | null {
  return BY_NAME.get(name) ?? null;
}

/** Half-open [start, end) offsets that are comment text. */
export type CommentRange = readonly [number, number];

/** Where a literal or block ended, and whether it was actually closed. */
interface Span {
  end: number;
  closed: boolean;
}

/** A literal's opening delimiter as the source wrote it. */
interface Opener {
  rule: StringRule;
  /** Where the literal's text starts. */
  text: number;
  /** What closes it, grown by whatever the opener repeated. */
  close: string;
}

/** The literal that opens at `at`, by the first rule that opens one there. */
function openerAt(source: string, at: number, rules: readonly StringRule[]): Opener | null {
  for (const rule of rules) {
    if (!source.startsWith(rule.open, at)) continue;
    const from = at + rule.open.length;
    let text = from;
    if (rule.run) while (source[text] === rule.open[0]) text += 1;
    if (rule.hashes) while (source[text] === '#') text += 1;
    // Every character the opener repeated, the closer needs as well.
    const close = rule.close + source.slice(from, text);
    if (!rule.hashes) return { rule, text, close };
    if (source[text] === '"') return { rule, text: text + 1, close };
  }
  return null;
}

/** Where the literal ends, or where it was left open. */
function endOfString(source: string, { rule, text, close }: Opener): Span {
  const ends = rule.lineEnds?.table;
  let index = text;
  // One position past the end there is no character to be a newline or an
  // escape, and no closer begins there: a loop that took that turn as well,
  // `<=` for `<`, would step on and return what this one returns. It is an
  // equivalent mutant.
  while (index < source.length) {
    if (ends !== undefined && ends[source.charCodeAt(index)] === 1) return { end: index, closed: false };
    if (rule.escape && source[index] === '\\') {
      index = afterEscape(source, index);
      continue;
    }
    if (source.startsWith(close, index)) {
      // A doubled delimiter is an escaped one, so the literal carries on.
      if (rule.doubled && source.startsWith(close, index + close.length)) {
        index += close.length * 2;
        continue;
      }
      return { end: index + close.length, closed: true };
    }
    index += 1;
  }
  return { end: source.length, closed: false };
}

/** A line comment's opener, and a YAML scalar's quote, is where a word could start. */
function startsWord(source: string, at: number, ends: LineEnds): boolean {
  const before = source[at - 1];
  return before === undefined || before === ' ' || before === '\t' || endsLine(source, at - 1, ends);
}

/**
 * Where the code that starts at `at` with a quote ends, or `at` itself when
 * the quote opens a literal - or there is no quote.
 *
 * Two languages write a quote that opens nothing. rustc reads a quote and an
 * identifier as a lifetime or a label unless a quote follows the identifier:
 * `'a'` and `'_'` are characters, `'a` and `'_` are not. And a C++ number may
 * carry quotes between its digits, so a quote after a word that begins with a
 * digit is still that number, where `u8'a'` is a character.
 */
/** A whole Lean character literal: one code point or one escape, between quotes. */
const LEAN_CHARACTER = /'(?:\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[^\n])|[^\\'\n])'/uy;

function codeAfterQuote(source: string, at: number, syntax: CommentSyntax, ends: LineEnds): number {
  // YAML: a scalar is quoted only when the quote is where its value starts, so
  // an apostrophe inside a word is part of a sentence.
  if (syntax.wordQuotes && !startsWord(source, at, ends)) return at + 1;
  // Lean: a quote or a letter straight after an identifier character is that
  // identifier's, `x'` and the `r` of `bar"x"`. Read from the last code
  // point before it, so a letter outside the BMP, Lean's script capitals,
  // counts. Asked only here, where a literal would open, never per character.
  if (syntax.primes && /[\p{L}\p{N}_'!?]$/u.test(source.slice(Math.max(0, at - 2), at)) && (source[at] === "'" || /\p{L}/u.test(source[at]!))) {
    return at + 1;
  }
  // Lean: a quote that is no whole character is a token's, `]'` of
  // `xs[i]'h` or `×'`, which Lean's longest-token rule reads before any
  // character. Lean's notation adds such tokens (`∑'`), so they are told
  // by what a character literal is, not listed. Valid Lean has no quote
  // that opens a character and leaves it open.
  if (syntax.primes && source[at] === "'") {
    LEAN_CHARACTER.lastIndex = at;
    if (!LEAN_CHARACTER.test(source)) return at + 1;
  }
  if (source[at] !== "'") return at;
  if (syntax.lifetimes) {
    const identifier = /[\p{XID_Start}_]\p{XID_Continue}*/uy;
    identifier.lastIndex = at + 1;
    // Past the whole identifier: in a macro's tokens, `'xr"…"` is a lifetime
    // and then a string, not a raw string opened by the lifetime's last letter.
    if (identifier.test(source) && source[identifier.lastIndex] !== "'") return identifier.lastIndex;
  }
  if (syntax.digitSeparators) {
    const inWord = /[\w']/;
    let word = at;
    while (word > 0 && inWord.test(source[word - 1]!)) word -= 1;
    if (/\d/.test(source[word] as string)) return at + 1;
  }
  return at;
}

/**
 * Whether the `/` at `at` opens a regular expression rather than dividing.
 *
 * The one question in JavaScript a character cannot answer by itself, and the
 * reason no profile read a regular expression until 0.11.0: `/` divides or
 * quotes according to what came before it. So this looks back, past the
 * whitespace and past the comments - `// note` and then a line that opens with
 * a regular expression is ordinary code - and asks the same two tables the
 * import tokenizer asks.
 */
function opensRegex(source: string, at: number, comments: readonly CommentRange[]): boolean {
  const word = /[A-Za-z0-9_$]/;
  // JavaScript's WhiteSpace and LineTerminator, which are what \s is.
  const space = /\s/;
  let index = at - 1;
  let recent = comments.length - 1;

  for (;;) {
    while (index >= 0) {
      if (!space.test(source[index]!)) break;
      index -= 1;
    }
    // A comment is not a token. Step over the whole of it and ask again, which
    // the ranges collected so far already say how to do.
    while (recent >= 0 && (comments[recent] as CommentRange)[0] > index) recent -= 1;
    const range = comments[recent];
    if (range === undefined || range[1] <= index) break;
    index = range[0] - 1;
  }

  // Nothing before it at all: a file may open with a regular expression.
  if (index < 0) return true;
  const before = source[index] as string;
  if (word.test(before)) {
    let from = index;
    while (from > 0 && word.test(source[from - 1]!)) from -= 1;
    return REGEX_AFTER_WORD.has(source.slice(from, index + 1));
  }
  return REGEX_AFTER_PUNCT.has(before) && !(before === '}' && source[at + 1] === '>');
}

/**
 * Where the regular expression opened at `at` ends, or `at` itself when
 * nothing closes it before the end of the line - in which case the `/` divided
 * after all.
 *
 * A regular expression is one line long, and that is the backstop here: a `/`
 * this reads wrongly costs at most the rest of its line, never the rest of the
 * file, the same bound a Rust character literal got in 0.10.3.
 */
function endOfRegex(source: string, at: number, ends: LineEnds): number {
  let index = at + 1;
  let inClass = false;

  while (index < source.length) {
    const char = source[index] as string;
    if (endsLine(source, index, ends)) return at;
    if (char === '\\') {
      // A line end cannot be escaped here, as it can in a string.
      index += endsLine(source, index + 1, ends) ? 1 : 2;
      continue;
    }
    if (char === '[') inClass = true;
    else if (char === ']') inClass = false;
    // Inside a character class `/` is an ordinary character: /[/]/ is one
    // literal, and `replace(/[/\\]/g, …)` is how a path is split.
    else if (char === '/' && !inClass) return index + 1;
    index += 1;
  }
  return at;
}

/**
 * The characters below U+0100 that can begin anything a profile reads.
 *
 * Every comment token and every literal opener in this table starts with one
 * of a handful of characters, and a source file is mostly none of them. So the
 * scan asks this first, and a character that begins nothing costs one array
 * read instead of four searches that were always going to fail.
 *
 * It is also what keeps a rule cheap for the languages that do not have it.
 * Adding the regular-expression branch below to the scan made C 16% slower
 * before this existed - not the branch's work, which C never reaches, but its
 * presence: the same branch with its body deleted cost the same, and so did an
 * unrelated one bolted onto 0.10.3. A question asked per character is paid for
 * per character whether or not it is answered.
 *
 * The table is Latin-1-wide, so Lean's `«` (U+00AB) is marked, and
 * deliberately has no bounds check at either end.
 * A typed array ignores a write past its end and reads back `undefined`, which
 * is not `0`, so a delimiter in some other script marks nothing and every
 * character of that script takes the slow path - read correctly, and slowly.
 * Both halves of that are the language's own behaviour rather than a branch
 * that no file anyone has could reach.
 *
 * A profile that reads regular expressions needs `/` marked, and gets it from
 * the `//` that opens its line comments; one that has the JSX rule needs it
 * too, and gets it from `/*`. Both are the same character, and no language
 * has one without the other.
 */
function openingCharacters(syntax: CommentSyntax): Uint8Array {
  const starts = new Uint8Array(256);
  const mark = (token: string): void => {
    starts[token.charCodeAt(0)] = 1;
  };
  for (const token of syntax.line) mark(token);
  for (const [open] of syntax.block) mark(open);
  for (const rule of syntax.strings) mark(rule.open);
  return starts;
}

/** Where the block comment opened at `at` ends, or the end of the file. */
function endOfBlock(source: string, at: number, pair: readonly [string, string], nested: boolean): Span {
  const [open, close] = pair;
  let index = at + open.length;
  let depth = 1;
  while (index < source.length && depth > 0) {
    if (nested && source.startsWith(open, index)) {
      depth += 1;
      index += open.length;
      continue;
    }
    if (source.startsWith(close, index)) {
      depth -= 1;
      index += close.length;
      continue;
    }
    index += 1;
  }
  return { end: index, closed: depth === 0 };
}

/** Everything one pass over a source file knows about its comments and literals. */
export interface LexResult {
  /** Half-open ranges of comment text, in ascending order. */
  comments: CommentRange[];
  /**
   * Half-open ranges of literals, delimiters included: strings, and the
   * regular expressions of a profile that has them. Both are code, and both
   * are places a comment marker means nothing.
   */
  strings: CommentRange[];
  /**
   * True when a literal or block comment was never closed: it ran off the end
   * of the file, or - for a literal that cannot hold a line break - off the end
   * of its line.
   *
   * The ranges are still returned - reading an unterminated literal to its end
   * is what a compiler does - but everything after the opening delimiter was
   * swallowed by it, so anything derived from this scan is missing whatever
   * lived in there. Callers that draw conclusions from absence must say so.
   */
  unterminated: boolean;
}

/**
 * Finds every comment and string literal in the source, with the line ends of
 * one reading.
 *
 * One pass, because the two questions are the same question: a comment marker
 * inside a literal is not a comment, and a quote inside a comment does not open
 * one. Two passes would need to answer each other's question to be right.
 *
 * The scan is written so that it cannot stand still: whatever the branches
 * below decide, the loop advances by at least one character. That guarantee is
 * the difference between a wrong answer and a hang, and this loop appends as it
 * goes - standing still here would not spin, it would eat memory until the
 * process died, on somebody's file, in somebody's CI.
 */
function lexAs(source: string, syntax: CommentSyntax, ends: LineEnds): LexResult {
  const comments: CommentRange[] = [];
  const strings: CommentRange[] = [];
  // Read once, at the top: the loop below reaches for each of these wherever
  // a character opens something, and the profile itself is never touched
  // inside it. 0.10.3 paid a tenth of the scan for a question asked per
  // character and concluded that the profiles must all be one object shape;
  // they still are, for the rules read at an opener. Nothing mutates a
  // profile, so these cannot go stale mid-scan.
  const { line, block, strings: literals, nested, wordComments, attributes, regexLiterals, jsxText } = syntax;
  const starts = openingCharacters(syntax);
  let unterminated = false;
  let index = 0;

  // `<=` for `<` is an equivalent mutant here too: past the last character
  // nothing opens, since no token starts where the source has ended, and the
  // turn only advances.
  while (index < source.length) {
    const start = index;
    // A character that opens nothing in this language is code, and there is
    // nothing further to ask about it. Written this way round because a
    // character outside the table's reach reads back `undefined`, which is not
    // `0`: an unknown character is asked the long questions, not skipped.
    //
    // The table decides how long the scan takes and never what it finds: a
    // character it leaves out opens nothing, so the questions below would each
    // be answered no. A mutant that asks every character, `true` for this
    // test, is equivalent.
    if (starts[source.charCodeAt(start)] !== 0) {
      const startsWith = (token: string): boolean => source.startsWith(token, start);

      // First match wins, in this order: a literal hides comment markers inside
      // it, a line comment hides a block opener on the same line, and a `/` is
      // asked whether it opens a regular expression only once it has failed to
      // open either comment. Each lookup sits in the branch that needs it, so
      // none of them runs speculatively - which is why a quote is asked whether
      // it is code only once a literal would open there. Asked on every
      // character, that question cost a tenth of the scan.
      const opener = openerAt(source, start, literals);
      if (opener) {
        const code = codeAfterQuote(source, start, syntax, ends);
        if (code > start) {
          index = code;
        } else {
          const span = endOfString(source, opener);
          index = span.end;
          strings.push([start, index]);
          if (!span.closed) unterminated = true;
        }
      } else {
        const lineToken = line.find((token) => startsWith(token));
        // PHP's `#[` is an attribute (ADR-0006, amended for PHP).
        // Stryker disable next-line ConditionalExpression: PHP's other line token is `//`, whose second character is `/`, never `[`; the test of the token says which is meant.
        if (lineToken !== undefined && (!wordComments || startsWord(source, start, ends)) && !(attributes && lineToken === '#' && source[start + 1] === '[')) {
          // A line comment is closed by the end of the file as legitimately as
          // by a newline, so running off the end is not a lost scan.
          index = endOfLine(source, start, ends);
          comments.push([start, index]);
        } else {
          const blockPair = block.find(([open]) => startsWith(open));
          // In JSX a `>` ends a tag, and what follows is text that may say
          // anything: `<div>/*</div>` opens no comment, and reading one there
          // hid every line up to the next `*/` in the file.
          if (blockPair && !(jsxText && source[start - 1] === '>')) {
            const span = endOfBlock(source, start, blockPair, nested);
            index = span.end;
            comments.push([start, index]);
            if (!span.closed) unterminated = true;
          } else if (regexLiterals && source[start] === '/' && source[start + 1] !== '*' && opensRegex(source, start, comments)) {
            // No regular expression begins with `*`, so the only `/*` that
            // reaches here is the JSX text above, and it stays code.
            //
            // The test for `/` looks redundant, because in this profile every
            // other opening character opens a literal. It is not: a rule whose
            // opener may open nothing - Rust's `r`, which needs a quote after
            // its hashes - reaches here too, and without this the scan would
            // read from that `r` to the next slash on the line.
            const end = endOfRegex(source, start, ends);
            if (end > start) {
              index = end;
              strings.push([start, index]);
            }
          }
        }
      }
    }

    // The single advance point, and the only place termination depends on.
    // It always moves, so a turn that does not is a fault of the scanner's:
    // it fails here, where a loop without an end would hang the run.
    if (index <= start) index = start + 1;
    // mutation-equivalent next-line ConditionalExpression `index <= start` -> `false`: the advance above always moves, so the check never holds
    // mutation-equivalent next-line EqualityOperator `index <= start` -> `index < start`: the advance above always moves, so the two are never equal
    // mutation-equivalent next-line StringLiteral `` `internal: the comment scanner made no progress at ${start}` `` -> ```` `` ````: the advance above always moves, so the error is never thrown
    if (index <= start) throw new Error(`internal: the comment scanner made no progress at ${start}`);
  }

  return { comments, strings, unterminated };
}

/** What two lists of ranges both cover, each list in ascending order. */
function inBoth(left: readonly CommentRange[], right: readonly CommentRange[]): CommentRange[] {
  const both: CommentRange[] = [];
  let l = 0;
  let r = 0;
  while (l < left.length && r < right.length) {
    const [leftStart, leftEnd] = left[l]!;
    const [rightStart, rightEnd] = right[r]!;
    const start = Math.max(leftStart, rightStart);
    const end = Math.min(leftEnd, rightEnd);
    if (start < end) both.push([start, end]);
    // mutation-equivalent next-line EqualityOperator `leftEnd < rightEnd` -> `leftEnd <= rightEnd`: of two ranges that end together either may be passed first, since the other covers nothing of the next one
    if (leftEnd < rightEnd) l += 1;
    else r += 1;
  }
  return both;
}

/**
 * Finds every comment and string literal in the source, as every reading of
 * its language finds them.
 *
 * Where two compilers end a line at different characters, each may read as
 * code what the other reads as a comment: after `// a\r/* b`, MSVC runs the
 * next line and clang does not. So a comment is what all of them read as one,
 * and so is a literal: when in doubt, it is code, asked of the whole file. A
 * reading that leaves something open to the end of the file is kept like any
 * other. It can only make more of the file code, and it says that the scan was
 * lost, which is true of a file one of its compilers would refuse.
 *
 * A file without a character the readings differ on, which is nearly every
 * file there is, is read once.
 */
export function lexRanges(source: string, syntax: CommentSyntax): LexResult {
  const { all: [first, ...others], differ } = syntax.readings;
  let result = lexAs(source, syntax, first);
  if (!differ(source)) return result;
  for (const ends of others) {
    const { comments, strings, unterminated } = lexAs(source, syntax, ends);
    result = { comments: inBoth(result.comments, comments), strings: inBoth(result.strings, strings), unterminated: result.unterminated || unterminated };
  }
  return result;
}

/** The comment ranges alone, for callers that only need to mask them. */
export function commentRanges(source: string, syntax: CommentSyntax): CommentRange[] {
  return lexRanges(source, syntax).comments;
}

/**
 * Decides whether a byte offset falls inside a comment.
 *
 * `classified` is false when the language is unknown, in which case nothing is
 * treated as a comment. Callers report that rather than implying the file was
 * understood.
 */
export interface CommentMask {
  readonly classified: boolean;
  readonly syntax: string | null;
  isComment(offset: number): boolean;
}

const UNCLASSIFIED: CommentMask = {
  classified: false,
  syntax: null,
  isComment: () => false,
};

export function createCommentMask(source: string, filePath: string, table: CommentTable = BUILT_IN_ONLY): CommentMask {
  const syntax = syntaxOf(filePath, source, table);
  if (!syntax) return UNCLASSIFIED;

  const ranges = commentRanges(source, syntax);
  return {
    classified: true,
    syntax: syntax.name,
    isComment(offset: number): boolean {
      let low = 0;
      let high = ranges.length - 1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        const [start, end] = ranges[mid] as CommentRange;
        if (offset < start) high = mid - 1;
        else if (offset >= end) low = mid + 1;
        else return true;
      }
      return false;
    },
  };
}
