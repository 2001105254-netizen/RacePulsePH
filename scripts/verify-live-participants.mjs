import { chromium } from 'playwright';
import { build } from 'vite';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve('tmp/live-participants-audit');
const output = 'output/live-participants-audit';
await fs.mkdir(output, { recursive: true });
if (!process.argv.includes('--reuse')) await build({ build: { outDir: root, copyPublicDir: false, emptyOutDir: true, minify: false, rollupOptions: { input: path.resolve('tests/fixtures/live-participants-audit.html') } } });
let browser;
try { browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'] }); } catch { browser = await chromium.launch({ headless: true, channel: 'chrome', args: ['--enable-unsafe-swiftshader'] }); }
const results = [];
try {
  for (const theme of ['light', 'dark']) for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
    const errors = [], runtimeErrors = [];
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', (error) => { runtimeErrors.push(error.message); console.error('Page error:', error.message); });
    await page.route('http://racepulse.fixture/**', async (route) => {
      const relative = decodeURIComponent(new URL(route.request().url()).pathname).replace(/^\/+/, '');
      for (const directory of [root, path.resolve('public')]) {
        const target = path.resolve(directory, relative);
        if (!target.startsWith(`${directory}${path.sep}`)) continue;
        try { if ((await fs.stat(target)).isFile()) { await route.fulfill({ path: target }); return; } } catch { /* Try static assets. */ }
      }
      await route.fulfill({ status: 404, body: 'Fixture asset unavailable' });
    });
    const key = `${theme}-${viewport.width}`;
    await page.goto(`http://racepulse.fixture/tests/fixtures/live-participants-audit.html?theme=${theme}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'Live participant tracking' }).waitFor({ timeout: 30000 }).catch(async (error) => { console.error('Fixture DOM:', await page.locator('body').innerText()); console.error(errors); throw error; });
    const participant = page.locator('select[aria-label="Participant"]');
    await participant.locator('option[value="b"]').waitFor({ state: 'attached' });
    assert.equal(await participant.locator('option').count(), 6, 'Consenting Cloud, LAN relay, and organizer RFID participants appear without private runner');
    await page.getByLabel('Distance', { exact: true }).selectOption('5K');
    assert.equal(await participant.locator('option').count(), 5);
    await participant.selectOption('b');
    await page.getByLabel('Selected participant details').getByText('Off course · 5K').waitFor();
    await participant.selectOption('c');
    await page.getByLabel('Selected participant details').getByText('Last known position · 5K').waitFor();
    await participant.selectOption('e');
    await page.getByLabel('Selected participant details').getByText('Peer mesh relay (2 hops) · Watch GPS').waitFor();
    await participant.selectOption('simulation_506');
    await page.getByLabel('Selected participant details').getByText('RFID checkpoint verified · 5K').waitFor();
    await page.getByLabel('Distance', { exact: true }).selectOption('10K');
    await page.getByLabel('Selected participant details').getByText('Finish checkpoint received · 10K').waitFor();
    await page.getByLabel('Distance', { exact: true }).selectOption('');
    await participant.selectOption('b');
    await page.getByRole('button', { name: 'Center participant' }).click();
    await page.getByRole('button', { name: 'Fit participants' }).click();
    await page.waitForTimeout(1600);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `Overflow: ${key}`);
    await page.screenshot({ path: `${output}/${key}.png`, fullPage: true });
    results.push({ key, runtimeErrors, errors, interactions: 'Consent filtering, distance filtering, off-course, delayed DTN, LAN relay, RFID checkpoint verified, finished, center, fit participants' });
    console.log(`Verified ${key}`);
    await page.close();
  }
} finally { await fs.writeFile(`${output}/results.json`, JSON.stringify(results, null, 2)); await browser.close(); }
if (results.some((result) => result.runtimeErrors.length || result.errors.length)) { console.error(JSON.stringify(results.map(({ key, runtimeErrors, errors }) => ({ key, runtimeErrors, errors })))); process.exitCode = 1; }
