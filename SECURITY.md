# Security Policy

## Supported Versions

| Version | Status | Security Fixes |
| :--- | :--- | :--- |
| **`1.6.0` (Release Candidate)** | Local stabilization branch (`release/v1.6.0`) — not yet publicly released | Active development |
| **`1.4.1`** | Latest published public GitHub Release | Superseded once `v1.6.0` is published |
| `< 1.4.1` | Unsupported | Upgrade recommended |

*Note: Internal `v1.5.0` Layer 1 security remediation was never released publicly; its fixes ship cumulatively inside `v1.6.0`.*

## Reporting a Vulnerability

If you discover a security vulnerability in **Super-Desktop-Remote**, **do not open a public issue** and do not post proof-of-concept details, tokens, or reproduction payloads in public threads.

> **Status Notice (D4 — Unresolved):** As of `2027-01-01`, GitHub **Private Vulnerability Reporting** is **disabled** (`enabled: false`) on `sourish987/Super-Desktop-Remote`, and no verified private security contact email has been published for this repository yet. A private submission channel is not currently active until the repository maintainer enables Private Vulnerability Reporting in GitHub repository settings or publishes a verified private contact address.

Once a private channel is enabled, please include:
- Affected version and Windows build.
- Steps to reproduce or minimal proof-of-concept request/config.
- Expected vs. actual security boundary behavior.

---

## Authentication Architecture

Super-Desktop-Remote enforces authentication on `/mcp` with three modes:

1. **Hybrid — OAuth 2.1 + Static Bearer (Default):** Accepts embedded OAuth 2.1 access tokens (`sdro_at_*`) and the installation's static Bearer credential (`Authorization: Bearer <token>`).
2. **OAuth 2.1 Only:** Rejects static Bearer tokens and requires OAuth 2.1 PKCE-issued access tokens exclusively.
3. **Static Bearer Only:** Accepts only the static Bearer credential (disables ChatGPT/Gemini OAuth).

### Tunnel Exposure Requirements (Fail-Closed)
- Starting a public tunnel (`tailscale` or `cloudflare_named`) is blocked when `requireAuth === false`.
- `config:update` blocks disabling `requireAuth` while any public tunnel is active.
- Server-side `isPublicExposureRequest()` enforces authentication whenever a tunnel is active, peer IP is non-loopback, or proxy headers (`X-Forwarded-For`, `CF-Connecting-IP`, `CF-Ray`, `Tailscale-User-Login`) are present.
- URL query-string tokens (`?token=...`) are never accepted.
- Requests with disallowed or malformed `Origin` headers receive HTTP `403` before routing (DNS rebinding protection). Absent `Origin` is allowed for non-browser MCP clients.

### Embedded OAuth 2.1 + PKCE + DCR Implementation (`src/main/oauth-manager.js`)
- **Discovery:** RFC 9728 (`/.well-known/oauth-protected-resource`, `/mcp`) and RFC 8414 (`/.well-known/oauth-authorization-server`).
- **401 Challenge:** Unauthenticated `/mcp` calls return `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource"`.
- **Dynamic Client Registration (RFC 7591):** `POST /oauth/register` enforces a **64 KB** body cap (`HTTP 413`), max 10 redirect URIs, max 100 clients, **20/min** rate limit (`HTTP 429`), and strict redirect URI validation (HTTPS without fragments/credentials/wildcards, or loopback HTTP).
- **Route-Specific Body Caps:** `POST /oauth/authorize` **16 KB**, `POST /oauth/token` **16 KB**, `POST /oauth/revoke` **8 KB** (oversized payloads return `HTTP 413`).
- **Mandatory PKCE (`S256`) & Consent Integrity:** Rejects missing/non-`S256` challenges, binds an immutable frozen parameter snapshot to the CSRF token, and requires the **Local PC Owner Approval Code**.
- **Scope Enforcement:** Unknown scopes fail with `invalid_scope`; empty scope defaults to `mcp:read`. Write tools require `mcp:write` or `mcp:tools`.
- **RFC 8707 Resource Binding:** Case-preserving path normalization and audience checking on every MCP call.
- **Refresh Rotation & Reuse Detection:** Refresh tokens rotate on use with `familyId` reuse detection revoking the entire token family.
- **RFC 7009 Revocation:** Requires authenticated client credentials and client ownership verification (`HTTP 403` on cross-client attempts).
- **Forwarded Header Trust:** `X-Forwarded-Host` / `X-Forwarded-Proto` are honored only from loopback peers.
- **CIMD / `private_key_jwt`:** Not implemented and not advertised in metadata.

---

## Token Handling, Renderer Isolation & IPC Trust Boundary

