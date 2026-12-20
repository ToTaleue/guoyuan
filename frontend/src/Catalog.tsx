import { useState, type ReactNode } from 'react'
import {
  Activity,
  ArrowUpRight,
  CalendarDays,
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  FileSpreadsheet,
  FolderOpen,
  GitFork,
  Search,
  Table2,
  X,
} from 'lucide-react'
import { cnNumber, matches, price, type Dataset, type Observation, type Snapshot } from './market'
import './catalog.css'

const definitions = {
  dwd_asset_daily: {
    title: '资产日行情',
    icon: ChartNoAxesCombined,
    kind: '资产',
    table: 'dim_asset',
    source: '行情与代码对照',
    extension: 'CSV',
  },
  dwd_indicator_value: {
    title: '指标观测值',
    icon: Activity,
    kind: '指标',
    table: 'dim_indicator',
    source: '指标与期货成交额',
    extension: 'XLSX',
  },
  dwd_calendar_release: {
    title: '经济日历',
    icon: CalendarDays,
    kind: '序列',
    table: 'dim_indicator_definition',
    source: '日历数据',
    extension: 'XLSX',
  },
}
type Key = keyof typeof definitions
type Props = { data: Snapshot; onPick: (code: string) => void }
const count = (value: number) => cnNumber(value, 0)
const number = (value: number | null, suffix = '') =>
  value === null ? '—' : value.toLocaleString('zh-CN', { maximumFractionDigits: 12 }) + suffix

function Digest({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState<'copied' | 'manual' | null>(null)
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setStatus('copied')
      window.setTimeout(() => setStatus(null), 1600)
    } catch {
      setStatus('manual')
    }
  }
  if (status === 'manual') {
    return (
      <input
        className="cat-manual"
        readOnly
        aria-label={label}
        value={value}
        onFocus={(event) => event.target.select()}
        onBlur={() => setStatus(null)}
        autoFocus
      />
    )
  }
  return (
    <button
      type="button"
      className="cat-hash"
      onClick={copy}
      title={value}
      aria-label={label + '，复制完整值'}
    >
      <span aria-live="polite">
        {status === 'copied' ? '已复制' : value.slice(0, 8) + '…' + value.slice(-5)}
      </span>
      {status === 'copied' ? <Check size={14} /> : <Copy size={14} />}
    </button>
  )
}

function Lineage({ dataset, data }: { dataset: Dataset; data: Snapshot }) {
  const meta = definitions[dataset.name as Key]
  return (
    <aside className="panel cat-lineage" aria-label="来源血缘">
      <h2>
        <GitFork size={19} />
        来源血缘
      </h2>
      <ol className="cat-flow">
        <li>
          <span>
            <FolderOpen />
          </span>
          <div>
            <strong>{meta.source}</strong>
            <small>
              SeaweedFS · {dataset.sources} 份 {meta.extension} 原件
            </small>
          </div>
        </li>
        <li>
          <span>
            <Table2 />
          </span>
          <div>
            <strong>{meta.kind}字典</strong>
            <small>MySQL · {meta.table}</small>
          </div>
        </li>
        <li>
          <span>
            <Database />
          </span>
          <div>
            <strong>{meta.title}明细</strong>
            <small>ClickHouse · {dataset.name}</small>
          </div>
        </li>
      </ol>
      <section className="cat-audit">
        <h3>质量核查</h3>
        <dl>
          <div>
            <dt>入库明细</dt>
            <dd>{count(dataset.rows)} 条</dd>
          </div>
          <div>
            <dt>清洗剔除</dt>
            <dd>{count(dataset.rejected)} 条</dd>
          </div>
          {dataset.name === 'dwd_calendar_release' && (
            <div>
              <dt>保留原名，待匹配</dt>
              <dd>{count(data.unmatched)} 条</dd>
            </div>
          )}
        </dl>
      </section>
      <dl className="cat-trace">
        <div>
          <dt>批次 ID</dt>
          <dd>
            <Digest label="批次 ID" value={dataset.batch} />
          </dd>
        </div>
        <div>
          <dt>数据包 ID</dt>
          <dd>
            <Digest label="数据包 ID" value={data.packageId} />
          </dd>
        </div>
      </dl>
    </aside>
  )
}

