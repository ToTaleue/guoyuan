export type Warning = {
  replay_round?: number
  event_id: string; display_name: string; wind_code: string; trade_date: string; rule_version: string
  change_unit: 'bp' | 'ratio'; volatility_20: number; volatility_95: number; crossing: boolean
  new_shock: boolean; score: number; score_threshold: number; shock: number; shock_gate: number
}

export function triggerName(item: Warning) {
  if (item.crossing) return item.new_shock ? '波动上穿 / 冲击触发' : '波动上穿'
  return item.new_shock ? '冲击触发' : '高波动触发'
}
