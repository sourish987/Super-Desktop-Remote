# Changelog

All notable changes to **Super-Desktop-Remote** are documented in this file.

## [1.6.0] - 2027-01-01

### Added
- **Four-Stage Consumer Onboarding (`Install → Connect → Verify → Ready`):**
  - Stage 1 Welcome (`Get Started`, ~7–8 minute expectation), Stage 2 System Compatibility Check (live Windows 10/11 x64, runtime, writable storage, DNS/network, credentials, and binary usability checks with `Ready` / `Action required` / `Not supported`), Stage 3 Two-Option Persistent Tunnel Selection, and Stage 4 Guided Setup & Live Verification.
- **Intelligent Verification Engine (`src/main/verification-engine.js`):**
  - Separates Prerequisites, Local MCP Server, Persistent Tunnel, OAuth 2.1 Security, and AI Client Handshake across explicit states (`Not started`, `In progress`, `Verified`, `Failed`, `Requires user action`, `Not supported`, `Verification unavailable`). Never claims `Connected & Authenticated` without a verified handshake.
- **9-Section Consumer Desktop UI:**
  - Reorganized navigation into Dashboard, Setup / Onboarding, Connections, Tunnel Management, MCP Server, Activity / Tool History, Learning Center, Settings, and About / Updates.
  - Added built-in **Learning Center** separating Super-Desktop-Remote steps from third-party AI provider settings.
- **Background Lifecycle & Bounded Auto-Reconnect (`src/main/lifecycle-manager.js`):**
  - Added single-instance lock (`app.requestSingleInstanceLock()`), bounded tunnel health watchdog (`maxRetries: 3`, zero infinite silent loops), visible recovery status, and graceful shutdown.
- **In-App GitHub Releases Update Manager (`src/main/update-manager.js`):**
  - Checks `sourish987/Super-Desktop-Remote` releases over HTTPS, compares SemVer, downloads installers from allowlisted GitHub hosts with real byte progress, verifies SHA-256 when published, cleans up partial downloads on interruption, and preserves existing config/credentials.
- **v1.6.0 Automated Test Suite (`test/verify-v1.6.0.js`):** Verifies 4-stage onboarding, complete Quick Tunnel removal, safe config migration, compatibility & readiness engine, bounded lifecycle retries, updater SemVer/host safety, and secret isolation.

### Changed
- **Two-Option Persistent Tunnel Architecture (Complete Quick Tunnel Removal):**
  - Removed temporary Cloudflare Quick Tunnel from onboarding, Dashboard/Tunnel Management UI, `tunnel:start`, `setup:complete`, and user-facing documentation.
  - Supported persistent options are **Tailscale Funnel (Primary Recommended)** and **Cloudflare Named Tunnel (Fallback)**.
  - Existing configs using `cloudflare_quick` migrate safely on startup to `null` with a visible non-destructive migration notice while preserving all credentials, permissions, and SQLite history.

## [1.5.0] - 2026-12-31

### Added
- **Embedded OAuth 2.1 + PKCE (`S256`) + Dynamic Client Registration Server (`src/main/oauth-manager.js`):**
  - RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp`)
  - RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server`)
  - RFC 7591 Dynamic Client Registration (`POST /oauth/register`) with HTTPS redirect URI validation
  - OAuth 2.1 Authorization Code + mandatory PKCE (`S256`) consent page (`GET/POST /oauth/authorize`) gated by a local Owner Approval Code
  - Token Exchange & Refresh Token Rotation (`POST /oauth/token`) with RFC 8707 `resource` audience binding
  - RFC 7009 Token Revocation (`POST /oauth/revoke`) and one-click token/client management in the Dashboard
  - Authentication Mode selector (`Hybrid — OAuth 2.1 + Static Bearer`, `OAuth 2.1 Only`, `Static Bearer Only`)
  - HTTP `401` responses now include `WWW-Authenticate: Bearer resource_metadata="..."`
