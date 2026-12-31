import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * P1-2: Zero-dependency Rollup/Vite plugin that emits `/pda-precache.json`
 * containing the deduplicated `/assets/...` JS/CSS graph for the app entry,
 * V4AppLayout shell, and `/pda` route chunk so `public/sw.js` can precache
 * cold-offline PDA boot assets at Service Worker `install` time.
 */
function pdaPrecacheManifestPlugin(): Plugin {
  return {
    name: 'cherry-pda-precache-manifest',
    apply: 'build',
    generateBundle(_options, bundle) {
      type BundleChunk = {
        type: 'chunk';
        fileName: string;
        isEntry: boolean;
        facadeModuleId: string | null;
        imports: string[];
        modules: Record<string, unknown>;
        viteMetadata?: { importedCss?: Set<string> };
      };

      const chunks = new Map<string, BundleChunk>();
      const roots: string[] = [];

      for (const [fileName, output] of Object.entries(bundle)) {
        if (output.type !== 'chunk') continue;
        const chunk = output as unknown as BundleChunk;
        chunks.set(fileName, chunk);

        const facade = (chunk.facadeModuleId ?? '').replace(/\\/g, '/');
        const moduleIds = Object.keys(chunk.modules ?? {}).map((m) => m.replace(/\\/g, '/'));
        const isPdaChunk =
          facade.includes('/src/pages/PDA/') ||
          moduleIds.some((m) => m.includes('/src/pages/PDA/index.tsx'));
        const isShellChunk = facade.includes('/src/layouts/v4/V4AppLayout.tsx');

        if (chunk.isEntry || isPdaChunk || isShellChunk) {
          roots.push(fileName);
        }
      }

      const visited = new Set<string>();
      const assets = new Set<string>();
      const queue = [...roots];

      while (queue.length > 0) {
        const currentName = queue.shift()!;
        if (visited.has(currentName)) continue;
        visited.add(currentName);

        const chunk = chunks.get(currentName);
        if (!chunk) continue;

        assets.add(`/${chunk.fileName.replace(/^\/+/, '')}`);
        const cssSet = chunk.viteMetadata?.importedCss;
        if (cssSet) {
          for (const cssFile of cssSet) {
            assets.add(`/${cssFile.replace(/^\/+/, '')}`);
          }
        }
        for (const dep of chunk.imports ?? []) {
          if (!visited.has(dep)) queue.push(dep);
        }
      }

      this.emitFile({
        type: 'asset',
        fileName: 'pda-precache.json',
        source: `${JSON.stringify({ version: 1, assets: Array.from(assets).sort() }, null, 2)}\n`,
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), pdaPrecacheManifestPlugin()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/[\\/](axios|dayjs|lucide-react|zustand)[\\/]/.test(id)) return 'vendor-utils';
          if (/[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id)) {
            return 'vendor-react';
          }
          if (/[\\/](rc-|@rc-component)/.test(id)) return 'vendor-rc';
          return undefined;
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api/v1': {
        // Explicit IPv4: the API binds 127.0.0.1, while "localhost" can resolve
        // to ::1 on Windows and miss the listener.
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
});
