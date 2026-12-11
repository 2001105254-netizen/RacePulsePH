export const LOADING_SPEED_STANDARDS = {
  lcpMs: 2500,
  inpMs: 200,
  cls: 0.1,
  warmTabSwitchMs: 300,
  computeResults1000RunnersMs: 45,
  liveSummary1000RunnersMs: 60,
} as const;

export interface BundleBudgetSpec {
  id: string;
  label: string;
  pattern: RegExp;
  sampleFileName: string;
  maxRawBytes: number;
  maxGzipBytes: number;
}

const KB = 1024;

export const BUNDLE_BUDGETS: readonly BundleBudgetSpec[] = [
  {
    id: 'entry-js',
    label: 'Entry JS (index-*.js)',
    pattern: /^index-.*\.js$/,
    sampleFileName: 'index-sample.js',
    maxRawBytes: 250 * KB,
    maxGzipBytes: 75 * KB,
  },
  {
    id: 'entry-css',
    label: 'Entry CSS (index-*.css)',
    pattern: /^index-.*\.css$/,
    sampleFileName: 'index-sample.css',
    maxRawBytes: 320 * KB,
    maxGzipBytes: 55 * KB,
  },
  {
    id: 'timing-console',
    label: 'Timing Console (TimingConsole-*.js)',
    pattern: /^TimingConsole-.*\.js$/,
    sampleFileName: 'TimingConsole-sample.js',
    maxRawBytes: 220 * KB,
    maxGzipBytes: 65 * KB,
  },
  {
    id: 'my-race-events',
    label: 'My Race Events (MyRaceEventsPanel-*.js)',
    pattern: /^MyRaceEventsPanel-.*\.js$/,
    sampleFileName: 'MyRaceEventsPanel-sample.js',
    maxRawBytes: 140 * KB,
    maxGzipBytes: 42 * KB,
  },
  {
    id: 'runner-dashboard',
    label: 'Runner Dashboard (RunnerDashboard-*.js)',
    pattern: /^RunnerDashboard-.*\.js$/,
    sampleFileName: 'RunnerDashboard-sample.js',
    maxRawBytes: 180 * KB,
    maxGzipBytes: 55 * KB,
  },
  {
    id: 'socials-dashboard',
    label: 'Socials Dashboard (SocialsDashboard-*.js)',
    pattern: /^SocialsDashboard-.*\.js$/,
    sampleFileName: 'SocialsDashboard-sample.js',
    maxRawBytes: 60 * KB,
    maxGzipBytes: 20 * KB,
  },
  {
    id: 'admin-dashboard',
    label: 'Admin Dashboard (AdminDashboard-*.js)',
    pattern: /^AdminDashboard-.*\.js$/,
    sampleFileName: 'AdminDashboard-sample.js',
    maxRawBytes: 95 * KB,
    maxGzipBytes: 30 * KB,
  },
];

export const FORBIDDEN_EAGER_VENDORS = {
  entry: [
    'vendor-map',
    'vendor-draw',
    'vendor-pdf',
    'vendor-canvas',
    'vendor-qr',
    'vendor-spreadsheet',
    'vendor-zip',
    'vendor-react-server',
    'motionFeatures',
  ],
  timingConsole: [
    'vendor-map',
    'vendor-draw',
    'vendor-pdf',
    'vendor-canvas',
    'vendor-qr',
    'vendor-spreadsheet',
    'vendor-react-server',
  ],
  myRaceEvents: [
    'EventDataViewer',
    'DashboardScheduleCalendar',
    'vendor-map',
    'vendor-pdf',
    'vendor-spreadsheet',
  ],
  runnerDashboard: [
    'vendor-map',
    'vendor-draw',
    'vendor-pdf',
    'vendor-spreadsheet',
    'vendor-firebase-storage',
    'AccountPrivacyModal',
    'e2eFixtures',
    'presets-',
  ],
  socialsDashboard: [
    'vendor-map',
    'vendor-draw',
    'vendor-pdf',
    'vendor-spreadsheet',
    'vendor-firebase-storage',
    'AccountPrivacyModal',
    'PublicRunnerProfileDialog',
    'SocialPostComposerDialog',
    'ReportContentDialog',
    'e2eFixtures',
    'presets-',
  ],
  runnerExplore: [
    'vendor-map',
    'vendor-draw',
    'vendor-firebase-storage',
  ],
} as const;

export interface DistAssetMetric {
  fileName: string;
  rawBytes: number;
  gzipBytes: number;
}

