export type ThemeMode = 'system' | 'light' | 'dark' | 'amoled';

export interface DayEntry {
  id: string;
  user_id?: string | null;
  date: string; // YYYY-MM-DD
  score: number; // 1 to 5
  scores: number[]; // Intra-day mood progression
  palette_id: string;
  notes: string | null;
  tags: string[];
  emotions: string[];
  images: string[];
  habits: Record<string, number>;
  created_at: number;
  updated_at: number;
  is_synced: boolean;
  is_deleted: boolean;
  /** E2EE: server row is a ciphertext-only placeholder; `payload` holds the blob. */
  is_encrypted?: boolean;
  payload?: string | null;
}

export interface TagCategory {
  id: string;
  name: string;
  description: string;
  type: 'tag' | 'sport' | 'nested' | 'counter' | 'duration';
  unit?: string | null;
  icon_code?: number | null;
  sort_order?: number;
  is_default: boolean;
  created_at: number;
  updated_at: number;
  is_synced: boolean;
  is_deleted: boolean;
}

export interface TagItem {
  id: string;
  name: string;
  category_id: string;
  is_custom: boolean;
  created_at: number;
  updated_at: number;
  is_synced: boolean;
  is_deleted: boolean;
}

export interface MoodPalette {
  id: string;
  name: string;
  colors: number[]; // 5 ARGB integers (scores 1..5)
  is_custom: boolean;
  created_at?: number;
  updated_at?: number;
  is_synced?: boolean;
  is_deleted?: boolean;
}

export interface Reminder {
  id: string;
  title: string;
  body: string;
  time: string; // "HH:mm"
  days: number[]; // 1..7 (Mon..Sun)
  is_enabled: boolean;
  created_at: number;
  updated_at: number;
  is_synced: boolean;
  is_deleted: boolean;
}

export interface UserSettings {
  theme_mode: ThemeMode;
  is_amoled: boolean;
  active_palette_id: string;
  biometric_lock_enabled: boolean;
  extra_prefs: Record<string, unknown>;
  updated_at: number;
  is_synced?: boolean;
}

export interface UserProfile {
  id: string;
  email: string | null;
  username: string;
  avatar_url: string | null;
  created_at: number;
  updated_at: number;
}

export interface AuthTokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  user: UserProfile;
}

export interface ApiTokenInfo {
  id: string;
  name: string;
  token_prefix: string;
  scopes: string[];
  last_used_at: number | null;
  expires_at: number | null;
  is_revoked: boolean;
  created_at: number;
  raw_token?: string;
}
