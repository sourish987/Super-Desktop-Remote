const path = require('path');
const { app, BrowserWindow, ipcMain, dialog, clipboard, shell } = require('electron');
const eventBus = require('./event-bus');
const { ConfigStore } = require('./config-store');
const { HistoryStore } = require('./history-store');
const { OAuthManager } = require('./oauth-manager');
const McpHttpServer = require('./mcp-server');
const TunnelManager = require('./tunnel-manager');
const { TUNNEL_MODES, TUNNEL_STATES } = require('./tunnel-state-machine');
const { VerificationEngine } = require('./verification-engine');
const { UpdateManager } = require('./update-manager');
const { LifecycleManager } = require('./lifecycle-manager');
const { TOOL_DEFS, captureScreenInternal } = require('./tools');
const { version: APP_VERSION } = require('../../package.json');
const http = require('http');
const https = require('https');

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

let mainWindow = null;
let configStore = null;
let historyStore = null;
let oauthManager = null;
let mcpServer = null;
let tunnelManager = null;
let verificationEngine = null;
let updateManager = null;
let lifecycleManager = null;

function httpProbeJson(targetUrl, method = 'GET', bodyObj = null, headers = {}, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let urlObj;
    try { urlObj = new URL(targetUrl); } catch (err) { return reject(err); }
    const lib = urlObj.protocol === 'https:' ? https : http;
    const payload = bodyObj ? JSON.stringify(bodyObj) : null;
    const reqHeaders = { ...headers };
    if (payload) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = lib.request(urlObj, { method, headers: reqHeaders, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`Request timed out after ${timeoutMs}ms`)));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const RENDERER_DIR = path.resolve(path.join(__dirname, '..', 'renderer')).toLowerCase();

function sanitizeConfigForRenderer(cfg) {
  if (!cfg || typeof cfg !== 'object') return {};
  const { authToken, oauthOwnerCode, ...rest } = cfg;
  return {
    ...rest,
    hasAuthToken: Boolean(authToken),
    authTokenMasked: authToken ? `${String(authToken).slice(0, 6)}••••••••••••••••••` : '',
    hasOAuthOwnerCode: Boolean(oauthOwnerCode),
    oauthOwnerCodeMasked: oauthOwnerCode ? `${String(oauthOwnerCode).slice(0, 10)}••••••••••` : '',
  };
}

function isTrustedIpcEvent(event) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (!event || !event.sender || event.sender.id !== mainWindow.webContents.id) return false;
  const frameUrl = String((event.senderFrame && event.senderFrame.url) || event.sender.getURL() || '');
  if (!frameUrl.startsWith('file://')) return false;
  try {
    const u = new URL(frameUrl);
    if (u.protocol !== 'file:') return false;
    let decoded = decodeURIComponent(u.pathname || '');
    if (/^\/[a-zA-Z]:\//.test(decoded)) decoded = decoded.slice(1);
    const normPath = path.resolve(decoded).toLowerCase();
    return normPath.startsWith(RENDERER_DIR + path.sep) || normPath === path.join(RENDERER_DIR, 'index.html');
  } catch {
    return false;
  }
}

function handleTrusted(channel, handler) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isTrustedIpcEvent(event)) {
      eventBus.log('warn', 'security', `Blocked untrusted IPC call on channel: ${channel}`);
      throw new Error(`Forbidden: untrusted IPC sender for channel "${channel}".`);
    }
    return handler(event, ...args);
  });
}

function isAllowedExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    if (!u.hostname || !u.hostname.includes('.')) return false;
    return true;
  } catch {
    return false;
  }
}

function hasActivePublicTunnel() {
  if (!tunnelManager) return false;
  const st = tunnelManager.getStatus();
  const activeSet = new Set([
    TUNNEL_STATES.CONNECTING,
    TUNNEL_STATES.CONNECTED,
    TUNNEL_STATES.ACTIVATING,
    TUNNEL_STATES.ACTIVE,
    TUNNEL_STATES.VALIDATING,
    TUNNEL_STATES.READY,
    TUNNEL_STATES.VALIDATION_TIMEOUT,
  ]);
  if (st && st.modes) {
    return Object.values(st.modes).some((m) => m && activeSet.has(m.state));
  }
  return Boolean(st && activeSet.has(st.state));
}

