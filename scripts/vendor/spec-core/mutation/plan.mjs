// The plan of a mutation run of the family's gate (docs/adr/0010-the-family-mutation-gate.md), in
// two steps around Stryker's dry run.
//
//   node plan.mjs scope --scope full|diff|list [--base REF] [--mutate PATTERNS] --out DIR
//   node plan.mjs deal --out DIR [--costs FILE] [--shards N]
//
// `scope` checks the tool's Stryker configuration and every Stryker or equivalence comment in the
// mutated files, lists every mutant with Stryker's own instrumenter, keeps those of the run's
// scope, and cuts them into pieces a --mutate range can hold. It writes scope.json, and
// dry-run.json, the pieces' ranges for the dry run, which is a `stryker run` over those ranges
// that the plan reporter stops once Stryker has made its plan (scripts/mutation/plugins.mjs).
// `deal` reads that plan, --costs, for each mutant's estimated time if it survived, sizes the
// number of shards from the total at CONCURRENCY mutants at once and SHARD_MINUTES a shard, deals
// the pieces to the shards by cost, and checks, by instrumenting each shard's share as the shard
// will, that every mutant of the scope lies in exactly one shard. It writes plan.json, one
// shard-K.json (the ignorer's share) and shard-K.mutate.json (the ranges) a shard, and summary.md,
// and prints the workflow's outputs.
//
// Scopes: full takes every mutant; diff, the mutants that span a line changed between the merge
// base of --base and HEAD, listed with the Stryker configuration of that merge base, so that a
// pull request cannot widen an exclusion to leave out what it changes; list, the mutants within
// --mutate's Stryker patterns (a file, or file:startLine[:startColumn]-endLine[:endColumn]).

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  CONCURRENCY,
  CONFIG_FILE,
  MAX_SHARDS,
  PIECE_LIMIT,
  SHARD_IGNORE_REASON,
  SHARD_MINUTES,
  hunkLines,
  configProblems,
  countProblems,
  dealPieces,
  directiveProblems,
  equivalentDirectives,
  inDiff,
  instrument,
  loadConfig,
  loadConfigAt,
  locKey,
  matchEquivalent,
  mutantKey,
  mutatedFiles,
  parsePatterns,
  pieces,
  share,
  shardIgnorer,
  shareRanges,
  within,
} from './lib.mjs';

/** What a mutant costs a shard beyond its tests' own time: a worker's turn between two mutants. */
const MUTANT_OVERHEAD_MS = 100;

const [command, ...rest] = process.argv.slice(2);
const { values: args } = parseArgs({
  args: rest,
  options: {
    scope: { type: 'string' },
    base: { type: 'string', default: '' },
    mutate: { type: 'string', default: '' },
    out: { type: 'string' },
    costs: { type: 'string', default: '' },
    shards: { type: 'string', default: '' },
  },
});

const fail = (message) => {
  console.error(`::error::${message}`);
  process.exit(1);
};
const root = process.cwd();
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (!args.out) fail('--out names no directory');
const out = args.out;
const strip = (m) => ({ file: m.file, sl: m.sl, sc: m.sc, el: m.el, ec: m.ec, mutator: m.mutator, replacement: m.replacement });

if (command === 'scope') await scope();
else if (command === 'deal') await deal();
else fail(`the command is neither scope nor deal: '${command}'`);

