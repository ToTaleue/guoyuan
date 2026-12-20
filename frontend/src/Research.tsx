import { useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  CircleHelp,
  Download,
  Search,
  SlidersHorizontal,
  Star,
} from 'lucide-react'
import {
  category,
  cnNumber,
  csv,
  delta,
  equityVotes,
  matches,
  nameOf,
  price,
  regions,
  signed,
  sortedBy,
  tone,
  variation,
} from './market'
import { Heatmap } from './Overview'
import { Sparkline } from './MarketChart'
import type { Quote } from './market'
import type { Pick } from './Overview'
import './votes.css'

function EquityState({ quotes, pick }: { quotes: Quote[]; pick: Pick }) {
  const [explain, setExplain] = useState(false)
  const { state, votes, up, down, day } = equityVotes(quotes)
  return (
    <section className="panel votes">
      <div className="votes-head">
        <h2>
          A 股市场状态 <span data-vote={state}>{state || '样本不足'}</span>
        </h2>
        {state && (
          <span className="votes-count">
            偏多 {up} · 中性 {4 - up - down} · 偏空 {down}
          </span>
        )}
        {day && <time dateTime={day}>{day} 收盘</time>}
        <button
          className="link"
          aria-expanded={explain}
          aria-controls="votes-rule"
          onClick={() => setExplain(!explain)}
        >
          <CircleHelp size={15} />
          判定规则
        </button>
      </div>
      <p id="votes-rule" hidden={!explain}>
        DIF 为 12 日与 26 日指数移动平均线之差，EMA50 为 50 日指数移动平均线。 DIF 为正且收盘价高于 EMA50
        记偏多票，DIF 为负且收盘价低于 EMA50 记偏空票，其余记中性票。
        四个指数同日数据齐全时，至少三票偏多或偏空即可判定方向，否则为震荡或分化。休市日显示最近一次收盘结果。
      </p>
      <div className="votes-list">
        {votes.map(({ code, name, q }) => (
          <button
            key={code}
            disabled={!q}
            onClick={() => pick(code)}
            title={q ? name + ' 收盘 ' + price(q.a, q.value) + ' · 查看走势' : '当日缺少观测值'}
          >
            <strong>
              {name}
              <span data-vote={q?.state}>{q?.state === '震荡' ? '中性' : q?.state || '缺失'}</span>
            </strong>
            <span>
              DIF <b>{q ? signed(q.dif) : '—'}</b>
            </span>
            <span>
              EMA50 <b>{q ? cnNumber(q.ema50) : '—'}</b>
            </span>
          </button>
        ))}
      </div>
    </section>
  )
}

