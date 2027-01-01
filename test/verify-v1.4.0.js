'use strict';

/**
 * Super-Desktop-Remote v1.4.0 — Comprehensive P0 Verification Suite
 * Covers:
 *  - PowerShell Parsing Regression (reproduces v1.3.0 bug + verifies -EncodedCommand fix)
 *  - Test A: Mandatory Three-Mode Initial Selection & No Skip / No Preselection
 *  - Test B: Tailscale Funnel Mode Independence
 *  - Test C: Cloudflare Named Tunnel Independence
 *  - Test D: Cloudflare Quick Tunnel Independence
 *  - Test E: False-Success Regression (all 5 incomplete states)
 *  - Test F: Failure, Cancellation & Restart Integrity
 *  - Test G: Dashboard 3-Mode & Core Tool/Permission Regression
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const Module = require('module');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

// Stub electron so main-process modules can be tested cleanly in plain Node.js
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      clipboard: { readText: () => '', writeText: () => {} },
      desktopCapturer: { getSources: async () => [] },
      screen: { getPrimaryDisplay: () => ({ size: { width: 1920, height: 1080 } }) },
      shell: { openExternal: async () => {} },
    };
  }
  return origLoad.apply(this, arguments);
};

const rootDir = path.resolve(__dirname, '..');
const pkg = require(path.join(rootDir, 'package.json'));
const { ConfigStore, DEFAULT_PERMISSIONS } = require(path.join(rootDir, 'src/main/config-store'));
const { HistoryStore } = require(path.join(rootDir, 'src/main/history-store'));
const McpHttpServer = require(path.join(rootDir, 'src/main/mcp-server'));
const TunnelManager = require(path.join(rootDir, 'src/main/tunnel-manager'));
const { TOOL_DEFS } = require(path.join(rootDir, 'src/main/tools'));
const {
  TUNNEL_MODES,
  TUNNEL_STATES,
  isValidationPassed,
  isReadyState,
  evaluateTailscaleState,
  evaluateCloudflareNamedState,
  evaluateCloudflareQuickState,
  encodePowerShellScript,
  psSingleQuote,
  buildVisiblePowerShellLauncherArgs,
  buildDirectPowerShellArgs,
  getStateDisplayMeta,
} = require(path.join(rootDir, 'src/main/tunnel-state-machine'));

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}\n         ${err.stack || err.message}`);
    failed++;
  }
}

function runExecFile(file, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

async function main() {
  console.log(`\n=== Super-Desktop-Remote v${pkg.version} P0 Verification Suite ===\n`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-v140-test-'));
  const configStore = new ConfigStore(tmpDir);
  const historyStore = new HistoryStore(tmpDir);

  const indexHtml = fs.readFileSync(path.join(rootDir, 'src/renderer/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(rootDir, 'src/renderer/app.js'), 'utf8');
  const mainJs = fs.readFileSync(path.join(rootDir, 'src/main/main.js'), 'utf8');
  const tunnelMgrJs = fs.readFileSync(path.join(rootDir, 'src/main/tunnel-manager.js'), 'utf8');

  let mcpServer = null;
  let brokenMcpHttp = null;

  try {
    // -----------------------------------------------------------------------
    // 0. PowerShell Parsing Regression
    // -----------------------------------------------------------------------
    await test('PowerShell Regression: reproduces original v1.3.0 unquoted (Primary ...) failure', async () => {
      const brokenInner = 'Write-Host Installing Tailscale (Primary Permanent HTTPS Bridge)...';
      const res = await runExecFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', brokenInner]);
      assert.notStrictEqual(res.code, 0, 'Original broken PowerShell command should fail');
      const combined = res.stdout + res.stderr;
      assert(
        /Primary/i.test(combined) && /not recognized/i.test(combined),
        `Expected "The term 'Primary' is not recognized", got: ${combined.slice(0, 300)}`
      );
    });

    await test('PowerShell Regression: new -EncodedCommand handles parentheses & quotes cleanly', async () => {
      const safeScript = 'Write-Output "Installing Tailscale (Primary Permanent HTTPS Bridge)..."';
      const args = buildDirectPowerShellArgs(safeScript);
      assert(args.includes('-EncodedCommand'));
      const res = await runExecFile('powershell.exe', args);
      assert.strictEqual(res.code, 0, `EncodedCommand failed: ${res.stderr}`);
      assert.strictEqual(res.stdout.trim(), 'Installing Tailscale (Primary Permanent HTTPS Bridge)...');

      const launcherArgs = buildVisiblePowerShellLauncherArgs(safeScript);
      assert.strictEqual(launcherArgs[0], '-NoProfile');
      assert.strictEqual(launcherArgs[2], '-EncodedCommand');
      const decodedOuter = Buffer.from(launcherArgs[3], 'base64').toString('utf16le');
      assert(decodedOuter.includes('Start-Process') && decodedOuter.includes('-EncodedCommand'));
      assert.strictEqual(psSingleQuote("O'Reilly"), "'O''Reilly'");
      assert.strictEqual(
        Buffer.from(encodePowerShellScript('abc'), 'base64').toString('utf16le'),
        'abc'
      );
    });

    // -----------------------------------------------------------------------
    // Test A — Mandatory Two-Mode Persistent Initial Selection (Quick Tunnel removed in v1.6.0)
    // -----------------------------------------------------------------------
    await test('Test A1: Setup Wizard offers exactly 2 persistent modes (none preselected) and removes Quick Tunnel UI', () => {
      const modeMatches = [...indexHtml.matchAll(/data-wiz-mode="([^"]+)"/g)].map((m) => m[1]);
      assert.deepStrictEqual(
        modeMatches,
        ['tailscale', 'cloudflare_named'],
        `Unexpected wizard mode cards: ${JSON.stringify(modeMatches)}`
      );
      assert(!indexHtml.includes('wiz-opt-cloudflare_quick'), 'Quick Tunnel onboarding option must be absent');
      assert(!indexHtml.includes('wiz-flow-cloudflare_quick'), 'Quick Tunnel onboarding flow must be absent');
      assert(!/trycloudflare\.com/i.test(indexHtml), 'trycloudflare.com must not appear in index.html');
      assert(!/class="[^"]*mode-card[^"]*active[^"]*"/.test(indexHtml), 'No mode card may be preselected with .active');
      assert(!/data-wiz-mode="[^"]*"[^>]*aria-checked="true"/.test(indexHtml), 'No mode card may have aria-checked="true"');
      assert(/id="wiz-btn-continue"[^>]*disabled/.test(indexHtml), 'Continue button must start disabled');
      assert(/id="wiz-btn-cancel-select"/.test(indexHtml), 'Cancel Setup button must exist');
      assert(!/wiz-btn-skip/i.test(indexHtml), 'wiz-btn-skip must be removed from index.html');
      assert(!/Skip for now/i.test(indexHtml), '"Skip for now" must be removed from index.html');
      assert(!/wiz-btn-skip/i.test(appJs), 'wiz-btn-skip must be removed from app.js');
      assert(/wizardSelectedMode\s*:\s*null/.test(appJs), 'wizardSelectedMode must initialize to null');
      assert(mainJs.includes('Cloudflare Quick Tunnel has been removed in v1.6.0'), 'IPC tunnel:start must reject Quick Tunnel');
      // BUG-UI-001 regression: no internal "Option A/B/C" labels exposed in production UI
      assert(!/Option [ABC]\s*[—-]/i.test(indexHtml), 'Internal Option A/B/C labels must not appear in index.html');
      assert(!/Option [ABC]\s*[—-]/i.test(appJs), 'Internal Option A/B/C labels must not appear in app.js');
      assert(!/name:\s*'Option [ABC]/i.test(tunnelMgrJs), 'Internal Option A/B/C labels must not appear in tunnel-manager.js prereqs');
    });

    await test('Test A2: ConfigStore defaults have no Tailscale-first preference & setup:complete enforces READY', () => {
      const cfg = configStore.get();
      assert.strictEqual(cfg.preferredProvider, null, 'preferredProvider must default to null');
      assert.strictEqual(cfg.onboardingMode, null, 'onboardingMode must default to null');
      assert.strictEqual(cfg.setupComplete, false, 'setupComplete must default to false');
      assert(cfg.cloudflareNamed && typeof cfg.cloudflareNamed === 'object', 'cloudflareNamed config block must exist');
      assert(
        /setup:complete/.test(mainJs) && /TUNNEL_STATES\.READY/.test(mainJs),
        'main.js setup:complete must enforce TUNNEL_STATES.READY gate'
      );
    });

    // Start real local MCP server for Tests B, C, D, E (use non-8787 port so tests run even while live app is open)
    const testToken = 'sdr_v140_test_token_abcdef123456';
    configStore.update({ port: 18789, requireAuth: true, authToken: testToken });
    mcpServer = new McpHttpServer(configStore, historyStore);
    await mcpServer.start();
    const mcpPort = mcpServer.port;
    const localMcpUrl = `http://127.0.0.1:${mcpPort}/mcp`;
    const tm = new TunnelManager(tmpDir);

    // -----------------------------------------------------------------------
    // Test B — Tailscale Funnel Mode Independence
    // -----------------------------------------------------------------------
    await test('Test B: Tailscale Funnel state machine & MCP validation work independently without Cloudflare', async () => {
      assert.strictEqual(evaluateTailscaleState({ installed: false }), TUNNEL_STATES.NOT_INSTALLED);
      assert.strictEqual(evaluateTailscaleState({ installed: true, authenticated: false }), TUNNEL_STATES.AUTHENTICATION_REQUIRED);
      assert.strictEqual(evaluateTailscaleState({ installed: true, authenticated: false, inFlightAction: 'authenticating' }), TUNNEL_STATES.AUTHENTICATING);
      assert.strictEqual(evaluateTailscaleState({ installed: true, authenticated: true, connected: false }), TUNNEL_STATES.AUTHENTICATED);
      assert.strictEqual(evaluateTailscaleState({ installed: true, authenticated: true, connected: false, inFlightAction: 'connecting' }), TUNNEL_STATES.CONNECTING);
      assert.strictEqual(evaluateTailscaleState({ installed: true, authenticated: true, connected: true, funnelActive: false }), TUNNEL_STATES.CONNECTED);
      assert.strictEqual(evaluateTailscaleState({ installed: true, authenticated: true, connected: true, funnelActive: true, endpointUrl: 'https://pc.tail123.ts.net/mcp' }), TUNNEL_STATES.ACTIVE);

      tm.modeStates[TUNNEL_MODES.TAILSCALE].endpointUrl = localMcpUrl;
      const res = await tm.testMcpEndpoint(localMcpUrl, testToken, true, TUNNEL_MODES.TAILSCALE);
      assert.strictEqual(res.ok, true, `Tailscale MCP validation failed: ${JSON.stringify(res)}`);
      assert.strictEqual(res.healthOk, true);
      assert.strictEqual(res.initializeOk, true);
      assert.strictEqual(res.toolsListOk, true);
      assert(isValidationPassed(res));
      assert.strictEqual(
        evaluateTailscaleState({
          installed: true,
          authenticated: true,
          connected: true,
          funnelActive: true,
          endpointUrl: localMcpUrl,
          validation: res,
        }),
        TUNNEL_STATES.READY
      );
      assert.strictEqual(tm.modeStates[TUNNEL_MODES.TAILSCALE].state, TUNNEL_STATES.READY);
      assert.notStrictEqual(tm.modeStates[TUNNEL_MODES.CLOUDFLARE_NAMED].state, TUNNEL_STATES.READY);
      assert(!Object.prototype.hasOwnProperty.call(tm.getStatus().modes, 'cloudflare_quick'), 'cloudflare_quick must not appear in status.modes');
    });

    // -----------------------------------------------------------------------
    // Test C — Cloudflare Named Tunnel Independence
    // -----------------------------------------------------------------------
    await test('Test C: Cloudflare Named Tunnel works independently without Tailscale & requires auth + config + validation', async () => {
      assert.strictEqual(evaluateCloudflareNamedState({ installed: false }), TUNNEL_STATES.NOT_INSTALLED);
      assert.strictEqual(
        evaluateCloudflareNamedState({ installed: true, authenticated: false }),
        TUNNEL_STATES.AUTHENTICATION_REQUIRED,
        'Installed cloudflared alone must NEVER be READY for Named Tunnel'
      );
      assert.strictEqual(
        evaluateCloudflareNamedState({ installed: true, authenticated: true, tunnelConfigured: false }),
        TUNNEL_STATES.AUTHENTICATED
      );
      assert.strictEqual(
        evaluateCloudflareNamedState({ installed: true, authenticated: true, tunnelConfigured: true, tunnelRunning: false }),
        TUNNEL_STATES.INSTALLED
      );
      assert.strictEqual(
        evaluateCloudflareNamedState({ installed: true, authenticated: true, tunnelConfigured: true, tunnelRunning: true, endpointUrl: 'https://mcp.example.com/mcp' }),
        TUNNEL_STATES.ACTIVE
      );

      configStore.update({
        cloudflareNamed: {
          tunnelName: 'sdr-home',
          tunnelId: '11111111-2222-3333-4444-555555555555',
          hostname: 'mcp.example.com',
          configPath: 'C:\\Users\\test\\.cloudflared\\sdr-named-config.yml',
          mcpUrl: 'https://mcp.example.com/mcp',
        },
      });
      const reloaded = new ConfigStore(tmpDir).get();
      assert.strictEqual(reloaded.cloudflareNamed.tunnelName, 'sdr-home');
      assert.strictEqual(reloaded.cloudflareNamed.hostname, 'mcp.example.com');

      tm.modeStates[TUNNEL_MODES.CLOUDFLARE_NAMED].endpointUrl = localMcpUrl;
      const res = await tm.testMcpEndpoint(localMcpUrl, testToken, true, TUNNEL_MODES.CLOUDFLARE_NAMED);
      assert.strictEqual(res.ok, true);
      assert.strictEqual(
        evaluateCloudflareNamedState({
          installed: true,
          authenticated: true,
          tunnelConfigured: true,
          tunnelRunning: true,
          endpointUrl: localMcpUrl,
          validation: res,
        }),
        TUNNEL_STATES.READY
      );
    });

    // -----------------------------------------------------------------------
    // Test D — Quick Tunnel Removal & Legacy Config Migration (v1.6.0)
    // -----------------------------------------------------------------------
    await test('Test D: Quick Tunnel startup is rejected and legacy config migrates safely preserving user state', async () => {
      await assert.rejects(() => tm.startCloudflareQuick(18789), /removed in v1\.6\.0/i);
      const prereqs = tm.buildAuthoritativePrereqs();
      assert(!prereqs.some((p) => p.id === 'cloudflare_quick'), 'cloudflare_quick must not appear in prereqs');

      const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-v140-mig-'));
      try {
        fs.writeFileSync(
          path.join(migDir, 'config.json'),
          JSON.stringify({
            port: 8787,
            authToken: 'sdr_v140_keep_token',
            oauthOwnerCode: 'sdr_owner_keep_code',
            preferredProvider: 'cloudflare_quick',
            onboardingMode: 'cloudflare_quick',
            allowedRoots: ['C:\\KeepRoot'],
            permissions: { ...DEFAULT_PERMISSIONS, fs_delete: true },
          }),
          'utf8'
        );
        const migrated = new ConfigStore(migDir).get();
        assert.strictEqual(migrated.preferredProvider, null);
        assert.strictEqual(migrated.onboardingMode, null);
        assert.strictEqual(migrated.migratedFromQuickTunnel, true);
        assert.strictEqual(migrated.authToken, 'sdr_v140_keep_token');
        assert.strictEqual(migrated.oauthOwnerCode, 'sdr_owner_keep_code');
        assert.deepStrictEqual(migrated.allowedRoots, ['C:\\KeepRoot']);
        assert.strictEqual(migrated.permissions.fs_delete, true);
      } finally {
        fs.rmSync(migDir, { recursive: true, force: true });
      }
    });

    // -----------------------------------------------------------------------
    // Test E — False-Success Regression (All 5 Incomplete Cases)
    // -----------------------------------------------------------------------
    await test('Test E: False-success states are eliminated across all 5 incomplete cases', async () => {
      assert(!/Tailscale Installed & Ready/i.test(appJs), 'Legacy false-green string must not exist in app.js');

      // Case 1: binary installed, not authenticated
      const s1 = evaluateTailscaleState({ installed: true, authenticated: false });
      assert.strictEqual(isReadyState(s1), false);
      assert.strictEqual(getStateDisplayMeta(s1).isReady, false);
      assert.notStrictEqual(getStateDisplayMeta(s1).boxClass, 'ok');

      // Case 2: authenticated, Windows device not connected
      const s2 = evaluateTailscaleState({ installed: true, authenticated: true, connected: false });
      assert.strictEqual(isReadyState(s2), false);
      assert.notStrictEqual(getStateDisplayMeta(s2).pillClass, 'online');

      // Case 3: device connected, Funnel inactive
      const s3 = evaluateTailscaleState({ installed: true, authenticated: true, connected: true, funnelActive: false });
      assert.strictEqual(isReadyState(s3), false);

      // Case 4: tunnel active, endpoint unreachable
      const unreachableRes = await tm.testMcpEndpoint('http://127.0.0.1:1/mcp', testToken, true, TUNNEL_MODES.TAILSCALE);
      assert.strictEqual(unreachableRes.ok, false);
      const s4 = evaluateTailscaleState({
        installed: true,
        authenticated: true,
        connected: true,
        funnelActive: true,
        endpointUrl: 'http://127.0.0.1:1/mcp',
        validation: unreachableRes,
      });
      assert.strictEqual(s4, TUNNEL_STATES.FAILED);
      assert.strictEqual(isReadyState(s4), false);

      // Case 5: endpoint reachable (/health 200), but MCP initialize fails (500)
      brokenMcpHttp = http.createServer((req, res) => {
        if (req.url === '/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'MCP initialize broken' }));
        }
      });
      await new Promise((resolve) => brokenMcpHttp.listen(0, '127.0.0.1', resolve));
      const badPort = brokenMcpHttp.address().port;
      const badMcpRes = await tm.testMcpEndpoint(
        `http://127.0.0.1:${badPort}/mcp`,
        testToken,
        true,
        TUNNEL_MODES.CLOUDFLARE_NAMED
      );
      assert.strictEqual(badMcpRes.healthOk, true);
      assert.strictEqual(badMcpRes.initializeOk, false);
      assert.strictEqual(badMcpRes.ok, false);
      const s5 = evaluateCloudflareNamedState({
        installed: true,
        authenticated: true,
        tunnelConfigured: true,
        tunnelRunning: true,
        endpointUrl: `http://127.0.0.1:${badPort}/mcp`,
        validation: badMcpRes,
      });
      assert.strictEqual(s5, TUNNEL_STATES.FAILED);
      assert.strictEqual(isReadyState(s5), false);

      // Verify ONLY READY has isReady === true and boxClass === 'ok'
      for (const st of Object.values(TUNNEL_STATES)) {
        const meta = getStateDisplayMeta(st);
        if (st === TUNNEL_STATES.READY) {
          assert.strictEqual(meta.isReady, true);
          assert.strictEqual(meta.boxClass, 'ok');
          assert.strictEqual(meta.pillClass, 'online');
        } else {
          assert.strictEqual(meta.isReady, false, `${st} must NOT be isReady`);
          assert.notStrictEqual(meta.boxClass, 'ok', `${st} must NOT render green ok box`);
          assert.notStrictEqual(meta.pillClass, 'online', `${st} must NOT render green online pill`);
        }
      }
    });

    // -----------------------------------------------------------------------
    // Test F — Failure, Cancellation & Restart
    // -----------------------------------------------------------------------
    await test('Test F: Failures surface FAILED, cancellation resets cleanly & mid-setup restart stays incomplete', async () => {
      assert.strictEqual(evaluateTailscaleState({ installed: false, lastError: 'winget failed' }), TUNNEL_STATES.FAILED);
      assert.strictEqual(evaluateTailscaleState({ installed: true, authenticated: false, lastError: 'login aborted' }), TUNNEL_STATES.FAILED);
      assert.strictEqual(evaluateCloudflareNamedState({ installed: true, authenticated: true, tunnelConfigured: true, tunnelRunning: false, lastError: 'DNS route error' }), TUNNEL_STATES.FAILED);
      assert.strictEqual(evaluateCloudflareQuickState({ installed: true, processRunning: false, lastError: 'binary exited' }), TUNNEL_STATES.FAILED);

      const cancelStatus = await tm.cancelOnboarding(TUNNEL_MODES.CLOUDFLARE_NAMED);
      assert(cancelStatus && cancelStatus.modes, 'cancelOnboarding must return status snapshot with modes');
      const afterRestart = new ConfigStore(tmpDir).get();
      assert.strictEqual(afterRestart.setupComplete, false, 'Cancelled/interrupted setup must remain setupComplete: false on restart');
    });

    // -----------------------------------------------------------------------
    // Test G — Existing Features, 2-Mode Persistent Dashboard & Packaging Regression
    // -----------------------------------------------------------------------
    await test('Test G: Dashboard supports 2 persistent modes (no Quick Tunnel), 20 permissions, 25 tools, valid SemVer & custom icons', () => {
      assert(/^\d+\.\d+\.\d+$/.test(pkg.version));
      assert.strictEqual(Object.keys(DEFAULT_PERMISSIONS).length, 20);
      assert.strictEqual(TOOL_DEFS.length, 25);
      assert(/id="card-provider-tailscale"/.test(indexHtml));
      assert(/id="card-provider-cloudflare_named"/.test(indexHtml));
      assert(!/id="card-provider-cloudflare_quick"/.test(indexHtml), 'Quick Tunnel card must be removed');
      assert(/id="panel-tailscale"/.test(indexHtml));
      assert(/id="panel-cloudflare_named"/.test(indexHtml));
      assert(!/id="panel-cloudflare_quick"/.test(indexHtml), 'Quick Tunnel panel must be removed');
      assert(fs.existsSync(path.join(rootDir, 'assets/icon.ico')), 'assets/icon.ico must exist');
      assert(fs.existsSync(path.join(rootDir, 'assets/icon.png')), 'assets/icon.png must exist');
      assert.strictEqual(pkg.build.win.signExecutable, false);
    });
  } finally {
    if (mcpServer) await mcpServer.stop().catch(() => {});
    if (brokenMcpHttp) await new Promise((r) => brokenMcpHttp.close(r));
    try { historyStore.close(); } catch (_) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }

  console.log(`\n=== Summary: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
