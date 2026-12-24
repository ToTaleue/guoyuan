import { useState } from 'react'
import { useQuery, type Reader } from './data'

export interface Definition {
  key: string; label: string; family: string; scope: string; unit: string; warmup: number; formula: string
}
export type Entry = { definition: Definition; apiField?: string | null; versionId: string; listed: boolean; checksum: string
  listingRevision?: number; listingChangedAt?: string | null
}
const id = (item: Entry) => item.versionId + ':' + item.definition.key
const storage = 'guoyuan.feature-watch.v1'

function savedKeys() {
  try {
    const list = JSON.parse(localStorage.getItem(storage) || '[]')
    if (Array.isArray(list)) return new Set<string>(list.filter(v => typeof v === 'string'))
  } catch { /* Storage can be unavailable in a private tab. */ }
  return new Set<string>()
}

export function Catalog({ read }: { read: Reader }) {
  const { data, error, reload } = useQuery<Entry[]>(read, 'catalog')
  const [term, setTerm] = useState('')
  const [version, setVersion] = useState('')
  const [mode, setMode] = useState('listed')
  const [saved, setSaved] = useState(savedKeys)
  const [localOnly, warn] = useState(false)
  if (error) return <p className="fh-placeholder">特征字典读取失败 <button onClick={reload}>重试</button></p>
  if (!data) return <p className="fh-placeholder">正在读取特征定义…</p>
  const versions = Array.from(new Set(data.map(item => item.versionId)))
  const found = data.filter(item => {
    const d = item.definition
    return (mode === 'all' || (mode === 'watch' ? saved.has(id(item)) : mode === 'retired' ? !item.listed : item.listed))
      && (!version || item.versionId === version)
      && [d.label, d.key, item.apiField, d.family, d.scope, d.formula].join(' ').toLowerCase().includes(term.trim().toLowerCase())
  })
  function toggle(key: string) {
    const next = new Set(saved)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setSaved(next)
    try { localStorage.setItem(storage, JSON.stringify([...next])) } catch { warn(true) }
  }
  function download() {
    const content = new Blob([JSON.stringify(found, null, 2)], { type: 'application/json' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(content)
    link.download = 'guoyuan-features.json'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  return <>
    <div className="fh-line fh-lead">
      <strong>{found.length} / {data.length} 项 · {versions.length} 个版本</strong>
      <button onClick={download} disabled={!found.length}>导出筛选结果</button>
    </div>
    <div className="fh-tools">
      <input aria-label="搜索特征" placeholder="名称、字段、类别或公式" value={term} onChange={e => setTerm(e.target.value)}/>
      <select aria-label="特征版本" value={version} onChange={e => setVersion(e.target.value)}>
        <option value="">全部版本</option>{versions.map(v => <option key={v}>{v}</option>)}
      </select>
      <select aria-label="特征范围" value={mode} onChange={e => setMode(e.target.value)}>
        <option value="listed">已上架</option>
        <option value="watch">我的关注</option>
        <option value="retired">已下架</option>
        <option value="all">全部含下架</option>
      </select>
    </div>
    <p className="fh-note">{localOnly ? '浏览器限制存储，本次关注仅在当前页面有效。' : '关注保存在此浏览器，按版本区分。'}
      最少观测数以输入连续有效、已完成模型训练为前提。</p>
    <div className="fh-directory">
      {found.map(item => {
        const d = item.definition
        return <div key={id(item)}>
          <button aria-label={'关注' + d.label} aria-pressed={saved.has(id(item))} onClick={() => toggle(id(item))}>
            {saved.has(id(item)) ? '★' : '☆'}
          </button>
          <div>
            <b>{d.label}</b> <code>{d.key}</code> {!item.listed && <small>已下架</small>}
            <p>{d.formula}</p>
            <small>{d.family} · {d.scope} · {d.unit} · 最少 {d.warmup} 期</small>
            <details><summary>版本与校验值</summary>
              {item.apiField && <>接口字段 {item.apiField}<br/></>}
              {item.versionId}<br/>{item.checksum}<br/>
              上下架记录 {item.listingRevision ?? 0} 次
              {item.listingChangedAt && <> · 最近变更 {new Date(item.listingChangedAt).toLocaleString('zh-CN')}</>}
            </details>
          </div>
        </div>
      })}
      {!found.length && <p className="fh-placeholder">暂无匹配特征</p>}
    </div>
  </>
}
