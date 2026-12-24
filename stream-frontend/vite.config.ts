import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  resolve: { dedupe: ['react', 'react-dom'] },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'render', test: /node_modules[\\/]zrender[\\/]/ },
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
          ],
        },
      },
    },
  },
  server: {
    fs: { allow: ['.', '../frontend/src/features'] },
    proxy: {
      '/api': { target: 'http://127.0.0.1:18765' },
      '/ws': { target: 'ws://127.0.0.1:18765', ws: true },
    },
  },
})
