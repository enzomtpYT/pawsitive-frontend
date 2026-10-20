import React, { useMemo } from 'react';
import { marked } from 'marked';

interface MarkdownViewProps {
  content: string;
  className?: string;
  style?: React.CSSProperties;
}

function sanitizeHtml(rawHtml: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, 'text/html');
  const dangerous = doc.querySelectorAll('script, iframe, object, embed, form');
  dangerous.forEach((el) => el.remove());
  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      if (
        attr.name.startsWith('on') ||
        attr.value.trim().toLowerCase().startsWith('javascript:')
      ) {
        el.removeAttribute(attr.name);
      }
    }
  });
  return doc.body.innerHTML;
}

export const MarkdownView: React.FC<MarkdownViewProps> = ({
  content,
  className,
  style,
}) => {
  const html = useMemo(() => {
    if (!content.trim()) return '';
    try {
      const parsed = marked.parse(content, {
        async: false,
        breaks: true,
        gfm: true,
      }) as string;
      return sanitizeHtml(parsed);
    } catch {
      return '';
    }
  }, [content]);

  if (!content.trim()) {
    return null;
  }

  return (
    <div
      className={`markdown-content ${className || ''}`}
      style={{
        lineHeight: 1.6,
        fontSize: 14,
        color: 'var(--md-sys-color-on-surface)',
        wordBreak: 'break-word',
        ...style,
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};
