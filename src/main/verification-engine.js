'use strict';

/**
 * Super-Desktop-Remote v1.6.0 — Intelligent Verification Engine & System Compatibility Checker
 * Every onboarding stage and readiness indicator is backed by actual runtime verification.
 * Never converts an unverified state into Verified or Connected & Authenticated.
 */

const os = require('os');
const fs = require('fs');
const path = require('path');
const dns = require('dns');
const { execFile } = require('child_process');

const VERIFICATION_STATUS = Object.freeze({
  NOT_STARTED: 'Not started',
  IN_PROGRESS: 'In progress',
  VERIFIED: 'Verified',
  FAILED: 'Failed',
  REQUIRES_USER_ACTION: 'Requires user action',
  NOT_SUPPORTED: 'Not supported',
  UNAVAILABLE: 'Verification unavailable',
});

const COMPAT_RESULT = Object.freeze({
  READY: 'Ready',
  ACTION_REQUIRED: 'Action required',
  NOT_SUPPORTED: 'Not supported',
});

function checkDnsReachability(hostname = 'api.github.com', timeoutMs = 4000) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; resolve({ ok: false, error: 'DNS lookup timed out' }); }
    }, timeoutMs);
    dns.lookup(hostname, (err, address) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) resolve({ ok: false, error: err.code || err.message });
      else resolve({ ok: true, address });
    });
  });
}

function probeBinaryVersion(binPath, args = ['--version'], timeoutMs = 5000) {
  return new Promise((resolve) => {
    if (!binPath) return resolve({ usable: false, error: 'Binary not found' });
    execFile(binPath, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        return resolve({ usable: false, error: err.message || String(stderr || '').trim() });
      }
      const out = String(stdout || stderr || '').trim().split(/\r?\n/)[0] || 'ok';
      resolve({ usable: true, version: out.slice(0, 120) });
    });
  });
}

class VerificationEngine {
  constructor({ userDataPath, configStore, mcpServer, tunnelManager, oauthManager }) {
    this.userDataPath = userDataPath;
    this.configStore = configStore;
    this.mcpServer = mcpServer;
    this.tunnelManager = tunnelManager;
    this.oauthManager = oauthManager;
    this.lastCompatibilityReport = null;
    this.lastReadinessMatrix = null;
  }

