'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const { execFile, spawn } = require('child_process');
const eventBus = require('./event-bus');
const { version: APP_VERSION } = require('../../package.json');
const {
  TUNNEL_MODES,
  TUNNEL_STATES,
  isValidationPassed,
  isValidationTimedOut,
  getStateDisplayMeta,
  evaluateTailscaleState,
  evaluateCloudflareNamedState,
  evaluateCloudflareQuickState,
  psSingleQuote,
  buildVisiblePowerShellLauncherArgs,
} = require('./tunnel-state-machine');

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const MAX_DOWNLOAD_BYTES = 150 * 1024 * 1024;
const SAFE_TUNNEL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,62}$/;
const SAFE_HOSTNAME_RE = /^(?=.{4,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;

function redactText(msg) {
  return typeof eventBus.redact === 'function' ? eventBus.redact(String(msg || '')) : String(msg || '');
}

function isUnknownFlagError(res) {
  const txt = `${res?.stderr || ''}\n${res?.stdout || ''}`;
  return /flag provided but not defined|unknown flag|unrecognized option/i.test(txt);
}

/**
 * Parses `tailscale funnel status --json` output into:
 *  - 'active'       (explicit AllowFunnel entry === true)
 *  - 'inactive'     (exit 0, valid JSON object, no AllowFunnel entry === true)
 *  - 'inconclusive' (error, timeout, malformed JSON, unexpected shape)
 */
function parseTailscaleFunnelJson(res) {
  if (!res || !res.ok) {
    return { state: 'inconclusive', source: 'json', detail: redactText(res?.stderr || res?.error || `exit code ${res?.code}`) };
  }
  const raw = String(res.stdout || '').trim();
  if (!raw) {
    return { state: 'inconclusive', source: 'json', detail: 'Empty JSON response from tailscale funnel status --json' };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { state: 'inconclusive', source: 'json', detail: `Malformed JSON from tailscale funnel status: ${err.message}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { state: 'inconclusive', source: 'json', detail: 'Unexpected JSON schema from tailscale funnel status' };
  }
  const allowFunnel = parsed.AllowFunnel;
  if (allowFunnel && typeof allowFunnel === 'object' && !Array.isArray(allowFunnel)) {
    const activeEntries = Object.entries(allowFunnel).filter(([, enabled]) => enabled === true);
    if (activeEntries.length > 0) {
      return {
        state: 'active',
        source: 'json',
        detail: `Funnel active for: ${activeEntries.map(([k]) => k).join(', ')}`,
      };
    }
    return { state: 'inactive', source: 'json', detail: 'AllowFunnel has no active public entries' };
  }
  if (allowFunnel === undefined || allowFunnel === null) {
    return { state: 'inactive', source: 'json', detail: 'No AllowFunnel entries present' };
  }
  return { state: 'inconclusive', source: 'json', detail: 'Unexpected AllowFunnel value in JSON status' };
}

/**
 * Strict text fallback (only used when older tailscale CLI rejects --json).
 */
function parseTailscaleFunnelText(res) {
  if (!res || !res.ok) {
    return { state: 'inconclusive', source: 'text', detail: redactText(res?.stderr || res?.error || `exit code ${res?.code}`) };
  }
  const out = String(res.stdout || '').trim();
  if (/Funnel on/i.test(out)) {
    return { state: 'active', source: 'text', detail: 'Funnel reported ON in status output' };
  }
  if (/No serve config|Funnel off/i.test(out) && !/https:\/\//i.test(out)) {
    return { state: 'inactive', source: 'text', detail: 'No active Funnel configuration reported' };
  }
  return { state: 'inconclusive', source: 'text', detail: `Unrecognized tailscale funnel status output: ${redactText(out.slice(0, 120))}` };
}

function execFilePromise(file, args = [], timeout = 12000) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err && typeof err.code === 'number' ? err.code : err ? 1 : 0,
        stdout: (stdout || '').trim(),
        stderr: (stderr || '').trim(),
        timedOut: Boolean(err && err.killed && /ETIMEDOUT/i.test(String(err.code || '')) || err && err.killed),
        spawnError: Boolean(err && typeof err.code === 'string' && !/ETIMEDOUT/i.test(err.code)),
        error: err ? err.message : null,
      });
    });
  });
}

function launchVisiblePowerShell(innerScript, { source = 'tunnel', noExit = true } = {}) {
  return new Promise((resolve) => {
    const argv = buildVisiblePowerShellLauncherArgs(innerScript, { noExit });
    let proc;
    try {
      proc = spawn('powershell.exe', argv, { windowsHide: true });
    } catch (err) {
      eventBus.log('error', source, `Failed to spawn PowerShell launcher: ${err.message}`);
      return resolve({ ok: false, code: 1, stdout: '', stderr: err.message, pid: null });
    }
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    proc.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    proc.on('error', (err) => {
      eventBus.log('error', source, `PowerShell launcher error: ${err.message}`);
      resolve({ ok: false, code: 1, stdout: stdout.trim(), stderr: err.message, pid: null });
    });
    proc.on('close', (code) => {
      const m = stdout.match(/LAUNCHED_PID=(\d+)/);
      const launchedPid = m ? Number(m[1]) : null;
      if (code !== 0) {
        eventBus.log('error', source, `PowerShell launcher exited with code ${code}: ${stderr.trim() || stdout.trim()}`);
      }
      resolve({
        ok: code === 0,
        code: Number(code || 0),
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        pid: launchedPid,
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

function createManagedProcessHandle(proc) {
  const alreadyExited = Boolean(proc && (proc.exitCode !== null && proc.exitCode !== undefined || proc.signalCode !== null && proc.signalCode !== undefined));
  let resolveExit;
  const exitPromise = new Promise((resolve) => {
    resolveExit = resolve;
  });
  const handle = {
    proc,
    pid: proc && Number.isInteger(proc.pid) && proc.pid > 0 ? proc.pid : null,
    startedAt: new Date().toISOString(),
    state: alreadyExited ? 'exited' : 'running',
    exitCode: proc?.exitCode ?? null,
    signalCode: proc?.signalCode ?? null,
    error: null,
    exitPromise,
    stopPromise: null,
  };
  const markExited = (code, signal, err = null) => {
    if (handle.state === 'exited') return;
    handle.state = 'exited';
    handle.exitCode = code !== undefined ? code : (proc?.exitCode ?? null);
    handle.signalCode = signal !== undefined ? signal : (proc?.signalCode ?? null);
    if (err) handle.error = err;
    resolveExit({ exited: true, code: handle.exitCode, signal: handle.signalCode, error: handle.error });
  };
  if (alreadyExited) {
    resolveExit({ exited: true, code: handle.exitCode, signal: handle.signalCode, error: null });
  } else if (proc && typeof proc.once === 'function') {
    proc.once('exit', (code, signal) => markExited(code, signal));
    proc.once('close', (code, signal) => markExited(code, signal));
    proc.once('error', (err) => {
      handle.error = err;
      // Only treat ENOENT / spawn failure (no PID) as definitively exited
      if (!handle.pid || (err && err.code === 'ENOENT')) {
        markExited(null, null, err);
      }
    });
  }
  return handle;
}

class TunnelManager {
  constructor(userDataPath, opts = {}) {
    this.userDataPath = userDataPath;
    this.binDir = path.join(userDataPath, 'bin');
    this.localCloudflared = path.join(this.binDir, 'cloudflared.exe');
    this.namedConfigPath = path.join(userDataPath, 'cloudflared-named.yml');
    this._execFileFn = opts.execFileFn || null;
    this._spawnFn = opts.spawnFn || spawn;
    this._activeCliProcs = new Set();
    this._tailscaleOpPromise = Promise.resolve();
    this._cfNamedOpPromise = Promise.resolve();
    this._tailscaleActiveOp = null;

    this.activeProvider = null; // 'tailscale' | 'cloudflare_named' | null
    this.publicUrl = null;
    this.running = false;
    this.lastKnownTailscalePath = null;
    this.lastTailscaleMeta = { installed: false, dnsName: null, authenticated: false, connected: false };
    this.lastCloudflareMeta = { installed: false, version: 'Not installed' };
    this.lastCloudflareNamedMeta = { installed: false, authenticated: false, hostname: '' };

    this.cfQuickProc = null;
    this.cfQuickHandle = null;
    this.cfNamedProc = null;
    this.cfNamedHandle = null;
    this.cfQuickSessionStartedAt = null;
    this.cfNamedSessionStartedAt = null;
    this.tailscaleStartedByApp = false;

    // Independent per-mode state tracking (zero cross-mode leakage)
    this.modeStates = {
      [TUNNEL_MODES.TAILSCALE]: {
        state: TUNNEL_STATES.NOT_INSTALLED,
        inFlightAction: null,
        lastError: null,
        wasStopped: false,
        endpointUrl: null,
        validation: null,
      },
      [TUNNEL_MODES.CLOUDFLARE_NAMED]: {
        state: TUNNEL_STATES.NOT_INSTALLED,
        inFlightAction: null,
        lastError: null,
        wasStopped: false,
        endpointUrl: null,
        validation: null,
      },
      [TUNNEL_MODES.CLOUDFLARE_QUICK]: {
        state: TUNNEL_STATES.NOT_INSTALLED,
        inFlightAction: null,
        lastError: null,
        wasStopped: false,
        endpointUrl: null,
        validation: null,
      },
    };
  }

  getModeState(mode) {
    const normalized = mode === 'cloudflare' ? TUNNEL_MODES.CLOUDFLARE_QUICK : mode;
    return this.modeStates[normalized] || null;
  }

  getStatus() {
    const active = this.activeProvider ? this.modeStates[this.activeProvider] : null;
    const mcpUrl = this.publicUrl ? `${this.publicUrl.replace(/\/+$/, '')}/mcp` : null;
    const activeState = active ? active.state : TUNNEL_STATES.STOPPED;
    return {
      running: this.running,
      provider: this.activeProvider,
      state: activeState,
      display: getStateDisplayMeta(activeState),
      publicUrl: this.publicUrl,
      mcpUrl,
      lastValidation: active ? active.validation : null,
      lastError: active ? active.lastError : null,
      temporary: false,
      sessionStartedAt:
        this.activeProvider === TUNNEL_MODES.CLOUDFLARE_NAMED
          ? this.cfNamedSessionStartedAt
          : null,
      modes: {
        tailscale: { ...this.modeStates.tailscale, display: getStateDisplayMeta(this.modeStates.tailscale.state) },
        cloudflare_named: { ...this.modeStates.cloudflare_named, display: getStateDisplayMeta(this.modeStates.cloudflare_named.state) },
      },
      prereqs: this.buildAuthoritativePrereqs(),
    };
  }

  /* ================= OPTION A: TAILSCALE FUNNEL (PERMANENT HTTPS) ================= */
  async resolveTailscale() {
    if (this.lastKnownTailscalePath && fs.existsSync(this.lastKnownTailscalePath)) {
      return this.lastKnownTailscalePath;
    }
    const res = await execFilePromise('where.exe', ['tailscale.exe'], 5000);
    if (res.ok && res.stdout) {
      const found = res.stdout.split(/\r?\n/)[0].trim();
      if (found && fs.existsSync(found)) {
        this.lastKnownTailscalePath = found;
        return found;
      }
    }
    const candidates = [
      'C:\\Program Files\\Tailscale\\tailscale.exe',
      'C:\\Program Files (x86)\\Tailscale\\tailscale.exe',
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Tailscale', 'tailscale.exe') : '',
      process.env.ProgramW6432 ? path.join(process.env.ProgramW6432, 'Tailscale', 'tailscale.exe') : '',
    ].filter(Boolean);
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        this.lastKnownTailscalePath = c;
        return c;
      }
    }
    return null;
  }

  async getTailscaleInfo() {
    const slot = this.modeStates.tailscale;
    const tsPath = await this.resolveTailscale();
    if (!tsPath) {
      this.lastTailscaleMeta = { installed: false, dnsName: null, authenticated: false, connected: false };
      slot.endpointUrl = null;
      slot.state = evaluateTailscaleState({
        installed: false,
        inFlightAction: slot.inFlightAction,
        lastError: slot.lastError,
      });
      return {
        installed: false,
        path: '',
        authenticated: false,
        loggedIn: false,
        connected: false,
        backendState: 'NotInstalled',
        dnsName: null,
        funnelActive: false,
        mcpUrl: null,
        state: slot.state,
        validation: slot.validation,
        lastError: slot.lastError,
      };
    }

    const statusRes = await execFilePromise(tsPath, ['status', '--json'], 6000);
    let backendState = 'Unknown';
    let authenticated = false;
    let connected = false;
    let dnsName = null;
    if (statusRes.ok && statusRes.stdout) {
      try {
        const data = JSON.parse(statusRes.stdout);
        backendState = String(data.BackendState || 'Unknown');
        if (data.Self && data.Self.DNSName) {
          dnsName = String(data.Self.DNSName).replace(/\.$/, '');
        }
        const needsLogin = backendState === 'NeedsLogin' || backendState === 'NoState';
        authenticated = !needsLogin && Boolean(dnsName || data.Self?.UserID);
        connected = backendState === 'Running' && data.Self?.Online !== false && Boolean(dnsName);
      } catch {}
    }

    const funnelRes = await execFilePromise(tsPath, ['funnel', 'status'], 6000);
    const funnelActive = funnelRes.ok && /Funnel on/i.test(funnelRes.stdout);
    const mcpUrl = dnsName ? `https://${dnsName}/mcp` : null;

    if (connected && slot.inFlightAction === 'authenticating') {
      slot.inFlightAction = null;
      slot.lastError = null;
    }
    slot.endpointUrl = funnelActive && mcpUrl ? mcpUrl : null;
    if (!funnelActive) {
      slot.validation = null;
    }

    slot.state = evaluateTailscaleState({
      installed: true,
      authenticated,
      connected,
      funnelActive,
      endpointUrl: slot.endpointUrl,
      validation: slot.validation,
      inFlightAction: slot.inFlightAction,
      lastError: slot.lastError,
      wasStopped: slot.wasStopped,
    });

    this.lastTailscaleMeta = {
      installed: true,
      dnsName,
      authenticated,
      connected,
    };

    if (funnelActive && dnsName && this.activeProvider === TUNNEL_MODES.TAILSCALE) {
      this.running = true;
      this.publicUrl = `https://${dnsName}`;
    } else if (!funnelActive && this.activeProvider === TUNNEL_MODES.TAILSCALE) {
      this.running = false;
    }

    return {
      installed: true,
      path: tsPath,
      authenticated,
      loggedIn: connected,
      connected,
      backendState,
      dnsName,
      funnelActive,
      mcpUrl,
      state: slot.state,
      validation: slot.validation,
      lastError: slot.lastError,
    };
  }

  async installTailscale() {
    const slot = this.modeStates.tailscale;
    slot.lastError = null;
    slot.wasStopped = false;
    eventBus.log('info', 'tailscale', 'Launching Tailscale installer via winget (EncodedCommand)...');
    const script = [
      `Write-Host ${psSingleQuote('Installing Tailscale (Permanent HTTPS Tunnel)...')} -ForegroundColor Cyan`,
      `winget install --id Tailscale.Tailscale -e --accept-package-agreements --accept-source-agreements`,
      `$code = $LASTEXITCODE`,
      `if ($code -eq 0) {`,
      `  Write-Host ${psSingleQuote('Tailscale installation finished. Return to Super-Desktop-Remote to sign in and connect.')} -ForegroundColor Green`,
      `} else {`,
      `  Write-Host ("Tailscale installer exited with code " + $code) -ForegroundColor Red`,
      `}`,
      `exit $code`,
    ].join('\n');
    const res = await launchVisiblePowerShell(script, { source: 'tailscale', noExit: true });
    if (!res.ok) {
      slot.lastError = res.stderr || 'Failed to launch Tailscale installer.';
      slot.state = TUNNEL_STATES.FAILED;
      eventBus.emit('tunnel_status', this.getStatus());
    }
    return res;
  }

  async openTailscaleLogin() {
    const slot = this.modeStates.tailscale;
    const tsPath = await this.resolveTailscale();
    if (!tsPath) {
      slot.lastError = 'Tailscale is not installed yet.';
      slot.state = TUNNEL_STATES.NOT_INSTALLED;
      throw new Error(slot.lastError);
    }
    slot.inFlightAction = 'authenticating';
    slot.lastError = null;
    slot.state = TUNNEL_STATES.AUTHENTICATING;
    eventBus.emit('tunnel_status', this.getStatus());
    eventBus.log('info', 'tailscale', 'Opening Tailscale sign-in flow in browser...');

    const script = [
      `Write-Host ${psSingleQuote('Sign in with your Tailscale account in the browser and connect this PC to your Tailnet...')} -ForegroundColor Cyan`,
      `& ${psSingleQuote(tsPath)} up`,
      `$code = $LASTEXITCODE`,
      `if ($code -eq 0) {`,
      `  Write-Host ${psSingleQuote('Tailscale sign-in & Tailnet connection completed. Return to Super-Desktop-Remote.')} -ForegroundColor Green`,
      `} else {`,
      `  Write-Host ("tailscale up exited with code " + $code) -ForegroundColor Red`,
      `}`,
      `exit $code`,
    ].join('\n');
    const res = await launchVisiblePowerShell(script, { source: 'tailscale', noExit: true });
    if (!res.ok) {
      slot.inFlightAction = null;
      slot.lastError = res.stderr || 'Failed to open Tailscale sign-in window.';
      slot.state = TUNNEL_STATES.FAILED;
      eventBus.emit('tunnel_status', this.getStatus());
      throw new Error(slot.lastError);
    }
    return res;
  }

  _execTrackedFile(file, args = [], { timeoutMs = 12000, signal = null } = {}) {
    if (this._execFileFn) {
      return Promise.resolve().then(() => this._execFileFn(file, args, { timeoutMs, signal }));
    }
    return new Promise((resolve) => {
      if (signal && signal.aborted) {
        return resolve({ ok: false, code: 1, signal: null, stdout: '', stderr: '', timedOut: false, aborted: true, spawnError: false, error: 'Aborted before execution' });
      }
      let settled = false;
      let timedOut = false;
      let aborted = false;
      let timer = null;
      let child = null;

      const finish = (res) => {
        if (settled) return;
        settled = true;
        if (timer) { clearTimeout(timer); timer = null; }
        if (signal && onAbort) {
          try { signal.removeEventListener('abort', onAbort); } catch {}
        }
        if (child) this._activeCliProcs.delete(child);
        resolve(res);
      };

      const terminateChild = () => {
        if (!child || child.exitCode !== null || child.signalCode !== null) return;
        try { child.kill(); } catch {}
        if (process.platform === 'win32' && Number.isInteger(child.pid) && child.pid > 0) {
          try {
            const killer = execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 2500 }, () => {});
            if (killer && typeof killer.unref === 'function') killer.unref();
          } catch {}
        }
      };

      const onAbort = signal
        ? () => {
            aborted = true;
            terminateChild();
          }
        : null;
      if (signal && onAbort) signal.addEventListener('abort', onAbort, { once: true });

      try {
        child = execFile(file, args, { windowsHide: true }, (err, stdout, stderr) => {
          const isSpawnErr = Boolean(err && typeof err.code === 'string' && err.code !== 'ETIMEDOUT');
          finish({
            ok: !err && !timedOut && !aborted,
            code: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0),
            signal: err ? (err.signal || null) : null,
            stdout: String(stdout || '').trim(),
            stderr: String(stderr || '').trim(),
            timedOut,
            aborted,
            spawnError: isSpawnErr,
            error: timedOut
              ? `Command timed out after ${timeoutMs}ms`
              : aborted
                ? 'Command aborted during shutdown'
                : (err ? err.message : null),
          });
        });
      } catch (err) {
        return finish({
          ok: false,
          code: 1,
          signal: null,
          stdout: '',
          stderr: '',
          timedOut: false,
          aborted: false,
          spawnError: true,
          error: err.message,
        });
      }

      if (child) this._activeCliProcs.add(child);
      timer = setTimeout(() => {
        timedOut = true;
        terminateChild();
        // Bounded safety settle in case OS ignores kill
        const safety = setTimeout(() => {
          finish({
            ok: false,
            code: 1,
            signal: null,
            stdout: '',
            stderr: '',
            timedOut: true,
            aborted,
            spawnError: false,
            error: `Command timed out after ${timeoutMs}ms (child exit unconfirmed)`,
          });
        }, 1500);
        if (safety && typeof safety.unref === 'function') safety.unref();
      }, Math.max(100, Number(timeoutMs) || 12000));
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
  }

  abortActiveCliProcesses() {
    let attempted = 0;
    for (const child of Array.from(this._activeCliProcs)) {
      if (!child || child.exitCode !== null || child.signalCode !== null) {
        this._activeCliProcs.delete(child);
        continue;
      }
      attempted++;
      try { child.kill(); } catch {}
      if (process.platform === 'win32' && Number.isInteger(child.pid) && child.pid > 0) {
        try {
          const killer = execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 2500 }, () => {});
          if (killer && typeof killer.unref === 'function') killer.unref();
        } catch {}
      }
    }
    return { attempted, remaining: this._activeCliProcs.size };
  }

  _withTailscaleLock(fn) {
    const run = this._tailscaleOpPromise.then(fn, fn);
    this._tailscaleOpPromise = run.then(() => undefined, () => undefined);
    return run;
  }

  async _verifyTailscaleFunnelStatus(tsPath, { timeoutMs = 6000, signal = null } = {}) {
    const jsonRes = await this._execTrackedFile(tsPath, ['funnel', 'status', '--json'], { timeoutMs, signal });
    if (isUnknownFlagError(jsonRes)) {
      const textRes = await this._execTrackedFile(tsPath, ['funnel', 'status'], { timeoutMs, signal });
      return parseTailscaleFunnelText(textRes);
    }
    return parseTailscaleFunnelJson(jsonRes);
  }

  async startTailscaleFunnel(port, authToken = '', requireAuth = true, opts = {}) {
    return this._withTailscaleLock(async () => {
      const slot = this.modeStates.tailscale;
      slot.lastError = null;
      slot.wasStopped = false;
      slot.validation = null;

      const ts = await this.getTailscaleInfo();
      if (!ts.installed) {
        slot.state = TUNNEL_STATES.NOT_INSTALLED;
        slot.lastError = 'Tailscale is not installed yet.';
        throw new Error(slot.lastError);
      }
      if (!ts.authenticated) {
        slot.state = TUNNEL_STATES.AUTHENTICATION_REQUIRED;
        slot.lastError = 'Tailscale account authentication is required before activating Funnel.';
        throw new Error(slot.lastError);
      }
      if (!ts.connected || !ts.dnsName) {
        slot.state = TUNNEL_STATES.AUTHENTICATED;
        slot.lastError = 'This Windows PC is not connected to your Tailnet yet.';
        throw new Error(slot.lastError);
      }

      // Stop other active local tunnels cleanly (never corrupting their saved config)
      await this.stopCloudflareQuick();
      await this.stopCloudflareNamed();

      slot.inFlightAction = 'activating';
      slot.state = TUNNEL_STATES.ACTIVATING;
      this.activeProvider = TUNNEL_MODES.TAILSCALE;
      eventBus.emit('tunnel_status', this.getStatus());

      eventBus.log('info', 'tailscale', `Activating permanent Tailscale Funnel -> http://127.0.0.1:${port}`);
      const res = await this._execTrackedFile(ts.path, ['funnel', '--bg', String(Number(port))], { timeoutMs: 15000 });
      if (!res.ok) {
        const msg = redactText(res.stderr || res.stdout || res.error || 'Tailscale Funnel could not start.');
        slot.inFlightAction = null;
        slot.lastError = msg;
        slot.state = TUNNEL_STATES.FAILED;
        this.running = false;
        this.publicUrl = null;
        eventBus.log('error', 'tailscale', `Funnel activation failed: ${msg}`);
        eventBus.emit('tunnel_status', this.getStatus());
        throw new Error(msg);
      }

      const publicBase = `https://${ts.dnsName}`;
      const mcpUrl = `${publicBase}/mcp`;
      this.publicUrl = publicBase;
      this.running = true;
      this.tailscaleStartedByApp = true;
      slot.endpointUrl = mcpUrl;
      slot.inFlightAction = 'validating';
      slot.state = TUNNEL_STATES.VALIDATING;
      eventBus.emit('tunnel_status', this.getStatus());

      const check = await this.testMcpEndpoint(mcpUrl, authToken, requireAuth, TUNNEL_MODES.TAILSCALE, opts);
      slot.inFlightAction = null;
      slot.validation = check;
      if (isValidationPassed(check)) {
        slot.state = TUNNEL_STATES.READY;
        slot.lastError = null;
        eventBus.log('info', 'tailscale', `Tailscale Funnel Ready — Validated: ${mcpUrl} (${check.toolsCount} tools)`);
      } else if (isValidationTimedOut(check)) {
        slot.state = TUNNEL_STATES.VALIDATION_TIMEOUT;
        slot.lastError = redactText(check.error || 'Initial MCP validation timed out. Tunnel is active — retry validation without reinstalling.');
        eventBus.log('warn', 'tailscale', slot.lastError);
      } else {
        slot.state = TUNNEL_STATES.FAILED;
        slot.lastError = redactText(`Endpoint validation failed: ${check.error || 'MCP check did not pass'}`);
        eventBus.log('error', 'tailscale', slot.lastError);
      }
      eventBus.emit('tunnel_status', this.getStatus());
      return this.getStatus();
    });
  }

  async stopTailscaleFunnel({ timeoutMs = 8000, statusTimeoutMs = 6000, signal = null } = {}) {
    return this._withTailscaleLock(async () => {
      const slot = this.modeStates.tailscale;
      const mayBeActive = Boolean(
        this.tailscaleStartedByApp ||
        slot.endpointUrl ||
        this.activeProvider === TUNNEL_MODES.TAILSCALE
      );

      const tsPath = await this.resolveTailscale();
      if (!tsPath) {
        if (mayBeActive) {
          const msg = 'Tailscale binary not found; cannot confirm Funnel is stopped.';
          slot.inFlightAction = null;
          slot.lastError = msg;
          slot.state = TUNNEL_STATES.FAILED;
          eventBus.log('error', 'tailscale', msg);
          eventBus.emit('tunnel_status', this.getStatus());
          return { ...this.getStatus(), stopOk: false, stopError: msg };
        }
        slot.inFlightAction = null;
        slot.validation = null;
        slot.wasStopped = true;
        slot.state = TUNNEL_STATES.NOT_INSTALLED;
        eventBus.emit('tunnel_status', this.getStatus());
        return { ...this.getStatus(), stopOk: true };
      }

      // 1. Execute Funnel off command and inspect exit code, stderr, timeout, spawn error
      const stopRes = await this._execTrackedFile(tsPath, ['funnel', '--https=443', 'off'], { timeoutMs, signal });
      if (!stopRes.ok) {
        const reason = stopRes.timedOut
          ? `Tailscale Funnel stop timed out after ${timeoutMs}ms`
          : stopRes.aborted
            ? 'Tailscale Funnel stop aborted before completion'
            : stopRes.spawnError
              ? `Failed to execute tailscale CLI: ${stopRes.error || 'spawn error'}`
              : `tailscale funnel off exited with code ${stopRes.code}: ${stopRes.stderr || stopRes.stdout || stopRes.error || 'unknown error'}`;
        const safeMsg = redactText(reason);
        slot.inFlightAction = null;
        slot.lastError = safeMsg;
        slot.state = TUNNEL_STATES.FAILED;
        eventBus.log('error', 'tailscale', `Tailscale Funnel stop FAILED (preserving active state): ${safeMsg}`);
        eventBus.emit('tunnel_status', this.getStatus());
        return { ...this.getStatus(), stopOk: false, stopError: safeMsg };
      }

      // 2. Independently verify actual Funnel status (JSON primary, strict text fallback)
      const verified = await this._verifyTailscaleFunnelStatus(tsPath, { timeoutMs: statusTimeoutMs, signal });
      if (verified.state === 'active') {
        const msg = redactText(`Tailscale Funnel is still active after stop command (${verified.detail}).`);
        slot.inFlightAction = null;
        slot.lastError = msg;
        slot.state = TUNNEL_STATES.ACTIVE;
        eventBus.log('error', 'tailscale', msg);
        eventBus.emit('tunnel_status', this.getStatus());
        return { ...this.getStatus(), stopOk: false, stopError: msg };
      }
      if (verified.state !== 'inactive') {
        const msg = redactText(`Could not confirm Tailscale Funnel stopped (${verified.detail}).`);
        slot.inFlightAction = null;
        slot.lastError = msg;
        slot.state = TUNNEL_STATES.FAILED;
        eventBus.log('error', 'tailscale', msg);
        eventBus.emit('tunnel_status', this.getStatus());
        return { ...this.getStatus(), stopOk: false, stopError: msg };
      }

      // 3. Only now confirm STOPPED and clear URL/state
      slot.inFlightAction = null;
      slot.validation = null;
      slot.endpointUrl = null;
      slot.lastError = null;
      slot.wasStopped = true;
      slot.state = TUNNEL_STATES.STOPPED;
      if (this.activeProvider === TUNNEL_MODES.TAILSCALE) {
        this.running = false;
        this.activeProvider = null;
        this.publicUrl = null;
      }
      this.tailscaleStartedByApp = false;
      eventBus.log('info', 'tailscale', `Tailscale Funnel disabled and verified inactive (${verified.source}).`);
      eventBus.emit('tunnel_status', this.getStatus());
      return { ...this.getStatus(), stopOk: true };
    });
  }

  /* ================= SHARED CLOUDFLARED BINARY (OPTIONS B & C) ================= */
  async resolveCloudflared() {
    if (fs.existsSync(this.localCloudflared)) return this.localCloudflared;
    const res = await execFilePromise('where.exe', ['cloudflared.exe'], 5000);
    if (res.ok && res.stdout) return res.stdout.split(/\r?\n/)[0].trim();
    return null;
  }

  async getCloudflareInfo() {
    const cfPath = await this.resolveCloudflared();
    if (!cfPath) {
      this.lastCloudflareMeta = { installed: false, version: 'Not installed' };
      this.modeStates.cloudflare_quick.state = evaluateCloudflareQuickState({
        installed: false,
        lastError: this.modeStates.cloudflare_quick.lastError,
      });
      return {
        installed: false,
        path: '',
        version: 'Not installed',
        quickState: this.modeStates.cloudflare_quick.state,
      };
    }
    const ver = await execFilePromise(cfPath, ['--version'], 5000);
    const versionStr = (ver.stdout || '').split(/\r?\n/)[0] || 'Installed';
    this.lastCloudflareMeta = { installed: true, version: versionStr };
    const qSlot = this.modeStates.cloudflare_quick;
    qSlot.state = evaluateCloudflareQuickState({
      installed: true,
      processRunning: !!this.cfQuickProc,
      endpointUrl: qSlot.endpointUrl,
      validation: qSlot.validation,
      inFlightAction: qSlot.inFlightAction,
      lastError: qSlot.lastError,
      wasStopped: qSlot.wasStopped,
    });
    return {
      installed: true,
      path: cfPath,
      version: versionStr,
      quickState: qSlot.state,
    };
  }

  async fetchExpectedCloudflaredSha256() {
    const apiUrl = 'https://api.github.com/repos/cloudflare/cloudflared/releases/latest';
    const res = await httpRequestJson(
      apiUrl,
      'GET',
      null,
      { 'User-Agent': `Super-Desktop-Remote/${APP_VERSION}`, Accept: 'application/vnd.github+json' },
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
          { headers: { 'User-Agent': `Super-Desktop-Remote/${APP_VERSION}` }, timeout: 30000 },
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
                    status: 'Binary Installed & SHA-256 Verified (Not Active Yet)',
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

  /* ================= OPTION B: CLOUDFLARE NAMED TUNNEL (PERMANENT HTTPS) ================= */
  getCloudflaredCertPath() {
    return path.join(os.homedir(), '.cloudflared', 'cert.pem');
  }

  async getCloudflareNamedInfo(savedNamedCfg = {}) {
    const slot = this.modeStates.cloudflare_named;
    const cfPath = await this.resolveCloudflared();
    if (!cfPath) {
      this.lastCloudflareNamedMeta = { installed: false, authenticated: false, hostname: savedNamedCfg.hostname || '' };
      slot.state = evaluateCloudflareNamedState({
        installed: false,
        lastError: slot.lastError,
      });
      return {
        installed: false,
        path: '',
        authenticated: false,
        tunnels: [],
        tunnelConfigured: false,
        tunnelRunning: false,
        tunnelName: savedNamedCfg.tunnelName || '',
        tunnelId: savedNamedCfg.tunnelId || '',
        hostname: savedNamedCfg.hostname || '',
        configPath: savedNamedCfg.configPath || '',
        mcpUrl: null,
        state: slot.state,
        validation: slot.validation,
        lastError: slot.lastError,
      };
    }

    const certExists = fs.existsSync(this.getCloudflaredCertPath());
    let tunnels = [];
    let authenticated = certExists;
    if (certExists) {
      const listRes = await execFilePromise(cfPath, ['tunnel', 'list', '--output', 'json'], 8000);
      if (listRes.ok && listRes.stdout) {
        try {
          const parsed = JSON.parse(listRes.stdout);
          if (Array.isArray(parsed)) {
            tunnels = parsed.map((t) => ({ id: t.id, name: t.name }));
            authenticated = true;
          }
        } catch {}
      }
    }

    if (authenticated && slot.inFlightAction === 'authenticating') {
      slot.inFlightAction = null;
      slot.lastError = null;
    }

    const tunnelConfigured = Boolean(
      savedNamedCfg.tunnelName &&
      savedNamedCfg.hostname &&
      savedNamedCfg.configPath &&
      fs.existsSync(savedNamedCfg.configPath)
    );
    const tunnelRunning = !!this.cfNamedProc;
    const mcpUrl = savedNamedCfg.hostname ? `https://${savedNamedCfg.hostname}/mcp` : null;
    if (tunnelRunning && mcpUrl) slot.endpointUrl = mcpUrl;

    slot.state = evaluateCloudflareNamedState({
      installed: true,
      authenticated,
      tunnelConfigured,
      tunnelRunning,
      endpointUrl: slot.endpointUrl,
      validation: slot.validation,
      inFlightAction: slot.inFlightAction,
      lastError: slot.lastError,
      wasStopped: slot.wasStopped,
    });

    this.lastCloudflareNamedMeta = {
      installed: true,
      authenticated,
      hostname: savedNamedCfg.hostname || '',
    };

    return {
      installed: true,
      path: cfPath,
      authenticated,
      tunnels,
      tunnelConfigured,
      tunnelRunning,
      tunnelName: savedNamedCfg.tunnelName || '',
      tunnelId: savedNamedCfg.tunnelId || '',
      hostname: savedNamedCfg.hostname || '',
      configPath: savedNamedCfg.configPath || '',
      mcpUrl,
      state: slot.state,
      validation: slot.validation,
      lastError: slot.lastError,
    };
  }

  async loginCloudflareNamed() {
    const slot = this.modeStates.cloudflare_named;
    const cfPath = await this.resolveCloudflared();
    if (!cfPath) {
      slot.lastError = 'cloudflared.exe is not installed yet.';
      slot.state = TUNNEL_STATES.NOT_INSTALLED;
      throw new Error(slot.lastError);
    }
    slot.inFlightAction = 'authenticating';
    slot.lastError = null;
    slot.state = TUNNEL_STATES.AUTHENTICATING;
    eventBus.emit('tunnel_status', this.getStatus());
    eventBus.log('info', 'cloudflare_named', 'Launching Cloudflare account authentication (cloudflared tunnel login)...');

    const script = [
      `Write-Host ${psSingleQuote('Sign in to your Cloudflare account in the browser and authorize your zone for Named Tunnel...')} -ForegroundColor Cyan`,
      `& ${psSingleQuote(cfPath)} tunnel login`,
      `$code = $LASTEXITCODE`,
      `if ($code -eq 0) {`,
      `  Write-Host ${psSingleQuote('Cloudflare Named Tunnel authentication complete! Return to Super-Desktop-Remote.')} -ForegroundColor Green`,
      `} else {`,
      `  Write-Host ("cloudflared tunnel login exited with code " + $code) -ForegroundColor Red`,
      `}`,
      `exit $code`,
    ].join('\n');
    const res = await launchVisiblePowerShell(script, { source: 'cloudflare_named', noExit: true });
    if (!res.ok) {
      slot.inFlightAction = null;
      slot.lastError = res.stderr || 'Failed to launch Cloudflare login window.';
      slot.state = TUNNEL_STATES.FAILED;
      eventBus.emit('tunnel_status', this.getStatus());
      throw new Error(slot.lastError);
    }
    return res;
  }

  async configureCloudflareNamed({ tunnelName, hostname, port = 8787 }) {
    const slot = this.modeStates.cloudflare_named;
    slot.lastError = null;
    const cleanName = String(tunnelName || '').trim();
    const cleanHost = String(hostname || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!SAFE_TUNNEL_NAME_RE.test(cleanName)) {
      throw new Error('Invalid Tunnel Name. Use 2-63 alphanumeric characters, dots, hyphens, or underscores.');
    }
    if (!SAFE_HOSTNAME_RE.test(cleanHost)) {
      throw new Error('Invalid Hostname. Provide a valid domain/subdomain such as mcp.example.com.');
    }

    const cfPath = await this.resolveCloudflared();
    if (!cfPath) throw new Error('cloudflared.exe is not installed yet.');
    if (!fs.existsSync(this.getCloudflaredCertPath())) {
      slot.state = TUNNEL_STATES.AUTHENTICATION_REQUIRED;
      throw new Error('Cloudflare account authentication is required first (run Cloudflare Login).');
    }

    // Check existing tunnels
    let tunnelId = '';
    const listRes = await execFilePromise(cfPath, ['tunnel', 'list', '--output', 'json'], 10000);
    if (listRes.ok && listRes.stdout) {
      try {
        const list = JSON.parse(listRes.stdout);
        const found = Array.isArray(list) ? list.find((t) => t.name === cleanName) : null;
        if (found && found.id) tunnelId = found.id;
      } catch {}
    }

    if (!tunnelId) {
      eventBus.log('info', 'cloudflare_named', `Creating Cloudflare Named Tunnel "${cleanName}"...`);
      const createRes = await execFilePromise(cfPath, ['tunnel', 'create', cleanName], 15000);
      if (!createRes.ok) {
        const msg = createRes.stderr || createRes.stdout || 'Failed to create Cloudflare Named Tunnel.';
        slot.lastError = msg;
        slot.state = TUNNEL_STATES.FAILED;
        throw new Error(msg);
      }
      const idMatch = (createRes.stdout + '\n' + createRes.stderr).match(
        /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
      );
      if (idMatch) tunnelId = idMatch[1];
    }

    if (!tunnelId) {
      throw new Error(`Could not determine Tunnel ID for "${cleanName}".`);
    }

    // Route DNS hostname to tunnel
    eventBus.log('info', 'cloudflare_named', `Routing DNS ${cleanHost} -> ${cleanName}...`);
    const routeRes = await execFilePromise(cfPath, ['tunnel', 'route', 'dns', '--overwrite-dns', cleanName, cleanHost], 15000);
    if (!routeRes.ok) {
      const msg = routeRes.stderr || routeRes.stdout || 'Failed to configure DNS route for Named Tunnel.';
      slot.lastError = msg;
      slot.state = TUNNEL_STATES.FAILED;
      throw new Error(msg);
    }

    const credFile = path.join(os.homedir(), '.cloudflared', `${tunnelId}.json`);
    const yml = [
      `tunnel: ${tunnelId}`,
      fs.existsSync(credFile) ? `credentials-file: ${credFile}` : '',
      `ingress:`,
      `  - hostname: ${cleanHost}`,
      `    service: http://127.0.0.1:${Number(port)}`,
      `  - service: http_status:404`,
      ``,
    ].filter(Boolean).join('\n');

    fs.mkdirSync(this.userDataPath, { recursive: true });
    fs.writeFileSync(this.namedConfigPath, yml, 'utf8');

    const result = {
      tunnelName: cleanName,
      tunnelId,
      hostname: cleanHost,
      configPath: this.namedConfigPath,
      mcpUrl: `https://${cleanHost}/mcp`,
    };
    eventBus.log('info', 'cloudflare_named', `Named Tunnel configured: ${cleanName} (${cleanHost})`);
    return result;
  }

  _withCfNamedLock(fn) {
    const run = this._cfNamedOpPromise.then(fn, fn);
    this._cfNamedOpPromise = run.then(() => undefined, () => undefined);
    return run;
  }

  _waitForHandleExit(handle, timeoutMs) {
    if (!handle || handle.state === 'exited') {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; resolve(handle.state === 'exited'); }
      }, Math.max(20, Number(timeoutMs) || 2000));
      if (timer && typeof timer.unref === 'function') timer.unref();
      handle.exitPromise.then(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(true);
        }
      });
    });
  }

  async _terminateManagedProcess(handle, { label = 'cloudflare', gracefulTimeoutMs = 2000, forceTimeoutMs = 3000, signal = null } = {}) {
    if (!handle) return { ok: true, confirmed: true, alreadyExited: true, pid: null };
    if (handle.stopPromise) return handle.stopPromise;

    const proc = handle.proc;
    const pid = handle.pid || (proc && Number.isInteger(proc.pid) && proc.pid > 0 ? proc.pid : null);
    handle.pid = pid;

    const isProcAlreadyExited = () =>
      handle.state === 'exited' ||
      Boolean(proc && ((proc.exitCode !== null && proc.exitCode !== undefined) || (proc.signalCode !== null && proc.signalCode !== undefined)));

    if (isProcAlreadyExited()) {
      handle.state = 'exited';
      return { ok: true, confirmed: true, alreadyExited: true, pid };
    }

    handle.stopPromise = (async () => {
      handle.state = 'exiting';
      let killErr = null;
      // 1. Graceful termination request on exact managed ChildProcess handle
      try {
        if (proc && typeof proc.kill === 'function') {
          proc.kill();
        }
      } catch (err) {
        killErr = err;
        eventBus.log('warn', label, redactText(`Graceful kill failed for PID ${pid}: ${err.message}`));
      }

      if (await this._waitForHandleExit(handle, gracefulTimeoutMs)) {
        return { ok: true, confirmed: true, method: 'graceful', pid };
      }

      // 2. Fallback: Windows PID-scoped tree kill ONLY (NEVER broad process-name kill!)
      let fallbackErr = null;
      if (process.platform === 'win32' && Number.isInteger(pid) && pid > 0 && !isProcAlreadyExited()) {
        const tkRes = await this._execTrackedFile('taskkill', ['/PID', String(pid), '/T', '/F'], {
          timeoutMs: forceTimeoutMs,
          signal,
        });
        if (!tkRes.ok && !isProcAlreadyExited()) {
          fallbackErr = redactText(tkRes.stderr || tkRes.error || `taskkill exited with code ${tkRes.code}`);
          eventBus.log('error', label, `PID-scoped taskkill failed for PID ${pid}: ${fallbackErr}`);
        }
      }

      // 3. Authoritatively verify exit via exact managed ChildProcess handle (NOT process.kill(pid,0))
      if (await this._waitForHandleExit(handle, forceTimeoutMs)) {
        return { ok: true, confirmed: true, method: 'taskkill_pid_tree', pid };
      }

      handle.stopPromise = null; // allow future retry
      const msg = fallbackErr
        ? `Could not confirm termination of ${label} PID ${pid}: ${fallbackErr}`
        : killErr
          ? `Could not confirm termination of ${label} PID ${pid}: ${redactText(killErr.message)}`
          : `Timed out waiting for exact ${label} child process (PID ${pid}) to exit.`;
      return { ok: false, confirmed: false, pid, error: redactText(msg) };
    })();

    return handle.stopPromise;
  }

  async startCloudflareNamed(namedCfg, port, authToken = '', requireAuth = true, opts = {}) {
    return this._withCfNamedLock(async () => {
      const slot = this.modeStates.cloudflare_named;
      slot.lastError = null;
      slot.wasStopped = false;
      slot.validation = null;

      const cfPath = await this.resolveCloudflared();
      if (!cfPath) {
        slot.state = TUNNEL_STATES.NOT_INSTALLED;
        slot.lastError = 'cloudflared.exe is not installed yet.';
        throw new Error(slot.lastError);
      }
      if (!namedCfg || !namedCfg.tunnelName || !namedCfg.hostname || !namedCfg.configPath) {
        slot.state = TUNNEL_STATES.AUTHENTICATED;
        slot.lastError = 'Named Tunnel is not configured yet (provide tunnel name & hostname first).';
        throw new Error(slot.lastError);
      }
      if (!fs.existsSync(namedCfg.configPath)) {
        slot.state = TUNNEL_STATES.FAILED;
        slot.lastError = `Named Tunnel config file missing: ${namedCfg.configPath}`;
        throw new Error(slot.lastError);
      }

      await this._stopCloudflareNamedUnlocked();
      await this.stopCloudflareQuick();

      const publicBase = `https://${namedCfg.hostname}`;
      const mcpUrl = `${publicBase}/mcp`;
      this.activeProvider = TUNNEL_MODES.CLOUDFLARE_NAMED;
      this.publicUrl = publicBase;
      this.running = true;
      this.cfNamedSessionStartedAt = new Date().toISOString();
      slot.endpointUrl = mcpUrl;
      slot.inFlightAction = 'activating';
      slot.state = TUNNEL_STATES.ACTIVATING;
      eventBus.emit('tunnel_status', this.getStatus());
      eventBus.log('info', 'cloudflare_named', `Starting Named Tunnel "${namedCfg.tunnelName}" -> ${mcpUrl}`);

      return new Promise((resolve, reject) => {
        let proc;
        try {
          proc = this._spawnFn(
            cfPath,
            ['tunnel', '--no-autoupdate', '--config', namedCfg.configPath, 'run', namedCfg.tunnelId || namedCfg.tunnelName],
            { windowsHide: true }
          );
        } catch (err) {
          slot.inFlightAction = null;
          slot.lastError = redactText(`Failed to spawn cloudflared Named Tunnel: ${err.message}`);
          slot.state = TUNNEL_STATES.FAILED;
          this.running = false;
          this.publicUrl = null;
          eventBus.emit('tunnel_status', this.getStatus());
          return reject(new Error(slot.lastError));
        }
        const handle = createManagedProcessHandle(proc);
        this.cfNamedProc = proc;
        this.cfNamedHandle = handle;
        let settled = false;
        let validationStarted = false;
        const lineBuffers = { stdout: '', stderr: '' };

        const triggerValidation = () => {
          if (validationStarted) return;
          validationStarted = true;
          slot.inFlightAction = 'validating';
          slot.state = TUNNEL_STATES.VALIDATING;
          eventBus.emit('tunnel_status', this.getStatus());
          setTimeout(async () => {
            if (this.cfNamedProc !== proc) return;
            const check = await this.testMcpEndpoint(mcpUrl, authToken, requireAuth, TUNNEL_MODES.CLOUDFLARE_NAMED, opts);
            if (this.cfNamedProc !== proc) return;
            slot.inFlightAction = null;
            slot.validation = check;
            if (isValidationPassed(check)) {
              slot.state = TUNNEL_STATES.READY;
              slot.lastError = null;
              eventBus.log('info', 'cloudflare_named', `Named Tunnel Ready — Validated: ${mcpUrl} (${check.toolsCount} tools)`);
            } else if (isValidationTimedOut(check)) {
              slot.state = TUNNEL_STATES.VALIDATION_TIMEOUT;
              slot.lastError = redactText(check.error || 'Initial MCP validation timed out. Tunnel is active — retry validation without reconfiguring.');
              eventBus.log('warn', 'cloudflare_named', slot.lastError);
            } else {
              slot.state = TUNNEL_STATES.FAILED;
              slot.lastError = redactText(`Endpoint validation failed: ${check.error || 'MCP check did not pass'}`);
              eventBus.log('error', 'cloudflare_named', slot.lastError);
            }
            eventBus.emit('tunnel_status', this.getStatus());
            if (!settled) {
              settled = true;
              resolve(this.getStatus());
            }
          }, 2000);
        };

        const processLine = (raw) => {
          const line = raw.trim();
          if (!line) return;
          eventBus.log('info', 'cloudflare_named', redactText(line));
          if (/Registered tunnel connection/i.test(line)) {
            slot.state = TUNNEL_STATES.ACTIVE;
            eventBus.emit('tunnel_status', this.getStatus());
            triggerValidation();
          }
        };

        const makeStreamHandler = (name) => (buf) => {
          lineBuffers[name] += buf.toString('utf8');
          const parts = lineBuffers[name].split(/\r?\n/);
          lineBuffers[name] = parts.pop() || '';
          for (const l of parts) processLine(l);
        };

        if (proc.stdout) proc.stdout.on('data', makeStreamHandler('stdout'));
        if (proc.stderr) proc.stderr.on('data', makeStreamHandler('stderr'));

        const onExited = (code, signal) => {
          if (lineBuffers.stdout) { processLine(lineBuffers.stdout); lineBuffers.stdout = ''; }
          if (lineBuffers.stderr) { processLine(lineBuffers.stderr); lineBuffers.stderr = ''; }
          if (this.cfNamedProc === proc) {
            eventBus.log('warn', 'cloudflare_named', `Named Tunnel exited (code=${code}, signal=${signal || 'none'})`);
            this.cfNamedProc = null;
            this.cfNamedHandle = null;
            slot.inFlightAction = null;
            if (this.activeProvider === TUNNEL_MODES.CLOUDFLARE_NAMED) {
              this.running = false;
              this.publicUrl = null;
              slot.state = code === 0 ? TUNNEL_STATES.STOPPED : TUNNEL_STATES.FAILED;
              if (code !== 0 && !slot.lastError) {
                slot.lastError = `Named Tunnel exited unexpectedly (code ${code}).`;
              }
              eventBus.emit('tunnel_status', this.getStatus());
            }
          }
          if (!settled) {
            settled = true;
            reject(new Error(slot.lastError || `Named Tunnel exited before becoming active (code ${code}).`));
          }
        };

        proc.on('error', (err) => {
          slot.inFlightAction = null;
          slot.lastError = redactText(`cloudflared Named Tunnel error: ${err.message}`);
          slot.state = TUNNEL_STATES.FAILED;
          if (this.cfNamedProc === proc && handle.state === 'exited') {
            this.cfNamedProc = null;
            this.cfNamedHandle = null;
          }
          if (this.activeProvider === TUNNEL_MODES.CLOUDFLARE_NAMED) {
            this.running = false;
            this.publicUrl = null;
          }
          eventBus.emit('tunnel_status', this.getStatus());
          if (!settled) {
            settled = true;
            reject(new Error(slot.lastError));
          }
        });

        proc.once('exit', (code, signal) => onExited(code, signal));
        proc.once('close', (code, signal) => onExited(code, signal));

        const startTimer = setTimeout(() => {
          if (!settled) {
            settled = true;
            slot.inFlightAction = null;
            slot.lastError = 'Timed out waiting for Cloudflare Named Tunnel connection registration.';
            slot.state = TUNNEL_STATES.FAILED;
            eventBus.emit('tunnel_status', this.getStatus());
            resolve(this.getStatus());
          }
        }, 22000);
        if (startTimer && typeof startTimer.unref === 'function') startTimer.unref();
      });
    });
  }

  async _stopCloudflareNamedUnlocked(opts = {}) {
    const slot = this.modeStates.cloudflare_named;
    const handle = this.cfNamedHandle || (this.cfNamedProc ? createManagedProcessHandle(this.cfNamedProc) : null);
    if (handle) {
      this.cfNamedHandle = handle;
      const term = await this._terminateManagedProcess(handle, {
        label: 'cloudflare_named',
        gracefulTimeoutMs: opts.gracefulTimeoutMs ?? 2000,
        forceTimeoutMs: opts.forceTimeoutMs ?? 3000,
        signal: opts.signal || null,
      });
      if (!term.confirmed) {
        slot.inFlightAction = null;
        slot.lastError = term.error;
        slot.state = TUNNEL_STATES.FAILED;
        eventBus.log('error', 'cloudflare_named', term.error);
        eventBus.emit('tunnel_status', this.getStatus());
        return { ...this.getStatus(), stopOk: false, stopError: term.error };
      }
      this.cfNamedProc = null;
      this.cfNamedHandle = null;
    }
    this.cfNamedSessionStartedAt = null;
    slot.inFlightAction = null;
    slot.validation = null;
    slot.endpointUrl = null;
    slot.lastError = null;
    slot.wasStopped = true;
    slot.state = TUNNEL_STATES.STOPPED;
    if (this.activeProvider === TUNNEL_MODES.CLOUDFLARE_NAMED) {
      this.running = false;
      this.activeProvider = null;
      this.publicUrl = null;
    }
    eventBus.emit('tunnel_status', this.getStatus());
    return { ...this.getStatus(), stopOk: true };
  }

  async stopCloudflareNamed(opts = {}) {
    return this._withCfNamedLock(() => this._stopCloudflareNamedUnlocked(opts));
  }

  /* ================= REMOVED IN v1.6.0: CLOUDFLARE QUICK TUNNEL ================= */
  async startCloudflareQuick() {
    throw new Error('Cloudflare Quick Tunnel has been removed in v1.6.0. Please use Tailscale Funnel or Cloudflare Named Tunnel for a persistent HTTPS endpoint.');
  }

  async stopCloudflareQuick(opts = {}) {
    const slot = this.modeStates.cloudflare_quick;
    const handle = this.cfQuickHandle || (this.cfQuickProc ? createManagedProcessHandle(this.cfQuickProc) : null);
    if (handle) {
      this.cfQuickHandle = handle;
      const term = await this._terminateManagedProcess(handle, {
        label: 'cloudflare_quick',
        gracefulTimeoutMs: opts.gracefulTimeoutMs ?? 1500,
        forceTimeoutMs: opts.forceTimeoutMs ?? 2500,
        signal: opts.signal || null,
      });
      if (!term.confirmed) {
        slot.inFlightAction = null;
        slot.lastError = term.error;
        slot.state = TUNNEL_STATES.FAILED;
        eventBus.log('error', 'cloudflare_quick', term.error);
        eventBus.emit('tunnel_status', this.getStatus());
        return { ...this.getStatus(), stopOk: false, stopError: term.error };
      }
      this.cfQuickProc = null;
      this.cfQuickHandle = null;
    }
    this.cfQuickSessionStartedAt = null;
    slot.inFlightAction = null;
    slot.validation = null;
    slot.endpointUrl = null;
    slot.wasStopped = true;
    slot.state = TUNNEL_STATES.STOPPED;
    if (this.activeProvider === TUNNEL_MODES.CLOUDFLARE_QUICK) {
      this.running = false;
      this.activeProvider = null;
      this.publicUrl = null;
    }
    eventBus.emit('tunnel_status', this.getStatus());
    return { ...this.getStatus(), stopOk: true };
  }

  // Backward-compatible alias for clean shutdown
  async stopCloudflare(opts = {}) {
    const q = await this.stopCloudflareQuick(opts);
    const n = await this.stopCloudflareNamed(opts);
    return { ...n, stopOk: Boolean(q.stopOk && n.stopOk) };
  }

  /* ================= ENDPOINT VALIDATION & LIFECYCLE ================= */
  async testMcpEndpoint(mcpUrl, authToken, requireAuth = true, providerHint = null, opts = {}) {
    const cleanMcp = String(mcpUrl || '').trim();
    const healthUrl = cleanMcp.replace(/\/mcp\/?$/i, '/health');
    const authHeaders = requireAuth && authToken ? { Authorization: `Bearer ${authToken}` } : {};
    const timeoutMs = Math.max(2000, Math.min(60000, Number(opts.timeoutMs) || 15000));
    const maxRetries = Math.max(0, Math.min(3, opts.maxRetries !== undefined ? Number(opts.maxRetries) : 2));
    const retryDelayMs = Math.max(250, Math.min(5000, Number(opts.retryDelayMs) || 2000));

    const isTransientError = (errMsg, httpStatus = 0) => {
      if (httpStatus === 502 || httpStatus === 503 || httpStatus === 504) return true;
      return /timed out|ETIMEDOUT|ECONNRESET|EAI_AGAIN|socket hang up/i.test(String(errMsg || ''));
    };

    const report = {
      url: cleanMcp,
      ts: new Date().toISOString(),
      healthOk: false,
      initializeOk: false,
      toolsListOk: false,
      toolsCount: 0,
      ok: false,
      timedOut: false,
      attempts: 0,
      timeoutMs,
      sseNote:
        providerHint === TUNNEL_MODES.CLOUDFLARE_QUICK
          ? 'Cloudflare Quick Tunnel uses JSON-RPC POST mode (SSE streams are not supported).'
          : null,
      error: null,
    };

    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      report.attempts = attempt;
      report.healthOk = false;
      report.initializeOk = false;
      report.toolsListOk = false;
      report.toolsCount = 0;
      report.timedOut = false;
      report.error = null;

      try {
        const h = await httpRequestJson(healthUrl, 'GET', null, {}, timeoutMs);
        report.healthOk = h.status === 200 && !!h.json?.ok;
        if (!report.healthOk && isTransientError('', h.status) && attempt <= maxRetries) {
          eventBus.log('warn', 'tunnel', `Validation attempt ${attempt}/${maxRetries + 1}: /health HTTP ${h.status}, retrying...`);
          await new Promise((r) => setTimeout(r, retryDelayMs));
          continue;
        }

        const initRes = await httpRequestJson(
          cleanMcp,
          'POST',
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2025-03-26', clientInfo: { name: 'sdr-selftest', version: APP_VERSION } },
          },
          authHeaders,
          timeoutMs
        );
        report.initializeOk = initRes.status === 200 && !!initRes.json?.result?.serverInfo;

        const listRes = await httpRequestJson(
          cleanMcp,
          'POST',
          { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
          authHeaders,
          timeoutMs
        );
        if (listRes.status === 200 && Array.isArray(listRes.json?.result?.tools)) {
          report.toolsListOk = true;
          report.toolsCount = listRes.json.result.tools.length;
        }

        report.ok = isValidationPassed(report);
        if (report.ok) break;

        report.error = `health=${report.healthOk} init=${report.initializeOk} tools=${report.toolsListOk}`;
        const transientStatus = [h.status, initRes.status, listRes.status].find((s) => s === 502 || s === 503 || s === 504);
        if (transientStatus && attempt <= maxRetries) {
          eventBus.log('warn', 'tunnel', `Validation attempt ${attempt}/${maxRetries + 1}: transient HTTP ${transientStatus}, retrying...`);
          await new Promise((r) => setTimeout(r, retryDelayMs));
          continue;
        }
        break;
      } catch (err) {
        const msg = err.message || String(err);
        const isTimeout = /timed out|ETIMEDOUT/i.test(msg);
        report.timedOut = isTimeout;
        report.error = isTimeout
          ? `Validation timed out after ${timeoutMs}ms (attempt ${attempt}/${maxRetries + 1})`
          : msg;
        if (isTransientError(msg) && attempt <= maxRetries) {
          eventBus.log('warn', 'tunnel', `Validation attempt ${attempt}/${maxRetries + 1} timed out/transient (${msg}); retrying in ${retryDelayMs}ms...`);
          await new Promise((r) => setTimeout(r, retryDelayMs));
          continue;
        }
        break;
      }
    }

    const slot = providerHint ? this.getModeState(providerHint) : null;
    if (slot) {
      slot.validation = report;
      if (report.ok && slot.endpointUrl) {
        slot.state = TUNNEL_STATES.READY;
        slot.lastError = null;
      } else if (isValidationTimedOut(report) && slot.endpointUrl) {
        slot.state = TUNNEL_STATES.VALIDATION_TIMEOUT;
        slot.lastError = report.error;
      } else if (!report.ok && slot.endpointUrl) {
        slot.state = TUNNEL_STATES.FAILED;
        slot.lastError = report.error;
      }
      eventBus.emit('tunnel_status', this.getStatus());
    }
    return report;
  }

  async stop(provider = null, opts = {}) {
    if (provider === TUNNEL_MODES.CLOUDFLARE_QUICK || provider === 'cloudflare') {
      return this.stopCloudflareQuick(opts);
    }
    if (provider === TUNNEL_MODES.CLOUDFLARE_NAMED) {
      return this.stopCloudflareNamed(opts);
    }
    if (provider === TUNNEL_MODES.TAILSCALE) {
      return this.stopTailscaleFunnel(opts);
    }
    const failedProviders = [];
    const q = await this.stopCloudflareQuick(opts);
    if (q && q.stopOk === false) failedProviders.push({ provider: 'cloudflare_quick', error: q.stopError });
    const n = await this.stopCloudflareNamed(opts);
    if (n && n.stopOk === false) failedProviders.push({ provider: 'cloudflare_named', error: n.stopError });
    if (this.activeProvider === TUNNEL_MODES.TAILSCALE || this.tailscaleStartedByApp) {
      const t = await this.stopTailscaleFunnel(opts);
      if (t && t.stopOk === false) failedProviders.push({ provider: 'tailscale', error: t.stopError });
    }
    return {
      ...this.getStatus(),
      stopOk: failedProviders.length === 0,
      failedProviders,
    };
  }

  async cancelOnboarding(mode = null) {
    const slot = mode ? this.getModeState(mode) : null;
    if (slot) {
      slot.inFlightAction = null;
      if (slot.state !== TUNNEL_STATES.READY) {
        if (mode === TUNNEL_MODES.CLOUDFLARE_QUICK) await this.stopCloudflareQuick();
        if (mode === TUNNEL_MODES.CLOUDFLARE_NAMED) await this.stopCloudflareNamed();
        if (mode === TUNNEL_MODES.TAILSCALE && this.activeProvider === TUNNEL_MODES.TAILSCALE) {
          await this.stopTailscaleFunnel();
        }
      }
    }
    eventBus.emit('tunnel_status', this.getStatus());
    return this.getStatus();
  }

  buildAuthoritativePrereqs() {
    const mapTone = (state) => {
      if (state === TUNNEL_STATES.READY) return 'ready';
      if (state === TUNNEL_STATES.NOT_INSTALLED) return 'missing';
      if (state === TUNNEL_STATES.FAILED) return 'danger';
      if (state === TUNNEL_STATES.VALIDATION_TIMEOUT) return 'warn';
      return 'signin';
    };

    const tsState = this.modeStates.tailscale.state;
    const tsDisplay = getStateDisplayMeta(tsState);
    const namedState = this.modeStates.cloudflare_named.state;
    const namedDisplay = getStateDisplayMeta(namedState);

    return [
      {
        id: 'core_runtime',
        name: 'Core MCP Engine (Bundled)',
        status: 'ready',
        statusLabel: 'Ready',
        version: `Electron ${process.versions.electron} / Node ${process.versions.node}`,
        note: 'Built directly inside Super-Desktop-Remote.',
      },
      {
        id: 'screen_capture',
        name: 'Native Windows Screen Capture (Bundled)',
        status: 'ready',
        statusLabel: 'Ready',
        version: 'Built-in desktopCapturer',
        note: 'Returns live desktop/window screenshots in chat.',
      },
      {
        id: 'tailscale',
        name: 'Tailscale Funnel (Permanent HTTPS)',
        status: mapTone(tsState),
        statusLabel: tsDisplay.label,
        state: tsState,
        version: `${tsDisplay.label}${this.lastTailscaleMeta.dnsName ? ` (${this.lastTailscaleMeta.dnsName})` : ''}`,
        note: 'Independent permanent HTTPS tunnel via Tailnet.',
      },
      {
        id: 'cloudflare_named',
        name: 'Cloudflare Named Tunnel (Permanent HTTPS)',
        status: mapTone(namedState),
        statusLabel: namedDisplay.label,
        state: namedState,
        version: `${namedDisplay.label}${this.lastCloudflareNamedMeta.hostname ? ` (${this.lastCloudflareNamedMeta.hostname})` : ''}`,
        note: 'Independent permanent HTTPS tunnel using your Cloudflare domain.',
      },
    ];
  }

  async checkPrereqs(savedNamedCfg = {}) {
    await this.getTailscaleInfo();
    await this.getCloudflareInfo();
    await this.getCloudflareNamedInfo(savedNamedCfg);
    return this.buildAuthoritativePrereqs();
  }
}

module.exports = TunnelManager;
module.exports.parseTailscaleFunnelJson = parseTailscaleFunnelJson;
module.exports.parseTailscaleFunnelText = parseTailscaleFunnelText;
module.exports.createManagedProcessHandle = createManagedProcessHandle;
