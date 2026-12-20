import { Fragment, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  DollarSign,
  Layers,
  Plus,
  Search,
  Star,
  X,
} from 'lucide-react'
import {
  category,
  delta,
  digits,
  initialWatch,
  lightCodes,
  matches,
  nameOf,
  price,
  quote,
  regions,
  shiftDate,
  signed,
  sortedBy,
  tone,
} from './market'
import type { Quote, Release } from './market'
import { Sparkline } from './MarketChart'

export type Pick = (code: string, day?: string) => void
export function Badge({ code }: { code: string }) {
  const cn = code === '000300.SH' || code === '中国'
  if (cn || code === 'SPX.GI' || code === '美国')
    return (
      <svg className="badge" viewBox="0 0 24 24" aria-hidden="true">
        {cn ? (
          <>
            <circle cx="12" cy="12" r="12" fill="#e54442" />
            <g fill="#ffdb61">
              <path d="M8 5.5l1.2 3.3H13l-3 2 1.2 3.6L8 12.2l-3 2.2 1.1-3.6-3-2h3.7Z" />
              <circle cx="14" cy="5" r="1" />
              <circle cx="17" cy="8" r="1" />
              <circle cx="17" cy="12" r="1" />
              <circle cx="14" cy="15" r="1" />
            </g>
          </>
        ) : (
          <>
            <rect width="24" height="24" fill="#fff" />
            <path
              stroke="#dd4752"
              strokeWidth="2.05"
              d="M0 1h24M0 5h24M0 9h24M0 13h24M0 17h24M0 21h24M0 24h24"
            />
            <path fill="#375994" d="M0 0h13v13H0z" />
            {[3, 6.5, 10].map((x) =>
              [3, 6.5, 10].map((y) => <circle key={x + '-' + y} cx={x} cy={y} r=".75" fill="#fff" />),
            )}
          </>
        )}
      </svg>
    )
  return code === 'GC.CMX' ? (
    <svg className="badge" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="12" fill="#d7a245" />
      <path fill="#fff" d="M9 6h6l1.5 5h-9Zm-4.2 6h5.8l1 5.1H3.4Zm8.6 0h5.8l1.4 5.1h-8.2Z" />
    </svg>
  ) : (
    <span className="badge dollar">
      <DollarSign size={14} strokeWidth={2.4} />
    </span>
  )
}

export function Tickers({ quotes, pick }: { quotes: Quote[]; pick: Pick }) {
  const highlights = lightCodes.map((c) => quotes.find((q) => q.a.code === c)).filter((x): x is Quote => !!x)
  const items = [...highlights, ...quotes.filter((q) => !highlights.includes(q))].slice(0, 4)
  return (
    <div className="tickers">
      {items.map(({ a, i, value, change, prev, date }) => (
        <button
          className="panel ticker"
          key={a.code}
          onClick={() => pick(a.code)}
          title={a.name + ' · ' + date + ' · 切换主图'}
        >
          <span className="ticker-name">
            {lightCodes.includes(a.code) && <Badge code={a.code} />}
            {nameOf(a)}
          </span>
          <strong>{price(a, value)}</strong>
          <span className={'ticker-delta ' + tone(change)}>
            {change > 0 ? <ArrowUp size={14} /> : change < 0 ? <ArrowDown size={14} /> : null}
            {delta(a, change)}
            {a.measure === 'close' && <span>{signed(value - prev, digits(a))}</span>}
          </span>
          <span className={'sparkbox ' + tone(change)}>
            <Sparkline
              values={a.series.slice(Math.max(0, i - 39), i + 1).map((p) => p[1])}
              id={'t' + items.findIndex((q) => q.a === a)}
            />
          </span>
        </button>
      ))}
    </div>
  )
}

