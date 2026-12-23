# ADR-0007: One scope, and no silent skips

## Status

Accepted (0.4.0).

## Context

An audit of 0.3.0 found that spec-guard would report a clean pass on a
repository that contained the forbidden symbol. Not by miscounting - the counts
were correct for the files it read - but by not reading the files.

The reproduction is worth writing down exactly, because the shape of it is the
whole argument. A tree with eight copies of one token:

| file | 0.3.0 scanner | 0.3.0 ripgrep |
| --- | --- | --- |
| `src/a.ts` | found | found |
| `ignored/c.ts` (in `.gitignore`) | found | **skipped** |
| `dist/d.ts` | **skipped** | found |
| `node_modules/pkg/e.ts` | **skipped** | found |
| `.github/workflows/ci.yml` | **skipped** | **skipped** |
| `.husky/pre-commit` | **skipped** | **skipped** |
| `.hidden.ts` | **skipped** | **skipped** |
| `blob.dat` (binary) | **skipped** | **skipped** |
| **total** | **2** | **4** |

Two engines, one tree, two different answers, and both of them wrong. Nothing
in the output said so.

Four independent mechanisms produced that, and they had nothing in common
except the habit of skipping quietly:

1. **Hidden paths.** The walker skipped any name starting with `.`, and
   ripgrep skips hidden files unless told otherwise. `.github`, `.husky`,
   `.claude-rules` and `.agents` are where a modern repository keeps its CI,
   its hooks and its rules for coding agents. That is code, and it was
   invisible to both engines.
2. **A hardcoded name list.** The walker skipped seventeen directory names
   (`dist`, `build`, `coverage`, `.next`, ...). ripgrep skipped none of them.
3. **`.gitignore`.** ripgrep honoured it; the walker did not. Worse, ripgrep
   honours it *only inside a git repository*, so the same directory answered
   differently depending on whether a `.git` existed above it. The fixture for
   this ADR found four matches in one location and one in another, with
   identical contents.
4. **Binary files.** The scanner skipped anything with a NUL in its first 8KB.
   ripgrep reported matches in binaries. And because 0.3.0 routed ripgrep
   through the scanner whenever comments were classified, `comments="include"`
   - an attribute about *comments* - decided whether *binary files* were
   searched.

## Decision

### Scope is one policy, and both engines are driven by it

`src/scope.ts` owns the question "what may be looked at". The walker consults
it; the ripgrep argument list is generated from it. There is no second place
where a file can be dropped.

The default policy skips four names:

```
.git  .hg  .svn  node_modules
```

That is the whole list, and each entry earns its place by being somewhere a
match would mislead rather than inform. A version-control object store holds
compressed copies of code that was deleted on purpose - finding `LegacyThing`
there means the deletion worked. A dependency tree holds code written by
somebody else, against which your architecture rules do not apply.

Everything else is searched, including `dist`, `build`, `out`, `coverage` and
every dot-directory. The reasoning is asymmetric on purpose:

- scanning something you did not want costs a **visible** false failure, which
  a reader can diagnose in seconds and silence with `exclude`;
- skipping something you did want costs an **invisible** false pass, which is
  the defect this document exists to remove.

Between a false red and a false green, a guard dog takes the false red. The
tool cannot tell a `build/` of compiled output from a `build/` of build
scripts, and the honest response to not knowing is to look.

`--no-default-skips` removes even those four, for a run that must be certain.

### ripgrep stops having opinions

ripgrep's defaults are excellent for a developer grepping a checkout and wrong
for a rule about a repository. So they are switched off: `--hidden`,
`--no-ignore`, `--text`. The scope policy is then re-applied as explicit
`--glob '!name/'` exclusions, placed after the user's own globs because ripgrep
lets a later glob override an earlier one, and a policy skip must not be undone
by someone writing `glob="*.ts"`.

`--no-messages` was removed as well. It suppressed ripgrep's per-file errors,
which meant a file that could not be opened produced no match, no error, and no
way to tell it apart from a file that was read and found clean.

### ripgrep is a pre-filter, not a second implementation

The deeper problem was that the two engines were two implementations of the
same semantics, and the way to stop implementations diverging is to have one.

ripgrep now answers exactly one question - *which files under these targets
contain this text at all* - via `--files-with-matches`. Counting, comment
classification, binary detection, positions and the ledger all happen in the
scanner, for both engines. Parity stopped being something to test for and
became something the architecture makes true; the tests assert it anyway,
because a claim like that is worth checking.

This deleted more code than it added. The JSON event stream, its parser, the
byte-to-character column conversion, and the entire safe-batching apparatus
(`canBatchLiterals`, `shouldBatchPatterns`, `UnattributableBatch`) all existed
to make ripgrep's own counting trustworthy. As a pre-filter it does not count,
so overlapping patterns stop being delicate: a file included that turns out not
to match is free, because the scanner checks it again.

The cost is re-reading matching files. ADR-0006 measured that at roughly a
tenth over a single pass in the worst case a tree can produce - every file
matching - and nothing at all in the case this tool is for, where an absence
assertion matches nothing.

### Every skip is either requested or reported

Each file ends in one of three states:

- **inspected** - read and searched;
- **excluded** - the assertion's own `glob`/`exclude` said so, so the user
  already knows;
- **skipped** - spec-guard decided, and then says so.

Skips split by what they mean:

- **policy** (`.git`, `node_modules`): the same on every run, documented here
  and in `--help`. Not reported per-run, because a line that appears every time
  is a line nobody reads, and it would bury the ones that matter.
- **uncertainty** (`unreadable`, `binary`): a gap in the answer. Always
  reported, and `--strict` fails on them.

A binary file only reaches the ledger if it *contained* the symbol. One that
did not is not a gap - it was read and searched and found clean - and leaving
it out is also what keeps the two engines' ledgers identical, since ripgrep
only ever hands the scanner files that matched.

## Consequences