function sendToUi(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 850,
    minWidth: 1020,
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.ico'),
    minHeight: 700,
    title: `Super-Desktop-Remote v${APP_VERSION}`,
    backgroundColor: '#090d16',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

function wireEvents() {
  eventBus.on('log', (entry) => sendToUi('event:log', entry));
  eventBus.on('tool_call', (entry) => sendToUi('event:tool_call', entry));
  eventBus.on('stats', (stats) => sendToUi('event:stats', stats));
  eventBus.on('server_status', (status) => sendToUi('event:server_status', status));
  eventBus.on('tunnel_status', (status) => {
    if (mcpServer) mcpServer.tunnelActive = hasActivePublicTunnel();
    sendToUi('event:tunnel_status', status);
  });
  eventBus.on('logs_cleared', () => sendToUi('event:logs_cleared', true));
  eventBus.on('tool_calls_cleared', () => sendToUi('event:tool_calls_cleared', true));
  eventBus.on('prereq_progress', (p) => sendToUi('event:prereq_progress', p));
}

function registerIpc() {
  handleTrusted('app:getState', async () => {
    const cfg = configStore.get();
    const prereqs = await tunnelManager.checkPrereqs(cfg.cloudflareNamed || {});
    const tailscale = await tunnelManager.getTailscaleInfo();
    const cloudflare = await tunnelManager.getCloudflareInfo();
    const cloudflareNamed = await tunnelManager.getCloudflareNamedInfo(cfg.cloudflareNamed || {});
    return {
      version: APP_VERSION,
      config: sanitizeConfigForRenderer(cfg),
      server: mcpServer.getStatus(),
      tunnel: tunnelManager.getStatus(),
      oauth: oauthManager ? oauthManager.getSummary() : null,
      readiness: verificationEngine ? verificationEngine.evaluateReadinessSnapshot() : null,
      lifecycle: lifecycleManager ? lifecycleManager.getStatus() : null,
      update: updateManager ? updateManager.getStatus() : null,
      tailscale,
      cloudflare,
      cloudflareNamed,
      historyOverview: historyStore ? historyStore.getOverview() : null,
      stats: eventBus.getStats(),
      logs: eventBus.logs,
      toolCalls: eventBus.toolCalls,
      prereqs,
      toolCatalog: TOOL_DEFS.map((t) => ({
        name: t.name,
        perm: t.perm,
        description: t.description,
      })),
    };
  });

  handleTrusted('server:start', async () => mcpServer.start());
  handleTrusted('server:stop', async () => mcpServer.stop());

  handleTrusted('config:update', async (_e, patch) => {
    const nextPatch = patch && typeof patch === 'object' ? { ...patch } : {};
    // P0-05: Prevent disabling auth while any public tunnel is active
    if (nextPatch.requireAuth === false && hasActivePublicTunnel()) {
      throw new Error('Cannot disable authentication while a public tunnel is active. Stop all tunnels first.');
    }
    // Never allow renderer to overwrite secrets via generic config:update
    delete nextPatch.authToken;
    delete nextPatch.oauthOwnerCode;
    const updated = configStore.update(nextPatch);
    eventBus.log('info', 'config', 'Updated settings / permissions.');
    return sanitizeConfigForRenderer(updated);
  });

  handleTrusted('config:regenToken', async () => {
    const updated = configStore.regenerateToken();
    eventBus.log('warn', 'auth', 'Rotated MCP Static Bearer token (previous token invalidated).');
    return sanitizeConfigForRenderer(updated);
  });

  handleTrusted('config:rotateToken', async () => {
    const updated = configStore.regenerateToken();
    eventBus.log('warn', 'auth', 'Rotated MCP Static Bearer token (previous token invalidated).');
    return sanitizeConfigForRenderer(updated);
  });

  // Narrowly-scoped credential access IPC (P0-02: never returned in app:getState)
  handleTrusted('credentials:revealToken', async () => {
    eventBus.log('warn', 'security', 'User revealed Static Bearer token in local Dashboard.');
    return { token: configStore.get().authToken || '' };
  });
  handleTrusted('credentials:copyToken', async () => {
    await clipboard.writeText(String(configStore.get().authToken || ''));
    eventBus.log('info', 'security', 'Copied Static Bearer token to local clipboard.');
    return { ok: true };
  });
  handleTrusted('credentials:revealOwnerCode', async () => {
    eventBus.log('warn', 'security', 'User revealed OAuth Owner Approval Code in local Dashboard.');
    return { ownerCode: configStore.get().oauthOwnerCode || '' };
  });
  handleTrusted('credentials:copyOwnerCode', async () => {
    await clipboard.writeText(String(configStore.get().oauthOwnerCode || ''));
    eventBus.log('info', 'security', 'Copied OAuth Owner Approval Code to local clipboard.');
    return { ok: true };
  });

  handleTrusted('oauth:summary', async () => (oauthManager ? oauthManager.getSummary() : null));
  handleTrusted('oauth:rotateOwnerCode', async () => {
    const updated = configStore.rotateOAuthOwnerCode();
    eventBus.log('warn', 'oauth', 'Rotated OAuth 2.1 Owner Approval Code.');
    return sanitizeConfigForRenderer(updated);
  });
  handleTrusted('oauth:revokeClient', async (_e, clientId) => {
    if (!oauthManager) return { ok: false };
    const res = oauthManager.revokeClient(clientId);
    eventBus.log('warn', 'oauth', `Revoked OAuth client ${clientId} (${res.revokedTokens} token(s)).`);
    return { ...res, summary: oauthManager.getSummary() };
  });
  handleTrusted('oauth:revokeAll', async () => {
    if (!oauthManager) return { ok: false };
    const res = oauthManager.revokeAllTokens();
    eventBus.log('warn', 'oauth', `Revoked all active OAuth tokens (${res.revokedTokens}).`);
    return { ...res, summary: oauthManager.getSummary() };
  });

  handleTrusted('platform:test', async (_e, platform) => {
    const validPlatforms = new Set(['chatgpt', 'gemini', 'claude']);
    const p = validPlatforms.has(platform) ? platform : 'chatgpt';
    const cfg = configStore.get();
    const tunnelStatus = tunnelManager.getStatus();
    const activeUrl = tunnelStatus.mcpUrl || '';
    const targetUrl = activeUrl || mcpServer.getStatus().localUrl;
    const baseOrigin = targetUrl.replace(/\/mcp\/?$/i, '');
    const authHeaders = cfg.requireAuth && cfg.authToken ? { Authorization: `Bearer ${cfg.authToken}` } : {};
    const timeoutMs = Number(cfg.validationTimeoutMs) || 15000;

    const result = {
      platform: p,
      endpoint: targetUrl,
      isPublicHttps: /^https:\/\//i.test(targetUrl),
      ts: new Date().toISOString(),
      healthOk: false,
      oauthProtectedResourceOk: false,
      oauthServerMetadataOk: false,
      dcrSupported: false,
      initializeOk: false,
      toolsListOk: false,
      toolsCount: 0,
      sampleToolCallOk: false,
      authMode: cfg.authMode || 'hybrid',
      status: 'Validation Failed',
      error: null,
      timedOut: false,
    };

    try {
      const h = await httpProbeJson(`${baseOrigin}/health`, 'GET', null, {}, timeoutMs);
      result.healthOk = h.status === 200 && !!h.json?.ok;

      const prm = await httpProbeJson(`${baseOrigin}/.well-known/oauth-protected-resource`, 'GET', null, {}, timeoutMs);
      result.oauthProtectedResourceOk = prm.status === 200 && Boolean(prm.json?.resource);

      const asm = await httpProbeJson(`${baseOrigin}/.well-known/oauth-authorization-server`, 'GET', null, {}, timeoutMs);
      result.oauthServerMetadataOk = asm.status === 200 && Boolean(asm.json?.authorization_endpoint && asm.json?.token_endpoint);
      result.dcrSupported = Boolean(asm.json?.registration_endpoint);

      const initRes = await httpProbeJson(
        targetUrl,
        'POST',
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26', clientInfo: { name: `sdr-${p}-wizard-test`, version: APP_VERSION } },
        },
        authHeaders,
        timeoutMs
      );
      result.initializeOk = initRes.status === 200 && Boolean(initRes.json?.result?.serverInfo);

      const listRes = await httpProbeJson(
        targetUrl,
        'POST',
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        authHeaders,
        timeoutMs
      );
      if (listRes.status === 200 && Array.isArray(listRes.json?.result?.tools)) {
        result.toolsListOk = true;
        result.toolsCount = listRes.json.result.tools.length;
      }

      // P1-06: Fixed permission key from legacy systemInfo -> system_stats
      if (result.toolsListOk && cfg.permissions?.system_stats) {
        const callRes = await httpProbeJson(
          targetUrl,
          'POST',
          { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_system_stats', arguments: {} } },
          authHeaders,
          timeoutMs
        );
        result.sampleToolCallOk = callRes.status === 200 && !callRes.json?.error && !callRes.json?.result?.isError;
      } else {
        result.sampleToolCallOk = false;
      }

      // P1-06: Explicitly separate local verification from actual third-party OAuth handshake
      result.localEndpointReachable = result.healthOk;
      result.oauthDiscoveryValid = result.oauthProtectedResourceOk && result.oauthServerMetadataOk;
      result.dcrRegistrationSupported = result.dcrSupported;
      result.authConfigValid = Boolean(cfg.requireAuth);
      result.oauthHandshakeVerified = false;
      result.authenticatedMcpSessionOk = result.initializeOk && result.toolsListOk;
      result.toolCallExecutedOk = result.sampleToolCallOk;

      const oauthRequiredForPlatform = p === 'chatgpt' || p === 'gemini';
      const oauthReady = result.oauthProtectedResourceOk && result.oauthServerMetadataOk && result.dcrSupported;
      const coreOk = result.healthOk && result.initializeOk && result.toolsListOk;

      if (coreOk && result.isPublicHttps && (!oauthRequiredForPlatform || oauthReady)) {
        result.status = 'Ready to Connect';
      } else if (coreOk && !result.isPublicHttps) {
        result.status = 'Configuration Required';
        result.error = 'Local MCP server passed, but a public HTTPS tunnel is required for cloud LLM platforms.';
      } else if (coreOk && oauthRequiredForPlatform && !oauthReady) {
        result.status = 'Authentication Required';
        result.error = 'OAuth 2.1 metadata endpoints did not respond as expected.';
      } else {
        result.status = 'Validation Failed';
        result.error = `health=${result.healthOk}, oauth=${oauthReady}, init=${result.initializeOk}, tools=${result.toolsListOk}`;
      }
    } catch (err) {
      const msg = err.message || String(err);
      result.timedOut = /timed out|ETIMEDOUT/i.test(msg);
      result.status = result.timedOut ? 'Retry Available' : 'Validation Failed';
      result.error = msg;
    }

    const prevMap = cfg.platformConnections || {};
    configStore.update({
      platformConnections: {
        ...prevMap,
        [p]: {
          status: result.status,
          lastTestedAt: result.ts,
          lastEndpoint: result.endpoint,
          toolsCount: result.toolsCount,
          error: result.error,
        },
      },
    });
    return result;
  });

  handleTrusted('config:addRoot', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory'],
      title: 'Select Allowed Root Folder',
    });
    if (res.canceled || !res.filePaths.length) return sanitizeConfigForRenderer(configStore.get());
    const chosen = res.filePaths[0];
    const current = configStore.get().allowedRoots || [];
    if (!current.includes(chosen)) {
      configStore.update({ allowedRoots: [...current, chosen] });
      eventBus.log('info', 'sandbox', `Added Allowed Root: ${chosen}`);
    }
    return sanitizeConfigForRenderer(configStore.get());
  });

  handleTrusted('config:removeRoot', async (_e, rootPath) => {
    const current = configStore.get().allowedRoots || [];
    configStore.update({ allowedRoots: current.filter((r) => r !== rootPath) });
    eventBus.log('info', 'sandbox', `Removed Allowed Root: ${rootPath}`);
    return sanitizeConfigForRenderer(configStore.get());
  });

  handleTrusted('logs:clear', async () => {
    eventBus.clearLogs();
    return true;
  });

  handleTrusted('tools:clear', async () => {
    eventBus.clearToolCalls();
    return true;
  });

  handleTrusted('tools:testScreenshot', async () => {
    const shot = await captureScreenInternal(configStore.get(), {});
    eventBus.recordToolCall({
      tool: 'capture_screen (local test)',
      args: { monitor: 1 },
      status: 'ok',
      durationMs: 0,
      summary: `${shot.width}x${shot.height} (${Math.round(shot.bytes / 1024)} KB JPEG)`,
      previewImage: shot.dataUrl,
    });
    return shot.dataUrl;
  });

  handleTrusted('prereqs:check', async () => tunnelManager.checkPrereqs(configStore.get().cloudflareNamed || {}));
  handleTrusted('tailscale:info', async () => tunnelManager.getTailscaleInfo());
  handleTrusted('tailscale:install', async () => tunnelManager.installTailscale());
  handleTrusted('tailscale:login', async () => tunnelManager.openTailscaleLogin());

  handleTrusted('cloudflare:info', async () => tunnelManager.getCloudflareInfo());
  handleTrusted('cloudflare:install', async () => tunnelManager.installCloudflared());
  handleTrusted('cloudflareNamed:info', async () =>
    tunnelManager.getCloudflareNamedInfo(configStore.get().cloudflareNamed || {})
  );
  handleTrusted('cloudflareNamed:login', async () => tunnelManager.loginCloudflareNamed());
  handleTrusted('cloudflareNamed:configure', async (_e, payload) => {
    const port = mcpServer.running ? mcpServer.port : configStore.get().port || 8787;
    const saved = await tunnelManager.configureCloudflareNamed({
      tunnelName: payload?.tunnelName,
      hostname: payload?.hostname,
      port,
    });
    configStore.update({ cloudflareNamed: saved });
    return saved;
  });

  handleTrusted('tunnel:start', async (_e, provider) => {
    if (!provider) {
      throw new Error('Explicit persistent tunnel mode is required (tailscale | cloudflare_named).');
    }
    if (provider === 'cloudflare' || provider === TUNNEL_MODES.CLOUDFLARE_QUICK) {
      throw new Error('Cloudflare Quick Tunnel has been removed in v1.6.0. Please use Tailscale Funnel or Cloudflare Named Tunnel for a persistent HTTPS endpoint.');
    }
    const mode = provider;
    const cfg = configStore.get();
    // P0-05: Refuse to start any public tunnel when authentication is disabled
    if (cfg.requireAuth === false) {
      throw new Error('Authentication must be enabled before starting a public HTTPS tunnel.');
    }
    if (!mcpServer.running) {
      await mcpServer.start();
    }
    mcpServer.tunnelActive = true;
    configStore.update({ preferredProvider: mode });

    const valOpts = {
      timeoutMs: cfg.validationTimeoutMs || 15000,
      maxRetries: cfg.validationMaxRetries !== undefined ? cfg.validationMaxRetries : 2,
    };

    if (mode === TUNNEL_MODES.CLOUDFLARE_NAMED) {
      const namedCfg = cfg.cloudflareNamed || {};
      const status = await tunnelManager.startCloudflareNamed(
        namedCfg,
        mcpServer.port,
        cfg.authToken,
        cfg.requireAuth,
        valOpts
      );
      if (status && status.state === TUNNEL_STATES.READY && lifecycleManager) {
        lifecycleManager.resetRetries();
      }
      return status;
    }

    if (mode === TUNNEL_MODES.TAILSCALE) {
      const status = await tunnelManager.startTailscaleFunnel(
        mcpServer.port,
        cfg.authToken,
        cfg.requireAuth,
        valOpts
      );
      if (status.mcpUrl) {
        configStore.update({ permanentMcpUrl: status.mcpUrl });
      }
      if (status && status.state === TUNNEL_STATES.READY && lifecycleManager) {
        lifecycleManager.resetRetries();
      }
      return status;
    }

    throw new Error(`Unsupported tunnel provider: ${provider}`);
  });

  handleTrusted('tunnel:stop', async (_e, provider) => tunnelManager.stop(provider));

  handleTrusted('tunnel:testEndpoint', async (_e, payload) => {
    const cfg = configStore.get();
    const url = typeof payload === 'string' ? payload : payload?.url;
    const provider = typeof payload === 'object' && payload ? payload.provider : tunnelManager.activeProvider;
    const target = url || tunnelManager.getStatus().mcpUrl || mcpServer.getStatus().localUrl;
    return tunnelManager.testMcpEndpoint(target, cfg.authToken, cfg.requireAuth, provider, {
      timeoutMs: cfg.validationTimeoutMs || 15000,
      maxRetries: cfg.validationMaxRetries !== undefined ? cfg.validationMaxRetries : 2,
    });
  });

  handleTrusted('setup:complete', async (_e, mode) => {
    if (mode === 'cloudflare' || mode === TUNNEL_MODES.CLOUDFLARE_QUICK) {
      throw new Error('Cloudflare Quick Tunnel is not supported in v1.6.0. Complete setup with Tailscale Funnel or Cloudflare Named Tunnel.');
    }
    const targetMode = mode;
    const slot = targetMode ? tunnelManager.getModeState(targetMode) : null;
    if (!slot || slot.state !== TUNNEL_STATES.READY) {
      const actual = slot ? slot.state : 'NONE';
      throw new Error(
        `Cannot complete setup: selected tunnel (${targetMode || 'none'}) is in state ${actual}, not READY.`
      );
    }
    const updated = configStore.update({
      setupComplete: true,
      onboardingMode: targetMode,
      preferredProvider: targetMode,
      migratedFromQuickTunnel: false,
    });
    eventBus.log('info', 'setup', `Guided setup completed and verified READY for mode: ${targetMode}`);
    return sanitizeConfigForRenderer(updated);
  });

  // v1.6.0 Verification Engine, Lifecycle & Update IPCs
  handleTrusted('compat:check', async () => verificationEngine.runCompatibilityCheck());
  handleTrusted('verify:readiness', async () => verificationEngine.evaluateReadinessSnapshot());
  handleTrusted('lifecycle:status', async () => lifecycleManager.getStatus());
  handleTrusted('lifecycle:reconnect', async (_e, provider) => {
    const target = provider || configStore.get().preferredProvider;
    return lifecycleManager.attemptBoundedReconnect(target);
  });
  handleTrusted('update:status', async () => updateManager.getStatus());
  handleTrusted('update:check', async () => updateManager.checkForUpdates());
  handleTrusted('update:download', async () => updateManager.downloadAvailableUpdate());
  handleTrusted('update:launchInstaller', async () => {
    const st = updateManager.getStatus();
    if (!st.downloadedPath || st.status !== 'downloaded') {
      throw new Error('No verified downloaded installer is ready to launch.');
    }
    if (!st.expectedSha256 || !st.verifiedSha256 || st.expectedSha256 !== st.verifiedSha256) {
      throw new Error('Blocked launching installer: SHA-256 integrity verification is incomplete or mismatched.');
    }
    const resolved = path.resolve(st.downloadedPath);
    const expectedDir = path.resolve(updateManager.updatesDir) + path.sep;
    if (!resolved.toLowerCase().startsWith(expectedDir.toLowerCase()) || !/\.exe$/i.test(resolved)) {
      throw new Error('Blocked launching installer outside verified updates directory.');
    }
    const openErr = await shell.openPath(resolved);
    if (openErr) throw new Error(`Failed to launch installer: ${openErr}`);
    eventBus.log('info', 'updater', `Launched verified update installer: ${path.basename(resolved)}`);
    return { ok: true, launched: path.basename(resolved) };
  });

  handleTrusted('setup:cancel', async (_e, mode) => {
    await tunnelManager.cancelOnboarding(mode || null);
    eventBus.log('warn', 'setup', `Setup wizard cancelled (mode=${mode || 'none'}). setupComplete unchanged.`);
    return sanitizeConfigForRenderer(configStore.get());
  });

  handleTrusted('ui:copy', async (_e, text) => {
    await clipboard.writeText(String(text || ''));
    return true;
  });

  handleTrusted('ui:openExternal', async (_e, url) => {
    if (!isAllowedExternalUrl(url)) {
      eventBus.log('warn', 'security', `Blocked unsafe external URL: ${String(url).slice(0, 120)}`);
      throw new Error('Only valid HTTPS external URLs are permitted.');
    }
    await shell.openExternal(String(url).trim());
    return true;
  });

  // Persistent Session History & Recovery IPC
  handleTrusted('history:overview', async () => historyStore.getOverview());
  handleTrusted('history:listRuns', async (_e, limit) => historyStore.listRecentRuns(limit || 40));
  handleTrusted('history:getRunSummary', async (_e, runId) => historyStore.getRunSummary(runId));
  handleTrusted('history:getToolCalls', async (_e, filters) => historyStore.getToolCallHistory(filters || {}));
  handleTrusted('history:getToolCallDetail', async (_e, id) => historyStore.getToolCallDetail(id));
  handleTrusted('history:getInterrupted', async (_e, runId) => historyStore.getInterruptedOperations(runId || null));
  handleTrusted('history:generateBrief', async (_e, runId) => historyStore.generateRecoveryBrief(runId || null));
  handleTrusted('history:exportCsv', async (_e, filters) => {
    const res = historyStore.exportCsv(filters || {});
    eventBus.log('info', 'history', `Exported CSV (${res.rowCount} rows): ${res.fileName}`);
    return res;
  });
  handleTrusted('history:exportMarkdown', async (_e, payload) => {
    const res = historyStore.exportMarkdown(payload?.runId || null, payload?.filters || {});
    eventBus.log('info', 'history', `Exported Markdown (${res.rowCount} rows): ${res.fileName}`);
    return res;
  });
  handleTrusted('history:exportBrief', async (_e, runId) => {
    const res = historyStore.exportRecoveryBriefFile(runId || null);
    eventBus.log('info', 'history', `Exported Recovery Brief: ${res.fileName}`);
    return res;
  });
  handleTrusted('history:integrity', async () => historyStore.checkIntegrity());
  handleTrusted('history:backup', async () => {
    const res = historyStore.createBackup();
    eventBus.log('info', 'history', `SQLite backup created: ${res.fileName}`);
    return res;
  });
  handleTrusted('history:deleteRun', async (_e, runId) => historyStore.deleteRun(runId));
  handleTrusted('history:clearAll', async () => historyStore.clearAll());
  handleTrusted('history:openExportsDir', async () => {
    await shell.openPath(historyStore.exportsDir);
    return true;
  });
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  const userDataPath = app.getPath('userData');
  configStore = new ConfigStore(userDataPath);
  historyStore = new HistoryStore(userDataPath);
  oauthManager = new OAuthManager(userDataPath, configStore);
  const recovery = historyStore.markOrphanedAsInterrupted();
  const activeRunId = historyStore.startNewRun({
    clientName: 'desktop-app',
    transportProvider: configStore.get().preferredProvider || 'unconfigured',
    summary: `Super-Desktop-Remote v${APP_VERSION} session`,
  });
  mcpServer = new McpHttpServer(configStore, historyStore, oauthManager);
  tunnelManager = new TunnelManager(userDataPath);
  verificationEngine = new VerificationEngine({
    userDataPath,
    configStore,
    mcpServer,
    tunnelManager,
    oauthManager,
  });
  updateManager = new UpdateManager({
    currentVersion: APP_VERSION,
    userDataPath,
    onProgress: (st) => sendToUi('event:update_progress', st),
  });
  lifecycleManager = new LifecycleManager({
    configStore,
    mcpServer,
    tunnelManager,
    eventBus,
    maxRetries: 3,
  });

  wireEvents();
  registerIpc();
  createWindow();
  lifecycleManager.startHealthMonitor(60000);

  eventBus.log('info', 'app', `Super-Desktop-Remote v${APP_VERSION} started (run_id: ${activeRunId}).`);
  if (recovery.interruptedCalls > 0 || recovery.interruptedRuns > 0 || recovery.unknownProcesses > 0) {
    eventBus.log(
      'warn',
      'recovery',
      `Crash recovery marked ${recovery.interruptedCalls} tool call(s), ${recovery.interruptedRuns} run(s) INTERRUPTED, and ${recovery.unknownProcesses} process(es) UNKNOWN.`
    );
  }
  if (configStore.get().autoStartServer) {
    try {
      await mcpServer.start();
    } catch (err) {
      eventBus.log('error', 'server', `Auto-start failed: ${err.message}`);
    }
  }
});

