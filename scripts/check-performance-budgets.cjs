'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const zlib = require('zlib');

async function main() {
  const rootDir = path.resolve(__dirname, '..');
  const distDir = path.join(rootDir, 'dist');
  const assetsDir = path.join(distDir, 'assets');
  const indexHtmlPath = path.join(distDir, 'index.html');
  const viteConfigPath = path.join(rootDir, 'vite.config.ts');

  if (!fs.existsSync(indexHtmlPath) || !fs.existsSync(assetsDir)) {
    console.error('Missing dist build output. Run "npm run build" before "npm run perf:check".');
    process.exit(1);
  }

  const {
    LOADING_SPEED_STANDARDS,
    evaluateDistAssetBudgets,
    evaluateEagerImportIsolation,
  } = await import('../src/lib/performanceBudgets.ts');

  const assetFiles = fs.readdirSync(assetsDir).filter((name) => /\.(?:js|css)$/.test(name));
  const assetMetrics = assetFiles.map((fileName) => {
    const buf = fs.readFileSync(path.join(assetsDir, fileName));
    const gzipBuf = zlib.gzipSync(buf, { level: 9 });
    return {
      fileName,
      rawBytes: buf.length,
      gzipBytes: gzipBuf.length,
    };
  });

  const staticImportRe = /from\s*["'](\.\/[^"']+)["']/g;
  const chunkStaticImports = {};
  for (const fileName of assetFiles) {
    if (!fileName.endsWith('.js')) continue;
    const code = fs.readFileSync(path.join(assetsDir, fileName), 'utf8');
    const imports = new Set();
    let match;
    while ((match = staticImportRe.exec(code)) !== null) {
      imports.add(match[1]);
    }
    staticImportRe.lastIndex = 0;
    chunkStaticImports[fileName] = Array.from(imports);
  }

  const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
  const entryJsMatch = /<script[^>]+type="module"[^>]+src="\/assets\/([^"]+\.js)"/i.exec(indexHtml);
  const entryCssMatch =
    /<link[^>]+(?:rel="stylesheet"|id="app-entry-css")[^>]+href="\/assets\/([^"]+\.css)"/i.exec(indexHtml);
  const budgetResult = evaluateDistAssetBudgets(assetMetrics, {
    entryJsFileName: entryJsMatch?.[1],
    entryCssFileName: entryCssMatch?.[1],
  });
  const isolationResult = evaluateEagerImportIsolation(indexHtml, chunkStaticImports);

  const viteConfigText = fs.existsSync(viteConfigPath) ? fs.readFileSync(viteConfigPath, 'utf8') : '';
  const hasScopedOptimizeEntries = /entries\s*:\s*\[[^\]]*['"]index\.html['"][^\]]*\]/.test(viteConfigText);

  const allViolations = [
    ...budgetResult.violations,
    ...isolationResult.violations,
    ...(hasScopedOptimizeEntries
      ? []
      : ['vite.config.ts is missing optimizeDeps.entries: [\'index.html\'] (dev dep-scan crawls non-app HTML files)']),
  ];

  console.log('\nRacePulsePH Loading Speed Standards Report');
  console.log('=======================================');
  console.log(
    `Targets: LCP <= ${LOADING_SPEED_STANDARDS.lcpMs}ms | INP <= ${LOADING_SPEED_STANDARDS.inpMs}ms | CLS <= ${LOADING_SPEED_STANDARDS.cls} | Warm Switch <= ${LOADING_SPEED_STANDARDS.warmTabSwitchMs}ms | 1k Compute <= ${LOADING_SPEED_STANDARDS.computeResults1000RunnersMs}ms\n`,
  );

  for (const row of budgetResult.report) {
    const rawKb = `${(row.rawBytes / 1024).toFixed(1)}/${(row.maxRawBytes / 1024).toFixed(0)} kB`;
    const gzipKb = `${(row.gzipBytes / 1024).toFixed(1)}/${(row.maxGzipBytes / 1024).toFixed(0)} kB`;
    const status = row.pass ? 'PASS' : 'FAIL';
    console.log(
      `[${status}] ${row.label.padEnd(42)} raw: ${rawKb.padEnd(15)} gzip: ${gzipKb.padEnd(15)} (${row.fileName || 'MISSING'})`,
    );
  }

  console.log(`\n[${isolationResult.pass ? 'PASS' : 'FAIL'}] Heavy vendor eager-import isolation`);
  console.log(`[${hasScopedOptimizeEntries ? 'PASS' : 'FAIL'}] Vite optimizeDeps.entries scoped to index.html`);

  const tsxPreload = path.join(rootDir, 'node_modules', 'tsx', 'dist', 'preflight.cjs');
  const tsxLoader = pathToFileURL(path.join(rootDir, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
  const benchScript = path.join(rootDir, 'scripts', 'bench-timing-compute.ts');
  const benchRaw = execFileSync(
    process.execPath,
    ['--require', tsxPreload, '--import', tsxLoader, benchScript],
    { cwd: rootDir, encoding: 'utf8', shell: false },
  ).trim();
  const bench = JSON.parse(benchRaw.split(/\r?\n/).pop() || '{}');
  const computePass =
    typeof bench.computeMedianMs === 'number' &&
    bench.computeMedianMs <= LOADING_SPEED_STANDARDS.computeResults1000RunnersMs;
  const summaryPass =
    typeof bench.summaryMedianMs === 'number' &&
    bench.summaryMedianMs <= LOADING_SPEED_STANDARDS.liveSummary1000RunnersMs;
  if (!computePass) {
    allViolations.push(
      `computeResults(1,000 runners / 3,052 scans) median ${bench.computeMedianMs} ms exceeds ${LOADING_SPEED_STANDARDS.computeResults1000RunnersMs} ms budget`,
    );
  }
  if (!summaryPass) {
    allViolations.push(
      `buildPublicLiveResultsSnapshot(1,000 runners) median ${bench.summaryMedianMs} ms exceeds ${LOADING_SPEED_STANDARDS.liveSummary1000RunnersMs} ms budget`,
    );
  }
  console.log(
    `[${computePass ? 'PASS' : 'FAIL'}] computeResults(1,000 runners / 3,052 scans) median: ${bench.computeMedianMs}/${LOADING_SPEED_STANDARDS.computeResults1000RunnersMs} ms`,
  );
  console.log(
    `[${summaryPass ? 'PASS' : 'FAIL'}] buildPublicLiveResultsSnapshot(1,000 runners) median: ${bench.summaryMedianMs}/${LOADING_SPEED_STANDARDS.liveSummary1000RunnersMs} ms`,
  );

  if (allViolations.length > 0) {
    console.error('\nBudget violations:');
    for (const v of allViolations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  console.log('\nPERF_BUDGETS_PASS');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
