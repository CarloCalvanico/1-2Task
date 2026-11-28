import { describe, expect, it } from 'vitest';
import {
  inlineToPlainText,
  markdownToPlainText,
  parseMarkdown,
  type Block,
  type Inline,
} from './markdown';

const t = (text: string): Inline => ({ type: 'text', text });
const b = (...children: Inline[]): Inline => ({ type: 'bold', children });
const i = (...children: Inline[]): Inline => ({ type: 'italic', children });
const s = (...children: Inline[]): Inline => ({ type: 'strike', children });
const code = (text: string): Inline => ({ type: 'code', text });
const a = (href: string, ...children: Inline[]): Inline => ({ type: 'link', href, children });
const p = (...children: Inline[]): Block => ({ type: 'paragraph', children });

/** Inline content of a source that must parse to exactly one paragraph. */
function inline(src: string): Inline[] {
  const blocks = parseMarkdown(src);
  expect(blocks).toHaveLength(1);
  const [block] = blocks;
  if (block?.type !== 'paragraph') throw new Error(`expected a paragraph, got ${block?.type}`);
  return block.children;
}

describe('parseMarkdown: blocks', () => {
  it('returns no blocks for empty or blank input', () => {
    expect(parseMarkdown('')).toEqual([]);
    expect(parseMarkdown('  \n\t\n ')).toEqual([]);
  });

  it('parses one paragraph as a single merged text node', () => {
    expect(parseMarkdown('Just some words.')).toEqual([p(t('Just some words.'))]);
  });

  it('splits paragraphs on blank lines, including whitespace-only lines', () => {
    expect(parseMarkdown('one\n\ntwo\n   \nthree')).toEqual([
      p(t('one')),
      p(t('two')),
      p(t('three')),
    ]);
  });

  it('keeps single newlines inside a paragraph as "\\n" and trims line edges', () => {
    expect(parseMarkdown('  line one  \nline two')).toEqual([p(t('line one\nline two'))]);
  });

  it('normalises CRLF and CR line endings', () => {
    expect(parseMarkdown('a\r\nb\r\n\r\nc\rd')).toEqual([p(t('a\nb')), p(t('c\nd'))]);
  });

  it('parses headings of level 1 to 3 with inline content', () => {
    expect(parseMarkdown('# One\n## Two\n### **Three**')).toEqual([
      { type: 'heading', level: 1, children: [t('One')] },
      { type: 'heading', level: 2, children: [t('Two')] },
      { type: 'heading', level: 3, children: [b(t('Three'))] },
    ]);
  });

  it('does not treat level 4+, missing spaces or hashtags as headings', () => {
    expect(parseMarkdown('#### Four')).toEqual([p(t('#### Four'))]);
    expect(parseMarkdown('#tag and #other')).toEqual([p(t('#tag and #other'))]);
  });

  it('lets a heading interrupt a paragraph', () => {
    expect(parseMarkdown('intro\n# Title\nbody')).toEqual([
      p(t('intro')),
      { type: 'heading', level: 1, children: [t('Title')] },
      p(t('body')),
    ]);
  });

  it('groups "- " and "* " bullets into one unordered list', () => {
    expect(parseMarkdown('- milk\n* **eggs**\n-   bread')).toEqual([
      { type: 'list', ordered: false, items: [[t('milk')], [b(t('eggs'))], [t('bread')]] },
    ]);
  });

  it('parses ordered lists', () => {
    expect(parseMarkdown('1. first\n2. second\n10. tenth')).toEqual([
      { type: 'list', ordered: true, items: [[t('first')], [t('second')], [t('tenth')]] },
    ]);
  });

  it('keeps one list across blank lines between items of the same kind', () => {
    expect(parseMarkdown('1. a\n\n2. b')).toEqual([
      { type: 'list', ordered: true, items: [[t('a')], [t('b')]] },
    ]);
  });

  it('starts a new list when the kind changes and flattens indented items', () => {
    expect(parseMarkdown('- a\n  - nested\n1. b')).toEqual([
      { type: 'list', ordered: false, items: [[t('a')], [t('nested')]] },
      { type: 'list', ordered: true, items: [[t('b')]] },
    ]);
  });

  it('separates lists from surrounding paragraphs without blank lines', () => {
    expect(parseMarkdown('Shopping:\n- milk\nThanks')).toEqual([
      p(t('Shopping:')),
      { type: 'list', ordered: false, items: [[t('milk')]] },
      p(t('Thanks')),
    ]);
  });

  it('does not treat markers without a space, rules or "1)" as lists', () => {
    expect(parseMarkdown('-item')).toEqual([p(t('-item'))]);
    expect(parseMarkdown('---')).toEqual([p(t('---'))]);
    expect(parseMarkdown('1) one')).toEqual([p(t('1) one'))]);
  });

  it('merges consecutive quote lines with "\\n"', () => {
    expect(parseMarkdown('> to be\n>or *not*\n\nafter')).toEqual([
      { type: 'quote', children: [t('to be\nor '), i(t('not'))] },
      p(t('after')),
    ]);
  });

  it('parses checkboxes, each line its own block', () => {
    expect(parseMarkdown('- [ ] buy milk\n- [x] call **mom**\n* [X] done')).toEqual([
      { type: 'checkbox', checked: false, children: [t('buy milk')] },
      { type: 'checkbox', checked: true, children: [t('call '), b(t('mom'))] },
      { type: 'checkbox', checked: true, children: [t('done')] },
    ]);
  });

  it('treats a malformed checkbox as a list item', () => {
    expect(parseMarkdown('- [] nope')).toEqual([
      { type: 'list', ordered: false, items: [[t('[] nope')]] },
    ]);
  });
});

