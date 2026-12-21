import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const RECENT_PATH = path.join(APP_ROOT, 'recent.json');

export function normalizePdfPath(pdfPath) {
  if (!pdfPath || typeof pdfPath !== 'string') {
    throw new Error('Missing pdf path');
  }
  const resolved = path.resolve(pdfPath.trim().replace(/^["']|["']$/g, ''));
  if (!resolved.toLowerCase().endsWith('.pdf')) {
    throw new Error('File must be a .pdf');
  }
  return resolved;
}

export function getReviewPath(pdfPath) {
  const abs = normalizePdfPath(pdfPath);
  return abs.replace(/\.pdf$/i, '.review.json');
}

export function hasSynctex(pdfPath) {
  const abs = normalizePdfPath(pdfPath);
  const base = abs.replace(/\.pdf$/i, '');
  return fs.existsSync(`${base}.synctex.gz`) || fs.existsSync(`${base}.synctex`);
}

export function readReview(pdfPath) {
  const abs = normalizePdfPath(pdfPath);
  const reviewPath = getReviewPath(abs);
  const empty = {
    version: 1,
    pdf: path.basename(abs),
    updatedAt: new Date().toISOString(),
    comments: [],
  };
  if (!fs.existsSync(reviewPath)) return empty;
  try {
    const raw = fs.readFileSync(reviewPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return {
      version: parsed.version || 1,
      pdf: parsed.pdf || path.basename(abs),
      updatedAt: parsed.updatedAt || new Date().toISOString(),
      comments: Array.isArray(parsed.comments) ? parsed.comments : [],
    };
  } catch (err) {
    throw new Error(`Invalid review JSON at ${reviewPath}: ${err.message}`);
  }
}

export function writeReview(pdfPath, data) {
  const abs = normalizePdfPath(pdfPath);
  const reviewPath = getReviewPath(abs);
  const payload = {
    version: 1,
    pdf: path.basename(abs),
    updatedAt: new Date().toISOString(),
    comments: Array.isArray(data.comments) ? data.comments : [],
  };
  const tmpPath = `${reviewPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, reviewPath);
  return payload;
}

function readTexSnippet(texPath, lineNum) {
  if (!texPath || !lineNum || lineNum < 1 || !fs.existsSync(texPath)) return '';
  try {
    const lines = fs.readFileSync(texPath, 'utf8').split(/\r?\n/);
    const idx = lineNum - 1;
    if (idx < 0 || idx >= lines.length) return '';
    return lines[idx].trim().slice(0, 240);
  } catch {
    return '';
  }
}

function runSynctex(args, cwd) {
  try {
    return execFileSync('synctex', args, {
      cwd,
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (err) {
    // MiKTeX synctex sometimes writes useful output even on non-zero exit
    if (err && typeof err.stdout === 'string' && err.stdout.includes('SyncTeX result begin')) {
      return err.stdout;
    }
    return '';
  }
}

export function synctexEdit(pdfPath, page, xPt, yPt) {
  const abs = normalizePdfPath(pdfPath);
  if (!hasSynctex(abs)) return null;
  const dir = path.dirname(abs);
  const out = runSynctex(
    ['edit', '-o', `${Number(page)}:${Number(xPt).toFixed(2)}:${Number(yPt).toFixed(2)}:${abs}`],
    dir,
  );
  if (!out) return null;
  const inputMatch = out.match(/^Input:(.+)$/m);
  const lineMatch = out.match(/^Line:(\d+)$/m);
  if (!inputMatch || !lineMatch) return null;
  const rawInput = inputMatch[1].trim().replace(/\/\.\//g, '/');
  const resolvedTex = path.isAbsolute(rawInput) ? path.normalize(rawInput) : path.resolve(dir, rawInput);
  const line = Number(lineMatch[1]);
  const relFile = path.relative(dir, resolvedTex).replace(/\\/g, '/');
  return {
    file: relFile.startsWith('..') ? resolvedTex.replace(/\\/g, '/') : relFile,
    absFile: resolvedTex,
    line,
    snippet: readTexSnippet(resolvedTex, line),
  };
}

export function synctexView(pdfPath, texFile, line) {
  const abs = normalizePdfPath(pdfPath);
  if (!hasSynctex(abs) || !texFile || !line) return null;
  const dir = path.dirname(abs);
  const candidates = [];
  const cleanTex = String(texFile).trim();
  if (path.isAbsolute(cleanTex)) {
    candidates.push(cleanTex, path.relative(dir, cleanTex), path.basename(cleanTex));
  } else {
    candidates.push(path.resolve(dir, cleanTex), cleanTex, `./${cleanTex.replace(/^\.?\//, '')}`);
  }

  for (const cand of [...new Set(candidates)]) {
    const out = runSynctex(['view', '-i', `${Number(line)}:0:${cand}`, '-o', abs], dir);
    if (!out || !out.includes('Page:')) continue;
    const blockMatch = out.match(
      /Page:(\d+)[\s\S]*?h:([\d.-]+)[\r\n]+v:([\d.-]+)[\r\n]+W:([\d.-]+)[\r\n]+H:([\d.-]+)/,
    );
    if (!blockMatch) continue;
    const page = Number(blockMatch[1]);
    const h = Number(blockMatch[2]);
    const v = Number(blockMatch[3]);
    const W = Number(blockMatch[4]);
    const H = Number(blockMatch[5]);
    if (page >= 1) {
      return { page, synctexBox: { h, v, W, H } };
    }
  }
  return null;
}

export function addComment(pdfPath, input) {
  const abs = normalizePdfPath(pdfPath);
  const data = readReview(abs);
  const now = new Date().toISOString();

  let page = input.page ? Number(input.page) : null;
  let tex = input.tex || null;
  let synctexBox = input.synctexBox || null;

  // User clicked/selected on PDF -> reverse-lookup .tex file & line
  if (!tex && page && input.pointPt && hasSynctex(abs)) {
    const found = synctexEdit(abs, page, input.pointPt.x, input.pointPt.y);
    if (found) {
      tex = { file: found.file, line: found.line, snippet: found.snippet };
    }
  }

  // AI provided .tex file & line -> forward-lookup PDF page & box
  if (tex && tex.file && tex.line && (!page || (!input.rects?.length && !synctexBox))) {
    const dir = path.dirname(abs);
    const absTex = path.isAbsolute(tex.file) ? tex.file : path.resolve(dir, tex.file);
    if (!tex.snippet) {
      tex = { ...tex, snippet: readTexSnippet(absTex, Number(tex.line)) };
    }
    if (hasSynctex(abs)) {
      const viewed = synctexView(abs, tex.file, Number(tex.line));
      if (viewed) {
        if (!page) page = viewed.page;
        if (!synctexBox) synctexBox = viewed.synctexBox;
      }
    }
  }

  const comment = {
    id: 'c_' + crypto.randomBytes(4).toString('hex'),
    author: input.author === 'ai' ? 'ai' : 'user',
    status: input.status === 'resolved' ? 'resolved' : 'open',
    tag: input.tag || (input.author === 'ai' ? 'issue' : 'rewrite'),
    page: page || 1,
    kind: input.kind || (input.rects?.length ? 'text' : 'point'),
    quote: (input.quote || '').trim(),
    rects: Array.isArray(input.rects) ? input.rects : [],
    ...(synctexBox ? { synctexBox } : {}),
    ...(tex ? { tex } : {}),
    body: String(input.body || '').trim(),
    createdAt: now,
    updatedAt: now,
    replies: [],
  };

  if (!comment.body) {
    throw new Error('Comment body cannot be empty');
  }

  data.comments.push(comment);
  writeReview(abs, data);
  return comment;
}

export function updateComment(pdfPath, commentId, patch) {
  const abs = normalizePdfPath(pdfPath);
  const data = readReview(abs);
  const c = data.comments.find((item) => item.id === commentId);
  if (!c) throw new Error(`Comment not found: ${commentId}`);
  if (typeof patch.body === 'string') c.body = patch.body.trim();
  if (typeof patch.tag === 'string') c.tag = patch.tag;
  if (patch.status === 'open' || patch.status === 'resolved') c.status = patch.status;
  if (Array.isArray(patch.rects)) c.rects = patch.rects;
  if (typeof patch.quote === 'string') c.quote = patch.quote;
  c.updatedAt = new Date().toISOString();
  writeReview(abs, data);
  return c;
}

export function replyComment(pdfPath, commentId, { author = 'user', body, resolve = false }) {
  const abs = normalizePdfPath(pdfPath);
  const data = readReview(abs);
  const c = data.comments.find((item) => item.id === commentId);
  if (!c) throw new Error(`Comment not found: ${commentId}`);
  const text = String(body || '').trim();
  if (!text) throw new Error('Reply body cannot be empty');
  const now = new Date().toISOString();
  const reply = {
    id: 'r_' + crypto.randomBytes(4).toString('hex'),
    author: author === 'ai' ? 'ai' : 'user',
    body: text,
    createdAt: now,
  };
  if (!Array.isArray(c.replies)) c.replies = [];
  c.replies.push(reply);
  if (resolve) c.status = 'resolved';
  c.updatedAt = now;
  writeReview(abs, data);
  return { comment: c, reply };
}

export function deleteComment(pdfPath, commentId) {
  const abs = normalizePdfPath(pdfPath);
  const data = readReview(abs);
  const before = data.comments.length;
  data.comments = data.comments.filter((item) => item.id !== commentId);
  if (data.comments.length === before) {
    throw new Error(`Comment not found: ${commentId}`);
  }
  writeReview(abs, data);
  return { deleted: commentId };
}

export function readRecent() {
  if (!fs.existsSync(RECENT_PATH)) return [];
  try {
    const list = JSON.parse(fs.readFileSync(RECENT_PATH, 'utf8'));
    return Array.isArray(list) ? list.filter((p) => typeof p === 'string' && fs.existsSync(p)) : [];
  } catch {
    return [];
  }
}

export function addRecent(pdfPath) {
  const abs = normalizePdfPath(pdfPath);
  const list = readRecent().filter((p) => p.toLowerCase() !== abs.toLowerCase());
  list.unshift(abs);
  const trimmed = list.slice(0, 15);
  fs.writeFileSync(RECENT_PATH, JSON.stringify(trimmed, null, 2) + '\n', 'utf8');
  return trimmed;
}
