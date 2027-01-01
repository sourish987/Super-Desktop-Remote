'use strict';

/**
 * Super-Desktop-Remote v1.6.0 — Focused D1–D3 Shutdown & Keep-Alive Drain Regression Suite
 * Exercises the ACTUAL main.js `before-quit` handler (via minimal Electron stub)
 * and the ACTUAL McpHttpServer over real loopback TCP sockets.
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const Module = require('module');
const net = require('net');
const os = require('os');
const path = require('path');

const mainJsPath = path.resolve(__dirname, '../src/main/main.js');
const eventBus = require('../src/main/event-bus');
const { ConfigStore } = require('../src/main/config-store');

// Electron stub for plain Node.js execution when loading mcp-server -> tools.js
const baseOrigLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      desktopCapturer: { getSources: async () => [] },
      clipboard: { readText: () => '', writeText: () => {} },
      screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ size: { width: 1920, height: 1080 } }) },
    };
  }
  return baseOrigLoad.apply(this, arguments);
};
const McpHttpServer = require('../src/main/mcp-server');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}\n         ${err.stack || err.message}`);
  }
}

/**
 * Loads the REAL src/main/main.js in isolation with stubbed Electron & manager modules
 * so the genuine `before-quit` listener executes end-to-end.
 */
async function loadMainWithMocks(mockOverrides = {}) {
  const beforeQuitHandlers = [];
  const exitCalls = [];
  const calls = [];
  const capturedErrors = [];
  let readyCallback = null;

  const mockLifecycle = mockOverrides.lifecycleManager || {
    startHealthMonitor: () => {},
    stop: () => { calls.push('lifecycle.stop'); },
  };
  const mockTunnel = mockOverrides.tunnelManager || {
    stop: async () => { calls.push('tunnel.stop'); },
  };
  const mockMcp = mockOverrides.mcpServer || {
    start: async () => {},
    stop: async () => { calls.push('mcp.stop'); },
  };
  const mockHistory = mockOverrides.historyStore || {
    markOrphanedAsInterrupted: () => ({ interruptedCalls: 0, interruptedRuns: 0, unknownProcesses: 0 }),
    startNewRun: () => 'SDR-TEST-001',
    finishCurrentRun: (status, summary) => { calls.push(`history.finish:${status}:${summary}`); },
    close: () => { calls.push('history.close'); },
  };

  const mockElectron = {
    app: {
      requestSingleInstanceLock: () => true,
      on: (ev, cb) => {
        if (ev === 'before-quit') beforeQuitHandlers.push(cb);
      },
      whenReady: () => ({
        then: (cb) => { readyCallback = cb; return Promise.resolve(); },
      }),
      getPath: () => os.tmpdir(),
      quit: () => { exitCalls.push('quit'); },
      exit: (code) => { exitCalls.push(code); },
    },
    BrowserWindow: class {
      constructor() { this.webContents = { id: 1, send: () => {} }; }
      isDestroyed() { return false; }
      isMinimized() { return false; }
      restore() {}
      focus() {}
      loadFile() {}
    },
    ipcMain: { handle: () => {} },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    clipboard: { readText: () => '', writeText: () => {} },
    shell: { openExternal: async () => {}, openPath: async () => '' },
    desktopCapturer: { getSources: async () => [] },
    screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ size: { width: 1920, height: 1080 } }) },
  };

  const origLoad = Module._load;
  const origConsoleError = console.error;
  delete require.cache[mainJsPath];

  console.error = (...args) => { capturedErrors.push(args.join(' ')); };
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return mockElectron;
    if (parent && parent.filename === mainJsPath) {
      if (request === './config-store') {
        return { ConfigStore: class { get() { return { autoStartServer: false, preferredProvider: null, cloudflareNamed: {} }; } } };
      }
      if (request === './history-store') return { HistoryStore: class { constructor() { return mockHistory; } } };
      if (request === './oauth-manager') return { OAuthManager: class {} };
      if (request === './mcp-server') return class { constructor() { return mockMcp; } };
      if (request === './tunnel-manager') return class { constructor() { return mockTunnel; } };
      if (request === './verification-engine') return { VerificationEngine: class {} };
      if (request === './update-manager') return { UpdateManager: class {} };
      if (request === './lifecycle-manager') return { LifecycleManager: class { constructor() { return mockLifecycle; } } };
    }
    return origLoad.apply(this, arguments);
  };

  try {
    require(mainJsPath);
    if (readyCallback) await readyCallback();
  } finally {
    Module._load = origLoad;
    console.error = origConsoleError;
    delete require.cache[mainJsPath];
  }

  assert.strictEqual(beforeQuitHandlers.length, 1, 'main.js must register exactly one before-quit listener');
  const fireBeforeQuit = () => {
    let prevented = false;
    beforeQuitHandlers[0]({ preventDefault: () => { prevented = true; } });
    return { prevented };
  };

  return { fireBeforeQuit, exitCalls, calls, capturedErrors };
}

