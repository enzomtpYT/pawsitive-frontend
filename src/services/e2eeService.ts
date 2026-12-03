/**
 * E2eeService — client-side end-to-end encryption vault for the Pawsitive journal.
 *
 * Threat model: the sync backend (and anyone with DB access) must never see
 * plaintext journal content in transit or at rest. The server only stores:
 *  - opaque ciphertext payloads on `DayEntry.payload`
 *  - opaque wrapped-key slots in the e2ee registry
 *
 * Cryptography (WebCrypto):
 *  - DEK: AES-GCM-256, non-extractable in memory (`extractable: false`), unwrapped via `unwrapKey`
 *  - Vault passphrase → KEK via PBKDF2-SHA-256 (clamped 100k..5M iterations, default 650k) → wraps DEK
 *  - Device key: non-extractable AES-GCM key persisted in IndexedDB (`pawsitive_vault_keys`)
 *    → auto-unlocks the DEK on this device without re-entering the passphrase
 *  - Recovery kit: downloadable JSON carrying the passphrase-wrap parameters so
 *    the journal can be restored on a fresh browser even after server loss
 *
 * All sync traffic uses the `pawenc1:` payload envelope (base64 iv ‖ ciphertext).
 */
import { AuthService } from './authService';

type VaultStatus = 'off' | 'locked' | 'unlocked';

interface WrappedBlob {
  /** base64 salt/seed for the wrapping derivation (passphrase wrap: PBKDF2 salt) */
  salt?: string;
  /** base64 AES-GCM init vector */
  iv: string;
  /** base64 wrapped DEK ciphertext */
  blob: string;
  /** PBKDF2 iteration count (passphrase wraps only) */
  iterations?: number;
}

interface VaultRegistry {
  slots: Array<{ slot: string; wrap_type: string; data: Record<string, unknown> }>;
}

interface RecoveryKit {
  version: number;
  created_at: number;
  kdf: string;
  iterations: number;
  /** base64 passphrase-wrapped DEK + salt + iv, safe to re-enter anywhere */
  phrase: WrappedBlob;
}

const DEFAULT_PBKDF2_ITERATIONS = 650_000;
const MIN_PBKDF2_ITERATIONS = 100_000;
const MAX_PBKDF2_ITERATIONS = 5_000_000;
const AES_GCM_TAG_BYTES = 16;
const PAYLOAD_PREFIX = 'pawenc1:';
const DEVICE_KEY_DB = 'pawsitive_vault_keys';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

function clampIterations(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_PBKDF2_ITERATIONS;
  return Math.min(MAX_PBKDF2_ITERATIONS, Math.max(MIN_PBKDF2_ITERATIONS, Math.round(n)));
}

function b64encode(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const chunks: string[] = [];
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

function b64decode(s: string): Uint8Array {
  const raw = atob(s);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function randomBytes(n: number): Uint8Array {
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error('Cryptographically secure randomness (crypto.getRandomValues) is unavailable.');
  }
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

async function deriveKek(
  passphrase: string,
  salt: Uint8Array,
  iterations?: unknown,
): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: clampIterations(iterations),
      hash: 'SHA-256',
    },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey'],
  );
}

async function aesEncrypt(key: CryptoKey, plaintext: string): Promise<string> {
  const iv = randomBytes(12);
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    TEXT_ENCODER.encode(plaintext),
  );
  return b64encode(iv) + ':' + b64encode(cipher);
}

async function aesDecrypt(key: CryptoKey, envelope: string): Promise<string> {
  const [ivB64, dataB64] = envelope.split(':');
  if (!ivB64 || !dataB64) throw new Error('Malformed ciphertext envelope');
  const iv = b64decode(ivB64);
  const cipher = b64decode(dataB64);
  if (iv.byteLength !== 12 || cipher.byteLength < AES_GCM_TAG_BYTES) {
    throw new Error('Malformed ciphertext envelope');
  }
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    cipher as BufferSource,
  );
  return TEXT_DECODER.decode(plaintext);
}

/** Stable per-browser device identifier used as the registry slot name. */
function deviceId(): string {
  let id = localStorage.getItem('pawsitive_device_id');
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem('pawsitive_device_id', id);
  }
  return id;
}

