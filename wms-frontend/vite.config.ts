import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('echarts') || id.includes('zrender')) return 'vendor-echarts';
          if (id.includes('@dnd-kit')) return 'vendor-dnd';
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
