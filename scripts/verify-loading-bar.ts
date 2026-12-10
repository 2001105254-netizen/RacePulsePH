import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import TopPulseLoadingBar from '../src/components/ui/TopPulseLoadingBar';
import { startLoadingTask, setCompletionHoldMsForTests, trackForegroundPromise } from '../src/lib/loadingProgress';

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, headless: true });
  const raw = readFileSync('src/index.css', 'utf8');
  const css = raw.slice(raw.indexOf('/* Top pulse loading bar'), raw.indexOf('@keyframes rp-top-pulse-indeterminate'));
  setCompletionHoldMsForTests(0);
  try {
    for (const theme of ['light', 'dark']) {
      for (const [width, height] of [[1440, 900], [1280, 800], [390, 844]]) {
        const page = await browser.newPage({ viewport: { width, height } });
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        const finish = startLoadingTask('fixture', { label: 'Loading route studio', progress: 0.5 });
        const active = renderToStaticMarkup(createElement(TopPulseLoadingBar));
        await page.setContent(`<style>${css}body{margin:0;background:${theme === 'dark' ? '#171717' : '#fafafa'};color:${theme === 'dark' ? 'white' : 'black'};font:16px sans-serif}main{padding:24px}.fixed{position:fixed;top:0;left:0;right:0;pointer-events:none}progress{display:block;width:100%;height:3px}</style><main><h1>Loading bar test</h1><div id="bar">${active}</div><button id="continue">Continue editing</button></main>`);
        if (await page.locator('progress').count() !== 1) throw new Error('Missing foreground progress');
        finish();
        await trackForegroundPromise('background', Promise.resolve('ok'));
        const idle = renderToStaticMarkup(createElement(TopPulseLoadingBar));
        await page.locator('#bar').evaluate((element, markup) => { element.innerHTML = markup; }, idle);
        if (await page.locator('progress').count() !== 0) throw new Error('Loading bar remains in the DOM');
        await page.locator('#continue').evaluate(element => element.addEventListener('click', () => element.setAttribute('data-clicked', 'yes')));
        await page.locator('#continue').click();
        const state = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth, clicked: document.querySelector('#continue')?.getAttribute('data-clicked') }));
        if (state.overflow || state.clicked !== 'yes' || errors.length) throw new Error(JSON.stringify({ state, errors }));
        await page.screenshot({ path: `output/loading-idle-${theme}-${width}.png` });
        console.log('PASS', theme, width, state, errors);
        await page.close();
      }
    }
  } finally { await browser.close(); }
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
