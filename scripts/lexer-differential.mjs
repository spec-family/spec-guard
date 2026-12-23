/**
 * Holds a change to the comment lexer to what the last release read.
 *
 * ADR-0006 asks two measurements of a change to `lexRanges`, both against the
 * previous release's compiled `dist/comments.js`; this is the first. It reads
 * every file under the roots that both builds give the same profile, through
 * each build's own profile of that name, and compares the comment ranges, the
 * literal ranges and whether a literal or block was left open. A profile the
 * old build does not have, or a file the two builds name differently, is
 * counted and not compared: that is the change, not a regression. Run in
 * Actions by `measure-lexer.yml`, never on a laptop.
 *
 *   node scripts/lexer-differential.mjs --old <dist> --new <dist> <dir>...
 *
 * With `--lean`, it reads the `.lean` files under the roots through the new
 * build alone and checks what Lean's own tokenizer guarantees of them
 * (ADR-0006, amended for Lean): no literal or comment left open, and how
 * many interpolated strings hold a quote inside their braces, which the lexer
 * pairs wrongly. A comment straight after a name is no fault: a Lean name
 * ends before `-` and `/`, so `List/-Π-/` is `List` and a comment.
 *
 *   node scripts/lexer-differential.mjs --lean --new <dist> <dir>...
 *
 * With `--cr`, it reads each file with every line end made a lone CR, which
 * moves no offset (ADR-0006, amended 2026-12-23). A reading whose lines a CR
 * ends must find there what the new build finds in the file as it is, and one
 * whose lines it does not end what the old build finds, which knew the LF
 * alone. The new build must give what all readings of the profile have in
 * common. A file that already holds a character its readings differ on is
 * counted and not compared.
 *
 *   node scripts/lexer-differential.mjs --cr --old <dist> --new <dist> <dir>...
 *
 * Exits 1 when a range changed or an invariant broke, so a run says it.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(name);
  if (at === -1) return undefined;
  const [value] = args.splice(at, 2).slice(1);
  return value;
};
const lean = args.includes('--lean');
if (lean) args.splice(args.indexOf('--lean'), 1);
const cr = args.includes('--cr');
if (cr) args.splice(args.indexOf('--cr'), 1);
const oldDist = option('--old');
const newDist = option('--new');
const roots = args;
if (!newDist || roots.length === 0 || (!lean && !oldDist)) {
  console.error('usage: lexer-differential.mjs [--cr] --old <dist> --new <dist> <dir>... | --lean --new <dist> <dir>...');
  process.exit(2);
}

const load = (dist) => import(pathToFileURL(path.resolve(dist, 'comments.js')).href);
const after = await load(newDist);
const before = lean ? null : await load(oldDist);

/** Every file under a directory, `.git` and nothing else left out: a corpus is what it holds. */
async function* walk(directory) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== '.git') yield* walk(full);
    } else if (entry.isFile()) {
      yield full;
    }
  }
}

const same = (a, b) => a.length === b.length && a.every((range, index) => range[0] === b[index][0] && range[1] === b[index][1]);

/** What every one of the results covers, a byte for each character of the source: 1 a comment, 2 a literal. */
function covered(source, results) {
  const cover = Buffer.alloc(source.length, 3);
  for (const { comments, strings } of results) {
    const own = Buffer.alloc(source.length);
    for (const [start, end] of comments) own.fill(1, start, end);
    for (const [start, end] of strings) own.fill(2, start, end);
    for (let at = 0; at < own.length; at++) cover[at] &= own[at];
  }
  return cover;
}

/** The first range that differs between two lists, as `[start, end]` or `none`. */
function firstDifference(a, b) {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const left = a[index];
    const right = b[index];
    if (!left || !right || left[0] !== right[0] || left[1] !== right[1]) return `${JSON.stringify(left ?? 'none')} -> ${JSON.stringify(right ?? 'none')}`;
  }
  return 'none';
}

/** Line and column of an offset, both from 1. */
function position(source, offset) {
  const lines = source.slice(0, offset).split('\n');
  return `${lines.length}:${lines.at(-1).length + 1}`;
}

if (cr) {
  const perProfile = new Map();
  const changed = [];
  let skipped = 0;
  for (const root of roots) {
    for await (const file of walk(root)) {
      const was = before.syntaxFor(file);
      const is = after.syntaxFor(file);
      if (was === null || is === null || was.name !== is.name) continue;
      const source = (await fs.readFile(file, 'utf8').catch(() => '')).replaceAll('\r\n', '\n');
      if (source.length > 20 * 1024 * 1024) continue;
      const { all, disputed } = is.readings;
      if (disputed?.test(source)) {
        skipped += 1;
        continue;
      }
      const ends = all.map(({ characters }) => characters.includes('\r'));
      const key = `${is.name}, a CR ends a line in ${ends.filter(Boolean).length} of ${ends.length} readings`;
      const tally = perProfile.get(key) ?? { files: 0, bytes: 0, changed: 0 };
      tally.files += 1;
      tally.bytes += source.length;
      perProfile.set(key, tally);
      const text = source.replaceAll('\n', '\r');
      const expected = ends.map((ended) => (ended ? after.lexRanges(source, is) : before.lexRanges(text, was)));
      const now = after.lexRanges(text, is);
      if (covered(text, [now]).equals(covered(text, expected)) && now.unterminated === expected.some(({ unterminated }) => unterminated)) continue;
      tally.changed += 1;
      changed.push(`${file} (${key})`);
    }
  }
  console.log(`differential, each line end a CR: ${changed.length} not as expected, ${skipped} not compared`);
  for (const [key, tally] of [...perProfile].sort()) console.log(`  ${key}: ${tally.files} files, ${(tally.bytes / 1e6).toFixed(1)} MB, ${tally.changed} not as expected`);
  for (const line of changed.slice(0, 200)) console.log(`  CHANGED ${line}`);
  process.exit(changed.length > 0 ? 1 : 0);
}

