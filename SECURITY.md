# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **Super-Desktop-Remote**, please report it privately via GitHub Security Advisories or email the maintainer before opening a public issue.

## Security Defaults

- Bearer token authentication (`Authorization: Bearer <token>`) is **enabled by default** on `/mcp`.
- Folder sandboxing (`allowedRoots`) is **enabled by default** for all filesystem tools.
- Destructive operations (`delete_path`, `kill_process`, `window_focus`) are **disabled by default**.
- Dangerous shell patterns are blocked by the built-in safety policy.
- Runtime configuration and per-user tokens live outside the repository in the OS user data folder (`%APPDATA%\super-desktop-remote\config.json`).
