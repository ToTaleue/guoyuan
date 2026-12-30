import { useEffect, useRef, useState } from 'react'
import { DayDetail } from './StateHeatmap'
import { fmt, pct, useQuery, type FeatureRow, type Reader } from './data'
import './shock-panel.css'

type Asset = Pick<FeatureRow, 'displayName' | 'tradeDate'> & { assetId: string }
type Hit = { assetId: string; windCode: string; measure: FeatureRow['measure']; change: number; threshold: number; modelVersion: string }
type Group = { assetClass: string; active: number; concentrated: boolean; hits: Hit[] }
type Day = { tradeDate: string; active: number; shocks: number; systemic: boolean | null; burst: boolean | null; groups: Group[] }
type Report = { batchId: string; version: string; notificationsEnabled: boolean; days: Day[] }
type Props = { assets: Asset[]; batchId: string; read: Reader; initialDate: string }

const earliest = '1900-01-01'
function shift(date: string, days: number) {
  return new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10)
}

function phase(day?: Day) {
  if (!day) return '无可用观测'
  if (day.systemic === null) return '覆盖不足'
  if (!day.systemic) return '未达系统性条件'
  if (day.burst === null) return '系统性冲击 · 首日待定'
  return day.burst ? '系统性冲击 · 首日' : '系统性冲击 · 延续'
}

function magnitude(hit: Hit) {
  return Math.abs(hit.change) / hit.threshold
}

function Changes({ day, assets, batchId, read }: Pick<Props, 'assets' | 'batchId' | 'read'> & { day: Day }) {
  const [sector, setSector] = useState('')
  const [selected, setSelected] = useState('')
  const names = new Map(assets.map(a => [a.assetId, a.displayName]))
  const groups = [...day.groups].sort((a, b) =>
    Number(b.concentrated) - Number(a.concentrated) || b.hits.length / b.active - a.hits.length / a.active)
  const hits = groups.filter(g => !sector || g.assetClass === sector).flatMap(g => g.hits)
    .sort((a, b) => magnitude(b) - magnitude(a))
  const detail = hits.find(h => h.assetId === selected)
  const filter = (name: string) => { setSector(name); setSelected('') }
  return <>
    <div className="shock-breakdown">
      <div>
        <div className="fh-line">
          <strong>类别分布</strong>
          <button onClick={() => filter('')} aria-pressed={!sector}>全部类别</button>
        </div>
        <div className="shock-groups">
          {groups.map(g => <button key={g.assetClass} aria-pressed={sector === g.assetClass}
            onClick={() => filter(sector === g.assetClass ? '' : g.assetClass)}>
            <span>{g.assetClass}</span>
            <span className="shock-track"><i data-hot={g.concentrated}
              style={{ width: 100 * g.hits.length / g.active + '%' }}/></span>
            <b>{g.hits.length} / {g.active}</b><span className="shock-hot">{g.concentrated ? '集中' : ''}</span>
          </button>)}
        </div>
        <p className="fh-note">越线数 / 有效资产数。选择类别可筛选明细。</p>
      </div>
      <div>
        <div className="fh-line"><strong>{sector || '全部类别'} · 越线资产</strong><small>{hits.length} 个</small></div>
        {!hits.length ? <p className="fh-placeholder">当日所选范围没有资产越线。</p> :
          <div className="shock-table">
            <div className="shock-row"><span>资产</span><span>单期变动</span><span>阈值</span><span>倍数</span></div>
            {hits.map(h => {
              const display = (v: number) => h.measure === 'yield' ? fmt(v, 2, ' bp') : pct(v)
              return <button className="shock-row" key={h.assetId} aria-pressed={selected === h.assetId}
                onClick={() => setSelected(selected === h.assetId ? '' : h.assetId)}>
                <span>{names.get(h.assetId) ?? h.windCode}{names.has(h.assetId) && <small>{h.windCode}</small>}</span>
                <span>{display(h.change)}</span><span>{display(h.threshold)}</span><b>{fmt(magnitude(h))}×</b>
              </button>
            })}
          </div>}
        {hits.length > 0 && <p className="fh-note">按绝对变动与阈值的比值排序。选择资产查看当日状态和模型解释。</p>}
      </div>
    </div>
    {detail && <DayDetail key={selected} label="冲击资产交易日详情" point={{ ...detail, tradeDate: day.tradeDate }}
      batchId={batchId} read={read}/>}
  </>
}

