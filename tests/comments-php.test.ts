/**
 * PHP's comments and strings.
 *
 * Until round 30 a `.php` file was read as C: a `#` comment was code, and a
 * single-quoted string, which PHP runs over lines, ended at its line as a C
 * character literal does. ADR-0006, amended for PHP.
 */

import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { createCommentMask, lexRanges, syntaxFor, syntaxNamed } from '../src/comments.js';
import { runSpecGuard } from '../src/runner.js';
import { memoryIo } from './helpers.js';

/** Whether each NEEDLE in a source sits inside a comment. */
function classify(source: string, file = 'index.php'): boolean[] {
  const mask = createCommentMask(source, file);
  const flags: boolean[] = [];
  for (let at = source.indexOf('NEEDLE'); at !== -1; at = source.indexOf('NEEDLE', at + 1)) flags.push(mask.isComment(at));
  return flags;
}

describe('a .php file', () => {
  it('is read by the php profile', () => {
    expect(syntaxFor('src/Controller.php')?.name).toBe('php');
  });

  it.each([
    ['a # comment', '<?php\n$x = 1; # NEEDLE\nNEEDLE();\n', [true, false]],
    ['a // comment', '<?php\n$x = 1; // NEEDLE\n', [true]],
    ['a block comment', '<?php\n/* NEEDLE\n NEEDLE */ NEEDLE();\n', [true, true, false]],
    ['an attribute, which is code', '<?php\n#[NEEDLE]\nclass A {}\n', [false]],
    ['an attribute with a // in a string', "<?php\n#[Route('//NEEDLE')] NEEDLE\n", [false, false]],
    ['a comment after an attribute', '<?php\n#[A] # NEEDLE\n', [true]],
    ['a # in a string', '<?php\n$s = "# NEEDLE"; # NEEDLE\n', [false, true]],
    ['a single-quoted string over two lines', "<?php\n$s = 'a\n// NEEDLE'; NEEDLE();\n", [false, false]],
    ['a backtick command', '<?php\n$o = `ls # NEEDLE`; # NEEDLE\n', [false, true]],
    ['an escaped backtick in a command', '<?php\n$o = `echo \\` # NEEDLE`;\n', [false]],
  ])('reads %s', (_, source, expected) => {
    expect(classify(source)).toEqual(expected);
  });

  // A `#[` that opened a literal to the next `]` would close inside the
  // string, at `x]`; the quote after it would open a string that ran over
  // the next line, and the symbol there would be read as a string's text.
  it('reads an attribute whose string holds a ], and the line after it, as code', () => {
    const source = "<?php\n#[Route('/x]')]\nfunction NEEDLE() {} // NEEDLE\n";
    const { strings, unterminated } = lexRanges(source, syntaxNamed('php')!);
    expect(strings.map(([start, end]) => source.slice(start, end))).toEqual(["'/x]'"]);
    expect(unterminated).toBe(false);
    expect(classify(source)).toEqual([false, true]);
  });

  it('keeps # as code in C, where it is the preprocessor', () => {
    expect(classify('#include NEEDLE\n// NEEDLE\n', 'a.c')).toEqual([false, true]);
  });

  it('keeps #[ a comment in Python, where it is one', () => {
    expect(classify('#[NEEDLE]\n', 'a.py')).toEqual([true]);
  });
});

describe('a symbol named only in a PHP # comment', () => {
  const ROOT = path.resolve('/virtual/php');

  async function check(source: string) {
    const report = await runSpecGuard({
      patterns: ['docs/spec.md'],
      root: ROOT,
      io: memoryIo(ROOT, {
        'docs/spec.md': '# Spec\n\n<!-- @assert-absence target="src" symbol="LegacyGateway" -->\n',
        'src/Pay.php': source,
      }),
      engine: 'javascript',
    });
    return report.results[0]!;
  }

  it('no longer fails an absence rule', async () => {
    const result = await check("<?php\n# LegacyGateway was removed in 2.0\n#[Deprecated('x]')]\nfunction pay() {}\n");
    expect(result.ok).toBe(true);
    expect(result.commentMatches).toBe(1);
  });

  it('still fails it in code after an attribute', async () => {
    const result = await check("<?php\n#[Route('/x]')]\nnew LegacyGateway();\n");
    expect(result.ok).toBe(false);
    expect(result.actual).toBe(1);
  });
});
