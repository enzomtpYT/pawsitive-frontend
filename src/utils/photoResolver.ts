import { useEffect, useState } from 'react';
import { AuthService } from '../services/authService';
import { E2eeService } from '../services/e2eeService';

const photoBlobCache = new Map<string, string>();

async function resolvePhotoUrlAsync(img: string): Promise<string> {
  if (!img) return '';
  if (img.startsWith('data:') || img.startsWith('blob:')) return img;
  if (photoBlobCache.has(img)) return photoBlobCache.get(img)!;

  let fetchUrl = img;
  if (img.startsWith('/api/')) {
    const baseUrl = AuthService.getBackendUrl();
    const rootUrl = baseUrl.replace(/\/api\/v1$/, '');
    fetchUrl = `${rootUrl}${img}`;
  }

  const token = AuthService.getAccessToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;

  try {
    const res = await fetch(fetchUrl, { headers });
    if (!res.ok) return '';
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let finalBytes = bytes;
    let mimeType = res.headers.get('content-type') || 'image/jpeg';

    if (
      bytes.length > 32 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x41 &&
      bytes[2] === 0x57 &&
      bytes[3] === 0x31
    ) {
      if (E2eeService.isUnlocked) {
        finalBytes = await E2eeService.decryptPhotoBytes(bytes);
        if (finalBytes[0] === 0xff && finalBytes[1] === 0xd8) mimeType = 'image/jpeg';
        else if (finalBytes[0] === 0x89 && finalBytes[1] === 0x50) mimeType = 'image/png';
        else if (finalBytes[0] === 0x52 && finalBytes[1] === 0x49) mimeType = 'image/webp';
      }
    }
    const blob = new Blob([finalBytes as any], { type: mimeType });
    const objectUrl = URL.createObjectURL(blob);
    photoBlobCache.set(img, objectUrl);
    return objectUrl;
  } catch {
    return '';
  }
}

export function usePhotoUrl(img: string | undefined | null): string {
  const [resolved, setResolved] = useState<string>(() => {
    if (!img) return '';
    if (img.startsWith('data:') || img.startsWith('blob:')) return img;
    return photoBlobCache.get(img) || '';
  });

  useEffect(() => {
    if (!img) {
      setResolved('');
      return;
    }
    if (img.startsWith('data:') || img.startsWith('blob:')) {
      setResolved(img);
      return;
    }
    if (photoBlobCache.has(img)) {
      setResolved(photoBlobCache.get(img)!);
      return;
    }

    let active = true;
    resolvePhotoUrlAsync(img).then((url) => {
      if (active) setResolved(url);
    });

    return () => {
      active = false;
    };
  }, [img]);

  return resolved;
}