export interface BudgetEvaluationRow {
  id: string;
  label: string;
  fileName: string | null;
  rawBytes: number;
  gzipBytes: number;
  maxRawBytes: number;
  maxGzipBytes: number;
  pass: boolean;
}

export interface BudgetEvaluationResult {
  pass: boolean;
  violations: string[];
  report: BudgetEvaluationRow[];
}

export interface EvaluateBudgetsOptions {
  entryJsFileName?: string;
  entryCssFileName?: string;
}

export function evaluateDistAssetBudgets(
  assets: readonly DistAssetMetric[],
  options: EvaluateBudgetsOptions = {},
): BudgetEvaluationResult {
  const violations: string[] = [];
  const report: BudgetEvaluationRow[] = [];

  for (const spec of BUNDLE_BUDGETS) {
    let matched: DistAssetMetric | undefined;
    if (spec.id === 'entry-js' && options.entryJsFileName) {
      matched = assets.find((asset) => asset.fileName === options.entryJsFileName);
    } else if (spec.id === 'entry-css' && options.entryCssFileName) {
      matched = assets.find((asset) => asset.fileName === options.entryCssFileName);
    }
    if (!matched) {
      const candidates = assets.filter((asset) => spec.pattern.test(asset.fileName));
      matched = candidates.sort((a, b) => b.rawBytes - a.rawBytes)[0];
    }
    if (!matched) {
      violations.push(`${spec.label}: missing built asset matching ${spec.pattern}`);
      report.push({
        id: spec.id,
        label: spec.label,
        fileName: null,
        rawBytes: 0,
        gzipBytes: 0,
        maxRawBytes: spec.maxRawBytes,
        maxGzipBytes: spec.maxGzipBytes,
        pass: false,
      });
      continue;
    }

    const rawOk = matched.rawBytes <= spec.maxRawBytes;
    const gzipOk = matched.gzipBytes <= spec.maxGzipBytes;
    const pass = rawOk && gzipOk;

    if (!rawOk) {
      violations.push(
        `${spec.label} (${matched.fileName}) raw ${(matched.rawBytes / KB).toFixed(1)} kB exceeds ${(spec.maxRawBytes / KB).toFixed(1)} kB budget`,
      );
    }
    if (!gzipOk) {
      violations.push(
        `${spec.label} (${matched.fileName}) gzip ${(matched.gzipBytes / KB).toFixed(1)} kB exceeds ${(spec.maxGzipBytes / KB).toFixed(1)} kB budget`,
      );
    }

    report.push({
      id: spec.id,
      label: spec.label,
      fileName: matched.fileName,
      rawBytes: matched.rawBytes,
      gzipBytes: matched.gzipBytes,
      maxRawBytes: spec.maxRawBytes,
      maxGzipBytes: spec.maxGzipBytes,
      pass,
    });
  }

  return {
    pass: violations.length === 0,
    violations,
    report,
  };
}

export function evaluateEagerImportIsolation(
  indexHtml: string,
  chunkStaticImports: Record<string, readonly string[]>,
): { pass: boolean; violations: string[] } {
  const violations: string[] = [];

  for (const forbidden of FORBIDDEN_EAGER_VENDORS.entry) {
    if (indexHtml.includes(forbidden)) {
      violations.push(`dist/index.html eagerly references forbidden chunk "${forbidden}"`);
    }
  }

  const checkChunk = (chunkPrefix: string, forbiddenList: readonly string[]) => {
    const match = Object.entries(chunkStaticImports).find(([name]) => name.startsWith(chunkPrefix));
    if (!match) return;
    const [chunkName, imports] = match;
    for (const forbidden of forbiddenList) {
      if (imports.some((spec) => spec.includes(forbidden))) {
        violations.push(`${chunkName} statically imports forbidden chunk "${forbidden}"`);
      }
    }
  };

  checkChunk('index-', FORBIDDEN_EAGER_VENDORS.entry);
  checkChunk('TimingConsole-', FORBIDDEN_EAGER_VENDORS.timingConsole);
  checkChunk('MyRaceEventsPanel-', FORBIDDEN_EAGER_VENDORS.myRaceEvents);
  checkChunk('RunnerDashboard-', FORBIDDEN_EAGER_VENDORS.runnerDashboard);
  checkChunk('SocialsDashboard-', FORBIDDEN_EAGER_VENDORS.socialsDashboard);
  checkChunk('RunnerExplorePanel-', FORBIDDEN_EAGER_VENDORS.runnerExplore);

  return {
    pass: violations.length === 0,
    violations,
  };
}