export function WatchList({
  quotes,
  watch,
  active,
  pick,
  openSearch,
}: {
  quotes: Quote[]
  watch: string[]
  active: string
  pick: Pick
  openSearch: () => void
}) {
  const [group, setGroup] = useState('自选')
  const [sort, order] = useState(0)
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const shown = searching
    ? quotes.filter((q) => matches(q.a, query))
    : group === '自选'
      ? watch.flatMap((c) => quotes.filter((q) => q.a.code === c))
      : quotes.filter((q) => category(q.a) === group)
  const ordered = sort ? sortedBy(shown, (q) => q.change, sort === 1) : shown
  return (
    <section className="panel watch">
      <div className="cap">
        <h2>资产观察</h2>
        <div className="inline">
          <button
            className="icon"
            title="搜索观察列表"
            aria-label="搜索观察列表"
            onClick={() => {
              setSearching((v) => !v)
              setQuery('')
            }}
          >
            {searching ? <X size={18} /> : <Search size={18} />}
          </button>
          <button className="icon plus" title="管理自选" aria-label="管理自选" onClick={openSearch}>
            <Plus size={20} />
          </button>
        </div>
      </div>
      {searching ? (
        <div className="watch-search">
          <input
            autoFocus
            placeholder="搜索名称或代码"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setSearching(false)
            }}
          />
        </div>
      ) : (
        <div className="tabs">
          {['自选', ...regions.slice(1)].map((g) => (
            <button
              key={g}
              onClick={() => {
                setGroup(g)
                order(0)
              }}
              className={group === g ? 'active' : ''}
            >
              {g}
            </button>
          ))}
        </div>
      )}
      <div className="watch-head">
        <span>资产名称</span>
        <span>最新价</span>
        <button onClick={() => order((sort + 1) % 3)} title="按日变动排序">
          日变动
          {sort === 0 ? (
            <ArrowUpDown size={12} />
          ) : sort === 1 ? (
            <ArrowDown size={12} />
          ) : (
            <ArrowUp size={12} />
          )}
        </button>
      </div>
      <div className="watch-body" key={group + sort}>
        {ordered.map(({ a, value, change, date }) => (
          <button
            key={a.code}
            className={'watch-row ' + (active === a.code ? 'picked' : '')}
            onClick={() => pick(a.code)}
            title={a.name + ' · ' + date}
          >
            <span className="watch-name">
              <b>{nameOf(a)}</b>
              <small>{a.code}</small>
            </span>
            <span className="watch-value">{price(a, value)}</span>
            <span className={'pill ' + tone(change)}>{delta(a, change)}</span>
          </button>
        ))}
        {!ordered.length && (
          <div className="empty">
            {searching ? '没有匹配的资产' : '暂无自选资产'}
            <button className="link" onClick={openSearch}>
              管理自选
            </button>
          </div>
        )}
      </div>
    </section>
  )
}

