const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');

const DEFAULT_PORT = 3456;

// Standard MIME type mapping
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
};

function getLocalIpAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        addresses.push({ iface: name, ip: net.address });
      }
    }
  }
  return addresses;
}

function getPrimaryIp() {
  const ips = getLocalIpAddresses();
  // Prefer Wi-Fi / wlan / en0 / wlp interfaces
  const wifi = ips.find((i) => /wi-?fi|wlan|wlp|en/i.test(i.iface));
  if (wifi) return wifi.ip;
  if (ips.length > 0) return ips[0].ip;
  return '127.0.0.1';
}

const DEFAULT_STATE = {
  totalSeconds: 0,
  remainingSeconds: 0,
  initialDurationSeconds: 0,
  activeTimerTitle: '',
  status: 'idle',
  queuedHours: 0,
  queuedMinutes: 0,
  queuedSeconds: 0,
  colorScheme: 'white',
  isBlackout: true,
  lastUpdated: Date.now(),
  lastAction: 'Ready (00:00)',
  finishedAt: null,
  targetEndTime: null,
  timerQueue: [],
  autoAdvanceMode: 'manual',
  activeQueueItemId: null,
  idleDisplayMode: 'zero',
  clockFormat24: false,
  upNextAlertUntil: null,
  upNextAlertTitle: null,
  upNextTriggerSeconds: 60,
  timeUpDisplayMode: 'overtime',
  timeUpCustomMessage: 'TIME UP, PLEASE SUMMARIZE',
  timeUpScrollSpeed: 5,
  timingReport: [],
};

class RemoteControlServer {
  constructor() {
    this.server = null;
    this.wss = null;
    this.port = DEFAULT_PORT;
    this.clients = new Set();
    this.currentState = { ...DEFAULT_STATE };
    this.onActionCallback = null;
    this.onClientsChangeCallback = null;
    this.distDir = path.join(__dirname, '../dist');
    this.dataDir = path.join(__dirname, '..');
    this.isDev = false;
    this.heartbeatTimer = null;
    this.processedActionIds = new Map();
  }

