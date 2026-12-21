#!/usr/bin/env node
import {
  normalizePdfPath,
  getReviewPath,
  hasSynctex,
  readReview,
  addComment,
  updateComment,
  replyComment,
  deleteComment,
  synctexView,
  synctexEdit,
} from './lib/store.mjs';

function parseFlags(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      pos.push(a);
    }
  }
  return { pos, flags };
}

function parseTexSpec(spec) {
  if (!spec) return null;
  const idx = spec.lastIndexOf(':');
  if (idx <= 0) throw new Error(`Invalid --tex format (expected file.tex:line): ${spec}`);
  const file = spec.slice(0, idx);
  const line = Number(spec.slice(idx + 1));
  if (!Number.isInteger(line) || line < 1) {
    throw new Error(`Invalid line number in --tex: ${spec}`);
  }
  return { file, line };
}

function usage() {
  console.log(`Usage:
  node review-cli.mjs list <pdf> [--status open|resolved|all] [--author user|ai|all] [--json]
  node review-cli.mjs add <pdf> --body "..." [--page N] [--quote "..."] [--tex file.tex:line] [--tag issue|rewrite|cut|layout|check|praise] [--author ai|user]
  node review-cli.mjs reply <pdf> <commentId> --body "..." [--resolve] [--author ai|user]
  node review-cli.mjs status <pdf> <commentId> <open|resolved>
  node review-cli.mjs delete <pdf> <commentId>
  node review-cli.mjs synctex-view <pdf> <file.tex:line>
  node review-cli.mjs synctex-edit <pdf> <page> <xPt> <yPt>`);
}

const [cmd, ...rest] = process.argv.slice(2);
if (!cmd || cmd === '-h' || cmd === '--help') {
  usage();
  process.exit(0);
}

try {
  const { pos, flags } = parseFlags(rest);
  const pdfPath = normalizePdfPath(pos[0]);

  if (cmd === 'list') {
    const data = readReview(pdfPath);
    const statusFilter = flags.status || 'all';
    const authorFilter = flags.author || 'all';
    const comments = data.comments.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (authorFilter !== 'all' && c.author !== authorFilter) return false;
      return true;
    });
    if (flags.json) {
      console.log(
        JSON.stringify(
          {
            pdfPath,
            reviewPath: getReviewPath(pdfPath),
            hasSynctex: hasSynctex(pdfPath),
            total: data.comments.length,
            matched: comments.length,
            comments,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        `PDF: ${pdfPath} | SyncTeX: ${hasSynctex(pdfPath) ? 'YES' : 'NO'} | Comments: ${comments.length}/${data.comments.length}`,
      );
      for (const c of comments) {
        const texStr = c.tex?.file ? ` | TeX: ${c.tex.file}:${c.tex.line}` : '';
        console.log(`\n[${c.id}] (${c.status.toUpperCase()}) [${c.author}:${c.tag}] Page ${c.page}${texStr}`);
        if (c.quote) console.log(`  Quote: "${c.quote}"`);
        if (c.tex?.snippet) console.log(`  LaTeX: ${c.tex.snippet}`);
        console.log(`  Body : ${c.body}`);
        for (const r of c.replies || []) {
          console.log(`    ↳ [${r.author}] ${r.body}`);
        }
      }
    }
  } else if (cmd === 'add') {
    const tex = flags.tex ? parseTexSpec(flags.tex) : null;
    const created = addComment(pdfPath, {
      author: flags.author || 'ai',
      tag: flags.tag || 'issue',
      page: flags.page ? Number(flags.page) : undefined,
      quote: flags.quote || '',
      kind: flags.quote ? 'text' : 'point',
      tex,
      body: flags.body,
    });
    console.log(JSON.stringify(created, null, 2));
  } else if (cmd === 'reply') {
    const commentId = pos[1];
    if (!commentId) throw new Error('Missing commentId');
    const result = replyComment(pdfPath, commentId, {
      author: flags.author || 'ai',
      body: flags.body,
      resolve: Boolean(flags.resolve),
    });
    console.log(JSON.stringify(result.comment, null, 2));
  } else if (cmd === 'status') {
    const commentId = pos[1];
    const nextStatus = pos[2];
    if (!commentId || !['open', 'resolved'].includes(nextStatus)) {
      throw new Error('Usage: status <pdf> <commentId> <open|resolved>');
    }
    const updated = updateComment(pdfPath, commentId, { status: nextStatus });
    console.log(JSON.stringify(updated, null, 2));
  } else if (cmd === 'delete') {
    const commentId = pos[1];
    if (!commentId) throw new Error('Missing commentId');
    console.log(JSON.stringify(deleteComment(pdfPath, commentId)));
  } else if (cmd === 'synctex-view') {
    const tex = parseTexSpec(pos[1]);
    console.log(JSON.stringify(synctexView(pdfPath, tex.file, tex.line), null, 2));
  } else if (cmd === 'synctex-edit') {
    console.log(JSON.stringify(synctexEdit(pdfPath, pos[1], pos[2], pos[3]), null, 2));
  } else {
    throw new Error(`Unknown command: ${cmd}`);
  }
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
