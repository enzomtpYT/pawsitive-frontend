import { useEffect, useState } from 'react';
import { AuthService } from '../services/authService';
import { E2eeService } from '../services/e2eeService';
import { resolveSafePhotoTarget } from './photoResolver';

const MAX_AUDIO_BLOB_CACHE = 40;
const audioBlobCache = new Map<string, string>();
const inFlightAudioFetches = new Map<string, Promise<string>>();

function setCachedAudioUrl(key: string, url: string): void {
  if (audioBlobCache.has(key)) {
    const old = audioBlobCache.get(key)!;
    audioBlobCache.delete(key);
    if (old !== url && old.startsWith('blob:')) {
      URL.revokeObjectURL(old);
    }
  }
  audioBlobCache.set(key, url);
  while (audioBlobCache.size > MAX_AUDIO_BLOB_CACHE) {
    const oldestKey = audioBlobCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestUrl = audioBlobCache.get(oldestKey);
    audioBlobCache.delete(oldestKey);
    if (oldestUrl && oldestUrl.startsWith('blob:')) {
      URL.revokeObjectURL(oldestUrl);
    }
  }
}

/** Revokes all decrypted audio blob Object URLs (called on vault lock and logout). */
export function clearAudioBlobCache(): void {
  for (const url of audioBlobCache.values()) {
    if (url.startsWith('blob:')) {
      URL.revokeObjectURL(url);
    }
  }
  audioBlobCache.clear();
  inFlightAudioFetches.clear();
}

E2eeService.subscribe(() => {
  if (E2eeService.status === 'locked') {
    clearAudioBlobCache();
  }
});

function inferAudioMime(bytes: Uint8Array, fallback: string): string {
  if (bytes.length >= 4) {
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
      return 'audio/webm';
    }
    if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
      return 'audio/ogg';
    }
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
      return 'audio/wav';
    }
  }
  if (
    bytes.length >= 8 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return 'audio/mp4';
  }
  return fallback || 'audio/webm';
}

async function fetchAndDecryptAudio(audioId: string, urlOverride?: string, mimeHint?: string | null): Promise<string> {
  const ref = urlOverride || `/api/v1/media/audio/${encodeURIComponent(audioId)}`;
  const target = resolveSafePhotoTarget(ref);
  if (!target || !target.sameOrigin) return '';

  try {
    const res = await AuthService.authenticatedFetch(target.fetchUrl);
    if (!res.ok) return '';
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let finalBytes = bytes;

    if (
      bytes.length >= 32 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x41 &&
      bytes[2] === 0x57 &&
      bytes[3] === 0x31
    ) {
      if (!E2eeService.isUnlocked) return '';
      finalBytes = await E2eeService.decryptAudioBytes(bytes);
    }

    const mime = inferAudioMime(
      finalBytes,
      mimeHint || res.headers.get('content-type') || 'audio/webm',
    );
    const blob = new Blob([finalBytes as BlobPart], { type: mime });
    const objectUrl = URL.createObjectURL(blob);
    setCachedAudioUrl(audioId, objectUrl);
    return objectUrl;
  } catch {
    return '';
  }
}

export function useAudioUrl(
  audioId: string | undefined | null,
  urlOverride?: string,
  mimeHint?: string | null,
): string {
  const [resolved, setResolved] = useState<string>(() => {
    if (!audioId) return '';
    return audioBlobCache.get(audioId) || '';
  });

  useEffect(() => {
    if (!audioId) {
      setResolved('');
      return;
    }
    const cached = audioBlobCache.get(audioId);
    if (cached) {
      setResolved(cached);
      return;
    }

    let active = true;
    const pending =
      inFlightAudioFetches.get(audioId) ??
      fetchAndDecryptAudio(audioId, urlOverride, mimeHint).finally(() => {
        inFlightAudioFetches.delete(audioId);
      });
    inFlightAudioFetches.set(audioId, pending);

    void pending.then((url) => {
      if (active) setResolved(url);
    });

    return () => {
      active = false;
    };
  }, [audioId, urlOverride, mimeHint]);

  return resolved;
}
