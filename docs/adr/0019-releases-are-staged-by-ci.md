# ADR-0019: A release is a tag on main, staged by CI and approved by a person

## Status

Accepted (2026-09-30).

## Context

spec-guard runs inside other repositories' pipelines and decides whether their
build fails. A bad version of it is installed once and then not looked at, which
is what makes it useful and what makes a bad release expensive.

Up to 0.11.0 a release was `npm publish` from a workstation: the registry got
whatever that machine had built, authorised by a credential in a keychain.
0.12.0 was the first version staged from a tag by `release.yml`, through npm's
trusted publishing, and every version since has gone out that way. The flow
around the workflow was never written down as a decision. The README's
Releasing section described the workflow, and said to run `npm version minor`
and push with `--follow-tags`, which does not make the commit every release
since 0.12.0 has had: `release: <x.y.z>`, carrying the changelog's heading and
the mutation sweep's figures with the version. The README also promised that
each release replays the mutation survivors its own code added, without saying
where in the flow that happens. An outside
review of 2026-09-29 found no release ADR here, where each sibling has one:
spec-brief's ADR-0010, spec-graph's ADR-0021 and spec-harness's ADR-0011.

This records the flow the releases since 0.12.0 have followed, so that it is
written where the other decisions are, and moves the contributor's steps from
the README, which the package ships, to `CONTRIBUTING.md`, which it does not.

## Decision

**A release is a `v*` tag on a commit of main, and CI stages it.** Nothing is
published from a workstation, and there is no npm token in the repository or in
its secrets. `prepublishOnly` refuses `npm publish` anywhere but GitHub Actions.

### What a release carries, and its version

