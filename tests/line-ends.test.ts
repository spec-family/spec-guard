/** Which characters end a line, per language and per compiler, and with it a line comment. ADR-0006, amended for line ends. */
import { describe, expect, it } from 'vitest';

import { commentTable, type CommentSyntax, createCommentMask, lexRanges, type LexResult, type LineEnds, readBy, REGISTERED, shebangSyntax, syntaxFor, syntaxNamed } from '../src/comments.js';
import { buildJsRegExp, scanContent } from '../src/engine.js';
import { analyzeSource, tokenize } from '../src/imports.js';
import { analyzePolyglot } from '../src/polyglot.js';
import { searchOptions } from './helpers.js';

const BACKSLASH = String.fromCharCode(92);
const ENDS = {
  LF: '\n',
  CR: '\r',
  VT: '\v',
  FF: '\f',
  NEL: String.fromCharCode(0x85),
  LS: String.fromCharCode(0x2028),
  PS: String.fromCharCode(0x2029),
} as const;
const NOT_ENDS = [' ', '\t', '\b', String.fromCharCode(0xa0), String.fromCharCode(0x1c), String.fromCharCode(0x2027), String.fromCharCode(0x202a)];

const lex = (name: string, source: string): LexResult => lexRanges(source, syntaxFor(name)!);
/** The part of a source no comment covers. */
const code = (name: string, source: string): string => {
  let out = '';
  let at = 0;
  for (const [start, end] of lex(name, source).comments) {
    out += source.slice(at, start);
    at = end;
  }
  return out + source.slice(at);
};

const LF = 'LF';
const CR = 'LF CR';
const ECMASCRIPT = 'LF CR LS PS';
const WITH_NEL = 'LF CR NEL LS PS';
const UNICODE = 'LF CR VT FF NEL LS PS';

/**
 * Every name the table answers to, with a reading for each way the compilers
 * of its language end a line. ADR-0006 names the source of each row.
 */
const READINGS: ReadonlyArray<readonly [readings: readonly string[], names: string]> = [
  [[ECMASCRIPT], '.js .mjs .cjs .jsx .ts .mts .cts .tsx .json5 #!node #!nodejs #!deno #!bun #!tsx #!ts-node'],
  [[WITH_NEL], '.cs .csx'],
  [[UNICODE], '.wgsl .sol'],
  [[LF], '.rs .go .lean .proto .hs .elm'],
  [[LF], '.sh .bash .zsh .ksh .mk .dockerfile Dockerfile Containerfile Makefile makefile GNUmakefile #!sh #!bash #!zsh #!ksh #!dash #!ash'],
  [[LF], '.rb .rake .gemspec Gemfile Rakefile Podfile Vagrantfile Brewfile #!ruby .pl .pm #!perl .tf .cmake CMakeLists.txt'],
  [[CR], '.java .kt .kts .scala .swift .dart .groovy .gradle .py .pyi #!python #!pypy .graphql .gql .lua #!lua .php #!php'],
  // The compilers disagree about a lone CR.
  [[LF, CR], '.c .h .cc .cpp .cxx .hpp .m .mm .cu .cuh .ino .sql .bzl .bazel .star'],
  // No compiler was asked, or none takes the file: both readings, so that what either runs is code.
  [[LF, CR], '.glsl .vert .frag .hlsl .zig .toml .r #!rscript'],
  [[LF, CR, WITH_NEL], '.yaml .yml'],
  [[LF, CR, ECMASCRIPT], '.jsonc'],
];
const NO_LINE_COMMENT =
  '.html .htm .xml .svg .vue .svelte .md .markdown .csproj .fsproj .vbproj .props .targets .slnx .nuspec .resx .xaml .xhtml .xsd .xsl .xslt .plist .wsdl .json .txt .csv .tsv .lock .log .jsonl .ndjson .geojson';

// Asked in each test, so that a registry that is not there fails tests and not this file's load.
const registered = (): Map<string, CommentSyntax> =>
  new Map([...REGISTERED.extensions, ...REGISTERED.names, ...[...REGISTERED.interpreters].map(([name, syntax]) => [`#!${name}`, syntax] as const)]);
