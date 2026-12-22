/**
 * Documents made of labelled pieces, and what a reader must make of each.
 *
 * A piece says what it is: which `<!--` opens which comment, which is escaped,
 * which one its own comment quotes, whether that comment reads clean. What a
 * document of pieces must give is worked out from those labels by the rules
 * ADR-0021 states (amended 2026-12-22), and by a model of Markdown that knows
 * only the pieces. Nothing here asks the reader, its attribute reader or the
 * scanner, so a rule one of them has wrong is not wrong here with it.
 *
 * Where a comment runs past its own piece, its text is read a character at a
 * time by `readBody`, a second reading of the attributes and not a copy of the
 * first. No label can tell an opening that was a rule from one that is quoted
 * where the characters are the same (the two forms ADR-0021 leaves), so there
 * the exact form decides, as a regular expression over the text.
 */

type Quoted = 'on the line of the quote' | 'on a later line';

/** What a piece that closes its own comment says of it. */
interface Own {
  /** Whether its text is attributes, each after space, and nothing else. */
  clean: boolean;
  /** What a run is handed of it. */
  attributes: Record<string, string>;
  /** Whether the strict grammar reads it. */
  strict: boolean;
}

interface Opening {
  kind: string;
  /** The `@kind` of it. */
  sign: Token;
  own?: Own & { close: Token };
}

interface Token {
  type: 'text' | 'newline' | 'indent' | 'ticks' | 'pre' | 'end of pre' | 'comment' | 'sign' | 'close';
  text: string;
  /** Of a `<!--` that names a kind. */
  opening?: Opening;
  /** Whether an odd number of backslashes stands before a `<!--`. */
  escaped?: boolean;
  /** Where its own comment quotes a `<!--`, if it does. */
  quoted?: Quoted;
  /** Of `<!-->`, a whole comment. */
  empty?: boolean;
  /** Where it stands, once it is in a document. */
  at: number;
  end: number;
  line: number;
}

const token = (type: Token['type'], text: string, more: Partial<Token> = {}): Token => ({ type, text, at: 0, end: 0, line: 0, ...more });
const text = (value: string): Token => token('text', value);
const newline = (): Token => token('newline', '\n');
const indent = (): Token => token('indent', '    ');
const fence = (): Token => token('ticks', '```');
const tick = (): Token => token('ticks', '`');
const plain = (more: Partial<Token> = {}): Token => token('comment', '<!--', more);
const close = (): Token => token('close', '-->');

/** `<!-- @kind`, with `gap` between the two. */
function opens(kind: string, more: Partial<Token> = {}, gap: Token[] = [text(' ')]): Token[] {
  const sign = token('sign', `@${kind}`);
  return [plain({ opening: { kind, sign }, ...more }), ...gap, sign];
}

/** A comment closed in its own piece. */
function closed(kind: string, body: Token[], own: Own, more: Partial<Token> = {}): Token[] {
  const opening = opens(kind, more);
  const end = close();
  opening[0]!.opening!.own = { ...own, close: end };
  return [...opening, ...body, end];
}

/** An opening in a value of the comment around it, which the value hides where the rest of that comment reads clean. */
const example = (quoted: Quoted = 'on the line of the quote'): Token[] => opens('assert-count', { quoted });

const RULE: Own = { clean: true, attributes: { symbol: 'a', target: 'src' }, strict: true };
const QUOTES: Own = { clean: true, attributes: { symbol: '<!-- @assert-count', target: 'src' }, strict: true };
const NOTHING: Own = { clean: true, attributes: {}, strict: true };
const RULE_TEXT = ' symbol="a" target="src"';

/**
 * The pieces, by name. Each is made afresh for each place it takes in a
 * document. The words of their prose are none of an attribute's names that a
 * kind takes, so a comment that runs over them takes a word it does not know.
 */
