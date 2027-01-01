const fs = require('fs');
const path = require('path');
const os = require('os');
const { exec, spawn } = require('child_process');
const { desktopCapturer, clipboard, screen } = require('electron');
const eventBus = require('./event-bus');

const managedProcs = new Map();

function normalizeWinPath(p) {
  return path.resolve(String(p || '')).toLowerCase();
}

function resolveCanonicalPath(targetPath) {
  const abs = path.resolve(String(targetPath || ''));
  const missingParts = [];
  let cursor = abs;
  while (true) {
    try {
      const realBase = fs.realpathSync.native(cursor);
      return path.join(realBase, ...missingParts.reverse());
    } catch (err) {
      const parent = path.dirname(cursor);
      if (parent === cursor) return abs;
      missingParts.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

function assertPathAllowed(targetPath, config) {
  const raw = String(targetPath || '');
  // P0-10: Reject null bytes, UNC paths, Windows device namespaces, and NTFS Alternate Data Streams
  if (!raw || raw.includes('\0')) {
    throw new Error('Access denied: invalid or empty path (null byte rejected).');
  }
  if (/^\\\\[?.]\\/.test(raw) || /^\\\\[^\\]+\\[^\\]+/.test(raw)) {
    throw new Error(`Access denied: UNC or Windows device paths are blocked ("${raw}").`);
  }
  // Allow single drive-letter colon (e.g. C:\foo), reject any additional colon (NTFS ADS)
  const colonMatches = raw.match(/:/g) || [];
  if (colonMatches.length > 1 || (colonMatches.length === 1 && !/^[a-zA-Z]:[\\/]/.test(raw))) {
    throw new Error(`Access denied: alternate data streams or invalid colon syntax blocked ("${raw}").`);
  }
  const resolved = path.resolve(raw);
  if (!config.sandboxEnabled) return resolved;
  const roots = Array.isArray(config.allowedRoots) ? config.allowedRoots : [];
  if (roots.length === 0) {
    throw new Error('Sandbox is enabled but no Allowed Roots are configured.');
  }
  const canonicalTarget = resolveCanonicalPath(resolved);
  const normLexical = normalizeWinPath(resolved);
  const normCanonical = normalizeWinPath(canonicalTarget);

  const inAnyRoot = (candidate) =>
    roots.some((root) => {
      const canonRoot = resolveCanonicalPath(root);
      const normRoot = normalizeWinPath(canonRoot).replace(/\\+$/, '');
      return candidate === normRoot || candidate.startsWith(normRoot + '\\');
    });

  if (!inAnyRoot(normLexical) || !inAnyRoot(normCanonical)) {
    throw new Error(
      `Access denied by folder sandbox (including symlink/junction check): "${resolved}" -> "${canonicalTarget}". Allowed roots: ${roots.join(', ')}`
    );
  }
  return canonicalTarget;
}

function assertCommandAllowed(cmd, config) {
  const patterns = config.blockedCommandPatterns || [];
  for (const raw of patterns) {
    try {
      const re = new RegExp(raw, 'i');
      if (re.test(cmd)) {
        throw new Error(`Command blocked by safety policy (matched /${raw}/i).`);
      }
    } catch (err) {
      if (err.message.startsWith('Command blocked')) throw err;
    }
  }
}

function runPs(command, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    exec(
      command,
      {
        shell: 'powershell.exe',
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err && err.killed) {
          return reject(new Error(`Command timed out after ${timeoutMs}ms`));
        }
        resolve({
          exitCode: err ? err.code || 1 : 0,
          stdout: (stdout || '').trim(),
          stderr: (stderr || '').trim(),
        });
      }
    );
  });
}

