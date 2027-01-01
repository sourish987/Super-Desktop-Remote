# Super-Desktop-Remote v1.6.0 — Stabilization Report

**Repository:** `sourish987/Super-Desktop-Remote`  
**Branch:** `release/v1.6.0` (renamed from `super_desktop_remote_handover`)  
**Frozen Baseline Commit:** `2b48e393f5d4fc155b3da5cb8fddf89e2bfc0c15` (`feat/v1.6.0-consumer`, untouched)  
**Public `main` Baseline:** `9574b66d42894d37bf62caa5cd5d9488d39d9c6c` (`v1.4.1`, untouched)  
**Application Version:** `1.6.0` (0 new runtime/dev npm dependencies)  
**Date:** `2027-01-01`

> **Scope Boundary:** This report covers local stabilization, Git/worktree normalization, regression test alignment, and release governance preparation. It does **not** certify independent security audit completion, live external provider verification, or public release readiness.

---

## 1. Git & Branch Normalization

- Renamed temporary handover branch `super_desktop_remote_handover` → `release/v1.6.0` in place at `2b48e39` (existing worktree preserved).
- Preserved `feat/v1.6.0-consumer` (`2b48e39`) and `main` (`9574b66`) untouched.
- No retroactive `v1.5.0` tag/release created; `2b48e39` remains intact and unrewritten as the cumulative v1.5 Layer 1 + v1.6.0 implementation baseline.
- No Git push, PR creation, tag, GitHub Release, or repository-setting write performed.

---

## 2. P0 Stabilization Findings & Fixes

### P0-01 — Tunnel Binary Path Contract (`a919c40`)
- **Original issue:** Step 2 System Compatibility Check failed to locate installed `cloudflared` and fell back to bare `'tailscale'` on `PATH`.
- **Root cause:** `VerificationEngine.runCompatibilityCheck()` read `tsInfo.binaryPath` / `cfnInfo.binaryPath`, whereas `TunnelManager.getTailscaleInfo()` and `getCloudflareNamedInfo()` return `path`.
- **Files changed:** `src/main/verification-engine.js`, `test/verify-v1.6.0.js`.
- **Fix implementation:** Read `tsInfo.path` and `cfnInfo.path` strictly when `installed === true`; report explicit failure detail (`COMPAT_RESULT.ACTION_REQUIRED`, `VERIFICATION_STATUS.FAILED`) when `installed` is true with missing/broken binary path.
- **Regression test:** `V16-11` (checks real `TunnelManager` return shape has `path`, verifies execution using `process.execPath`, verifies fail-closed status on missing/invalid paths).
- **Exact verification result:** `PASS` (`verify-v1.6.0.js`: 11/11 at commit time; 19/19 in final suite).
- **Remaining limitation:** Live `tailscale.exe` and `cloudflared.exe` binaries on a clean Windows machine still require human verification.

### P0-02 — OAuth Client UI Contract (`8e8ee1f`)
- **Original issue:** Registered OAuth 2.1 clients rendered as `OAuth Client (undefined) · ` and clicking **Revoke** passed `"undefined"`.
- **Root cause:** `OAuthManager.getSummary()` returns camelCase (`clientId`, `clientName`, `redirectUris`), while `renderOAuthPanel()` read snake_case (`client_id`, `client_name`, `redirect_uris`).
- **Files changed:** `src/main/oauth-manager.js`, `src/renderer/app.js`, `test/verify-v1.6.0.js`.
- **Fix implementation:** Updated `renderOAuthPanel()` to read `c.clientName`, `c.clientId`, and `c.redirectUris`, disabled/guarded Revoke on empty/`undefined` IDs, and hardened `OAuthManager.revokeClient()` to reject invalid/unknown IDs (`{ ok: false, error: 'client_not_found', revokedTokens: 0 }`).
- **Regression test:** `V16-12` (validates `getSummary()` keys, asserts `renderOAuthPanel()` uses camelCase only, asserts invalid revokes fail cleanly without altering state, and valid revoke succeeds).
- **Exact verification result:** `PASS` (12/12 at commit time; 19/19 in final suite).
- **Remaining limitation:** Interactive click-through in Electron GUI remains pending human verification.

### P0-03 — SQLite Secret Redaction (`f54008a`)
- **Original issue:** Persistent SQLite history could retain OAuth access/refresh/auth tokens and owner approval codes inside sanitized args, results, or error text.
- **Root cause:** `HistoryStore`'s `SECRET_VALUE_RE` only matched `sdr_` (missing `sdro_at_`, `sdro_rt_`, `sdro_code_`), `SENSITIVE_KEY_RE` lacked `owner[_-]?code`/`oauthownercode`, and raw key-value secrets in text were not matched.
- **Files changed:** `src/main/history-store.js`, `test/verify-v1.6.0.js`.
- **Fix implementation:** Expanded `SENSITIVE_KEY_RE`, updated `SECRET_VALUE_RE` to cover `sdro_at_`, `sdro_rt_`, `sdro_code_`, `sdr_csec_`, `sdr_owner_`, `sdr_`, and `Bearer`, and added `SECRET_KV_RE` for `oauthOwnerCode`, `owner_code`, `authToken`, `access_token`, `refresh_token`, and `client_secret` while preserving ordinary text.
- **Regression test:** `V16-13` (writes all secret forms into SQLite, reads back stored row, asserts zero leaks and ordinary text preserved).
- **Exact verification result:** `PASS` (13/13 at commit time; 19/19 in final suite).
- **Remaining limitation:** Pattern-based redaction is defense-in-depth, not a replacement for keeping secrets out of arbitrary tool output.

