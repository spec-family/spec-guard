/**
 * The options a project keeps in its `package.json`, under `"specGuard"`, or
 * in a `.spec-guard.json` of their own.
 *
 * Validated from a value, never read from a file: the command line reads the
 * file, and every malformed option can then be tested on a plain object. The
 * keys are the options that are a project's policy - which specs, and how
 * strictly to hold them - and nothing that describes one invocation. See
 * ADR-0014.
 */

import { claimsConfigError, type ClaimsConfig } from './claims.js';
import { citeFamilyError } from './cites.js';
import { commentTable } from './comments.js';
import type { EnginePreference } from './engine.js';
import { excludeListError, patternListError, specPatternError } from './glob.js';
import { WIDENING_ATTRIBUTES } from './grammar.js';
import type { CiteFamily, Grammar } from './types.js';

/** The name the options sit under in `package.json`. */
export const CONFIG_KEY = 'specGuard';

/**
 * The file that holds the options on its own, for a root with no `package.json`
 * to put them in - a Rust, Go or .NET repository, say.
 */
export const CONFIG_FILE = '.spec-guard.json';

/** What a project's configuration can set, each under its own name. */
export interface ProjectConfig {
  specs?: string[];
  exclude?: string[];
  engine?: EnginePreference;
  strict?: boolean;
  allowMissingTargets?: boolean;
  allowEmptyScope?: boolean;
  /**
   * `true` runs the rules of every document whatever its status, as
   * `--ignore-status` does; a list of spec patterns reads the documents it
   * matches with no status, in force (ADR-0010, amended 2026-11-11).
   */
  ignoreStatus?: boolean | string[];
  includeSpecs?: boolean;
  defaultSkips?: boolean;
  /** A file's comment syntax, by extension or by file name: `{ ".dsl": "c-like" }` (ADR-0006). */
  comments?: Record<string, string>;
  /**
   * The folders where module names start, root-relative, in the order they
   * are tried: the family's `roots` (spec-core's ADR-0005). Lean reads them
   * (ADR-0008, amended for Lean).
   */
  roots?: string[];
  /**
   * The directive grammar: `"lenient"`, the default, `"strict"`, or
   * `{ "mode": "strict", "allow": ["regex"] }` with the attributes that widen
   * a match a strict rule may write (ADR-0021).
   */
  grammar?: GrammarConfig;
  maxSnippets?: number;
  concurrency?: number;
  /** The documents code comments cite, for `spec-guard cites`: an id template and the files it names. */
  cites?: CiteFamily[];
  /** The documents whose list items are claims, the labels, and what each asks, for `spec-guard claims` (ADR-0020). */
  claims?: ClaimsConfig;
}

export type ConfigKey = keyof ProjectConfig;

/** The configuration's `grammar`, as written. */
export type GrammarConfig = 'lenient' | 'strict' | { mode: 'lenient' | 'strict'; allow?: string[] };

/** The grammar a configuration's `grammar` names, its `allow` read only under strict. */
export function grammarOf(value: GrammarConfig): Grammar {
  if (typeof value === 'string') return { mode: value, allow: [] };
  return value.mode === 'strict' ? { mode: 'strict', allow: [...(value.allow ?? [])] } : { mode: 'lenient', allow: [] };
}

/** Every key, in the order the documentation lists them. */
export const CONFIG_KEYS: readonly ConfigKey[] = [
  'specs',
  'exclude',
  'engine',
  'strict',
  'allowMissingTargets',
  'allowEmptyScope',
  'ignoreStatus',
  'includeSpecs',
  'defaultSkips',
  'comments',
  'roots',
  'grammar',
  'maxSnippets',
  'concurrency',
  'cites',
  'claims',
];

/**
 * Options that exist on the command line and are refused here by name.
 *
 * Each describes one invocation rather than a project. `"format": "sarif"`
 * would make every developer's local run print SARIF, and `root` is where the
 * configuration was found in the first place.
 */
export const INVOCATION_OPTIONS: ReadonlySet<string> = new Set([
  'root',
  'format',
  'json',
  'verbose',
  'color',
  'failFast',
  'printBaseline',
  'allowEmpty',
  'watch',
]);

/** A configuration that cannot be used, with the words to say why. */
export class ConfigError extends Error {}

