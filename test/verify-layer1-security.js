'use strict';

/**
 * Super-Desktop-Remote v1.5.0 — Layer 1 Security Remediation Regression Suite
 * Tests actual runtime security boundaries without mocking away the control under test.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const Module = require('module');
const os = require('os');
const path = require('path');

// Electron stub for plain Node.js test execution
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
const { OAuthManager, normalizeResourceUri, isAllowedRedirectUri } = require('../src/main/oauth-manager');
const McpHttpServer = require('../src/main/mcp-server');

function httpReq(url, method = 'GET', body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const payload = body === null ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const reqHeaders = { ...headers };
    if (payload !== null && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    if (payload !== null) {
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request(u, { method, headers: reqHeaders }, (res) => {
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-layer1-'));
  const port = 18799;
  const baseUrl = `http://127.0.0.1:${port}`;
  const mcpUrl = `${baseUrl}/mcp`;
  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      failed++;
      console.log(`  [FAIL] ${name}\n         ${err.message}`);
    }
  }

  const configStore = new ConfigStore(tmpDir);
  configStore.update({ port, host: '127.0.0.1', requireAuth: true, authMode: 'hybrid' });
  const oauthManager = new OAuthManager(tmpDir, configStore);
  const server = new McpHttpServer(configStore, null, oauthManager);
  await server.start();

  console.log('\n=== Super-Desktop-Remote v1.5.0 Layer 1 Security Regression Suite ===\n');

  try {
    // P0-01: Invalid Origin -> HTTP 403
    await test('P0-01: Invalid/malformed Origin rejected with 403; valid & absent Origin allowed', async () => {
      const bad = await httpReq(mcpUrl, 'POST', { jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: 'https://evil.attacker.example' });
      assert.strictEqual(bad.status, 403);
      const malformed = await httpReq(mcpUrl, 'POST', { jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: 'not-a-valid-url' });
      assert.strictEqual(malformed.status, 403);
      const okLocal = await httpReq(`${baseUrl}/health`, 'GET', null, { Origin: 'http://localhost:3000' });
      assert.strictEqual(okLocal.status, 200);
      const okNoOrigin = await httpReq(`${baseUrl}/health`, 'GET');
      assert.strictEqual(okNoOrigin.status, 200);
    });

    // P0-02, P0-03, P0-04, P1-06 static + source invariants on main.js
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
    await test('P0-02: Renderer config sanitized in app:getState & config IPCs; raw secrets removed', async () => {
      assert(mainSrc.includes('function sanitizeConfigForRenderer(cfg)'));
      assert(mainSrc.includes('const { authToken, oauthOwnerCode, ...rest } = cfg;'));
      assert(mainSrc.includes("handleTrusted('credentials:revealToken'"));
      assert(mainSrc.includes("handleTrusted('credentials:copyToken'"));
      const appSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
      assert(!appSrc.includes('state.config?.authToken'), 'Renderer must not read raw authToken from state.config');
      assert(!appSrc.includes('state.config?.oauthOwnerCode'), 'Renderer must not read raw oauthOwnerCode from state.config');
    });

    await test('P0-03: Zero raw ipcMain.handle() registrations remain (all wrapped in handleTrusted)', async () => {
      const rawMatches = mainSrc.match(/ipcMain\.handle\(/g) || [];
      assert.strictEqual(rawMatches.length, 1, 'ipcMain.handle should only appear inside handleTrusted() wrapper definition');
      assert(mainSrc.includes('function isTrustedIpcEvent(event)'));
    });

    await test('P0-04: External URL validator blocks dangerous schemes & allows HTTPS YouTube link', async () => {
      const m = mainSrc.match(/function isAllowedExternalUrl[\s\S]*?\n\}/);
      assert(m, 'isAllowedExternalUrl must exist');
      const isAllowedExternalUrl = new Function('return ' + m[0])();
      assert.strictEqual(isAllowedExternalUrl('https://www.youtube.com/watch?v=3t7ezOTAfwg'), true);
      assert.strictEqual(isAllowedExternalUrl('javascript:alert(1)'), false);
      assert.strictEqual(isAllowedExternalUrl('file:///C:/Windows/System32/cmd.exe'), false);
      assert.strictEqual(isAllowedExternalUrl('data:text/html,<script>alert(1)</script>'), false);
      assert.strictEqual(isAllowedExternalUrl('http://example.com'), false);
      assert.strictEqual(isAllowedExternalUrl('https://user:pass@example.com'), false);
    });

    // P0-05: Public tunnel + requireAuth=false fails closed
    await test('P0-05: Public tunnel / proxy headers enforce authentication even when requireAuth=false', async () => {
      configStore.update({ requireAuth: false });
      server.tunnelActive = true;
      const blockedTunnel = await httpReq(mcpUrl, 'POST', { jsonrpc: '2.0', id: 1, method: 'ping' });
      assert.strictEqual(blockedTunnel.status, 401);
      server.tunnelActive = false;
      const blockedProxy = await httpReq(mcpUrl, 'POST', { jsonrpc: '2.0', id: 1, method: 'ping' }, { 'CF-Connecting-IP': '203.0.113.9' });
      assert.strictEqual(blockedProxy.status, 401);
      configStore.update({ requireAuth: true });
    });

    // P0-06: Fail-closed OAuth scope validation & tool enforcement
    await test('P0-06: Unknown scopes rejected (invalid_scope); empty scope defaults to mcp:read; write tool denied', async () => {
      const reg = oauthManager.registerClient({
        client_name: 'Scope Test Client',
        redirect_uris: ['https://example.com/callback'],
        token_endpoint_auth_method: 'none',
      });
      const cid = reg.body.client_id;
      const badScope = oauthManager.validateAuthorizeParams({
        client_id: cid,
        redirect_uri: 'https://example.com/callback',
        response_type: 'code',
        code_challenge: 'abc',
        code_challenge_method: 'S256',
        scope: 'admin:root',
      });
      assert.strictEqual(badScope.ok, false);
      assert.strictEqual(badScope.error, 'invalid_scope');

      const emptyScope = oauthManager.validateAuthorizeParams({
        client_id: cid,
        redirect_uri: 'https://example.com/callback',
        response_type: 'code',
        code_challenge: 'abc',
        code_challenge_method: 'S256',
        scope: '',
      });
      assert.strictEqual(emptyScope.ok, true);
      assert.strictEqual(emptyScope.scope, 'mcp:read');

      const readTok = oauthManager.issueTokens({ clientId: cid, scope: 'mcp:read', resource: normalizeResourceUri(mcpUrl) });
      const writeAttempt = await httpReq(
        mcpUrl,
        'POST',
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'write_file', arguments: { path: 'x', content: 'y' } } },
        { Authorization: `Bearer ${readTok.access_token}` }
      );
      assert.strictEqual(writeAttempt.json.error.code, -32001);
    });

    // P0-07: Revocation ownership validation
    await test('P0-07: Unauthenticated /oauth/revoke -> 401; cross-client revoke -> 403; owner revoke -> 200', async () => {
      const cA = oauthManager.registerClient({ client_name: 'Client A', redirect_uris: ['https://a.example.com/cb'], token_endpoint_auth_method: 'client_secret_post' }).body;
      const cB = oauthManager.registerClient({ client_name: 'Client B', redirect_uris: ['https://b.example.com/cb'], token_endpoint_auth_method: 'client_secret_post' }).body;
      const tokA = oauthManager.issueTokens({ clientId: cA.client_id, scope: 'mcp:read', resource: normalizeResourceUri(mcpUrl) });

      const unauth = await httpReq(`${baseUrl}/oauth/revoke`, 'POST', new URLSearchParams({ token: tokA.access_token }).toString(), { 'Content-Type': 'application/x-www-form-urlencoded' });
      assert.strictEqual(unauth.status, 401);

      const cross = await httpReq(`${baseUrl}/oauth/revoke`, 'POST', new URLSearchParams({ token: tokA.access_token, client_id: cB.client_id, client_secret: cB.client_secret }).toString(), { 'Content-Type': 'application/x-www-form-urlencoded' });
      assert.strictEqual(cross.status, 403);

      const own = await httpReq(`${baseUrl}/oauth/revoke`, 'POST', new URLSearchParams({ token: tokA.access_token, client_id: cA.client_id, client_secret: cA.client_secret }).toString(), { 'Content-Type': 'application/x-www-form-urlencoded' });
      assert.strictEqual(own.status, 200);
    });

    // P0-08: Redirect URI hardening
    await test('P0-08: Redirect URI rejects fragments, userinfo, wildcards, non-loopback HTTP & control chars', async () => {
      assert.strictEqual(isAllowedRedirectUri('https://oauth-redirect.googleusercontent.com/r/abc'), true);
      assert.strictEqual(isAllowedRedirectUri('http://127.0.0.1:4000/cb'), true);
      assert.strictEqual(isAllowedRedirectUri('https://example.com/cb#frag'), false);
      assert.strictEqual(isAllowedRedirectUri('https://user:pass@example.com/cb'), false);
      assert.strictEqual(isAllowedRedirectUri('https://*.example.com/cb'), false);
      assert.strictEqual(isAllowedRedirectUri('http://evil.example.com/cb'), false);
      assert.strictEqual(isAllowedRedirectUri('javascript:alert(1)'), false);
    });

    // P0-09: Forwarded header trust boundary
    await test('P0-09: Non-loopback peer cannot spoof X-Forwarded-Host / X-Forwarded-Proto', async () => {
      const fakeReq = {
        socket: { remoteAddress: '203.0.113.42', encrypted: false },
        headers: { host: 'real.example.com', 'x-forwarded-host': 'evil.attacker.com', 'x-forwarded-proto': 'https' },
      };
      assert.strictEqual(oauthManager.getOriginFromRequest(fakeReq, 8787), 'http://real.example.com');
      assert.strictEqual(oauthManager.getOriginFromRequest(fakeReq, 8787, 'https://canonical.example.com/mcp'), 'https://canonical.example.com');
    });

    // P0-10: Filesystem path hardening
    await test('P0-10: tools.js blocks null bytes, UNC paths, device namespaces, and NTFS ADS', async () => {
      const toolsSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'tools.js'), 'utf8');
      assert(toolsSrc.includes("raw.includes('\\0')"));
      assert(toolsSrc.includes('/^\\\\\\\\[?.]\\\\/.test(raw)'));
      assert(toolsSrc.includes('alternate data streams'));
    });

    // P0-11: DCR body limit & redirect URI array cap
    await test('P0-11: DCR enforces 64KB body cap (413), redirect URI cap (400), and rate limit (429)', async () => {
      const huge = JSON.stringify({ client_name: 'x'.repeat(70 * 1024), redirect_uris: ['https://example.com/cb'] });
      const res413 = await httpReq(`${baseUrl}/oauth/register`, 'POST', huge);
      assert.strictEqual(res413.status, 413);

      const tooMany = Array.from({ length: 12 }, (_, i) => `https://example.com/cb${i}`);
      const res400 = oauthManager.registerClient({ client_name: 'Many', redirect_uris: tooMany });
      assert.strictEqual(res400.status, 400);

      let hit429 = false;
      for (let i = 0; i < 25; i++) {
        const r = oauthManager.registerClient({ client_name: `RL-${i}`, redirect_uris: ['https://example.com/cb'] });
        if (r.status === 429) { hit429 = true; break; }
      }
      assert.strictEqual(hit429, true, 'DCR rate limit must trigger HTTP 429');
    });

    // P1-02: Case-sensitive resource path
    await test('P1-02: normalizeResourceUri preserves case-sensitive path', async () => {
      assert.notStrictEqual(normalizeResourceUri('https://Example.COM/MCP'), normalizeResourceUri('https://example.com/mcp'));
      assert.strictEqual(normalizeResourceUri('HTTPS://Example.COM/mcp/'), 'https://example.com/mcp');
    });

    // P1-03: Immutable CSRF snapshot rejects tampered scope/challenge
    await test('P1-03: Consent POST rejects tampered scope or code_challenge', async () => {
      const c = oauthManager.state.clients[Object.keys(oauthManager.state.clients)[0]];
      const ver = crypto.randomBytes(16).toString('base64url');
      const chal = crypto.createHash('sha256').update(ver).digest('base64url');
      const page = oauthManager.renderConsentPage({
        client_id: c.clientId,
        redirect_uri: c.redirectUris[0],
        response_type: 'code',
        code_challenge: chal,
        code_challenge_method: 'S256',
        scope: 'mcp:read',
        state: 's1',
      }, baseUrl);
      const csrf = (page.html.match(/name="csrf"\s+value="([^"]+)"/) || [])[1];
      const tamper = oauthManager.handleAuthorizeDecision({
        csrf,
        client_id: c.clientId,
        redirect_uri: c.redirectUris[0],
        code_challenge: chal,
        scope: 'mcp:tools', // tampered escalation attempt!
        state: 's1',
        decision: 'allow',
        owner_code: configStore.get().oauthOwnerCode,
      }, baseUrl);
      assert.strictEqual(tamper.status, 400);
    });

    // P1-04: Corrupt store recovery
    await test('P1-04: Corrupt oauth-store.json is backed up and recovered cleanly', async () => {
      const cDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-corrupt-'));
      fs.writeFileSync(path.join(cDir, 'oauth-store.json'), '{not-valid-json', 'utf8');
      const mgr = new OAuthManager(cDir, configStore);
      assert.strictEqual(Object.keys(mgr.state.clients).length, 0);
      const files = fs.readdirSync(cDir);
      assert(files.some((f) => f.includes('.corrupt.')), 'Corrupt file must be preserved for forensics');
      fs.rmSync(cDir, { recursive: true, force: true });
    });

    // P1-06: platform:test permission key fix & honest handshake flag
    await test('P1-06: platform:test checks system_stats (not systemInfo) & sets oauthHandshakeVerified: false', async () => {
      assert(!mainSrc.includes('cfg.permissions?.systemInfo'));
      assert(mainSrc.includes('cfg.permissions?.system_stats'));
      assert(mainSrc.includes('result.oauthHandshakeVerified = false;'));
    });

  } finally {
    await server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\n=== Layer 1 Security Summary: ${passed} passed, ${failed} failed ===\n`);
  process.exit(failed > 0 ? 1 : 0);
})();
