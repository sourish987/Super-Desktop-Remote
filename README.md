<p align="center">
  <img src="assets/logo.svg" alt="Super-Desktop-Remote Logo" width="120" />
</p>

<h1 align="center">Super-Desktop-Remote</h1>

<p align="center">
  Self-hosted, zero-quota Windows remote MCP server with a visual desktop dashboard, dual-tunnel connectivity, two-layer security, and a local SQLite persistent session history &amp; AI recovery engine.
</p>

<p align="center">
  <a href="https://github.com/sourish987/Super-Desktop-Remote/releases/tag/v1.2.0"><img src="https://img.shields.io/badge/Download-v1.2.0%20Installer%20(.exe)-0891b2?style=for-the-badge" alt="Download v1.2.0" /></a>
  <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-1e293b?style=for-the-badge" alt="Windows x64" />
  <img src="https://img.shields.io/badge/Protocol-MCP%20Streamable%20HTTP-2563eb?style=for-the-badge" alt="MCP Streamable HTTP" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981?style=for-the-badge" alt="MIT License" /></a>
</p>

---

**Super-Desktop-Remote** lets cloud and desktop AI clients connect directly to your Windows PC over the Model Context Protocol (MCP) — with **no monthly app-level tool-call quota**, no rented VPS, and full local control over every tool execution.

## Demo Preview

<p align="center">
  <img src="assets/Super-Desktop-Remote-Demo.gif" alt="Super-Desktop-Remote Demo" width="760" />
</p>

## Why Super-Desktop-Remote?

Unlike cloud-relay MCP connectors that cap monthly tool calls, everything executes locally on your Windows PC inside a single packaged Electron app.

| Feature | Super-Desktop-Remote v1.2.0 |
| :--- | :--- |
| Monthly app-level tool-call quota | **None** |
| Local Windows MCP Engine | Yes (embedded Node.js + Streamable HTTP) |
| Remote Tunnel Options | **Tailscale Funnel** (Primary/Persistent) + **Cloudflare Quick Tunnel** (Temporary/Experimental) |
| Visual Desktop Dashboard | Yes (Live Tool-Call Inspector, Logs, Guided Setup Wizard) |
| Local Permission Toggles | **19 individual toggles** (25 total tools) |
| Folder Sandbox | Yes (`Allowed Roots`) |
| Live Screen Capture | Yes (returns compressed JPEG image blocks in chat) |
| Persistent Execution History | **SQLite + WAL** (local only, zero cloud DB) |
| AI-Assisted Session Recovery | **7 read-only Recovery MCP tools** + CSV/Markdown export |
| License | MIT (Open Source) |

## Two-Layer Security Model

1. **Layer 1 — AI Client Permission:** Control which MCP tools your AI client (ChatGPT, Gemini, Claude, Cursor, VS Code) is allowed to call.
2. **Layer 2 — Local Application Permission Gate:** Super-Desktop-Remote enforces its own 19 system-level toggles, folder sandbox (`Allowed Roots`), and PowerShell command blocklist on your Windows PC. Disabled tools are omitted from `tools/list` and blocked immediately on `tools/call`.

## Architecture

```text
AI Client (ChatGPT / Gemini / Claude / Cursor / VS Code)
        │
        ▼  HTTPS (MCP Streamable HTTP · Authorization: Bearer <token>)
┌───────────────────────────────┐
│   Dual Tunnel Manager         │
│   ├── Tailscale Funnel        │  (Primary / Persistent)
│   └── Cloudflare Quick Tunnel │  (Secondary / Temporary, JSON-only)
└───────────────┬───────────────┘
                ▼  Localhost (127.0.0.1:8787/mcp)
Super-Desktop-Remote v1.2.0 (Windows Desktop App)
  ├── Hardened Auth Gate (fail-closed crypto.timingSafeEqual, no query tokens)
  ├── Permission Gate & Folder Sandbox (19 toggles / Allowed Roots)
  ├── Execution Engine (FS, PowerShell, Processes, Screen Capture, Clipboard, Telemetry)
  ├── Persistent History & Recovery Engine (SQLite + WAL, durable run_id)
  │     ├── Crash Recovery (PENDING/RUNNING -> INTERRUPTED on restart)
  │     ├── Redaction (secrets, tokens, clipboard & screenshots excluded)
  │     ├── CSV / Markdown / Recovery Brief Exports
  │     └── 7 Read-Only Recovery MCP Tools
  └── Desktop Dashboard (Connect, Live Calls, History & Recovery, Permissions, Logs)
```

## Dual Tunnel Setup (v1.1+)

| Property | Option A — Tailscale Funnel | Option B — Cloudflare Quick Tunnel |
| :--- | :--- | :--- |
| Role | **Primary (Default)** | Secondary / Fallback |
| Connection type | Persistent HTTPS | Temporary (`*.trycloudflare.com`) |
| Account required | Free Tailscale account once | No account required (`cloudflared.exe`) |
| URL stability | Permanent across restarts | Changes on restart |
| SSE streams | Supported | Not supported (JSON-only mode) |

