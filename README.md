<p align="center">
  <img src="assets/logo.svg" alt="Super-Desktop-Remote Logo" width="120" />
</p>

<h1 align="center">Super-Desktop-Remote</h1>

<p align="center">
  Self-hosted, zero-quota Windows remote MCP server with a guided desktop UI, live tool-call inspector, native screen capture, and a permanent HTTPS endpoint.
</p>

<p align="center">
  <a href="https://github.com/sourish987/Super-Desktop-Remote/releases/tag/v1.0.0"><img src="https://img.shields.io/badge/Download-v1.0.0%20Installer%20(.exe)-0891b2?style=for-the-badge" alt="Download v1.0.0" /></a>
  <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-1e293b?style=for-the-badge" alt="Windows x64" />
  <img src="https://img.shields.io/badge/Protocol-MCP%20Streamable%20HTTP-2563eb?style=for-the-badge" alt="MCP Streamable HTTP" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981?style=for-the-badge" alt="MIT License" /></a>
</p>

---

**Super-Desktop-Remote** lets cloud and mobile AI clients (**Gemini, Claude, ChatGPT, Cursor, VS Code**) securely control your Windows PC over the Model Context Protocol (MCP) — without monthly relay quotas, rented VPS instances, or custom domain purchases.

Every core component runs locally inside a single packaged Windows application. Remote reachability uses a single, free, persistent **Tailscale Funnel** HTTPS URL (`https://<pc-name>.<tailnet>.ts.net/mcp`) configured once through the built-in setup wizard.

## Architecture

```text
Mobile / Web AI Client (Gemini, Claude, ChatGPT)
        │
        ▼  HTTPS (MCP Streamable HTTP + Bearer Token)
Tailscale Funnel (free, permanent, zero-domain)
        │
        ▼  Localhost (127.0.0.1:8787/mcp)
Super-Desktop-Remote Desktop App
  ├── Permission Gate & Folder Sandbox (Allowed Roots)
  ├── Execution Engine (Filesystem, Shell, Processes, Clipboard, Telemetry)
  ├── Native Screen Capture (returns JPEG image blocks directly in chat)
  └── Live UI (Dashboard, Tool-Call Inspector, Logs, Setup Wizard)
```

## Highlights

- **Single Packaged Installer (`Super-Desktop-Remote-Setup-1.0.0.exe`)** — Standard NSIS setup wizard with Start Menu & Desktop shortcuts and clean uninstall via Windows Settings → Apps.
- **Zero External Runtime Required** — Node.js, Electron UI, MCP HTTP server, clipboard bridge, and screen capture ship inside the installer.
- **One-Path Guided Setup Wizard** — First-run 4-step wizard (`Engine → Install Bridge → Connect & Activate → Copy Permanent URL`). No temporary URLs that change on restart.
- **Native Screen Capture in Chat** — The `capture_screen` tool returns compressed JPEG screenshots directly as MCP `image` content blocks and mirrors previews inside the Live Tool Calls tab.
- **Live Tool-Call Inspector** — Observe every incoming LLM call in real time: tool name, JSON arguments, status (`OK` / `BLOCKED` / `ERROR`), execution time (ms), response preview, and screenshots.
- **18 System-Level Permission Toggles** — Flip individual capabilities on or off at runtime. Disabled tools are omitted from `tools/list` and rejected immediately on `tools/call`.
- **Default-Safe Controls** — Bearer authentication and **Allowed Roots** folder sandboxing start **ON**. Destructive tools (`delete_path`, `kill_process`, `window_focus`) start **OFF**.

## Tool Catalog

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

## Installation & First-Time Setup

1. Download **`Super-Desktop-Remote-Setup-1.0.0.exe`** from the [Releases page](https://github.com/sourish987/Super-Desktop-Remote/releases/tag/v1.0.0) and run the installer.
2. Launch **Super-Desktop-Remote**. The built-in 4-step setup wizard opens automatically:
   1. **Engine** — Confirms the bundled MCP engine and screen capture runtime are ready.
   2. **Install Bridge** — Checks for Tailscale and provides a one-click installer if missing.
   3. **Connect & Activate** — Opens Tailscale sign-in (free account) and activates your permanent Funnel HTTPS endpoint.
   4. **Copy Permanent URL** — Copy your permanent `https://<pc-name>.<tailnet>.ts.net/mcp` URL and Bearer Token once into your AI client connector.
3. Done. Your endpoint persists across app restarts and PC reboots.

## Building From Source

```powershell
git clone https://github.com/sourish987/Super-Desktop-Remote.git
cd Super-Desktop-Remote
npm install
npm run build
```

The NSIS installer is output to `dist/Super-Desktop-Remote-Setup-1.0.0.exe`.

## Security

This software executes filesystem and PowerShell commands under the signed-in Windows user account. Keep **Require Bearer Auth Token** and **Enable Folder Sandbox** enabled whenever Funnel is active. Per-installation settings and tokens are stored outside the repository at `%APPDATA%\super-desktop-remote\config.json`.

See [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## License

Released under the [MIT License](LICENSE).
