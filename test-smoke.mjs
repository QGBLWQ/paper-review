import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getReviewPath,
  readReview,
  addComment,
  replyComment,
  updateComment,
  deleteComment,
} from './lib/store.mjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-review-test-'));
const fakePdf = path.join(tmpDir, 'sample.pdf');
fs.writeFileSync(fakePdf, '%PDF-1.4\n%%EOF\n');

try {
  // 1. Empty read
  const empty = readReview(fakePdf);
  assert.equal(empty.comments.length, 0);

  // 2. Add user comment & AI comment
  const c1 = addComment(fakePdf, {
    author: 'user',
    tag: 'rewrite',
    page: 2,
    kind: 'text',
    quote: 'This achieves optimal results.',
    rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.02 }],
    body: '表述太绝对，改稳妥一点',
  });
  assert.ok(c1.id.startsWith('c_'));
  assert.equal(c1.status, 'open');

  const c2 = addComment(fakePdf, {
    author: 'ai',
    tag: 'issue',
    page: 3,
    quote: 'Table 2 shows...',
    body: '正文数值与 Table 2 不一致，请核对',
  });
  assert.equal(c2.author, 'ai');

  // 3. Reply + resolve
  const { comment: resolved } = replyComment(fakePdf, c1.id, {
    author: 'ai',
    body: '已改为 competitive results',
    resolve: true,
  });
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.replies.length, 1);

  // 4. Reopen + delete
  const reopened = updateComment(fakePdf, c1.id, { status: 'open' });
  assert.equal(reopened.status, 'open');
  deleteComment(fakePdf, c2.id);

  const finalData = readReview(fakePdf);
  assert.equal(finalData.comments.length, 1);
  assert.ok(fs.existsSync(getReviewPath(fakePdf)));
  console.log('PASS: store smoke test (add, reply+resolve, reopen, delete, atomic JSON)');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
