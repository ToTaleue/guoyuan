import { createReadStream, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { createGunzip, gunzipSync } from 'node:zlib'
import { expect, test } from '@playwright/test'

const data = new URL('../../cleaned-data/', import.meta.url)
const contentPackage = process.env.WORKBENCH_SOURCES_PACKAGE === 'smoke' ? 'smoke' : 'release'
const content = new URL(`content-delivery/${contentPackage}/`, data)
const categories = ['prices', 'indicators', 'calendar', 'news', 'research']

type FileEntry = { sourceId: string; name: string; category: string; rows: number; contentId: string | null; dictionary: boolean;
  sheets: { sheet: string; rows: number; sampleRow: number; sampleColumn: string }[] }

function manifest<T>(directory: URL): T {
  return JSON.parse(readFileSync(new URL('manifest.json', directory), 'utf8')) as T
}

async function contentCounts() {
  const spec = manifest<{ tables: { dwd_content_item: { columns: string[] } } }>(content)
  const index = spec.tables.dwd_content_item.columns.indexOf('source_file_id')
  const counts = new Map<string, number>()
  const input = createReadStream(new URL('dwd_content_item.jsonl.gz', content)).pipe(createGunzip())
  for await (const row of createInterface({ input, crlfDelay: Infinity })) {
    const id: string = JSON.parse(row)[index]
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return counts
}

test('reconciles the release source files and opens their evidence from the workbench', async ({ page }) => {
  const url = process.env.WORKBENCH_SOURCES_URL
  test.skip(!url, 'Requires a workbench restored with the the matching content package and warehouse package')
  test.setTimeout(480_000)
  page.setDefaultTimeout(20_000)
  const history = manifest<{ datasets: {
    sources: { sha256: string; source_name: string }[]; dictionary: { rows: number }; facts: { rows: number }
  }[] }>(new URL('warehouse/', data))
  const contentNames: [string, string][] = gunzipSync(readFileSync(new URL('source_file.jsonl.gz', content)))
    .toString().trim().split('\n').map(row => JSON.parse(row))
  const expectedNames = new Map([
    ...history.datasets.flatMap(dataset => dataset.sources.map(source => [source.sha256, source.source_name] as const)),
    ...contentNames,
  ])
  const expectedCounts = contentCounts()

  await page.goto(`${url}/catalog`)
  await page.getByLabel('用户名').fill(process.env.GUOYUAN_AUTH_ADMIN_USERNAME || 'admin')
  await page.getByLabel('密码').fill(process.env.GUOYUAN_AUTH_ADMIN_PASSWORD || '')
  const catalogResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/data/sources', { timeout: 60_000 })
  await page.getByRole('button', { name: /^登\s*录$/ }).click()
  const response = await catalogResponse
  expect(response.status(), await response.text()).toBe(200)
  const files: FileEntry[] = await response.json()
  expect(new Map(files.map(file => [file.sourceId, file.name]))).toEqual(expectedNames)
  expect(files).toHaveLength(expectedNames.size)
  const counts = await expectedCounts
  expect(new Map(files.filter(file => file.contentId).map(file => [file.sourceId, file.rows]))).toEqual(counts)
  history.datasets.forEach((dataset, index) => {
    const included = files.filter(file => file.category === categories[index])
    expect(included.filter(file => !file.dictionary).reduce((total, file) => total + file.rows, 0)).toBe(dataset.facts.rows)
    if (index === 0) expect(included.find(file => file.dictionary)?.rows).toBe(dataset.dictionary.rows)
  })
  const workbook = files.find(file => file.name === '指标集1_数据.xlsx')
  expect(workbook?.sheets.map(sheet => sheet.sheet)).toEqual(Array.from({ length: 31 }, (_, index) => `X${String(index + 1).padStart(2, '0')}`))

  console.log(`发布包与目录已对上 ${files.length} 份文件`)

  await page.getByRole('button', { name: '逐文件核对' }).click()
  await expect(page).toHaveURL(/tab=files/)
  const table = page.locator('.source-file-table')
  await expect(table).toBeVisible()
  const dialog = page.getByRole('dialog')
  const search = page.getByRole('textbox', { name: '搜索源文件' })
  for (const category of categories) {
    await page.getByLabel('数据类别').selectOption(category)
    const group = files.filter(file => file.category === category)
    for (let offset = 0; offset < group.length; offset += 20) {
      await expect(table.locator('tbody tr > td:first-child')).toHaveText(group.slice(offset, offset + 20).map(file => file.name))
      if (offset + 20 < group.length) await page.locator('.source-file-pages .ant-pagination-next').click()
    }
  }

  await page.getByLabel('数据类别').selectOption('')
  for (const file of files.filter(file => !file.contentId)) {
    await search.fill(file.name)
    const row = table.getByRole('row').filter({ has: page.getByText(file.name, { exact: true }) })
    if (file.sheets.length > 1) await row.locator('summary').click()
    const buttons = row.getByRole('button')
    await expect(buttons).toHaveCount(file.sheets.length || 1)
    for (let index = 0; index < (file.sheets.length || 1); index++) {
      const sheet = file.sheets[index]
      await buttons.nth(index).click()
      await expect(dialog.getByText(file.name, { exact: true })).toBeVisible()
      await expect(dialog.locator('.source-highlight-row td').first(), `${file.name} ${sheet?.sheet ?? ''}`)
        .toHaveText(String(sheet?.sampleRow ?? 2), { timeout: 60_000 })
      if (sheet?.sampleColumn) await expect(dialog.locator('.source-highlight-cell')).not.toBeEmpty()
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
    }
  }

  console.log('全部结构化文件与工作表的原件定位已通过')

  const token = await page.evaluate(() => JSON.parse(sessionStorage.getItem('guoyuan.auth.session') || '{}').accessToken as string)
  const headers = { Authorization: `Bearer ${token}` }
  const contents = files.filter(file => file.contentId)
  const batchSize = 8
  for (let offset = 0; offset < contents.length; offset += batchSize) {
    const batch = contents.slice(offset, offset + batchSize).map(async file => {
      const detail = await page.request.get(`${url}/api/data/content/${file.contentId}`, { headers })
      try {
        expect(detail.status(), file.name).toBe(200)
        const body = await detail.json()
        expect(body.source.sourceId).toBe(file.sourceId)
        expect(body.source.fileName).toBe(file.name)
        expect(body.sections.length + body.images.length, file.name).toBeGreaterThan(0)
      } finally {
        await detail.dispose()
      }
    })
    // Keep the release audit inside the gateway's normal data request limit.
    await Promise.all([...batch, delay(250)])
  }
  const samples = [...contents.filter(file => file.category === 'news'), contents.find(file => file.category === 'research')!]
  for (const file of samples) {
    await search.fill(file.name)
    await table.getByRole('button', { name: '查看记录' }).click()
    await expect(dialog.getByRole('button', { name: '源内容' })).toHaveAttribute('aria-pressed', 'true')
    await expect(dialog.getByText(file.name, { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  }
  console.log(`已核对 ${files.length} 份文件，逐项查验 ${contents.length} 个舆情或研报记录，并打开全部结构化文件和工作表预览`)
})
