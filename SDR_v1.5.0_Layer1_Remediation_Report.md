# Super-Desktop-Remote v1.5.0 — Layer 1 Forensic Remediation Report

**Date:** 2027-01-01  
**Scope:** Layer 1 — Security Foundation, OAuth 2.1 Correctness & Release-Critical Fixes  
**Repository:** `D:\Projects\Super-Desktop-Remote`  
**Git Publication Status:** Untouched (no `git commit`, `git push`, tag, or GitHub release performed).

## A. Baseline

- **Git HEAD:** `9574b66d42894d37bf62caa5cd5d9488d39d9c6c`
- **Branch:** `main`
- **Version (`package.json`):** `1.5.0`
- **Dependencies:** `electron: ^35.0.0` (installed `35.7.5`), `electron-builder: ^26.0.0` (installed `26.18.0`)
- **Working Tree Before Layer 1 Edits:** Modified (`README.md`, `SECURITY.md`, `package-lock.json`, `package.json`, `src/main/*`, `src/renderer/*`, `test/verify-v1.4.0.js`), Untracked (`CHANGELOG.md`, `src/main/oauth-manager.js`, `test/verify-v1.5.0.js`). All unrelated changes preserved.
- **Test Baseline (Before Layer 1 Edits):**
  - `npm test` (`test/verify-v1.5.0.js`): **8/8 PASS**
  - `npm run test:v1.4` (`test/verify-v1.4.0.js`): **10/10 PASS**
  - `npm run test:v1.3` (`test/verify-v1.3.0.js`): **16/16 PASS**
  - Total baseline: **34/34 PASS**
- **Dependency Audit Baseline (`npm audit --omit=prod`):** `10` total (`3 high`, `7 moderate`, `0 critical`, `0 low`).

## B. Finding Validation Matrix

