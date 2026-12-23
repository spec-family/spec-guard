# ADR-0006: Comment classification

## Status

Accepted (0.3.0).

## Context

An external review found a defect that is worth stating carefully, because it
is not a bug in the search — the search was correct — and it defeats the tool
anyway.

You delete a symbol and record the deletion where the next person will look:

```ts
// LegacyThing was removed in ADR-398; do not reintroduce it.
```

Then you write the assertion that keeps it deleted:

```html
<!-- @assert-absence target="src" symbol="LegacyThing" -->
```

And it fails. The comment recording the fact is itself a match for the fact. The
assertion is true, the code is clean, and the tool says otherwise.

The failure is worse than an ordinary false positive, because the two obvious
fixes both make things worse. Deleting the comment throws away the explanation
that made the rule survivable. Deleting the assertion throws away the rule. A
tool that punishes documentation is not a documentation tool.

The same problem appears in every direction spec-guard is used:

| Written as | Assertion | What went wrong |
| --- | --- | --- |
| `// TODO: remove the old adapter` | `@assert-absence symbol="old adapter"` | the plan to remove it counts as having it |
| `# api_key was rotated out of source` | `@assert-absence symbol="api_key"` | the audit note trips the audit |
| `/* Widget replaced by Gadget */` | `@assert-count symbol="Widget" max="0"` | the migration note blocks the migration |

## Decision

Matches are classified, and by default matches inside comments do not count.

Three things follow, and each one was a choice with a real alternative.

### The default is to ignore comments

The alternative — off by default, opt in per assertion — is safer in the narrow
sense that nothing changes without being asked. It was rejected because it puts
the burden in the wrong place. The paradox above is not an edge case; it is what
happens when someone does the thing this tool is meant to encourage. Making the
correct behaviour opt-in means the tool is wrong by default and right only for
people who already know about the trap.

`comments="include"` restores counting for one assertion, and is the right
choice for assertions that are genuinely about text rather than code — a
licence header check, or a rule that a slur or a customer name appears nowhere
in the repository at all.

The attribute is per-assertion rather than a global config file. spec-guard has
no config file and this is not the feature to introduce one for: the directive
is the specification, and a rule whose meaning depends on a file somewhere else
is a rule you cannot read.

### When in doubt, it is code

Comment scanning is only safe if it also tracks strings, and this is the part
that decides whether the feature is trustworthy:

```ts
const url = "http://example.com"; const x = LegacyThing;
```

Read `//` inside that URL as a comment and everything after it disappears,
including a real use of `LegacyThing`. A violation becomes a silent pass — the
one outcome this project treats as unacceptable, because a green run that
verified nothing is worse than no run at all.

So every ambiguity resolves toward "this is code":

- an unterminated string runs to the end of the file, and its contents count;
- a language we do not recognise gets no comment ranges at all, so all of its
  matches count;
- dialects that permit comments where the base format does not (`//` in a
  `tsconfig.json`) are read as the base format, so those comments count.

A match wrongly kept is a visible failure someone can argue with. A match
wrongly dropped is a lie.

The languages are covered by a table of comment and string rules rather than a
parser per language — 9 profiles over 59 extensions to begin with, 68
extensions since 0.10.2, which added .NET's XML, and 11 profiles since 0.11.0
split YAML off the shell. The rules that actually differ are few: Rust nests
block comments, has raw strings and lifetimes; C# has `@"…"`, and since 0.10.2
`@$"…"` and raw strings of three quotes or more; Go's backtick strings ignore
backslashes; Python checks triple quotes before single ones; JavaScript adds
template literals and, since 0.11.0, regular expressions. Zero dependencies,
and the whole classifier is about 460 lines of code, blank lines and comments
aside — 40 of them the two tables that moved here from the import tokenizer so
that one answer serves both readers.

### A quote or a hash that opens nothing (0.10.3)

