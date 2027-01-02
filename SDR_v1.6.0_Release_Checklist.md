# Super-Desktop-Remote v1.6.0 — Release Checklist

**Target Version:** `1.6.0`  
**Integrated Branch:** `main` (fast-forward target from verified `release/v1.6.0`)

**Target Main Baseline:** `9574b66` (re-fetch before integration)

**Integration Strategy:** Fast-forward only; no force-push and no duplicate feature merge
**Expected Tag:** `v1.6.0` (only on exact merged commit on `main`)  
**Current Status:** **REMEDIATION COMPLETE - FINAL HUMAN / EXTERNAL VERIFICATION PENDING - NOT PUBLICLY RELEASED**

---

## 1. Git & Branch Hygiene
- [x] Active worktree renamed from `super_desktop_remote_handover` to `release/v1.6.0`.
- [x] Original baseline branch `feat/v1.6.0-consumer` (`2b48e39`) preserved untouched.
- [x] Local and remote `main` (`9574b66`) preserved untouched.
- [x] Cumulative v1.5 Layer 1 + v1.6.0 history kept intact (no retroactive `v1.5.0` tag/release).
- [x] All stabilization fixes committed in small, explicit Conventional Commits.
- [ ] Final clean working-tree verification pending authorized documentation commit (application/remediation baseline is committed through `1fd8f0a`; current release documentation edits remain uncommitted).

## 2. Code Stabilization & Hardening
- [x] **P0-01:** `VerificationEngine` uses TunnelManager `path` contract (`src/main/verification-engine.js`).
- [x] **P0-02:** OAuth client panel & revoke use camelCase (`clientId`, `clientName`, `redirectUris`) and reject invalid IDs.
- [x] **P0-03:** `HistoryStore` redacts `sdro_at_`, `sdro_rt_`, `sdro_code_`, `sdr_csec_`, `sdr_owner_`, `owner_code`, `oauthOwnerCode`, and `Bearer`.
- [x] **P0-04:** `ConfigStore` writes atomically (`.tmp` + `fsyncSync` + `renameSync`) and preserves corrupt `config.json` verbatim with `.corrupt.<ts>` backup.
- [x] **P0-05:** Stale `cloudflare_quick` removed from `buildAuthoritativePrereqs()`, `getStatus().modes`, and unreachable Quick Tunnel startup code; safe migration preserved.
- [x] **P1-01:** `before-quit` calls `tunnelManager.stop()` before `mcpServer.stop()` (stops managed Tailscale Funnel as well as Cloudflare tunnels).
- [x] **P1-02:** `LifecycleManager` applies bounded exponential backoff (`baseBackoffMs` → `maxBackoffMs`), resets on success, and cancels pending timers on `stop()`.
- [x] **P1-03:** `UpdateManager` enforces fail-closed SHA-256 verification (GitHub asset `digest` → release notes → block download if absent) and `update:launchInstaller` checks `expectedSha256 === verifiedSha256`.
- [x] **P1-04:** Route-specific OAuth POST body caps enforced (`/oauth/register` 64 KB, `/oauth/authorize` 16 KB, `/oauth/token` 16 KB, `/oauth/revoke` 8 KB).
- [x] App version centralized from `package.json` (`APP_VERSION`) across `main.js`, `mcp-server.js`, `tunnel-manager.js`, and `update-manager.js`; stale `1.5.0` client/UA identifiers removed.
- [x] **D1–D3 & TUN-03 (Committed locally):** Duplicate `before-quit` calls `event.preventDefault()`, per-step isolated cleanup with redacted errors (`INTERRUPTED` on failure), and bounded MCP keep-alive drain (`closeIdleConnections` + `closeAllConnections` timeout) verified by `test/verify-d1-d3-shutdown.js` (10/10). The historical D1–D3 commit (`e71de98`) used a 5 s per-step timeout; the subsequent TUN-03 commit (`29439d8`) replaced it with a bounded `10,000 ms` total shutdown budget (`LIFECYCLE_BUDGET_MS = 500 ms`, `TUNNEL_BUDGET_MS = 4,500 ms`, `MCP_BUDGET_MS = 3,000 ms`, `HISTORY_RESERVE_MS = 2,000 ms`) with `AbortController`/CLI abort and late-settlement guards verified by `test/verify-audit-remediation.js` (17/17).
- [x] **D4 (Complete):** GitHub Private Vulnerability Reporting is enabled (`enabled: true`); `SECURITY.md` and `test/verify-audit-remediation.js` are aligned.
- [ ] **D5 (DEFERRED TO v1.7.0):** Unified `Connect Account` tunnel UX & automatic browser callback.
- [ ] **D6 (DEFERRED TO v1.7.0):** Per-platform OAuth handshake attribution.

