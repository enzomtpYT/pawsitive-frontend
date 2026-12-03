import { useEffect, useState } from 'react';
import { AuthService } from '../services/authService';
import { E2eeService } from '../services/e2eeService';
import { isSafeRasterDataUrl } from './security';

const MAX_BLOB_CACHE_ENTRIES = 100;
const photoBlobCache = new Map<string, string>();
const inFlightFetches = new Map<string, Promise<string>>();

function setCachedBlobUrl(key: string, url: string): void {
  if (photoBlobCache.has(key)) {
    const old = photoBlobCache.get(key)!;
    photoBlobCache.delete(key);
    if (old !== url && old.startsWith('blob:')) {
      URL.revokeObjectURL(old);
    }
  }
  photoBlobCache.set(key, url);
  while (photoBlobCache.size > MAX_BLOB_CACHE_ENTRIES) {
    const oldestKey = photoBlobCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestUrl = photoBlobCache.get(oldestKey);
    photoBlobCache.delete(oldestKey);
    if (oldestUrl && oldestUrl.startsWith('blob:')) {
      URL.revokeObjectURL(oldestUrl);
    }
  }
}

/** Revokes all cached photo Object URLs (must be called on logout or vault lock). */
export function clearPhotoBlobCache(): void {
  for (const url of photoBlobCache.values()) {
    if (url.startsWith('blob:')) {
      URL.revokeObjectURL(url);
    }
  }
  photoBlobCache.clear();
  inFlightFetches.clear();
}

// Automatically wipe decrypted photo blobs whenever the E2EE vault locks.
E2eeService.subscribe(() => {
  if (E2eeService.status === 'locked') {
    clearPhotoBlobCache();
  }
});

/**
 * Resolves a remote photo reference against the configured backend origin.
 * Strictly requires `http:` or `https:` and exact origin match with the backend
 * before permitting fetch or attaching credentials/Authorization headers.
 */
export function resolveSafePhotoTarget(
  img: string,
  backendUrl: string = AuthService.getBackendUrl(),
): { fetchUrl: string; sameOrigin: boolean } | null {
  const trimmed = (img || '').trim();
  if (!trimmed) return null;

  let backendOrigin: string;
  try {
    const fallbackOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://localhost';
    backendOrigin = new URL(backendUrl, fallbackOrigin).origin;
  } catch {
    return null;
  }

  let parsed: URL;
  try {
    if (trimmed.startsWith('/api/')) {
      parsed = new URL(trimmed, backendOrigin);
    } else {
      parsed = new URL(trimmed);
    }
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  if (parsed.origin !== backendOrigin) {
    return null;
  }

  return { fetchUrl: parsed.toString(), sameOrigin: true };
}

/**
 * Returns true when `img` is a displayable photo reference (safe raster data URI,
 * blob URI, or same-origin backend API/media URL).
 */
export function isDisplayablePhotoRef(
  img: string | undefined | null,
  backendUrl: string = AuthService.getBackendUrl(),
): boolean {
  if (!img) return false;
  if (img.startsWith('blob:')) return true;
  if (img.startsWith('data:')) return isSafeRasterDataUrl(img);
  return resolveSafePhotoTarget(img, backendUrl) !== null;
}

async function fetchAndDecryptPhoto(img: string): Promise<string> {
  const target = resolveSafePhotoTarget(img);
  if (!target || !target.sameOrigin) {
    return '';
  }

  try {
    const res = await AuthService.authenticatedFetch(target.fetchUrl);
    if (!res.ok) return '';
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let finalBytes = bytes;
    let mimeType = res.headers.get('content-type') || 'image/jpeg';

    if (
      bytes.length >= 32 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x41 &&
      bytes[2] === 0x57 &&
      bytes[3] === 0x31
    ) {
      if (!E2eeService.isUnlocked) {
        return '';
      }
      finalBytes = await E2eeService.decryptPhotoBytes(bytes);
      if (finalBytes[0] === 0xff && finalBytes[1] === 0xd8) mimeType = 'image/jpeg';
      else if (finalBytes[0] === 0x89 && finalBytes[1] === 0x50) mimeType = 'image/png';
      else if (finalBytes[0] === 0x52 && finalBytes[1] === 0x49) mimeType = 'image/webp';
    }
    const blob = new Blob([finalBytes as BlobPart], { type: mimeType });
    const objectUrl = URL.createObjectURL(blob);
    setCachedBlobUrl(img, objectUrl);
    return objectUrl;
  } catch {
    return '';
  }
}

export async function resolvePhotoUrlAsync(img: string): Promise<string> {
  if (!img) return '';
  if (img.startsWith('blob:')) return img;
  if (img.startsWith('data:')) return isSafeRasterDataUrl(img) ? img : '';

  const cached = photoBlobCache.get(img);
  if (cached) {
    // Refresh LRU order
    photoBlobCache.delete(img);
    photoBlobCache.set(img, cached);
    return cached;
  }

  const existing = inFlightFetches.get(img);
  if (existing) return existing;

  const pending = fetchAndDecryptPhoto(img).finally(() => {
    inFlightFetches.delete(img);
  });
  inFlightFetches.set(img, pending);
  return pending;
}

export function usePhotoUrl(img: string | undefined | null): string {
  const [resolved, setResolved] = useState<string>(() => {
    if (!img) return '';
    if (img.startsWith('blob:')) return img;
    if (img.startsWith('data:')) return isSafeRasterDataUrl(img) ? img : '';
    return photoBlobCache.get(img) || '';
  });

  useEffect(() => {
    if (!img) {
      setResolved('');
      return;
    }
    if (img.startsWith('blob:')) {
      setResolved(img);
      return;
    }
    if (img.startsWith('data:')) {
      setResolved(isSafeRasterDataUrl(img) ? img : '');
      return;
    }
    if (photoBlobCache.has(img)) {
      setResolved(photoBlobCache.get(img)!);
      return;
    }

    let active = true;
    void resolvePhotoUrlAsync(img).then((url) => {
      if (active) setResolved(url);
    });

    return () => {
      active = false;
    };
  }, [img]);

  return resolved;
}