const PIECES: Record<string, () => Token[]> = {
  ...Object.fromEntries(
    ['assert-absence', 'todo', 'spec-x'].flatMap((kind) => [
      [`@${kind}, closed`, () => closed(kind, [text(`${RULE_TEXT} `)], RULE)],
      [`@${kind}, quoting an opening`, () => closed(kind, [text(' symbol="'), ...example(), text('" target="src" ')], QUOTES)],
      [`@${kind}, quoting one beside a comma`, () => closed(kind, [text(' symbol="'), ...example(), text('", target="src" ')], { ...QUOTES, clean: false, strict: false })],
      [`@${kind} and -->`, () => closed(kind, [], NOTHING)],
      [`@${kind}, never closed`, () => [...opens(kind), text(RULE_TEXT)]],
      [`@${kind}, never closed, over a rule in quotes`, () => [...opens(kind), text(' x="b '), ...opens('assert-absence'), text(' symbol=a target=src"')]],
      [`@${kind}, escaped`, () => [text('Write \\'), ...opens(kind, { escaped: true }), text(' to tally.')]],
    ]),
  ),
  'an opening on the second line of a value': () =>
    closed('assert-absence', [text(' symbol="x'), newline(), ...example('on a later line'), text('" target="src" ')], { clean: true, attributes: { symbol: 'x\n<!-- @assert-count', target: 'src' }, strict: true }),
  'a value on the line after its name': () =>
    closed('assert-absence', [text(' symbol'), newline(), text('= "'), ...example(), text('" target="src" ')], { ...QUOTES, strict: false }),
  'an opening after \\"': () =>
    closed('assert-absence', [text(`${RULE_TEXT} reason="say \\"`), ...example(), text('\\" here" ')], { clean: true, attributes: { ...RULE.attributes, reason: 'say "<!-- @assert-count" here' }, strict: false }),
  'single quotes': () => closed('assert-absence', [text(" symbol='"), ...example(), text(`' target="src" `)], { ...QUOTES, strict: false }),
  'a quote left open, closed': () => closed('assert-absence', [text(' symbol=" target="src" ')], { clean: false, attributes: { symbol: ' target=', src: 'true' }, strict: false }),
  'a quote too many, closed': () => closed('assert-absence', [text(' symbol=a target=src" ')], { ...RULE, clean: false, strict: false }),
  'a double quote left open': () => [...opens('assert-absence'), text(' symbol="b')],
  'a single quote left open': () => [...opens('assert-absence'), text(" symbol='b")],
  'a kind nobody knows': () => closed('Assert-Nothing', [text(' symbol="a" ')], { clean: true, attributes: { symbol: 'a' }, strict: false }),
  'an escaped rule, closed': () => [text('\\'), ...closed('assert-absence', [text(`${RULE_TEXT} `)], RULE, { escaped: true })],
  'a rule after two backslashes': () => [text('\\\\'), ...closed('assert-absence', [text(`${RULE_TEXT} `)], RULE)],
  'an escaped rule that quotes an opening': () => [text('\\'), ...closed('assert-absence', [text(' symbol="'), ...example(), text('" target="src" ')], QUOTES, { escaped: true })],
  'an escaped rule over a comment': () => [text('\\'), ...closed('assert-absence', [text(`${RULE_TEXT} `), plain(), text(' ')], { ...RULE, clean: false, strict: false }, { escaped: true })],
  'an escaped rule over a rule in quotes': () => [
    text('\\'),
    ...closed(
      'assert-absence',
      [text(' symbol="see '), ...opens('assert-absence'), text(` symbol='zzz' target='src'", target="src" `)],
      { clean: false, attributes: { symbol: `see <!-- @assert-absence symbol='zzz' target='src'`, target: 'src' }, strict: false },
      { escaped: true },
    ),
  ],
  'an escaped rule no grammar reads, over a comment': () => [text('\\'), ...opens('assert-absence', { escaped: true }), text(' symbol="a" nope="b" '), plain(), text(' note '), close()],
  'a comment': () => [plain(), text(' note '), close()],
  '<!-->': () => [token('comment', '<!-->', { empty: true })],
  'a comment never closed': () => [plain(), text(' note')],
  'a backslash in a comment never closed': () => [plain(), text(' note \\'), ...opens('assert-count', { escaped: true }), text(RULE_TEXT)],
  'another tool\'s comment in a @todo': () => [...opens('todo'), text(' x '), ...opens('spec-x'), text(' a="b"')],
  '-->': () => [text('Then '), close()],
  'quotes in prose': () => [text(`Don't say "no".`)],
  'a fence': () => [fence(), newline(), ...closed('assert-count', [], NOTHING), newline(), fence()],
  'a fence over one never closed': () => [fence(), newline(), ...opens('assert-count'), newline(), fence()],
  'a fence over a -->': () => [fence(), newline(), text('close it with '), close(), newline(), fence()],
  'a fence never closed': () => [fence(), newline(), ...opens('assert-count'), text(' y')],
  'a code span': () => [text('Use '), tick(), ...opens('assert-count'), tick(), text(' here.')],
  'a <pre>': () => [token('pre', '<pre>'), newline(), ...opens('assert-count'), text(' p'), newline(), token('end of pre', '</pre>')],
  'indented code': () => [indent(), ...closed('assert-count', [text(' x ')], { clean: true, attributes: { x: 'true' }, strict: false })],
  'an opening whose @ is in code': () => [text('See the rule: '), ...opens('assert-absence', {}, [newline(), newline(), indent()]), text(RULE_TEXT)],
  'an opening whose <!-- is in code': () => [indent(), ...opens('assert-count', {}, [newline()])],
  'a <!-- with a code span before its @': () => [text('See \\'), plain({ escaped: true }), text(' '), tick(), text('x'), tick(), text(' @assert-absence symbol="zzz" target="src" '), close()],
};