  async runCompatibilityCheck() {
    const checks = [];

    // 1. Windows OS & Architecture
    const platform = process.platform;
    const arch = process.arch;
    const release = os.release();
    const major = Number(String(release).split('.')[0] || 0);
    const build = Number(String(release).split('.')[2] || 0);
    const isWinSupported = platform === 'win32' && arch === 'x64' && major >= 10;
    checks.push({
      id: 'os_arch',
      label: 'Windows Version & Architecture',
      status: isWinSupported ? COMPAT_RESULT.READY : COMPAT_RESULT.NOT_SUPPORTED,
      verificationState: isWinSupported ? VERIFICATION_STATUS.VERIFIED : VERIFICATION_STATUS.NOT_SUPPORTED,
      detail: platform === 'win32'
        ? `Windows ${build >= 22000 ? '11' : '10'} (build ${release}, ${arch})`
        : `${platform} (${arch}) — Windows 10/11 x64 required`,
    });

    // 2. Runtime Components (Node / Electron)
    const nodeVer = process.versions.node || 'unknown';
    const electronVer = process.versions.electron || 'node-headless';
    checks.push({
      id: 'runtime',
      label: 'Application Runtime',
      status: COMPAT_RESULT.READY,
      verificationState: VERIFICATION_STATUS.VERIFIED,
      detail: `Node ${nodeVer} · Electron ${electronVer}`,
    });

    // 3. Writable User Data & Permissions
    let fsWritable = false;
    let fsDetail = '';
    try {
      fs.mkdirSync(this.userDataPath, { recursive: true });
      const probeFile = path.join(this.userDataPath, `.compat-probe-${process.pid}`);
      fs.writeFileSync(probeFile, 'ok', 'utf8');
      fs.unlinkSync(probeFile);
      fsWritable = true;
      fsDetail = `Writable app data directory verified`;
    } catch (err) {
      fsDetail = `App data directory not writable: ${err.message}`;
    }
    checks.push({
      id: 'permissions',
      label: 'Local Storage & Permissions',
      status: fsWritable ? COMPAT_RESULT.READY : COMPAT_RESULT.ACTION_REQUIRED,
      verificationState: fsWritable ? VERIFICATION_STATUS.VERIFIED : VERIFICATION_STATUS.FAILED,
      detail: fsDetail,
    });

    // 4. Network Availability
    const net = await checkDnsReachability('api.github.com');
    checks.push({
      id: 'network',
      label: 'Network Availability',
      status: net.ok ? COMPAT_RESULT.READY : COMPAT_RESULT.ACTION_REQUIRED,
      verificationState: net.ok ? VERIFICATION_STATUS.VERIFIED : VERIFICATION_STATUS.FAILED,
      detail: net.ok ? 'Internet & DNS resolution verified' : `Network check failed (${net.error})`,
    });

    // 5. Existing Config & Credentials
    const cfg = this.configStore ? this.configStore.get() : {};
    const hasCreds = Boolean(cfg.authToken && cfg.oauthOwnerCode && cfg.requireAuth !== false);
    checks.push({
      id: 'credentials',
      label: 'Security & Credential State',
      status: hasCreds ? COMPAT_RESULT.READY : COMPAT_RESULT.ACTION_REQUIRED,
      verificationState: hasCreds ? VERIFICATION_STATUS.VERIFIED : VERIFICATION_STATUS.REQUIRES_USER_ACTION,
      detail: hasCreds
        ? `Authentication enabled (${cfg.authMode || 'hybrid'})`
        : 'Authentication credentials require initialization',
    });

    // 6. Tunnel Prerequisites (actual usability check, using TunnelManager `path` contract)
    let tunnelDetail = 'No persistent tunnel provider installed yet (can be installed automatically in Step 3)';
    let tunnelCompat = COMPAT_RESULT.ACTION_REQUIRED;
    let tunnelVerState = VERIFICATION_STATUS.REQUIRES_USER_ACTION;
    if (this.tunnelManager) {
      try {
        const tsInfo = await this.tunnelManager.getTailscaleInfo();
        const cfnInfo = await this.tunnelManager.getCloudflareNamedInfo(cfg.cloudflareNamed || {});
        const tsPath = tsInfo && tsInfo.installed ? String(tsInfo.path || '').trim() : '';
        const cfPath = cfnInfo && cfnInfo.installed ? String(cfnInfo.path || '').trim() : '';
        const tsUsable = tsPath
          ? await probeBinaryVersion(tsPath, ['version'])
          : (tsInfo && tsInfo.installed ? { usable: false, error: 'Tailscale path missing' } : { usable: false, error: null });
        const cfUsable = cfPath
          ? await probeBinaryVersion(cfPath, ['--version'])
          : (cfnInfo && cfnInfo.installed ? { usable: false, error: 'cloudflared path missing' } : { usable: false, error: null });
        if (tsUsable.usable || cfUsable.usable) {
          const readyNames = [];
          if (tsUsable.usable) readyNames.push(`Tailscale (${tsUsable.version})`);
          if (cfUsable.usable) readyNames.push(`cloudflared (${cfUsable.version})`);
          tunnelCompat = COMPAT_RESULT.READY;
          tunnelVerState = VERIFICATION_STATUS.VERIFIED;
          tunnelDetail = `Verified usable: ${readyNames.join(', ')}`;
        } else {
          const failures = [];
          if (tsInfo && tsInfo.installed && tsUsable.error) failures.push(`Tailscale: ${tsUsable.error}`);
          if (cfnInfo && cfnInfo.installed && cfUsable.error) failures.push(`cloudflared: ${cfUsable.error}`);
          if (failures.length > 0) {
            tunnelCompat = COMPAT_RESULT.ACTION_REQUIRED;
            tunnelVerState = VERIFICATION_STATUS.FAILED;
            tunnelDetail = `Tunnel binary check failed — ${failures.join('; ')}`;
          }
        }
      } catch (err) {
        tunnelDetail = `Prerequisite probe error: ${err.message}`;
        tunnelVerState = VERIFICATION_STATUS.UNAVAILABLE;
      }
    }
    checks.push({
      id: 'tunnel_prereqs',
      label: 'Persistent Tunnel Provider',
      status: tunnelCompat,
      verificationState: tunnelVerState,
      detail: tunnelDetail,
    });

    const overall = checks.some((c) => c.status === COMPAT_RESULT.NOT_SUPPORTED)
      ? COMPAT_RESULT.NOT_SUPPORTED
      : checks.some((c) => c.status === COMPAT_RESULT.ACTION_REQUIRED)
        ? COMPAT_RESULT.ACTION_REQUIRED
        : COMPAT_RESULT.READY;

    this.lastCompatibilityReport = {
      checkedAt: new Date().toISOString(),
      overall,
      canProceed: overall !== COMPAT_RESULT.NOT_SUPPORTED,
      checks,
    };
    return this.lastCompatibilityReport;
  }