- **This is a breaking change to what "in scope" means.** A repository whose
  `dist/`, `coverage/` or `.github/` contains a symbol under an absence rule
  will start failing. That failure is the feature; the fix is `exclude`, and
  the CHANGELOG shows it.
- Runs are slower on repositories with large build output, because those files
  are now read. `exclude="dist coverage"` restores the old cost.
- `.gitignore` no longer affects results at all. A rule now means the same
  thing inside and outside a git repository.
- One traversal implementation, one binary rule, one counter. A divergence
  between the engines is now a bug in one place rather than a difference of
  opinion between two.

### A fourth one, found later

One divergence outlived this ADR by a release. The adaptive engine's small-tree
branch collected the walk's ledger and returned without it, so an unreadable
directory was reported on a large repository and not on a small one. It is fixed
and covered; ADR-0004 records how, and why no test had caught it.

The lesson is the one this document already argues, arriving from a new
direction: a ledger that is *produced* correctly is not the same as a ledger
that is *reported*, and only the second one is what a reader sees. Every path
that returns a `SearchResult` has to carry it, and "every path" now includes the
ones added for speed.

<!-- @assert-present file="src/scope.ts, tests/blind-spots.test.ts" reason="the policy and the regression tests for the defect it fixes" -->
<!-- @assert-count target="src/scope.ts" symbol="DEFAULT_SKIPPED_DIRECTORIES" min="1" reason="the policy list is named, not scattered" -->
<!-- @assert-absence target="src/engine.ts" symbol="--no-messages" reason="it hid the per-file errors that prove a file was unreadable" -->

## Amended 2026-09-30: what the batching guarded, and two more silent passes

The README's design notes, an index of these records since, held three things
this record did not.

**What the batching apparatus guarded.** Merging literals into one ripgrep
alternation can lose matches through containment (`Primary` and
`PrimaryButton`) and through dovetailing (`abc` and `cd` in `abcd`), so
spec-guard checked for both and fell back to separate passes. Since ripgrep
answers only which files contain the text, the scanner counts each pattern
separately over the shared file contents, and the checks went with the risk
they guarded. Assertions that share a target list still share one pass over the
tree.

**A missing `target` fails the run.** It used to warn and search what was left,
so an assertion pointed at a renamed directory searched nothing, found nothing
and reported success - the exact shape of a green check that verified nothing.
`--allow-missing-targets` restores the warning, for a repository where a path is
legitimately optional.

**An assertion that inspected no files fails.** It is the same defect as a
missing `target`, seen from a different angle: a rule whose scope is empty
passes forever and reads exactly like a rule that found nothing. Turning this
on found a vacuous assertion inside this repository's own test suite on the
first run. `allow-empty="true"` covers the honest case of a rule written before
the code it guards.

## Amended 2026-10-11: a spec pattern that matches no file

One silent pass was a level above the ones this record closes. A `target`
that is not there fails, and a scope that holds no file fails; a spec pattern
that matched no file, beside others that did, was dropped, and the rules of
its documents stopped running with the run still green. A renamed directory
of specs is how it is reached, the same rename that leaves a `target` behind.

It is refused now, by the command line, in a line that names the pattern;
`--allow-empty` is the request that makes it a skip somebody asked for, and a
watch session and the MCP server, which wait for files, say which pattern
they are waiting on. Each file ends in one of three states, and so does each
pattern: matched, allowed to match nothing, or refused by name.
[ADR-0014](0014-configuration-and-watch.md), amended the same day, has what
each command does and what is left.

## Amended 2026-10-19: `^` and `$` read a line, and ripgrep's list is never the shorter

A regex rule was matched against a file's whole text with `g` and `i` and
no `m`, so `^` and `$` met only the file's two ends. ripgrep, which only says
which files the scanner reads, could not change that: it named the file and
the scanner counted nothing in it. Measured through the launcher on 0.27.0,
`--engine js` and `--engine rg` alike, with ripgrep 15.0.0 from
`@vscode/ripgrep` given by `SPEC_GUARD_RG`: a workflow of four lines whose
fourth is `      - uses: actions/checkout@v4` passed
`symbol="^\s*-?\s*uses:"`, exit 0, and failed it with that line first.

The regex now has `m`, and `^` and `$` read a line. JavaScript's `m` reads
three lines that ripgrep does not, and each was a count the two engines did
not agree on, so the line is the one ripgrep reads with `--crlf`:

- **A line ends at LF, at CRLF and at a lone CR.** `m` alone put a line
  between the CR and the LF of each CRLF: `^` met each line of a CRLF file
  twice, `\s+$` matched on every line of one, and `^\s*uses:` after an empty
  line was placed a line early.
- **No line follows the last line end**, so an empty file holds none. `m`
  alone met one more at the end of every file that ends with a line end: `^`
  counted four lines in a file of three, and `^$` and `\s+$` matched there.
- **U+2028 and U+2029 end no line**, as they end none for ripgrep. With `m`
  alone `^uses:` after either was counted by `--engine js` in a file
  ripgrep never named, so `--engine rg` passed the rule: a false green.
- Lines are numbered at LF, here as in every report, so a file of lone CRs
  is one numbered line; `.` matches no line end and no separator, as
  JavaScript's does.

What ripgrep is asked changes with it, since a file its list leaves out is
one the scanner never reads, and a count it would have made is a pass:

- **`--crlf`.** Without it `$` met no line end before a CRLF and `^` none
  after a lone CR, and ripgrep left out the files the scanner counted in.
- **`--multiline`.** The scanner reads a file's whole text, so its match may
  cross a line end. `foo\s+bar` over two lines, which ripgrep line by line
  never matched, was counted by `--engine js` on 0.27.0 and passed under
  `--engine rg`. ripgrep's `--help` (15.0.0, read 2026-10-19) says it reads
  a file into memory only for a pattern that can match a line end; `\n`,
  which it refused, leaving the search to the scanner with a warning, it
  now reads.