| ID | Original Finding | Validation Status | Actual Evidence | Severity | Action |
| :--- | :--- | :--- | :--- | :--- | :--- |
| P0-01 | Invalid Origin only suppresses CORS headers | **CONFIRMED** | `src/main/mcp-server.js` skipped `Access-Control-Allow-Origin` but let requests proceed to `/mcp` & `/oauth/*` | High | Fixed (HTTP 403 before routing; absent Origin allowed) |
| P0-02 | `app:getState` exposes raw `authToken` & `oauthOwnerCode` | **CONFIRMED** | `src/main/main.js` returned unsanitized `config: cfg` on `app:getState`, `config:update`, `config:rotateToken`, `oauth:rotateOwnerCode`, etc. | High | Fixed (`sanitizeConfigForRenderer` + narrowly-scoped `credentials:reveal*`/`copy*` IPCs) |
| P0-03 | Missing IPC sender validation | **CONFIRMED** | All `ipcMain.handle(...)` handlers in `src/main/main.js` lacked `event.sender`/`event.senderFrame` validation | High | Fixed (all 38 handlers wrapped in `handleTrusted`) |
| P0-04 | `ui:openExternal` accepts arbitrary URLs | **CONFIRMED** | `src/main/main.js` called `shell.openExternal(String(url))` with zero validation | High | Fixed (`isAllowedExternalUrl`: HTTPS only, no credentials/control chars) |
| P0-05 | Public tunnel allows `requireAuth: false` | **CONFIRMED** | Neither `tunnel:start`, `config:update`, nor `authenticateRequest` blocked unauthenticated public exposure | Critical | Fixed (server-side `isPublicExposureRequest` + IPC guards) |
| P0-06 | Unknown OAuth scopes fall back to broad permissions | **CONFIRMED** | `src/main/oauth-manager.js` filtered unknown scopes and defaulted empty result to `['mcp:tools', 'mcp:read']` | High | Fixed (unknown scope -> `invalid_scope`; empty -> `mcp:read`) |
| P0-07 | `/oauth/revoke` lacks client auth & ownership check | **CONFIRMED** | `src/main/mcp-server.js` called `revokeToken(body.token)` unauthenticated | High | Fixed (`authenticateClient` + `clientId` ownership check) |
| P0-08 | `isAllowedRedirectUri` accepts arbitrary HTTPS URLs | **CONFIRMED** | Missing checks for fragments `#`, wildcards, control chars, and length | Medium | Fixed (hardened URL validation + exact registered match) |
| P0-09 | Blind trust of `X-Forwarded-Host` / `X-Forwarded-Proto` | **CONFIRMED** | `getOriginFromRequest` trusted forwarded headers regardless of peer IP | High | Fixed (loopback proxy boundary + optional canonical origin) |
| P0-10 | Filesystem sandbox TOCTOU & Windows path syntax | **CONFIRMED** (residual risk documented) | `assertPathAllowed` lacked null-byte, UNC, device-namespace, and NTFS ADS checks; pure Node.js remains check-then-use | Medium | Hardened path validation; residual handle-level TOCTOU documented |
| P0-11 | DCR lacks body limit, URI cap & rate limit | **CONFIRMED** | `/oauth/register` shared global 20 MB body cap with no client/rate limits | Medium | Fixed (64 KB body cap -> HTTP 413, max 10 URIs, max 100 clients, 20/min -> HTTP 429) |
| P1-01 | OAuth client identification (CIMD / DCR / `private_key_jwt`) | **NOT VERIFIED / DOCUMENTED** | Only DCR + `none`/`client_secret_post`/`client_secret_basic` are advertised and implemented; CIMD & `private_key_jwt` are NOT advertised | Low | Preserved accurate metadata (no false advertising) |
| P1-02 | `normalizeResourceUri` lowercases entire URL path | **CONFIRMED** | `.toLowerCase()` altered case-sensitive paths | Medium | Fixed (lowercase scheme & host only; preserve path case) |
| P1-03 | Consent CSRF token lacks bound parameter snapshot | **CONFIRMED** | `csrfTokens` stored only `clientId` and `redirectUri` | High | Fixed (immutable frozen snapshot checked on POST) |
| P1-04 | Non-atomic `oauth-store.json` & no reuse detection | **CONFIRMED** | Direct `fs.writeFileSync`; rotated refresh tokens deleted immediately | Medium | Fixed (atomic `.tmp` + rename, corrupt backup, `familyId` reuse revocation) |
| P1-05 | Platform-specific wizard accuracy (ChatGPT/Gemini/Claude) | **PARTIAL** | Wizard copy distinguishes platforms accurately; live cloud OAuth handshakes cannot be automated locally | Info | Documented as `REQUIRES HUMAN VERIFICATION` |
| P1-06 | `platform:test` uses wrong key `systemInfo` & conflates readiness | **CONFIRMED** | Checked `cfg.permissions?.systemInfo` instead of `system_stats` | Medium | Fixed (`system_stats` + explicit `oauthHandshakeVerified: false`) |
| BONUS-01 | `oauth:revokeAll` called nonexistent `revokeAllTokens()` | **CONFIRMED** | `src/main/main.js` called `oauthManager.revokeAllTokens()`; method was named `revokeAll()` | High | Fixed (added `revokeAllTokens()` returning `{ ok, revokedTokens }`) |

## C. Implemented Fixes

