/**
 * RFC 4180 CSV reading and writing.
 *
 * Reading is lenient where the RFC is strict (stray quotes inside unquoted fields and text after a
 * closing quote are kept literally; CRLF, LF and lone CR all end a record; a leading BOM is
 * dropped) and strict only where data would otherwise be lost: an unterminated quoted field throws.
 */

export class CSVError extends Error {
  override name = 'CSVError';
}

const BOM = '\uFEFF';

/** Parses CSV text into rows of fields. A single trailing line break does not add a row. */
export function parseCSV(text: string): string[][] {
  const src = text.startsWith(BOM) ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  /** Whether the current field has content or a quoted part (a later quote is then literal). */
  let started = false;
  let i = 0;
  let line = 1;

  const endField = (): void => {
    row.push(field);
    field = '';
    started = false;
  };
  const endRecord = (): void => {
    endField();
    rows.push(row);
    row = [];
  };

  while (i < src.length) {
    const ch = src.charAt(i);
    if (ch === '"' && !started) {
      // Quoted field: read to the closing quote, unescaping "".
      const startLine = line;
      started = true;
      i++;
      let closed = false;
      while (i < src.length) {
        const c = src.charAt(i);
        if (c === '"') {
          if (src.charAt(i + 1) === '"') {
            field += '"';
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        if (c === '\n' || (c === '\r' && src.charAt(i + 1) !== '\n')) line++;
        field += c;
        i++;
      }
      if (!closed) throw new CSVError(`Unterminated quoted field starting on line ${startLine}`);
    } else if (ch === ',') {
      endField();
      i++;
    } else if (ch === '\r' || ch === '\n') {
      endRecord();
      line++;
      i += ch === '\r' && src.charAt(i + 1) === '\n' ? 2 : 1;
    } else {
      field += ch;
      started = true;
      i++;
    }
  }
  if (started || row.length > 0) endRecord();
  return rows;
}

function quoteField(value: string): string {
  return /[",\r\n]/.test(value) || value.startsWith(BOM) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Serialises rows as CSV with CRLF line breaks and a trailing CRLF. */
export function toCSV(rows: string[][]): string {
  return rows
    .map((row) => (row.length === 1 && row[0] === '' ? '""' : row.map(quoteField).join(',')))
    .map((line) => `${line}\r\n`)
    .join('');
}