/** The name of every piece. */
export const NAMES: readonly string[] = Object.keys(PIECES);

/** How two pieces are joined: by a blank line, a line end or a space. */
export type Join = 'blank line' | 'line' | 'space';

export interface Layout {
  /** What ends a line of the document. */
  ending?: '\n' | '\r\n' | '\r';
  /** Whether it begins with a byte-order mark. */
  mark?: boolean;
  /** Whether front matter that holds an opening comes first. */
  frontMatter?: boolean;
}

interface Line {
  start: number;
  end: number;
  tokens: Token[];
  frontMatter: boolean;
}

export interface LabelledDocument {
  source: string;
  tokens: Token[];
  lines: Line[];
}

/** The document these pieces make, `joins[i]` after the piece `i`. */
export function documentOf(names: readonly string[], joins: readonly Join[], { ending = '\n', mark = false, frontMatter = false }: Layout = {}): LabelledDocument {
  let source = mark ? String.fromCharCode(0xfeff) : '';
  const tokens: Token[] = [];
  const lines: Line[] = [];
  let line: Line = { start: source.length, end: 0, tokens: [], frontMatter };
  const put = (one: Token): void => {
    one.at = source.length;
    source += one.type === 'newline' ? ending : one.text;
    one.end = source.length;
    one.line = lines.length + 1;
    if (one.type !== 'newline') {
      line.tokens.push(one);
      tokens.push(one);
      return;
    }
    line.end = one.at;
    lines.push(line);
    line = { start: one.end, end: 0, tokens: [], frontMatter: line.frontMatter && lines.length < 3 };
  };
  if (frontMatter) for (const one of [text('---'), newline(), text('a: '), ...opens('assert-count'), newline(), text('---'), newline()]) put(one);
  names.forEach((name, i) => {
    for (const one of PIECES[name]!()) put(one);
    for (const one of joins[i] === 'space' ? [text(' ')] : joins[i] === 'line' ? [newline()] : [newline(), newline()]) put(one);
  });
  line.end = source.length;
  lines.push(line);
  return { source, tokens, lines };
}

/* ------------------------------------------------- what of it is Markdown's */

interface Range {
  start: number;
  end: number;
}

