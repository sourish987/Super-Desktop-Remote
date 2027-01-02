# Changelog

All notable changes to **Super-Desktop-Remote** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **Historical Versioning Note:** `v1.4.1` is the latest **published** GitHub Release. Internal `v1.5.0` security remediation was not published as a separate public release and ships cumulatively inside the `v1.6.0` release candidate below.

## [Unreleased] — v1.6.0 Release Candidate

*Publication target: `main`. Version `1.6.0` remains unreleased until all required release gates pass and the exact verified commit is tagged.*

### Added
- **Four-Stage Consumer Onboarding (`Install → Connect → Verify → Ready`):**
  - Stage 1 Welcome (`Get Started`, ~7–8 minute setup expectation), Stage 2 System Compatibility Check (live Windows 10/11 x64, runtime, writable storage, DNS, credentials, and binary usability probes yielding `Ready` / `Action required` / `Not supported`, with Windows UAC notice), Stage 3 Two-Option Persistent Tunnel Selection (no preselection), and Stage 4 Guided Setup & Live Verification.
- **Intelligent Verification Engine (`src/main/verification-engine.js`):**
  - Separates Prerequisites, Local MCP Server, Persistent Tunnel, OAuth 2.1 Security, and AI Client Handshake across explicit verification states (`Not started`, `In progress`, `Verified`, `Failed`, `Requires user action`, `Not supported`, `Verification unavailable`).
- **9-Section Consumer Desktop UI & Learning Center:**
  - Reorganized navigation into Dashboard, Setup / Onboarding, Connections, Tunnel Management, MCP Server, Activity / Tool History, Learning Center, Settings, and About / Updates.
- **Background Lifecycle & Bounded Auto-Reconnect (`src/main/lifecycle-manager.js`):**
  - Single-instance lock (`app.requestSingleInstanceLock()`), bounded exponential backoff (`baseBackoffMs` → `maxBackoffMs`, `maxRetries: 3`), visible recovery status (`nextRetryAt`, `lastBackoffMs`, `exhausted`), and cancellable graceful shutdown.
- **In-App GitHub Releases Update Manager (`src/main/update-manager.js`):**
  - Checks `sourish987/Super-Desktop-Remote` releases over HTTPS, compares SemVer, downloads from allowlisted GitHub HTTPS hosts with live progress, enforces **fail-closed SHA-256 verification** (asset `digest` preferred, release-notes fallback, blocks unverified downloads), cleans up `.part` files, and preserves user config/credentials.
- **Embedded OAuth 2.1 + PKCE (`S256`) + DCR Server (`src/main/oauth-manager.js` — cumulative internal v1.5 work):**
  - RFC 9728 Protected Resource Metadata, RFC 8414 Authorization Server Metadata, RFC 7591 Dynamic Client Registration, PKCE `S256` consent flow gated by Local Owner Approval Code, RFC 8707 resource indicator binding, refresh token rotation with `familyId` reuse detection, RFC 7009 client-authenticated revocation, and auth-mode selector (`hybrid`, `oauth_only`, `static_bearer`).
- **Cloud LLM Setup Wizards (cumulative internal v1.5 work):**
  - Dedicated guided setup modals for **ChatGPT**, **Google Gemini** (including eligibility and Developer Mode notice), and **Claude** (OAuth 2.1 or API Key Bearer).
- **Bounded Validation Timeout & Retry (`VALIDATION_TIMEOUT` — cumulative internal v1.5 work):**
  - Non-destructive retry of MCP validation without reinstalling or re-authenticating the tunnel.
- **Release Governance & Automated Test Suites:**
  - Added `test/verify-v1.6.0.js` (`V16-01`..`V16-19`), `test/verify-layer1-security.js` (15 checks), `test/verify-v1.5.0.js` (8 checks), `npm run test:all` (95 total tests across 7 suites), `docs/engineering/GIT_RELEASE_POLICY.md`, `SDR_v1.6.0_Release_Checklist.md`, `SDR_v1.6.0_Stabilization_Report.md`, and `SDR_v1.6.0_Stabilization_Test_Report.md`.

### Changed
- **Two-Option Persistent Tunnel Architecture:** Exclusively supports **Tailscale Funnel (Primary Recommended)** and **Cloudflare Named Tunnel (Fallback)**. Existing `cloudflare_quick` configs migrate non-destructively to `null` with `migratedFromQuickTunnel: true` while preserving tokens, OAuth owner codes, Allowed Roots, permissions, and SQLite history.
- **Human-Readable Tunnel States & Terminology:** Replaced raw uppercase enums and outdated `"Dual Tunnel"` headings with clean labels driven by a single authoritative snapshot.
- **Centralized Application Version:** Loaded `APP_VERSION` directly from `package.json` across `main.js`, `mcp-server.js`, `tunnel-manager.js`, and `update-manager.js`, eliminating stale `'1.5.0'` identifiers.
- **Compatibility Test Alignment:** Updated `test/verify-v1.5.0.js` to assert dynamic SemVer/package parity and `test/verify-v1.4.0.js` to verify Quick Tunnel absence, rejection, migration preservation, and 2-mode persistent support.

