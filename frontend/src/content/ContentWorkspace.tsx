import { Drawer, Pagination } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router'
import { ApiError } from '../api'
import { loadPageData, publishersPath, readPageData } from '../page-data'
import { Icon, type IconName } from '../WorkspaceIcon'
import { LoadingText } from '../Loading'
import { SourceDrawer, type SourceLocation } from '../SourceDetails'
import { contentDateRanges, contentDates, contentPageSize, exclusiveEnd, loadContent, loadContentDetail, type Card, type ContentPage, type Detail, type DirectionalImpact, type HighlightSegment, type Publisher, type SourceType } from './content-data'
import { ContentBody, ContentPreview, EvidenceText } from './ContentBody'
import './content.css'

const sources = {
  news: { name: '新闻', icon: 'list' },
  x_post: { name: 'X 帖子', icon: 'globe' },
  wechat: { name: '公众号', icon: 'layers' },
  research_report: { name: '研报', icon: 'table' },
} satisfies Record<string, { name: string; icon: IconName }>
const directions = { bullish: '利多', bearish: '利空', neutral: '中性', unknown: '方向未知' }
const statements = { opinion: '观点', forecast: '预测', fact: '事实', mention: '提及' }
const layouts = [{ key: 'A', label: '分栏阅读', icon: 'panel' }, { key: 'B', label: '紧凑表格', icon: 'table' }, { key: 'C', label: '资讯卡片', icon: 'grid' }] as const
const coverageLabels: Record<string, string> = { link_only: '仅收录链接', image_only: '仅有配图', metadata_only: '源正文暂无' }
const sectionLabels: Record<string, string> = { body: '源内容', quoted_post: '引用帖', title: '标题' }

const topics = ['美元', '铜', '美联储', '存储芯片']
const datePattern = /^\d{4}-\d\d-\d\d$/
const formatCount = new Intl.NumberFormat('zh-CN')

function isDate(value: string) {
  return datePattern.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}
type Impact = Detail['impacts'][number]

function titleOf(item: Card) {
  return item.title ?? [sources[item.sourceType].name, item.publisher?.displayName].filter(Boolean).join(' · ')
}

function Segments({ segments }: { segments: HighlightSegment[] }) {
  return <>{segments.map((part, index) => part.matched ? <mark key={index}>{part.text}</mark> : <Fragment key={index}>{part.text}</Fragment>)}</>
}

function SourceLabel({ type }: { type: SourceType }) {
  return <span className="cp-source" data-source={type}><Icon name={sources[type].icon} size={13}/>{sources[type].name}</span>
}

function CardTitle({ item }: { item: Card }) {
  const hit = item.highlights.find(highlight => highlight.field === 'title')
  return hit ? <Segments segments={hit.segments}/> : titleOf(item)
}

function CardPreview({ item }: { item: Card }) {
  const hit = item.highlights.find(highlight => highlight.field !== 'title')
  if (hit) return <>
    {hit.field === 'ocr_text' && <strong className="cp-preview-source">图片文字 · </strong>}
    <ContentPreview text={hit.segments.map(part => part.text).join('')} segments={hit.segments}/>
  </>
  return item.previewText ? <ContentPreview text={item.previewText}/> : coverageLabels[item.sourceCoverage] ?? ''
}

function CardImpacts({ impacts }: { impacts?: DirectionalImpact[] }) {
  if (!impacts?.length) return null
  const groups = new Map<string, { impact: DirectionalImpact; types: Set<string> }>()
  for (const impact of impacts) {
    const key = JSON.stringify([impact.assetMention, impact.direction])
    const group = groups.get(key)
    if (group) group.types.add(statements[impact.statementType])
    else groups.set(key, { impact, types: new Set([statements[impact.statementType]]) })
  }
  return <span className="cp-card-impacts" role="group" aria-label="AI 提取的标的方向">
    {Array.from(groups.entries()).slice(0, 3).map(([key, { impact, types }]) => <span className="cp-impact-tag" key={key}>
      <span>{impact.assetMention}</span><span className="cp-direction" data-direction={impact.direction}>{directions[impact.direction]}</span>
      <span className="cp-impact-types">{Array.from(types).join('/')}</span>
    </span>)}
    {groups.size > 3 && <span className="cp-impact-types" aria-label={`还有 ${groups.size - 3} 个标的方向`}>+{groups.size - 3}</span>}
  </span>
}

