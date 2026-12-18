/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type ProxyOptions } from 'vite'

// The app calls /api on its own origin. By default the dev server sends it to the mock server
// (`npm run mock`, port 4010), which serves paths without the /api prefix. Set
// VITE_API_PROXY_TARGET, for example to http://localhost:8080, to use a real api instead.
const MOCK_SERVER = 'http://localhost:4010'

function apiProxy(target: string | undefined): ProxyOptions {
  if (!target) {
    return { target: MOCK_SERVER, rewrite: (path) => path.replace(/^\/api/, '') }
  }
  return { target }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_API_')
  return {
    plugins: [react()],
    server: {
      port: 5173,
      strictPort: true,
      proxy: { '/api': apiProxy(env.VITE_API_PROXY_TARGET) },
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
    },
  }
})
