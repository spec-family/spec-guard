/**
 * Lean 4's comments, strings and names.
 *
 * Until round 30 a `.lean` file had no comment syntax, so a match anywhere in
 * it counted as code: a `theorem` named only in a doc comment, a `--` line or
 * a nested block passed `@assert-count`, with one line saying the syntax was
 * unknown. Each rule below is the one Lean's own tokenizer follows
 * (ADR-0006, amended for Lean), and the cases are the ones that would read
 * code as a comment, or a comment as code, if a rule were left out.
 */

import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { createCommentMask, lexRanges, syntaxFor, syntaxNamed } from '../src/comments.js';
import { runSpecGuard } from '../src/runner.js';
import { memoryIo } from './helpers.js';

/** Whether each NEEDLE in a `.lean` source sits inside a comment. */
function classify(source: string): boolean[] {
  const mask = createCommentMask(source, 'Proof.lean');
  const flags: boolean[] = [];
  for (let at = source.indexOf('NEEDLE'); at !== -1; at = source.indexOf('NEEDLE', at + 1)) flags.push(mask.isComment(at));
  return flags;
}

const lean = syntaxNamed('lean')!;
const text = (source: string, ranges: ReadonlyArray<readonly [number, number]>): string[] => ranges.map(([start, end]) => source.slice(start, end));

describe('a .lean file', () => {
  it('is read by the lean profile', () => {
    expect(syntaxFor('Formal/Pi/Item.lean')?.name).toBe('lean');
    expect(createCommentMask('', 'A.lean').classified).toBe(true);
  });
});

describe('Lean comments', () => {
  it.each([
    ['a line comment', '-- NEEDLE\ntheorem NEEDLE : True := trivial\n', [true, false]],
    ['a doc comment', '/-- NEEDLE -/\ntheorem NEEDLE : True := trivial\n', [true, false]],
    ['a module doc', '/-! NEEDLE\n  more -/\nNEEDLE\n', [true, false]],
    // Red-team 1: nested. Read without nesting, the first `-/` closes the
    // comment and the outer one's tail, NEEDLE among it, is code.
    ['a nested block', '/- a /- b -/ NEEDLE -/ NEEDLE', [true, false]],
    ['a doc comment inside a block', '/- /-- x -/ NEEDLE -/ NEEDLE', [true, false]],
    ['a block opened and closed at once', '/--/ NEEDLE', [false]],
  ])('reads %s', (_, source, expected) => {
    expect(classify(source)).toEqual(expected);
  });

  it('closes the outer block at its own -/, as Lean counts the levels', () => {
    const source = '/- a /- b -/ c -/ code';
    expect(text(source, lexRanges(source, lean).comments)).toEqual(['/- a /- b -/ c -/']);
  });
});

describe('Lean literals, which hold no comment', () => {
  it.each([
    ['/- in a string', 'def s := "/- NEEDLE" NEEDLE', [false, false]],
    ['-- in a string', 'def s := "-- NEEDLE" -- NEEDLE', [false, true]],
    ['an escaped quote in a string', 'def s := "a \\" -- NEEDLE" NEEDLE', [false, false]],
    ['a raw string, which escapes nothing', 'def s := r"\\" -- NEEDLE', [true]],
    ['a raw string with hashes', 'def s := r#"-- " -/ NEEDLE"# -- NEEDLE', [false, true]],
    // Red-team 3: guillemets. «…» is a name that may hold anything, a comment
    // marker too, and it is code.
    ['-- in guillemets', 'def «a -- NEEDLE» := 1 -- NEEDLE', [false, true]],
    ['/- in guillemets, over two lines', 'def «a /- b\nNEEDLE» := NEEDLE', [false, false]],
    ['a character literal of a quote', "def c := '\"' -- NEEDLE", [true]],
    ['a character literal of an escaped quote', "def c := '\\'' -- NEEDLE", [true]],
  ])('reads %s', (_, source, expected) => {
    expect(classify(source)).toEqual(expected);
  });

  it('reads a character literal, then a comment', () => {
    const source = "#eval 'a' -- it's NEEDLE\n#eval '\\n' NEEDLE\n#eval '\\x41' NEEDLE";
    expect(classify(source)).toEqual([true, false, false]);
    expect(text(source, lexRanges(source, lean).strings)).toEqual(["'a'", "'\\n'", "'\\x41'"]);
  });
});

