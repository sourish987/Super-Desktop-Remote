# Git Branching, Versioning & Release Policy

**Repository:** `sourish987/Super-Desktop-Remote`  
**Default Branch:** `main`  
**Effective Version:** `v1.6.0` (Release Candidate Preparation)

---

## 1. Branch Model & Ownership

```text
main
│   Production-ready, approved, tagged releases only.
│
├── feat/<short-topic>
│   New backward-compatible features or product capabilities.
│
├── fix/<short-topic>
│   Targeted defect fixes against main (or hotfixes).
│
└── release/v<MAJOR>.<MINOR>.<PATCH>
    Release stabilization, regression alignment, packaging & readiness checks.
```

| Branch | Purpose | Who May Merge / Push | Lifetime |
| :--- | :--- | :--- | :--- |
| `main` | Exact production baseline matching published GitHub Releases | Repository maintainer via approved Pull Request only | Permanent |
| `feat/*` | Feature development | Branch owner; PR to `main` (or active `release/*`) | Deleted after merge |
| `fix/*` | Bug & security fixes | Branch owner; PR to `main` (or active `release/*`) | Deleted after merge |
| `release/vX.Y.Z` | Release candidate stabilization & QA | Release engineer / maintainer; squash-merged PR to `main` | Preserved or deleted post-tag |

**Current v1.6.0 historical references:**
- `main` @ `9574b66` — latest published public release (`v1.4.1`).
- `feat/v1.6.0-consumer` @ `2b48e39` — frozen original cumulative v1.5 Layer 1 + v1.6.0 implementation baseline (retained until v1.6.0 release completes).
- `release/v1.6.0` — active stabilization branch prepared for the eventual PR to `main`.

**Prohibited practices:**
- Never commit unfinished work directly to `main`.
- Never push temporary IDE/handover branch names (e.g. `super_desktop_remote_handover`) to GitHub.
- Never rewrite, force-push, or retroactively fabricate tags/releases for internal phases (e.g. internal v1.5.0 remediation).

---

## 2. Commit Message Conventions

