'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const Module = require('module');
const os = require('os');
const path = require('path');

// Stub electron so tools.js can be tested cleanly in plain Node.js
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      clipboard: { readText: () => '', writeText: () => {} },
      desktopCapturer: { getSources: async () => [] },
      screen: { getPrimaryDisplay: () => ({ size: { width: 1920, height: 1080 } }) },
    };
  }
  return origLoad.apply(this, arguments);
};

const { ConfigStore } = require('../src/main/config-store');
const { HistoryStore } = require('../src/main/history-store');
const McpHttpServer = require('../src/main/mcp-server');
const { executeTool, getEnabledTools } = require('../src/main/tools');

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-v130-test-'));
const userDataDir = path.join(tmpBase, 'userdata');
const allowedDir = path.join(tmpBase, 'allowed');
const outsideDir = path.join(tmpBase, 'outside');
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(allowedDir, { recursive: true });
fs.mkdirSync(outsideDir, { recursive: true });

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

function httpRequest({ port, method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, method, path: reqPath, headers },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      }
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

(async () => {
  try {
    // 1. Static safety & lifecycle checks on main.js and tunnel-manager.js
    await test('main.js has controlled before-quit shutdown guard', () => {
      const src = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
      assert(src.includes("app.on('before-quit'"), 'Missing before-quit listener');
      assert(src.includes('event.preventDefault()'), 'Missing event.preventDefault()');
      assert(src.includes('isQuitting'), 'Missing re-entry guard');
      assert(src.includes('app.exit(0)'), 'Missing app.exit(0)');
    });

    await test('tunnel-manager.js verifies SHA-256, redirect allowlist, process errors & line buffers', () => {
      const src = fs.readFileSync(path.join(__dirname, '../src/main/tunnel-manager.js'), 'utf8');
      assert(src.includes('computeFileSha256'), 'Missing SHA-256 helper');
      assert(src.includes('ALLOWED_DOWNLOAD_HOSTS'), 'Missing redirect host allowlist');
      assert(src.includes('MAX_DOWNLOAD_BYTES'), 'Missing download size cap');
      assert(src.includes("proc.on('error'"), "Missing cloudflared proc.on('error')");
      assert(src.includes('lineBuffers'), 'Missing persistent lineBuffers');
      assert(
        src.includes('taskkill /PID') ||
          src.includes("execFilePromise('taskkill', ['/PID'") ||
          src.includes("_execTrackedFile('taskkill', ['/PID'") ||
          src.includes("execFile('taskkill', ['/PID'"),
        'Missing Windows tree kill'
      );
    });

    // 2. ConfigStore defaults
    const configStore = new ConfigStore(userDataDir);
    configStore.update({ sandboxEnabled: true, allowedRoots: [allowedDir] });
    await test('ConfigStore defaults shell_run & proc_start OFF, history_read & history_write ON', () => {
      const defaults = configStore.getDefaults();
      assert.strictEqual(defaults.permissions.shell_run, false);
      assert.strictEqual(defaults.permissions.proc_start, false);
      assert.strictEqual(defaults.permissions.history_read, true);
      assert.strictEqual(defaults.permissions.history_write, true);
      assert(Array.isArray(defaults.allowedOrigins));
    });

    // 3. HistoryStore tests (FK, read-only brief, >350 calls, >1050 streaming export, managed_processes)
    const historyStore = new HistoryStore(userDataDir);
    const runId = historyStore.getActiveRunId();
    assert(runId && runId.startsWith('SDR-'), 'Active runId must start with SDR-');

    await test('HistoryStore FK rejects invalid run_id in linkRecoveryRun', () => {
      assert.throws(() => historyStore.linkRecoveryRun('SDR-NONEXISTENT-999', runId, 'bad link'));
    });

    await test('HistoryStore generateRecoveryBrief is read-only by default', () => {
      const before = historyStore.db.prepare('SELECT COUNT(*) AS c FROM recovery_notes').get().c;
      const briefRes = historyStore.generateRecoveryBrief(runId);
      const after = historyStore.db.prepare('SELECT COUNT(*) AS c FROM recovery_notes').get().c;
      assert.strictEqual(before, after, 'recovery_notes count must not change on default read-only call');
      assert(briefRes.brief.includes(runId), 'Brief must include runId');
    });

    await test('HistoryStore >350-call brief reports actual latest call #350 & >1050-call streaming exports are complete', () => {
      const bigRunId = historyStore.startNewRun({ triggerSource: 'test-big-run' });
      const total = 1055;
      for (let i = 1; i <= total; i++) {
        const rec = historyStore.recordToolStart({
          toolName: `mock_tool_${i}`,
          args: { index: i },
          permissionDecision: 'ALLOWED',
        });
        historyStore.recordToolFinish({
          toolCallId: rec.toolCallId,
          status: 'SUCCESS',
          durationMs: 1,
          resultPreview: `ok-${i}`,
          toolName: `mock_tool_${i}`,
        });
      }
      const brief = historyStore.generateRecoveryBrief(bigRunId);
      assert(
        brief.brief.includes('mock_tool_1055'),
        'Recovery brief must report actual latest confirmed tool call #1055 (not truncated at #300)'
      );
      assert(brief.totalCalls === total, `Expected totalCalls=${total}, got ${brief.totalCalls}`);

      const csvRes = historyStore.exportCsv({ runId: bigRunId });
      assert.strictEqual(csvRes.rowCount, total, `CSV export must include all ${total} rows`);
      const csvLines = fs.readFileSync(csvRes.filePath, 'utf8').trim().split(/\r?\n/);
      assert(csvLines.length === total + 1, `CSV line count expected ${total + 1}, got ${csvLines.length}`);

      const mdRes = historyStore.exportMarkdown(bigRunId, {});
      assert.strictEqual(mdRes.rowCount, total, `Markdown export must include all ${total} rows`);
      const mdContent = fs.readFileSync(mdRes.filePath, 'utf8');
      assert(mdContent.includes('mock_tool_1055'), 'Markdown export must include row #1055');
      assert(mdContent.includes('mock_tool_1'), 'Markdown export must include row #1');
    });

    await test('HistoryStore managed_processes tracks RUNNING -> EXITED and restart -> UNKNOWN', () => {
      const p1Id = historyStore.recordProcessStart({ pid: 99991, command: 'echo ok', cwd: allowedDir });
      historyStore.recordProcessExit({ id: p1Id, exitCode: 0 });
      const p2Id = historyStore.recordProcessStart({ pid: 99992, command: 'long-task', cwd: allowedDir });
      const recent1 = historyStore.getRecentProcesses(null, 10);
      assert.strictEqual(recent1.find((p) => p.id === p1Id).status, 'EXITED');
      assert.strictEqual(recent1.find((p) => p.id === p2Id).status, 'RUNNING');
      historyStore.close();

      // Re-open and invoke startup recovery to simulate restart
      const reopened = new HistoryStore(userDataDir);
      const recov = reopened.markOrphanedAsInterrupted();
      assert(recov.unknownProcesses >= 1, 'Expected at least 1 stale process marked UNKNOWN');
      const recent2 = reopened.getRecentProcesses(null, 10);
      assert.strictEqual(recent2.find((p) => p.id === p2Id).status, 'UNKNOWN');
      reopened.close();
    });

    // Re-open fresh historyStore for tools & server tests
    const hs = new HistoryStore(userDataDir);

    // 4. Tools tests (symlink escape, edit_block $& literal, kill_process guard, history_write gating)
    await test('edit_block preserves literal $& and $1 replacement tokens', async () => {
      const target = path.join(allowedDir, 'dollar.txt');
      fs.writeFileSync(target, 'PLACEHOLDER_TOKEN\n', 'utf8');
      await executeTool(
        'edit_block',
        { path: target, old_string: 'PLACEHOLDER_TOKEN', new_string: 'price=$& group=$1 $$done' },
        configStore.get(),
        { historyStore: hs }
      );
      assert.strictEqual(fs.readFileSync(target, 'utf8'), 'price=$& group=$1 $$done\n');
    });

    await test('Sandbox blocks symlink/junction escape outside allowedRoots', async () => {
      const outsideSecret = path.join(outsideDir, 'secret.txt');
      fs.writeFileSync(outsideSecret, 'TOP_SECRET', 'utf8');
      const linkPath = path.join(allowedDir, 'escape-link');
      let linkCreated = false;
      try {
        fs.symlinkSync(outsideDir, linkPath, 'junction');
        linkCreated = true;
      } catch {
        // Ignore if environment forbids junction creation
      }
      if (linkCreated) {
        const res = await executeTool(
          'read_file',
          { path: path.join(linkPath, 'secret.txt') },
          configStore.get(),
          { historyStore: hs }
        );
        assert.strictEqual(res.isError, true, 'Sandbox junction read must return isError=true');
        assert(/sandbox/i.test(res.content?.[0]?.text || ''), `Expected sandbox denial, got: ${JSON.stringify(res)}`);
      }
    });

    await test('kill_process rejects PID <= 4 and self PID', async () => {
      const cfg = configStore.get();
      cfg.permissions.proc_kill = true;
      const r1 = await executeTool('kill_process', { pid: 4 }, cfg, { historyStore: hs });
      assert.strictEqual(r1.isError, true);
      assert(/protected|refusing|self/i.test(r1.content?.[0]?.text || ''), `Unexpected PID 4 result: ${JSON.stringify(r1)}`);
      const r2 = await executeTool('kill_process', { pid: process.pid }, cfg, { historyStore: hs });
      assert.strictEqual(r2.isError, true);
      assert(/protected|refusing|self/i.test(r2.content?.[0]?.text || ''), `Unexpected self PID result: ${JSON.stringify(r2)}`);
    });

    await test('link_recovery_run is gated by history_write separately from history_read', async () => {
      const cfg = configStore.get();
      cfg.permissions.history_read = true;
      cfg.permissions.history_write = false;
      const enabledNames = getEnabledTools(cfg).map((t) => t.name);
      assert(enabledNames.includes('generate_recovery_brief'));
      assert(!enabledNames.includes('link_recovery_run'));
      const r = await executeTool('link_recovery_run', { from_run_id: hs.getActiveRunId() }, cfg, { historyStore: hs });
      assert.strictEqual(r.isError, true);
      assert(/disabled/i.test(r.content?.[0]?.text || ''), `Unexpected history_write result: ${JSON.stringify(r)}`);
    });

    // 5. MCP HTTP Server tests (/health minimal, Bearer fail-closed, CORS, protocol negotiation, session 404)
    configStore.update({ port: 18791, requireAuth: true, authToken: 'sdr_test_token_1234567890' });
    const mcp = new McpHttpServer(configStore, hs);
    await mcp.start();
    const port = mcp.port;
    const authHeader = { Authorization: 'Bearer sdr_test_token_1234567890', 'Content-Type': 'application/json' };

    await test('/health is minimal and does not leak activeRunId or toolsEnabled', async () => {
      const res = await httpRequest({ port, method: 'GET', reqPath: '/health' });
      assert.strictEqual(res.status, 200);
      const data = JSON.parse(res.body);
      assert.strictEqual(data.ok, true);
      assert.strictEqual(data.version, require('../package.json').version);
      assert.strictEqual(data.activeRunId, undefined);
      assert.strictEqual(data.toolsEnabled, undefined);
    });

    await test('Bearer auth is fail-closed (401 without/wrong token, 200 with valid header)', async () => {
      const unauth = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/mcp',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.strictEqual(unauth.status, 401);

      const queryTok = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/mcp?token=sdr_test_token_1234567890',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.strictEqual(queryTok.status, 401, 'Query-string token must remain rejected');

      const ok = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/mcp',
        headers: authHeader,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.strictEqual(ok.status, 200);
    });

    await test('CORS rejects untrusted external Origin header', async () => {
      const res = await httpRequest({
        port,
        method: 'OPTIONS',
        reqPath: '/mcp',
        headers: { Origin: 'https://evil.example.com' },
      });
      assert.strictEqual(res.headers['access-control-allow-origin'], undefined);
    });

    await test('initialize rejects unsupported protocolVersion with -32602', async () => {
      const bad = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/mcp',
        headers: authHeader,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'initialize',
          params: { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
        }),
      });
      const json = JSON.parse(bad.body);
      assert.strictEqual(json.error?.code, -32602);
    });

    await test('initialize returns Mcp-Session-Id and unknown session ID returns 404', async () => {
      const initRes = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/mcp',
        headers: authHeader,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
        }),
      });
      assert.strictEqual(initRes.status, 200);
      const sessionId = initRes.headers['mcp-session-id'];
      assert(sessionId, 'initialize must return Mcp-Session-Id');

      const validPost = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/mcp',
        headers: { ...authHeader, 'Mcp-Session-Id': sessionId },
        body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
      });
      assert.strictEqual(validPost.status, 200);

      const badPost = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/mcp',
        headers: { ...authHeader, 'Mcp-Session-Id': 'unknown-session-xyz' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' }),
      });
      assert.strictEqual(badPost.status, 404);
    });

    await mcp.stop();
    hs.close();
    console.log(`\nALL TESTS COMPLETED: ${passed} passed, exitCode=${process.exitCode || 0}`);
  } finally {
    try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch {}
  }
})();