const nameOf = (character: string): string => Object.entries(ENDS).find(([, end]) => end === character)![0];
const inOrder = (names: Iterable<string>): string => Object.keys(ENDS).filter((name) => new Set(names).has(name)).join(' ');

describe('what ends a line comment', () => {
  it('is said for every name the table has, once', () => {
    const rows = [...READINGS.flatMap(([, names]) => names.split(' ')), ...NO_LINE_COMMENT.split(' ')];
    expect(rows.toSorted()).toEqual([...registered().keys()].toSorted());
  });

  // First, since the sources made at random below hold these quotes: a doubled
  // quote that closes at nothing keeps the scan where it is, and a test's time
  // limit cannot stop a loop that never yields.
  it('is looked for in literals that each open and close at a mark', () => {
    for (const [name, { strings }] of registered()) expect(strings.flatMap(({ open, close }) => [open, close]), name).not.toContain('');
  });

  it.each(READINGS)('is what each of %j reads, in %s', (readings, names) => {
    for (const name of names.split(' ')) {
      const syntax = registered().get(name)!;
      expect(syntax.readings.all.map(({ characters }) => inOrder([...characters].map(nameOf))), name).toEqual(readings);
      // And so the scan reads it: past each character that ends a line for one compiler, there is code.
      const ends = Object.entries(ENDS).filter(([, end]) => {
        const source = `${syntax.line[0]} note${end}code`;
        return lexRanges(source, syntax).comments[0]![1] < source.length;
      });
      expect(inOrder(ends.map(([end]) => end)), name).toBe(inOrder(readings.flatMap((reading) => reading.split(' '))));
    }
  });

  it('is not asked of a language without line comments', () => {
    for (const name of NO_LINE_COMMENT.split(' ')) expect(registered().get(name)!.line, name).toEqual([]);
  });

  it('is nothing else, in any profile', () => {
    for (const file of ['a.ts', 'a.cs', 'a.wgsl', 'a.py', 'a.yml', 'a.c', 'a.rs']) {
      const open = syntaxFor(file)!.line[0]!;
      for (const char of NOT_ENDS) expect(lex(file, `${open} note${char}code`).comments).toEqual([[0, `${open} note${char}code`.length]]);
    }
  });

  it('ends at the LF of a CRLF and holds the CR, as it always has, and at the first of two CRs', () => {
    for (const file of ['a.ts', 'a.go', 'a.c']) expect(lex(file, '// a\r\nb').comments).toEqual([[0, 5]]);
    for (const file of ['a.ts', 'a.c']) expect(lex(file, '// a\r\r\nb').comments).toEqual([[0, 4]]);
    expect(lex('a.go', '// a\r\r\nb').comments).toEqual([[0, 6]]);
    expect(lex('a.ts', '// a').comments).toEqual([[0, 4]]);
    expect(lex('a.ts', '//').comments).toEqual([[0, 2]]);
  });

  it('is asked of the script a #! line names, PHP among them', () => {
    expect(shebangSyntax('#!/usr/bin/env python3\n')).toBe(syntaxFor('a.py'));
    expect(shebangSyntax('#!/usr/bin/env php\n')).toBe(syntaxFor('a.php'));
  });

  it('is what either compiler reads under a profile a project names, whose language nobody has said', () => {
    for (const [profile, open] of [['hash', '#'], ['c-like', '//'], ['sql-like', '--']] as const) {
      expect(syntaxNamed(profile)!.readings.all).toHaveLength(2);
      const mask = createCommentMask(`${open} a\rLegacy = 1\n`, 'a.dsl', commentTable({ '.dsl': profile }));
      expect([mask.isComment(0), mask.isComment(open.length + 3)]).toEqual([true, false]);
    }
  });
});

