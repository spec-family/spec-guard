# AGENTS.md

Working agreements for this repository. Short on purpose: the ADRs in
`docs/adr/` carry the reasoning, `CONTRIBUTING.md` carries the map, and
spec-core's rules on
[how a tool runs](https://github.com/spec-family/spec-core/blob/main/docs/rules/tool-runs.md),
[what it writes](https://github.com/spec-family/spec-core/blob/main/docs/rules/tool-output.md),
[documents and their status](https://github.com/spec-family/spec-core/blob/main/docs/rules/document-status.md) and
[names, documents and releases](https://github.com/spec-family/spec-core/blob/main/docs/rules/tool-releases.md)
are the contract every spec-* tool keeps.

spec-guard holds a codebase to what its Markdown says about it: the claims
specs, ADRs, READMEs and agent instructions make about the code become
executable. Directives written as HTML comments (`@assert-absence`,
`@assert-count`, the import, layer, cycle and structure rules, `@assert-present`)
are checked against the tree in CI, by ripgrep or a built-in scanner that give
one answer. Around them: `query` and an MCP server (which rules govern a
path), `prove` (can each rule fail), `cites` (do code comments cite decisions in
force) and `impact` (what depends on a path). It is published as
`@spec-family/spec-guard`, and it checks its own ADRs and README.

## Invariants

These are not preferences. Breaking one is a decision that needs an ADR.

- **Zero runtime dependencies.** `package.json` has no `dependencies`. ripgrep
  is optional and found on `PATH`; `@vscode/ripgrep` is a devDependency so CI
  exercises that path everywhere.
- **`src/vendor/` is spec-core's.** The Markdown scanner, the glob automata and
  the rest are copied byte for byte and held to their hashes by
  `tests/vendor.test.ts`. Never edited here: change spec-core and run its
  `scripts/vendor.mjs --into` ([ADR-0015](docs/adr/0015-globs-from-spec-core.md)).
- **I/O stays at the edges**, and this repository's own specs hold it
  ([ADR-0001](docs/adr/0001-invariants.md)): the CLI writes through the
  injected `CliIO`, only `src/engine.ts` spawns a process, and the parser and
  the reporter never touch the filesystem. Every read a run makes goes through
  one `Io`, which is what `prove`, a watch session and a caller's in-memory
  tree stand on.
- **Nothing goes quiet.** A skip is requested or reported
  ([ADR-0007](docs/adr/0007-search-scope.md)); a missing target and a scope
  that holds no files fail; a match in a file of unknown syntax counts as code
  ([ADR-0006](docs/adr/0006-comment-classification.md)); a status word
  spec-guard does not know keeps its document in force, so a document never
  goes dark by accident ([ADR-0010](docs/adr/0010-spec-status.md)). A false red
  is visible and has a fix; a false green is a lie.
- **No glob becomes a `RegExp`.** Every pattern is read by spec-core's
  automata, which cannot backtrack ([ADR-0015](docs/adr/0015-globs-from-spec-core.md)).
- **A run that cannot be trusted exits 2**: bad usage, a malformed
  configuration, no spec matched. Never fall back to defaults and report clean.
- **Native ESM, TypeScript 7, Node >= 22.** `strict`,
  `noUncheckedIndexedAccess`, `noUnusedLocals`, `noUnusedParameters`, no `any`
  and no `@ts-ignore` in `src/` (ADR-0001 holds both).
- **LF line endings** (`.gitattributes`): a CRLF after the shebang makes
  `bin/spec-guard.js` unrunnable on Linux.

## Verification

All of these pass before anything is called done.

```bash
npm run lint       # tsc --noEmit
npm test           # vitest
npm run build      # tsc -> dist/, which the selfcheck runs
npm run selfcheck  # spec-guard executes this repository's own specs
node ./bin/spec-guard.js prove  # CI: every rule is seen to fail
npm run cites      # CI: every ADR our own code's comments cite is in force
```

The selfcheck reads the specs `package.json` names, `docs/**/*.md` and
`README.md`, so a directive added, moved or deleted there changes what it
executes: say so in the pull request.

**Mutation testing runs only in GitHub Actions**, through the family's gate
(spec-core's
[rules for the mutation gate](https://github.com/spec-family/spec-core/blob/main/docs/rules/mutation-gate.md);
[ADR-0003](docs/adr/0003-mutation-testing.md), amended 2026-12-06). A pull
request runs the mutants of the lines it changes (the `mutation` job in
`ci.yml`, which `all green` requires) and fails on one that no test detects
and no comment explains, and on a Timeout of Stryker's clock; a Timeout of its
hit counter, a mutant that looped, is caught.
A stop on time alone is no verdict yet: the shard reruns it alone, with
every limit four times wider (`MUTATION_LIMIT_FACTOR`, which
`vitest.mutation.config.ts` multiplies its bounds by), and the rerun's
result is the mutant's (spec-core's
[stops-on-time-are-rerun](https://github.com/spec-family/spec-core/blob/main/docs/rules/mutation-gate.md#stops-on-time-are-rerun)).
Every mutant runs weekly and
before each release (`mutation.yml`) against `mutation-baseline.json`, and
fails on one the record does not hold. Do not run Stryker locally. For new or
changed code, replay its likely mutants by hand: write the mutation into the
source, run the test files that cover it, watch one fail, restore the source.
A test file that fails to load is no kill: where no test fails, Stryker reports
the mutant as an error, and the gate fails on it. Such a mutant gets a test of
its own or, where no test can do that, a disable with its reason (spec-core's
[load-failure-gets-a-test](https://github.com/spec-family/spec-core/blob/main/docs/rules/mutation-gate.md#load-failure-gets-a-test)).
An equivalent mutant gets
`` // mutation-equivalent next-line <Mutator> `<original>` -> `<replacement>`: <reason> ``
right above its line, one comment a mutant; a `// Stryker disable next-line
<Mutator>: <reason>` names one mutator and stands alone right above its line
of code. `CONTRIBUTING.md` (Mutation testing) has the rest.

Stryker makes no mutant of what stands under a TypeScript `as`, and no report
says so. Nothing a mutator reads stands under one: put the cast on a name, or
write `x!` for a lookup that cannot miss, `satisfies` for a value held to a
type, `literal({ ... })` (`src/literal.ts`) for a table that needs its literal
types. `tests/mutation-unmeasured.test.ts` fails a cast over anything else,
and the full run's `unmeasured` job does too (`scripts/mutation-unmeasured.mjs`;
ADR-0003, amended 2026-10-12).

A mutant's test files run the quickest first in a mutation run
(`vitest.mutation.config.ts`), since Stryker stops at the first test that
fails. A static mutant that survives or times out still runs them all, so a
second added to the suite is a second for each of those in every run.

Vitest is on 5. ADR-0003 held it on 4 while Stryker's runner ran no test
against a mutant on 5, and its amendment of 2026-11-09 lifts the hold:
Stryker 10.1.1 reads vitest 5, and this repository's full sweep on 5 met
the conditions that spec-core had set for it
([ADR-0008 as it was then](https://github.com/spec-family/spec-core/blob/ad26cd8d38673a1e048352ea93a474b0866b6d7a/docs/adr/0008-toolchain.md#amended-2026-10-07-vitest-is-held-on-4-until-strykers-runner-reads-5)).
The order keeps its own record of the file that failed last
(`lastRun`), as vitest 5's cache does not, and the workers of a run share
it through a file in the sandbox, as they shared vitest 4's cache.

The score is reported, never a gate: there is no `break`. The coverage floors
in `vitest.config.ts` sit below the last measurement. They move up with the
measurement and never down to make a change pass.

Run a tool through `npm run <script>` or `npx --no-install <tool>`, never a
bare `npx <name>`: before `npm ci` that fetches whatever the registry has
under the name. `.npmrc` has npm stop there instead, and `tests/npm.test.ts`
holds both. One of the family's own tools takes its package's full name
(spec-core's
[full-package-names](https://github.com/spec-family/spec-core/blob/main/docs/rules/tool-releases.md#full-package-names)).

Every job names the image it runs on, never a `-latest` label, which GitHub
moves: the suite's matrix runs Ubuntu 24.04 and 26.04, and coverage, the
mutation runs and the release stay on `ubuntu-24.04`, where their numbers were
measured. `tests/runner-images.test.ts` fails a label that names no image
and a gate that leaves its own. spec-core's
[runner-images-named](https://github.com/spec-family/spec-core/blob/main/docs/rules/tests-and-toolchain.md#runner-images-named)
has the labels, and
[image-moves-on-purpose](https://github.com/spec-family/spec-core/blob/main/docs/rules/tests-and-toolchain.md#image-moves-on-purpose)
the steps that move one in the matrix.

## Testing

- **New behaviour needs a test that fails without it**, and a new heuristic a
  test for the case that must **not** match - those are the ones that matter.
- **Assert decisions, not shapes.** A test states behaviour a caller can
  observe, taken from the README, the reference, an ADR or a documented
  message. Padding the mutation score with assertions that restate the
  implementation is worse than a lower number.
- **A genuinely equivalent mutant gets no test** and a `mutation-equivalent`
  comment right above its line saying why, which the gate holds to the mutant
  it names.
- **A test that writes to disk uses `makeTempRepo`** from `tests/helpers.ts`,
  which makes its tree under `tests/fixtures/.tmp` in a directory named for
  the process, and never changes a shared fixture: Stryker runs one test file
  in several workers at once. A test that need not touch the disk reads an
  in-memory tree through `memoryIo`.
- **Some tests read the README and the reference.** The README is a front
  page, and the full reference is `docs/reference/`, which the package ships.
  `tests/package.test.ts` requires every link to a file the package does not
  ship to be an absolute GitHub URL, every link to a heading to find it, every
  page of the reference to be linked from the README, and every option
  `--help` names to have a row in `docs/reference/cli.md`, whose
  `--ignore-status` row `tests/spec-status.test.ts` reads. Fix the documents,
  not the test.

## Versions and releases

Versions follow spec-core's
[version-says-what-changes](https://github.com/spec-family/spec-core/blob/main/docs/rules/tool-releases.md#version-says-what-changes):
before 1.0, a minor for anything that can turn a passing run red or change what
a script reads, a patch for what reports less, crashes, performance and
documentation. A security fix is the exception: a patch of the latest minor,
even where a run that passed then fails, whose entry ends with an `Upgrading:`
line that says what can now fail. A change a user can see gets a
`CHANGELOG.md` entry under `## Unreleased`, a sentence or two with an
`Upgrading:` line under **Changed**, and an ADR amendment where the ADR records
the behaviour.

A release ([ADR-0019](docs/adr/0019-releases-are-staged-by-ci.md)):

1. Merge the pull requests, each with its changelog entries.
2. Run every mutant of main: dispatch `mutation.yml` there. Each undetected
   mutant `mutation-baseline.json` does not hold is killed, explained beside
   its line, or recorded from the run's `baseline.next.json`, in a pull
   request, before the release's; the release runs every mutant again and
   packs nothing until none is new.
3. Open the release pull request, `release: <x.y.z>`, from a branch
   `release-<x.y.z>`: the version (in `package.json`, `package-lock.json` and
   twice in `server.json`), `## Unreleased` renamed, and the full run's
   figures in the README and in a new section of ADR-0003. The maintainer merges it once
   `all green` passes: main's ruleset takes no direct push (since 2026-11-12).
4. Tag the merge commit `v<x.y.z>`, annotated, and push the tag. CI stages
   the version on npm with provenance.
5. The maintainer approves it with a second factor.
6. Once npm serves it, the maintainer dispatches `mcp-registry.yml` from main
   with the version, which lists the MCP server in the official MCP Registry
   (`gh workflow run mcp-registry.yml --ref main -f version=<x.y.z>`).

Merging, tagging, approving and listing are the maintainer's calls. Never run
`npm publish`: `prepublishOnly` refuses outside GitHub Actions.

## Prose

Comments explain *why*, never *what*. If a comment restates the line below it,
delete one of them. No exclamation marks, no hedging, no apologising for the
code. The same goes for diagnostics, hints and commit bodies. Commit subjects
follow the history: `fix: ...`, `feat: ...`, `docs: ...`, `test: ...`,
`ci: ...`, `release: <x.y.z>`.
