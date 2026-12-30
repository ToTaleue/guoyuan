import { useCallback, useState } from 'react'
import { Button, Select } from 'antd'
import { Link } from 'react-router'
import { ApiError, request } from './api'
import { LoadingText } from './Loading'
import { Icon } from './WorkspaceIcon'
import { SourceDrawer, type SourceLocation } from './SourceDetails'
import { lineageUrl } from './LineagePage'
import { Timeline } from './FeatureTimeline'
import { FeatureHub } from './features/FeatureHub'
import { StateHeatmap } from './features/StateHeatmap'
import { ShockPanel } from './features/ShockPanel'
import { PanelRevision, dateAfter, useQuery, useRefresh, type FeatureRow, type Reader } from './features/data'

export function FeaturePage({ token, onSessionExpired }: { token: string; onSessionExpired: () => void }) {
  const read: Reader = useCallback(async <T,>(path: string, signal: AbortSignal) => {
    try {
      return await request<T>('/api/features/v1/' + path, { signal, cache: 'no-store' }, token)
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onSessionExpired()
      throw e
    }
  }, [token, onSessionExpired])
  const [asset, setAsset] = useState('000300.SH')
  const [date, setDate] = useState('')
  const [from, setFrom] = useState('')
  const [source, setSource] = useState<SourceLocation>()
  const { tick, refresh } = useRefresh()
  const snapshot = useQuery<{ batchId: string; assets: (FeatureRow & { assetId: string })[] }>(read, 'latest', tick)
  const choices = snapshot.data?.assets ?? []
  const latest = choices.find(a => a.windCode === asset) ?? choices[0]
  const end = date || latest?.tradeDate || ''
  const validRange = !from || from <= end
  const params = latest && validRange ? new URLSearchParams({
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
    <header className="market-page-heading fh-heading">
      <h1>特征分析</h1>
      <div className="fh-actions">
        <Link to="/lineage#flink-features"><Icon name="lineage" size={15}/>数据血缘</Link>
        <Button aria-label="刷新" icon={<Icon name="reset" size={14}/>} onClick={() => { refresh(); history.reload() }}>刷新</Button>
      </div>
    </header>
    {latest && <div className="fh-date-controls" role="group" aria-label="资产与日期">
      <Select aria-label="特征资产" showSearch optionFilterProp="label" value={latest.windCode}
        onChange={value => { setAsset(value); setDate(''); setFrom('') }} options={choices.map(a =>
          ({ value: a.windCode, label: a.displayName + ' · ' + a.windCode }))}/>
      <label>起始日 <input type="date" value={from} min="1900-01-01" max={end}
        onChange={event => setFrom(event.target.value)}/></label>
      <label>{from ? '结束日' : '交易日'} <input type="date" value={date} min={from || '1900-01-01'}
        max={latest.tradeDate} onChange={event => setDate(event.target.value)}/></label>
      {past && <Button type="link" onClick={() => { setDate(''); setFrom('') }}>回到最新</Button>}
    </div>}
    {snapshot.error ? <div role="alert" className="fh-message">特征服务连接失败，请检查网关与任务二服务。<Button onClick={snapshot.reload}>重试</Button></div>
      : !validRange ? <div role="status" className="fh-message">起始日须早于或等于结束日。</div>
      : past && history.error ? <div role="alert" className="fh-message">历史特征查询失败 <Button onClick={history.reload}>重试</Button></div>
      : !row ? <div className="fh-message">{(past ? history.data : snapshot.data)
          ? <span role="status">{past ? '所选日期无交易观测。' : '等待首个日窗口结算'}</span>
          : <LoadingText>{past ? '正在载入历史特征…' : '正在载入特征…'}</LoadingText>}</div>
      : <>
        {history.error && <div role="alert" className="fh-message">历史特征查询失败 <Button onClick={history.reload}>重试</Button></div>}
        <PanelRevision.Provider value={tick}>
          <FeatureHub selected={row} rows={rows} read={read} rangeStart={from}
            heatmap={<StateHeatmap key={row.batchId} assets={choices} batchId={row.batchId} read={read}/>}
            shocks={<ShockPanel key={row.batchId + date} assets={choices} batchId={row.batchId} read={read} initialDate={date}/>}
            timeline={
            <Timeline rows={rows} selected={row} read={read} key={`${row.batchId}/${row.assetId}/${from}/${end}`}
              onSource={day => setSource({ sourceId: day.sourceFileId, row: day.sourceLine, batchId: day.batchId,
                label: '行情原件 · ' + day.tradeDate, dataset: 'dwd_asset_daily',
                lineageUrl: lineageUrl('dws_asset_daily_feature') })}/>
          }/>
        </PanelRevision.Provider>
      </>}
    <SourceDrawer location={source} onClose={() => setSource(undefined)} token={token} onSessionExpired={onSessionExpired}/>
  </div>
}
