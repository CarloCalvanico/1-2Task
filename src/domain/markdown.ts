/**
 * Light markdown for notes and comments, parsed into a small, safe AST.
 *
 * The UI renders the AST with React elements; nothing here ever produces HTML, so tags and
 * entities in the source stay literal text. Links are only emitted for `https:`, `http:` and
 * `mailto:` destinations; any other link renders as the plain text of its source.
 *
 * Blocks: paragraphs (blank-line separated; single newlines stay as "\n" inside text nodes),
 * `#`..`###` headings, `- `/`* ` and `1. ` lists, `> ` quotes and `- [ ] `/`- [x] ` checkboxes.
 * Inline: `**bold**`, `__bold__`, `*italic*`, `_italic_` (never inside words), `` `code` ``,
 * `~~strike~~`, `[text](url)`, bare `http(s)://` autolinks and backslash escapes. Delimiters follow
 * simplified CommonMark flanking rules; unclosed markers render literally.
 */

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'bold'; children: Inline[] }
  | { type: 'italic'; children: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'strike'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] };

export type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'list'; ordered: boolean; items: Inline[][] }
  | { type: 'heading'; level: 1 | 2 | 3; children: Inline[] }
  | { type: 'quote'; children: Inline[] }
  | { type: 'checkbox'; checked: boolean; children: Inline[] };

// ---------------------------------------------------------------------------------------------
// Blocks

