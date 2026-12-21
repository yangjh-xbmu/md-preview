import { command } from "./menu.mjs";
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export const reviewMethods = [
  'LoadMarkdown',
  'ReviewSources',
  'BeginReview',
  'EndReview',
  'MarkReviewed',
  'ClearBaseline',
];

export async function localReview(page, evidence, binary) {
  const steps = JSON.parse(await readFile(join(evidence, 'steps.json'), 'utf8'));
  const go = spawn(binary, ['-test.run=^TestReviewBridge$', '-test.timeout=90s'], {
    env: { ...process.env, MD_PREVIEW_TEST_PIPE: '1' },
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const done = once(go, 'close');
  const output = createInterface({ input: go.stdout })[Symbol.asyncIterator]();
  async function call(method, arg, revision) {
    go.stdin.write(JSON.stringify({ method, arg, revision }) + '\n');
    const line = await output.next();
    if (line.done) throw Error('Go stopped during ' + method);
    const value = JSON.parse(line.value);
    if (value?.failure) throw Error(value.failure);
    return value;
  }

  const button = (name) => page.getByRole('button', { name, exact: true });
  let previous, file, geometry;
  try {
    await page.exposeFunction('reviewCall', (method, ...args) => {
      assert.ok(reviewMethods.includes(method));
      return call(method, ...args);
    });
    await page.setViewportSize({ width: 1280, height: 960 });
    const active = page.locator('.review-result[data-active=true]');
    assert.equal(steps.length, 29);
    for (const step of steps) {
      const { action, name } = step;
      console.log('Checking', name);
      const started = performance.now();
      if (action === 'start') {
        file = await call('start', step.doc);
        await page.goto('https://preview.invalid/?local');
      } else if (action === 'save') {
        await writeFile(file + '.tmp', step.doc, { mode: 0o600 });
        await rename(file + '.tmp', file);
        await page.evaluate((payload) => window.updatePreview(payload), await call('waitForUpdate', step.doc));
      } else if (action === 'resize') {
        for (const width of [390, 800]) {
          await page.setViewportSize({ width, height: 780 });
          await page.waitForFunction(
            () =>
              document.querySelector('[data-active=true]').getBoundingClientRect().bottom <= innerHeight + 1,
          );
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
          await page.screenshot({ path: join(evidence, 'review-split-' + width + '.png') });
        }
      } else if (action.startsWith('key:')) {
        const key = action.slice(4);
        await page.keyboard.press({ escape: 'Escape' }[key] || key);
      } else {
        if (name === 'pending') {
          await call('failNextMark');
          await command(page, action);
          await page.getByRole('alert').waitFor();
          assert.deepEqual((await call('disk')).base, previous);
        }
        if (['确认清除', '取消'].includes(action)) await button(action).click();
        else await command(page, action);
      }

      if (step.button === '确认清除') await button(step.button).waitFor();
      else if (step.button === '暂无变更') {
        await page.waitForFunction(() => window.items?.['阅读']?.checked && !window.items['修订'].enabled && !document.querySelector('.review-indicator')?.textContent);
      } else if (step.button.endsWith('处变更') || step.button === '基线已清除') {
        await page.waitForFunction(label => document.querySelector('.review-indicator')?.textContent === label, step.button);
      } else await page.waitForFunction(label => window.items?.[label]?.enabled, step.button);
      assert.equal(await page.locator('.review-toolbar,.review-rail,.md-floating-menu,.review-shell footer').count(), 0);
      assert.equal(await page.locator('.md-preview-toc .review-indicator').count(), 0);
      const markers = page.locator('.review-marker');
      if (step.button.endsWith('处变更')) {
        assert.equal(await markers.count(), parseInt(step.button), name);
      } else if (step.button === '暂无变更' || step.button === '基线已清除') {
        assert.equal(await markers.count(), 0, name);
      }
      if (name === 'reading') {
        const edits = page.locator('.review-reading del.review-edit');
        assert.equal(await page.locator('.md-preview-toc h2').innerText(), '目录');
        await markers.first().click();
        assert.deepEqual(await edits.allTextContents(), ['120']);
        const gap = await edits.first().evaluate(old =>
          old.nextElementSibling.getBoundingClientRect().left - old.getBoundingClientRect().right);
        assert.ok(Math.abs(gap - 4) < 0.5, 'expected 4px between old and new values, got ' + gap);
        await markers.nth(1).focus();
        await page.keyboard.press('Enter');
        assert.ok((await edits.allTextContents()).join('').includes('问卷调查'));
        await page.screenshot({ path: join(evidence, 'review-expanded.png') });
        await markers.first().click();
        assert.equal(await markers.nth(1).getAttribute('aria-expanded'), 'true');
        await markers.nth(1).click();
        await markers.last().click();
        assert.deepEqual(await edits.allTextContents(), ['3']);
        await markers.last().click();
        assert.equal(await edits.count(), 0);
        assert.equal(await page.evaluate(() => window.items['阅读'].checked), true);
      }
      for (const text of step.text || []) {
        await page
          .getByText(text, { exact: !text.startsWith('第 ') })
          .filter({ visible: true })
          .first()
          .waitFor();
      }
      if (['initial','reading','inline'].includes(name)) {
        const box = await page.locator('.markdown-body:visible').evaluate(node => {
          const h = node.querySelector('h1').getBoundingClientRect();
          return [node.offsetWidth, h.x, h.y + scrollY, getComputedStyle(node).fontSize, getComputedStyle(node).lineHeight];
        });
        geometry ??= box;
        assert.deepEqual(box, [740, 154, geometry[2], '16px', '24px'], name);
      }
      if (action === 'save') {
        const elapsed = Math.ceil(performance.now() - started);
        console.log('Watch to UI', name, elapsed, 'ms');
        assert.ok(elapsed <= 3000, name + ' exceeded 3s from save to UI');
      }
      if (name === 'save1') {
        await markers.first().click();
        assert.equal(await page.locator('.review-reading del.review-edit').innerText(), '120');
      }
      if (name === 'save2') {
        assert.equal(await page.locator('.review-reading del.review-edit').count(), 0);
        await markers.last().click();
        assert.match(await page.locator('.review-reading ins.review-edit').innerText(), /临时段落/);
        assert.equal(await page.getByText('临时段落。', { exact: true }).count(), 1);
      }
      if (name === 'source') assert.ok(await page.evaluate(() => window.items['源码'].checked));
      if (name === 'layout') assert.ok(await page.evaluate(() => window.items['排版'].checked));
      if (name === 'second' || name === 'split' || name === 'return')
        await active.getByText('深度访谈').waitFor();
      if (name === 'second') assert.equal(await page.locator('.review-result[data-active=true]').count(), 1);
      if (name === 'frozen') {
        assert.ok(await page.locator('.review-headings .review-indicator').evaluate(el => {
          const box = el.getBoundingClientRect();
          return box.top >= 0 && box.bottom <= window.innerHeight && el.innerText.includes('有新版本');
        }));
      }
      if (name === 'split') assert.equal(await page.locator('.review-spread table').count(), 2);
      if (name === 'save3') assert.doesNotMatch(await page.locator('body').innerText(), /临时段落/);
      if (name === 'frozen' || name === 'return' || name === 'newer') {
        assert.doesNotMatch(await page.locator('body').innerText(), name === 'newer' ? /155/ : /152/);
      }
      if (name === 'exit')
        assert.ok(await page.locator(".review-workspace section").evaluate((el) => el === document.activeElement));
      if (name === 'cancel') await page.getByRole('dialog').waitFor({ state: 'hidden' });
      if (name === 'latest') assert.equal(await page.evaluate(() => window.items['查看最新变化'].enabled), false);
      if (name === 'return') await page.locator('.review-spread').waitFor({ state: 'hidden' });
      const disk = await call('disk');
      assert.equal(disk.doc, step.doc, name);
      assert.equal(disk.base.source ?? '', step.base, name);
      assert.equal(!!disk.base.cleared, step.base === '', name);
      assert.ok(disk.base.revision);
      if (previous)
        assert.equal(previous.revision === disk.base.revision, previous.source === disk.base.source, name);
      previous = disk.base;
      console.log('Verified', name, 'source and baseline');
      if (['reading', 'second', 'split', 'frozen', 'pending', 'restart', 'cleared'].includes(name)) {
        const path = join(evidence, 'review-' + (name === 'second' ? 'inline' : name));
        await page.screenshot({ path: path + '.png', animations: 'disabled' });
        await writeFile(path + '.yaml', await page.locator('body').ariaSnapshot());
      }
    }
  } catch (error) {
    await page.screenshot({ path: join(evidence, 'local-failure.png') }).catch(() => {});
    throw error;
  } finally {
    go.stdin.end();
    await done;
  }
  assert.equal(go.exitCode, 0);
  console.log('PASS local review:', steps.length, 'steps with React, Go and disk');
}
