import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

const RUNTIME_PUBLIC_FILES = [
  'favicon.ico',
  'favicon.svg',
  'plantilla_encuesta_survey123.geojson',
  'web-ifc.wasm',
  'web-ifc-mt.wasm',
  'web-ifc-mt.worker.js',
  'web-ifc-node.wasm',
];

function copyRuntimePublicAssets() {
  return {
    name: 'copy-runtime-public-assets',
    closeBundle() {
      const publicDir = path.resolve('public');
      const distDir = path.resolve('dist');
      if (!fs.existsSync(publicDir) || !fs.existsSync(distDir)) return;
      for (const file of RUNTIME_PUBLIC_FILES) {
        const src = path.join(publicDir, file);
        const dest = path.join(distDir, file);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, dest);
        }
      }
    }
  };
}

export default defineConfig({
  base: process.env.VITE_BASE || '/geovisor/',
  plugins: [copyRuntimePublicAssets()],
  json: {
    // Permitir imports de JSON como módulos ES (default en Vite 5)
    stringify: false,
  },
  optimizeDeps: {
    exclude: ['web-ifc'],
  },
  server: {
    port: 3001,
    open: true,
    proxy: {
      '/geovisor/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/geovisor\/api/, '/api')
      },
      '/bim/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/bim\/api/, '/api')
      },
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true
      }
    },
    watch: {
      // Excluir archivos IFC del watcher para evitar EBUSY en Windows con archivos grandes
      ignored: ['**/public/models/**', '**/public/*.ifc', '**/public/ifc/**', '**/dist/**', '**/01_MANUALES_Y_DOCUMENTACION/**', '**/02_APLICATIVO_PRODUCCION/**']
    }
  },
  preview: {},
  build: {
    target: 'esnext',
    copyPublicDir: false,
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'vendor-three';
          if (id.includes('node_modules/web-ifc')) return 'vendor-web-ifc';
          if (id.includes('node_modules/maplibre-gl')) return 'vendor-maplibre';
        }
      }
    }
  }
});

