import assert from 'node:assert/strict';
import { join } from 'node:path';
import { command } from './menu.mjs';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

export async function checkRepeat(page) {
  const source = await readFile('src/colorSwatches.ts', 'utf8');
  const js = ts.transpile(source, {target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext});
  const runs = await page.evaluate(async url => {
    const { addColorSwatches } = await import(url);
    const root = document.createElement('div');
    root.innerHTML = '<p>黑色 #000 白色 #fff 灰色 #888 透明 #0000。issue #123 编号 #123456</p>' +
      '<p>主色：orange</p><p>配色：orange</p><code>#fff</code>';
    const original = root.textContent;
    return Array.from({length:3}, () => {
      addColorSwatches(root);
      return {
        values: [...root.querySelectorAll('.md-swatch')].map(n => n.style.getPropertyValue('--swatch')),
        unchanged: root.textContent === original,
        counts: [...root.children].map(n => n.childNodes.length),
      };
    });
  }, 'data:text/javascript,' + encodeURIComponent(js));
  console.log('Repeated decoration', runs);
  for (const run of runs) {
    assert.deepEqual(run.values, ['#000','#fff','#888','#0000','orange','orange','#fff']);
    assert.ok(run.unchanged);
    assert.deepEqual(run.counts, runs[0].counts);
  }
}

export async function checkSwatches(page, evidence) {
  await checkRepeat(page);
  const themes = ['Dark', 'Sepia', 'Light'];
  const heading = name => page.getByRole('heading', { name, exact: true }).waitFor();
  const css = 'a { color: red; background: rgba(255, 0, 0, .5); border: 1px solid #abc; }';
  const colors = `<h1>颜色预览</h1>
    <p>主色#09f，#abcd #123456 #12345680 rgb(0 128 255 / 50%)</p>
    <p><code>rebeccapurple</code> <code>hsl(120, 100%, 50%)</code></p>
    <table><tbody><tr><td>transparent</td><td>hsla(240,100%,50%,.4)</td></tr></tbody></table>
    <pre><code class="language-css">${css}</code></pre>
    <pre><code class="language-html">&lt;a href="#abc" style="color: navy; background: #fff"&gt;</code></pre>
    <pre><code class="language-json">{"color":"gold", "accent":"#f08"}</code></pre>
    <pre><code class="language-yaml">fill: teal\nstroke: "#cafe"</code></pre>
    <p>黑色 #000 白色 #fff 灰色 #888 透明 #0000。issue #123 编号 #123456 主色：orange</p>
    <p>Read the red book in May. Issue #123 #1234567 #abcdefg https://a.test/#abc
    <a href="#abc">#abc</a> rgb(bad) <code>inherit</code></p>`;
  await page.evaluate(html => window.updatePreview({sequence:103, filePath:'/README.md', html}), colors);
  await heading('颜色预览');
  const swatches = page.locator('.markdown-body .md-swatch');
  for (const name of themes) {
    await command(page, name);
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'github-' + name.toLowerCase());
    if (name === 'Dark') {
      assert.ok(await page.locator('code.language-css').evaluate(code =>
        getComputedStyle(code).color === getComputedStyle(code.closest('.markdown-body')).color
      ), 'Unstyled CSS values should inherit the dark theme foreground');
    }
    const values = await swatches.evaluateAll(nodes => nodes.map(marker => {
      const value = marker.style.getPropertyValue('--swatch');
      const text = document.createRange();
      text.selectNodeContents(marker.closest('code, p, td'));
      text.setStartAfter(marker);
      const style = getComputedStyle(marker);
      if (!text.toString().startsWith(value) || !marker.getBoundingClientRect().width ||
          !style.backgroundImage.includes('conic-gradient')) throw Error('Invalid swatch for ' + value);
      return value;
    }));
    assert.deepEqual(values, [
      '#09f', '#abcd', '#123456', '#12345680', 'rgb(0 128 255 / 50%)', 'rebeccapurple',
      'hsl(120, 100%, 50%)', 'transparent', 'hsla(240,100%,50%,.4)', 'red',
      'rgba(255, 0, 0, .5)', '#abc', 'navy', '#fff', 'gold', '#f08', 'teal', '#cafe',
      '#000', '#fff', '#888', '#0000', 'orange',
    ]);
    await page.screenshot({path: join(evidence, 'colors-' + name + '.png'), fullPage:true, animations:'disabled'});
  }
  assert.ok(await page.locator('code.language-css .token.property').count());
  assert.equal(await page.locator('code.language-css').evaluate(code => {
    const selection = getSelection();
    selection.selectAllChildren(code);
    const text = selection.toString();
    selection.removeAllRanges();
    return text;
  }), css);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable:true, value:{writeText:async text => { window.copied = text; }}
  }));
  await page.locator('pre.language-css .md-code-copy').click();
  assert.equal(await page.evaluate(() => window.copied), css);
  await page.evaluate(() => window.updatePreview({sequence:104,filePath:'/README.md',html:'<p>更新 #fed</p>'}));
  await page.getByText('更新 #fed').waitFor();
  assert.equal(await swatches.count(), 1);
  console.log('PASS color swatches, three themes, selection, copy and refresh');
}