async function scope() {
  const kind = args.scope;
  if (!['full', 'diff', 'list'].includes(kind)) fail(`the scope is none of full, diff and list: '${kind}'`);

  // The configuration the shards run with, held to the rules before anything is listed.
  let head;
  try {
    head = await loadConfig(path.join(root, CONFIG_FILE));
  } catch (error) {
    fail(`${CONFIG_FILE} cannot be read: ${error.message}`);
  }
  const breaches = configProblems(head);
  if (breaches.length > 0) fail(`${CONFIG_FILE} breaks the mutation rules: ${breaches.join('; ')}`);

  let base = '';
  let baseSha = '';
  let mergeBase = '';
  let listing = head;
  if (kind === 'diff') {
    base = args.base.trim();
    if (base === '') {
      try {
        base = git('describe', '--tags', '--abbrev=0', '--match', 'v*', 'HEAD').trim();
      } catch {
        fail('no v* tag is reachable from HEAD; give --base');
      }
    }
    if (!/^[A-Za-z0-9._/-]+$/.test(base) || base.startsWith('-')) fail(`the base is no ref this plan reads: '${base}'`);
    try {
      baseSha = git('rev-parse', '--verify', `${base}^{commit}`).trim();
    } catch {
      fail(`the base names no commit: '${base}' (a shallow checkout lacks it; fetch the history and tags)`);
    }
    try {
      mergeBase = git('merge-base', baseSha, 'HEAD').trim();
    } catch {
      fail(`the base and HEAD have no merge base: '${base}'`);
    }
    try {
      listing = await loadConfigAt(root, mergeBase);
    } catch (error) {
      fail(`the merge base's Stryker configuration cannot be read: ${error.message}`);
    }
  }

  const files = await mutatedFiles(root, listing.mutate);
  // A listing of nothing would plan nothing and pass: a pattern Stryker reads otherwise than this
  // listing must fail here, not leave every mutant out of the plan and the report alike.
  if (files.length === 0) fail(`the Stryker configuration's mutate patterns take no file git tracks: ${JSON.stringify(listing.mutate)}`);
  const mutator = listing.mutator ?? {};
  // The comments are read as Stryker will read them, with the parser plugins of the configuration it
  // runs with, the head's, where the mutants are listed with the merge base's.
  const badDirectives = await directiveProblems(root, files, head.mutator ?? {});
  if (badDirectives.length > 0) {
    for (const p of badDirectives) console.error(p);
    fail(
      `${badDirectives.length} comment(s) read neither "// Stryker disable next-line <Mutator>: <reason>" nor "// mutation-equivalent next-line <Mutator> \`<original>\` -> \`<replacement>\`: <reason>" above a line of code`,
    );
  }

  const all = await instrument(root, mutator, new Map(files.map((f) => [f, true])));
  const active = all.filter((m) => m.status !== 'Ignored');
  const ignored = all.filter((m) => m.status === 'Ignored');
  // The report finds each mutant by its key, so two mutants of one key would read as one.
  const seen = new Set();
  for (const m of all) {
    if (seen.has(mutantKey(m))) fail(`two mutants have one key, which the report could not tell apart: ${mutantKey(m)}`);
    seen.add(mutantKey(m));
  }

  // A precise equivalence comment that names no mutant is stale, whatever the scope.
  const { directives } = equivalentDirectives(root, files);
  const { named, unmatched } = matchEquivalent(root, all, directives);
  if (unmatched.length > 0) {
    for (const d of unmatched) console.error(`${d.file}:${d.line}: names no mutant: ${d.mutator} \`${d.original}\` -> \`${d.replacement}\` on line ${d.target}`);
    fail(`${unmatched.length} precise equivalence comment(s) name no mutant that no Stryker comment ignores`);
  }

  let inScope;
  let described;
  if (kind === 'full') {
    inScope = () => true;
    described = 'every mutant';
  } else if (kind === 'diff') {
    // The changed paths as git names them, unquoted and whole (`-z`), then each path's diff alone,
    // so a header is never read out of a file's own lines and no path is split or quoted.
    const literal = (f) => `:(literal)${f}`;
    const range = [`${mergeBase}...HEAD`];
    const changed = git('diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', ...range, '--', ...files.map(literal))
      .split('\0')
      .filter((f) => f !== '' && files.includes(f));
    const lines = new Map(changed.map((f) => [f, hunkLines(git('diff', '--no-ext-diff', '--no-textconv', '--text', '--no-renames', '-U0', ...range, '--', literal(f)))]));
    inScope = (m) => inDiff(lines, m);
    described = `the mutants that span a line changed since ${base} (${baseSha.slice(0, 7)}${mergeBase === baseSha ? '' : `, from the merge base ${mergeBase.slice(0, 7)}`})`;
  } else {
    if (args.mutate.trim() === '') fail('the list scope needs --mutate');
    let patterns;
    try {
      patterns = parsePatterns(args.mutate, files);
    } catch (error) {
      fail(error.message);
    }
    inScope = (m) => {
      const p = patterns.get(m.file);
      return p === true || (Array.isArray(p) && p.some((l) => within(m, l)));
    };
    described = `the mutants within ${[...patterns].map(([f, p]) => (p === true ? f : `${f} (${p.length} range(s))`)).join(', ')}`;
  }

  const planned = active.filter(inScope);
  const list = planned.length > 0 ? pieces(active, inScope, PIECE_LIMIT) : [];
  fs.mkdirSync(out, { recursive: true });
  for (const name of fs.readdirSync(out)) fail(`${out} is not empty: ${name}`);
  const state = {
    scope: kind,
    described,
    base,
    baseSha,
    mergeBase,
    head: git('rev-parse', 'HEAD').trim(),
    mutator,
    timeoutMS: head.timeoutMS ?? 5000,
    timeoutFactor: head.timeoutFactor ?? 1.5,
    planned: planned.map(strip),
    ignored: ignored.filter(inScope).map((m) => ({ ...strip(m), reason: m.reason })),
    // Every mutant a comment ignores, in scope or not: a shard's ranges may hold one beside its share.
    ignoredKeys: ignored.map(mutantKey),
    equivalent: planned
      .filter((m) => named.has(mutantKey(m)))
      .map((m) => {
        const d = named.get(mutantKey(m));
        return { ...strip(m), reason: d.reason, comment: `${d.file}:${d.line}` };
      }),
    pieces: list.map((p) => ({ kind: p.kind, root: p.root, locations: p.locations, mutants: p.mutants.map(strip) })),
  };
  fs.writeFileSync(path.join(out, 'scope.json'), `${JSON.stringify(state)}\n`);
  fs.writeFileSync(path.join(out, 'dry-run.json'), `${JSON.stringify([...new Set(list.map((p) => locKey(p.root)))])}\n`);
  console.error(`Scope: ${kind}, ${described}: ${planned.length} mutant(s) in ${list.length} piece(s).`);
  console.log(`mutants=${planned.length}`);
}