### P0-04 — Atomic Configuration Persistence (`48ab16a`)
- **Original issue:** Direct `fs.writeFileSync` risked truncated `config.json` on crash, and JSON parse errors silently reset configuration/tokens to defaults.
- **Root cause:** `ConfigStore.save()` wrote directly to `config.json` and updated `this.config` beforehand; `load()` swallowed errors inside `catch {}` and called `this.save(defaults)`.
- **Files changed:** `src/main/config-store.js`, `test/verify-v1.6.0.js`.
- **Fix implementation:** Added `atomicWriteJson()` (unique `.tmp` file, `openSync` with `0o600`, full write loop, `fsyncSync`, `closeSync`, `renameSync`, temp cleanup on failure); `save()` updates `this.config` only after rename succeeds; `load()` copies corrupt `config.json` to `.corrupt.<ts>`, sets `configRecoveryWarning: true`, and leaves the original corrupt file untouched. Note: atomic writes do **not** encrypt credentials at rest.
- **Regression test:** `V16-14` (normal save/reload, interrupted `.tmp`, simulated rename `EPERM` failure preserving disk & memory state and deleting `.tmp`, concurrent `Promise.all` updates, corrupt JSON preservation + backup).
- **Exact verification result:** `PASS` (14/14 at commit time; 19/19 in final suite).
- **Remaining limitation:** Windows user-only ACLs (`icacls`) and OS keychain/DPAPI credential protection remain future audit/hardening items.

### P0-05 — Complete Quick Tunnel Removal (`223d24f`)
- **Original issue:** Quick Tunnel (`cloudflare_quick`) still appeared in `TunnelManager.buildAuthoritativePrereqs()` and `getStatus().modes`, and unreachable Quick Tunnel startup code remained in `tunnel-manager.js`.
- **Root cause:** v1.6.0 removed Quick Tunnel from UI/IPC gates without stripping the backend status/prereq snapshot entries or dead launch method.
- **Files changed:** `src/main/tunnel-manager.js`, `test/verify-v1.6.0.js`.
- **Fix implementation:** Removed `cloudflare_quick` from `buildAuthoritativePrereqs()` and `getStatus().modes`, set `temporary: false`, replaced `startCloudflareQuick()` with fail-closed error, and deleted 155 lines of unreachable `trycloudflare.com` launch code. Retained `stopCloudflareQuick()` for defensive legacy cleanup and `ConfigStore` migration logic for upgrade safety.
- **Regression test:** `V16-15` (plus updated `verify-v1.4.0.js` `Test A1`, `Test D`, `Test G`).
- **Exact verification result:** `PASS` (15/15 at commit time; 19/19 in final suite; `verify-v1.4.0.js` 10/10).
- **Remaining limitation:** `TUNNEL_MODES.CLOUDFLARE_QUICK` constant and `evaluateCloudflareQuickState` remain exported in `tunnel-state-machine.js` solely for explicit rejection checks and legacy test imports.

---

## 3. P1 Reliability Hardening Findings & Fixes

### P1-01 — Tunnel Shutdown Consistency (`4135223`)
- **Original issue:** Quitting the app stopped Cloudflare Named Tunnel while leaving Tailscale Funnel active after the local MCP server shut down.
- **Root cause:** `before-quit` in `src/main/main.js` called `tunnelManager.stopCloudflare()` instead of `tunnelManager.stop()`.
- **Files changed:** `src/main/main.js`, `src/main/tunnel-manager.js`, `test/verify-v1.6.0.js`.
- **Fix implementation:** Changed `before-quit` to call `await tunnelManager.stop()` before `mcpServer.stop()`; added `tailscaleStartedByApp` tracking so SDR stops Tailscale Funnel only when active/started by SDR. Note: on Windows, closing the main window triggers `window-all-closed` → `app.quit()` → `before-quit` (no hidden tray mode exists).
- **Regression test:** `V16-16`.
- **Exact verification result:** `PASS` (16/16 at commit time; 19/19 in final suite).
- **Remaining limitation:** Live Windows quit cycle with active Tailscale Funnel requires human testing.

