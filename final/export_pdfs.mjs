import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')
const require = createRequire(import.meta.url)
const { chromium } = require(resolve(repoRoot, 'stream-frontend/node_modules/@playwright/test'))

// Resolve unified / remark AST modules from frontend pnpm store
const pnpmDir = resolve(repoRoot, 'frontend/node_modules/.pnpm')
const { unified } = await import(pathToFileURL(resolve(pnpmDir, 'unified@11.0.5/node_modules/unified/index.js')).href)
const { default: remarkParse } = await import(pathToFileURL(resolve(pnpmDir, 'remark-parse@11.0.0/node_modules/remark-parse/index.js')).href)
const { default: remarkGfm } = await import(pathToFileURL(resolve(pnpmDir, 'remark-gfm@4.0.1/node_modules/remark-gfm/index.js')).href)
const { default: remarkRehype } = await import(pathToFileURL(resolve(pnpmDir, 'remark-rehype@11.1.2/node_modules/remark-rehype/index.js')).href)

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function propToAttr(key, val) {
  if (val === false || val === null || val === undefined) return ''
  const attrName = key === 'className' ? 'class' : key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
  if (val === true) return ` ${attrName}`
  const strVal = Array.isArray(val) ? val.join(' ') : String(val)
  return ` ${attrName}="${escapeHtml(strVal)}"`
}

function createSlug(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
}

function getPlainText(node) {
  if (!node) return ''
  if (node.type === 'text') return node.value || ''
  if (Array.isArray(node.children)) return node.children.map(getPlainText).join('')
  return ''
}

