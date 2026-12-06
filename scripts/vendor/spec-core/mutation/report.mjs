// The report of a mutation run of the family's gate (docs/adr/0010-the-family-mutation-gate.md). It
// merges the shards' Stryker reports, checks that together they hold every mutant of the plan
// exactly once, each from the shard the plan dealt it to, and reports the outcomes by file.
//
// A Timeout is one of two kinds. One that Stryker's hit counter called (reason "Hit limit reached
// (n/m)") is a mutant that looped, stopped by a count that calls it the same way on any runner:
// it counts as caught. One that the clock called is never caught. Both are counted apart, so a
// Timeout read as the wrong kind shows in the table. "Unexplained" mutants are the Survived and
// NoCoverage ones; a mutant a disable comment ignores is Ignored with its reason, and so is one a
// precise equivalence comment names while it survives; a test that catches such a mutant, or a
// Timeout of either kind, refutes the comment and fails the report.
//
// Every run fails when the plan, the dry run or a shard failed, when the shards do not hold the
// plan's mutants each once, or when a comment is refuted. With --gate, the pull request's diff
// gate, it also fails on an unexplained mutant, a Timeout of the clock's, or a mutant that ended
// in an error. With --baseline, a full run sets its undetected mutants (unexplained, the clock's
// Timeouts, and its workers' crashes) beside the baseline's, each by its kind, and writes the
// baseline they make (baseline.next.json, schemaVersion 2). With --gate-baseline it fails when one
// is new, and on a mutant that ended in an error, unless it is a worker's crash that a `crash` or
// `clock` entry of its key holds: the scheduled run's alarm and the release's check. A crash no
// entry holds is named twice, new and an error.
//
//   node report.mjs --plan DIR --reports DIR --out DIR [--plan-result R] [--shards-result R]
//        [--stryker-result started|failed] [--gate] [--baseline FILE [--gate-baseline]]
//
// --reports holds one directory a shard, mutation-shard-K, with Stryker's mutation.json. --out
// receives summary.md (for the job summary), summary.json (the same, for a machine), survivors.txt,
// merged.json (one Stryker report, the shards' tests merged by file, name and place) and, with
// --baseline, baseline.next.json.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  EQUIVALENT_REASON_PREFIX,
  SHARD_IGNORE_REASON,
  baselineFile,
  baselineKey,
  baselineKind,
  compareBaseline,
  countProblems,
  entryKey,
  fromReport,
  isWorkerCrash,
  mergeTests,
  mutantKey,
  readBaseline,
  tally,
  timeoutKind,
} from './lib.mjs';

const { values: args } = parseArgs({
  options: {
    plan: { type: 'string' },
    reports: { type: 'string' },
    out: { type: 'string' },
    'plan-result': { type: 'string', default: 'success' },
    'shards-result': { type: 'string', default: 'success' },
    'stryker-result': { type: 'string', default: '' },
    gate: { type: 'boolean', default: false },
    baseline: { type: 'string', default: '' },
    'gate-baseline': { type: 'boolean', default: false },
  },
});

const problems = [];
const refused = [];
const out = args.out;
fs.mkdirSync(out, { recursive: true });
const lines = [args.gate ? '## Mutation gate' : '## Mutation report', ''];
const summary = { schemaVersion: 1, gate: args.gate, verdict: 'passes', problems, refused };

const finish = () => {
  if (problems.length > 0) {
    lines.push('### Problems', '', ...problems.slice(0, 100).map((p) => `- ${p}`), '');
    if (problems.length > 100) lines.push(`- … and ${problems.length - 100} more`, '');
  }
  summary.verdict = problems.length > 0 ? 'fails: the run does not stand' : refused.length > 0 ? `fails: ${refused.join(' and ')}` : 'passes';
  lines.push(`**The ${args.gate ? 'gate' : 'run'} ${summary.verdict}.**`, '');
  const text = `${lines.join('\n')}\n`;
  fs.writeFileSync(path.join(out, 'summary.md'), text);
  fs.writeFileSync(path.join(out, 'summary.json'), `${JSON.stringify(summary, null, 1)}\n`);
  console.log(text);
  if (problems.length > 0) console.error(`::error::the mutation run does not stand: ${problems.length} problem(s), listed in the summary`);
  if (refused.length > 0) console.error(`::error::the mutation run fails: ${refused.join(' and ')}, listed in the summary`);
  process.exit(problems.length + refused.length > 0 ? 1 : 0);
};

