/**
 * Lean's imports, read from the header alone (ADR-0008, amended for Lean).
 */

import { describe, expect, it } from 'vitest';

import { analyzePolyglot, enclosingModules, languageFor, normalizeModule } from '../src/polyglot.js';

const specifiers = (source: string): string[] => analyzePolyglot(source, 'Formal/A.lean', 'lean').references.map((reference) => reference.specifier);

describe('a .lean file', () => {
  it('is read as Lean', () => {
    expect(languageFor('formal/ULFormal/Pi/Item.lean')).toBe('lean');
  });

  it('names a module as the general case does: dots to slashes, and the modules it sits under', () => {
    expect(normalizeModule('ULFormal.Pi.Item', 'formal/ULFormal.lean', 'lean')).toBe('ULFormal/Pi/Item');
    expect(enclosingModules('ULFormal.Pi.Item', 'lean')).toEqual(['ULFormal.Pi', 'ULFormal']);
  });
});

describe("Lean's header", () => {
  it('reads each import, with the line it stands on', () => {
    const { references, notes } = analyzePolyglot('import ULFormal.Finite\nimport ULFormal.Pi.Item\n\ntheorem t : True := trivial\n', 'A.lean', 'lean');
    expect(references.map(({ specifier, kind, line, column }) => [specifier, kind, line, column])).toEqual([
      ['ULFormal.Finite', 'import', 1, 1],
      ['ULFormal.Pi.Item', 'import', 2, 1],
    ]);
    expect(notes).toEqual([]);
  });

  it('reads module, prelude and the module system’s modifiers', () => {
    const source = ['module', 'prelude', 'public import A.B', 'private import C', 'meta import D', 'public meta import all E.F', 'import all G', ''].join('\n');
    expect(specifiers(source)).toEqual(['A.B', 'C', 'D', 'E.F', 'G']);
  });

  it('reads past comments, doc comments and blank lines', () => {
    const source = '/-! Module doc. import Fake -/\n-- import AlsoFake\n\n/- a /- nested -/ one -/ import Real\nimport Two -- trailing\n';
    expect(specifiers(source)).toEqual(['Real', 'Two']);
  });

  it('takes a guillemet segment without its guillemets', () => {
    expect(specifiers('import «My Lib».Core\nimport Foo.«bar-baz»\n')).toEqual(['My Lib.Core', 'Foo.bar-baz']);
  });

  it('stops at the first token that begins no import, private def included, and is no error there', () => {
    const { references, notes } = analyzePolyglot('import A\nprivate def x := 1\nimport B\n', 'A.lean', 'lean');
    expect(references.map((reference) => reference.specifier)).toEqual(['A']);
    expect(notes).toEqual([]);
    expect(specifiers('import A\nmeta def y := 1\nimport B\n')).toEqual(['A']);
    expect(specifiers('import A\nnamespace X\nimport B\n')).toEqual(['A']);
  });

  it('reads no import in the body: a string, a doc comment or a declaration that says the word', () => {
    expect(specifiers('def s := "import Mathlib"\nimport A\n')).toEqual([]);
    expect(specifiers('theorem t : True := by\n  -- import B\n  trivial\n')).toEqual([]);
  });

  it('notes an import with no module after it', () => {
    const { references, notes } = analyzePolyglot('import A\nimport\n', 'Formal/A.lean', 'lean');
    expect(references.map((reference) => reference.specifier)).toEqual(['A']);
    expect(notes).toEqual([
      { kind: 'unreadable', file: 'Formal/A.lean', line: 2, column: 1, detail: 'an import with no module name after it, so the header is not read past it' },
    ]);
  });

  it('reads an empty file, and one that is only a header word', () => {
    expect(specifiers('')).toEqual([]);
    expect(specifiers('module\n')).toEqual([]);
    expect(specifiers('prelude')).toEqual([]);
  });

  it('reads a modifier the file ends on as the end of the header', () => {
    expect(specifiers('import A\npublic')).toEqual(['A']);
    expect(specifiers('import A\nprivate meta')).toEqual(['A']);
    expect(specifiers('meta')).toEqual([]);
  });

  it('reads module only first, and prelude only before the imports', () => {
    expect(specifiers('import A\nmodule\nimport B\n')).toEqual(['A']);
    expect(specifiers('prelude\nmodule\nimport B\n')).toEqual([]);
  });
});
