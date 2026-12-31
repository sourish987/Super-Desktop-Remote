const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const { exec, spawn } = require('child_process');
const eventBus = require('./event-bus');

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const MAX_DOWNLOAD_BYTES = 150 * 1024 * 1024;

function execPromise(cmd, timeout = 12000) {
  return new Promise((resolve) => {
    exec(cmd, { windowsHide: true, timeout }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: (stdout || '').trim(),
        stderr: (stderr || '').trim(),
      });
    });
  });
}

function httpRequestJson(targetUrl, method = 'GET', bodyObj = null, headers = {}, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let urlObj;
    try {
      urlObj = new URL(targetUrl);
    } catch (err) {
      return reject(err);
    }
    const lib = urlObj.protocol === 'https:' ? https : http;
    const payload = bodyObj ? JSON.stringify(bodyObj) : null;
    const reqHeaders = { ...headers };
    if (payload) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = lib.request(
      urlObj,
      { method, headers: reqHeaders, timeout: timeoutMs },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {}
          resolve({ status: res.statusCode, text, json });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

class TunnelManager {
  constructor(userDataPath) {
    this.binDir = path.join(userDataPath, 'bin');
    this.localCloudflared = path.join(this.binDir, 'cloudflared.exe');
    this.activeProvider = null; // 'tailscale' | 'cloudflare' | null
    this.publicUrl = null;
    this.running = false;
    this.cfProc = null;
    this.cfState = 'stopped'; // stopped | starting | validating | connected | warning | failed
    this.lastValidation = null;
  }

  getStatus() {
    const mcpUrl = this.publicUrl ? `${this.publicUrl.replace(/\/+$/, '')}/mcp` : null;
    return {
      running: this.running,
      provider: this.activeProvider,
      publicUrl: this.publicUrl,
      mcpUrl,
      cfState: this.cfState,
      lastValidation: this.lastValidation,
      temporary: this.activeProvider === 'cloudflare',
    };
  }

  /* ================= TAILSCALE PROVIDER (PRIMARY / PERSISTENT) ================= */
  async resolveTailscale() {
    const res = await execPromise('where.exe tailscale.exe', 5000);
    if (res.ok && res.stdout) return res.stdout.split(/\r?\n/)[0].trim();
    const stdPath = 'C:\\Program Files\\Tailscale\\tailscale.exe';
    if (fs.existsSync(stdPath)) return stdPath;
    return null;
  }

  async getTailscaleInfo() {
    const tsPath = await this.resolveTailscale();
    if (!tsPath) {
      return {
        installed: false,
        loggedIn: false,
        dnsName: null,
        funnelActive: false,
        mcpUrl: null,
      };
    }

    const statusRes = await execPromise(`"${tsPath}" status --json`, 6000);
    let loggedIn = false;
    let dnsName = null;
    if (statusRes.ok && statusRes.stdout) {
      try {
        const data = JSON.parse(statusRes.stdout);
        loggedIn = data.BackendState === 'Running';
        if (data.Self && data.Self.DNSName) {
          dnsName = String(data.Self.DNSName).replace(/\.$/, '');
        }
      } catch {}
    }

    const funnelRes = await execPromise(`"${tsPath}" funnel status`, 6000);
    const funnelActive = funnelRes.ok && /Funnel on/i.test(funnelRes.stdout);
    const mcpUrl = dnsName ? `https://${dnsName}/mcp` : null;

    if (funnelActive && dnsName && this.activeProvider !== 'cloudflare') {
      this.activeProvider = 'tailscale';
      this.running = true;
      this.publicUrl = `https://${dnsName}`;
    } else if (!funnelActive && this.activeProvider === 'tailscale') {
      this.running = false;
    }

    return { installed: true, path: tsPath, loggedIn, dnsName, funnelActive, mcpUrl };
  }

  async installTailscale() {
    eventBus.log('info', 'tailscale', 'Launching Tailscale installer via winget...');
    const cmd = `Start-Process powershell.exe -ArgumentList '-NoExit','-Command','Write-Host "Installing Tailscale (Primary Permanent HTTPS Bridge)..." -ForegroundColor Cyan; winget install --id Tailscale.Tailscale -e --accept-package-agreements --accept-source-agreements'`;
    return execPromise(`powershell.exe -NoProfile -Command "${cmd}"`, 10000);
  }

  async openTailscaleLogin() {
    const tsPath = await this.resolveTailscale();
    if (!tsPath) throw new Error('Tailscale is not installed yet.');
    eventBus.log('info', 'tailscale', 'Opening Tailscale sign-in flow in browser...');
    const cmd = `Start-Process powershell.exe -ArgumentList '-NoExit','-Command','Write-Host "Sign in with your free Google/GitHub/Microsoft account in the browser..." -ForegroundColor Cyan; & "${tsPath}" up'`;
    return execPromise(`powershell.exe -NoProfile -Command "${cmd}"`, 10000);
  }

  async startTailscaleFunnel(port) {
    await this.stopCloudflare();
    const ts = await this.getTailscaleInfo();
    if (!ts.installed) throw new Error('Tailscale is not installed yet.');
    if (!ts.loggedIn || !ts.dnsName) throw new Error('Please sign in to Tailscale first.');

    eventBus.log('info', 'tailscale', `Activating permanent Tailscale Funnel -> http://127.0.0.1:${port}`);
    const res = await execPromise(`"${ts.path}" funnel --bg ${Number(port)}`, 15000);
    if (!res.ok) {
      const msg = res.stderr || res.stdout || 'Tailscale Funnel could not start.';
      eventBus.log('error', 'tailscale', `Funnel activation failed: ${msg}`);
      throw new Error(msg);
    }

    this.activeProvider = 'tailscale';
    this.running = true;
    this.publicUrl = `https://${ts.dnsName}`;
    eventBus.log('info', 'tailscale', `Permanent HTTPS MCP URL active: ${this.publicUrl}/mcp`);
    eventBus.emit('tunnel_status', this.getStatus());
    return this.getStatus();
  }

  async stopTailscaleFunnel() {
    const tsPath = await this.resolveTailscale();
    if (tsPath) {
      await execPromise(`"${tsPath}" funnel --https=443 off`, 8000);
    }
    if (this.activeProvider === 'tailscale') {
      this.running = false;
      this.activeProvider = null;
      this.publicUrl = null;
    }
    eventBus.log('info', 'tailscale', 'Tailscale Funnel disabled.');
    eventBus.emit('tunnel_status', this.getStatus());
    return this.getStatus();
  }

  /* ================= CLOUDFLARE PROVIDER (SECONDARY / TEMPORARY) ================= */
  async resolveCloudflared() {
    if (fs.existsSync(this.localCloudflared)) return this.localCloudflared;
    const res = await execPromise('where.exe cloudflared.exe', 5000);
    if (res.ok && res.stdout) return res.stdout.split(/\r?\n/)[0].trim();
    return null;
  }

  async getCloudflareInfo() {
    const cfPath = await this.resolveCloudflared();
    if (!cfPath) return { installed: false, path: '', version: 'Not installed' };
    const ver = await execPromise(`"${cfPath}" --version`, 5000);
    return {
      installed: true,
      path: cfPath,
      version: (ver.stdout || '').split(/\r?\n/)[0] || 'Installed',
    };
  }

  async fetchExpectedCloudflaredSha256() {
    const apiUrl = 'https://api.github.com/repos/cloudflare/cloudflared/releases/latest';
    const res = await httpRequestJson(
      apiUrl,
      'GET',
      null,
      { 'User-Agent': 'Super-Desktop-Remote/1.3.0', Accept: 'application/vnd.github+json' },
      12000
    );
    if (res.status !== 200 || !Array.isArray(res.json?.assets)) {
      throw new Error(`Could not fetch cloudflared release metadata (HTTP ${res.status}).`);
    }
    const asset = res.json.assets.find((a) => a.name === 'cloudflared-windows-amd64.exe');
    if (!asset || !asset.browser_download_url) {
      throw new Error('cloudflared-windows-amd64.exe not found in latest release metadata.');
    }
    const digestStr = String(asset.digest || '');
    const m = digestStr.match(/^sha256:([a-f0-9]{64})$/i);
    if (!m) {
      throw new Error('Release metadata did not include a SHA-256 digest for cloudflared-windows-amd64.exe.');
    }
    return {
      downloadUrl: asset.browser_download_url,
      expectedSha256: m[1].toLowerCase(),
      expectedSize: Number(asset.size || 0),
    };
  }

  computeFileSha256(filePath) {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const rs = fs.createReadStream(filePath);
      rs.on('data', (d) => hash.update(d));
      rs.on('error', reject);
      rs.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    });
  }

  async installCloudflared() {
    fs.mkdirSync(this.binDir, { recursive: true });
    const tmpPath = this.localCloudflared + '.download';
    eventBus.log('info', 'cloudflare', 'Fetching official cloudflared release metadata & SHA-256 digest...');
    eventBus.emit('prereq_progress', { id: 'cloudflared', percent: 2, status: 'Checking SHA-256 metadata...' });

    const { downloadUrl: initialUrl, expectedSha256, expectedSize } =
      await this.fetchExpectedCloudflaredSha256();
    if (expectedSize > MAX_DOWNLOAD_BYTES) {
      throw new Error(`Expected binary size (${expectedSize}) exceeds safety limit.`);
    }

    eventBus.log('info', 'cloudflare', `Downloading cloudflared-windows-amd64.exe (expected sha256: ${expectedSha256.slice(0, 12)}...)`);

    return new Promise((resolve, reject) => {
      const failCleanup = (err) => {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
        reject(err);
      };

      const downloadUrl = (targetUrl, redirects = 0) => {
        if (redirects > 6) return failCleanup(new Error('Too many redirects downloading cloudflared.'));
        let parsed;
        try {
          parsed = new URL(targetUrl);
        } catch (err) {
          return failCleanup(err);
        }
        if (parsed.protocol !== 'https:') {
          return failCleanup(new Error(`Refusing insecure redirect protocol: ${parsed.protocol}`));
        }
        if (!ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())) {
          return failCleanup(new Error(`Refusing redirect to untrusted host: ${parsed.hostname}`));
        }

        const req = https.get(
          targetUrl,
          { headers: { 'User-Agent': 'Super-Desktop-Remote/1.3.0' }, timeout: 30000 },
          (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
              res.resume();
              return downloadUrl(res.headers.location, redirects + 1);
            }
            if (res.statusCode !== 200) {
              res.resume();
              return failCleanup(new Error(`HTTP ${res.statusCode} downloading cloudflared`));
            }
            const total = Number(res.headers['content-length'] || expectedSize || 0);
            if (total > MAX_DOWNLOAD_BYTES) {
              res.destroy();
              return failCleanup(new Error(`Download too large (${total} bytes).`));
            }
            let received = 0;
            const out = fs.createWriteStream(tmpPath);
            res.on('data', (chunk) => {
              received += chunk.length;
              if (received > MAX_DOWNLOAD_BYTES) {
                res.destroy();
                out.destroy();
                return failCleanup(new Error('Download exceeded maximum allowed size.'));
              }
              if (total > 0) {
                const pct = Math.min(95, Math.round((received / total) * 95));
                eventBus.emit('prereq_progress', {
                  id: 'cloudflared',
                  percent: pct,
                  status: `${(received / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB`,
                });
              }
            });
            res.pipe(out);
            out.on('finish', () => {
              out.close(async () => {
                try {
                  eventBus.emit('prereq_progress', { id: 'cloudflared', percent: 97, status: 'Verifying SHA-256...' });
                  const actualSha = await this.computeFileSha256(tmpPath);
                  if (actualSha !== expectedSha256) {
                    return failCleanup(
                      new Error(`SHA-256 verification failed! Expected ${expectedSha256}, got ${actualSha}`)
                    );
                  }
                  fs.renameSync(tmpPath, this.localCloudflared);
                  eventBus.log('info', 'cloudflare', `Verified & installed cloudflared (sha256: ${actualSha.slice(0, 12)}...)`);
                  eventBus.emit('prereq_progress', {
                    id: 'cloudflared',
                    percent: 100,
                    status: 'Installed & SHA-256 Verified',
                  });
                  resolve({ ok: true, path: this.localCloudflared, sha256: actualSha });
                } catch (err) {
                  failCleanup(err);
                }
              });
            });
            out.on('error', failCleanup);
          }
        );
        req.on('timeout', () => req.destroy(new Error('cloudflared download timed out.')));
        req.on('error', failCleanup);
      };
      downloadUrl(initialUrl);
    });
  }

  async testMcpEndpoint(mcpUrl, authToken, requireAuth = true) {
    const cleanMcp = String(mcpUrl || '').trim();
    const healthUrl = cleanMcp.replace(/\/mcp\/?$/i, '/health');
    const authHeaders = requireAuth && authToken ? { Authorization: `Bearer ${authToken}` } : {};
    const report = {
      url: cleanMcp,
      ts: new Date().toISOString(),
      healthOk: false,
      initializeOk: false,
      toolsListOk: false,
      toolsCount: 0,
      sseNote: 'Cloudflare Quick Tunnel does not support SSE streams; POST JSON-RPC mode is used.',
      error: null,
    };

    try {
      const h = await httpRequestJson(healthUrl, 'GET', null, {}, 8000);
      report.healthOk = h.status === 200 && !!h.json?.ok;

      const initRes = await httpRequestJson(
        cleanMcp,
        'POST',
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26', clientInfo: { name: 'sdr-selftest', version: '1.1.0' } },
        },
        authHeaders,
        10000
      );
      report.initializeOk = initRes.status === 200 && !!initRes.json?.result?.serverInfo;

      const listRes = await httpRequestJson(
        cleanMcp,
        'POST',
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        authHeaders,
        10000
      );
      if (listRes.status === 200 && Array.isArray(listRes.json?.result?.tools)) {
        report.toolsListOk = true;
        report.toolsCount = listRes.json.result.tools.length;
      }
      if (!report.healthOk || !report.initializeOk || !report.toolsListOk) {
        report.error = `health=${report.healthOk} init=${report.initializeOk} tools=${report.toolsListOk}`;
      }
    } catch (err) {
      report.error = err.message;
    }

    this.lastValidation = report;
    return report;
  }

  async startCloudflareQuick(port, authToken, requireAuth = true) {
    await this.stopCloudflare();
    const cfPath = await this.resolveCloudflared();
    if (!cfPath) {
      throw new Error('cloudflared.exe is not installed yet. Click "Install cloudflared" first.');
    }

    this.activeProvider = 'cloudflare';
    this.cfState = 'starting';
    this.publicUrl = null;
    this.running = true;
    eventBus.emit('tunnel_status', this.getStatus());
    eventBus.log('info', 'cloudflare', `Starting Quick Tunnel -> http://127.0.0.1:${port}`);

    return new Promise((resolve, reject) => {
      let proc;
      try {
        proc = spawn(
          cfPath,
          ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'],
          { windowsHide: true }
        );
      } catch (err) {
        this.cfState = 'failed';
        this.running = false;
        this.publicUrl = null;
        eventBus.emit('tunnel_status', this.getStatus());
        return reject(new Error(`Failed to spawn cloudflared: ${err.message}`));
      }
      this.cfProc = proc;
      let resolved = false;
      const lineBuffers = { stdout: '', stderr: '' };

      const processLine = (raw) => {
        const line = raw.trim();
        if (!line) return;
        eventBus.log('info', 'cloudflare', line);
        const match = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (match && !this.publicUrl) {
          this.publicUrl = match[0];
          this.cfState = 'validating';
          eventBus.emit('tunnel_status', this.getStatus());

          setTimeout(async () => {
            const mcpUrl = `${this.publicUrl}/mcp`;
            const check = await this.testMcpEndpoint(mcpUrl, authToken, requireAuth);
            if (check.healthOk && check.initializeOk && check.toolsListOk) {
              this.cfState = 'connected';
              eventBus.log('info', 'cloudflare', `Quick Tunnel validated: ${mcpUrl} (${check.toolsCount} tools)`);
            } else {
              this.cfState = 'warning';
              eventBus.log('warn', 'cloudflare', `Quick Tunnel started but validation incomplete: ${check.error}`);
            }
            eventBus.emit('tunnel_status', this.getStatus());
            if (!resolved) {
              resolved = true;
              resolve(this.getStatus());
            }
          }, 1800);
        }
      };

      const makeStreamHandler = (streamName) => (buf) => {
        lineBuffers[streamName] += buf.toString('utf8');
        const parts = lineBuffers[streamName].split(/\r?\n/);
        lineBuffers[streamName] = parts.pop() || '';
        for (const line of parts) processLine(line);
      };

      proc.stdout.on('data', makeStreamHandler('stdout'));
      proc.stderr.on('data', makeStreamHandler('stderr'));

      proc.on('error', (err) => {
        eventBus.log('error', 'cloudflare', `cloudflared process error: ${err.message}`);
        this.cfProc = null;
        if (this.activeProvider === 'cloudflare') {
          this.running = false;
          this.publicUrl = null;
          this.cfState = 'failed';
          eventBus.emit('tunnel_status', this.getStatus());
        }
        if (!resolved) {
          resolved = true;
          reject(new Error(`cloudflared error: ${err.message}`));
        }
      });

      proc.on('close', (code) => {
        if (lineBuffers.stdout) processLine(lineBuffers.stdout);
        if (lineBuffers.stderr) processLine(lineBuffers.stderr);
        eventBus.log('warn', 'cloudflare', `cloudflared exited with code ${code}`);
        this.cfProc = null;
        if (this.activeProvider === 'cloudflare') {
          this.running = false;
          this.publicUrl = null;
          this.cfState = code === 0 ? 'stopped' : 'failed';
          eventBus.emit('tunnel_status', this.getStatus());
        }
        if (!resolved) {
          resolved = true;
          reject(new Error(`cloudflared exited before generating a URL (code ${code}).`));
        }
      });

      setTimeout(() => {
        if (!resolved) {
          resolved = true;
          this.cfState = this.publicUrl ? 'warning' : 'failed';
          eventBus.emit('tunnel_status', this.getStatus());
          resolve(this.getStatus());
        }
      }, 18000);
    });
  }

  async stopCloudflare() {
    if (this.cfProc) {
      const pid = this.cfProc.pid;
      try {
        this.cfProc.kill();
      } catch {}
      if (process.platform === 'win32' && pid) {
        await execPromise(`taskkill /PID ${Number(pid)} /T /F`, 4000);
      }
      this.cfProc = null;
    }
    this.cfState = 'stopped';
    if (this.activeProvider === 'cloudflare') {
      this.running = false;
      this.activeProvider = null;
      this.publicUrl = null;
    }
    eventBus.emit('tunnel_status', this.getStatus());
    return this.getStatus();
  }

  async stop(provider = null) {
    if (provider === 'cloudflare') return this.stopCloudflare();
    if (provider === 'tailscale') return this.stopTailscaleFunnel();
    if (this.activeProvider === 'cloudflare') return this.stopCloudflare();
    return this.stopTailscaleFunnel();
  }

  async checkPrereqs() {
    const ts = await this.getTailscaleInfo();
    const cf = await this.getCloudflareInfo();
    return [
      {
        id: 'core_runtime',
        name: 'Core MCP Engine (Bundled)',
        status: 'ready',
        version: `Electron ${process.versions.electron} / Node ${process.versions.node}`,
        note: 'Built directly inside Super-Desktop-Remote.',
      },
      {
        id: 'screen_capture',
        name: 'Native Windows Screen Capture (Bundled)',
        status: 'ready',
        version: 'Built-in desktopCapturer',
        note: 'Returns live desktop/window screenshots in chat.',
      },
      {
        id: 'tailscale',
        name: 'Tailscale Funnel (Primary · Persistent)',
        status: ts.installed ? (ts.loggedIn ? 'ready' : 'signin') : 'missing',
        version: ts.installed ? (ts.loggedIn ? `Connected (${ts.dnsName})` : 'Sign in required') : 'Not installed',
        note: 'Recommended for daily use — permanent HTTPS URL across restarts.',
      },
      {
        id: 'cloudflared',
        name: 'Cloudflare Quick Tunnel (Secondary · Temporary)',
        status: cf.installed ? 'ready' : 'missing',
        version: cf.version,
        note: 'Experimental / JSON-only mode. Generates a new temporary URL per session.',
      },
    ];
  }
}

module.exports = TunnelManager;
