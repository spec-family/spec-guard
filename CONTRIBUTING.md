# Contributing

What spec-guard does is in the [README](README.md) and the reference in
[`docs/reference`](docs/reference), and why in the ADRs in
[`docs/adr`](docs/adr). This file is what a contributor needs besides: how
to build and test it, how its tests are measured, and how a release is made.
[AGENTS.md](AGENTS.md) holds the same working agreements, written for a coding
agent.

## Development setup

Node 22 or newer. There are no runtime dependencies.
npm 10, 11 and 12 install the same tree from the lockfile and run the same
suite. `npm ci` leaves the lockfile as it is under each of them; npm 10's
`npm install` writes it back without the `libc` fields npm 11 and 12 keep, so
a change to the lockfile is made with npm 11 or later.

```bash
npm ci
npm run build      # tsc -> dist/
npm test           # vitest
npm run test:coverage
npm run test:mutation  # stryker over every mutant, in one process: hours
npm run lint       # tsc --noEmit
npm run selfcheck  # run spec-guard on its own docs
```

CI also runs two commands against the build:

```bash
node ./bin/spec-guard.js prove  # every rule in this repository's specs is shown a violation of itself
npm run cites                   # every ADR a comment in our own code cites exists and is in force
```

The test suite runs every assertion case against **both** engines and asserts
they agree, so the fallback cannot quietly drift from ripgrep. `@vscode/ripgrep`
is a devDependency purely so that the ripgrep path is exercised on every
platform in CI, including machines that have no `rg` on PATH; it ships a
prebuilt binary and is never a runtime dependency.

`src/vendor/spec-core/` is spec-core's Markdown scanner, glob engine and the
rest of what the spec-* tools share, copied byte for byte and held to the
SHA-256 of every file by `tests/vendor.test.ts`. It is never edited here: change
spec-core, then copy it again with spec-core's `scripts/vendor.mjs --into`
([ADR-0015](docs/adr/0015-globs-from-spec-core.md)).

## Tests

- **New behaviour needs a test that fails without it**, and a new heuristic a
  test for the case that must *not* match.
- **Assert decisions, not shapes.** A test states behaviour a caller can
  observe - from the README, the reference, an ADR or a documented message -
  rather than restating the implementation.
- **A genuinely equivalent mutant gets no test**, and a comment beside the code
  saying why.
- **A test that writes to disk makes its tree with `makeTempRepo`** in
  `tests/helpers.ts`, under `tests/fixtures/.tmp` in a directory named for its
  process, and never changes a shared fixture: Stryker runs one test file in
  several workers at once.

## Mutation testing

Coverage says a line ran. It does not say an assertion would notice if the line
behaved differently. This repository measures the difference: line coverage is
**100%**, and CI's full run for 0.39.0 killed **99.43%** of 19,191 mutants,
with 109 survivors and none without coverage. Each release brings that figure up
to date in the README and in a section of its own in
[ADR-0003](docs/adr/0003-mutation-testing.md). The second number is the one
worth reading, and what was done about the survivors matters more than the
score. At 0.5.1 every surviving mutant was checked individually, every file
was above 95%, and the 101 left then produced byte-identical output. **Each
release since has replayed the survivors its own code added before it
shipped**: they were killed, deleted as dead code, or shown equivalent and
recorded in ADR-0003 with the evidence.

That gap is the point. The first run scored 77.23%, and the weakest file was the
reporter at 65.48% - not because it lacked tests, but because its tests were
almost all `toContain` against colourless output. A mutant could prepend a junk
line, drop a colour, or turn `remaining > 0` into `remaining >= 0` and every
test still passed. Exact whole-output comparison took it to 87.30%. The engine
and the walker were then rewritten for testability rather than papered over with
more tests, which is what moved them from 75%/78% to 83%/93%.

The 0.5.1 pass took every module to its ceiling, and its value was not the
number. Writing down four contracts that had only ever been checked through
their effect on a match count turned up four wrong answers: two assertions on
one symbol answered each other's comment handling, an unreadable directory went
unreported on any repository small enough to scan in process, snippets from CRLF
files carried a carriage return into the terminal, and an invalid pattern was
reported with its error message twice. Seventeen branches turned out to be
unable to decide anything and were deleted rather than pinned; thirty-five
negative controls - each defect reintroduced one at a time - confirm the suite
goes red for every one, and the changes meant to be invisible were checked
against 6,976 files of real code, reference for reference, against the published
0.5.0 build.

