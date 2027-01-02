<p align="center">
  <img src="assets/logo.svg" alt="Super-Desktop-Remote Logo" width="120" />
</p>

<h1 align="center">Super-Desktop-Remote</h1>

<p align="center">
  Consumer-grade, self-hosted, zero-quota Windows remote MCP desktop application with 4-stage guided onboarding, persistent HTTPS tunnels (Tailscale Funnel &amp; Cloudflare Named Tunnel), embedded OAuth 2.1 + PKCE + DCR authentication, ChatGPT/Gemini/Claude setup wizards, an Intelligent Verification Engine, in-app updates, and local SQLite session history &amp; recovery.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Release%20Candidate-v1.6.0--RC-0891b2?style=for-the-badge" alt="Release Candidate v1.6.0" />
  <a href="https://github.com/sourish987/Super-Desktop-Remote/releases/tag/v1.4.1"><img src="https://img.shields.io/badge/Latest%20Published-v1.4.1-334155?style=for-the-badge" alt="Latest Published v1.4.1" /></a>
  <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-1e293b?style=for-the-badge" alt="Windows x64" />
  <img src="https://img.shields.io/badge/Protocol-MCP%20Streamable%20HTTP-2563eb?style=for-the-badge" alt="MCP Streamable HTTP" />
  <img src="https://img.shields.io/badge/Auth-OAuth%202.1%20%2B%20PKCE%20%2B%20Bearer-7c3aed?style=for-the-badge" alt="OAuth 2.1 + PKCE + Bearer" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981?style=for-the-badge" alt="MIT License" /></a>
</p>

