import { Drawer, Pagination } from 'antd'
import { lazy, Suspense, useRef, useState } from 'react'
import { Link } from 'react-router'
import { LoadingText } from './Loading'
import { SourceDrawer, type SourceLocation, type SourceProps } from './SourceDetails'
import { Icon } from './WorkspaceIcon'

const ContentDetail = lazy(() => import('./content/ContentWorkspace').then(module => ({ default: module.DetailPanel })))
const categories = { prices: '行情价格', indicators: '衍生指标', calendar: '事件日历', news: '新闻舆情', research: '研报文本' }
const pageSize = 20
const count = (value: number) => value.toLocaleString('zh-CN')

type Sheet = {
  sheet: string
  rows: number
  sampleRow: number
  sampleColumn: string
  sampleDate: string
  sampleValue: string | null
}
export type SourceFile = {
  sourceId: string
  name: string
  category: keyof typeof categories
  rows: number
  startDate: string | null
  endDate: string | null
  sheets: Sheet[]
  dictionary: boolean
  sourceType: string | null
  contentId: string | null
}

function SheetSample({ file, sheet, open }: { file: SourceFile; sheet: Sheet; open: (location: SourceLocation) => void }) {
  const row = sheet.sampleRow
  const column = sheet.sampleColumn || undefined
  return <button type="button" className="source-link" onClick={() => open({
    sourceId: file.sourceId, sheet: sheet.sheet || undefined, row, column,
    label: [sheet.sampleDate, sheet.sampleValue].filter(Boolean).join(' · '),
  })}>
    {sheet.sheet && `${sheet.sheet} · ${count(sheet.rows)} 条 · `}{column ? `${column}${row}` : `第 ${row} 行`}
    <Icon name="arrow" size={13}/>
  </button>
}

export function SourceFileCatalog({ files, ...props }: SourceProps & { files: SourceFile[] }) {
  const [category, setCategory] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const scroll = useRef<HTMLDivElement>(null)
  const [location, setLocation] = useState<SourceLocation>()
  const [content, setContent] = useState<SourceFile>()
  const search = query.trim().toLowerCase()
  const filtered = files.filter(file => (!category || file.category === category) &&
    (file.name.toLowerCase().includes(search) || file.sheets.some(sheet => sheet.sheet?.toLowerCase().includes(search))))
  const current = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)))
  const visible = filtered.slice((current - 1) * pageSize, current * pageSize)
  function changePage(next: number) {
    setPage(next)
    scroll.current?.scrollTo(0, 0)
  }
  return <>
    <div className="dataset-filters">
      <label className="search-field"><Icon name="search" size={15}/><input aria-label="搜索源文件" placeholder="搜索文件名或工作表" value={query}
        onKeyDown={event => { if (event.key === 'Escape') { setQuery(''); changePage(1) } }}
        onChange={event => { setQuery(event.target.value); changePage(1) }}/></label>
      <select aria-label="数据类别" value={category} onChange={event => { setCategory(event.target.value); changePage(1) }}>
        <option value="">全部类别</option>
        {Object.entries(categories).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
      {(query || category) && <button type="button" className="catalog-clear" onClick={() => {
        setCategory(''); setQuery(''); changePage(1)
      }}>重置</button>}
      <span className="data-status" role="status">{count(filtered.length)} 份文件</span>
    </div>
    {visible.length ? <div className="catalog-scroll catalog-long" ref={scroll}><table className="catalog-table source-file-table" aria-label="源文件清单">
      <thead><tr><th>源文件</th><th>类别</th><th>已入库记录</th><th>数据日期</th><th>记录与证据</th></tr></thead>
      <tbody>{visible.map(file => <tr key={`${file.category}/${file.sourceId}`}>
        <td><strong>{file.name}</strong></td><td data-label="类别">{categories[file.category]}</td>
        <td data-label="已入库记录">{count(file.rows)}{file.dictionary && ' 条字典记录'}</td>
        <td data-label="数据日期">{file.startDate ? file.startDate === file.endDate ? file.startDate : `${file.startDate} 至 ${file.endDate}` : '—'}</td>
        <td>{file.contentId ? <div className="source-file-actions">
          <button type="button" className="source-link" onClick={() => setContent(file)}>查看记录 <Icon name="arrow" size={13}/></button>
          {file.category === 'news' && file.sourceType && <Link to={`/content?${new URLSearchParams({ sourceType: file.sourceType, dateRange: 'all' })}`}>浏览同类舆情</Link>}
        </div> : file.sheets.length > 1 ? <details className="source-sheet-list">
          <summary>查看 {file.sheets.length} 个工作表</summary>
          {file.sheets.map(sheet => <div key={sheet.sheet}><SheetSample file={file} sheet={sheet} open={setLocation}/></div>)}
        </details> : file.sheets.length === 1 ? <SheetSample file={file} sheet={file.sheets[0]} open={setLocation}/>
          : <button type="button" className="source-link" onClick={() => setLocation({ sourceId: file.sourceId, row: file.dictionary ? 2 : 1 })}>
            查看原件 <Icon name="arrow" size={13}/>
          </button>}
        </td>
      </tr>)}</tbody>
    </table></div> : <div className="event-empty">暂无符合条件的源文件</div>}
    {filtered.length > pageSize && <Pagination className="source-file-pages" current={current} pageSize={pageSize} total={filtered.length}
      showSizeChanger={false} showLessItems responsive onChange={changePage}/>}
    <SourceDrawer location={location} onClose={() => setLocation(undefined)} {...props}/>
    <Drawer className="cp-drawer" title="入库记录" open={!!content} onClose={() => setContent(undefined)} width="min(760px, 100vw)">
      {content?.contentId && <Suspense fallback={<LoadingText>正在读取资讯详情…</LoadingText>}>
        <ContentDetail isAdmin key={content.contentId} contentId={content.contentId} initialTab="source" {...props}/>
      </Suspense>}
    </Drawer>
  </>
}