When Cloudflare Quick Tunnel generates a new URL that differs from the previous session, the app displays a **New MCP Connector Required** alert banner with one-click copy, endpoint validation (`/health`, `initialize`, `tools/list`), and separate **ChatGPT** and **Gemini** setup guide tabs.

## Persistent Session History & AI Recovery (v1.2+)

Every tool execution is recorded in a local SQLite database (`%APPDATA%\super-desktop-remote\data\history\super-desktop-history.db`) using **WAL mode** and indexed durable IDs:

- **Durable `run_id` (`SDR-YYYYMMDD-NNN`)** — Independent of transport-level `Mcp-Session-Id` headers.
- **6 Tables:** `runs`, `tool_calls`, `tool_events`, `run_links`, `client_connections`, and `recovery_notes`.
- **Crash / Restart Detection:** On startup, any tool call left in `PENDING` or `RUNNING` is automatically marked **`INTERRUPTED`**.
- **AI-Assisted Recovery Workflow:** From a new chat session, an AI client can inspect previous runs, interrupted operations, and generate a structured recovery report — without blindly replaying interrupted commands.
- **Privacy & Redaction:** Tokens, passwords, `Authorization` headers, and `sdr_*` secrets are redacted automatically. Clipboard contents and screenshot binaries are never stored in SQLite by default.
- **Exports & Maintenance:** Export **CSV**, **Markdown**, **Full Session**, or **Recovery Brief** reports; run `PRAGMA integrity_check`; create safe `VACUUM INTO` backups; or delete runs / clear all history anytime.

## Client Authentication Compatibility Matrix

| Client / Integration | Auth Mode | Status with v1.2.0 |
| :--- | :--- | :--- |
| Local / Direct Streamable HTTP (Bearer header) | `Authorization: Bearer <token>` | **Supported** |
| Codex Streamable HTTP / Cursor / VS Code | `Authorization: Bearer <token>` | **Supported** |
| Gemini / Custom MCP Connector (header auth) | `Authorization: Bearer <token>` | **Supported** |
| ChatGPT Custom MCP (OAuth-required flow) | OAuth 2.1 + PKCE + Discovery | **Not bundled yet** (planned) |
| URL query-string token (`?token=...`) | Query parameter | **Removed** in v1.1+ for security |

Authentication uses a **fail-closed** `crypto.timingSafeEqual` check against the Bearer header.

## Tool Catalog (25 Tools / 19 Permission Toggles)

| Group | Tools | Default |
| :--- | :--- | :--- |
| Filesystem | `list_directory`, `read_file`, `write_file`, `edit_block`, `create_directory`, `search_files` | Enabled (sandboxed) |
| Destructive FS | `delete_path` | **Disabled** |
| Terminal & Processes | `run_command`, `start_process`, `read_process_output`, `list_processes` | Enabled (command blocklist active) |
| Process Termination | `kill_process` | **Disabled** |
| Vision | `capture_screen` | Enabled |
| Clipboard | `get_clipboard`, `set_clipboard` | Enabled |
| System & Windows | `get_system_stats`, `list_windows` | Enabled |
| Window Focus | `focus_window` | **Disabled** |
| Persistent History & Recovery | `list_recent_runs`, `get_run_summary`, `get_tool_call_history`, `get_tool_call_detail`, `get_interrupted_operations`, `generate_recovery_brief`, `link_recovery_run` | Enabled (**read-only**, no auto-replay) |

## Download, Integrity Verification & Windows SmartScreen

- **Official Download:** [GitHub Release v1.2.0](https://github.com/sourish987/Super-Desktop-Remote/releases/tag/v1.2.0)
- **Installer Filename:** `Super-Desktop-Remote-Setup-1.2.0.exe`
- **SHA-256 Checksum:**
  ```text
  EA49328554B0539AC52818E9D9C5D963634354746AD7609813C1406F62A830AA
  ```
- **Verify on Windows (PowerShell):**
  ```powershell
  Get-FileHash -Algorithm SHA256 .\Super-Desktop-Remote-Setup-1.2.0.exe
  ```
- **Windows SmartScreen Notice & Code-Signing Status:** Current builds are unsigned (`signAndEditExecutable: false`), so Windows SmartScreen may display an *Unknown publisher* warning. Note that a SHA-256 checksum verifies **file integrity** (it matches the official release binary), not that a file is independently audited as malware-free. Always review the source or verify the download origin.

## Building From Source

```powershell
git clone https://github.com/sourish987/Super-Desktop-Remote.git
cd Super-Desktop-Remote
npm install
npm run build
```

The NSIS installer is generated under `dist/Super-Desktop-Remote-Setup-1.2.0.exe`.

## Security

This software executes filesystem and PowerShell commands under your signed-in Windows user account. Keep **Require Bearer Auth Token** and **Enable Folder Sandbox** enabled whenever any tunnel is active. Per-installation settings and tokens are stored outside the repository at `%APPDATA%\super-desktop-remote\config.json`.

See [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## License

Released under the [MIT License](LICENSE).