async function waitFor(predicate, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Timed out waiting after ${timeoutMs}ms`);
}

(async () => {
  console.log('\n=== Super-Desktop-Remote v1.6.0 D1–D3 Shutdown & Keep-Alive Drain Tests ===\n');

  // D1-01: First quit ordering & clean finish
  await test('D1-01: First before-quit prevents default, orders cleanup, marks COMPLETED, exits once', async () => {
    eventBus.clearLogs();
    const h = await loadMainWithMocks();
    const ev = h.fireBeforeQuit();
    assert.strictEqual(ev.prevented, true);
    await waitFor(() => h.exitCalls.length >= 1);
    assert.deepStrictEqual(h.exitCalls, [0]);
    assert.deepStrictEqual(h.calls, [
      'lifecycle.stop',
      'tunnel.stop',
      'mcp.stop',
      'history.finish:COMPLETED:Closed cleanly',
      'history.close',
    ]);
  });

  // D1-02: Duplicate/repeated before-quit during async tunnel shutdown
  await test('D1-02: Duplicate before-quit events during in-flight cleanup all prevent default and exit exactly once', async () => {
    let releaseTunnel;
    let tunnelStopCount = 0;
    const h = await loadMainWithMocks({
      tunnelManager: {
        stop: () => new Promise((resolve) => {
          tunnelStopCount++;
          releaseTunnel = resolve;
        }),
      },
    });

    const e1 = h.fireBeforeQuit();
    const e2 = h.fireBeforeQuit();
    const e3 = h.fireBeforeQuit();
    assert.strictEqual(e1.prevented, true, '1st quit must call preventDefault()');
    assert.strictEqual(e2.prevented, true, '2nd duplicate quit must call preventDefault()');
    assert.strictEqual(e3.prevented, true, '3rd duplicate quit must call preventDefault()');
    await waitFor(() => tunnelStopCount >= 1);
    assert.strictEqual(h.exitCalls.length, 0, 'Must not exit while cleanup is still running');
    assert.strictEqual(tunnelStopCount, 1, 'Cleanup must only run once');

    releaseTunnel();
    await waitFor(() => h.exitCalls.length >= 1);
    // Allow extra microtasks to confirm no duplicate exit
    await new Promise((r) => setTimeout(r, 30));
    assert.deepStrictEqual(h.exitCalls, [0]);
    assert.strictEqual(tunnelStopCount, 1);

    // D1-03: Post-completion before-quit does not loop or re-exit
    const e4 = h.fireBeforeQuit();
    assert.strictEqual(e4.prevented, false, 'Post-completion quit should not loop');
    await new Promise((r) => setTimeout(r, 20));
    assert.deepStrictEqual(h.exitCalls, [0], 'app.exit must still only have been called once');
  });

  // D2-01: lifecycleManager.stop throws -> tunnel, mcp, history still close & status is INTERRUPTED
  await test('D2-01: lifecycleManager.stop failure does not block tunnel, mcp, or history cleanup', async () => {
    const calls = [];
    const h = await loadMainWithMocks({
      lifecycleManager: {
        startHealthMonitor: () => {},
        stop: () => { calls.push('lifecycle.fail'); throw new Error('lifecycle boom'); },
      },
      tunnelManager: { stop: async () => { calls.push('tunnel.stop'); } },
      mcpServer: { start: async () => {}, stop: async () => { calls.push('mcp.stop'); } },
      historyStore: {
        markOrphanedAsInterrupted: () => ({ interruptedCalls: 0, interruptedRuns: 0, unknownProcesses: 0 }),
        startNewRun: () => 'SDR-T',
        finishCurrentRun: (st) => { calls.push(`history.finish:${st}`); },
        close: () => { calls.push('history.close'); },
      },
    });
    h.fireBeforeQuit();
    await waitFor(() => h.exitCalls.length >= 1);
    assert.deepStrictEqual(calls, ['lifecycle.fail', 'tunnel.stop', 'mcp.stop', 'history.finish:INTERRUPTED', 'history.close']);
    assert.deepStrictEqual(h.exitCalls, [0]);
  });

  // D2-02: tunnelManager.stop rejects with secret -> secret redacted, mcp & history still run
  await test('D2-02: tunnelManager.stop rejection redacts secrets and still runs mcpServer.stop & historyStore.close', async () => {
    eventBus.clearLogs();
    const calls = [];
    const secret = 'sdr_secret_token_should_not_leak_999';
    const h = await loadMainWithMocks({
      tunnelManager: {
        stop: async () => {
          calls.push('tunnel.fail');
          throw new Error(`Tunnel teardown failed Authorization: Bearer ${secret}`);
        },
      },
      mcpServer: { start: async () => {}, stop: async () => { calls.push('mcp.stop'); } },
      historyStore: {
        markOrphanedAsInterrupted: () => ({ interruptedCalls: 0, interruptedRuns: 0, unknownProcesses: 0 }),
        startNewRun: () => 'SDR-T',
        finishCurrentRun: (st) => { calls.push(`history.finish:${st}`); },
        close: () => { calls.push('history.close'); },
      },
    });
    h.fireBeforeQuit();
    await waitFor(() => h.exitCalls.length >= 1);
    assert.deepStrictEqual(calls, ['tunnel.fail', 'mcp.stop', 'history.finish:INTERRUPTED', 'history.close']);
    const logBlob = eventBus.logs.map((l) => l.message).join('\n');
    assert(!logBlob.includes(secret), 'Shutdown error log must redact secret token');
    assert(logBlob.includes('[REDACTED]'), 'Redacted marker must appear');
    assert.deepStrictEqual(h.exitCalls, [0]);
  });

  // D2-03: mcpServer.stop rejection -> historyStore still finishes INTERRUPTED & closes
  await test('D2-03: mcpServer.stop rejection still runs historyStore.finishCurrentRun(INTERRUPTED) and close()', async () => {
    const calls = [];
    const h = await loadMainWithMocks({
      tunnelManager: { stop: async () => { calls.push('tunnel.stop'); } },
      mcpServer: {
        start: async () => {},
        stop: async () => { calls.push('mcp.fail'); throw new Error('mcp close fail'); },
      },
      historyStore: {
        markOrphanedAsInterrupted: () => ({ interruptedCalls: 0, interruptedRuns: 0, unknownProcesses: 0 }),
        startNewRun: () => 'SDR-T',
        finishCurrentRun: (st) => { calls.push(`history.finish:${st}`); },
        close: () => { calls.push('history.close'); },
      },
    });
    h.fireBeforeQuit();
    await waitFor(() => h.exitCalls.length >= 1);
    assert.deepStrictEqual(calls, ['tunnel.stop', 'mcp.fail', 'history.finish:INTERRUPTED', 'history.close']);
    assert.deepStrictEqual(h.exitCalls, [0]);
  });

  // D2-04: historyStore.finishCurrentRun throws -> historyStore.close() still runs
  await test('D2-04: historyStore.finishCurrentRun throwing still executes historyStore.close()', async () => {
    const calls = [];
    const h = await loadMainWithMocks({
      historyStore: {
        markOrphanedAsInterrupted: () => ({ interruptedCalls: 0, interruptedRuns: 0, unknownProcesses: 0 }),
        startNewRun: () => 'SDR-T',
        finishCurrentRun: () => { calls.push('history.finish.fail'); throw new Error('sqlite busy'); },
        close: () => { calls.push('history.close'); },
      },
    });
    h.fireBeforeQuit();
    await waitFor(() => h.exitCalls.length >= 1);
    assert.deepStrictEqual(calls, ['history.finish.fail', 'history.close']);
    assert.deepStrictEqual(h.exitCalls, [0]);
  });

  // D2-05: Simultaneous failure in ALL steps still completes and exits once
  await test('D2-05: Simultaneous failures across all cleanup steps settle cleanly and exit once', async () => {
    const calls = [];
    const h = await loadMainWithMocks({
      lifecycleManager: {
        startHealthMonitor: () => {},
        stop: () => { calls.push('lifecycle.fail'); throw new Error('err1'); },
      },
      tunnelManager: { stop: async () => { calls.push('tunnel.fail'); throw new Error('err2'); } },
      mcpServer: { start: async () => {}, stop: async () => { calls.push('mcp.fail'); throw new Error('err3'); } },
      historyStore: {
        markOrphanedAsInterrupted: () => ({ interruptedCalls: 0, interruptedRuns: 0, unknownProcesses: 0 }),
        startNewRun: () => 'SDR-T',
        finishCurrentRun: () => { calls.push('history.finish.fail'); throw new Error('err4'); },
        close: () => { calls.push('history.close.fail'); throw new Error('err5'); },
      },
    });
    h.fireBeforeQuit();
    await waitFor(() => h.exitCalls.length >= 1);
    assert.deepStrictEqual(calls, [
      'lifecycle.fail',
      'tunnel.fail',
      'mcp.fail',
      'history.finish.fail',
      'history.close.fail',
    ]);
    assert.deepStrictEqual(h.exitCalls, [0]);
  });

  // D3 tests: Real McpHttpServer on isolated loopback ports
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-d3-'));
  try {
    const cfgStore = new ConfigStore(tmpDir);
    cfgStore.update({ port: 0, host: '127.0.0.1', requireAuth: true });

    await test('D3-01: Normal draining closes idle keep-alive socket promptly and refuses new connections', async () => {
      eventBus.clearLogs();
      const srv = new McpHttpServer(cfgStore, null, null);
      await srv.start();
      const p = srv.port;

      // Open a keep-alive HTTP connection and complete one request so socket becomes idle keep-alive
      const agent = new http.Agent({ keepAlive: true });
      await new Promise((resolve, reject) => {
        const req = http.get({ hostname: '127.0.0.1', port: p, path: '/health', agent }, (res) => {
          res.resume();
          res.on('end', resolve);
        });
        req.on('error', reject);
      });

      const t0 = Date.now();
      const st = await srv.stop({ timeoutMs: 2000 });
      const elapsed = Date.now() - t0;
      agent.destroy();

      assert.strictEqual(st.running, false);
      assert(elapsed < 1000, `Expected graceful idle drain < 1000ms, took ${elapsed}ms`);
      assert(!eventBus.logs.some((l) => /forced close/i.test(l.message)), 'Idle keep-alive should not trigger forced close');

      // New connections must be refused after stop
      await assert.rejects(() => new Promise((resolve, reject) => {
        const r = http.get({ hostname: '127.0.0.1', port: p, path: '/health' }, resolve);
        r.on('error', reject);
      }));
    });

    await test('D3-02: Hanging active TCP connection hits timeoutMs and is force-closed deterministically', async () => {
      eventBus.clearLogs();
      const srv = new McpHttpServer(cfgStore, null, null);
      await srv.start();
      const p = srv.port;

      // Open raw TCP socket and send partial HTTP headers so it stays active (NOT idle)
      const sock = net.createConnection({ host: '127.0.0.1', port: p });
      sock.on('error', () => {});
      await new Promise((resolve) => sock.once('connect', resolve));
      sock.write('POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 5000\r\n\r\npartial');
      await new Promise((r) => setTimeout(r, 40));

      const t0 = Date.now();
      const st = await srv.stop({ timeoutMs: 200 });
      const elapsed = Date.now() - t0;
      sock.destroy();

      assert.strictEqual(st.running, false);
      assert(elapsed >= 180 && elapsed < 1200, `Expected bounded forced close (~200ms), took ${elapsed}ms`);
      assert(eventBus.logs.some((l) => /forced close after 200ms/i.test(l.message)), 'Forced close warning must be logged');
    });

    await test('D3-03: Concurrent repeated stop() calls return the same Promise and settle cleanly', async () => {
      const srv = new McpHttpServer(cfgStore, null, null);
      await srv.start();
      const p1 = srv.stop({ timeoutMs: 500 });
      const p2 = srv.stop({ timeoutMs: 500 });
      assert.strictEqual(p1, p2, 'Concurrent stop() calls must reuse single in-flight Promise');
      const [r1, r2] = await Promise.all([p1, p2]);
      assert.strictEqual(r1.running, false);
      assert.strictEqual(r2.running, false);

      // D3-04: Calling stop() when already stopped resolves immediately
      const r3 = await srv.stop({ timeoutMs: 500 });
      assert.strictEqual(r3.running, false);
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\n=== D1–D3 Shutdown Summary: ${passed} passed, ${failed} failed ===\n`);
  process.exit(failed > 0 ? 1 : 0);
})();
