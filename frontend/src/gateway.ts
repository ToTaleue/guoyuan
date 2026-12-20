export type GatewayAsset = {
  code: string
  name: string
  category: string
  measure: 'close' | 'yield'
  unit: string
  calendar: string
  series: [string, number][]
  lineageUrl?: string
  assetId: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

async function request(path: string, init: RequestInit, signal: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(15000)
  const combined = AbortSignal.any([signal, timeout])
  const unavailable = '无法连接数据网关，请检查后端服务及 /api 代理。'
  let response: Response
  try {
    // The login cookie is exclusively for /ws/push. REST requests use the in-memory bearer token.
    response = await fetch(path, {
      ...init,
      signal: combined,
      mode: 'same-origin',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    })
  } catch {
    signal.throwIfAborted()
    throw new Error(timeout.aborted ? '数据网关响应超时，请稍后重试。' : unavailable)
  }
  if (!response.ok) {
    switch (response.status) {
      case 401:
        throw new Error(path === '/api/auth/login' ? '用户名或密码错误。' : '登录已失效，请重新登录。')
      case 403:
        throw new Error('当前账号没有行情访问权限。')
      case 429:
        throw new Error('请求过于频繁，请稍后重试。')
      case 502:
      case 503:
      case 504:
        throw new Error('网关或数据仓库尚未就绪，请稍后重试。')
      default:
        throw new Error(`网关请求失败（HTTP ${response.status}），请检查后端服务。`)
    }
  }
  try {
    return await response.json()
  } catch {
    signal.throwIfAborted()
    throw new Error(
      timeout.aborted ? '读取行情超时，请稍后重试。' : '网关未返回有效 JSON，请检查 /api 代理。',
    )
  }
}

function parseCatalog(data: unknown): GatewayAsset[] {
  if (!Array.isArray(data) || data.length === 0) throw new Error('网关没有返回可用的资产清单。')
  const ids = new Set<string>()
  const codes = new Set<string>()
  return data.map((row: unknown) => {
    if (!isRecord(row)) throw new Error('资产清单格式错误。')
    const { assetId, windCode: code, assetClass: category, name, measure, unit, calendar } = row
    if (
      !isText(assetId) ||
      !/^[1-9]\d*$/.test(assetId) ||
      !isText(code) ||
      !isText(category) ||
      !isText(name) ||
      !isText(unit) ||
      (measure !== 'close' && measure !== 'yield')
    ) {
      throw new Error('网关的资产信息不完整，请检查资产字典。')
    }
    if (ids.has(assetId) || codes.has(code)) throw new Error('资产清单存在重复编号或代码。')
    ids.add(assetId)
    codes.add(code)
    return {
      assetId,
      code,
      category,
      name,
      measure,
      unit,
      calendar: isText(calendar) ? calendar : '',
      series: [],
    }
  })
}

function setHistory(asset: GatewayAsset, data: unknown) {
  if (
    !isRecord(data) ||
    data.assetId !== asset.assetId ||
    data.measure !== asset.measure ||
    data.unit !== asset.unit
  ) {
    throw new Error(`${asset.name}的行情与资产字典不一致，已停止加载。`)
  }
  if (!Array.isArray(data.points) || !data.points.length) throw new Error(`${asset.name}近一年没有可用日线。`)
  let last = ''
  for (const point of data.points) {
    const date = point?.tradeDate
    if (
      typeof date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      date <= last ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      !Number.isFinite(point.value)
    ) {
      throw new Error(`${asset.name}的日线数据无效，请核对日期顺序及数值。`)
    }
    asset.series.push([date, point.value])
    last = date
  }
  if (isText(data.lineageUrl) && /^https?:\/\//i.test(data.lineageUrl)) asset.lineageUrl = data.lineageUrl
}

export async function loadGateway(
  username: string,
  password: string,
  signal: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<GatewayAsset[]> {
  signal.throwIfAborted()
  if (!username.trim() || !password.trim()) throw new Error('请输入网关用户名和密码。')
  const login = await request(
    '/api/auth/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    },
    signal,
  )
  if (!isRecord(login) || !isText(login.accessToken)) throw new Error('网关没有返回访问令牌，请重新登录。')
  const headers = { Authorization: `Bearer ${login.accessToken}` }
  const assets = parseCatalog(await request('/api/data/assets', { headers }, signal))
  const cancel = new AbortController()
  const batch = AbortSignal.any([signal, cancel.signal])
  const queue = assets.values()
  let done = 0
  onProgress?.(0, assets.length)
  async function worker() {
    for (const asset of queue) {
      batch.throwIfAborted()
      const data = await request(`/api/data/assets/${asset.assetId}/daily`, { headers }, batch)
      batch.throwIfAborted()
      setHistory(asset, data)
      onProgress?.(++done, assets.length)
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(3, assets.length) }, worker))
    signal.throwIfAborted()
    return assets
  } finally {
    cancel.abort()
  }
}
