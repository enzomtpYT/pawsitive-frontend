import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MarkdownView } from '../MarkdownView';

describe('MarkdownView Security & Sanitization', () => {
  it('renders valid markdown successfully', () => {
    const { container } = render(
      <MarkdownView content={'### Heading\n\nThis is **bold** and *italic*.'} />,
    );
    expect(container.querySelector('h3')?.textContent).toBe('Heading');
    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(container.querySelector('em')?.textContent).toBe('italic');
  });

  it('strips script tags and prevents XSS payload execution', () => {
    const malicious = 'Hello <script>alert("pwned")</script> World';
    const { container } = render(<MarkdownView content={malicious} />);
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain('Hello  World');
  });

  it('strips inline event handler attributes like onerror and onload', () => {
    const malicious = '<img src="invalid-url" onerror="alert(1)" alt="test" />';
    const { container } = render(<MarkdownView content={malicious} />);
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('onerror')).toBeNull();
  });

  it('sanitizes javascript: URIs in anchor links', () => {
    const malicious = '[Click here](javascript:alert("exploit"))';
    const { container } = render(<MarkdownView content={malicious} />);
    const link = container.querySelector('a');
    if (link) {
      expect(link.getAttribute('href')).not.toBe('javascript:alert("exploit")');
    }
  });

  it('enforces target="_blank" and rel="noopener noreferrer" on Markdown links', () => {
    const { container } = render(
      <MarkdownView content="Visit [Pawsitive](https://example.com/docs)" />,
    );
    const link = container.querySelector('a');
    expect(link).not.toBeNull();
    expect(link?.getAttribute('href')).toBe('https://example.com/docs');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
  });
});