async function deal() {
  const state = JSON.parse(fs.readFileSync(path.join(out, 'scope.json'), 'utf8'));
  const forced = args.shards === '' ? undefined : /^[1-9][0-9]*$/.test(args.shards) ? Number(args.shards) : fail(`--shards is no whole number above 0: '${args.shards}'`);

  // Each planned mutant's cost, from Stryker's own plan in the dry run.
  let costOf = () => 0;
  let total = 0;
  let overhead = 0;
  let slowest;
  if (state.planned.length > 0) {
    if (args.costs === '' || !fs.existsSync(args.costs)) fail("Stryker's dry run wrote no plan, so it did not start or did not reach its plan; the dry run's log says why");
    const stryker = JSON.parse(fs.readFileSync(args.costs, 'utf8'));
    if (stryker.complete !== true) fail("Stryker's plan is incomplete");
    overhead = stryker.timing?.overhead ?? 0;
    const byKey = new Map(stryker.mutants.map((m) => [mutantKey(m), m]));
    const missing = state.planned.filter((m) => !byKey.has(mutantKey(m)));
    if (missing.length > 0) {
      for (const m of missing.slice(0, 20)) console.error(`not in Stryker's plan: ${mutantKey(m)}`);
      fail(`Stryker's dry run planned ${missing.length} mutant(s) fewer than the listing: the configuration it ran with leaves them out`);
    }
    const cost = new Map(
      state.planned.map((m) => {
        const s = byKey.get(mutantKey(m));
        return [mutantKey(m), s.netTime + (s.static ? overhead : 0) + MUTANT_OVERHEAD_MS];
      }),
    );
    costOf = (m) => cost.get(mutantKey(m)) ?? 0;
    for (const m of state.planned) {
      total += costOf(m);
      const s = byKey.get(mutantKey(m));
      if (!slowest || s.netTime > slowest.netTime) slowest = { ...m, netTime: s.netTime, static: s.static };
    }
  }

  const needed = state.planned.length === 0 ? 0 : Math.ceil(total / (CONCURRENCY * SHARD_MINUTES * 60_000));
  const wanted = state.planned.length === 0 ? 0 : Math.min(MAX_SHARDS, Math.max(1, forced ?? needed), state.pieces.length);
  const shards = wanted > 0 ? dealPieces(state.pieces, wanted, costOf) : [];
  const shares = shards.map((s, k) => share(k, s));

  // Every planned mutant in exactly one shard, as the pieces say and as each shard's own run of
  // the instrumenter, with its ranges and its ignorer, lists it.
  const problems = countProblems(
    state.planned.map(mutantKey),
    shards.flatMap((s) => s.pieces.flatMap((p) => p.mutants.map(mutantKey))),
  );
  const ignoredKeys = new Set(state.ignoredKeys);
  for (const [k, s] of shares.entries()) {
    const ranges = new Map();
    for (const l of shareRanges(s)) ranges.set(l.file, [...(ranges.get(l.file) ?? []), l]);
    const listed = await instrument(root, state.mutator, ranges, [shardIgnorer(root, s)]);
    const run = listed.filter((m) => m.status !== 'Ignored').map(mutantKey);
    for (const p of countProblems(shards[k].pieces.flatMap((p) => p.mutants.map(mutantKey)), run)) problems.push(`shard ${k}: ${p}`);
    for (const m of listed) {
      if (m.status === 'Ignored' && m.reason !== SHARD_IGNORE_REASON && !ignoredKeys.has(mutantKey(m))) {
        problems.push(`shard ${k}: ${mutantKey(m)} is ignored by a comment in the shard and not in the listing`);
      }
    }
  }
  if (problems.length > 0) {
    for (const p of problems.slice(0, 50)) console.error(p);
    fail(`the shards do not hold the scope's mutants, each once (${problems.length} problem(s))`);
  }

  const shardOf = new Map();
  shards.forEach((s, k) => s.pieces.forEach((p) => p.mutants.forEach((m) => shardOf.set(mutantKey(m), k))));
  const plan = {
    scope: state.scope,
    described: state.described,
    base: state.base,
    baseSha: state.baseSha,
    mergeBase: state.mergeBase,
    head: state.head,
    concurrency: CONCURRENCY,
    shardMinutes: SHARD_MINUTES,
    estimateMs: Math.round(total),
    needed,
    shards: shards.length,
    pieceLimit: PIECE_LIMIT,
    mutants: state.planned.map((m) => ({ ...m, shard: shardOf.get(mutantKey(m)) })),
    ignored: state.ignored,
    equivalent: state.equivalent,
  };
  fs.writeFileSync(path.join(out, 'plan.json'), `${JSON.stringify(plan, null, 1)}\n`);
  for (const s of shares) {
    fs.writeFileSync(path.join(out, `shard-${s.shard}.json`), `${JSON.stringify(s, null, 1)}\n`);
    fs.writeFileSync(path.join(out, `shard-${s.shard}.mutate.json`), `${JSON.stringify(s.mutate)}\n`);
  }

  // A mutant that survives runs every test that covers it, and the clock allows it timeoutFactor
  // times that and timeoutMS more. Where that allows the costliest one less than twice its time,
  // a busy runner may call a survivor a Timeout: the configuration's clock wants raising.
  const lines = [
    '## Mutation plan',
    '',
    `Scope: ${state.scope}, ${state.described}.`,
    '',
    `- Mutants: ${state.planned.length} to run, ${state.equivalent.length} of them named by a precise equivalence comment and counted as Ignored unless a test catches them; ${state.ignored.length} ignored by a Stryker comment with its reason.`,
  ];
  if (state.planned.length === 0) lines.push('- Shards: none, since the scope holds no mutant.');
  else {
    const minutes = (ms) => (ms / 60_000).toFixed(1);
    lines.push(
      `- Estimated time if every mutant survived: ${minutes(total)} minutes of test time, ${minutes(total / CONCURRENCY)} at ${CONCURRENCY} at once.`,
      `- Shards: ${shards.length} (the time needs ${needed} of ${SHARD_MINUTES} minutes; at most ${MAX_SHARDS}${forced ? `; ${forced} asked for` : ''}), estimated ${shards.map((s) => minutes(s.cost / CONCURRENCY)).join(', ')} minutes each, with ${shards.map((s) => s.size).join(', ')} mutants.`,
    );
    if (slowest) {
      const allowed = state.timeoutFactor * slowest.netTime + state.timeoutMS;
      lines.push(`- Costliest mutant: ${slowest.file}:${slowest.sl}${slowest.static ? ', static,' : ''} ${(slowest.netTime / 1000).toFixed(1)} s of tests; the clock allows it ${(allowed / 1000).toFixed(1)} s.`);
      if (allowed < 2 * slowest.netTime) console.error(`::warning::the costliest mutant, ${slowest.file}:${slowest.sl}, has less than twice its ${(slowest.netTime / 1000).toFixed(1)} s to spare before the clock; raise timeoutMS or timeoutFactor`);
    }
  }
  lines.push('');
  const summary = lines.join('\n');
  fs.writeFileSync(path.join(out, 'summary.md'), summary);
  console.error(summary);
  console.log([`count=${shards.length}`, `mutants=${state.planned.length}`, `shards=${JSON.stringify(shards.map((_, k) => k))}`].join('\n'));
}