Then the survivors themselves were checked rather than excused. All 130 were
applied one at a time and run through a fingerprint of 4,176 observations, and
**29 of them turned out not to be equivalent at all** - a Rust brace counter
that only matters when a second statement follows, a type-only test that marks
`import A, { B } from 'x'` type-only when loosened, a comment check that opens a
block comment on `2*3`. All 29 are now tested and all 29 die. All of it is in
ADR-0003, including a Stryker limitation found on the way: a mutant that stops a
test file *loading* was reported as survived even though the suite was in fact
killing it. Since its 10.1, Stryker reports such a mutant as an error.

### How CI runs it

The gate is the family's (spec-core's
[rules for the mutation gate](https://github.com/spec-family/spec-core/blob/main/docs/rules/mutation-gate.md);
[ADR-0003](docs/adr/0003-mutation-testing.md), amended 2026-12-06). A pull
request runs the mutants of the lines it adds or changes, from its merge base,
through the `mutation` job in `ci.yml`, which `all green` requires. It fails
on a mutant no test detects and no comment explains, and on a Timeout of
Stryker's clock; a Timeout of Stryker's hit counter, a mutant that looped, is
caught. So a pull request kills each such mutant, or explains it beside its
line with
`` // mutation-equivalent next-line <Mutator> `<original>` -> `<replacement>`: <reason> ``,
one comment a mutant. Such a mutant still runs, and a test that kills it, or a
Timeout of either kind, fails the run, so the comment cannot outlive the code
it describes. `// Stryker disable next-line <Mutator>: <reason>`, naming one
mutator, alone on the line right above its line of code, leaves a mutant out
unrun; a disable of several mutators or of `all`, with no reason, stacked or
in a block comment fails the gate's plan. The job's summary and its
`mutation-report` artifact list every mutant it ran; `survivors.txt` there
is the list to read.

Every mutant runs weekly, Monday 05:00 UTC, and before each release, from
`mutation.yml`, set beside `mutation-baseline.json`: the undetected mutants
known, by file, mutator, text and replacement, never by line. One not in it
turns the run red, which blocks no pull request; the report's
`baseline.next.json` is the record that run makes, for a pull request that
kills, explains or records each new one. The release packs nothing until its
own full run passes.

The scripts are spec-core's `mutation` module, copied to
`scripts/vendor/spec-core/` with a record of their own
(`scripts/vendor/spec-core/VENDOR.json`), and spec-core's workflow is called
at the commit they came from: `tests/mutation-gate.test.ts` holds the two
together, and Dependabot leaves that pin to a re-vendor. A mutant's test files
run the quickest first, after the file that failed last
(`vitest.mutation.config.ts`), and the mutation suite's bound on a test, 30
seconds, sits under Stryker's clock, `timeoutMS` 60000 over the covering
tests' own time, so a test left waiting fails, a kill, before the clock calls
the mutant a Timeout (`tests/mutation-order.test.ts` holds the order of the
two).

Until 2026-12-06 CI ran the sweep in **two tiers**, both gated at 97%:
incrementally on pull requests, reusing the verdict for any mutant whose
source and covering tests were both unchanged, and in full on every push to
`main`, weekly and by hand, which published the cache the pull requests
started from. The full sweep was 6m54s at 2,118 mutants, 15m51s at 3,493, and
42m39s at 7,763. That growth is why the tiers existed, and why both ran in
parallel shards of whole files: four from 0.9.0, when one runner could no
longer finish the full sweep reliably inside the job's limit, and eight from
0.12.0, when the sweep doubled. A final job merged the reports and applied the
97% gate to the merged score. A score gates the whole tree, so a pull request
that left new survivors passed while the total stayed above it: in round 29
this repository had 25 new ones before a release. spec-core's workflow now
deals the mutants to as many shards as Stryker's own estimate of their time
needs, and the score is reported, never a gate.

A score is of the mutants a run made, and Stryker makes none of what stands
under a TypeScript `as`: a table written `{ ... } as const`, or the `i - 1` of
`lines[i - 1] as string`, is in no column of any report. So nothing a mutator
reads stands under one here. Put the cast on a name, or write `x!` for a
lookup that cannot miss, `satisfies` where there is a type to hold a value to,
and `literal({ ... })` from `src/literal.ts` for a table that needs its
literal types. `node scripts/mutation-unmeasured.mjs` counts what is left, the
full run's `unmeasured` job fails a count above the one that script records, and
`tests/mutation-unmeasured.test.ts` fails the same in the ordinary suite
([ADR-0003](docs/adr/0003-mutation-testing.md), amended 2026-10-12).

### Locally, and for one change

Run it locally with `npm run test:mutation` if you like, but do not calibrate
anything on the result: on the Windows machine this was developed on the same
suite takes hours, and far more mutants hang there, which the gate counts
caught only where Stryker's hit counter ended them. Linux CI is the
measurement.