> **Release Status:** `v1.6.0` is currently a **local release candidate** on `release/v1.6.0` (not yet publicly released). The in-scope five-finding remediation audit is complete; a separate full-codebase security audit and live external-provider verification remain pending. The latest published public installer on GitHub Releases is [`v1.4.1`](https://github.com/sourish987/Super-Desktop-Remote/releases/tag/v1.4.1).

---

**Super-Desktop-Remote** lets ChatGPT, Google Gemini, Claude, and desktop AI clients connect securely to your Windows PC over the Model Context Protocol (MCP) — with **no monthly app-level tool-call quota**, no rented VPS, and full local control over every tool execution.

## Demo Preview

<p align="center">
  <img src="assets/Super-Desktop-Remote-Demo.gif" alt="Super-Desktop-Remote Demo" width="760" />
</p>

*(Original project demo preview animation preserved from `assets/Super-Desktop-Remote-Demo.gif`.)*

---

## Why Super-Desktop-Remote?

Unlike cloud-relay MCP connectors that cap monthly tool calls, everything executes locally on your Windows PC inside a single packaged Electron app.

| Feature | Super-Desktop-Remote v1.6.0 (Release Candidate) |
| :--- | :--- |
| Monthly app-level tool-call quota | **None** |
| Guided Onboarding | **4-Stage Consumer Wizard** (`Install → Connect → Verify → Ready`) |
| Persistent Remote Tunnels | **Tailscale Funnel (Recommended)** &amp; **Cloudflare Named Tunnel (Fallback)** — permanent HTTPS URLs only |
| Verification &amp; Readiness | **Intelligent Verification Engine** tracking System Check, MCP Server, Tunnel, OAuth 2.1, and AI Client Handshake separately |
| Desktop Navigation | **9 Sections:** Dashboard, Setup / Onboarding, Connections, Tunnel Management, MCP Server, Activity / Tool History, Learning Center, Settings, About / Updates |
| Authentication | **OAuth 2.1 + PKCE (`S256`) + DCR (RFC 9728 / 8414 / 7591 / 8707 / 7009)** + **Static Bearer** (`Hybrid`, `OAuth 2.1 Only`, `Static Bearer Only`) |
| Cloud LLM Setup Wizards | **3 Guided Wizards:** ChatGPT, Google Gemini, and Claude |
| Background Lifecycle | Single-instance lock, bounded exponential auto-reconnect (`maxRetries: 3`), consistent tunnel shutdown on quit |
| In-App Updates | GitHub Releases HTTPS check, allowlisted download hosts, **fail-closed SHA-256 verification**, config preservation |
| Local Permission Toggles | **20 individual toggles** (25 total tools; `fs_delete`, `shell_run`, `proc_start`, `proc_kill`, `window_focus` default **OFF**) |
| Folder Sandbox | Canonical `Allowed Roots` with symlink/junction, UNC, device-path, and NTFS ADS protection |
| Persistent History &amp; Recovery | Local **SQLite + WAL** with crash recovery briefs, streaming CSV/Markdown exports, and secret redaction |
| License | MIT (Open Source) |

---

## Architecture Overview

```text
AI Client (ChatGPT / Google Gemini / Claude / Cursor / VS Code)
        │
        ▼  HTTPS (MCP Streamable HTTP · OAuth 2.1 + PKCE or Bearer Header)
┌──────────────────────────────────────────────────────────┐
│  Persistent Tunnel Manager & State Machine (2 Providers) │
│  ├── Tailscale Funnel (Primary Recommended · *.ts.net)   │
│  └── Cloudflare Named Tunnel (Fallback · Custom Domain)  │
└──────────────────────────┬───────────────────────────────┘
                           ▼  Loopback (127.0.0.1:8787)
Super-Desktop-Remote v1.6.0-RC (Electron 45.8.3 · Windows 10/11 x64)
  ├── Main / Preload / Renderer (contextIsolation, 59 trusted IPC channels)
  ├── Verification Engine (compatibility probes & 5-stage readiness matrix)
  ├── Lifecycle Manager (single-instance lock, bounded exponential backoff, graceful stop)
  ├── Update Manager (GitHub Releases HTTPS + fail-closed SHA-256 verification)
  ├── MCP HTTP Server (Origin 403 guard, public-tunnel fail-closed auth, body caps)
  │     ├── Embedded OAuth 2.1 + PKCE (S256) + DCR Server (hashed token store)
  │     └── Permission Gate & Folder Sandbox (20 toggles / canonical Allowed Roots)
  ├── Execution Engine (FS, PowerShell, Processes, Screen Capture, Clipboard, Telemetry)
  └── Persistent History & Recovery (SQLite + WAL, durable run_id, secret redaction)
```

For full technical details, see [SDR_v1.6.0_Architecture_and_Implementation_Plan.md](SDR_v1.6.0_Architecture_and_Implementation_Plan.md) and [SDR_v1.6.0_Stabilization_Report.md](SDR_v1.6.0_Stabilization_Report.md).

---

## Supported Platforms & Requirements

- **Operating System:** Windows 10 (build 19041+) or Windows 11, **x64** (`win32` / `x64`).
- **Network:** Internet access + DNS resolution to connect to Tailscale or Cloudflare control planes and check GitHub Releases.
- **Privileges:** Installing the app is per-user (`perMachine: false`). Installing Tailscale via `winget` may prompt **Windows UAC (User Account Control)** administrator approval.
- **Account Requirements:** Free Tailscale account (recommended, no domain needed) **or** Cloudflare account with a managed custom domain (fallback).

---

## Installation & Upgrade

### Published Public Installer (Current Latest Release)
- Download **`Super-Desktop-Remote-Setup-1.4.1.exe`** from [GitHub Release v1.4.1](https://github.com/sourish987/Super-Desktop-Remote/releases/tag/v1.4.1).
- Verify integrity in PowerShell:
  ```powershell
  Get-FileHash -Algorithm SHA256 .\Super-Desktop-Remote-Setup-1.4.1.exe
  ```
- Expected `v1.4.1` SHA-256: `4C8DC0ECD1B95559F1795D8B4460D4321A99C3A61BF27AA4D9A8EAACC552665F` (`95,102,450` bytes).

### v1.6.0 Release Candidate (Local Build Only)
- Not yet uploaded to GitHub Releases. To build locally, see [Development & Building From Source](#development--building-from-source) below.
- **Upgrading from v1.4.x:** User data lives under `%APPDATA%\super-desktop-remote\`. Existing authentication tokens, OAuth owner codes, Allowed Roots, permissions, and SQLite history are preserved. If your previous configuration used Cloudflare Quick Tunnel, it safely migrates to `null` with a non-destructive notice asking you to choose a permanent tunnel.
- **Uninstalling:** Standard Windows *Apps & Features* uninstall preserves `%APPDATA%\super-desktop-remote\` by default (`deleteAppDataOnUninstall: false`) so reinstalling keeps your settings and history.
- **Windows SmartScreen Notice:** Current builds are **unsigned** (`signExecutable: false`), so Windows SmartScreen may show an *Unknown publisher* warning. A SHA-256 checksum confirms file integrity against the published binary — it is not a third-party security certification.

---

## Four-Stage Guided Onboarding (`Install → Connect → Verify → Ready`)

1. **Welcome (`Get Started`):** Plain-language overview of what will be configured (~7–8 minutes including browser sign-in).
2. **System Compatibility Check:** Real runtime probes for Windows 10/11 x64, Node/Electron runtime, writable app storage, DNS availability, security credential state, and executable tunnel binary usability (`--version` / `version` via actual `path`). Reports `Ready`, `Action required`, or `Not supported`.
3. **Choose Your Persistent HTTPS Tunnel:** Mutually exclusive choice with **no preselection** — **Tailscale Funnel (Recommended)** or **Cloudflare Named Tunnel (Fallback)**.
4. **Guided Setup & Live Verification:** Installs prerequisites (with explicit UAC notice for Tailscale), opens browser sign-in, activates your permanent HTTPS tunnel, and runs live `/health`, `initialize`, and `tools/list` checks before enabling **Finish & Open Dashboard**.

---

## Persistent Tunnel Configuration

Super-Desktop-Remote v1.6.0 exclusively supports **persistent HTTPS tunnels** so your AI client URLs do not break on restart. Cloudflare Quick Tunnel (`*.trycloudflare.com`) has been removed.

| Property | Tailscale Funnel (**Primary Recommended**) | Cloudflare Named Tunnel (**Fallback**) |
| :--- | :--- | :--- |
| Permanent MCP URL | `https://<pc>.<tailnet>.ts.net/mcp` | `https://<subdomain>.<your-domain>/mcp` |
| Setup Path | Click **Install Tailscale** (UAC expected) → **Sign In & Connect** → **Activate & Verify Funnel** | Click **Install cloudflared** (SHA-256 verified) → **Cloudflare Login** → **Save & Route DNS** → **Start Named Tunnel** |
| Requirements | Free Tailscale account (no domain needed) | Cloudflare account + your own domain DNS zone |
| Control Plane Note | Open-source client, hosted Tailscale control plane (free personal tier) | Open-source `cloudflared`, hosted Cloudflare edge/DNS control plane |

*Shutdown behavior:* Quitting the app stops all tunnels managed by Super-Desktop-Remote before shutting down the local MCP server. Closing the window on Windows quits the app.

---

## MCP Endpoint & AI Client Integrations

Once a persistent tunnel is **Ready — Validated**, copy your permanent HTTPS endpoint (`https://.../mcp`) from **Dashboard** or **Tunnel Management**.

| Client / Platform | Auth Mechanism | Status & Verification Note |
| :--- | :--- | :--- |
| **ChatGPT Custom MCP** | OAuth 2.1 + PKCE (`S256`) + DCR | Guided wizard implemented. **Never select "No authentication" on a public tunnel.** Live cloud OAuth handshake **requires manual verification**. |
| **Google Gemini Custom Connected Apps** | OAuth 2.1 + PKCE + DCR (`*.googleusercontent.com`) or manual Client ID/Secret | Guided wizard implemented with US 18+ personal Google Account eligibility notice and Developer Mode disclaimer. Live cloud OAuth handshake **requires manual verification**. |
| **Claude Custom Connectors** | OAuth 2.1 + PKCE + DCR **or** API Key (`Send as: Authorization: Bearer`) | Guided wizard implemented. Live cloud connector handshake **requires manual verification**. |
| **Cursor / VS Code / Direct HTTP** | OAuth 2.1 or Static Bearer header | Loopback and HTTPS endpoints verified via automated tests. Dashboard snippets use `<YOUR_BEARER_TOKEN>` placeholder only. |

**External browser OAuth flow:** When ChatGPT, Gemini, or Claude initiates OAuth 2.1, your browser opens the local consent page (`/oauth/authorize`). Paste your **Local PC Owner Approval Code** (masked in **Connections** → **Reveal** / **Copy Code**) to approve access.

**Authentication modes** (configured under **Connections**):
1. **Hybrid — OAuth 2.1 + Static Bearer (Default)**
2. **OAuth 2.1 Only (Strict)**
3. **Static Bearer Token Only** *(disables ChatGPT/Gemini OAuth)*

Unauthenticated requests to `/mcp` return HTTP `401` with RFC 9728 `WWW-Authenticate: Bearer resource_metadata="..."`. URL query-string tokens (`?token=...`) are never accepted.

---

## Security & Permission Model

1. **Layer 1 — AI Client Permission:** Control which MCP tools your AI client may invoke.
2. **Layer 2 — Local Permission Gate & Folder Sandbox:** Super-Desktop-Remote enforces 20 local toggles, canonical `Allowed Roots` (with symlink/junction, UNC, device-path, and NTFS ADS blocking), and a PowerShell command blocklist.

| Group | Tools | Default |
| :--- | :--- | :--- |
| Filesystem | `list_directory`, `read_file`, `write_file`, `edit_block`, `create_directory`, `search_files` | Enabled (Folder Sandbox) |
| Destructive FS | `delete_path` | **Disabled** |
| Terminal & Background Start | `run_command`, `start_process` | **Disabled** (*NOT confined by Folder Sandbox when enabled*) |
| Process Read / List | `read_process_output`, `list_processes` | Enabled |
| Process Termination | `kill_process` | **Disabled** (blocks PID `<= 4` and self PID) |
| Vision | `capture_screen` | Enabled |
| Clipboard | `get_clipboard`, `set_clipboard` | Enabled |
| System & Windows | `get_system_stats`, `list_windows` | Enabled |
| Window Focus | `focus_window` | **Disabled** |
| History Read (`history_read`) | `list_recent_runs`, `get_run_summary`, `get_tool_call_history`, `get_tool_call_detail`, `get_interrupted_operations`, `generate_recovery_brief` | Enabled (read-only) |
| History Write (`history_write`) | `link_recovery_run` | Enabled (FK-validated links) |

See [SECURITY.md](SECURITY.md) for the full security posture, credential storage limitations, and vulnerability reporting procedure.

---

## Activity, SQLite History & Recovery

Every tool execution is logged locally to `%APPDATA%\super-desktop-remote\data\history\super-desktop-history.db` using SQLite **WAL mode** and foreign-key constraints:
- **Durable `run_id` (`SDR-YYYYMMDD-NNN`)** across 7 tables (`runs`, `tool_calls`, `tool_events`, `run_links`, `client_connections`, `recovery_notes`, `managed_processes`).
- **Crash recovery:** Orphaned `PENDING`/`RUNNING` calls become `INTERRUPTED` and orphaned processes become `UNKNOWN` on next launch.
- **Redaction:** `Bearer` tokens, `sdro_at_`, `sdro_rt_`, `sdro_code_`, `sdr_csec_`, `sdr_owner_`, `sdr_`, `oauthOwnerCode`, and `owner_code` values are redacted before persistence; clipboard content and screenshots are excluded from SQLite.
- **Exports & Maintenance:** Streaming CSV and Markdown exports, Recovery Brief generation, `PRAGMA integrity_check`, and `VACUUM INTO` backups.

---

## Learning Center & In-App Updates

- **Learning Center** (sidebar tab 7): In-app plain-language guides separating Super-Desktop-Remote steps from external provider menus (Tailscale, Cloudflare, ChatGPT, Gemini, Claude), troubleshooting, reconnection behavior, and video walkthrough slots.
- **About / Updates** (sidebar tab 9): Queries `sourish987/Super-Desktop-Remote` GitHub Releases over HTTPS, compares SemVer, downloads installers strictly from allowlisted GitHub HTTPS hosts with live progress, and **fails closed** unless a valid published 64-hex SHA-256 checksum matches (GitHub asset `digest` or release notes). Incomplete `.part` downloads are deleted on failure or mismatch.

---

## Troubleshooting

- **HTTP `401 Unauthorized`:** Confirm Authentication Mode is `Hybrid` or `OAuth 2.1 Only` (for ChatGPT/Gemini) or verify the exact Bearer header (for Claude API Key / direct clients). Re-authorize if tokens were revoked or rotated.
- **System Check says tunnel binary check failed:** Ensure Tailscale or `cloudflared` finishes installing cleanly and responds to `version` / `--version`. Check the detail text in **Setup / Onboarding** → **Recheck**.
- **Tunnel dropped / reconnect stopped:** `LifecycleManager` uses bounded exponential backoff and stops after **3 retries** so it never loops silently. Inspect the last error under **Tunnel Management** and click **Reconnect Now** once network connectivity returns.
- **UAC prompt declined during Tailscale install:** Click **Install Tailscale** again and approve Windows UAC.
- **Corrupt `config.json` recovery warning:** Super-Desktop-Remote preserves the original file verbatim and saves a `.corrupt.<timestamp>` backup inside `%APPDATA%\super-desktop-remote\`. Inspect and restore before restarting.

---

## Known Limitations & Unverified Items

- **Security audit scope:** The five-finding remediation audit (E-01, TUN-01, TUN-02, TUN-03, D4) is complete; see [SDR_v1.6.0_Independent_Audit_Remediation_Report.md](SDR_v1.6.0_Independent_Audit_Remediation_Report.md). A separate independent full-codebase security audit / certification remains **NOT TESTED**.
- **Live external verification pending:** Actual Windows install/uninstall/UAC cycle, 4-stage GUI walkthrough, live Tailscale Funnel, live Cloudflare Named Tunnel, live GitHub Release update download (`> 1.6.0`), and live ChatGPT/Gemini/Claude OAuth 2.1 handshakes require manual verification.
- **Unsigned installer:** `signExecutable: false` triggers Windows SmartScreen warnings.
- **Plaintext local config credentials:** `config.json` stores `authToken` and `oauthOwnerCode` in plaintext (atomic writes protect integrity, not confidentiality; DPAPI/OS keychain encryption is not yet implemented). `oauth-store.json` stores SHA-256 hashes only.
- **Hosted tunnel control planes:** Both Tailscale Funnel and Cloudflare Named Tunnel rely on third-party hosted free control planes for public TLS without port-forwarding or a VPS.
- **Dependency advisories:** Packaged Electron runtime is `45.8.3`; the remediation report records **0 remaining Electron/runtime advisories**. `npm audit` still reports build-time-only advisories in `tar` (HIGH) and the `electron-builder` dependency tree (MODERATE); see [SDR_v1.6.0_Independent_Audit_Remediation_Report.md](SDR_v1.6.0_Independent_Audit_Remediation_Report.md).

---

## Development & Building From Source

```powershell
git clone https://github.com/sourish987/Super-Desktop-Remote.git
cd Super-Desktop-Remote
npm install
npm run start           # Launch Electron desktop app locally
npm test                # v1.6.0 consumer suite (19 tests)
npm run test:security   # Layer 1 security regression suite (15 tests)
npm run test:all        # All 7 suites (95 tests)
```

**Build Windows x64 NSIS Installer:**
```powershell
npm run build
# Outputs: dist/Super-Desktop-Remote-Setup-1.6.0.exe

# Or to a versioned directory without overwriting prior builds:
npx electron-builder --win nsis --x64 --config.directories.output=dist-v1.6.0
```

See [docs/engineering/GIT_RELEASE_POLICY.md](docs/engineering/GIT_RELEASE_POLICY.md) and [SDR_v1.6.0_Release_Checklist.md](SDR_v1.6.0_Release_Checklist.md) for branching, commit, testing, and release procedures.

---

## Security & License

- Vulnerability reporting & full security posture: [SECURITY.md](SECURITY.md)
- License: [MIT License](LICENSE)