async function captureScreenInternal(config, opts = {}) {
  const displays = screen.getAllDisplays();
  const displayIdx = Math.max(0, Math.min(displays.length - 1, (opts.monitor || 1) - 1));
  const targetDisplay = displays[displayIdx] || screen.getPrimaryDisplay();
  const maxW = Math.max(640, Math.min(1920, Number(opts.maxWidth || config.screenshotMaxWidth || 1280)));
  const ratio = targetDisplay.size.height / Math.max(1, targetDisplay.size.width);
  const thumbW = Math.min(maxW, targetDisplay.size.width);
  const thumbH = Math.round(thumbW * ratio);
  const quality = Math.max(35, Math.min(95, Number(opts.quality || config.screenshotQuality || 78)));

  const types = opts.windowTitle ? ['window'] : ['screen'];
  const sources = await desktopCapturer.getSources({
    types,
    thumbnailSize: { width: thumbW, height: thumbH },
  });

  if (!sources.length) throw new Error('No screen/window capture sources found.');

  let chosen = sources[0];
  if (opts.windowTitle) {
    const q = String(opts.windowTitle).toLowerCase();
    chosen = sources.find((s) => s.name.toLowerCase().includes(q)) || sources[0];
  } else if (sources[displayIdx]) {
    chosen = sources[displayIdx];
  }

  const jpegBuf = chosen.thumbnail.toJPEG(quality);
  const base64 = jpegBuf.toString('base64');
  const size = chosen.thumbnail.getSize();
  return {
    name: chosen.name,
    width: size.width,
    height: size.height,
    bytes: jpegBuf.length,
    mimeType: 'image/jpeg',
    base64,
    dataUrl: `data:image/jpeg;base64,${base64}`,
  };
}