if (args['stryker-result'] === 'failed') {
  problems.push("Stryker itself cannot start: the plan job's dry run failed before Stryker made its plan, so no shard could run either; that job's log says why");
}
const planFile = path.join(args.plan ?? '', 'plan.json');
if (args['plan-result'] !== 'success' || !fs.existsSync(planFile)) {
  problems.push(`the plan did not succeed (${args['plan-result']}), so no shard stands for the scope`);
  finish();
}
const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
Object.assign(summary, { scope: plan.scope, described: plan.described, head: plan.head, base: plan.base, baseSha: plan.baseSha, mergeBase: plan.mergeBase });
lines.push(`Scope: ${plan.scope}, ${plan.described}. Commit ${plan.head.slice(0, 7)}.`, '');

if (plan.mutants.length === 0) {
  if (!['skipped', 'success'].includes(args['shards-result'])) problems.push(`the plan made no shard, and the shards' result is ${args['shards-result']}`);
  lines.push(`Nothing to mutate: the scope holds no mutant${plan.ignored.length > 0 ? ` (${plan.ignored.length} ignored by a comment)` : ''}.`, '');
  summary.counts = tally([]);
  if (args.baseline !== '' && plan.scope === 'full') problems.push('a full run planned no mutant, so it says nothing of the baseline');
  finish();
}
if (args['shards-result'] !== 'success') problems.push(`the plan made ${plan.shards} shard(s), and their result is ${args['shards-result']}`);

// Each shard's results: the mutants it ran, without those its ignorer left to other shards.
const results = [];
const sources = new Map();
const rawByKey = new Map();
const ignoredRaw = new Map();
const reports = [];
for (let k = 0; k < plan.shards; k += 1) {
  const file = path.join(args.reports ?? '', `mutation-shard-${k}`, 'mutation.json');
  if (!fs.existsSync(file)) {
    problems.push(`shard ${k} left no report`);
    reports.push(undefined);
    continue;
  }
  const report = JSON.parse(fs.readFileSync(file, 'utf8'));
  reports.push(report);
  for (const [name, entry] of Object.entries(report.files ?? {})) {
    if (!sources.has(name)) sources.set(name, { language: entry.language, source: entry.source });
    for (const raw of entry.mutants) {
      const m = fromReport(name, raw);
      if (m.status === 'Ignored') {
        if (m.reason !== SHARD_IGNORE_REASON && !ignoredRaw.has(mutantKey(m))) ignoredRaw.set(mutantKey(m), { raw, shard: k });
        continue;
      }
      results.push({ ...m, shard: k });
      rawByKey.set(mutantKey(m), { raw, shard: k });
    }
  }
}

// Every planned mutant once, from the shard the plan dealt it to, and nothing beside them.
const where = (list) => list.map((m) => `${mutantKey(m)} in shard ${m.shard}`);
for (const p of countProblems(where(plan.mutants), where(results))) problems.push(p);

