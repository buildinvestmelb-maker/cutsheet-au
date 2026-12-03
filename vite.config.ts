import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { buildFrameAncestorsCsp } from './src/bridge/originGuard.ts';

const vercelEnv = process.env.VERCEL_ENV || process.env.VITE_VERCEL_ENV || '';
const extraOriginsRaw = process.env.VITE_BRIDGE_EXTRA_ORIGINS || '';
const isProdBuild = vercelEnv.trim().toLowerCase() === 'production';
const frameAncestorsCsp = buildFrameAncestorsCsp({
  extraOriginsRaw,
  vercelEnv,
});

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __DA_VERCEL_ENV__: JSON.stringify(vercelEnv),
    __DA_BRIDGE_EXTRA_ORIGINS__: JSON.stringify(isProdBuild ? '' : extraOriginsRaw),
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    include: ['geotiff', 'proj4'],
    exclude: ['maplibre-gl'],
  },
  server: {
    allowedHosts: true,
    headers: {
      'Content-Security-Policy': frameAncestorsCsp,
    },
  },
  preview: {
    allowedHosts: true,
    headers: {
      'Content-Security-Policy': frameAncestorsCsp,
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'api/**/*.test.ts'],
  },
});
