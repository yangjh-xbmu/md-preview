import { command } from "./menu.mjs";
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function reviewBrowser(page, evidence) {
  const pair = JSON.parse(await readFile(join(evidence, 'review-pair.json'), 'utf8'));
  const requests = [];
  page.on('request', (request) => {
    if (!request.url().startsWith('https://preview.invalid/assets/')) requests.push(request.url());
  });
  await page.evaluate((pair) => {
    const app = window.previewService;
    app.ReviewSources = async () => ({ ...pair, token: '' });
    app.BeginReview = async () => pair;
    app.EndReview = async (token) => {
      window.ended = token;
    };
    window.publish = (sequence, updated) =>
      window.updatePreview(
        (window.current = {
          sequence,
          filePath: '/README.md',
          html: '<p>讲义</p>',
          review: { epoch: 'doc', revision: 'r1', pending: true, updated },
        }),
      );
    app.LoadMarkdown = async () => ({
      ...window.current,
      sequence: ++window.current.sequence,
      review: { ...window.current.review, updated: false },
    });
    window.publish(110, false);
  }, pair);

  await command(page, '修订');
  const dialog = page.locator('.review-result[data-active="true"]');
  await dialog.waitFor();
  const next = async () => command(page, '下一处');
  await dialog.locator('h1 ins').waitFor();
  await command(page, '清除基线');
  assert.equal(await page.locator('dialog[open]').count(), 1);
  await command(page, '阅读'); // Native Escape must dismiss only the confirmation.
  assert.equal(await page.locator('dialog[open]').count(), 0);
  assert.equal(await dialog.isVisible(), true);
  await next();
  await dialog.locator('strong del').waitFor();
  assert.equal(await dialog.locator('strong del').innerText(), '120');
  assert.equal(await dialog.locator('strong ins').innerText(), '150');
  assert.equal(await dialog.locator('.review-content p').count(), 1);
  await page.evaluate(() => window.publish(111, true));
  await page.getByText('有新版本', { exact: true }).waitFor();
  await command(page, '对照');
  await page.screenshot({ path: join(evidence, 'review-compare.png') });
  assert.equal(await dialog.locator('.review-content strong').count(), 2);
  await command(page, '源码');
  assert.match(await dialog.innerText(), /\*\*120\*\*/);
  await command(page, '排版');
  await command(page, '修订');
  await next();
  await dialog.locator('ul li ins').waitFor();
  await next();
  await dialog.locator('td ins').waitFor();
  assert.equal(await dialog.locator('table').count(), 1);
  assert.equal(await dialog.locator('td:has(ins)').count(), 1);
  await page.screenshot({ path: join(evidence, 'review-table.png') });
  await next();
  await dialog.locator('.katex').last().waitFor();
  await page.screenshot({ path: join(evidence, 'review-math.png') });
  assert.equal(await dialog.locator('.katex').count(), 2);
  assert.equal(await dialog.locator('.katex :is(ins,del)').count(), 0);
  await next();
  await dialog.locator('.md-mermaid svg').nth(1).waitFor();
  await page.screenshot({ path: join(evidence, 'review-diagrams.png') });
  await next();
  await dialog.getByText(/排版相同/).waitFor();
  assert.equal(await dialog.locator('a').count(), 0);
  await command(page, '源码');
  assert.match(await dialog.innerText(), /invalid\/a/);
  assert.match(await dialog.innerText(), /invalid\/b/);
  await command(page, '排版');
  await next();
  await dialog.getByText(/排版相同/).waitFor();
  await next();
  await dialog.locator('pre del').waitFor();
  assert.match(await dialog.locator('pre del').innerText(), /x := 1/);
  await next();
  await dialog.getByText(/表格结构/).waitFor();
  assert.equal(await dialog.locator('table').count(), 2);
  await next();
  assert.equal(await dialog.locator('img').count(), 0);
  await next();
  await dialog.getByText(/公式排版失败/).waitFor();
  assert.equal(await dialog.locator('.katex').count(), 1);
  await next();
  await dialog.locator('.md-mermaid-error').waitFor();
  await dialog.locator('.md-mermaid svg').waitFor();
  await next();
  assert.equal(await dialog.locator('script').count(), 0);
  await next();
  await dialog.locator('.review-content ins').waitFor();
  await next();
  assert.equal(await dialog.locator('table').count(), 2, 'whole tables for inserted rows');
  await dialog.getByText(/表格结构/).waitFor();
  await next();
  assert.equal(
    await dialog
      .locator('pre ins')
      .innerText()
      .then((s) => s.trim()),
    'a(1)',
  );
  await next();
  assert.equal(
    await dialog
      .locator('pre ins')
      .innerText()
      .then((s) => s.trim()),
    'b(2)',
  );
  await next();
  await dialog.locator('.md-mermaid-error').nth(1).waitFor();
  assert.equal(await dialog.locator('a').count(), 0);
  await next();
  assert.deepEqual(await dialog.locator('li').allTextContents(), ['丙']);
  await command(page, '对照');
  assert.deepEqual(await dialog.locator('li').allTextContents(), ['丙']);
  await next();
  assert.equal(await dialog.locator('.review-content del.review-edit').innerText(), '360');
  assert.equal(await dialog.locator('.review-content del:not(.review-edit)').count(), 2);
  await next();
  assert.deepEqual(await dialog.locator('blockquote code').allTextContents(), [
    'unchanged()\n',
    'unchanged()\n',
  ]);
  assert.equal(await dialog.locator('blockquote code :is(del,ins)').count(), 0);
  await next();
  assert.equal(await page.locator('.review-spread p').filter({ hasText: '不变的中间行' }).count(), 2);
  assert.equal(await dialog.locator('[data-selected]').innerText(), '丙');
  await next();
  assert.equal(await dialog.locator('[data-selected]').innerText(), '丁');
  await next();
  assert.match(await dialog.locator('.is-before').innerText(), /段首/);
  assert.match(await dialog.locator('.is-after').innerText(), /段中新句/);
  await command(page, '修订');
  assert.equal(await page.locator('.review-result p').filter({ hasText: '不变的中间行' }).count(), 1);
  await next();
  assert.equal(await page.locator('.review-workspace li').filter({ hasText: '列首' }).count(), 1);
  await command(page, '对照');
  assert.equal(await page.locator('.review-workspace li').filter({ hasText: '列首' }).count(), 2);
  assert.match(await dialog.locator('.is-before').innerText(), /列尾/);
  await next();
  assert.match(await dialog.locator('[data-selected]').innerText(), /源码/);
  await command(page, '源码');
  assert.match(await dialog.innerText(), /a\.md/);
  assert.match(await dialog.innerText(), /b\.md/);
  await command(page, '排版');
  await next();
  assert.equal(await dialog.locator('[data-selected]').innerText(), '乙');
  assert.equal(await page.evaluate(() => window.items['下一处'].enabled), false);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.ended), pair.token);
  assert.equal(await page.locator('.review-workspace section').evaluate((node) => node === document.activeElement), true);
  // Exercise the list gutter with real Goldmark source ranges, including
  // indentation and numbering that differ from the paragraph above it.
  await page.evaluate(pair => {
    const sample = {};
    for (const key of ['baseline', 'shown']) {
      sample[key] = pair[key].split('\n').slice(0, 6).join('\n');
      sample[key + 'Blocks'] = pair[key + 'Blocks'].slice(0, 3).map(b => ({
        ...b, html: b.html.replace('<ul>', '<ol>').replace('</ul>', '</ol>'),
      }));
    }
    window.previewService.ReviewSources = async () => sample;
    window.updatePreview({
      sequence: 200, filePath: '/README.md', version: 'list',
      html: sample.shownBlocks.map(b => b.html).join(''),
      review: { epoch: 'list', pending: true },
    });
  }, pair);
  const markers = page.locator('.review-marker');
  await markers.nth(2).waitFor();
  assert.equal(await markers.count(), 3);
  await markers.nth(1).click();
  await markers.nth(2).click();
  assert.equal(await page.locator('strong del').innerText(), '120');
  assert.equal(await page.locator('ol li del').innerText(), '问卷');
  assert.equal(await page.locator('ol li ins').innerText(), '观察');
  const boxes = await markers.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().toJSON()));
  const item = await page.locator('ol li').last().boundingBox();
  assert.equal(await page.locator('ol li').last().evaluate(li => getComputedStyle(li).listStyleType), 'decimal');
  assert.equal(boxes[1].left, boxes[2].left);
  assert.ok(boxes[2].right <= item.x - 16);
  assert.ok(Math.abs(boxes[2].top - item.y) < 1);
  await page.screenshot({ path: join(evidence, 'review-list-markers.png') });
  await markers.nth(2).click();
  assert.equal(await page.locator('ol li').last().innerText(), '观察');
  const list = JSON.parse(await readFile(join(evidence, 'review-list.json'), 'utf8'));
  await page.evaluate(pair => {
    window.previewService.ReviewSources = async () => pair;
    window.previewService.BeginReview = async () => pair;
    window.updatePreview({
      sequence: 201, filePath: '/README.md', version: 'adjacent',
      html: pair.shownBlocks.map(b => b.html).join(''),
      review: { epoch: 'adjacent', pending: true },
    });
  }, list);
  await page.getByRole('heading', { name: '样本' }).waitFor();
  await markers.first().waitFor();
  const widths = [];
  for (const width of [1280, 800, 390]) {
    await page.setViewportSize({ width, height: 700 });
    const body = await page.locator('.review-reading .markdown-body').boundingBox();
    const toc = await page.locator('.md-preview-toc').boundingBox();
    widths.push(body.width);
    assert.ok(toc.y + toc.height <= body.y || body.x + body.width <= toc.x, 'outline overlaps text');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  console.log('Reading widths', widths, 'adjacent markers', await markers.count());
  assert.ok(widths.every(width => width >= 280), 'reading column collapsed');
  assert.equal(await markers.count(), 2);
  await markers.first().click();
  await markers.last().click();
  assert.deepEqual(await page.locator('ol li del').allTextContents(), ['120', '60']);
  assert.deepEqual(await page.locator('ol li ins').allTextContents(), ['150', '90']);
  await page.screenshot({ path: join(evidence, 'review-adjacent-390.png') });
  await markers.first().click();
  assert.deepEqual(await page.locator('ol li del').allTextContents(), ['60']);
  await command(page, '修订');
  await dialog.waitFor();
  assert.deepEqual(await page.locator('.review-paper del.review-edit').allTextContents(), ['120', '60']);
  await page.setViewportSize({ width: 1280, height: 960 });
  assert.equal(await page.evaluate(() => window.evil), undefined);
  assert.deepEqual(requests, []);
  console.log(
    'PASS rendered review, both layouts, source, isolated formulas and diagrams, no external requests',
  );
}