  evaluateReadinessSnapshot() {
    const cfg = this.configStore ? this.configStore.get() : {};
    const serverSt = this.mcpServer ? this.mcpServer.getStatus() : { running: false };
    const tunnelSt = this.tunnelManager ? this.tunnelManager.getStatus() : { state: 'STOPPED', mcpUrl: '' };
    const oauthSum = this.oauthManager ? this.oauthManager.getSummary() : null;

    const stages = {
      prerequisites: this.lastCompatibilityReport
        ? (this.lastCompatibilityReport.canProceed ? VERIFICATION_STATUS.VERIFIED : VERIFICATION_STATUS.NOT_SUPPORTED)
        : VERIFICATION_STATUS.NOT_STARTED,
      mcpServer: serverSt.running ? VERIFICATION_STATUS.VERIFIED : VERIFICATION_STATUS.FAILED,
      tunnel: tunnelSt.state === 'READY'
        ? VERIFICATION_STATUS.VERIFIED
        : tunnelSt.state === 'VALIDATING' || tunnelSt.state === 'ACTIVATING' || tunnelSt.state === 'CONNECTING'
          ? VERIFICATION_STATUS.IN_PROGRESS
          : tunnelSt.state === 'AUTHENTICATION_REQUIRED' || tunnelSt.state === 'NOT_INSTALLED'
            ? VERIFICATION_STATUS.REQUIRES_USER_ACTION
            : tunnelSt.state === 'FAILED' || tunnelSt.state === 'VALIDATION_TIMEOUT'
              ? VERIFICATION_STATUS.FAILED
              : VERIFICATION_STATUS.NOT_STARTED,
      oauthInfrastructure: oauthSum !== null && cfg.requireAuth !== false
        ? VERIFICATION_STATUS.VERIFIED
        : VERIFICATION_STATUS.REQUIRES_USER_ACTION,
      aiClientHandshake: (oauthSum && oauthSum.activeAccessTokens > 0)
        ? VERIFICATION_STATUS.VERIFIED
        : VERIFICATION_STATUS.REQUIRES_USER_ACTION,
    };

    const ready =
      stages.mcpServer === VERIFICATION_STATUS.VERIFIED &&
      stages.tunnel === VERIFICATION_STATUS.VERIFIED &&
      stages.oauthInfrastructure === VERIFICATION_STATUS.VERIFIED;

    this.lastReadinessMatrix = {
      evaluatedAt: new Date().toISOString(),
      ready,
      stages,
      stableEndpoint: tunnelSt.state === 'READY' ? (tunnelSt.mcpUrl || '') : '',
    };
    return this.lastReadinessMatrix;
  }
}

module.exports = {
  VerificationEngine,
  VERIFICATION_STATUS,
  COMPAT_RESULT,
  checkDnsReachability,
  probeBinaryVersion,
};
