# Super-Desktop-Remote v1.5.0 — CHUNK 00 Baseline Integrity & Remediation Reconciliation Report

**Date:** 2027-01-01  
**Repository:** `D:\Projects\Super-Desktop-Remote`  
**Mode:** Read-only forensic reconciliation (no source code, tests, `package.json`, `package-lock.json`, or build config modified; no Git mutations performed).

## A. Repository Baseline

- **Git HEAD:** `9574b66d42894d37bf62caa5cd5d9488d39d9c6c`
- **Branch:** `main`
- **Package Version (`package.json`):** `1.5.0`
- **Working Tree:** `16` modified tracked files, `5` untracked files (exact match with independent audit).
- **Modified Tracked Files (16):** `README.md`, `SECURITY.md`, `package-lock.json`, `package.json`, `src/main/config-store.js`, `src/main/event-bus.js`, `src/main/main.js`, `src/main/mcp-server.js`, `src/main/preload.js`, `src/main/tools.js`, `src/main/tunnel-manager.js`, `src/main/tunnel-state-machine.js`, `src/renderer/app.js`, `src/renderer/index.html`, `src/renderer/styles.css`, `test/verify-v1.4.0.js`.
- **Untracked Files (5):** `CHANGELOG.md`, `SDR_v1.5.0_Layer1_Remediation_Report.md`, `src/main/oauth-manager.js`, `test/verify-layer1-security.js`, `test/verify-v1.5.0.js`.
- **Git Diff Summary:** `16 files changed, 2003 insertions(+), 424 deletions(-)`.

## B. File Provenance Matrix (Finding `F00-01` — **VERIFIED**)

*Note: Windows NTFS timestamps are recorded as supporting timeline evidence only, never as standalone authorship proof. Attribution combines `git diff --stat`, source content inspection, and the documented Layer 1 remediation patch set.*

| File | Git State | Evidence | Provenance | Confidence |
| :--- | :--- | :--- | :--- | :--- |
| `package.json` | Modified | `1,743` B; mtime `2027-01-01T06:44:57`; version `1.5.0`, test scripts updated before Layer 1 | PRE-EXISTING | High |
| `package-lock.json` | Modified | `145,058` B; mtime `2027-01-01T06:44:58`; matches `package.json` version bump | PRE-EXISTING | High |
| `README.md` | Modified | `11,072` B; mtime `2027-01-01T06:51:15`; v1.5.0 docs updated before Layer 1 | PRE-EXISTING | High |
| `SECURITY.md` | Modified | `4,197` B; mtime `2027-01-01T06:48:38`; v1.5.0 OAuth docs updated before Layer 1 | PRE-EXISTING | High |
| `CHANGELOG.md` | Untracked | `4,767` B; ctime/mtime `2027-01-01T06:48:39`; created for v1.5.0 before Layer 1 | PRE-EXISTING | High |
| `src/main/config-store.js` | Modified | `5,351` B; mtime `2027-01-01T06:36:43`; untouched during Layer 1 | PRE-EXISTING | High |
| `src/main/event-bus.js` | Modified | `2,976` B; mtime `2027-01-01T06:36:42`; untouched during Layer 1 | PRE-EXISTING | High |
| `src/main/tunnel-manager.js` | Modified | `57,353` B; mtime `2027-01-01T06:39:23`; untouched during Layer 1 | PRE-EXISTING | High |
| `src/main/tunnel-state-machine.js` | Modified | `8,959` B; mtime `2027-01-01T06:35:49`; untouched during Layer 1 | PRE-EXISTING | High |
| `src/renderer/index.html` | Modified | `46,817` B; mtime `2027-01-01T06:42:16`; untouched during Layer 1 | PRE-EXISTING | High |
| `src/renderer/styles.css` | Modified | `18,676` B; mtime `2027-01-01T06:41:16`; untouched during Layer 1 | PRE-EXISTING | High |
| `test/verify-v1.4.0.js` | Modified | `21,764` B; mtime `2027-01-01T06:45:59`; SemVer check updated before Layer 1 | PRE-EXISTING | High |
| `src/main/main.js` | Modified | `27,195` B; mtime `2027-01-01T13:47:50`; v1.5.0 OAuth/wizard code + Layer 1 `P0-02..05`, `P1-06`, `BONUS-01` | MIXED / OVERLAPPING | High |
| `src/main/mcp-server.js` | Modified | `22,044` B; mtime `2027-01-01T13:47:50`; v1.5.0 OAuth routes + Layer 1 `P0-01`, `P0-05`, `P0-07`, `P0-09`, `P0-11` | MIXED / OVERLAPPING | High |
| `src/main/oauth-manager.js` | Untracked | `29,892` B; ctime `06:35:49`, mtime `13:45:30`; created in v1.5.0 + hardened in Layer 1 | MIXED / OVERLAPPING | High |
| `src/main/preload.js` | Modified | `4,265` B; mtime `2027-01-01T13:46:13`; v1.5.0 IPCs + Layer 1 `revealToken`/`copyToken`/`revealOwnerCode`/`copyOwnerCode` | MIXED / OVERLAPPING | High |
| `src/renderer/app.js` | Modified | `78,744` B; mtime `2027-01-01T13:46:52`; v1.5.0 wizards + Layer 1 secret-isolation updates | MIXED / OVERLAPPING | High |
| `test/verify-v1.5.0.js` | Untracked | `25,500` B; ctime `06:46:01`, mtime `13:48:11`; created in v1.5.0 + updated for RFC 7009 auth in Layer 1 | MIXED / OVERLAPPING | High |
| `src/main/tools.js` | Modified | `29,334` B; mtime `2027-01-01T13:46:14`; `15` lines diff — Layer 1 `P0-10` path hardening only | REMEDIATION-RELATED | High |
| `test/verify-layer1-security.js` | Untracked | `15,493` B; ctime/mtime `2027-01-01T13:47:32`; created exclusively during Layer 1 | REMEDIATION-RELATED | High |
| `SDR_v1.5.0_Layer1_Remediation_Report.md` | Untracked | `10,304` B; ctime/mtime `2027-01-01T13:48:33`; created exclusively during Layer 1 | REMEDIATION-RELATED | High |