function MiniChart({ points }: { points: Observation[] }) {
  if (points.length < 2) return <>—</>
  const values = points.map(([, value]) => value)
  const low = Math.min(...values)
  const range = Math.max(...values) - low
  const path = values
    .map(
      (v, i) =>
        ((i * 100) / (values.length - 1)).toFixed(2) +
        ',' +
        (range ? 27 - (24 * (v - low)) / range : 15).toFixed(2),
    )
    .join(' ')
  return (
    <svg className="cat-spark" viewBox="0 0 100 30" aria-hidden="true">
      <path d="M0 27 H100" stroke="#e8edf6" />
      <polyline points={path} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  )
}

function History({ points, unit }: { points: Observation[]; unit: string }) {
  return (
    <details className="cat-history">
      <summary>
        查看明细 <ChevronDown size={14} />
      </summary>
      <dl>
        {[...points].reverse().map(([day, value]) => (
          <div key={day}>
            <dt>{day}</dt>
            <dd>{number(value, unit)}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

type Item = { key: string; cells: ReactNode[] }
function preview(
  data: Snapshot,
  dataset: Dataset,
  files: boolean,
  query: string,
  onPick: Props['onPick'],
  onFile: (file: string) => void,
) {
  const search = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase())
  if (files) {
    return {
      headers: ['原件名称', '文件大小', 'SHA-256'],
      hint: '文件名或校验值',
      note: '原始文件归档于 SeaweedFS',
      rows: dataset.files
        .filter((f) => search(f.name + ' ' + f.hash))
        .map((f) => ({
          key: f.hash,
          cells: [
            <span className="cat-file">
              <FileSpreadsheet size={17} />
              {f.name}
            </span>,
            <span title={count(f.bytes) + ' 字节'}>
              {f.bytes >= 1048576 ? cnNumber(f.bytes / 1048576) + ' MB' : cnNumber(f.bytes / 1024, 1) + ' KB'}
            </span>,
            <Digest label={f.name + ' SHA-256'} value={f.hash} />,
          ],
        })),
    }
  }
  if (dataset.name === 'dwd_indicator_value') {
    return {
      headers: ['指标名称', '观测日期', '最新观测值', '近 60 期走势', '历史观测'],
      hint: '指标名称或代码',
      note: '每项展示最近 60 个非空观测值',
      rows: data.indicators
        .filter((i) => search(i.code + ' ' + i.name))
        .map((i) => ({
          key: i.code,
          cells: [
            i.name,
            i.series.at(-1)?.[0] || '—',
            number(i.series.at(-1)?.[1] ?? null, i.unit),
            <MiniChart points={i.series} />,
            <History points={i.series} unit={i.unit} />,
          ],
        })),
    }
  }
  if (dataset.name === 'dwd_calendar_release') {
    return {
      headers: ['公布日期', '经济事件', '前值', '预期', '实际'],
      hint: '日期、地区或事件',
      note: '中美重点事件 · 时刻沿用原始日历',
      rows: data.events
        .filter((e) => search(e.date + ' ' + e.name + ' ' + e.country))
        .map((e) => ({
          key: e.id,
          cells: [
            <>
              {e.date}
              <small>{e.time || '—'}</small>
            </>,
            e.name,
            number(e.previous, e.unit ?? ''),
            number(e.forecast, e.unit ?? ''),
            number(e.actual, e.unit ?? ''),
          ],
        })),
    }
  }
  return {
    headers: ['资产名称', '资产类别', '收盘价 / 收益率', '近 20 期走势', '源文件行号'],
    hint: '名称、代码或类别',
    note: '行情截至 ' + data.asOf,
    rows: data.assets
      .filter((a) => matches(a, query) || search(a.file || ''))
      .map((a) => ({
        key: a.code,
        cells: [
          <button type="button" className="cat-asset" onClick={() => onPick(a.code)} title="查看行情">
            {a.name}
            <ArrowUpRight size={14} />
            <small>{a.code}</small>
          </button>,
          a.category,
          price(a, a.series.at(-1)?.[1] ?? NaN),
          <MiniChart points={a.series.slice(-20)} />,
          a.file && a.lines?.length ? (
            <button
              className="cat-source"
              type="button"
              onClick={() => onFile(a.file!)}
              title={'查看原件信息 · ' + a.file}
            >
              第 {count(a.lines.at(-1)!)} 行<ChevronRight size={13} />
            </button>
          ) : (
            '—'
          ),
        ],
      })),
  }
}

const pageSize = 8
function Browser({ dataset, data, onPick }: Props & { dataset: Dataset }) {
  const [files, setFiles] = useState(false)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const { headers, hint, note, rows } = preview(data, dataset, files, query, onPick, (file) => {
    setFiles(true)
    search(file)
  })
  const pages = Math.max(1, Math.ceil(rows.length / pageSize))
  const current = Math.min(page, pages - 1)
  const items: Item[] = rows.slice(current * pageSize, (current + 1) * pageSize)
  function search(text: string) {
    setPage(0)
    setQuery(text)
  }
  return (
    <section className="panel cat-browser" aria-label="数据集预览">
      <div className="cat-toolbar">
        <div className="cat-tabs">
          {[false, true].map((showFiles) => (
            <button
              type="button"
              key={String(showFiles)}
              aria-pressed={files === showFiles}
              onClick={() => {
                if (files !== showFiles) {
                  setFiles(showFiles)
                  search('')
                }
              }}
            >
              {showFiles ? '原件清单' : '数据预览'}
            </button>
          ))}
        </div>
        <label className="cat-search">
          <Search size={16} />
          <input
            aria-label={'搜索' + hint}
            value={query}
            placeholder={'搜索' + hint}
            onChange={(e) => search(e.target.value)}
          />
          {query && (
            <button aria-label="清空搜索" type="button" onClick={() => search('')}>
              <X size={15} />
            </button>
          )}
        </label>
      </div>
      <div className="cat-table-wrap">
        <table className={'cat-table ' + (files ? 'cat-files' : 'cat-' + dataset.name)}>
          <thead>
            <tr>
              {headers.map((text) => (
                <th scope="col" key={text}>
                  {text}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((row) => (
              <tr key={row.key}>
                {row.cells.map((cell, i) => (
                  <td key={headers[i]} data-label={headers[i]}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!items.length && <div className="cat-empty">没有符合条件的数据</div>}
      <footer className="cat-footer">
        <span>{note}</span>
        <div className="cat-pager">
          <span>共 {rows.length} 项</span>
          <button type="button" aria-label="上一页" disabled={!current} onClick={() => setPage(current - 1)}>
            <ChevronLeft />
          </button>
          <b aria-live="polite">
            {current + 1} / {pages}
          </b>
          <button
            type="button"
            aria-label="下一页"
            disabled={current + 1 >= pages}
            onClick={() => setPage(current + 1)}
          >
            <ChevronRight />
          </button>
        </div>
      </footer>
    </section>
  )
}

export function Catalog({ data, onPick }: Props) {
  const [selected, setSelected] = useState('dwd_asset_daily')
  const dataset = data.datasets.find((d) => d.name === selected) ?? data.datasets[0]
  if (!dataset) return <div className="panel cat-empty">当前快照没有数据集清单</div>
  return (
    <div className="cat-root">
      <div className="cat-cards" role="group" aria-label="切换数据集">
        {data.datasets.map((d) => {
          const { icon: Icon, title, kind } = definitions[d.name as Key]
          return (
            <button
              className="panel cat-card"
              type="button"
              key={d.name}
              aria-pressed={d.name === dataset.name}
              onClick={() => setSelected(d.name)}
            >
              <span className="cat-icon">
                <Icon size={23} />
              </span>
              <span className="cat-stat">
                {title}
                <strong>
                  {count(d.rows)}
                  <small>条</small>
                </strong>
              </span>
              <span className="cat-sub">
                {count(d.dictionary)} {kind === '序列' ? '条' : '项'}
                {kind}
              </span>
            </button>
          )
        })}
      </div>
      <div className="cat-content">
        <Browser key={dataset.name} dataset={dataset} data={data} onPick={onPick} />
        <Lineage key={dataset.batch} dataset={dataset} data={data} />
      </div>
    </div>
  )
}
