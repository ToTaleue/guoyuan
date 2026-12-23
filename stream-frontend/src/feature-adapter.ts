import type { Daily } from './feed'
import type { FeatureRow } from '../../frontend/src/features/data'

// Only the local replay uses the original snake_case protocol. Values (feature keys,
// event names, model IDs) are data and must survive display and export unchanged.
function fields(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(fields)
  if (!data || typeof data !== 'object') return data
  return Object.fromEntries(Object.entries(data).map(([key, value]) =>
    [key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase()), fields(value)]))
}

export function fromReplay(row: Daily): FeatureRow {
  return { ...fields(row) as FeatureRow, qualityStatus: row.window_status as FeatureRow['qualityStatus'] }
}

export async function readReplay<T>(path: string, signal: AbortSignal): Promise<T> {
  const [endpoint, query] = path.split('?')
  const params = new URLSearchParams(query)
  for (const [key, legacy] of [['batchId', 'batch'], ['windCode', 'asset']] as const) {
    const value = params.get(key)
    if (value !== null) {
      params.set(legacy, value)
      params.delete(key)
    }
  }
  const response = await fetch('/api/stream/' + endpoint + (params.size ? '?' + params : ''),
    { signal, cache: 'no-store' })
  if (!response.ok) throw new Error(String(response.status))
  return fields(await response.json()) as T
}
