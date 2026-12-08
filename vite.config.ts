import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import {LOCAL_RUNTIME_WATCH_IGNORE} from './src/lib/viteWatchIgnore';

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
  ui: /[\\/]node_modules[\\/](?:lucide-react|motion|framer-motion)[\\/]/,
  reactServer: /[\\/]node_modules[\\/]react-dom[\\/](?:server|cjs[\\/]react-dom-server)/,
  react: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
};

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    optimizeDeps: {
      entries: ['index.html'],
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'lucide-react',
        'motion/react',
        'firebase/app',
        'firebase/auth',
        'firebase/firestore',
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
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify: file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {ignored: LOCAL_RUNTIME_WATCH_IGNORE},
    },
  };
});