if (!lean) {
  const perProfile = new Map();
  const changed = [];
  const renamed = new Map();
  let files = 0;
  for (const root of roots) {
    for await (const file of walk(root)) {
      const was = before.syntaxFor(file);
      const is = after.syntaxFor(file);
      if (was === null && is === null) continue;
      if (was === null || is === null || was.name !== is.name) {
        const key = `${was?.name ?? 'unknown'} -> ${is?.name ?? 'unknown'}`;
        renamed.set(key, (renamed.get(key) ?? 0) + 1);
        continue;
      }
      const source = await fs.readFile(file, 'utf8').catch(() => null);
      if (source === null || source.length > 20 * 1024 * 1024) continue;
      files += 1;
      const tally = perProfile.get(is.name) ?? { files: 0, bytes: 0, changed: 0 };
      tally.files += 1;
      tally.bytes += source.length;
      perProfile.set(is.name, tally);
      const old = before.lexRanges(source, was);
      const now = after.lexRanges(source, is);
      if (same(old.comments, now.comments) && same(old.strings, now.strings) && old.unterminated === now.unterminated) continue;
      tally.changed += 1;
      changed.push(`${file} (${is.name}): comments ${firstDifference(old.comments, now.comments)}; literals ${firstDifference(old.strings, now.strings)}; open ${old.unterminated} -> ${now.unterminated}`);
    }
  }
  console.log(`differential: ${files} files compared, ${changed.length} changed`);
  for (const [name, tally] of [...perProfile].sort()) console.log(`  ${name}: ${tally.files} files, ${(tally.bytes / 1e6).toFixed(1)} MB, ${tally.changed} changed`);
  for (const [key, count] of [...renamed].sort()) console.log(`  not compared, profile ${key}: ${count} files`);
  for (const line of changed.slice(0, 200)) console.log(`  CHANGED ${line}`);
  process.exit(changed.length > 0 ? 1 : 0);
}

const syntax = after.syntaxNamed('lean');
if (syntax === null) {
  console.error('lean invariants: this build has no lean profile');
  process.exit(2);
}

// Lean's `isIdRest` (src/Init/Meta/Defs.lean): letters, digits, `_`, `'`,
// `!`, `?`, its letter-like blocks and subscripts. \p{L} and \p{N} hold the
// last two.
const broken = [];
let files = 0;
let bytes = 0;
let comments = 0;
let interpolated = 0;
let quotedInBraces = 0;
const quotedAt = [];

/**
 * Where the interpolated string opened at `open` (a quote after `!`) ends,
 * and whether a quote stands inside one of its braces: a nested string in the
 * term, which the lexer reads as the outer string's end.
 */
function readInterpolated(source, open) {
  let index = open + 1;
  let quoted = false;
  while (index < source.length) {
    const char = source[index];
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (char === '"') return { end: index + 1, quoted };
    if (char === '{') {
      let depth = 1;
      index += 1;
      while (index < source.length && depth > 0) {
        const inner = source[index];
        if (inner === '"') {
          quoted = true;
          index += 1;
          while (index < source.length && source[index] !== '"') index += source[index] === '\\' ? 2 : 1;
        } else if (inner === '{') depth += 1;
        else if (inner === '}') depth -= 1;
        index += 1;
      }
      continue;
    }
    index += 1;
  }
  return { end: source.length, quoted };
}

for (const root of roots) {
  for await (const file of walk(root)) {
    if (path.extname(file) !== '.lean') continue;
    const source = await fs.readFile(file, 'utf8').catch(() => null);
    if (source === null) continue;
    files += 1;
    bytes += source.length;
    const result = after.lexRanges(source, syntax);
    comments += result.comments.length;
    if (result.unterminated) broken.push(`${file}: a literal or comment is left open`);
    const inComment = (offset) => result.comments.some(([start, end]) => offset >= start && offset < end);
    for (const [start] of result.strings) {
      if (source[start] !== '"' || source[start - 1] !== '!' || inComment(start)) continue;
      interpolated += 1;
      if (readInterpolated(source, start).quoted) {
        quotedInBraces += 1;
        if (quotedAt.length < 20) quotedAt.push(`${file}:${position(source, start)}`);
      }
    }
  }
}

console.log(`lean invariants: ${files} files, ${(bytes / 1e6).toFixed(1)} MB, ${comments} comments, ${broken.length} broken`);
console.log(`  interpolated strings: ${interpolated}, with a quote inside their braces: ${quotedInBraces}`);
for (const at of quotedAt) console.log(`  QUOTED ${at}`);
for (const line of broken.slice(0, 200)) console.log(`  BROKEN ${line}`);
process.exit(broken.length > 0 ? 1 : 0);