  getWritableDataDir() {
    let dir = this.dataDir || path.join(__dirname, '..');
    // Guard against packaged Electron app.asar paths (read-only archive causes ENOTDIR)
    if (dir.includes('.asar')) {
      dir = path.join(os.homedir(), '.stagetimer-pro');
    }
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    } catch (err) {
      console.warn('[RemoteServer] Failed to ensure dataDir:', err);
    }
    return dir;
  }

  dispatchAction(action) {
    if (!action) return;
    const actionId = action.actionId;
    if (actionId) {
      const now = Date.now();
      for (const [id, time] of this.processedActionIds.entries()) {
        if (now - time > 10000) {
          this.processedActionIds.delete(id);
        }
      }
      if (this.processedActionIds.has(actionId)) {
        return;
      }
      this.processedActionIds.set(actionId, now);
    }
    if (this.onActionCallback) {
      this.onActionCallback(action);
    }
  }

  init({ port = DEFAULT_PORT, distDir, dataDir, isDev = false, onAction, onClientsChange }) {
    this.port = port;
    if (distDir) this.distDir = distDir;
    if (dataDir) this.dataDir = dataDir;
    this.isDev = isDev;
    this.onActionCallback = onAction;
    this.onClientsChangeCallback = onClientsChange;

    return this.start();
  }

  start() {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.handleHttpRequest(req, res));

      this.server.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
          console.warn(`[RemoteServer] Port ${this.port} is in use, trying ${this.port + 1}...`);
          this.port += 1;
          setTimeout(() => {
            this.server.close();
            this.start().then(resolve).catch(reject);
          }, 300);
        } else {
          console.error('[RemoteServer] HTTP Server error:', err);
          reject(err);
        }
      });

      this.server.listen(this.port, '0.0.0.0', () => {
        const primaryIp = getPrimaryIp();
        console.log(`[RemoteServer] Running at http://${primaryIp}:${this.port}`);
        this.setupWebSocketServer();
        resolve(this.getServerInfo());
      });
    });
  }

  setupWebSocketServer() {
    this.wss = new WebSocketServer({ noServer: true });

    this.server.on('upgrade', (req, socket, head) => {
      try {
        const url = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
        if (url.pathname === '/ws') {
          this.wss.handleUpgrade(req, socket, head, (ws) => {
            this.wss.emit('connection', ws, req);
          });
          return;
        }
      } catch {
        // ignore
      }
      socket.destroy();
    });

    this.wss.on('connection', (ws, req) => {
      this.clients.add(ws);
      ws.isAlive = true;
      const remoteIp = req.socket.remoteAddress;
      console.log(`[RemoteServer] Mobile client connected from ${remoteIp} (Total: ${this.clients.size})`);

      if (this.onClientsChangeCallback) {
        this.onClientsChangeCallback(this.clients.size);
      }

      // Send initial state immediately
      if (this.currentState) {
        try {
          ws.send(JSON.stringify({ type: 'SYNC_STATE', payload: this.currentState }));
        } catch {
          // ignore
        }
      }

      ws.on('pong', () => {
        ws.isAlive = true;
      });

      ws.on('message', (data) => {
        try {
          const message = JSON.parse(data.toString());
          this.handleClientMessage(message, ws);
        } catch (e) {
          console.warn('[RemoteServer] Malformed WS message:', e);
        }
      });

      ws.on('close', () => {
        this.clients.delete(ws);
        console.log(`[RemoteServer] Mobile client disconnected (Remaining: ${this.clients.size})`);
        if (this.onClientsChangeCallback) {
          this.onClientsChangeCallback(this.clients.size);
        }
      });

      ws.on('error', (err) => {
        console.warn('[RemoteServer] WS Client error:', err);
        this.clients.delete(ws);
      });
    });

    // 15s ping heartbeat to keep connections healthy through mobile sleep/idle
    this.heartbeatTimer = setInterval(() => {
      this.clients.forEach((ws) => {
        if (ws.isAlive === false) {
          ws.terminate();
          this.clients.delete(ws);
          return;
        }
        ws.isAlive = false;
        try {
          ws.ping();
        } catch {
          this.clients.delete(ws);
        }
      });
    }, 15000);
  }

  handleClientMessage(message, senderWs) {
    if (!message) return;

    if (message.type === 'ACTION') {
      const action = message.action;
      if (action) {
        this.dispatchAction(action);
      }
    } else if (message.type === 'REQUEST_STATE') {
      if (this.currentState) {
        try {
          senderWs.send(JSON.stringify({ type: 'SYNC_STATE', payload: this.currentState }));
        } catch {
          // ignore
        }
      }
    } else if (message.type === 'PING') {
      try {
        senderWs.send(JSON.stringify({ type: 'PONG' }));
      } catch {
        // ignore
      }
    }
  }

  broadcastState(state) {
    this.currentState = state;
    if (!this.clients || this.clients.size === 0) return;

    const payloadStr = JSON.stringify({ type: 'SYNC_STATE', payload: state });
    this.clients.forEach((ws) => {
      if (ws.readyState === 1 /* OPEN */) {
        try {
          ws.send(payloadStr);
        } catch (e) {
          console.warn('[RemoteServer] Failed to send state to client:', e);
        }
      }
    });
  }

  broadcastTick(remainingSeconds) {
    if (!this.clients || this.clients.size === 0) return;

    const tickStr = JSON.stringify({ type: 'TICK', remainingSeconds });
    this.clients.forEach((ws) => {
      if (ws.readyState === 1 /* OPEN */) {
        try {
          ws.send(tickStr);
        } catch (e) {
          // ignore
        }
      }
    });
  }

  getServerInfo() {
    const ipAddresses = getLocalIpAddresses();
    const primaryIp = getPrimaryIp();
    const urls = ipAddresses.map((item) => ({
      iface: item.iface,
      ip: item.ip,
      url: `http://${item.ip}:${this.port}`,
    }));

    return {
      active: Boolean(this.server && this.server.listening),
      port: this.port,
      primaryIp,
      primaryUrl: `http://${primaryIp}:${this.port}`,
      ipAddresses: urls,
      clientsCount: this.clients ? this.clients.size : 0,
    };
  }

  handleHttpRequest(req, res) {
    // Enable CORS for API requests
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    // API Routes
    if (pathname === '/api/network-info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(this.getServerInfo()));
      return;
    }

    if (pathname === '/api/settings') {
      const settingsPath = path.join(this.getWritableDataDir(), 'settings.json');
      if (req.method === 'GET') {
        try {
          if (fs.existsSync(settingsPath)) {
            const data = fs.readFileSync(settingsPath, 'utf8');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(data);
            return;
          }
        } catch (err) {
          console.warn('[RemoteServer] Failed to read settings.json:', err);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            idleDisplayMode: 'zero',
            clockFormat24: false,
            autoAdvanceMode: 'manual',
            upNextTriggerSeconds: 60,
            colorScheme: 'white',
            timeUpDisplayMode: 'overtime',
            timeUpCustomMessage: 'TIME UP, PLEASE SUMMARIZE',
            timeUpScrollSpeed: 5,
          })
        );
        return;
      }
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            let current = {
              idleDisplayMode: 'zero',
              clockFormat24: false,
              autoAdvanceMode: 'manual',
              upNextTriggerSeconds: 60,
              colorScheme: 'white',
              timeUpDisplayMode: 'overtime',
              timeUpCustomMessage: 'TIME UP, PLEASE SUMMARIZE',
              timeUpScrollSpeed: 5,
            };
            if (fs.existsSync(settingsPath)) {
              try {
                current = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
              } catch {}
            }
            const updated = { ...current, ...parsed };
            delete updated.timerQueue;
            fs.writeFileSync(settingsPath, JSON.stringify(updated, null, 2), 'utf8');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, settings: updated }));
          } catch (err) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: err.message }));
          }
        });
        return;
      }
    }

    if (pathname === '/api/queue') {
      const queuePath = path.join(this.getWritableDataDir(), 'queue.json');
      if (req.method === 'GET') {
        try {
          if (fs.existsSync(queuePath)) {
            const data = fs.readFileSync(queuePath, 'utf8');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(data);
            return;
          }
        } catch (err) {
          console.warn('[RemoteServer] Failed to read queue.json:', err);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([]));
        return;
      }
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            const list = Array.isArray(parsed) ? parsed : (parsed.timerQueue || []);
            fs.writeFileSync(queuePath, JSON.stringify(list, null, 2), 'utf8');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, queue: list }));
          } catch (err) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: err.message }));
          }
        });
        return;
      }
    }

    // =========================================================
    // TIMING REPORTS LOG API (30-DAY RETENTION)
    // =========================================================
    const reportsDir = path.join(this.getWritableDataDir(), 'timing_reports');

    const ensureReportsDir = () => {
      try {
        if (!fs.existsSync(reportsDir)) {
          fs.mkdirSync(reportsDir, { recursive: true });
        }
      } catch (err) {
        console.warn('[RemoteServer] Failed to ensure timing_reports dir:', err);
      }
    };

    const cleanupOldReports = (maxAgeDays = 30) => {
      try {
        ensureReportsDir();
        const files = fs.readdirSync(reportsDir);
        const now = Date.now();
        const maxAgeMs = maxAgeDays * 24 * 60 * 60 * 1000;

        for (const file of files) {
          const filePath = path.join(reportsDir, file);
          try {
            const stats = fs.statSync(filePath);
            if (!stats.isFile()) continue;

            let ageMs = now - stats.mtimeMs;
            const match = file.match(/timing-report-(\d{4}-\d{2}-\d{2})/);
            if (match) {
              const fileDate = new Date(match[1]).getTime();
              if (!isNaN(fileDate)) {
                ageMs = Math.max(ageMs, now - fileDate);
              }
            }

            if (ageMs > maxAgeMs) {
              fs.unlinkSync(filePath);
              console.log(`[RemoteServer] Cleaned up timing report older than 30 days: ${file}`);
            }
          } catch {}
        }
      } catch {}
    };

    const getTodayReportDate = () => {
      const d = new Date();
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    };

    if (pathname === '/api/timing-reports/today' && req.method === 'GET') {
      try {
        ensureReportsDir();
        cleanupOldReports(30);
        const dateStr = getTodayReportDate();
        const jsonPath = path.join(reportsDir, `timing-report-${dateStr}.json`);
        if (fs.existsSync(jsonPath)) {
          const data = fs.readFileSync(jsonPath, 'utf8');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(data);
          return;
        }
      } catch (err) {
        console.warn('[RemoteServer] Failed to read today timing report:', err);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([]));
      return;
    }

    if (pathname === '/api/timing-reports' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const entry = JSON.parse(body);
          if (entry && entry.eventType) {
            ensureReportsDir();
            cleanupOldReports(30);

            const dateStr = getTodayReportDate();
            const logPath = path.join(reportsDir, `timing-report-${dateStr}.log`);
            const jsonPath = path.join(reportsDir, `timing-report-${dateStr}.json`);

            const timeStr = entry.timeFormatted || new Date(entry.timestamp || Date.now()).toLocaleTimeString();
            const planned = entry.plannedDurationSeconds ? ` | Planned: ${entry.plannedDurationSeconds}s` : '';
            const actual = entry.actualDurationSeconds ? ` | Actual: ${entry.actualDurationSeconds}s` : '';
            const overtime = entry.overtimeSeconds ? ` | Overtime: +${entry.overtimeSeconds}s` : '';
            const notes = entry.notes ? ` | Notes: "${entry.notes}"` : '';
            const logLine = `[${dateStr} ${timeStr}] [${entry.eventType}] Label: "${entry.label || 'Live Timer'}"${planned}${actual}${overtime}${notes}\n`;

            fs.appendFileSync(logPath, logLine, 'utf8');

            let jsonEntries = [];
            if (fs.existsSync(jsonPath)) {
              try {
                jsonEntries = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
                if (!Array.isArray(jsonEntries)) jsonEntries = [];
              } catch {}
            }
            jsonEntries = [entry, ...jsonEntries.filter((e) => e.id !== entry.id)].slice(0, 500);
            fs.writeFileSync(jsonPath, JSON.stringify(jsonEntries, null, 2), 'utf8');

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, logPath, jsonPath }));
            return;
          }
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false }));
      });
      return;
    }

    if (pathname === '/api/timing-reports/clear' && req.method === 'POST') {
      try {
        ensureReportsDir();
        const dateStr = getTodayReportDate();
        const jsonPath = path.join(reportsDir, `timing-report-${dateStr}.json`);
        const logPath = path.join(reportsDir, `timing-report-${dateStr}.log`);

        if (fs.existsSync(jsonPath)) {
          fs.writeFileSync(jsonPath, JSON.stringify([], null, 2), 'utf8');
        }
        const auditLine = `[${dateStr} ${new Date().toLocaleTimeString()}] [AUDIT] Timing report cleared by operator\n`;
        fs.appendFileSync(logPath, auditLine, 'utf8');

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (pathname === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(this.currentState || {}));
      return;
    }

    if (pathname === '/api/action' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          const action = parsed.action || parsed;
          if (action) {
            this.dispatchAction(action);
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
      });
      return;
    }

    // Static Asset Serving from dist
    let filePath = path.join(this.distDir, pathname);

    // Prevent directory traversal
    if (!filePath.startsWith(this.distDir)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    fs.stat(filePath, (err, stats) => {
      if (!err && stats.isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000',
        });
        fs.createReadStream(filePath).pipe(res);
      } else {
        // Fallback to index.html for SPA routes (e.g. /remote, /projector)
        const indexPath = path.join(this.distDir, 'index.html');
        fs.readFile(indexPath, (readErr, content) => {
          if (readErr) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('StageTimer Pro: App files not found. Please build the app with npm run build.');
          } else {
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-cache',
            });
            res.end(content);
          }
        });
      }
    });
  }

  stop() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.wss) {
      this.wss.close();
    }
    if (this.server) {
      this.server.close();
    }
  }
}

const remoteServer = new RemoteControlServer();
module.exports = remoteServer;