- **Cloud LLM Custom MCP Connector Setup Wizards:**
  - Dedicated Dashboard section with three independent step-by-step setup modals for **ChatGPT**, **Google Gemini**, and **Claude**
  - Live endpoint status, authentication compatibility indicator, one-click **Connection & Tools Discovery Test** (`platform:test`), platform-specific troubleshooting, and **Back / Close** navigation
  - **ChatGPT Wizard:** Exact OpenAI Custom MCP navigation, OAuth 2.1 explanation (no static Bearer field in ChatGPT UI), and **ChatGPT — Setup Video** button opening `https://www.youtube.com/watch?v=3t7ezOTAfwg`
  - **Google Gemini Wizard:** Distinguishes Gemini Apps Custom Connected Apps, Gemini Developer Mode (debugging/testing only — does not bypass geographic/account restrictions), and Gemini API; displays official eligibility notice; supports OAuth 2.1 + DCR (`*.googleusercontent.com`) and manual Client ID/Secret fallback
  - **Claude Wizard:** Covers Pro/Max & Team/Enterprise navigation, OAuth 2.1, and API Key (`Send as: Authorization: Bearer`) with deliberate credential copy
- **Bounded Validation Timeout & Non-Destructive Retry (`BUG-FUNC-002`):**
  - Added `VALIDATION_TIMEOUT` tunnel state with configurable `15000ms` timeout and bounded retry (`maxRetries: 2`)
  - **Retry Validation** reruns only MCP endpoint validation without reinstalling or re-authenticating the tunnel
- **Automated Verification Suite (`test/verify-v1.5.0.js`):** Covers UI copy/enum audits, secret masking/rotation, OAuth 2.1 discovery + PKCE + DCR + token exchange + refresh rotation + revocation, auth mode enforcement, and bounded validation timeout/retry.

### Changed
- **Eliminated Internal Option Labels (`BUG-UI-001`):** Removed `Option A / Option B / Option C` prefixes across the Setup Wizard and Dashboard; cards display `Tailscale Funnel`, `Cloudflare Named Tunnel`, and `Cloudflare Quick Tunnel` with clear `Permanent HTTPS` / `Temporary HTTPS` badges.
- **Human-Readable Tunnel States Everywhere (`BUG-UI-002`):** Replaced raw uppercase enum strings (`NOT_INSTALLED`, `AUTHENTICATION_REQUIRED`, `READY`, etc.) in visible UI with clean human-readable labels via a single centralized formatter.
- **Three-Mode Tunnel Terminology (`BUG-UI-003`):** Replaced outdated `"Dual Tunnel"` UI headings with `"Tunnel Provider Status"` and `"Three-Mode Tunnel Architecture"`.
- **Single Authoritative Tunnel State Source (`BUG-FUNC-003`):** Unified Dashboard and System & Setup status rendering on one backend snapshot (`tunnel:state-changed` / `tunnel:status`) so both views always match.

### Security
- **Default Secret Masking & Rotation (`BUG-SEC-001`):** Masked static Bearer tokens by default in the UI, added Reveal with 30-second auto-remask and security warning, replaced live tokens in connector snippets with `<YOUR_BEARER_TOKEN>`, added immediate Token Rotation, expanded log redaction to cover OAuth tokens (`sdr_oa_*`, `sdr_or_*`), and added a non-silent legacy-token rotation notice for upgrades from v1.4.x.

## [1.4.1] - 2026-12-30
- Removed `Option A/B/C` onboarding labels and polished Setup Wizard card copy.
- Embedded custom application icon (`assets/icon.ico`) into NSIS installer and packaged executable.

## [1.4.0] - 2026-12-30
- Mandatory Three-Mode Tunnel Onboarding (Tailscale Funnel, Cloudflare Named Tunnel, Cloudflare Quick Tunnel) with strict backend state machine and end-to-end MCP validation gating `READY`.

## [1.3.0] - 2026-12-29
- Audit hardening: `crypto.timingSafeEqual` fail-closed auth, canonical symlink/junction sandbox checks, SQLite WAL history + 6 read-only recovery tools, `shell_run` and `proc_start` disabled by default.
