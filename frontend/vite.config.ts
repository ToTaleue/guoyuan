import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'GUOYUAN_')
  const gateway = env.GUOYUAN_GATEWAY_URL || 'http://127.0.0.1:18080'

  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy: {
        '^/grafana(?:/|$)': { target: env.GUOYUAN_GRAFANA_ORIGIN || 'http://127.0.0.1:13000' },
        '^/api(?:/|$)': { target: gateway },
        '^/ws(?:/|[?]|$)': { target: gateway, ws: true },
      },
    },
  }
})