// Bounded total shutdown budget across all stages (reserving HISTORY_RESERVE_MS for HistoryStore)
const TOTAL_SHUTDOWN_BUDGET_MS = 10000;
const HISTORY_RESERVE_MS = 2000;
const LIFECYCLE_BUDGET_MS = 500;
const TUNNEL_BUDGET_MS = 4500;
const MCP_BUDGET_MS = 3000;

/**
 * Runs a single shutdown stage with an explicit timeout observation guard.
 * NOTE: A JS timer does NOT cancel an underlying OS syscall; actual cancellation
 * happens only via `onTimeout` (e.g. aborting an AbortController / terminating tracked child processes).
 * Once expired, `guard.expired = true` guarantees any late promise settlement CANNOT mutate shutdown state.
 */
function runBoundedStage(label, fn, timeoutMs, { onTimeout = null, onLateSettle = null } = {}) {
  const startedAt = Date.now();
  const guard = { expired: false };
  const budget = Math.max(25, Number(timeoutMs) || 25);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = null; }
      resolve({ step: label, durationMs: Date.now() - startedAt, ...outcome });
    };

    let timer = setTimeout(() => {
      guard.expired = true;
      if (typeof onTimeout === 'function') {
        try { onTimeout(); } catch {}
      }
      finish({ status: 'timed_out', error: `${label} timed out after ${budget}ms` });
    }, budget);
    if (timer && typeof timer.unref === 'function') timer.unref();

    let p;
    try {
      p = Promise.resolve(fn(guard));
    } catch (err) {
      return finish({ status: 'failed', error: err?.message || String(err) });
    }

    p.then(
      (result) => {
        if (guard.expired) {
          if (typeof onLateSettle === 'function') {
            try { onLateSettle(null, result); } catch {}
          }
          return;
        }
        if (result && result.stopOk === false) {
          return finish({ status: 'failed', error: result.stopError || `${label} reported stopOk=false` });
        }
        finish({ status: 'succeeded', error: null, result });
      },
      (err) => {
        const msg = err?.message || String(err);
        if (guard.expired) {
          if (typeof onLateSettle === 'function') {
            try { onLateSettle(err, null); } catch {}
          }
          return;
        }
        finish({ status: 'failed', error: msg });
      }
    );
  });
}