const TOOL_DEFS = [
  {
    name: 'list_directory',
    perm: 'fs_list',
    description: 'List files and subdirectories inside a local Windows path.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute directory path' },
        depth: { type: 'number', description: 'Recursion depth (1-3, default 1)' },
      },
      required: ['path'],
    },
    handler: async (args, config) => {
      const dir = assertPathAllowed(args.path, config);
      const maxDepth = Math.max(1, Math.min(3, Number(args.depth || 1)));
      const lines = [];
      const walk = (curr, rel, d) => {
        if (lines.length > 400) return;
        const entries = fs.readdirSync(curr, { withFileTypes: true });
        for (const e of entries) {
          const r = rel ? `${rel}/${e.name}` : e.name;
          lines.push(`${e.isDirectory() ? '[DIR]' : '[FILE]'} ${r}`);
          if (e.isDirectory() && d < maxDepth && e.name !== 'node_modules' && e.name !== '.git') {
            try {
              walk(path.join(curr, e.name), r, d + 1);
            } catch {
              lines.push(`[DENIED] ${r}`);
            }
          }
          if (lines.length > 400) break;
        }
      };
      walk(dir, '', 1);
      return { content: [{ type: 'text', text: lines.join('\n') || '(empty directory)' }] };
    },
  },
  {
    name: 'read_file',
    perm: 'fs_read',
    description: 'Read text contents from a local file with optional line offset and length.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        offset: { type: 'number', description: '0-based start line' },
        length: { type: 'number', description: 'Max lines (default 400)' },
      },
      required: ['path'],
    },
    handler: async (args, config) => {
      const file = assertPathAllowed(args.path, config);
      const text = fs.readFileSync(file, 'utf8');
      const allLines = text.split(/\r?\n/);
      const offset = Math.max(0, Number(args.offset || 0));
      const length = Math.max(1, Math.min(2000, Number(args.length || 400)));
      const slice = allLines.slice(offset, offset + length).join('\n');
      return {
        content: [
          {
            type: 'text',
            text: `[Lines ${offset}-${Math.min(allLines.length, offset + length)} of ${allLines.length}]\n${slice}`,
          },
        ],
      };
    },
  },
  {
    name: 'write_file',
    perm: 'fs_write',
    description: 'Create or overwrite (or append to) a local text file.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string' },
        mode: { type: 'string', enum: ['rewrite', 'append'] },
      },
      required: ['path', 'content'],
    },
    handler: async (args, config) => {
      const file = assertPathAllowed(args.path, config);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (args.mode === 'append') fs.appendFileSync(file, args.content, 'utf8');
      else fs.writeFileSync(file, args.content, 'utf8');
      return {
        content: [
          {
            type: 'text',
            text: `Successfully ${args.mode === 'append' ? 'appended' : 'wrote'} ${args.content.length} chars to ${file}`,
          },
        ],
      };
    },
  },
  {
    name: 'edit_block',
    perm: 'fs_edit',
    description: 'Replace an exact text block inside an existing file.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        old_string: { type: 'string' },
        new_string: { type: 'string' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
    handler: async (args, config) => {
      const file = assertPathAllowed(args.path, config);
      const raw = fs.readFileSync(file, 'utf8');
      if (!raw.includes(args.old_string)) {
        throw new Error('old_string not found in file.');
      }
      const next = raw.replace(args.old_string, () => args.new_string);
      fs.writeFileSync(file, next, 'utf8');
      return { content: [{ type: 'text', text: `Updated ${file}` }] };
    },
  },
  {
    name: 'create_directory',
    perm: 'fs_mkdir',
    description: 'Create a directory (including nested parent folders).',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
    handler: async (args, config) => {
      const dir = assertPathAllowed(args.path, config);
      fs.mkdirSync(dir, { recursive: true });
      return { content: [{ type: 'text', text: `Directory ready: ${dir}` }] };
    },
  },
  {
    name: 'delete_path',
    perm: 'fs_delete',
    description: 'Delete a file or directory inside Allowed Roots.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
    handler: async (args, config) => {
      const target = assertPathAllowed(args.path, config);
      fs.rmSync(target, { recursive: true, force: true });
      return { content: [{ type: 'text', text: `Deleted: ${target}` }] };
    },
  },
  {
    name: 'search_files',
    perm: 'fs_search',
    description: 'Search filenames matching a substring under a directory.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        query: { type: 'string' },
        maxResults: { type: 'number' },
      },
      required: ['path', 'query'],
    },
    handler: async (args, config) => {
      const root = assertPathAllowed(args.path, config);
      const q = String(args.query).toLowerCase();
      const max = Math.max(1, Math.min(200, Number(args.maxResults || 60)));
      const hits = [];
      const walk = (curr) => {
        if (hits.length >= max) return;
        let entries = [];
        try {
          entries = fs.readdirSync(curr, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          if (hits.length >= max) break;
          if (e.name === 'node_modules' || e.name === '.git') continue;
          const full = path.join(curr, e.name);
          if (e.name.toLowerCase().includes(q)) hits.push(full);
          if (e.isDirectory()) walk(full);
        }
      };
      walk(root);
      return { content: [{ type: 'text', text: hits.join('\n') || '(no matches)' }] };
    },
  },
  {
    name: 'run_command',
    perm: 'shell_run',
    description: 'Execute a PowerShell command as the signed-in Windows user (NOT restricted by Folder Sandbox). Default OFF.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        timeoutMs: { type: 'number' },
      },
      required: ['command'],
    },
    handler: async (args, config) => {
      assertCommandAllowed(args.command, config);
      const res = await runPs(args.command, args.timeoutMs || config.commandTimeoutMs || 30000);
      const text = `Exit code: ${res.exitCode}\n${res.stdout ? res.stdout : ''}${res.stderr ? `\n[STDERR]\n${res.stderr}` : ''}`;
      return { content: [{ type: 'text', text: text.trim() }] };
    },
  },
  {
    name: 'start_process',
    perm: 'proc_start',
    description: 'Start a tracked background PowerShell process and persist its PID/metadata in SQLite (NOT restricted by Folder Sandbox). Default OFF.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        cwd: { type: 'string' },
      },
      required: ['command'],
    },
    handler: async (args, config, meta = {}) => {
      assertCommandAllowed(args.command, config);
      const cwd = args.cwd ? assertPathAllowed(args.cwd, config) : undefined;
      const child = spawn('powershell.exe', ['-NoProfile', '-Command', args.command], {
        cwd,
        windowsHide: true,
      });
      let procRowId = null;
      if (meta.historyStore && child.pid) {
        try {
          procRowId = meta.historyStore.recordProcessStart({
            pid: child.pid,
            command: args.command,
            cwd: cwd || null,
            toolCallId: meta.toolCallId || null,
          });
        } catch {}
      }
      const rec = {
        pid: child.pid,
        command: args.command,
        output: '',
        exited: false,
        exitCode: null,
        child,
      };
      child.stdout.on('data', (d) => {
        rec.output = (rec.output + d.toString()).slice(-120000);
      });
      child.stderr.on('data', (d) => {
        rec.output = (rec.output + d.toString()).slice(-120000);
      });
      child.on('close', (code) => {
        rec.exited = true;
        rec.exitCode = code;
        if (meta.historyStore && procRowId) {
          try {
            meta.historyStore.recordProcessExit({ id: procRowId, exitCode: code });
          } catch {}
        }
      });
      managedProcs.set(child.pid, rec);
      return { content: [{ type: 'text', text: `Started process PID ${child.pid}` }] };
    },
  },
  {
    name: 'read_process_output',
    perm: 'proc_read',
    description: 'Read buffered output from a process started by start_process.',
    inputSchema: {
      type: 'object',
      properties: { pid: { type: 'number' } },
      required: ['pid'],
    },
    handler: async (args) => {
      const rec = managedProcs.get(Number(args.pid));
      if (!rec) throw new Error(`Tracked PID ${args.pid} not found.`);
      return {
        content: [
          {
            type: 'text',
            text: `PID ${rec.pid} | exited=${rec.exited} | exitCode=${rec.exitCode}\n${rec.output}`,
          },
        ],
      };
    },
  },
  {
    name: 'list_processes',
    perm: 'proc_list',
    description: 'List top running Windows processes by memory.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number' } },
    },
    handler: async (args) => {
      const limit = Math.max(5, Math.min(80, Number(args.limit || 25)));
      const res = await runPs(
        `Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First ${limit} Id,ProcessName,@{N='MemMB';E={[math]::Round($_.WorkingSet64/1MB,1)}} | Format-Table -AutoSize | Out-String`
      );
      return { content: [{ type: 'text', text: res.stdout || '(none)' }] };
    },
  },
  {
    name: 'kill_process',
    perm: 'proc_kill',
    description: 'Terminate a process by PID.',
    inputSchema: {
      type: 'object',
      properties: { pid: { type: 'number' } },
      required: ['pid'],
    },
    handler: async (args) => {
      const pid = Number(args.pid);
      if (!Number.isInteger(pid) || pid <= 4 || pid === process.pid) {
        throw new Error(`Refusing to terminate protected/invalid PID ${args.pid}.`);
      }
      const res = await runPs(`Stop-Process -Id ${pid} -Force -ErrorAction Stop`);
      return { content: [{ type: 'text', text: `Stopped PID ${pid}. ${res.stdout}` }] };
    },
  },
  {
    name: 'capture_screen',
    perm: 'screen_capture',
    description:
      'Capture a live screenshot of the Windows desktop (or a specific window) and return it directly as an image in the chat.',
    inputSchema: {
      type: 'object',
      properties: {
        monitor: { type: 'number', description: '1-based monitor index (default 1)' },
        windowTitle: { type: 'string', description: 'Optional partial window title to capture' },
        maxWidth: { type: 'number', description: 'Max width in px (640-1920, default 1280)' },
        quality: { type: 'number', description: 'JPEG quality (35-95, default 78)' },
      },
    },
    handler: async (args, config) => {
      const shot = await captureScreenInternal(config, args || {});
      return {
        previewImage: shot.dataUrl,
        content: [
          {
            type: 'text',
            text: `Captured "${shot.name}" (${shot.width}x${shot.height}, ${Math.round(shot.bytes / 1024)} KB JPEG)`,
          },
          {
            type: 'image',
            data: shot.base64,
            mimeType: shot.mimeType,
          },
        ],
      };
    },
  },
  {
    name: 'get_clipboard',
    perm: 'clipboard_read',
    description: 'Read current text from the Windows clipboard.',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      const text = await clipboard.readText();
      return {
        content: [{ type: 'text', text: text || '(clipboard empty)' }],
      };
    },
  },
  {
    name: 'set_clipboard',
    perm: 'clipboard_write',
    description: 'Write text into the Windows clipboard.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
    handler: async (args) => {
      await clipboard.writeText(String(args.text || ''));
      return { content: [{ type: 'text', text: `Clipboard updated (${String(args.text || '').length} chars).` }] };
    },
  },
  {
    name: 'get_system_stats',
    perm: 'system_stats',
    description: 'Get live Windows CPU, RAM, uptime, and GPU (nvidia-smi) metrics.',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      const totalGb = (os.totalmem() / 1024 ** 3).toFixed(1);
      const freeGb = (os.freemem() / 1024 ** 3).toFixed(1);
      const gpuRes = await runPs(
        'if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) { nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader } else { "no-gpu" }',
        5000
      );
      const info = {
        hostname: os.hostname(),
        platform: `${os.platform()} ${os.release()}`,
        cpus: os.cpus().length,
        ramUsedGb: (Number(totalGb) - Number(freeGb)).toFixed(1),
        ramTotalGb: totalGb,
        uptimeHours: (os.uptime() / 3600).toFixed(2),
        gpu: gpuRes.stdout,
      };
      return { content: [{ type: 'text', text: JSON.stringify(info, null, 2) }] };
    },
  },
  {
    name: 'list_windows',
    perm: 'window_list',
    description: 'List open visible desktop windows with their PID and title.',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      const res = await runPs(
        "Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object Id,ProcessName,MainWindowTitle | Format-Table -AutoSize | Out-String"
      );
      return { content: [{ type: 'text', text: res.stdout || '(no titled windows)' }] };
    },
  },
  {
    name: 'focus_window',
    perm: 'window_focus',
    description: 'Bring a visible window to foreground by partial title.',
    inputSchema: {
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
    },
    handler: async (args) => {
      const safe = String(args.title || '').replace(/'/g, "''");
      const res = await runPs(
        `$w = Get-Process | Where-Object { $_.MainWindowTitle -like '*${safe}*' } | Select-Object -First 1; if ($w) { $ws = New-Object -ComObject WScript.Shell; $ws.AppActivate($w.Id) | Out-Null; "Focused: $($w.MainWindowTitle)" } else { "Window not found" }`
      );
      return { content: [{ type: 'text', text: res.stdout }] };
    },
  },
  {
    name: 'list_recent_runs',
    perm: 'history_read',
    description: 'Read-only: List recent durable Super-Desktop-Remote execution runs with status counts.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max runs to return (default 20)' },
      },
    },
    handler: async (args, _config, meta) => {
      if (!meta.historyStore) throw new Error('Persistent history store is not initialized.');
      const runs = meta.historyStore.listRecentRuns(args.limit || 20);
      return { content: [{ type: 'text', text: JSON.stringify(runs, null, 2) }] };
    },
  },
  {
    name: 'get_run_summary',
    perm: 'history_read',
    description: 'Read-only: Get status summary, call counts, last call, and links for a durable run_id.',
    inputSchema: {
      type: 'object',
      properties: {
        run_id: { type: 'string', description: 'Durable run_id (omit for current active run)' },
      },
    },
    handler: async (args, _config, meta) => {
      if (!meta.historyStore) throw new Error('Persistent history store is not initialized.');
      const summary = meta.historyStore.getRunSummary(args.run_id || null);
      if (!summary) throw new Error(`Run not found: ${args.run_id}`);
      return { content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }] };
    },
  },
  {
    name: 'get_tool_call_history',
    perm: 'history_read',
    description: 'Read-only: Fetch chronological sanitized tool-call history from persistent SQLite storage.',
    inputSchema: {
      type: 'object',
      properties: {
        run_id: { type: 'string' },
        status: { type: 'string' },
        tool_name: { type: 'string' },
        limit: { type: 'number' },
        order: { type: 'string', enum: ['ASC', 'DESC'] },
      },
    },
    handler: async (args, _config, meta) => {
      if (!meta.historyStore) throw new Error('Persistent history store is not initialized.');
      const rows = meta.historyStore.getToolCallHistory({
        runId: args.run_id,
        status: args.status,
        toolName: args.tool_name,
        limit: args.limit || 100,
        order: args.order || 'ASC',
      });
      return { content: [{ type: 'text', text: JSON.stringify(rows, null, 2) }] };
    },
  },
  {
    name: 'get_tool_call_detail',
    perm: 'history_read',
    description: 'Read-only: Fetch full sanitized details and lifecycle events for a specific tool_call_id.',
    inputSchema: {
      type: 'object',
      properties: {
        tool_call_id: { type: 'string' },
      },
      required: ['tool_call_id'],
    },
    handler: async (args, _config, meta) => {
      if (!meta.historyStore) throw new Error('Persistent history store is not initialized.');
      const detail = meta.historyStore.getToolCallDetail(args.tool_call_id);
      if (!detail) throw new Error(`Tool call not found: ${args.tool_call_id}`);
      return { content: [{ type: 'text', text: JSON.stringify(detail, null, 2) }] };
    },
  },
  {
    name: 'get_interrupted_operations',
    perm: 'history_read',
    description: 'Read-only: Find all INTERRUPTED, RUNNING, PENDING, or UNKNOWN tool calls needing verification.',
    inputSchema: {
      type: 'object',
      properties: {
        run_id: { type: 'string' },
      },
    },
    handler: async (args, _config, meta) => {
      if (!meta.historyStore) throw new Error('Persistent history store is not initialized.');
      const rows = meta.historyStore.getInterruptedOperations(args.run_id || null);
      return { content: [{ type: 'text', text: JSON.stringify(rows, null, 2) }] };
    },
  },
  {
    name: 'generate_recovery_brief',
    perm: 'history_read',
    description: 'Read-only: Build a structured recovery report for resuming safely in a new AI chat session without blindly replaying commands.',
    inputSchema: {
      type: 'object',
      properties: {
        run_id: { type: 'string', description: 'Optional run_id (defaults to most recent INTERRUPTED run)' },
      },
    },
    handler: async (args, _config, meta) => {
      if (!meta.historyStore) throw new Error('Persistent history store is not initialized.');
      const res = meta.historyStore.generateRecoveryBrief(args.run_id || null, { saveNote: false });
      return { content: [{ type: 'text', text: res.brief }] };
    },
  },
  {
    name: 'link_recovery_run',
    perm: 'history_write',
    description: 'Write-permission required: Link the current durable run_id to an existing previous run_id in run_links for audit traceability (never replays tools).',
    inputSchema: {
      type: 'object',
      properties: {
        from_run_id: { type: 'string', description: 'Previous interrupted/completed run_id' },
        note: { type: 'string', description: 'Short context note' },
      },
      required: ['from_run_id'],
    },
    handler: async (args, _config, meta) => {
      if (!meta.historyStore) throw new Error('Persistent history store is not initialized.');
      const link = meta.historyStore.linkRecoveryRun(args.from_run_id, null, args.note || 'AI-assisted recovery');
      return { content: [{ type: 'text', text: JSON.stringify(link, null, 2) }] };
    },
  },
];

