import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Keep Chromium strictly local and headless.
process.env.PWDEBUG = '0';
delete process.env.SELENIUM_REMOTE_URL;
const { chromium } = await import('playwright-core');

const evidence = process.argv[2] || await mkdtemp(join(tmpdir(), 'md-preview-tabs-'));

export async function runTabsTests(browser, outDir) {
  const { command } = await import('./menu.mjs');
  const page = await browser.newPage({ reducedMotion: 'reduce', serviceWorkers: 'block', viewport: { width: 1280, height: 840 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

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
        window.listeners = {};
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
            (window.listeners[name] ||= new Set()).add(callback);
            return () => window.listeners[name]?.delete(callback);
          },
          Off(name) { delete window.listeners[name]; }
        };
        window.emitEvent = (name, data) => {
          for (const cb of [...(window.listeners[name] || [])]) cb({ data });
        };
        export const Window = {
          SetTitle: async title => { window.nativeTitle = title; },
          Close: async () => { window.closeCount = (window.closeCount || 0) + 1; },
          IsFullscreen: async () => false,
          Fullscreen: () => {},
          UnFullscreen: () => {},
        };
        export const Application = { Quit: () => { window.quitCount = (window.quitCount || 0) + 1; } };
        export const Browser = { OpenURL: () => {} };
        export const Clipboard = { SetText: async () => {} };
      `,
    });
    if (url.pathname === '/') return route.fulfill({ path: 'dist/index.html' });
    if (!/^\/assets\/[\w.-]+\.(js|css|png)$/.test(url.pathname)) return route.abort();
    return route.fulfill({ path: 'dist' + url.pathname });
  });

  await page.addInitScript(() => {
    const longBody = Array.from({ length: 24 }, (_, i) => `<p>段落 ${i + 1}：用于滚动位置测试。</p>`).join('') +
      '<h2 id="mid-section">中段标题</h2>' +
      Array.from({ length: 36 }, (_, i) => `<p>段落 ${i + 25}：用于滚动位置测试。</p>`).join('');
    const wideTable = '<table><thead><tr>' + Array.from({ length: 14 }, (_, i) => `<th>很宽的数据列标题 ${i + 1}</th>`).join('') +
      '</tr></thead><tbody><tr>' + Array.from({ length: 14 }, (_, i) => `<td>长内容长内容长内容长内容 ${i + 1}</td>`).join('') + '</tr></tbody></table>';
    const widePre = '<pre><code>' + 'wide_code_without_spaces_'.repeat(12) + '</code></pre>';
    const alphaBody = Array.from({ length: 18 }, (_, i) => `<p>段落 ${i + 1}：用于滚动位置测试。</p>`).join('') +
      '<p><a href="sub.md">子页</a></p>' +
      '<h2 id="alpha-mid">Alpha 中段标题</h2>' + wideTable + widePre +
      Array.from({ length: 42 }, (_, i) => `<p>段落 ${i + 19}：用于滚动位置测试。</p>`).join('');
    const docs = {
      '/docs/a/alpha.md': { title: 'Alpha 初始', html: '<h1>Alpha 初始</h1>' + alphaBody },
      '/docs/a/sub.md': { title: 'Alpha 子页', html: '<h1>Alpha 子页</h1>' + longBody },
      '/docs/b/beta.md': { title: 'Beta 初始', html: '<h1>Beta 初始</h1>' + longBody },
      '/docs/dir1/README.md': { title: '目录一 README', html: '<h1>目录一 README</h1>' },
      '/docs/dir2/README.md': { title: '目录二 README', html: '<h1>目录二 README</h1>' },
      '/docs/c/gamma.md': { title: 'Gamma', html: '<h1>Gamma</h1>' },
      '/docs/review-a.md': {
        title: '审阅文档 A',
        html: '<h1>审阅文档 A</h1>' + longBody,
        review: { epoch: 'epoch-a', revision: 'rev-a', pending: true },
      },
      '/docs/review-b.md': {
        title: '审阅文档 B',
        html: '<h1>审阅文档 B</h1><p>正文 B</p>',
        review: { epoch: 'epoch-b', revision: 'rev-b', pending: false },
      },
    };
    let seq = 0;
    let current = (location.search === '?empty' || location.search === '?race-empty') ? '' : '/docs/a/alpha.md';
    if (location.search === '?review') current = '/docs/review-a.md';
    const nextFile = () => window.pickerQueue?.shift() ?? '';
    const render = path => {
      const doc = docs[path];
      if (!doc) return { sequence: 0, filePath: path, error: `file does not exist: ${path}` };
      return {
        sequence: ++seq,
        filePath: path,
        html: doc.html,
        version: `${path}-v${doc.ver || 1}`,
        renderedAt: new Date().toISOString(),
        review: doc.review,
      };
    };
    const makeGate = () => {
      let resolve;
      const promise = new Promise(r => { resolve = r; });
      return { promise, resolve };
    };
    window.tabTest = {
      docs,
      setDoc(path, html, ver) {
        docs[path] = { ...docs[path], html, ver };
      },
      getActiveBackendPath: () => current,
      longBody,
      emitUpdate(path, html, customSeq) {
        const s = customSeq ?? ++seq;
        window.emitEvent('markdown-updated', {
          sequence: s,
          filePath: path,
          html,
          version: `${path}-ev-${s}`,
          renderedAt: new Date().toISOString(),
        });
      },
      drop(paths) { window.emitEvent('files-dropped', paths); },
      holdLoad() {
        const gate = makeGate();
        window.loadGate = gate;
        return gate;
      },
      holdSetFileAfterBackendSwitch() {
        window.setFileAfterSwitchGate = makeGate();
        window.setFileBackendSwitched = false;
      },
      releaseSetFile() {
        window.setFileAfterSwitchGate?.resolve();
        window.setFileAfterSwitchGate = null;
      },
      holdOpenDialog() {
        window.openDialogGate = makeGate();
      },
      releaseOpenDialog() {
        window.openDialogGate?.resolve();
        window.openDialogGate = null;
      },
      emitReadyUpdate() {
        window.emitEvent('update-status-changed', {
          sequence: 99,
          state: 'ready',
          currentVersion: '0.2.1',
          latestVersion: '0.9.0',
          notes: 'test',
          progress: 100,
          message: '新版已就绪',
          checkedAt: new Date().toISOString(),
        });
      },
    };
    if (location.hash === '#missing-beta') window.failPaths = ['/docs/b/beta.md'];
    if (location.hash === '#missing-all') window.failPaths = Object.keys(docs);
    window.setFileCalls = [];
    window.exportCalls = 0;
    window.printCalls = 0;
    window.wikiCalls = 0;
    window.installCalls = 0;
    window.previewService = {
      LoadMarkdown: async () => {
        if (location.search === '?race-file' || location.search === '?race-empty') {
          const initialSeq = ++seq;
          await new Promise(resolve => { window.releaseInitialLoad = resolve; });
          if (!current) {
            return { sequence: initialSeq, filePath: '', error: 'No Markdown file path configured. Run with md-preview <file.md>.' };
          }
          return {
            sequence: initialSeq,
            filePath: current,
            html: docs[current]?.html || '<h1>Alpha 旧响应</h1>',
            version: `${current}-initial`,
            renderedAt: new Date().toISOString(),
          };
        }
        if (!current) return { sequence: ++seq, filePath: '', error: 'No Markdown file path configured. Run with md-preview <file.md>.' };
        return render(current);
      },
      SetFile: async path => {
        window.setFileCalls.push(path);
        const normalized = path.trim();
        if (window.setFileDelayMs) await new Promise(r => setTimeout(r, window.setFileDelayMs));
        if (window.failPaths?.includes(normalized)) {
          if (window.setFileAfterSwitchGate) {
            window.setFileBackendSwitched = true;
            await window.setFileAfterSwitchGate.promise;
          }
          return { sequence: window.errorWithSeq ? ++seq : 0, filePath: normalized, error: `cannot read file: ${normalized}` };
        }
        if (!normalized.endsWith('.md') && !normalized.endsWith('.markdown')) {
          return { sequence: 0, filePath: normalized, error: `unsupported file extension for ${normalized}` };
        }
        if (!docs[normalized]) {
          return { sequence: 0, filePath: normalized, error: `file does not exist: ${normalized}` };
        }
        current = normalized;
        const result = render(normalized);
        if (window.setFileAfterSwitchGate) {
          window.setFileBackendSwitched = true;
          await window.setFileAfterSwitchGate.promise;
        }
        if (window.earlyEventOnSetFile) {
          const hook = window.earlyEventOnSetFile;
          window.earlyEventOnSetFile = null;
          window.emitEvent('markdown-updated', hook(result, () => ++seq));
        }
        return result;
      },
      OpenMarkdownFile: async () => {
        if (window.openDialogGate) await window.openDialogGate.promise;
        const picked = nextFile();
        if (!picked) {
          if (!current) return { sequence: 0, filePath: '', error: '' };
          return render(current);
        }
        return window.previewService.SetFile(picked);
      },
      ResolveWikiLink: async href => {
        window.wikiCalls++;
        if (href === 'sub.md' && current === '/docs/a/alpha.md') return '/docs/a/sub.md';
        return '';
      },
      SetTheme: async theme => theme,
      GetUpdateSettings: async () => ({ autoUpdateEnabled: true, installOnExit: true }),
      GetUpdateStatus: async () => ({ state: 'idle' }),
      GetUpdateResume: async () => '',
      InstallStagedUpdate: async resume => { window.installCalls++; window.lastInstallResume = JSON.parse(resume); return { state: 'installing', message: '正在安装' }; },
      ReviewSources: async () => ({ baseline: '# 审阅文档 A\n\n旧 A', shown: '# 审阅文档 A\n\n正文 A', token: '', baselineHeadings: [], shownHeadings: [], baselineBlocks: [], shownBlocks: [] }),
      BeginReview: async () => {
        const blocks = Array.from({ length: 30 }, (_, i) => ({
          id: `b${i + 1}`,
          text: `旧段落 ${i + 1}`,
          html: `<p style="min-height:48px">旧段落 ${i + 1}</p>`,
          line: i + 1,
        }));
        const shown = Array.from({ length: 30 }, (_, i) => ({
          id: `s${i + 1}`,
          text: `新段落 ${i + 1}`,
          html: `<p style="min-height:48px">新段落 ${i + 1}</p>`,
          line: i + 1,
        }));
        return { baseline: blocks.map(b => b.text).join('\n\n'), shown: shown.map(b => b.text).join('\n\n'), token: 'tok-a', baselineHeadings: [], shownHeadings: [], baselineBlocks: blocks, shownBlocks: shown };
      },
      EndReview: async () => {},
      ClearBaseline: async () => {},
      MarkReviewed: async () => ({ epoch: 'epoch-a', revision: 'rev-a', pending: false }),
      ExportHTMLWithDialog: async () => { window.exportCalls++; window.lastExportPath = current; return '/tmp/out.html'; },
      PrintPreview: () => { window.printCalls++; window.lastPrintPath = current; },
    };
  });


  const readActiveCloseMetrics = () => page.evaluate(() => {
    const active = document.querySelector('.md-tab.is-active');
    const close = active?.querySelector('.md-tab-close');
    const list = document.querySelector('.md-tab-list');
    const actions = document.querySelector('.md-tab-actions');
    if (!active || !close || !list) return { exists: false };
    const activeRect = active.getBoundingClientRect();
    const closeRect = close.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    const actionsRect = actions?.getBoundingClientRect();
    const x = closeRect.left + closeRect.width / 2;
    const y = closeRect.top + closeRect.height / 2;
    const hit = document.elementFromPoint(x, y);
    return {
      exists: true,
      activeLeft: activeRect.left,
      activeRight: activeRect.right,
      closeLeft: closeRect.left,
      closeRight: closeRect.right,
      closeWidth: closeRect.width,
      closeHeight: closeRect.height,
      listLeft: listRect.left,
      listRight: listRect.right,
      viewportWidth: window.innerWidth,
      hitClose: hit === close || close.contains(hit),
      overlapsActions: !!actionsRect && closeRect.right > actionsRect.left + 0.5,
      closeWithinList: closeRect.left >= listRect.left - 0.5 && closeRect.right <= listRect.right + 0.5,
      activeWithinList: activeRect.left >= listRect.left - 0.5 && activeRect.right <= listRect.right + 0.5,
      closeInsideActive: closeRect.left >= activeRect.left - 0.5 && closeRect.right <= activeRect.right + 0.5,
    };
  });

  const assertActiveCloseUsable = async context => {
    const metrics = await readActiveCloseMetrics();
    assert.equal(metrics.exists, true, `${context}: active tab close button must exist`);
    assert.equal(metrics.activeWithinList, true, `${context}: complete active tab must stay inside tab strip: ${JSON.stringify(metrics)}`);
    assert.equal(metrics.closeWithinList, true, `${context}: close button must stay inside tab strip: ${JSON.stringify(metrics)}`);
    assert.equal(metrics.closeInsideActive, true, `${context}: close button must stay inside active tab: ${JSON.stringify(metrics)}`);
    assert.equal(metrics.overlapsActions, false, `${context}: close button must not overlap fixed actions: ${JSON.stringify(metrics)}`);
    assert.ok(metrics.closeWidth >= 24 && metrics.closeHeight >= 24, `${context}: close hit area must be at least 24px: ${JSON.stringify(metrics)}`);
    assert.equal(metrics.hitClose, true, `${context}: close center must hit the real close button: ${JSON.stringify(metrics)}`);
  };

  const clickActiveCloseByCoordinates = async () => {
    const point = await page.evaluate(() => {
      const close = document.querySelector('.md-tab.is-active .md-tab-close');
      const rect = close.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    await page.mouse.click(point.x, point.y);
  };

  // --- Empty launch + cancel + path input ---
  await page.goto('https://preview.invalid/?empty');
  await page.getByRole('button', { name: '打开文件' }).waitFor();
  assert.equal(await page.getByRole('alert').count(), 0, 'empty launch must not show error alert');
  await page.evaluate(() => { window.pickerQueue = ['']; });
  await page.getByRole('button', { name: '打开文件' }).click();
  await page.waitForTimeout(100);
  assert.equal(await page.getByRole('alert').count(), 0, 'cancelling open on empty launch must not show error');
  assert.equal(await page.getByRole('tab').count(), 0);

  // Path input invalid then valid
  const emptyPathInput = page.getByRole('textbox', { name: 'Markdown 文件路径' });
  await emptyPathInput.fill('/missing.md');
  await page.getByRole('button', { name: '打开路径' }).click();
  await page.getByRole('alert').filter({ hasText: 'file does not exist' }).waitFor();
  await emptyPathInput.fill('/docs/a/alpha.md');
  await page.getByRole('button', { name: '打开路径' }).click();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 1);
  console.log('PASS empty launch, cancel, path input');

  // --- US1: Open via menu/button/path, duplicate dedup, batch drop ---
  await page.evaluate(() => { window.pickerQueue = ['/docs/b/beta.md']; });
  await command(page, '打开');
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 2, 'opening B must keep A and add B');

  // Recreate the entire app with a fresh backend and the same origin storage.
  const sessionPaths = () => page.getByRole('tab').evaluateAll(tabs => tabs.map(tab => tab.title));
  const alphaPath = '/docs/a/alpha.md';
  const betaPath = '/docs/b/beta.md';
  await page.evaluate(() => { window.pickerQueue = ['/docs/c/gamma.md']; });
  await command(page, '打开');
  await page.getByRole('heading', { name: 'Gamma' }).waitFor();
  await clickActiveCloseByCoordinates();
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  await page.getByRole('tab').first().click();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  await page.reload();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  assert.deepEqual(await sessionPaths(), [alphaPath, betaPath]);
  assert.equal(await page.getByRole('tab', { selected: true }).getAttribute('title'), alphaPath);
  assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes('Alpha 初始'));
  await page.getByRole('tab').last().click();
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  await page.goto('https://preview.invalid/?empty#missing-beta');
  await page.reload();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  assert.deepEqual(await sessionPaths(), [alphaPath]);
  assert.equal(await page.getByRole('alert').count(), 0);
  await page.goto('https://preview.invalid/?empty#missing-all');
  await page.reload();
  await page.getByRole('button', { name: '打开文件' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 0);
  assert.equal(await page.getByRole('alert').count(), 0);
  await page.evaluate(() => { window.failPaths = []; window.pickerQueue = ['/docs/b/beta.md']; });
  await page.getByRole('button', { name: '打开文件' }).click();
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  await page.goto('https://preview.invalid/');
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  assert.deepEqual(await sessionPaths(), [alphaPath], 'explicit launch takes precedence');
  await clickActiveCloseByCoordinates();
  await page.waitForFunction(() => window.closeCount === 1);
  await page.goto('https://preview.invalid/?empty');
  await page.getByRole('button', { name: '打开文件' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 0, 'last closed tab must stay closed');
  console.log('PASS session restart, order, active tab, missing files, explicit launch, close last');

  await page.goto('https://preview.invalid/');
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  await page.evaluate(() => { window.pickerQueue = ['/docs/b/beta.md']; });
  await command(page, '打开');
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();

  // Inline path input toggle: invalid keeps draft, Escape closes, valid opens/activates
  await page.getByRole('button', { name: '输入路径打开' }).click();
  const barPathInput = page.getByRole('textbox', { name: 'Markdown 文件路径' });
  await barPathInput.fill('/bad-path.md');
  await page.getByRole('button', { name: '打开路径' }).click();
  await page.getByRole('alert').filter({ hasText: 'file does not exist' }).waitFor();
  assert.equal(await barPathInput.inputValue(), '/bad-path.md', 'invalid path keeps draft');
  await barPathInput.press('Escape');
  await barPathInput.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '输入路径打开' }).click();
  await barPathInput.fill('/docs/c/gamma.md');
  await page.getByRole('button', { name: '打开路径' }).click();
  await page.getByRole('heading', { name: 'Gamma' }).waitFor();
  await barPathInput.waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('tab').count(), 3);
  await page.getByRole('button', { name: '关闭 gamma.md' }).click();
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 2);

  // Re-open duplicate path should activate existing tab without creating a 3rd tab
  await page.evaluate(() => { window.pickerQueue = ['/docs/a/alpha.md']; });
  await page.getByRole('button', { name: '打开文件' }).click();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 2, 'duplicate path must reuse existing tab');

  // Cancel when file open preserves active tab
  await page.evaluate(() => { window.pickerQueue = ['']; });
  await command(page, '打开');
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 2);

  // Batch drop with invalid file in the middle: last successful file activates
  await page.evaluate(() => {
    window.tabTest.drop(['/docs/dir1/README.md', '/invalid.txt', '/docs/dir2/README.md']);
  });
  await page.getByRole('heading', { name: '目录二 README' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 4);
  const titles = await page.getByRole('tab').evaluateAll(els => els.map(el => el.getAttribute('title')));
  assert.ok(titles.includes('/docs/dir1/README.md') && titles.includes('/docs/dir2/README.md'), 'same basename tabs distinguishable by full path title');
  const labels = await page.getByRole('tab').allTextContents();
  assert.notEqual(labels[2], labels[3], 'same basename tabs show distinguishing labels');
  console.log('PASS US1 open, dedup, cancel, batch drop, duplicate basenames');

  const longPaths = Array.from({ length: 10 }, (_, i) =>
    `/docs/long/这是一份文件名特别特别长的Markdown设计审阅文档-${String(i + 1).padStart(3, '0')}.md`);
  const openLongDocuments = async (width, count) => {
    await page.setViewportSize({ width, height: 840 });
    await page.goto('https://preview.invalid/');
    await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
    await page.evaluate(paths => {
      paths.forEach((path, index) => {
        window.tabTest.docs[path] = {
          title: `长文档 ${index + 1}`,
          html: `<h1>长文档 ${index + 1}</h1><p>长文件名正文</p>`,
        };
      });
      window.pickerQueue = paths;
    }, longPaths.slice(0, count));
    for (let i = 0; i < count; i++) {
      await page.getByRole('button', { name: '打开文件' }).first().click();
      await page.getByRole('heading', { name: `长文档 ${i + 1}` }).waitFor();
    }
    assert.equal(await page.getByRole('tab').count(), count + 1);
  };

  await openLongDocuments(800, 3);
  await assertActiveCloseUsable('800px third long tab');
  assert.equal(await page.locator('.md-tab.is-active svg.md-tab-file-icon').count(), 1, 'active tab must include inline file icon');
  await clickActiveCloseByCoordinates();
  await page.getByRole('heading', { name: '长文档 2' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 3, 'coordinate click on visible close must close only the third long tab');

  await openLongDocuments(1280, 10);
  await assertActiveCloseUsable('1280px tenth long tab');
  await page.setViewportSize({ width: 800, height: 840 });
  await page.waitForTimeout(80);
  await assertActiveCloseUsable('after narrowing to 800px');
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.waitForTimeout(80);
  await assertActiveCloseUsable('after restoring 1280px');
  await page.setViewportSize({ width: 390, height: 840 });
  await page.waitForTimeout(80);
  await assertActiveCloseUsable('390px tenth long tab');
  const narrowLabelMetrics = await page.locator('.md-tab').evaluateAll(tabs => tabs.map(tab => {
    const button = tab.querySelector('.md-tab-button');
    const label = tab.querySelector('.md-tab-label');
    const buttonStyle = getComputedStyle(button);
    const buttonRect = button.getBoundingClientRect();
    const labelRect = label.getBoundingClientRect();
    return {
      title: tab.getAttribute('title'),
      availableWidth: buttonRect.right - parseFloat(buttonStyle.paddingRight) - labelRect.left,
    };
  }));
  assert.ok(narrowLabelMetrics.every(item => item.availableWidth >= 65), `every tab label must keep at least 65px available width at 390px: ${JSON.stringify(narrowLabelMetrics)}`);
  const tabCountBeforeReopen = await page.getByRole('tab').count();
  await page.waitForTimeout(80);
  const reopenCallsBefore = await page.evaluate(currentPath => {
    const list = document.querySelector('.md-tab-list');
    list.scrollLeft = 0;
    window.pickerQueue = [currentPath];
    return window.setFileCalls.length;
  }, longPaths[9]);
  const scrolledAwayMetrics = await readActiveCloseMetrics();
  assert.equal(scrolledAwayMetrics.closeWithinList, false, `manual scrollLeft=0 must hide the tenth active close button before reopening: ${JSON.stringify(scrolledAwayMetrics)}`);
  await page.getByRole('button', { name: '打开文件' }).first().click();
  await page.waitForFunction(
    prev => window.setFileCalls.length > prev && (document.querySelector('.md-tab-list')?.scrollLeft ?? 0) > 0,
    reopenCallsBefore,
  );
  await assertActiveCloseUsable('390px tenth long tab after reopening active document');
  assert.equal(await page.getByRole('tab').count(), tabCountBeforeReopen, 'reopening the active document must not add a tab');
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.waitForTimeout(80);
  await clickActiveCloseByCoordinates();
  await page.getByRole('heading', { name: '长文档 9' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 10, 'coordinate click on visible close must close only the tenth long tab');
  await assertActiveCloseUsable('newly activated neighbor after close');

  const chromeMetrics = await page.evaluate(() => {
    const shell = document.querySelector('.md-tabbar-shell');
    const bar = document.querySelector('.md-tabbar');
    const active = document.querySelector('.md-tab.is-active');
    const activeButton = active?.querySelector('.md-tab-button');
    const shellRect = shell.getBoundingClientRect();
    const activeStyle = getComputedStyle(active);
    const accent = getComputedStyle(active, '::before');
    return {
      shellLeft: shellRect.left,
      shellRight: shellRect.right,
      shellTop: shellRect.top,
      shellHeight: shellRect.height,
      viewportWidth: window.innerWidth,
      shellPosition: getComputedStyle(shell).position,
      barBackground: getComputedStyle(bar).backgroundColor,
      activeBackground: activeStyle.backgroundColor,
      activeRadius: activeStyle.borderRadius,
      accentHeight: accent.height,
      accentColor: accent.backgroundColor,
      fontSize: getComputedStyle(activeButton).fontSize,
    };
  });
  assert.equal(chromeMetrics.shellPosition, 'sticky');
  assert.equal(chromeMetrics.shellTop, 0, 'tab strip must be flush with the top of the window');
  assert.equal(chromeMetrics.shellLeft, 0, 'tab strip must span the full window width');
  assert.equal(chromeMetrics.shellRight, chromeMetrics.viewportWidth, 'tab strip must span the full window width');
  assert.ok(Math.abs(chromeMetrics.shellHeight - 36) <= 1, `tab strip must be 36px high: ${JSON.stringify(chromeMetrics)}`);
  assert.equal(chromeMetrics.barBackground, 'rgb(243, 243, 252)', 'light tab strip must use #f3f3fc');
  assert.equal(chromeMetrics.activeBackground, 'rgb(255, 255, 255)', 'active light tab must connect to the white reading surface');
  assert.equal(chromeMetrics.accentColor, 'rgb(0, 75, 163)', 'active tab must use the #004ba3 top accent');
  assert.equal(parseFloat(chromeMetrics.accentHeight), 2, 'active tab accent must be 2px high');
  assert.equal(chromeMetrics.fontSize, '13px', 'tab label must use 13px type');
  assert.equal(chromeMetrics.activeRadius, '0px', 'tabs must be rectangular');

  await page.getByRole('button', { name: '全部标签' }).click();
  await page.getByRole('menu', { name: '全部标签' }).waitFor();
  assert.equal(await page.getByRole('menuitemradio').count(), 10, 'dropdown must list all open tabs');
  assert.equal(await page.locator('.md-tab-menu-list [aria-checked="true"]').count(), 1, 'dropdown must highlight exactly one current tab');
  await page.keyboard.press('Escape');
  await page.getByRole('menu', { name: '全部标签' }).waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '全部标签' }).click();
  await page.locator('.md-tab-menu-list button').first().click();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  assert.equal(await page.locator('.md-tab-menu-list').count(), 0, 'selecting a tab must close the dropdown');
  await page.getByRole('button', { name: '全部标签' }).click();
  await page.getByRole('menu', { name: '全部标签' }).waitFor();
  await page.mouse.click(24, 420);
  await page.getByRole('menu', { name: '全部标签' }).waitFor({ state: 'hidden' });

  await page.evaluate(path => { window.pickerQueue = [path]; }, longPaths[8]);
  await page.getByRole('button', { name: '打开文件' }).first().click();
  await page.getByRole('heading', { name: '长文档 9' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 10, 'reopening an existing long path must not duplicate its tab');
  await assertActiveCloseUsable('duplicate reopen of long tab');
  await page.locator('[role="tab"][title="/docs/a/alpha.md"]').click();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  await assertActiveCloseUsable('switching back after duplicate reopen');

  const readingMetrics = await page.evaluate(() => {
    const body = document.querySelector('.markdown-body')?.getBoundingClientRect();
    const toc = document.querySelector('.md-preview-toc')?.getBoundingClientRect();
    const tocStyle = document.querySelector('.md-preview-toc') ? getComputedStyle(document.querySelector('.md-preview-toc')) : null;
    const panelStyle = getComputedStyle(document.querySelector('.md-preview-main-panel'));
    return body && toc ? {
      bodyWidth: body.width,
      tocWidth: toc.width,
      bodyRight: body.right,
      tocLeft: toc.left,
      tocBorderLeft: tocStyle.borderLeftWidth,
      panelShadow: panelStyle.boxShadow,
      panelBorder: panelStyle.borderWidth,
    } : null;
  });
  assert.ok(readingMetrics, 'Alpha document must expose reading body and integrated TOC');
  assert.ok(Math.abs(readingMetrics.bodyWidth - 740) <= 1, `reading column must be about 740px: ${JSON.stringify(readingMetrics)}`);
  assert.ok(Math.abs(readingMetrics.tocWidth - 200) <= 1, `integrated TOC must be about 200px: ${JSON.stringify(readingMetrics)}`);
  assert.ok(readingMetrics.tocLeft >= readingMetrics.bodyRight, `TOC must not overlap reading column: ${JSON.stringify(readingMetrics)}`);
  assert.equal(readingMetrics.tocBorderLeft, '1px', 'integrated TOC must use a vertical divider');
  assert.equal(readingMetrics.panelShadow, 'none', 'reading body must not be a shadowed card');
  assert.equal(readingMetrics.panelBorder, '0px', 'reading body must not be a bordered card');

  const wideMetrics = await page.evaluate(() => {
    const body = document.querySelector('.markdown-body');
    const table = body?.querySelector('table');
    const pre = body?.querySelector('pre');
    return body && table && pre ? {
      bodyWidth: body.getBoundingClientRect().width,
      tableClient: table.clientWidth,
      tableScroll: table.scrollWidth,
      preClient: pre.clientWidth,
      preScroll: pre.scrollWidth,
      documentScrollWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
    } : null;
  });
  assert.ok(wideMetrics, 'wide table/code fixture must exist');
  assert.ok(wideMetrics.tableClient <= wideMetrics.bodyWidth + 1, `wide table must stay inside reading column: ${JSON.stringify(wideMetrics)}`);
  assert.ok(wideMetrics.tableScroll > wideMetrics.tableClient + 120, `wide table must retain internal horizontal scrolling: ${JSON.stringify(wideMetrics)}`);
  assert.ok(wideMetrics.preScroll > wideMetrics.preClient + 120, `wide code block must retain internal horizontal scrolling: ${JSON.stringify(wideMetrics)}`);
  assert.ok(wideMetrics.documentScrollWidth <= wideMetrics.viewportWidth, `wide content must not scroll the whole page horizontally: ${JSON.stringify(wideMetrics)}`);
  await page.screenshot({ path: join(outDir, 'tabs-wide-light.png'), animations: 'disabled' });

  await page.setViewportSize({ width: 1280, height: 840 });
  await page.goto('https://preview.invalid/');
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  await page.evaluate(() => { window.pickerQueue = ['/docs/b/beta.md']; });
  await page.getByRole('button', { name: '打开文件' }).first().click();
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  const callsBeforeBackgroundClose = await page.evaluate(() => window.setFileCalls.length);
  const backgroundClosePoint = await page.evaluate(() => {
    const close = document.querySelector('[data-tab-id] .md-tab-close');
    const rect = close.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(backgroundClosePoint.x, backgroundClosePoint.y);
  await page.waitForFunction(() => document.querySelectorAll('[role="tab"]').length === 1);
  assert.equal(await page.evaluate(() => window.setFileCalls.length), callsBeforeBackgroundClose, 'closing a background tab must not select/load it');
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();

  await page.goto('https://preview.invalid/');
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  await page.evaluate(() => { window.pickerQueue = ['/docs/b/beta.md', '/docs/dir1/README.md', '/docs/dir2/README.md']; });
  await page.getByRole('button', { name: '打开文件' }).first().click();
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  await page.getByRole('button', { name: '打开文件' }).first().click();
  await page.getByRole('heading', { name: '目录一 README' }).waitFor();
  await page.getByRole('button', { name: '打开文件' }).first().click();
  await page.getByRole('heading', { name: '目录二 README' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 4);
  console.log('PASS long-name overflow, coordinate close clicks, background close without selection');

  // --- US2: Scroll, Wiki history isolation, re-read on return, early & background events ---
  await page.locator('[role="tab"][title="/docs/a/alpha.md"]').click();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  await page.evaluate(() => window.scrollTo(0, 420));
  await page.waitForFunction(() => window.scrollY === 420);
  await page.getByRole('link', { name: '子页', exact: true }).click();
  await page.getByRole('heading', { name: 'Alpha 子页' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 4, 'wiki navigation must stay inside active tab');
  assert.equal(await page.evaluate(() => window.items['后退'].enabled), true);

  // Switch to Beta: Beta has no history
  await page.locator('[role="tab"][title="/docs/b/beta.md"]').click();
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  await page.waitForFunction(() => window.items['后退'].enabled === false);

  // Background update for Alpha subpage must NOT overwrite Beta
  await page.evaluate(() => {
    window.tabTest.emitUpdate('/docs/a/sub.md', '<h1>后台泄露</h1>', 999);
    window.tabTest.setDoc('/docs/a/sub.md', '<h1>Alpha 子页新版</h1>', 2);
  });
  await page.waitForTimeout(80);
  assert.equal(await page.getByRole('heading', { name: '后台泄露' }).count(), 0);
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();

  // Switch back to Alpha tab: reads latest from disk + preserves history
  await page.locator('[role="tab"][title="/docs/a/sub.md"]').click();
  await page.getByRole('heading', { name: 'Alpha 子页新版' }).waitFor();
  await page.waitForFunction(() => window.items['后退'].enabled === true);

  // Early event during SetFile while going back to Alpha root
  await page.evaluate(() => {
    window.earlyEventOnSetFile = (res, nextSeq) => ({
      sequence: nextSeq(),
      filePath: res.filePath,
      html: '<h1>Alpha 提前事件</h1>' + window.tabTest.longBody,
      version: 'early',
      renderedAt: new Date().toISOString(),
    });
  });
  await page.keyboard.press('Alt+ArrowLeft');
  await page.getByRole('heading', { name: 'Alpha 提前事件' }).waitFor();
  await page.waitForFunction(() => window.scrollY === 420);

  // File actions target active tab
  await command(page, '导出');
  await command(page, '打印');
  assert.equal(await page.evaluate(() => window.lastExportPath), '/docs/a/alpha.md');
  assert.equal(await page.evaluate(() => window.lastPrintPath), '/docs/a/alpha.md');

  // --- Switch to deleted tab keeps current tab active, then current-page error clears stale switchError ---
  await page.evaluate(() => { window.failPaths = ['/docs/c/gamma.md']; window.tabTest.drop(['/docs/c/gamma.md']); });
  await page.getByRole('alert').filter({ hasText: 'cannot read file: /docs/c/gamma.md' }).waitFor();
  await page.getByRole('heading', { name: 'Alpha 提前事件' }).waitFor();
  await page.evaluate(() => {
    window.failPaths = ['/docs/a/alpha.md'];
    window.errorWithSeq = true;
    window.tabTest.drop(['/docs/a/alpha.md']);
  });
  await page.getByRole('alert').filter({ hasText: 'cannot read file: /docs/a/alpha.md' }).waitFor();
  assert.equal(await page.getByRole('alert').filter({ hasText: 'gamma.md' }).count(), 0, 'current-page error must clear stale switchError');
  await page.evaluate(() => {
    window.failPaths = [];
    window.errorWithSeq = false;
    window.tabTest.emitUpdate('/docs/a/alpha.md', '<h1>Alpha 初始</h1>' + window.tabTest.longBody);
  });
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  console.log('PASS US2 history isolation, reread, background/early events, failed switch, stale error cleared');

  // --- Sticky tabbar, opaque background, no overlap, scroll preserved on mouse click switch ---
  await page.evaluate(() => window.scrollTo(0, 650));
  await page.waitForFunction(() => window.scrollY === 650);
  const stickyMetrics = await page.evaluate(() => {
    const shell = document.querySelector('.md-tabbar-shell');
    const bar = document.querySelector('.md-tabbar');
    const toc = document.querySelector('.md-preview-toc');
    const shellStyle = getComputedStyle(shell);
    const barStyle = getComputedStyle(bar);
    const shellRect = shell.getBoundingClientRect();
    const tocRect = toc?.getBoundingClientRect();
    return {
      position: shellStyle.position,
      top: shellRect.top,
      bottom: shellRect.bottom,
      bg: barStyle.backgroundColor,
      tocTop: tocRect ? tocRect.top : null,
    };
  });
  assert.equal(stickyMetrics.position, 'sticky', 'tab bar shell must be sticky');
  assert.ok(stickyMetrics.top >= 0 && stickyMetrics.bottom > 0 && stickyMetrics.bottom <= 120, 'sticky tab bar must remain visible when scrolled to 650px');
  assert.ok(!stickyMetrics.bg.startsWith('rgba(') || stickyMetrics.bg.endsWith(', 1)'), `tab bar background must be opaque, got ${stickyMetrics.bg}`);
  assert.ok(stickyMetrics.tocTop === null || stickyMetrics.tocTop >= stickyMetrics.bottom - 1, 'sticky TOC must not overlap sticky tab bar');

  // TOC heading jump clears sticky tab bar and finishes smooth scrolling at scroll-margin-top
  await page.evaluate(() => {
    const state = { ended: false, y: window.scrollY, stable: 0 };
    const onScroll = () => { state.ended = false; state.stable = 0; };
    const onScrollEnd = () => { state.ended = true; };
    state.cleanup = () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('scrollend', onScrollEnd);
      delete window.__tocScrollState;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scrollend', onScrollEnd, { passive: true });
    window.__tocScrollState = state;
  });
  await page.locator('.md-preview-toc a', { hasText: '中段标题' }).click();
  await page.waitForFunction(() => {
    const shell = document.querySelector('.md-tabbar-shell');
    const h = document.getElementById('mid-section');
    const state = window.__tocScrollState;
    if (!shell || !h || !state) return false;
    const hTop = h.getBoundingClientRect().top;
    const shellBottom = shell.getBoundingClientRect().bottom;
    const marginTop = parseFloat(getComputedStyle(h).scrollMarginTop);
    const y = window.scrollY;
    state.stable = Math.abs(y - state.y) < 0.5 ? state.stable + 1 : 0;
    state.y = y;
    return (
      state.ended &&
      Number.isFinite(marginTop) &&
      hTop >= shellBottom - 1 &&
      Math.abs(hTop - marginTop) <= 1.5 &&
      state.stable >= 2
    );
  });
  const tocJump = await page.evaluate(() => {
    window.__tocScrollState?.cleanup();
    const shell = document.querySelector('.md-tabbar-shell');
    const h = document.getElementById('mid-section');
    return {
      scrollY: window.scrollY,
      hTop: h.getBoundingClientRect().top,
      shellBottom: shell.getBoundingClientRect().bottom,
      marginTop: parseFloat(getComputedStyle(h).scrollMarginTop),
    };
  });
  assert.ok(tocJump.scrollY > 650, `TOC jump must scroll past 650px: ${JSON.stringify(tocJump)}`);
  assert.ok(tocJump.hTop >= tocJump.shellBottom - 1, `TOC jump heading must clear sticky tab bar: ${JSON.stringify(tocJump)}`);
  assert.ok(Math.abs(tocJump.hTop - tocJump.marginTop) <= 1.5, `TOC jump heading must settle at scroll-margin-top: ${JSON.stringify(tocJump)}`);

  // Restore scroll to 650px, mouse-click Beta tab, then mouse-click Alpha back -> restores 650px
  await page.evaluate(() => window.scrollTo(0, 650));
  await page.waitForFunction(() => window.scrollY === 650);
  await page.locator('[role="tab"][title="/docs/b/beta.md"]').click();
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  await page.locator('[role="tab"][title="/docs/a/alpha.md"]').click();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  await page.waitForFunction(() => window.scrollY === 650);
  console.log('PASS sticky tabbar, opaque bg, TOC/heading clearance, scrolled mouse click switch restore');

  // --- In-flight SetFile guard: backend already switched, UI still shows old page ---
  await page.evaluate(() => {
    window.exportCalls = 0;
    window.printCalls = 0;
    window.wikiCalls = 0;
    window.installCalls = 0;
    window.tabTest.emitReadyUpdate();
    window.tabTest.holdSetFileAfterBackendSwitch();
  });
  await page.waitForFunction(() => window.items['重启安装']?.enabled === true);
  await page.locator('[role="tab"][title="/docs/b/beta.md"]').click();
  await page.waitForFunction(() => window.setFileBackendSwitched === true);
  assert.equal(await page.evaluate(() => window.tabTest.getActiveBackendPath()), '/docs/b/beta.md');
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  await page.waitForFunction(() =>
    window.items['导出']?.enabled === false &&
    window.items['打印']?.enabled === false &&
    window.items['重启安装']?.enabled === false &&
    window.items['后退']?.enabled === false
  );
  // Direct menu-command emission must also be rejected during switch
  await page.evaluate(() => {
    for (const fn of [...window.commands]) {
      fn({ data: '导出' });
      fn({ data: '打印' });
      fn({ data: '重启安装' });
    }
  });
  await page.waitForTimeout(40);
  assert.equal(await page.evaluate(() => window.exportCalls), 0, 'export must not run while switching');
  assert.equal(await page.evaluate(() => window.printCalls), 0, 'print must not run while switching');
  assert.equal(await page.evaluate(() => window.installCalls), 0, 'install must not run while switching');
  // Release switch -> UI updates to B and actions recover targeting B
  await page.evaluate(() => window.tabTest.releaseSetFile());
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  await page.waitForFunction(() => window.items['导出']?.enabled === true && window.items['打印']?.enabled === true && window.items['重启安装']?.enabled === true);
  await command(page, '导出');
  assert.equal(await page.evaluate(() => window.lastExportPath), '/docs/b/beta.md');

  // Switch failure and open cancel recover action menus
  await page.evaluate(() => {
    window.failPaths = ['/docs/dir1/README.md'];
    window.tabTest.holdSetFileAfterBackendSwitch();
  });
  await page.locator('[role="tab"][title="/docs/dir1/README.md"]').click();
  await page.waitForFunction(() => window.items['导出']?.enabled === false);
  await page.evaluate(() => window.tabTest.releaseSetFile());
  await page.getByRole('alert').filter({ hasText: 'cannot read file: /docs/dir1/README.md' }).waitFor();
  await page.waitForFunction(() => window.items['导出']?.enabled === true && window.items['打印']?.enabled === true);
  await page.evaluate(() => {
    window.failPaths = [];
    window.pickerQueue = [''];
    window.tabTest.holdOpenDialog();
  });
  await command(page, '打开');
  await page.waitForFunction(() => window.items['导出']?.enabled === false);
  await page.evaluate(() => window.tabTest.releaseOpenDialog());
  await page.waitForFunction(() => window.items['导出']?.enabled === true && window.items['打印']?.enabled === true);
  await command(page, '导出');
  assert.equal(await page.evaluate(() => window.lastExportPath), '/docs/b/beta.md');
  console.log('PASS in-flight SetFile guard and failure/cancel recovery');

  // --- Delayed rapid Ctrl+Tab x2, click+Ctrl+W, rapid double close ---
  await page.locator('[role="tab"][title="/docs/a/alpha.md"]').click();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  await page.evaluate(() => { window.setFileDelayMs = 80; });
  await page.keyboard.press('Control+Tab');
  await page.keyboard.press('Control+Tab');
  await page.getByRole('heading', { name: '目录一 README' }).waitFor();
  await page.evaluate(() => { window.setFileDelayMs = 0; });

  // Click Beta then immediately press Ctrl+W -> closes Beta (not Alpha/dir1)
  await page.locator('[role="tab"][title="/docs/a/alpha.md"]').click();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  await page.evaluate(() => { window.setFileDelayMs = 80; });
  await page.locator('[role="tab"][title="/docs/b/beta.md"]').click();
  await page.keyboard.press('Control+w');
  await page.getByRole('heading', { name: '目录一 README' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 3, 'click Beta + Ctrl+W must close only Beta');
  assert.equal(await page.locator('[role="tab"][title="/docs/b/beta.md"]').count(), 0);
  await page.evaluate(() => { window.setFileDelayMs = 0; });

  // Re-open Beta for remaining close tests (appended at end: [Alpha, dir1, dir2, Beta])
  await page.evaluate(() => { window.pickerQueue = ['/docs/b/beta.md']; });
  await command(page, '打开');
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  // Rapid double-click close on Beta removes only Beta and activates left neighbor dir2
  await page.evaluate(() => { window.setFileDelayMs = 80; });
  const closeBetaBtn = page.getByRole('button', { name: '关闭 beta.md' });
  await closeBetaBtn.click();
  await page.evaluate(() => document.querySelector('[aria-label="关闭 beta.md"]')?.click());
  await page.getByRole('heading', { name: '目录二 README' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 3, 'rapid double-click close must not drop extra tab');
  await page.evaluate(() => { window.setFileDelayMs = 0; });

  // Restore Beta tab at expected order for US3 tests
  await page.evaluate(() => { window.pickerQueue = ['/docs/b/beta.md']; });
  await command(page, '打开');
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  await page.locator('[role="tab"][title="/docs/a/alpha.md"]').click();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  console.log('PASS delayed rapid Ctrl+Tab x2, click+Ctrl+W, rapid double close');

  // --- US3: Close background, close active (right then left), last closes window, narrow & themes ---
  await page.setViewportSize({ width: 390, height: 780 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForFunction(() => document.documentElement.scrollWidth <= 390);
  for (const themeName of ['Dark', 'Sepia', 'Light']) {
    await command(page, themeName);
    const bg = await page.evaluate(() => getComputedStyle(document.querySelector('.md-tabbar')).backgroundColor);
    assert.ok(!bg.startsWith('rgba(') || bg.endsWith(', 1)'), `${themeName} tabbar background must be opaque, got ${bg}`);
    if (themeName === 'Dark') {
      await page.screenshot({ path: join(outDir, 'tabs-narrow-dark.png'), animations: 'disabled' });
    }
  }
  await page.emulateMedia({ media: 'print' });
  assert.equal(await page.locator('.md-tabbar-shell').isVisible(), false, 'tab bar shell must be hidden when printing');
  await page.emulateMedia({ media: 'screen' });
  assert.equal(await page.locator('.md-tabbar-shell').isVisible(), true);
  await page.setViewportSize({ width: 1280, height: 840 });

  // Keyboard Alt+ArrowLeft on tab button must NOT switch tabs (only history back inside active tab)
  const tabA = page.locator('[role="tab"][title="/docs/a/alpha.md"]');
  await tabA.focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await page.waitForTimeout(40);
  assert.equal(await tabA.getAttribute('aria-selected'), 'true');

  // Keyboard Delete on tab button restores focus inside tab list
  const dir2Tab = page.locator('[role="tab"][title="/docs/dir2/README.md"]');
  await dir2Tab.focus();
  await page.keyboard.press('Delete');
  await page.waitForFunction(() => document.querySelectorAll('[role="tab"]').length === 3);
  await page.waitForFunction(() => !!document.activeElement?.closest('.md-tab-list'));
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();

  // Deleted neighbor skipping: dir1 is deleted between alpha and beta
  await page.evaluate(() => { window.failPaths = ['/docs/dir1/README.md']; });
  await tabA.focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  await page.getByRole('alert').filter({ hasText: 'README.md' }).waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute('title') === '/docs/b/beta.md');

  // Keyboard Alt+ArrowLeft on tab button must NOT switch tabs (tested with real history back below)
  await tabA.click();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  await page.getByRole('link', { name: '子页', exact: true }).click();
  await page.getByRole('heading', { name: 'Alpha 子页' }).waitFor();
  await page.locator('[role="tab"][title="/docs/a/sub.md"]').focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  assert.equal(await page.locator('[role="tab"][title="/docs/a/alpha.md"]').getAttribute('aria-selected'), 'true');

  // Close active alpha skips deleted dir1 and activates beta
  await tabA.click();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  await command(page, '关闭标签');
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 2);

  // Only [dir1(deleted), beta] left: closing beta fails cleanly without losing pages
  await command(page, '关闭标签');
  await page.getByRole('alert').filter({ hasText: '无法关闭当前标签' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 2, 'failed close must keep both tabs');
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  await page.evaluate(() => { window.failPaths = []; });

  // Close dir1 (now readable) then closing last tab beta closes window
  await page.locator('[role="tab"][title="/docs/dir1/README.md"]').click();
  await page.getByRole('heading', { name: '目录一 README' }).waitFor();
  await command(page, '关闭标签');
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 1);
  await command(page, '关闭标签');
  await page.waitForFunction(() => window.closeCount === 1);
  console.log('PASS US3 close rules, focus restore, deleted neighbor skip/non-loss, narrow viewport, themes, print');

  // --- Wiki cross-tab deduplication ---
  await page.goto('https://preview.invalid/');
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  await page.evaluate(() => { window.pickerQueue = ['/docs/a/sub.md']; });
  await command(page, '打开');
  await page.getByRole('heading', { name: 'Alpha 子页' }).waitFor();
  await page.locator('[role="tab"][title="/docs/a/alpha.md"]').click();
  await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
  await page.getByRole('link', { name: '子页', exact: true }).click();
  await page.getByRole('heading', { name: 'Alpha 子页' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 2, 'wiki jump to already-open tab must not duplicate tab');
  console.log('PASS wiki cross-tab deduplication');

  // --- Startup races: early seq=2 before delayed seq=1, and empty launch + open ---
  await page.goto('https://preview.invalid/?race-file');
  await page.waitForFunction(() => typeof window.releaseInitialLoad === 'function');
  await page.evaluate(() => {
    window.tabTest.emitUpdate('/docs/a/alpha.md', '<h1>Alpha 抢跑事件</h1><p>新正文</p>', 2);
  });
  await page.getByRole('heading', { name: 'Alpha 抢跑事件' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 1, 'early startup update must create tab');
  await page.evaluate(() => window.releaseInitialLoad());
  await page.waitForTimeout(80);
  await page.getByRole('heading', { name: 'Alpha 抢跑事件' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 1, 'stale LoadMarkdown must not clear tab or overwrite new body');

  await page.goto('https://preview.invalid/?race-empty');
  await page.waitForFunction(() => typeof window.releaseInitialLoad === 'function');
  await page.evaluate(() => { window.tabTest.drop(['/docs/b/beta.md']); });
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  await page.evaluate(() => window.releaseInitialLoad());
  await page.waitForTimeout(80);
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 1);
  assert.equal(await page.getByRole('alert').count(), 0);
  console.log('PASS startup races');

  // A delayed empty startup must neither suppress restoration on an idle
  // watcher event nor supersede a newer user request that failed.
  await page.goto('https://preview.invalid/?race-empty');
  await page.waitForFunction(() => typeof window.releaseInitialLoad === 'function');
  await page.evaluate(() => {
    window.emitEvent('markdown-updated', {
      sequence: 1, filePath: '', error: 'No Markdown file path configured. Run with md-preview <file.md>.',
    });
    window.releaseInitialLoad();
  });
  await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 1);
  console.log('PASS empty watcher before startup');

  await page.reload();
  await page.waitForFunction(() => typeof window.releaseInitialLoad === 'function');
  await page.evaluate(() => window.tabTest.drop(['/missing.md']));
  await page.getByRole('alert').filter({ hasText: 'file does not exist' }).waitFor();
  await page.evaluate(() => window.releaseInitialLoad());
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.getByRole('alert').count(), 1);
  assert.equal(await page.getByRole('tab').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.setFileCalls), ['/missing.md']);
  console.log('PASS failed drop takes precedence over saved tabs');

  // --- Review boundary: tab switch/open/close blocked while reviewing, and review locked while open dialog active ---
  await page.goto('https://preview.invalid/?review');
  await page.getByRole('heading', { name: '审阅文档 A' }).waitFor();
  await page.evaluate(() => {
    window.pickerQueue = ['/docs/review-b.md'];
    window.tabTest.holdOpenDialog();
  });
  await command(page, '打开');
  await page.waitForFunction(() => window.items['修订']?.enabled === false && window.items['对照']?.enabled === false);
  await page.evaluate(() => {
    for (const fn of [...window.commands]) fn({ data: '修订' });
  });
  await page.waitForTimeout(40);
  assert.equal(await page.locator('.review-shell[data-reviewing=true]').count(), 0, 'must not enter review during open dialog');
  await page.evaluate(() => window.tabTest.releaseOpenDialog());
  await page.getByRole('heading', { name: '审阅文档 B' }).waitFor();

  await page.locator('[role="tab"][title="/docs/review-a.md"]').click();
  await page.getByRole('heading', { name: '审阅文档 A' }).waitFor();
  await command(page, '对照');
  await page.locator('.review-shell[data-reviewing=true]').waitFor();
  await page.evaluate(() => window.scrollTo(0, 260));
  await page.waitForFunction(() => window.scrollY === 260);
  const reviewOverlap = await page.evaluate(() => {
    const shell = document.querySelector('.md-tabbar-shell');
    const headings = document.querySelector('.review-headings');
    if (!shell || !headings) return null;
    return { tabBottom: shell.getBoundingClientRect().bottom, reviewTop: headings.getBoundingClientRect().top };
  });
  assert.ok(reviewOverlap && reviewOverlap.reviewTop >= reviewOverlap.tabBottom - 1, `review sticky bar must not overlap tab bar: ${JSON.stringify(reviewOverlap)}`);
  await page.evaluate(() => { window.tabTest.drop(['/docs/review-b.md']); });
  await page.waitForTimeout(80);
  assert.equal(await page.getByRole('tab').count(), 2, 'drop must be ignored while reviewing');
  assert.equal(await page.evaluate(() => window.items['关闭标签'].enabled), false);
  await command(page, '阅读');
  await page.locator('.review-shell[data-reviewing=false]').waitFor();
  assert.equal(await page.evaluate(() => window.items['关闭标签'].enabled), true);
  console.log('PASS review boundary');

  // Wails delivers the native accelerator through menu-command.
  {
    const reopen = '重新打开关闭的标签页';
    const enabled = () => page.evaluate(id => window.items[id]?.enabled, reopen);
    await page.evaluate(() => localStorage.clear());
    await page.goto('https://preview.invalid/');
    await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
    assert.equal(await enabled(), false, 'reopen must start disabled');
    await page.evaluate(path => window.tabTest.drop([path, '/docs/c/gamma.md']), betaPath);
    await page.getByRole('heading', { name: 'Gamma' }).waitFor();
    await page.getByRole('button', { name: '关闭 beta.md' }).click();
    await page.getByRole('tab', { name: 'beta.md' }).waitFor({ state: 'detached' });
    assert.equal(await enabled(), true, 'closing a background tab must enable reopen');
    assert.equal(await page.evaluate(() => window.tabTest.getActiveBackendPath()), '/docs/c/gamma.md');
    await command(page, '关闭标签');
    await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
    assert.deepEqual(await sessionPaths(), [alphaPath]);
    await command(page, reopen);
    await page.getByRole('heading', { name: 'Gamma' }).waitFor();
    assert.deepEqual(await sessionPaths(), [alphaPath, '/docs/c/gamma.md']);
    await command(page, reopen);
    await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
    assert.deepEqual((await sessionPaths()).sort(), [alphaPath, betaPath, '/docs/c/gamma.md']);
    assert.equal(await enabled(), false, 'reopen must disable when history is empty');

    await command(page, '关闭标签');
    await page.evaluate(path => window.tabTest.drop([path]), betaPath);
    await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
    await command(page, '关闭标签');
    await command(page, reopen);
    await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
    assert.equal(await enabled(), false, 'closing the same path twice must leave one entry');
    assert.equal((await sessionPaths()).filter(path => path === betaPath).length, 1);
    console.log('PASS reopen background and active tabs in reverse order, menu state and deduplication');
  }

  {
    const recent = () => page.evaluate(() => Object.entries(window.items)
      .filter(([id, state]) => /^最近关闭\d+$/.test(id) && state.enabled && !state.hidden)
      .sort(([a], [b]) => Number(a.slice(4)) - Number(b.slice(4)))
      .map(([id, state]) => [id, state.label]));
    await page.evaluate(() => localStorage.clear());
    await page.goto('https://preview.invalid/');
    await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
    assert.deepEqual(await recent(), []);
    const names = Array.from({ length: 9 }, (_, i) => 'note-' + i + '.md');
    await page.evaluate(names => {
      const paths = names.map(name => '/docs/' + name);
      paths.forEach((path, i) => window.tabTest.setDoc(path, '<h1>' + names[i] + '</h1>', 1));
      window.tabTest.drop(paths);
    }, names);
    await page.getByRole('heading', { name: names.at(-1) }).waitFor();
    for (const name of names) await command(page, '关闭标签');
    await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
    await page.evaluate(path => window.tabTest.drop([path]), betaPath);
    await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
    await page.evaluate(() => window.scrollTo(0, 420));
    await page.waitForFunction(() => window.scrollY === 420);
    await command(page, '关闭标签');
    await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
    await page.evaluate(() => window.tabTest.drop(['/docs/c/gamma.md']));
    await page.getByRole('heading', { name: 'Gamma' }).waitFor();
    await command(page, '关闭标签');
    await page.getByRole('heading', { name: 'Alpha 初始' }).waitFor();
    const expected = ['gamma.md', 'beta.md', ...names.slice(0, 8)];
    assert.deepEqual(await recent(), expected.map((name, i) => ['最近关闭' + (i + 1), name]));
    await command(page, '最近关闭2');
    await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
    await page.waitForFunction(() => window.scrollY === 420);
    assert.equal(await page.evaluate(() => window.tabTest.getActiveBackendPath()), betaPath);
    assert.deepEqual((await recent()).map(([, name]) => name), expected.filter(name => name !== 'beta.md'));
    await page.evaluate(() => { window.failPaths = ['/docs/c/gamma.md']; });
    await command(page, '最近关闭1');
    await page.getByRole('alert').filter({ hasText: 'gamma.md' }).waitFor();
    await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
    assert.deepEqual(await sessionPaths(), [alphaPath, betaPath]);
    assert.equal(await page.getByRole('tab', { selected: true }).getAttribute('title'), betaPath);
    assert.equal(await page.evaluate(() => window.tabTest.getActiveBackendPath()), betaPath);
    assert.equal(await page.evaluate(() => window.scrollY), 420);
    assert.deepEqual((await recent()).map(([, name]) => name), names.slice(0, 8));
    console.log('PASS recent ten closed tabs, direct selection, scroll and missing-file recovery');

    await page.evaluate(() => window.tabTest.drop(['/docs/dir1/README.md', '/docs/dir2/README.md']));
    await page.getByRole('heading', { name: '目录二 README' }).waitFor();
    await command(page, '关闭标签');
    await page.getByRole('heading', { name: '目录一 README' }).waitFor();
    await command(page, '关闭标签');
    await page.getByRole('heading', { name: 'Beta 初始' }).waitFor();
    const [first, second] = await recent();
    assert.match(first[1], /dir1/);
    assert.match(second[1], /dir2/);
    await command(page, '最近关闭2');
    await page.getByRole('heading', { name: '目录二 README' }).waitFor();
    assert.equal((await recent())[0][1], 'README.md');
    await page.goto('https://preview.invalid/?empty');
    await page.getByRole('heading', { name: '目录二 README' }).waitFor();
    assert.deepEqual(await recent(), [], 'closed history must not survive a new app session');
    console.log('PASS recent menu disambiguates filenames and clears on reload');
  }

  assert.deepEqual(errors, []);
  console.log('ALL TAB TESTS PASS');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const browser = await chromium.launch({ headless: true });
  try {
    await runTabsTests(browser, evidence);
  } finally {
    await browser.close();
  }
}