function ResultCard({ item, active, open }: { item: Card; active: boolean; open: () => void }) {
  return <button type="button" className="cp-result" aria-pressed={active} onClick={open}>
    <span className="cp-result-meta"><SourceLabel type={item.sourceType}/><time dateTime={item.contentDate}>{item.contentDate}</time></span>
    <span className="cp-result-title"><CardTitle item={item}/></span>
    <span className="cp-result-preview"><CardPreview item={item}/></span>
    <CardImpacts impacts={item.directionalImpacts}/>
    <span className="cp-result-footer"><span>{item.publisher?.displayName}</span><Icon name="right" size={15}/></span>
  </button>
}

function ResultTable({ items, open }: { items: Card[]; open: (item: Card) => void }) {
  return <div className="cp-table-scroll"><table className="cp-table">
    <thead><tr><th scope="col">资讯</th><th scope="col">类型</th><th scope="col">发布方</th><th scope="col">日期</th></tr></thead>
    <tbody>{items.map(item => <tr key={item.contentId}>
      <td><button type="button" className="cp-table-title" onClick={() => open(item)}><CardTitle item={item}/></button>
        <div className="cp-table-excerpt"><CardPreview item={item}/></div>
        <CardImpacts impacts={item.directionalImpacts}/>
      </td>
      <td><SourceLabel type={item.sourceType}/></td><td>{item.publisher?.displayName ?? '—'}</td><td><time dateTime={item.contentDate}>{item.contentDate}</time></td>
    </tr>)}</tbody>
  </table></div>
}

