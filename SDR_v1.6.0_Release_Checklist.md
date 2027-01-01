# Super-Desktop-Remote v1.6.0 — Release Checklist

**Target Version:** `1.6.0`  
**Release Branch:** `release/v1.6.0`  
**Target PR Base:** `main` (`9574b66`)  
**Merge Strategy:** Squash merge  
**Expected Tag:** `v1.6.0` (only on exact merged commit on `main`)  
**Current Status:** **LOCAL STABILIZATION IN PROGRESS — NOT PUBLICLY RELEASED**

---

## 1. Git & Branch Hygiene
- [x] Active worktree renamed from `super_desktop_remote_handover` to `release/v1.6.0`.
- [x] Original baseline branch `feat/v1.6.0-consumer` (`2b48e39`) preserved untouched.
- [x] Local and remote `main` (`9574b66`) preserved untouched.
- [x] Cumulative v1.5 Layer 1 + v1.6.0 history kept intact (no retroactive `v1.5.0` tag/release).
- [x] All stabilization fixes committed in small, explicit Conventional Commits.
- [x] Clean working tree verified after final docs commit.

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
- [x] **D1–D3 (Local, uncommitted):** Duplicate `before-quit` calls `event.preventDefault()`, per-step isolated cleanup with 5 s timeout & redacted errors (`INTERRUPTED` on failure), and bounded MCP keep-alive drain (`closeIdleConnections` + `closeAllConnections` timeout) verified by `test/verify-d1-d3-shutdown.js` (10/10).
- [ ] **D4 (Unresolved):** GitHub Private Vulnerability Reporting is disabled (`enabled: false`); awaiting maintainer action.
- [ ] **D5 (DEFERRED TO v1.7.0):** Unified `Connect Account` tunnel UX & automatic browser callback.
- [ ] **D6 (DEFERRED TO v1.7.0):** Per-platform OAuth handshake attribution.

## 3. Automated Verification & Packaging
- [x] `node --check` passes for 19/19 JS files under `src/` and `test/`.
- [x] Legacy `v1.5.0` and `v1.4.0` test suites reconciled with v1.6.0 behavior (no assertions skipped/weakened).
- [x] `npm run test:all` passes: **68 passed, 0 failed, 0 skipped** (`19 + 15 + 8 + 10 + 16`).
- [x] Local Windows x64 NSIS build recorded with exact exit code (`0`), size (`95,130,215` bytes), and SHA-256 (`D6E114968D982FA4A2E857995F51A14E331E38AD6056F1A5A83D180BE3F22B1B`).
- [x] Zero new npm dependencies added (`package.json` / `package-lock.json`).

## 3b. Documentation & Asset Gates
- [x] `README.md` updated to accurate v1.6.0-RC posture (install, onboarding, tunnels, AI clients, OAuth, security, history, updates, troubleshooting, limitations, build).
- [x] Original tracked demo GIF (`assets/Super-Desktop-Remote-Demo.gif`) preserved byte-for-byte (`a68ebbc`) and restored in `README.md`.
- [x] `SECURITY.md` reflects actual protections, plaintext `config.json` limitation, sandbox boundaries, and reporting channel.
- [x] `CHANGELOG.md` maintains Keep a Changelog format under `[Unreleased] — v1.6.0 Release Candidate` (no fabricated public `v1.5.0` release).
- [x] Historical v1.6.0 docs carry reconciliation banners pointing to authoritative stabilization reports.
- [x] All relative Markdown links, image/GIF paths, and internal anchors validated.

## 4. Required Human & External Gates (NOT YET COMPLETE)
- [ ] Independent v1.5 Layer 1 (+ v1.6.0 delta) security audit completed.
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
- [ ] Push `release/v1.6.0` to `origin`.
- [ ] Open PR: `release/v1.6.0` → `main` referencing stabilization & security audit reports.
- [ ] Review, approve, and **squash-merge** PR into `main`.
- [ ] Rebuild (or confirm exact commit match of) `Super-Desktop-Remote-Setup-1.6.0.exe` from merged `main` SHA.
- [ ] Create annotated tag `v1.6.0` on exact merged `main` commit and push tag.
- [ ] Publish GitHub Release `v1.6.0` attaching installer `.exe` and explicit 64-hex SHA-256 checksum in release notes (required for `UpdateManager`).
- [ ] Verify public download and SHA-256 match.
- [ ] (Optional, recommended) Apply GitHub branch protection rules on `main`.
