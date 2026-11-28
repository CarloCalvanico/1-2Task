/** Renders the safe markdown AST with React elements (never as HTML). */
import { Fragment, type ReactNode } from 'react';
import { parseMarkdown, type Block as MdBlock, type Inline } from '../../domain/markdown';

function inline(nodes: Inline[], key = ''): ReactNode[] {
  return nodes.map((n, i) => {
    const k = `${key}${i}`;
    switch (n.type) {
      case 'text':
        return (
          <Fragment key={k}>
            {n.text.split('\n').map((line, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {line}
              </Fragment>
            ))}
          </Fragment>
        );
      case 'bold':
        return <strong key={k}>{inline(n.children, k)}</strong>;
      case 'italic':
        return <em key={k}>{inline(n.children, k)}</em>;
      case 'strike':
        return <s key={k}>{inline(n.children, k)}</s>;
      case 'code':
        return <code key={k}>{n.text}</code>;
      case 'link':
        return (
          <a key={k} href={n.href} target="_blank" rel="noopener noreferrer">
            {inline(n.children, k)}
          </a>
        );
      default:
        return null;
    }
  });
}

function block(b: MdBlock, i: number): ReactNode {
  switch (b.type) {
    case 'paragraph':
      return <p key={i}>{inline(b.children)}</p>;
    case 'heading':
      return (
        <p key={i}>
          <strong>{inline(b.children)}</strong>
        </p>
      );
    case 'quote':
      return <blockquote key={i}>{inline(b.children)}</blockquote>;
    case 'checkbox':
      return (
        <p key={i}>
          <span aria-hidden="true">{b.checked ? '☑ ' : '☐ '}</span>
          {inline(b.children)}
        </p>
      );
    case 'list': {
      const items = b.items.map((it, j) => <li key={j}>{inline(it)}</li>);
      return b.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>;
    }
    default:
      return null;
  }
}

export function Markdown({ text }: { text: string }) {
  return <div className="md">{parseMarkdown(text).map(block)}</div>;
}
