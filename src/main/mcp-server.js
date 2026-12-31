const http = require('http');
const crypto = require('crypto');
const eventBus = require('./event-bus');
const { getEnabledTools, executeTool } = require('./tools');

const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
];
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

class McpHttpServer {
  constructor(configStore, historyStore = null) {
    this.configStore = configStore;
    this.historyStore = historyStore;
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
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
  }

  isAuthorized(req, cfg) {
    if (!cfg.requireAuth) return true;
    const auth = String(req.headers['authorization'] || '');
    const token = String(cfg.authToken || '');
    if (!token) return false;
    const expected = `Bearer ${token}`;
    const aBuf = Buffer.from(auth, 'utf8');
    const eBuf = Buffer.from(expected, 'utf8');
    if (aBuf.length !== eBuf.length) return false;
    return crypto.timingSafeEqual(aBuf, eBuf);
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

  readJsonBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (c) => {
        total += c.length;
        if (total > 20 * 1024 * 1024) {
          reject(new Error('Payload too large'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve(text ? JSON.parse(text) : {});
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  sendJson(req, res, status, obj, cfg, sessionId = null) {
    this.setCors(req, res, cfg);
    if (sessionId) res.setHeader('Mcp-Session-Id', sessionId);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  }

  async handleRpc(msg, cfg, sessionId) {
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
            version: '1.3.0',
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

  start() {
    if (this.running) return Promise.resolve(this.getStatus());
    const cfg = this.configStore.get();
    this.port = Number(cfg.port || 8787);
    this.host = cfg.host || '127.0.0.1';

    return new Promise((resolve, reject) => {
      this.server = http.createServer(async (req, res) => {
        const liveCfg = this.configStore.get();
        this.setCors(req, res, liveCfg);
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }

        const urlObj = new URL(req.url, `http://${this.host}:${this.port}`);
        const pathname = urlObj.pathname;

        // Public minimal /health — never expose internal activeRunId or tool counts unauthenticated
        if (pathname === '/health') {
          this.sendJson(req, res, 200, {
            ok: true,
            name: 'Super-Desktop-Remote',
            version: '1.3.0',
            transport: 'streamable-http-json',
          }, liveCfg);
          return;
        }

        if (pathname !== '/mcp') {
          this.sendJson(req, res, 404, { error: 'Not found. Use /mcp endpoint.' }, liveCfg);
          return;
        }

        if (!this.isAuthorized(req, liveCfg)) {
          eventBus.log('warn', 'auth', `Unauthorized ${req.method} /mcp from ${req.socket.remoteAddress}`);
          this.sendJson(req, res, 401, { error: 'Unauthorized. Provide Authorization: Bearer <token>.' }, liveCfg);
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
          if (incomingSessionId && !this.sessions.has(incomingSessionId)) {
            this.sendJson(req, res, 404, { error: 'Session not found or expired.' }, liveCfg);
            return;
          }
          const sessionId = incomingSessionId || crypto.randomUUID();
          this.trackSession(sessionId);
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'Mcp-Session-Id': sessionId,
          });
          res.write(': connected\n\n');
          const hb = setInterval(() => {
            if (!res.writableEnded) res.write(': ping\n\n');
          }, 20000);
          req.on('close', () => clearInterval(hb));
          return;
        }

        if (req.method === 'POST') {
          try {
            const body = await this.readJsonBody(req);
            const isInitCall = !Array.isArray(body) && body && body.method === 'initialize';

            if (incomingSessionId && !isInitCall && !this.sessions.has(incomingSessionId)) {
              this.sendJson(
                req,
                res,
                404,
                {
                  jsonrpc: '2.0',
                  id: body && Object.prototype.hasOwnProperty.call(body, 'id') ? body.id : null,
                  error: { code: -32001, message: 'Session not found or expired. Re-initialize.' },
                },
                liveCfg
              );
              return;
            }

            const sessionId = incomingSessionId || crypto.randomUUID();
            this.trackSession(sessionId);

            if (Array.isArray(body)) {
              const out = [];
              for (const m of body) {
                const r = await this.handleRpc(m, liveCfg, sessionId);
                if (r) out.push(r);
              }
              this.sendJson(req, res, 200, out, liveCfg, sessionId);
              return;
            }
            const reply = await this.handleRpc(body, liveCfg, sessionId);
            if (reply === null) {
              res.writeHead(202, { 'Mcp-Session-Id': sessionId });
              res.end();
              return;
            }
            this.sendJson(req, res, 200, reply, liveCfg, sessionId);
          } catch (err) {
            eventBus.log('error', 'mcp', `Request error: ${err.message}`);
            this.sendJson(
              req,
              res,
              400,
              {
                jsonrpc: '2.0',
                id: null,
                error: { code: -32700, message: err.message },
              },
              liveCfg
            );
          }
          return;
        }

        this.sendJson(req, res, 405, { error: 'Method not allowed' }, liveCfg);
      });

      this.server.on('error', (err) => {
        this.running = false;
        eventBus.log('error', 'server', `HTTP server error: ${err.message}`);
        reject(err);
      });

      this.server.listen(this.port, this.host, () => {
        this.running = true;
        eventBus.log('info', 'server', `MCP server listening at http://${this.host}:${this.port}/mcp`);
        eventBus.emit('server_status', this.getStatus());
        resolve(this.getStatus());
      });
    });
  }

  stop() {
    if (!this.server || !this.running) {
      this.running = false;
      eventBus.emit('server_status', this.getStatus());
      return Promise.resolve(this.getStatus());
    }
    return new Promise((resolve) => {
      this.server.close(() => {
        this.running = false;
        this.server = null;
        eventBus.log('info', 'server', 'MCP server stopped.');
        eventBus.emit('server_status', this.getStatus());
        resolve(this.getStatus());
      });
    });
  }
}

module.exports = McpHttpServer;