- **`src/main/oauth-manager.js`:** Fail-closed scope validation (`invalid_scope`, safe default `mcp:read`), client-ownership `revokeToken`, hardened `isAllowedRedirectUri`, loopback-gated `getOriginFromRequest`, DCR limits (100 clients, 10 URIs, 20/min rate limit), case-preserving `normalizeResourceUri`, immutable frozen CSRF snapshot bound to all authorize parameters, atomic JSON writes with corrupt-file preservation, refresh token `familyId` reuse detection with retained rotation tombstones, and `revokeAllTokens()`.
- **`src/main/mcp-server.js`:** HTTP `403` rejection for invalid/malformed `Origin` before routing, server-side `isPublicExposureRequest` auth invariant, dedicated 64 KB body limit on `/oauth/register` with `req.resume()` so HTTP `413` flushes cleanly, authenticated ownership-checked `/oauth/revoke`, and loopback-gated proxy header handling.
- **`src/main/main.js`, `src/main/preload.js`, `src/renderer/app.js`:** `sanitizeConfigForRenderer` across all state/config IPCs, `handleTrusted` sender-frame validation across all 38 IPC handlers, `isAllowedExternalUrl` HTTPS guard on `ui:openExternal`, `tunnel:start` and `config:update` auth invariants, narrowly-scoped `credentials:reveal*`/`copy*` IPCs (zero plaintext secrets stored in `state.config`), and `platform:test` `system_stats` fix with `oauthHandshakeVerified: false`.
- **`src/main/tools.js`:** `assertPathAllowed` blocks null bytes, UNC paths, Windows device namespaces (`\\.\`, `\\?\`), and NTFS Alternate Data Streams (`:`).

## D. Dependency Report (`npm audit --omit=prod`)

- **Total Before & After:** `10` vulnerabilities (`3 high`, `7 moderate`, `0 critical`, `0 low`). **No dependencies upgraded in Layer 1** to avoid breaking major-version shifts (`electron@35.7.5` -> `45.8.3` suggested by npm, `electron-builder@26.18.0` -> downgrade `25.1.0` suggested by npm).
- **Direct & Transitive High/Moderate Packages:**
  - `electron@35.7.5` (direct, high) & `extract-zip` (transitive, high): Dev/runtime Electron advisories; upgrading to Electron 45 is a major breaking migration requiring dedicated compatibility testing in a subsequent phase.
  - `tar` (transitive, high): Build-time dependency inside `electron-builder` packaging pipeline (not loaded by the MCP runtime server).
  - `electron-builder@26.18.0`, `@electron/universal`, `app-builder-lib`, `dmg-builder`, `electron-builder-squirrel-windows`, `minimatch`, `semver` (moderate): Build-time packaging dependencies; npm suggests downgrading `electron-builder` to `25.1.0`, which is not recommended.

## E. Test Results

- `node test/verify-layer1-security.js`: **15 passed, 0 failed, 0 skipped**
- `npm test` (`test/verify-v1.5.0.js`): **8 passed, 0 failed, 0 skipped**
- `npm run test:v1.4` (`test/verify-v1.4.0.js`): **10 passed, 0 failed, 0 skipped**
- `npm run test:v1.3` (`test/verify-v1.3.0.js`): **16 passed, 0 failed, 0 skipped**
- **Combined Total:** **49 passed, 0 failed, 0 skipped** (all `exitCode=0`)

## F. Remaining Risks

1. **Electron 35 Major Upgrade Pending (`P2`):** `electron@35.7.5` has known upstream advisories patched in newer major lines (`38.x`–`42.x`+); plan a dedicated Electron upgrade & packaging regression pass before public release.
2. **Residual Node.js Filesystem TOCTOU (`P0-10`):** Pure Node.js `fs` checks cannot provide OS handle-pinned `O_NOFOLLOW` atomicity on Windows; `assertPathAllowed` blocks traversal, symlinks/junctions, UNC, device paths, and ADS, which substantially lowers risk but is not kernel-enforced isolation.
3. **Windows ACL Hardening (`P1-04`):** `mode: 0o600` provides POSIX-style permissions; explicit Windows `icacls` user-only ACLs on `oauth-store.json` and `config.json` can be added in Layer 2.
4. **Live Third-Party Cloud OAuth Handshakes (`P1-05`):** Real ChatGPT, Google Gemini Connected Apps, and Claude Remote MCP cloud OAuth flows require human verification over a live HTTPS tunnel.
5. **Rebuild Needed Before Installing:** Because source code was modified in Layer 1, re-run local NSIS build (`dist-v1.5.0`) before human GUI testing.

## G. Release Readiness

**PARTIALLY READY — SPECIFIC ITEMS REQUIRE HUMAN VERIFICATION.**

The confirmed Layer 1 P0 and P1 code-level security defects are remediated and verified by 49/49 passing automated tests. The repository is ready for Layer 2 / next audit phase and live human verification, NOT yet ready for public GitHub release publication.
