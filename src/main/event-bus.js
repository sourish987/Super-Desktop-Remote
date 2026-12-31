const { EventEmitter } = require('events');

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

  log(level, source, message, meta = null) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ts: new Date().toISOString(),
      level: level.toUpperCase(),
      source,
      message: String(message),
      meta,
    };
    this.logs.push(entry);
    if (this.logs.length > this.maxLogs) this.logs.shift();
    this.emit('log', entry);
    return entry;
  }

  recordToolCall(record) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      ts: new Date().toISOString(),
      ...record,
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

module.exports = new EventBus();
