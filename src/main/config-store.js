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

const AUTH_MODES = Object.freeze({
  HYBRID: 'hybrid',
  OAUTH_ONLY: 'oauth_only',
  STATIC_BEARER: 'static_bearer',
});

function generateToken() {
  return 'sdr_' + crypto.randomBytes(24).toString('base64url');
}

function generateOwnerCode() {
  return 'sdr_owner_' + crypto.randomBytes(12).toString('base64url');
}

function atomicWriteJson(filePath, data, fsImpl = fs) {
  const dir = path.dirname(filePath);
  fsImpl.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const payload = Buffer.from(JSON.stringify(data, null, 2), 'utf8');
  let fd = null;
  try {
    fd = fsImpl.openSync(tmpPath, 'w', 0o600);
    let offset = 0;
    while (offset < payload.length) {
      offset += fsImpl.writeSync(fd, payload, offset, payload.length - offset);
    }
    if (typeof fsImpl.fsyncSync === 'function') {
      fsImpl.fsyncSync(fd);
    }
    fsImpl.closeSync(fd);
    fd = null;
    fsImpl.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try { fsImpl.closeSync(fd); } catch {}
    }
    try {
      if (fsImpl.existsSync(tmpPath)) fsImpl.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

class ConfigStore {
  constructor(userDataPath, opts = {}) {
    this.dir = userDataPath;
    this.filePath = path.join(userDataPath, 'config.json');
    this.fs = opts.fs || fs;
    this.lastError = null;
    this.corruptBackupPath = null;
    this.config = this.load();
  }

  getDefaults() {
    const defaultRoot = fs.existsSync('D:\\Projects') ? 'D:\\Projects' : os.homedir();
    return {
      port: 8787,
      host: '127.0.0.1',
      requireAuth: true,
      authMode: AUTH_MODES.HYBRID, // 'hybrid' | 'oauth_only' | 'static_bearer'
      authToken: generateToken(),
      tokenRotatedAt: new Date().toISOString(),
      legacyTokenExposureWarning: false,
      oauthOwnerCode: generateOwnerCode(),
      validationTimeoutMs: 15000,
      validationMaxRetries: 2,
      sandboxEnabled: true,
      allowedRoots: [defaultRoot],
      autoStartServer: true,
      autoReconnectTunnel: true,
      setupComplete: false,
      preferredProvider: null,
      onboardingMode: null,
      migratedFromQuickTunnel: false,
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
      platformConnections: {
        chatgpt: { status: 'Not Configured', lastTestedAt: null },
        gemini: { status: 'Not Configured', lastTestedAt: null },
        claude: { status: 'Not Configured', lastTestedAt: null },
      },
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
    if (this.fs.existsSync(this.filePath)) {
      let rawText = '';
      try {
        rawText = this.fs.readFileSync(this.filePath, 'utf8');
        const raw = JSON.parse(rawText);
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new Error('Configuration root must be a JSON object.');
        }
        const defaults = this.getDefaults();
        // Detect pre-v1.5.0 token that was previously rendered in plaintext UI:
        // NEVER silently rotate credentials during upgrade; flag a rotation notice instead.
        const isLegacyPre150 = Boolean(raw.authToken && !raw.tokenRotatedAt);
        // v1.6.0 migration: Cloudflare Quick Tunnel is removed; migrate smoothly to persistent selection
        const hadQuickTunnel =
          raw.preferredProvider === 'cloudflare_quick' ||
          raw.preferredProvider === 'cloudflare' ||
          raw.onboardingMode === 'cloudflare_quick';
        const merged = {
          ...defaults,
          ...raw,
          preferredProvider: hadQuickTunnel ? null : raw.preferredProvider ?? defaults.preferredProvider,
          onboardingMode: hadQuickTunnel ? null : raw.onboardingMode ?? defaults.onboardingMode,
          migratedFromQuickTunnel: hadQuickTunnel ? true : Boolean(raw.migratedFromQuickTunnel),
          tokenRotatedAt: raw.tokenRotatedAt || null,
          legacyTokenExposureWarning: isLegacyPre150 ? true : Boolean(raw.legacyTokenExposureWarning),
          oauthOwnerCode: raw.oauthOwnerCode || generateOwnerCode(),
          authMode: Object.values(AUTH_MODES).includes(raw.authMode) ? raw.authMode : AUTH_MODES.HYBRID,
          cloudflareNamed: {
            ...defaults.cloudflareNamed,
            ...(raw.cloudflareNamed || {}),
          },
          platformConnections: {
            ...defaults.platformConnections,
            ...(raw.platformConnections || {}),
          },
          permissions: {
            ...defaults.permissions,
            ...(raw.permissions || {}),
          },
        };
        if (!raw.oauthOwnerCode) this.save(merged);
        return merged;
      } catch (err) {
        // Preserve corrupt config verbatim for forensic recovery; never silently overwrite config.json
        this.lastError = `Corrupt config.json preserved: ${err.message}`;
        const backupPath = `${this.filePath}.corrupt.${Date.now()}`;
        try {
          this.fs.copyFileSync(this.filePath, backupPath);
          this.corruptBackupPath = backupPath;
        } catch {}
        return {
          ...this.getDefaults(),
          configRecoveryWarning: true,
        };
      }
    }
    const defaults = this.getDefaults();
    this.save(defaults);
    return defaults;
  }

  save(nextConfig = this.config) {
    atomicWriteJson(this.filePath, nextConfig, this.fs);
    this.config = nextConfig;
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
      platformConnections: patch.platformConnections
        ? { ...(this.config.platformConnections || {}), ...patch.platformConnections }
        : this.config.platformConnections,
      permissions: {
        ...defaultsSafe(this.config.permissions),
        ...(patch.permissions || {}),
      },
    };
    return this.save(merged);
  }

  regenerateToken() {
    return this.update({
      authToken: generateToken(),
      tokenRotatedAt: new Date().toISOString(),
      legacyTokenExposureWarning: false,
    });
  }

  rotateOAuthOwnerCode() {
    return this.update({
      oauthOwnerCode: generateOwnerCode(),
    });
  }
}

function defaultsSafe(obj) {
  return obj && typeof obj === 'object' ? obj : { ...DEFAULT_PERMISSIONS };
}

module.exports = { ConfigStore, DEFAULT_PERMISSIONS, AUTH_MODES, atomicWriteJson };
