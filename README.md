# Pawsitive Web Dashboard 🌐

[![React](https://img.shields.io/badge/React-19.0+-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7+-3178C6?logo=typescript&logoColor=white)](https://typescriptlang.org)
[![Vite](https://img.shields.io/badge/Vite-6.1+-646CFF?logo=vite&logoColor=white)](https://vitejs.dev)
[![Material Design 3](https://img.shields.io/badge/Design-Material%20Design%203%20(@material/web)-4285F4?logo=google&logoColor=white)](https://github.com/material-components/material-web)
[![Architecture](https://img.shields.io/badge/Architecture-Local--First%20%2B%20IndexedDB-003B57)](https://github.com/enzomtpYT/pawsitive)
[![Tooling](https://img.shields.io/badge/Tooling-oxlint%20%2B%20knip%20%2B%20tsc-2E7D32)](https://github.com/oxc-project/oxc)
[![License](https://img.shields.io/badge/License-Proprietary-red)]()

> High-performance, local-first Material Design 3 web client for **Pawsitive**, featuring complete feature parity with the Android mobile app, locked VoidAuth OIDC authentication, Last-Write-Wins (LWW) delta synchronization with the FastAPI backend, Zero-Knowledge End-to-End Encryption (E2EE), and real-time wearable heart-rate monitoring.

> [!WARNING]
> **AI-Generated ("Vibecoded") Software:** This project has been heavily vibecoded with AI assistance. It has **not** undergone a formal security audit and may contain bugs, architectural flaws, or security vulnerabilities. Use at your own risk and review the code before relying on it in production or with sensitive data.

---

## Table of Contents

- [1. Architecture & Design Principles](#1-architecture--design-principles)
- [2. Feature Showcase](#2-feature-showcase)
- [3. Project Structure & Clean Layers](#3-project-structure--clean-layers)
- [4. Local-First Persistence & Sync Protocol](#4-local-first-persistence--sync-protocol)
- [5. Getting Started & Development](#5-getting-started--development)
- [6. Quality Verification Suite](#6-quality-verification-suite)
- [7. Production Build & Docker](#7-production-build--docker)
- [8. Security & Privacy Guarantees](#8-security--privacy-guarantees)

---

## 1. Architecture & Design Principles

```mermaid
graph TD
    subgraph Browser ["Pawsitive Web Client (./Frontend)"]
        Gate["AuthGate (VoidAuth OIDC / PAT Token)"]
        UnlockModal["Vault Unlock Modal (E2EE Key Recovery)"]
        UI["M3 UI Layer (@material/web, Navigation, Sheets, Grids)"]
        LocalDB[("Local IndexedDB (pawsitive_web_db)")]
        Sync["Sync Engine (LWW Push/Pull Delta Sync)"]
        Crypto["WebCrypto Engine (AES-256-GCM + PBKDF2)"]
        HR["Wearable Heart Rate Hub"]
    end

    subgraph Backend ["Self-Hosted Cloud Services (./Backend)"]
        FastAPI["FastAPI REST API"]
        Postgres[("PostgreSQL Cloud Database")]
        OIDC["VoidAuth Identity Provider"]
    end

    Gate -->|"Authenticate PKCE"| OIDC
    Gate -->|"Unlock UI"| UI
    Gate -->|"Check E2EE Status"| UnlockModal
    UnlockModal -->|"Derive & Cache DEK"| Crypto
    UI <-->|"Local Read / Write"| LocalDB
    LocalDB -->|"Dirty Bit Check"| Sync
    Sync <-->|"Encrypt / Decrypt Payload"| Crypto
    Sync <-->|"Delta Sync"| FastAPI
    HR -.->|"WebSocket / Scoped Stream"| FastAPI
    FastAPI --> Postgres
```

1. **Local-First Single Source of Truth**: All actions (logging daily scores, creating categories, updating notes) write directly to browser IndexedDB (`pawsitive_web_db`). The application works seamlessly offline.
2. **Deterministic Last-Write-Wins (LWW)**: Local mutations are marked with `is_synced: false` and synced incrementally with the backend using millisecond UTC timestamps.
3. **Zero-Knowledge End-to-End Encryption**: Optional AES-256-GCM encryption protects day entry notes and habit payloads. Data is encrypted in the browser before transmission and decrypted upon retrieval.
4. **Official Material Design 3**: Built using Google's official `@material/web` component suite with dynamic theme tokens, smooth ripple effects, and full accessibility support.
5. **Adaptive Form Factors**: Responsive design specifically optimized for desktop monitors (including 4K), tablets, and mobile smartphones.

---

## 2. Feature Showcase

### 🎨 Dual Calendar Views & Heatmaps
- **Month Calendar Grid**: Detailed monthly overview with mood colors, scores, notes preview, and tag chips.
- **Year in Pixels Matrix**: 365-day dot-matrix visualizing mood patterns across the entire year at a glance, automatically scaling across high-DPI displays.

### 📝 Intra-Day Mood Check-Ins & Journaling
- **Multi-Score Tracking**: Log multiple mood ratings throughout the day (`1` to `5`).
- **Daily Emotion Curve**: Visualizes the smooth cubic-bezier trajectory of feelings across the day.
- **Dynamic Category & Tag System**: Add and manage custom categories with support for:
  - **Tag Chips**: Granular activities and feelings (e.g. *Coding, Exercise, Grateful*).
  - **Quantitative Counters**: Track habits with custom units (e.g. *glasses of water, chapters*).
  - **Duration Trackers**: Record time-based activities (e.g. *minutes of meditation, focus sessions*).
- **Diary Timeline Feed**: Reverse-chronological timeline of past memories, scores, and journal entries.

### 📊 Advanced Analytics & Visual Statistics
- **Consistency & Streaks**: Real-time current streak, record streak, and yearly completion percentages.
- **Weekday Breakdown**: Vertical bar chart highlighting average ratings Monday through Sunday.
- **Mood Impact Correlation**: Identifies which activities and emotions correlate with your best and lowest mood ratings.

### 🌈 10 Built-In Palettes & Custom Palette Creator
- **Curated Presets**: *Classic*, *Pastel*, *Neon*, *Earth*, *Sunset Vibes*, *Forest Mist*, *Lavender Dream*, *Ocean Breeze*, *Warm Autumn*, *Slate Minimal*.
- **Interactive Palette Builder**: Craft custom 5-color palettes with real-time gradient previews, saved directly to persistent storage.
- **Theme Modes**: Fluid Light Mode, Dark Mode, and true-black **AMOLED Mode**.

### 🔐 Zero-Knowledge End-to-End Encryption
- **Client-Side AES-256-GCM**: Encryption keys never leave the browser in plaintext.
- **Passphrase-Protected DEK**: The Data Encryption Key is protected with PBKDF2 key derivation and stored as an encrypted slot on the backend.
- **Automatic Unlock Modal**: When logging into an E2EE-enabled account from a new browser, the `VaultUnlockModal` prompts for the vault passphrase to unlock encrypted historical entries.

### 💓 Wearable Heart Rate & Telemetry Hub
- Pre-configured monitoring hub ready to stream live heart rate data over WebSockets or HTTP using standard telemetry endpoints (`heart_rate:read`, `heart_rate:write`).

### 🔒 Locked VoidAuth OIDC Gate & Personal Access Tokens
- Locks access to authenticated users via self-hosted **VoidAuth** (`https://auth.example.com`) using secure PKCE (`S256`), or Scoped Personal Access Tokens (`paw_pat_...`).
- **5 Intent-Based Token Scopes**:
  - `telemetry:write`: Ingest live wearable heart rate & sensor data. Zero diary access.
  - `telemetry:read`: Read real-time and historical heart rate data.
  - `diary:read`: Read-only access to entries, mood tags, photos, and E2EE key slots.
  - `diary:sync`: Full two-way sync for entries, photos, taxonomy, settings, and E2EE key slots.
  - `backup:export`: Export complete encrypted account backup archives.
  - `*`: Full administrative account access (including creating/revoking tokens).

### 🏷️ Versioning & Compatibility Handshake
- The Settings view features a persistent **Version Footer**:
  - Displays local client version (`v1.2.0`) alongside backend version and live compatibility status.
  - **Maintenance Invariant**: Always update the displayed version in `SettingsView.tsx` and `syncService.ts` whenever bumping client version in `package.json`.
  - Live status indicator: **Compatible** (server matches/supports client protocol), **Update Required** (server requires a newer client), or **Offline / Standalone**.

---

## 3. Project Structure & Clean Layers

```
Frontend/
├── src/
│   ├── components/                  # Material Design 3 interactive views
│   │   ├── AuthGate.tsx             # Locked login/register gate with OIDC PKCE
│   │   ├── CalendarView.tsx         # Month calendar & 365-day Year in Pixels grid
│   │   ├── DayDetailPanel.tsx       # Day editor: mood scores, tags, counters, notes
│   │   ├── DiaryView.tsx            # Chronological diary timeline
│   │   ├── HeartRateView.tsx        # Wearable real-time heart rate monitor
│   │   ├── MoodIcon.tsx             # Vector mood SVG renderer
│   │   ├── SettingsView.tsx         # Appearance, palette creator, sync, backup, E2EE
│   │   ├── StatsView.tsx            # Analytics, streaks, weekday breakdown
│   │   └── VaultUnlockModal.tsx     # E2EE passphrase unlock & key recovery dialog
│   ├── db/
│   │   └── localDatabase.ts         # IndexedDB wrapper (idb) for local persistence
│   ├── services/
│   │   ├── authService.ts           # VoidAuth OIDC, PAT authentication & token cache
│   │   ├── cryptoService.ts         # WebCrypto AES-256-GCM & PBKDF2 encryption engine
│   │   └── syncService.ts           # LWW delta push/pull sync engine with E2EE
│   ├── styles/
│   │   └── m3-theme.css             # Material 3 CSS tokens, AMOLED & responsive styles
│   ├── theme/
│   │   └── palettes.ts              # 10 preset mood palettes & color conversions
│   ├── types/
│   │   ├── material-web.d.ts        # JSX declarations for @material/web custom elements
│   │   └── models.ts                # TypeScript data interfaces matching Backend
│   ├── App.tsx                      # Root layout, adaptive drawer/rail/bar, state
│   └── main.tsx                     # React 19 entry point
├── public/                          # Static assets, logos & favicon
├── package.json                     # Dependencies & quality scripts
├── tsconfig.json                    # Strict TypeScript configuration
├── vite.config.ts                   # Vite bundler configuration
└── README.md                        # Documentation
```

---

## 4. Local-First Persistence & Sync Protocol

Local storage is managed by browser IndexedDB via the lightweight [`idb`](https://github.com/jakearchibald/idb) wrapper:

### Database: `pawsitive_web_db`
- `entries`: Day entries keyed by `date` (`YYYY-MM-DD`) with UUIDs, mood scores, tags, habits, and sync dirty bits.
- `categories`: Dynamic taxonomy categories (tags, counters, durations).
- `custom_tags`: User-created tags associated with parent categories.
- `custom_palettes`: User-crafted 5-score color palettes.
- `reminders`: Configured daily reminder times and messages.
- `settings`: Local appearance, sync, and E2EE preferences.

### Synchronization Protocol
- **Incremental Push**: Scans IndexedDB for records with `is_synced === false`, optionally encrypts notes with AES-256-GCM, and pushes them via `POST /api/v1/sync/push`.
- **Delta Pull**: Requests changes since the last sync checkpoint via `GET /api/v1/sync/pull?since={timestamp}` and updates local records if incoming `updated_at >= local.updated_at`.
- **Key Recovery**: Automatically verifies E2EE slots via `GET /api/v1/e2ee/slots` on startup and triggers `VaultUnlockModal` if a passphrase unwrap is needed.

---

## 5. Getting Started & Development

### Prerequisites
- [Node.js](https://nodejs.org) (`v20+` or higher recommended)
- `npm`

### Installation & Run

```bash
# 1. Install dependencies
npm install

# 2. Start Vite development server with hot-module reload
npm run dev
```

The application runs locally at `http://localhost:5173`.

---

## 6. Quality Verification Suite

The frontend includes an automated verification suite matching the backend's quality checks:

```bash
# Run all checks at once (linter, types, deadcode, production build)
npm run check

# Or run individual checks:
npm run lint       # Superfast linter (oxlint)
npm run typecheck  # TypeScript strict compiler check (tsc --noEmit)
npm run deadcode   # Unused dependencies, exports, and files check (knip)
npm run build      # Production build test
```

---

## 7. Production Build & Docker

### Standalone Build
```bash
npm run build
# Compiled static assets are output to dist/
```

### Docker Deployment
The included multi-stage `Dockerfile` builds the application and serves it via lightweight Nginx:

```bash
docker build -t pawsitive-frontend .
docker run -p 80:80 pawsitive-frontend
```

---

## 8. Security & Privacy Guarantees

1. **Zero External Surveillance**: No analytics, tracking pixels, or third-party advertising SDKs.
2. **PKCE OIDC Standard**: VoidAuth login uses Authorization Code flow with Proof Key for Code Exchange (`S256`), preventing token interception.
3. **End-to-End Encryption**: Optional zero-knowledge AES-256-GCM encryption keeps sensitive journal entries unreadable by host administrators or cloud providers.
4. **Client-Side Data Ownership**: Full JSON backup export and import compatibility ensures you can download and preserve your complete diary and habit history anytime.

---

*Part of the [Pawsitive](https://github.com/enzomtpYT/pawsitive) open health ecosystem.*