describe('a file the compilers of its language read in two ways', () => {
  const { NEL, LS, PS } = ENDS;
  const SOURCES: ReadonlyArray<readonly [file: string, source: string]> = [
    // MSVC reads the comment past the CR, clang and GCC end it there.
    ['a.c', '// a\rLegacy();\n'],
    ['a.c', '// a\r/* b\nLegacy();\n/* x */\n'],
    ['a.cpp', '// one\r/*\n#include <Legacy>\n// */'],
    // SQLite and MySQL, and PostgreSQL.
    ['a.sql', '-- a\r/* b\nDROP TABLE Legacy;\n/* x */\n'],
    ['a.sql', "-- it\r's\nSELECT '--', Legacy;\n"],
    ['a.sql', "-- don\r't\nSELECT '/*';\nDELETE FROM Legacy; -- */"],
    // Bazel, and the Starlark of Go and of Rust.
    ['a.bzl', "# a\r'\nx = '#' + Legacy\n"],
    // YAML 1.1 and 1.2.
    ...[NEL, LS, PS].flatMap((end) => [`# note${end}"b # c": Legacy\n`, `a: 1${end}"b # c": Legacy\n`, `# note${end}b: Legacy\n`].map((source): [string, string] => ['a.yaml', source])),
    // Readers of JSONC that take JavaScript's line ends, and those that do not.
    ...[LS, PS].map((end): [string, string] => ['a.jsonc', `{ // x${end}"Legacy": 1\n}\n`]),
  ];
  it.each(SOURCES)('has the code of both: %s %j', (file, source) => {
    expect(code(file, source)).toContain('Legacy');
  });

  it('has a comment where both have one', () => {
    expect(code('a.c', '// a\r/* Legacy */\n// Legacy\n/* a\rLegacy */')).toBe('\r\n\n');
    expect(code('a.yaml', `a: 1 # Legacy${NEL}b: 2`)).toBe(`a: 1 ${NEL}b: 2`);
  });

  it('opens a # or a quote of YAML after a character only where every reading ends a line at it', () => {
    for (const end of [ENDS.CR, NEL, LS, PS]) {
      expect(code('a.yml', `a${end}# b`)).toBe(`a${end}# b`);
      expect(lex('a.yml', `a:${end}"b # c" d`)).toMatchObject({ comments: [], strings: [] });
    }
    expect(code('a.yml', 'a\n# b')).toBe('a\n');
    expect(lex('a.yml', 'a:\n"b # c" d')).toMatchObject({ comments: [], strings: [[3, 10]] });
    expect(code('a.sh', 'a\r# b')).toBe('a\r# b');
  });

  it('is lost where one of them is left open, and has no less code for it', () => {
    expect(lex('a.c', '// a\r/* b\nLegacy();\n')).toEqual({ comments: [[0, 4], [5, 9]], strings: [], unterminated: true });
    expect(lex('a.c', '// a\r/* b */\nLegacy();\n').unterminated).toBe(false);
    expect(lex('a.rs', '// a\r/* b\nLegacy();\n').unterminated).toBe(false);
  });

  it('is read again only where it holds a character they differ on, which no CRLF is', () => {
    const asked = new Error('read a second time');
    const trap: LineEnds = {
      characters: '\n\r',
      get pattern(): never { throw asked; },
      get table(): never { throw asked; },
    };
    const syntax = syntaxFor('a.c')!;
    const { all, differ } = syntax.readings;
    const watched: CommentSyntax = { ...syntax, readings: { all: [all[0], trap], differ } };
    expect(lexRanges(`// a\r\nb // ${NEL}${LS}\n`, watched).comments).toEqual([[0, 5], [8, 13]]);
    expect(() => lexRanges('// a\rb\n', watched)).toThrow(asked);
  });

  it('never hides the code of one of them, over random sources', () => {
    const SEED = 20261223;
    const COUNT = 4000;
    let state = SEED;
    // mulberry32
    const below = (n: number): number => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const covered = (ranges: LexResult['comments'], length: number): string => {
      const map = Array.from({ length }, () => '.');
      for (const [start, end] of ranges) map.fill('#', start, end);
      return map.join('');
    };
    const several = new Set([...registered().values()].filter(({ readings }) => readings.all.length > 1));
    expect(several.size).toBeGreaterThan(4);
    for (const syntax of several) {
      const { all, differ } = syntax.readings;
      const odd = [...new Set(all.flatMap(({ characters }) => [...characters]))];
      const parts = [...syntax.line.map((open) => `${open} `), ...syntax.block.flat(), ...syntax.strings.map(({ open }) => open), ...odd, '\r\n', 'X', ' ', ': '];
      for (let count = 0; count < COUNT; count += 1) {
        const source = Array.from({ length: 3 + below(8) }, () => parts[below(parts.length)]!).join('');
        const alone = all.map((ends) => lexRanges(source, { ...syntax, readings: readBy(ends) }));
        const inAll = (ranges: (result: LexResult) => LexResult['comments']): string => {
          const maps = alone.map((result) => covered(ranges(result), source.length));
          return Array.from(source, (_, at) => (maps.every((map) => map[at] === '#') ? '#' : '.')).join('');
        };
        const both = lexRanges(source, syntax);
        const where = `${syntax.name}, seed ${SEED}: ${JSON.stringify(source)}`;
        expect(covered(both.comments, source.length), where).toBe(inAll(({ comments }) => comments));
        expect(covered(both.strings, source.length), where).toBe(inAll(({ strings }) => strings));
        expect([...both.comments, ...both.strings].every(([start, end]) => start < end), where).toBe(true);
        expect(both.unterminated, where).toBe(alone.some(({ unterminated }) => unterminated));
        if (!differ(source)) for (const result of alone) expect(result, where).toEqual(alone[0]);
      }
    }
  });
});

