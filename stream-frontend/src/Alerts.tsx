import { useEffect, useState } from 'react'
import { Drawer, Segmented } from 'antd'
import type { Daily } from './feed'

type Evidence = Pick<Daily, 'batch_id' | 'wind_code' | 'display_name' | 'measure' | 'trade_date' | 'state_name'
  | 'source_line' | 'source_file_id' | 'model_version' | 'feature_version'> & {
    event_id: string | null; watch: boolean; watch_entry?: boolean; watch_threshold: number; score: number; score_threshold: number
    shock: number; shock_gate: number; crossing: boolean; new_shock: boolean
    persistent_reminder?: boolean; reminder_threshold?: number; reminder_gap?: number
    onset_alert?: boolean; onset_score?: number | null; onset_threshold?: number
    onset_version?: string; onset_gap?: number; onset_quiet?: number; onset_remaining?: number
    volatility_20: number; volatility_95: number; previous_volatility_20: number
    previous_score: number; previous_shock: number; rule_version: string; simulated: boolean
  }
type Score = { code: string; measure: string; day: string; score: number; watch: boolean; watchEntry?: boolean
  onsetAlert?: boolean; onsetScore?: number; lowOnset?: boolean; calmLowOnset?: boolean }
type Report = {
  status: { profile: string; disabled: string | null; consuming: boolean; publishing: boolean
    totals: { events: number; pending: number; decisions: number } }
  channel: { connected: boolean }
  history: { latest: Evidence[]; events: Evidence[]; recent: Evidence[]; overview: Score[] }
}

const label: Record<string, string> = {
  balanced: '均衡', precise: '精确优先', sensitive: '召回优先', persistent: '持续提醒', discovery: '首发增强',
}
const reason = (e: Evidence) => e.onset_alert ? '首发提醒' : e.persistent_reminder ? '持续风险补发'
  : e.new_shock ? e.crossing ? '波动突破与单日冲击' : '单日冲击' : '20 日波动突破'
const level = (n: number) => (n * 100).toFixed(1)
const onsetLevel = (n: number) => (n * 100).toFixed(3)
const vol = (x: Evidence, v: number) => x.measure === 'yield' ? v.toFixed(2) + ' bp' : (100 * v).toFixed(2) + '%'
const multiple = (n: number) => n.toFixed(2) + ' 倍'

function EvidenceView({ item: e }: { item: Evidence }) {
  return <div className="details evidence">
    <h3>{e.display_name} · {e.trade_date}</h3>
    <div className="readout"><span>触发条件</span><b>{reason(e)}</b></div>
    {e.onset_alert && e.onset_score != null && e.onset_threshold != null && <>
      <div className="readout"><span>首发分 / 触发线</span><b>{onsetLevel(e.onset_score)} / {onsetLevel(e.onset_threshold)}</b></div>
      <p>本期和前 {e.onset_quiet} 期均无原规则通知，首发分超过触发线。两次首发至少间隔 {e.onset_gap} 期。
        首发独立判断，即使风险分低于关注线也可触发。</p>
    </>}
    <div className="readout"><span>20 日波动</span><b>{vol(e, e.previous_volatility_20)} → {vol(e, e.volatility_20)}</b></div>
    <div className="readout"><span>{e.simulated ? '模拟阈值' : '训练期波动率第 95 分位'}</span><b>{vol(e, e.volatility_95)}</b></div>
    <div className="readout"><span>风险分 / 冲击触发线</span><b>{level(e.score)} / {level(e.score_threshold)}</b></div>
    <div className="readout"><span>单日绝对变化 / 波动阈值</span><b>{multiple(e.shock)}</b></div>
    <div className="readout"><span>冲击门槛</span><b>≥ {multiple(e.shock_gate)}</b></div>
    <p>{e.persistent_reminder && e.reminder_threshold != null &&
      <>连续两期风险分达到 {level(e.reminder_threshold)} 分（{level(e.previous_score)} → {level(e.score)}），补发间隔至少 {e.reminder_gap} 个观测日。</>}
      {e.crossing ? '20 日波动首次上穿阈值。' : ''}
      {e.new_shock ? '风险分超过触发线，单日变化也达到门槛。连续触发只在进入时提醒一次。' : ''}</p>
    <p>{e.simulated ? '模拟演练' : e.trade_date < '2025-01-01' ? '历史验证期' : '历史测试期'} · 仅供回放核验</p>
    <h3>可追溯记录</h3>
    <div className="readout"><span>特征版本</span><b>{e.feature_version}</b></div>
    {e.onset_version && <div className="readout"><span>首发模型</span><b>{e.onset_version}</b></div>}
    <p>事件 ID</p><code>{e.event_id}</code>
    <p>规则版本</p><code>{e.rule_version}</code>
    <p>模型版本</p><code>{e.model_version}</code>
    <p>来源文件 · 第 {e.source_line} 行</p><code>{e.source_file_id}</code>
  </div>
}

