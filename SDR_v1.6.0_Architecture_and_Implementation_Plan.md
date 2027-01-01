# Super-Desktop-Remote v1.6.0 — Architecture & Implementation Plan

> **Historical Baseline Note (Reconciled on `release/v1.6.0`):** This plan captures the initial v1.6.0 architecture on `feat/v1.6.0-consumer` (`2b48e39`). Subsequent stabilization fixes (binary `path` contract, camelCase OAuth client UI, SQLite secret redaction, atomic `ConfigStore`, complete Quick Tunnel removal from `TunnelManager`, consistent `before-quit` teardown, bounded exponential backoff, fail-closed updater SHA-256, OAuth route body caps, and centralized `APP_VERSION`) are documented authoritatively in [SDR_v1.6.0_Stabilization_Report.md](SDR_v1.6.0_Stabilization_Report.md) and [README.md](README.md).

**Date:** 2027-01-01  
**Branch:** `feat/v1.6.0-consumer` (branched cleanly from `main` @ `9574b66d42894d37bf62caa5cd5d9488d39d9c6c`)  
**Version Boundary:** Builds on the existing v1.5.0 Layer 1 security foundation without altering v1.5 acceptance criteria or claiming independent v1.5 audit completion.

## 1. Existing Architecture (v1.5.0 Baseline)

- **Main Process (`src/main/`):** Electron 35 app (`main.js`), Streamable HTTP MCP server + OAuth 2.1/PKCE/DCR (`mcp-server.js`, `oauth-manager.js`), ConfigStore (`config-store.js`), SQLite WAL HistoryStore (`history-store.js`), 25 local tools with 20 permission toggles & folder sandbox (`tools.js`), TunnelManager & StateMachine (`tunnel-manager.js`, `tunnel-state-machine.js`), and EventBus (`event-bus.js`).
- **Security Controls Preserved:** `handleTrusted` IPC sender validation, `sanitizeConfigForRenderer` secret isolation, `isAllowedExternalUrl`, `P0-01` HTTP 403 Origin check, `P0-05` public tunnel auth guard, fail-closed OAuth scopes, RFC 7009 revocation ownership, immutable CSRF snapshots, atomic OAuth store writes, and Windows path hardening.
- **Renderer (`src/renderer/`):** Vanilla HTML/CSS/JS desktop dashboard (`index.html`, `app.js`, `styles.css`) communicating strictly via `contextBridge` (`preload.js`).

## 2. Proposed v1.6.0 Architecture (`Install -> Connect -> Verify -> Ready`)

Three new modular backend services are added with **zero new npm dependencies**:

1. **`src/main/verification-engine.js` — Intelligent Verification Engine & System Compatibility Checker**
   - Verifies actual runtime usability (Windows version/arch, Node/Electron runtime, network reachability, filesystem permissions, local MCP server health, tunnel endpoint reachability, OAuth discovery/DCR, and AI client readiness).
   - Enforces the 7 canonical verification states: `Not started`, `In progress`, `Verified`, `Failed`, `Requires user action`, `Not supported`, `Verification unavailable`.
   - Never converts an unverified state into `Verified` or `Connected & Authenticated`.
2. **`src/main/update-manager.js` — In-App GitHub Releases Update System**
   - Queries GitHub Releases API (`sourish987/Super-Desktop-Remote`) over HTTPS using Node built-in `https`.
   - Compares SemVer cleanly, downloads installer artifacts with real byte-level progress events, verifies SHA-256 integrity against release checksums when published, handles interrupted/failed downloads cleanly, preserves `%APPDATA%\super-desktop-remote\` config/credentials/tunnel settings, and never claims update success until the new version is running.
3. **`src/main/lifecycle-manager.js` — Background Service & Lifecycle Watchdog**
   - Enforces single-instance lock (`app.requestSingleInstanceLock()`), startup health verification, bounded automatic reconnection (`maxRetries = 3`, exponential backoff, stops with visible recovery state on repeated failure), and graceful shutdown.

## 3. Onboarding Flow (4 Guided Stages)

- **Stage 1 — Welcome:** Plain-language value proposition ("Connect your Windows PC safely to ChatGPT, Gemini, or Claude") with one primary CTA: **Get Started**.
- **Stage 2 — System Compatibility Check:** Live automated checks for Windows 10/11 x64, runtime health, internet reachability, folder permissions, existing config/credentials, and tunnel binaries — displaying `Ready`, `Action required`, or `Not supported`.
- **Stage 3 — Automatic Setup:** GUI-orchestrated installation of the selected persistent tunnel provider with real progress reporting, exit-code verification, post-install health verification, and clear UAC elevation notice when Windows requires admin privileges.
- **Stage 4 — Account & Provider Connection + Verification:** Two-option persistent tunnel selection (**Tailscale Funnel [Recommended]** or **Cloudflare Named Tunnel [Fallback]**), external-browser authentication, stable HTTPS endpoint capture, and full end-to-end Intelligent Verification Engine checks before unlocking the Dashboard.

## 4. Tunnel Provider Decision & Quick Tunnel Removal

### Complete Removal of Cloudflare Quick Tunnel from v1.6.0
- Removed from onboarding, Dashboard UI, tunnel selector, auto-startup, IPC `tunnel:start`, and user-facing documentation because ephemeral `*.trycloudflare.com` URLs break AI client connectors on every restart and contradict the stable-endpoint consumer vision.

### Two-Option Persistent Tunnel Evaluation
| Criterion | Tailscale Funnel (**Primary Recommended**) | Cloudflare Named Tunnel (**Fallback**) |
| :--- | :--- | :--- |
| Installation & Windows Service | Official Windows MSI / winget service; auto-starts on boot | Single `cloudflared.exe` binary; manual service registration |
| Authentication Flow | Simple browser sign-in (Google/Microsoft/GitHub/SSO) | Cloudflare account + owned domain DNS zone required |
| Stable Endpoint | Permanent `https://<device>.<tailnet>.ts.net/mcp` | Permanent `https://<subdomain>.<your-domain>/mcp` |
| Licensing & Control Plane Note | Open-source client (`BSD-3-Clause`), **hosted Tailscale control plane** (free personal tier) | Open-source `cloudflared` (`Apache-2.0`), **hosted Cloudflare edge/DNS control plane** (free tier + user-owned domain) |
| Consumer Complexity | **Low** (no domain purchase or DNS records needed) | **Medium-High** (requires custom domain + DNS routing) |

