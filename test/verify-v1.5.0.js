'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const Module = require('module');
const os = require('os');
const path = require('path');

// Stub electron module when running under plain Node.js
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      desktopCapturer: { getSources: async () => [] },
      clipboard: { readText: () => '', writeText: () => {} },
    };
  }
  return origLoad.apply(this, arguments);
};

const { ConfigStore, AUTH_MODES } = require('../src/main/config-store');
const { HistoryStore } = require('../src/main/history-store');
const { OAuthManager } = require('../src/main/oauth-manager');
const McpHttpServer = require('../src/main/mcp-server');
const TunnelManager = require('../src/main/tunnel-manager');
const eventBus = require('../src/main/event-bus');
const {
  TUNNEL_MODES,
  TUNNEL_STATES,
  getStateDisplayMeta,
  evaluateTailscaleState,
  evaluateCloudflareQuickState,
} = require('../src/main/tunnel-state-machine');

const rootDir = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(rootDir, 'package-lock.json'), 'utf8'));
const indexHtml = fs.readFileSync(path.join(rootDir, 'src/renderer/index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(rootDir, 'src/renderer/app.js'), 'utf8');

function httpRequest(targetUrl, method = 'GET', body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const isJsonObj = body && typeof body === 'object' && !Buffer.isBuffer(body);
    const payload = isJsonObj ? JSON.stringify(body) : body;
    const reqHeaders = { ...headers };
    if (payload !== null && payload !== undefined) {
      if (isJsonObj && !reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request(u, { method, headers: reqHeaders, timeout: 10000 }, (res) => {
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
    if (payload !== null && payload !== undefined) req.write(payload);
    req.end();
  });
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}\n         ${err.message}`);
    failed++;
  }
}

async function main() {
  console.log('\n=== Super-Desktop-Remote v1.5.0 Production Hardening & OAuth 2.1 Verification ===\n');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-v150-'));
  const port = 18793;
  const baseUrl = `http://127.0.0.1:${port}`;
  const mcpUrl = `${baseUrl}/mcp`;

  let mcpServer = null;
  let historyStore = null;
  let slowServer = null;

  try {
    // 1. UI & Copy Integrity (BUG-UI-001, BUG-UI-002, BUG-UI-003, Platform Wizards)
    await test('UI-1: Zero internal Option A/B/C labels & zero Dual Tunnel terminology in production UI', () => {
      assert(!/Option A\s*[—-]/i.test(indexHtml), 'Option A must not appear in index.html');
      assert(!/Option B\s*[—-]/i.test(indexHtml), 'Option B must not appear in index.html');
      assert(!/Option C\s*[—-]/i.test(indexHtml), 'Option C must not appear in index.html');
      assert(!/Dual Tunnel/i.test(indexHtml), 'Dual Tunnel terminology must be removed from index.html');
      assert(!/dual tunnels/i.test(pkg.description), 'dual tunnels must be removed from package.json');
      assert(/^\d+\.\d+\.\d+$/.test(pkg.version), 'package.json version must be valid SemVer');
      assert.strictEqual(pkg.version, lock.version, 'package.json and package-lock.json versions must match');
    });

    await test('UI-2: All 14 tunnel states map to human-readable labels (zero raw UPPERCASE enums)', () => {
      const rawEnumRe = /^[A-Z0-9_]+$/;
      for (const st of Object.values(TUNNEL_STATES)) {
        const meta = getStateDisplayMeta(st);
        assert(meta && typeof meta.label === 'string' && meta.label.length > 0, `Missing label for ${st}`);
        assert(!rawEnumRe.test(meta.label), `Label for ${st} must not be raw enum: ${meta.label}`);
      }
      assert(!/Current State:\s*\$\{st\}/.test(appJs), 'Wizard title must not display raw state enum');
      assert(!/\(\$\{activeState\}\)/.test(appJs), 'Sidebar must not display raw activeState enum');
    });

    await test('UI-3: Dedicated Cloud LLM Custom MCP Connector Setup Wizard section + 3 separate wizards', () => {
      assert(indexHtml.includes('Cloud LLM Custom MCP Connector Setup Wizard'));
      assert(indexHtml.includes('Connect your Super-Desktop-Remote MCP server to your preferred cloud AI platform.'));
      assert(indexHtml.includes('data-open-platform="chatgpt"'));
      assert(indexHtml.includes('data-open-platform="gemini"'));
      assert(indexHtml.includes('data-open-platform="claude"'));
      assert(appJs.includes('https://www.youtube.com/watch?v=3t7ezOTAfwg'), 'ChatGPT setup video URL must be present');
      assert(appJs.includes('ChatGPT — Setup Video'), 'ChatGPT video button label must match');
      assert(!/Official.*3t7ezOTAfwg|Verified.*3t7ezOTAfwg/i.test(appJs), 'Video must NOT be labeled Official/Verified');
      assert(appJs.includes('does <b>not</b> bypass geographic or account eligibility restrictions'), 'Gemini Developer Mode notice must be explicit');
      assert(appJs.includes('Authorization: Bearer'), 'Claude API key Bearer header guidance must be present');
    });

    // 2. Secret Protection & Legacy Upgrade Notice (BUG-SEC-001)
    await test('SEC-1: Plaintext Bearer Token masked by default, snippets redacted, logs redacted, non-silent legacy upgrade', () => {
      assert(indexHtml.includes('id="input-token" type="password"'), 'Token input must default to password');
      assert(appJs.includes('Bearer <YOUR_BEARER_TOKEN>'), 'Snippets must use <YOUR_BEARER_TOKEN> placeholder');
      assert(!/Authorization:\s*`Bearer \$\{tok\}`/.test(appJs), 'Snippets must never interpolate raw authToken');

      // Legacy v1.4.x config upgrade test
      const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-legacy-'));
      fs.writeFileSync(
        path.join(legacyDir, 'config.json'),
        JSON.stringify({ port: 8787, authToken: 'sdr_legacy_existing_token_123456', setupComplete: true }),
        'utf8'
      );
      const legacyStore = new ConfigStore(legacyDir);
      const loaded = legacyStore.get();
      assert.strictEqual(loaded.authToken, 'sdr_legacy_existing_token_123456', 'Must NOT silently rotate legacy token');
      assert.strictEqual(loaded.legacyTokenExposureWarning, true, 'Must surface legacy rotation warning');
      const rotated = legacyStore.regenerateToken();
      assert.notStrictEqual(rotated.authToken, 'sdr_legacy_existing_token_123456');
      assert.strictEqual(rotated.legacyTokenExposureWarning, false);
      fs.rmSync(legacyDir, { recursive: true, force: true });

      // Log secret redaction test
      eventBus.clearLogs();
      eventBus.log('info', 'test', 'Leaked Authorization: Bearer sdr_1234567890abcdef and sdro_at_abcdef1234567890');
      const last = eventBus.logs[eventBus.logs.length - 1];
      assert(!last.message.includes('sdr_1234567890abcdef'), 'Static bearer token must be redacted in logs');
      assert(!last.message.includes('sdro_at_abcdef1234567890'), 'OAuth access token must be redacted in logs');
    });

    // 3. Spin up real MCP + OAuth 2.1 HTTP server on isolated port
    const configStore = new ConfigStore(tmpDir);
    configStore.update({
      port,
      requireAuth: true,
      authMode: AUTH_MODES.HYBRID,
      permissions: { system_stats: true },
    });
    historyStore = new HistoryStore(tmpDir);
    historyStore.startNewRun({ clientName: 'test-v150', transportProvider: 'local', summary: 'v1.5.0 test' });
    const oauthManager = new OAuthManager(tmpDir, configStore);
    mcpServer = new McpHttpServer(configStore, historyStore, oauthManager);
    await mcpServer.start();

    const staticToken = configStore.get().authToken;
    const ownerCode = configStore.get().oauthOwnerCode;

    // 4. OAuth 2.1 Metadata & Unauthenticated 401 RFC 9728 Header
    await test('AUTH-1: Unauthenticated /mcp returns 401 with RFC 9728 WWW-Authenticate & valid well-known metadata', async () => {
      const unauth = await httpRequest(mcpUrl, 'POST', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
      assert.strictEqual(unauth.status, 401);
      assert(
        String(unauth.headers['www-authenticate'] || '').includes('resource_metadata='),
        '401 must include WWW-Authenticate resource_metadata'
      );

      const prm = await httpRequest(`${baseUrl}/.well-known/oauth-protected-resource`);
      assert.strictEqual(prm.status, 200);
      assert.strictEqual(prm.json.resource, mcpUrl);
      assert(Array.isArray(prm.json.authorization_servers) && prm.json.authorization_servers.length > 0);

      const asm = await httpRequest(`${baseUrl}/.well-known/oauth-authorization-server`);
      assert.strictEqual(asm.status, 200);
      assert.strictEqual(asm.json.registration_endpoint, `${baseUrl}/oauth/register`);
      assert.strictEqual(asm.json.authorization_endpoint, `${baseUrl}/oauth/authorize`);
      assert.strictEqual(asm.json.token_endpoint, `${baseUrl}/oauth/token`);
      assert.strictEqual(asm.json.revocation_endpoint, `${baseUrl}/oauth/revoke`);
      assert(asm.json.code_challenge_methods_supported.includes('S256'));
    });

    // 5. Full OAuth 2.1 + PKCE (S256) + DCR + Consent + Token + Refresh Rotation + Revocation
    await test('AUTH-2: Full OAuth 2.1 + PKCE (S256) + DCR + Consent + MCP Tool Call + Refresh Rotation + Revocation', async () => {
      // Reject insecure non-HTTPS redirect URI
      const badDcr = await httpRequest(`${baseUrl}/oauth/register`, 'POST', {
        client_name: 'Bad Client',
        redirect_uris: ['http://evil.example.com/cb'],
      });
      assert.strictEqual(badDcr.status, 400);

      // Register valid public PKCE client via DCR (default token_endpoint_auth_method: 'none')
      const pubDcr = await httpRequest(`${baseUrl}/oauth/register`, 'POST', {
        client_name: 'Public PKCE MCP Client',
        redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      });
      assert.strictEqual(pubDcr.status, 201);
      assert(pubDcr.json.client_id && pubDcr.json.token_endpoint_auth_method === 'none');

      // Register valid confidential client via DCR (Google OAuth redirect)
      const dcr = await httpRequest(`${baseUrl}/oauth/register`, 'POST', {
        client_name: 'Cloud LLM Test Client',
        redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/test'],
        token_endpoint_auth_method: 'client_secret_post',
      });
      assert.strictEqual(dcr.status, 201);
      assert(dcr.json.client_id && dcr.json.client_secret);

      const codeVerifier = crypto.randomBytes(32).toString('base64url');
      const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
      const redirectUri = 'https://oauth-redirect.googleusercontent.com/r/test';

      // Reject missing PKCE
      const noPkce = await httpRequest(
        `${baseUrl}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(dcr.json.client_id)}&redirect_uri=${encodeURIComponent(redirectUri)}`
      );
      assert.strictEqual(noPkce.status, 400);

      // Consent screen GET succeeds and embeds CSRF token
      const consentGet = await httpRequest(
        `${baseUrl}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(dcr.json.client_id)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${codeChallenge}&code_challenge_method=S256&scope=mcp:tools&state=xyz123&resource=${encodeURIComponent(mcpUrl)}`
      );
      assert.strictEqual(consentGet.status, 200);
      assert(consentGet.text.includes('Authorize Super-Desktop-Remote'));
      const extractCsrf = (html) => {
        const m = String(html || '').match(/name="csrf"\s+value="([^"]+)"/);
        return m ? m[1] : '';
      };
      const csrf1 = extractCsrf(consentGet.text);
      assert(csrf1, 'Consent page must embed a CSRF token');

      // Wrong Owner Approval Code rejected (re-renders consent page with error and new CSRF)
      const wrongApprove = await httpRequest(
        `${baseUrl}/oauth/authorize`,
        'POST',
        new URLSearchParams({
          csrf: csrf1,
          response_type: 'code',
          decision: 'allow',
          owner_code: 'sdr_owner_wrong_code',
          client_id: dcr.json.client_id,
          redirect_uri: redirectUri,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          scope: 'mcp:tools',
          state: 'xyz123',
          resource: mcpUrl,
        }).toString(),
        { 'Content-Type': 'application/x-www-form-urlencoded' }
      );
      assert.strictEqual(wrongApprove.status, 200);
      assert(wrongApprove.text.includes('Invalid Owner Approval Code'), 'Wrong owner code must show error');
      const csrf2 = extractCsrf(wrongApprove.text);
      assert(csrf2 && csrf2 !== csrf1, 'Retry consent page must issue a fresh CSRF token');

      // Valid Owner Approval Code returns 302 redirect with authorization code
      const approve = await httpRequest(
        `${baseUrl}/oauth/authorize`,
        'POST',
        new URLSearchParams({
          csrf: csrf2,
          response_type: 'code',
          decision: 'allow',
          owner_code: ownerCode,
          client_id: dcr.json.client_id,
          redirect_uri: redirectUri,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          scope: 'mcp:tools',
          state: 'xyz123',
          resource: mcpUrl,
        }).toString(),
        { 'Content-Type': 'application/x-www-form-urlencoded' }
      );
      assert.strictEqual(approve.status, 302);
      const locUrl = new URL(approve.headers.location);
      const authCode = locUrl.searchParams.get('code');
      assert(authCode, 'Redirect location must contain authorization code');
      assert.strictEqual(locUrl.searchParams.get('state'), 'xyz123');

      // Wrong PKCE verifier rejected
      const badTok = await httpRequest(
        `${baseUrl}/oauth/token`,
        'POST',
        new URLSearchParams({
          grant_type: 'authorization_code',
          code: authCode,
          redirect_uri: redirectUri,
          client_id: dcr.json.client_id,
          client_secret: dcr.json.client_secret,
          code_verifier: 'wrong_verifier_value',
          resource: mcpUrl,
        }).toString(),
        { 'Content-Type': 'application/x-www-form-urlencoded' }
      );
      assert.strictEqual(badTok.status, 400);

      // Re-issue fresh code and exchange with valid PKCE verifier
      const consentGet2 = await httpRequest(
        `${baseUrl}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(dcr.json.client_id)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${codeChallenge}&code_challenge_method=S256&scope=mcp:tools&state=xyz123&resource=${encodeURIComponent(mcpUrl)}`
      );
      const csrf3 = extractCsrf(consentGet2.text);
      const approve2 = await httpRequest(
        `${baseUrl}/oauth/authorize`,
        'POST',
        new URLSearchParams({
          csrf: csrf3,
          response_type: 'code',
          decision: 'allow',
          owner_code: ownerCode,
          client_id: dcr.json.client_id,
          redirect_uri: redirectUri,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          scope: 'mcp:tools',
          state: 'xyz123',
          resource: mcpUrl,
        }).toString(),
        { 'Content-Type': 'application/x-www-form-urlencoded' }
      );
      const authCode2 = new URL(approve2.headers.location).searchParams.get('code');

      const tokRes = await httpRequest(
        `${baseUrl}/oauth/token`,
        'POST',
        new URLSearchParams({
          grant_type: 'authorization_code',
          code: authCode2,
          redirect_uri: redirectUri,
          client_id: dcr.json.client_id,
          client_secret: dcr.json.client_secret,
          code_verifier: codeVerifier,
          resource: mcpUrl,
        }).toString(),
        { 'Content-Type': 'application/x-www-form-urlencoded' }
      );
      assert.strictEqual(tokRes.status, 200);
      assert(tokRes.json.access_token && tokRes.json.refresh_token);
      assert.strictEqual(tokRes.json.token_type, 'Bearer');

      // Verify raw OAuth tokens are NEVER stored in plaintext on disk (hashed at rest)
      const diskStore = fs.readFileSync(path.join(tmpDir, 'oauth-store.json'), 'utf8');
      assert(!diskStore.includes(tokRes.json.access_token), 'Access token must be hashed at rest');
      assert(!diskStore.includes(tokRes.json.refresh_token), 'Refresh token must be hashed at rest');

      // Authorized MCP handshake + tools/list + authorized tools/call using OAuth access token
      const initRes = await httpRequest(
        mcpUrl,
        'POST',
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
        { Authorization: `Bearer ${tokRes.json.access_token}` }
      );
      assert.strictEqual(initRes.status, 200);
      assert.strictEqual(initRes.json.result.serverInfo.version, pkg.version);

      const listRes = await httpRequest(
        mcpUrl,
        'POST',
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        { Authorization: `Bearer ${tokRes.json.access_token}` }
      );
      assert.strictEqual(listRes.status, 200);
      assert(Array.isArray(listRes.json.result.tools) && listRes.json.result.tools.length >= 1);

      const callRes = await httpRequest(
        mcpUrl,
        'POST',
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_system_stats', arguments: {} } },
        { Authorization: `Bearer ${tokRes.json.access_token}` }
      );
      assert.strictEqual(callRes.status, 200);
      assert(!callRes.json.error && !callRes.json.result.isError);

      // Refresh token rotation
      const refRes = await httpRequest(
        `${baseUrl}/oauth/token`,
        'POST',
        new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: tokRes.json.refresh_token,
          client_id: dcr.json.client_id,
          client_secret: dcr.json.client_secret,
          resource: mcpUrl,
        }).toString(),
        { 'Content-Type': 'application/x-www-form-urlencoded' }
      );
      assert.strictEqual(refRes.status, 200);
      assert(refRes.json.access_token && refRes.json.refresh_token !== tokRes.json.refresh_token);

      // Wrong audience/resource check directly on OAuthManager (before family revocation)
      const wrongAud = oauthManager.validateAccessToken(refRes.json.access_token, 'https://other-server.example.com/mcp');
      assert.strictEqual(wrongAud.ok, false);
      assert.strictEqual(wrongAud.reason, 'audience_mismatch');

      // Reusing old rotated refresh token must fail AND revoke the token family (P1-04)
      const oldRefReuse = await httpRequest(
        `${baseUrl}/oauth/token`,
        'POST',
        new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: tokRes.json.refresh_token,
          client_id: dcr.json.client_id,
          client_secret: dcr.json.client_secret,
        }).toString(),
        { 'Content-Type': 'application/x-www-form-urlencoded' }
      );
      assert.strictEqual(oldRefReuse.status, 400);

      // Authenticated RFC 7009 revocation with client credentials (P0-07)
      const revRes = await httpRequest(
        `${baseUrl}/oauth/revoke`,
        'POST',
        new URLSearchParams({
          token: refRes.json.access_token,
          client_id: dcr.json.client_id,
          client_secret: dcr.json.client_secret,
        }).toString(),
        { 'Content-Type': 'application/x-www-form-urlencoded' }
      );
      assert.strictEqual(revRes.status, 200);
      const afterRevoke = await httpRequest(
        mcpUrl,
        'POST',
        { jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} },
        { Authorization: `Bearer ${refRes.json.access_token}` }
      );
      assert.strictEqual(afterRevoke.status, 401);
    });

    // 6. Static Bearer + Rotation + OAuth-Only Mode Isolation
    await test('AUTH-3: Static Bearer works in hybrid, rejected in oauth_only, and rotation invalidates old token immediately', async () => {
      const okHybrid = await httpRequest(
        mcpUrl,
        'POST',
        { jsonrpc: '2.0', id: 10, method: 'tools/list' },
        { Authorization: `Bearer ${staticToken}` }
      );
      assert.strictEqual(okHybrid.status, 200);

      // Switch to oauth_only -> static bearer must be rejected
      configStore.update({ authMode: AUTH_MODES.OAUTH_ONLY });
      const rejOauthOnly = await httpRequest(
        mcpUrl,
        'POST',
        { jsonrpc: '2.0', id: 11, method: 'tools/list' },
        { Authorization: `Bearer ${staticToken}` }
      );
      assert.strictEqual(rejOauthOnly.status, 401);

      // Switch back to hybrid and rotate static token
      configStore.update({ authMode: AUTH_MODES.HYBRID });
      const rotatedCfg = configStore.regenerateToken();
      const oldTokRes = await httpRequest(
        mcpUrl,
        'POST',
        { jsonrpc: '2.0', id: 12, method: 'tools/list' },
        { Authorization: `Bearer ${staticToken}` }
      );
      assert.strictEqual(oldTokRes.status, 401, 'Old token must be invalidated immediately after rotation');

      const newTokRes = await httpRequest(
        mcpUrl,
        'POST',
        { jsonrpc: '2.0', id: 13, method: 'tools/list' },
        { Authorization: `Bearer ${rotatedCfg.authToken}` }
      );
      assert.strictEqual(newTokRes.status, 200, 'New rotated token must work immediately');
    });

    // 7. BUG-FUNC-002 & BUG-FUNC-003: Validation Timeout State + Retry + Authoritative State Consistency
    await test('TUNNEL-1: Transient validation timeout produces VALIDATION_TIMEOUT (not FAILED) & Retry transitions cleanly to READY', async () => {
      const tm = new TunnelManager(tmpDir);
      // Spin up a slow server that delays beyond 2000ms timeout
      slowServer = http.createServer((req, res) => {
        setTimeout(() => {
          try {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          } catch {}
        }, 4500);
      });
      await new Promise((r) => slowServer.listen(0, '127.0.0.1', r));
      const slowPort = slowServer.address().port;
      const slowUrl = `http://127.0.0.1:${slowPort}/mcp`;

      tm.modeStates.tailscale.endpointUrl = slowUrl;
      const timeoutReport = await tm.testMcpEndpoint(slowUrl, configStore.get().authToken, true, TUNNEL_MODES.TAILSCALE, {
        timeoutMs: 2000,
        maxRetries: 1,
        retryDelayMs: 250,
      });
      assert.strictEqual(timeoutReport.timedOut, true);
      assert.strictEqual(timeoutReport.attempts, 2, 'Bounded retry must execute initial + 1 retry');
      assert.strictEqual(
        tm.modeStates.tailscale.state,
        TUNNEL_STATES.VALIDATION_TIMEOUT,
        'Active tunnel validation timeout must be VALIDATION_TIMEOUT, NOT FAILED'
      );
      assert.strictEqual(
        evaluateTailscaleState({
          installed: true,
          authenticated: true,
          connected: true,
          funnelActive: true,
          endpointUrl: slowUrl,
          validation: timeoutReport,
        }),
        TUNNEL_STATES.VALIDATION_TIMEOUT
      );

      // Authoritative prereqs must reflect the EXACT same state & human-readable label (BUG-FUNC-003)
      const statusSnap = tm.getStatus();
      const tsPrereq = statusSnap.prereqs.find((p) => p.id === 'tailscale');
      assert.strictEqual(tsPrereq.state, TUNNEL_STATES.VALIDATION_TIMEOUT);
      assert.strictEqual(tsPrereq.statusLabel, 'MCP Validation Timed Out — Retry Available');

      // Now Retry Validation against healthy MCP server (without reinstalling/re-authenticating)
      tm.modeStates.tailscale.endpointUrl = mcpUrl;
      const retryReport = await tm.testMcpEndpoint(mcpUrl, configStore.get().authToken, true, TUNNEL_MODES.TAILSCALE, {
        timeoutMs: 5000,
        maxRetries: 1,
      });
      assert.strictEqual(retryReport.ok, true);
      assert.strictEqual(tm.modeStates.tailscale.state, TUNNEL_STATES.READY);
      const afterSnap = tm.getStatus();
      const tsPrereqAfter = afterSnap.prereqs.find((p) => p.id === 'tailscale');
      assert.strictEqual(tsPrereqAfter.state, TUNNEL_STATES.READY);
      assert.strictEqual(tsPrereqAfter.statusLabel, 'Ready — Validated');
    });
  } finally {
    if (mcpServer) await mcpServer.stop().catch(() => {});
    if (slowServer) await new Promise((r) => slowServer.close(r));
    if (historyStore) try { historyStore.close(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }

  console.log(`\n=== v1.5.0 Summary: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
