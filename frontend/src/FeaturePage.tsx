import { useCallback, useState } from 'react'
import { Button, Select } from 'antd'
import { Link, useSearchParams } from 'react-router'
import { SourceDrawer, type SourceLocation } from './SourceDetails'
import { lineageUrl } from './LineagePage'
import { Timeline } from './FeatureTimeline'
import { AllocationResearch } from './features/Research'
import { PanelRevision, dateAfter, useQuery, useRefresh, type FeatureRow, useReader } from './features/data'

function readDate(value: string | null) {
  const day = value ?? ''
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day ? day : ''
}

export function FeaturePage({ token, isAdmin, onSessionExpired }: { token: string; isAdmin: boolean; onSessionExpired: () => void }) {
  const read = useReader({ token, onSessionExpired })
  const [search, setSearch] = useSearchParams()
  const asset = search.get('asset') || '000300.SH'
  const date = readDate(search.get('date'))
  const from = readDate(search.get('from'))
  function updateSearch(changes: Partial<Record<'asset' | 'date' | 'from', string>>) {
    const next = new URLSearchParams(search)
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    setSearch(next, { replace: true })
  }
  const [source, setSource] = useState<SourceLocation>()
  const { tick, refresh } = useRefresh()
  const snapshot = useQuery<{ batchId: string; assets: (FeatureRow & { assetId: string })[] }>(read, 'latest', tick)
  const choices = snapshot.data?.assets ?? []
  const match = choices.find(a => a.windCode === asset)
  const latest = match ?? choices[0]
  const missingAsset = Boolean(search.get('asset') && choices.length && !match)
  const end = date || latest?.tradeDate || ''
  const validRange = !from || from <= end
  const params = latest && validRange && !missingAsset ? new URLSearchParams({
    batchId: latest.batchId, assetId: latest.assetId, windCode: latest.windCode, measure: latest.measure,
    limit: from ? '600' : '120', ...(date || from ? { before: dateAfter(end) } : {}),
  }) : null
  // Keep the start in the query identity and translate it into the existing date cursor.
  if (from) params?.set('start', from)
  const readHistory = useCallback(async (path: string, signal: AbortSignal) => {
    const query = new URLSearchParams(path)
    const start = query.get('start')
    query.delete('start')
    const rows: FeatureRow[] = []
    for (;;) {
      const page = await read<FeatureRow[]>('history?' + query, signal)
      for (const row of page) {
        if (start && row.tradeDate < start) return rows
        rows.push(row)
      }
      if (!start || page.length < 600) return rows
      query.set('before', page[page.length - 1].tradeDate)
    }
  }, [read])
  const history = useQuery<FeatureRow[]>(readHistory, params?.toString() ?? '', latest?.writtenAt)
  const rows = history.data?.slice().reverse() ?? []
  const past = Boolean(from || date)
  const candidate = history.data?.[0]
  const row = past ? (from || candidate?.tradeDate === date ? candidate : undefined) : latest
  return <div className="feature-page">
    <div className="fh-line">
      <h1>特征与模型</h1>
      <div className="fh-tools">
        {latest && <Select aria-label="特征资产" showSearch optionFilterProp="label" value={latest.windCode}
          onChange={value => updateSearch({ asset: value })} style={{ width: 242, maxWidth: '100%' }} options={choices.map(a =>
            ({ value: a.windCode, label: a.displayName + ' · ' + a.windCode }))}/>}
    {latest && <div className="fh-date-controls">
      <label>起始日 <input type="date" value={from} min="1900-01-01" max={end}
        onChange={event => updateSearch({ from: event.target.value })}/></label>
      <label>{from ? '结束日' : '交易日'} <input type="date" value={date} min={from || '1900-01-01'}
        max={latest.tradeDate} onChange={event => updateSearch({ date: event.target.value })}/></label>
      {past && <Button onClick={() => updateSearch({ date: '', from: '' })} className="status-pill">{date ? `已锁定 ${date} ×` : '回到最新'}</Button>}
    </div>}
        <Button onClick={() => { refresh(); history.reload() }}>刷新</Button>
        {isAdmin && <Link to="/lineage#flink-features">数据血缘</Link>}
      </div>
    </div>
    {snapshot.error ? <div role="alert" className="fh fh-placeholder">特征服务连接失败，请检查网关与任务二服务。<Button onClick={snapshot.reload}>重试</Button></div>
      : missingAsset ? <p role="status">当前快照没有 {asset} 的观测。<Button onClick={() => updateSearch({ asset: '', date: '', from: '' })}>返回默认资产</Button></p>
      : !validRange ? <div role="status" className="fh fh-placeholder">起始日须早于或等于结束日。</div>
      : past && history.error ? <div role="alert">历史特征查询失败 <Button onClick={history.reload}>重试</Button></div>
      : !row ? <div role="status" className="fh fh-placeholder">{past
          ? (history.data ? '所选日期无交易观测。' : '正在载入历史特征…')
          : (snapshot.data ? '等待首个日窗口结算' : '正在载入特征…')}</div>
      : <>
        {history.error && <div role="alert">历史特征查询失败 <Button onClick={history.reload}>重试</Button></div>}
        <PanelRevision.Provider value={tick}>
          <div className="fh">
            <Timeline rows={rows} selected={row} read={read} key={`${row.batchId}/${row.assetId}/${from}/${end}`}
              onSource={isAdmin ? day => setSource({ sourceId: day.sourceFileId, row: day.sourceLine, batchId: day.batchId,
                label: '行情原件 · ' + day.tradeDate, dataset: 'dwd_asset_daily',
                lineageUrl: lineageUrl('dws_asset_daily_feature') }) : undefined}/>
            <section className="terminal-panel"><h2>四指数动态配置回测</h2><AllocationResearch batch={row.batchId} read={read}/></section>
          </div>
        </PanelRevision.Provider>
      </>}
    {isAdmin && <SourceDrawer location={source} onClose={() => setSource(undefined)} token={token} onSessionExpired={onSessionExpired}/>}
  </div>
}