Measured through the launcher, each rule over a file of its own, the count
and its lines. "`m` alone" is `m`, with ripgrep asked as now, and no line
taken out:

| Rule, file | 0.27.0, `--engine js` | 0.27.0, `--engine rg` | `m` alone | Now, both |
| --- | --- | --- | --- | --- |
| `^\s*-?\s*uses:`, `uses:` on line 4 of 4 | 0, exit 0 | 0, exit 0 | 1, both | 1, line 4 |
| `^uses:` on line 2, LF or CRLF | 0 | 0 | 1, both | 1, line 2 |
| `uses: a$` on line 2, CRLF | 0 | 0 | 1, both | 1, line 2 |
| `^uses:` after a lone CR | 0 | 0 | 1, both | 1 |
| `^uses:` after U+2028 or U+2029 | 0 | 0 | `js` 1, `rg` 0 | 0 |
| `^` over three lines, LF / CRLF | 1 / 1 | 1 / 1 | 4 / 7, both | 3 / 3 |
| `\s+$` over three lines with no blank, LF / CRLF | 1 / 1 | 0 / 1 | 1 / 3, both | 0 / 0 |
| `^$` over three lines, CRLF | 0 | 0 | `js` 4, `rg` 0 | 0 |
| `^$` over an empty file | 1 | 0 | `js` 1, `rg` 0 | 0 |
| `foo\s+bar` over two lines | 1 | 0 | 1, both | 1, line 1 |

The pull request has the 51 rows this is from; on each the two engines
now give one count on the same lines, and ripgrep's list held every file
the scanner counted in. Where the two still read a line differently,
ripgrep names more, never fewer: with `--multiline` its `$` also meets the
end of a file after its last line end, with `--crlf` it reads a line after
a last lone CR, and its `.` matches U+2028 and U+2029. Over 2,000 files of
12 KB, ripgrep took the same time with the two flags as without them,
within a busy machine's noise, but for `^\s*-?\s*uses:`: 85 ms against 78,
medians of ten taken in turn, while `node -e 0` took 753 ms.

`tests/line-anchors.test.ts` holds each line end in the scanner, and runs
one set of anchored rules over one tree through both engines, holding the
counts and the lines to those a reader sees. `prove` shows a regular
expression's maximum its text below a line of its own as well
([ADR-0016](0016-rules-seen-to-fail.md), amended the same day), so a
pattern whose `^` met only a file's start survives it.

What this leaves as it was:

- **A match may cross a line end**, as it always could. `\s` matches LF, so
  `\s+$` also meets a line followed by an empty one, and `^\s*uses:` after
  an empty line is placed on the empty line; `[ \t]+$` reads only the
  blanks a line ends with. ripgrep with `--multiline` places it the same.
- **The two regular expression dialects differ beyond line ends.**
  JavaScript's `\b`, `\w`, `\W` and `\d` are ASCII and its `\s` holds
  U+FEFF; ripgrep's are Unicode. Measured: `foo\b` over `fooé`, `\Wbar`
  over `ébar`, `a\sb` over `a`, U+FEFF, `b`, and `baz` with `regex="true"`
  and `word="true"` over `ébaz` are each counted by `--engine js` and
  passed by `--engine rg`, on 0.27.0 and now. A literal with `word="true"`
  agrees. This amendment decides nothing about it.

<!-- @assert-present file="tests/line-anchors.test.ts" reason="the line ends each engine reads, and one set of anchored rules run through both" -->
<!-- @assert-count target="src/engine.ts" symbol="'--multiline'," expected="1" reason="the scanner's match may cross a line end, so ripgrep's list must hold a file where one does" -->

## Amended 2026-10-19: another git work tree below the root is not this one

A linked worktree, which a desktop-app session makes under
`.claude/worktrees/<name>`, holds a `.git` file rather than a directory, so
the walk, which skips `.git` by name, read it as any other directory.
Measured through the launcher on 0.27.0, `--engine js` and `--engine rg`
alike, over a checkout holding a linked worktree at
`.claude/worktrees/feature`, a submodule's shape at `modules/sub` (a `.git`
file), a clone at `vendor/lib` (a `.git` directory with a `HEAD`) and a
`.git` directory with no `HEAD` at `fixtures/not-a-repo`:

| | 0.27.0 | Now |
| --- | --- | --- |
| `@assert-absence symbol="LegacyThing"`, over the root, `LegacyThing` only in the worktree | exit 1 | exit 0, and the three work trees named |
| `@assert-count target="." symbol="Marker"`, one `Marker` in each of the five | 5 files | 2: the checkout's and the one beside a `.git` with no `HEAD` |
| `cites`, a superseded ADR cited in the worktree and in the clone | 2 stale, exit 1 under `--strict`, two `.git` files counted as of no language | none, exit 0 under `--strict`, the three named |
| the spec pattern `**/*.md` | 4 specs, the worktree's two among them, each rule run twice | 2 |

- **A directory below where a walk starts that holds a `.git` file, or a
  `.git` directory with a `HEAD` in it, is not walked**: by a run, for
  every kind of rule, its spec patterns and `prove`; by `cites`; and by
  `impact`. A linked worktree and a submodule hold a `.git` file, and a
  clone a `.git` directory with a `HEAD`. Git takes a `.git` directory
  without one for no repository, and so is it taken here, and a link named
  `.git` is followed by neither engine.
- **Where a walk starts is walked as asked**: the root, so a root that is
  itself a linked worktree is read as before, its `.git` file with it; a
  target, so a rule can name another work tree, or a file in one; and a
  path given to `cites`.
- **A run says which it left out.** Each result carries them in `skipped`,
  with `reason: "worktree"`; the report says
  `3 other git work trees not read: ...` under a failure and under the
  passes; and an empty scope's failure names those its walk met, which is
  where a reader looks for the files it did not find. They are no gap, so
  `--strict` does not fail on them. `cites` names them as `workTrees`.
  None is named where the rule's own `exclude`, or for `cites` the
  project's, covers the work tree's `.git`: it was left out already.