const describe = (m) => `${m.file}:${m.sl}:${m.sc + 1} ${m.mutator} → ${String(m.replacement).replace(/\s+/g, ' ').slice(0, 160)}`;
const byPlace = new Map(results.map((m) => [`${mutantKey(m)} in shard ${m.shard}`, m]));
const equivalent = new Map((plan.equivalent ?? []).map((m) => [mutantKey(m), m]));
const refuted = [];
const outcomes = plan.mutants.map((p) => {
  const found = byPlace.get(`${mutantKey(p)} in shard ${p.shard}`);
  const m = { ...p, status: found?.status ?? 'Pending', reason: found?.reason };
  const named = equivalent.get(mutantKey(m));
  if (!named) return m;
  if (m.status === 'Survived' || m.status === 'NoCoverage') return { ...m, status: 'Ignored', reason: `${EQUIVALENT_REASON_PREFIX}${named.reason}`, equivalent: true };
  if (m.status === 'Killed' || m.status === 'Timeout') {
    const how = m.status === 'Timeout' ? `a Timeout of the ${timeoutKind(m) === 'hit-limit' ? 'hit counter' : 'clock'}` : 'Killed';
    refuted.push({ mutant: describe(m), comment: named.comment, outcome: how });
    problems.push(`${describe(m)} is named by the precise equivalence comment at ${named.comment}, and the run reports it ${how}: the comment's reason does not hold`);
  }
  return m;
});
const ignored = plan.ignored.map((m) => ({ ...m, status: 'Ignored' }));
const everything = [...outcomes, ...ignored];
const files = [...new Set(everything.map((m) => m.file))].sort();
const percent = (n, d) => (d === 0 ? 'n/a' : `${((100 * n) / d).toFixed(2)}%`);
const row = (name, list) => {
  const t = tally(list);
  const valid = t.Killed + t.Timeout + t.Survived + t.NoCoverage;
  const errors = t.CompileError + t.RuntimeError + t.Pending;
  return `| ${name} | ${percent(t.Killed + t.HitLimit, valid)} | ${t.Killed} | ${t.HitLimit} | ${t.Clock} | ${t.Survived} | ${t.NoCoverage} | ${t.Ignored} | ${errors} | ${t.Survived + t.NoCoverage} |`;
};
lines.push(
  '| File | Caught | Killed | Timeout, hit counter | Timeout, clock | Survived | NoCoverage | Ignored | Errors | Unexplained |',
  '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ...files.map((f) => row(f, everything.filter((m) => m.file === f))),
  row('**All**', everything),
  '',
  'Caught counts the Killed and the Timeouts of the hit counter, which stops a mutant that loops by a count, the same on any runner; a Timeout of the clock is never caught. Unexplained is Survived plus NoCoverage. Each unexplained mutant and each Timeout of the clock is killed by a test or, where no test can tell it from the original, recorded beside its line by a precise equivalence comment or a reasoned disable. Errors are CompileError, RuntimeError and mutants left without an outcome. Ignored counts the mutants a disable comment ignores and those a precise equivalence comment names while they survive.',
  '',
);
const all = tally(everything);
summary.counts = all;
const unexplained = all.Survived + all.NoCoverage;
// A mutant that ended in an error has no verdict: a vitest worker that crashed or a suite that failed
// to load reports its mutants so, and those that would have survived would pass unseen. The diff gate
// fails on every one; a mutant whose run must end so is recorded beside its line with a reasoned
// disable. A worker's crash, as isWorkerCrash reads Stryker's reason, is one a full run's baseline may
// hold, as kind `crash`, where a crash or clock entry of its key stands for it.
const erred = outcomes.filter((m) => m.status === 'RuntimeError' || m.status === 'CompileError');
const crashes = erred.filter(isWorkerCrash);