function hastToHtml(node, ctx) {
  if (!node) return ''
  if (node.type === 'root') {
    return (node.children || []).map((c) => hastToHtml(c, ctx)).join('')
  }
  if (node.type === 'text') {
    return escapeHtml(node.value || '')
  }
  if (node.type === 'raw') {
    return node.value || ''
  }
  if (node.type !== 'element') return ''

  const tag = node.tagName
  const props = { ...(node.properties || {}) }

  // Add heading anchor IDs
  if (/^h[1-6]$/.test(tag) && !props.id) {
    props.id = createSlug(getPlainText(node))
  }

  // Convert standalone <p><img .../></p> into <figure class="doc-figure">
  if (
    tag === 'p' &&
    Array.isArray(node.children) &&
    node.children.filter((c) => !(c.type === 'text' && !c.value.trim())).length === 1 &&
    node.children.find((c) => c.type === 'element' && c.tagName === 'img')
  ) {
    const img = node.children.find((c) => c.type === 'element' && c.tagName === 'img')
    const src = img.properties?.src || ''
    const alt = img.properties?.alt || ''
    ctx.figCount += 1
    const resolvedSrc = src.startsWith('http') || src.startsWith('file:')
      ? src
      : pathToFileURL(resolve(__dirname, src)).href
    const caption = alt ? `<figcaption><strong>图 ${ctx.figCount}</strong>　${escapeHtml(alt)}</figcaption>` : ''
    return `<figure class="doc-figure"><img src="${escapeHtml(resolvedSrc)}" alt="${escapeHtml(alt)}" />${caption}</figure>`
  }

  // Rewrite relative repo links into clean non-broken reference spans (avoid dead file:/// clicks on judge machines)
  if (tag === 'a') {
    const href = String(props.href || '')
    const inner = (node.children || []).map((c) => hastToHtml(c, ctx)).join('')
    if (href.startsWith('#')) {
      return `<a href="${escapeHtml(href)}" class="anchor-link">${inner}</a>`
    }
    if (/^https?:\/\//.test(href)) {
      return `<a href="${escapeHtml(href)}" class="ext-link">${inner}</a>`
    }
    const cleanPath = decodeURIComponent(href).replace(/^\.\.\//, '').replace(/#.*$/, '')
    return `<span class="repo-ref">${inner}<span class="repo-path">（${escapeHtml(cleanPath)}）</span></span>`
  }

  if (tag === 'img') {
    const src = String(props.src || '')
    if (src && !src.startsWith('http') && !src.startsWith('file:')) {
      props.src = pathToFileURL(resolve(__dirname, src)).href
    }
  }

  const attrs = Object.entries(props).map(([k, v]) => propToAttr(k, v)).join('')
  if (VOID_TAGS.has(tag)) return `<${tag}${attrs} />`
  const childrenHtml = (node.children || []).map((c) => hastToHtml(c, ctx)).join('')
  if (tag === 'table') {
    return `<div class="table-wrap"><table${attrs}>${childrenHtml}</table></div>`
  }
  return `<${tag}${attrs}>${childrenHtml}</${tag}>`
}

async function markdownToHtml(md) {
  const processor = unified().use(remarkParse).use(remarkGfm).use(remarkRehype)
  const mdast = processor.parse(md)
  const hast = await processor.run(mdast)
  return hastToHtml(hast, { figCount: 0 })
}

const BRAND_LOGO_SVG = `
<svg viewBox="0 0 48 48" width="42" height="42" aria-hidden="true">
  <circle cx="24" cy="24" r="23" fill="#ffffff" stroke="#bdd4ec" stroke-width="1.5"/>
  <g transform="rotate(-36 24 24)">
    <path fill="#005bac" d="M5 24a19 19 0 0 1 33-13C29 9 22 12 16 19L6 30Z"/>
    <path fill="#0b4da2" d="M43 24a19 19 0 0 1-33 13c9 2 16-1 22-8l10-11Z"/>
    <path fill="#fdb811" d="m23 15 4 6 7 2-6 4-3 6-4-6-7-2 6-4Z"/>
  </g>
</svg>`

function buildDocumentHtml({ eyebrow, title, subtitle, bodyHtml }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(title)}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 20mm 15mm 18mm 15mm;
  }

  :root {
    --brand: #005bac;
    --brand-deep: #0b4da2;
    --brand-soft: #eef5fc;
    --brand-border: #bdd4ec;
    --ink: #0f172a;
    --ink-2: #1e293b;
    --ink-3: #475569;
    --muted: #64748b;
    --line: #cbd5e1;
    --line-light: #e2e8f0;
    --surface: #f8fafc;
    --font: "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", -apple-system, sans-serif;
    --mono: "JetBrains Mono", "SF Mono", "Menlo", "Consolas", monospace;
  }

  * { box-sizing: border-box; }

  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: var(--ink-2);
    font-family: var(--font);
    font-size: 9.6pt;
    line-height: 1.62;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }

  .hero-banner {
    background: linear-gradient(135deg, #f5f9ff 0%, #eef5fc 100%);
    border: 1.5px solid var(--brand-border);
    border-left: 6px solid var(--brand);
    border-radius: 10px;
    padding: 18px 22px 16px;
    margin-bottom: 18px;
    break-inside: avoid;
  }

  .hero-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    margin-bottom: 8px;
  }

  .hero-eyebrow {
    font-size: 8.5pt;
    font-weight: 800;
    letter-spacing: 0.06em;
    color: var(--brand);
    text-transform: uppercase;
  }

  .hero-brand {
    display: flex;
    align-items: center;
    gap: 8px;
    font-weight: 800;
    font-size: 10.5pt;
    color: var(--brand-deep);
  }
  .hero-brand svg { width: 28px; height: 28px; }

  .hero-title {
    margin: 0 0 10px 0;
    font-size: 18pt;
    line-height: 1.26;
    font-weight: 900;
    color: var(--ink);
    letter-spacing: -0.01em;
  }

  .hero-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 18px;
    padding-top: 9px;
    border-top: 1px solid #d5e4f3;
    font-size: 8.6pt;
    color: var(--ink-3);
  }
  .hero-meta strong { color: var(--ink); }

  /* Hide original H1 if stripped into hero banner */
  .doc-body > h1:first-child { display: none; }

  h2 {
    font-size: 13.2pt;
    font-weight: 800;
    color: var(--ink);
    margin: 20px 0 9px;
    padding: 4px 0 6px 10px;
    border-left: 4px solid var(--brand);
    border-bottom: 1.2px solid var(--line-light);
    line-height: 1.3;
    break-after: avoid;
    page-break-after: avoid;
  }

  h3 {
    font-size: 10.8pt;
    font-weight: 800;
    color: var(--brand-deep);
    margin: 14px 0 6px;
    line-height: 1.35;
    break-after: avoid;
    page-break-after: avoid;
  }

  h4 {
    font-size: 9.8pt;
    font-weight: 800;
    color: var(--ink);
    margin: 10px 0 4px;
    break-after: avoid;
  }

  p {
    margin: 0 0 8px;
    text-align: justify;
  }

  ul, ol {
    margin: 4px 0 10px;
    padding-left: 20px;
  }

  li {
    margin-bottom: 4px;
  }
  li > p { margin-bottom: 4px; }

  strong { color: var(--ink); font-weight: 700; }

  code {
    font-family: var(--mono);
    font-size: 8.4pt;
    background: #f1f5f9;
    color: #0f3d7a;
    padding: 1px 4.5px;
    border-radius: 3.5px;
    border: 0.6px solid #e2e8f0;
    word-break: break-word;
  }

  pre {
    background: #0f172a;
    color: #f8fafc;
    border-radius: 7px;
    padding: 10px 13px;
    margin: 8px 0 12px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    break-inside: avoid;
    line-height: 1.5;
  }

  pre code {
    background: transparent;
    color: #f8fafc;
    border: none;
    padding: 0;
    font-size: 8pt;
    white-space: pre-wrap;
    word-break: break-word;
  }

  blockquote {
    margin: 8px 0 12px;
    padding: 8px 13px;
    background: #fffbeb;
    border-left: 3.5px solid #d97706;
    border-radius: 5px;
    color: #78350f;
    font-size: 9pt;
    break-inside: avoid;
  }
  blockquote p:last-child { margin-bottom: 0; }

  hr {
    border: none;
    border-top: 1px solid var(--line-light);
    margin: 14px 0;
  }

  .table-wrap {
    margin: 8px 0 13px;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 8.3pt;
    line-height: 1.46;
  }

  thead {
    display: table-header-group;
  }

  tr {
    break-inside: avoid;
    page-break-inside: avoid;
  }

  th {
    background: #eef5fc;
    color: var(--ink);
    font-weight: 800;
    text-align: left;
    padding: 6px 8px;
    border: 1px solid #cbd5e1;
  }

  td {
    padding: 5.5px 8px;
    border: 1px solid #dbe3ec;
    vertical-align: top;
    color: var(--ink-2);
  }

  tbody tr:nth-child(even) td {
    background: #fafcff;
  }

  figure.doc-figure {
    margin: 11px 0 14px;
    padding: 8px;
    background: #fafbfd;
    border: 1px solid var(--line-light);
    border-radius: 8px;
    text-align: center;
    break-inside: avoid;
    page-break-inside: avoid;
  }

  figure.doc-figure img {
    display: block;
    max-width: 100%;
    max-height: 108mm;
    width: auto;
    height: auto;
    margin: 0 auto;
    border-radius: 4px;
  }

  figure.doc-figure figcaption {
    margin-top: 6px;
    font-size: 8.3pt;
    color: var(--ink-3);
  }
  figure.doc-figure figcaption strong {
    color: var(--brand);
  }

  a.ext-link, a.anchor-link {
    color: var(--brand);
    text-decoration: none;
    border-bottom: 0.8px dotted var(--brand-border);
  }

  .repo-ref {
    color: var(--brand-deep);
    font-weight: 600;
  }
  .repo-ref .repo-path {
    font-family: var(--mono);
    font-size: 7.7pt;
    font-weight: 400;
    color: var(--muted);
  }