A trial of 0.10.2 on a Rust and .NET monorepo found five `use` declarations in
one plugin crate that an import rule never saw, and no note saying so. The
profile read every `'` as a character literal, the way C does. A Rust lifetime
is a quote with no partner - `&'static str`, `<'_>`, `where 'a: 'b` - so the
scan closed that literal on the next quote in the file, which in that file was
the apostrophe in a comment's `don't`. Everything between was the literal's
interior, so the import reader never saw it; and because the literal did
close, nothing reported a lost scan. For a text rule the same misreading turns
the rest of that comment into code, where a `/*` in it hides real code until
its `*/`.

Every rule this table had was about where a literal or a comment *ends*. This
one is about a character that opens nothing at all, so the other profiles were
probed for the same mistake. Four more were found, each hiding code as a
comment on 0.10.2:

| Source | Profile | What was hidden |
| --- | --- | --- |
| `&'static str { … } // it's /* …` | Rust | everything to the next `*/` |
| `base=${path##*/}; LegacyClient` | `#`, for `.sh` | the rest of the line |
| `if [ $# -eq 0 ]; then LegacyClient; fi` | `#`, for `.sh` | the rest of the line |
| `url: https://example.com/#top` | `#`, for `.yaml` | the rest of the line |
| `int n = 100'000; // it's /* …` | C | everything to the next `*/` |

What each now follows is the language's own lexical grammar, not a guess:

- **Rust**, as `rustc_lexer` reads it. A quote followed by an identifier is a
  lifetime or a label unless a quote follows the identifier: `'a'` and `'_'`
  are characters, `'a` and `'_` are code. The identifier is read whole, as the
  compiler reads it, so a lifetime's last letter never opens `r"…"`. A
  character literal cannot hold a line break, and rustc stops reading an
  unclosed one at the end of its line - so does this, and reports it. That
  bound is the backstop: whatever quote is misread in future costs at most the
  rest of its line, not the rest of the file.
- **Rust raw strings** take any number of hashes, `r"…"` to `r###"…"###`; only
  `r"` and `r#"` were known. `r#` with no quote after its hashes is a raw
  identifier, `r#type`.
- **Shell scripts and YAML** have a profile of their own. POSIX ignores a word
  that *begins* with `#`, and YAML requires whitespace before a comment, so
  `#` opens one only at the start of a line or after a space or a tab. A
  comment written against code, `x;# note`, is read as code: the direction that
  fails loudly. Their quotes follow their specifications too - nothing escapes
  inside `'…'`, and `$'…'` is the form that allows it.
- **C and C++**: a quote after a word that begins with a digit is a digit
  separator, as in C++14 and C23. `u8'a'` is still a character.

Two things were measured rather than assumed, on the only corpus this machine
has - 7,756 files in `node_modules` plus this repository, JavaScript and
TypeScript nearly all of it. The digit-separator rule was first written for the
whole C family, JavaScript included, on the argument that no valid JavaScript
puts a quote after a number. The argument was right and the rule still changed
9 files: every one a regular expression literal holding a quote, which this
lexer already misreads (below), where the new rule only picked a different
wrong answer. A rule no valid file can reach has nothing to offer a language,
so it is C's alone. With that, the new lexer's ranges are identical to 0.10.2's
on all 7,954 files. There is no Rust, C++ or shell corpus here, which is why
each rule above is a grammar's and why each case in the tests is one those
grammars name.

**What it costs.** The same 55 MB of JavaScript read as each profile, one
process per lexer, median of five alternating runs: through the JavaScript
profile alone the scan is 11% *faster* than 0.10.2's, and with all four
profiles through one process, JavaScript and C are 5% slower, Rust 2% faster
and shell scripts 10% faster. It was not that on the first try. Asking every
character whether it was a quote that is code cost a tenth of the scan -
JavaScript read as C came out 1.29 times slower - and two changes took it back:
the question is now asked only where a literal would open, and every profile
has the same keys in the same order, so the lexer's reads of them stay
monomorphic.

What the `#` rule does not cover is as deliberate. Python, Ruby, TOML and R
accept `x=1# note` as a comment and keep reading it as one. Perl's `$#items`
still hides the rest of its line: a shell's quotes are not Perl's, and Perl did
not seem worth a profile.

### A slash that quotes (0.11.0)

The open item 0.10.3 left at the top of its list was the one with reach. Every
text rule over a TypeScript project reads through this lexer, and JavaScript
has a literal the table had no rule for: the regular expression. A quote inside
one is not a quote —

```ts
const quoted = /^\\(["'\\])(.*?)\\1/.exec(text);
```

— and this is `src/parser.ts`, in this repository. Read without a rule for `/`,
that `"` opened a string that ran 138 characters into the file's prose, and the
scan never recovered: `parser.ts` and `polyglot.ts` both reported a lost place,
one of them with a single phantom literal covering 8,541 characters and 242
lines. Both directions of damage follow from that, and the second is the one
that matters:

| What the phantom string covers | What a text rule then does |
| --- | --- |
| a real comment | counts its matches as code — a loud, arguable failure |
| nothing, until it closes on a later quote | leaves the scan half a literal out of step, where a `//` inside a real string opens a comment and **hides real code** |

The second row is a silent pass, which is the outcome this project treats as
unacceptable, and it is not hypothetical. In `node_modules` on this machine
**119 comments in 63 files across 26 packages were not comments at all** —
mostly the `//` inside `const re = /^\/\//;`, read as a line comment that
swallowed the rest of its line. In the other direction 1,948 real comments in
53 files were being counted as code, because a phantom string was sitting over
them.

**Telling a regular expression from a division** takes the token before the
`/`, which a character lexer does not have. `imports.ts` has had that
heuristic since 0.2.0 — two tables, one of the words a regular expression may
follow and one of the punctuation — so the tables moved into `comments.ts` and
the tokenizer now imports them back. One table, two readers: the alternative
was a second copy, and the only thing worse than a heuristic is two of them
disagreeing about the same file. Where the previous token is a comment, this
lexer steps over it and asks again, using the ranges it has already collected.

The bound is what makes it safe. **A regular expression is one line long**, so
a `/` read wrongly costs the rest of its line and never the rest of the file —
the same backstop Rust's character literal got in 0.10.3. A `/` that closes
nothing before the newline was a division after all, and is read as code.

Three sibling fixes came out of the same pass, each a case where a delimiter
belongs to text rather than to syntax:

- **JSX text.** `<div>/*</div>` opened a block comment that ran to the next
  `*/` in the file. After a tag's `>`, `/*` is now text. The cost is a comment
  written directly against a `>` with no space, `a>/* … */`, which is read as
  code — the loud direction, and a shape that occurs 28 times in the
  `node_modules` here, every one of them inside a comment already, and in
  `<pre>` and `<span>` text at that.
- **YAML plain scalars.** Most YAML values are unquoted, and an unquoted value
  may hold an apostrophe: `- name: Build the decoder's artefact`. Read with the
  shell's quoting, that apostrophe opened a literal that closed on the next one
  — often lines away, in another sentence — and every `#` between them stopped
  being a comment. So YAML has a profile of its own, keeping the shell's `#`
  rule and taking a quote as an opening only where a word could start. Its
  own escape came with it: `'it''s'` is one scalar, and ending at the first of
  the pair would leave the rest of the line as text with a `#` free to open a
  comment in it.
- **A JavaScript string ends at its line.** Only a template may hold a line
  break, so a quoted string that reaches one was never a string. This is the
  backstop again, and it is also what JSX text costs: `<p>Don't click</p>`
  opens a literal nothing closes, and bounded to its line it costs that line.

**What it changed.** On the only corpus this machine has — 7,953 files in
`node_modules` and this repository, JavaScript and TypeScript nearly all of it
— 666 of 7,126 JavaScript files now have different comment ranges, and 4 of 35
YAML files. The number that says which direction: **44 JavaScript files
reported a lost scan before and 4 do now**, and the one YAML file that did
reports none. Every comment that disappeared was inspected; each was a phantom
of the kind in the table above.

**What it costs.** Nothing, and that took a rewrite. Adding the
regular-expression branch made C — which has no regular expressions and never
enters the branch — **16% slower**. Not the branch's work: the same branch with
its body deleted cost the same, and so did an unrelated dead branch bolted onto
0.10.3's lexer. A question asked per character is paid for per character
whether or not it is answered, which 0.10.3 learned once and this learned
again with less room to move.

The answer was to stop asking. Every comment token and every literal opener in
this table starts with one of a handful of ASCII characters, and a source file
is mostly none of them, so the scan now begins with a 128-byte lookup and a
character that opens nothing costs one array read. The same 20 MB through each
profile, one process per lexer, median of five:

| Profile | 0.10.3 | 0.11.0 |
| --- | --- | --- |
| javascript | 553 ms | 108 ms |
| c# | 573 ms | 111 ms |
| c-like | 356 ms | 104 ms |
| shell | 248 ms | 90 ms |
| yaml | 239 ms | 112 ms |
| rust | 135 ms | 105 ms |

Rust gains least, and for a reason worth knowing: its raw strings open with
`r`, so every letter `r` in the file takes the slow path. A profile pays for
the ordinariness of its delimiters.

**What the table still does not read.** Each of these is a literal form a
profile has no rule for, so a quote inside one can pair with the wrong partner
and turn comment text into code or the reverse:

- **A template nested inside a substitution**, `` `a ${b ? `c` : d} e` ``. This
  is now the one with reach: the inner backtick closes the outer template, and
  from there the file's quoting is inverted. 111 of the 7,126 JavaScript files
  here contain one — 1.6% — and they are all four of the JavaScript files that
  still report a lost scan. Reading it needs the scan to re-enter itself at
  `${` and return at the matching `}`, which is a change to the loop rather
  than a row in the table, and the measurement above says what a change to that
  loop costs when it is made carelessly.
- C++ raw strings, `R"(…)"`; Kotlin, Scala and Swift triple-quoted strings;
  Swift's `#"…"#`; Dart's `r'…'`.
- A quote inside a Markdown or HTML code span: `markup` has no string rules at
  all, so a ``<!--`` written inside backticks opens a comment. One file here
  does it.

### Excluding a match is reported, never silent

This is the mitigation that makes the default defensible. Comment exclusion is
the only mechanism in spec-guard that can turn a red run green without anyone
touching code, so a run that passed because of it says so:

```
⚠ 1 match inside comments was not counted; add comments="include" to count it

1 passed · 7ms
✔ every spec assertion holds
```

The note is in the default output, not behind `--verbose`. Nobody passes
`--verbose` to a green run, which is exactly when this needs to be visible. The
counts are also on every result in `--json` as `commentMatches` and
`unclassifiedFiles`, so a stricter project can fail its own build on them.

The second number is the other direction: files whose language we could not
read, whose comments were therefore counted as code. That one can only cause a
surprising failure, never a false pass, but it explains failures that would
otherwise look absurd.

*Amended 2026-11-07.* **A project names the comment syntax of a file the table
does not know.** The paragraph above holds for `@assert-absence` and a `max`,
and not for a `min`: a comment counted as code is a match, so a rule that
needs one is satisfied by a comment in a language the table does not know.
*Claimed* by a consumer of the family, whose code is written in a language of
its own, `.dsl`, commented with `//` and `///`: a rule that a diagnostic is
raised, `@assert-count symbol="E0420 [Refund Error]" min="1"`, passed on a
`///` line that names the diagnostic and raises nothing, and the only way to
teach spec-guard otherwise was a `postinstall` script patching
`dist/comments.js`, which every upgrade undoes. *Measured* on 0.31.0: that rule
over that file passes, and says the file could not be classified.

- **`comments` in the configuration**, `.spec-guard.json` or `"specGuard"`
  in `package.json`, maps a key to one of the profiles above by its name:
  `javascript`, `c-like`, `c#`, `rust`, `go`, `hash`, `shell`, `yaml`,
  `sql-like`, `markup` or `none`. `{ ".dsl": "c-like", "LICENSE-MIT": "none" }`.
- **A key is an extension or a file name.** An extension is a dot and one
  segment, read in any case as the table reads one; anything else is a whole
  file name, in its case, which is how a file with no extension, `LICENSE-MIT`
  or `Makefile`, is named. A path, a pattern or an empty key is exit 2, as an
  extension named twice in two cases is: each would be a key no file matches,
  and a classification that silently did not happen.
- **The project's names come first**: a file name, then an extension, then the
  table. So a repository whose `.m` files are MATLAB rather than Objective-C
  can say so, and a key that changes a built-in reading is the project's to
  write.
- **Profiles, not grammars.** A profile is what the scanner knows of a
  language's strings, escapes, nesting and comment openers; a new one is code,
  and its tests, here. The configuration chooses among the profiles there are,
  and a language like none of them waits for one.
- **Every command that reads a file's comments reads it**: a run, `prove`, a
  watch session, the MCP server and `cites`, whose citations are found in
  comments. `query` and `impact` read no comments and take nothing from it.
  It has no flag: what a file's comments are is the project's, not one
  invocation's.
- **A scan is remembered under the table it was read with.** The table is part
  of what a watch session's memo keys a scan by, and of what tells two requests
  apart that may share a pass (ADR-0014).

*Amended again 2026-11-07.* **The table knows more of what is common, and a
script by its `#!` line.** The configuration is for what spec-guard will never
know, a project's own language; what a common repository holds should need
none of it.

- **Thirty-four extensions and eleven file names more**, each a language whose
  comments and strings an existing profile reads as it is written: Groovy and
  Gradle, Protocol Buffers, Solidity, GLSL, HLSL, WGSL, CUDA, Arduino and JSON5
  as `c-like`; GraphQL, CMake, Starlark and Bazel, Perl modules and Ruby's
  build files as `hash`; `.ksh`, `.mk` and `.dockerfile` as `shell`; more XML
  as `markup`; JSON Lines and GeoJSON as `none`. By name: `Gemfile`,
  `Rakefile`, `Podfile`, `Vagrantfile`, `Brewfile` and `CMakeLists.txt` as
  `hash`, `Dockerfile`, `Containerfile` and the Makefiles as `shell`. A
  Makefile comments with `#` anywhere, a shell only where a word starts, so
  the shell's rule reads `a#b` and `\#` as code, the direction that fails
  loudly.
- **Left out on purpose**, since a profile would read code of theirs as a
  comment: Verilog and VHDL, whose quote is also an operator; Elixir and
  Julia, whose `?#` and adjoint `'` open nothing; Nix, whose `''` strings hold
  shell `#` lines; CSS and SCSS, whose `url(//cdn)` is unquoted; fish, whose
  single quotes escape; `.properties`, where a `#` after a value is part of
  it. Each takes a profile of its own, or a project's word for it.
- **A script with no extension is read by its `#!` line**: the program it
  runs, after `env` past its options and the variables it sets, without its
  directory or a trailing version, names `shell`, `hash`, `javascript`,
  `c-like` or `sql-like`. Only where the path says nothing: a file with an
  extension, even one the table does not know, is the configuration's to
  name. `cites`, which chooses its files before it reads them, reads such a
  file for that line alone, and one with none, or that is not text, is counted
  unclassified as before, never a gap.
- **The order is the more specific first**: the project's file name, the
  table's file name, the project's extension, the table's extension, and the
  `#!` line.

## How ripgrep stays fast

Classification needs the file's text. ripgrep's match stream does not carry it,
and re-reading every matched file to classify it would be a second pass.

The suggestion under review was to classify after the fact from the matched
line, which is cheap but wrong at the boundaries: a match inside a block comment
whose `/*` is on an earlier line looks like code when you only have the line,
and so does one inside a multi-line template literal.

Instead, ripgrep is used for the thing it is unmatched at — telling us which
handful of files out of thousands contain the symbol at all — with
`--files-with-matches` rather than `--json`. Those files, and only those, go
through the same scanner the JavaScript engine uses.

The cost is proportional to matching files rather than to tree size, and for an
absence assertion — the case this feature exists for — that number is zero.

The benefit is that both engines produce comment-aware counts through one code
path, so there is exactly one classifier to be right about and no possibility of
the two engines disagreeing. The JavaScript engine gets the same treatment from
the other direction: it builds a file's comment mask lazily, on the first match,
so files that do not match are never classified.

Measured on a 2,000 file / 3.3 MB tree (Windows, warm cache, median of three;
the spread across runs on this machine is wide enough that only the shape of
the result is meaningful):

| Case | ripgrep | scanner |
| --- | --- | --- |
| absence assertion, no matches | 899ms two-phase | 1005ms |
| every one of the 2,000 files matches | 1318ms two-phase, 1209ms single-pass | 1138ms |

The first row is the case this feature exists for, and it is free: nothing
matched, so nothing was classified. The second is the worst case that can be
constructed — a symbol in every file — and it costs about a tenth more than a
single ripgrep pass, not a second traversal.

(That ripgrep does not beat the scanner on either row is a property of this
machine, not of the two-phase design: ADR-0004 measured the same inversion on
Windows and sets the engine budgets accordingly.)

## Consequences

- The paradox is fixed: documenting a removal no longer breaks the assertion
  that enforces it.
- Default behaviour changed. An assertion that was counting comment matches now
  counts fewer, and a project relying on that gets a lower number — reported,
  not silent, and reversible with `comments="include"`.
- A file spec-guard cannot classify is stricter than one it can, which is the
  right way round but can surprise: `.unknownext` files report their comments as
  code, and say so.
- Two engines, one classifier. A ripgrep-vs-scanner disagreement is now a test
  failure rather than a possibility, and the suite asserts parity through both
  the single-search and batched paths — a real bug lived in that gap, where
  `searchBatch` was comment-aware and `search` was not, so a spec with exactly
  one assertion silently kept its comment matches.

<!-- @assert-present file="src/comments.ts, tests/comments.test.ts" reason="the classifier and its language table are the whole feature" -->
<!-- @assert-count target="src/comments.ts" symbol="CommentSyntax" min="11" reason="one profile per comment family, plus the interface" -->
<!-- @assert-count target="src" symbol="const REGEX_AFTER_WORD" expected="1" reason="one table, read by both scanners: two would be two answers to the same question" -->
<!-- @assert-absence target="src/comments.ts" symbol="require(" reason="zero dependencies: the classifier parses, it does not delegate" -->

## Amended 2026-12-05: Lean 4

Until 0.35.0 a `.lean` file had no profile, so every match in it counted as
code with one line saying the syntax was unknown, as the rule above says it
must. That rule is the safe direction for a rule that forbids a symbol and the
unsafe one for a rule that requires it: `@assert-count symbol="theorem
soundness" min="1"` passed when the theorem stood only in a doc comment, a
`--` line or a nested block. A proof library's specs are mostly rules of the
second kind, so `.lean` gets a profile, `lean`, read the way Lean's own
tokenizer reads it (`src/Lean/Parser/Basic.lean` and `src/Init/Meta/Defs.lean`,
lean4 v4.36.0), not guessed:

| Lean | Rule here | Lean's own reading |
| --- | --- | --- |
| `-- …` | line comment | `--` to the end of the line |
| `/- … -/`, `/-- … -/`, `/-! … -/` | block comment, nested | `/-` adds a level and `-/` takes one, whatever follows. A doc comment is a token to Lean and text to a reader. |
| `"…"` | string, backslash escapes | a `\` before a line break, a string gap, is two characters skipped as any escape is |
| `r"…"`, `r#"…"#` | raw string, the `hashes` rule Rust's uses | no escapes |
| `'a'`, `'\n'`, `'\x41'` | character literal, escapes, opened only where it is whole | Lean reads a character only whole, one code point or one escape; one that is a raw line break is not read as one here, so no literal runs past its line; a quote that is no whole character is the end of a token, `]'` of `xs[i]'h` or `×'` |
| `«…»` | a literal with no escapes, over lines too | an identifier that holds anything up to `»`: code, holding no comment, as SQL's quoted identifier is |

**A new flag, `primes`.** Lean's identifiers take `'`, so `x'`, `h''` and
`Nat.rec'` are names, and a raw string's `r` opens one only at a token's start,
so `bar"x"` is the name `bar` and a string. Read as C reads a quote, `foo'`
opens a character literal that runs to the next quote on its line, the
apostrophe of a comment's `it's`, and the `--` between them is no comment. With
`primes`, a literal whose opener is a quote or a letter does not open straight
after an identifier character, `[\p{L}\p{N}_'!?]`: there the opener belongs to
the word. `\p{L}` and `\p{N}` hold Lean's letter-like blocks and its
subscripts, and the test reads the last code point before the opener, so a
script capital outside the BMP counts. `\p{L}` is wider than Lean's set by λ,
Π and Σ, which never stand before a quote in Lean that compiles. A `"` is no
letter, so `s!"…"` still opens its string after the `!`.

The flag holds a third rule, found by the measurement below: a quote opens a
character only where a whole character follows, `'a'`, `'\n'`, `'\x41'`
or `'\u03bb'`. Lean reads its tokens longest first, and some end in a
quote: `]'` of `xs[i]'h`, getElem with its proof, and `×'` of PSigma, and a
library's notation adds more, `∑'`. Read as a character, each opened one
that ran to the end of its line, 97 of lean4's files. The tokens are told by
what a character is rather than listed, since a project's notation makes new
ones, and Lean that compiles holds no quote that opens a character and leaves
it open. Only `lean` sets the flag.

The rule lives where `digitSeparators` and `wordQuotes` do, in the function
that runs only where a literal would open, never per character: the per-character
loop stays as it was, which is what keeps the other profiles' speed
([How ripgrep stays fast](#how-ripgrep-stays-fast)). The table of opening
characters grows from 128 entries to 256, so `«` (U+00AB) takes the fast path;
a character above U+00FF takes the slow path as before, read the same and more
slowly.

**Measured in Actions** (`measure-lexer.yml`, dispatched on this change's
branch, `scripts/lexer-differential.mjs` and `scripts/bench-lexer.mjs`):

- Every other profile, over the repository and its `node_modules`, gave the
  same comment and literal ranges, file by file, as 0.35.0's lexer:
  7,862 files compared, none changed, in both runs (47540662982 and
  47541491462).
- Over lean4's `src/` at v4.36.0, 2,591 files, 29.1 MB and 42,326 comments:
  no file left a comment, a string or a nesting level open. The first run found 97 that
  did, each at a token that ends in a quote, which the third rule above
  reads; it also held that no comment opens straight after a name, which
  was wrong of the check, not the lexer: `List/-Π-/` is `List` and a
  comment, since a Lean name ends before `/` and `-`.
- The per-profile benchmark, medians of interleaved fresh processes against
  0.35.0, seven runs each over 3,988 files and 26.8 MB of `node_modules`
  JavaScript, in two runs whose `hash` and `shell` profiles ran the same
  code, so that the spread between them is the runner's:

  | Profile | First run | Second run |
  | --- | --- | --- |
  | javascript | -0.2% | -2.1% |
  | c-like | -1.0% | +0.9% |
  | rust | -2.1% | +0.4% |
  | shell | +0.3% | +3.3% |
  | hash | -1.0% | +4.4% |

  The `lean` profile over lean4's `src/` reads 109 to 124 MB/s (266 and
  235 ms for 29.1 MB), with no old profile to compare.

**Known limits.**

- An interpolated string `s!"… {f "x"} …"` with a quote inside its braces
  pairs its quotes wrongly: reading the term inside `{}` is a parser, and the
  lexer stays one pass, the limit JavaScript's nested template has. lean4's
  `src/` holds 75 such strings among its 3,482 interpolated ones. A misread
  hides or opens a comment only where a `--` or `/-` stands in the misread
  part, and not always in the safe direction, which is why it is written here.
- `sorry`, `axiom` and `admit` are not looked for: whether a proof rests on
  one is a question Lean answers itself, with `#print axioms`, and a text rule
  that guessed would be a second, worse answer.

<!-- @assert-count target="src/comments.ts" symbol="primes: true" expected="1" reason="only Lean's identifiers take a quote" -->
<!-- @assert-present file="tests/comments-lean.test.ts" reason="the red-team cases and the reproduction" -->

## Amended 2026-12-05: PHP

`.php` was read with the `c-like` profile, which gets PHP wrong twice. A `#`
comment was code, so `# LegacyGateway was removed` failed an absence rule
and satisfied a count. And `'` was a C character literal held to its line,
where PHP's single-quoted string runs over lines: the string closed at the
line's end, its next line was read as code, and a `//` or `/*` there opened
a comment, reported as a lost scan and read wrong all the same.

`.php` gets a profile of its own, `php`: `//` and `#` line comments, `/* */`
unnested, and strings in `"`, `'` and backticks that take escapes and run over
lines. Of the extensions `c-like` reads, only `.php` moves.

**A new flag, `attributes`.** In PHP 8, `#[Route('/x')]` is an attribute:
code. With the flag, a `#` followed by `[` opens no line comment, and the
attribute's contents are read as any code is, strings included. It is asked
only once a `#` has opened a line comment, never per character. An attribute
is not read as a literal `#[` to `]`: that closes at the first `]`, the one in
`#[Route('/x]')]` too, and the quote after it opens a string that runs over
the code below, which a rule then does not see. Only `php` sets the flag:
in Python, Ruby and the shell `#[` is a comment.

**Known limits.**

- A heredoc or nowdoc body (`<<<EOT` to `EOT;`) is read as code, so a `/*` in
  one opens a comment. Reading it needs its label carried to its closing
  line, a rule of a new kind.
- `?>` ends a `//` or `#` comment in PHP; here the comment runs to the end of
  its line.
- HTML outside `<?php … ?>` is read as PHP, as it was.

<!-- @assert-count target="src/comments.ts" symbol="attributes: true" expected="1" reason="only PHP reads #[ as code" -->
<!-- @assert-present file="tests/comments-php.test.ts" reason="the attribute whose string holds a ], and the comments PHP writes" -->

## Amended 2026-12-23: a line ends where the language's compilers end it

Until 0.38.0 a line comment ran to the next LF in every language. JavaScript,
C#, Java, Python and most others end it at a lone CR too, JavaScript at U+2028
and U+2029 as well, and C# at those and U+0085. The code after one was read as
comment, and an absence rule passed over it. Go, Rust and the shell do read on
to the LF, so one wider set for all would have been wrong the other way.

**A profile says what ends its lines**, in `readings`, which the type lets none
leave out. A literal that cannot cross a line says the same in its own rule,
`lineEnds`, where it had a flag. Below that table two things still name an LF:
the `#!` line, which the kernel ends there, and Lean's character literal.
Languages that share a profile's comments and not its line ends are variants of
it under the same name, so no report or configuration changes a name.
`tests/line-ends.test.ts` takes the names from the table itself and holds each
to its readings, so a name registered without them fails.

**Compilers that disagree.** After a lone CR in a `//` comment clang and GCC
compile what follows, and MSVC does not. A file does not say which of them
reads it. So a profile has a reading for each way its compilers read, and
**only what every reading calls a comment is one**; a literal likewise. This is
"when in doubt, it is code" (above), asked of the file. Ending the comment at
every character that one compiler ends it at is not enough:

```c
// a<CR>/* b
Legacy();
/* c */
```

Read with the CR, the `/*` hides `Legacy()`, which MSVC compiles. A reading
decides where a YAML `#` or quote may start as well, since that is after the
same characters. A reading that leaves a comment or a string open to the end of
the file is kept like any other: it can only make more of the file code, and
the scan is reported lost. A language whose compilers were not all found gets
both of the readings that its family has.

The cost is one rule read too strictly: a file that only MSVC, SQLite or one
YAML reader ever reads may be held to code it does not have. Deleting the
character is the fix. A `min` errs the other way there, as it does for every
match in doubt (amended 2026-11-07 above), and `cites` reads no citation in
text that only some of the compilers call a comment.

| Ends a line, besides LF and CRLF | Languages, and what says so |
| --- | --- |
| nothing | Rust (rustc 1.97.1, run), the shell (bash 5.3, run), Perl (5.44, run), CMake (4.3.1, run), Lean (4.36, run); read: Go 1.23.4, Ruby 3.4.1, HCL2 2.23.0, protoc 29.3, GHC 9.12.1, Elm 0.19.1, GNU make 4.4.1, BuildKit 0.18.2. Haskell's Report has more line ends than GHC reads |
| CR | Java (javac 21, run), Python (CPython 3.13, run); read: Swift 6.2, Dart 3.9.0, Scala 3.7.3, Groovy 4.0.28, PHP 8.4.0, Lua 5.4.7, graphql-js 16.10.0. Kotlin 2.2.20's lexer ends one at LF alone, after the file's CRs became LFs as it was read |
| CR, U+2028, U+2029 | JavaScript and TypeScript (node 24, tsc 7.0.2, run), JSON5 (json5, run). A quoted string ends at CR alone, since ES2019 |
| CR, U+0085, U+2028, U+2029 | C# (Roslyn 10.0.405, run) |
| VT, FF, CR, U+0085, U+2028, U+2029 | read: Solidity (solc 0.8.28), WGSL (naga 23.0.0) |
| nothing, or CR | C, C++, Objective-C, CUDA and Arduino: MSVC 14.52 (run) and clang 23.1.1 (run), GCC 15.1 (read). SQL: SQLite 3.53.4 (run), MySQL 8.4.0 (read) and PostgreSQL 17.0 (read). Starlark, read: Bazel 8.0.0 and starlark-go. Not settled: GLSL, HLSL, Zig, TOML, R |
| nothing, or CR, or CR, U+2028 and U+2029 | `.jsonc`: dprint's parser (read), Biome (read), tsc 7.0.2 (run) |
| nothing, or CR, or CR, U+0085, U+2028 and U+2029 | YAML: the npm package `yaml` 2.9.0 (run), js-yaml 5.5.0 (run), and ruamel.yaml 0.19.1 (run) with libyaml, PyYAML, go-yaml, SnakeYAML and YamlDotNet (read) |

**A file is read once, as before**, unless it holds a character that its
readings differ on. That is asked once a file, and only of a profile with
several readings; the CR of a CRLF is no such character.

**Three more passes were wrong for the same reason**, a line end the lexer had
of its own, and need no lone CR:

- A backslash before a CRLF escaped the CR alone, so a JavaScript string
  continued over a line ended there, and a `//` in the rest of it hid the code
  after it.
- A regular expression after white space other than a space, a tab or a line
  end, such as a no-break space, was read as a division, and a `//` in it
  opened a comment. One with a line end after a backslash is no regular
  expression, and is not read as one now.
- The apostrophe of `#region it's` in C# opened a character that ran to the
  next apostrophe, over the `using` between. A character literal cannot cross
  a line there, as Rust's cannot (0.10.3). The scan is reported lost, as it
  already was where no second apostrophe followed.

**Measured** by `Measure lexer`, run 51264024185, against 0.38.0. Of 7,898 files
none changed its ranges. With each line end made a lone CR, each file gave what
the readings of its profile give one at a time. Over 27.1 MB of JavaScript,
seven runs each, the ten profiles took between 0.8% less and 4.5% more time than
before, YAML the 4.5%, and the import tokenizer 4.0% less. The same text with
lone CRs for line ends, which a profile with several readings reads once for
each, took C 79% more time than with LFs, SQL 71%, `hash` 76% and YAML, which
has three, 197%.

**Known limits.**

- A rule anchored with `^` still finds nothing after U+2028, U+2029 or U+0085:
  those end no line for a regular expression rule (ADR-0007), whatever they do
  to a comment.
- A file mapped by the project's configuration gets the profile's own readings,
  not a variant's: `".tfvars": "hash"` is read as if a CR might end a comment,
  which HCL never does.
- Misread as before: a heredoc in a shell or Ruby script, a `//` comment of C
  continued by a backslash, a YAML block scalar, a Unicode escape for LF in a
  Java comment, an HTML-like comment in JavaScript, and Lua's long brackets.
- The text of a C# directive, and what `#if` leaves out, is read as code. A
  `/*` there makes a comment of what follows, up to the next `*/`, and a `"`
  hides a `using` from an import rule, up to the next `"`. An apostrophe hides
  a `using` on the next line where a backslash ends its own. 0.38.0 misread
  all three too, but took a `/*` or a `"` between two apostrophes for part of a
  character literal, and could find the code after it.

<!-- @assert-count target="src/comments.ts" symbol="\n" expected="11" reason="an LF is named in the table of line ends, where a CRLF is told from a lone CR, for the #! line and in Lean's character literal, and nowhere else" -->
<!-- @assert-count target="src/comments.ts" symbol="\r" expected="9" reason="a CR is named in the table of line ends and where a CRLF is told from one, and nowhere else" -->
<!-- @assert-absence target="src/imports.ts" symbol="\n" reason="what ends a line is ECMASCRIPT's to say, and its number the line table's" -->
<!-- @assert-absence target="src/imports.ts" symbol="\r" reason="what ends a line is ECMASCRIPT's to say, and its number the line table's" -->
