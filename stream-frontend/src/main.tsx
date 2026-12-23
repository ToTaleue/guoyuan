import { lazy, Suspense, useMemo, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, ConfigProvider, Drawer, Input, Segmented, Spin } from 'antd'

import { change, type Daily, delta, key, regime, tone, useFeed, useHistory, value } from './feed'
import { Alerts } from './Alerts'
import { FeatureHub } from '../../frontend/src/features/FeatureHub'
import { fromReplay, readReplay } from './feature-adapter'
import { PanelRevision, useRefresh } from '../../frontend/src/features/data'
import './style.css'

const Chart = lazy(() => import('./Chart').then(m => ({ default: m.Chart })))

type Feed = ReturnType<typeof useFeed>
const fmt = (n: number | string | null | undefined) => n == null ? '—' : Number(n).toLocaleString('en-US')
const time = (n: number | string | null | undefined) => n == null ? '—' :
  new Date(n).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
const unitName: Record<string, string> = {
  index_points: '点', percent: '%', usd_per_barrel: '美元 / 桶', usd_per_troy_ounce: '美元 / 金衡盎司',
  usd_per_pound: '美元 / 磅', usdt_per_btc: 'USDT / BTC', usd_per_mmbtu: '美元 / 百万英热单位',
  cny_per_metric_ton: '元 / 吨', usd_per_eur: '美元 / 欧元', usd_per_aud: '美元 / 澳元',
  jpy_per_usd: '日元 / 美元', cnh_per_usd: '离岸人民币 / 美元',
}

function Mark() {
  return <svg width="38" height="38" viewBox="0 0 38 38" aria-hidden="true">
    <rect x="0" y="0" width="38" height="38" rx="11" fill="#105e59" />
    <path d="M7 22L15 14 22 18 31 9M7 29L15 21 22 25 31 16" stroke="#fff" strokeWidth="2.7"
      strokeLinejoin="round" fill="none" /><path d="M25 9h6v6" stroke="#fff" strokeWidth="2.7" fill="none" />
  </svg>
}

function Chip({ row }: { row: Daily }) {
  return <span className={'regime s' + row.state}>{regime(row)}</span>
}

function Readout({ label, children }: { label: string; children: ReactNode }) {
  return <div className="readout"><span>{label}</span><b>{children}</b></div>
}

function Pipeline({ feed, open }: { feed: Feed; open: () => void }) {
  const { health: h, snapshot, connected } = feed
  const total = snapshot?.assets.reduce((sum, a) => sum + Number(a.observations), 0)
  const stages = [
    ['Kafka', h?.kafka.reachable, h?.kafka.reachable ? fmt(h.kafka.end) + ' 条消息' : '等待连接'],
    ['Java Flink', h && h.flink.state === 'RUNNING', h?.flink.state === 'RUNNING'
      ? fmt(h.flink.checkpoints) + ' 次快照' : h?.flink.state || '检查中'],
    ['ClickHouse', h?.clickhouse, fmt(total) + ' 条日线'],
    ['Redis', h?.redis, snapshot?.source === 'redis' ? '缓存命中' : snapshot ? '数据库回源' : '等待快照'],
    ['WebSocket', connected, connected ? '推送已连接' : '重连中'],
  ] as const
  return <button className="pipeline panel" onClick={open} aria-label="查看链路详情">
    {stages.map(([name, ok, desc]) => <span className="stage" key={name}>
      <i className={ok ? 'dot ok' : 'dot'} /><span><strong>{name}</strong><small>{desc}</small></span>
    </span>)}
    <span className="arrow">›</span>
  </button>
}