- **`--no-default-skips` walks them**, as it walks `.git` and
  `node_modules`.
- **ripgrep finds them for itself**, so that the two engines leave out the
  same work trees and name them in the same order: `rg --files` lists each
  `.git` file and each `HEAD` in a `.git` directory below a target,
  entering a `.git` directory for its `HEAD` alone, side by side with the
  search, and the files the search names in a work tree a target's walk
  leaves out are set aside. Over 40,000 files in 4,040 directories the
  listing took 139 ms, a walk of spec-guard's own to find them 882 ms, and
  the search 1,389 ms, medians of ten taken in turn on a busy machine
  (`node -e 0` took 768 ms).
- `.gitignore` is still not read: what another work tree holds is left out
  because it is another checkout's, whatever an ignore file says.

What a run with `target="."` reads of this repository did not change.
Through a door that records every file read, in its main checkout, which
holds two test repositories in directories the project's `exclude` names,
and in a worktree with none, a run read the same 165 files before and after,
and `cites` the same 179.

Holding the two engines to one ledger over targets that overlap found that
ripgrep given `.` and `src` names a file in `src` under each, and the
scanner counted it twice; it is counted once, as the walk reads it.

What this leaves as it was:

- **`query` and the MCP server read no file**, so they cannot tell another
  work tree from a directory, and a rule over `.` is said to govern a path
  in one, which no run reads.
- **A `.git` file is taken at its name**, whatever it holds, and a `.git`
  directory whose `HEAD` cannot be read for what it is is taken for none, by
  both engines.

<!-- @assert-present file="tests/work-trees.test.ts" reason="the kinds of work tree, the walk and ripgrep leaving out the same ones, and what a run and cites say of them" -->
<!-- @assert-count target="src/engine.ts" symbol="buildListingArgs(" min="2" reason="ripgrep lists the other work trees itself, so the two engines leave out the same ones" -->

## Amended 2026-10-24: one dialect for a regex rule, and what ripgrep reads of a file

The amendment on `^` and `$` left one difference between the engines
standing, the two regular expression dialects beyond line ends, and decided
nothing about it. ripgrep only names the files the scanner reads, so where
the regex crate's reading of a pattern matched less than JavaScript's, a
file the scanner would have counted in was never read, and the rule passed
under `--engine rg`, and under `auto` past its budget. Measured through the
launcher on 0.28.0 (Node 24.22.1, ripgrep 15.0.0 from `@vscode/ripgrep`
given by `SPEC_GUARD_RG`), each rule over a file of its own: of 190 rules
the two dialects might read apart, 48 were counted by `--engine js` and
passed by `--engine rg`, `foo\b` over `fooé`, `\Wbar` over `ébar`, `a\sb`
over `a`, U+FEFF, `b`, and `baz` with `regex="true"` and `word="true"` over
`ébaz` among them. Of 2,500 rules made at random from classes, escapes,
groups and counts, over 70 sample files, 441 had ripgrep leave out a file
the scanner counted in.

### Two ways, measured

The regex crate's documentation (docs.rs, regex 1.13.1, its Syntax section,
read 2026-10-24) has `\w` as `\p{Alphabetic}`, `\p{M}`, `\d`, `\p{Pc}` and
`\p{Join_Control}`, `\d` as `\p{Nd}` and `\s` as `\p{White_Space}`, all
Unicode's by default, and `\b` as a `\w` on one side and none, or an end of
the text, on the other. `ripgrep --help` (15.0.0) says that `--no-unicode`
makes those classes and `\b` ASCII, `.` a byte and case folding ASCII, that
`-i` folds by Unicode's simple case folding, and that `-w` is
`\b{start-half}` and `\b{end-half}` round a pattern. JavaScript read `\w`,
`\b` and `\d` as ASCII and `\s` with U+FEFF and without NEL, and without
`u` or `v` a character is a UTF-16 unit to it.

- **ripgrep asked for ASCII**, with `--no-unicode`, and a literal's word
  boundary made ASCII as a regex's was: 20 of the 48 agreed, and 16 that had
  agreed came apart. Reading bytes, ripgrep's `.` and negated classes no
  longer matched `é`, so `a.b` over `aéb` and `x[^a]y` over `xéy` were
  counted and not named, and folding ASCII alone, it no longer matched `É`
  for `é` under `ignore-case`. And ripgrep has no way to read half a
  character: `^..$` over an emoji, two units to JavaScript, stayed counted
  and not named. 44 of the 190 split.
- **The scanner reads a rule as the crate does**: none of the 190 split,
  and ripgrep named the files the scanner counted in, and no other.

The second is taken: in it ripgrep's list is never the shorter, and a rule
means what ripgrep's documentation says its pattern means.

### The dialect

A regex rule is written in JavaScript's syntax, as before, and read in
JavaScript's `v` mode, with the crate's meaning wherever the two dialects
give the same text two (`src/dialect.ts`):

- **A character is a code point**, and `ignore-case` folds by Unicode's
  simple case folding: `k` matches the Kelvin sign and `s` matches `ſ`.
- **`\w`, `\d`, `\s`, their negations, `\b` and `\B` are the crate's**, in a
  class as well as outside one. `\w` holds `é`, a combining mark, ZWJ, `‿`,
  `٣` and `Ⓐ`, and not `²`; `\d` holds `٣`; `\s` holds NEL and not U+FEFF;
  `\b` meets no boundary between `o` and `é`.
- **`word="true"` is the boundary `-w` puts round a pattern**, for a literal
  and a regex alike: no word character, that `\w`, just before the match or
  just after it. A literal's was `\p{L}`, `\p{N}` and `_`, which holds no
  mark, ZWJ, `‿` or `Ⓐ` and holds `²`, and a regex's was ASCII.