function getEnabledTools(config) {
  return TOOL_DEFS.filter((t) => config.permissions[t.perm] === true).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}

async function executeTool(name, args, config, meta = {}) {
  const start = Date.now();
  const historyStore = meta.historyStore || null;
  const mcpSessionId = meta.mcpSessionId || null;
  const def = TOOL_DEFS.find((t) => t.name === name);
  if (!def) {
    if (historyStore) {
      const rec = historyStore.recordToolStart({
        toolName: name,
        args,
        mcpSessionId,
        permissionDecision: 'DENIED',
      });
      historyStore.recordToolFinish({
        toolCallId: rec.toolCallId,
        status: 'FAILED',
        durationMs: Date.now() - start,
        errorText: 'Unknown tool',
        toolName: name,
      });
    }
    eventBus.recordToolCall({
      tool: name,
      args,
      status: 'error',
      durationMs: Date.now() - start,
      summary: 'Unknown tool',
    });
    throw new Error(`Unknown tool: ${name}`);
  }
  if (!config.permissions[def.perm]) {
    const msg = `Permission "${def.perm}" is disabled in Super-Desktop-Remote settings.`;
    if (historyStore) {
      const rec = historyStore.recordToolStart({
        toolName: name,
        args,
        mcpSessionId,
        permissionDecision: 'DENIED',
      });
      historyStore.recordToolFinish({
        toolCallId: rec.toolCallId,
        status: 'CANCELLED',
        durationMs: Date.now() - start,
        errorText: msg,
        toolName: name,
      });
    }
    eventBus.log('warn', 'permission', `Blocked ${name}: ${msg}`);
    eventBus.recordToolCall({
      tool: name,
      args,
      status: 'blocked',
      durationMs: Date.now() - start,
      summary: msg,
    });
    return {
      isError: true,
      content: [{ type: 'text', text: msg }],
    };
  }
  let historyRec = null;
  if (historyStore) {
    try {
      historyRec = historyStore.recordToolStart({
        toolName: name,
        args,
        mcpSessionId,
        permissionDecision: 'ALLOWED',
      });
    } catch {}
  }
  try {
    const result = await def.handler(args || {}, config, {
      ...meta,
      toolCallId: historyRec ? historyRec.toolCallId : null,
    });
    const previewImage = result.previewImage || null;
    const content = result.content || [];
    const textPreview = content
      .filter((c) => c.type === 'text')
      .map((c) => c.text)
      .join(' ')
      .slice(0, 1500);
    const durationMs = Date.now() - start;
    if (historyStore && historyRec) {
      try {
        historyStore.recordToolFinish({
          toolCallId: historyRec.toolCallId,
          status: 'SUCCESS',
          durationMs,
          resultPreview: textPreview || '(ok)',
          toolName: name,
        });
      } catch {}
    }
    eventBus.log('info', 'tool', `${name} completed in ${durationMs}ms`);
    eventBus.recordToolCall({
      tool: name,
      args,
      status: 'ok',
      durationMs,
      summary: textPreview.slice(0, 500) || '(ok)',
      previewImage,
    });
    return { content };
  } catch (err) {
    const durationMs = Date.now() - start;
    if (historyStore && historyRec) {
      try {
        historyStore.recordToolFinish({
          toolCallId: historyRec.toolCallId,
          status: 'FAILED',
          durationMs,
          errorText: err.message,
          toolName: name,
        });
      } catch {}
    }
    eventBus.log('error', 'tool', `${name} failed: ${err.message}`);
    eventBus.recordToolCall({
      tool: name,
      args,
      status: 'error',
      durationMs,
      summary: err.message,
    });
    return {
      isError: true,
      content: [{ type: 'text', text: `Error: ${err.message}` }],
    };
  }
}

module.exports = {
  TOOL_DEFS,
  getEnabledTools,
  executeTool,
  captureScreenInternal,
};
