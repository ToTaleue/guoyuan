import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'GUOYUAN_')
  const gateway = env.GUOYUAN_GATEWAY_URL || 'http://127.0.0.1:18080'

  return {
    plugins: [react()],
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              { name: 'echarts', test: /[\\/]echarts[\\/]lib[\\/]/ },
              { name: 'zrender', test: /[\\/]zrender[\\/]lib[\\/]/, priority: 10 },
            ],
          },
        },
      },
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy: {
        '^/api(?:/|$)': { target: gateway },
        '^/ws(?:/|[?]|$)': { target: gateway, ws: true },
      },
    },
  }
})
