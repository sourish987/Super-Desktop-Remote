'use strict';

/**
 * Super-Desktop-Remote v1.6.0 — Consumer-Grade Product Transformation Verification Suite
 * Runs on isolated loopback port 18801 (never touches 8787 or live desktop app state).
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const Module = require('module');
const os = require('os');
const path = require('path');

// Electron stub for headless Node.js test execution
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      desktopCapturer: { getSources: async () => [] },
      clipboard: { readText: () => '', writeText: () => {} },
      screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ size: { width: 1920, height: 1080 } }) },
    };
  }
  return origLoad.apply(this, arguments);
};

const { ConfigStore } = require('../src/main/config-store');
const { OAuthManager } = require('../src/main/oauth-manager');
const McpHttpServer = require('../src/main/mcp-server');
const { VerificationEngine, VERIFICATION_STATUS, COMPAT_RESULT } = require('../src/main/verification-engine');
const { UpdateManager, parseSemver, compareSemver, resolveExpectedSha256 } = require('../src/main/update-manager');
const { LifecycleManager } = require('../src/main/lifecycle-manager');
const eventBus = require('../src/main/event-bus');

const rootDir = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(rootDir, 'package-lock.json'), 'utf8'));
const mainSrc = fs.readFileSync(path.join(rootDir, 'src/main/main.js'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(rootDir, 'src/main/preload.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(rootDir, 'src/renderer/index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(rootDir, 'src/renderer/app.js'), 'utf8');

function httpReq(url, method = 'GET', body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const payload = body === null ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const reqHeaders = { ...headers };
    if (payload !== null && !reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
    if (payload !== null) reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    const req = http.request(u, { method, headers: reqHeaders, timeout: 8000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

(async () => {
  console.log('\n=== Super-Desktop-Remote v1.6.0 Consumer Transformation Verification ===\n');
  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      failed++;
      console.error(`  [FAIL] ${name}\n         ${err.message}`);
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-v160-'));
  const port = 18801;
  const baseUrl = `http://127.0.0.1:${port}`;
  let server = null;

  try {
    await test('V16-01: Version consistency (centralized APP_VERSION from package.json; no stale 1.5.0 identifiers)', () => {
      assert.strictEqual(pkg.version, '1.6.0');
      assert.strictEqual(lock.version, '1.6.0');
      assert(mainSrc.includes("const { version: APP_VERSION } = require('../../package.json');"));
      assert(mainSrc.includes('version: APP_VERSION'));
      assert(mainSrc.includes('title: `Super-Desktop-Remote v${APP_VERSION}`'));
      assert(!/version:\s*'1\.5\.0'|Super-Desktop-Remote\/1\.5\.0/.test(mainSrc), 'main.js must not contain stale 1.5.0');
      const tmSrc = fs.readFileSync(path.join(rootDir, 'src/main/tunnel-manager.js'), 'utf8');
      assert(!/version:\s*'1\.5\.0'|Super-Desktop-Remote\/1\.5\.0/.test(tmSrc), 'tunnel-manager.js must not contain stale 1.5.0');
      assert(indexHtml.includes('<title>Super-Desktop-Remote v1.6.0</title>'));
      assert(appJs.includes("version: '1.6.0'"));
    });

    await test('V16-02: Complete Cloudflare Quick Tunnel removal from v1.6.0 UI and IPC gates', () => {
      assert(!indexHtml.includes('wiz-opt-cloudflare_quick'), 'Quick Tunnel onboarding option must be removed');
      assert(!indexHtml.includes('wiz-flow-cloudflare_quick'), 'Quick Tunnel wizard flow must be removed');
      assert(!indexHtml.includes('panel-cloudflare_quick'), 'Quick Tunnel dashboard panel must be removed');
      assert(!/trycloudflare\.com/i.test(indexHtml), 'trycloudflare.com must not appear in index.html');
      assert(!/cloudflare_quick/i.test(appJs), 'cloudflare_quick must not appear in app.js');
      assert(mainSrc.includes('Cloudflare Quick Tunnel has been removed in v1.6.0'));
      assert(mainSrc.includes('Cloudflare Quick Tunnel is not supported in v1.6.0'));
    });

    await test('V16-03: Safe non-destructive migration of legacy cloudflare_quick config (credentials & roots preserved)', () => {
      const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-mig-'));
      fs.writeFileSync(
        path.join(migDir, 'config.json'),
        JSON.stringify({
          port: 8787,
          authToken: 'sdr_preserved_token_abc123',
          oauthOwnerCode: 'sdr_owner_preserved_xyz',
          preferredProvider: 'cloudflare_quick',
          onboardingMode: 'cloudflare_quick',
          allowedRoots: ['D:\\Projects'],
          setupComplete: true,
        }),
        'utf8'
      );
      const store = new ConfigStore(migDir);
      const cfg = store.get();
      assert.strictEqual(cfg.preferredProvider, null, 'preferredProvider must migrate to null');
      assert.strictEqual(cfg.onboardingMode, null, 'onboardingMode must migrate to null');
      assert.strictEqual(cfg.migratedFromQuickTunnel, true, 'migratedFromQuickTunnel flag must be set');
      assert.strictEqual(cfg.authToken, 'sdr_preserved_token_abc123', 'authToken must be preserved');
      assert.strictEqual(cfg.oauthOwnerCode, 'sdr_owner_preserved_xyz', 'oauthOwnerCode must be preserved');
      assert.deepStrictEqual(cfg.allowedRoots, ['D:\\Projects'], 'allowedRoots must be preserved');
      fs.rmSync(migDir, { recursive: true, force: true });
    });

    await test('V16-04: 4-Stage Consumer Onboarding (Welcome -> Compat -> 2 Persistent Options -> Connect & Verify)', () => {
      assert(indexHtml.includes('id="wiz-screen-welcome"'));
      assert(indexHtml.includes('id="wiz-btn-get-started"'));
      assert(indexHtml.includes('id="wiz-screen-compat"'));
      assert(indexHtml.includes('id="wiz-screen-select"'));
      assert(indexHtml.includes('id="wiz-screen-flow"'));
      assert(indexHtml.includes('id="wiz-opt-tailscale"'));
      assert(indexHtml.includes('id="wiz-opt-cloudflare_named"'));
      assert(indexHtml.includes('User Account Control (UAC)'), 'Clear Windows UAC notice must be present');
      assert(!/Option A\s*[—-]|Option B\s*[—-]|Option C\s*[—-]/i.test(indexHtml), 'Zero internal Option A/B/C labels');
    });

    await test('V16-05: 9-Section Consumer Desktop Navigation & Learning Center present', () => {
      const requiredTabs = ['dashboard', 'setup', 'connections', 'tunnel', 'mcp', 'history', 'learning', 'permissions', 'about'];
      for (const t of requiredTabs) {
        assert(indexHtml.includes(`data-tab="${t}"`), `Missing nav button for ${t}`);
        assert(indexHtml.includes(`id="tab-${t}"`), `Missing tab section for ${t}`);
      }
      assert(indexHtml.includes('Learning Center'));
      assert(indexHtml.includes('In-App Software Updates'));
      assert(indexHtml.includes('System Readiness Overview'));
    });

    await test('V16-06: Intelligent Verification Engine & System Compatibility Check (no fake Connected state)', async () => {
      const cfgStore = new ConfigStore(tmpDir);
      cfgStore.update({ port, requireAuth: true, authMode: 'hybrid' });
      const oauth = new OAuthManager(tmpDir, cfgStore);
      server = new McpHttpServer(cfgStore, null, oauth);
      await server.start();

      const engine = new VerificationEngine({
        userDataPath: tmpDir,
        configStore: cfgStore,
        mcpServer: server,
        tunnelManager: {
          getStatus: () => ({ state: 'STOPPED', mcpUrl: '' }),
          getTailscaleInfo: async () => ({ installed: false }),
          getCloudflareNamedInfo: async () => ({ installed: false }),
        },
        oauthManager: oauth,
      });

      const compat = await engine.runCompatibilityCheck();
      assert([COMPAT_RESULT.READY, COMPAT_RESULT.ACTION_REQUIRED, COMPAT_RESULT.NOT_SUPPORTED].includes(compat.overall));
      assert(Array.isArray(compat.checks) && compat.checks.length >= 6);
      assert(compat.checks.some((c) => c.id === 'os_arch'));
      assert(compat.checks.some((c) => c.id === 'permissions' && c.status === COMPAT_RESULT.READY));

      const readiness = engine.evaluateReadinessSnapshot();
      assert.strictEqual(readiness.stages.mcpServer, VERIFICATION_STATUS.VERIFIED);
      assert.strictEqual(readiness.stages.tunnel, VERIFICATION_STATUS.NOT_STARTED);
      assert.strictEqual(readiness.stages.aiClientHandshake, VERIFICATION_STATUS.REQUIRES_USER_ACTION);
      assert.strictEqual(readiness.ready, false, 'Must NOT report ready when tunnel is not verified');
    });

    await test('V16-07: Live MCP server reports v1.6.0 on /health and initialize with OAuth 2.1 discovery', async () => {
      const cfgStore = new ConfigStore(tmpDir);
      const token = cfgStore.get().authToken;
      const health = await httpReq(`${baseUrl}/health`);
      assert.strictEqual(health.status, 200);
      assert.strictEqual(health.json.version, '1.6.0');

      const init = await httpReq(
        `${baseUrl}/mcp`,
        'POST',
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
        { Authorization: `Bearer ${token}` }
      );
      assert.strictEqual(init.status, 200);
      assert.strictEqual(init.json.result.serverInfo.version, '1.6.0');
    });

    await test('V16-08: LifecycleManager enforces bounded retries (maxRetries=3) & rejects Quick Tunnel / disabled auth', async () => {
      const cfgStore = new ConfigStore(tmpDir);
        const lm = new LifecycleManager({
        configStore: cfgStore,
        mcpServer: { running: true, port, start: async () => {} },
        tunnelManager: {
          getStatus: () => ({ state: 'FAILED' }),
          startTailscaleFunnel: async () => ({ state: 'FAILED', lastError: 'simulated failure' }),
        },
        eventBus,
        maxRetries: 3,
        baseBackoffMs: 0,
      });

      const quickBlock = await lm.attemptBoundedReconnect('cloudflare_quick');
      assert.strictEqual(quickBlock.ok, false);
      assert.strictEqual(quickBlock.reason, 'unsupported_provider');

      for (let i = 1; i <= 3; i++) {
        const r = await lm.attemptBoundedReconnect('tailscale');
        assert.strictEqual(r.ok, false);
        assert.strictEqual(lm.getStatus().retryCount, i);
      }
      const fourth = await lm.attemptBoundedReconnect('tailscale');
      assert.strictEqual(fourth.ok, false);
      assert.strictEqual(fourth.reason, 'retry_limit_reached');
      assert.strictEqual(lm.getStatus().exhausted, true);
      lm.stop();
    });

    await test('V16-09: UpdateManager SemVer comparison & HTTPS allowlisted download host enforcement', async () => {
      assert.deepStrictEqual(parseSemver('v1.6.0'), [1, 6, 0]);
      assert.strictEqual(compareSemver('1.6.1', '1.6.0'), 1);
      assert.strictEqual(compareSemver('1.6.0', '1.6.0'), 0);
      assert.strictEqual(compareSemver('1.5.9', '1.6.0'), -1);

      const um = new UpdateManager({ currentVersion: '1.6.0', userDataPath: tmpDir });
      await assert.rejects(
        () => um.downloadFileVerified('http://github.com/file.exe', path.join(tmpDir, 'x.exe')),
        /Untrusted update download host/
      );
      await assert.rejects(
        () => um.downloadFileVerified('https://evil.example.com/file.exe', path.join(tmpDir, 'x.exe')),
        /Untrusted update download host/
      );
    });

    await test('V16-10: Single-instance lock, trusted IPC wrapper, and zero renderer secret leakage preserved', () => {
      assert(mainSrc.includes('app.requestSingleInstanceLock()'));
      const rawIpc = mainSrc.match(/ipcMain\.handle\(/g) || [];
      assert.strictEqual(rawIpc.length, 1, 'All IPC handlers must remain wrapped in handleTrusted()');
      assert(!appJs.includes('state.config?.authToken'));
      assert(!appJs.includes('state.config?.oauthOwnerCode'));
      assert(preloadSrc.includes("ipcRenderer.invoke('compat:check')"));
      assert(preloadSrc.includes("ipcRenderer.invoke('update:check')"));
    });

    await test('V16-11: VerificationEngine uses TunnelManager `path` contract and fails closed on missing/broken binary', async () => {
      const cfgStore = new ConfigStore(tmpDir);
      // 1. Verify actual TunnelManager return shape keys (`path`, not `binaryPath`)
      const TunnelManager = require('../src/main/tunnel-manager');
      const tm = new TunnelManager(tmpDir);
      const realTsInfo = await tm.getTailscaleInfo();
      const realCfInfo = await tm.getCloudflareNamedInfo({});
      assert(Object.prototype.hasOwnProperty.call(realTsInfo, 'path'), 'getTailscaleInfo must expose path');
      assert(Object.prototype.hasOwnProperty.call(realCfInfo, 'path'), 'getCloudflareNamedInfo must expose path');

      // 2. Executable path works using `path` (node.exe stands in for installed binary responding to --version)
      const veOk = new VerificationEngine({
        userDataPath: tmpDir,
        configStore: cfgStore,
        tunnelManager: {
          getTailscaleInfo: async () => ({ installed: false, path: '' }),
          getCloudflareNamedInfo: async () => ({ installed: true, path: process.execPath }),
        },
      });
      const okRep = await veOk.runCompatibilityCheck();
      const okCheck = okRep.checks.find((c) => c.id === 'tunnel_prereqs');
      assert.strictEqual(okCheck.status, COMPAT_RESULT.READY, `Expected READY using path, got: ${JSON.stringify(okCheck)}`);
      assert.strictEqual(okCheck.verificationState, VERIFICATION_STATUS.VERIFIED);
      assert(okCheck.detail.includes('cloudflared'), 'Detail must identify verified cloudflared binary');

      // 3. Installed=true with missing/invalid path must NOT report READY
      const veBad = new VerificationEngine({
        userDataPath: tmpDir,
        configStore: cfgStore,
        tunnelManager: {
          getTailscaleInfo: async () => ({ installed: true, path: '' }),
          getCloudflareNamedInfo: async () => ({ installed: true, path: path.join(tmpDir, 'nonexistent-cloudflared.exe') }),
        },
      });
      const badRep = await veBad.runCompatibilityCheck();
      const badCheck = badRep.checks.find((c) => c.id === 'tunnel_prereqs');
      assert.strictEqual(badCheck.status, COMPAT_RESULT.ACTION_REQUIRED);
      assert.strictEqual(badCheck.verificationState, VERIFICATION_STATUS.FAILED);
      assert(/failed/i.test(badCheck.detail), 'Failure detail must explain why check failed');
    });

    await test('V16-12: OAuth client summary uses camelCase matching renderer UI and revoke rejects invalid IDs', () => {
      const oDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-oauth-ui-'));
      try {
        const cfgStore = new ConfigStore(oDir);
        const om = new OAuthManager(oDir, cfgStore);
        const reg = om.registerClient({
          client_name: 'ChatGPT Desktop Test',
          redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
        });
        assert.strictEqual(reg.status, 201);
        const sum = om.getSummary();
        assert.strictEqual(sum.clients.length, 1);
        const c = sum.clients[0];
        assert.strictEqual(c.clientName, 'ChatGPT Desktop Test');
        assert.strictEqual(c.clientId, reg.body.client_id);
        assert.deepStrictEqual(c.redirectUris, ['https://chatgpt.com/connector_platform_oauth_redirect']);

        // Renderer must consume camelCase fields, never snake_case
        const renderBlock = (appJs.match(/function renderOAuthPanel\(\)[\s\S]*?\n\}/) || [])[0] || '';
        assert(renderBlock.includes('c.clientName'), 'renderOAuthPanel must read c.clientName');
        assert(renderBlock.includes('c.clientId'), 'renderOAuthPanel must read c.clientId');
        assert(renderBlock.includes('c.redirectUris'), 'renderOAuthPanel must read c.redirectUris');
        assert(!renderBlock.includes('c.client_name'), 'renderOAuthPanel must not read c.client_name');
        assert(!renderBlock.includes('c.client_id'), 'renderOAuthPanel must not read c.client_id');
        assert(!renderBlock.includes('c.redirect_uris'), 'renderOAuthPanel must not read c.redirect_uris');

        // Revoke rejects undefined/unknown IDs and succeeds for valid clientId
        assert.strictEqual(om.revokeClient(undefined).ok, false);
        assert.strictEqual(om.revokeClient('undefined').ok, false);
        assert.strictEqual(om.revokeClient('').ok, false);
        assert.strictEqual(om.revokeClient('sdr_cid_nonexistent').ok, false);
        assert.strictEqual(om.getSummary().clients.length, 1, 'Invalid revoke must not alter registered clients');
        const okRev = om.revokeClient(c.clientId);
        assert.strictEqual(okRev.ok, true);
        assert.strictEqual(om.getSummary().clients.length, 0);
      } finally {
        fs.rmSync(oDir, { recursive: true, force: true });
      }
    });

    await test('V16-13: HistoryStore redacts all OAuth credential patterns while preserving normal text', () => {
      const hDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-hist-redact-'));
      const { HistoryStore } = require('../src/main/history-store');
      const hs = new HistoryStore(hDir);
      try {
        hs.startNewRun({ clientName: 'redact-test' });
        const secrets = {
          at: 'sdro_at_AbCdEfGhIjKlMnOpQrSt',
          rt: 'sdro_rt_ZyXwVuTsRqPoNmLkJiHg',
          code: 'sdro_code_1234567890abcdef',
          csec: 'sdr_csec_SecretClientValue99',
          owner: 'sdr_owner_MyOwnerCode1234',
          rawOwner: 'myPlainOwnerCode',
          bearer: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
        };
        const rec = hs.recordToolStart({
          toolName: 'mock_oauth_diag',
          args: {
            note: 'Safe diagnostic note for project alpha',
            owner_code: secrets.rawOwner,
            oauthOwnerCode: secrets.owner,
            payload: `at=${secrets.at} rt=${secrets.rt} code=${secrets.code} csec=${secrets.csec}`,
          },
        });
        hs.recordToolFinish({
          toolCallId: rec.toolCallId,
          status: 'FAILED',
          durationMs: 12,
          resultPreview: `Authorization: ${secrets.bearer} owner_code=${secrets.rawOwner} ok=true`,
          errorText: `oauthOwnerCode="${secrets.rawOwner}" leaked ${secrets.at} ${secrets.rt} ${secrets.code} ${secrets.csec} ${secrets.owner}`,
          toolName: 'mock_oauth_diag',
        });

        const stored = hs.getToolCallDetail(rec.toolCallId).call;
        const serialized = `${stored.args_sanitized}\n${stored.result_preview}\n${stored.error_text}`;
        for (const [label, val] of Object.entries(secrets)) {
          assert(!serialized.includes(val), `Stored history leaked ${label}: ${val}`);
        }
        assert(stored.args_sanitized.includes('Safe diagnostic note for project alpha'), 'Non-sensitive text must be preserved');
        assert(stored.result_preview.includes('ok=true'), 'Non-sensitive result text must be preserved');
      } finally {
        hs.close();
        fs.rmSync(hDir, { recursive: true, force: true });
      }
    });

    await test('V16-14: ConfigStore atomic writes, failed rename rollback, interrupted tmp, and corrupt JSON preservation', async () => {
      const cDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-cfg-atomic-'));
      try {
        // 1. Normal save + reload preservation
        const store = new ConfigStore(cDir);
        const origToken = store.get().authToken;
        store.update({ port: 9123, allowedRoots: ['C:\\SafeRoot'] });
        const reloaded = new ConfigStore(cDir);
        assert.strictEqual(reloaded.get().port, 9123);
        assert.strictEqual(reloaded.get().authToken, origToken);
        assert.deepStrictEqual(reloaded.get().allowedRoots, ['C:\\SafeRoot']);

        // 2. Leftover interrupted .tmp file is ignored on load
        fs.writeFileSync(path.join(cDir, 'config.json.999.deadbeef.tmp'), '{"partial":', 'utf8');
        const afterTmp = new ConfigStore(cDir);
        assert.strictEqual(afterTmp.get().port, 9123);

        // 3. Failed rename preserves prior disk config AND in-memory state, and cleans up temp file
        const beforeText = fs.readFileSync(path.join(cDir, 'config.json'), 'utf8');
        const failingFs = {
          mkdirSync: fs.mkdirSync.bind(fs),
          existsSync: fs.existsSync.bind(fs),
          readFileSync: fs.readFileSync.bind(fs),
          openSync: fs.openSync.bind(fs),
          writeSync: fs.writeSync.bind(fs),
          fsyncSync: fs.fsyncSync.bind(fs),
          closeSync: fs.closeSync.bind(fs),
          unlinkSync: fs.unlinkSync.bind(fs),
          copyFileSync: fs.copyFileSync.bind(fs),
          renameSync: () => { throw new Error('Simulated EPERM rename failure'); },
        };
        const failStore = new ConfigStore(cDir, { fs: failingFs });
        assert.throws(() => failStore.update({ port: 9999 }), /EPERM/);
        assert.strictEqual(failStore.get().port, 9123, 'In-memory config must stay unchanged on failed save');
        assert.strictEqual(fs.readFileSync(path.join(cDir, 'config.json'), 'utf8'), beforeText, 'Disk config must stay unchanged');
        const leftoverTmps = fs.readdirSync(cDir).filter((f) => f.endsWith('.tmp') && !f.includes('deadbeef'));
        assert.strictEqual(leftoverTmps.length, 0, 'Temp file must be cleaned up on failed rename');

        // 4. Concurrent Promise.all updates preserve integrity (valid JSON, no corruption)
        const concStore = new ConfigStore(cDir);
        await Promise.all([
          Promise.resolve().then(() => concStore.update({ commandTimeoutMs: 41000 })),
          Promise.resolve().then(() => concStore.update({ screenshotQuality: 85 })),
          Promise.resolve().then(() => concStore.update({ validationTimeoutMs: 20000 })),
        ]);
        const afterConc = new ConfigStore(cDir).get();
        assert.strictEqual(afterConc.commandTimeoutMs, 41000);
        assert.strictEqual(afterConc.screenshotQuality, 85);
        assert.strictEqual(afterConc.validationTimeoutMs, 20000);

        // 5. Corrupt JSON preserved verbatim + forensic .corrupt.* backup created (never silently overwritten)
        const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-cfg-corrupt-'));
        try {
          const corruptContent = '{corrupted-json-payload';
          const badFile = path.join(badDir, 'config.json');
          fs.writeFileSync(badFile, corruptContent, 'utf8');
          const recStore = new ConfigStore(badDir);
          assert.strictEqual(recStore.get().configRecoveryWarning, true);
          assert(recStore.corruptBackupPath && fs.existsSync(recStore.corruptBackupPath), 'Forensic backup must exist');
          assert.strictEqual(fs.readFileSync(recStore.corruptBackupPath, 'utf8'), corruptContent);
          assert.strictEqual(fs.readFileSync(badFile, 'utf8'), corruptContent, 'Original corrupt config.json must NOT be overwritten');
        } finally {
          fs.rmSync(badDir, { recursive: true, force: true });
        }
      } finally {
        fs.rmSync(cDir, { recursive: true, force: true });
      }
    });

    await test('V16-15: TunnelManager removes cloudflare_quick from prereqs/status and blocks Quick Tunnel startup', async () => {
      const TunnelManager = require('../src/main/tunnel-manager');
      const tm = new TunnelManager(tmpDir);
      const prereqs = tm.buildAuthoritativePrereqs();
      assert(!prereqs.some((p) => p.id === 'cloudflare_quick'), 'cloudflare_quick must not appear in prereqs');
      assert(prereqs.some((p) => p.id === 'tailscale'), 'tailscale must remain in prereqs');
      assert(prereqs.some((p) => p.id === 'cloudflare_named'), 'cloudflare_named must remain in prereqs');

      const status = tm.getStatus();
      assert.strictEqual(status.temporary, false);
      assert.deepStrictEqual(Object.keys(status.modes).sort(), ['cloudflare_named', 'tailscale']);
      await assert.rejects(() => tm.startCloudflareQuick(8787), /removed in v1\.6\.0/i);
    });

    await test('V16-16: before-quit stops all managed tunnels (including Tailscale) before stopping MCP server', async () => {
      const quitBlock = (mainSrc.match(/app\.on\('before-quit'[\s\S]*?\n\}\);/) || [])[0] || '';
      assert(quitBlock.includes('await tunnelManager.stop()'), 'before-quit must call tunnelManager.stop()');
      assert(!quitBlock.includes('stopCloudflare()'), 'before-quit must not leave Tailscale running via stopCloudflare()');
      assert(
        quitBlock.indexOf('tunnelManager.stop()') < quitBlock.indexOf('mcpServer.stop()'),
        'Managed tunnels must stop BEFORE local MCP server shuts down'
      );

      const TunnelManager = require('../src/main/tunnel-manager');
      const tm = new TunnelManager(tmpDir);
      const calls = [];
      tm.stopCloudflareQuick = async () => { calls.push('cf_quick'); };
      tm.stopCloudflareNamed = async () => { calls.push('cf_named'); };
      tm.stopTailscaleFunnel = async () => { calls.push('tailscale'); tm.activeProvider = null; tm.tailscaleStartedByApp = false; };
      tm.activeProvider = 'tailscale';
      tm.tailscaleStartedByApp = true;
      await tm.stop();
      assert.deepStrictEqual(calls, ['cf_quick', 'cf_named', 'tailscale']);

      // Does NOT stop an unmanaged Tailscale Funnel if SDR did not start it
      calls.length = 0;
      tm.activeProvider = null;
      tm.tailscaleStartedByApp = false;
      await tm.stop();
      assert.deepStrictEqual(calls, ['cf_quick', 'cf_named']);
    });

    await test('V16-17: LifecycleManager applies bounded exponential backoff, resets on success, and cancels on stop()', async () => {
      const cfgStore = new ConfigStore(tmpDir);
      const delays = [];
      let cleared = 0;
      let shouldSucceed = false;
      const lm = new LifecycleManager({
        configStore: cfgStore,
        mcpServer: { running: true, port, start: async () => {} },
        tunnelManager: {
          getStatus: () => ({ state: 'FAILED' }),
          startTailscaleFunnel: async () => (shouldSucceed ? { state: 'READY' } : { state: 'FAILED', lastError: 'net down' }),
        },
        eventBus,
        maxRetries: 3,
        baseBackoffMs: 1000,
        maxBackoffMs: 5000,
        setTimeoutFn: (fn, ms) => {
          delays.push(ms);
          queueMicrotask(fn);
          return { id: delays.length, unref: () => {} };
        },
        clearTimeoutFn: () => { cleared++; },
        nowFn: () => 1000000,
      });

      assert.strictEqual(lm.computeBackoffMs(1), 1000);
      assert.strictEqual(lm.computeBackoffMs(2), 2000);
      assert.strictEqual(lm.computeBackoffMs(3), 4000);
      assert.strictEqual(lm.computeBackoffMs(4), 5000, 'Backoff must cap at maxBackoffMs');

      await lm.attemptBoundedReconnect('tailscale'); // attempt 1 (immediate)
      await lm.attemptBoundedReconnect('tailscale'); // attempt 2 (waits 2000ms)
      assert.deepStrictEqual(delays, [2000]);
      assert.strictEqual(lm.getStatus().retryCount, 2);
      assert.strictEqual(lm.getStatus().exhausted, false);

      // Recovery success resets retry state
      shouldSucceed = true;
      const okRes = await lm.attemptBoundedReconnect('tailscale'); // attempt 3 (waits 4000ms)
      assert.strictEqual(okRes.ok, true);
      assert.deepStrictEqual(delays, [2000, 4000]);
      assert.strictEqual(lm.getStatus().retryCount, 0);
      assert.strictEqual(lm.getStatus().exhausted, false);
      assert.strictEqual(lm.getStatus().nextRetryAt, null);

      // stop() prevents further reconnects and cancels timers
      const lmStop = new LifecycleManager({
        configStore: cfgStore,
        mcpServer: { running: true, port, start: async () => {} },
        tunnelManager: { getStatus: () => ({ state: 'FAILED' }), startTailscaleFunnel: async () => ({ state: 'READY' }) },
        eventBus,
        maxRetries: 3,
        baseBackoffMs: 1000,
        clearTimeoutFn: () => { cleared++; },
      });
      lmStop.backoffTimer = { id: 99 };
      lmStop.stop();
      assert(cleared >= 1, 'stop() must clear pending backoff timer');
      const blocked = await lmStop.attemptBoundedReconnect('tailscale');
      assert.strictEqual(blocked.ok, false);
      assert.strictEqual(blocked.reason, 'stopped');
    });

    await test('V16-18: UpdateManager enforces fail-closed SHA-256 checksum verification (valid, invalid, missing)', async () => {
      const crypto = require('crypto');
      const uDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-upd-sha-'));
      try {
        const sampleBytes = Buffer.from('SDR-INSTALLER-TEST-PAYLOAD');
        const validSha = crypto.createHash('sha256').update(sampleBytes).digest('hex').toUpperCase();
        const wrongSha = '0'.repeat(64);

        // Trusted source precedence: GitHub asset digest > release notes > null
        assert.deepStrictEqual(
          resolveExpectedSha256({ digest: `sha256:${validSha.toLowerCase()}` }, wrongSha),
          { sha256: validSha, source: 'github_asset_digest' }
        );
        assert.deepStrictEqual(
          resolveExpectedSha256({}, `Checksum: ${validSha}`),
          { sha256: validSha, source: 'release_notes' }
        );
        assert.deepStrictEqual(
          resolveExpectedSha256({}, 'No checksum published here'),
          { sha256: null, source: null }
        );

        // Missing checksum fails closed before download
        const umMissing = new UpdateManager({ currentVersion: '1.6.0', userDataPath: uDir });
        umMissing.state.assetName = 'SDR-Setup-1.6.1.exe';
        umMissing.state.assetUrl = 'https://github.com/sourish987/Super-Desktop-Remote/releases/download/v1.6.1/SDR.exe';
        umMissing.state.expectedSha256 = null;
        const missingSt = await umMissing.downloadAvailableUpdate();
        assert.strictEqual(missingSt.status, 'error');
        assert(/SHA-256/i.test(missingSt.error));

        // Exercise real UpdateManager.finalizeDownloadedFile() for valid, invalid & missing checksums
        const umValid = new UpdateManager({ currentVersion: '1.6.0', userDataPath: uDir });
        umValid.state.expectedSha256 = validSha;
        const okDest = path.join(uDir, 'ok.exe');
        const okTmp = `${okDest}.part`;
        fs.writeFileSync(okTmp, sampleBytes);
        const finOk = umValid.finalizeDownloadedFile(okTmp, okDest, validSha);
        assert.strictEqual(finOk.sha256, validSha);
        assert.strictEqual(fs.existsSync(okDest), true);
        assert.strictEqual(fs.existsSync(okTmp), false);

        const badDest = path.join(uDir, 'bad.exe');
        const badTmp = `${badDest}.part`;
        fs.writeFileSync(badTmp, sampleBytes);
        umValid.state.expectedSha256 = wrongSha;
        assert.throws(() => umValid.finalizeDownloadedFile(badTmp, badDest, validSha), /SHA-256 mismatch/);
        assert.strictEqual(fs.existsSync(badDest), false);
        assert.strictEqual(fs.existsSync(badTmp), false, 'Mismatched .part file must be deleted');

        const missDest = path.join(uDir, 'miss.exe');
        const missTmp = `${missDest}.part`;
        fs.writeFileSync(missTmp, sampleBytes);
        umValid.state.expectedSha256 = null;
        assert.throws(() => umValid.finalizeDownloadedFile(missTmp, missDest, validSha), /missing or invalid expected SHA-256/i);
        assert.strictEqual(fs.existsSync(missDest), false);
        assert.strictEqual(fs.existsSync(missTmp), false, 'Unverified .part file must be deleted');

        // main.js launch gate verifies expectedSha256 === verifiedSha256
        assert(mainSrc.includes('st.expectedSha256 !== st.verifiedSha256'), 'update:launchInstaller must enforce matching SHA-256');
      } finally {
        fs.rmSync(uDir, { recursive: true, force: true });
      }
    });

    await test('V16-19: OAuth POST routes enforce route-specific body limits (413) and reject malformed payloads (400)', async () => {
      // Oversized payloads rejected with HTTP 413
      const authBig = await httpReq(`${baseUrl}/oauth/authorize`, 'POST', `x=${'a'.repeat(17 * 1024)}`, {
        'Content-Type': 'application/x-www-form-urlencoded',
      });
      assert.strictEqual(authBig.status, 413);
      assert.strictEqual(authBig.json.error, 'payload_too_large');

      const tokBig = await httpReq(`${baseUrl}/oauth/token`, 'POST', `x=${'b'.repeat(17 * 1024)}`, {
        'Content-Type': 'application/x-www-form-urlencoded',
      });
      assert.strictEqual(tokBig.status, 413);
      assert.strictEqual(tokBig.json.error, 'payload_too_large');

      const revBig = await httpReq(`${baseUrl}/oauth/revoke`, 'POST', `token=${'c'.repeat(9 * 1024)}`, {
        'Content-Type': 'application/x-www-form-urlencoded',
      });
      assert.strictEqual(revBig.status, 413);
      assert.strictEqual(revBig.json.error, 'payload_too_large');

      // Malformed JSON rejected with HTTP 400
      const badJson = await httpReq(`${baseUrl}/oauth/token`, 'POST', '{bad-json', {
        'Content-Type': 'application/json',
      });
      assert.strictEqual(badJson.status, 400);
      assert.strictEqual(badJson.json.error, 'invalid_request');

      // Normal-sized request reaches route validation (401 invalid_client, not 413)
      const normalRev = await httpReq(`${baseUrl}/oauth/revoke`, 'POST', 'token=sample&client_id=unknown', {
        'Content-Type': 'application/x-www-form-urlencoded',
      });
      assert.strictEqual(normalRev.status, 401);
    });
  } finally {
    if (server) await server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\n=== v1.6.0 Verification Summary: ${passed} passed, ${failed} failed ===\n`);
  process.exit(failed > 0 ? 1 : 0);
})();
