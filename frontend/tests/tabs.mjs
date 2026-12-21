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
    const alphaBody = Array.from({ length: 18 }, (_, i) => `<p>段落 ${i + 1}：用于滚动位置测试。</p>`).join('') +
      '<p><a href="sub.md">子页</a></p>' +
      '<h2 id="alpha-mid">Alpha 中段标题</h2>' +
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