function Observation({ report, dates, assets, batchId, read }: Omit<Props, 'initialDate'> & {
  report: Report; dates: string[]
}) {
  const [picked, setPicked] = useState('')
  const [hover, setHover] = useState('')
  const selected = picked || dates[dates.length - 1]
  const byDate = new Map(report.days.map(day => [day.tradeDate, day]))
  const day = byDate.get(selected)
  const focus = useRef<HTMLButtonElement>(null)
  const systemic = report.days.filter(r => r.systemic)
  const active = report.days.filter(r => r.systemic !== null)
  const ticks = dates.filter((_, i) => i === 0 || i === dates.length - 1 || i % Math.ceil((dates.length - 1) / 4) === 0)
  const upper = active.some(r => r.shocks * 2 > r.active) ? 100 : 50
  const describe = (d: string) => {
    const item = byDate.get(d)
    return d + ' · ' + phase(item) + (item ? ' · ' + item.shocks + ' / ' + item.active + ' 越线' : '')
  }
  useEffect(() => {
    const bar = focus.current
    if (!bar) return
    const scroller = bar.closest('.shock-scroll')
    if (scroller) scroller.scrollLeft = bar.offsetLeft - scroller.clientWidth / 2
  }, [selected])

  return <>
    <div className="shock-summary" aria-live="polite">
      <div><time dateTime={selected}>{selected}</time><b data-systemic={day?.systemic}>{phase(day)}</b></div>
      <div><span>越线资产 / 有效资产</span><b>{day ? day.shocks + ' / ' + day.active : '—'}</b></div>
      <div><span>全市场越线占比</span><b>{day && day.systemic !== null ? pct(day.shocks / day.active) : '—'}</b></div>
      <div><span>集中波动类别</span><b>{day ? day.groups.filter(g => g.concentrated).length + ' 类' : '—'}</b></div>
    </div>
    <div className="fh-line">
      <strong>全市场越线占比</strong>
      <div className="fh-tools">
        <span className="fh-note">覆盖充分 {active.length} 日 · 系统性冲击 {systemic.length} 日</span>
        {systemic.length > 0 && <select aria-label="定位系统性冲击日" value={day?.systemic ? selected : ''}
          onChange={e => { setHover(''); if (e.target.value) setPicked(e.target.value) }}>
          <option value="" disabled>定位冲击日</option>
          {systemic.map(d => <option value={d.tradeDate} key={d.tradeDate}>{d.tradeDate}
            {d.burst ? ' · 首日' : d.burst === false ? ' · 延续' : ' · 待定'}</option>)}
        </select>}
      </div>
    </div>
    <div className="shock-chart" role="group" aria-label="按日期复核跨市场冲击">
      <div className="shock-axis"><span>{upper}%</span><span style={{ bottom: 2500 / upper + '%' }}>25%</span><span>0</span></div>
      <div className="shock-scroll">
        <div style={{ minWidth: dates.length * 14 }}>
          <div className="shock-bars" onMouseLeave={() => setHover('')} onBlur={() => setHover('')}>
            <span className="shock-line" style={{ bottom: 2500 / upper + '%' }}/>
            {dates.map(d => {
              const p = byDate.get(d)
              const status = !p ? 'missing' : p.systemic === null ? 'sparse' : p.systemic ? 'shock' : 'other'
              return <button key={d} aria-label={describe(d)} aria-pressed={d === selected} data-status={status}
                ref={d === selected ? focus : undefined} onMouseEnter={() => setHover(d)}
                onFocus={() => setHover(d)} onClick={() => setPicked(d)}>
                {p && p.systemic !== null && <i style={{ height: 10000 / upper * p.shocks / p.active + '%' }}/>}
              </button>
            })}
          </div>
          <div className="shock-ticks">{ticks.map(d => <span key={d}>{d.slice(5)}</span>)}</div>
        </div>
      </div>
    </div>
    <div className="fh-line shock-caption">
      <span>{describe(hover || selected)}</span>
      <div><i/>普通日<i/>系统性冲击<i/>覆盖不足{dates.length !== report.days.length && <><i/>无观测</>}</div>
    </div>
    {day ? <Changes key={day.tradeDate} day={day} batchId={batchId} read={read} assets={assets}/> :
      <p className="fh-placeholder" role="status">当日没有具备冻结阈值的有效观测，请选择其他日期。</p>}
  </>
}