- **What the crate reads and JavaScript read otherwise is refused**, as an
  invalid directive whose line names it, since one engine would count what
  the other never named: `\A`, `\z`, `\<`, `\>`, `\b{...}`, `\a`, `\x{...}`,
  `\U`, `\pL` and `\PL`, a `[` in a class (to the crate a class inside it,
  `[[:alpha:]]` among them), `&&`, `--` and `~~` in a class, `[]` or `[^]`
  before a `]` the crate takes into that class, and a count with blanks in
  it, `{2, 3}`, which ripgrep reads as a count (measured; its documentation
  does not say).
- **What JavaScript read as itself without `v` is kept as itself**, where
  `v` refuses it: an escaped sign such as `\-`, `\#` or `\ `, a lone `]` or
  `}`, a `{` that is no count, and a `-` beside a class escape in a class,
  as in `[\w-.]`. The crate reads the escaped signs and the lone brackets
  alike; the others it refuses, and the scanner answers those alone, as it
  did.
- **What only JavaScript reads is the scanner's alone**, as before: a
  look-around, a back-reference, `\cX`. ripgrep refuses the pattern, and the
  scanner answers the search with a warning (ADR-0004, amended 2026-10-09).
  What `v` refuses besides is refused in its own words, under the rule's
  pattern: an escaped letter neither dialect gives a meaning, `\e` or `\h`,
  which JavaScript read as the letter; an escaped character outside ASCII;
  an octal escape; a back-reference to a group that is not there.

### What ripgrep reads of a file, and where no match is

Holding the two to one answer over random rules found three more places
where the scanner counted what ripgrep did not name, none of them in a
pattern's dialect:

- **A byte order mark.** By default ripgrep takes a UTF-8 one off a file's
  start, so a literal rule against the mark was counted by the scanner in a
  file ripgrep never named, on 0.28.0 as well, and `\S\S` over the mark and
  a `-` would have been, read as the crate reads `\S`. It is asked with
  `--encoding=none`, under which its `--help` says it searches a file's raw
  bytes, a mark included, as the scanner reads them. A UTF-16 file, which
  it read as the text it encodes, it reads as bytes too, as the scanner
  always did.
- **After a file's last line end.** No line follows it (the amendment on
  `^` and `$`), and ripgrep names no file for an empty match there: `\B`
  over `a` and an LF, `x*` over an empty file. The scanner counts none
  there either.
- **Between the two units of a character outside the Basic Multilingual
  Plane.** Where a match fails at such a character, V8 tries the next unit
  before the next character, and a look-behind over a class that holds such
  characters meets an empty match there: the boundaries of `\b` and of
  `word="true"` are such look-behinds, so that read so, `\B` over `x😀y`
  counted one. The scanner counts no match that starts inside a character,
  and steps past an empty match by a character: one unit on, V8 moved the
  index back to the character's start and met the same match again, and the
  scan never came back.

### Measured

Through the launcher, each rule over a file of its own, the count on the
engine named or on both; the pull request has the 206 rows this is from:

| Rule, file | 0.28.0, `js` | 0.28.0, `rg` | ripgrep asked for ASCII | Now, both |
| --- | --- | --- | --- | --- |
| `foo\b` over `fooé` | 1 | 0 | 1 | 0 |
| `\Wbar` over `ébar` | 1 | 0 | 1 | 0 |
| `a\sb` over `a`, U+FEFF, `b` | 1 | 0 | js 1, rg 0 | 0 |
| `baz`, regex, `word="true"`, over `ébaz` | 1 | 0 | 1 | 0 |
| `x\wy` over `xéy` | 0 | 0 | 0 | 1 |
| `a\Db` over `a٣b` | 1 | 0 | js 1, rg 0 | 0 |
| `a\Sb` over `a`, NEL, `b` | 1 | 0 | js 1, rg 0 | 0 |
| `a\sb` over `a`, NBSP, `b` | 1 | 1 | js 1, rg 0 | 1 |
| `x[^\w]y` over `xéy` | 1 | 0 | js 1, rg 0 | 0 |
| `foo`, literal, `word="true"`, over `foo` and U+0301 | 1 | 0 | 1 | 0 |
| the same over `éfoo` | 0 | 0 | 1 | 0 |
| the same over `foo²` | 0 | 0 | 1 | 1 |
| `^..$` over an emoji | 1 | 0 | js 1, rg 0 | 0 |
| `a.b` over `aéb` | 1 | 1 | js 1, rg 0 | 1 |
| `x[^a-z]y`, `ignore-case`, over the Kelvin sign | 1 | 0 | js 1, rg 0 | 0 |
| `xky`, `ignore-case`, over the Kelvin sign | 0 | 0 | 0 | 1 |
| `xéy`, literal, `ignore-case`, over `xÉy` | 1 | 1 | js 1, rg 0 | 1 |
| `x\p{L}y` over `xp{L}y` | 1 | 0 | 1 | 0 |
| `x\Ay` over `xAy` | 1 | 0 | js 1, rg 0 | refused |
| `[[:alpha:]]` over `:]` | 1 | 0 | js 1, rg 0 | refused |
| `x[a&&b]y` over `x&y` | 1 | 0 | js 1, rg 0 | refused |
| `x[\w-.]y` over `xéy`, which ripgrep refuses | 0 | 0 (the scanner alone) | 0 | 1 |
| `\[TODO]` over `[TODO]` | 1 | 1 | 1 | 1 |
| U+FEFF, literal, over a file that starts with it | 1 | 0 |  | 1 |
| `\S\S` over a byte order mark and `-` | 0 | 0 |  | 1 |
| `\B` over `a` and an LF | 1 | 0 |  | 0 |
| `x*` over an empty file | 1 | 0 |  | 0 |
| `[^\x00-\x7F]` over a Latin-1 `é` | 1 | 0 |  | js 1, rg 0 |

