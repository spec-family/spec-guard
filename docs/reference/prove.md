# Can each rule fail? - `prove`

A passing rule says one of two things, and the report cannot tell which: the
code holds, or the rule cannot see the code. A `glob="*.js"` over a codebase
written in TypeScript passes, and would pass whatever the code did.

```bash
spec-guard prove
```

`prove` shows each rule in force a violation of itself and runs the rule over
it: a file holding the forbidden text beside the files the rule reads, a file
importing the forbidden module, two files importing each other, a file in a
lower layer importing a higher one, a misnamed file, a required entry or a
partner taken away, a file the rule requires removed. The violation is made **in
memory**, through the same door every read goes through. Nothing is written to
disk, and nothing touches git.

```text
spec-guard prove 3 specs · 12 rules

✖ docs/adr/0004-legacy.md:12  @assert-absence  passed with a violation in place
    "LegacyClient" must not appear in src
    maximum: added src/spec-guard-prove.ts holding "LegacyClient", beside the code under src, none of which the rule reads, and it still passed: expected no matches, found 0

○ docs/adr/0009-queue.md:8  @assert-absence  no violation could be made
    "enqueueRaw" must not appear in src/queue
    it fails on the tree as it stands (expected no matches, found 1), so no change can be shown to be what fails it

10 seen to fail · 1 survived · 1 unprovable · 1.10s
✖ 1 rule passed with a violation of itself in place
```

Each rule is **killed** (it failed on the violation), **survived** (it still
passed, and the violation is shown), or **unprovable** (no violation could be
made, and the reason is given). Both bounds of a count are probed, and a
regular expression's maximum twice: with its text at a file's start, and
below a line of prove's own, so a pattern whose `^` or `$` met only a file's
ends survives. `prove` exits 1 when a rule survived, and under `--strict`
when one is unprovable. It takes the run's `--root`, `--spec`, `--exclude`,
`--ignore-status`, `--json`, `--format sarif|github|gitlab` and
`--concurrency`, the rules proved at once (default 8), and the
configuration's specs, exclusions, strictness and concurrency. The report
lists the rules in the order the specs state them at any concurrency.

## Against a base

A proof takes about fifty times as long as a run. A pull request that changes
one rule of a thousand need prove only that one, since the proof of its base
commit proved the rest:

```bash
git worktree add ../base "$BASE_SHA"
(cd ../base && npx --no-install @spec-family/spec-guard --json > ../base.json)
spec-guard prove --base ../base.json
```

`--base` takes the report a run's `--json` wrote at the base. A rule whose
directive that run read and passed, in the same spec, of the same kind, with
the same attributes written the same way in the same order, is **skipped**:
listed under `--verbose` as `unchanged since the base, not proved`, counted
in `summary.unchanged`, and written in JSON with `"outcome": "skipped"` and
`"skipped": "unchanged since the base"`. Its line is not compared, so a rule
moved is not changed. A rule the base failed, refused or did not run is proved.

A skipped rule is not proved against the code as it is now. Whether a rule can
fail rarely turns on the code, but a target removed or a glob that no longer
reaches the code it was written for is found by a full proof, not by this one:
run one on the default branch. A base from another release, or one that read
the directives with another grammar, has every rule proved, and stderr says
why in one line. A base that is not a run's report with `directives` is
refused, exit 2. Nothing runs git: the caller makes the base.

A kill means the rule can fail, not that it catches the way the code is
written: `module="src/db.ts"` is killed by `import 'src/db.ts'` though every
file imports `./db.js`. [ADR-0016](https://github.com/spec-family/spec-guard/blob/main/docs/adr/0016-rules-seen-to-fail.md) has the
violations for each kind of rule, and what `unprovable` means.