## C. Untracked File Analysis (Finding `F00-02` — **VERIFIED**)

| File | Why Untracked | Referenced By | Required for Build? | Required for Tests? | Duplicates? |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `src/main/oauth-manager.js` | New v1.5.0 module; no git commit authorized | `src/main/main.js`, `test/verify-v1.5.0.js`, `test/verify-layer1-security.js` | **YES (critical runtime dependency)** | **YES** | None |
| `test/verify-v1.5.0.js` | New v1.5.0 test suite; no git commit authorized | `package.json` (`"test"` script) | No | **YES (`npm test`)** | None |
| `test/verify-layer1-security.js` | New Layer 1 security regression suite; no git commit authorized | Standalone (`node test/verify-layer1-security.js`) | No | Recommended (not yet in `package.json`) | None |
| `CHANGELOG.md` | New v1.5.0 changelog; no git commit authorized | Documentation only | No | No | None |
| `SDR_v1.5.0_Layer1_Remediation_Report.md` | Local remediation deliverable | Documentation/audit record only | No | No | None |

## D. Build Output Directory Investigation (Finding `F00-03` — **VERIFIED**)

- **`package.json`:** `build.directories.output` is `"dist"`.
- **`build.ps1`:** Runs `npm run build` (`electron-builder --win nsis --x64`) and lists `*.exe` inside `D:\Projects\Super-Desktop-Remote\dist`.
- **Actual `dist\` contents:** Older `Super-Desktop-Remote-Setup-1.0.0.exe` (`91,493,653` B) and `Super-Desktop-Remote-Setup-1.1.0.exe` (`91,500,732` B) from `2026-12-31`.
- **Repository historical pattern:** Root contains `dist-v1.2.0`, `dist-v1.3.0`, `dist-v1.3.0-final`, `dist-v1.4.0`, `dist-v1.4.1`, and `dist-v1.5.0` — created via electron-builder CLI override `--config.directories.output=dist-v<version>` so prior release outputs are not overwritten.
- **Actual `dist-v1.5.0\` contents:**
  - `Super-Desktop-Remote-Setup-1.5.0.exe`: `95,117,796` bytes, mtime `2027-01-01T06:50:37`, SHA-256 `C29E1124BA84ED16FDA1E2489A3DE1796AAAC5C37C47A773C95BA32E100F5701`.
  - `latest.yml`: `version: 1.5.0`, `size: 95117796`, `releaseDate: '2027-01-01T01:20:41.849Z'`.
- **Important finding:** The existing `.exe` in `dist-v1.5.0\` was built at `06:50:37` — **before** Layer 1 source edits (`13:45–13:48`). It must be rebuilt before human GUI testing of Layer 1 changes.

## E. Source Inspection Reliability (Finding `F00-04` — **VERIFIED**)

Independent single-file reads succeeded completely with zero corruption:

- **`src/main/main.js`:** `27,195` bytes, `673` lines, readable `OK`, `10` top-level functions verified (`httpProbeJson`, `sanitizeConfigForRenderer`, `isTrustedIpcEvent`, `handleTrusted`, `isAllowedExternalUrl`, `hasActivePublicTunnel`, `sendToUi`, `createWindow`, `wireEvents`, `registerIpc`).
- **`src/main/mcp-server.js`:** `22,044` bytes, `623` lines, readable `OK`, `18` class methods verified (`constructor`, `getStatus`, `isOriginAllowed`, `setCors`, `getRequestOrigin`, `isPublicExposureRequest`, `authenticateRequest`, `isAuthorized`, `hasScopeForTool`, `trackSession`, `readRawBody`, `readJsonBody`, `readFormOrJsonBody`, `sendJson`, `handleRpc`, `handleOAuthRoute`, `start`, `stop`).
- **`src/main/oauth-manager.js`:** `29,892` bytes, `759` lines, readable `OK`, `29` functions/methods verified (`normalizeResourceUri`, `isAllowedRedirectUri`, `isLoopbackRemote`, `atomicWriteJson`, `registerClient`, `validateAuthorizeParams`, `renderConsentPage`, `handleAuthorizeDecision`, `authenticateClient`, `issueTokens`, `revokeTokenFamily`, `handleTokenRequest`, `validateAccessToken`, `revokeToken`, etc.).

## F. Original Remediation Report Discrepancies (Finding `F00-05` — **PARTIALLY VERIFIED**)

All technical claims in `SDR_v1.5.0_Layer1_Remediation_Report.md` match live repository evidence, with three clarity gaps identified and reconciled here:

1. **Working-tree breakdown:** Original report did not separate the `16` modified tracked files and `5` untracked files into `PRE-EXISTING`, `MIXED / OVERLAPPING`, and `REMEDIATION-RELATED` (now reconciled in Section B).
2. **Build output path context:** Original report referenced `dist-v1.5.0` without explicitly stating that `package.json`/`build.ps1` default to `dist` and `dist-v1.5.0` came from `--config.directories.output=dist-v1.5.0` (now reconciled in Section D).
3. **Standalone test script registration:** `test/verify-layer1-security.js` passes when run directly via `node`, but is not yet registered in `package.json` `"scripts"` (intentionally left untouched in CHUNK 00).

## G. Confirmed Issues & Unresolved Uncertainties

- **VERIFIED:** Repository baseline matches independent audit (`9574b66`, `main`, `1.5.0`, 16 modified + 5 untracked).
- **VERIFIED:** `src/main/oauth-manager.js` is untracked yet required by `src/main/main.js` — must be staged/committed before any future release tag.
- **VERIFIED:** `dist-v1.5.0\Super-Desktop-Remote-Setup-1.5.0.exe` predates Layer 1 source changes and is stale relative to the current working tree.
- **REQUIRES HUMAN DECISION:** Whether to keep using `--config.directories.output=dist-v1.5.0` or update `build.ps1`/`package.json`, and when to wire `test/verify-layer1-security.js` into `package.json`.

## H. Recommended Next Steps

1. Decide whether to rebuild the local v1.5.0 installer (`dist-v1.5.0`) after Layer 2 / P2 audit completes.
2. When ready to commit (with explicit user authorization), ensure all `5` untracked files—especially `src/main/oauth-manager.js` and `test/verify-v1.5.0.js`—are included alongside the `16` tracked modifications.
3. Proceed to Layer 2 / Electron 35 upgrade compatibility assessment and live third-party ChatGPT/Gemini/Claude OAuth human verification.