Of the 2,500 random rules, ripgrep's list now leaves out no file the
scanner counts in, and for 10 it names a file the scanner counts nothing
in: with `--multiline` its `$` meets the end of a file after its last line
end, as the amendment on `^` and `$` has it, and so does its `^`, which
costs a read and no count. On 0.28.0 those were 441 and 546.

Over 2,000 files of 12 KB, six rules each (a literal and a regex with
`word="true"`, `\bTODO\b`, `\w+Servic\b`, `^\s*require\(` and
`[^\x00-\x7F]{3}`), the scanner took 2,404 ms against 0.28.0's 2,050, and
ripgrep 1,361 against 1,311, medians of ten taken in turn while `node -e 0`
took 78 ms. The Unicode classes and the boundaries' look-arounds are what
the scanner pays for.

`tests/dialect.test.ts` holds each class, boundary, fold, step and refusal
in the scanner, and holds the two engines to the same places for 26 rules
over 20 sample files, each rule asked of each engine alone, so that no
other rule's match names a file to ripgrep. The 113 rules this
repository's own specs held pass as they did. The column for ripgrep asked
for ASCII was measured for the rules of the dialect only.

What this leaves as it was:

- **A file that is not UTF-8.** The scanner reads a byte that is no UTF-8 as
  U+FFFD, and ripgrep's `.` and negated classes match no such byte: `x.y`
  over a Latin-1 `xéy`, and `[^\x00-\x7F]` over a Latin-1 `é`, are counted
  and not named. ripgrep's `-E utf-8` would read such a byte as U+FFFD too,
  and would take a byte order mark off again; none of its encodings reads
  both as the scanner does. It is not decided here.
- **Unicode's version.** Node 24.22.1 reads Unicode 17.0 and Node 22.16.0
  reads 16.0. ripgrep 15.0.0 reads U+10940, a letter Unicode 17.0 added, as
  no word character, where the scanner on Node 24 reads it as one: `a\wb`
  over it is counted and not named there. A character older than both
  versions is read alike.
- **A modifier group, `(?i:...)`,** is read by Node 23 and later and refused
  by Node 22, so a rule that holds one is an invalid directive on one and
  read on the other.

<!-- @assert-present file="src/dialect.ts, tests/dialect.test.ts" reason="one reading of a regex rule, and the two engines held to it" -->
<!-- @assert-count target="src/engine.ts" symbol="'--encoding=none'," expected="1" reason="ripgrep reads a file's bytes as the scanner does, a byte order mark among them" -->

## Amended 2026-11-08: a byte that is no UTF-8, a group with flags, and Unicode's version

The amendment of 2026-10-24 left three differences between the engines
undecided. The maintainer decided the first on 2026-11-08: ripgrep's reading
is the reference.

### A byte that is no UTF-8

ripgrep reads a file's bytes (`--encoding=none`), and the regex crate's `.`,
its classes and their negations match only a character's UTF-8, so no such
class matches a byte that is not part of one. The scanner decoded a file
with Node's decoder, which reads each such byte as U+FFFD, and U+FFFD is a
character every negated class matches: `x.y` over a Latin-1 `xéy` was
counted by `--engine js` in a file `--engine rg` never named.

The scanner now reads such a byte as ripgrep does (`readBytes` in
`src/dialect.ts`). Each byte outside a well-formed sequence, by Unicode's
table of them (chapter 3, table 3-7), is read as a lone surrogate, which no
text decoded from UTF-8 holds, and every class a rule is read into leaves
those out: `.`, a class in brackets and its negation, `\W`, `\D`, `\S`,
`\p{...}` and `\P{...}`. A file of UTF-8 is decoded as before. A boundary
reads such a byte as the crate does: no word character to `\b`, and no place
for `\B` or for the half boundaries `word="true"` puts round a pattern,
which the crate meets only between characters it can read on both sides.
A line end is not one. U+FFFD written in UTF-8 is a character, as it is to
ripgrep. A UTF-16 escape for half a character, `\uD800` or `\u{DC00}`, which
ripgrep refuses and which could match nothing but such a byte, is refused
naming it, and so is the first of two halves in a row, `\uD83D\uDE00`,
which ripgrep refuses too: the character is written whole, or as
`\u{1F600}`.

A rule's report names, under each rule that matched in it, a file that holds
such a byte: under `--verbose` for a passing rule and always for a failing
one, as it says a match in a binary file, and in JSON as `notUtf8Files`,
which is written only where there is one. A file the rule found nothing in
is not named. ripgrep names the scanner only the files that match, so a list
of every file read would be another list under each engine, and under
ripgrep would hold the files other rules of the same pass matched: a laptop
without ripgrep and a runner with it would disagree about one run's notes.
Nor would it name the file that matters most, a Latin-1 file a rule found
nothing in, wherever ripgrep searched. That case is said in words instead:
the README's "What gets searched" says that such a file is matched as
ripgrep matches it, and which patterns can answer there otherwise than the
text a person reads. The maintainer chose the list of matching files on
2026-11-08, and no second ripgrep pass to find the rest.

Measured with ripgrep 15.0.0 from `@vscode/ripgrep`, each rule over a file
of its own, before the change and after it:

| Rule, file | 0.32.0, `js` | 0.32.0, `rg` | Now, both |
| --- | --- | --- | --- |
| `x.y` over a Latin-1 `xéy` | 1 | 0 | 0 |
| `x[^a]y`, `x\Wy`, `x\P{L}y` over the same | 1 | 0 | 0 |
| `[^\x00-\x7F]` over a Latin-1 `é` | 1 | 0 | 0 |
| `foo`, `word="true"`, over a Latin-1 `fooé` | 1 | 0 | 0 |
| `\bfoo` over a Latin-1 `éfoo` | 1 | 1 | 1 |
| `\Bfoo` over the same | 0 | 0 | 0 |
| `x.y` over `x`, U+FFFD in UTF-8, `y` | 1 | 1 | 1 |