describe('a prime, which is part of a name', () => {
  // Red-team 4: read as C reads a quote, `foo'` opens a character literal
  // that runs to the next quote on its line, `it's` here, and the `--`
  // between them is no comment.
  it("opens no literal after an identifier character, so the comment after it is one", () => {
    const source = "theorem foo' (h' : x) : x' = x'' := by -- it's NEEDLE\nNEEDLE";
    const { comments, strings, unterminated } = lexRanges(source, lean);
    expect(strings).toEqual([]);
    expect(unterminated).toBe(false);
    expect(text(source, comments)).toEqual(["-- it's NEEDLE"]);
  });

  it.each([
    ['a dotted name', "Nat.rec' -- NEEDLE"],
    ['a subscript', "h₁' -- NEEDLE"],
    ['a Greek letter', "α' -- NEEDLE"],
    ['a name ending in ! or ?', "get!' x?' -- NEEDLE"],
    ['a script capital outside the BMP', "𝒜' -- NEEDLE"],
    ['a name literal', "`foo' -- NEEDLE"],
    ['an underscore', "a_' -- NEEDLE"],
    ['a name at the start of the file', "x' -- NEEDLE"],
  ])('belongs to %s', (_, source) => {
    expect(lexRanges(source, lean).strings).toEqual([]);
    expect(classify(source)).toEqual([true]);
  });

  it('keeps a quote after a name the name\'s where a whole character would follow, so the string after it opens', () => {
    // `x'"' …` is the name `x'` and a string; read as a character, `'"'`
    // would leave the `--` after it a comment.
    for (const source of ["x'\"' -- NEEDLE\"", "f x'\"' -- NEEDLE\""]) {
      expect(text(source, lexRanges(source, lean).strings), source).toEqual(["\"' -- NEEDLE\""]);
      expect(classify(source), source).toEqual([false]);
    }
  });

  it('opens a literal where a word could start', () => {
    for (const source of ["(' ' -- NEEDLE)", "[',', '-'] -- NEEDLE", "f 'x' -- NEEDLE"]) {
      expect(lexRanges(source, lean).strings.length, source).toBeGreaterThan(0);
      expect(classify(source), source).toEqual([true]);
    }
  });

  it('makes the r of a name before a quote a letter, so the string after it escapes', () => {
    // `bar"x"` is the name `bar` and a string: Lean opens a raw string only
    // at a token's start, and a raw string escapes nothing.
    const source = 'def s := bar"a \\" -- NEEDLE" NEEDLE';
    expect(text(source, lexRanges(source, lean).strings)).toEqual(['"a \\" -- NEEDLE"']);
    expect(classify(source)).toEqual([false, false]);
  });

  it('leaves a string after a name ending in !, as s! opens one', () => {
    const source = 's!"-- NEEDLE {x}" -- NEEDLE';
    expect(classify(source)).toEqual([false, true]);
  });

  // Measured over lean4's src/: 97 files left a literal open at `xs[i]'h`,
  // getElem with its proof, and `α ×' β`, PSigma. Each `'` is the end of a
  // token Lean reads by its longest-token rule, and a character in Lean is
  // only ever whole.
  it.each([
    ['getElem with a proof', "let v := a[i]'(Nat.lt_of h) -- NEEDLE"],
    ['getElem with a named proof', "xs[i]'h -- it's NEEDLE"],
    ['PSigma', "(x : α ×' Array γ) -- NEEDLE"],
    ['a notation of a library', "∑' n, f n -- NEEDLE"],
    ['a quote at the end of the source', "xs[i]'"],
  ])('opens no literal at the quote of a token, %s', (_, source) => {
    const { strings, unterminated } = lexRanges(source, lean);
    expect(strings).toEqual([]);
    expect(unterminated).toBe(false);
    expect(classify(source)).toEqual(source.includes('NEEDLE') ? [true] : []);
  });

  it.each([
    ["'a'"],
    ["'λ'"],
    ["'𝒜'"],
    ["'\\n'"],
    ["'\\''"],
    ["'\\\\'"],
    ["'\\x41'"],
    ["'\\u03bb'"],
  ])('reads %s as a whole character', (literal) => {
    const source = `f ${literal} -- NEEDLE`;
    expect(text(source, lexRanges(source, lean).strings)).toEqual([literal]);
    expect(classify(source)).toEqual([true]);
  });

  it.each([
    ["'ab' -- NEEDLE", 'two characters'],
    ["'\\x4' -- NEEDLE", 'a short hexadecimal escape'],
    ["'\\u03b' -- NEEDLE", 'a short unicode escape'],
    ["'\n' -- NEEDLE", 'a line break'],
    ["'' -- NEEDLE", 'nothing'],
  ])('opens no literal at %j, which is %s', (source) => {
    expect(lexRanges(source, lean).strings).toEqual([]);
    expect(classify(source)).toEqual([true]);
  });

  it('ends a guillemet name at its first », a backslash before it no escape', () => {
    const source = '«a\\» -- NEEDLE»';
    expect(text(source, lexRanges(source, lean).strings)).toEqual(['«a\\»']);
    expect(classify(source)).toEqual([true]);
  });

  it('is no rule of any other profile', () => {
    // In C, `x'a'` is a character after a name: the quote opens a literal.
    const c = syntaxNamed('c-like')!;
    expect(lexRanges("x'a' // NEEDLE", c).strings).toEqual([[1, 4]]);
  });
});

describe('a theorem named only in a Lean comment', () => {
  const ROOT = path.resolve('/virtual/lean');
  const DIRECTIVE = '<!-- @assert-count target="Formal" symbol="theorem soundness" min="1" -->';
  const COMMENTED = [
    '/-- theorem soundness : True := trivial -/',
    '-- theorem soundness : True := trivial',
    '/- outer /- theorem soundness -/ still the outer comment -/',
    'theorem other : True := trivial',
    '',
  ].join('\n');

  async function check(source: string) {
    const report = await runSpecGuard({
      patterns: ['docs/spec.md'],
      root: ROOT,
      io: memoryIo(ROOT, { 'docs/spec.md': `# Spec\n\n${DIRECTIVE}\n`, 'Formal/Meta.lean': source }),
      engine: 'javascript',
    });
    return report.results[0]!;
  }

  // The reproduction: 0.35.0 counted the three comments as code, and passed.
  it('fails @assert-count, the comments counted as comments', async () => {
    const result = await check(COMMENTED);
    expect(result.ok).toBe(false);
    expect(result.actual).toBe(0);
    expect(result.commentMatches).toBe(3);
    expect(result.unclassifiedFiles).toBe(0);
  });

  it('passes once the theorem is declared', async () => {
    const result = await check(`${COMMENTED}theorem soundness : True := trivial\n`);
    expect(result.ok).toBe(true);
    expect(result.actual).toBe(1);
  });
});