/**
 * The names an engine is asked for by. A map, because the name is typed on a
 * command line or in a file and an object answers to more names than it was
 * given: `--engine constructor` was an engine, neither `auto` nor the
 * scanner, and so ran ripgrep.
 */
const ENGINE_ALIASES: ReadonlyMap<string, EnginePreference> = new Map<string, EnginePreference>([
  ['auto', 'auto'],
  ['rg', 'ripgrep'],
  ['ripgrep', 'ripgrep'],
  ['js', 'javascript'],
  ['javascript', 'javascript'],
  ['node', 'javascript'],
]);

/**
 * The engine a name asks for, whether the name came from a flag or a file.
 *
 * One function, so `--engine rgg` and `"engine": "rgg"` fail with the same
 * words. Case is ignored, as the flag always has.
 */
export function engineNamed(name: string): EnginePreference {
  const engine = ENGINE_ALIASES.get(name.toLowerCase());
  if (engine === undefined) throw new ConfigError(`Unknown engine "${name}". Expected auto, rg or js.`);
  return engine;
}

/** A value as a message names it: `"yes"`, `3`, `null`, an array, an object. */
function describe(value: unknown): string {
  if (Array.isArray(value)) return 'an array';
  if (value !== null && typeof value === 'object') return 'an object';
  return JSON.stringify(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Checks one key's value, or says what is wrong with it.
 *
 * A string is not a boolean and a number in a string is not a number. JSON has
 * both types, and accepting `"true"` would be a second grammar for one file.
 */
function checkValue(key: ConfigKey, value: unknown): string | null {
  switch (key) {
    case 'specs': {
      if (!(Array.isArray(value) && value.length > 0 && value.every((entry) => typeof entry === 'string' && entry.trim() !== ''))) {
        return `must be a non-empty list of spec globs, got ${describe(value)}`;
      }
      // Refused here, where the file and the key can be named, rather than when
      // the run expands it: `docs/**.md` read either way it could be read
      // would find a different set of documents than someone meant.
      const error = patternListError(value as string[], specPatternError);
      return error === null ? null : `has an ${error}`;
    }
    case 'exclude': {
      if (!(Array.isArray(value) && value.every((entry) => typeof entry === 'string' && entry.trim() !== ''))) {
        return `must be a list of paths or globs to exclude, got ${describe(value)}`;
      }
      // A list copied from .gitignore is the usual source: its "!" lines would
      // otherwise be dropped, and the exclusion left wider than it reads.
      const error = excludeListError(value as string[]);
      return error === null ? null : `has an ${error}`;
    }
    case 'ignoreStatus': {
      if (typeof value === 'boolean') return null;
      // An empty list says nothing, and is refused as a key written for
      // nothing would be: `false` is the way to say no document.
      if (!(Array.isArray(value) && value.length > 0 && value.every((entry) => typeof entry === 'string' && entry.trim() !== ''))) {
        return `must be true, false or a non-empty list of spec globs whose documents' status is not read, got ${describe(value)}`;
      }
      // Read as `specs` is, and refused as it is: a glob read either way it
      // could be read would leave a different set of documents in force.
      const error = patternListError(value as string[], specPatternError);
      if (error !== null) return `has an ${error}`;
      // Two that `specs` takes are refused here, so that every list
      // spec-graph's `ignoreStatus` takes means the same in both tools and
      // the rest are refused by both (spec-core's ADR-0005): the root, which
      // names every document, and a pattern that starts with "!", which would
      // be a path that matches nothing.
      const root = (value as string[]).find((entry) => ROOT_PATTERNS.has(entry));
      if (root !== undefined) {
        return `has "${root}" in it, which names every document: a list names the documents whose status is not read, and true runs the rules of every document`;
      }
      const negated = (value as string[]).find((entry) => entry.startsWith('!'));
      return negated === undefined ? null : `has "${negated}" in it, and a list takes nothing back: name only the documents whose status is not read`;
    }
    case 'engine':
      return typeof value === 'string' ? null : `must be a string, got ${describe(value)}`;
    case 'maxSnippets':
      return Number.isInteger(value) && (value as number) >= 0 ? null : `must be an integer, 0 or more, got ${describe(value)}`;
    case 'concurrency':
      return Number.isInteger(value) && (value as number) >= 1 ? null : `must be an integer, 1 or more, got ${describe(value)}`;
    case 'cites':
      return citesIssue(value);
    case 'claims':
      return claimsConfigError(value);
    case 'comments':
      return commentsIssue(value);
    case 'roots':
      return rootsIssue(value);
    case 'grammar':
      return grammarIssue(value);
    default:
      return typeof value === 'boolean' ? null : `must be true or false, got ${describe(value)}`;
  }
}

/**
 * What is wrong with a `roots` list, or null.
 *
 * Each entry is a folder below the root, written as a path and nothing else:
 * no glob, which would make a root a set of folders and the order among them
 * nobody's; no `.` or `..` segment, no backslash and nothing absolute, so
 * one string names one folder on every system; and none twice. A folder
 * that is not there is refused when the run starts, where the tree is read.
 */
function rootsIssue(value: unknown): string | null {
  if (!(Array.isArray(value) && value.every((entry) => typeof entry === 'string'))) {
    return `must be a list of folders where module names start, got ${describe(value)}`;
  }
  for (const [index, entry] of (value as string[]).entries()) {
    const segments = entry.replace(/\/$/, '').split('/');
    const problem =
      entry.includes('\\') ? 'a backslash; write / between folders'
      : entry.startsWith('/') || /^[A-Za-z]:/.test(entry) ? 'an absolute path; write the folder relative to the root'
      : /[*?[\]{}!]/.test(entry) ? 'a glob; name one folder'
      : segments.some((segment) => segment === '' || segment === '.' || segment === '..') ? 'an empty, "." or ".." segment; name a folder below the root'
      : (value as string[]).indexOf(entry) !== index ? 'a folder named twice'
      : null;
    if (problem !== null) return `has ${JSON.stringify(entry)} in it, which is ${problem}`;
  }
  return null;
}

/** The keys the object form of `grammar` takes, and no others. */
const GRAMMAR_KEYS: readonly string[] = ['mode', 'allow'];

/**
 * What is wrong with a `grammar`, or null.
 *
 * `allow` names attributes from a closed list, once each, and only beside
 * `"mode": "strict"`: beside lenient it would allow what is never refused,
 * and say a project reads its rules more strictly than it does.
 */
function grammarIssue(value: unknown): string | null {
  const expected = `must be "lenient", "strict" or { "mode": "strict", "allow": [...] }, got ${describe(value)}`;
  if (value === 'lenient' || value === 'strict') return null;
  if (!isObject(value)) return expected;
  const unknown = Object.keys(value).find((key) => !GRAMMAR_KEYS.includes(key));
  if (unknown !== undefined) return `has "${unknown}", which it does not take: it takes mode and allow`;
  if (value.mode !== 'lenient' && value.mode !== 'strict') return `has a mode that must be "lenient" or "strict", got ${describe(value.mode)}`;
  const allow: unknown = value.allow;
  if (allow === undefined) return null;
  if (value.mode !== 'strict') return 'has "allow" beside "mode": "lenient", which refuses nothing to allow: write "mode": "strict", or leave "allow" out';
  if (!(Array.isArray(allow) && allow.every((entry): entry is string => typeof entry === 'string'))) {
    return `has an "allow" that must be a list of ${WIDENING_ATTRIBUTES.join(' and ')}, got ${describe(allow)}`;
  }
  for (const [index, entry] of allow.entries()) {
    if (!WIDENING_ATTRIBUTES.includes(entry)) return `has ${JSON.stringify(entry)} in "allow", which only ${WIDENING_ATTRIBUTES.join(' and ')} can be`;
    if (allow.indexOf(entry) !== index) return `has ${JSON.stringify(entry)} twice in "allow"`;
  }
  return null;
}

/** What names the root as a spec pattern: every Markdown file under it. */
const ROOT_PATTERNS: ReadonlySet<string> = new Set(['.', './']);

/** The keys a `cites` entry takes, and no others; which go together is the shape's to say. */
const CITE_KEYS: readonly string[] = ['id', 'files', 'headings', 'level'];

/** The keys a `cites` entry holds as text, where it holds them. */
const CITE_TEXT_KEYS: readonly string[] = ['files', 'headings'];

/**
 * What is wrong with a `cites` list, or null.
 *
 * Each entry names one family of documents, in one of three shapes:
 * `{ "id": "ADR-{n}", "files": "docs/adr/{n}-*.md" }`, `{ "id": "[[{slug}]]",
 * "files": "docs/records/{slug}.md" }` or `{ "id": "[[{slug}]]", "headings":
 * "docs/rules/*.md", "level": 2 }`. A key an entry does not take is refused
 * rather than ignored, as an unknown option is: `"glob"` written for
 * `"files"` would otherwise be a family with no documents. So is a key its
 * shape does not take (`citeFamilyError`).
 */
function citesIssue(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) {
    return `must be a non-empty list of entries such as { "id": "ADR-{n}", "files": "docs/adr/{n}-*.md" }, got ${describe(value)}`;
  }
  for (const [index, entry] of value.entries()) {
    const which = `entry ${index + 1}`;
    if (!isObject(entry)) return `${which} must be an object with "id" and "files" or "headings", got ${describe(entry)}`;
    const unknown = Object.keys(entry).find((key) => !CITE_KEYS.includes(key));
    if (unknown !== undefined) return `${which} has an unknown key "${unknown}"; an entry takes id, files, headings and level`;
    if (typeof entry['id'] !== 'string') return `${which} needs "id" as a string, got ${describe(entry['id'])}`;
    for (const key of CITE_TEXT_KEYS) {
      if (key in entry && typeof entry[key] !== 'string') return `${which} needs "${key}" as a string, got ${describe(entry[key])}`;
    }
    if ('level' in entry && typeof entry['level'] !== 'number') return `${which} needs "level" as a number, got ${describe(entry['level'])}`;
    // Each key is of its type: the checks above returned for one that is not.
    const issue = citeFamilyError(entry as unknown as CiteFamily);
    if (issue !== null) return `${which}: ${issue}`;
  }
  return null;
}

/**
 * What is wrong with a `comments` object, or null: each key an extension or
 * a file name, each value a profile's name, and no extension named twice in
 * two cases. An empty object says nothing, and is refused as a key written
 * for nothing would be.
 */
function commentsIssue(value: unknown): string | null {
  if (!isObject(value) || Object.keys(value).length === 0) {
    return `must be an object such as { ".dsl": "c-like" }, got ${describe(value)}`;
  }
  // The table checks each entry as it reads it, and says what it found wrong
  // in the words a run would refuse it with.
  try {
    commentTable(value as Record<string, string>);
  } catch (error) {
    return `has ${(error as Error).message}`;
  }
  return null;
}

/** Where a configuration came from: the file a report names, and what it said. */
export interface FoundConfig {
  config: ProjectConfig;
  file: string;
}

/**
 * A file's text, or null when it is not there.
 *
 * A file that is not there - or a root that is not a directory - is no
 * configuration. A file that is there and cannot be read is an error, because
 * nobody can tell what it would have said.
 */
async function readIfPresent(read: (file: string) => Promise<string>, path: string, name: string, what: string): Promise<string | null> {
  try {
    return await read(path);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw new ConfigError(`${name} could not be read (${(error as Error).message}), so ${what} cannot be read.`);
  }
}

/**
 * The configuration of a root, from `package.json` or `.spec-guard.json`.
 *
 * The reader is a parameter because this module reads nothing itself: the
 * command line passes the filesystem, and a watch session passes the door that
 * records what it read, so an edit to either file reaches the session like an
 * edit to any other file.
 *
 * Options in both files are an error rather than one file winning: whichever
 * lost would be a configuration somebody wrote and nothing reads.
 */
export async function findConfig(root: string, read: (file: string) => Promise<string>): Promise<FoundConfig> {
  // Joined by hand rather than with node:path, which nothing else here needs: a
  // root with either separator at its end is still one root.
  const base = root.replace(/[\\/]+$/, '');
  // No package.json holds no options, as one without "specGuard" does. A test
  // for the difference could observe nothing: CI's sweep of it survived.
  const manifest = (await readIfPresent(read, `${base}/package.json`, 'package.json', `its "${CONFIG_KEY}" options`)) ?? '{}';
  const standalone = await readIfPresent(read, `${base}/${CONFIG_FILE}`, CONFIG_FILE, 'its options');

  const fromManifest = manifestOptions(manifest, 'package.json');
  if (standalone === null) {
    return { config: fromManifest === undefined ? {} : checkOptions(fromManifest, 'package.json', true), file: 'package.json' };
  }
  if (fromManifest !== undefined) {
    throw new ConfigError(
      `Options are set in both package.json ("${CONFIG_KEY}") and ${CONFIG_FILE}. Keep them in one of the two, so that no option is written somewhere nothing reads.`,
    );
  }
  return { config: parseStandaloneConfig(standalone), file: CONFIG_FILE };
}

/** The configuration of a root, wherever it is kept. See `findConfig`. */
export async function loadConfig(root: string, read: (file: string) => Promise<string>): Promise<ProjectConfig> {
  return (await findConfig(root, read)).config;
}

/**
 * What the JSON parser said, on one line. It quotes a short text whole, line
 * breaks and all, and a file of three lines made a refusal of three.
 */
function parserSaid(error: unknown): string {
  return (error as Error).message.replace(/\s+/g, ' ');
}

/**
 * A file's text without the byte order mark an editor on Windows may write
 * first, which `JSON.parse` refuses with a message that quotes a character
 * nobody can see. spec-graph and spec-brief read past one.
 */
function withoutMark(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** The `"specGuard"` value of a `package.json`'s text, unchecked, or undefined when there is none. */
function manifestOptions(text: string, file: string): unknown {
  let manifest: unknown;
  try {
    manifest = JSON.parse(withoutMark(text));
  } catch (error) {
    throw new ConfigError(`${file} is not valid JSON (${parserSaid(error)}), so its "${CONFIG_KEY}" options cannot be read.`);
  }
  return isObject(manifest) ? manifest[CONFIG_KEY] : undefined;
}

/**
 * Checks every option, naming the file and the key of the first that cannot be
 * used. `nested` says the options sit under `"specGuard"`, which the names in a
 * message then include.
 */
function checkOptions(options: unknown, file: string, nested: boolean): ProjectConfig {
  const name = (key: string): string => (nested ? `"${CONFIG_KEY}.${key}"` : `"${key}"`);
  if (!isObject(options)) {
    throw new ConfigError(
      nested ? `${file}: "${CONFIG_KEY}" must be an object, got ${describe(options)}.` : `${file} must hold an object of options, got ${describe(options)}.`,
    );
  }

  const config: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (INVOCATION_OPTIONS.has(key)) {
      throw new ConfigError(`${file}: ${name(key)} is chosen on the command line, not in ${file}.`);
    }
    if (!(CONFIG_KEYS as readonly string[]).includes(key)) {
      throw new ConfigError(`${file}: unknown option "${key}"${nested ? ` in "${CONFIG_KEY}"` : ''}. Options are ${CONFIG_KEYS.join(', ')}.`);
    }
    const issue = checkValue(key as ConfigKey, value);
    if (issue !== null) throw new ConfigError(`${file}: ${name(key)} ${issue}.`);
    try {
      config[key] = key === 'engine' ? engineNamed(value as string) : value;
    } catch (error) {
      throw new ConfigError(`${file}: ${name(key)}: ${(error as Error).message}`);
    }
  }
  return config as ProjectConfig;
}

/**
 * The configuration in a `package.json`'s text, or none.
 *
 * A `package.json` with no `"specGuard"` is no configuration rather than a
 * mistake. Anything else that cannot be used throws a `ConfigError` naming the
 * file and the key, so a run never starts under options nobody meant.
 */
export function parseConfig(text: string, file = 'package.json'): ProjectConfig {
  const options = manifestOptions(text, file);
  return options === undefined ? {} : checkOptions(options, file, true);
}

/** The configuration in a `.spec-guard.json`'s text: the options, at the top level. */
export function parseStandaloneConfig(text: string, file = CONFIG_FILE): ProjectConfig {
  let options: unknown;
  try {
    options = JSON.parse(withoutMark(text));
  } catch (error) {
    throw new ConfigError(`${file} is not valid JSON (${parserSaid(error)}), so its options cannot be read.`);
  }
  return checkOptions(options, file, false);
}
