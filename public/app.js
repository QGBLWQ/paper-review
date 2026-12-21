import * as pdfjsLib from '/vendor/pdfjs/build/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/build/pdf.worker.min.mjs';

const TAG_LABELS = {
  rewrite: '改写',
  issue: '问题',
  cut: '删减',
  check: '核对',
  layout: '排版',
  praise: '亮点',
};

const state = {
  pdfPath: null,
  pdfName: '',
  hasSynctex: false,
  pdfDoc: null,
  scale: 1.35,
  mode: 'text', // 'text' | 'area'
  filter: 'open', // 'open' | 'all' | 'ai' | 'resolved'
  review: { comments: [] },
  activeId: null,
  draft: null, // { page, kind, quote, rects, pointPt, tex }
  pages: new Map(), // pageNum -> { wrapper, overlay, textLayer, widthPt, heightPt }
  eventSource: null,
  renderToken: 0,
  lastLocalMutationAt: 0,
  currentDir: '',
};

const $ = (id) => document.getElementById(id);

const els = {
  docTitle: $('docTitle'),
  synctexBadge: $('synctexBadge'),
  viewerPane: $('viewerPane'),
  emptyState: $('emptyState'),
  pagesContainer: $('pagesContainer'),
  zoomLabel: $('zoomLabel'),
  pageIndicator: $('pageIndicator'),
  modeText: $('modeText'),
  modeArea: $('modeArea'),
  selectionFab: $('selectionFab'),
  toast: $('toast'),
  composer: $('composer'),
  composerLoc: $('composerLoc'),
  composerTex: $('composerTex'),
  composerQuote: $('composerQuote'),
  composerTags: $('composerTags'),
  composerInput: $('composerInput'),
  commentsList: $('commentsList'),
  cntOpen: $('cntOpen'),
  cntAll: $('cntAll'),
  cntAi: $('cntAi'),
  cntResolved: $('cntResolved'),
  pickerModal: $('pickerModal'),
  directPathInput: $('directPathInput'),
  recentSection: $('recentSection'),
  recentList: $('recentList'),
  quickRoots: $('quickRoots'),
  currentDirLabel: $('currentDirLabel'),
  browseList: $('browseList'),
};

let toastTimer = null;
function showToast(msg, ms = 2400) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), ms);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function pdfQuery(base) {
  return `${base}?pdf=${encodeURIComponent(state.pdfPath)}`;
}

// --- Mode & Zoom ---
function setMode(mode) {
  state.mode = mode;
  els.modeText.classList.toggle('active', mode === 'text');
  els.modeArea.classList.toggle('active', mode === 'area');
  els.viewerPane.classList.toggle('area-mode', mode === 'area');
  hideSelectionFab();
}

function updateZoomLabel() {
  els.zoomLabel.textContent = `${Math.round(state.scale * 100)}%`;
}

async function changeScale(nextScale) {
  const clamped = Math.max(0.6, Math.min(3.0, Number(nextScale.toFixed(2))));
  if (clamped === state.scale || !state.pdfDoc) return;
  const ratio = els.viewerPane.scrollHeight > 0
    ? els.viewerPane.scrollTop / els.viewerPane.scrollHeight
    : 0;
  state.scale = clamped;
  updateZoomLabel();
  await renderAllPages();
  els.viewerPane.scrollTop = ratio * els.viewerPane.scrollHeight;
}

async function fitWidth() {
  if (!state.pdfDoc) return;
  const p1 = await state.pdfDoc.getPage(1);
  const vp = p1.getViewport({ scale: 1 });
  const avail = Math.max(320, els.viewerPane.clientWidth - 88);
  await changeScale(avail / vp.width);
}

// --- Open & Live Reload ---
async function openPdf(pdfPath, { preserveScroll = false } = {}) {
  const prevScrollTop = preserveScroll ? els.viewerPane.scrollTop : 0;
  const info = await api(`/api/open?pdf=${encodeURIComponent(pdfPath)}`);
  state.pdfPath = info.pdfPath;
  state.pdfName = info.pdfName;
  state.hasSynctex = info.hasSynctex;
  state.review = info.review;
  state.draft = null;
  closeComposer();

  document.title = `${info.pdfName} · Paper Review`;
  els.docTitle.textContent = info.pdfName;
  els.docTitle.title = info.pdfPath;
  els.synctexBadge.classList.remove('hidden');
  els.synctexBadge.textContent = info.hasSynctex ? 'SyncTeX ✓' : 'PDF Only';
  els.synctexBadge.className = `badge ${info.hasSynctex ? 'badge-ok' : 'badge-muted'}`;
  els.emptyState.classList.add('hidden');

  const url = new URL(window.location.href);
  url.searchParams.set('pdf', info.pdfPath);
  window.history.replaceState({}, '', url);

  await loadPdfDocument(prevScrollTop);
  connectEvents();
  renderCommentsSidebar();
}

