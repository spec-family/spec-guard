/**
 * A release publishes only a commit that main's CI passed on, every leg.
 *
 * A pull request runs four of the matrix's twelve legs (spec-core's ADR-0008,
 * amended 2026-12-24), and a tag push runs no CI. A push to main runs all
 * twelve, and no later push ends that run, so the release's `ci` job reads
 * main's run of the commit it publishes rather than running the matrix again,
 * and nothing is packed or staged unless that run passed (ADR-0019, amended
 * 2026-11-12 and 2026-12-06).
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');

const read = (name: string): string => readFileSync(join(ROOT, '.github/workflows', name), 'utf8').replace(/\r\n/g, '\n');

/** A line without its comment, since a comment runs nothing. */
const code = (line: string): string => line.replace(/(?:^|\s)#.*$/, '');

/** The keys directly under a top-level `section` (`on` or `jobs`), each with its lines. */
function blocks(text: string, section: string): Map<string, string[]> {
  const lines = text.split('\n').map(code);
  const start = lines.indexOf(`${section}:`);
  expect(start, `${section}: is read`).toBeGreaterThanOrEqual(0);
  const found = new Map<string, string[]>();
  let current: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const key = /^ {2}([\w-]+):/.exec(line);
    if (key !== null) found.set(key[1]!, (current = []));
    current.push(line);
  }
  return found;
}

/** What a job's `needs:` lists, written on one line as the workflows here write it. */
function needsOf(job: readonly string[]): string[] {
  const line = job.map((text) => /^ {4}needs:\s*(\S.*?)\s*$/.exec(text)).find((match) => match !== null);
  return line ? line[1]!.replace(/^\[|\]$/g, '').split(',').map((name) => name.trim()) : [];
}

/** Every job `name` waits on, through the jobs it waits on. */
function upstream(jobs: Map<string, string[]>, name: string): Set<string> {
  const seen = new Set<string>();
  const visit = (job: string): void => {
    for (const need of needsOf(jobs.get(job) ?? [])) {
      if (!seen.has(need)) {
        seen.add(need);
        visit(need);
      }
    }
  };
  visit(name);
  return seen;
}

const ci = read('ci.yml');
const release = read('release.yml');
const ciJobs = blocks(ci, 'jobs');
const releaseJobs = blocks(release, 'jobs');

/** A one-line list of the matrix's, such as `os: [a, b]`. */
function axis(name: string): string[] {
  const line = (ciJobs.get('test') ?? []).map((text) => new RegExp(`^ {8}${name}: \\[(.*)\\]$`).exec(text)).find((match) => match !== null);
  expect(line, `the matrix's ${name}`).toBeDefined();
  return line![1]!.split(',').map((value) => value.trim().replace(/^'|'$/g, ''));
}

/**
 * The legs the matrix runs for an event. The `exclude` expression is read as
 * the one form it has, `event == '<name>' && '<list>' || '[]'`; a change to
 * that form fails here first, so whoever makes it says what each event runs.
 */
function legs(event: string): string[] {
  const line = (ciJobs.get('test') ?? []).map((text) => /^ {8}exclude: \$\{\{ fromJSON\(github\.event_name == '(\w+)' && '(\[.*\])' \|\| '(\[.*\])'\) \}\}$/.exec(text)).find((match) => match !== null);
  expect(line, 'the exclude expression').toBeDefined();
  const [, only, narrowed, otherwise] = line!;
  const excluded: Array<Record<string, string>> = JSON.parse(event === only ? narrowed! : otherwise!);
  return axis('os')
    .flatMap((os) => axis('node').map((node) => ({ os, node })))
    .filter((leg: Record<string, string>) => !excluded.some((rule) => Object.entries(rule).every(([key, value]) => leg[key] === value)))
    .map(({ os, node }) => `${os}, node ${node}`);
}

describe("the matrix's legs", () => {
  it('are four for a pull request: the floor and the current release on the gates\' image, and the floor on Windows and on macOS', () => {
    expect(legs('pull_request')).toEqual(['ubuntu-24.04, node 22', 'ubuntu-24.04, node 26', 'windows-2025, node 22', 'macos-26, node 22']);
  });

  // A push to main runs them all, and so does a run by hand: the release
  // reads main's run of the push, so every commit it can publish has run
  // every leg.
  it('are all twelve for a push to main and for a run by hand', () => {
    expect([...blocks(ci, 'on').keys()]).toEqual(['push', 'pull_request', 'workflow_dispatch']);
    for (const event of ['push', 'workflow_dispatch']) expect(legs(event), event).toHaveLength(12);
  });
});

