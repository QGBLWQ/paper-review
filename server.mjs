import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizePdfPath,
  getReviewPath,
  hasSynctex,
  readReview,
  addComment,
  updateComment,
  replyComment,
  deleteComment,
  synctexEdit,
  synctexView,
  readRecent,
  addRecent,
} from './lib/store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PDFJS_DIR = path.join(__dirname, 'node_modules', 'pdfjs-dist');
const PORT = Number(process.env.PORT || 3917);
const HOST = '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
};

// ponytail: per-directory watcher map; fine for single local user reviewing a few PDFs
const dirWatchers = new Map();

function subscribeFileEvents(pdfPath, res) {
  const dir = path.dirname(pdfPath);
  const pdfBase = path.basename(pdfPath).toLowerCase();
  const reviewBase = path.basename(getReviewPath(pdfPath)).toLowerCase();

  let entry = dirWatchers.get(dir);
  if (!entry) {
    entry = { clients: new Set(), timers: new Map(), watcher: null };
    try {
      entry.watcher = fs.watch(dir, (eventType, filename) => {
        if (!filename) return;
        const lower = filename.toLowerCase();
        // Debounce rapid LaTeX / atomic-rename writes
        clearTimeout(entry.timers.get(lower));
        entry.timers.set(
          lower,
          setTimeout(() => {
            entry.timers.delete(lower);
            for (const client of entry.clients) {
              if (lower === client.reviewBase) {
                client.res.write(`event: review\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
              } else if (lower === client.pdfBase) {
                client.res.write(`event: pdf\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
              }
            }
          }, 260),
        );
      });
    } catch {
      // Directory watch unsupported or unavailable
    }
    dirWatchers.set(dir, entry);
  }

  const client = { res, pdfBase, reviewBase };
  entry.clients.add(client);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 25000);

  return () => {
    clearInterval(heartbeat);
    entry.clients.delete(client);
    if (entry.clients.size === 0) {
      if (entry.watcher) entry.watcher.close();
      for (const t of entry.timers.values()) clearTimeout(t);
      dirWatchers.delete(dir);
    }
  };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendFile(res, filePath, cacheControl = 'no-cache') {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': cacheControl,
  });
  fs.createReadStream(filePath).pipe(res);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 5 * 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function getQuickRoots() {
  const fromEnv = (process.env.PAPER_REVIEW_ROOTS || '')
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const defaults = process.platform === 'win32'
    ? [os.homedir(), 'D:\\', 'E:\\', 'C:\\']
    : [os.homedir(), '/'];
  const unique = [...new Set([...fromEnv, ...defaults])];
  return unique.filter((p) => fs.existsSync(p));
}

