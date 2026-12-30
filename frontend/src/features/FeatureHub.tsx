import type { Reader, FeatureRow } from './data'
import { Groups } from './Groups'
import { Technicals } from './Technicals'
import { Catalog } from './Catalog'
import { Explanation } from './Explanation'
import { Events } from './Events'
import { Research } from './Research'
import { useState, type ReactNode } from 'react'
import './features.css'

type Props = {
  selected: FeatureRow; rows: FeatureRow[]; read: Reader; rangeStart?: string
  timeline?: ReactNode; heatmap?: ReactNode; shocks?: ReactNode
}

const tabs = ['跨资产', '技术指标', '模型解释', '事件与预警', '特征字典', '研究回测'] as const

export function FeatureHub({ selected, rows, read, rangeStart, timeline, heatmap, shocks }: Props) {
  const [tab, setTab] = useState<string>(timeline ? '资产时间轴' : tabs[0])
  const visibleTabs = [...(timeline ? ['资产时间轴'] : []), ...(heatmap ? ['状态热力图'] : []),
    ...(shocks ? ['冲击观察'] : []), ...tabs]
  return <section className="fh panel" aria-label="特征分析">
    <div className="fh-tabs">{visibleTabs.map(name =>
      <button key={name} aria-pressed={name === tab} onClick={() => setTab(name)}>{name}</button>)}</div>
    {tab === '资产时间轴' && timeline}
    {tab === '状态热力图' && heatmap}
    {tab === '冲击观察' && shocks}
    {tab === '跨资产' && <Groups read={read} selected={selected} key={selected.batchId}/>}
    {tab === '技术指标' && <Technicals rows={rows} selected={selected} key={selected.batchId + selected.windCode + (rangeStart ?? '')}/>}
    {tab === '模型解释' && <Explanation read={read} row={selected}/>}
    {tab === '事件与预警' && <Events selected={selected} read={read} key={selected.batchId + selected.windCode}/>}
    {tab === '特征字典' && <Catalog read={read}/>}
    {tab === '研究回测' && <Research batch={selected.batchId} read={read}/>}
  </section>
}