- **Renderer Secret Isolation:** `sanitizeConfigForRenderer()` strips `authToken` and `oauthOwnerCode` from `app:getState` and config IPCs. Plaintext secrets are never stored in renderer `state.config`.
- **Masked by Default:** Credentials default to password-masked inputs with deliberate **Reveal** (30-second auto-remask) and narrowly-scoped `credentials:reveal*` / `copy*` IPCs. Connector snippets always use `<YOUR_BEARER_TOKEN>`.
- **IPC Trust Boundary:** All **59** `ipcMain.handle` registrations are wrapped in `handleTrusted()`, validating `event.sender.id === mainWindow.webContents.id` and `file://` origin inside `src/renderer/`. `contextIsolation: true` and `nodeIntegration: false` are enforced.
- **External URL Validation:** `ui:openExternal` accepts only valid HTTPS URLs without embedded credentials or control characters.
- **Log & SQLite Redaction:** `event-bus.js` and `history-store.js` redact `Bearer` tokens, `sdro_at_`, `sdro_rt_`, `sdro_code_`, `sdr_csec_`, `sdr_owner_`, `sdr_`, `oauthOwnerCode`, `owner_code`, `authToken`, `access_token`, `refresh_token`, and `client_secret` values. Clipboard content and screenshots are excluded from SQLite.

---

## Credential Storage & Limitations

- **Hashed OAuth Store:** OAuth access tokens, refresh tokens, client secrets, and auth codes are stored as SHA-256 hashes in `%APPDATA%\super-desktop-remote\oauth-store.json` using atomic writes (`.tmp` + rename, `mode: 0o600`, `.corrupt.<ts>` backup on parse failure).
- **Plaintext Local Config (Known Limitation):** `%APPDATA%\super-desktop-remote\config.json` stores `authToken` and `oauthOwnerCode` in **plaintext**. v1.6.0 uses atomic writes (`openSync` + `writeSync` + `fsyncSync` + `renameSync`) and preserves corrupt files verbatim as `.corrupt.<ts>` backups — **atomic writes protect file integrity, not confidentiality/encryption at rest.** OS keychain / Windows DPAPI encryption and Windows user-only ACLs (`icacls`) are not yet implemented.
- **Legacy v1.4.x Upgrade Policy:** Installations upgrading from v1.4.x receive a non-silent **Rotate Legacy Bearer Token** notice rather than silently breaking existing clients.

---

## Filesystem Permissions & Sandbox Boundaries

- **20 Permission Toggles / 25 Tools:** High-risk tools (`fs_delete`, `shell_run`, `proc_start`, `proc_kill`, `window_focus`) default **OFF**.
- **Folder Sandbox (`Allowed Roots`):** Enabled by default for filesystem tools. `assertPathAllowed()` rejects null bytes, UNC paths, Windows device namespaces (`\\.\`, `\\?\`), and NTFS Alternate Data Streams (`:`), and checks both lexical and `fs.realpathSync.native` canonical containment.
- **Known Sandbox Limitations:**
  - Pure Node.js path checks remain check-then-use (residual TOCTOU risk vs. OS handle-pinned `O_NOFOLLOW` isolation).
  - When explicitly enabled, `run_command` and `start_process` execute PowerShell under the signed-in Windows user account and are **not** confined by the Folder Sandbox (the command blocklist provides defense-in-depth only).

---

## Update Integrity & Dependency Security Policy

- **In-App Updates (`src/main/update-manager.js`):** Queries GitHub Releases strictly over HTTPS, compares SemVer, downloads only from allowlisted GitHub HTTPS hosts (`github.com`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com`, max 4 redirects), and **fails closed** unless a valid 64-hex SHA-256 checksum is published (prefers GitHub asset `digest`, falls back to release-notes SHA-256). Partial `.part` files are deleted on error/mismatch. `update:launchInstaller` verifies `expectedSha256 === verifiedSha256` and path containment inside `<userData>/updates/`.
- **Executable Signing Limitation:** NSIS installers currently build with `signExecutable: false` (unsigned binary). SHA-256 verifies integrity against the published release, not third-party code-signing reputation or independent audit.
- **Dependency Policy:** Zero runtime npm dependencies are shipped in `package.json`. `electron` was upgraded to `45.8.3` (resolving prior Electron and `extract-zip` runtime advisories). Remaining build-time advisories sit inside `devDependencies` (`electron-builder@26.18.0`, e.g., `tar` under `app-builder-lib`/`node-gyp`) and are not shipped inside `app.asar`. New dependencies require explicit FOSS, license, maintenance, Windows, and advisory review.

---

## Known Limitations & Unverified Claims

- **No independent security certification:** The separate independent Layer 1 security audit has **not** yet been completed. Passing automated tests does not constitute security certification.
- **Live external OAuth handshakes unverified:** Automated tests verify loopback OAuth 2.1 + PKCE + DCR protocol flows; real ChatGPT, Google Gemini, and Claude cloud handshakes require manual verification.
- **No rate limiting on `/oauth/authorize`, `/oauth/token`, `/oauth/revoke`** (only `/oauth/register` currently has sliding-window rate limiting).
- **Hosted tunnel control planes:** Tailscale Funnel and Cloudflare Named Tunnel rely on third-party hosted control planes to terminate public TLS.
- **Windows DPAPI / `icacls` hardening** remains pending for a future phase.
