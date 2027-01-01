const http = require('http');
const crypto = require('crypto');
const eventBus = require('./event-bus');
const { getEnabledTools, executeTool } = require('./tools');
const { AUTH_MODES } = require('./config-store');
const { version: APP_VERSION } = require('../../package.json');

const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
];
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

const WRITE_TOOLS = new Set([
  'write_file',
  'edit_block',
  'create_directory',
  'delete_path',
  'run_command',
  'start_process',
  'kill_process',
  'set_clipboard',
  'focus_window',
  'link_recovery_run',
]);

class McpHttpServer {
  constructor(configStore, historyStore = null, oauthManager = null) {
    this.configStore = configStore;
    this.historyStore = historyStore;
    this.oauthManager = oauthManager;
    this.server = null;
    this.running = false;
    this.port = null;
    this.host = '127.0.0.1';
    this.sessions = new Map();
    this.maxSessions = 500;
  }

  getStatus() {
    const cfg = this.configStore.get();
    return {
      running: this.running,
      host: cfg.host || '127.0.0.1',
      port: this.running ? this.port : cfg.port,
      localUrl: `http://127.0.0.1:${this.running ? this.port : cfg.port}/mcp`,
    };
  }

  isOriginAllowed(origin, cfg) {
    if (!origin) return true; // Non-browser MCP clients omit Origin
    try {
      const u = new URL(origin);
      if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return true;
      const extra = Array.isArray(cfg?.allowedOrigins) ? cfg.allowedOrigins : [];
      return extra.includes(origin);
    } catch {
      return false;
    }
  }

  setCors(req, res, cfg) {
    const origin = req.headers['origin'];
    if (origin && this.isOriginAllowed(origin, cfg)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, Accept, Mcp-Session-Id, Last-Event-ID, MCP-Protocol-Version'
    );
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, WWW-Authenticate');
  }

  getRequestOrigin(req) {
    if (this.oauthManager) return this.oauthManager.getOriginFromRequest(req, this.port || 8787);
    const remoteIp = String((req.socket && req.socket.remoteAddress) || '');
    const isProxyTrusted = remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1';
    const rawProto = isProxyTrusted
      ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()
      : '';
    const proto = rawProto === 'https' || rawProto === 'http'
      ? rawProto
      : (req.socket && req.socket.encrypted ? 'https' : 'http');
    const rawHost = isProxyTrusted
      ? String(req.headers['x-forwarded-host'] || req.headers['host'] || '').split(',')[0].trim()
      : String(req.headers['host'] || '').split(',')[0].trim();
    const host = rawHost && /^[a-zA-Z0-9._:\-\[\]]+$/.test(rawHost) ? rawHost : `127.0.0.1:${this.port || 8787}`;
    return `${proto}://${host}`;
  }

  isPublicExposureRequest(req, cfg) {
    if (this.tunnelActive === true) return true;
    const remoteIp = String((req.socket && req.socket.remoteAddress) || '');
    const isLoopback = remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1';
    if (!isLoopback) return true;
    if (req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['tailscale-user-login']) return true;
    if (req.headers['x-forwarded-for']) return true;
    return false;
  }

  authenticateRequest(req, cfg) {
    // P0-05: Never allow unauthenticated access when exposed over a public tunnel / proxy
    const requireAuthEffective = cfg.requireAuth !== false || this.isPublicExposureRequest(req, cfg);
    if (!requireAuthEffective) {
      return { ok: true, method: 'none', scope: 'mcp:tools mcp:read mcp:write' };
    }
    const auth = String(req.headers['authorization'] || '');
    if (!auth.startsWith('Bearer ')) {
      return { ok: false, reason: 'missing_bearer' };
    }
    const presented = auth.slice(7).trim();
    if (!presented) {
      return { ok: false, reason: 'empty_bearer' };
    }

    const mode = cfg.authMode || AUTH_MODES.HYBRID;
    const expectedResource = `${this.getRequestOrigin(req)}/mcp`;

    // 1. OAuth 2.1 access token validation
    if (this.oauthManager && (mode === AUTH_MODES.HYBRID || mode === AUTH_MODES.OAUTH_ONLY)) {
      if (presented.startsWith('sdro_at_')) {
        const res = this.oauthManager.validateAccessToken(presented, expectedResource, null);
        if (res.ok) {
          return { ok: true, method: 'oauth2', clientId: res.clientId, scope: res.scope };
        }
        return { ok: false, reason: res.reason };
      }
    }

    // 2. Static Bearer token validation (fail-closed constant-time)
    if (mode === AUTH_MODES.HYBRID || mode === AUTH_MODES.STATIC_BEARER) {
      const token = String(cfg.authToken || '');
      if (!token) return { ok: false, reason: 'no_server_token' };
      const aBuf = Buffer.from(presented, 'utf8');
      const eBuf = Buffer.from(token, 'utf8');
      if (aBuf.length === eBuf.length && crypto.timingSafeEqual(aBuf, eBuf)) {
        return { ok: true, method: 'static_bearer', scope: 'mcp:tools mcp:read mcp:write' };
      }
    }

    return { ok: false, reason: 'invalid_token' };
  }