function ContentImage({ image, token, impact, onSessionExpired }: { image: Detail['images'][number]; token: string; impact: Impact | null; onSessionExpired: () => void }) {
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const abort = new AbortController()
    let objectUrl = ''
    fetch(image.url, { headers: { Authorization: `Bearer ${token}` }, signal: abort.signal }).then(response => {
      if (!response.ok) throw new ApiError(response.status, '配图读取失败')
      return response.blob()
    }).then(blob => {
      if (!abort.signal.aborted) { objectUrl = URL.createObjectURL(blob); setUrl(objectUrl) }
    }).catch(error => {
      if (abort.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setFailed(true)
    })
    return () => { abort.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [attempt, image.url, onSessionExpired, token])
  const region = image.regions.find(entry => impact?.evidenceRef.sectionId === `image:${image.imageId}:${entry.regionId}`)
  return <figure className="cp-figure" data-evidence-target={region ? true : undefined}>
    {url ? <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={image.alt || image.regions.map(entry => entry.text).join(' ') || '资讯配图'}/></a>
      : <div className="cp-image-status">{failed ? <button type="button" className="cp-link" onClick={() => { setFailed(false); setAttempt(value => value + 1) }}>配图读取失败，重试</button> : <LoadingText>正在加载配图…</LoadingText>}</div>}
    <figcaption>{region?.text ?? (url ? '点击图片查看大图' : '')}</figcaption>
  </figure>
}

function DetailReader({ detail, token, isAdmin, onSessionExpired, initialTab }: { detail: Detail; token: string; isAdmin: boolean; onSessionExpired: () => void; initialTab?: 'source' }) {
  const { item, source } = detail
  const visibleImpacts = detail.impacts.filter(entry => entry.direction !== 'unknown')
  const [tab, setTab] = useState<'brief' | 'source'>(initialTab ?? (detail.summary ? 'brief' : 'source'))
  const [impact, setImpact] = useState<Impact | null>(null)
  const [downloadError, setDownloadError] = useState('')
  const [downloading, setDownloading] = useState(false)
  const [sourceLocation, setSourceLocation] = useState<SourceLocation>()
  const worksheet = item.sourceType === 'wechat' ? /^(.*)!(\d+)$/.exec(source.locator) : null
  const reader = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (impact && tab === 'source') {
      const target = reader.current?.querySelector('[data-evidence-target]') ?? reader.current?.querySelector('.cp-evidence')
      target?.scrollIntoView({ block: 'center' })
    }
  }, [impact, tab])
  const showSource = () => { setTab('source'); setImpact(null) }
  const showEvidence = (next: Impact) => { setImpact(next); setTab('source') }
  const summaryLabel = detail.summaryKind === 'ai_summary' ? 'AI 简报' : detail.summaryKind === 'source_excerpt' ? '原文摘录' : '摘要'
  const download = async () => {
    setDownloading(true)
    setDownloadError('')
    try {
      const response = await fetch(`/api/data/sources/${encodeURIComponent(source.sourceId)}/download`, { headers: { Authorization: `Bearer ${token}` } })
      if (!response.ok) throw new ApiError(response.status, '无法下载原件')
      const url = URL.createObjectURL(await response.blob())
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = source.fileName.split('/').pop() ?? source.fileName
      anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setDownloadError('无法下载原件，请重试')
    } finally { setDownloading(false) }
  }
  return <article className="cp-reader" ref={reader} aria-label="资讯详情">
    <header className="cp-reader-head">
      <div className="cp-reader-meta"><SourceLabel type={item.sourceType}/><span>{item.publisher?.displayName}</span><time dateTime={item.publishedAt ?? item.contentDate}>{item.contentDate}</time></div>
      <h2>{impact?.evidenceRef.sectionId === 'title' && item.title ? <EvidenceText text={item.title} span={impact.evidenceRef.charSpan}/> : titleOf(item)}</h2>
      <div className="cp-detail-tabs" role="group" aria-label="详情视图">
        {detail.summary && <button type="button" aria-pressed={tab === 'brief'} onClick={() => { setTab('brief'); setImpact(null) }}>{summaryLabel}</button>}
        <button type="button" aria-pressed={tab === 'source'} onClick={showSource}>源内容</button>
      </div>
    </header>
    <div className="cp-reader-body">
      {tab === 'brief' && detail.summary ? <>
        <section className="cp-brief"><div className="cp-section-title"><Icon name={detail.summaryKind === 'ai_summary' ? 'spark' : 'list'} size={16}/>{detail.summaryKind === 'ai_summary' ? '核心摘要' : summaryLabel}</div><p>{detail.summary}</p></section>
        {detail.reconstructedSections.length > 0 && <section className="cp-brief cp-reconstructed" aria-label="AI整理">
          <div className="cp-section-title"><Icon name="spark" size={16}/>AI整理</div>
          {detail.reconstructedSections.map(section => <div key={section.sectionId}><h3>{section.title ?? section.sectionId}</h3><ContentBody text={section.text} format="markdown"/></div>)}
        </section>}
        {visibleImpacts.length > 0 && <section className="cp-impacts" aria-label="标的陈述">
          <h3>{detail.summaryKind === 'source_excerpt' ? '规则匹配的标的' : '标的陈述'} <span>{visibleImpacts.length}</span></h3>
          {visibleImpacts.map((entry, index) => <div className="cp-impact" key={`${entry.assetMention}-${index}`}>
            <div className="cp-impact-head">
              <strong>{entry.assetMention}</strong><span className="cp-direction" data-direction={entry.direction}>{directions[entry.direction]}</span><span className="cp-statement">{statements[entry.statementType]}</span>
              {entry.assetId && <span className="cp-statement" title={`资产 ID ${entry.assetId}`}>已关联行情</span>}
            </div>
            <p>{entry.evidence.replaceAll('**', '')}</p>
            {(entry.horizonText || entry.conditionText || entry.attribution) && <small>{[entry.attribution, entry.horizonText, entry.conditionText].filter(Boolean).join(' · ')}</small>}
            <button type="button" className="cp-link" onClick={() => showEvidence(entry)}>[{index + 1}] {entry.evidenceRef.sectionId.startsWith('image:') ? '查看图片证据' : '查看原句'}<Icon name="arrow" size={13}/></button>
          </div>)}
        </section>}
      </> : <>
        {coverageLabels[item.sourceCoverage] && <p className="cp-coverage">{coverageLabels[item.sourceCoverage]}</p>}
        {impact && <section className="cp-evidence" aria-label="证据定位"><strong>{impact.assetMention} · {impact.evidenceRef.sectionId.startsWith('image:') ? '图片证据' : sectionLabels[impact.evidenceRef.sectionId] ?? '来源证据'}</strong><p>{impact.evidence.replaceAll('**', '')}</p></section>}
        {item.sourceType === 'research_report' && <p className="cp-coverage">赛题研报摘要</p>}
        {detail.sections.filter(section => section.sectionId === 'body' || section.sectionId === 'quoted_post').map(section => {
          const span = impact?.evidenceRef.sectionId === section.sectionId ? impact.evidenceRef.charSpan : undefined
          const body = <ContentBody text={section.text} format={section.format} span={span}/>
          return section.sectionId === 'quoted_post'
            ? <section className="cp-quote" key={section.sectionId}><h3>引用帖</h3>{body}</section>
            : <Fragment key={section.sectionId}>{body}</Fragment>
        })}
        {detail.images.map(image => <ContentImage key={image.imageId} image={image} token={token} impact={impact} onSessionExpired={onSessionExpired}/>)}
      </>}
      {(isAdmin || source.originalUrl) && <section className="cp-provenance">
        <h3><Icon name="database" size={15}/>来源</h3>
        {isAdmin && detail.contextStatus === 'partial' && <p className="cp-coverage">来源上下文部分可用</p>}
        {isAdmin && detail.contextStatus === 'missing_context' && <p className="cp-coverage">来源上下文缺失</p>}
        {isAdmin && <dl><div><dt>原件</dt><dd>{source.fileName}</dd></div>{source.locator !== source.fileName && <div><dt>定位</dt><dd>{source.locator.startsWith('csv:') ? `CSV 记录 ${source.locator.slice(4)}` : source.locator}</dd></div>}</dl>}
        <div className="cp-provenance-actions">
          {source.originalUrl && <a className="cp-link" href={source.originalUrl} target="_blank" rel="noreferrer">打开原文<Icon name="arrow" size={14}/></a>}
          {isAdmin && worksheet && <button type="button" className="cp-link" onClick={() => setSourceLocation({ sourceId: source.sourceId, sheet: worksheet[1], row: Number(worksheet[2]) })}>查看来源行<Icon name="arrow" size={14}/></button>}
          {isAdmin && item.sourceType === 'research_report' && <button type="button" className="cp-link" disabled={downloading} onClick={() => void download()}>{downloading ? <LoadingText>下载中…</LoadingText> : <>下载原件<Icon name="download" size={14}/></>}</button>}
        </div>
        {isAdmin && downloadError && <p role="alert" className="cp-coverage">{downloadError}</p>}
      </section>}
    </div>
    {isAdmin && sourceLocation && <SourceDrawer location={sourceLocation} onClose={() => setSourceLocation(undefined)} token={token} onSessionExpired={onSessionExpired}/>}
  </article>
}