const HEADING = /^ {0,3}(#{1,3})[ \t]+(.*)$/;
const CHECKBOX = /^\s*[-*][ \t]+\[([ xX])\](?:[ \t]+(.*))?$/;
const BULLET = /^\s*[-*][ \t]+(.*)$/;
const ORDERED = /^\s*\d{1,9}\.[ \t]+(.*)$/;
const QUOTE = /^\s*>[ \t]?(.*)$/;

type OpenBlock =
  | { kind: 'paragraph' | 'quote'; lines: string[] }
  | { kind: 'list'; ordered: boolean; items: string[] };

function closeBlock(open: OpenBlock | null, blocks: Block[]): null {
  if (open?.kind === 'list') {
    blocks.push({ type: 'list', ordered: open.ordered, items: open.items.map(parseInline) });
  } else if (open) {
    blocks.push({ type: open.kind, children: parseInline(open.lines.join('\n')) });
  }
  return null;
}

export function parseMarkdown(src: string): Block[] {
  const blocks: Block[] = [];
  let open: OpenBlock | null = null;
  for (const line of src.replace(/\r\n?/g, '\n').split('\n')) {
    if (line.trim() === '') {
      // A list stays open across blank lines so "1. a\n\n2. b" stays one numbered list.
      if (open?.kind !== 'list') open = closeBlock(open, blocks);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      open = closeBlock(open, blocks);
      const level = (heading[1] ?? '#').length as 1 | 2 | 3;
      blocks.push({ type: 'heading', level, children: parseInline((heading[2] ?? '').trim()) });
      continue;
    }
    const checkbox = CHECKBOX.exec(line);
    if (checkbox) {
      open = closeBlock(open, blocks);
      blocks.push({
        type: 'checkbox',
        checked: checkbox[1] !== ' ',
        children: parseInline((checkbox[2] ?? '').trim()),
      });
      continue;
    }
    const bullet = BULLET.exec(line);
    const item = bullet ?? ORDERED.exec(line);
    if (item) {
      const ordered = bullet === null;
      const content = (item[1] ?? '').trim();
      if (open?.kind === 'list' && open.ordered === ordered) {
        open.items.push(content);
      } else {
        closeBlock(open, blocks);
        open = { kind: 'list', ordered, items: [content] };
      }
      continue;
    }
    const quote = QUOTE.exec(line);
    const kind = quote ? 'quote' : 'paragraph';
    if (open?.kind !== kind) {
      closeBlock(open, blocks);
      open = { kind, lines: [] };
    }
    open.lines.push((quote ? (quote[1] ?? '') : line).trim());
  }
  closeBlock(open, blocks);
  return blocks;
}

// ---------------------------------------------------------------------------------------------
// Inline

type Marker = '**' | '__' | '*' | '_' | '~~';

/** Deepest emphasis nesting; deeper markers render literally. */
const MAX_DEPTH = 6;
/** Longest link text and destination considered, which bounds the cost of a stray `[`. */
const MAX_LABEL = 1000;
const MAX_DEST = 2048;
const ESCAPABLE = new Set('!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~');
const WORD_CHAR = /[\p{L}\p{N}]/u;
const SPACE = /\s/;
const AUTOLINK = /https?:\/\/[^\s<>"`]+/iy;
const SAFE_PREFIX = /^(?:https?:\/\/|mailto:)/i;
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const TRAILING_PUNCT = new Set(['.', ',', ':', ';', '!', '?', "'", '*', '_', '~']);

interface Parsed {
  node: Inline;
  end: number;
}

interface SeqResult {
  nodes: Inline[];
  end: number;
  closed: boolean;
}

interface Ctx {
  s: string;
  /** Inside link text: no nested links or autolinks. */
  noLinks: boolean;
  /** Start (inclusive) and end (exclusive) of the run of equal characters at each index. */
  runStart: Int32Array;
  runEnd: Int32Array;
  /** Last index of each delimiter character whose run can close; -1 when none. */
  lastClose: Map<string, number>;
  /** `${contentStart}:${marker}:${depth}` of emphasis attempts that found no closer. */
  failed: Set<string>;
  /** Code spans, links and autolinks by start index (null = not one). */
  memo: Map<number, Parsed | null>;
  /** Scan steps left before emphasis stops nesting, which keeps adversarial input linear. */
  budget: number;
}

class InlineBuilder {
  private readonly nodes: Inline[] = [];
  private buf = '';

  text(text: string): void {
    this.buf += text;
  }

  push(node: Inline): void {
    if (node.type === 'text') {
      this.buf += node.text;
      return;
    }
    this.flush();
    this.nodes.push(node);
  }

  done(): Inline[] {
    this.flush();
    return this.nodes;
  }

  private flush(): void {
    if (this.buf === '') return;
    this.nodes.push({ type: 'text', text: this.buf });
    this.buf = '';
  }
}

const isSpace = (ch: string): boolean => ch === '' || SPACE.test(ch);
const isWord = (ch: string): boolean => ch !== '' && WORD_CHAR.test(ch);
const textNode = (text: string): Inline => ({ type: 'text', text });

/** Whether the delimiter run `[a, b)` of `ch` can open emphasis (left-flanking). */
function canOpenRun(s: string, ch: string, a: number, b: number): boolean {
  return !isSpace(s.charAt(b)) && !(ch === '_' && isWord(s.charAt(a - 1)));
}

/** Whether the delimiter run `[a, b)` of `ch` can close emphasis (right-flanking). */
function canCloseRun(s: string, ch: string, a: number, b: number): boolean {
  return !isSpace(s.charAt(a - 1)) && !(ch === '_' && isWord(s.charAt(b)));
}

function makeCtx(s: string, noLinks: boolean): Ctx {
  const n = s.length;
  const runStart = new Int32Array(n);
  const runEnd = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    runStart[i] = i > 0 && s.charAt(i - 1) === s.charAt(i) ? (runStart[i - 1] ?? 0) : i;
  }
  for (let i = n - 1; i >= 0; i--) {
    runEnd[i] = i < n - 1 && s.charAt(i + 1) === s.charAt(i) ? (runEnd[i + 1] ?? n) : i + 1;
  }
  const lastClose = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const ch = s.charAt(i);
    if (
      (ch === '*' || ch === '_' || ch === '~') &&
      canCloseRun(s, ch, runStart[i] ?? i, runEnd[i] ?? i + 1)
    ) {
      lastClose.set(ch, i);
    }
  }
  return {
    s,
    noLinks,
    runStart,
    runEnd,
    lastClose,
    failed: new Set(),
    memo: new Map(),
    budget: 50 * n + 1000,
  };
}

function parseInline(s: string): Inline[] {
  return parseSeq(makeCtx(s, false), 0, null, 0).nodes;
}

