'use strict';

/**
 * Super-Desktop-Remote v1.6.0 — Background Service & Lifecycle Manager
 * Bounded retry watchdog (max 3 attempts), visible recovery status, graceful stop,
 * and zero infinite silent restarts.
 */

const { TUNNEL_MODES, TUNNEL_STATES } = require('./tunnel-state-machine');

class LifecycleManager {
  constructor({ configStore, mcpServer, tunnelManager, eventBus, maxRetries = 3, baseBackoffMs = 3000 }) {
    this.configStore = configStore;
    this.mcpServer = mcpServer;
    this.tunnelManager = tunnelManager;
    this.eventBus = eventBus;
    this.maxRetries = maxRetries;
    this.baseBackoffMs = baseBackoffMs;
    this.retryCount = 0;
    this.timer = null;
    this.inRecovery = false;
    this.lastHealthCheckAt = null;
    this.lastError = null;
  }

  getStatus() {
    return {
      retryCount: this.retryCount,
      maxRetries: this.maxRetries,
      inRecovery: this.inRecovery,
      lastHealthCheckAt: this.lastHealthCheckAt,
      lastError: this.lastError,
      exhausted: this.retryCount >= this.maxRetries,
    };
  }

  resetRetries() {
    this.retryCount = 0;
    this.lastError = null;
  }

  async attemptBoundedReconnect(provider) {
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
      return { ok: false, reason: 'retry_limit_reached', error: this.lastError };
    }

    this.inRecovery = true;
    this.retryCount += 1;
    this.lastHealthCheckAt = new Date().toISOString();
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
      return { ok: false, reason: 'not_ready', status: st, error: this.lastError };
    } catch (err) {
      this.lastError = err.message;
      return { ok: false, reason: 'exception', error: err.message };
    } finally {
      this.inRecovery = false;
    }
  }

  startHealthMonitor(intervalMs = 60000) {
    this.stop();
    this.timer = setInterval(async () => {
      const cfg = this.configStore.get();
      if (!cfg.autoReconnectTunnel) return;
      const prov = cfg.preferredProvider;
      if (prov !== TUNNEL_MODES.TAILSCALE && prov !== TUNNEL_MODES.CLOUDFLARE_NAMED) return;
      const st = this.tunnelManager.getStatus();
      this.lastHealthCheckAt = new Date().toISOString();
      if (st && (st.state === TUNNEL_STATES.FAILED || st.state === TUNNEL_STATES.VALIDATION_TIMEOUT)) {
        if (this.retryCount < this.maxRetries) {
          this.eventBus.log('warn', 'lifecycle', `Detected broken ${prov} tunnel; bounded reconnect attempt ${this.retryCount + 1}/${this.maxRetries}...`);
          await this.attemptBoundedReconnect(prov);
        }
      }
    }, intervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

module.exports = { LifecycleManager };
