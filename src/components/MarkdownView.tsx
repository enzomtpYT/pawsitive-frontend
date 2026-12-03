import React, { useMemo } from 'react';
import DOMPurify from 'dompurify';
import { marked } from 'marked';

let linkHookRegistered = false;

function ensureLinkSecurityHook(): void {
  if (linkHookRegistered) return;
  linkHookRegistered = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A' && node.hasAttribute('href')) {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  });
}

interface MarkdownViewProps {
  content: string;
  className?: string;
  style?: React.CSSProperties;
}

export const MarkdownView: React.FC<MarkdownViewProps> = ({
  content,
  className,
  style,
}) => {
  const html = useMemo(() => {
    if (!content.trim()) return '';
    try {
      ensureLinkSecurityHook();
      const parsed = marked.parse(content, {
        async: false,
        breaks: true,
        gfm: true,
      }) as string;
      return DOMPurify.sanitize(parsed, {
        USE_PROFILES: { html: true },
        ADD_ATTR: ['target', 'rel'],
      });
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
