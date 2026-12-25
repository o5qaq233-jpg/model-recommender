import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  REPO_ROOT,
  loadCatalog,
  loadUserState,
  saveUserState,
  addCustomModel,
  deleteCustomModel,
  applyModelSelections,
  inferSelectionsFromNaturalLanguage,
  getConfigPath,
} from '../shared/store.mjs';

const DEFAULT_HTML_PATH = path.join(REPO_ROOT, 'ui', 'dist', 'settings.html');
const IDLE_TIMEOUT_MS = 10 * 60 * 1000;

let activeBridge = null;

function readHtml() {
  const htmlPath = process.env.MODEL_RECOMMENDER_UI_HTML || DEFAULT_HTML_PATH;
  return fs.readFileSync(htmlPath, 'utf8');
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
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

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export function openInSystemBrowser(url) {
  if (process.platform === 'win32') {
    const child = spawn('cmd', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return;
  }
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(cmd, [url], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

export async function ensureBrowserBridge({ openBrowser = false, idleTimeoutMs = IDLE_TIMEOUT_MS } = {}) {
  if (activeBridge) {
    activeBridge.touch();
    if (openBrowser) {
      openInSystemBrowser(activeBridge.url);
    }
    return activeBridge;
  }

  let lastActivity = Date.now();
  const touch = () => {
    lastActivity = Date.now();
  };

  const server = http.createServer(async (req, res) => {
    touch();
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    try {
      if (req.method === 'GET' && pathname === '/') {
        const html = readHtml();
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        sendJson(res, 200, {
          catalog: loadCatalog(),
          state: loadUserState(),
          configPath: getConfigPath(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/state') {
        const body = await readJsonBody(req);
        const saved = saveUserState(body?.state);
        sendJson(res, 200, {
          ok: true,
          state: saved,
          configPath: getConfigPath(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/custom-models') {
        const body = await readJsonBody(req);
        const { state, added } = addCustomModel(body?.model);
        sendJson(res, 200, {
          ok: true,
          state,
          added,
          configPath: getConfigPath(),
        });
        return;
      }

      if (req.method === 'DELETE' && pathname.startsWith('/api/custom-models/')) {
        const modelId = decodeURIComponent(pathname.slice('/api/custom-models/'.length));
        const { state, removed } = deleteCustomModel(modelId);
        sendJson(res, 200, {
          ok: true,
          state,
          removed,
          configPath: getConfigPath(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/smart-match') {
        const body = await readJsonBody(req);
        const result = inferSelectionsFromNaturalLanguage(body?.query || '');
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/apply-selections') {
        const body = await readJsonBody(req);
        const applied = applyModelSelections(body?.selections || body || {});
        sendJson(res, 200, {
          ok: true,
          state: applied.state,
          summary: applied.summary,
          configPath: getConfigPath(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ping') {
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      sendJson(res, 400, { error: err?.message || String(err) });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${port}/`;

  const timer = setInterval(() => {
    if (Date.now() - lastActivity > idleTimeoutMs) {
      close();
    }
  }, Math.min(30000, Math.max(2000, Math.floor(idleTimeoutMs / 2))));
  timer.unref();

  const close = () => {
    clearInterval(timer);
    if (activeBridge && activeBridge.server === server) {
      activeBridge = null;
    }
    try {
      server.close();
    } catch {
      // ignore
    }
  };

  activeBridge = { server, port, url, touch, close };

  if (openBrowser) {
    openInSystemBrowser(url);
  }
  return activeBridge;
}

export function closeBrowserBridge() {
  if (activeBridge) {
    activeBridge.close();
  }
}
