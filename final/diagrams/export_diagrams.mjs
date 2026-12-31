import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '../..')
const require = createRequire(import.meta.url)
const { chromium } = require(resolve(repoRoot, 'stream-frontend/node_modules/@playwright/test'))

const htmlPath = resolve(__dirname, 'delivery-diagrams.html')
const outDir = resolve(repoRoot, 'final/assets/diagrams')
mkdirSync(outDir, { recursive: true })

const diagrams = [
  { id: 1, file: '01-product-architecture.png', width: 1840, height: 960 },
  { id: 2, file: '02-er-diagram.png', width: 1920, height: 1140 },
  { id: 3, file: '03-realtime-push-paths.png', width: 1920, height: 1054 },
]

const browser = await chromium.launch()
try {
  for (const d of diagrams) {
    const page = await browser.newPage({
      viewport: { width: d.width, height: d.height },
      deviceScaleFactor: 2,
    })
    const url = `${pathToFileURL(htmlPath).href}?export=1&diagram=${d.id}`
    await page.goto(url, { waitUntil: 'load' })
    await page.evaluate(() => document.fonts?.ready)
    await page.waitForTimeout(120)
    const outPath = resolve(outDir, d.file)
    await page.screenshot({ path: outPath, fullPage: false })
    await page.close()
    console.log(`exported ${outPath} (${d.width * 2}x${d.height * 2})`)
  }
} finally {
  await browser.close()
}