export function Alerts({ row, connected, alertId, assets, choose }: {
  row: Daily; connected: boolean; alertId: string; assets: Daily[]; choose: (a: Daily) => void
}) {
  const [showList, setShowList] = useState(false)
  const [watchFilter, setWatchFilter] = useState('全部已评分')
  const [snapshot, setSnapshot] = useState<{ batch: string; report: Report }>()
  const [failed, setFailed] = useState(false)
  const [scope, setScope] = useState('全部资产')
  const [selected, setSelected] = useState<Evidence>()
  const { batch_id: batch, wind_code: asset, measure, trade_date: day } = row
  const result = snapshot?.batch === batch ? snapshot.report : undefined
  useEffect(() => {
    const ctl = new AbortController()
    const params = new URLSearchParams({ batch, asset, measure })
    const refresh = async () => {
      try {
        const response = await fetch('/api/stream/alerts?' + params, { signal: ctl.signal, cache: 'no-store' })
        if (!response.ok) throw Error('risk')
        const data: Report = await response.json()
        if (!ctl.signal.aborted) { setSnapshot({ batch, report: data }); setFailed(false) }
      } catch { if (!ctl.signal.aborted) setFailed(true) }
    }
    // Coalesce bursts during historical replay. The ledger also fills gaps after a socket reconnect.
    const debounce = setTimeout(refresh, 180)
    const timer = setInterval(refresh, 5000)
    return () => { ctl.abort(); clearTimeout(debounce); clearInterval(timer) }
  }, [batch, asset, measure, day, connected, alertId])
  const status = result?.status
  const current = result?.history.latest[0]
  const recent = scope === '全部资产' ? result?.history.recent : result?.history.events
  const queued = status?.totals.pending || 0
  const lag = !!current && (current.trade_date !== day || current.wind_code !== asset || current.measure !== measure || current.batch_id !== batch)
  const available = new Map(assets.map(a => [a.wind_code + '/' + a.measure, a]))
  const ranked = (result?.history.overview ?? []).flatMap(s => {
    const a = available.get(s.code + '/' + s.measure)
    return a && a.batch_id === batch && a.trade_date === s.day ? [{ ...s, asset: a }] : []
  }).sort((x, y) => y.score - x.score || x.code.localeCompare(y.code))
  const watching = ranked.filter(s => s.watch)
  const entries = watching.filter(s => s.watchEntry)
  const discovery = status?.profile === 'discovery'
  const first = ranked.filter(s => s.onsetAlert)
  const review = discovery && ranked.some(s => s.lowOnset != null && s.calmLowOnset != null)
  const low = ranked.filter(s => s.lowOnset)
  const calm = low.filter(s => s.calmLowOnset)
  const filters = ['全部已评分', '持续关注', '新进关注', ...(discovery ? ['首发提醒'] : []),
    ...(review ? ['低首发分', '平静低分'] : [])]
  const active = filters.includes(watchFilter) ? watchFilter : filters[0]
  const filtered: Record<string, typeof ranked> = {
    持续关注: watching, 新进关注: entries, 首发提醒: first, 低首发分: low, 平静低分: calm,
  }
  const visible = filtered[active] ?? ranked
  const reviewing = active === '低首发分' || active === '平静低分'
  return <article className="panel risk" aria-label="高波动预警">
    <div className="row risk-head">
      <div><h3>高波动预警</h3>
        {status && !status.disabled && <span className="rule-label">{label[status.profile] ?? (status.profile || '未知')} · 回放</span>}</div>
      <Segmented aria-label="预警范围" size="small" options={['全部资产', '当前资产']} value={scope} onChange={setScope}/>
    </div>
    {failed ? <p role="status" className="note">预警服务暂不可用，正在重试。</p> :
      !status ? <p className="note">正在读取预警记录…</p> :
      status.disabled ? <p className="note">{status.disabled === 'off' ? '预警规则已关闭。' : '等待加载历史预警规则。'}</p> :
      <>
        <div className="risk-meta">
          {current && !lag ? <span>{row.display_name} · 风险分 <b>{level(current.score)}</b>
            <span className={'watch' + (current.watch ? ' on' : '')}>{current.watch_entry ? '新进关注' : current.watch ? '持续关注' : '低于关注线'}</span>
            {current.onset_alert && <span className="watch first">首发提醒</span>}</span>
            : <span>{row.model_version ? '等待最新风险判断' : '当前观测未执行模型推断'}</span>}
          <span role="status">{queued ? queued + ' 条待发布' :
            !status.consuming || !status.publishing ? '预警处理暂停' :
            !connected || !result?.channel.connected ? '推送重连中' : '预警推送已连接'}</span>
        </div>
        <button className="scores-link" onClick={() => setShowList(true)}>
          <span>持续关注 <b>{watching.length}</b> 个资产{discovery && <> · 首发 <b>{first.length}</b> 个</>}</span><span>查看风险清单 ›</span>
        </button>
        <div className="alert-list">
          {recent?.slice(0, 3).map(e => <button className="alert-row" key={e.event_id} onClick={() => setSelected(e)}>
            <time>{e.trade_date}</time><b>{e.display_name}</b><span>{reason(e)}</span><span>依据 ›</span>
          </button>)}
          {!recent?.length && <p className="note">{scope}暂无高波动预警。</p>}
        </div>
        <p className="note">{current && !lag && <>关注线 {level(current.watch_threshold)} 分。
          {current.reminder_gap ? `补发间隔至少 ${current.reminder_gap} 期，上穿与冲击照常通知。` : '持续关注期间仅在出现新触发条件时通知。'}
          {current.onset_score != null && current.onset_threshold != null &&
            <>首发分 {onsetLevel(current.onset_score)}，触发线 {onsetLevel(current.onset_threshold)}。
              {!!current.onset_remaining && `未来 ${current.onset_remaining} 期暂停首发。`}</>}</>}
          本批次共 {status.totals.events} 条预警，展示最近 3 条。</p>
      </>}
    <Drawer title="风险清单" open={showList} onClose={() => setShowList(false)} size="min(440px, 100vw)">
      {failed || !status || status.disabled ? <p role="status">当前无法获取风险清单。</p> :
        <div className="score-list">
          <Segmented block className={review ? 'review-filters' : discovery ? 'onset-filters' : undefined} size={discovery ? 'small' : 'middle'}
            options={filters} value={active} onChange={setWatchFilter}/>
          <p>最新观测已有 {ranked.length} / {assets.length} 个资产完成评分，{watching.length} 个需持续关注，其中 {entries.length} 个本期刚上穿关注线。
            {discovery && <>本期首发 {first.length} 个。</>}
            {reviewing && <>满足静默条件且首发分未超过触发线的有 {low.length} 个，其中 {calm.length} 个在静默窗口内没有冲击。
              筛选包含冷却期样本，供回放查看，不发通知。</>}
            各市场的交易日可能不同。按风险分降序排列，点击资产查看行情。</p>
          {visible.map(s =>
            <button className="score-row" key={s.code + '/' + s.measure}
              onClick={() => { setShowList(false); choose(s.asset) }}>
              <span><b>{s.asset.display_name}</b><small>{s.code} · {s.day}</small>
                {(s.onsetAlert || reviewing) && s.onsetScore != null &&
                  <small className="first-score">首发分 {onsetLevel(s.onsetScore)}{reviewing && s.calmLowOnset && ' · 平静'}</small>}</span>
              <span className={'watch' + (s.watch ? ' on' : '')}>{s.watchEntry ? '新进关注' : s.watch ? '持续关注' : '低于关注线'}</span>
              <strong>{level(s.score)}</strong><span aria-hidden="true">›</span>
            </button>)}
          {!ranked.length ? <p>暂无与最新交易日匹配的风险分。</p> :
            reviewing && !visible.length ? <p>当前没有符合条件的{active}样本。</p> :
            active === '首发提醒' && !first.length ? <p>当前没有首发提醒。</p> :
            active === '新进关注' && !entries.length ? <p>当前没有新进关注的资产。</p> :
            active === '持续关注' && !watching.length && <p>已评分的资产均未超过关注线。</p>}
          <p>风险分仅供历史回放对照。持续关注本身不会发出预警。</p>
        </div>}
    </Drawer>
    <Drawer title="预警依据" open={!!selected} onClose={() => setSelected(undefined)} size="min(440px, 100vw)">
      {selected && <EvidenceView item={selected}/>}
    </Drawer>
  </article>
}