Use [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>(<scope>): <imperative summary>
```

Allowed `<type>` values:
- `feat` — user-visible feature addition
- `fix` — bug, contract, or security fix
- `test` — test suite additions or alignment
- `docs` — documentation, policies, checklists
- `chore` — version centralization, build/config maintenance
- `refactor` — internal restructuring without behavioral change

Commit rules:
- Stage files explicitly (`git add -- <file1> <file2>`); never use blind `git add -A`.
- Keep commits small, focused, and independently reviewable.
- Never commit secrets, `%APPDATA%` runtime configs, SQLite databases, logs, `node_modules/`, or built installers (`dist*/`, `*.exe`).

---

## 3. Semantic Versioning (`SemVer`) Policy

`package.json` is the single source of truth for application version (`APP_VERSION` loaded by `src/main/main.js`, `src/main/mcp-server.js`, `src/main/tunnel-manager.js`, and `src/main/update-manager.js`). `package-lock.json` must always match `package.json`.

- **Pre-release stabilization** (before a version is publicly tagged): keep the target version (e.g. `1.6.0`) and fix release-candidate defects on `release/v1.6.0`.
- **Patch (`vX.Y.Z+1`)**: backward-compatible bug fixes or security patches after `vX.Y.Z` is publicly released (e.g. `v1.6.1`).
- **Minor (`vX.Y+1.0`)**: backward-compatible new features (e.g. `v1.7.0`).
- **Major (`vX+1.0.0`)**: breaking architectural, protocol, or user-config changes (e.g. `v2.0.0`).
- **Historical continuity**: `v1.4.1` is the latest published release prior to `v1.6.0`. Internal `v1.5.0` security remediation is included cumulatively in `v1.6.0`; no retroactive `v1.5.0` tag or release is created.

---

## 4. Changelog Requirements

Update `CHANGELOG.md` under the target release heading (`## [X.Y.Z] - YYYY-MM-DD`) before opening the release PR, organized into:
- `Added`
- `Changed`
- `Fixed`
- `Security`
- `Removed` (when applicable)

Note explicitly when a release incorporates cumulative internal work (e.g., v1.5.0 Layer 1 remediation shipped inside v1.6.0).

---

## 5. Mandatory Test & Build Gates

Before a release PR may be approved or merged:
1. **Syntax check:** `node --check` passes for 100% of `.js` files under `src/` and `test/`.
2. **Full regression suite:** `npm run test:all` exits `0` with `0` failed and `0` skipped across seven suites: `verify-v1.6.0`, `verify-layer1-security`, `verify-v1.5.0`, `verify-v1.4.0`, `verify-v1.3.0`, `verify-d1-d3-shutdown`, and `verify-audit-remediation`. The current v1.6.0 remediation baseline is **95/95**; refresh counts from actual output when tests change.
3. **Dependency discipline:** Verify `package.json` / `package-lock.json` diff for unintended dependencies and run `npm audit` plus `npm audit --omit=prod` during release prep. Record runtime vs build-time findings separately; do not describe build-time advisories as runtime vulnerabilities.
4. **Local Windows x64 NSIS build:** `npx electron-builder --win nsis --x64 --config.directories.output=dist-v<version>` exits `0` and produces `Super-Desktop-Remote-Setup-<version>.exe`.
5. **SHA-256 generation:** Record exact byte size and SHA-256 via `Get-FileHash <installer> -Algorithm SHA256`.
6. **Human & live verification:** Verify install/uninstall, UAC prompt, 4-stage onboarding, live Tailscale Funnel, live Cloudflare Named Tunnel, and live AI client OAuth 2.1 handshakes.
7. **Security gate:** Complete independent security audit for security-sensitive releases prior to public publication.

---

## 6. Pull Request & Squash-Merge Workflow

```text
release/vX.Y.Z ──► Push (with approval) ──► PR to main ──► Review & Checks
                                                              │
                                                              ▼
GitHub Release + SHA-256 ◄── Tag vX.Y.Z ◄── Squash Merge into main
```

- Every release merges to `main` via a **Pull Request** (`release/vX.Y.Z` → `main`).
- Use **Squash and merge** so `main` preserves a clean, linear commit history (one commit per public release) while the PR retains commit-level review history.
- Never self-approve/merge without completing all required gates in the release checklist.

---

## 7. Tagging & Artifact Integrity Publication

1. Confirm the squash-merged commit on `origin/main`.
2. Build (or verify) the installer strictly from that **exact** `main` commit SHA — never publish an artifact built from an unmerged branch or dirty tree.
3. Create an annotated Git tag **on the exact merged `main` commit**:
   ```powershell
   git tag -a vX.Y.Z <merged-main-sha> -m "Release Super-Desktop-Remote vX.Y.Z"
   git push origin vX.Y.Z
   ```
4. Publish the GitHub Release attaching:
   - `Super-Desktop-Remote-Setup-X.Y.Z.exe`
   - Release notes containing the **exact 64-character uppercase SHA-256 checksum** (also populated automatically by GitHub's asset `digest` field when uploaded — required by `UpdateManager`'s fail-closed checksum enforcement).
5. Verify the published release matches the local build byte-for-byte.

---

## 8. Release Rollback Procedure

If a published release introduces a critical regression or security defect:
1. **Mark release as pre-release or add a prominent warning** on the GitHub Release notes immediately (do not delete tags silently unless compromised).
2. **Revert cleanly via PR to `main`** (`git revert <release-commit-sha>` on a `fix/revert-vX.Y.Z` branch) or ship a patched **`vX.Y.Z+1`** hotfix release (never reuse or move an existing public tag).
3. Update `UpdateManager` consumers by publishing the fixed release with a higher SemVer and valid SHA-256 so existing installations upgrade cleanly.
4. Record the incident, root cause, and remediation in `CHANGELOG.md`.

---

## 9. Recommended GitHub Branch Protection Settings for `main`

Currently `main` on `sourish987/Super-Desktop-Remote` has **no branch protection** (`HTTP 404`) and **no rulesets** (`[]`). Recommended settings (require explicit maintainer approval to apply):

- Require a pull request before merging (block direct pushes to `main`).
- Require at least **1 approving review** (when collaborators/reviewers exist; bypassable only by repo owner if solo-maintained).
- Require status checks to pass before merging (once a GitHub Actions workflow runs `npm run test:all` + `node --check`).
- Block force pushes (`allow_force_pushes: false`).
- Block deletions (`allow_deletions: false`).
- Require conversation resolution before merging.
- Enable GitHub Secret Scanning and Push Protection (if available on repo plan).
