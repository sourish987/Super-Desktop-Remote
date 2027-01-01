const { EventEmitter } = require('events');

function redactSecrets(input) {
  if (input == null) return '';
  return String(input)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\b(sdro_at_|sdro_rt_|sdro_code_|sdr_csec_|sdr_owner_|sdr_)[A-Za-z0-9_-]{8,}\b/g, '$1[REDACTED]')
    .replace(/("?(?:authToken|access_token|refresh_token|client_secret|owner_code|oauthOwnerCode|authorization)"?\s*[:=]\s*"?)[^"\s,&}]{6,}/gi, '$1[REDACTED]');
}

class EventBus extends EventEmitter {
  constructor() {
    super();
    this.logs = [];
    this.toolCalls = [];
    this.maxLogs = 800;
    this.maxToolCalls = 300;
    this.stats = {
      totalCalls: 0,
      okCalls: 0,
      errorCalls: 0,
      blockedCalls: 0,
      totalLatencyMs: 0,
    };
  }

  redact(text) {
    return redactSecrets(text);
  }

  log(level, source, message, meta = null) {
    let safeMeta = meta;
    if (meta && typeof meta === 'object') {
      try {
        safeMeta = JSON.parse(redactSecrets(JSON.stringify(meta)));
      } catch {
        safeMeta = null;
      }
    } else if (typeof meta === 'string') {
      safeMeta = redactSecrets(meta);
    }
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ts: new Date().toISOString(),
      level: level.toUpperCase(),
      source,
      message: redactSecrets(message),
      meta: safeMeta,
    };
    this.logs.push(entry);
    if (this.logs.length > this.maxLogs) this.logs.shift();
    this.emit('log', entry);
    return entry;
  }

  recordToolCall(record) {
    const safeRecord = { ...record };
    if (typeof safeRecord.summary === 'string') safeRecord.summary = redactSecrets(safeRecord.summary);
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      ts: new Date().toISOString(),
      ...safeRecord,
    };
    this.toolCalls.unshift(entry);
    if (this.toolCalls.length > this.maxToolCalls) this.toolCalls.pop();

    this.stats.totalCalls += 1;
    if (entry.status === 'ok') this.stats.okCalls += 1;
    else if (entry.status === 'blocked') this.stats.blockedCalls += 1;
    else this.stats.errorCalls += 1;
    this.stats.totalLatencyMs += entry.durationMs || 0;

    this.emit('tool_call', entry);
    this.emit('stats', this.getStats());
    return entry;
  }

  getStats() {
    const avgLatencyMs =
      this.stats.totalCalls > 0
        ? Math.round(this.stats.totalLatencyMs / this.stats.totalCalls)
        : 0;
    return {
      ...this.stats,
      avgLatencyMs,
    };
  }

  clearLogs() {
    this.logs = [];
    this.emit('logs_cleared');
  }

  clearToolCalls() {
    this.toolCalls = [];
    this.stats = {
      totalCalls: 0,
      okCalls: 0,
      errorCalls: 0,
      blockedCalls: 0,
      totalLatencyMs: 0,
    };
    this.emit('tool_calls_cleared');
    this.emit('stats', this.getStats());
  }
}

const bus = new EventBus();
bus.redactSecrets = redactSecrets;
module.exports = bus;