function Detail({ feed, row }: { feed: Feed; row?: Daily }) {
  const h = feed.health
  const lag = h?.kafka.end != null && h.kafka.committed != null ? h.kafka.end - h.kafka.committed : null
  return <div className="details">
    <h3>消息与日窗口</h3>
    <Readout label="Kafka 消息末尾">{fmt(h?.kafka.end)}</Readout>
    <Readout label="Flink 已提交位置">{fmt(h?.kafka.committed)}</Readout>
    <Readout label="尚未提交（含收盘标记）">{fmt(lag)}</Readout>
    <Readout label="作业状态">{h?.flink.state || '尚未连接'}</Readout>
    <Readout label="检查点成功 / 失败">{fmt(h?.flink.checkpoints)} / {fmt(h?.flink.failed)}</Readout>
    <Readout label="最近完成（北京时间）">{time(h?.flink.completedAt)}</Readout>
    <h3>持久化与推送</h3>
    <Readout label="ClickHouse">{h?.clickhouse ? '可查询' : '暂不可用'}</Readout>
    <Readout label="迟到审计（所有批次）">{fmt(row?.late_count)}</Readout>
    <Readout label="快照来源">{feed.snapshot?.source || '未获取'}</Readout>
    <Readout label="快照刷新（北京时间）">{time(h?.refreshedAt)}</Readout>
    <Readout label="WebSocket">{feed.connected ? '已连接' : '重连中，HTTP 轮询'}</Readout>
    {row && <>
      <h3>{row.display_name} · 最新观测</h3>
      <Readout label="业务日期">{row.trade_date}</Readout>
      <Readout label="可用时间">{row.available_at ? time(row.available_at) : '源文件未提供'}</Readout>
      <Readout label="Kafka 偏移">{fmt(row.kafka_offset)}</Readout>
      <Readout label="源行号">{fmt(row.source_line)}</Readout>
      <Readout label="特征版本">{row.feature_version}</Readout>
      <p>模型版本</p><code>{row.model_version || '当前观测未推断'}</code>
      <p>输入批次</p><code>{row.batch_id}</code>
      <p>来源标识</p><code>{row.source_file_id}</code>
    </>}
  </div>
}

function Analysis({ row, feed, assets, choose }: {
  row: Daily; feed: Feed; assets: Daily[]; choose: (a: Daily) => void
}) {
  const [period, setPeriod] = useState<number>(60)
  const { result, reload } = useHistory(row, period)
  const { tick } = useRefresh()
  const bond = row.measure === 'yield'
  const percentage = delta(row)
  const history = result?.rows || []
  return <section className="analysis">
    <article className="panel overview">
      <div className="row title-row">
        <div><h2>{row.display_name}</h2> <span className="asset-code">{row.wind_code}</span> <Chip row={row}/></div>
        <span className="asof">截至 {row.trade_date}</span>
      </div>
      <div className="metrics">
        <div><small>{bond ? '到期收益率' : '收盘价 · ' + (unitName[row.unit] || row.unit)}</small><strong>{value(row)}</strong></div>
        <div><small>{bond ? '单日变动' : '单日收益'}</small><strong className={tone(percentage)}>{change(percentage, row)}</strong></div>
        <div><small>20 日波动</small><strong>{change(row.volatility_20, row, false)}</strong></div>
        <div><small>20 日动量</small><strong className={tone(row.momentum_20)}>{change(row.momentum_20, row)}</strong></div>
      </div>
      <div className="row chart-head">
        <div className="legend">
          <span>{bond ? '收益率' : '收盘价'}</span>
          {!bond && <span className="ma">MA20</span>}
          <span className="vol">日波动{bond && ' (bp)'}</span>
        </div>
        <Segmented aria-label="历史范围" size="small" options={[20, 60, 120, 250].map(n => ({
          label: n + ' 日', value: n,
        }))} value={period} onChange={n => setPeriod(Number(n))}/>
      </div>
      {!result ? <div className="chart loading"><Spin /></div> :
        result.error ? <div className="chart loading">历史查询暂时不可用 <Button onClick={reload}>重试</Button></div> :
        !history.length ? <div className="chart loading">暂无已结算记录</div> :
          <Suspense fallback={<div className="chart loading"><Spin /></div>}><Chart rows={history} /></Suspense>}
      <div className="caption">
        <span>按实际观测日计算 · 缺失交易日不补值</span>
        <span>有效变化 {row.sample_count} / 20</span>
      </div>
    </article>
    <PanelRevision.Provider value={tick + '/' + feed.alertId}>
      <FeatureHub selected={fromReplay(row)} rows={history.map(fromReplay)} read={readReplay} />
    </PanelRevision.Provider>
    <Alerts row={row} connected={feed.connected} alertId={feed.alertId} assets={assets} choose={choose}/>
    <article className="panel recent">
      <div className="row"><h3>近期观测</h3><span>最近 {Math.min(5, history.length)} 个交易日</span></div>
      <div className="table-scroll">
        <table><thead><tr>
          <th>交易日</th><th>{bond ? '收益率' : '收盘价'}</th><th>单日变化</th><th>20 日波动</th>
          <th>{bond ? '距高点变化' : '5 日反转'}</th><th>市场状态</th>
        </tr></thead><tbody>{history.slice(-5).reverse().map(r =>
          <tr key={r.trade_date}><td>{r.trade_date}</td><td>{value(r)}</td>
            <td className={tone(delta(r))}>{change(delta(r), r)}</td>
            <td>{change(r.volatility_20, r, false)}</td>
            <td>{change(bond ? r.drawdown_20 : r.reversal_5, r)}</td>
            <td><Chip row={r}/></td>
          </tr>)}</tbody></table>
      </div>
      <p className="note">{row.simulated ? '模拟数据按 20 日动量分档，仅用于验证链路。' :
        row.model_version ? '状态来自冻结的 PCA 与 K-means 模型，分组依据为训练期动量。' :
        '当前观测未执行模型推断。'} 历史回放不代表实时行情。</p>
    </article>
  </section>
}