describe('parseMarkdown: emphasis', () => {
  it('parses bold with ** and __', () => {
    expect(inline('a **bold** and __also__ z')).toEqual([
      t('a '),
      b(t('bold')),
      t(' and '),
      b(t('also')),
      t(' z'),
    ]);
  });

  it('parses italic with * and _', () => {
    expect(inline('*one* and _two_')).toEqual([i(t('one')), t(' and '), i(t('two'))]);
  });

  it('does not treat underscores inside words as italic', () => {
    expect(inline('snake_case_name and foo_bar_')).toEqual([t('snake_case_name and foo_bar_')]);
    expect(inline('ñ_a_ and _ñ_')).toEqual([t('ñ_a_ and '), i(t('ñ'))]);
    expect(inline('_a_b_')).toEqual([i(t('a_b'))]);
  });

  it('allows * emphasis inside words', () => {
    expect(inline('un*frigging*believable')).toEqual([t('un'), i(t('frigging')), t('believable')]);
  });

  it('parses strikethrough with ~~ only', () => {
    expect(inline('~~gone~~ but ~not~')).toEqual([s(t('gone')), t(' but ~not~')]);
  });

  it('nests bold and italic', () => {
    expect(inline('**bold *it* bold**')).toEqual([b(t('bold '), i(t('it')), t(' bold'))]);
    expect(inline('*it **bold** it*')).toEqual([i(t('it '), b(t('bold')), t(' it'))]);
    expect(inline('*text**bold** more*')).toEqual([i(t('text'), b(t('bold')), t(' more'))]);
    expect(inline('***both***')).toEqual([b(i(t('both')))]);
    expect(inline('**bold *italic***')).toEqual([b(t('bold '), i(t('italic')))]);
    expect(inline('__bold _it___')).toEqual([b(t('bold '), i(t('it')))]);
    expect(inline('~~**x** _y_~~')).toEqual([s(b(t('x')), t(' '), i(t('y')))]);
  });

  it('spans emphasis across a soft line break', () => {
    expect(inline('**one\ntwo**')).toEqual([b(t('one\ntwo'))]);
  });

  it('renders unclosed or space-flanked markers literally', () => {
    expect(inline('**bold')).toEqual([t('**bold')]);
    expect(inline('*it')).toEqual([t('*it')]);
    expect(inline('~~strike')).toEqual([t('~~strike')]);
    expect(inline('2 * 3 * 4')).toEqual([t('2 * 3 * 4')]);
    expect(inline('a ** b ** c')).toEqual([t('a ** b ** c')]);
    expect(inline('**')).toEqual([t('**')]);
    expect(inline('*a***')).toEqual([i(t('a')), t('**')]);
    expect(inline('**a*')).toEqual([t('*'), i(t('a'))]);
  });

  it('supports backslash escapes for punctuation only', () => {
    expect(inline('\\*not italic\\* and \\\\')).toEqual([t('*not italic* and \\')]);
    expect(inline('C:\\Users\\me')).toEqual([t('C:\\Users\\me')]);
    expect(inline('trailing \\')).toEqual([t('trailing \\')]);
  });
});

describe('parseMarkdown: code', () => {
  it('parses code spans without parsing their content', () => {
    expect(inline('run `npm **test**` now')).toEqual([t('run '), code('npm **test**'), t(' now')]);
  });

  it('matches backtick runs of equal length and trims one padding space', () => {
    expect(inline('``a ` b``')).toEqual([code('a ` b')]);
    expect(inline('`` `x` ``')).toEqual([code('`x`')]);
    expect(inline('`  `')).toEqual([code('  ')]);
  });

  it('renders an unclosed backtick literally', () => {
    expect(inline('a `b')).toEqual([t('a `b')]);
    expect(inline('``a`')).toEqual([t('``a`')]);
  });

  it('keeps code spans from closing surrounding emphasis', () => {
    expect(inline('**a `**` b**')).toEqual([b(t('a '), code('**'), t(' b'))]);
  });

  it('turns newlines inside code into spaces', () => {
    expect(inline('`a\nb`')).toEqual([code('a b')]);
  });
});