describe("the release's CI", () => {
  const job = releaseJobs.get('ci') ?? [];
  const script = job.join('\n');

  it("is main's run of the commit it publishes, read and not run again (ADR-0019, amended 2026-12-06)", () => {
    expect(job.filter((line) => /^ {4}uses:/.test(line))).toEqual([]);
    expect(blocks(ci, 'on').has('workflow_call')).toBe(false);
    // Reading the runs is all it does: no checkout, no other permission.
    const permissions = job.slice(job.findIndex((line) => /^ {4}permissions:\s*$/.test(line)) + 1);
    expect(permissions.slice(0, permissions.findIndex((line) => !/^ {6}\S/.test(line)))).toEqual(['      actions: read']);
    expect(script).toContain('actions/workflows/ci.yml/runs?head_sha=$GITHUB_SHA');
    // Main's push run of the commit, and no other: not a run by hand, not the newest.
    expect(script).toContain('select(.event == "push" and .head_branch == "main")');
    expect(script).not.toContain('workflow_dispatch');
  });

  it('has a run of every commit on main to read: no push there ends the run of the one before', () => {
    const concurrency = ci.split('\n').map(code).map((line) => line.trimEnd());
    const at = concurrency.indexOf('concurrency:');
    expect(concurrency.slice(at + 1, at + 3)).toEqual(['  group: ci-${{ github.event.pull_request.number || github.sha }}', "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}"]);
  });

  it('packs and stages nothing unless main\'s CI passed and every mutant was set beside the baseline', () => {
    expect(needsOf(releaseJobs.get('verify') ?? [])).toEqual(['check', 'ci', 'sweep']);
    expect([...upstream(releaseJobs, 'publish')]).toEqual(expect.arrayContaining(['ci', 'sweep']));
    // A job runs after a failed one it needs only when its condition says so.
    for (const name of ['verify', 'publish']) {
      expect((releaseJobs.get(name) ?? []).filter((line) => /^ {4}if:.*\b(?:always|failure|cancelled)\(/.test(line)), name).toEqual([]);
    }
  });

  // The step is run where the workflow runs it, on Linux and in its bash,
  // with jq; elsewhere bash is another bash, or there is none.
  it.runIf(process.platform === 'linux')('waits ten minutes for a run that is not there yet, and fails at once on one that ended otherwise', () => {
    const lines = release.split('\n');
    const from = lines.findIndex((line) => line === '      - name: Wait for main\'s CI of this commit, and read how it ended');
    const run = lines.findIndex((line, i) => i > from && line === '        run: |');
    const body: string[] = [];
    for (const line of lines.slice(run + 1)) {
      if (line !== '' && !line.startsWith('          ')) break;
      body.push(line.slice(10));
    }
    const step = body.join('\n');
    expect(step).toContain('gh api ');
    const listed = (status: string, conclusion: string | null): string => JSON.stringify({ event: 'push', head_branch: 'main', status, conclusion, html_url: `u-${conclusion ?? status}` });
    /** The step, with gh answering each call with the next of `answers` (the last again past the end), and sleep saying how long. */
    const outcome = (answers: string[]): { status: number | null; slept: number[]; said: string } => {
      const dir = mkdtempSync(join(tmpdir(), `spec-guard-release-wait-${process.pid}-`));
      try {
        answers.forEach((answer, i) => writeFileSync(join(dir, String(i)), answer));
        const driver = [
          `gh() { n=$(cat "$DIR/n" 2>/dev/null || echo 0); echo $((n + 1)) > "$DIR/n"; if [ "$n" -ge ${answers.length} ]; then n=${answers.length - 1}; fi; cat "$DIR/$n"; }`,
          'sleep() { echo "slept $1"; }',
          'export GITHUB_STEP_SUMMARY="$DIR/summary" GITHUB_SHA=abc GITHUB_REPOSITORY=o/r',
          'set -e',
          step,
        ].join('\n');
        const bash = spawnSync('bash', ['-c', driver], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', DIR: dir } });
        const slept = (bash.stdout ?? '').split('\n').flatMap((line) => (/^slept (\d+)$/.exec(line) === null ? [] : [Number(line.slice(6))]));
        return { status: bash.status, slept, said: bash.stdout ?? '' };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    // Not listed yet, then running, then passed.
    const late = outcome(['[]', '[]', `[${listed('in_progress', null)}]`, `[${listed('completed', 'success')}]`]);
    expect([late.status, late.slept]).toEqual([0, [30, 30, 60]]);
    // Never there: twenty waits of thirty seconds, then the failure that says so.
    const never = outcome(['[]']);
    expect(never.status).toBe(1);
    expect(never.slept).toEqual(Array.from({ length: 20 }, () => 30));
    expect(never.said).toContain('there is no push run of it on main, ten minutes on');
    // Cancelled or failed: at once, and the run named.
    for (const ended of ['cancelled', 'failure']) {
      const one = outcome([`[${listed('completed', ended)}]`]);
      expect([one.status, one.slept], ended).toEqual([1, []]);
      expect(one.said, ended).toContain(`push ${ended} u-${ended}`);
    }
  });

  it("fails ci.yml with any of its jobs, since `all green` needs every one", () => {
    const others = [...ciJobs.keys()].filter((name) => name !== 'all-green');
    expect(needsOf(ciJobs.get('all-green') ?? []).sort()).toEqual(others.sort());
    expect(others).toEqual(expect.arrayContaining(['test', 'scan', 'coverage', 'mutation']));
  });
});
