'use strict';

/**
 * Super-Desktop-Remote v1.6.0 — Independent Audit Remediation Failure-Path Suite
 * Covers TUN-01 (Tailscale stop verification), TUN-02 (Cloudflare child process exit verification),
 * TUN-03 (bounded shutdown budget, AbortController/CLI abort, late-completion guard), and
 * D4 (SECURITY.md truthful private reporting status).
 */

const assert = require('assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const mainJsPath = path.resolve(__dirname, '../src/main/main.js');
const securityMdPath = path.resolve(__dirname, '../SECURITY.md');
const eventBus = require('../src/main/event-bus');
const TunnelManager = require('../src/main/tunnel-manager');
const {
  parseTailscaleFunnelJson,
  parseTailscaleFunnelText,
  createManagedProcessHandle,
} = TunnelManager;
const { TUNNEL_MODES, TUNNEL_STATES } = require('../src/main/tunnel-state-machine');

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

function makeFakeChild(pid = 42424, behavior = {}) {
  const proc = new EventEmitter();
  proc.pid = pid;
  proc.exitCode = behavior.alreadyExited ? 0 : null;
  proc.signalCode = null;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.killCalls = 0;
  proc.kill = (sig) => {
    proc.killCalls++;
    if (behavior.killThrows) throw behavior.killThrows;
    if (behavior.exitOnKill) {
      setImmediate(() => {
        proc.exitCode = 0;
        proc.signalCode = sig || 'SIGTERM';
        proc.emit('exit', 0, sig || 'SIGTERM');
        proc.emit('close', 0, sig || 'SIGTERM');
      });
    }
    return true;
  };
  return proc;
}

function makeFakeExecFile(handler) {
  const calls = [];
  const fn = async (file, args, opts) => {
    calls.push({ file, args: Array.isArray(args) ? [...args] : [], opts });
    return await handler(file, args || [], opts, calls.length);
  };
  fn.calls = calls;
  return fn;
}

async function waitFor(predicate, timeoutMs = 2500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Timed out waiting after ${timeoutMs}ms`);
}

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
    stop: async () => { calls.push('tunnel.stop'); return { stopOk: true }; },
    abortActiveCliProcesses: () => { calls.push('tunnel.abortCli'); },
  };
  const mockMcp = mockOverrides.mcpServer || {
    start: async () => {},
    stop: async () => { calls.push('mcp.stop'); },
  };
  const mockHistory = mockOverrides.historyStore || {
    markOrphanedAsInterrupted: () => ({ interruptedCalls: 0, interruptedRuns: 0, unknownProcesses: 0 }),
    startNewRun: () => 'SDR-AUDIT-001',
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
    clipboard: { readText: async () => '', writeText: async () => {} },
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

(async () => {
  console.log('\n=== Super-Desktop-Remote v1.6.0 Audit Remediation Failure-Path Suite ===\n');

  const keepAlive = setInterval(() => {}, 1000);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-audit-'));
  try {
    /* ================= TUN-01: Tailscale Funnel Stop Verification ================= */
    await test('TUN-01-01: parseTailscaleFunnelJson classifies active, inactive, malformed, error & unexpected shapes', () => {
      assert.strictEqual(
        parseTailscaleFunnelJson({ ok: true, stdout: JSON.stringify({ AllowFunnel: { 'pc.ts.net:443': true } }) }).state,
        'active'
      );
      assert.strictEqual(
        parseTailscaleFunnelJson({ ok: true, stdout: JSON.stringify({ AllowFunnel: { 'pc.ts.net:443': false } }) }).state,
        'inactive'
      );
      assert.strictEqual(
        parseTailscaleFunnelJson({ ok: true, stdout: '{}' }).state,
        'inactive'
      );
      assert.strictEqual(
        parseTailscaleFunnelJson({ ok: true, stdout: 'not-json{' }).state,
        'inconclusive'
      );
      assert.strictEqual(
        parseTailscaleFunnelJson({ ok: true, stdout: '[]' }).state,
        'inconclusive'
      );
      assert.strictEqual(
        parseTailscaleFunnelJson({ ok: true, stdout: JSON.stringify({ AllowFunnel: 'yes' }) }).state,
        'inconclusive'
      );
      assert.strictEqual(
        parseTailscaleFunnelJson({ ok: true, stdout: '' }).state,
        'inconclusive'
      );
      assert.strictEqual(
        parseTailscaleFunnelJson({ ok: false, code: 1, stderr: 'daemon down' }).state,
        'inconclusive'
      );
    });

    await test('TUN-01-02: parseTailscaleFunnelText classifies active, inactive, and inconclusive output strictly', () => {
      assert.strictEqual(
        parseTailscaleFunnelText({ ok: true, stdout: 'https://pc.ts.net (Funnel on)\n|-- / proxy http://127.0.0.1:8787' }).state,
        'active'
      );
      assert.strictEqual(
        parseTailscaleFunnelText({ ok: true, stdout: 'No serve config' }).state,
        'inactive'
      );
      assert.strictEqual(
        parseTailscaleFunnelText({ ok: true, stdout: 'No serve config https://pc.ts.net' }).state,
        'inconclusive'
      );
      assert.strictEqual(
        parseTailscaleFunnelText({ ok: true, stdout: 'tailscaled is starting...' }).state,
        'inconclusive'
      );
      assert.strictEqual(
        parseTailscaleFunnelText({ ok: false, code: 1, stderr: 'access denied' }).state,
        'inconclusive'
      );
    });

    function createActiveTailscaleManager(execFn) {
      const tm = new TunnelManager(tmpRoot, { execFileFn: execFn });
      tm.resolveTailscale = async () => 'C:\\Program Files\\Tailscale\\tailscale.exe';
      tm.activeProvider = TUNNEL_MODES.TAILSCALE;
      tm.running = true;
      tm.publicUrl = 'https://host.tail.ts.net';
      tm.tailscaleStartedByApp = true;
      tm.modeStates.tailscale.state = TUNNEL_STATES.READY;
      tm.modeStates.tailscale.endpointUrl = 'https://host.tail.ts.net/mcp';
      return tm;
    }

    await test('TUN-01-03: stopTailscaleFunnel succeeds ONLY when CLI succeeds and JSON confirms inactive', async () => {
      const execFn = makeFakeExecFile(async (file, args) => {
        if (args[0] === 'funnel' && args[2] === 'off') return { ok: true, code: 0, stdout: '', stderr: '' };
        if (args[0] === 'funnel' && args[1] === 'status' && args[2] === '--json') return { ok: true, code: 0, stdout: '{}', stderr: '' };
        return { ok: true, code: 0, stdout: '', stderr: '' };
      });
      const tm = createActiveTailscaleManager(execFn);
      const res = await tm.stopTailscaleFunnel();
      assert.strictEqual(res.stopOk, true);
      assert.strictEqual(tm.running, false);
      assert.strictEqual(tm.publicUrl, null);
      assert.strictEqual(tm.activeProvider, null);
      assert.strictEqual(tm.modeStates.tailscale.state, TUNNEL_STATES.STOPPED);
      assert.strictEqual(tm.modeStates.tailscale.endpointUrl, null);
      assert.strictEqual(tm.tailscaleStartedByApp, false);
    });

    await test('TUN-01-04: stopTailscaleFunnel fails closed on non-zero exit & preserves URL/state + redacts secrets', async () => {
      eventBus.clearLogs();
      const secret = 'sdro_at_leaktest123456789';
      const execFn = makeFakeExecFile(async () => ({
        ok: false,
        code: 1,
        stdout: '',
        stderr: `permission denied Authorization: Bearer ${secret}`,
      }));
      const tm = createActiveTailscaleManager(execFn);
      const res = await tm.stopTailscaleFunnel();
      assert.strictEqual(res.stopOk, false);
      assert.strictEqual(tm.running, true);
      assert.strictEqual(tm.publicUrl, 'https://host.tail.ts.net');
      assert.strictEqual(tm.activeProvider, TUNNEL_MODES.TAILSCALE);
      assert.strictEqual(tm.modeStates.tailscale.state, TUNNEL_STATES.FAILED);
      assert(!String(res.stopError || '').includes(secret), 'stopError must redact secret');
      const logBlob = eventBus.logs.map((l) => l.message).join('\n');
      assert(!logBlob.includes(secret), 'logs must redact secret');
    });

    await test('TUN-01-05: stopTailscaleFunnel fails closed on spawn error (ENOENT)', async () => {
      const execFn = makeFakeExecFile(async () => ({
        ok: false,
        code: 1,
        stdout: '',
        stderr: '',
        spawnError: true,
        error: 'spawn ENOENT',
      }));
      const tm = createActiveTailscaleManager(execFn);
      const res = await tm.stopTailscaleFunnel();
      assert.strictEqual(res.stopOk, false);
      assert.strictEqual(tm.running, true);
      assert.strictEqual(tm.publicUrl, 'https://host.tail.ts.net');
      assert.strictEqual(tm.modeStates.tailscale.state, TUNNEL_STATES.FAILED);
    });

    await test('TUN-01-06: stopTailscaleFunnel fails closed on CLI timeout', async () => {
      const execFn = makeFakeExecFile(async (file, args, opts) => ({
        ok: false,
        code: 1,
        stdout: '',
        stderr: '',
        timedOut: true,
        error: `Command timed out after ${opts.timeoutMs}ms`,
      }));
      const tm = createActiveTailscaleManager(execFn);
      const res = await tm.stopTailscaleFunnel({ timeoutMs: 120, statusTimeoutMs: 120 });
      assert.strictEqual(res.stopOk, false);
      assert(/timed out/i.test(res.stopError || ''), `Expected timeout error, got: ${res.stopError}`);
      assert.strictEqual(tm.running, true);
      assert.strictEqual(tm.publicUrl, 'https://host.tail.ts.net');
      assert.strictEqual(tm.modeStates.tailscale.state, TUNNEL_STATES.FAILED);
    });

    await test('TUN-01-07: stopTailscaleFunnel keeps ACTIVE state when status check shows Funnel still on', async () => {
      const execFn = makeFakeExecFile(async (file, args) => {
        if (args[2] === 'off') return { ok: true, code: 0, stdout: '', stderr: '' };
        return { ok: true, code: 0, stdout: JSON.stringify({ AllowFunnel: { 'host.tail.ts.net:443': true } }), stderr: '' };
      });
      const tm = createActiveTailscaleManager(execFn);
      const res = await tm.stopTailscaleFunnel();
      assert.strictEqual(res.stopOk, false);
      assert.strictEqual(tm.running, true);
      assert.strictEqual(tm.publicUrl, 'https://host.tail.ts.net');
      assert.strictEqual(tm.modeStates.tailscale.state, TUNNEL_STATES.ACTIVE);
      assert(/still active/i.test(res.stopError || ''));
    });

    await test('TUN-01-08: stopTailscaleFunnel treats malformed JSON / status error / missing binary as failure', async () => {
      // Malformed JSON
      let tm = createActiveTailscaleManager(makeFakeExecFile(async (file, args) => (
        args[2] === 'off'
          ? { ok: true, code: 0, stdout: '', stderr: '' }
          : { ok: true, code: 0, stdout: '{broken-json', stderr: '' }
      )));
      let res = await tm.stopTailscaleFunnel();
      assert.strictEqual(res.stopOk, false);
      assert.strictEqual(tm.modeStates.tailscale.state, TUNNEL_STATES.FAILED);
      assert.strictEqual(tm.publicUrl, 'https://host.tail.ts.net');

      // Unknown --json flag falls back to strict text parser
      tm = createActiveTailscaleManager(makeFakeExecFile(async (file, args) => {
        if (args[2] === 'off') return { ok: true, code: 0, stdout: '', stderr: '' };
        if (args[2] === '--json') return { ok: false, code: 2, stdout: '', stderr: 'flag provided but not defined: -json' };
        return { ok: true, code: 0, stdout: 'No serve config', stderr: '' };
      }));
      res = await tm.stopTailscaleFunnel();
      assert.strictEqual(res.stopOk, true);
      assert.strictEqual(tm.modeStates.tailscale.state, TUNNEL_STATES.STOPPED);

      // Missing binary while Funnel may be active
      tm = createActiveTailscaleManager(makeFakeExecFile(async () => ({ ok: true, code: 0, stdout: '', stderr: '' })));
      tm.resolveTailscale = async () => null;
      res = await tm.stopTailscaleFunnel();
      assert.strictEqual(res.stopOk, false);
      assert.strictEqual(tm.running, true);
      assert.strictEqual(tm.publicUrl, 'https://host.tail.ts.net');
      assert.strictEqual(tm.modeStates.tailscale.state, TUNNEL_STATES.FAILED);
    });

    await test('TUN-01-09: Repeated & concurrent stopTailscaleFunnel serialize via lock and stop() propagates failure', async () => {
      let maxConcurrent = 0;
      let current = 0;
      const execFn = makeFakeExecFile(async (file, args, opts, callNum) => {
        current++;
        if (current > maxConcurrent) maxConcurrent = current;
        await new Promise((r) => setTimeout(r, 15));
        const ok = !(args[2] === 'off' && callNum === 1);
        current--;
        if (!ok) return { ok: false, code: 1, stdout: '', stderr: 'daemon busy' };
        return args[2] === '--json'
          ? { ok: true, code: 0, stdout: '{}', stderr: '' }
          : { ok: true, code: 0, stdout: '', stderr: '' };
      });
      const tm = createActiveTailscaleManager(execFn);
      const [r1, r2] = await Promise.all([tm.stopTailscaleFunnel(), tm.stopTailscaleFunnel()]);
      assert.strictEqual(maxConcurrent, 1, 'Tailscale operations must be serialized');
      assert.strictEqual(r1.stopOk, false);
      assert.strictEqual(r2.stopOk, true);

      // stop() while active and failing returns failedProviders
      const tmFail = createActiveTailscaleManager(makeFakeExecFile(async () => ({
        ok: false, code: 1, stdout: '', stderr: 'still running',
      })));
      const stopAll = await tmFail.stop();
      assert.strictEqual(stopAll.stopOk, false);
      assert(stopAll.failedProviders.some((p) => p.provider === 'tailscale'), 'failedProviders must include tailscale');
    });

    /* ================= TUN-02: Cloudflare Child Process Termination ================= */
    await test('TUN-02-01: createManagedProcessHandle tracks real exit and handles already-exited child', async () => {
      const exited = makeFakeChild(1111, { alreadyExited: true });
      const hExited = createManagedProcessHandle(exited);
      assert.strictEqual(hExited.state, 'exited');
      const resolved = await hExited.exitPromise;
      assert.strictEqual(resolved.exited, true);

      const running = makeFakeChild(2222, { exitOnKill: false });
      const hRunning = createManagedProcessHandle(running);
      assert.strictEqual(hRunning.state, 'running');
      running.emit('error', Object.assign(new Error('transient pipe error'), { code: 'EPIPE' }));
      assert.strictEqual(hRunning.state, 'running', 'Non-ENOENT error on child with PID must not falsely mark exited');
      running.exitCode = 0;
      running.emit('exit', 0, null);
      assert.strictEqual(hRunning.state, 'exited');
    });

    await test('TUN-02-02: stopCloudflareNamed terminates a REAL disposable Node child process and confirms exit', async () => {
      const realChild = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { windowsHide: true });
      const tm = new TunnelManager(tmpRoot);
      tm.cfNamedProc = realChild;
      tm.cfNamedHandle = createManagedProcessHandle(realChild);
      tm.activeProvider = TUNNEL_MODES.CLOUDFLARE_NAMED;
      tm.running = true;
      tm.publicUrl = 'https://mcp.example.com';
      tm.modeStates.cloudflare_named.state = TUNNEL_STATES.READY;
      tm.modeStates.cloudflare_named.endpointUrl = 'https://mcp.example.com/mcp';

      const res = await tm.stopCloudflareNamed({ gracefulTimeoutMs: 2000, forceTimeoutMs: 2000 });
      assert.strictEqual(res.stopOk, true);
      assert.strictEqual(tm.cfNamedProc, null);
      assert.strictEqual(tm.cfNamedHandle, null);
      assert.strictEqual(tm.running, false);
      assert.strictEqual(tm.publicUrl, null);
      assert.strictEqual(tm.modeStates.cloudflare_named.state, TUNNEL_STATES.STOPPED);
      assert(realChild.exitCode !== null || realChild.signalCode !== null, 'Real child process must actually have exited');
    });

    await test('TUN-02-03: Ignored graceful kill triggers PID-scoped taskkill (/PID, never /IM) and confirms exit', async () => {
      const fakeProc = makeFakeChild(54321, { exitOnKill: false });
      const execFn = makeFakeExecFile(async (file, args) => {
        assert.strictEqual(file.toLowerCase(), 'taskkill');
        assert(args.includes('/PID') && args.includes('54321'), `Must be PID-scoped, got args=${args.join(' ')}`);
        assert(!args.includes('/IM'), 'Must NEVER use broad process-name /IM termination');
        // Simulate child dying after PID-scoped taskkill
        setImmediate(() => {
          fakeProc.exitCode = 1;
          fakeProc.emit('exit', 1, null);
          fakeProc.emit('close', 1, null);
        });
        return { ok: true, code: 0, stdout: 'SUCCESS', stderr: '' };
      });
      const tm = new TunnelManager(tmpRoot, { execFileFn: execFn });
      tm.cfNamedProc = fakeProc;
      tm.cfNamedHandle = createManagedProcessHandle(fakeProc);
      tm.activeProvider = TUNNEL_MODES.CLOUDFLARE_NAMED;
      tm.running = true;
      tm.publicUrl = 'https://mcp.example.com';

      const res = await tm.stopCloudflareNamed({ gracefulTimeoutMs: 60, forceTimeoutMs: 500 });
      assert.strictEqual(res.stopOk, true);
      assert.strictEqual(execFn.calls.length, 1);
      assert.strictEqual(tm.cfNamedProc, null);
      assert.strictEqual(tm.running, false);
      assert.strictEqual(tm.modeStates.cloudflare_named.state, TUNNEL_STATES.STOPPED);
    });

    await test('TUN-02-04: Unconfirmed exit after kill + taskkill failure retains refs/URL and reports FAILED', async () => {
      const stubProc = makeFakeChild(65432, { exitOnKill: false, killThrows: new Error('EPERM') });
      const execFn = makeFakeExecFile(async () => ({
        ok: false,
        code: 1,
        stdout: '',
        stderr: 'ERROR: Access is denied',
      }));
      const tm = new TunnelManager(tmpRoot, { execFileFn: execFn });
      tm.cfNamedProc = stubProc;
      tm.cfNamedHandle = createManagedProcessHandle(stubProc);
      tm.activeProvider = TUNNEL_MODES.CLOUDFLARE_NAMED;
      tm.running = true;
      tm.publicUrl = 'https://mcp.example.com';
      tm.modeStates.cloudflare_named.state = TUNNEL_STATES.READY;
      tm.modeStates.cloudflare_named.endpointUrl = 'https://mcp.example.com/mcp';

      const res = await tm.stopCloudflareNamed({ gracefulTimeoutMs: 50, forceTimeoutMs: 80 });
      assert.strictEqual(res.stopOk, false);
      assert.strictEqual(tm.cfNamedProc, stubProc, 'Process reference must NOT be cleared while exit is unconfirmed');
      assert(tm.cfNamedHandle !== null, 'Handle must NOT be cleared while exit is unconfirmed');
      assert.strictEqual(tm.running, true);
      assert.strictEqual(tm.publicUrl, 'https://mcp.example.com');
      assert.strictEqual(tm.modeStates.cloudflare_named.state, TUNNEL_STATES.FAILED);

      // stop() must surface cloudflare_named in failedProviders
      const stopAll = await tm.stop(null, { gracefulTimeoutMs: 40, forceTimeoutMs: 60 });
      assert.strictEqual(stopAll.stopOk, false);
      assert(stopAll.failedProviders.some((p) => p.provider === 'cloudflare_named'));
    });

    await test('TUN-02-05: Concurrent stopCloudflareNamed calls share single-flight stopPromise and handle already-exited', async () => {
      const proc = makeFakeChild(77777, { exitOnKill: false });
      const execFn = makeFakeExecFile(async () => {
        setTimeout(() => {
          proc.exitCode = 0;
          proc.emit('exit', 0, null);
        }, 40);
        return { ok: true, code: 0, stdout: 'SUCCESS', stderr: '' };
      });
      const tm = new TunnelManager(tmpRoot, { execFileFn: execFn });
      tm.cfNamedProc = proc;
      tm.cfNamedHandle = createManagedProcessHandle(proc);
      tm.activeProvider = TUNNEL_MODES.CLOUDFLARE_NAMED;
      tm.running = true;

      const [r1, r2, r3] = await Promise.all([
        tm.stopCloudflareNamed({ gracefulTimeoutMs: 40, forceTimeoutMs: 500 }),
        tm.stopCloudflareNamed({ gracefulTimeoutMs: 40, forceTimeoutMs: 500 }),
        tm.stopCloudflareNamed({ gracefulTimeoutMs: 40, forceTimeoutMs: 500 }),
      ]);
      assert.strictEqual(r1.stopOk, true);
      assert.strictEqual(r2.stopOk, true);
      assert.strictEqual(r3.stopOk, true);
      assert.strictEqual(proc.killCalls, 1, 'Graceful kill must be sent only once for concurrent stops');

      // Already-exited process stops cleanly without throwing
      const deadProc = makeFakeChild(88888, { alreadyExited: true });
      tm.cfNamedProc = deadProc;
      tm.cfNamedHandle = createManagedProcessHandle(deadProc);
      const r4 = await tm.stopCloudflareNamed();
      assert.strictEqual(r4.stopOk, true);
      assert.strictEqual(tm.cfNamedProc, null);
      assert.strictEqual(deadProc.killCalls, 0);
    });

    /* ================= TUN-03: Bounded Shutdown Budget & Timeout Guards ================= */
    await test('TUN-03-01: tunnelManager.stop timeout triggers abortActiveCliProcesses(), AbortSignal, INTERRUPTED, and ignores late settle', async () => {
      eventBus.clearLogs();
      let signalAborted = false;
      let abortCliCalled = 0;
      let resolveLateTunnel = null;
      const calls = [];
      let historySummary = '';

      const h = await loadMainWithMocks({
        lifecycleManager: {
          startHealthMonitor: () => {},
          stop: () => { calls.push('lifecycle.stop'); },
        },
        tunnelManager: {
          stop: (provider, opts) => {
            calls.push(`tunnel.stop:${provider}`);
            if (opts && opts.signal) {
              opts.signal.addEventListener('abort', () => { signalAborted = true; });
            }
            return new Promise((resolve) => { resolveLateTunnel = resolve; });
          },
          abortActiveCliProcesses: () => { abortCliCalled++; calls.push('tunnel.abortCli'); },
        },
        mcpServer: { start: async () => {}, stop: async () => { calls.push('mcp.stop'); } },
        historyStore: {
          markOrphanedAsInterrupted: () => ({ interruptedCalls: 0, interruptedRuns: 0, unknownProcesses: 0 }),
          startNewRun: () => 'SDR-TO-1',
          finishCurrentRun: (status, summary) => {
            historySummary = `${status}:${summary}`;
            calls.push(`history.finish:${status}`);
          },
          close: () => { calls.push('history.close'); },
        },
      });

      const t0 = Date.now();
      h.fireBeforeQuit();
      await waitFor(() => h.exitCalls.length >= 1, 8000);
      const elapsed = Date.now() - t0;

      assert.strictEqual(signalAborted, true, 'AbortSignal must be aborted on tunnel timeout');
      assert.strictEqual(abortCliCalled, 1, 'abortActiveCliProcesses() must be called on tunnel timeout');
      assert(elapsed >= 4000 && elapsed < 7500, `Expected bounded tunnel timeout (~4500ms), got ${elapsed}ms`);
      assert.deepStrictEqual(h.exitCalls, [0]);
      assert(historySummary.startsWith('INTERRUPTED:') && /1 timed out/.test(historySummary), `Expected INTERRUPTED (1 timed out), got: ${historySummary}`);
      assert.deepStrictEqual(calls, ['lifecycle.stop', 'tunnel.stop:null', 'tunnel.abortCli', 'mcp.stop', 'history.finish:INTERRUPTED', 'history.close']);

      // Late completion after timeout MUST NOT trigger another exit or mutate history
      const beforeExitCount = h.exitCalls.length;
      const beforeCallsLen = calls.length;
      resolveLateTunnel({ stopOk: true });
      await new Promise((r) => setTimeout(r, 40));
      assert.strictEqual(h.exitCalls.length, beforeExitCount, 'Late settlement must not re-exit');
      assert.strictEqual(calls.length, beforeCallsLen, 'Late settlement must not run extra cleanup steps');
      assert(eventBus.logs.some((l) => /Late settlement ignored.*tunnelManager\.stop/i.test(l.message)), 'Late settlement must be logged as ignored');
    });

    await test('TUN-03-02: tunnelManager.stop returning { stopOk: false } marks shutdown INTERRUPTED (not COMPLETED)', async () => {
      let historyStatus = null;
      const h = await loadMainWithMocks({
        tunnelManager: {
          stop: async () => ({ stopOk: false, failedProviders: [{ provider: 'tailscale', error: 'still active' }] }),
          abortActiveCliProcesses: () => {},
        },
        historyStore: {
          markOrphanedAsInterrupted: () => ({ interruptedCalls: 0, interruptedRuns: 0, unknownProcesses: 0 }),
          startNewRun: () => 'SDR-STOPOK-FALSE',
          finishCurrentRun: (status) => { historyStatus = status; },
          close: () => {},
        },
      });
      h.fireBeforeQuit();
      await waitFor(() => h.exitCalls.length >= 1, 3000);
      assert.strictEqual(historyStatus, 'INTERRUPTED', 'stopOk:false must never report COMPLETED');
      assert.deepStrictEqual(h.exitCalls, [0]);
    });

    /* ================= D4: SECURITY.md Truthful Reporting Status ================= */
    await test('D4-01: SECURITY.md reflects enabled GitHub Private Vulnerability Reporting without invented emails', () => {
      const md = fs.readFileSync(securityMdPath, 'utf8');
      assert(/Private Vulnerability Reporting\*\*\s+is\s+\*\*enabled\*\*/i.test(md), 'Must state Private Vulnerability Reporting is enabled');
      assert(/Security\s+→\s+Advisories\s+→\s+Report a vulnerability/i.test(md), 'Must direct researchers to Security → Advisories → Report a vulnerability');
      assert(!/disabled.*enabled:\s*false|enabled:\s*false|currently disabled|not currently active/i.test(md), 'Must not retain outdated disabled claims');
      assert(/do not open a public Issue or Discussion/i.test(md), 'Must warn against public Issues or Discussions');
      assert(!/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(md), 'Must not contain an invented email address');
      assert(!md.includes('electron@35.7.5'), 'Must not reference stale Electron 35.7.5');
      assert(md.includes('45.8.3'), 'Must reference upgraded Electron 45.8.3');
      assert(!/##\s*Section 8/i.test(md), 'Internal classification table belongs in audit report, not SECURITY.md');
    });
  } finally {
    clearInterval(keepAlive);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log(`\n=== Audit Remediation Summary: ${passed} passed, ${failed} failed ===\n`);
  process.exit(failed > 0 ? 1 : 0);
})();