### Fixed
- **P0-01 — Tunnel Binary Path Contract (`src/main/verification-engine.js`):** Fixed `binaryPath` vs `path` mismatch against `TunnelManager` so installed `cloudflared`/`tailscale` binaries probe accurately and fail closed on missing/broken paths (`V16-11`).
- **P0-02 — OAuth Client UI & Revoke Mapping (`src/renderer/app.js`, `src/main/oauth-manager.js`):** Fixed `snake_case` vs `camelCase` mismatch (`clientName`, `clientId`, `redirectUris`) and rejected undefined/invalid client IDs on revoke (`V16-12`).
- **P0-03 — SQLite Secret Redaction (`src/main/history-store.js`):** Extended redaction to cover `sdro_at_`, `sdro_rt_`, `sdro_code_`, `sdr_csec_`, `sdr_owner_`, `owner_code`, `oauthOwnerCode`, and `Bearer` credentials before persistence (`V16-13`).
- **P0-04 — Atomic Configuration Persistence (`src/main/config-store.js`):** Replaced direct `fs.writeFileSync` with `atomicWriteJson()` (`.tmp` + `fsyncSync` + `renameSync` + rollback/cleanup) and preserved corrupt `config.json` verbatim alongside `.corrupt.<ts>` backups (`V16-14`).
- **P0-05 — Complete Quick Tunnel Backend Removal (`src/main/tunnel-manager.js`):** Removed stale `cloudflare_quick` entry from `buildAuthoritativePrereqs()` and `getStatus().modes`, blocked `startCloudflareQuick()`, and deleted 155 lines of unreachable launch code (`V16-15`).
- **P1-01 — Consistent Shutdown Teardown (`src/main/main.js`, `src/main/tunnel-manager.js`):** `before-quit` now calls `tunnelManager.stop()` before `mcpServer.stop()`, stopping managed Tailscale Funnels as well as Cloudflare tunnels (`V16-16`).
- **P1-02 — Lifecycle Exponential Backoff (`src/main/lifecycle-manager.js`):** Wired `baseBackoffMs` into bounded exponential retry delays with reset on recovery and timer cancellation on `stop()` (`V16-17`).
- **P1-03 — Fail-Closed Updater Checksum (`src/main/update-manager.js`, `src/main/main.js`):** Blocked downloads and installer launches lacking valid matching 64-hex SHA-256 verification (`V16-18`).
- **P1-04 — OAuth Route-Specific Body Caps (`src/main/mcp-server.js`):** Enforced **16 KB** on `/oauth/authorize` and `/oauth/token` and **8 KB** on `/oauth/revoke` (`HTTP 413 payload_too_large`), keeping 64 KB on `/oauth/register` (`V16-19`).
- **D1 — Duplicate `before-quit` Handling (`src/main/main.js`):** Called `event.preventDefault()` on every intercepted quit event until `shutdownCompleted === true`, preventing premature termination during async cleanup while exiting exactly once (`test/verify-d1-d3-shutdown.js`).
- **D2 — Independent Shutdown Cleanup (`src/main/main.js`):** Isolated `lifecycleManager.stop()`, `tunnelManager.stop()`, `mcpServer.stop()`, `historyStore.finishCurrentRun()`, and `historyStore.close()` with bounded per-stage timeouts under the 10,000 ms total shutdown budget and redacted error logging; marks run `INTERRUPTED` (never `'Closed cleanly'`) if any step fails (`test/verify-d1-d3-shutdown.js`).
- **D3 — MCP Keep-Alive Connection Draining (`src/main/mcp-server.js`):** `stop({ timeoutMs = 3000 })` closes idle keep-alive sockets immediately (`closeIdleConnections()`), drains active requests up to `timeoutMs`, force-closes remaining sockets (`closeAllConnections()`), and guarantees single Promise settlement with a 250 ms fallback timer (`test/verify-d1-d3-shutdown.js`).

