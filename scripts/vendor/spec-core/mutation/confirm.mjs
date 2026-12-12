// The confirm pass of a shard of the family's mutation gate (docs/adr/0010-the-family-mutation-gate.md,
// 2026-12-12; dev-method 1.8.0, mutation-testing part 1). A mutant stopped on time alone, by
// Stryker's clock or by a test's own limit, has no verdict until a rerun gives it one: alone, in
// the same instrumented code, with every limit four times wider.
//
//   node confirm.mjs pick --report FILE --plan DIR --out DIR
//     Reads the shard's first-pass report and writes DIR/set.json, the mutants to confirm with
//     their first results, and DIR/incremental.json, the report less them, which the confirm
//     pass gives Stryker as its incremental file so that it reruns exactly those. Prints
//     `count=N` for the workflow's output.
//
//   node confirm.mjs merge --first FILE --second FILE --set FILE --out FILE
//     Writes the shard's report with each rerun mutant's result taken from the confirm pass, and
//     its first result beside it; a mutant the confirm pass left no result for keeps its first.
//     A missing --second is a confirm pass that did not finish. The first report is kept beside
//     --out as mutation.first.json.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { CONFIRM_FACTOR, confirmSet, mergeConfirmed, mutantKey, withoutMutants } from './lib.mjs';

const [command, ...rest] = process.argv.slice(2);
const { values: args } = parseArgs({
  args: rest,
  options: {
    report: { type: 'string' },
    plan: { type: 'string' },
    out: { type: 'string' },
    first: { type: 'string' },
    second: { type: 'string' },
    set: { type: 'string' },
  },
});
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const need = (name) => {
  if (!args[name]) {
    console.error(`confirm.mjs ${command}: --${name} is required`);
    process.exit(2);
  }
  return args[name];
};

if (command === 'pick') {
  const report = read(need('report'));
  const plan = read(path.join(need('plan'), 'plan.json'));
  const out = need('out');
  const set = confirmSet(report, new Set((plan.equivalent ?? []).map(mutantKey)));
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'set.json'), `${JSON.stringify(set, null, 1)}\n`);
  fs.writeFileSync(path.join(out, 'incremental.json'), JSON.stringify(withoutMutants(report, set.map((s) => s.key))));
  console.log(`count=${set.length}`);
} else if (command === 'merge') {
  const firstFile = need('first');
  const out = need('out');
  const first = read(firstFile);
  const set = read(need('set'));
  const secondFile = args.second;
  let second;
  if (secondFile && fs.existsSync(secondFile)) {
    try {
      second = read(secondFile);
    } catch (error) {
      console.error(`::warning::the confirm pass's report cannot be read (${error.message}); every mutant it was to rerun keeps its first result`);
    }
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(out), 'mutation.first.json'), JSON.stringify(first));
  fs.writeFileSync(out, JSON.stringify(mergeConfirmed(first, second, set, CONFIRM_FACTOR)));
} else {
  console.error('usage: node confirm.mjs pick --report FILE --plan DIR --out DIR | merge --first FILE --second FILE --set FILE --out FILE');
  process.exit(2);
}
