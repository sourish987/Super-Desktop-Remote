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
  getCloudflareInfo: () => ipcRenderer.invoke('cloudflare:info'),
  installCloudflared: () => ipcRenderer.invoke('cloudflare:install'),
  startTunnel: (provider) => ipcRenderer.invoke('tunnel:start', provider),
  stopTunnel: (provider) => ipcRenderer.invoke('tunnel:stop', provider),
  testEndpoint: (url) => ipcRenderer.invoke('tunnel:testEndpoint', url),
  completeSetup: () => ipcRenderer.invoke('setup:complete'),
  copyText: (text) => ipcRenderer.invoke('ui:copy', text),
  openExternal: (url) => ipcRenderer.invoke('ui:openExternal', url),
  historyOverview: () => ipcRenderer.invoke('history:overview'),
  historyListRuns: (limit) => ipcRenderer.invoke('history:listRuns', limit),
  historyGetRunSummary: (runId) => ipcRenderer.invoke('history:getRunSummary', runId),
  historyGetToolCalls: (filters) => ipcRenderer.invoke('history:getToolCalls', filters),
  historyGetToolCallDetail: (id) => ipcRenderer.invoke('history:getToolCallDetail', id),
  historyGetInterrupted: (runId) => ipcRenderer.invoke('history:getInterrupted', runId),
  historyGenerateBrief: (runId) => ipcRenderer.invoke('history:generateBrief', runId),
  historyExportCsv: (filters) => ipcRenderer.invoke('history:exportCsv', filters),
  historyExportMarkdown: (payload) => ipcRenderer.invoke('history:exportMarkdown', payload),
  historyExportBrief: (runId) => ipcRenderer.invoke('history:exportBrief', runId),
  historyCheckIntegrity: () => ipcRenderer.invoke('history:integrity'),
  historyCreateBackup: () => ipcRenderer.invoke('history:backup'),
  historyDeleteRun: (runId) => ipcRenderer.invoke('history:deleteRun', runId),
  historyClearAll: () => ipcRenderer.invoke('history:clearAll'),
  historyOpenExportsDir: () => ipcRenderer.invoke('history:openExportsDir'),
  onEvent: (channel, cb) => {
    const allowed = [
      'event:log',
      'event:tool_call',
      'event:stats',
      'event:server_status',
      'event:tunnel_status',
      'event:logs_cleared',
      'event:tool_calls_cleared',
      'event:prereq_progress',
    ];
    if (!allowed.includes(channel)) return () => {};
    const handler = (_e, data) => cb(data);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
});
