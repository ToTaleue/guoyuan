import { mkdir, readFile, writeFile } from 'node:fs/promises'
import react from '@vitejs/plugin-react'
import { build } from 'vite'

// The deliverable contains private competition data. Keep it out of the tracked app and dist.
const snapshot = JSON.parse(await readFile('public/data/market.json', 'utf8'))
if (!snapshot.assets?.length || !snapshot.asOf) throw new Error('请先运行 pnpm snapshot')
const icon = (await readFile('public/mark.svg')).toString('base64')
const result = await build({
  configFile: false,
  plugins: [react()],
  base: './',
  build: {
    write: false,
    cssCodeSplit: false,
    modulePreload: false,
    rolldownOptions: { output: { codeSplitting: false } },
  },
})
const files = result.output
const chunks = files.filter((file) => file.type === 'chunk')
const styles = files.filter((file) => file.fileName.endsWith('.css'))
const html = files.find((file) => file.fileName === 'index.html')?.source
if (chunks.length !== 1 || styles.length !== 1 || typeof html !== 'string') {
  throw new Error('离线构建需要单个入口文件和样式表')
}
const data = JSON.stringify(snapshot).replaceAll('<', '\\u003c')
const code = chunks[0].code.replace(/<\/script/gi, '<\\/script')
const page = html
  .replace(/<script type="module"[^>]*><\/script>/, '')
  .replace(/<link rel="stylesheet"[^>]*>/, () => '<style>' + styles[0].source + '</style>')
  .replace(/href="(?:\.\/|\/)mark\.svg"/, 'href="data:image/svg+xml;base64,' + icon + '"')
  .replace(
    '</body>',
    () =>
      '<script type="application/json" id="snapshot">' +
      data +
      '</script>\n<script type="module">' +
      code +
      '</script>\n</body>',
  )
if (/<(?:script [^>]*src=|link [^>]*href="(?!data:))/.test(page.slice(0, page.indexOf('<body>')))) {
  throw new Error('离线文件仍引用外部资源')
}
await mkdir('offline', { recursive: true })
await writeFile('offline/guoyuan.html', page)
console.log('已生成 offline/guoyuan.html，含本地竞赛数据，请勿公开分发。')
