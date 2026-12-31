const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const DEFAULT_PERMISSIONS = {
  fs_list: true,
  fs_read: true,
  fs_write: true,
  fs_edit: true,
  fs_mkdir: true,
  fs_search: true,
  fs_delete: false,
  shell_run: false,
  proc_start: false,
  proc_read: true,
  proc_list: true,
  proc_kill: false,
  screen_capture: true,
  clipboard_read: true,
  clipboard_write: true,
  system_stats: true,
  window_list: true,
  window_focus: false,
  history_read: true,
  history_write: true,
};

function generateToken() {
  return 'sdr_' + crypto.randomBytes(24).toString('base64url');
}

class ConfigStore {
  constructor(userDataPath) {
    this.dir = userDataPath;
    this.filePath = path.join(userDataPath, 'config.json');
    this.config = this.load();
  }

  getDefaults() {
    const defaultRoot = fs.existsSync('D:\\Projects') ? 'D:\\Projects' : os.homedir();
    return {
      port: 8787,
      host: '127.0.0.1',
      requireAuth: true,
      authToken: generateToken(),
      sandboxEnabled: true,
      allowedRoots: [defaultRoot],
      autoStartServer: true,
      setupComplete: false,
      preferredProvider: null,
      onboardingMode: null,
      permanentMcpUrl: '',
      cloudflareNamed: {
        tunnelName: '',
        tunnelId: '',
        hostname: '',
        configPath: '',
        mcpUrl: '',
      },
      lastCloudflareUrl: '',
      cloudflareHistory: [],
      screenshotMaxWidth: 1280,
      screenshotQuality: 78,
      commandTimeoutMs: 30000,
      allowedOrigins: [],
      permissions: { ...DEFAULT_PERMISSIONS },
      blockedCommandPatterns: [
        'format\\s+[a-z]:',
        'diskpart',
        'shutdown\\s+(/s|/r)',
        'reg\\s+delete\\s+hklm',
        'remove-item\\s+.*-recurse\\s+.*c:\\\\windows',
      ],
    };
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        const defaults = this.getDefaults();
        return {
          ...defaults,
          ...raw,
          cloudflareNamed: {
            ...defaults.cloudflareNamed,
            ...(raw.cloudflareNamed || {}),
          },
          permissions: {
            ...defaults.permissions,
            ...(raw.permissions || {}),
          },
        };
      }
    } catch {
      // fall through to defaults
    }
    const defaults = this.getDefaults();
    this.save(defaults);
    return defaults;
  }

  save(nextConfig = this.config) {
    fs.mkdirSync(this.dir, { recursive: true });
    this.config = nextConfig;
    fs.writeFileSync(this.filePath, JSON.stringify(this.config, null, 2), 'utf8');
    return this.config;
  }

  get() {
    return this.config;
  }

  update(patch) {
    const merged = {
      ...this.config,
      ...patch,
      cloudflareNamed: patch.cloudflareNamed
        ? { ...(this.config.cloudflareNamed || {}), ...patch.cloudflareNamed }
        : this.config.cloudflareNamed,
      permissions: {
        ...this.config.permissions,
        ...(patch.permissions || {}),
      },
    };
    return this.save(merged);
  }

  regenerateToken() {
    return this.update({ authToken: generateToken() });
  }
}

module.exports = { ConfigStore, DEFAULT_PERMISSIONS };