export function Heatmap({ quotes, pick, all = false }: { quotes: Quote[]; pick: Pick; all?: boolean }) {
  const [period, setPeriod] = useState(20)
  const [group, setGroup] = useState('全部')
  const [focused, focus] = useState<{ code: string; i: number; end: string }>()
  const ordered = [
    ...initialWatch,
    ...quotes.map((q) => q.a.code).filter((code) => !initialWatch.includes(code)),
  ]
  const rows = ordered.flatMap((c) =>
    quotes.filter(
      (q) => q.a.code === c && (group === '全部' || category(q.a) === group) && q.a.measure === 'close',
    ),
  )
  const q = focused && rows.find((q) => q.a.code === focused.code && q.date === focused.end)
  const point = q && focused && quote(q.a, q.a.series[focused.i][0])
  const status = ['偏多', '震荡', '偏空']
  return (
    <section className="panel heat">
      <div className="cap">
        <h2>
          市场状态热力图{' '}
          <button
            className="bare-help"
            title="按各资产交易日排列。DIF 大于 0 且收盘高于 EMA50 为偏多，反向为偏空，其他为震荡。"
          >
            <CircleHelp size={15} />
          </button>
        </h2>
        <div className="inline">
          {all && (
            <select
              value={group}
              onChange={(e) => {
                setGroup(e.target.value)
                focus(undefined)
              }}
            >
              {regions
                .filter((r) => r !== '债券')
                .map((r) => (
                  <option key={r}>{r}</option>
                ))}
            </select>
          )}
          <select
            aria-label="热力图观测区间"
            value={period}
            onChange={(e) => {
              setPeriod(+e.target.value)
              focus(undefined)
            }}
          >
            {[10, 20, 30, 60].map((n) => (
              <option key={n} value={n}>
                近 {n} 日
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="heat-info">
        <div className="key">
          {status.map((s, i) => (
            <span key={s}>
              <i className={'cell c' + i} />
              {s}
            </span>
          ))}
        </div>
        <span>各资产交易日 · 由早到近</span>
      </div>
      <div className="matrix">
        {(all ? rows : rows.slice(0, 7)).map((r) => (
          <Fragment key={r.a.code}>
            <div className="heat-line">
              <button className="asset-link" onClick={() => pick(r.a.code)}>
                {nameOf(r.a)}
              </button>
              <div className="tiles">
                {Array.from({ length: period }, (_, j) => {
                  const i = r.i - period + 1 + j
                  const state = r.history[i] || '样本不足'
                  const tip = [r.a.series[i]?.[0], nameOf(r.a), state].join(' · ')
                  const chosen = q === r && i === focused?.i
                  return (
                    <button
                      title={tip}
                      key={j}
                      className={'cell c' + status.indexOf(state) + (chosen ? ' chosen' : '')}
                      aria-label={tip}
                      aria-pressed={chosen}
                      disabled={i < 0}
                      onClick={() => focus(chosen ? undefined : { code: r.a.code, i, end: r.date })}
                    />
                  )
                })}
              </div>
            </div>
            {q === r && point && (
              <div className="heat-detail">
                <span>
                  {point.date}　<b>{nameOf(r.a)}</b>　{point.state}
                </span>
                <span>收盘 {price(r.a, point.value)}</span>
                <span>20 日动量 {delta(r.a, point.momentum)}</span>
                <span>波动率 {delta(r.a, point.vol, false)}</span>
                <button onClick={() => pick(r.a.code, point.date)} className="link">
                  查看走势 <ChevronRight size={14} />
                </button>
              </div>
            )}
          </Fragment>
        ))}
      </div>
      {all && (
        <p className="annotation">
          以收盘价计算。DIF 为 EMA12 与 EMA26 之差。DIF 为正、收盘高于 EMA50
          时标为偏多，同时反向时为偏空，其他为震荡。灰色表示预热不足。每个色块对应一个有效观测日。
        </p>
      )}
    </section>
  )
}

export function Calendar({
  events,
  day,
  setDay,
}: {
  events: Release[]
  day: string
  setDay: (d: string) => void
}) {
  const [detail, setDetail] = useState('')
  const rows = events.filter((e) => e.date === day)
  const first = events[0]?.date,
    last = events.at(-1)?.date ?? ''
  return (
    <section className="panel calendar">
      <div className="cap">
        <h2>经济日历</h2>
        {!!first && (
          <div className="calendar-step">
            <button
              className="icon"
              disabled={day <= first}
              onClick={() => setDay(day > last ? last : shiftDate(day, -1))}
              aria-label="前一天"
            >
              <ChevronLeft size={16} />
            </button>
            <label className="cal-date">
              {day.slice(5).replace('-', ' / ')}
              <input
                type="date"
                min={first}
                max={last}
                value={day}
                aria-label="日历日期"
                onChange={(e) => {
                  if (e.target.value && e.target.validity.valid) setDay(e.target.value)
                }}
              />
            </label>
            <button
              className="icon"
              disabled={day >= last}
              onClick={() => setDay(day < first ? first : shiftDate(day, 1))}
              aria-label="后一天"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        )}
      </div>
      <div className="calendar-items">
        {rows.map((e) => (
          <button
            key={e.id}
            onClick={() => setDetail(e.id === detail ? '' : e.id)}
            className="release"
            aria-expanded={detail === e.id}
          >
            <time>{e.time || '—'}</time>
            <Badge code={e.country} />
            <span>{e.name}</span>
            <ChevronDown size={15} className={e.id === detail ? 'flip' : ''} />
            {detail === e.id && (
              <div>
                {['前值', '预期', '公布值'].map((k, i) => {
                  const v = [e.previous, e.forecast, e.actual][i]
                  return (
                    <span key={k}>
                      {k} <b>{v == null ? '—' : v + (e.unit || '')}</b>
                    </span>
                  )
                })}
              </div>
            )}
          </button>
        ))}
        {!rows.length && (
          <div className="empty">
            {first ? '当日没有收录的重点事件' : '网关模式暂不提供经济日历'}
            {first && (
              <button className="link" onClick={() => setDay(events.find((e) => e.date > day)?.date || last)}>
                查看有事件的日期
              </button>
            )}
          </div>
        )}
      </div>
      {!!first && <small className="cal-note">中美重点事件 · 沿用源日历时间，缺失值以 — 表示</small>}
    </section>
  )
}

export function SearchAssets({
  quotes,
  watch,
  pick,
  toggle,
  manage,
}: {
  quotes: Quote[]
  watch: string[]
  pick: Pick
  toggle: Pick
  manage: boolean
}) {
  const [query, edit] = useState('')
  const filtered = quotes.filter((q) => matches(q.a, query))
  return (
    <>
      <div className="finder">
        <Search size={19} />
        <input
          autoFocus
          placeholder="输入资产名称、代码或类别"
          aria-label="查找资产"
          value={query}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && filtered.length) pick(filtered[0].a.code)
          }}
        />
      </div>
      <div className="search-caption">
        <Layers size={14} />
        {filtered.length} 个资产<span>已自选 {watch.length} 个</span>
      </div>
      <div className="finder-list">
        {filtered.map(({ a, change, value }) => {
          const saved = watch.includes(a.code)
          return (
            <div key={a.code}>
              <button className="found" onClick={() => (manage ? toggle(a.code) : pick(a.code))}>
                <span>
                  {nameOf(a)}
                  <small>{a.code}</small>
                </span>
                <span>{price(a, value)}</span>
                <span className={tone(change)}>{delta(a, change)}</span>
              </button>
              <button
                className={'icon star ' + (saved ? 'saved' : '')}
                title={saved ? '移出自选' : '加入自选'}
                aria-label={(saved ? '移出自选' : '加入自选') + a.name}
                onClick={() => toggle(a.code)}
              >
                <Star size={18} fill={saved ? 'currentColor' : 'none'} />
              </button>
            </div>
          )
        })}
        {!filtered.length && <p className="empty">没有找到匹配的资产</p>}
      </div>
    </>
  )
}
