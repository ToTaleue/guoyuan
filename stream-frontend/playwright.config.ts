import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  timeout: 45_000,
  use: {
    baseURL: process.env.DASHBOARD_URL || 'http://127.0.0.1:18765',
    channel: process.env.BROWSER_CHANNEL || undefined,
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
  },
})
