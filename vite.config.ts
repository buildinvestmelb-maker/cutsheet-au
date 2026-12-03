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
  base: './',
  plugins: [react(), tailwindcss()],
  define: {
    __DA_VERCEL_ENV__: JSON.stringify(vercelEnv),
    __DA_BRIDGE_EXTRA_ORIGINS__: JSON.stringify(isProdBuild ? '' : extraOriginsRaw),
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
  build: {
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('maplibre-gl')) return 'vendor-maplibre';
          if (id.includes('three')) return 'vendor-three';
          if (id.includes('@turf')) return 'vendor-turf';
          if (id.includes('jspdf')) return 'vendor-jspdf';
          if (id.includes('geotiff')) return 'vendor-geotiff';
          if (id.includes('proj4')) return 'vendor-proj4';
          return undefined;
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
});
