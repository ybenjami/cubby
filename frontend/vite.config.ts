import { defineConfig } from 'vitest/config';
import type { PluginOption, ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';

const cubbyGreeting: PluginOption = {
  name: 'cubby-greeting',
  apply: 'serve',
  configureServer(server: ViteDevServer) {
    server.httpServer?.once('listening', () => {
      console.log('\n  Cubby is running at http://localhost:5173\n');
    });
  },
};

export default defineConfig({
  // react() is typed against a different nested Vite instance than the one
  // vitest/config re-exports. The structural shape is the same; a single
  // narrowing cast keeps both the dev server and the test runner happy.
  plugins: [react() as unknown as PluginOption, cubbyGreeting],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // The API binds to 127.0.0.1 only; `localhost` may resolve to ::1.
      '/api': {
        target: 'http://127.0.0.1:5174',
        changeOrigin: true,
        ws: false,
      },
    },
  },
  test: {
    environment: 'happy-dom',
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    globals: false,
    setupFiles: ['./tests/setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.{ts,tsx}'],
      thresholds: {
        lines: 80,
        statements: 80,
        branches: 80,
        functions: 80,
      },
    },
  },
});