let isQuitting = false;
let shutdownCompleted = false;
let lastShutdownReport = null;
app.on('before-quit', (event) => {
  if (shutdownCompleted) return;
  event.preventDefault();
  if (isQuitting) return;
  isQuitting = true;
  (async () => {
    const deadline = Date.now() + TOTAL_SHUTDOWN_BUDGET_MS;
    const stages = [];
    const safeRedact = (raw) => (typeof eventBus.redact === 'function' ? eventBus.redact(String(raw || '')) : String(raw || ''));
    const recordStage = (stage) => {
      if (stage.error) stage.error = safeRedact(stage.error);
      stages.push(stage);
      if (stage.status === 'failed' || stage.status === 'timed_out') {
        try { eventBus.log('error', 'shutdown', `${stage.step} ${stage.status}: ${stage.error}`); } catch {}
        console.error(`Shutdown cleanup error [${stage.step}]: ${stage.error}`);
      }
    };
    const onLate = (step) => (err) => {
      const detail = err ? safeRedact(err.message || String(err)) : 'resolved after timeout (state mutation ignored)';
      try { eventBus.log('warn', 'shutdown', `Late settlement ignored for timed-out stage ${step}: ${detail}`); } catch {}
    };
    const remainingFor = (capMs, reserveMs = 0) => Math.max(25, Math.min(capMs, deadline - Date.now() - reserveMs));

    try {
      if (lifecycleManager) {
        recordStage(await runBoundedStage(
          'lifecycleManager.stop',
          () => lifecycleManager.stop(),
          remainingFor(LIFECYCLE_BUDGET_MS, HISTORY_RESERVE_MS),
          { onLateSettle: onLate('lifecycleManager.stop') }
        ));
      }
      if (tunnelManager) {
        const tunnelAbort = new AbortController();
        const tunnelBudget = remainingFor(TUNNEL_BUDGET_MS, HISTORY_RESERVE_MS);
        recordStage(await runBoundedStage(
          'tunnelManager.stop',
          () => tunnelManager.stop(null, { signal: tunnelAbort.signal, timeoutMs: tunnelBudget }),
          tunnelBudget,
          {
            onTimeout: () => {
              tunnelAbort.abort();
              if (typeof tunnelManager.abortActiveCliProcesses === 'function') {
                tunnelManager.abortActiveCliProcesses();
              }
            },
            onLateSettle: onLate('tunnelManager.stop'),
          }
        ));
      }
      if (mcpServer) {
        const mcpBudget = remainingFor(MCP_BUDGET_MS, HISTORY_RESERVE_MS);
        recordStage(await runBoundedStage(
          'mcpServer.stop',
          () => mcpServer.stop({ timeoutMs: Math.max(100, mcpBudget - 300) }),
          mcpBudget,
          { onLateSettle: onLate('mcpServer.stop') }
        ));
      }
      if (historyStore) {
        const badCount = stages.filter((s) => s.status === 'failed' || s.status === 'timed_out').length;
        const timedOutCount = stages.filter((s) => s.status === 'timed_out').length;
        const historyBudget = Math.max(500, deadline - Date.now());
        recordStage(await runBoundedStage(
          'historyStore.close',
          () => {
            try {
              historyStore.finishCurrentRun(
                badCount === 0 ? 'COMPLETED' : 'INTERRUPTED',
                badCount === 0
                  ? 'Closed cleanly'
                  : `Closed with ${badCount} shutdown issue(s) (${timedOutCount} timed out)`
              );
            } finally {
              historyStore.close();
            }
          },
          historyBudget,
          { onLateSettle: onLate('historyStore.close') }
        ));
      }
    } finally {
      const failedStages = stages.filter((s) => s.status === 'failed').map((s) => s.step);
      const timedOutStages = stages.filter((s) => s.status === 'timed_out').map((s) => s.step);
      lastShutdownReport = {
        ok: failedStages.length === 0 && timedOutStages.length === 0,
        stages,
        failedStages,
        timedOutStages,
      };
      shutdownCompleted = true;
      app.exit(0);
    }
  })();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
