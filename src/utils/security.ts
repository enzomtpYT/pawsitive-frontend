import type React from 'react';

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Escapes arbitrary untrusted values before interpolating into HTML strings
 * (e.g. ECharts tooltip formatters).
 */
export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

/**
 * Validates that a URL string uses an http: or https: scheme.
 */
export function isValidHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validates whether a data: URI is a safe raster image (blocks SVG/HTML/JS).
 */
export function isSafeRasterDataUrl(value: string): boolean {
  return /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=\s]+$/i.test(
    value.trim(),
  );
}

const DANGEROUS_CSS_PATTERN =
  /url\s*\(|expression\s*\(|@import|@charset|@media|javascript:|behavior\s*:|-moz-binding|<\/?style|[<>{}\\]/i;

const SAFE_LETTER_SPACING_PATTERN =
  /^(?:normal|0|-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem|ch|%))$/i;

const SAFE_FONT_WEIGHT_PATTERN =
  /^(?:normal|bold|bolder|lighter|[1-9]00|\d{2,3})$/i;

const SAFE_OPACITY_PATTERN = /^(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+|\d{1,3}%)$/;

const SAFE_TEXT_SHADOW_PATTERN =
  /^(?:none|(?:(?:-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem)?|0|#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|[a-z]{3,20}|,|\s)+))$/i;

const ALLOWED_FILTER_FN_PATTERN =
  /^(?:drop-shadow|blur|brightness|contrast|saturate|hue-rotate|grayscale|sepia|invert|opacity)\([^()]*\)$/i;

function isSafeFilterValue(value: string): boolean {
  if (value.toLowerCase() === 'none') return true;
  if (DANGEROUS_CSS_PATTERN.test(value)) return false;

  // Tokenize top-level filter functions (handling nested rgb()/rgba() inside drop-shadow)
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth < 0) return false;
      if (depth === 0) {
        parts.push(value.slice(start, i + 1).trim());
        start = i + 1;
      }
    }
  }
  if (depth !== 0) return false;
  if (value.slice(start).trim() !== '') return false;
  if (parts.length === 0) return false;

  return parts.every((fn) => {
    const openIdx = fn.indexOf('(');
    if (openIdx <= 0) return false;
    const fnName = fn.slice(0, openIdx).trim().toLowerCase();
    const allowedNames = new Set([
      'drop-shadow',
      'blur',
      'brightness',
      'contrast',
      'saturate',
      'hue-rotate',
      'grayscale',
      'sepia',
      'invert',
      'opacity',
    ]);
    if (!allowedNames.has(fnName)) return false;
    if (fnName === 'drop-shadow') {
      const inner = fn.slice(openIdx + 1, -1).trim();
      return SAFE_TEXT_SHADOW_PATTERN.test(inner);
    }
    return ALLOWED_FILTER_FN_PATTERN.test(fn);
  });
}

/**
 * Parses overlay custom CSS through a strict property allowlist into safe inline
 * React CSSProperties. Never injects raw `<style>` tags.
 *
 * Allowed properties: `text-shadow`, `letter-spacing`, `font-weight`, `opacity`,
 * and safe `filter` (without `url()`). Strips `@import`, `url(`, `expression(`,
 * `</style>`, and all non-allowlisted properties.
 */
export function parseSafeOverlayStyles(
  rawCss: string | null | undefined,
): React.CSSProperties {
  if (!rawCss || typeof rawCss !== 'string') return {};

  // Strip comments and dangerous sequences
  const cleaned = rawCss
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<\/?style[^>]*>/gi, '')
    .replace(/@(?:import|charset|namespace|media|keyframes|supports)[^;{}]*/gi, '');

  // Collect declaration bodies: either inside `{ ... }` blocks or bare declarations
  const declarationBodies: string[] = [];
  if (cleaned.includes('{') && cleaned.includes('}')) {
    const blockRegex = /\{([^{}]*)\}/g;
    let match: RegExpExecArray | null = blockRegex.exec(cleaned);
    while (match !== null) {
      declarationBodies.push(match[1]);
      match = blockRegex.exec(cleaned);
    }
  } else {
    declarationBodies.push(cleaned);
  }

  const styles: React.CSSProperties = {};

  for (const body of declarationBodies) {
    const declarations = body.split(';');
    for (const decl of declarations) {
      const colonIdx = decl.indexOf(':');
      if (colonIdx <= 0) continue;
      const prop = decl.slice(0, colonIdx).trim().toLowerCase();
      const val = decl
        .slice(colonIdx + 1)
        .replace(/\s*!important\s*$/i, '')
        .trim();

      if (!val || DANGEROUS_CSS_PATTERN.test(val)) continue;

      switch (prop) {
        case 'text-shadow':
          if (SAFE_TEXT_SHADOW_PATTERN.test(val)) {
            styles.textShadow = val;
          }
          break;
        case 'letter-spacing':
          if (SAFE_LETTER_SPACING_PATTERN.test(val)) {
            styles.letterSpacing = val;
          }
          break;
        case 'font-weight':
          if (SAFE_FONT_WEIGHT_PATTERN.test(val)) {
            const num = Number(val);
            styles.fontWeight =
              !Number.isNaN(num) && num >= 100 && num <= 1000 ? num : val;
          }
          break;
        case 'opacity':
          if (SAFE_OPACITY_PATTERN.test(val)) {
            styles.opacity = val.endsWith('%')
              ? Math.min(1, Math.max(0, parseFloat(val) / 100))
              : Math.min(1, Math.max(0, parseFloat(val)));
          }
          break;
        case 'filter':
          if (isSafeFilterValue(val)) {
            styles.filter = val;
          }
          break;
        default:
          break;
      }
    }
  }

  return styles;
}
