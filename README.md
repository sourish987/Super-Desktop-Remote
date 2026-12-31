# Super-Desktop-Remote

Self-hosted, **zero-quota**, commercial-grade Windows desktop MCP (Model Context Protocol) server with a graphical UI, live tool-call inspector, native screen capture, granular system-level permission toggles, and a **single permanent HTTPS endpoint** powered by Tailscale Funnel.

Connect **Gemini, Claude, ChatGPT, Cursor, or VS Code** to your Windows PC from any network — once — with **no monthly tool-call limits**, **no VPS**, and **no custom domain purchase**.

## Key Features

- **Packaged Windows Installer (`.exe`)**: Built with Electron + NSIS (`Super-Desktop-Remote-Setup-1.0.0.exe`) with Desktop & Start Menu shortcuts and a clean Add/Remove Programs uninstaller.
- **Bundled Core Runtime**: Node.js, Chromium UI, Streamable HTTP MCP server (`/mcp`), clipboard control, system/GPU telemetry, and native Windows screen capture (`desktopCapturer`) are bundled inside the app.
- **One-Path Guided Setup Wizard**: A clean 4-step first-run wizard (`Next → Next → Next → Finish`) that guides users through installing Tailscale, signing in once, and activating a permanent `https://<pc-name>.<tailnet>.ts.net/mcp` URL that persists across reboots.
- **Live Screen Capture in Chat**: `capture_screen` returns JPEG screenshots directly as MCP `image` content blocks so cloud LLMs can visually inspect results and show previews right inside the Live Tool Call Inspector.
- **Live Tool Call Inspector & Logs**: Real-time feed of every MCP tool invocation with arguments JSON, execution latency (ms), status badges (`OK` / `BLOCKED` / `ERROR`), response summaries, and captured screenshot thumbnails.
- **Granular System-Level Permissions & Sandbox**: 18 individual ability toggles plus an **Allowed Roots** folder sandbox. Disabled tools are hidden from `tools/list` and immediately blocked on `tools/call`.
- **Bearer Auth by Default**: Auto-generated strong per-installation Bearer token (`sdr_...`) with show/hide, one-click copy, and regenerate controls.

## Included MCP Tools

| Category | Tools | Default State |
| :--- | :--- | :--- |
| Filesystem | `list_directory`, `read_file`, `write_file`, `edit_block`, `create_directory`, `search_files` | Enabled (sandboxed to Allowed Roots) |
| Destructive Filesystem | `delete_path` | **Disabled** (opt-in) |
| Terminal & Processes | `run_command`, `start_process`, `read_process_output`, `list_processes` | Enabled (safety blocklist active) |
| Process Control | `kill_process` | **Disabled** (opt-in) |
| Vision | `capture_screen` | Enabled |
| Clipboard | `get_clipboard`, `set_clipboard` | Enabled |
| System & Windows | `get_system_stats`, `list_windows` | Enabled |
| Window Focus | `focus_window` | **Disabled** (opt-in) |

## Quick Start (End Users)

1. Download and run **`Super-Desktop-Remote-Setup-1.0.0.exe`** from GitHub Releases.
2. Launch **Super-Desktop-Remote**.
3. Follow the built-in **4-Step Setup Wizard**:
   - **Step 1:** Verify bundled core engine (auto-ready).
   - **Step 2:** Install Tailscale if not already present.
   - **Step 3:** Sign in once (free account) and click **Activate Permanent HTTPS Link**.
   - **Step 4:** Copy your permanent **HTTPS MCP URL** and **Bearer Token** once into your AI client's custom MCP connector.

## Build From Source

```powershell
git clone https://github.com/sourish987/Super-Desktop-Remote.git
cd Super-Desktop-Remote
npm install
npm run build
```

The installer is generated at `dist/Super-Desktop-Remote-Setup-1.0.0.exe`.

## Security Notice

This application grants remote access to local files and shell commands under your Windows user account. Keep **Require Bearer Auth Token** and **Enable Folder Sandbox** turned **ON** whenever the permanent HTTPS endpoint is active. Never commit `config.json` or your personal Bearer token to version control.

See [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## License

MIT License — see [LICENSE](LICENSE).