// The baseline: the undetected mutants a full run knows of, and the worker crashes among them.
const linesOf = new Map([...sources].map(([f, s]) => [f, String(s.source ?? '').split(/\r?\n/)]));
const heldBy = new Map();
let against;
if (args.baseline !== '') {
  if (plan.scope !== 'full') problems.push(`a baseline is set beside a full run only, and this run's scope is ${plan.scope}`);
  else {
    const current = new Map();
    const keyOf = new Map();
    for (const m of outcomes) {
      const kind = baselineKind(m);
      if (kind === undefined) continue;
      const key = baselineKey(linesOf.get(m.file) ?? [], m);
      keyOf.set(m, key);
      current.set(entryKey(key, kind), (current.get(entryKey(key, kind)) ?? 0) + 1);
    }
    let known = new Map();
    let present = false;
    if (fs.existsSync(args.baseline)) {
      try {
        known = readBaseline(JSON.parse(fs.readFileSync(args.baseline, 'utf8')));
        present = true;
      } catch (error) {
        problems.push(`${args.baseline} cannot be read: ${error.message}`);
      }
    }
    const { added, gone, held } = compareBaseline(known, current);
    fs.writeFileSync(path.join(out, 'baseline.next.json'), `${JSON.stringify(baselineFile(current), null, 1)}\n`);
    // The entries that hold a key's crashes, one a crash, given to its crashes in the plan's order.
    const holding = new Map();
    for (const h of held) if (h.run === 'crash') holding.set(h.key, [...(holding.get(h.key) ?? []), ...Array(h.count).fill(h.entry)]);
    for (const m of crashes) {
      const entry = holding.get(keyOf.get(m))?.shift();
      if (entry !== undefined) heldBy.set(m, entry);
    }
    against = { added, gone, known, present };
  }
}

lines.push(`**Unexplained: ${unexplained}. Timeouts of the clock: ${all.Clock}.** Timeouts of the hit counter, counted as caught: ${all.HitLimit}.`, '');
if (against) lines.push(`Worker crashes held by the baseline: ${heldBy.size}.`, '');
if (args.gate) {
  if (unexplained > 0) refused.push(`${unexplained} unexplained mutant(s)`);
  if (all.Clock > 0) refused.push(`${all.Clock} Timeout(s) of the clock`);
  if (erred.length > 0) refused.push(`${erred.length} mutant(s) that ended in an error, with no verdict`);
} else if (args['gate-baseline']) {
  const unheld = erred.filter((m) => !heldBy.has(m));
  if (unheld.length > 0) refused.push(`${unheld.length} mutant(s) that ended in an error, with no verdict`);
}

const survivors = outcomes.filter((m) => m.status === 'Survived' || m.status === 'NoCoverage');
const clock = outcomes.filter((m) => m.status === 'Timeout' && timeoutKind(m) === 'clock');
const excused = [...ignored, ...outcomes.filter((m) => m.equivalent)];
Object.assign(summary, {
  unexplained: survivors.map((m) => ({ status: m.status, mutant: describe(m) })),
  clockTimeouts: clock.map((m) => ({ mutant: describe(m), reason: m.reason ?? null })),
  errors: erred.map((m) => ({ status: m.status, mutant: describe(m), reason: m.reason ?? null })),
  // Held or not where a baseline was read, and null where none was, as in a diff run.
  crashes: crashes.map((m) => ({ mutant: describe(m), reason: m.reason, held: against ? heldBy.has(m) : null })),
  refutedComments: refuted,
  ignoredWithReason: excused.map((m) => ({ mutant: describe(m), reason: m.reason })),
});
fs.writeFileSync(path.join(out, 'survivors.txt'), [...survivors.map((m) => `${m.status}\t${describe(m)}`), ...clock.map((m) => `Timeout\t${describe(m)}`)].join('\n') + '\n');
const listed = (list, show) => (list.length === 0 ? ['None.'] : ['```text', ...list.slice(0, 200).map(show), ...(list.length > 200 ? [`… and ${list.length - 200} more, in summary.json`] : []), '```']);
const firstLine = (reason) => String(reason).split('\n')[0];
lines.push('### Unexplained mutants', '', ...listed(survivors, (m) => `${m.status === 'NoCoverage' ? 'NoCoverage ' : ''}${describe(m)}`), '');
lines.push('### Timeouts of the clock, not counted as caught', '', ...listed(clock, describe), '');
lines.push('### Mutants that ended in an error, with no verdict', '', ...listed(erred, (m) => `${m.status} ${describe(m)}${m.reason ? `: ${firstLine(m.reason)}` : ''}`), '');
lines.push(
  '### Worker crashes',
  '',
  'Mutants whose worker process died under them twice, as Stryker reports it. Each is an error with no verdict, and fails the diff gate; a full run holds one where its baseline has a `crash` or `clock` entry of its key.',
  '',
  ...listed(crashes, (m) => `${!against ? 'no baseline read' : heldBy.has(m) ? `held by a ${heldBy.get(m)} entry` : 'not held'}: ${describe(m)}\n    ${firstLine(m.reason)}`),
  '',
);
lines.push('### Mutants a comment ignores, with its reason', '', ...listed(excused, (m) => `${describe(m)}\n    ${m.reason}`), '');