/**
 * The comments of a document as CommonMark has them, and what of it is code or
 * front matter, by these rules:
 *
 *  1. A comment that has begun covers everything to its `-->`: no fence, block,
 *     span or escape is read in it.
 *  2. A `<!--` that begins a line, after three spaces at most, and has no `-->`
 *     after it covers the rest of the document. Within a line it is then text;
 *     with one after it, it runs to it, over blank lines too, as spec-core's
 *     scanner has it.
 *  3. A line that begins with three backticks and has no other opens a fence,
 *     to the next line of nothing else or the end.
 *  4. A line that begins with `<pre>` is raw to the line with `</pre>`.
 *  5. A line of four spaces after a blank line, or after such a line, is code.
 *  6. Backticks open a span to the next as many in their paragraph, and are
 *     text with none. A paragraph ends at a blank line, and before a line that
 *     begins a comment, a fence or a `<pre>`.
 */
function scan({ source, tokens, lines }: LabelledDocument): { comments: Range[]; masks: Array<Range & { inside: string }>; view: string } {
  const comments: Range[] = [];
  const masks: Array<Range & { inside: string }> = [];
  const isBlank = (one: Token): boolean => one.text.trim() === '';
  const firsts = lines.map((line) => line.tokens.find((one) => !isBlank(one)));
  const isCode = (line: Line): boolean => line.tokens[0]?.type === 'indent';
  const isFence = (i: number): boolean => firsts[i]?.text === '```' && lines[i]!.tokens.filter((one) => one.type === 'ticks').length === 1;
  const isFenceEnd = (i: number): boolean => firsts[i]?.text === '```' && lines[i]!.tokens.every((one) => one === firsts[i] || isBlank(one));
  const leads = (i: number): boolean => firsts[i]?.type === 'comment' && !isCode(lines[i]!);
  const isParagraph = (i: number): boolean => i < lines.length && firsts[i] !== undefined && !leads(i) && !isFence(i) && firsts[i]!.type !== 'pre';

  /** Where what covers the text just read ends. */
  let covered = 0;
  const inline = (i: number): void => {
    for (const one of lines[i]!.tokens) {
      if (one.at < covered) continue;
      if (one.type === 'ticks') {
        let end: number | undefined;
        for (let j = i; end === undefined && (j === i || isParagraph(j)); j += 1) end = lines[j]!.tokens.find((other) => other.at > one.at && other.type === 'ticks' && other.text === one.text)?.end;
        if (end === undefined) continue;
        masks.push({ start: one.at, end, inside: 'code span' });
        covered = end;
      } else if (one.type === 'comment' && one.escaped !== true) {
        const end = one.empty === true ? one.end : tokens.find((other) => other.at > one.at && (other.type === 'close' || other.empty === true))?.end;
        if (end === undefined && !(leads(i) && one === firsts[i])) continue;
        covered = end ?? Number.POSITIVE_INFINITY;
        comments.push({ start: one.at, end: covered });
      }
    }
  };

  let block: 'fenced code' | 'raw HTML' | undefined;
  let codeMay = true;
  lines.forEach((line, i) => {
    const mask = (inside: string): void => void masks.push({ start: line.start, end: line.end, inside });
    const first = firsts[i];
    if (line.frontMatter) return mask('front matter');
    if (covered > line.start) {
      codeMay = first === undefined;
      return inline(i);
    }
    if (block !== undefined) {
      mask(block);
      if (block === 'fenced code' ? isFenceEnd(i) : line.tokens.some((one) => one.type === 'end of pre')) block = undefined;
      codeMay = false;
      return;
    }
    if (first === undefined) {
      codeMay = true;
      return;
    }
    if (codeMay && isCode(line)) return mask('indented code');
    codeMay = false;
    if (isFence(i)) block = 'fenced code';
    else if (first.type === 'pre') block = 'raw HTML';
    if (block !== undefined) return mask(block);
    inline(i);
  });

  let view = '';
  for (const { start, end } of masks) view += source.slice(view.length, start) + source.slice(start, end).replace(/[^\r\n]/g, ' ');
  return { comments, masks, view: view + source.slice(view.length) };
}

/* ------------------------------------------------------ what a comment holds */

/** What the two kinds the pieces use take, of the names the pieces write. */
const TAKES = new Set(['symbol', 'target', 'reason']);
const KNOWN = new Set(['assert-absence', 'assert-count']);

