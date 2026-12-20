export async function command(page, id) {
  await page.waitForFunction(name => window.items?.[name]?.enabled, id);
  await page.evaluate(name => {
    for (const fn of [...window.commands]) fn({ data: name });
  }, id);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