</style>
</head>
<body>
  <header class="hero-banner">
    <div class="hero-top">
      <span class="hero-eyebrow">${escapeHtml(eyebrow)}</span>
      <span class="hero-brand">${BRAND_LOGO_SVG}<span>Guoyuan</span></span>
    </div>
    <h1 class="hero-title">${escapeHtml(title)}</h1>
    <div class="hero-meta">
      <span><strong>参赛队伍：</strong>张江MIT（滕孜信［队长］、葛俊辉、梁栋）</span>
      <span><strong>指导教师：</strong>张海鹏（上海科技大学信息学院）</span>
      <span><strong>版本：</strong>${escapeHtml(subtitle)}</span>
    </div>
  </header>
  <main class="doc-body">
    ${bodyHtml}
  </main>
</body>
</html>`
}

function buildHeaderTemplate(shortTitle) {
  return `<div style="width:100%; font-family:'PingFang SC','Microsoft YaHei',sans-serif; font-size:7.5pt; color:#64748b; padding:0 15mm 4px; border-bottom:0.6px solid #e2e8f0; display:flex; justify-content:space-between; align-items:center;">
    <span>2026 年上海科技大学第一届金融科技竞赛 · 张江MIT</span>
    <span>${escapeHtml(shortTitle)}</span>
  </div>`
}

function buildFooterTemplate() {
  return `<div style="width:100%; font-family:'PingFang SC','Microsoft YaHei',sans-serif; font-size:7.5pt; color:#64748b; padding:4px 15mm 0; border-top:0.6px solid #e2e8f0; display:flex; justify-content:space-between; align-items:center;">
    <span>Guoyuan 多资产市场状态监控平台 · v1.0.0（验收基线 09adac0）· 2026-12-31</span>
    <span style="font-weight:700; color:#005bac;">第 <span class="pageNumber"></span> / <span class="totalPages"></span> 页</span>
  </div>`
}

const outDir = resolve(__dirname, 'pdf')
mkdirSync(outDir, { recursive: true })

// Prepare the 4 formal PDF specs
const rawDoc01 = readFileSync(resolve(__dirname, '01-交付文档.md'), 'utf8')
// Strip internal checklist above formal title & strip repeated signature block right below H1 (moved to hero banner)
const formalIdx = rawDoc01.indexOf('# Guoyuan 多资产市场状态监控平台产品及技术方案')
let cleanDoc01 = formalIdx >= 0 ? rawDoc01.slice(formalIdx) : rawDoc01
cleanDoc01 = cleanDoc01.replace(/\*\*参赛队伍\*\*[^\n]*\n\*\*版本\*\*[^\n]*\n+/, '')

const rawDoc04 = readFileSync(resolve(__dirname, '04-性能优化与压测报告.md'), 'utf8')
  .replace(/^#\s*04\s+/, '# ')
const rawDoc05 = readFileSync(resolve(__dirname, '05-架构决策记录-ADR.md'), 'utf8')
  .replace(/^#\s*05\s+/, '# ')
const rawDoc06 = readFileSync(resolve(__dirname, '06-单元测试覆盖率与安全验收摘要.md'), 'utf8')
  .replace(/^#\s*06\s+/, '# ')

const jobs = [
  {
    md: cleanDoc01,
    eyebrow: '必交材料 · 产品及技术方案文档',
    title: 'Guoyuan 多资产市场状态监控平台产品及技术方案',
    shortTitle: '产品及技术方案文档',
    subtitle: 'v1.0.0 · 2026-12-31（验收基线 09adac0）',
    outFile: '01-产品及技术方案文档-张江MIT.pdf',
  },
  {
    md: rawDoc04,
    eyebrow: '加分材料 · 性能优化与压力测试报告',
    title: 'Guoyuan 性能优化与 JMeter 压力测试报告',
    shortTitle: '性能优化与 JMeter 压力测试报告',
    subtitle: 'v1.0.0 · 2026-12-31（Apache JMeter 5.6.3 / Flink 吞吐消融）',
    outFile: '02-性能优化与JMeter压力测试报告-张江MIT.pdf',
  },
  {
    md: rawDoc05,
    eyebrow: '加分材料 · 架构决策记录（ADR）',
    title: 'Guoyuan 架构决策记录（ADR-001 至 ADR-009）',
    shortTitle: '架构决策记录（ADR）',
    subtitle: 'v1.0.0 · 2026-12-31',
    outFile: '03-架构决策记录-ADR-张江MIT.pdf',
  },
  {
    md: rawDoc06,
    eyebrow: '合规与加分说明 · 单元测试与安全验收',
    title: 'Guoyuan 单元测试覆盖率、安全验收与外部数据说明',
    shortTitle: '单元测试覆盖率与安全验收摘要',
    subtitle: 'v1.0.0 · 2026-12-31（JaCoCo 加权行覆盖率 63.35%）',
    outFile: '04-单元测试覆盖率与安全验收报告-张江MIT.pdf',
  },
]

const browser = await chromium.launch()
try {
  for (const job of jobs) {
    const bodyHtml = await markdownToHtml(job.md)
    const fullHtml = buildDocumentHtml({
      eyebrow: job.eyebrow,
      title: job.title,
      subtitle: job.subtitle,
      bodyHtml,
    })
    const tmpHtmlPath = resolve(outDir, `.tmp-${job.outFile}.html`)
    writeFileSync(tmpHtmlPath, fullHtml, 'utf8')

    const page = await browser.newPage()
    await page.goto(pathToFileURL(tmpHtmlPath).href, { waitUntil: 'load' })
    await page.evaluate(() => document.fonts?.ready)
    await page.waitForTimeout(150)

    const outPath = resolve(outDir, job.outFile)
    if (job.outFile.startsWith('01-')) {
      const portableHtml = fullHtml.replaceAll(
        pathToFileURL(resolve(__dirname, 'assets')).href,
        '../assets'
      )
      const htmlOutPath = outPath.replace(/\.pdf$/, '.html')
      writeFileSync(htmlOutPath, portableHtml, 'utf8')
      console.log(`exported ${htmlOutPath}`)
    }
    await page.pdf({
      path: outPath,
      format: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: buildHeaderTemplate(job.shortTitle),
      footerTemplate: buildFooterTemplate(),
      margin: {
        top: '20mm',
        bottom: '18mm',
        left: '15mm',
        right: '15mm',
      },
    })
    await page.close()
    unlinkSync(tmpHtmlPath)
    console.log(`exported ${outPath}`)
  }
} finally {
  await browser.close()
}