const isSpace = (character: string | undefined): boolean => character !== undefined && character.trim() === '';
const isLetter = (character: string): boolean => /[a-zA-Z]/.test(character);

/** The attributes of a comment's text, and whether it is nothing else, a character at a time. */
function readBody(body: string): Pick<Own, 'attributes' | 'clean'> {
  const attributes: Record<string, string> = {};
  let clean = true;
  let spaced = false;
  for (let i = 0; i < body.length; ) {
    if (isSpace(body[i]) || !isLetter(body[i]!)) {
      spaced = isSpace(body[i]);
      if (!spaced) clean = false;
      i += 1;
      continue;
    }
    if (!spaced) clean = false;
    let named = i;
    while (named < body.length && /[\w-]/.test(body[named]!)) named += 1;
    let equals = named;
    while (isSpace(body[equals])) equals += 1;
    let from = equals + 1;
    while (isSpace(body[from])) from += 1;
    let value: string | undefined;
    let end = named;
    if (body[equals] === '=' && (body[from] === '"' || body[from] === "'")) {
      let read = '';
      let at = from + 1;
      while (at < body.length && body[at] !== body[from]) {
        const escaped = body[at] === '\\' ? body[at + 1] : undefined;
        if (escaped === '\n' || escaped === '\r') at = body.length;
        else read += escaped === undefined ? body[at] : `"'\\`.includes(escaped) ? escaped : `\\${escaped}`;
        at += escaped === undefined ? 1 : 2;
      }
      if (at < body.length) {
        value = read;
        end = at + 1;
      }
    } else if (body[equals] === '=') {
      let at = from;
      while (at < body.length && !/[\s"'=<>`]/.test(body[at]!)) at += 1;
      if (at > from) {
        value = body.slice(from, at);
        end = at;
      }
    }
    attributes[body.slice(i, named).toLowerCase()] = value ?? 'true';
    spaced = false;
    i = end;
  }
  return { attributes, clean };
}

/** Whether the strict grammar reads a directive, of the ones the pieces and what runs over them make. */
function strictReads(kind: string, body: string): boolean {
  const seen = new Set<string>();
  let at = 0;
  for (const match of body.matchAll(/\s+([a-z][a-z0-9_-]*)=(?:"([^"]*)"|'([^']*)')/g)) {
    const [whole, name, double, single] = match;
    if (match.index !== at || seen.has(name!) || (single !== undefined && !single.includes('"')) || /\\(?:["'\\]|$)/.test(double ?? single!)) return false;
    seen.add(name!);
    at += whole.length;
  }
  return kind === kind.toLowerCase() && body.slice(at).trim() === '';
}

const ATTRIBUTE = String.raw`\s+[a-zA-Z][\w-]*(?:\s*=\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s"'=<>\x60]+))?`;
const KIND = String.raw`^<!--\s*@[a-zA-Z](?:(?!-->)[\w-])*`;
const CLEAN = new RegExp(String.raw`${KIND}(?:${ATTRIBUTE})*\s*-->$`);
const IN_VALUE = new RegExp(String.raw`${KIND}(?:${ATTRIBUTE})*\s+[a-zA-Z][\w-]*\s*=\s*(?:"(?:\\.|[^"\\\r\n])*|'(?:\\.|[^'\\\r\n])*)\\?$`);

/**
 * Whether the comment that opens at `holder`, and whose `-->` ends at `end`,
 * quotes the `<!--` at an offset: it reads clean, and the opening is in one of
 * its values, on the line of the opening quote.
 */
export function quotes(view: string, holder: number, end: number, at: number): boolean {
  return CLEAN.test(view.slice(holder, end)) && IN_VALUE.test(view.slice(holder, at));
}

/* ----------------------------------------------------------- what is expected */

/** What a reader must say of a document, by the offset of the opening it says it of. */
export interface Expected {
  /** Its text with code and front matter blanked. */
  view: string;
  /** Of each `@assert` that has a record: its reason, `invalid` where a finding is at it, `read` where a run is handed it. */
  records: Map<number, string>;
  findings: Map<number, 'never closed' | 'closed late' | 'unknown attribute' | 'unknown kind'>;
  /** What a run is handed, as the JSON of its attributes. */
  directives: Map<number, string>;
  /** What the strict grammar refuses besides. */
  refusals: Set<number>;
  masked: Map<number, string>;
}

/** What the rules make of a document, from its labels. */
export function expected(document: LabelledDocument): Expected {
  const { comments, masks, view } = scan(document);
  const records: Expected['records'] = new Map();
  const findings: Expected['findings'] = new Map();
  const directives: Expected['directives'] = new Map();
  const refusals: Expected['refusals'] = new Set();
  const masked: Expected['masked'] = new Map();

  const maskAt = (offset: number): string | undefined => masks.find(({ start, end }) => start <= offset && offset < end)?.inside;
  const isAssert = ({ opening }: Token): boolean => /^assert/i.test(opening!.kind);
  const isSpec = ({ opening }: Token): boolean => opening!.kind.startsWith('spec-');
  const shown = document.tokens.filter((one) => maskAt(one.at) === undefined);
  const ends = shown.filter((one) => one.type === 'close' || one.empty === true);
  const openings: Token[] = [];
  for (const one of document.tokens) {
    if (one.opening === undefined) continue;
    const inside = maskAt(one.opening.sign.at) ?? maskAt(one.at);
    if (inside === undefined) openings.push(one);
    else if (isAssert(one)) {
      records.set(one.at, `inside ${inside}`);
      masked.set(one.at, inside);
    }
  }

  for (let i = 0; i < openings.length; ) {
    const holder = openings[i]!;
    const { kind, sign, own } = holder.opening!;
    i += 1;
    const end = ends.find((one) => one.end > sign.at);
    const body = view.slice(sign.end, end === undefined ? undefined : end.end - 3);
    const read = own !== undefined && own.close === end ? own : { ...readBody(body), strict: strictReads(kind, body) };
    const isQuoted = (one: Token): boolean =>
      end !== undefined && (read === own ? own.clean && one.quoted === 'on the line of the quote' : quotes(view, holder.at, end.end, one.at));
    const isIn = (one: Token): boolean => one.at > holder.at && (end === undefined || one.at < end.end - 3);
    const another = shown.some((one) => one.type === 'comment' && isIn(one) && !isQuoted(one));
    const unknown = !KNOWN.has(kind) ? 'unknown kind' : Object.keys(read.attributes).some((name) => !TAKES.has(name)) ? 'unknown attribute' : undefined;

    const escaped = holder.escaped === true && !comments.some(({ start, end: to }) => start <= holder.at && holder.at < to);
    if (escaped && (end === undefined || another) && !(end !== undefined && unknown === undefined)) {
      if (isAssert(holder)) records.set(holder.at, 'never closed');
      if (isAssert(holder) || isSpec(holder)) refusals.add(holder.at);
      continue;
    }

    const inside: Token[] = [];
    for (; i < openings.length && isIn(openings[i]!); i += 1) if (!isQuoted(openings[i]!)) inside.push(openings[i]!);
    const held = inside.filter(isAssert);
    for (const one of held) records.set(one.at, `inside the comment at line ${holder.line}`);
    if (held.length > 0 || (isAssert(holder) && (end === undefined || another))) {
      findings.set(holder.at, end === undefined ? 'never closed' : 'closed late');
    } else if (end === undefined) {
      const refused = isSpec(holder) ? holder : inside.find(isSpec);
      if (refused !== undefined) refusals.add(refused.at);
    } else if (isSpec(holder) && another) {
      refusals.add(holder.at);
    } else if (isAssert(holder) && unknown !== undefined) {
      findings.set(holder.at, unknown);
    } else if (isAssert(holder)) {
      directives.set(holder.at, JSON.stringify(read.attributes));
      if (!read.strict) refusals.add(holder.at);
    }
    if (isAssert(holder)) records.set(holder.at, findings.has(holder.at) ? 'invalid' : 'read');
  }
  return { view, records, findings, directives, refusals, masked };
}
