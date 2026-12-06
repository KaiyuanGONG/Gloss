# Gloss — Agent Engineering & Update Sync Guide

Before starting any task, also read `.projectmem/AI_INSTRUCTIONS.md`, `.projectmem/summary.md`, `.projectmem/PROJECT_MAP.md`, and `.projectmem/plan.md`. Run `pjm precheck <file>` (or the `projectmem` MCP equivalent) before editing existing files, and log issues, attempts, fixes, decisions, and gotchas per `.projectmem/AI_INSTRUCTIONS.md`.

---

## Mandatory Update & Sync Checklist (每次更新必查清单)

Gloss ships **one shared codebase across four surfaces**: Local Server (`server/`), Windows Desktop App (`electron/` + `server/`), Online Web App / PWA (`src/web-runtime/` with `VITE_WEB_ONLY=1`), and Public Portal (`site/` + `server/invite-*`). Whenever you change settings, APIs, prompts, storage, or UI, walk through every item below before finishing:

### 1. Dual-Runtime Parity (`server/` ↔ `src/web-runtime/`) — HIGHEST RISK
Every backend capability in `server/` has a browser-only counterpart in `src/web-runtime/` for `https://app.meetgloss.com`:
- **Settings & defaults**: Updating `server/config.mjs` (`defaults`, validation, `publicConfig`) REQUIRES matching updates in `src/web-runtime/provider-settings.ts`, `src/web-runtime/providers.ts`, and TypeScript types in `src/lib/ai.ts`.
- **AI routes & prompt wiring**: Updating `/api/translate`, `/api/annotate`, `/api/ask`, `/api/brief`, `/api/checkpoint`, `/api/minutes`, or `/api/screen` in `server/app.mjs` / `server/archived-minutes.mjs` REQUIRES matching updates in `src/web-runtime/ai-routes.ts`, `src/web-runtime/ai-minutes.ts`, and `src/web-runtime/ai-screens.ts`.
- **Meeting archive, search & assets**: Updating `server/history.mjs` or `server/screens.mjs` REQUIRES matching updates in `src/web-runtime/meetings.ts`, `src/web-runtime/assets.ts`, `src/web-runtime/storage.ts`, and `src/lib/meeting-markdown.mjs`.
- **Shared logic**: Put pure logic, prompt builders (`server/prompts.mjs`), and mode rules (`src/lib/scenes.mjs`) in shared `.mjs` modules imported by both runtimes instead of duplicating logic.

### 2. Backward Compatibility & Safe Persistence
- **Settings (`data/settings.json` & IndexedDB `settings`)**: New fields MUST have safe defaults when missing; never break existing v1/v2 configs (`server/migrate.mjs`, `server/config.mjs`).
- **Saved meetings (`meeting.json` in `GLOSS_LIBRARY_DIR` & IndexedDB `meetings`)**: `complete()` in `server/history.mjs` and `compact()` / `mergeMeeting()` in `src/web-runtime/meetings.ts` MUST tolerate older saved meetings missing new fields (see `LEGACY_SCENES` in `src/lib/scenes.mjs`).
- **Live session recovery**: If adding session state in `src/lib/store.ts`, check `src/lib/session-merge.mjs` so live autosave/restore and end-of-meeting archiving do not drop or corrupt fields.

### 3. Data Routes, Privacy Mode & Consent Guardrails
- **Where data goes**: Any feature that records, stores, or transmits new data (audio, images, text, metadata) MUST be reflected accurately in `src/lib/data-routes.mjs` and `src/components/app/data-routes-view.tsx` (**Settings → Where data goes**).
- **Privacy mode (`privacy: true`)**: No cloud requests, web searches, or non-local endpoints may fire when privacy mode is on (`tests/privacy*.test.mjs`).
- **Explicit user control for heavy/sensitive media**: Raw screenshots and raw audio must never accumulate silently in permanent storage without clear opt-in, size visibility, and cleanup on delete.

### 4. Bilingual UI & Brand Copy Compliance
- **Every UI string is bilingual**: Use `t("中文", "English")` (`src/lib/i18n.ts`) or `[zh, en]` tuples in `src/lib/scenes.mjs`. Never leave single-language strings in components or server errors shown to users.
- **Brand terminology (`docs/brand/copy.md`)**:
  - Use `本机` (not `本地`) when referring to on-device execution/storage.
  - Use exact edition names: `在线网页版（PWA）` / `Web App (PWA)`, `Windows 桌面版` / `Windows Desktop App`, `开源本机版` / `Open-Source Local Build`, `macOS 桌面版（规划中）` / `macOS Desktop App (Planned)`.
  - Use `悬浮窗` (`Floating window`), `说话人` (`Speaker`), `状态栏` (`Status bar`), `API Key`, `邀请链接`.
  - Never use forbidden words enforced by `tests/brand-copy.test.mjs` (see `docs/brand/copy.md` for the exact list).

### 5. Desktop Shell & Cross-Platform Fallbacks (`electron/` & scripts)
- If touching capture, shortcuts, window behavior, or local binary workers, check `electron/main.mjs`, `electron/preload.cjs`, and `package.json` `build.files` / `build.asarUnpack`.
- Keep macOS and Linux local-server paths (`scripts/start.sh`, `scripts/stop.sh`, non-Windows OCR fallback) working without Windows-only assumptions.

### 6. Docs, Website, Invite Portal & Screenshots Sync
When user-facing features, workflows, or setup steps change, check which external surfaces need updating:
- `README.md` & `README.zh-CN.md` (preserve heading anchors like `#quick-start` and `#快速开始`).
- `docs/guide.md` & `docs/guide.zh-CN.md` (keep English and Chinese guides in sync).
- `site/` (`meetgloss.com` landing page — strict CSP `style-src 'self'` in `site/_headers`: **never** add inline `style="..."` attributes).
- `server/invite-web/` & `server/invite-landing.mjs` (`try.meetgloss.com` — bump Service Worker cache version if static assets change).
- Visual UI changes on main screens: regenerate screenshots with `npm run screenshots` on Windows before release.

### 7. Verification Gate Before Declaring Done
Always run:
1. `npm run typecheck` — TypeScript + server symbol checks (`scripts/check-server.mjs`).
2. `npm test` — Node unit tests (including `tests/brand-copy.test.mjs`, privacy tests, and web-runtime parity tests).
3. `npm run build:web` — Verifies the `VITE_WEB_ONLY=1` standalone PWA build succeeds cleanly.
4. `npm run test:e2e` — Required whenever changing UI flows, setup, capture, replay, or archiving.
