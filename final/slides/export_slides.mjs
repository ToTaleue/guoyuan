import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '../..')
const require = createRequire(import.meta.url)
const { chromium } = require(resolve(repoRoot, 'stream-frontend/node_modules/@playwright/test'))

const htmlPath = resolve(__dirname, 'architecture-deck.html')
const outDir = resolve(repoRoot, 'final/assets/slides')
mkdirSync(outDir, { recursive: true })

const names = [
  '01-tech-architecture.png',
  '02-dual-data-flow.png',
  '03-bonus-highlights.png',
  '04-verification-boundaries.png',
  '05-closing.png',
]

const browser = await chromium.launch()
try {
  const page = await browser.newPage({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 2,
  })
  for (let i = 0; i < names.length; i++) {
    const url = `${pathToFileURL(htmlPath).href}?export=1&slide=${i + 1}`
    await page.goto(url, { waitUntil: 'load' })
    await page.evaluate(() => document.fonts?.ready)
    await page.waitForTimeout(120)
    const outPath = resolve(outDir, names[i])
    await page.screenshot({ path: outPath, fullPage: false })
    console.log(`exported ${outPath}`)
  }
} finally {
  await browser.close()
}
