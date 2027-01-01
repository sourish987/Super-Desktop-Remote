# Super-Desktop-Remote v1.6.0 — Stabilization Test & Build Report

**Branch:** `release/v1.6.0`  
**Environment:** Windows 10 x64 (`10.0.19045`), Electron `35.7.5`, electron-builder `26.18.0`  
**Date:** `2027-01-01`

---

## 1. Static Syntax Verification

- **Command:** `node --check` on all `.js` files under `src/` and `test/`.
- **Result:** **19 / 19 passed, 0 failed**.

---

## 2. Full Automated Regression Suite (`npm run test:all`)

**Command:**
```powershell
npm run test:all
# -> node test/verify-v1.6.0.js && node test/verify-layer1-security.js && node test/verify-v1.5.0.js && node test/verify-v1.4.0.js && node test/verify-v1.3.0.js
```

**Exit Code:** `0`

| Suite | File | Passed | Failed | Skipped | Notes |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **v1.6.0 Consumer + Stabilization** | `test/verify-v1.6.0.js` | **19** | **0** | 0 | Original `V16-01`..`V16-10` plus new `V16-11`..`V16-19` covering every P0/P1 fix. |
| **Layer 1 Security** | `test/verify-layer1-security.js` | **15** | **0** | 0 | `P0-01`..`P0-11`, `P1-02`, `P1-03`, `P1-04`, `P1-06` all pass unchanged. |
| **v1.5.0 Compatibility** | `test/verify-v1.5.0.js` | **8** | **0** | 0 | Hardcoded `'1.5.0'` checks updated to validate SemVer + `package-lock.json` parity + `serverInfo.version === pkg.version`. |
| **v1.4.0 Compatibility** | `test/verify-v1.4.0.js` | **10** | **0** | 0 | Obsolete Quick Tunnel card/launch checks replaced with UI absence, startup rejection, legacy migration preservation, and 2-mode persistent dashboard assertions. All PowerShell, state-machine, and false-success tests preserved. |
| **v1.3.0 Core Regression** | `test/verify-v1.3.0.js` | **16** | **0** | 0 | Shutdown guard, sandbox, SQLite WAL & recovery (1,055-row streaming export), Bearer auth, CORS, protocol validation unchanged. |
| **TOTAL** | **All 5 suites** | **68** | **0** | **0** | Exit code `0`. |

---

## 3. Local Windows x64 NSIS Installer Build

- **Command:** `.\node_modules\.bin\electron-builder.cmd --win nsis --x64 --config.directories.output=dist-v1.6.0-stabilized` (run via temporary read-only NTFS junction to `D:\Projects\Super-Desktop-Remote\node_modules`, removed immediately after build).
- **Exit Code:** `0`
- **Artifact Path:** `dist-v1.6.0-stabilized\Super-Desktop-Remote-Setup-1.6.0.exe` (gitignored)
- **Size:** `95,130,215` bytes (`90.72 MB`)
- **SHA-256:** `D6E114968D982FA4A2E857995F51A14E331E38AD6056F1A5A83D180BE3F22B1B`
- **Code Signing:** Skipped (`signExecutable: false`).

---

## 4. Known Untested / Human-Verification Items

1. Independent v1.5 Layer 1 (+ v1.6.0 delta) security audit.
2. Actual Windows installation, upgrade, and uninstall cycle (`deleteAppDataOnUninstall: false`).
3. Interactive Electron GUI walkthrough (4-stage onboarding wizard, 9-section sidebar, OAuth client list/revoke UI).
4. Real Windows UAC elevation prompt during live Tailscale install.
5. Live Tailscale Funnel & live Cloudflare Named Tunnel connections + `before-quit` teardown behavior.
6. Live ChatGPT, Google Gemini, and Claude OAuth 2.1 handshakes.
7. Live end-to-end GitHub Release update download & checksum verification against a published release > `1.6.0`.
