import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ApiError, request } from './api'
import { Icon } from './WorkspaceIcon'
import { dateAfter, type Snapshot } from './features/data'
import { names } from './features/event-names'
import { triggerName, type Warning } from './replay-warning'

type Signal = { eventId: string; eventTypes: string[]; displayName: string; windCode: string; tradeDate: string; previousStateName?: string; stateName?: string }
type Notice = { source: 'event' | 'replay'; id: string; name: string; code: string; date: string; label: string; detail: string }
const important = ['shock_then_switch', 'regime_switch', 'shock_up', 'shock_down']
const storageKey = 'guoyuan.alerts.seen'

function readSeen(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []
  } catch { return [] }
}

export function SidebarAlerts({ token, onSessionExpired, open, toggle }: {
  token: string; onSessionExpired: () => void; open: boolean; toggle: () => void
}) {
  const [seen, setSeen] = useState(readSeen)
  const [items, setItems] = useState<Notice[]>([])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function get<T>(path: string) {
      try {
        return await request<T>(path, { signal, cache: 'no-store' }, token)
      } catch (error) {
        if (!signal.aborted && error instanceof ApiError && error.status === 401) onSessionExpired()
        throw error
      }
    }
    async function events(): Promise<Notice[]> {
      const snapshot = await get<Snapshot>('/api/features/v1/latest')
      const latest = snapshot.assets.map(row => row.tradeDate).sort().at(-1)
      if (!latest) return []
      const params = new URLSearchParams({ batchId: snapshot.batchId, before: dateAfter(latest), limit: '12' })
      const rows = await get<Signal[]>('/api/features/v1/events?' + params)
      return rows.flatMap((row): Notice[] => {
        const kind = important.find(key => row.eventTypes.includes(key))
        if (!kind) return []
        return [{ source: 'event', id: 'event:' + row.eventId, code: row.windCode, date: row.tradeDate,
          name: row.displayName, label: names[kind], detail: row.previousStateName && row.stateName
            ? `${row.previousStateName} → ${row.stateName}` : row.eventTypes.map(key => names[key] ?? key).join(' · ') }]
      })
    }
    async function replay(): Promise<Notice[]> {
      const rows = await get<Warning[]>('/api/replay/alerts/recent')
      return rows.map(row => ({ source: 'replay', id: 'replay:' + row.event_id, code: row.wind_code, date: row.trade_date,
        name: row.display_name, label: triggerName(row), detail: row.new_shock ? '冲击值达到触发门槛' : '20 日波动率达到高波动阈值' }))
    }
    let timer: number | undefined
    let polling = false
    async function refresh() {
      if (document.hidden || polling) return
      polling = true
      const results = await Promise.allSettled([replay(), events()])
      polling = false
      if (signal.aborted) return
      setItems(previous => {
        const notices = results.flatMap((result, index) => result.status === 'fulfilled' ? result.value
          : previous.filter(item => item.source === (index === 0 ? 'replay' : 'event')))
        return [...new Map(notices.map(item => [item.id, item])).values()].sort((a,b) => b.date.localeCompare(a.date)).slice(0,8)
      })
      if (!document.hidden) timer = window.setTimeout(refresh, 30000)
    }
    function visibility() {
      window.clearTimeout(timer)
      void refresh()
    }
    void refresh()
    document.addEventListener('visibilitychange', visibility)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [token, onSessionExpired])
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(seen)) } catch { /* Session-only storage. */ }
  }, [seen])
  function mark(ids: string[]) {
    setSeen(previous => [...new Set([...previous, ...ids])].slice(-500))
  }
  const unread = items.filter(item => !seen.includes(item.id)).length
  const first = items[0]
  return <div className="sidebar-alerts">
    <button id="alerts-toggle" aria-label="预警提醒" aria-expanded={open} onClick={toggle}>
      <Icon name="bell"/><span>预警提醒</span>{unread > 0 && <><b>{unread}</b><i/></>}
    </button>
    {first && <button className="alert-preview" onClick={toggle}>▲ {first.name} · {first.label} · {first.date.slice(5)}</button>}
    {open && <>
      <div className="workspace-dismiss" onClick={toggle}/>
      <section className="alert-popover" role="dialog" aria-label="预警与事件提醒">
        <header><strong>预警与事件提醒</strong><button onClick={() => mark(items.map(item => item.id))}>全部已读</button><Link to="/alerts">全部预警 →</Link></header>
        {!items.length && <p>暂无预警</p>}
        {items.map(item => {
          const params = new URLSearchParams({ asset: item.code, date: item.date })
          return <article key={item.id} className={seen.includes(item.id) ? '' : 'unread'}>
            <Link onClick={() => mark([item.id])} to={item.source === 'replay' ? '/replay?' + new URLSearchParams({ asset: item.code }) : '/features?' + params}>
              <b>{item.name} · {item.code}</b><time>{item.date}</time><small>{item.label} · {item.detail}</small>
            </Link>
            <Link onClick={() => mark([item.id])} to={'/history?' + params}>行情</Link>
          </article>
        })}
      </section>
    </>}
  </div>
}

export function SidebarHint() {
  const [hint, setHint] = useState<{ text: string; top: number; left: number }>()
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 761px)')
    function hide() { setHint(undefined) }
    function show(event: Event) {
      const target = event.target instanceof Element && event.target.closest('.workspace-sidebar button,.workspace-sidebar a')
      if (!target || !desktop.matches || target.closest('.alert-popover,.workspace-account-menu')) return hide()
      const { right, top, height } = target.getBoundingClientRect()
      const text = target.getAttribute('aria-label') ?? target.textContent
      if (text) setHint({ text, top: top + height / 2, left: right + 12 })
    }
    document.addEventListener('mouseover', show)
    document.addEventListener('focusin', show)
    document.addEventListener('focusout', hide)
    document.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      document.removeEventListener('mouseover', show)
      document.removeEventListener('focusin', show)
      document.removeEventListener('focusout', hide)
      document.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [])
  return hint && <span role="tooltip" className="sidebar-tooltip" style={{ left: hint.left, top: hint.top }}>{hint.text}</span>
}