## 3. Automated Verification & Packaging
- [x] `node --check` passes for 21/21 JS files under `src/` and `test/`.
- [x] Legacy `v1.5.0` and `v1.4.0` test suites reconciled with v1.6.0 behavior (no assertions skipped/weakened).
- [x] `npm run test:all` passes: **95 passed, 0 failed, 0 skipped** across 7 suites (`19 + 15 + 8 + 10 + 16 + 10 + 17`).
- [x] Remediated Windows x64 NSIS build recorded with exact exit code (`0`), size (`125,157,849` bytes), and SHA-256 (`8C44F7DB290C46AA8E1616548B43EFD2F7C2F095956D1E2FDB9150A1C4574885`).
- [x] Zero new npm dependencies added (`package.json` / `package-lock.json`).

## 3b. Documentation & Asset Gates
- [x] `README.md` updated to accurate v1.6.0-RC posture (install, onboarding, tunnels, AI clients, OAuth, security, history, updates, troubleshooting, limitations, build).
- [x] Original tracked demo GIF (`assets/Super-Desktop-Remote-Demo.gif`) preserved byte-for-byte (`a68ebbc`) and restored in `README.md`.
- [x] `SECURITY.md` reflects actual protections, plaintext `config.json` limitation, sandbox boundaries, and reporting channel.
- [x] `CHANGELOG.md` maintains Keep a Changelog format under `[Unreleased] — v1.6.0 Release Candidate` (no fabricated public `v1.5.0` release).
- [x] Historical v1.6.0 docs carry reconciliation banners pointing to authoritative stabilization reports.
- [x] Final documentation validation recorded in `SDR_v1.6.0_Documentation_Audit_Report.md` (13 Markdown files, 15 relative links, 2 embedded image paths, 1 internal anchor, 0 broken references).

## 4. Required Human & External Gates (NOT YET COMPLETE)
- [ ] Separate independent full-codebase security audit (v1.5 Layer 1 + v1.6.0 delta) completed; the five-finding remediation audit is not a substitute.
- [ ] Actual Windows installation & upgrade cycle tested (including clean config/token/history preservation).
- [ ] Full interactive click-through of 4-stage onboarding wizard and 9-section sidebar.
- [ ] Real Windows UAC elevation prompt verified during Tailscale install.
- [ ] Live Tailscale Funnel connection & persistent URL verified.
- [ ] Live Cloudflare Named Tunnel connection & custom-domain DNS routing verified.
- [ ] Application uninstall & cleanup behavior verified (`deleteAppDataOnUninstall: false`).
- [ ] Actual ChatGPT OAuth 2.1 + PKCE + DCR handshake verified.
- [ ] Actual Google Gemini Custom Connected App OAuth 2.1 handshake verified.
- [ ] Actual Claude Custom Connector OAuth 2.1 / Bearer handshake verified.
- [ ] Explicit user approval to push and publish.

## 5. GitHub Publication Steps (ONLY AFTER ALL GATES PASS & USER APPROVES)
- [ ] Confirm `origin/main` has not advanced; fast-forward local `main` to the fully verified release commit.
- [ ] Push `main` using a normal non-force push after confirming remote ancestry and a clean working tree.
- [ ] Preserve `release/v1.6.0` and `feat/v1.6.0-consumer` as local recovery/history refs until post-push verification is complete.
- [ ] Rebuild (or confirm exact commit match of) `Super-Desktop-Remote-Setup-1.6.0.exe` from merged `main` SHA.
- [ ] Create annotated tag `v1.6.0` on exact merged `main` commit and push tag.
- [ ] Publish GitHub Release `v1.6.0` attaching installer `.exe` and explicit 64-hex SHA-256 checksum in release notes (required for `UpdateManager`).
- [ ] Verify public download and SHA-256 match.
- [ ] (Optional, recommended) Apply GitHub branch protection rules on `main`.
