<p align="center">
  <img src="assets/logo.svg" alt="Super-Desktop-Remote Logo" width="120" />
</p>

<h1 align="center">Super-Desktop-Remote</h1>

<p align="center">
  Consumer-grade, self-hosted, zero-quota Windows remote MCP desktop application with 4-stage guided onboarding, persistent HTTPS tunnels (Tailscale Funnel &amp; Cloudflare Named Tunnel), OAuth 2.1 + PKCE + DCR authentication, dedicated ChatGPT/Gemini/Claude setup wizards, an Intelligent Verification Engine, in-app updates, and local SQLite session history &amp; recovery.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Version-v1.6.0-0891b2?style=for-the-badge" alt="Version v1.6.0" />
  <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-1e293b?style=for-the-badge" alt="Windows x64" />
  <img src="https://img.shields.io/badge/Protocol-MCP%20Streamable%20HTTP-2563eb?style=for-the-badge" alt="MCP Streamable HTTP" />
  <img src="https://img.shields.io/badge/Auth-OAuth%202.1%20%2B%20PKCE%20%2B%20Bearer-7c3aed?style=for-the-badge" alt="OAuth 2.1 + PKCE + Bearer" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981?style=for-the-badge" alt="MIT License" /></a>
</p>

**Super-Desktop-Remote** lets ChatGPT, Google Gemini, Claude, and desktop AI clients connect securely to your Windows PC over the Model Context Protocol (MCP) — with **no monthly app-level tool-call quota**, no rented VPS, and full local control over every tool execution.

## Consumer Onboarding Principle: Install → Connect → Verify → Ready

Super-Desktop-Remote v1.6.0 guides both technical and non-technical users through a 4-stage graphical setup (~7–8 minutes with normal internet and account login):

1. **Welcome (`Get Started`):** Clear overview of what gets set up.
2. **System Compatibility Check:** Real runtime verification of Windows 10/11 x64, local storage permissions, network reachability, security credentials, and installed tunnel providers (`Ready` / `Action required` / `Not supported`).
3. **Persistent Tunnel Selection:** Choose **Tailscale Funnel (Recommended)** or **Cloudflare Named Tunnel (Fallback)** — permanent HTTPS endpoints only.
4. **Guided Setup & Live Verification:** Installs prerequisites (with clear Windows UAC notice where applicable), guides browser sign-in, activates your permanent HTTPS tunnel, and verifies `/health`, `initialize`, and `tools/list` before enabling **Finish**.

## Key Features (v1.6.0)

| Feature | Super-Desktop-Remote v1.6.0 |
| :--- | :--- |
| Monthly app-level tool-call quota | **None** |
| Guided Onboarding | **4-Stage Consumer Wizard** (`Install → Connect → Verify → Ready`) |
| Persistent Remote Tunnels | **Tailscale Funnel (Primary Recommended)** &amp; **Cloudflare Named Tunnel (Fallback)** — permanent HTTPS URLs only |
| Verification &amp; Readiness | **Intelligent Verification Engine** tracking Prerequisites, MCP Server, Persistent Tunnel, OAuth 2.1, and AI Client Handshake independently |
| Desktop Navigation | **9 Consumer Sections:** Dashboard, Setup / Onboarding, Connections, Tunnel Management, MCP Server, Activity / Tool History, Learning Center, Settings, About / Updates |
| Authentication | **OAuth 2.1 + PKCE (`S256`) + DCR (RFC 9728 / 8414 / 7591 / 8707 / 7009)** + **Static Bearer** (`Hybrid`, `OAuth 2.1 Only`, `Static Bearer Only`) |
| Cloud LLM Setup Wizards | **3 Dedicated Setup Wizards:** ChatGPT, Google Gemini, and Claude |
| Background Lifecycle | Single-instance lock, bounded auto-reconnect (`maxRetries: 3`, visible recovery status), graceful shutdown |
| In-App Updates | Official GitHub Releases HTTPS check, allowlisted download with progress, SHA-256 verification, config/credential preservation |
| Local Permission Toggles | **20 individual toggles** (25 total tools; `shell_run`, `proc_start`, `fs_delete`, `proc_kill`, `window_focus` default **OFF**) |
| Folder Sandbox | Canonical `Allowed Roots` with symlink/junction, UNC, device-path, and NTFS ADS protection |
| Persistent History &amp; Recovery | Local **SQLite + WAL** with crash recovery briefs, CSV/Markdown exports, and automatic secret redaction |

## Persistent Tunnel Options

Super-Desktop-Remote v1.6.0 exclusively supports **persistent HTTPS tunnels** so your AI client URLs do not break on restart:

| Property | Tailscale Funnel (Recommended) | Cloudflare Named Tunnel (Fallback) |
| :--- | :--- | :--- |
| HTTPS Endpoint | **Permanent** (`https://<pc>.<tailnet>.ts.net/mcp`) | **Permanent** (`https://<your-host>/mcp`) |
| Requirements | Free Tailscale account (no custom domain required) | Cloudflare account + your own domain |
| SSE Streams | Supported | Supported |
| Best For | Most users (fastest consumer setup) | Users who prefer their own custom domain |

*Upgrading from v1.4/v1.5 Quick Tunnel?* Your existing credentials, permissions, and SQLite history are preserved automatically, and a non-destructive notice guides you to configure a permanent tunnel.

## Cloud LLM Custom MCP Compatibility

| Client / Platform | Auth Mechanism | Notes |
| :--- | :--- | :--- |
| **ChatGPT Custom MCP** | OAuth 2.1 + PKCE + DCR | ChatGPT uses OAuth 2.1 (never use No Authentication on a public tunnel). Includes step-by-step wizard and walkthrough video link. |
| **Google Gemini Custom Connected Apps** | OAuth 2.1 + PKCE + DCR (`*.googleusercontent.com`) or Manual OAuth | Wizard clearly separates Gemini Connected Apps, Developer Mode (debugging/testing only), and Gemini API. |
| **Claude Custom Connectors** | OAuth 2.1 OR API Key (`Authorization: Bearer`) | Supports both OAuth 2.1 and API Key (`Send as: Authorization: Bearer`). |
| **Cursor / VS Code / Direct HTTP** | OAuth 2.1 or Static Bearer | Dashboard snippets use `<YOUR_BEARER_TOKEN>` placeholder — never expose plaintext secrets. |

## Development & Local Testing

```bash
npm install
npm test                  # v1.6.0 consumer transformation verification suite
npm run test:security     # Layer 1 security regression suite
npm run start             # Launch Electron app locally
```

## License

MIT License — see [LICENSE](LICENSE).