/** True for absolute `http:`, `https:` and `mailto:` URLs without whitespace or control chars. */
function isSafeHref(href: string): boolean {
  if (!SAFE_PREFIX.test(href) || SPACE.test(href)) return false;
  for (let i = 0; i < href.length; i++) {
    const code = href.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  try {
    return SAFE_PROTOCOLS.has(new URL(href).protocol);
  } catch {
    return false;
  }
}

function memoized(ctx: Ctx, i: number, parse: () => Parsed | null): Parsed | null {
  const hit = ctx.memo.get(i);
  if (hit !== undefined) return hit;
  const result = parse();
  ctx.memo.set(i, result);
  return result;
}

/** A code span opening at `i`, or the literal backtick run when it has no closing run. */
function parseCode(ctx: Ctx, i: number): Parsed {
  const result = memoized(ctx, i, () => {
    const { s } = ctx;
    const open = (ctx.runEnd[i] ?? i + 1) - i;
    const fence = '`'.repeat(open);
    let from = i + open;
    for (;;) {
      const k = s.indexOf(fence, from);
      if (k === -1) return { node: textNode(fence), end: i + open };
      const e = ctx.runEnd[k] ?? k + open;
      if (e - k === open) {
        let text = s.slice(i + open, k).replace(/\n/g, ' ');
        if (text.length > 2 && text.startsWith(' ') && text.endsWith(' ') && text.trim() !== '') {
          text = text.slice(1, -1);
        }
        return { node: { type: 'code', text }, end: e };
      }
      from = e;
    }
  });
  // parseCode always produces a result; the fallback only satisfies the type checker.
  return result ?? { node: textNode('`'), end: i + 1 };
}

/** `[text](dest)` at `i`: a link, the literal source for an unsafe destination, or null. */
function parseLink(ctx: Ctx, i: number): Parsed | null {
  return memoized(ctx, i, () => {
    const { s } = ctx;
    const labelLimit = Math.min(s.length, i + 1 + MAX_LABEL);
    let j = i + 1;
    let brackets = 0;
    for (; j < labelLimit; j++) {
      const c = s.charAt(j);
      if (c === '\\') j++;
      else if (c === '[') brackets++;
      else if (c === ']') {
        if (brackets === 0) break;
        brackets--;
      }
    }
    if (j >= labelLimit || s.charAt(j + 1) !== '(') return null;
    const destStart = j + 2;
    const destLimit = Math.min(s.length, destStart + MAX_DEST);
    let k = destStart;
    let parens = 0;
    for (; k < destLimit; k++) {
      const c = s.charAt(k);
      if (c === '(') parens++;
      else if (c === ')') {
        if (parens === 0) break;
        parens--;
      }
    }
    if (k >= destLimit) return null;
    const href = s.slice(destStart, k).trim();
    if (href === '' || SPACE.test(href)) return null;
    const end = k + 1;
    if (!isSafeHref(href)) return { node: textNode(s.slice(i, end)), end };
    const label = s.slice(i + 1, j);
    const children =
      label.trim() === '' ? [textNode(href)] : parseSeq(makeCtx(label, true), 0, null, 0).nodes;
    return { node: { type: 'link', href, children }, end };
  });
}

/** A bare `http(s)://` URL at `i`, without trailing punctuation or an unbalanced `)`/`]`. */
function parseAutolink(ctx: Ctx, i: number): Parsed | null {
  return memoized(ctx, i, () => {
    const { s } = ctx;
    if (isWord(s.charAt(i - 1))) return null;
    AUTOLINK.lastIndex = i;
    const match = AUTOLINK.exec(s);
    if (!match) return null;
    const url = match[0];
    let end = url.length;
    let unbalancedParens = 0;
    let unbalancedBrackets = 0;
    for (const c of url) {
      if (c === '(') unbalancedParens--;
      else if (c === ')') unbalancedParens++;
      else if (c === '[') unbalancedBrackets--;
      else if (c === ']') unbalancedBrackets++;
    }
    while (end > 0) {
      const c = url.charAt(end - 1);
      if (TRAILING_PUNCT.has(c)) end--;
      else if (c === ')' && unbalancedParens > 0) {
        unbalancedParens--;
        end--;
      } else if (c === ']' && unbalancedBrackets > 0) {
        unbalancedBrackets--;
        end--;
      } else break;
    }
    const href = url.slice(0, end);
    if (!isSafeHref(href)) return null;
    return { node: { type: 'link', href, children: [textNode(href)] }, end: i + end };
  });
}

const DOUBLE: Record<'*' | '_', Marker> = { '*': '**', _: '__' };

/** Tries the emphasis markers that can open at `i`, longest first. */
function tryEmphasis(ctx: Ctx, i: number, ch: string, rest: number, depth: number): Parsed | null {
  const candidates: Marker[] =
    ch === '~'
      ? rest >= 2
        ? ['~~']
        : []
      : rest >= 2
        ? [DOUBLE[ch as '*' | '_'], ch as Marker]
        : [ch as Marker];
  for (const marker of candidates) {
    const contentStart = i + marker.length;
    if ((ctx.lastClose.get(ch) ?? -1) <= contentStart) continue;
    const key = `${contentStart}:${marker}:${depth}`;
    if (ctx.failed.has(key)) continue;
    const inner = parseSeq(ctx, contentStart, marker, depth + 1);
    if (inner.closed) {
      const type = marker === '~~' ? 'strike' : marker.length === 2 ? 'bold' : 'italic';
      return { node: { type, children: inner.nodes }, end: inner.end };
    }
    ctx.failed.add(key);
  }
  return null;
}

/**
 * Parses inline content from `start`. With a `closer`, stops after the first valid closing
 * delimiter (`closed: true`) or at the end of the input (`closed: false`, caller backtracks).
 */
function parseSeq(ctx: Ctx, start: number, closer: Marker | null, depth: number): SeqResult {
  const { s } = ctx;
  const out = new InlineBuilder();
  let i = start;
  while (i < s.length) {
    ctx.budget--;
    const ch = s.charAt(i);
    if (ch === '\\') {
      const next = s.charAt(i + 1);
      const escaped = next !== '' && ESCAPABLE.has(next);
      out.text(escaped ? next : ch);
      i += escaped ? 2 : 1;
      continue;
    }
    if (ch === '`') {
      const code = parseCode(ctx, i);
      out.push(code.node);
      i = code.end;
      continue;
    }
    const link = ctx.noLinks
      ? null
      : ch === '['
        ? parseLink(ctx, i)
        : ch === 'h' || ch === 'H'
          ? parseAutolink(ctx, i)
          : null;
    if (link) {
      out.push(link.node);
      i = link.end;
      continue;
    }
    if (ch === '*' || ch === '_' || ch === '~') {
      const runStart = ctx.runStart[i] ?? i;
      const runEnd = ctx.runEnd[i] ?? i + 1;
      const rest = runEnd - i;
      const canOpen = canOpenRun(s, ch, runStart, runEnd);
      const closes =
        closer !== null &&
        closer.charAt(0) === ch &&
        rest >= closer.length &&
        i > start &&
        canCloseRun(s, ch, runStart, runEnd);
      // A run that can only close, or exactly matches the closer, closes. A longer run that can
      // also open first tries to open nested emphasis (`*a **b** c*`).
      if (closes && (rest === closer.length || !canOpen)) {
        return { nodes: out.done(), end: i + closer.length, closed: true };
      }
      if (canOpen && depth < MAX_DEPTH && ctx.budget > 0) {
        const emphasis = tryEmphasis(ctx, i, ch, rest, depth);
        if (emphasis) {
          out.push(emphasis.node);
          i = emphasis.end;
          continue;
        }
      }
      if (closes) return { nodes: out.done(), end: i + closer.length, closed: true };
      if (!canOpen) {
        out.text(s.slice(i, runEnd));
        i = runEnd;
        continue;
      }
    }
    out.text(ch);
    i++;
  }
  return { nodes: out.done(), end: i, closed: false };
}

// ---------------------------------------------------------------------------------------------
// Plain text

function plain(nodes: Inline[], withUrls: boolean): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text' || node.type === 'code') {
      out += node.text;
    } else if (node.type === 'link') {
      const text = plain(node.children, withUrls);
      out += withUrls && text !== node.href ? `${text} (${node.href})` : text;
    } else {
      out += plain(node.children, withUrls);
    }
  }
  return out;
}

/** The visible text of inline nodes, without any formatting. */
export function inlineToPlainText(inl: Inline[]): string {
  return plain(inl, false);
}

/**
 * A plain-text rendering for summaries such as calendar event descriptions: one line per block or
 * list item, list markers kept (`- `, `1. `, `[ ] `, `[x] `), and link URLs kept after their text.
 */
export function markdownToPlainText(src: string): string {
  return parseMarkdown(src)
    .flatMap((block) => {
      switch (block.type) {
        case 'list':
          return block.items.map(
            (item, k) => `${block.ordered ? `${k + 1}.` : '-'} ${plain(item, true)}`,
          );
        case 'checkbox':
          return [`[${block.checked ? 'x' : ' '}] ${plain(block.children, true)}`];
        default:
          return [plain(block.children, true)];
      }
    })
    .join('\n');
}
