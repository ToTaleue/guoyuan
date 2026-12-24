import { useCallback, useState } from 'react'
import { Button, Select } from 'antd'
import { Link } from 'react-router'
import { ApiError, request } from './api'
import { FeatureHub } from './features/FeatureHub'
import { PanelRevision, dateAfter, useQuery, useRefresh, fmt, pct, type FeatureRow, type Reader } from './features/data'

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
  const past = Boolean(from || date)
  const candidate = history.data?.[0]
  const row = past ? (from || candidate?.tradeDate === date ? candidate : undefined) : latest
  const delta = row?.measure === 'yield' ? (n: number | null) => fmt(n, 2, ' bp') : pct
  return <div className="feature-page">
    <div className="fh-line">
      <h1>特征分析</h1>
      <div className="fh-tools">
        {latest && <Select aria-label="特征资产" showSearch optionFilterProp="label" value={latest.windCode}
          onChange={value => { setAsset(value); setDate(''); setFrom('') }} style={{ width: 242, maxWidth: '100%' }} options={choices.map(a =>
            ({ value: a.windCode, label: a.displayName + ' · ' + a.windCode }))}/>}
        <Button onClick={() => { refresh(); history.reload() }}>刷新</Button>
        <Link to="/lineage#flink-features">数据血缘</Link>
      </div>
    </div>
    {latest && <div className="fh-line fh-date-controls">
      <label>起始日 <input type="date" value={from} min="1900-01-01" max={end}
        onChange={event => setFrom(event.target.value)}/></label>
      <label>{from ? '结束日' : '交易日'} <input type="date" value={date} min={from || '1900-01-01'}
        max={latest.tradeDate} onChange={event => setDate(event.target.value)}/></label>
      {past && <Button onClick={() => { setDate(''); setFrom('') }}>回到最新</Button>}
    </div>}
    {snapshot.error ? <div role="alert" className="fh fh-placeholder">特征服务连接失败，请检查网关与任务二服务。<Button onClick={snapshot.reload}>重试</Button></div>
      : !validRange ? <div role="status" className="fh fh-placeholder">起始日须早于或等于结束日。</div>
      : past && history.error ? <div role="alert">历史特征查询失败 <Button onClick={history.reload}>重试</Button></div>
      : !row ? <div role="status" className="fh fh-placeholder">{past
          ? (history.data ? '所选日期无交易观测。' : '正在载入历史特征…')
          : (snapshot.data ? '等待首个日窗口结算' : '正在载入特征…')}</div>
      : <>
        <section className="fh fh-summary">
          <div className="fh-line">
            <div><strong>{row.displayName}</strong> <small>{row.windCode} · 资产 ID {row.assetId}</small></div>
            <small>历史回放 · {row.tradeDate} · 批次 {row.batchId.slice(0, 10)}</small>
          </div>
          <div className="fh-values">
            <div><small>{row.measure === 'yield' ? '收益率' : '收盘价'}</small>
              <b>{fmt(Number(row.value), row.measure === 'yield' ? 4 : 2, row.measure === 'yield' ? '%' : '')}</b></div>
            <div><small>20 日波动</small><b>{delta(row.volatility20)}</b></div>
            <div><small>20 日动量</small><b>{delta(row.momentum20)}</b></div>
            <div><small>市场状态</small><b>{row.stateName ?? '未推断'}</b></div>
          </div>
          <p className="fh-note">模型窗口 · 有效变动 {row.sampleCount} / 20 · {row.qualityStatus === 'ok'
            ? '质量正常' : row.qualityStatus === 'warmup' ? '预热中' : '价格窗口无效'} · 可用时间 {row.availableAt ?? '未提供'}</p>
        </section>
        {history.error && <div role="alert">历史特征查询失败 <Button onClick={history.reload}>重试</Button></div>}
        <PanelRevision.Provider value={tick}>
          <FeatureHub selected={row} rows={history.data?.slice().reverse() ?? []} read={read} rangeStart={from}/>
        </PanelRevision.Provider>
      </>}
  </div>
}