`tests/dialect.test.ts` holds each class, boundary and byte in the scanner,
and the two engines to the same places for 32 rules over 29 files, nine of
them of bytes that are no UTF-8: a Latin-1 letter, a sequence cut short, a
shorter form of a character, a surrogate, a code point past U+10FFFF and a
byte that only continues a sequence.

### A group with flags

`(?i:...)`, `(?-i:...)`, `(?s:...)` and `(?m:...)` were read by Node 23 and
later and refused by Node 22, which `package.json` supports, so one rule was
an invalid directive on one Node and read on another. Reading them on Node 22
would mean folding the case of every class by hand, which JavaScript gives
no table for. So a group with flags is refused on every Node, naming it, as
`(?i)` was refused already, by V8, as an invalid group: the refusal now
names that too. `ignore-case="true"` folds a whole rule, and a class, `[Aa]`,
says the rest.

### Unicode's version

This is not changed, and is stated in the README beside the dialect. Node
24.22.1 reads Unicode 17.0, and ripgrep 15.0.0 reads 16.0, as Node 22.16.0
did. Read through both, 4,803 code points in 47 ranges are a character to
Node 24 and unassigned to ripgrep, and none the other way: the scripts
Sidetic, Tolong Siki, Beria Erfe and Tai Yo, CJK Unified Ideographs Extension
J, symbols, and five Latin letters, two of them a case pair. A class or a
fold that reads Unicode's properties may count such a character under the
scanner where ripgrep names no file, and `--engine rg` gives one answer
wherever ripgrep is installed. Having the scanner read those code points as
unassigned would need a table that moves with each release of Node and of
ripgrep, for characters few files hold, so the maintainer chose on
2026-11-08 to state the limit and hold it; the table waits for a user who
writes rules over those scripts. `tests/unicode-version.test.ts` measures
the difference through every code point on each Node of the CI matrix,
against the ripgrep `@vscode/ripgrep` pins, and holds it to its figure for
that Node's Unicode, 0 for 16.0 and 4,803 for 17.0: a Node or a ripgrep
that reads another version fails it, with a message that says what moved
and that this paragraph and the README's are what to update.

<!-- @assert-count target="src/engine.ts" symbol="readBytes(buffer)" expected="1" reason="the scanner reads a file's bytes as ripgrep does" -->

## Amended 2026-11-12: a file over the size limit is named

Both engines left a file over `MAX_FILE_SIZE`, 20 MiB, out of a directory's
search, and nothing said so: ripgrep was handed the number as
`--max-filesize`, which skips such a file silently, and the walk passed over
it before it reached the ledger. Round 29's evaluation put a 21 MiB file
holding the forbidden symbol under a rule, and the run passed `--strict` with
`skipped: []`. The limit was written in no document. It is the one skip
spec-guard decided that no reader was told of, the case this ADR exists to
refuse.

A file over the limit is now `too-large` in the ledger. The walk names every
one it meets, a target named directly among them, since it reads none of
them. ripgrep is handed no limit: it searches a file of any size without
holding it whole, so a file it found nothing in was read and is clean. The
files it names are measured, a few `stat` calls where the walk that measures
every file is what ripgrep is there to spare, and one over the limit is
named instead of handed to the scanner, which reads a file whole. The two
engines' ledgers therefore differ in one way: the walk names a large file
it could not search, and ripgrep only one that held a symbol. Neither names
a file that was read, and neither leaves one unsaid that might hold a match.

An import rule names one too, beside the work trees it already named: no
analysis saw it. The report says `1 file larger than 20 MiB not read`, and
JSON has it in `skipped` with `reason: "too-large"`.

It fails nothing yet. spec-core's ADR-0009 holds what fails `--strict` while
the format is frozen, so `too-large` is in `NAMED_REASONS` and not in
`UNCERTAIN_REASONS`, and the release after the freeze moves it. By then the
walk's answer and ripgrep's must agree on a large file that holds no match,
which means reading one in pieces rather than whole, or measuring it with
ripgrep: that is the decision to make with the move.

## Amended 2026-11-12: a regex rule runs within a time budget

`symbol="(a+)+$" regex="true"` over a file holding thirty `a`s and a `!`
held the scanner until CI killed the job, 20 seconds in round 29's
reproduction. Under ripgrep it held too once a second line matched, since
the scanner counts each file ripgrep names, and the MCP server, which runs
the same scan, stopped answering. ADR-0015 took backtracking out of every
glob and ADR-0017 out of every citation pattern; a regex rule is a `RegExp`
by design, and nothing said what one could cost.

V8 has an engine that cannot backtrack. Measured on Node 24.22.1:
`--enable-experimental-regexp-engine-on-excessive-backtracks`, set at
runtime through `v8.setFlagsFromString`, took `(a+)+$` with the `gm` flags
from a hang to 2 ms. It cannot take a regex rule over. A rule is built with
look-ahead and look-behind for ripgrep's `^` and `$` and with the `v` flag
(amended 2026-10-24), and the linear engine refuses each - "Cannot be
executed in linear time" for the rule as built, with `v`, with `u` and with
neither - as it refuses a back-reference, a look-ahead, `\b` and `\p{...}`
under `u`, `i` with `m`, and the `d` flag. Rebuilding the dialect without
them would undo what made both engines read one rule one way. A rule the
linear engine refuses falls back to nothing: the same pattern with a
back-reference took 10 seconds with the flag set.

What does stop a match is a watchdog. `vm`'s `runInContext` with a
`timeout` starts a thread that ends whatever the script called once the time
is up, a match in the middle of backtracking among them, and the thread
then goes on: the same `(a+)+$` stopped 8 ms past a 500 ms budget, and the
next call ran. It costs about 160 µs a call on Windows, for the thread, so a
literal rule, escaped before it is built and matched in time proportional to
its text, is not timed, and neither is a file ripgrep finds no match in. A
regex rule's match on each file it scans runs within a budget of a second,
and a second more for each whole MiB, which a match proportional to its text
does not reach on the largest file read.

