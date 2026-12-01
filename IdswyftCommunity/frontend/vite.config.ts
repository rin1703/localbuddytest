import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import basicSsl from '@vitejs/plugin-basic-ssl'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, URL } from 'node:url'

/**
 * Copy @mediapipe/tasks-vision WASM assets into dist/mediapipe/wasm so Active
 * Liveness loads WebAssembly locally from 'self' inside Docker/iframe deployments.
 */
function copyMediapipeWasmPlugin(): Plugin {
  const candidates = [
    path.resolve(__dirname, 'node_modules/@mediapipe/tasks-vision/wasm'),
    path.resolve(__dirname, '../node_modules/@mediapipe/tasks-vision/wasm'),
  ];
  return {
    name: 'copy-mediapipe-wasm',
    closeBundle() {
      const srcDir = candidates.find((p) => fs.existsSync(p));
      if (!srcDir) return;
      const destDir = path.resolve(__dirname, 'dist/mediapipe/wasm');
      fs.mkdirSync(destDir, { recursive: true });
      for (const file of fs.readdirSync(srcDir)) {
        fs.copyFileSync(path.join(srcDir, file), path.join(destDir, file));
      }
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), basicSsl(), copyMediapipeWasmPlugin()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    host: true,
    strictPort: true,
    hmr: {
      port: 5173
    },
    watch: {
      usePolling: true,
      interval: 100
    },
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        secure: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    minify: 'terser',
    chunkSizeWarningLimit: 1000,
    target: ['es2020', 'chrome87', 'firefox78', 'safari14', 'edge88'],
  },
  define: {
    'process.env': {},
  },
})