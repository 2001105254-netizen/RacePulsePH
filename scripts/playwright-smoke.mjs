#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const PREVIEW_PORT = Number(process.env.PW_PREVIEW_PORT || 4173);
const DEV_PORT = Number(process.env.PW_DEV_PORT || 4174);

function startVite(args, name) {
  const proc = spawn(process.execPath, ['./node_modules/vite/bin/vite.js', ...args], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let logs = '';
  proc.stdout.on('data', (d) => {
    logs += d.toString();
  });
  proc.stderr.on('data', (d) => {
    logs += d.toString();
  });
  proc.on('exit', (code) => {
    if (code !== null && code !== 0) {
      process.stderr.write(`[${name}] exited ${code}:\n${logs}\n`);
    }
  });
  return { proc, getLogs: () => logs };
}

async function waitForUrl(url, getLogs) {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry until server listens
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${url}\n${getLogs()}`);
}

async function launchBrowser() {
  try {
    return await chromium.launch({ headless: true });
  } catch {
    return await chromium.launch({ headless: true, channel: 'chrome' });
  }
}

async function checkViewport(ctx, label, url, options) {
  const page = await ctx.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const failedAssets = [];
  const targetOrigin = new URL(url).origin;

  const onConsole = (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  };
  const onPageError = (err) => pageErrors.push(String(err));
  const onRequestFailed = (req) => {
    if (req.url().startsWith(targetOrigin)) {
      failedAssets.push(`${req.url()} (${req.failure()?.errorText || 'failed'})`);
    }
  };

  try {
    page.on('console', onConsole);
    page.on('pageerror', onPageError);
    page.on('requestfailed', onRequestFailed);

    await page.setViewportSize({ width: options.width, height: options.height });
    await page.addInitScript((theme) => {
      localStorage.setItem('racepulse_theme', theme);
    }, options.theme);

    await page.goto(url, { waitUntil: 'load', timeout: 30000 });
    if (options.afterLoad) await options.afterLoad(page);
    await page.waitForTimeout(200);

    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));

    page.off('console', onConsole);
    page.off('pageerror', onPageError);
    page.off('requestfailed', onRequestFailed);

    if (metrics.scrollWidth > metrics.innerWidth) {
      throw new Error(`${label}: horizontal overflow ${metrics.scrollWidth} > ${metrics.innerWidth}`);
    }
    if (consoleErrors.length > 0 || pageErrors.length > 0 || failedAssets.length > 0) {
      throw new Error(
        `${label}: console=${JSON.stringify(consoleErrors)} page=${JSON.stringify(pageErrors)} assets=${JSON.stringify(failedAssets)}`,
      );
    }
    process.stdout.write(`PASS | ${label.padEnd(26)} | ${options.width}x${options.height} | ${options.theme}\n`);
  } finally {
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
    page.off('requestfailed', onRequestFailed);
    await page.close();
  }
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
    process.stderr.write('dist/index.html is missing. Run `npm run build` before `npm run test:ui:smoke`.\n');
    process.exit(1);
  }

  const preview = startVite(
    ['preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'],
    'preview',
  );
  const dev = startVite(['--host', '127.0.0.1', '--port', String(DEV_PORT), '--strictPort'], 'dev');

  let browser;
  try {
    await Promise.all([
      waitForUrl(`http://127.0.0.1:${PREVIEW_PORT}/`, preview.getLogs),
      waitForUrl(`http://127.0.0.1:${DEV_PORT}/tests/fixtures/access-ui.html`, dev.getLogs),
    ]);

    browser = await launchBrowser();
    const ctx = await browser.newContext();

    for (const theme of ['light', 'dark']) {
      for (const vp of [
        { name: 'desktop', width: 1440, height: 900 },
        { name: 'mobile', width: 390, height: 844 },
      ]) {
        await checkViewport(ctx, `landing-${theme}-${vp.name}`, `http://127.0.0.1:${PREVIEW_PORT}/`, {
          theme,
          width: vp.width,
          height: vp.height,
          afterLoad: async (p) => {
            await p.locator('main#main-content, h1').first().waitFor({ state: 'visible', timeout: 10000 });
          },
        });

        await checkViewport(ctx, `signin-${theme}-${vp.name}`, `http://127.0.0.1:${PREVIEW_PORT}/signin`, {
          theme,
          width: vp.width,
          height: vp.height,
          afterLoad: async (p) => {
            const logo = p.locator('img[src="/assets/racepulse-logo.webp"]');
            await logo.waitFor({ state: 'visible', timeout: 10000 });
            const ok = await logo.evaluate((el) => el.complete && el.naturalWidth > 0);
            if (!ok) throw new Error('racepulse-logo.webp failed to load');
          },
        });

        await checkViewport(
          ctx,
          `access-ui-${theme}-${vp.name}`,
          `http://127.0.0.1:${DEV_PORT}/tests/fixtures/access-ui.html?theme=${theme}`,
          {
            theme,
            width: vp.width,
            height: vp.height,
            afterLoad: async (p) => {
              await p.evaluate((t) => {
                document.documentElement.classList.toggle('dark', t === 'dark');
              }, theme);
              await p.locator('.access-directory').waitFor({ state: 'visible', timeout: 10000 });
              const permTab = p.locator('.access-workspace-sidebar button, .access-section-link').nth(1);
              if (await permTab.isVisible()) await permTab.click();
            },
          },
        );
      }
    }

    const clickPage = await ctx.newPage();
    try {
      await clickPage.setViewportSize({ width: 1440, height: 900 });
      await clickPage.goto(`http://127.0.0.1:${PREVIEW_PORT}/`, { waitUntil: 'load', timeout: 30000 });
      const loginBtn = clickPage.getByRole('button', { name: /log in|sign in/i }).or(clickPage.getByRole('link', { name: /log in|sign in/i })).first();
      await loginBtn.waitFor({ state: 'visible', timeout: 15000 });
      await loginBtn.click();
      await clickPage.locator('img[src="/assets/racepulse-logo.webp"]').waitFor({ state: 'visible', timeout: 10000 });
      process.stdout.write('PASS | click-through-signin     | Landing Log in -> /signin verified\n');
    } finally {
      await clickPage.close();
    }

    const assertIconOnlyButtons = async (page, selector, scopeLabel) => {
      const results = await page.locator(selector).evaluateAll((buttons) =>
        buttons.map((btn) => ({
          text: (btn.innerText || '').trim(),
          ariaLabel: (btn.getAttribute('aria-label') || '').trim(),
          title: (btn.getAttribute('title') || '').trim(),
        })),
      );
      if (results.length === 0) {
        throw new Error(`${scopeLabel}: expected at least 1 button matching ${selector}`);
      }
      for (const btn of results) {
        if (btn.text !== '') {
          throw new Error(`${scopeLabel}: expected icon-only button with empty visible text, found "${btn.text}"`);
        }
        if (!btn.ariaLabel) {
          throw new Error(`${scopeLabel}: icon-only button is missing aria-label`);
        }
        if (!btn.title) {
          throw new Error(`${scopeLabel}: icon-only button is missing title tooltip`);
        }
      }
    };

    const collapsedSidebarPage = await ctx.newPage();
    try {
      await collapsedSidebarPage.setViewportSize({ width: 1440, height: 900 });
      await collapsedSidebarPage.addInitScript(() => {
        localStorage.setItem('racepulse_theme', 'dark');
        localStorage.setItem('racepulse_sidebar_collapsed', 'true');
      });
      await collapsedSidebarPage.goto(
        `http://127.0.0.1:${DEV_PORT}/tests/fixtures/workspace-shell.html?theme=dark`,
        { waitUntil: 'load', timeout: 30000 },
      );
      await collapsedSidebarPage.locator('button[aria-label="Expand navigation sidebar"]').waitFor({ state: 'visible', timeout: 10000 });

      for (const mode of ['operations', 'personal', 'socials']) {
        const switchBtn = collapsedSidebarPage.locator(
          `aside.desktop-workspace-sidebar [data-tour-target="workspace-switch-${mode}"]`,
        );
        await switchBtn.click();
        await collapsedSidebarPage.waitForTimeout(150);
        await assertIconOnlyButtons(
          collapsedSidebarPage,
          'aside.desktop-workspace-sidebar [role="group"][aria-label="Workspace mode"] button',
          `collapsed-sidebar-${mode}-switch`,
        );
        await assertIconOnlyButtons(
          collapsedSidebarPage,
          'aside.desktop-workspace-sidebar nav[data-workspace-nav="desktop"] button',
          `collapsed-sidebar-${mode}-nav`,
        );
        await assertIconOnlyButtons(
          collapsedSidebarPage,
          'aside.desktop-workspace-sidebar button[aria-label="Sign out"]',
          `collapsed-sidebar-${mode}-signout`,
        );
      }

      await collapsedSidebarPage.locator('button[aria-label="Expand navigation sidebar"]').click();
      await collapsedSidebarPage.waitForTimeout(150);
      const opsText = (
        await collapsedSidebarPage
          .locator('aside.desktop-workspace-sidebar [data-tour-target="workspace-switch-operations"]')
          .innerText()
      ).trim();
      const signOutText = (
        await collapsedSidebarPage
          .locator('aside.desktop-workspace-sidebar button[aria-label="Sign out"]')
          .innerText()
      ).trim();
      if (!opsText.includes('Operations') || !/sign out/i.test(signOutText)) {
        throw new Error(`Expanded sidebar must restore full labels, got ops="${opsText}", signOut="${signOutText}"`);
      }
      process.stdout.write('PASS | collapsed-desktop-sidebar| Icon-only when compressed across modes\n');
    } finally {
      await collapsedSidebarPage.close();
    }

    const mediumRailPage = await ctx.newPage();
    try {
      await mediumRailPage.setViewportSize({ width: 768, height: 900 });
      await mediumRailPage.addInitScript(() => {
        localStorage.setItem('racepulse_theme', 'dark');
      });
      await mediumRailPage.goto(
        `http://127.0.0.1:${DEV_PORT}/tests/fixtures/timing-console.html?mode=rollcall&theme=dark`,
        { waitUntil: 'load', timeout: 30000 },
      );
      await mediumRailPage.locator('aside[data-workspace-nav="rail"]').waitFor({ state: 'visible', timeout: 10000 });
      const railSwitchCount = await mediumRailPage
        .locator('aside[data-workspace-nav="rail"] [role="group"][aria-label="Workspace mode"] button')
        .count();
      if (railSwitchCount > 0) {
        await assertIconOnlyButtons(
          mediumRailPage,
          'aside[data-workspace-nav="rail"] [role="group"][aria-label="Workspace mode"] button',
          'medium-rail-switch',
        );
      }
      await assertIconOnlyButtons(
        mediumRailPage,
        'aside[data-workspace-nav="rail"] nav button',
        'medium-rail-nav',
      );
      process.stdout.write('PASS | medium-workspace-rail    | Icon-only at 768x900 breakpoint\n');
    } finally {
      await mediumRailPage.close();
    }
  } finally {
    if (browser) await browser.close();
    preview.proc.kill('SIGTERM');
    dev.proc.kill('SIGTERM');
  }
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.stack || err.message : String(err)}\n`);
  process.exit(1);
});