  isAuthorized(req, cfg) {
    return this.authenticateRequest(req, cfg).ok;
  }

  hasScopeForTool(authCtx, toolName) {
    if (!authCtx || authCtx.method !== 'oauth2') return true;
    const scopes = String(authCtx.scope || '').split(/\s+/).filter(Boolean);
    if (scopes.includes('mcp:tools')) return true;
    if (WRITE_TOOLS.has(toolName)) return scopes.includes('mcp:write');
    return scopes.includes('mcp:read') || scopes.includes('mcp:write');
  }

  trackSession(sessionId, protocolVersion = DEFAULT_PROTOCOL_VERSION) {
    if (this.sessions.size >= this.maxSessions && !this.sessions.has(sessionId)) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey) this.sessions.delete(oldestKey);
    }
    const now = Date.now();
    const existing = this.sessions.get(sessionId);
    if (existing) {
      existing.lastSeen = now;
      if (protocolVersion) existing.protocolVersion = protocolVersion;
      return existing;
    }
    const entry = { createdAt: now, lastSeen: now, protocolVersion };
    this.sessions.set(sessionId, entry);
    return entry;
  }

  readRawBody(req, maxBytes = 20 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      let rejected = false;
      req.on('data', (c) => {
        if (rejected) return;
        total += c.length;
        if (total > maxBytes) {
          rejected = true;
          const err = new Error('Payload too large');
          err.statusCode = 413;
          req.resume(); // drain so HTTP 413 response can be flushed cleanly
          reject(err);
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (!rejected) resolve(Buffer.concat(chunks).toString('utf8'));
      });
      req.on('error', (err) => {
        if (!rejected) reject(err);
      });
    });
  }

  async readJsonBody(req, maxBytes = 20 * 1024 * 1024) {
    const text = await this.readRawBody(req, maxBytes);
    return text ? JSON.parse(text) : {};
  }

  async readFormOrJsonBody(req, maxBytes = 16 * 1024) {
    const text = await this.readRawBody(req, maxBytes);
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (ct.includes('application/x-www-form-urlencoded')) {
      const params = new URLSearchParams(text);
      const obj = {};
      for (const [k, v] of params.entries()) obj[k] = v;
      return obj;
    }
    return text ? JSON.parse(text) : {};
  }

  sendJson(req, res, status, obj, cfg, sessionId = null, extraHeaders = {}) {
    this.setCors(req, res, cfg);
    if (sessionId) res.setHeader('Mcp-Session-Id', sessionId);
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v);
    }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  }

  async handleRpc(msg, cfg, sessionId, authCtx = null) {
    const id = Object.prototype.hasOwnProperty.call(msg, 'id') ? msg.id : null;
    const method = msg.method || '';
    const params = msg.params || {};

    if (method === 'initialize') {
      const requested = params.protocolVersion || DEFAULT_PROTOCOL_VERSION;
      if (!SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32602,
            message: `Unsupported protocolVersion "${requested}". Supported versions: ${SUPPORTED_PROTOCOL_VERSIONS.join(', ')}`,
          },
        };
      }
      this.trackSession(sessionId, requested);
      if (this.historyStore) {
        try {
          const clientInfo = params.clientInfo?.name || 'mcp-client';
          this.historyStore.recordClientConnection({
            mcpSessionId: sessionId || null,
            clientInfo,
            transportProvider: cfg.preferredProvider || 'local',
          });
        } catch {}
      }
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requested,
          capabilities: {
            tools: { listChanged: true },
          },
          serverInfo: {
            name: 'super-desktop-remote',
            version: APP_VERSION,
          },
        },
      };
    }

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return null;
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      const tools = getEnabledTools(cfg);
      eventBus.log('info', 'mcp', `tools/list -> ${tools.length} enabled tools`);
      return {
        jsonrpc: '2.0',
        id,
        result: { tools },
      };
    }

    if (method === 'tools/call') {
      const name = params.name;
      const args = params.arguments || {};
      if (!this.hasScopeForTool(authCtx, name)) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32001,
            message: `Insufficient OAuth scope for tool "${name}".`,
          },
        };
      }
      const result = await executeTool(name, args, cfg, {
        historyStore: this.historyStore,
        mcpSessionId: sessionId || null,
      });
      return {
        jsonrpc: '2.0',
        id,
        result,
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Method not found: ${method}`,
      },
    };
  }

  async handleOAuthRoute(req, res, urlObj, liveCfg) {
    if (!this.oauthManager) return false;
    const pathname = urlObj.pathname;
    const origin = this.getRequestOrigin(req);

    // RFC 9728 Protected Resource Metadata
    if (
      req.method === 'GET' &&
      (pathname === '/.well-known/oauth-protected-resource' ||
        pathname === '/.well-known/oauth-protected-resource/mcp')
    ) {
      this.sendJson(req, res, 200, this.oauthManager.getProtectedResourceMetadata(origin), liveCfg);
      return true;
    }

    // RFC 8414 Authorization Server Metadata
    if (req.method === 'GET' && pathname === '/.well-known/oauth-authorization-server') {
      this.sendJson(req, res, 200, this.oauthManager.getAuthorizationServerMetadata(origin), liveCfg);
      return true;
    }

    // RFC 7591 Dynamic Client Registration (P0-11: dedicated 64 KB body limit)
    if (req.method === 'POST' && pathname === '/oauth/register') {
      try {
        const body = await this.readJsonBody(req, 64 * 1024);
        const out = this.oauthManager.registerClient(body);
        eventBus.log('info', 'oauth', `DCR client registration -> HTTP ${out.status}`);
        this.sendJson(req, res, out.status, out.body, liveCfg);
      } catch (err) {
        const status = err.statusCode === 413 ? 413 : 400;
        this.sendJson(req, res, status, { error: status === 413 ? 'payload_too_large' : 'invalid_client_metadata', error_description: err.message }, liveCfg);
      }
      return true;
    }

    // OAuth 2.1 Authorization Endpoint (GET consent page / POST decision)
    if (pathname === '/oauth/authorize') {
      if (req.method === 'GET') {
        const params = {};
        for (const [k, v] of urlObj.searchParams.entries()) params[k] = v;
        const page = this.oauthManager.renderConsentPage(params, origin);
        res.writeHead(page.status, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Frame-Options': 'DENY',
        });
        res.end(page.html);
        return true;
      }
      if (req.method === 'POST') {
        try {
          const form = await this.readFormOrJsonBody(req, 16 * 1024);
          const out = this.oauthManager.handleAuthorizeDecision(form, origin);
          if (out.status === 302 && out.location) {
            res.writeHead(302, { Location: out.location, 'Cache-Control': 'no-store' });
            res.end();
          } else if (out.html) {
            res.writeHead(out.status || 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(out.html);
          } else {
            this.sendJson(req, res, out.status || 400, { error: out.error, error_description: out.desc }, liveCfg);
          }
        } catch (err) {
          const status = err.statusCode === 413 ? 413 : 400;
          this.sendJson(req, res, status, { error: status === 413 ? 'payload_too_large' : 'invalid_request', error_description: err.message }, liveCfg);
        }
        return true;
      }
    }

    // OAuth 2.1 Token Endpoint (16 KB cap)
    if (req.method === 'POST' && pathname === '/oauth/token') {
      try {
        const body = await this.readFormOrJsonBody(req, 16 * 1024);
        const out = this.oauthManager.handleTokenRequest(body, req.headers['authorization'], origin);
        this.sendJson(req, res, out.status, out.body, liveCfg, null, { 'Cache-Control': 'no-store', Pragma: 'no-cache' });
      } catch (err) {
        const status = err.statusCode === 413 ? 413 : 400;
        this.sendJson(req, res, status, { error: status === 413 ? 'payload_too_large' : 'invalid_request', error_description: err.message }, liveCfg);
      }
      return true;
    }

    // RFC 7009 Revocation Endpoint (8 KB cap; P0-07: require client auth & ownership check)
    if (req.method === 'POST' && pathname === '/oauth/revoke') {
      try {
        const body = await this.readFormOrJsonBody(req, 8 * 1024);
        const authRes = this.oauthManager.authenticateClient(body, req.headers['authorization']);
        if (!authRes.ok) {
          this.sendJson(req, res, 401, { error: authRes.error, error_description: authRes.desc }, liveCfg);
          return true;
        }
        if (body.token) {
          const rev = this.oauthManager.revokeToken(body.token, authRes.client.clientId);
          if (!rev.ok) {
            this.sendJson(req, res, rev.status || 403, { error: rev.error, error_description: rev.desc }, liveCfg);
            return true;
          }
        }
        this.sendJson(req, res, 200, { ok: true }, liveCfg);
      } catch (err) {
        const status = err.statusCode === 413 ? 413 : 400;
        this.sendJson(req, res, status, { error: status === 413 ? 'payload_too_large' : 'invalid_request', error_description: err.message }, liveCfg);
      }
      return true;
    }

    return false;
  }

  start() {
    if (this.running) return Promise.resolve(this.getStatus());
    const cfg = this.configStore.get();
    this.port = Number(cfg.port || 8787);
    this.host = cfg.host || '127.0.0.1';

    return new Promise((resolve, reject) => {
      this.server = http.createServer(async (req, res) => {
        const liveCfg = this.configStore.get();
        // P0-01: Reject invalid/malformed Origin header with HTTP 403 BEFORE routing (DNS rebinding protection)
        const originHeader = req.headers['origin'];
        if (originHeader && !this.isOriginAllowed(originHeader, liveCfg)) {
          eventBus.log('warn', 'security', `Rejected request with disallowed Origin: ${String(originHeader).slice(0, 120)}`);
          res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'Forbidden: invalid or untrusted Origin header.' }));
          return;
        }
        this.setCors(req, res, liveCfg);
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }

        const urlObj = new URL(req.url, `http://${this.host}:${this.port}`);
        const pathname = urlObj.pathname;

        // Public minimal /health — never expose internal activeRunId, tokens, or tool counts unauthenticated
        if (pathname === '/health') {
          this.sendJson(req, res, 200, {
            ok: true,
            name: 'Super-Desktop-Remote',
            version: APP_VERSION,
            transport: 'streamable-http-json',
            oauthSupported: Boolean(this.oauthManager),
          }, liveCfg);
          return;
        }

        // OAuth 2.1 Discovery, DCR, Authorize, Token, Revoke endpoints
        if (await this.handleOAuthRoute(req, res, urlObj, liveCfg)) {
          return;
        }

        if (pathname !== '/mcp') {
          this.sendJson(req, res, 404, { error: 'Not found. Use /mcp endpoint.' }, liveCfg);
          return;
        }

        const authCtx = this.authenticateRequest(req, liveCfg);
        if (!authCtx.ok) {
          eventBus.log('warn', 'auth', `Unauthorized ${req.method} /mcp (${authCtx.reason}) from ${req.socket.remoteAddress}`);
          const origin = this.getRequestOrigin(req);
          const wwwAuth = this.oauthManager
            ? `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`
            : 'Bearer realm="super-desktop-remote"';
          this.sendJson(
            req,
            res,
            401,
            { error: 'Unauthorized. Provide a valid OAuth 2.1 or Bearer token in the Authorization header.' },
            liveCfg,
            null,
            { 'WWW-Authenticate': wwwAuth }
          );
          return;
        }

        const incomingSessionId = req.headers['mcp-session-id']
          ? String(req.headers['mcp-session-id']).trim()
          : null;

        if (req.method === 'DELETE') {
          if (!incomingSessionId || !this.sessions.has(incomingSessionId)) {
            this.sendJson(req, res, 404, { error: 'Session not found or expired.' }, liveCfg);
            return;
          }
          this.sessions.delete(incomingSessionId);
          this.sendJson(req, res, 200, { ok: true }, liveCfg, incomingSessionId);
          return;
        }

        if (req.method === 'GET') {
          this.sendJson(
            req,
            res,
            405,
            {
              error: 'Method Not Allowed. Streamable HTTP JSON POST mode is active on /mcp.',
            },
            liveCfg
          );
          return;
        }

        if (req.method !== 'POST') {
          this.sendJson(req, res, 405, { error: 'Method Not Allowed' }, liveCfg);
          return;
        }

        try {
          const payload = await this.readJsonBody(req);
          const isBatch = Array.isArray(payload);
          const messages = isBatch ? payload : [payload];

          const isInitRequest = messages.some((m) => m && m.method === 'initialize');
          let sessionId = incomingSessionId;
          if (!isInitRequest && incomingSessionId && !this.sessions.has(incomingSessionId)) {
            this.sendJson(
              req,
              res,
              404,
              {
                jsonrpc: '2.0',
                id: null,
                error: { code: -32001, message: 'Unknown or expired Mcp-Session-Id. Please re-initialize.' },
              },
              liveCfg
            );
            return;
          }
          if (!sessionId && isInitRequest) {
            sessionId = crypto.randomUUID();
          }

          const responses = [];
          for (const msg of messages) {
            if (!msg || typeof msg !== 'object') continue;
            const out = await this.handleRpc(msg, liveCfg, sessionId, authCtx);
            if (out !== null) responses.push(out);
          }

          if (responses.length === 0) {
            this.setCors(req, res, liveCfg);
            if (sessionId) res.setHeader('Mcp-Session-Id', sessionId);
            res.writeHead(202);
            res.end();
            return;
          }

          this.sendJson(req, res, 200, isBatch ? responses : responses[0], liveCfg, sessionId);
        } catch (err) {
          eventBus.log('error', 'mcp', `Request error: ${err.message}`);
          this.sendJson(
            req,
            res,
            400,
            {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32700, message: `Parse error: ${err.message}` },
            },
            liveCfg
          );
        }
      });

      this.server.on('error', (err) => {
        this.running = false;
        eventBus.log('error', 'server', `MCP server error: ${err.message}`);
        reject(err);
      });

      this.server.listen(this.port, this.host, () => {
        this.running = true;
        const addr = this.server.address();
        if (addr && typeof addr === 'object') this.port = addr.port;
        eventBus.log('info', 'server', `MCP Streamable HTTP + OAuth 2.1 server listening on http://${this.host}:${this.port}/mcp`);
        eventBus.emit('server_status', this.getStatus());
        resolve(this.getStatus());
      });
    });
  }

  stop({ timeoutMs = 3000 } = {}) {
    if (this._stopPromise) return this._stopPromise;
    if (!this.server || !this.running) {
      this.running = false;
      this.server = null;
      this.sessions.clear();
      return Promise.resolve(this.getStatus());
    }

    const server = this.server;
    const drainTimeoutMs = Math.max(0, Number(timeoutMs) || 0);
    let settled = false;
    let forceTimer = null;
    let hardTimer = null;
    let forcedClose = false;

    this._stopPromise = new Promise((resolve) => {
      const finalize = () => {
        if (settled) return;
        settled = true;
        if (forceTimer) {
          clearTimeout(forceTimer);
          forceTimer = null;
        }
        if (hardTimer) {
          clearTimeout(hardTimer);
          hardTimer = null;
        }
        this.running = false;
        this.server = null;
        this.sessions.clear();
        this._stopPromise = null;
        if (forcedClose) {
          eventBus.log('warn', 'server', `MCP server stopped (forced close after ${drainTimeoutMs}ms drain timeout)`);
        } else {
          eventBus.log('info', 'server', 'MCP server stopped');
        }
        const status = this.getStatus();
        eventBus.emit('server_status', status);
        resolve(status);
      };

      // Close idle keep-alive sockets immediately without dropping active in-flight requests
      if (typeof server.closeIdleConnections === 'function') {
        try { server.closeIdleConnections(); } catch {}
      }

      forceTimer = setTimeout(() => {
        forcedClose = true;
        if (typeof server.closeAllConnections === 'function') {
          try { server.closeAllConnections(); } catch {}
        }
        // Fallback safety so shutdown Promise always settles deterministically
        hardTimer = setTimeout(finalize, 250);
        if (hardTimer && typeof hardTimer.unref === 'function') hardTimer.unref();
      }, drainTimeoutMs);
      if (forceTimer && typeof forceTimer.unref === 'function') forceTimer.unref();

      try {
        server.close(() => finalize());
      } catch (err) {
        eventBus.log('error', 'server', `MCP server close error: ${err.message}`);
        finalize();
      }
    });

    return this._stopPromise;
  }
}

module.exports = McpHttpServer;
