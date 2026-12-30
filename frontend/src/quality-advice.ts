export type Dimension = 'COMPLETENESS' | 'CONSISTENCY' | 'TIMELINESS'
export type Status = 'PASS' | 'REVIEW' | 'UNVERIFIED' | 'OBSERVED'
type Check = { name: string; dimension: Dimension; observed: number | null; expected: number | null; status: Status }
export type SourceQuality = {
  source: string; batchId: string | null; readyAt: string | null; firstDate: string | null; lastDate: string | null
  available: boolean; checks: Check[]
}
const baselineChecks = ['warehouse_rows', 'import_result_rows', 'search_rows']

export function qualityAdvice({ available, checks }: SourceQuality): string[] {
  if (!available) return ['检查对应存储或索引服务及容器日志，确认就绪批次后重跑导入。']

  const advice: string[] = []
  const reviewed = (name: string) => checks.some(check => check.name === name && check.status === 'REVIEW')
  const positive = (...names: string[]) => checks.some(check => names.includes(check.name) && (check.observed ?? 0) > 0)
  if (reviewed('warehouse_rows') || reviewed('import_result_rows')) advice.push('核对批次归档清单，重跑入库以对齐计数。')
  if (reviewed('search_rows')) advice.push('核对批次归档清单，重建搜索索引以对齐计数。')
  if (positive('duplicate_keys')) advice.push('按业务键复查清洗去重日志与表分区，重跑幂等导入。')
  if (positive('missing_source_locator', 'unmapped_series')) advice.push('回查源文件映射与清洗对照表。')
  if (positive('calendar_review')) advice.push('查阅批次归档的 calendar_value_issues.csv 与 calendar_value_corrections.csv，核实留空或修正值。')
  if (positive('rejected', 'conflict')) advice.push('按批次归档审计清单复核拒收或冲突样本（如休市日或异常记录）。')
  if (positive('blank')) advice.push('源表空白单元格已跳过，可按工作表抽查是否属正常缺值。')
  if (positive('missing_available_at', 'missing_published_at')) advice.push('源文件缺少可用或发布时间戳，离线研究按业务日对齐，实盘时效监控需补充采集时点。')
  if (checks.some(check => check.status === 'UNVERIFIED')) advice.push('核查交付清单挂载（content-manifest 或 S3 归档清单）及相关数据服务。')
  if (!advice.length) {
    const baselines = checks.filter(check => baselineChecks.includes(check.name))
    advice.push(baselines.length > 0 && baselines.every(check => check.status === 'PASS') && !checks.some(check => check.status === 'REVIEW')
      ? '核心校验通过，无需修复' : '核查批次归档清单与检查结果。')
  }
  return advice
}