class E2eeServiceImpl {
  private dek: CryptoKey | null = null;
  private status_: VaultStatus = 'off';
  private listeners = new Set<() => void>();

  /** Reactive status for React via useSyncExternalStore-style subscriptions. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get status(): VaultStatus {
    return this.status_;
  }

  get isUnlocked(): boolean {
    return this.dek !== null;
  }

  setStatus(next: VaultStatus): void {
    this.status_ = next;
    for (const fn of this.listeners) fn();
  }

  /**
   * Called once at app boot: checks the server registry. Marks 'locked' when a
   * vault exists but no DEK is in memory yet, 'off' when there is no vault.
   */
  async boot(): Promise<VaultStatus> {
    if (!AuthService.isAuthenticated()) {
      this.setStatus('off');
      return 'off';
    }
    try {
      const registry = await this.fetchRegistry();
      if (!this.isEnabled(registry)) {
        localStorage.setItem('pawsitive_vault_known_enabled', 'false');
        this.setStatus('off');
        return 'off';
      }
      localStorage.setItem('pawsitive_vault_known_enabled', 'true');
      if (this.dek) {
        this.setStatus('unlocked');
        return 'unlocked';
      }
      const autoUnlocked = await this.tryAutoUnlock(registry);
      if (autoUnlocked) {
        return 'unlocked';
      }
      this.setStatus('locked');
      return 'locked';
    } catch {
      // Network/auth failures: fail-closed to locked if vault was known enabled
      if (localStorage.getItem('pawsitive_vault_known_enabled') === 'true') {
        this.setStatus('locked');
        return 'locked';
      }
    }
    return this.status_;
  }

