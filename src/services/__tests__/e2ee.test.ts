import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Hoisted mock: the e2ee service reads credentials via AuthService
vi.mock('../authService', () => ({
  AuthService: {
    isAuthenticated: () => true,
    getAccessToken: () => 'test-token',
    getBackendUrl: () => 'http://test.local',
    authenticatedFetch: (input: string, init?: RequestInit) => fetch(input, init),
  },
}));

/**
 * E2EE codec round-trip test. Builds a genuine passphrase-wrapped DEK registry
 * in-memory (WebCrypto, real PBKDF2 + AES-GCM), stubs the backend registry
 * endpoints, unlocks the vault through the real code path, and verifies the
 * `pawenc1:` payload envelope round-trips exactly while a locked vault refuses.
 */

function b64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** Builds {salt, iv, blob, iterations} for a passphrase-wrapped fresh DEK. */
async function makePhraseSlot(passphrase: string) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const kek = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  ).then((base) =>
    crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 650_000, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['wrapKey', 'unwrapKey', 'encrypt', 'decrypt'],
    ),
  );
  const dek = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
  const rawJwk = await crypto.subtle.exportKey('jwk', dek);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    kek,
    new TextEncoder().encode(JSON.stringify(rawJwk)),
  );
  return {
    data: {
      salt: b64(salt),
      iv: b64(iv),
      blob: b64(cipher),
      iterations: 650_000,
    },
  };
}

describe('E2eeService vault + payload codec', () => {
  const registry: { slots: Array<{ slot: string; wrap_type: string; data: object }> } = {
    slots: [],
  };

  beforeEach(async () => {
    registry.slots = [{ slot: 'phrase', wrap_type: 'passphrase', data: {} }];
    const phrase = await makePhraseSlot('correct horse battery staple');
    registry.slots[0] = { slot: 'phrase', wrap_type: 'passphrase', data: phrase.data };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/e2ee/slots')) {
          if (init?.method === 'PUT') {
            registry.slots.push(
              ...(JSON.parse(String(init.body)) as typeof registry).slots,
            );
            return new Response(JSON.stringify({ slots: registry.slots }), {
              status: 200,
            });
          }
          return new Response(JSON.stringify({ slots: registry.slots }), { status: 200 });
        }
        return new Response('{}', { status: 200 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('unlocks with the passphrase, round-trips payloads, and auto-enrolls the device', async () => {
    const { E2eeService } = await import('../e2eeService');
    expect(E2eeService.isUnlocked).toBe(false);
    expect(E2eeService.status).toBe('off');

    const ok = await E2eeService.unlockWithPassphrase('correct horse battery staple');
    expect(ok).toBe(true);
    expect(E2eeService.isUnlocked).toBe(true);
    expect(E2eeService.status).toBe('unlocked');

    // Device enrolment is best-effort and swallowed in environments without
    // IndexedDB (jsdom); unlocking itself must not depend on it.
    const noIdb = typeof indexedDB === 'undefined';
    if (!noIdb) {
      expect(registry.slots.some((s) => s.slot.startsWith('device:'))).toBe(true);
    }

    const secret = { score: 5, notes: '_XYZ123', tags: ['a', null as unknown as string] };
    const payload = await E2eeService.encryptPayload(secret);
    expect(payload.startsWith('pawenc1:')).toBe(true);
    expect(payload).not.toContain('_XYZ123');
    expect(await E2eeService.decryptPayload<typeof secret>(payload)).toStrictEqual(secret);

    E2eeService.lock();
    expect(E2eeService.isUnlocked).toBe(false);
    await expect(E2eeService.encryptPayload(secret)).rejects.toThrow(/locked/i);
  });

  it('rejects a wrong passphrase without enrolling anything', async () => {
    const { E2eeService } = await import('../e2eeService');
    const ok = await E2eeService.unlockWithPassphrase('totally wrong passphrase!');
    expect(ok).toBe(false);
    expect(E2eeService.isUnlocked).toBe(false);
    expect(registry.slots.some((s) => s.slot.startsWith('device:'))).toBe(false);
  });

  it('rejects whitespace-only passphrases and unwraps DEK as non-extractable via unwrapKey', async () => {
    const unwrapSpy = vi.spyOn(crypto.subtle, 'unwrapKey');
    const { E2eeService } = await import('../e2eeService');

    expect(await E2eeService.unlockWithPassphrase('        ')).toBe(false);
    await expect(E2eeService.createVault('        ')).rejects.toThrow(/whitespace/i);

    const ok = await E2eeService.unlockWithPassphrase('correct horse battery staple');
    expect(ok).toBe(true);
    expect(unwrapSpy).toHaveBeenCalled();
    // First unwrapKey call for memory DEK must pass extractable = false
    const firstCallArgs = unwrapSpy.mock.calls[0];
    expect(firstCallArgs[5]).toBe(false);
  });
});
