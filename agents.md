# Pawsitive Web (`Frontend`) – Strict AI Agent Guidelines & Architecture Rules

> **CRITICAL DIRECTIVE FOR ALL AI AGENTS (Gemini, Claude, Copilot, Cursor, etc.)**:
> This document defines the mandatory architectural invariants, security rules, privacy constraints, and coding standards for the `Frontend/` directory. **You must strictly obey every instruction in this file without exception.**

---

## 1. Project Identity & Architecture Mandate

- **Project Name**: **Pawsitive Web Dashboard**.
- **Core Role**: Official Material Design 3 Web Client for **Pawsitive**, delivering 100% feature parity with the Android mobile app (`App/`) and syncing via Last-Write-Wins (LWW) delta synchronization with `Backend/`.
- **TypeScript & React Standards**: Strictly **TypeScript 5.7+** and **React 19+**. All components, hooks, and services must maintain full strict type-safety with zero implicit `any`.
- **Submodule Coordination**: `Frontend/` is an independent Git submodule wired to `https://github.com/enzomtpYT/pawsitive-frontend`. Commit changes inside `Frontend/` first with Conventional Commits before updating the parent monorepo pointer.

---

## 2. Absolute Privacy & Zero-Bloat Mandate

Under NO circumstances may an AI agent introduce or suggest any of the following:

1. **NO Ad Networks or Trackers**: Strictly forbid Google Analytics, Google Tag Manager, Facebook Pixel, Hotjar, Sentry, or third-party phone-home telemetry.
2. **NO Commercial Paywalls or Upsells**: All features (custom palettes, unlimited tags, advanced analytics, cloud sync, E2EE) are 100% free and unlocked.
3. **Local-First & Offline Resilience**: The application must run against local IndexedDB (`idb`). Network loss must never crash the UI or block logging day entries.
4. **No Hardcoded Credentials**:
   - Never commit API keys, personal access tokens (`paw_pat_...`), or client secrets in source files.
   - OIDC credentials and endpoints must load from configuration or user input.

---

## 3. Local-First, Synchronization & E2EE Invariants

The web client operates on a **Local-First Architecture** with browser IndexedDB (`pawsitive_web_db`) as the local source of truth:

### Persistence Rules (`LocalDatabase`)
- **Primary Keys**: Every database entity (`entries`, `categories`, `custom_tags`, `custom_palettes`, `reminders`) must utilize a client-generated **UUIDv4** string (`crypto.randomUUID()`). Never rely on auto-incrementing integer IDs.
- **Timestamps**:
  - Store timestamps as **integer milliseconds in UTC** (`Date.now()`).
  - Every syncable entity must possess `created_at` and `updated_at`.
- **Dirty Bit Tracking**:
  - Any local insertion or mutation must set `is_synced: false` and update `updated_at`.
  - When cloud sync confirms backend persistence, update `is_synced: true`.
- **Soft Deletion**: Records must not be abruptly purged if sync is active; set `is_deleted: true` and update `updated_at` so deletion propagates to other devices during sync.
- **Last-Write-Wins (LWW)**:
  - During pull sync, compare incoming `updated_at` against local `updated_at`.
  - Only overwrite local records when `incoming.updated_at >= local.updated_at`.
- **Blank Account Initial State**:
  - When logging into a brand-new account from the web UI, do NOT generate synthetic starter categories or dummy tags; initialize blank and populate via user creation or incoming sync.

### End-to-End Encryption (E2EE) Rules
- **AES-256-GCM WebCrypto**: When E2EE is enabled, encrypt sensitive day entry payload fields (notes) using AES-256-GCM via `cryptoService.ts`.
- **No Double Encryption Shield**: Check if the payload already contains a serialized ciphertext envelope (`{"ciphertext":...}`) before encrypting. Never encrypt over an already encrypted string.
- **Key Recovery & Modal**:
  - Check user E2EE status and slots on startup or login (`GET /api/v1/e2ee/slots`).
  - If E2EE is enabled but the browser lacks the unlocked DEK, immediately present `VaultUnlockModal` so the user is prompted to enter their passphrase.
  - Multi-device sync uses slot enrollment. Overwriting an existing phrase slot returns `409 Conflict` unless explicit user confirmation triggers `force_reset=true`.

### Versioning & Compatibility Handshake Invariants
- **Settings Version Footer**:
  - The bottom of `SettingsView.tsx` must always render the app version footer.
  - Checks `/health` against the backend to compare `min_client_version` and `protocol_version`.
  - Displays a pill badge indicating compatibility: **Compatible**, **Update Required**, or **Offline / Standalone**.
  - **Version Sync Invariant**: Whenever bumping the client version in `package.json`, you MUST update the displayed version string in `SettingsView.tsx` (e.g. `Pawsitive Web vX.Y.Z`) and the internal `clientVersion` string in `syncService.ts` (`checkServerCompatibility`).
- **Personal Access Tokens Scopes**:
  - Token creation UI exposes the 5 consolidated intent-based scopes (`telemetry:write`, `telemetry:read`, `diary:read`, `diary:sync`, `backup:export`) plus full admin access (`*`).
  - Never expose backend internal micro-scopes (e.g. `slots:read`, `media:write`) directly to users.

---

## 4. Design System & Material 3 (Material You)