async function loadPdfDocument(restoreScrollTop = 0) {
  const token = ++state.renderToken;
  const pdfUrl = `/api/pdf?pdf=${encodeURIComponent(state.pdfPath)}&t=${Date.now()}`;
  const loadingTask = pdfjsLib.getDocument({
    url: pdfUrl,
    cMapUrl: '/vendor/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
  });
  const doc = await loadingTask.promise;
  if (token !== state.renderToken) return;
  if (state.pdfDoc) {
    try { await state.pdfDoc.destroy(); } catch {}
  }
  state.pdfDoc = doc;
  await renderAllPages();
  if (restoreScrollTop > 0) {
    els.viewerPane.scrollTop = restoreScrollTop;
  }
  updatePageIndicator();
}

function connectEvents() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  if (!state.pdfPath) return;
  const es = new EventSource(pdfQuery('/api/events'));
  es.addEventListener('review', async () => {
    try {
      const latest = await api(pdfQuery('/api/review'));
      state.review = latest;
      renderAllOverlays();
      renderCommentsSidebar();
      if (Date.now() - state.lastLocalMutationAt > 1200) {
        showToast('✨ 评注已同步更新');
      }
    } catch {}
  });
  es.addEventListener('pdf', async () => {
    try {
      const keepTop = els.viewerPane.scrollTop;
      await loadPdfDocument(keepTop);
      showToast('📄 PDF 已重新编译并热重载');
    } catch {}
  });
  state.eventSource = es;
}

// --- PDF Page Rendering ---
async function renderAllPages() {
  if (!state.pdfDoc) return;
  const token = ++state.renderToken;
  els.pagesContainer.innerHTML = '';
  state.pages.clear();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  for (let pageNum = 1; pageNum <= state.pdfDoc.numPages; pageNum++) {
    if (token !== state.renderToken) return;
    const page = await state.pdfDoc.getPage(pageNum);
    const vp1 = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: state.scale });

    const wrapper = document.createElement('div');
    wrapper.className = 'page-wrapper';
    wrapper.dataset.page = String(pageNum);
    wrapper.style.width = `${viewport.width}px`;
    wrapper.style.height = `${viewport.height}px`;
    wrapper.style.setProperty('--scale-factor', String(state.scale));

    const numTag = document.createElement('div');
    numTag.className = 'page-num-tag';
    numTag.textContent = String(pageNum);
    wrapper.appendChild(numTag);

    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;
    wrapper.appendChild(canvas);

    const textLayerDiv = document.createElement('div');
    textLayerDiv.className = 'textLayer';
    wrapper.appendChild(textLayerDiv);

    const overlay = document.createElement('div');
    overlay.className = 'overlay-layer';
    wrapper.appendChild(overlay);

    attachAreaDrawHandlers(overlay, pageNum);
    els.pagesContainer.appendChild(wrapper);

    state.pages.set(pageNum, {
      wrapper,
      overlay,
      textLayer: textLayerDiv,
      widthPt: vp1.width,
      heightPt: vp1.height,
    });

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    await page.render({ canvasContext: ctx, viewport }).promise;
    if (token !== state.renderToken) return;

    const textContent = await page.getTextContent();
    if (token !== state.renderToken) return;
    const textLayer = new pdfjsLib.TextLayer({
      textContentSource: textContent,
      container: textLayerDiv,
      viewport,
    });
    await textLayer.render();
    renderPageOverlay(pageNum);
  }
  updatePageIndicator();
}

function updatePageIndicator() {
  if (!state.pdfDoc) {
    els.pageIndicator.textContent = '0 / 0';
    return;
  }
  const midY = els.viewerPane.getBoundingClientRect().top + els.viewerPane.clientHeight * 0.35;
  let current = 1;
  for (const [num, info] of state.pages.entries()) {
    const r = info.wrapper.getBoundingClientRect();
    if (r.top <= midY) current = num;
  }
  els.pageIndicator.textContent = `${current} / ${state.pdfDoc.numPages}`;
}