A file a rule was stopped on is `timed-out` in the ledger, and a gap: it may
hold a match nobody counted, as an unreadable file may, so `--strict` fails
on it and a plain run says it. Under ripgrep the ledger can name fewer such
files than under the scanner, since ripgrep's regex crate cannot backtrack
and a file it found no match in is read and clean. The budget's test runs
on Node 22, 24 and 26 in CI.

<!-- @assert-count target="src/engine.ts" symbol="withinBudget(() => scanContent(" expected="1" reason="a regex rule's match on a file runs within a time budget" -->

## Amended 2026-12-05: a file over the size limit fails `--strict`

The release after the format freeze was to move `too-large` into
`UNCERTAIN_REASONS`, once the walk's ledger and ripgrep's agreed on a large
file that held no match. They now agree by ripgrep naming every large file
in scope, as the walk does, rather than only those that held a symbol, and
`too-large` is a gap `--strict` fails on: a rule whose scope holds a file
neither engine's scanner reads whole could not verify what that file says.
`NAMED_REASONS` is gone, being the same set. Without `--strict` a large file
is named and fails nothing, as before.

ripgrep measures no file to find them, which is what it is there to spare.
It lists each target twice, `--files` whole and `--files --max-filesize
20971520`, and a file in the first listing and not in the second is over
the limit. The whole listing replaces the one that found the other work
trees below a target, which listed every file's name as it walked and
printed only the `.git` ones: it now prints them all, and the tops are read
from it as before, so a run makes one listing more per target, not two. A
target that is a file is measured, since ripgrep holds a path it was handed
to no limit. Each listing is kept for the run, as the work-tree listing was.
Both are held to what the walk reads: the scope's skipped names, the rule's
`glob` and `exclude`, and outside the other work trees; a skipped `.git`
directory is entered for its top files alone, for `HEAD`, and none of them
is a large file of the walk's. The ledger lists a target's work trees and
large files in the order the walk meets them, a target at a time.

Reading a large file in pieces, so that one holding no match is clean under
the scanner as it is under ripgrep, was weighed and not made: a second way
of reading a file, over files nobody tests at that size, and a pattern that
crosses a piece's edge. The remedy for a file named is `exclude`.

<!-- @assert-count target="src/scope.ts" symbol="'timed-out', 'too-large'" expected="1" reason="a file over the size limit is a gap --strict fails on" -->

## Amended 2026-12-05: a target in another case is missing

ADR-0012's amendment of 2026-11-12 said a rule's `target`, and an
`@assert-present` path, found only because the filesystem ignores case, and
failed nothing during the format freeze. It is now missing, on every host,
with the spelling the disk has: `target path does not exist: SRC/APP.JS
(spelled "src/app.js" on disk, and found only because this filesystem
ignores case: ...)`. On Linux it named nothing already and failed as a
missing target, so the change is that Windows and macOS give Linux's answer;
`--strict` has no part in it. `allow-missing-targets` makes it the warning
any missing target is, and it is not searched.

## Amended 2026-12-06: a target a link leads out of the root

A walk does not follow a link it meets (`followSymlinks` is off), but a
target was held to the root by its spelling alone. With `src/vendor` a link
to a folder outside the repository, `target="src/vendor"` read that folder:
the scanner stats through the link, and ripgrep follows a link named on its
command line. A rule passed or failed on files the repository does not hold,
which is a false green when it passes.

A target, and a file `@assert-present` names, is held to the root by its real
path now: where the real path of the target is not under the real path of
the root, the rule fails, exit 1, `target path leads outside the root through
a link, which no rule reads: src/vendor (to /elsewhere/lib)`, and the target is
not read. `allow-missing-targets` does not relax it: the target is there, and
reading it would answer for another tree. A rule and not the run, since the
rest of the run still says something true, as it does beside a missing
target. A link that stays inside the root is read as before.

<!-- @assert-count target="src/runner.ts" symbol="export async function linkedOutside(" expected="1" reason="a target is held to the root by its real path" -->
<!-- @assert-present file="tests/links.test.ts" reason="real links, made as junctions so they run on every host" -->

## Amended 2026-12-06: a lone CR ends a numbered line

The amendment that gave the regex `m` read a line as ripgrep does with
`--crlf`: a line ends at LF, at CRLF and at a lone CR. The numbers did not
follow it. `src/text.ts` numbered lines at LF alone, so a file whose lines
end in lone CRs was one numbered line, and `^uses:` met on its third line
was reported on its first. spec-graph, which reads lines through spec-core,
numbers a lone CR as a line end, and round 29 found one finding on line 9
here and line 12 there.

`lineStarts`, `locate` and `maskRanges` are now spec-core's (`text`), under
the names and shapes spec-guard's library has exported:

- **A lone CR ends a line**, for the numbers as for the anchors, so a
  finding after one is placed on the line the regex read it on.
- **No line follows the last line end.** The scanner already places no match
  there, so no report moves.
- **A mask keeps a CR** where it blanked one, as it keeps an LF: blanked,
  a CR joined two lines a regex reads apart. Only a lone CR inside a comment
  or a string can change what the import scanners read.

A file with no lone CR is numbered as before. spec-core's
`tests/text-guard.test.ts` holds the three differences against the old
`src/text.ts`.

## Amended 2026-12-23: a finding shows its own line

The amendment above numbered a lone CR as a line end, and the text of a
finding still ran from one LF to the next: in a file whose lines end in lone
CRs, a finding on line 3 showed the file from its start, cut at the limit. The
text is cut from the table that gives the number now.

"No line follows the last line end" was not so for a lone CR: `\B` over `a`
and a CR counted one match, on a line that no report numbers. It counts none
now, as over `a` and an LF. ripgrep with `--crlf` reads a line there, and
names a file more for it, never one fewer.

U+2028 and U+2029 end no line for `^`, for a number or for the text shown, as
decided on 2026-10-19, though they end a comment in some languages (ADR-0006,
amended 2026-12-23).
