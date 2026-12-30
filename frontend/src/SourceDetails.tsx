import { Icon } from './WorkspaceIcon'
import { LoadingSpinner, LoadingText } from './Loading'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Button, Drawer } from 'antd'
import { ApiError, request } from './api'
import { extractLineageTable, lineagePath } from './lineage/types'

export type SourceLocation = { sourceId: string; row?: number; sheet?: string; column?: string; label?: string; lineageUrl?: string; batchId?: string; dataset?: string }
export type SourceProps = { token: string; onSessionExpired: () => void }
type Source = { sourceId: string; name: string; sizeBytes: number }
type Preview = { sheet: string | null; header: string | null; rows: { row: number; cells: Record<string, string> }[] }

function columnOrder(column: string) {
  return [...column].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0)
}

export function SourceDetails({ location, token, onSessionExpired }: SourceProps & { location: SourceLocation }) {
  const { sourceId, row = 1, sheet, column, label, lineageUrl, batchId, dataset } = location
  const path = `/api/data/sources/${encodeURIComponent(sourceId)}`
  const [source, setSource] = useState<Source>()
  const [preview, setPreview] = useState<Preview>()
  const [error, setError] = useState('')
  const [previewError, setPreviewError] = useState('')
  const [downloadError, setDownloadError] = useState('')
  const [downloading, setDownloading] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setSource(undefined)
    setPreview(undefined)
    setError('')
    setPreviewError('')
    setDownloadError('')
    const options = { signal: controller.signal }
    const params = new URLSearchParams({ row: String(row) })
    if (sheet) params.set('sheet', sheet)
    request<Source>(path, options, token).then(value => {
      if (!controller.signal.aborted) setSource(value)
    }).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setError(error.message)
    })
    request<Preview>(`${path}/preview?${params}`, options, token).then(value => {
      if (!controller.signal.aborted) setPreview(value)
    }).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setPreviewError(error.message)
    })
    return () => controller.abort()
  }, [path, row, sheet, token, onSessionExpired, attempt])

  async function download() {
    if (!source) return
    setDownloading(true)
    setDownloadError('')
    try {
      const response = await fetch(`${path}/download`, { headers: { Authorization: `Bearer ${token}` } })
      if (response.status === 401) { onSessionExpired(); return }
      if (!response.ok) throw new Error(`原件下载失败（${response.status}）`)
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = source.name.split('/').pop() ?? source.name
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : '原件下载失败')
    } finally {
      setDownloading(false)
    }
  }

  const columns = [...new Set(preview?.rows.flatMap(item => Object.keys(item.cells)) ?? [])].sort((a, b) => columnOrder(a) - columnOrder(b))
  return <div className="source-content">
    {label && <h3>{label}</h3>}
    {error ? <div className="event-empty">{error}<button className="retry-button" onClick={() => setAttempt(value => value + 1)}>重试</button></div> : !source ? <div className="event-empty"><LoadingText>正在读取原始文件…</LoadingText></div> : <>
      <div className="source-file-heading"><div><strong>{source.name}</strong><small>{source.sizeBytes.toLocaleString()} 字节 · {sheet ? `${sheet} · ${column ?? ''}${row}` : `第 ${row} 行`}</small></div><Button icon={<Icon name="download" size={15}/>} loading={downloading && { icon: <LoadingSpinner/> }} onClick={download}>下载原件</Button></div>
      {downloadError && <div role="alert" className="event-empty">{downloadError}</div>}
      <details className="source-checksum"><summary>文件 SHA-256</summary><code>{source.sourceId}</code></details>
      <div className="source-preview-heading"><strong>原件预览</strong><span>定位行及前后 5 行</span></div>
      {previewError ? <div className="event-empty">{previewError}<button className="retry-button" onClick={() => setAttempt(value => value + 1)}>重试</button></div> : !preview ? <div className="event-empty"><LoadingText>正在读取原件内容…</LoadingText></div> : <div className="catalog-scroll source-preview"><table className="catalog-table"><thead><tr><th>行号</th>{columns.map(key => <th key={key}>{key === '原文' ? preview.header || key : key}</th>)}</tr></thead><tbody>{preview.rows.map(item => <tr key={item.row} className={item.row === row ? 'source-highlight-row' : ''}><td>{item.row}</td>{columns.map(key => <td key={key} className={item.row === row && key === column ? 'source-highlight-cell' : ''}>{item.cells[key] ?? ''}</td>)}</tr>)}</tbody></table></div>}
      {dataset && <section className="source-path"><strong>数据处理路径</strong><div className="source-stages"><span>SeaweedFS · ODS 原件</span><span>Python 清洗 · Parquet</span><span>ClickHouse · {dataset}</span><span>行情指标</span></div>{batchId && <details className="source-checksum"><summary>入库批次</summary><code>{batchId}</code></details>}</section>}
      {(dataset || lineageUrl) && (() => {
        const targetTable = extractLineageTable(lineageUrl) ?? dataset
        return targetTable
          ? <div className="source-lineage-link"><Link to={lineagePath(targetTable)}>查看完整数据血缘 <Icon name="right" size={13}/></Link></div>
          : null
      })()}
    </>}
  </div>
}

export function SourceDrawer({ location, onClose, ...props }: SourceProps & { location?: SourceLocation; onClose: () => void }) {
  return <Drawer title="数据来源" open={!!location} onClose={onClose} width="min(760px, 100vw)">
    {location && <SourceDetails key={`${location.sourceId}/${location.sheet}/${location.row}/${location.column}`} location={location} {...props}/>}
  </Drawer>
}
