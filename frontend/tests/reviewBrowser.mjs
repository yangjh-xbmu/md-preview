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
    const app = window.go.main.App;
    app.ReviewSources = async () => [pair.baseline, pair.shown];
    app.BeginReview = async () => pair;
    app.EndReview = async (token) => {
      window.ended = token;
    };
    window.publish = (sequence, updated) =>
      window.updatePreview(
        (window.current = {
          sequence,
          filePath: '/lecture.md',
          html: '<p>讲义</p>',
          review: { epoch: 'doc', pending: true, updated },
        }),
      );
    app.LoadMarkdown = async () => ({
      ...window.current,
      sequence: ++window.current.sequence,
      review: { ...window.current.review, updated: false },
    });
    window.publish(110, false);
  }, pair);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('28 处变更').click();
  const dialog = page.locator('.review-result[data-active="true"]');
  await dialog.waitFor();
  const next = async () => button('下一处').click();
  await dialog.locator('h1 ins').waitFor();
  await next();
  await dialog.locator('strong del').waitFor();
  assert.equal(await dialog.locator('strong del').innerText(), '120');
  assert.equal(await dialog.locator('strong ins').innerText(), '150');
  assert.equal(await dialog.locator('.review-content p').count(), 1);
  await page.evaluate(() => window.publish(111, true));
  await page.getByText('有新版本', { exact: true }).waitFor();
  await button('对照').click();
  await page.screenshot({ path: join(evidence, 'review-compare.png') });
  assert.equal(await dialog.locator('.review-content strong').count(), 2);
  await button('源码').click();
  assert.match(await dialog.innerText(), /\*\*120\*\*/);
  await button('排版').click();
  await button('修订').click();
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
  await button('源码').click();
  assert.match(await dialog.innerText(), /invalid\/a/);
  assert.match(await dialog.innerText(), /invalid\/b/);
  await button('排版').click();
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
  await button('对照').click();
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
  await button('修订').click();
  assert.equal(await page.locator('.review-result p').filter({ hasText: '不变的中间行' }).count(), 1);
  await next();
  assert.equal(await page.locator('.review-workspace li').filter({ hasText: '列首' }).count(), 1);
  await button('对照').click();
  assert.equal(await page.locator('.review-workspace li').filter({ hasText: '列首' }).count(), 2);
  assert.match(await dialog.locator('.is-before').innerText(), /列尾/);
  await next();
  assert.match(await dialog.locator('[data-selected]').innerText(), /源码/);
  await button('源码').click();
  assert.match(await dialog.innerText(), /a\.md/);
  assert.match(await dialog.innerText(), /b\.md/);
  await button('排版').click();
  await next();
  assert.equal(await dialog.locator('[data-selected]').innerText(), '乙');
  assert.equal(await button('下一处').isDisabled(), true);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.ended), pair.token);
  assert.equal(await button('28 处变更').evaluate((node) => node === document.activeElement), true);
  assert.equal(await page.evaluate(() => window.evil), undefined);
  await lectureReview(page, evidence);
  assert.deepEqual(requests, []);
  console.log(
    'PASS rendered review, both layouts, source, isolated formulas and diagrams, no external requests',
  );
}

async function lectureReview(page, evidence) {
  const pair = JSON.parse(await readFile(join(evidence, 'lecture-pair.json'), 'utf8'));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate((pair) => {
    const app = window.go.main.App;
    const state = { epoch: 'lecture', revision: 'A', pending: true, updated: false };
    let sequence = 200;
    let token = 0;
    let snapshot = pair;
    let frozen;
    const payload = () => ({
      sequence: ++sequence,
      filePath: '/课堂讲义.md',
      version: String(sequence),
      html: snapshot.shownBlocks.map((b) => b.html).join(''),
      review: { ...state },
    });
    app.LoadMarkdown = async () => payload();
    app.ReviewSources = async () => [snapshot.baseline, snapshot.shown];
    app.BeginReview = async () => {
      state.updated = false;
      frozen = { ...snapshot, token: String(++token) };
      return frozen;
    };
    app.EndReview = async () => {};
    window.save = () => {
      const value = String(150 + token);
      snapshot = {
        ...snapshot,
        shown: pair.shown.replace('150', value),
        shownBlocks: pair.shownBlocks.map((b) => ({ ...b, html: b.html.replace('150', value) })),
      };
      state.updated = true;
      window.updatePreview(payload());
    };
    app.MarkReviewed = async (value) => {
      if (!window.tried) {
        window.tried = true;
        throw Error('未保存，请重试');
      }
      if (value !== frozen.token) throw Error('过期');
      window.marked = value;
      snapshot = { ...snapshot, baseline: frozen.shown, baselineBlocks: frozen.shownBlocks };
      state.revision = value;
      state.pending = state.updated;
      state.updated = false;
      return state;
    };
    app.ClearBaseline = async (epoch, revision) => {
      window.cleared = [epoch, revision];
      state.cleared = true;
      state.pending = false;
    };
    window.updatePreview(payload());
  }, pair);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const shot = (name) => page.screenshot({ path: join(evidence, 'review-' + name + '.png') });
  const active = page.locator('.review-result[data-active=true]');
  await button('3 处变更').waitFor();
  await shot('reading');
  await button('3 处变更').click();
  await page.keyboard.press('j');
  await active.getByText('深度访谈').waitFor();
  assert.equal(await page.locator('.review-rail button').count(), 3);
  await page.mouse.move(0, 0);
  await shot('inline');
  await button('对照').click();
  await active.getByText('深度访谈').waitFor();
  assert.equal(await page.locator('.review-spread table').count(), 2);
  await shot('split');
  for (const width of [800, 390]) {
    await page.setViewportSize({ width, height: 780 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.waitForFunction(
      () => document.querySelector('[data-active=true]').getBoundingClientRect().bottom <= innerHeight - 30,
    );
    await shot('split-' + width);
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => window.save());
  await button('修订').click();
  await active.getByText('深度访谈').waitFor();
  await button('查看最新变化').click();
  await button('查看最新变化').waitFor({ state: 'hidden' });
  await active.getByText('151').waitFor();
  await page.evaluate(() => window.save());
  await button('标记已阅').click();
  await page
    .getByRole('alert')
    .getByText(/未保存/)
    .waitFor();
  await button('标记已阅').click();
  await button('1 处变更').waitFor();
  assert.equal(await page.evaluate(() => window.marked), '2');
  await button('修订').click();
  await active.getByText('151').waitFor();
  await active.getByText('152').waitFor();
  await button('标记已阅').click();
  await button('暂无变更').waitFor();
  await button('清除基线').click();
  await button('取消').click();
  assert.equal(await page.evaluate(() => window.cleared), undefined);
  await button('清除基线').click();
  await button('确认清除').click();
  await button('基线已清除').waitFor();
  assert.deepEqual(await page.evaluate(() => window.cleared), ['lecture', '3']);
  console.log('PASS Stitch reading, inline, split, keyboard, latest, retry, mark and clear');
}