describe('parseMarkdown: links', () => {
  it('parses [text](url) with inline formatting in the text', () => {
    expect(inline('see [the **docs**](https://example.com/a_b) now')).toEqual([
      t('see '),
      a('https://example.com/a_b', t('the '), b(t('docs'))),
      t(' now'),
    ]);
  });

  it('allows http and mailto links and spaces around the destination', () => {
    expect(inline('[x](http://a.io) [m]( mailto:me@a.io )')).toEqual([
      a('http://a.io', t('x')),
      t(' '),
      a('mailto:me@a.io', t('m')),
    ]);
  });

  it('allows balanced parentheses and brackets', () => {
    expect(inline('[a [b] c](https://w.org/Foo_(bar))')).toEqual([
      a('https://w.org/Foo_(bar)', t('a [b] c')),
    ]);
  });

  it('shows the URL when the link text is empty', () => {
    expect(inline('[](https://a.io)')).toEqual([a('https://a.io', t('https://a.io'))]);
  });

  it('renders links with unsafe or relative destinations as their original text', () => {
    const unsafe = [
      '[x](javascript:alert(1))',
      '[x](JaVaScRiPt:alert(1))',
      '[x](  javascript:alert(1)  )',
      '[x](data:text/html;base64,PHNjcmlwdD4=)',
      '[x](vbscript:msgbox(1))',
      '[x](/relative/path)',
      '[x](#anchor)',
      '[x](//evil.example)',
      '[x](https://)',
      '[x](file:///etc/passwd)',
      '[x](&#106;avascript:alert(1))',
    ];
    for (const src of unsafe) expect(inline(src)).toEqual([t(src)]);
  });

  it('does not parse formatting inside a rejected link', () => {
    expect(inline('[**x**](javascript:void(0)) *y*')).toEqual([
      t('[**x**](javascript:void(0)) '),
      i(t('y')),
    ]);
  });

  it('renders incomplete link syntax literally', () => {
    expect(inline('[text](https://a.io')).toEqual([
      t('[text]('),
      a('https://a.io', t('https://a.io')),
    ]);
    expect(inline('[text] (https://a.io)')).toEqual([
      t('[text] ('),
      a('https://a.io', t('https://a.io')),
      t(')'),
    ]);
    expect(inline('[text]')).toEqual([t('[text]')]);
    expect(inline('[a](b c)')).toEqual([t('[a](b c)')]);
    expect(inline('[a]()')).toEqual([t('[a]()')]);
    expect(inline('[unclosed')).toEqual([t('[unclosed')]);
  });

  it('keeps nested links and autolinks inside link text as text', () => {
    expect(inline('[see https://a.io and [b](https://b.io)](https://c.io)')).toEqual([
      a('https://c.io', t('see https://a.io and [b](https://b.io)')),
    ]);
  });

  it('lets a link take precedence over emphasis delimiters', () => {
    expect(inline('*a [b*](https://x.io)')).toEqual([t('*a '), a('https://x.io', t('b*'))]);
    expect(inline('*[b](https://x.io)*')).toEqual([i(a('https://x.io', t('b')))]);
  });
});

describe('parseMarkdown: autolinks', () => {
  it('links bare http(s) URLs and leaves trailing punctuation out', () => {
    expect(inline('Go to https://example.com/a_b?x=1.')).toEqual([
      t('Go to '),
      a('https://example.com/a_b?x=1', t('https://example.com/a_b?x=1')),
      t('.'),
    ]);
    expect(inline('HTTP://A.IO, ok')).toEqual([a('HTTP://A.IO', t('HTTP://A.IO')), t(', ok')]);
  });

  it('keeps balanced parentheses and drops an unbalanced closing one', () => {
    expect(inline('(https://w.org/Foo_(bar))')).toEqual([
      t('('),
      a('https://w.org/Foo_(bar)', t('https://w.org/Foo_(bar)')),
      t(')'),
    ]);
    expect(inline('[see https://a.io/x[1]]')).toEqual([
      t('[see '),
      a('https://a.io/x[1]', t('https://a.io/x[1]')),
      t(']'),
    ]);
  });

  it('works inside emphasis', () => {
    expect(inline('**https://a.io**')).toEqual([b(a('https://a.io', t('https://a.io')))]);
    expect(inline('_see https://a.io/x_y_')).toEqual([
      i(t('see '), a('https://a.io/x_y', t('https://a.io/x_y'))),
    ]);
  });

  it('needs a word boundary, a host and an http(s) scheme', () => {
    expect(inline('xhttps://a.io')).toEqual([t('xhttps://a.io')]);
    expect(inline('https:// nothing')).toEqual([t('https:// nothing')]);
    expect(inline('ftp://a.io mailto:a@b.io')).toEqual([t('ftp://a.io mailto:a@b.io')]);
  });

  it('stops at angle brackets', () => {
    expect(inline('<https://a.io>')).toEqual([
      t('<'),
      a('https://a.io', t('https://a.io')),
      t('>'),
    ]);
  });
});