**Limitation Explicitly Documented:** Both providers rely on a free third-party hosted control plane to provide a public TLS endpoint without port-forwarding or a paid VPS. No hidden paid or metered proprietary APIs are introduced.

## 5. Desktop UI Structure (9 Consumer-Grade Sections)

Reuses existing dark-glass aesthetic and DOM components, reorganized into 9 clear sidebar sections:
1. **Dashboard** — Unified status overview, stable MCP endpoint card, quick health check, and active AI client readiness.
2. **Setup / Onboarding** — Re-runnable 4-stage guided wizard (`Welcome -> Compatibility -> Setup -> Connect & Verify`).
3. **Connections** — Dedicated **ChatGPT**, **Google Gemini**, and **Claude** connection guides with separate verification stages (Discovery, Registration, Auth Config, Local Session, External OAuth Handshake).
4. **Tunnel Management** — Persistent tunnel controls (**Tailscale Funnel** & **Cloudflare Named Tunnel** only), health, last verified timestamp, reconnect, and recovery guidance.
5. **MCP Server** — Local server lifecycle, OAuth 2.1 + PKCE + DCR controls, masked Bearer credential management, and 20 local permission toggles + Folder Sandbox.
6. **Activity / Tool History** — Live tool-call inspector, SQLite persistent history, crash recovery briefs, and exports.
7. **Learning Center** — Plain-language guides (Getting Started, Persistent Tunnels, ChatGPT, Gemini, Claude, Troubleshooting, Reconnection, Common Errors) with structured video-tutorial placeholders (clearly separating app docs from third-party provider docs).
8. **Settings** — Auto-start, validation timeouts, bounded auto-reconnect, and folder sandbox roots.
9. **About / Updates** — Current version (`1.6.0`), GitHub Releases update checker, verified download progress, and config-preserving upgrade flow.

## 6. Dependency & Migration Policy

- **New Dependencies:** **0** (all new v1.6.0 features use Node.js built-ins + existing Electron 35 runtime).
- **Migration:** Existing `v1.4.x` / `v1.5.0` configs with `preferredProvider === 'cloudflare_quick'` or `onboardingMode === 'cloudflare_quick'` are safely migrated to `preferredProvider: null` with a non-destructive UI notice prompting selection of Tailscale Funnel or Cloudflare Named Tunnel. Existing tokens, OAuth store, permissions, and SQLite history are preserved untouched.

## 7. Risks & Unresolved Decisions

1. **Legacy Test Compatibility (`test/verify-v1.4.0.js`):** Existing v1.4 regression tests explicitly assert the 3-mode onboarding (including Quick Tunnel). In v1.6.0, Quick Tunnel is removed from the product per specification; v1.4 test expectations for Quick Tunnel will be documented transparently rather than silently weakened.
2. **Live External Verification:** Real Tailscale/Cloudflare account logins, live GitHub Release downloads, and third-party ChatGPT/Gemini/Claude cloud OAuth handshakes require human verification on a live internet-connected Windows machine.
3. **Git Separation:** Pre-existing uncommitted v1.5.0 Layer 1 work sits in the working tree on `feat/v1.6.0-consumer` (leaving `main` untouched at `9574b66`). Commit will include the cumulative v1.5.0+v1.6.0 working state on `feat/v1.6.0-consumer` with explicit documentation and zero push/release.
