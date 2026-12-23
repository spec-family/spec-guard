/**
 * Times the comment lexer per profile, a fresh process for each measurement.
 *
 * ADR-0006's second measurement of a change to `lexRanges`: the same corpus
 * read as each profile, one process per lexer and profile, interleaved old
 * and new, the median of several runs. A process per run because V8 shapes
 * a function by what it has seen, and a lexer that read one profile first
 * reads the next one slower; in one process a 15% change is noise. Run in
 * Actions by `measure-lexer.yml`, never on a laptop.
 *
 *   node scripts/bench-lexer.mjs [--old <dist> | --cr] --new <dist> --corpus <dir> --ext .js
 *     --profiles javascript,c-like --runs 7
 *
 * A profile the old build does not have is timed for the new one alone. The
 * name `imports` times the import tokenizer of `dist/imports.js`, which walks
 * the same text by the same line ends.
 *
 * With `--cr`, the new build is timed against itself: the corpus with each
 * line end made a lone CR against the corpus as it is, which is what a file
 * costs that a profile reads once for each of its readings (ADR-0006, amended
 * 2026-12-23). No release is a baseline there: 0.38.0 and before took such a
 * file for a single comment.
 */

import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : args[at + 1];
};

/** Every file under a directory with one of the extensions, in a fixed order. */
async function* walk(directory, extensions) {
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
      if (entry.name !== '.git') yield* walk(full, extensions);
    } else if (entry.isFile() && extensions.has(path.extname(entry.name))) {
      yield full;
    }
  }
}

async function corpus(directory, extensions, cr) {
  const texts = [];
  for await (const file of walk(directory, extensions)) {
    const text = await fs.readFile(file, 'utf8').catch(() => null);
    if (text !== null && text.length <= 2_000_000) texts.push(cr ? text.replace(/\r?\n/g, '\r') : text);
  }
  return texts;
}

// One measurement, in the process the driver started for it.
if (args.includes('--child')) {
  const load = (file) => import(pathToFileURL(path.resolve(option('--dist'), file)).href);
  let read;
  if (option('--profile') === 'imports') {
    read = (await load('imports.js')).tokenize;
  } else {
    const { lexRanges, syntaxNamed } = await load('comments.js');
    const syntax = syntaxNamed(option('--profile'));
    if (syntax === null) {
      console.log('null');
      process.exit(0);
    }
    read = (text) => lexRanges(text, syntax);
  }
  const texts = await corpus(option('--corpus'), new Set(option('--ext').split(',')), args.includes('--cr'));
  // Once to warm, as every run is, then the one that counts.
  for (const text of texts) read(text);
  const started = performance.now();
  for (const text of texts) read(text);
  console.log(String(performance.now() - started));
  process.exit(0);
}

const cr = args.includes('--cr');
const newDist = option('--new');
const oldDist = cr ? newDist : option('--old');
const directory = option('--corpus');
const ext = option('--ext');
const profiles = (option('--profiles') ?? '').split(',').filter(Boolean);
const runs = Number(option('--runs', '7'));
if (!newDist || !directory || !ext || profiles.length === 0 || !(runs > 0) || (cr && option('--old'))) {
  console.error('usage: bench-lexer.mjs [--old <dist> | --cr] --new <dist> --corpus <dir> --ext .js --profiles a,b [--runs 7]');
  process.exit(2);
}

const texts = await corpus(directory, new Set(ext.split(',')));
const bytes = texts.reduce((sum, text) => sum + text.length, 0);
console.log(`bench: ${texts.length} files, ${(bytes / 1e6).toFixed(1)} MB of ${ext}, ${runs} runs per lexer and profile${cr ? '; old is the corpus as it is, new the same with each line end a CR' : ''}`);

const self = fileURLToPath(import.meta.url);
function measure(dist, profile, ...flags) {
  const child = spawnSync(process.execPath, [self, '--child', '--dist', dist, '--profile', profile, '--corpus', directory, '--ext', ext, ...flags], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
  if (child.status !== 0) throw new Error(child.stderr);
  const out = child.stdout.trim();
  return out === 'null' ? null : Number(out);
}
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

for (const profile of profiles) {
  const times = { old: [], new: [] };
  for (let run = 0; run < runs; run++) {
    // Interleaved, so a runner that slows down slows both alike.
    if (oldDist) {
      const old = measure(oldDist, profile);
      if (old !== null) times.old.push(old);
    }
    const now = measure(newDist, profile, ...(cr ? ['--cr'] : []));
    if (now === null) throw new Error(`the new build has no profile ${profile}`);
    times.new.push(now);
  }
  const now = median(times.new);
  if (times.old.length === 0) {
    console.log(`  ${profile}: new ${now.toFixed(0)} ms (${((bytes / 1e6) / (now / 1000)).toFixed(1)} MB/s); no old profile`);
    continue;
  }
  const old = median(times.old);
  const change = ((now - old) / old) * 100;
  console.log(`  ${profile}: old ${old.toFixed(0)} ms, new ${now.toFixed(0)} ms, ${change >= 0 ? '+' : ''}${change.toFixed(1)}% (runs old ${times.old.map((t) => t.toFixed(0)).join(' ')}; new ${times.new.map((t) => t.toFixed(0)).join(' ')})`);
}
