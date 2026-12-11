import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {LOCAL_RUNTIME_WATCH_IGNORE} from './src/lib/viteWatchIgnore';

const pkgJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as { version?: string };
const appVersion = String(pkgJson.version || '1.0.0');

const NON_WEB_WATCH_IGNORE: RegExp[] = [
  /[\\/](?:\.worktrees|android|gpx-studio|output|prototypes|release|rfid-bridge|rfid-station|functions|tmp|dist|my-app|signing)[\\/]/i,
];

const PKG_PATTERNS = {
  terraDraw: /[\\/]node_modules[\\/](?:terra-draw|terra-draw-maplibre-gl-adapter)[\\/]/,
  maplibre: /[\\/]node_modules[\\/]maplibre-gl[\\/]/,
  firebaseAppCheck: /[\\/]node_modules[\\/](?:@firebase[\\/]app-check|firebase[\\/]app-check)[\\/]/,
  firebaseStorage: /[\\/]node_modules[\\/](?:@firebase[\\/]storage|firebase[\\/]storage)[\\/]/,
  firebase: /[\\/]node_modules[\\/](?:firebase|@firebase)[\\/]/,
  zip: /[\\/]node_modules[\\/]fflate[\\/]/,
  spreadsheet: /[\\/]node_modules[\\/](?:read-excel-file|saxen)[\\/]/,
  pdf: /[\\/]node_modules[\\/](?:jspdf|jspdf-autotable|dompurify|canvg)[\\/]/,
  html2canvas: /[\\/]node_modules[\\/]html2canvas[\\/]/,
  qr: /[\\/]node_modules[\\/](?:html5-qrcode|qrcode(?:\.react)?|jsqr|zxing-wasm)[\\/]/,
  ui: /[\\/]node_modules[\\/]lucide-react[\\/]/,
  reactServer: /[\\/]node_modules[\\/]react-dom[\\/](?:server|cjs[\\/]react-dom-server)/,
  react: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
};

/**
 * Keeps the inline `.startup-screen` first paint independent of the main app
 * stylesheet by preloading the built entry CSS and letting `src/main.tsx`
 * activate it before mounting React (CSP-safe: zero inline scripts or onload attrs).
 */
function nonBlockingEntryCss() {
  return {
    name: 'racepulse-non-blocking-entry-css',
    apply: 'build' as const,
    transformIndexHtml: {
      order: 'post' as const,
      handler(html: string) {
        return html.replace(
          /<link\s+rel="stylesheet"\s+(crossorigin\s+)?href="(\/assets\/index-[^"]+\.css)"\s*\/?>/i,
          '<link id="app-entry-css" rel="preload" as="style" $1href="$2">',
        );
      },
    },
  };
}

export default defineConfig(() => {
  return {
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
    },
    plugins: [react(), tailwindcss(), nonBlockingEntryCss()],
    optimizeDeps: {
      entries: ['index.html'],
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'lucide-react',
        'motion/react',
        'clsx',
        'tailwind-merge',
        'class-variance-authority',
        'firebase/app',
        'firebase/auth',
        'firebase/firestore',
        '@capacitor/core',
        '@capacitor/app',
        '@capacitor/geolocation',
        'qrcode.react',
      ],
      exclude: ['zxing-wasm'],
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      // Upstream maplibre-gl alone is ~1,111 kB minified (~307 kB gzip); 1150 kB catches regressions cleanly.
      chunkSizeWarningLimit: 1150,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('vite/preload-helper') || id.includes('commonjsHelpers')) {
              return 'vendor-react';
            }
            if (!id.includes('node_modules')) {
              return undefined;
            }
            if (PKG_PATTERNS.terraDraw.test(id)) return 'vendor-draw';
            if (PKG_PATTERNS.maplibre.test(id)) return 'vendor-map';
            if (PKG_PATTERNS.firebaseAppCheck.test(id)) return 'vendor-firebase-appcheck';
            if (PKG_PATTERNS.firebaseStorage.test(id)) return 'vendor-firebase-storage';
            if (PKG_PATTERNS.firebase.test(id)) return 'vendor-firebase';
            if (PKG_PATTERNS.zip.test(id)) return 'vendor-zip';
            if (PKG_PATTERNS.spreadsheet.test(id)) return 'vendor-spreadsheet';
            if (PKG_PATTERNS.pdf.test(id)) return 'vendor-pdf';
            if (PKG_PATTERNS.html2canvas.test(id)) return 'vendor-canvas';
            if (PKG_PATTERNS.qr.test(id)) return 'vendor-qr';
            if (PKG_PATTERNS.ui.test(id)) return 'vendor-ui';
            if (PKG_PATTERNS.reactServer.test(id)) return 'vendor-react-server';
            if (PKG_PATTERNS.react.test(id)) return 'vendor-react';
            return undefined;
          },
        },
      },
    },
    server: {
      fs: {
        deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.secret*'],
      },
      // Pre-transform critical entry and workspace shells on dev server boot to avoid cold waterfalls.
      warmup: {
        clientFiles: [
          './index.html',
          './src/main.tsx',
          './src/App.tsx',
          './src/index.css',
          './src/components/PublicRaceLanding.tsx',
          './src/components/AuthorizedWorkspace.tsx',
          './src/components/RunnerDashboard.tsx',
        ],
      },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify: file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch:
        process.env.DISABLE_HMR === 'true'
          ? null
          : { ignored: [...LOCAL_RUNTIME_WATCH_IGNORE, ...NON_WEB_WATCH_IGNORE] },
    },
  };
});
