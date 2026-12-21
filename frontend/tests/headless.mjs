import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Override Playwright's npm debug fallbacks before import and keep Chromium local.
process.env.PWDEBUG = '0';
delete process.env.SELENIUM_REMOTE_URL;
const { chromium } = await import('playwright-core');
const evidence = process.argv[2];
const browser = await chromium.launch({ headless: true });
try {
  const { command } = await import("./menu.mjs");
  const { localReview, reviewMethods } = await import("./localReview.mjs");
  const page = await browser.newPage({ reducedMotion: 'reduce', serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Fulfill requests from the local build without opening a port.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://preview.invalid') return route.abort();
    if (url.pathname === '/wails/runtime.js') return route.fulfill({
      contentType: 'text/javascript',
      body: `
        export const Call = { ByName(name, ...args) {
          if (!name.startsWith("main.App.")) throw Error(name);
          return window.previewService[name.slice(9)](...args);
        }};
        window.items = {};
        window.commands = new Set();
        export const Events = {
          async Emit(name, data) {
            if (name !== "menu-state") throw Error(name);
            Object.assign(window.items, JSON.parse(data).items);
          },
          On(name, callback) {
            if (name === "menu-command") {
              window.commands.add(callback);
              return () => window.commands.delete(callback);
            }
            if (name === "update-status-changed") window.updateStatus = data => callback({ data });
            if (name === "markdown-updated") window.updatePreview = data => callback({ data });
            return () => {};
          }, Off() {}
        };
        export const Window = { SetTitle: async title => {window.nativeTitle=title} };
        export const Application = {}, Browser = {}, Clipboard = {};
      `,
    });
    if (url.pathname === '/') return route.fulfill({ path: 'dist/index.html' });
    if (!/^\/assets\/[\w.-]+\.(js|css)$/.test(url.pathname)) return route.abort();
    return route.fulfill({ path: 'dist' + url.pathname });
  });
  await page.addInitScript((methods) => {
    const demo = { filePath: '/Wiki-Demo.md', html: '<h1>Wiki 演示</h1><a href="README.md">README</a>' };
    const readme = { filePath: '/README.md', html: '<h1>md-preview</h1>' };
    let sequence = 0;
    window.previewService = {
      LoadMarkdown: async () => {
        if (location.search === '?slow') await new Promise(resolve => { window.finishLoad = resolve; });
        return { ...demo, sequence: ++sequence };
      },
      ResolveWikiLink: async href => href === 'README.md' ? readme.filePath : '',
      SetFile: async path => {
        if (window.failSwitch) return { sequence: 0, filePath: path, error: 'Cannot read target' };
        if (path === demo.filePath) {
          const result = { ...demo, sequence: ++sequence };
          if (window.failPoll) {
            window.updatePreview({ sequence: ++sequence, filePath: path, error: 'Poll failed' });
            window.recover = () => window.updatePreview({ ...demo, sequence: ++sequence });
          } else {
            window.updatePreview({ ...demo, sequence: ++sequence, html: '<h1>Wiki 更新</h1>' });
          }
          return result;
        }
        if (path === readme.filePath) return { ...readme, sequence: ++sequence };
        throw new Error('Unexpected path: ' + path);
      },
      SetTheme: async theme => theme,
      GetUpdateSettings: async () => ({ autoUpdateEnabled: false }),
      GetUpdateStatus: async () => ({ state: 'idle', autoUpdateEnabled: false }),
    };
    if (location.search === '?local') {
      const app = window.previewService;
      for (const method of methods) {
        app[method] = (...args) => window.reviewCall(method, ...args);
      }
    }
  }, reviewMethods);
  await page.goto('https://preview.invalid/');

  const heading = name => page.getByRole('heading', { name, exact: true }).waitFor();
  const capture = name => page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
  await heading('Wiki 演示');
  assert.ok(await page.evaluate(() =>
    !!document.elementFromPoint(100, 100)?.closest('[data-file-drop-target]')
  ), 'Wails must accept file drops on the document');
  assert.equal(await page.locator('.md-floating-menu, [role=menu]').count(), 0);
  await page.evaluate(() => Object.defineProperty(navigator,'platform',{value:'MacIntel', configurable:true}));
  await page.keyboard.press('Control+t');
  await page.locator('.md-preview-toc').waitFor({state:'hidden'});
  await page.keyboard.press('Control+t');
  await page.locator('.md-preview-toc').waitFor();
  await page.keyboard.press('Meta+t');
  await page.evaluate(() => Object.defineProperty(navigator,'platform',{value:'Win32'}));
  await page.keyboard.press('Control+t');
  assert.equal(await page.locator('.md-preview-toc').count(), 1);
  await command(page, '目录');
  assert.equal(await page.locator('.md-preview-toc').count(), 0);
  await command(page, '目录');
  await page.evaluate(() => window.updateStatus({ state: 'downloading', message: '正在下载新版' }));
  await page.getByText('正在下载新版').waitFor({timeout: 2000});
  assert.equal(await page.evaluate(() => window.items['检查更新'].enabled), false);
  await page.evaluate(() => window.updateStatus({ state: 'failed', message: '校验失败' }));
  await page.getByText(/校验失败/).waitFor();
  await page.evaluate(() => {
    window.previewService.CheckForUpdates = async () => ({state: 'ready', message: '新版已下载'});
    window.previewService.InstallStagedUpdate = async () => ({state: 'installing', message: '正在安装'});
  });
  await command(page, '检查更新');
  await page.getByText('新版已下载').waitFor();
  await command(page, '重启安装');
  await page.getByText('正在安装').waitFor();
  assert.equal(await page.evaluate(() => window.items['重启安装'].enabled), false);
  await page.evaluate(() => window.updateStatus({ state: 'idle' }));
  const themes = ['Dark', 'Sepia', 'Light'];
  for (const name of themes) {
    await command(page, name);
    assert.deepEqual(await page.evaluate(names => names.filter(n => window.items[n].checked), themes), [name]);
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'github-' + name.toLowerCase());
    await writeFile(join(evidence, 'ui-' + name + '.yaml'), await page.locator('body').ariaSnapshot());
    await capture('ui-' + name);
  }
  await page.getByRole('link', { name: 'README', exact: true }).click();
  await heading('md-preview');
  await capture('ui-readme');
  await page.evaluate(() => { window.failSwitch = true; });
  await page.keyboard.press('Alt+ArrowLeft');
  await page.getByText('Cannot read target', { exact: true }).first().waitFor();
  await heading('md-preview');
  await page.evaluate(() => { window.failSwitch = false; });
  await page.keyboard.press('Alt+ArrowLeft');
  await heading('Wiki 更新');
  assert.equal(await page.getByText('Cannot read target', { exact: true }).count(), 0);
  await page.keyboard.press('Alt+ArrowRight');
  await heading('md-preview');
  await page.evaluate(() => { window.failPoll = true; });
  await page.keyboard.press('Alt+ArrowLeft');
  await page.getByText('Poll failed', { exact: true }).waitFor();
  await page.evaluate(() => window.recover());
  await heading('Wiki 演示');
  await page.keyboard.press('Alt+ArrowRight');
  await heading('md-preview');
  await page.evaluate(() => {
    window.updatePreview({ sequence: 1, filePath: '/stale.md', html: '<h1>Stale</h1>' });
    window.updatePreview({ sequence: 100, filePath: '/README.md', error: 'Read failed' });
  });
  await page.getByText('Read failed', { exact: true }).waitFor();
  await heading('md-preview');
  await page.evaluate(() => window.updatePreview({
    sequence: 101, filePath: '/README.md', html: '<h1>Recovered</h1>',
  }));
  await heading('Recovered');
  assert.equal(await page.getByText('Read failed', { exact: true }).count(), 0);
  await page.evaluate(() => window.updatePreview({
    sequence: 102, filePath: '/README.md', html: '<h1>Still readable</h1>',
    review: { error: 'Damaged baseline' },
  }));
  await heading('Still readable');
  await page.getByRole('alert').filter({ hasText: 'Damaged baseline' }).waitFor();
  const { reviewBrowser } = await import("./reviewBrowser.mjs");
  await reviewBrowser(page, evidence);
  await page.goto('https://preview.invalid/?slow');
  await page.getByText('Backend did not respond', { exact: false }).waitFor();
  await page.evaluate(() => window.finishLoad());
  await heading('Wiki 演示');
  await localReview(page, evidence, process.argv[3]);
  assert.deepEqual(errors, []);
  console.log('PASS: three themes, Escape, Wiki navigation, failed back and retry, out-of-order updates, read recovery, baseline error and late initial load');
} finally {
  await browser.close();
}