describe('a line end inside a literal', () => {
  it('ends a quoted string of JavaScript at a CR, and not at U+2028, which it may hold', () => {
    expect(lex('a.ts', '"a\rb" // c').unterminated).toBe(true);
    expect(code('a.ts', `"a${ENDS.LS}// b" + c`)).toBe(`"a${ENDS.LS}// b" + c`);
    expect(lex('a.ts', `"a${ENDS.LS}b"`)).toMatchObject({ comments: [], unterminated: false });
  });

  it('reads a string on past a backslash and any line end, a CRLF being one', () => {
    for (const end of ['\n', '\r', '\r\n', ENDS.LS]) {
      const source = `const a = "b${BACKSLASH}${end} http://c"; Legacy()`;
      expect(code('a.ts', source)).toBe(source);
      expect(lex('a.ts', source).unterminated).toBe(false);
    }
  });

  it('ends a Rust character literal at an LF alone', () => {
    expect(lex('a.rs', "'\r' // a").comments).toEqual([[4, 8]]);
  });
});

describe('a regular expression of JavaScript', () => {
  it('may follow any white space the language has, and not a character it does not', () => {
    for (const space of [' ', '\t', '\n', '\r', '\v', '\f', String.fromCharCode(0xa0), String.fromCharCode(0xfeff), ENDS.LS, ENDS.PS]) {
      const source = `a =${space}/[//]/; Legacy()`;
      expect(code('a.ts', source)).toBe(source);
    }
    expect(code('a.ts', `a =${ENDS.NEL}/[//]/`)).toBe(`a =${ENDS.NEL}/[`);
  });

  it('holds no line end, escaped or in a class', () => {
    for (const end of ['\n', '\r', ENDS.LS, ENDS.PS]) {
      for (const body of ['a', `a${BACKSLASH}`, '[a']) {
        expect(code('a.ts', `x = /${body}${end}y // "note"`).trimEnd()).toBe(`x = /${body}${end}y`);
      }
    }
  });
});

describe('a file whose line ends are CRs', () => {
  const FILES = {
    'a.ts': `import a from './a';\n// it's "a\nconst r = /[/]"/;\nconst s = "b${BACKSLASH}\nc";\n/* d\n */ e(\`f\n//\`);\n`,
    'a.cs': 'using A; // b\n#region it\nvar c = "d"; // e\n',
    'a.py': `import a # b\nc = """d\n# e"""\nf = 'g' \\\n  # h\n`,
    'a.java': 'import a; // b\nchar c = \'"\'; /* d\n// */ "e";\n',
    'a.lua': '-- a\'\nlocal b = "c -- d" -- e\n',
    'a.php': "# it's\n$a = 'b\n# c'; // d\n",
  };
  it.each(Object.entries(FILES))('reads as the same file with LFs, offset for offset: %s', (file, source) => {
    expect(lex(file, source).comments.length).toBeGreaterThan(0);
    expect(lex(file, source.replaceAll('\n', '\r'))).toEqual(lex(file, source));
  });
});