export function DetailPanel({ contentId, token, isAdmin, onSessionExpired, initialTab }: { contentId: string; token: string; isAdmin: boolean; onSessionExpired: () => void; initialTab?: 'source' }) {
  const [state, setState] = useState<Detail | 'error' | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const abort = new AbortController()
    loadContentDetail(contentId, token, abort.signal).then(setState).catch(error => {
      if (abort.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setState('error')
    })
    return () => abort.abort()
  }, [attempt, contentId, onSessionExpired, token])
  if (state === 'error') return <div className="cp-empty" role="alert">资讯详情暂不可用<button type="button" className="cp-link" onClick={() => { setState(null); setAttempt(value => value + 1) }}>重试</button></div>
  if (!state) return <div className="cp-empty"><LoadingText>正在读取资讯详情…</LoadingText></div>
  return <DetailReader isAdmin={isAdmin} detail={state} token={token} onSessionExpired={onSessionExpired} initialTab={initialTab}/>
}

export default function ContentWorkspace({ token, isAdmin, onSessionExpired }: { token: string; isAdmin: boolean; onSessionExpired: () => void }) {
  const [params, setParams] = useSearchParams()
  const variant = layouts.find(layout => layout.key === params.get('variant')) ?? layouts[0]
  const query = params.get('q') ?? ''
  const [draft, setDraft] = useState(query)
  const [publishers, setPublishers] = useState(() => readPageData<Publisher[]>(publishersPath, token) ?? [])
  const [publisherFailed, setPublisherFailed] = useState(false)
  const source = params.get('sourceType') ?? ''
  const publisher = params.get('publisherId') ?? ''
  const { preset, from, through } = contentDates(params)
  const sort = params.get('sort') === 'recent' ? 'recent' : 'relevance'
  const assetId = params.get('assetId') ?? ''
  const assetName = params.get('assetName') ?? assetId
  const hasDirection = params.get('hasDirection') !== 'false'
  const hasOtherFilters = Boolean(query || source || publisher || assetId || !hasDirection || preset !== 'all' || sort !== 'relevance')
  const filtersKey = JSON.stringify([query, source, publisher, from, through, sort, assetId, hasDirection])
  const pageParam = Number(params.get('page'))
  const pageNumber = Number.isInteger(pageParam) && pageParam >= 1 && pageParam <= 2147483647 ? pageParam : 1
  const [result, setResult] = useState<{ key: string; filtersKey?: string; page?: ContentPage; error?: string }>({ key: '' })
  const [attempt, setAttempt] = useState(0)
  const [selectedId, setSelectedId] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 1050px)').matches)
  const showInline = variant.key === 'A' && wide
  const requestKey = JSON.stringify([filtersKey, pageNumber, attempt])
  const page = result.key === requestKey ? result.page : undefined
  const error = result.key === requestKey ? result.error : undefined
  const totalCount = result.filtersKey === filtersKey ? result.page?.totalCount ?? 0 : 0
  const lastPage = Math.max(1, Math.ceil(totalCount / contentPageSize))
  const selected = page?.items.find(item => item.contentId === selectedId) ?? page?.items[0]
  const invalidDates = [from, through].some(date => date && !isDate(date)) || through === '9999-12-31' || Boolean(from && through && from > through)

  useEffect(() => setDraft(query), [query])
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1050px)')
    const resize = () => { setWide(media.matches); setDrawerOpen(false) }
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [])
  useEffect(() => {
    const abort = new AbortController()
    loadPageData<Publisher[]>(publishersPath, token).then(items => {
      if (!abort.signal.aborted) setPublishers(items)
    }).catch(error => {
      if (abort.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setPublisherFailed(true)
    })
    return () => abort.abort()
  }, [token, onSessionExpired])
  useEffect(() => {
    if (invalidDates) return
    const abort = new AbortController()
    const filters = new URLSearchParams({ limit: String(contentPageSize), page: String(pageNumber) })
    for (const [name, value] of Object.entries({ q: query, sourceType: source, publisherId: publisher, from, assetId })) if (value) filters.set(name, value)
    if (hasDirection) filters.set('hasDirection', 'true')
    if (through) filters.set('to', exclusiveEnd(through))
    if (query) filters.set('sort', sort)
    loadContent(filters, token, abort.signal).then(page => {
      if (!abort.signal.aborted) setResult({ key: requestKey, filtersKey, page })
    }).catch(error => {
      if (abort.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setResult({ key: requestKey, error: query ? '搜索暂不可用，请重试' : '资讯列表暂不可用，请重试' })
    })
    return () => abort.abort()
  }, [assetId, filtersKey, from, hasDirection, invalidDates, onSessionExpired, pageNumber, publisher, query, requestKey, sort, source, through, token])
  useEffect(() => {
    if (!page || pageNumber <= lastPage) return
    setParams(current => {
      const next = new URLSearchParams(current)
      if (lastPage === 1) next.delete('page')
      else next.set('page', String(lastPage))
      return next
    }, { replace: true })
  }, [lastPage, page, pageNumber, setParams])

  const update = (changes: Record<string, string>, preservePage = false) => {
    const next = new URLSearchParams(params)
    if (!preservePage) next.delete('page')
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value)
      else next.delete(name)
    }
    setDrawerOpen(false)
    setParams(next)
  }
  const submit = (event: FormEvent) => { event.preventDefault(); update({ q: draft.trim() }) }
  const open = (item: Card) => { setSelectedId(item.contentId); if (!showInline) setDrawerOpen(true) }
  const turnPage = (next: number) => {
    if (next === pageNumber) return
    setSelectedId('')
    update({ page: next === 1 ? '' : String(next) })
  }
  const jumpToPage = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const target = Number(new FormData(event.currentTarget).get('page'))
    if (Number.isInteger(target) && target >= 1 && target <= lastPage) {
      event.currentTarget.reset()
      turnPage(target)
    }
  }
  const selectDateRange = (dateRange: string) => update({ dateRange, from: '', through: '' })
  const updateDates = (from: string, through: string) => update({ dateRange: from || through ? '' : 'all', from, through })
  const clear = () => { setDraft(''); update({ q: '', sourceType: '', publisherId: '', dateRange: '', from: '', through: '', assetId: '', assetName: '', sort: '', hasDirection: '' }) }

  return <section className="content-workspace">
    <header className="cp-heading"><h1>资讯研报</h1>
    </header>
    <div className="cp-toolbar">
      <form className="cp-search" onSubmit={submit}>
        <Icon name="search" size={20}/>
        <input aria-label="搜索资讯" placeholder="搜标题、正文、摘要或图片文字" value={draft} maxLength={200} onChange={event => setDraft(event.target.value)}/>
        {(draft || query) && <button type="button" className="cp-icon" aria-label="清空关键词" onClick={() => { setDraft(''); update({ q: '' }) }}><Icon name="close" size={16}/></button>}
        <button type="submit" className="cp-submit">搜索</button>
      </form>
    <div className="cp-categories" role="group" aria-label="来源类型">
      <button type="button" aria-pressed={!source} onClick={() => update({ sourceType: '' })}>全部</button>
      {Object.entries(sources).map(([key, data]) => <button type="button" key={key} aria-pressed={source === key} onClick={() => update({ sourceType: key })}>{data.name}</button>)}
    </div>
      <div className="cp-date-filter" role="group" aria-label="时间筛选">
        <div className="cp-date-presets">

          {contentDateRanges.filter(range => ['7d','30d','90d'].includes(range.key)).map(range => <button type="button" key={range.key} aria-pressed={preset === range.key} onClick={() => selectDateRange(range.key)}>{range.label}</button>)}
          <button type="button" aria-pressed={preset === 'all'} onClick={() => selectDateRange('all')}>全部</button>
        </div>
        <details className="cp-custom"><summary>自定义</summary><div className="cp-dates">
          <input type="date" aria-label="起始日期" value={from} max={through || undefined} onChange={event => updateDates(event.target.value, through)}/>
          <span>至</span>
          <input type="date" aria-label="结束日期" value={through} min={from || undefined} onChange={event => updateDates(from, event.target.value)}/>
        </div></details>
      </div>
      <div className="cp-layouts" role="group" aria-label="资讯布局">
        {layouts.map(layout => <button type="button" key={layout.key} title={layout.label} aria-label={layout.label} aria-pressed={variant.key === layout.key} onClick={() => update({ variant: layout.key }, true)}><Icon name={layout.icon} size={16}/></button>)}
      </div>
      <div className="cp-filters">
        <div className="cp-topics" aria-label="示例关键词">{topics.map(topic => <button type="button" key={topic} aria-pressed={query === topic} onClick={() => update({ q: query === topic ? '' : topic })}>{topic}</button>)}</div>
        <div className="cp-controls">
          <button type="button" className="cp-direction-filter" aria-pressed={hasDirection} onClick={() => update({ hasDirection: hasDirection ? 'false' : '' })}>仅看利好利空</button>
          <select aria-label="发布方" disabled={publisherFailed} value={publisher} onChange={event => update({ publisherId: event.target.value })}>
            <option value="">{publisherFailed ? '发布方暂不可用' : '全部发布方'}</option>
            {publishers.map(value => <option key={value.publisherId} value={value.publisherId}>{value.displayName}</option>)}
          </select>
        </div>
      </div>
        <div className="cp-list-top"><div className="cp-list-label">
          <span>{query ? '搜索结果' : '资讯列表'}</span>
          <span className="cp-result-count" role="status">{page && `本页 ${page.items.length} 条 · 共 ${formatCount.format(page.totalCount)} 条`}</span>
        </div>{query
          ? <select aria-label="结果排序" value={sort} onChange={event => update({ sort: event.target.value })}><option value="relevance">按相关度</option><option value="recent">按日期倒序</option></select>
          : <span>按日期倒序</span>}</div>
    </div>
    {assetId && <div className="cp-active-asset"><span>关联标的 · {assetName}</span><button type="button" className="cp-icon" aria-label="移除标的筛选" onClick={() => update({ assetId: '', assetName: '' })}><Icon name="close" size={14}/></button></div>}
    <div className={`cp-workspace${showInline && selected ? ' cp-workspace-split' : ''}`}>
      <section className="cp-results" aria-label="资讯结果">
        {invalidDates ? <div className="cp-empty" role="alert">请选择有效的日期范围</div>
          : error ? <div className="cp-empty" role="alert"><strong>{error}</strong><button type="button" className="cp-link" onClick={() => setAttempt(value => value + 1)}>重试</button></div>
          : !page ? <div className="cp-empty"><LoadingText>正在读取资讯…</LoadingText></div>
          : page.items.length ? variant.key === 'B' ? <ResultTable items={page.items} open={open}/> : <div className={variant.key === 'C' ? 'cp-grid' : 'cp-list'}>
            {page.items.map(item => <ResultCard item={item} key={item.contentId} active={showInline && item.contentId === selected?.contentId} open={() => open(item)}/>)}
          </div> : <div className="cp-empty"><Icon name="search" size={24}/><strong>{page.totalCount ? '本页没有可见结果' : '没有符合条件的资讯'}</strong>
            {(from || through) && <button type="button" className="cp-link" onClick={() => selectDateRange('all')}>查看全部</button>}
            {hasOtherFilters && <button type="button" className="cp-link" onClick={clear}>重置筛选</button>}
          </div>}
        {lastPage > 1 && pageNumber <= lastPage && <nav className="cp-pagination" aria-label="资讯分页">
          <Pagination current={pageNumber} total={totalCount} pageSize={contentPageSize} onChange={turnPage}
            locale={zhCN.Pagination} showLessItems showSizeChanger={false} size="small"/>
          <form className="cp-page-jump" onSubmit={jumpToPage}>
            <input type="number" name="page" aria-label="跳转页码" placeholder="页码" min={1} max={lastPage} required/>
            <button type="submit">跳转</button>
          </form>
        </nav>}
      </section>
      {showInline && selected && <div className="cp-reading-panel" key={selected.contentId}><DetailPanel isAdmin={isAdmin} contentId={selected.contentId} token={token} onSessionExpired={onSessionExpired}/></div>}
    </div>
    {!showInline && selected && <Drawer title="资讯详情" width="min(680px, 100vw)" open={drawerOpen} onClose={() => setDrawerOpen(false)} className="cp-drawer" styles={{ body: { padding: 0 } }}>
      {drawerOpen && <DetailPanel isAdmin={isAdmin} key={selected.contentId} contentId={selected.contentId} token={token} onSessionExpired={onSessionExpired}/>}
    </Drawer>}
  </section>
}