- **Design System**: Strict **Material Design 3 (M3)** using the official `@material/web` component library (`md-filled-button`, `md-outlined-text-field`, `md-dialog`, `md-navigation-drawer`, `md-tabs`, etc.).
- **Typography & Iconography**:
  - Typography uses Material Design 3 type scales and `Google Sans` / `Roboto` fallbacks.
  - Icons utilize Google's **Material Symbols Rounded** font (`material-symbols-rounded`). Do NOT install external icon bloat packages.
- **Dynamic Theming & AMOLED**:
  - Support Light, Dark, and true-black AMOLED modes.
  - Colors are derived from CSS custom properties (`--md-sys-color-primary`, `--md-sys-color-surface`, etc.) in `src/styles/m3-theme.css`.
  - Do NOT hardcode arbitrary hex colors for standard UI components.
- **Responsive Layout & Adaptive Form Factors**:
  - **Desktop (`>1024px`)**: Navigation Drawer + Persistent Side-by-Side Day Entry Editor.
  - **Tablet (`640px–1024px`)**: Compact Navigation Rail + Slide-Over Drawer.
  - **Mobile (`<640px`)**: Bottom Navigation Bar + Full-Screen Dialog/Sheet.
  - Responsive layouts must adapt fluidly without horizontal overflows or cutoff buttons.

---

## 5. Clean Architecture & Directory Structure

The frontend codebase is organized cleanly into modular layers:

```
Frontend/
├── src/
│   ├── components/                  # M3 UI views and widgets
│   │   ├── AuthGate.tsx             # Locked login/register OIDC gate & PAT modal
│   │   ├── CalendarView.tsx         # Month calendar grid & Year in Pixels matrix
│   │   ├── DayDetailPanel.tsx       # Mood check-ins, tag chips, counters, notes
│   │   ├── DiaryView.tsx            # Chronological diary timeline
│   │   ├── HeartRateView.tsx        # Wearable real-time heart rate stream monitor
│   │   ├── MoodIcon.tsx             # Vector mood SVG renderer
│   │   ├── SettingsView.tsx         # Theme, palette builder, categories, sync, E2EE
│   │   ├── StatsView.tsx            # Streaks, weekday breakdown, emotion curves
│   │   └── VaultUnlockModal.tsx     # E2EE passphrase unlock & key recovery dialog
│   ├── db/
│   │   └── localDatabase.ts         # IndexedDB schema (idb) & CRUD operations
│   ├── services/
│   │   ├── authService.ts           # VoidAuth OIDC (PKCE), PAT & token storage
│   │   ├── cryptoService.ts         # WebCrypto AES-256-GCM & PBKDF2 encryption engine
│   │   └── syncService.ts           # LWW push/pull sync engine & photo uploader
│   ├── styles/
│   │   └── m3-theme.css             # Material 3 design tokens & theme classes
│   ├── theme/
│   │   └── palettes.ts              # 10 built-in palettes & color conversion utilities
│   ├── types/
│   │   ├── material-web.d.ts        # JSX declarations for @material/web custom elements
│   │   └── models.ts                # TypeScript domain models & schemas
│   ├── App.tsx                      # Root app layout, navigation & responsive state
│   └── main.tsx                     # React 19 root bootstrap & CSS entry
├── public/                          # Static assets & icons
├── package.json                     # Dependencies, scripts (lint, typecheck, deadcode, check)
├── tsconfig.json                    # Strict TypeScript compiler options
├── vite.config.ts                   # Vite build configuration
└── README.md                        # Project documentation
```

### Architectural Boundaries
1. **Components (`components/`)**: Declarative React UI. Keep business logic and IndexedDB access encapsulated inside `localDatabase.ts` or `services/`.
2. **Database (`db/`)**: The single local persistence interface. All reads/writes happen through `LocalDatabase`.
3. **Services (`services/`)**: Coordinate network calls (`fetch`), OAuth/OIDC state, encryption, and LWW sync operations.
4. **Types (`types/`)**: Shared interfaces and data contracts matching backend schemas.

---

## 6. Performance & Quality Standards

- **Console Cleanliness**: Zero `console.log`, `console.warn`, or `debugger` statements in production source files.
- **Tree-Shaking & Dead Code**:
  - Run `npm run deadcode` (`knip`) to verify zero unused dependencies, dead exports, or orphaned files.
  - Run `npm run lint` (`oxlint`) to ensure zero linter warnings.
  - Run `npm run typecheck` (`tsc --noEmit`) to verify zero TypeScript errors.
- **Build Integrity**: `npm run build` must compile cleanly without chunk warnings.

---

## 7. Pre-Submission Checklist for AI Agents

Before submitting or reporting any changes in `Frontend/`, the AI Agent MUST run and verify:

1. [ ] `npm run check` runs and exits with **code 0**.
2. [ ] `npm run lint` (`oxlint`) reports **0 warnings, 0 errors**.
3. [ ] `npm run typecheck` (`tsc --noEmit`) passes with **0 type errors**.
4. [ ] `npm run deadcode` (`knip`) finds **0 unused dependencies or exports**.
5. [ ] `npm run build` generates clean production assets in `dist/`.
6. [ ] Zero `console.log` statements remain in `src/`.
7. [ ] Responsive layout looks pristine across desktop, tablet, and mobile breakpoints.
