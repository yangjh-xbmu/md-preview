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
  const page = await browser.newPage({ reducedMotion: 'reduce', serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Fulfill requests from the local build without opening a port.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://preview.invalid') return route.abort();
    if (url.pathname === '/') return route.fulfill({ path: 'dist/index.html' });
    if (!/^\/assets\/[\w.-]+\.(js|css)$/.test(url.pathname)) return route.abort();
    return route.fulfill({ path: 'dist' + url.pathname });
  });
  await page.addInitScript(() => {
    const demo = { filePath: '/Wiki-Demo.md', html: '<h1>Wiki 演示</h1><a href="README.md">README</a>' };
    const readme = { filePath: '/README.md', html: '<h1>md-preview</h1>' };
    window.runtime = {
      EventsOnMultiple() {}, EventsOff() {}, OnFileDrop() {}, OnFileDropOff() {},
      WindowIsFullscreen: async () => false,
    };
    window.go = { main: { App: {
      LoadMarkdown: async () => demo,
      ResolveWikiLink: async href => href === 'README.md' ? readme.filePath : '',
      SetFile: async path => {
        if (path === demo.filePath) return demo;
        if (path === readme.filePath) return readme;
        throw new Error('Unexpected path: ' + path);
      },
      SetTheme: async theme => theme,
      GetUpdateSettings: async () => ({ autoUpdateEnabled: false }),
      GetUpdateStatus: async () => ({ state: 'idle', autoUpdateEnabled: false }),
    } } };
  });
  await page.goto('https://preview.invalid/');
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  const heading = name => page.getByRole('heading', { name, exact: true }).waitFor();
  const capture = name => page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
  await heading('Wiki 演示');
  await menu.click();
  for (const name of ['Dark', 'Sepia', 'Light']) {
    await page.getByRole('menuitemradio', { name, exact: true }).click();
    await page.getByRole('menu').waitFor({ state: 'hidden' });
    await menu.click();
    const choices = page.getByRole('menuitemradio');
    assert.equal(await choices.count(), 3);
    const selected = page.getByRole('menuitemradio', { checked: true });
    assert.deepEqual(await selected.allTextContents(), [name]);
    assert.equal(await page.getByRole('menuitemradio', { checked: false }).count(), 2);
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'github-' + name.toLowerCase());
    await writeFile(join(evidence, 'ui-' + name + '.yaml'), await page.getByRole('menu').ariaSnapshot());
    await capture('ui-' + name);
  }
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'hidden' });
  await page.getByRole('link', { name: 'README', exact: true }).click();
  await heading('md-preview');
  await capture('ui-readme');
  await page.keyboard.press('Alt+ArrowLeft');
  await heading('Wiki 演示');
  assert.deepEqual(errors, []);
  console.log('PASS: three themes, Escape, Wiki navigation and back');
} finally {
  await browser.close();
}