type Sort = 'value' | 'change' | 'vol' | 'momentum' | 'reversal' | 'deviation'
type ListProps = { quotes: Quote[]; watch: string[]; toggle: Pick; pick: Pick }
export function Markets({
  quotes,
  watch,
  toggle,
  pick,
  features = false,
}: ListProps & { features?: boolean }) {
  const [group, setGroup] = useState('全部')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<Sort>('change')
  const [desc, setDesc] = useState(true)
  const rows = sortedBy(
    quotes.filter(
      ({ a }) =>
        matches(a, query) &&
        (group === '全部' || (group === '自选' ? watch.includes(a.code) : category(a) === group)),
    ),
    (q) => q[sort],
    desc,
  )
  const columns: [Sort, string][] = [
    ['value', '最新价'],
    ['change', '日变动'],
    ['vol', '20日波动率'],
    ['momentum', '20日动量'],
    ['reversal', '5日反转'],
    ['deviation', '均线偏离'],
  ]
  function download() {
    csv('行情特征_' + quotes[0].date, [
      ['名称', '代码', '日期', '报价单位', '变动单位', ...columns.map((c) => c[1])],
      ...rows.map((q) => [
        q.a.name,
        q.a.code,
        q.date,
        q.a.unit,
        q.a.measure === 'yield' ? 'bp' : '%',
        ...columns.map(([k]) => (Number.isFinite(q[k]) ? q[k] : '')),
      ]),
    ])
  }
  return (
    <>
      {features && (
        <>
          <EquityState quotes={quotes} pick={pick} />
          <Heatmap all quotes={quotes} pick={pick} />
        </>
      )}
      <section className="panel research">
        <div className="cap">
          <h2>
            {features ? '日频特征' : '全部行情'} <small>{rows.length}</small>
          </h2>
          <div className="tools">
            <label className="finder">
              <Search size={16} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索资产或代码" />
            </label>
            <button className="outline" disabled={!rows.length} onClick={download}>
              <Download size={16} /> 导出
            </button>
          </div>
        </div>
        <div className="tabs">
          {[...regions, '自选'].map((g) => (
            <button key={g} className={g === group ? 'active' : ''} onClick={() => setGroup(g)}>
              {g}
            </button>
          ))}
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>资产名称</th>
                <th>观测日期</th>
                {columns.map(([k, label]) => (
                  <th key={k}>
                    <button
                      onClick={() => {
                        setDesc(sort !== k || !desc)
                        setSort(k)
                      }}
                    >
                      {label}
                      {sort === k ? (
                        desc ? (
                          <ArrowDown size={13} />
                        ) : (
                          <ArrowUp size={13} />
                        )
                      ) : (
                        <ArrowUpDown size={12} />
                      )}
                    </button>
                  </th>
                ))}
                <th>近30日</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((q) => {
                const saved = watch.includes(q.a.code)
                return (
                  <tr key={q.a.code}>
                    <td>
                      <div className="inline">
                        <button
                          className={'icon star ' + (saved ? 'saved' : '')}
                          title={saved ? '移出自选' : '加入自选'}
                          onClick={() => toggle(q.a.code)}
                        >
                          <Star size={16} fill={saved ? 'currentColor' : 'none'} />
                        </button>
                        <button className="asset-link" onClick={() => pick(q.a.code)}>
                          {nameOf(q.a)}
                          <small>{q.a.code}</small>
                        </button>
                      </div>
                    </td>
                    <td>{q.date}</td>
                    {columns.map(([k]) => (
                      <td key={k} className={k === 'value' || k === 'vol' ? '' : tone(q[k])}>
                        {k === 'value' ? price(q.a, q.value) : delta(q.a, q[k], k !== 'vol')}
                      </td>
                    ))}
                    <td>
                      <button
                        className={'tiny-spark ' + tone(q.change)}
                        onClick={() => pick(q.a.code)}
                        aria-label={'查看' + q.a.name + '走势'}
                      >
                        <Sparkline
                          id={'s' + q.a.code.replace('.', '')}
                          values={q.a.series.slice(Math.max(0, q.i - 29), q.i + 1).map((p) => p[1])}
                        />
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {!rows.length && <div className="empty">暂无匹配资产</div>}
        <p className="annotation">
          休市时显示最近交易日数据。国债列示收益率，变动按基点计算。20
          日波动率采用日变动的样本标准差，未经年化。
        </p>
      </section>
    </>
  )
}

export type Rule = { price: number; bond: number }
export function findAlerts(quotes: Quote[], date: string, rule: Rule) {
  return quotes
    .flatMap((q) => {
      const limit = q.a.measure === 'yield' ? rule.bond : rule.price
      const series = q.a.series
      const events = []
      for (let i = q.i; i > 0 && i > q.i - 30; i--) {
        const change = variation(q.a, series[i][1], series[i - 1][1])
        if (Math.abs(change) >= limit)
          events.push({ q, change, limit, day: series[i][0], value: series[i][1], prev: series[i - 1][1] })
      }
      return events
    })
    .filter((e) => e.day <= date)
    .sort((a, b) => b.day.localeCompare(a.day) || Math.abs(b.change) / b.limit - Math.abs(a.change) / a.limit)
}
export function Alerts({
  items,
  rule,
  onEdit,
  pick,
  day,
}: {
  items: ReturnType<typeof findAlerts>
  rule: Rule
  onEdit: () => void
  pick: (code: string, day: string) => void
  day: string
}) {
  const [today, setToday] = useState(true)
  const [group, filter] = useState('全部')
  const filtered = items.filter(
    (e) => (!today || e.day === day) && (group === '全部' || category(e.q.a) === group),
  )
  return (
    <section className="panel research">
      <div className="cap">
        <h2>
          异常波动记录 <small>{filtered.length}</small>
        </h2>
        <button className="outline" onClick={onEdit}>
          <SlidersHorizontal size={16} /> 预警规则
        </button>
      </div>
      <p className="annotation">
        根据历史日线在本地计算。价格单日涨跌幅绝对值达到 {rule.price}%，或国债收益率单日变动达到 ±{rule.bond}{' '}
        bp 时触发。
      </p>
      <div className="cap filter-row">
        <div className="segmented">
          <button className={today ? 'active' : ''} onClick={() => setToday(true)}>
            所选日期
          </button>
          <button className={!today ? 'active' : ''} onClick={() => setToday(false)}>
            近30个交易日
          </button>
        </div>
        <select value={group} onChange={(e) => filter(e.target.value)}>
          {regions.map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>触发日期</th>
              <th>监控资产</th>
              <th>前值</th>
              <th>当日值</th>
              <th>触发阈值</th>
              <th>日变动</th>
              <th>详情</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map(({ q, day: d, limit, prev, value, change }) => (
              <tr key={d + q.a.code}>
                <td>{d}</td>
                <td>{q.a.name}</td>
                <td>{price(q.a, prev)}</td>
                <td>{price(q.a, value)}</td>
                <td>±{delta(q.a, limit, false)}</td>
                <td className={tone(change)}>{delta(q.a, change)}</td>
                <td>
                  <button className="link" onClick={() => pick(q.a.code, d)}>
                    查看走势
                    <ChevronRight size={14} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!filtered.length && (
        <div className="empty">
          当前条件下未触发预警{' '}
          {today && (
            <button className="link" onClick={() => setToday(false)}>
              查看最近 30 个交易日
            </button>
          )}
        </div>
      )}
    </section>
  )
}