A change's own mutants are checked by hand before its pull request: write each
likely mutation into the source, run the test files that cover it, watch one
fail, and restore the source (`git diff` shows only the intended change
afterwards). A test file that fails to load is no kill: where no test fails,
Stryker reports the mutant as an error, and the gate fails on it. Such a mutant
gets a test that loads the smallest thing that still meets it and fails in its
body, or a disable with its reason where no test can do that (spec-core's
[load-failure-gets-a-test](https://github.com/spec-family/spec-core/blob/main/docs/rules/mutation-gate.md#load-failure-gets-a-test)).
The pull request's gate then runs every mutant of the lines it changed, and the
weekly and pre-release full runs read the rest.

Two scripts do that replay for a whole class of mutant, each in a copy of the
tree under `reports/`, so the tree itself is never patched.
`node scripts/mutation-regex.mjs` writes every mutant Stryker's generator makes
of the patterns in `src/parser.ts` and `src/directives.ts` into the copy and
runs the parser's suites on each. `node scripts/mutation-equivalence.mjs <merged.json>` takes the
report of a full run, from the run's `mutation-report` artifact, applies each
survivor at its span, builds it, and compares a fingerprint of everything the
build says (`scripts/mutation-probe.mjs`) with the unmutated build's: a
survivor it tells apart is a test the suite lacks. Each refuses to run once
what it reads has moved from the source - a pattern, an export, an attribute,
an option, the commit the report was swept from - and
`tests/replay-scripts.test.ts` runs that refusal as `--check`. When it fails,
its message names the entry, and the script's table follows the source in the
same change.

Eight cautionary tales are in ADR-0003: a
run whose score was pure fiction because the mutants were never activated, a
tuning knob that lifted the score six points without adding a test, the platform
gap above, the baseline being re-anchored when a tokenizer arrived, and a score
that rose partly because code carrying hard-to-kill mutants was deleted rather
than because tests improved, and the 0.5.0 sweep that failed the build at 83.77%
because a suite can be thorough about the thing it was written to test and
silent about the machinery underneath it, and the excuse that let the tokenizer
sit at 73% for three releases because "that kind of code carries more equivalent
mutants" sounded like judgement rather than an unchecked assumption - along with
the real bugs that chasing the gate uncovered, and a class of mutant the runner
reported as survived, until Stryker 10.1, while the suite was in fact killing
it.

## Releasing

A release is a tag push. Nothing is published from a laptop, and there is no
npm token in this repository or in its secrets
([ADR-0019](docs/adr/0019-releases-are-staged-by-ci.md)). Releases are
batched, one per round of work, and the version says what an upgrade can do to
a run: a minor for anything that can turn a passing run red or change what a
script reads, a patch for what reports less, crashes, performance and
documentation (spec-core's
[one-release-a-round](https://github.com/spec-family/spec-core/blob/main/docs/rules/tool-releases.md#one-release-a-round) and
[version-says-what-changes](https://github.com/spec-family/spec-core/blob/main/docs/rules/tool-releases.md#version-says-what-changes)).
A security fix is the exception: it goes out as a patch of the latest minor even
where a run that passed then fails, and its entry ends with an `Upgrading:` line
that says what can now fail.

1. **Merge the pull requests** the release carries, each with its `CHANGELOG.md`
   entries under `## Unreleased`.
2. **Run every mutant of main**: dispatch `mutation.yml` there
   (`Actions -> Mutation -> Run workflow`). It fails on an undetected mutant
   `mutation-baseline.json` does not hold. Each is killed by a test, deleted
   with the code that decides nothing, explained beside its line with a
   `mutation-equivalent` comment, or recorded from the run's
   `baseline.next.json`, in a pull request, and back to the start of this
   step. The pull requests' gate leaves few: it fails a mutant of a line a
   pull request changed.
3. **Open the release pull request**, from a branch `release-<x.y.z>` cut
   from main, with one commit, `release: <x.y.z>`:
   `npm version <x.y.z> --no-git-tag-version` for `package.json` and
   `package-lock.json`; the same version in `server.json`, twice, as
   `version` and as the package's `version`, which `npm version` does not
   touch and `tests/mcp-registry.test.ts` and the release both hold to
   `package.json`'s; `## Unreleased` renamed `## <x.y.z>`; the full run's
   figures in the README's line under "spec-guard checks itself" and in a new
   `### <x.y.z>: ...` section of ADR-0003, above the last release's. The commit
   message gives the run - its commit, score, mutants and undetected mutants -
   and what was done about each new one. Main's ruleset takes nothing but a
   pull request whose `all green` check passed, so the release commit is one
   too.
4. **The maintainer merges it** once its checks are green.
5. **Tag the merge commit and push the tag**, by the commit the pull request
   names as its merge, since another merge may have moved main since:

   ```bash
   git fetch origin
   git tag -a v<x.y.z> -m v<x.y.z> <merge-commit>
   git push origin v<x.y.z>
   ```

6. **CI stages it**, as below.
7. **The maintainer approves it** with a second factor.
8. **The maintainer lists it in the MCP Registry**, once npm serves it:

   ```bash
   gh workflow run mcp-registry.yml --ref main -f version=<x.y.z>
   ```

   or `Actions -> MCP Registry -> Run workflow` with the version, as below.

[`release.yml`](.github/workflows/release.yml) then:

1. refuses the release unless the tagged commit is on main, and the tag,
   `package.json`, both versions in `server.json` and a `## <version>`
   heading in `CHANGELOG.md` all agree, before anything of the commit is
   installed;
2. reads main's CI run of the tagged commit, every leg of its matrix, its
   own ADRs, `prove` and `cites` among them, rather than run it again: it
   waits while that run is running, waits ten minutes for one not yet
   listed, and fails on one that was cancelled or failed, after which you
   re-run that run (Actions, CI, the run, Re-run jobs) and then the
   release's `ci` job; and runs every mutant of it against `mutation-baseline.json` (`mutation.yml`),
   failing on one the record does not hold;
3. `npm pack`s the tarball, prints its file list and its SHA-256, and hands that
   exact file to the publishing job. Nothing is rebuilt in between, so what
   reaches the registry is the artifact the tests ran against;
4. stages it with `npm stage publish --provenance`. The job authenticates with a
   short-lived OIDC token that GitHub mints for `release.yml` running in the
   `npm` environment, and npmjs.com accepts it only for that combination - npm's
   trusted publishing, so there is no credential to leak or to rotate.

The publishing job installs no dependencies and checks nothing out. Everything
that runs third-party code - the build and the test suite, over what `npm ci`
installed - happens in the earlier job, which has no token. That job runs no
dependency's install script: ripgrep arrives as a package for the platform.

Staging is not publishing. The version sits on npmjs.com visible to maintainers
and installable by nobody until:

```bash
npm stage list @spec-family/spec-guard
npm stage view <stage-id>
npm stage approve <stage-id>   # asks for a second factor
```

`npm stage reject <stage-id>` discards it instead, and the tag can be deleted
and remade. Approving needs 2FA and therefore a person: CI can build a release,
but it cannot decide to publish one.

The MCP server is listed in the official MCP Registry as
`io.github.spec-family/spec-guard`, by
[`mcp-registry.yml`](.github/workflows/mcp-registry.yml). The registry reads
the package from npm, so the listing waits for the approval, which GitHub
never hears of: the maintainer dispatches the workflow from `main` with the
version. It checks out that version's tag; stops unless `server.json`,
`package.json` and npm all name the version, and npm serves it with
`server.json`'s name as its `mcpName`; downloads `mcp-publisher` at one
version and checks its SHA-256; logs in with the run's GitHub OIDC token,
which needs no secret; and publishes `server.json`. A run before the
approval stops at npm, and says so.

Two repository settings hold the other end of this. The `npm` environment
accepts deployments only from `main` and from `v*` tags, so no branch can reach
the publishing job. A `Release tags` ruleset lets only repository admins create,
move or delete a `v*` tag - under this workflow, pushing one is the release, and
an accidental push should not be able to start it.

`Actions -> Release -> Run workflow` with `dry_run` left on verifies, packs and
hands the tarball to npm without spending a version number. It stops at npm's
check of the version against the registry - a dispatch runs from `main`, whose
version is already published - having tried the OIDC exchange on the way: the
lines of its log that start `npm verbose oidc` say how that went. It signs
nothing and uploads nothing, so the first real tag is what proves that end.
Dispatch it from main: one dispatched from another branch fails at `ci`,
since that branch's commit has no run of a push to main.

A dry run can try another npm than the one the release pins, without moving
the pin: name one exact version in its `npm_version` input, as in
`gh workflow run release.yml --ref main -f npm_version=12.2.0`. A release
stages with the pin whatever was tried, and ADR-0019 says what a dry run does
and does not show.

## Reporting a vulnerability

Privately, never in a public issue: [SECURITY.md](SECURITY.md) says how.

## Style

Match the surrounding code. Comments explain *why*, never *what*: if a comment
restates the line below it, delete one of them. Prose in comments, messages and
commit bodies is plain: no exclamation marks, no hedging, no apologising for the
code.

## Licence

By contributing you agree that your contributions are licensed under the MIT
licence that covers the project.