describe('parseMarkdown: HTML is never interpreted', () => {
  it('keeps tags and entities as literal text', () => {
    const src = '<script>alert(1)</script> <b>x</b> <img src=x onerror=alert(1)> &lt;&amp;';
    expect(inline(src)).toEqual([t(src)]);
  });

  it('keeps an HTML link as text', () => {
    const src = '<a href="javascript:alert(1)">x</a>';
    expect(inline(src)).toEqual([t(src)]);
  });

  it('never produces a node type outside the AST', () => {
    const src = '# <h1>\n- <li>\n> <q>\n- [ ] <x>\n<div>**<i>**</div>';
    const types = new Set<string>();
    const walk = (nodes: Inline[]): void => {
      for (const n of nodes) {
        types.add(n.type);
        if ('children' in n) walk(n.children);
      }
    };
    for (const block of parseMarkdown(src)) {
      types.add(block.type);
      if (block.type === 'list') block.items.forEach(walk);
      else walk(block.children);
    }
    expect([...types].sort()).toEqual([
      'bold',
      'checkbox',
      'heading',
      'list',
      'paragraph',
      'quote',
      'text',
    ]);
  });
});

describe('parseMarkdown: robustness', () => {
  const inputs = [
    '*a '.repeat(7000),
    '**a '.repeat(5000) + 'a**',
    '_a *b '.repeat(4000) + 'c* d_',
    '['.repeat(20000) + '](https://a.io)',
    '[a]('.repeat(5000) + ')',
    '`'.repeat(20000),
    '` `` '.repeat(4000),
    '~~a '.repeat(5000) + 'b~~',
    'https://a.io/'.repeat(2000),
    'https://a.io' + ')'.repeat(20000),
    '*'.repeat(20000) + 'a*',
    '\\'.repeat(20001),
  ];
  for (const src of inputs) {
    it(`parses a ${src.length}-char adversarial input quickly (${JSON.stringify(src.slice(0, 8))}…)`, () => {
      // Guards against catastrophic (exponential) backtracking, not micro-performance: generous for slow CI runners under coverage.
      const start = performance.now();
      const blocks = parseMarkdown(src);
      expect(performance.now() - start).toBeLessThan(5000);
      expect(markdownToPlainText(src).length).toBeGreaterThan(0);
      expect(blocks.length).toBeGreaterThan(0);
    });
  }

  it('caps nesting depth and renders deeper markers literally', () => {
    const src = '**a '.repeat(30) + 'x' + ' a**'.repeat(30);
    const depthOf = (nodes: Inline[]): number =>
      Math.max(0, ...nodes.map((n) => ('children' in n ? 1 + depthOf(n.children) : 0)));
    const nodes = inline(src);
    expect(depthOf(nodes)).toBeGreaterThanOrEqual(3);
    expect(depthOf(nodes)).toBeLessThanOrEqual(10);
    expect(inlineToPlainText(nodes)).toContain('**a x a');
  });
});

describe('inlineToPlainText', () => {
  it('drops all formatting and keeps visible text only', () => {
    const nodes = inline('**a** _b_ `c` ~~d~~ [e](https://x.io) https://y.io');
    expect(inlineToPlainText(nodes)).toBe('a b c d e https://y.io');
  });

  it('returns an empty string for no nodes', () => {
    expect(inlineToPlainText([])).toBe('');
  });
});

describe('markdownToPlainText', () => {
  it('flattens blocks into readable lines', () => {
    const src = [
      '# Plan',
      'Read **this** first.',
      '',
      '- one',
      '- two',
      '',
      '1. a',
      '2. b',
      '- [ ] open',
      '- [x] done',
      '> quoted',
    ].join('\n');
    expect(markdownToPlainText(src)).toBe(
      [
        'Plan',
        'Read this first.',
        '- one',
        '- two',
        '1. a',
        '2. b',
        '[ ] open',
        '[x] done',
        'quoted',
      ].join('\n'),
    );
  });

  it('keeps link URLs that differ from the link text', () => {
    expect(markdownToPlainText('see [docs](https://d.io) or https://e.io')).toBe(
      'see docs (https://d.io) or https://e.io',
    );
    expect(markdownToPlainText('[https://d.io](https://d.io)')).toBe('https://d.io');
  });

  it('keeps HTML as literal text and returns "" for empty input', () => {
    expect(markdownToPlainText('<script>x</script>')).toBe('<script>x</script>');
    expect(markdownToPlainText('')).toBe('');
  });
});