function browseDirectory(dirPath) {
  const target = dirPath ? path.resolve(dirPath) : getQuickRoots()[0] || 'E:\\';
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
    throw new Error(`Directory not found: ${target}`);
  }
  const entries = fs.readdirSync(target, { withFileTypes: true });
  const dirs = [];
  const pdfs = [];
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const full = path.join(target, e.name);
    if (e.isDirectory()) {
      dirs.push({ name: e.name, path: full });
    } else if (e.isFile() && e.name.toLowerCase().endsWith('.pdf')) {
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(full).mtimeMs;
      } catch {}
      const reviewPath = full.replace(/\.pdf$/i, '.review.json');
      let openCount = 0;
      let totalCount = 0;
      if (fs.existsSync(reviewPath)) {
        try {
          const r = readReview(full);
          totalCount = r.comments.length;
          openCount = r.comments.filter((c) => c.status !== 'resolved').length;
        } catch {}
      }
      pdfs.push({
        name: e.name,
        path: full,
        mtimeMs,
        hasSynctex: hasSynctex(full),
        openCount,
        totalCount,
      });
    }
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name));
  pdfs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const parent = path.dirname(target);
  return {
    dir: target,
    parent: parent !== target ? parent : null,
    dirs,
    pdfs,
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    const pathname = url.pathname;

    // Static assets
    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      return sendFile(res, path.join(PUBLIC_DIR, 'index.html'));
    }
    if (req.method === 'GET' && (pathname === '/app.js' || pathname === '/style.css')) {
      return sendFile(res, path.join(PUBLIC_DIR, pathname.slice(1)));
    }
    if (req.method === 'GET' && pathname.startsWith('/vendor/pdfjs/')) {
      const rel = pathname.slice('/vendor/pdfjs/'.length);
      const safe = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
      const full = path.join(PDFJS_DIR, safe);
      if (!full.startsWith(PDFJS_DIR)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      return sendFile(res, full, 'public, max-age=86400');
    }

    // API routes
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, port: PORT });
    }

    if (req.method === 'GET' && pathname === '/api/recent') {
      const recent = readRecent().map((p) => {
        let openCount = 0;
        let totalCount = 0;
        try {
          const r = readReview(p);
          totalCount = r.comments.length;
          openCount = r.comments.filter((c) => c.status !== 'resolved').length;
        } catch {}
        return {
          path: p,
          name: path.basename(p),
          dir: path.dirname(p),
          hasSynctex: hasSynctex(p),
          openCount,
          totalCount,
        };
      });
      return sendJson(res, 200, { recent, roots: getQuickRoots() });
    }

    if (req.method === 'GET' && pathname === '/api/browse') {
      const dir = url.searchParams.get('dir') || '';
      return sendJson(res, 200, browseDirectory(dir));
    }

    if (req.method === 'GET' && pathname === '/api/open') {
      const pdfPath = normalizePdfPath(url.searchParams.get('pdf'));
      if (!fs.existsSync(pdfPath)) {
        return sendJson(res, 404, { error: `PDF not found: ${pdfPath}` });
      }
      addRecent(pdfPath);
      const stat = fs.statSync(pdfPath);
      return sendJson(res, 200, {
        pdfPath,
        pdfName: path.basename(pdfPath),
        dir: path.dirname(pdfPath),
        reviewPath: getReviewPath(pdfPath),
        hasSynctex: hasSynctex(pdfPath),
        mtimeMs: stat.mtimeMs,
        review: readReview(pdfPath),
      });
    }

    if (req.method === 'GET' && pathname === '/api/pdf') {
      const pdfPath = normalizePdfPath(url.searchParams.get('pdf'));
      if (!fs.existsSync(pdfPath)) {
        res.writeHead(404);
        return res.end('PDF not found');
      }
      const stat = fs.statSync(pdfPath);
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
      });
      return fs.createReadStream(pdfPath).pipe(res);
    }

    if (req.method === 'GET' && pathname === '/api/review') {
      const pdfPath = normalizePdfPath(url.searchParams.get('pdf'));
      return sendJson(res, 200, readReview(pdfPath));
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      const pdfPath = normalizePdfPath(url.searchParams.get('pdf'));
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ pdfPath })}\n\n`);
      const unsub = subscribeFileEvents(pdfPath, res);
      req.on('close', unsub);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/comments') {
      const pdfPath = normalizePdfPath(url.searchParams.get('pdf'));
      const body = await readJsonBody(req);
      const created = addComment(pdfPath, body);
      return sendJson(res, 201, { comment: created, review: readReview(pdfPath) });
    }

    const replyMatch = pathname.match(/^\/api\/comments\/([^/]+)\/replies$/);
    if (req.method === 'POST' && replyMatch) {
      const pdfPath = normalizePdfPath(url.searchParams.get('pdf'));
      const body = await readJsonBody(req);
      const result = replyComment(pdfPath, decodeURIComponent(replyMatch[1]), body);
      return sendJson(res, 201, { ...result, review: readReview(pdfPath) });
    }

    const commentMatch = pathname.match(/^\/api\/comments\/([^/]+)$/);
    if (commentMatch) {
      const pdfPath = normalizePdfPath(url.searchParams.get('pdf'));
      const id = decodeURIComponent(commentMatch[1]);
      if (req.method === 'PATCH') {
        const body = await readJsonBody(req);
        const updated = updateComment(pdfPath, id, body);
        return sendJson(res, 200, { comment: updated, review: readReview(pdfPath) });
      }
      if (req.method === 'DELETE') {
        const result = deleteComment(pdfPath, id);
        return sendJson(res, 200, { ...result, review: readReview(pdfPath) });
      }
    }

    if (req.method === 'POST' && pathname === '/api/synctex/edit') {
      const pdfPath = normalizePdfPath(url.searchParams.get('pdf'));
      const { page, xPt, yPt } = await readJsonBody(req);
      const result = synctexEdit(pdfPath, page, xPt, yPt);
      return sendJson(res, 200, { synctex: result });
    }

    if (req.method === 'POST' && pathname === '/api/synctex/view') {
      const pdfPath = normalizePdfPath(url.searchParams.get('pdf'));
      const { texFile, line } = await readJsonBody(req);
      const result = synctexView(pdfPath, texFile, line);
      return sendJson(res, 200, { synctex: result });
    }

    res.writeHead(404);
    res.end('Not found');
  } catch (err) {
    sendJson(res, 400, { error: err?.message || String(err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Paper Review server running at http://${HOST}:${PORT}`);
});