  private async unwrapWith(
    blob: { salt?: string; iv: string; blob: string; iterations?: number },
    key: CryptoKey,
    extractable = false,
  ): Promise<CryptoKey> {
    const iv = b64decode(blob.iv);
    const cipher = b64decode(blob.blob);
    if (iv.byteLength !== 12 || cipher.byteLength < AES_GCM_TAG_BYTES) {
      throw new Error('Malformed wrapped key blob');
    }
    if (key.usages.includes('unwrapKey')) {
      return crypto.subtle.unwrapKey(
        'jwk',
        cipher as BufferSource,
        key,
        { name: 'AES-GCM', iv: iv as BufferSource },
        { name: 'AES-GCM', length: 256 },
        extractable,
        ['encrypt', 'decrypt'],
      );
    }
    // Backwards-compatible path for legacy IDB device keys created with ['encrypt', 'decrypt'] only
    const rawJson = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      cipher as BufferSource,
    );
    return crypto.subtle.importKey(
      'jwk',
      JSON.parse(TEXT_DECODER.decode(rawJson)) as JsonWebKey,
      { name: 'AES-GCM', length: 256 },
      extractable,
      ['encrypt', 'decrypt'],
    );
  }

  // ----- IndexedDB device key management -----

  private async openDeviceDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DEVICE_KEY_DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('keys')) req.result.createObjectStore('keys');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    });
  }

  private async idbGet<T>(db: IDBDatabase, key: string): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('keys', 'readonly');
      const req = tx.objectStore('keys').get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
    });
  }

  private async idbPut(db: IDBDatabase, key: string, value: CryptoKey): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('keys', 'readwrite');
      const req = tx.objectStore('keys').put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error('IndexedDB write failed'));
    });
  }

  private async idbClear(db: IDBDatabase): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('keys', 'readwrite');
      const req = tx.objectStore('keys').clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error('IndexedDB clear failed'));
    });
  }

  private async loadOrCreateDeviceKey(requireWrap = false): Promise<CryptoKey> {
    const db = await this.openDeviceDb();
    try {
      const stored = await this.idbGet<CryptoKey>(db, 'device_key');
      if (stored && (!requireWrap || stored.usages.includes('wrapKey'))) {
        return stored;
      }
      const generated = await crypto.subtle.generateKey(
        { name: 'AES-GCM', length: 256 },
        false,
        ['wrapKey', 'unwrapKey'],
      );
      await this.idbPut(db, 'device_key', generated);
      return generated;
    } finally {
      db.close();
    }
  }

  /**
   * Wipes the local device key IndexedDB store and device-id metadata (called on logout/teardown).
   */
  async clearDeviceKeyStore(): Promise<void> {
    localStorage.removeItem('pawsitive_device_id');
    localStorage.removeItem('pawsitive_vault_known_enabled');
    if (typeof indexedDB === 'undefined') return;
    try {
      const db = await this.openDeviceDb();
      try {
        await this.idbClear(db);
      } finally {
        db.close();
      }
    } catch {
      // Ignore IDB errors during cleanup
    }
  }

  // ----- Server registry I/O -----

  private baseUrl(): string {
    return AuthService.getBackendUrl();
  }

  async fetchRegistry(): Promise<VaultRegistry> {
    if (!AuthService.isAuthenticated()) throw new Error('Not authenticated');
    const res = await AuthService.authenticatedFetch(`${this.baseUrl()}/e2ee/slots`);
    if (!res.ok) throw new Error(`Failed to load vault registry (HTTP ${res.status})`);
    return (await res.json()) as VaultRegistry;
  }

  async pushSlots(
    slots: Array<{ slot: string; wrap_type: string; data: Record<string, unknown> }>,
    forceReset = false,
  ): Promise<void> {
    if (!AuthService.isAuthenticated()) throw new Error('Not authenticated');
    const query = forceReset ? '?force_reset=true' : '';
    const res = await AuthService.authenticatedFetch(`${this.baseUrl()}/e2ee/slots${query}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slots }),
    });
    if (!res.ok) throw new Error(`Failed to store vault slot (HTTP ${res.status})`);
  }

  async deleteSlot(slot: string, forceReset = false): Promise<void> {
    if (!AuthService.isAuthenticated()) throw new Error('Not authenticated');
    const query = forceReset ? '?force_reset=true' : '';
    const res = await AuthService.authenticatedFetch(
      `${this.baseUrl()}/e2ee/slots/${encodeURIComponent(slot)}${query}`,
      { method: 'DELETE' },
    );
    if (!res.ok) throw new Error(`Failed to delete vault slot (HTTP ${res.status})`);
  }

  // ----- Vault lifecycle -----

  /**
   * Creates a brand-new vault for this user: passphrase → wrapped DEK slots,
   * device auto-unlock enrolment, and a downloadable recovery kit.
   * The in-memory DEK is always kept non-extractable (`extractable: false`).
   */
  async createVault(passphrase: string): Promise<RecoveryKit> {
    if (!passphrase.trim()) {
      throw new Error('Passphrase cannot be empty or whitespace-only.');
    }
    if (passphrase.length < 8) {
      throw new Error('Passphrase must be at least 8 characters');
    }
    const existingReg = await this.fetchRegistry();
    if (existingReg && existingReg.slots && existingReg.slots.some((s) => s.slot === 'phrase')) {
      throw new Error('An end-to-end encryption vault already exists on this account. Unlock or link with your passphrase instead.');
    }
    // Temporary extractable DEK used solely during initial wrapKey calls, never persisted
    const tempDek = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt'],
    );
    const deviceKey = await this.loadOrCreateDeviceKey(true);

    // Passphrase wrap via wrapKey
    const wrapSalt = randomBytes(16);
    const kek = await deriveKek(passphrase, wrapSalt, DEFAULT_PBKDF2_ITERATIONS);
    const phraseIv = randomBytes(12);
    const phraseBlob = await crypto.subtle.wrapKey(
      'jwk',
      tempDek,
      kek,
      { name: 'AES-GCM', iv: phraseIv as BufferSource },
    );
    const phrase: WrappedBlob = {
      salt: b64encode(wrapSalt),
      iv: b64encode(phraseIv),
      blob: b64encode(phraseBlob),
      iterations: DEFAULT_PBKDF2_ITERATIONS,
    };

    // Device wrap via wrapKey
    const devIv = randomBytes(12);
    const devBlob = await crypto.subtle.wrapKey(
      'jwk',
      tempDek,
      deviceKey,
      { name: 'AES-GCM', iv: devIv as BufferSource },
    );
    const deviceBlob: WrappedBlob = { iv: b64encode(devIv), blob: b64encode(devBlob) };

    await this.pushSlots([
      { slot: 'phrase', wrap_type: 'passphrase', data: { ...phrase } },
      {
        slot: `device:${deviceId()}`,
        wrap_type: 'device',
        data: { ...deviceBlob },
      },
      { slot: 'state', wrap_type: 'state', data: { enabled: true } },
    ]);

    // Store strictly non-extractable DEK in memory via unwrapKey
    this.dek = await this.unwrapWith(deviceBlob, deviceKey, false);
    this.setStatus('unlocked');
    return {
      version: 1,
      created_at: Date.now(),
      kdf: 'PBKDF2-SHA-256',
      iterations: DEFAULT_PBKDF2_ITERATIONS,
      phrase,
    };
  }

  /**
   * Tries silent device auto-unlock. True when a device-wrapped DEK existed and
   * unwrapped successfully into a non-extractable CryptoKey.
   */
  async tryAutoUnlock(
    existingRegistry?: Awaited<ReturnType<E2eeServiceImpl['fetchRegistry']>>,
  ): Promise<boolean> {
    try {
      const registry = existingRegistry ?? (await this.fetchRegistry());
      if (!this.isEnabled(registry)) return false;
      const slot = registry.slots.find(
        (s) => s.slot === `device:${deviceId()}` && s.wrap_type === 'device',
      );
      if (!slot) return false;
      const deviceKey = await this.loadOrCreateDeviceKey(false);
      this.dek = await this.unwrapWith(
        {
          iv: String(slot.data.iv),
          blob: String(slot.data.blob),
        },
        deviceKey,
        false,
      );
      this.setStatus('unlocked');
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Best-effort device slot enrolment using wrapKey without leaving an
   * extractable DEK in memory.
   */
  private async enrolDeviceFromWrappedSlot(
    blob: { iv: string; blob: string },
    kek: CryptoKey,
  ): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    try {
      const tempDek = await this.unwrapWith(blob, kek, true);
      const deviceKey = await this.loadOrCreateDeviceKey(true);
      const devIv = randomBytes(12);
      const devBlob = await crypto.subtle.wrapKey(
        'jwk',
        tempDek,
        deviceKey,
        { name: 'AES-GCM', iv: devIv as BufferSource },
      );
      await this.pushSlots([
        {
          slot: `device:${deviceId()}`,
          wrap_type: 'device',
          data: { iv: b64encode(devIv), blob: b64encode(devBlob) },
        },
      ]);
    } catch {
      // Device enrolment is best-effort; passphrase unlock still succeeded
    }
  }

  /**
   * Unlocks with the passphrase: unwraps the DEK as non-extractable, enrols this
   * device for future silent auto-unlock, and retains the non-extractable DEK in memory.
   */
  async unlockWithPassphrase(passphrase: string): Promise<boolean> {
    if (!passphrase.trim()) return false;
    const registry = await this.fetchRegistry();
    const phraseSlot = registry.slots.find((s) => s.slot === 'phrase');
    if (!phraseSlot) throw new Error('No vault found for this account');
    let kek: CryptoKey;
    const wrapped = {
      iv: String(phraseSlot.data.iv),
      blob: String(phraseSlot.data.blob),
    };
    try {
      const salt = b64decode(String(phraseSlot.data.salt ?? ''));
      kek = await deriveKek(passphrase, salt, phraseSlot.data.iterations);
      this.dek = await this.unwrapWith(wrapped, kek, false);
    } catch {
      return false;
    }
    this.setStatus('unlocked');
    await this.enrolDeviceFromWrappedSlot(wrapped, kek);
    return true;
  }

  /**
   * Unlocks using an imported recovery kit object or JSON string + passphrase.
   */
  async unlockWithRecoveryKit(kitOrJson: string | RecoveryKit, passphrase: string): Promise<boolean> {
    if (!passphrase.trim()) return false;
    try {
      const kit = typeof kitOrJson === 'string' ? (JSON.parse(kitOrJson) as RecoveryKit) : kitOrJson;
      const phrase = kit.phrase;
      if (!phrase || !phrase.salt || !phrase.iv || !phrase.blob) return false;
      const salt = b64decode(phrase.salt);
      const kek = await deriveKek(passphrase, salt, phrase.iterations ?? kit.iterations);
      const wrapped = { iv: phrase.iv, blob: phrase.blob };
      this.dek = await this.unwrapWith(wrapped, kek, false);
      this.setStatus('unlocked');
      await this.enrolDeviceFromWrappedSlot(wrapped, kek);
      return true;
    } catch {
      return false;
    }
  }

  /** Clears the in-memory DEK and notifies subscribers (wiping photo blob caches). */
  lock(): void {
    this.dek = null;
    this.setStatus('locked');
  }

  /** Whether this account has a vault (registry contains a `phrase` slot). */
  isEnabled(registry?: VaultRegistry): boolean {
    if (!registry || !registry.slots) return false;
    return registry.slots.some(
      (s) => (s.slot === 'state' && s.data.enabled === true) || s.slot === 'phrase',
    );
  }

  /** Builds a fresh recovery kit from the server's passphrase slot. */
  async buildRecoveryKit(): Promise<RecoveryKit> {
    const registry = await this.fetchRegistry();
    const phraseSlot = registry.slots.find((s) => s.slot === 'phrase');
    if (!phraseSlot) throw new Error('No vault found for this account');
    const iterations = clampIterations(phraseSlot.data.iterations);
    return {
      version: 1,
      created_at: Date.now(),
      kdf: 'PBKDF2-SHA-256',
      iterations,
      phrase: {
        salt: String(phraseSlot.data.salt ?? ''),
        iv: String(phraseSlot.data.iv),
        blob: String(phraseSlot.data.blob),
        iterations,
      },
    };
  }

  /** Permanently disables the vault: decrypt-migration must have already run. */
  async teardownVault(): Promise<void> {
    await this.deleteSlot('phrase', true);
    await this.deleteSlot('state', true);
    try {
      await this.deleteSlot(`device:${deviceId()}`, false);
    } catch {
      // Device slot may not exist on this browser
    }
    this.dek = null;
    this.setStatus('off');
    await this.clearDeviceKeyStore();
  }

  // ----- Payload codec (used by SyncService) -----

  /** Public envelope prefix so the sync layer can recognize ciphertext messages. */
  payloadPrefix(): string {
    return PAYLOAD_PREFIX;
  }

  /** Builds the ciphertext-only outbound wire row for one journal entry. */
  async encryptEntry(e: {
    id: string;
    date: string;
    created_at: number;
    updated_at: number;
    is_deleted: boolean;
    score: number;
    scores: number[];
    score_timestamps?: number[];
    palette_id: string;
    notes: string | null;
    tags: string[];
    emotions: string[];
    habits: Record<string, number>;
    images: string[];
    audio_notes?: unknown[];
    health_metrics?: object;
  }): Promise<{
    id: string;
    date: string;
    created_at: number;
    updated_at: number;
    is_deleted: boolean;
    is_encrypted: boolean;
    payload: string;
  }> {
    const payload = await this.encryptPayload({
      score: e.score,
      scores: e.scores,
      ...(Array.isArray(e.score_timestamps) && e.score_timestamps.length > 0
        ? { score_timestamps: e.score_timestamps }
        : {}),
      palette_id: e.palette_id,
      notes: e.notes,
      tags: e.tags,
      emotions: e.emotions,
      habits: e.habits,
      images: e.images,
      ...(Array.isArray(e.audio_notes) && e.audio_notes.length > 0
        ? { audio_notes: e.audio_notes }
        : {}),
      ...(e.health_metrics && Object.keys(e.health_metrics).length > 0
        ? { health_metrics: e.health_metrics }
        : {}),
    });
    return {
      id: e.id,
      date: e.date,
      created_at: e.created_at,
      updated_at: e.updated_at,
      is_deleted: e.is_deleted,
      is_encrypted: true,
      payload,
    };
  }

  encryptPayload(obj: unknown): Promise<string> {
    return (async () => {
      if (!this.dek) throw new Error('Vault is locked');
      const envelope = await aesEncrypt(this.dek, JSON.stringify(obj));
      return PAYLOAD_PREFIX + envelope;
    })();
  }

  async decryptPayload<T>(payloadStr: string): Promise<T> {
    if (!this.dek) throw new Error('Vault is locked');
    if (!payloadStr.startsWith(PAYLOAD_PREFIX)) {
      throw new Error('Unknown payload format');
    }
    let current = payloadStr;
    let json = '';
    for (let i = 0; i < 5; i++) {
      if (!current.startsWith(PAYLOAD_PREFIX)) {
        json = current;
        break;
      }
      json = await aesDecrypt(this.dek, current.slice(PAYLOAD_PREFIX.length));
      current = json;
    }
    return JSON.parse(json) as T;
  }

  async decryptReminderMessage(message: string): Promise<string> {
    if (!message.startsWith(PAYLOAD_PREFIX)) return message;
    return this.decryptPayload<string>(message);
  }

  async encryptReminderMessage(message: string): Promise<string> {
    if (message.startsWith(PAYLOAD_PREFIX)) return message;
    return this.encryptPayload(message);
  }

  async encryptString(text: string): Promise<string> {
    if (text.startsWith(PAYLOAD_PREFIX)) return text;
    if (!this.dek) throw new Error('Vault is locked');
    const envelope = await aesEncrypt(this.dek, text);
    return PAYLOAD_PREFIX + envelope;
  }

  async decryptString(ciphertext: string): Promise<string> {
    if (!ciphertext.startsWith(PAYLOAD_PREFIX)) return ciphertext;
    if (!this.dek) throw new Error('Vault is locked');
    let current = ciphertext;
    for (let i = 0; i < 5; i++) {
      if (!current.startsWith(PAYLOAD_PREFIX)) break;
      current = await aesDecrypt(this.dek, current.slice(PAYLOAD_PREFIX.length));
    }
    return current;
  }

  async encryptPhotoBytes(bytes: Uint8Array): Promise<Uint8Array> {
    if (!this.dek) throw new Error('Vault is locked');
    // Prevent double encryption if already wrapped in PAW1 envelope
    if (
      bytes.length >= 32 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x41 &&
      bytes[2] === 0x57 &&
      bytes[3] === 0x31
    ) {
      return bytes;
    }
    const iv = randomBytes(12);
    const cipherBuffer = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      this.dek,
      bytes as BufferSource,
    );
    const cipherBytes = new Uint8Array(cipherBuffer);
    const out = new Uint8Array(4 + 12 + cipherBytes.byteLength);
    out.set([0x50, 0x41, 0x57, 0x31], 0); // 'PAW1'
    out.set(iv, 4);
    out.set(cipherBytes, 16);
    return out;
  }

  async decryptPhotoBytes(bytes: Uint8Array): Promise<Uint8Array> {
    if (
      bytes.length >= 32 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x41 &&
      bytes[2] === 0x57 &&
      bytes[3] === 0x31
    ) {
      if (!this.dek) throw new Error('Vault is locked');
      const iv = bytes.subarray(4, 16);
      const cipherAndTag = bytes.subarray(16);
      if (cipherAndTag.byteLength < AES_GCM_TAG_BYTES) {
        throw new Error('Malformed encrypted photo blob');
      }
      const decrypted = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv as BufferSource },
        this.dek,
        cipherAndTag as BufferSource,
      );
      return new Uint8Array(decrypted);
    }
    return bytes;
  }

  /** Encrypts audio memo bytes with the shared PAW1 AES-256-GCM envelope. */
  async encryptAudioBytes(bytes: Uint8Array): Promise<Uint8Array> {
    return this.encryptPhotoBytes(bytes);
  }

  /** Decrypts a PAW1-wrapped audio memo blob (passes plaintext through unchanged). */
  async decryptAudioBytes(bytes: Uint8Array): Promise<Uint8Array> {
    return this.decryptPhotoBytes(bytes);
  }
}

export const E2eeService = new E2eeServiceImpl();