if (against) {
  const { added, gone, known, present } = against;
  const show = ([key, n]) => {
    const [file, mutator, original, replacement, kind] = JSON.parse(key);
    return { file, mutator, original, replacement, kind, count: n };
  };
  summary.baseline = { file: args.baseline, present, known: [...known.values()].reduce((a, b) => a + b, 0), added: added.map(show), gone: gone.map(show) };
  const text = (e) => `${e.file} ${e.mutator} \`${e.original.slice(0, 80)}\` -> \`${e.replacement.slice(0, 60)}\` (${e.kind})${e.count > 1 ? ` ×${e.count}` : ''}`;
  lines.push(
    `### Against the baseline${present ? '' : ` (${args.baseline} is missing: every undetected mutant is new)`}`,
    '',
    `New: ${summary.baseline.added.length}. Gone: ${summary.baseline.gone.length}. baseline.next.json in this run's report artifact is the baseline this run makes.`,
    '',
    ...(added.length === 0 ? [] : ['New:', '', '```text', ...summary.baseline.added.map(text), '```', '']),
    ...(gone.length === 0 ? [] : ['Gone, caught or recorded since:', '', '```text', ...summary.baseline.gone.map(text), '```', '']),
  );
  const fresh = added.reduce((n, [, count]) => n + count, 0);
  const freshCrashes = summary.baseline.added.filter((e) => e.kind === 'crash').reduce((n, e) => n + e.count, 0);
  if (args['gate-baseline'] && fresh > 0) refused.push(`${fresh} undetected mutant(s) new against the baseline${freshCrashes > 0 ? `, ${freshCrashes} of them worker crash(es)` : ''}`);
}

// The shards' reports as one, which Stryker's report viewer and survivor-diff read. A test is one
// test across shards by its file, name and place; each shard's ids are mapped to the merged ones.
let merged;
try {
  const tests = mergeTests(reports);
  const remap = (shard, ids) => (Array.isArray(ids) ? ids.map((id) => tests.local[shard].get(id) ?? id) : ids);
  const take = ({ raw, shard }, extra = {}) => ({ ...raw, id: `${shard}-${raw.id}`, coveredBy: remap(shard, raw.coveredBy), killedBy: remap(shard, raw.killedBy), ...extra });
  merged = { schemaVersion: '1.0', thresholds: { high: 80, low: 60 }, files: {}, testFiles: tests.testFiles };
  for (const f of files) {
    const mutants = [
      ...outcomes
        .filter((m) => m.file === f)
        .map((m) => {
          const raw = rawByKey.get(mutantKey(m));
          if (!raw) return undefined;
          return m.equivalent ? take(raw, { status: 'Ignored', statusReason: m.reason }) : take(raw);
        }),
      ...ignored
        .filter((m) => m.file === f)
        .map((m, n) => {
          const raw = ignoredRaw.get(mutantKey(m));
          return raw
            ? take(raw)
            : { id: `plan-${f}-${n}`, mutatorName: m.mutator, replacement: m.replacement, location: { start: { line: m.sl, column: m.sc + 1 }, end: { line: m.el, column: m.ec + 1 } }, status: 'Ignored', statusReason: m.reason };
        }),
    ].filter(Boolean);
    merged.files[f] = { ...(sources.get(f) ?? { language: 'typescript', source: '' }), mutants };
  }
} catch (error) {
  problems.push(error.message);
}
if (merged) fs.writeFileSync(path.join(out, 'merged.json'), JSON.stringify(merged));

finish();