describe('the import tokenizer', () => {
  const places = (source: string): Array<[string, number, number]> => tokenize(source).tokens.map((token) => [token.value, token.line, token.column]);

  it('reads the import after a comment, at each line end of the language', () => {
    for (const end of ['\n', '\r', '\r\n', ENDS.LS, ENDS.PS]) expect(analyzeSource(`// a${end}import 'b'`, 'a.ts').references.map((reference) => reference.specifier)).toEqual(['b']);
    expect(analyzeSource(`// a${ENDS.NEL}import 'b'`, 'a.ts').references).toEqual([]);
  });

  it('numbers a line as the family does: a lone CR ends one, U+2028 does not', () => {
    expect(places('a\rb\r\nc\nd')).toEqual([['a', 1, 1], ['b', 2, 1], ['c', 3, 1], ['d', 4, 1]]);
    expect(places(`a${ENDS.LS}b`)).toEqual([['a', 1, 1], ['b', 1, 3]]);
  });

  it('counts the line a string or a template is continued over, and leaves the line end out of its value', () => {
    for (const end of ['\n', '\r', '\r\n']) {
      expect(places(`'a${BACKSLASH}${end}b' c`)).toEqual([['ab', 1, 1], ['c', 2, 4]]);
      expect(places(`\`a${BACKSLASH}${end}b\` c`)).toEqual([['ab', 1, 1], ['c', 2, 4]]);
      expect(places(`/*${end}*/ c`)).toEqual([['c', 2, 4]]);
    }
    expect(places(`\`a\n\${b}\n\` c`)).toEqual([['', 1, 1], ['b', 2, 3], ['c', 3, 3]]);
  });

  it('reads a string on past U+2028, which it may hold, and not past a line end', () => {
    expect(tokenize(`'b${ENDS.LS}c'`)).toMatchObject({ desynced: false, tokens: [{ value: `b${ENDS.LS}c` }] });
  });

  it('loses its place in a string a CR ends, and in a regular expression a line end ends, escaped or not', () => {
    expect(tokenize(`a = 'b\rc'`).desynced).toBe(true);
    for (const end of ['\n', '\r', ENDS.LS]) expect(tokenize(`a = /b${BACKSLASH}${end}c/`).desynced).toBe(true);
  });
});

describe('what a finding shows', () => {
  const find = (content: string, symbol = 'Legacy'): Array<[number, number, string]> =>
    scanContent(content, 'a.txt', buildJsRegExp(symbol, searchOptions({ regex: true }))).locations.map(({ line, column, text }) => [line, column, text]);

  it('is its own line and no other, whatever ends the lines', () => {
    for (const end of ['\n', '\r', '\r\n']) expect(find(`one${end}a Legacy b${end}three${end}`)).toEqual([[2, 3, 'a Legacy b']]);
    expect(find('one\rLegacy')).toEqual([[2, 1, 'Legacy']]);
  });

  it('counts no line after a last CR, as after a last LF', () => {
    for (const end of ['\n', '\r', '\r\n']) {
      expect(find(`a${end}${end}`, '^$').map(([line]) => line)).toEqual([2]);
      expect(scanContent(`a${end}`, 'a.txt', buildJsRegExp('x*', searchOptions({ regex: true }))).count).toBe(1 + end.length);
    }
  });
});

describe('C#, whose lines NEL ends too', () => {
  const uses = (source: string): string[] => analyzePolyglot(source, 'a.cs', 'csharp').references.map((reference) => reference.specifier);
  it.each(['\n', '\r', ENDS.NEL, ENDS.LS, ENDS.PS])('reads a using after a directive and a directive after a comment: %j', (end) => {
    expect(uses(`#region a${end}using B;`)).toEqual(['B']);
    expect(uses(`// a${end}#region using C;${end}using B;`)).toEqual(['B']);
  });

  it("reads a using below an apostrophe in a directive's text, which opens no character past its line", () => {
    for (const end of ['\n', '\r', '\r\n', ENDS.NEL]) expect(uses(`#region it's${end}using B;${end}#endregion it's`)).toEqual(['B']);
    expect(uses("using B;\nclass C { char d = '\\''; char e = '\"'; }\n")).toEqual(['B']);
    expect(code('a.cs', "char d = '\\''; // Legacy")).toBe("char d = '\\''; ");
  });
});
