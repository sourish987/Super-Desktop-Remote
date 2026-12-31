const path = require('path');
const { app, BrowserWindow, ipcMain, dialog, clipboard, shell } = require('electron');
const eventBus = require('./event-bus');
const { ConfigStore } = require('./config-store');
const McpHttpServer = require('./mcp-server');
const TunnelManager = require('./tunnel-manager');
const { TOOL_DEFS, captureScreenInternal } = require('./tools');

let mainWindow = null;
let configStore = null;
let mcpServer = null;
let tunnelManager = null;

function sendToUi(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 980,
    minHeight: 680,
    title: 'Super-Desktop-Remote',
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
}

function registerIpc() {
  ipcMain.handle('app:getState', async () => {
    const prereqs = await tunnelManager.checkPrereqs();
    const tailscale = await tunnelManager.getTailscaleInfo();
    return {
      config: configStore.get(),
      server: mcpServer.getStatus(),
      tunnel: tunnelManager.getStatus(),
      tailscale,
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

  ipcMain.handle('prereqs:check', async () => tunnelManager.checkPrereqs());
  ipcMain.handle('tailscale:info', async () => tunnelManager.getTailscaleInfo());
  ipcMain.handle('tailscale:install', async () => tunnelManager.installTailscale());
  ipcMain.handle('tailscale:login', async () => tunnelManager.openTailscaleLogin());

  ipcMain.handle('tunnel:start', async () => {
    if (!mcpServer.running) {
      await mcpServer.start();
    }
    const status = await tunnelManager.startFunnel(mcpServer.port);
    if (status.mcpUrl) {
      configStore.update({ permanentMcpUrl: status.mcpUrl });
    }
    return status;
  });

  ipcMain.handle('tunnel:stop', async () => tunnelManager.stop());

  ipcMain.handle('setup:complete', async () => {
    const updated = configStore.update({ setupComplete: true });
    eventBus.log('info', 'setup', 'Guided setup completed.');
    return updated;
  });

  ipcMain.handle('ui:copy', async (_e, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  ipcMain.handle('ui:openExternal', async (_e, url) => {
    await shell.openExternal(String(url));
    return true;
  });
}

app.whenReady().then(async () => {
  const userDataPath = app.getPath('userData');
  configStore = new ConfigStore(userDataPath);
  mcpServer = new McpHttpServer(configStore);
  tunnelManager = new TunnelManager();

  wireEvents();
  registerIpc();
  createWindow();

  eventBus.log('info', 'app', 'Super-Desktop-Remote v1.0.0 started.');
  if (configStore.get().autoStartServer) {
    try {
      await mcpServer.start();
    } catch (err) {
      eventBus.log('error', 'server', `Auto-start failed: ${err.message}`);
    }
  }
});

app.on('before-quit', async () => {
  if (mcpServer) await mcpServer.stop();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
