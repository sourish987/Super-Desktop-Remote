'use strict';

/**
 * Super-Desktop-Remote v1.6.0 — Background Service & Lifecycle Manager
 * Bounded retry watchdog (max 3 attempts), visible recovery status, graceful stop,
 * and zero infinite silent restarts.
 */

const { TUNNEL_MODES, TUNNEL_STATES } = require('./tunnel-state-machine');

class LifecycleManager {
  constructor({
    configStore,
    mcpServer,
    tunnelManager,
    eventBus,
    maxRetries = 3,
    baseBackoffMs = 3000,
    maxBackoffMs = 60000,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    nowFn = Date.now,
  }) {
    this.configStore = configStore;
    this.mcpServer = mcpServer;
    this.tunnelManager = tunnelManager;
    this.eventBus = eventBus;
    this.maxRetries = maxRetries;
    this.baseBackoffMs = Math.max(0, Number(baseBackoffMs) || 0);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, Number(maxBackoffMs) || 60000);
    this.setTimeoutFn = setTimeoutFn;
    this.clearTimeoutFn = clearTimeoutFn;
    this.nowFn = nowFn;
    this.retryCount = 0;
    this.timer = null;
    this.backoffTimer = null;
    this._backoffResolve = null;
    this.stopped = false;
    this.inRecovery = false;
    this.lastHealthCheckAt = null;
    this.lastError = null;
    this.nextRetryAt = null;
    this.lastBackoffMs = 0;
  }

  computeBackoffMs(attemptNumber) {
    const exp = Math.max(0, Number(attemptNumber || 1) - 1);
    return Math.min(this.maxBackoffMs, this.baseBackoffMs * Math.pow(2, exp));
  }

  getStatus() {
    return {
      retryCount: this.retryCount,
      maxRetries: this.maxRetries,
      baseBackoffMs: this.baseBackoffMs,
      maxBackoffMs: this.maxBackoffMs,
      lastBackoffMs: this.lastBackoffMs,
      nextRetryAt: this.nextRetryAt,
      inRecovery: this.inRecovery,
      lastHealthCheckAt: this.lastHealthCheckAt,
      lastError: this.lastError,
      exhausted: this.retryCount >= this.maxRetries,
    };
  }

  resetRetries() {
    this.retryCount = 0;
    this.lastError = null;
    this.nextRetryAt = null;
    this.lastBackoffMs = 0;
    this._cancelPendingBackoff();
  }

  _cancelPendingBackoff() {
    if (this.backoffTimer !== null) {
      this.clearTimeoutFn(this.backoffTimer);
      this.backoffTimer = null;
    }
    if (typeof this._backoffResolve === 'function') {
      const resolve = this._backoffResolve;
      this._backoffResolve = null;
      resolve(true);
    }
    this.nextRetryAt = null;
  }

  async attemptBoundedReconnect(provider, { skipBackoffWait = false } = {}) {
    if (this.stopped) return { ok: false, reason: 'stopped' };
    if (this.inRecovery) return { ok: false, reason: 'already_recovering' };
    if (!provider || (provider !== TUNNEL_MODES.TAILSCALE && provider !== TUNNEL_MODES.CLOUDFLARE_NAMED)) {
      return { ok: false, reason: 'unsupported_provider' };
    }
    const cfg = this.configStore.get();
    if (cfg.requireAuth === false) {
      return { ok: false, reason: 'auth_disabled_blocked' };
    }
    if (this.retryCount >= this.maxRetries) {
      this.lastError = `Automatic reconnect stopped after ${this.maxRetries} attempts. Manual recovery required.`;
      this.nextRetryAt = null;
      return { ok: false, reason: 'retry_limit_reached', error: this.lastError };
    }

    this.inRecovery = true;
    const attemptNumber = this.retryCount + 1;
    const delayMs = skipBackoffWait ? 0 : this.computeBackoffMs(attemptNumber);
    this.lastBackoffMs = delayMs;
    this.lastHealthCheckAt = new Date(this.nowFn()).toISOString();

    if (delayMs > 0 && attemptNumber > 1) {
      this.nextRetryAt = new Date(this.nowFn() + delayMs).toISOString();
      if (this.eventBus) {
        this.eventBus.log('info', 'lifecycle', `Waiting ${delayMs}ms before reconnect attempt ${attemptNumber}/${this.maxRetries}...`);
      }
      const cancelled = await new Promise((resolve) => {
        this._backoffResolve = resolve;
        this.backoffTimer = this.setTimeoutFn(() => {
          this.backoffTimer = null;
          this._backoffResolve = null;
          this.nextRetryAt = null;
          resolve(false);
        }, delayMs);
        if (this.backoffTimer && typeof this.backoffTimer.unref === 'function') {
          this.backoffTimer.unref();
        }
      });
      if (cancelled || this.stopped) {
        this.inRecovery = false;
        return { ok: false, reason: 'stopped' };
      }
    } else {
      this.lastBackoffMs = attemptNumber === 1 ? this.baseBackoffMs : delayMs;
    }

    this.retryCount = attemptNumber;
    this.nextRetryAt = null;
    try {
      if (!this.mcpServer.running) {
        await this.mcpServer.start();
      }
      const valOpts = {
        timeoutMs: cfg.validationTimeoutMs || 15000,
        maxRetries: cfg.validationMaxRetries !== undefined ? cfg.validationMaxRetries : 2,
      };
      let st;
      if (provider === TUNNEL_MODES.TAILSCALE) {
        st = await this.tunnelManager.startTailscaleFunnel(this.mcpServer.port, cfg.authToken, true, valOpts);
      } else {
        st = await this.tunnelManager.startCloudflareNamed(cfg.cloudflareNamed || {}, this.mcpServer.port, cfg.authToken, true, valOpts);
      }
      if (st && st.state === TUNNEL_STATES.READY) {
        this.resetRetries();
        return { ok: true, status: st };
      }
      this.lastError = (st && st.lastError) || `Reconnect ended in state ${st ? st.state : 'UNKNOWN'}`;
      if (this.retryCount >= this.maxRetries) {
        this.lastError = `Automatic reconnect exhausted after ${this.maxRetries} attempts. Last error: ${this.lastError}`;
        if (this.eventBus) this.eventBus.log('warn', 'lifecycle', this.lastError);
      } else {
        const nextDelay = this.computeBackoffMs(this.retryCount + 1);
        this.nextRetryAt = new Date(this.nowFn() + nextDelay).toISOString();
      }
      return { ok: false, reason: 'not_ready', status: st, error: this.lastError };
    } catch (err) {
      this.lastError = err.message;
      if (this.retryCount >= this.maxRetries && this.eventBus) {
        this.eventBus.log('warn', 'lifecycle', `Automatic reconnect exhausted after ${this.maxRetries} attempts. Last error: ${this.lastError}`);
      }
      return { ok: false, reason: 'exception', error: err.message };
    } finally {
      this.inRecovery = false;
    }
  }

  startHealthMonitor(intervalMs = 60000) {
    this.stop();
    this.stopped = false;
    this.timer = setInterval(async () => {
      if (this.stopped) return;
      const cfg = this.configStore.get();
      if (!cfg.autoReconnectTunnel) return;
      const prov = cfg.preferredProvider;
      if (prov !== TUNNEL_MODES.TAILSCALE && prov !== TUNNEL_MODES.CLOUDFLARE_NAMED) return;
      const st = this.tunnelManager.getStatus();
      this.lastHealthCheckAt = new Date(this.nowFn()).toISOString();
      if (st && (st.state === TUNNEL_STATES.FAILED || st.state === TUNNEL_STATES.VALIDATION_TIMEOUT)) {
        if (this.retryCount < this.maxRetries && !this.inRecovery) {
          this.eventBus.log('warn', 'lifecycle', `Detected broken ${prov} tunnel; bounded reconnect attempt ${this.retryCount + 1}/${this.maxRetries}...`);
          await this.attemptBoundedReconnect(prov);
        }
      }
    }, intervalMs);
    if (this.timer && typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop() {
    this.stopped = true;
    this._cancelPendingBackoff();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

module.exports = { LifecycleManager };