export function ShockPanel({ assets, batchId, read, initialDate }: Props) {
  const latest = assets.reduce((max, asset) => asset.tradeDate > max ? asset.tradeDate : max, '')
  const [period, setPeriod] = useState(60)
  const [asOf, setAsOf] = useState(initialDate)
  const to = asOf || latest
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(to) && to >= earliest && to <= latest
  const dates = valid ? Array.from({ length: period }, (_, i) => shift(to, i - period + 1)).filter(d => d >= earliest) : []
  const path = valid ? 'shocks?' + new URLSearchParams({ batchId, from: dates[0], to }) : ''
  const { data, error, reload } = useQuery<Report>(read, path)
  return <section aria-label="跨市场冲击观察" className="fh-shocks">
    <div className="fh-line fh-timeline-heading">
      <div><h2>跨市场冲击观察</h2><small>历史复核 · 不发送预警</small></div>
      <div className="fh-tools">
        <label>截至 <input aria-label="冲击观察截止日" type="date" value={to} min={earliest} max={latest}
          onChange={event => setAsOf(event.target.value)}/></label>
        <select aria-label="冲击观察区间" value={period} onChange={event => setPeriod(Number(event.target.value))}>
          {[20, 40, 60].map(n => <option key={n} value={n}>近 {n} 个自然日</option>)}
        </select>
        {to !== latest && <button onClick={() => setAsOf('')}>最新区间</button>}
      </div>
    </div>
    {!valid ? <p role="status" className="fh-placeholder">请选择有效的截止日期。</p>
      : error || data && (data.batchId !== batchId || data.version !== 'cross-shock-v1' || data.notificationsEnabled !== false)
        ? <p role="alert" className="fh-placeholder">无法核对冲击数据 <button onClick={reload}>重试</button></p>
      : !data ? <p role="status" className="fh-placeholder">正在读取市场截面…</p>
      : !data.days.length ? <p role="status" className="fh-placeholder">此区间暂无训练期结束后的有效观测。</p>
      : <Observation key={path} report={data} dates={dates} batchId={batchId} assets={assets} read={read}/>}
    <details className="shock-method">
      <summary>统计口径与时间限制</summary>
      <p>单期变动绝对值达到该资产训练期 20 日波动率的第 95 分位即越线。价格使用收益率，债券收益率使用基点变化。</p>
      <p>同类至少 2 个资产且占比至少 25% 越线，记为集中波动。全市场至少 20 个有效资产、越线占比至少 25% 且至少 3 类集中波动，记为系统性冲击。此前 5 个覆盖充分日均无系统性冲击才标为首日。</p>
      <p>只使用有冻结阈值的有效观测，空白日表示无数据。按各市场业务日期汇总，未核实收盘数据同时可用的时间。首日是事后识别的冲击日期，不能据此推算预警提前量。</p>
    </details>
  </section>
}
