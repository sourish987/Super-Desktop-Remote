const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const SENSITIVE_KEY_RE = /(token|authorization|bearer|password|passwd|secret|api[_-]?key|credential|cookie)/i;
const SECRET_VALUE_RE = /(sdr_[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,}|sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{12,})/gi;

function redactString(str, maxLen = 1500) {
  if (str === null || str === undefined) return '';
  let s = String(str).replace(SECRET_VALUE_RE, '[REDACTED]');
  if (s.length > maxLen) {
    s = s.slice(0, maxLen) + ` ... [truncated ${s.length - maxLen} chars]`;
  }
  return s;
}

function sanitizeArgs(toolName, args) {
  if (toolName === 'set_clipboard' || toolName === 'get_clipboard') {
    return { note: '[REDACTED clipboard content omitted by privacy policy]' };
  }
  const clean = (val, depth = 0) => {
    if (depth > 4) return '[depth-limit]';
    if (val === null || val === undefined) return val;
    if (typeof val === 'string') return redactString(val, 600);
    if (typeof val === 'number' || typeof val === 'boolean') return val;
    if (Array.isArray(val)) return val.slice(0, 25).map((item) => clean(item, depth + 1));
    if (typeof val === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(val)) {
        if (SENSITIVE_KEY_RE.test(k)) {
          out[k] = '[REDACTED]';
        } else {
          out[k] = clean(v, depth + 1);
        }
      }
      return out;
    }
    return String(val);
  };
  return clean(args || {});
}

function csvEscape(v) {
  let s = String(v === null || v === undefined ? '' : v);
  // Neutralize Excel formula injection
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatRunDate(d = new Date()) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
}

class HistoryStore {
  constructor(userDataPath) {
    this.baseDir = path.join(userDataPath, 'data', 'history');
    this.backupsDir = path.join(this.baseDir, 'backups');
    this.exportsDir = path.join(this.baseDir, 'exports');
    this.dbPath = path.join(this.baseDir, 'super-desktop-history.db');
    fs.mkdirSync(this.backupsDir, { recursive: true });
    fs.mkdirSync(this.exportsDir, { recursive: true });

    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    this.currentRunId = null;
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        status TEXT NOT NULL,
        client_name TEXT,
        transport_provider TEXT,
        summary TEXT
      );

