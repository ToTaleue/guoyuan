import { useState } from 'react'
import { Select } from 'antd'
import { Events } from './features/Events'
import { AlertBacktestResearch } from './features/Research'
import { PanelRevision, useReader, useRefresh, useQuery, type Snapshot, type AuthProps } from './features/data'

export default function AlertsPage(props: AuthProps) {
  const read = useReader(props)
  const { tick, refresh } = useRefresh()
  const [asset, setAsset] = useState('')
  const [study, setStudy] = useState(false)
  const snapshot = useQuery<Snapshot>(read, 'latest', tick)
  const choices = snapshot.data?.assets ?? []
  const latestDate = choices.reduce((last,row) => row.tradeDate > last ? row.tradeDate : last, '')
  const selected = choices.find(row => row.windCode === asset) ?? choices[0]
  return <div className="feature-page fh">
    <header className="fh-line"><h1>预警与事件</h1>
      <div className="seg-tabs">{['预警与事件台账','预警规则回测'].map((name,index) =>
        <button key={name} aria-pressed={study === Boolean(index)} onClick={() => setStudy(Boolean(index))}>{name}</button>)}</div>
      <div className="fh-tools">
        {!study && <Select showSearch optionFilterProp="label" aria-label="预警资产" value={selected?.windCode} onChange={setAsset}
          options={choices.map(row => ({ value: row.windCode, label: `${row.displayName} · ${row.windCode}` }))}/>}
        <button onClick={refresh}>刷新</button>
      </div>
    </header>
    {snapshot.error ? <p role="alert">资产查询失败 <button onClick={snapshot.reload}>重试</button></p>
      : !selected ? <p className="fh-placeholder">{snapshot.data ? '暂无观测' : '正在载入资产…'}</p>
      : <PanelRevision.Provider value={tick}>{study
        ? <section className="terminal-panel"><AlertBacktestResearch batch={selected.batchId} read={read}/></section>
        : <Events latestDate={latestDate} key={selected.batchId + selected.windCode} selected={selected} read={read}/>}</PanelRevision.Provider>}
  </div>
}
