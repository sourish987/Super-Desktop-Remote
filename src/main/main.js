const path = require('path');
const { app, BrowserWindow, ipcMain, dialog, clipboard, shell } = require('electron');
const eventBus = require('./event-bus');
const { ConfigStore } = require('./config-store');
const { HistoryStore } = require('./history-store');
const McpHttpServer = require('./mcp-server');
const TunnelManager = require('./tunnel-manager');
const { TUNNEL_MODES, TUNNEL_STATES } = require('./tunnel-state-machine');
const { TOOL_DEFS, captureScreenInternal } = require('./tools');

let mainWindow = null;
let configStore = null;
let historyStore = null;
let mcpServer = null;
let tunnelManager = null;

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
    title: 'Super-Desktop-Remote v1.4.1',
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
  eventBus.on('tunnel_status', (status) => sendToUi('event:tunnel_status', status));
  eventBus.on('logs_cleared', () => sendToUi('event:logs_cleared', true));
  eventBus.on('tool_calls_cleared', () => sendToUi('event:tool_calls_cleared', true));
  eventBus.on('prereq_progress', (p) => sendToUi('event:prereq_progress', p));
}

function registerIpc() {
  ipcMain.handle('app:getState', async () => {
    const cfg = configStore.get();
    const prereqs = await tunnelManager.checkPrereqs(cfg.cloudflareNamed || {});
    const tailscale = await tunnelManager.getTailscaleInfo();
    const cloudflare = await tunnelManager.getCloudflareInfo();
    const cloudflareNamed = await tunnelManager.getCloudflareNamedInfo(cfg.cloudflareNamed || {});
    return {
      version: '1.4.1',
      config: cfg,
      server: mcpServer.getStatus(),
      tunnel: tunnelManager.getStatus(),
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

  ipcMain.handle('server:start', async () => mcpServer.start());
  ipcMain.handle('server:stop', async () => mcpServer.stop());

  ipcMain.handle('config:update', async (_e, patch) => {
    const updated = configStore.update(patch || {});
    eventBus.log('info', 'config', 'Updated settings / permissions.');
    return updated;
  });

  ipcMain.handle('config:regenToken', async () => {
    const updated = configStore.regenerateToken();
    eventBus.log('warn', 'auth', 'Regenerated MCP Bearer token.');
    return updated;
  });

  ipcMain.handle('config:addRoot', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory'],
      title: 'Select Allowed Root Folder',
    });
    if (res.canceled || !res.filePaths.length) return configStore.get();
    const chosen = res.filePaths[0];
    const current = configStore.get().allowedRoots || [];
    if (!current.includes(chosen)) {
      configStore.update({ allowedRoots: [...current, chosen] });
      eventBus.log('info', 'sandbox', `Added Allowed Root: ${chosen}`);
    }
    return configStore.get();
  });

  ipcMain.handle('config:removeRoot', async (_e, rootPath) => {
    const current = configStore.get().allowedRoots || [];
    configStore.update({ allowedRoots: current.filter((r) => r !== rootPath) });
    eventBus.log('info', 'sandbox', `Removed Allowed Root: ${rootPath}`);
    return configStore.get();
  });

  ipcMain.handle('logs:clear', async () => {
    eventBus.clearLogs();
    return true;
  });

  ipcMain.handle('tools:clear', async () => {
    eventBus.clearToolCalls();
    return true;
  });

  ipcMain.handle('tools:testScreenshot', async () => {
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

  ipcMain.handle('prereqs:check', async () => tunnelManager.checkPrereqs(configStore.get().cloudflareNamed || {}));
  ipcMain.handle('tailscale:info', async () => tunnelManager.getTailscaleInfo());
  ipcMain.handle('tailscale:install', async () => tunnelManager.installTailscale());
  ipcMain.handle('tailscale:login', async () => tunnelManager.openTailscaleLogin());

  ipcMain.handle('cloudflare:info', async () => tunnelManager.getCloudflareInfo());
  ipcMain.handle('cloudflare:install', async () => tunnelManager.installCloudflared());
  ipcMain.handle('cloudflareNamed:info', async () =>
    tunnelManager.getCloudflareNamedInfo(configStore.get().cloudflareNamed || {})
  );
  ipcMain.handle('cloudflareNamed:login', async () => tunnelManager.loginCloudflareNamed());
  ipcMain.handle('cloudflareNamed:configure', async (_e, payload) => {
    const port = mcpServer.running ? mcpServer.port : configStore.get().port || 8787;
    const saved = await tunnelManager.configureCloudflareNamed({
      tunnelName: payload?.tunnelName,
      hostname: payload?.hostname,
      port,
    });
    configStore.update({ cloudflareNamed: saved });
    return saved;
  });

  ipcMain.handle('tunnel:start', async (_e, provider) => {
    if (!provider) {
      throw new Error('Explicit tunnel mode is required (tailscale | cloudflare_named | cloudflare_quick).');
    }
    const mode = provider === 'cloudflare' ? TUNNEL_MODES.CLOUDFLARE_QUICK : provider;
    if (!mcpServer.running) {
      await mcpServer.start();
    }
    const cfg = configStore.get();
    configStore.update({ preferredProvider: mode });

    if (mode === TUNNEL_MODES.CLOUDFLARE_QUICK) {
      const prevUrl = cfg.lastCloudflareUrl || '';
      const status = await tunnelManager.startCloudflareQuick(
        mcpServer.port,
        cfg.authToken,
        cfg.requireAuth
      );
      if (status.mcpUrl) {
        const hist = Array.isArray(cfg.cloudflareHistory) ? cfg.cloudflareHistory : [];
        const updatedHist = [status.mcpUrl, ...hist.filter((u) => u !== status.mcpUrl)].slice(0, 6);
        configStore.update({
          lastCloudflareUrl: status.mcpUrl,
          cloudflareHistory: updatedHist,
        });
        status.urlChanged = !!prevUrl && prevUrl !== status.mcpUrl;
        status.previousUrl = prevUrl || null;
      }
      return status;
    }

    if (mode === TUNNEL_MODES.CLOUDFLARE_NAMED) {
      const namedCfg = cfg.cloudflareNamed || {};
      const status = await tunnelManager.startCloudflareNamed(
        namedCfg,
        mcpServer.port,
        cfg.authToken,
        cfg.requireAuth
      );
      return status;
    }

    if (mode === TUNNEL_MODES.TAILSCALE) {
      const status = await tunnelManager.startTailscaleFunnel(
        mcpServer.port,
        cfg.authToken,
        cfg.requireAuth
      );
      if (status.mcpUrl) {
        configStore.update({ permanentMcpUrl: status.mcpUrl });
      }
      return status;
    }

    throw new Error(`Unsupported tunnel provider: ${provider}`);
  });

  ipcMain.handle('tunnel:stop', async (_e, provider) => tunnelManager.stop(provider));

  ipcMain.handle('tunnel:testEndpoint', async (_e, payload) => {
    const cfg = configStore.get();
    const url = typeof payload === 'string' ? payload : payload?.url;
    const provider = typeof payload === 'object' && payload ? payload.provider : tunnelManager.activeProvider;
    const target = url || tunnelManager.getStatus().mcpUrl || mcpServer.getStatus().localUrl;
    return tunnelManager.testMcpEndpoint(target, cfg.authToken, cfg.requireAuth, provider);
  });

  ipcMain.handle('setup:complete', async (_e, mode) => {
    const targetMode = mode === 'cloudflare' ? TUNNEL_MODES.CLOUDFLARE_QUICK : mode;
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
    });
    eventBus.log('info', 'setup', `Guided setup completed and verified READY for mode: ${targetMode}`);
    return updated;
  });

  ipcMain.handle('setup:cancel', async (_e, mode) => {
    await tunnelManager.cancelOnboarding(mode || null);
    eventBus.log('warn', 'setup', `Setup wizard cancelled (mode=${mode || 'none'}). setupComplete unchanged.`);
    return configStore.get();
  });

  ipcMain.handle('ui:copy', async (_e, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  ipcMain.handle('ui:openExternal', async (_e, url) => {
    await shell.openExternal(String(url));
    return true;
  });

  // Persistent Session History & Recovery IPC
  ipcMain.handle('history:overview', async () => historyStore.getOverview());
  ipcMain.handle('history:listRuns', async (_e, limit) => historyStore.listRecentRuns(limit || 40));
  ipcMain.handle('history:getRunSummary', async (_e, runId) => historyStore.getRunSummary(runId));
  ipcMain.handle('history:getToolCalls', async (_e, filters) => historyStore.getToolCallHistory(filters || {}));
  ipcMain.handle('history:getToolCallDetail', async (_e, id) => historyStore.getToolCallDetail(id));
  ipcMain.handle('history:getInterrupted', async (_e, runId) => historyStore.getInterruptedOperations(runId || null));
  ipcMain.handle('history:generateBrief', async (_e, runId) => historyStore.generateRecoveryBrief(runId || null));
  ipcMain.handle('history:exportCsv', async (_e, filters) => {
    const res = historyStore.exportCsv(filters || {});
    eventBus.log('info', 'history', `Exported CSV (${res.rowCount} rows): ${res.fileName}`);
    return res;
  });
  ipcMain.handle('history:exportMarkdown', async (_e, payload) => {
    const res = historyStore.exportMarkdown(payload?.runId || null, payload?.filters || {});
    eventBus.log('info', 'history', `Exported Markdown (${res.rowCount} rows): ${res.fileName}`);
    return res;
  });
  ipcMain.handle('history:exportBrief', async (_e, runId) => {
    const res = historyStore.exportRecoveryBriefFile(runId || null);
    eventBus.log('info', 'history', `Exported Recovery Brief: ${res.fileName}`);
    return res;
  });
  ipcMain.handle('history:integrity', async () => historyStore.checkIntegrity());
  ipcMain.handle('history:backup', async () => {
    const res = historyStore.createBackup();
    eventBus.log('info', 'history', `SQLite backup created: ${res.fileName}`);
    return res;
  });
  ipcMain.handle('history:deleteRun', async (_e, runId) => historyStore.deleteRun(runId));
  ipcMain.handle('history:clearAll', async () => historyStore.clearAll());
  ipcMain.handle('history:openExportsDir', async () => {
    await shell.openPath(historyStore.exportsDir);
    return true;
  });
}

app.whenReady().then(async () => {
  const userDataPath = app.getPath('userData');
  configStore = new ConfigStore(userDataPath);
  historyStore = new HistoryStore(userDataPath);
  const recovery = historyStore.markOrphanedAsInterrupted();
  const activeRunId = historyStore.startNewRun({
    clientName: 'desktop-app',
    transportProvider: configStore.get().preferredProvider || 'unconfigured',
    summary: 'Super-Desktop-Remote v1.4.1 session',
  });
  mcpServer = new McpHttpServer(configStore, historyStore);
  tunnelManager = new TunnelManager(userDataPath);

  wireEvents();
  registerIpc();
  createWindow();

  eventBus.log('info', 'app', `Super-Desktop-Remote v1.4.1 started (run_id: ${activeRunId}).`);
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

let isQuitting = false;
app.on('before-quit', (event) => {
  if (isQuitting) return;
  event.preventDefault();
  isQuitting = true;
  (async () => {
    try {
      if (tunnelManager) await tunnelManager.stopCloudflare();
      if (mcpServer) await mcpServer.stop();
      if (historyStore) {
        historyStore.finishCurrentRun('COMPLETED', 'Closed cleanly');
        historyStore.close();
      }
    } catch (err) {
      console.error('Shutdown cleanup error:', err);
    } finally {
      app.exit(0);
    }
  })();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
