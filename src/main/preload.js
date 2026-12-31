const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sdr', {
  getState: () => ipcRenderer.invoke('app:getState'),
  startServer: () => ipcRenderer.invoke('server:start'),
  stopServer: () => ipcRenderer.invoke('server:stop'),
  updateConfig: (patch) => ipcRenderer.invoke('config:update', patch),
  regenerateToken: () => ipcRenderer.invoke('config:regenToken'),
  addAllowedRoot: () => ipcRenderer.invoke('config:addRoot'),
  removeAllowedRoot: (rootPath) => ipcRenderer.invoke('config:removeRoot', rootPath),
  clearLogs: () => ipcRenderer.invoke('logs:clear'),
  clearToolCalls: () => ipcRenderer.invoke('tools:clear'),
  testScreenshot: () => ipcRenderer.invoke('tools:testScreenshot'),
  checkPrereqs: () => ipcRenderer.invoke('prereqs:check'),
  getTailscaleInfo: () => ipcRenderer.invoke('tailscale:info'),
  installTailscale: () => ipcRenderer.invoke('tailscale:install'),
  tailscaleLogin: () => ipcRenderer.invoke('tailscale:login'),
  startTunnel: () => ipcRenderer.invoke('tunnel:start'),
  stopTunnel: () => ipcRenderer.invoke('tunnel:stop'),
  completeSetup: () => ipcRenderer.invoke('setup:complete'),
  copyText: (text) => ipcRenderer.invoke('ui:copy', text),
  openExternal: (url) => ipcRenderer.invoke('ui:openExternal', url),
  onEvent: (channel, cb) => {
    const allowed = [
      'event:log',
      'event:tool_call',
      'event:stats',
      'event:server_status',
      'event:tunnel_status',
      'event:logs_cleared',
      'event:tool_calls_cleared',
    ];
    if (!allowed.includes(channel)) return () => {};
    const handler = (_e, data) => cb(data);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
});
