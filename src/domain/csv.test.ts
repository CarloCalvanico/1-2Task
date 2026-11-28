import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { CSVError, parseCSV, toCSV } from './csv';

describe('parseCSV', () => {
  it('parses simple rows', () => {
    expect(parseCSV('a,b,c\n1,2,3')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
  });

  it('returns no rows for empty input', () => {
    expect(parseCSV('')).toEqual([]);
    expect(parseCSV('\uFEFF')).toEqual([]);
  });

  it('ignores one trailing newline (LF or CRLF)', () => {
    expect(parseCSV('a,b\n')).toEqual([['a', 'b']]);
    expect(parseCSV('a,b\r\n')).toEqual([['a', 'b']]);
  });

  it('handles CRLF, LF and lone CR line breaks', () => {
    expect(parseCSV('a\r\nb\nc\rd')).toEqual([['a'], ['b'], ['c'], ['d']]);
  });

  it('strips a leading BOM', () => {
    expect(parseCSV('\uFEFFTYPE,CONTENT\ntask,x')).toEqual([
      ['TYPE', 'CONTENT'],
      ['task', 'x'],
    ]);
  });

  it('keeps empty fields', () => {
    expect(parseCSV(',a,,\n')).toEqual([['', 'a', '', '']]);
  });

  it('keeps blank lines in the middle as a single empty field', () => {
    expect(parseCSV('a\n\nb')).toEqual([['a'], [''], ['b']]);
  });

  it('parses quoted fields with commas, escaped quotes and newlines', () => {
    const text = 'id,text\n1,"Hello, ""world"""\n2,"line one\r\nline two\nline three"\n3,""\n';
    expect(parseCSV(text)).toEqual([
      ['id', 'text'],
      ['1', 'Hello, "world"'],
      ['2', 'line one\r\nline two\nline three'],
      ['3', ''],
    ]);
  });

  it('is lenient with stray quotes in unquoted fields and text after a closing quote', () => {
    expect(parseCSV('ab"c,"x"y\n')).toEqual([['ab"c', 'xy']]);
  });

  it('throws CSVError on an unterminated quoted field', () => {
    expect(() => parseCSV('a,"b\nc')).toThrow(CSVError);
    expect(() => parseCSV('a,"b\nc')).toThrow(/line 1/);
  });
});

describe('toCSV', () => {
  it('joins rows with CRLF and ends with CRLF', () => {
    expect(
      toCSV([
        ['a', 'b'],
        ['1', '2'],
      ]),
    ).toBe('a,b\r\n1,2\r\n');
  });

  it('returns an empty string for no rows', () => {
    expect(toCSV([])).toBe('');
  });

  it('quotes fields containing commas, quotes or line breaks', () => {
    expect(toCSV([['a,b', 'say "hi"', 'x\ny', 'cr\r', 'plain']])).toBe(
      '"a,b","say ""hi""","x\ny","cr\r",plain\r\n',
    );
  });

  it('quotes a lone empty field so the row survives a round trip', () => {
    expect(toCSV([['a'], ['']])).toBe('a\r\n""\r\n');
    expect(parseCSV(toCSV([['a'], ['']]))).toEqual([['a'], ['']]);
  });

  it('round-trips arbitrary rows', () => {
    const cell = fc.string({
      unit: fc.constantFrom('a', 'Z', ' ', ',', '"', '\n', '\r', 'é', '\uFEFF'),
    });
    const rows = fc.array(fc.array(cell, { minLength: 1, maxLength: 5 }), { maxLength: 6 });
    fc.assert(
      fc.property(rows, (r) => {
        expect(parseCSV(toCSV(r))).toEqual(r);
      }),
      { seed: 20261128, numRuns: 500 },
    );
  });
});
