import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';

const offline = process.argv.includes('--offline');
const base = offline ? 'http://racepulse.fixture' : process.env.RACE_COURSE_AUDIT_URL || 'http://127.0.0.1:4180';
const offlineRoot = path.resolve('tmp/course-flow-audit');
if (offline) {
  const { build } = await import('vite');
  await build({ build: { outDir: offlineRoot, copyPublicDir: false, emptyOutDir: true, minify: false, rollupOptions: { input: { maker: path.resolve('tests/fixtures/coupons-audit.html'), runner: path.resolve('tests/fixtures/trail-wear-audit.html') } } } });
}
const output = 'output/race-course-flow';
await fs.mkdir(output, { recursive: true });
let browser;
try { browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'] }); }
catch { browser = await chromium.launch({ headless: true, channel: 'chrome', args: ['--enable-unsafe-swiftshader'] }); }
const results = [];
const dimensions = [{ width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 390, height: 844 }];
try {
  for (const theme of ['light', 'dark']) {
    for (const viewport of dimensions) {
      const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
      if (offline) await page.route(`${base}/**`, async (route) => {
        const relative = decodeURIComponent(new URL(route.request().url()).pathname).replace(/^\/+/, '');
        for (const root of [offlineRoot, path.resolve('public')]) {
          const target = path.resolve(root, relative);
          if (!target.startsWith(`${root}${path.sep}`)) continue;
          try { if ((await fs.stat(target)).isFile()) { await route.fulfill({ path: target }); return; } } catch { /* Try public assets next. */ }
        }
        await route.fulfill({ status: 404, body: 'Synthetic fixture asset unavailable' });
      });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
      const key = `${theme}-${viewport.width}`;
      await page.goto(`${base}/tests/fixtures/coupons-audit.html?view=race&theme=${theme}`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('navigation', { name: 'Event maker sections' }).waitFor({ timeout: 120000 });
      await page.getByRole('button', { name: /Edit DABEST/ }).click();
      const nav = page.getByRole('navigation', { name: 'Event maker sections' });
      for (const section of ['Event details', 'Distances & categories', 'Registration & payment', 'Poster & inclusions', 'Bib designs', 'Courses & checkpoints']) {
        await nav.getByRole('button', { name: new RegExp(section.replace('&', '&')) }).click();
        await page.getByRole('heading', { name: section, exact: true }).waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `Overflow in ${section}, ${key}`);
      }
      assert.equal(await page.getByRole('link', { name: 'Attach course' }).count(), 3);
      await page.getByRole('button', { name: 'Add Intermediate Checkpoint' }).click();
      await page.getByRole('button', { name: /Remove checkpoint/ }).last().click();
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await page.getByRole('heading', { name: 'Distances & categories', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Next section' }).click();
      await page.getByRole('heading', { name: 'Courses & checkpoints', exact: true }).waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: `${output}/maker-${key}.png`, fullPage: false });
      results.push({ key, screen: 'maker', interactions: 'Edit event; navigate all six sections; verify 3 per-distance attach actions; add/remove checkpoint', errors: [...errors] });
      errors.length = 0;
      await page.goto(`${base}/tests/fixtures/trail-wear-audit.html?theme=${theme}&view=live`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('toggle-offcourse-btn').waitFor({ timeout: 120000 });
      await page.getByText('Recorded on GPX', { exact: true }).waitFor();
      await page.getByText('Recording offline · waiting to sync', { exact: true }).waitFor();
      await page.getByTestId('toggle-offcourse-btn').click();
      await page.getByText(/Stay on trail: 84 m away/).waitFor();
      await page.getByText(/Return to the marked GPX trail/).waitFor();
      await page.waitForTimeout(1400);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `Runner overflow, ${key}`);
      await page.screenshot({ path: `${output}/runner-${key}.png`, fullPage: false });
      await page.getByTestId('toggle-offcourse-btn').click();
      assert.equal(await page.getByText(/Return to the marked GPX trail/).count(), 0);
      results.push({ key, screen: 'runner', interactions: 'Observe recorded route legend; simulate departure; verify return warning; rejoin course and clear warning', errors: [...errors] });
      await page.close();
      console.log(`Verified ${key}`);
    }
  }
} finally {
  await fs.writeFile(`${output}/results.json`, JSON.stringify(results, null, 2));
  await browser.close();
}
for (const result of results) if (result.errors.length) console.error(result.key, result.screen, result.errors);
console.log(JSON.stringify(results.map(({ key, screen, errors }) => ({ key, screen, errors: errors.length }))));
if (results.some((result) => result.errors.length)) process.exitCode = 1;
