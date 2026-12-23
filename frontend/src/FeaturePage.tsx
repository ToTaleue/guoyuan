import { useCallback, useState } from 'react'
import { Button, Select } from 'antd'
import { ApiError, request } from './api'
import { FeatureHub } from './features/FeatureHub'
import { PanelRevision, useQuery, useRefresh, fmt, pct, type FeatureRow, type Reader } from './features/data'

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
  const { tick, refresh } = useRefresh()
  const snapshot = useQuery<{ batchId: string; assets: (FeatureRow & { assetId: string })[] }>(read, 'latest', tick)
  const choices = snapshot.data?.assets ?? []
  const row = choices.find(a => a.windCode === asset) ?? choices[0]
  const path = row ? 'history?' + new URLSearchParams({
    batchId: row.batchId, assetId: row.assetId, windCode: row.windCode, measure: row.measure, limit: '120',
  }) : ''
  const history = useQuery<FeatureRow[]>(read, path, row?.writtenAt)
  const delta = row?.measure === 'yield' ? (n: number | null) => fmt(n, 2, ' bp') : pct
  return <div className="feature-page">
    <div className="fh-line">
      <h1>特征分析</h1>
      <div className="fh-tools">
        {row && <Select aria-label="特征资产" showSearch optionFilterProp="label" value={row.windCode}
          onChange={setAsset} style={{ width: 242, maxWidth: '100%' }} options={choices.map(a =>
            ({ value: a.windCode, label: a.displayName + ' · ' + a.windCode }))}/>}
        <Button onClick={() => { refresh(); history.reload() }}>刷新</Button>
      </div>
    </div>
    {snapshot.error ? <div role="alert" className="fh fh-placeholder">特征服务连接失败，请检查网关与任务二服务。<Button onClick={snapshot.reload}>重试</Button></div>
      : !row ? <div role="status" className="fh fh-placeholder">{snapshot.data ? '等待首个日窗口结算' : '正在载入特征…'}</div>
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
          <FeatureHub selected={row} rows={history.data?.slice().reverse() ?? []} read={read}/>
        </PanelRevision.Provider>
      </>}
  </div>
}