      CREATE TABLE IF NOT EXISTS tool_calls (
        tool_call_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        mcp_session_id TEXT,
        tool_name TEXT NOT NULL,
        args_sanitized TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        duration_ms INTEGER,
        permission_decision TEXT NOT NULL,
        result_preview TEXT,
        error_text TEXT,
        status TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS tool_events (
        event_id INTEGER PRIMARY KEY AUTOINCREMENT,
        tool_call_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        message TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (tool_call_id) REFERENCES tool_calls(tool_call_id) ON DELETE CASCADE,
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS run_links (
        link_id INTEGER PRIMARY KEY AUTOINCREMENT,
        from_run_id TEXT NOT NULL,
        to_run_id TEXT NOT NULL,
        relation TEXT NOT NULL,
        note TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS client_connections (
        connection_id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT,
        mcp_session_id TEXT,
        client_info TEXT,
        transport_provider TEXT,
        connected_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS recovery_notes (
        note_id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        brief_markdown TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_tc_run ON tool_calls(run_id);
      CREATE INDEX IF NOT EXISTS idx_tc_status ON tool_calls(status);
      CREATE INDEX IF NOT EXISTS idx_tc_tool ON tool_calls(tool_name);
      CREATE INDEX IF NOT EXISTS idx_tc_started ON tool_calls(started_at);
      CREATE INDEX IF NOT EXISTS idx_ev_run ON tool_events(run_id);
      CREATE INDEX IF NOT EXISTS idx_ev_tc ON tool_events(tool_call_id);
    `);
  }

  markOrphanedAsInterrupted() {
    const now = new Date().toISOString();
    const orphaned = this.db
      .prepare(`SELECT tool_call_id, run_id, tool_name FROM tool_calls WHERE status IN ('PENDING', 'RUNNING')`)
      .all();

    if (orphaned.length > 0) {
      const updCall = this.db.prepare(
        `UPDATE tool_calls SET status = 'INTERRUPTED', ended_at = ?, error_text = COALESCE(error_text, ?) WHERE tool_call_id = ?`
      );
      const insEv = this.db.prepare(
        `INSERT INTO tool_events (tool_call_id, run_id, event_type, message, created_at) VALUES (?, ?, 'INTERRUPTED', ?, ?)`
      );
      for (const row of orphaned) {
        const msg = 'App exited or crashed before execution outcome was recorded.';
        updCall.run(now, msg, row.tool_call_id);
        insEv.run(row.tool_call_id, row.run_id, msg, now);
      }
    }

    const runRes = this.db
      .prepare(`UPDATE runs SET status = 'INTERRUPTED', ended_at = COALESCE(ended_at, ?) WHERE status = 'RUNNING'`)
      .run(now);

    return {
      interruptedCalls: orphaned.length,
      interruptedRuns: Number(runRes.changes || 0),
    };
  }

  generateRunId() {
    const dateKey = formatRunDate();
    const prefix = `SDR-${dateKey}-`;
    const row = this.db
      .prepare(`SELECT run_id FROM runs WHERE run_id LIKE ? ORDER BY run_id DESC LIMIT 1`)
      .get(`${prefix}%`);
    let seq = 1;
    if (row && row.run_id) {
      const num = parseInt(String(row.run_id).slice(prefix.length), 10);
      if (!Number.isNaN(num)) seq = num + 1;
    }
    return `${prefix}${String(seq).padStart(3, '0')}`;
  }

  startNewRun(meta = {}) {
    const runId = this.generateRunId();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO runs (run_id, started_at, status, client_name, transport_provider, summary)
         VALUES (?, ?, 'RUNNING', ?, ?, ?)`
      )
      .run(
        runId,
        now,
        meta.clientName || 'unknown',
        meta.transportProvider || 'local',
        meta.summary || 'Session started'
      );
    this.currentRunId = runId;
    return runId;
  }

  getActiveRunId() {
    if (!this.currentRunId) return this.startNewRun();
    return this.currentRunId;
  }

  finishCurrentRun(status = 'COMPLETED', summary = null) {
    if (!this.currentRunId) return;
    const now = new Date().toISOString();
    const unfinished = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM tool_calls WHERE run_id = ? AND status IN ('PENDING','RUNNING','INTERRUPTED')`)
      .get(this.currentRunId);
    const finalStatus = unfinished && unfinished.cnt > 0 && status === 'COMPLETED' ? 'INTERRUPTED' : status;
    this.db
      .prepare(`UPDATE runs SET status = ?, ended_at = ?, summary = COALESCE(?, summary) WHERE run_id = ?`)
      .run(finalStatus, now, summary, this.currentRunId);
  }

  recordClientConnection({ mcpSessionId = null, clientInfo = 'mcp-client', transportProvider = 'local' }) {
    const now = new Date().toISOString();
    const runId = this.getActiveRunId();
    if (mcpSessionId) {
      const existing = this.db
        .prepare(`SELECT connection_id FROM client_connections WHERE run_id = ? AND mcp_session_id = ?`)
        .get(runId, mcpSessionId);
      if (existing) {
        this.db
          .prepare(`UPDATE client_connections SET last_seen_at = ?, client_info = ?, transport_provider = ? WHERE connection_id = ?`)
          .run(now, String(clientInfo), String(transportProvider), existing.connection_id);
        return;
      }
    }
    this.db
      .prepare(
        `INSERT INTO client_connections (run_id, mcp_session_id, client_info, transport_provider, connected_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(runId, mcpSessionId || null, String(clientInfo), String(transportProvider), now, now);
  }

  recordToolStart({ toolName, args, mcpSessionId = null, permissionDecision = 'ALLOWED' }) {
    const runId = this.getActiveRunId();
    const toolCallId = `TC-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const now = new Date().toISOString();
    const sanitized = JSON.stringify(sanitizeArgs(toolName, args));
    const initialStatus = permissionDecision === 'DENIED' ? 'CANCELLED' : 'RUNNING';

    this.db
      .prepare(
        `INSERT INTO tool_calls
         (tool_call_id, run_id, mcp_session_id, tool_name, args_sanitized, started_at, permission_decision, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(toolCallId, runId, mcpSessionId || null, toolName, sanitized, now, permissionDecision, initialStatus);

    this.db
      .prepare(`INSERT INTO tool_events (tool_call_id, run_id, event_type, message, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(
        toolCallId,
        runId,
        permissionDecision === 'DENIED' ? 'DENIED' : 'STARTED',
        permissionDecision === 'DENIED' ? `Permission denied for ${toolName}` : `Started ${toolName}`,
        now
      );

    return { toolCallId, runId };
  }

  recordToolFinish({ toolCallId, status, durationMs = 0, resultPreview = '', errorText = null, toolName = '' }) {
    if (!toolCallId) return;
    const now = new Date().toISOString();
    const safeResult =
      toolName === 'get_clipboard' || toolName === 'set_clipboard'
        ? '[REDACTED clipboard content]'
        : redactString(resultPreview, 1500);
    const safeError = errorText ? redactString(errorText, 1000) : null;

    this.db
      .prepare(
        `UPDATE tool_calls
         SET ended_at = ?, duration_ms = ?, result_preview = ?, error_text = ?, status = ?
         WHERE tool_call_id = ?`
      )
      .run(now, Math.max(0, Math.round(durationMs)), safeResult, safeError, status, toolCallId);

    const row = this.db.prepare(`SELECT run_id FROM tool_calls WHERE tool_call_id = ?`).get(toolCallId);
    if (row) {
      this.db
        .prepare(`INSERT INTO tool_events (tool_call_id, run_id, event_type, message, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run(
          toolCallId,
          row.run_id,
          status === 'SUCCESS' ? 'COMPLETED' : status,
          safeError || `${status} in ${Math.round(durationMs)}ms`,
          now
        );
    }
  }

  listRecentRuns(limit = 25) {
    const lim = Math.max(1, Math.min(200, Number(limit || 25)));
    return this.db
      .prepare(
        `SELECT r.*,
          (SELECT COUNT(*) FROM tool_calls tc WHERE tc.run_id = r.run_id) AS total_calls,
          (SELECT COUNT(*) FROM tool_calls tc WHERE tc.run_id = r.run_id AND tc.status = 'SUCCESS') AS success_calls,
          (SELECT COUNT(*) FROM tool_calls tc WHERE tc.run_id = r.run_id AND tc.status = 'FAILED') AS failed_calls,
          (SELECT COUNT(*) FROM tool_calls tc WHERE tc.run_id = r.run_id AND tc.status = 'INTERRUPTED') AS interrupted_calls
         FROM runs r
         ORDER BY r.started_at DESC
         LIMIT ?`
      )
      .all(lim);
  }

  getRunSummary(runId) {
    const target = runId || this.currentRunId;
    if (!target) return null;
    const run = this.db.prepare(`SELECT * FROM runs WHERE run_id = ?`).get(target);
    if (!run) return null;
    const counts = this.db
      .prepare(
        `SELECT status, COUNT(*) AS cnt FROM tool_calls WHERE run_id = ? GROUP BY status`
      )
      .all(target);
    const byStatus = {};
    let total = 0;
    for (const c of counts) {
      byStatus[c.status] = c.cnt;
      total += c.cnt;
    }
    const lastCall = this.db
      .prepare(`SELECT tool_call_id, tool_name, status, started_at, ended_at FROM tool_calls WHERE run_id = ? ORDER BY started_at DESC LIMIT 1`)
      .get(target);
    const links = this.db
      .prepare(`SELECT * FROM run_links WHERE from_run_id = ? OR to_run_id = ? ORDER BY created_at DESC`)
      .all(target, target);
    return { run, totalCalls: total, byStatus, lastCall: lastCall || null, links };
  }

  getToolCallHistory(filters = {}) {
    const clauses = [];
    const params = [];
    if (filters.runId) {
      clauses.push('run_id = ?');
      params.push(filters.runId);
    }
    if (filters.status && filters.status !== 'ALL') {
      clauses.push('status = ?');
      params.push(filters.status);
    }
    if (filters.toolName) {
      clauses.push('tool_name LIKE ?');
      params.push(`%${filters.toolName}%`);
    }
    if (filters.dateFrom) {
      clauses.push('started_at >= ?');
      params.push(`${filters.dateFrom}T00:00:00.000Z`);
    }
    if (filters.dateTo) {
      clauses.push('started_at <= ?');
      params.push(`${filters.dateTo}T23:59:59.999Z`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(1000, Number(filters.limit || 200)));
    const order = filters.order === 'ASC' ? 'ASC' : 'DESC';
    params.push(limit);

    return this.db
      .prepare(`SELECT * FROM tool_calls ${where} ORDER BY started_at ${order} LIMIT ?`)
      .all(...params);
  }

  getToolCallDetail(toolCallId) {
    const call = this.db.prepare(`SELECT * FROM tool_calls WHERE tool_call_id = ?`).get(toolCallId);
    if (!call) return null;
    const events = this.db
      .prepare(`SELECT * FROM tool_events WHERE tool_call_id = ? ORDER BY created_at ASC, event_id ASC`)
      .all(toolCallId);
    return { call, events };
  }

  getInterruptedOperations(runId = null) {
    if (runId) {
      return this.db
        .prepare(
          `SELECT * FROM tool_calls WHERE run_id = ? AND status IN ('INTERRUPTED', 'RUNNING', 'PENDING', 'UNKNOWN') ORDER BY started_at ASC`
        )
        .all(runId);
    }
    return this.db
      .prepare(
        `SELECT * FROM tool_calls WHERE status IN ('INTERRUPTED', 'RUNNING', 'PENDING', 'UNKNOWN') ORDER BY started_at DESC LIMIT 100`
      )
      .all();
  }

  linkRecoveryRun(fromRunId, toRunId = null, note = '') {
    const targetTo = toRunId || this.getActiveRunId();
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO run_links (from_run_id, to_run_id, relation, note, created_at)
         VALUES (?, ?, 'RECOVERED_FROM', ?, ?)`
      )
      .run(String(fromRunId), String(targetTo), redactString(note, 500), now);
    return { linkId: Number(res.lastInsertRowid), fromRunId, toRunId: targetTo, relation: 'RECOVERED_FROM', createdAt: now };
  }

  generateRecoveryBrief(runId = null) {
    let targetId = runId;
    if (!targetId) {
      const latestInterrupted = this.db
        .prepare(`SELECT run_id FROM runs WHERE status = 'INTERRUPTED' ORDER BY started_at DESC LIMIT 1`)
        .get();
      targetId = latestInterrupted ? latestInterrupted.run_id : this.currentRunId;
    }
    const summary = this.getRunSummary(targetId);
    if (!summary) {
      return { runId: null, brief: 'No matching run found in persistent history.' };
    }
    const calls = this.getToolCallHistory({ runId: targetId, order: 'ASC', limit: 300 });
    const completed = calls.filter((c) => c.status === 'SUCCESS');
    const incomplete = calls.filter((c) => ['INTERRUPTED', 'RUNNING', 'PENDING', 'UNKNOWN'].includes(c.status));
    const failed = calls.filter((c) => c.status === 'FAILED');
    const lastConfirmed = completed.length ? completed[completed.length - 1] : null;
    const lastAny = calls.length ? calls[calls.length - 1] : null;

    const lines = [
      'RECOVERY REPORT',
      '',
      `Previous Run: ${summary.run.run_id}`,
      `Status: ${summary.run.status}`,
      `Started: ${summary.run.started_at}`,
      summary.run.ended_at ? `Ended: ${summary.run.ended_at}` : 'Ended: (not cleanly recorded)',
      '',
      'Completed Operations:',
    ];
    if (completed.length) {
      completed.slice(-20).forEach((c, i) => {
        lines.push(`${i + 1}. ${c.tool_name} — SUCCESS (${c.started_at})`);
      });
    } else {
      lines.push('(none)');
    }

    lines.push('', 'Incomplete / Interrupted Operations:');
    if (incomplete.length) {
      incomplete.forEach((c, i) => {
        lines.push(`${i + 1}. ${c.tool_name} — ${c.status} (${c.started_at}) [${c.tool_call_id}]`);
      });
    } else {
      lines.push('(none)');
    }

    if (failed.length) {
      lines.push('', 'Failed Operations:');
      failed.slice(-10).forEach((c, i) => {
        lines.push(`${i + 1}. ${c.tool_name} — FAILED: ${redactString(c.error_text || '', 200)}`);
      });
    }

    lines.push(
      '',
      'Last Confirmed Operation:',
      lastConfirmed ? `${lastConfirmed.started_at} — ${lastConfirmed.tool_name} (SUCCESS)` : 'None confirmed.',
      '',
      'Last Recorded Event:',
      lastAny ? `${lastAny.started_at} — ${lastAny.tool_name} (${lastAny.status})` : 'No events recorded.',
      '',
      'Unknown:',
      incomplete.length
        ? 'Whether the incomplete operation(s) finished executing on Windows after app shutdown or disconnect.'
        : 'No unresolved operations detected.',
      '',
      'Recommended Next Action:',
      incomplete.length
        ? 'Inspect current PC/file/process state before attempting any further execution. Do NOT blindly replay interrupted operations.'
        : 'Safe to continue from the last confirmed step.'
    );

    const brief = lines.join('\n');
    this.db
      .prepare(`INSERT INTO recovery_notes (run_id, brief_markdown, created_at) VALUES (?, ?, ?)`)
      .run(targetId, brief, new Date().toISOString());

    return { runId: targetId, status: summary.run.status, interruptedCount: incomplete.length, brief };
  }

  exportCsv(filters = {}) {
    const rows = this.getToolCallHistory({ ...filters, order: 'ASC', limit: 1000 });
    const header = 'timestamp,run_id,tool_call_id,tool_name,status,duration_ms,permission,result,error';
    const body = rows.map((r) =>
      [
        csvEscape(r.started_at),
        csvEscape(r.run_id),
        csvEscape(r.tool_call_id),
        csvEscape(r.tool_name),
        csvEscape(r.status),
        csvEscape(r.duration_ms ?? ''),
        csvEscape(r.permission_decision),
        csvEscape(redactString(r.result_preview || '', 400).replace(/\r?\n/g, ' ')),
        csvEscape(redactString(r.error_text || '', 300).replace(/\r?\n/g, ' ')),
      ].join(',')
    );
    const csv = [header, ...body].join('\n');
    const name = `sdr-history-${filters.runId || 'all'}-${Date.now()}.csv`;
    const filePath = path.join(this.exportsDir, name);
    fs.writeFileSync(filePath, csv, 'utf8');
    return { filePath, fileName: name, rowCount: rows.length };
  }

  exportMarkdown(runId = null, filters = {}) {
    const targetId = runId || this.currentRunId;
    const summary = targetId ? this.getRunSummary(targetId) : null;
    const rows = this.getToolCallHistory({ ...filters, runId: targetId || filters.runId, order: 'ASC', limit: 1000 });
    const incomplete = rows.filter((c) => ['INTERRUPTED', 'RUNNING', 'PENDING', 'UNKNOWN'].includes(c.status));
    const completed = rows.filter((c) => c.status === 'SUCCESS');
    const lastOk = completed.length ? completed[completed.length - 1] : null;

    const md = [
      '# Super-Desktop-Remote Execution Report',
      '',
      `Run ID: ${targetId || 'ALL'}`,
      `Date: ${new Date().toISOString().slice(0, 10)}`,
      `Status: ${summary ? summary.run.status : 'FILTERED'}`,
      '',
      '## Execution Timeline',
      '',
    ];
    for (const r of rows) {
      md.push(`### ${r.started_at}`);
      md.push(`- Tool: \`${r.tool_name}\``);
      md.push(`- Status: **${r.status}**`);
      md.push(`- Duration: ${r.duration_ms ?? 0} ms`);
      md.push(`- Permission: ${r.permission_decision}`);
      if (r.error_text) md.push(`- Error: ${redactString(r.error_text, 400)}`);
      md.push('');
    }
    md.push('## Recovery Information', '');
    md.push(`Last confirmed operation: ${lastOk ? lastOk.tool_name : 'none'}`);
    md.push('');
    md.push('Pending verification:');
    if (incomplete.length) {
      for (const c of incomplete) md.push(`- ${c.tool_name} (${c.status})`);
    } else {
      md.push('- None');
    }
    md.push('', '## Recovery Instructions', '');
    md.push('Inspect the current system/process/file state before continuing.');
    md.push('Do not blindly replay interrupted operations.');
    md.push('');

    const content = md.join('\n');
    const name = `sdr-report-${targetId || 'all'}-${Date.now()}.md`;
    const filePath = path.join(this.exportsDir, name);
    fs.writeFileSync(filePath, content, 'utf8');
    return { filePath, fileName: name, rowCount: rows.length };
  }

  exportRecoveryBriefFile(runId = null) {
    const res = this.generateRecoveryBrief(runId);
    const name = `sdr-recovery-${res.runId || 'latest'}-${Date.now()}.md`;
    const filePath = path.join(this.exportsDir, name);
    fs.writeFileSync(filePath, res.brief, 'utf8');
    return { filePath, fileName: name, runId: res.runId, brief: res.brief };
  }

  checkIntegrity() {
    const row = this.db.prepare('PRAGMA integrity_check;').get();
    const ok = row && Object.values(row)[0] === 'ok';
    return { ok: !!ok, result: row ? Object.values(row)[0] : 'unknown', dbPath: this.dbPath };
  }

  createBackup() {
    const name = `super-desktop-history-${formatRunDate()}-${Date.now()}.db`;
    const dest = path.join(this.backupsDir, name);
    const safeSqlPath = dest.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${safeSqlPath}';`);
    const stat = fs.statSync(dest);
    return { ok: true, fileName: name, filePath: dest, bytes: stat.size };
  }

  deleteRun(runId) {
    this.db.prepare(`DELETE FROM run_links WHERE from_run_id = ? OR to_run_id = ?`).run(runId, runId);
    const res = this.db.prepare(`DELETE FROM runs WHERE run_id = ?`).run(runId);
    if (this.currentRunId === runId) this.currentRunId = null;
    return { deleted: Number(res.changes || 0) };
  }

  clearAll() {
    this.db.exec(`
      DELETE FROM tool_events;
      DELETE FROM tool_calls;
      DELETE FROM recovery_notes;
      DELETE FROM run_links;
      DELETE FROM client_connections;
      DELETE FROM runs;
    `);
    this.currentRunId = null;
    this.startNewRun({ summary: 'Fresh run after history clear' });
    return { ok: true, activeRunId: this.currentRunId };
  }

  getOverview() {
    const totalRuns = this.db.prepare(`SELECT COUNT(*) AS cnt FROM runs`).get().cnt;
    const totalCalls = this.db.prepare(`SELECT COUNT(*) AS cnt FROM tool_calls`).get().cnt;
    const interruptedOps = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM tool_calls WHERE status IN ('INTERRUPTED','RUNNING','PENDING','UNKNOWN')`)
      .get().cnt;
    const integrity = this.checkIntegrity();
    return {
      activeRunId: this.currentRunId,
      totalRuns,
      totalCalls,
      interruptedOps,
      integrity,
      exportsDir: this.exportsDir,
      backupsDir: this.backupsDir,
    };
  }

  close() {
    try {
      this.db.close();
    } catch {}
  }
}

module.exports = { HistoryStore, sanitizeArgs, redactString };