- **E-01 - Electron Runtime Upgrade:** Upgraded Electron from `35.7.5` to `45.8.3` and migrated main-process clipboard calls to async APIs; packaged runtime verified on Electron `45.8.3` / Node `24.24.0`.
- **TUN-01 - Tailscale Funnel Stop Verification:** Serialized lifecycle operations, checked CLI exit status, independently verified Funnel status, and failed closed when stop state was inconclusive.
- **TUN-02 - Cloudflare Child Process Exit Verification:** Tracked the exact managed child process, confirmed graceful/forced exit, and retained active state when termination could not be confirmed.
- **TUN-03 - Bounded Shutdown:** Added bounded cancellation/timeout handling and guarded against late cleanup completion mutating final shutdown state.
### Security
*(Cumulative internal v1.5 Layer 1 remediation shipped inside v1.6.0-RC)*
- Origin validation returning HTTP `403` pre-routing (DNS rebinding guard).
- Renderer secret isolation (`sanitizeConfigForRenderer`, masked-by-default secrets, 30 s auto-remask, `<YOUR_BEARER_TOKEN>` placeholder snippets, non-silent legacy rotation notice).
- Trusted IPC sender/frame validation (`handleTrusted`) across all 59 IPC channels.
- Strict HTTPS external URL allowlist (`ui:openExternal`).
- Fail-closed public tunnel authentication (`isPublicExposureRequest` + IPC guards).
- Fail-closed OAuth scope validation, client-ownership revocation checks, hardened redirect URI validation, loopback-only forwarded header trust, DCR limits (64 KB / 10 URIs / 100 clients / 20 per min), case-preserving RFC 8707 resource URIs, immutable CSRF consent snapshots, atomic `oauth-store.json` writes with refresh family reuse detection, and `tools.js` path hardening (null bytes, UNC, device paths, NTFS ADS).

### Removed
- **Cloudflare Quick Tunnel (`*.trycloudflare.com`):** Removed from onboarding, Dashboard/Tunnel Management UI, `tunnel:start`, `setup:complete`, prerequisite snapshots, and user-facing documentation.

### Known Limitations (v1.6.0-RC)
- The in-scope five-finding remediation audit is complete (see `SDR_v1.6.0_Independent_Audit_Remediation_Report.md`). A separate independent full-codebase security audit / certification remains **NOT TESTED**.
- Live Windows NSIS wizard/install/uninstall/UAC/GUI walkthrough, live Tailscale Funnel, live Cloudflare Named Tunnel, live GitHub Release update (`> 1.6.0`), and live ChatGPT/Gemini/Claude OAuth 2.1 handshakes remain **NOT TESTED** or **BLOCKED**; see the independent remediation report for exact classifications.
- Installer builds remain unsigned (`signExecutable: false`). The current remediated installer is `125,157,849` bytes with SHA-256 `8C44F7DB290C46AA8E1616548B43EFD2F7C2F095956D1E2FDB9150A1C4574885`.
- `config.json` stores `authToken` and `oauthOwnerCode` in plaintext (atomic writes protect integrity, not encryption at rest).
- **D4 - Private Vulnerability Reporting:** GitHub Private Vulnerability Reporting is **enabled** (`enabled: true`), and `SECURITY.md` directs researchers to the private advisory workflow.
- **D5 (DEFERRED TO v1.7.0):** Unified `Connect Account` tunnel onboarding UX and automatic browser callback/return (current v1.6.0-RC uses separate Tailscale 3-step and Cloudflare 4-step flows with `powershell.exe -NoExit` CLI auth).
- **D6 (DEFERRED TO v1.7.0):** Per-platform OAuth handshake attribution (`aiClientHandshake` currently checks `activeAccessTokens > 0`).

---

## [1.4.1] - 2026-12-30 *(Latest Published Release)*
- Removed internal `Option A/B/C` onboarding labels and polished Setup Wizard card copy (`BUG-UI-001`).
- Embedded custom application icon (`assets/icon.ico`) into NSIS installer and packaged executable.

## [1.4.0] - 2026-12-30
- Mandatory Three-Mode Tunnel Onboarding (Tailscale Funnel, Cloudflare Named Tunnel, Cloudflare Quick Tunnel) with strict backend state machine, PowerShell `-EncodedCommand` fix, and end-to-end MCP validation gating `READY`.

## [1.3.0] - 2026-12-29
- Audit hardening: `crypto.timingSafeEqual` fail-closed auth, canonical symlink/junction sandbox checks, SQLite WAL history + 6 read-only recovery tools, `shell_run` and `proc_start` disabled by default.

## [1.2.0] - 2026-12-28
- Dual-tunnel connectivity (Tailscale Funnel + Cloudflare), persistent SQLite session history & AI recovery engine, hardened Bearer auth.

## [1.0.0] - 2026-12-27
- Initial Windows desktop release of Super-Desktop-Remote.