function App() {
  const feed = useFeed()
  const { snapshot, stale, health } = feed
  const [requested, setRequested] = useState('')
  const [term, setTerm] = useState('')
  const [show, setShow] = useState(false)
  const [scope, setScope] = useState('')
  const assets = snapshot?.assets || []
  const batches = useMemo(() => Array.from(new Set(assets.map(a => a.batch_id))), [assets])
  const batch = batches.includes(scope) ? scope : batches[0]
  const all = assets.filter(a => a.batch_id === batch)
  const row = all.find(r => key(r) === requested) || all.find(r => r.wind_code === '000300.SH') || all[0]
  const matches = all.filter(r => (r.wind_code + r.display_name).toLowerCase().includes(term.trim().toLowerCase()))
  return <>
    <header><div className="frame nav">
      <Mark/><strong>观澜</strong><span className="divider"/><span className="product">多资产市场监测</span>
      <span className="spacer"/>
      <button className="more" onClick={() => setShow(true)}>链路详情 <span>↗</span></button>
    </div></header>
    <main className="frame">
      <div className="page-title row">
        <div><h1>市场状态</h1><span className="mode">{row?.simulated ? '模拟回放' : '历史回放'}</span></div>
        {batches.length > 1 && <select aria-label="选择批次" value={batch} onChange={e => setScope(e.target.value)}>
          {batches.map(id => <option value={id} key={id}>{id.slice(0, 10)}</option>)}
        </select>}
        <div className="asset-count">{all.length} 个资产<span> / </span>{fmt(all.reduce((n, a) => n + Number(a.observations), 0))} 条日线</div>
      </div>
      <Pipeline feed={feed} open={() => setShow(true)} />
      {(stale || health?.clickhouse === false || (snapshot && !health)) &&
        <p className="warning" role="alert">数据服务正在恢复，当前快照可能已过期。连接恢复后会自动刷新。</p>}
      {!stale && health?.redis === false && health?.clickhouse &&
        <p className="warning" role="status">Redis 暂不可用，正在直接查询 ClickHouse。</p>}
      {row ? <div className="workbench">
        <aside className="panel">
          <div className="search">
            <h3>资产列表 <span>{matches.length}</span></h3>
            <Input aria-label="搜索资产" allowClear value={term} placeholder="搜索名称或代码"
              onChange={e => setTerm(e.target.value)} />
          </div>
          <div className="asset-list">{matches.map(a =>
            <button key={key(a)} aria-pressed={key(a) === key(row)}
              className="asset" onClick={() => setRequested(key(a))}>
              <span><b>{a.display_name}</b><small>{a.wind_code}</small></span>
              <span><b>{value(a)}</b><small className={tone(delta(a))}>{change(delta(a), a)}</small></span>
            </button>)}
            {!matches.length && <p className="note">未找到相关资产</p>}
          </div>
        </aside>
        <Analysis row={row} feed={feed} key={key(row)} assets={all}
          choose={a => { setTerm(''); setRequested(key(a)) }}/>
      </div> : <div className="empty panel" role="status">
        <h2>{stale ? '正在重连数据服务' : !snapshot ? '正在连接' : '等待日窗口结算'}</h2>
        <p>收到 Kafka 回放数据并完成首批写入后，本页会自动更新。</p>
      </div>}
    </main>
    <Drawer title="链路详情" open={show} onClose={() => setShow(false)} size={440}>
      <Detail feed={feed} row={row} />
    </Drawer>
  </>
}

createRoot(document.getElementById('root')!).render(
  <ConfigProvider theme={{token: {colorPrimary: '#116861', borderRadius: 7, fontFamily: 'inherit'}}}>
    <App/>
  </ConfigProvider>
)
