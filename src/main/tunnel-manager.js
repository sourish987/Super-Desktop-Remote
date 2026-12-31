const fs = require('fs');
const { exec } = require('child_process');
const eventBus = require('./event-bus');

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

class TunnelManager {
  constructor() {
    this.publicUrl = null;
    this.running = false;
  }

  getStatus() {
    return {
      running: this.running,
      mode: 'tailscale',
      publicUrl: this.publicUrl,
      mcpUrl: this.publicUrl ? `${this.publicUrl.replace(/\/+$/, '')}/mcp` : null,
    };
  }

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

    if (funnelActive && dnsName) {
      this.running = true;
      this.publicUrl = `https://${dnsName}`;
    } else if (!funnelActive) {
      this.running = false;
    }

    return {
      installed: true,
      path: tsPath,
      loggedIn,
      dnsName,
      funnelActive,
      mcpUrl,
    };
  }

  async checkPrereqs() {
    const ts = await this.getTailscaleInfo();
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
        name: 'Tailscale Permanent HTTPS Bridge',
        status: ts.installed ? (ts.loggedIn ? 'ready' : 'signin') : 'missing',
        version: ts.installed
          ? ts.loggedIn
            ? `Connected (${ts.dnsName})`
            : 'Installed — Sign in required'
          : 'Not installed',
        note: 'Free forever · Zero domain purchase · Permanent HTTPS URL across reboots.',
      },
    ];
  }

  async installTailscale() {
    eventBus.log('info', 'setup', 'Launching Tailscale installer via winget...');
    const cmd = `Start-Process powershell.exe -ArgumentList '-NoExit','-Command','Write-Host "Installing Tailscale (Free Permanent HTTPS Bridge)..." -ForegroundColor Cyan; winget install --id Tailscale.Tailscale -e --accept-package-agreements --accept-source-agreements'`;
    return execPromise(`powershell.exe -NoProfile -Command "${cmd}"`, 10000);
  }

  async openTailscaleLogin() {
    const tsPath = await this.resolveTailscale();
    if (!tsPath) throw new Error('Tailscale is not installed yet.');
    eventBus.log('info', 'setup', 'Opening Tailscale sign-in flow in browser...');
    const cmd = `Start-Process powershell.exe -ArgumentList '-NoExit','-Command','Write-Host "Sign in with your free Google/GitHub/Microsoft account in the browser..." -ForegroundColor Cyan; & "${tsPath}" up'`;
    return execPromise(`powershell.exe -NoProfile -Command "${cmd}"`, 10000);
  }

  async startFunnel(port) {
    const ts = await this.getTailscaleInfo();
    if (!ts.installed) {
      throw new Error('Tailscale is not installed yet. Complete Step 2 first.');
    }
    if (!ts.loggedIn || !ts.dnsName) {
      throw new Error('Please sign in to Tailscale first (Step 3).');
    }

    eventBus.log('info', 'tunnel', `Activating permanent Tailscale Funnel -> http://127.0.0.1:${port}`);
    const res = await execPromise(`"${ts.path}" funnel --bg ${Number(port)}`, 15000);
    if (!res.ok) {
      const msg = res.stderr || res.stdout || 'Tailscale Funnel could not start.';
      eventBus.log('error', 'tunnel', `Funnel activation failed: ${msg}`);
      throw new Error(msg);
    }

    this.running = true;
    this.publicUrl = `https://${ts.dnsName}`;
    eventBus.log('info', 'tunnel', `Permanent HTTPS MCP URL active: ${this.publicUrl}/mcp`);
    eventBus.emit('tunnel_status', this.getStatus());
    return this.getStatus();
  }

  async stop() {
    const tsPath = await this.resolveTailscale();
    if (tsPath && this.running) {
      await execPromise(`"${tsPath}" funnel --https=443 off`, 8000);
    }
    this.running = false;
    eventBus.emit('tunnel_status', this.getStatus());
    return this.getStatus();
  }
}

module.exports = TunnelManager;