### P1-02 — Bounded Exponential Backoff (`378ec1c`)
- **Original issue:** `LifecycleManager` stored `baseBackoffMs` without ever using it, and `stop()` could not cancel an in-flight reconnect delay.
- **Root cause:** `attemptBoundedReconnect()` incremented `retryCount` immediately with zero backoff and no timer cancellation handle.
- **Files changed:** `src/main/lifecycle-manager.js`, `test/verify-v1.6.0.js`.
- **Fix implementation:** Implemented `computeBackoffMs(attempt)` (`min(maxBackoffMs, baseBackoffMs * 2^(attempt-1))`), `nextRetryAt`/`lastBackoffMs` status reporting, exhaustion warning log, `resetRetries()` cleanup on success, and `stop()` cancellation resolving pending backoff promises immediately.
- **Regression test:** `V16-17` (deterministic injected timers/clock, cap check, reset on recovery, stop cancellation).
- **Exact verification result:** `PASS` (17/17 at commit time; 19/19 in final suite).
- **Remaining limitation:** Automatic recovery on real network drop/resume still requires live Windows verification.

### P1-03 — Updater Checksum Enforcement (`7fc4c15`)
- **Original issue:** `UpdateManager` silently skipped SHA-256 verification when no checksum was present in release notes.
- **Root cause:** `downloadFileVerified()` checked `if (this.state.expectedSha256 && ...)`, treating missing checksums as valid.
- **Files changed:** `src/main/update-manager.js`, `src/main/main.js`, `test/verify-v1.6.0.js`.
- **Fix implementation:** Added `resolveExpectedSha256(exeAsset, releaseBody)` prioritizing GitHub asset `digest` (`sha256:<64 hex>`) over release-notes SHA-256; failed closed in `downloadAvailableUpdate()`, `finalizeDownloadedFile()` (cleaning up `.part`), and `main.js` `update:launchInstaller` (`expectedSha256 === verifiedSha256`).
- **Regression test:** `V16-18` (valid, mismatched, missing checksums + `.part` cleanup + launch gate).
- **Exact verification result:** `PASS` (18/18 at commit time; 19/19 in final suite).
- **Remaining limitation:** Authenticode code signing (`signExecutable: false`) and live download from a published GitHub Release > `1.6.0` remain pending.

### P1-04 — OAuth Request Body Limits (`001357e`)
- **Original issue:** `/oauth/authorize`, `/oauth/token`, and `/oauth/revoke` inherited a 20 MB default request body cap.
- **Root cause:** `readFormOrJsonBody(req)` called `readRawBody(req)` without a route-specific limit and mapped all errors to HTTP `400`.
- **Files changed:** `src/main/mcp-server.js`, `test/verify-v1.6.0.js`.
- **Fix implementation:** Defaulted `readFormOrJsonBody()` to 16 KB; set explicit caps of **16 KB** on `/oauth/authorize` and `/oauth/token`, **8 KB** on `/oauth/revoke` (`/oauth/register` remains 64 KB); returned HTTP `413 payload_too_large` on oversized bodies and `400 invalid_request` on malformed JSON.
- **Regression test:** `V16-19` (live loopback HTTP 413/400/401 checks).
- **Exact verification result:** `PASS` (19/19).
- **Remaining limitation:** Rate limiting on `/oauth/authorize`, `/oauth/token`, and `/oauth/revoke` is a candidate for the independent security audit.

---

## 4. Version Centralization & Hardcoded Path Review (`f147644`)

- **Version centralization:** Loaded `APP_VERSION` directly from `package.json` in `src/main/main.js`, `src/main/mcp-server.js`, `src/main/tunnel-manager.js`, and `src/main/update-manager.js`, eliminating all stale `'1.5.0'` `clientInfo.version` and `User-Agent` identifiers.
- **Hardcoded `D:\Projects` default (`src/main/config-store.js:51`):** Investigated and **intentionally left unchanged** in v1.6.0 to avoid silently broadening default filesystem permissions (e.g., to `os.homedir()` or `C:\`) without user consent. Recommended for v1.7.0: prompt user explicitly for their first Allowed Root folder during onboarding instead of pre-populating a default root.

---

## 5. Additional Items Flagged for Future Independent Security Audit

1. `npm audit --omit=prod` advisories tied to `electron@35.7.5` / `electron-builder@26.18.0` (unchanged; zero dependency bumps performed in stabilization).
2. Plaintext `authToken` / `oauthOwnerCode` storage in `config.json` (consider DPAPI / `safeStorage` + Windows user-only ACLs).
3. Lack of OS-handle-level TOCTOU prevention on Windows inside `tools.js` (`assertPathAllowed`).
4. Missing request rate limiting on `/oauth/authorize`, `/oauth/token`, and `/oauth/revoke`.
5. Global `aiClientHandshake` indicator in `VerificationEngine` checking `activeAccessTokens > 0` without per-platform attribution (ChatGPT vs Gemini vs Claude).
6. Unsigned NSIS installer (`signExecutable: false`).