Releases are batched: one per round of work, carrying everything the round
merged. The version is decided by spec-core's
[ADR-0009](https://github.com/spec-family/spec-core/blob/ad26cd8d38673a1e048352ea93a474b0866b6d7a/docs/adr/0009-versions-before-1-0.md):
a minor for anything that can turn a passing run red or change what a script
reads, a patch for what reports less, crashes, performance and documentation.

*Amended 2026-12-24.* A security fix is the exception, as ADR-0009 of
spec-core has it since that day: it goes out as a patch of the latest minor even
where a run that passed then fails, and its entry ends with an `Upgrading:` line
that says what can now fail. So a patch can turn a passing run red for a
security fix, and for nothing else.

### Before the tag: main's full sweep

A pull request's mutation run is incremental, and a verdict built on a cache is
not the measurement ([ADR-0003](0003-mutation-testing.md)). So a release waits
for the full sweep that the last merge started on main, and compares its
survivors with the last release's, recorded in ADR-0003's newest release
section. Each new survivor is killed by a test, deleted with the code that
decides nothing, or shown equivalent - a comment beside the code says why, and
ADR-0003 records the evidence. A change to `src/` beyond such a comment is a
pull request of its own, and the release waits for the sweep after it.

This is where the promise the README makes is kept: every survivor a release
adds is replayed before it ships.

### The release commit

On main, one commit, `release: <x.y.z>`:

- the version in `package.json` and `package-lock.json`
  (`npm version <x.y.z> --no-git-tag-version`);
- `## Unreleased` in `CHANGELOG.md` renamed `## <x.y.z>`;
- the sweep's figures in the README's line under "spec-guard checks itself",
  and a section `### <x.y.z>: ...` in ADR-0003, above the last release's;
- any comment an equivalent survivor needs, and nothing else under `src/`.

Its message gives the sweep - the commit it measured, the score, the mutants
and the survivors - and what was done about each new survivor.

### The tag, and what CI does with it

An annotated tag, `v<x.y.z>`, on the release commit, pushed with it. A
`Release tags` ruleset lets only repository administrators create, move or
delete a `v*` tag, because pushing one is the release.

`.github/workflows/release.yml` runs two jobs:

1. **`verify`**, with read access alone: the tagged commit must be on main,
   and the tag, `package.json` and a `## <version>` heading in `CHANGELOG.md`
   must agree; then type checking, the build, the suite and this repository's
   own specs, since a tag push does not run CI; then `npm pack`, with the
   tarball's file list and SHA-256 in the log. `npm ci`, the build and the
   suite run here, where there is no token to take.
2. **`publish`**, the one job with `id-token: write`, in the `npm` environment,
   which accepts deployments only from main and `v*` tags. It checks nothing
   out and installs no dependencies: it installs an npm new enough to stage
   (11.15 or later, inside 11.x) and runs `npm stage publish --provenance` on
   the tarball `verify` packed, so what reaches the registry is the artifact
   the tests ran against. npmjs.com accepts the job's OIDC token only for this
   repository, this workflow and this environment.

### A person publishes

A staged version is visible to maintainers and installable by nobody. The
maintainer reads it and approves it with a second factor - `npm stage list
@spec-family/spec-guard`, `npm stage view <id>`, `npm stage approve <id>` - or
discards it with `npm stage reject <id>`, after which the tag can be deleted
and remade. CI can build a release; it cannot decide to publish one.

Run by hand from main with `dry_run` on, the workflow verifies, packs and hands
the tarball to npm without spending a version number. It stops at the
registry's version check, since main's version is already published, and it
cannot try the OIDC exchange, which happens only on a publish that intends to
write.

*Amended 2026-10-01.* Every action in the release, in CI and in the mutation
sweep is pinned to a commit with its tag beside it, as in the siblings: a tag
can be moved and a commit cannot, and a moved `setup-node` tag would have run
in the job that holds the OIDC token. No checkout keeps its token in
`.git/config`, so `npm ci` and the suite in `verify` have none to read, and
`verify` restores no dependency cache, because other runs write it and the
tarball comes from the lockfile and the registry alone. `publish` installs npm
at an exact version, 11.20.0, the one every staged release so far has used,
rather than the newest 11.x: a range would bring a version published an hour
earlier into the one job that can stage, past the cooldown Dependabot holds
every other dependency to. Moving it is an edit made on purpose.

*Amended 2026-10-07.* `verify` checks that the tagged commit is on main, as
spec-brief's, spec-graph's and spec-harness's release workflows do: it checks
out all of history and stops, before `npm ci`, unless `origin/main` has the
commit. This record said the workflow left that to the `Release tags` ruleset
and to the release commit being made on main. The ruleset says who may push a
`v*` tag, not which commit it names, and the `npm` environment takes any
`v*` tag, so a tag on a commit of a branch nobody reviewed would have been
verified, packed and staged. A dry run from a branch makes the same check and
goes on, since it stages nothing; a check that cannot be made, for want of
history or of `origin/main`, stops a rehearsal as it stops a release.

*Amended 2026-10-07.* The workflows ask of npm only what npm 10, 11 and 12
all do. `verify`, CI and the mutation sweep install with
`npm ci --ignore-scripts`. npm 12 runs a dependency's install script only
where `allowScripts` in `package.json` names the package, npm 10 and 11 run
every one unless told not to, and nothing in the lockfile needs one, so the
flag gives the three one reading: a development dependency runs in CI when
the build or the suite loads it, and not by being installed. This record
said a postinstall downloads a ripgrep binary in `verify`. `@vscode/ripgrep`
has carried its binary in a package for each platform, and no install script,
since 1.18.0, the oldest version this repository has installed.
`tests/npm.test.ts` holds the flag, and that no workflow passes npm a flag
the three do not all define, which npm 12 refuses, or reads `npm pack --json`,
whose shape npm 12 changed: `verify` takes the tarball from the directory it
packs into, as it always has. `publish` installs npm 11.20.0 as before.

*Amended 2026-10-07.* A dry run can try another npm without the pin moving.
Until now the only way to run the release under an npm other than 11.20.0 was
to move the pin on main, for every tag after it as well. A dispatch takes a
second input, `npm_version`, and `publish` installs that version where a
release installs the pin:

```bash
gh workflow run release.yml --ref main                         # the pin
gh workflow run release.yml --ref main -f npm_version=12.2.0   # a candidate
```

The input is read by a dry run alone. A tag has no inputs, and the step
installs the pin for a tag whatever its environment holds; a dispatch with
`dry_run` off, which stages, stops there unless it names the pin. The input is
text nobody vouched for, so it reaches the step through `env` and is never
written into the script, and nothing is installed unless it is one exact
version, three numbers and two dots - no range, dist-tag, address or path for
npm to resolve - and no older than 11.15.0. The npm that then answers
`npm --version` must be the one named, and the run says which npm it used and
whether that is the pin. A candidate runs in the one job that can stage, so it
is chosen as the pin is: a version that has been out long enough to trust.

This record said a dry run cannot try the OIDC exchange, which happens only on
a publish that intends to write. npm 11.20.0 and 12.2.0 both ask npmjs.com to
trade the run's identity for a token before `--dry-run` holds anything back -
`lib/commands/publish.js` calls the exchange ahead of its dry-run branch - and
report how it went at `--loglevel verbose` and at no quieter level. That is
read in their source; a dry run's log is where it is seen, so the dry run now
passes `--loglevel verbose`. It ends where it did: the version check it stops
at is npm's own, made after it has read the tarball and tried the exchange.

A dry run under an npm shows that it installs over the one Node 24 carries,
that it takes the command line the release passes, where npm 12 refuses a flag
it does not define, that it reads the tarball, and, on the lines that start
`npm verbose oidc`, whether npmjs.com gave this workflow a token. It does not
show that a release works. `--dry-run` signs nothing and uploads nothing: no
provenance statement is made, nothing goes to Sigstore or to the staging
endpoint, and whether the token may stage is never asked. spec-brief's and
spec-graph's first tags passed every step before the upload and were refused
there. The first tag after the pin moves is the first time that npm signs and
uploads. `tests/npm.test.ts` runs the step's script, on Linux where the
workflow runs it, against a stand-in for npm: the pin for a tag whatever the
run is handed and for a dispatch that stages, the version a dry run names, and
nothing installed for any other text; and it holds that the input is written
into no script.

**What the first dry runs showed.** On 2026-10-07 two dry runs dispatched from
main read as the source said. Run 37598036257, under the pin, and run
37598304614, under 12.2.0, each had `POST 201` from the exchange and
`npm verbose oidc Successfully retrieved and set token`, and each ended at
npm's version check on 0.19.0; 12.2.0 refused no flag. So npmjs.com does
give a dry run dispatched from main a token, and the two npms agree as far as
a dry run goes, which is not as far as signing or uploading.

*Amended 2026-10-26.* From 0.30.0 the package is `@spec-family/spec-guard`,
published from the repository `spec-family/spec-guard`: that day the family
moved to a GitHub organization and an npm scope of its own, and its versions
go on under the new names (spec-core's
[ADR-0005](https://github.com/spec-family/spec-core/blob/ad26cd8d38673a1e048352ea93a474b0866b6d7a/docs/adr/0005-the-family-contract.md#names),
amended 2026-10-26). 0.1.0 to 0.29.0 were published as
`@descent-vtt/spec-guard` from `DescentVTT/spec-guard`, and keep that name
on the registry. The new package has a trusted publisher of its own on
npmjs.com, for the repository `spec-family/spec-guard`, the workflow
`release.yml` and the `npm` environment; `package.json` names that
repository, and the commands under *A person publishes* above name the new
package, as the summary a staged release ends with does.

*Amended 2026-11-10.* A release makes its GitHub release, as spec-graph's
does: a last job, `github-release`, runs on a tag once the version is
staged, and makes the release of the tag with the changelog's section as
its notes and the tarball `verify` packed as its asset, the one artifact
npm was handed. A dry run makes none, and a stage that fails leaves none
behind it. The job alone may write to the repository, and only to make the
release. The versions before it, 0.30.0 to 0.33.1, have none: their tags
and the registry carry them, and this repository's changelog their notes.

*Amended 2026-11-11.* A release is listed in the official MCP Registry once
npm serves it, so that a client that reads the registry finds
`spec-guard mcp` there. The registry keeps metadata and no package: it lists
a `server.json`, and reads the package from npm at the version that file
names, accepting it only where the package's `package.json` names the
server as its `mcpName`. So `package.json` carries
`"mcpName": "io.github.spec-family/spec-guard"`, in the namespace GitHub's
sign-in grants the organization, and `server.json`, at the root and outside
the package, names the server, a description in the registry's hundred
characters, the repository with its id on GitHub, and the package on npm at
the version, run with `mcp` over stdio. A client starts it with no `--spec`
and no `--root`: the server takes its specs from the project's configuration
or `docs/**/*.md`, under the directory the client starts it in, and an
optional argument a client left empty would be refused.

`server.json` names the version twice, for the server and for its package,
and the release commit moves both with `package.json`'s. Two checks hold
them together: `tests/mcp-registry.test.ts` fails any change where the three
disagree, and `verify` refuses a tag whose `server.json` names another
version, before `npm ci`.

The listing cannot be a job of `release.yml`. The registry refuses a version
npm does not serve, and a staged version is served to nobody until the
maintainer approves it on npmjs.com, which GitHub never hears of. So
`.github/workflows/mcp-registry.yml` is dispatched by hand, from main, with
the version, once the approval is done:

```bash
gh workflow run mcp-registry.yml --ref main -f version=<x.y.z>
```

It runs one job. It refuses a run from another ref and a version that is
not three numbers, checks out the version's tag, and stops unless
`server.json`'s two versions and `package.json`'s name it, `server.json`
lists this package on npm alone, `package.json`'s `mcpName` is
`server.json`'s name, and npm serves the version with that `mcpName`: the
request the registry makes, made first, so that a run before the approval
says so. Then it downloads `mcp-publisher` v1.8.7 from the registry's GitHub
release and checks the archive against the SHA-256 written in the workflow
before opening it, the one the release's checksums file and GitHub's digest
of the asset both gave on 2026-11-11. That version was the newest that had
been out a week then, the cooldown Dependabot holds a patch to, and moving
it is an edit of the version and the hash together, since Dependabot cannot
see them. The registry's own example verifies the archive's Sigstore bundle
with cosign instead; a hash written here names the bytes, and needs no
other action in the job that holds the token. `mcp-publisher login
github-oidc` trades the token GitHub mints for the run, the job's
`id-token: write`, for a registry token, so there is no secret to keep, and
`mcp-publisher publish` lists `server.json`.

The registry grants a GitHub OIDC token `io.github.<repository_owner>/*`,
as its handler reads (`internal/api/handlers/v0/auth/github_oidc.go`, the
same at v1.8.7 and on its main branch on 2026-11-11), and its
authentication page names GitHub Actions' OIDC as one of the two ways to
publish under an organization's namespace, where the device flow cannot.
Nothing in that grant reads the repository, the workflow or the ref, so a
run of any workflow in any of the organization's repositories may publish
under `io.github.spec-family/*`: who can list a server there is who can push
a workflow to one of them. A token minted for this workflow cannot stage a
package, since npm's trusted publisher takes `release.yml` in the `npm`
environment alone. The listing of 0.33.2 is the first time the registry is
asked; were it to refuse the namespace, the other way it documents is a
personal access token of an organization owner that may read the
organization's members, kept as a secret of a protected environment, and
that is the maintainer's decision.

## Consequences

- The README says what spec-guard does and ships in the package; how it is
  built, measured and released is in `CONTRIBUTING.md`, which links here.
- A release takes as long as main's full sweep, about twenty minutes in eight
  shards, plus whatever its new survivors need.
- Every version from 0.12.0 carries a provenance attestation naming the
  repository, the commit and the run that built it; the versions before it do
  not, and never will.
- `release.yml` makes a GitHub release from 0.33.2 on (amended 2026-11-10);
  the versions before it have none. Until 2026-10-07 it did not check that
  the tagged commit is on main.
- From 0.33.2 a release is listed in the official MCP Registry by a second
  workflow the maintainer dispatches after the approval (amended
  2026-11-11). A version whose listing was not dispatched is on npm and not
  in the registry, and the versions before 0.33.2 are not listed: their
  `package.json` has no `mcpName`.

## Alternatives considered

**`npm version` and `git push --follow-tags`**, as the README said. It makes
the version commit and the tag in one step, and leaves out the two things the
release commit is for: the sweep's figures and the survivors' replay. It also
names the commit after the version alone, where every release since 0.5.1 is a
commit named `release: <x.y.z>`.

**A required reviewer on the `npm` environment.** Staging already waits for
the maintainer's second factor, and the people who could review a deployment
are the people who can push a `v*` tag. A second gate held by the same person
adds a click, not a check.

**The mutation sweep as a job in `release.yml`.** It would sweep again a
commit whose source differs from the one main swept by comments at most, and
put about twenty minutes and eight runners between a tag and the registry, to
measure what the release commit already records.

**Publishing when a version bump merges to main.** It removes the tag, and with
it the moment somebody says that this commit is the release. The workflow's
checks, the ruleset and every release so far are keyed on the tag.

## Amended 2026-11-12: the release commit is a pull request, and the release runs CI

Since 2026-11-12 main's ruleset takes a change only through a pull request
whose `all green` check passed, so the release commit can no longer be pushed
to main. The 0.34.0 release commit was, and main went red on it. The release
is now a pull request: a branch `release-<x.y.z>` cut from main, with the one
commit `release: <x.y.z>` that "The release commit" above describes; its
checks run as every pull request's do; the maintainer merges it; and the
annotated tag `v<x.y.z>` goes on the merge commit, as spec-brief, spec-graph
and spec-harness tag theirs. The tag is still the moment somebody says this
commit is the release.

`release.yml` now runs three jobs before `publish`. `check` reads the commit
and the version, as `verify` did first, before anything of the commit is
installed. `ci` is `ci.yml`, called on the tagged commit, which now takes
`workflow_call`: every leg of the matrix, where `verify` ran the suite on one,
and the repository's own ADRs, `prove` and `cites`, which `verify` did not
run. A tag push runs no CI, and main's CI is cancelled by a newer push, so a
tagged commit may never have finished one. `verify` then builds and packs, as
before. A called workflow is handed no more than its caller grants, so the
`ci` job grants `security-events: write` for ci.yml's code scanning upload,
and ci.yml's concurrency group names the workflow, which is the caller's when
called, so a push to main cannot cancel a release's CI. The mutation sweep is
not called here, as spec-brief's release calls its: step 2 above waits for
main's full sweep before the release pull request is opened.

Called from another workflow, `github` is the caller's context, so the event
ci.yml's matrix reads is the release's own, the tag's push or a dispatch, and
neither narrows it to a pull request's three legs. `ci` fails when any job of
ci.yml does, since its `all green` needs every one, and `verify` and
`publish` wait on it with no condition that runs them after a failure.
`tests/release-ci.test.ts` holds all three.

## Amended 2026-12-06: the release runs every mutant

The release waits for every mutant now. Its `sweep` job runs the tagged
commit's mutants through `mutation.yml` and spec-core's workflow, after
`check`, since the run installs and runs the commit's code, and `verify`
needs it: nothing is packed from a commit with an undetected mutant
`mutation-baseline.json` does not hold (spec-core's
[ADR-0010](https://github.com/spec-family/spec-core/blob/ad26cd8d38673a1e048352ea93a474b0866b6d7a/docs/adr/0010-the-family-mutation-gate.md);
[ADR-0003](0003-mutation-testing.md), amended 2026-12-06).

"Before the tag: main's full sweep" above waited for a sweep that main no
longer runs: no push to main runs a mutant, and a pull request's gate runs
those of the lines it changes. Step 2 is now a full run dispatched on main,
whose new undetected mutants are killed, explained beside their line or
recorded in the baseline, in a pull request before the release's. The
alternative this record turned down, "the mutation sweep as a job in
`release.yml`", was turned down as measuring again what the release commit
recorded, a score that moved with the runner. The record holds mutants, by
file, mutator, text and replacement, and a run either finds one it does not
hold or does not; a Timeout of Stryker's clock, the verdict a runner moves,
is undetected there, never a kill. A dry run runs every mutant too. No push
of a tag runs the mutants any more.

## Amended 2026-12-06: the release reads main's CI

The `ci` job no longer calls `ci.yml`. It reads main's run of `ci.yml` for
the commit being published, matched by the commit's SHA and the event
`push` on main, never the newest run nor one started by hand: it waits
while that run is running, passes when it passed, and fails when it was
cancelled or failed, saying to re-run that run (Actions, CI, the run,
Re-run jobs) and then this job. Nothing runs CI again in its place. A run
that is not listed at all is waited on for ten minutes first, since a tag
pushed as soon as its commit reaches main can come before GitHub makes the
run or lists it; then the job fails too.

The amendment of 2026-11-12 called `ci.yml` because main's CI could be
cancelled by a newer push, so a tagged commit could have no run that
finished. `ci.yml` now has a concurrency group of its own commit for a push
to main or a run by hand, and cancels nothing there; a pull request's newer
run still cancels its older one. So every commit main was pushed to has a
run of all twelve legs, and the release reads it rather than run the twelve
again, macOS's among them. `ci.yml` takes no `workflow_call`. The job
names `actions: read` alone and checks nothing out, and it still waits for
`check`, so a tag off main fails at once. A dry run dispatched from a
branch fails at `ci`: a branch's commit has no push run on main.