// --- Quote & SyncTeX Rect Resolution (especially for AI comments) ---
function normalizeSearchStr(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function findQuoteRectsOnPage(pageNum, quote) {
  const info = state.pages.get(pageNum);
  if (!info || !quote) return [];
  const needle = normalizeSearchStr(quote);
  if (needle.length < 3) return [];

  const spans = Array.from(info.textLayer.querySelectorAll('span')).filter(
    (s) => s.textContent && s.textContent.trim().length > 0,
  );
  if (!spans.length) return [];

  // Build concatenated text with character-to-span index mapping
  let full = '';
  const map = []; // { start, end, span }
  for (const span of spans) {
    const txt = span.textContent.replace(/\s+/g, ' ');
    if (full.length > 0 && !full.endsWith(' ') && !txt.startsWith(' ')) {
      full += ' ';
    }
    const start = full.length;
    full += txt;
    map.push({ start, end: full.length, span });
  }

  const lowerFull = full.toLowerCase();
  let matchIdx = lowerFull.indexOf(needle);
  let matchLen = needle.length;

  // Fallback: match first 36 chars if quote spans punctuation/hyphenation quirks
  if (matchIdx === -1 && needle.length > 36) {
    const shortNeedle = needle.slice(0, 36);
    matchIdx = lowerFull.indexOf(shortNeedle);
    matchLen = shortNeedle.length;
  }
  if (matchIdx === -1) return [];

  const matchEnd = matchIdx + matchLen;
  const wrapRect = info.wrapper.getBoundingClientRect();
  if (!wrapRect.width || !wrapRect.height) return [];

  const rawRects = [];
  for (const entry of map) {
    if (entry.end <= matchIdx || entry.start >= matchEnd) continue;
    const r = entry.span.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    rawRects.push({
      x: (r.left - wrapRect.left) / wrapRect.width,
      y: (r.top - wrapRect.top) / wrapRect.height,
      w: r.width / wrapRect.width,
      h: r.height / wrapRect.height,
    });
  }
  return mergeLineRects(rawRects);
}

function synctexBoxToRects(pageNum, box) {
  const info = state.pages.get(pageNum);
  if (!info || !box) return [];
  const { h, v, W, H } = box;
  const hPt = Math.max(H || 12, 11);
  const wPt = Math.max(W || 140, 60);
  const yTopPt = Math.max(0, v - hPt);
  const x = Math.max(0, Math.min(0.96, h / info.widthPt));
  const y = Math.max(0, Math.min(0.97, yTopPt / info.heightPt));
  const w = Math.max(0.04, Math.min(1 - x, wPt / info.widthPt));
  const hNorm = Math.max(0.014, Math.min(0.2, hPt / info.heightPt));
  return [{ x, y, w, h: hNorm }];
}

function resolveCommentRects(comment) {
  if (Array.isArray(comment.rects) && comment.rects.length > 0) {
    return comment.rects;
  }
  if (comment.quote) {
    const matched = findQuoteRectsOnPage(comment.page, comment.quote);
    if (matched.length > 0) return matched;
  }
  if (comment.synctexBox) {
    return synctexBoxToRects(comment.page, comment.synctexBox);
  }
  return [];
}

function mergeLineRects(rects) {
  if (rects.length <= 1) return rects;
  const sorted = [...rects].sort((a, b) => (Math.abs(a.y - b.y) < 0.008 ? a.x - b.x : a.y - b.y));
  const merged = [];
  for (const r of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && Math.abs(prev.y - r.y) < 0.009 && r.x <= prev.x + prev.w + 0.018) {
      const right = Math.max(prev.x + prev.w, r.x + r.w);
      const bottom = Math.max(prev.y + prev.h, r.y + r.h);
      prev.x = Math.min(prev.x, r.x);
      prev.y = Math.min(prev.y, r.y);
      prev.w = right - prev.x;
      prev.h = bottom - prev.y;
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

// --- Overlay Rendering ---
function getVisibleComments() {
  const list = state.review.comments || [];
  return list.filter((c) => {
    if (state.filter === 'open') return c.status !== 'resolved';
    if (state.filter === 'resolved') return c.status === 'resolved';
    if (state.filter === 'ai') return c.author === 'ai';
    return true;
  });
}

function renderAllOverlays() {
  for (const pageNum of state.pages.keys()) {
    renderPageOverlay(pageNum);
  }
}

function renderPageOverlay(pageNum) {
  const info = state.pages.get(pageNum);
  if (!info) return;
  const overlay = info.overlay;
  overlay.innerHTML = '';

  const allComments = state.review.comments || [];
  const pageComments = getVisibleComments().filter((c) => c.page === pageNum);

  let fallbackPinIdx = 0;
  for (const c of pageComments) {
    const indexNum = allComments.findIndex((x) => x.id === c.id) + 1;
    const rects = resolveCommentRects(c);
    const isActive = c.id === state.activeId;
    const baseClasses = [
      `author-${c.author}`,
      c.kind === 'area' ? 'kind-area' : 'kind-text',
      c.status === 'resolved' ? 'is-resolved' : '',
      isActive ? 'active' : '',
    ].filter(Boolean);

    for (const r of rects) {
      const div = document.createElement('div');
      div.className = ['hl-rect', ...baseClasses].join(' ');
      div.style.left = `${r.x * 100}%`;
      div.style.top = `${r.y * 100}%`;
      div.style.width = `${r.w * 100}%`;
      div.style.height = `${r.h * 100}%`;
      div.title = `[${c.author === 'ai' ? 'AI' : '我'}] ${c.body}`;
      div.addEventListener('click', (e) => {
        e.stopPropagation();
        selectComment(c.id, { scrollCard: true, scrollPdf: false });
      });
      overlay.appendChild(div);
    }

    // Margin pin badge aligned with first rect (or stacked on right margin)
    const pinY = rects.length > 0 ? rects[0].y * 100 : 6 + (fallbackPinIdx++ * 4.5);
    const pin = document.createElement('div');
    pin.className = ['hl-pin', `author-${c.author}`, c.status === 'resolved' ? 'is-resolved' : '', isActive ? 'active' : ''].filter(Boolean).join(' ');
    pin.style.top = `${Math.min(95, pinY)}%`;
    pin.textContent = c.author === 'ai' ? `AI${indexNum}` : `#${indexNum}`;
    pin.title = c.body;
    pin.addEventListener('click', (e) => {
      e.stopPropagation();
      selectComment(c.id, { scrollCard: true, scrollPdf: false });
    });
    overlay.appendChild(pin);
  }

  // Draft preview highlight
  if (state.draft && state.draft.page === pageNum && state.draft.rects?.length) {
    for (const r of state.draft.rects) {
      const div = document.createElement('div');
      div.className = 'hl-rect draft';
      div.style.left = `${r.x * 100}%`;
      div.style.top = `${r.y * 100}%`;
      div.style.width = `${r.w * 100}%`;
      div.style.height = `${r.h * 100}%`;
      overlay.appendChild(div);
    }
  }
}

// --- Text Selection Capture ---
let pendingSelection = null;

function hideSelectionFab() {
  els.selectionFab.classList.add('hidden');
  pendingSelection = null;
}

els.viewerPane.addEventListener('mouseup', (e) => {
  if (state.mode !== 'text' || !state.pdfPath) return;
  if (e.target.closest('.hl-rect, .hl-pin')) return;

  setTimeout(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      hideSelectionFab();
      return;
    }
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (!text) {
      hideSelectionFab();
      return;
    }
    const range = sel.getRangeAt(0);
    const anchorEl = range.commonAncestorContainer.nodeType === 1
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
    const wrapper = anchorEl?.closest?.('.page-wrapper');
    if (!wrapper) {
      hideSelectionFab();
      return;
    }
    const pageNum = Number(wrapper.dataset.page);
    const wrapRect = wrapper.getBoundingClientRect();
    const rawRects = Array.from(range.getClientRects())
      .filter((r) => r.width > 2 && r.height > 2)
      .map((r) => ({
        x: Math.max(0, (r.left - wrapRect.left) / wrapRect.width),
        y: Math.max(0, (r.top - wrapRect.top) / wrapRect.height),
        w: Math.min(1, r.width / wrapRect.width),
        h: Math.min(1, r.height / wrapRect.height),
      }));

    const rects = mergeLineRects(rawRects);
    if (!rects.length) {
      hideSelectionFab();
      return;
    }
    const info = state.pages.get(pageNum);
    const first = rects[0];
    const pointPt = {
      x: (first.x + first.w * 0.25) * info.widthPt,
      y: (first.y + first.h * 0.5) * info.heightPt,
    };

    pendingSelection = { page: pageNum, kind: 'text', quote: text, rects, pointPt };

    const rangeBox = range.getBoundingClientRect();
    els.selectionFab.style.left = `${Math.max(12, Math.min(window.innerWidth - 140, rangeBox.left + rangeBox.width / 2 - 48))}px`;
    els.selectionFab.style.top = `${Math.max(58, rangeBox.top - 36)}px`;
    els.selectionFab.classList.remove('hidden');
  }, 10);
});

els.selectionFab.addEventListener('click', () => {
  if (!pendingSelection) return;
  const draft = { ...pendingSelection };
  window.getSelection()?.removeAllRanges();
  hideSelectionFab();
  openComposer(draft);
});

// --- Area Box Drawing ---
function attachAreaDrawHandlers(overlay, pageNum) {
  overlay.addEventListener('mousedown', (e) => {
    if (state.mode !== 'area' || e.button !== 0) return;
    if (e.target.closest('.hl-rect, .hl-pin')) return;
    e.preventDefault();
    const wrapRect = overlay.getBoundingClientRect();
    const startX = e.clientX - wrapRect.left;
    const startY = e.clientY - wrapRect.top;

    const box = document.createElement('div');
    box.className = 'drag-box';
    overlay.appendChild(box);

    let curX = startX;
    let curY = startY;

    const onMove = (ev) => {
      curX = Math.max(0, Math.min(wrapRect.width, ev.clientX - wrapRect.left));
      curY = Math.max(0, Math.min(wrapRect.height, ev.clientY - wrapRect.top));
      const left = Math.min(startX, curX);
      const top = Math.min(startY, curY);
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${Math.abs(curX - startX)}px`;
      box.style.height = `${Math.abs(curY - startY)}px`;
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      box.remove();
      const w = Math.abs(curX - startX);
      const h = Math.abs(curY - startY);
      if (w < 10 || h < 10) return;
      const left = Math.min(startX, curX);
      const top = Math.min(startY, curY);
      const rect = {
        x: left / wrapRect.width,
        y: top / wrapRect.height,
        w: w / wrapRect.width,
        h: h / wrapRect.height,
      };
      const info = state.pages.get(pageNum);
      openComposer({
        page: pageNum,
        kind: 'area',
        quote: '',
        rects: [rect],
        pointPt: {
          x: (rect.x + rect.w * 0.5) * info.widthPt,
          y: (rect.y + rect.h * 0.5) * info.heightPt,
        },
      });
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

// --- Composer ---
let composerTag = 'rewrite';

async function openComposer(draft) {
  state.draft = draft;
  els.composer.classList.remove('hidden');
  els.composerLoc.textContent = `第 ${draft.page} 页 · ${draft.kind === 'area' ? '区域框选' : '划词评注'}`;
  if (draft.quote) {
    els.composerQuote.textContent = `“${draft.quote}”`;
    els.composerQuote.classList.remove('hidden');
  } else {
    els.composerQuote.classList.add('hidden');
  }
  els.composerTex.classList.add('hidden');
  els.composerInput.value = '';
  els.composerInput.focus();
  renderPageOverlay(draft.page);

  // Reverse SyncTeX lookup for instant preview
  if (state.hasSynctex && draft.pointPt) {
    try {
      const res = await api(pdfQuery('/api/synctex/edit'), {
        method: 'POST',
        body: JSON.stringify({ page: draft.page, xPt: draft.pointPt.x, yPt: draft.pointPt.y }),
      });
      if (res.synctex && state.draft === draft) {
        draft.tex = {
          file: res.synctex.file,
          line: res.synctex.line,
          snippet: res.synctex.snippet,
        };
        els.composerTex.textContent = `${res.synctex.file}:${res.synctex.line}`;
        els.composerTex.title = res.synctex.snippet || '';
        els.composerTex.classList.remove('hidden');
      }
    } catch {}
  }
}

function closeComposer() {
  const prevPage = state.draft?.page;
  state.draft = null;
  els.composer.classList.add('hidden');
  if (prevPage) renderPageOverlay(prevPage);
}

async function submitComposer() {
  if (!state.draft || !state.pdfPath) return;
  const body = els.composerInput.value.trim();
  if (!body) {
    els.composerInput.focus();
    return;
  }
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await api(pdfQuery('/api/comments'), {
      method: 'POST',
      body: JSON.stringify({
        author: 'user',
        tag: composerTag,
        page: state.draft.page,
        kind: state.draft.kind,
        quote: state.draft.quote,
        rects: state.draft.rects,
        pointPt: state.draft.pointPt,
        tex: state.draft.tex || null,
        body,
      }),
    });
    state.review = res.review;
    state.activeId = res.comment.id;
    closeComposer();
    renderAllOverlays();
    renderCommentsSidebar();
    showToast('已保存评注');
  } catch (err) {
    showToast(`保存失败: ${err.message}`);
  }
}

els.composerTags.addEventListener('click', (e) => {
  const btn = e.target.closest('.tag-btn');
  if (!btn) return;
  composerTag = btn.dataset.tag;
  for (const b of els.composerTags.querySelectorAll('.tag-btn')) {
    b.classList.toggle('active', b === btn);
  }
});

$('btnCancelCompose').addEventListener('click', closeComposer);
$('btnSubmitCompose').addEventListener('click', submitComposer);
els.composerInput.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    submitComposer();
  } else if (e.key === 'Escape') {
    closeComposer();
  }
});

// --- Sidebar Rendering ---
function renderCommentsSidebar() {
  const all = state.review.comments || [];
  els.cntOpen.textContent = String(all.filter((c) => c.status !== 'resolved').length);
  els.cntAll.textContent = String(all.length);
  els.cntAi.textContent = String(all.filter((c) => c.author === 'ai').length);
  els.cntResolved.textContent = String(all.filter((c) => c.status === 'resolved').length);

  const visible = getVisibleComments();
  els.commentsList.innerHTML = '';

  if (!state.pdfPath) {
    els.commentsList.innerHTML = '<div class="list-empty">请先打开一篇论文 PDF</div>';
    return;
  }
  if (!visible.length) {
    els.commentsList.innerHTML = '<div class="list-empty">当前筛选下暂无评注。<br/>在左侧划词或切换到「框选」即可添加。</div>';
    return;
  }

  for (const c of visible) {
    const idx = all.findIndex((x) => x.id === c.id) + 1;
    const card = document.createElement('div');
    card.className = [
      'comment-card',
      `author-${c.author}`,
      c.status === 'resolved' ? 'is-resolved' : '',
      c.id === state.activeId ? 'active' : '',
    ].filter(Boolean).join(' ');
    card.dataset.id = c.id;

    // Header meta
    const meta = document.createElement('div');
    meta.className = 'card-meta';
    meta.innerHTML = `
      <span class="author-pill ${c.author}">${c.author === 'ai' ? `AI #${idx}` : `我 #${idx}`}</span>
      <span class="tag-pill">${TAG_LABELS[c.tag] || c.tag}</span>
      <span class="page-pill">P${c.page}</span>
    `;
    if (c.tex?.file) {
      const texPill = document.createElement('span');
      texPill.className = 'tex-pill';
      texPill.textContent = `${c.tex.file}:${c.tex.line}`;
      texPill.title = c.tex.snippet ? `点击复制 · ${c.tex.snippet}` : '点击复制 TeX 位置';
      texPill.addEventListener('click', (e) => {
        e.stopPropagation();
        navigator.clipboard?.writeText(`${c.tex.file}:${c.tex.line}`);
        showToast(`已复制 ${c.tex.file}:${c.tex.line}`);
      });
      meta.appendChild(texPill);
    }
    card.appendChild(meta);

    if (c.quote) {
      const q = document.createElement('div');
      q.className = 'card-quote';
      q.textContent = `“${c.quote}”`;
      card.appendChild(q);
    }

    const body = document.createElement('div');
    body.className = 'card-body';
    body.textContent = c.body;
    card.appendChild(body);

    if (c.replies?.length) {
      const repliesEl = document.createElement('div');
      repliesEl.className = 'replies';
      for (const r of c.replies) {
        const item = document.createElement('div');
        item.className = `reply-item author-${r.author}`;
        const rHead = document.createElement('div');
        rHead.className = 'reply-head';
        rHead.innerHTML = `<strong>${r.author === 'ai' ? 'Antigravity' : '我'}</strong>`;
        const rBody = document.createElement('div');
        rBody.className = 'reply-body';
        rBody.textContent = r.body;
        item.append(rHead, rBody);
        repliesEl.appendChild(item);
      }
      card.appendChild(repliesEl);
    }

    // Actions row
    const actions = document.createElement('div');
    actions.className = 'card-actions';

    const btnReply = document.createElement('button');
    btnReply.className = 'btn-ghost-sm';
    btnReply.textContent = '↩ 回复';
    btnReply.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleReplyBox(card, c);
    });

    const btnToggle = document.createElement('button');
    btnToggle.className = 'btn-ghost-sm';
    btnToggle.textContent = c.status === 'resolved' ? '↺ 重新打开' : '✓ 标为已解决';
    btnToggle.addEventListener('click', async (e) => {
      e.stopPropagation();
      state.lastLocalMutationAt = Date.now();
      const nextStatus = c.status === 'resolved' ? 'open' : 'resolved';
      const res = await api(pdfQuery(`/api/comments/${encodeURIComponent(c.id)}`), {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      state.review = res.review;
      renderAllOverlays();
      renderCommentsSidebar();
    });

    const btnDel = document.createElement('button');
    btnDel.className = 'btn-ghost-sm danger';
    btnDel.textContent = '删除';
    btnDel.style.marginLeft = 'auto';
    btnDel.addEventListener('click', async (e) => {
      e.stopPropagation();
      state.lastLocalMutationAt = Date.now();
      const res = await api(pdfQuery(`/api/comments/${encodeURIComponent(c.id)}`), {
        method: 'DELETE',
      });
      state.review = res.review;
      if (state.activeId === c.id) state.activeId = null;
      renderAllOverlays();
      renderCommentsSidebar();
    });

    actions.append(btnReply, btnToggle, btnDel);
    card.appendChild(actions);

    card.addEventListener('click', () => {
      selectComment(c.id, { scrollCard: false, scrollPdf: true });
    });

    els.commentsList.appendChild(card);
  }
}

function toggleReplyBox(card, comment) {
  const existing = card.querySelector('.reply-box');
  if (existing) {
    existing.remove();
    return;
  }
  const box = document.createElement('div');
  box.className = 'reply-box';
  box.addEventListener('click', (e) => e.stopPropagation());

  const input = document.createElement('textarea');
  input.className = 'reply-input';
  input.rows = 2;
  input.placeholder = '回复这条评注… (Ctrl+Enter 发送)';

  const row = document.createElement('div');
  row.className = 'reply-box-actions';

  const btnCancel = document.createElement('button');
  btnCancel.className = 'btn-ghost-sm';
  btnCancel.textContent = '取消';
  btnCancel.addEventListener('click', () => box.remove());

  const btnSend = document.createElement('button');
  btnSend.className = 'btn btn-primary btn-sm';
  btnSend.textContent = '发送回复';

  const send = async () => {
    const body = input.value.trim();
    if (!body) return;
    state.lastLocalMutationAt = Date.now();
    const res = await api(pdfQuery(`/api/comments/${encodeURIComponent(comment.id)}/replies`), {
      method: 'POST',
      body: JSON.stringify({ author: 'user', body }),
    });
    state.review = res.review;
    renderAllOverlays();
    renderCommentsSidebar();
  };

  btnSend.addEventListener('click', send);
  input.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      send();
    } else if (e.key === 'Escape') {
      box.remove();
    }
  });

  row.append(btnCancel, btnSend);
  box.append(input, row);
  card.appendChild(box);
  input.focus();
}

function selectComment(id, { scrollCard = false, scrollPdf = false } = {}) {
  state.activeId = id;
  renderAllOverlays();
  renderCommentsSidebar();

  const comment = (state.review.comments || []).find((c) => c.id === id);
  if (!comment) return;

  if (scrollCard) {
    const card = els.commentsList.querySelector(`.comment-card[data-id="${CSS.escape(id)}"]`);
    card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  if (scrollPdf) {
    const info = state.pages.get(comment.page);
    if (info) {
      const rects = resolveCommentRects(comment);
      const yFrac = rects.length > 0 ? rects[0].y : 0;
      const targetTop = info.wrapper.offsetTop + yFrac * info.wrapper.clientHeight - 120;
      els.viewerPane.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    }
  }
}

// --- Copy AI Prompts ---
$('btnCopyProcess').addEventListener('click', async () => {
  if (!state.pdfPath) return showToast('请先打开一篇论文');
  const openCount = (state.review.comments || []).filter((c) => c.status !== 'resolved').length;
  const prompt = openCount > 0
    ? `请使用 pdf-review 技能查看并处理论文 ${state.pdfPath} 的 ${openCount} 条未解决评注，修改对应内容后回复并标记已解决。`
    : `请使用 pdf-review 技能查看论文 ${state.pdfPath} 的评注记录并确认状态。`;
  await navigator.clipboard.writeText(prompt);
  showToast('已复制 AI 处理指令，直接粘贴到对话框即可');
});

$('btnCopyReview').addEventListener('click', async () => {
  if (!state.pdfPath) return showToast('请先打开一篇论文');
  const prompt = `请使用 pdf-review 技能审阅论文 ${state.pdfPath}，把发现的逻辑、表达、数据一致性和审稿风险问题直接以 AI 评注的形式写入该论文的 .review.json。`;
  await navigator.clipboard.writeText(prompt);
  showToast('已复制 AI 审稿指令，直接粘贴到对话框即可');
});

// --- Filter Tabs & Toolbar ---
$('filterTabs').addEventListener('click', (e) => {
  const tab = e.target.closest('.tab');
  if (!tab) return;
  state.filter = tab.dataset.filter;
  for (const t of $('filterTabs').querySelectorAll('.tab')) {
    t.classList.toggle('active', t === tab);
  }
  renderAllOverlays();
  renderCommentsSidebar();
});

els.modeText.addEventListener('click', () => setMode('text'));
els.modeArea.addEventListener('click', () => setMode('area'));
$('btnZoomIn').addEventListener('click', () => changeScale(state.scale + 0.15));
$('btnZoomOut').addEventListener('click', () => changeScale(state.scale - 0.15));
$('btnFitWidth').addEventListener('click', fitWidth);
els.viewerPane.addEventListener('scroll', () => {
  hideSelectionFab();
  updatePageIndicator();
});

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
  if (e.key === 't' || e.key === 'T') setMode('text');
  else if (e.key === 'a' || e.key === 'A') setMode('area');
  else if (e.key === 'Escape') {
    hideSelectionFab();
    closePicker();
    if (state.mode === 'area') setMode('text');
  }
});

// --- File Picker Modal ---
async function openPicker() {
  els.pickerModal.classList.remove('hidden');
  els.directPathInput.value = state.pdfPath || '';
  try {
    const { recent, roots } = await api('/api/recent');
    if (recent.length) {
      els.recentSection.classList.remove('hidden');
      els.recentList.innerHTML = '';
      for (const item of recent) {
        els.recentList.appendChild(renderPdfRow(item, true));
      }
    } else {
      els.recentSection.classList.add('hidden');
    }

    els.quickRoots.innerHTML = '';
    for (const root of roots) {
      const btn = document.createElement('button');
      btn.className = 'btn btn-secondary btn-sm';
      btn.textContent = root;
      btn.addEventListener('click', () => browseDir(root));
      els.quickRoots.appendChild(btn);
    }

    const startDir = state.pdfPath
      ? state.pdfPath.replace(/\\[^\\]+$/, '')
      : (roots[0] || 'E:\\');
    await browseDir(startDir);
  } catch (err) {
    showToast(`加载目录失败: ${err.message}`);
  }
}

function closePicker() {
  els.pickerModal.classList.add('hidden');
}

function renderPdfRow(item, showDir = false) {
  const row = document.createElement('div');
  row.className = 'file-row';
  const left = document.createElement('div');
  left.className = 'file-row-main';
  left.innerHTML = `<span>📄</span><div><div class="file-row-name">${escapeHtml(item.name)}</div>${showDir ? `<div class="file-row-sub">${escapeHtml(item.dir)}</div>` : ''}</div>`;
  const right = document.createElement('div');
  right.className = 'file-row-badges';
  if (item.hasSynctex) right.innerHTML += '<span class="badge badge-ok">SyncTeX</span>';
  if (item.openCount > 0) right.innerHTML += `<span class="badge badge-open">${item.openCount} 未解决</span>`;
  else if (item.totalCount > 0) right.innerHTML += `<span class="badge badge-muted">${item.totalCount} 评注</span>`;
  row.append(left, right);
  row.addEventListener('click', async () => {
    closePicker();
    await openPdf(item.path);
  });
  return row;
}

async function browseDir(dirPath) {
  try {
    const data = await api(`/api/browse?dir=${encodeURIComponent(dirPath)}`);
    state.currentDir = data.dir;
    els.currentDirLabel.textContent = data.dir;
    $('btnDirUp').disabled = !data.parent;
    $('btnDirUp').dataset.parent = data.parent || '';

    els.browseList.innerHTML = '';
    for (const d of data.dirs) {
      const row = document.createElement('div');
      row.className = 'file-row';
      row.innerHTML = `<div class="file-row-main"><span>📁</span><span class="file-row-name">${escapeHtml(d.name)}</span></div>`;
      row.addEventListener('click', () => browseDir(d.path));
      els.browseList.appendChild(row);
    }
    for (const p of data.pdfs) {
      els.browseList.appendChild(renderPdfRow(p, false));
    }
    if (!data.dirs.length && !data.pdfs.length) {
      els.browseList.innerHTML = '<div class="list-empty">此目录下没有子目录或 PDF 文件</div>';
    }
  } catch (err) {
    showToast(err.message);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

$('btnOpenPicker').addEventListener('click', openPicker);
$('btnEmptyOpen').addEventListener('click', openPicker);
$('btnClosePicker').addEventListener('click', closePicker);
els.pickerModal.addEventListener('click', (e) => {
  if (e.target === els.pickerModal) closePicker();
});
$('btnDirUp').addEventListener('click', () => {
  const p = $('btnDirUp').dataset.parent;
  if (p) browseDir(p);
});

async function openDirectPath() {
  const p = els.directPathInput.value.trim();
  if (!p) return;
  try {
    closePicker();
    await openPdf(p);
  } catch (err) {
    showToast(err.message);
  }
}
$('btnOpenDirect').addEventListener('click', openDirectPath);
els.directPathInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') openDirectPath();
});

// --- Boot ---
async function init() {
  updateZoomLabel();
  const params = new URLSearchParams(window.location.search);
  const queryPdf = params.get('pdf');
  if (queryPdf) {
    try {
      await openPdf(queryPdf);
      return;
    } catch (err) {
      showToast(err.message);
    }
  }
  try {
    const { recent } = await api('/api/recent');
    if (recent.length) {
      await openPdf(recent[0].path);
      return;
    }
  } catch {}
  openPicker();
}

init();
