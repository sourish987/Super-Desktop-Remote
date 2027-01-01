# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **Super-Desktop-Remote**, please report it privately via GitHub Security Advisories or contact the maintainer before opening a public issue.

## Authentication Architecture (v1.5.0+)

Super-Desktop-Remote supports three configurable authentication modes on `/mcp`:

1. **Hybrid — OAuth 2.1 + Static Bearer (Default):** Accepts OAuth 2.1 access tokens issued by the embedded Authorization Server as well as the installation's static Bearer credential (`Authorization: Bearer <token>`).
2. **OAuth 2.1 Only:** Rejects static Bearer tokens and requires RFC 9728 / OAuth 2.1 PKCE-issued access tokens exclusively.
3. **Static Bearer Only:** Accepts only the installation's static Bearer credential (for clients that do not use OAuth).

### OAuth 2.1 + PKCE + Dynamic Client Registration Hardening

- **Discovery:** Exposes RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp`) and RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server`).
- **401 Challenge:** Unauthenticated requests to `/mcp` return HTTP `401` with `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource"`.
- **Mandatory PKCE (`S256`):** Authorization Code flow rejects requests without a valid `S256` `code_challenge` and verifies `code_verifier` on token exchange.
- **Local Owner Approval Code:** Interactive browser consent (`/oauth/authorize`) requires the local Owner Approval Code displayed inside the Super-Desktop-Remote desktop app, protecting against unauthorized remote consent.
- **Resource Indicator (`RFC 8707`):** Issued tokens are bound to the requested `/mcp` resource and verified on every MCP call.
- **Refresh Token Rotation & Revocation:** Refresh tokens rotate on every use (old refresh tokens are immediately invalidated), and RFC 7009 revocation (`/oauth/revoke`) invalidates access/refresh tokens immediately.
- **Hashed Token Storage:** OAuth access tokens, refresh tokens, client secrets, and authorization codes are stored as SHA-256 hashes in `%APPDATA%\super-desktop-remote\oauth-store.json`. Plaintext tokens are never logged.

## Secret Handling, Masking & Upgrade Policy

- **Masked by Default:** The static Bearer token is masked in the Dashboard UI by default (`sdr_•••••••`).
- **Deliberate Reveal with Auto-Remask:** Clicking **Reveal Token** displays a security warning and automatically re-masks the token after 30 seconds.
- **Placeholder Snippets:** Generated connector snippets always use `<YOUR_BEARER_TOKEN>` rather than embedding live secrets.
- **Token Rotation:** Clicking **Rotate Token** immediately invalidates the old static Bearer credential and generates a new cryptographically random token (`sdr_<64 hex chars>`).
- **Non-Silent Upgrade Handling:** Existing v1.4.x installations upgrading to v1.5.0 do not silently lose working tokens; instead, the Dashboard displays a **Legacy Credential Rotation Recommended** notice so the user can rotate at their convenience.
- **Log Redaction:** All application logs, event streams, and SQLite history entries redact `Bearer` tokens, `sdr_*` tokens, `sdr_oa_*` OAuth tokens, and `sdr_or_*` refresh tokens.

## Local Execution & Sandbox Boundaries

- **Folder Sandbox (`Allowed Roots`):** Enabled by default for filesystem tools with canonical symlink/junction path resolution.
- **High-Risk Tools Disabled by Default:** `shell_run` (`run_command`), `proc_start` (`start_process`), `delete_path`, `kill_process`, and `focus_window` are **OFF** by default.
- **Important Shell Boundary:** When `run_command` or `start_process` is explicitly enabled by the user, PowerShell/child processes execute under the signed-in Windows user account and are **not** confined by the Folder Sandbox (the command blocklist provides defense-in-depth, not OS-level isolation).
- **No Query-String Tokens:** URL query parameters (`?token=...`) are never accepted for authentication.
- **Runtime Storage:** Configuration and hashed OAuth state live outside the repository under `%APPDATA%\super-desktop-remote\`.
