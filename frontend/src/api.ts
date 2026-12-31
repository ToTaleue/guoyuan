export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message)
  }
}

export async function request<T>(path: string, options: RequestInit = {}, token?: string): Promise<T> {
  const headers = new Headers(options.headers)
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const response = await fetch(path, { ...options, headers })
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}))
    throw new ApiError(response.status, problem.detail || `请求失败（${response.status}）`)
  }
  return response.json() as Promise<T>
}

export type Session = { accessToken: string; expiresAt: number; username: string; roles?: string[] }

type LoginResponse = { accessToken: string; expiresIn: number; roles: string[] }
type LoginOptions = { demoLoginEnabled: boolean }

function createSession(result: LoginResponse, username: string): Session {
  return { accessToken: result.accessToken, expiresAt: Date.now() + result.expiresIn * 1000, username, roles: result.roles }
}

let pendingLogout: Promise<void> | undefined

export function logoutSession() {
  // Bound the wait by cancelling the request itself, so a late response cannot clear a new login cookie.
  pendingLogout = fetch('/api/auth/logout', {
    method: 'POST', credentials: 'same-origin', signal: AbortSignal.timeout(1500),
  }).then(() => {}).catch(() => {})
  return pendingLogout
}

export async function login(username: string, password: string): Promise<Session> {
  await pendingLogout
  const result = await request<LoginResponse>('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  return createSession(result, username)
}

export async function fetchLoginOptions(signal?: AbortSignal): Promise<LoginOptions> {
  try {
    const options = await request<LoginOptions | null>('/api/auth/login-options', { signal, cache: 'no-store' })
    return { demoLoginEnabled: options?.demoLoginEnabled === true }
  } catch {
    return { demoLoginEnabled: false }
  }
}

export async function loginDemo(): Promise<Session> {
  await pendingLogout
  const result = await request<LoginResponse>('/api/auth/demo', { method: 'POST' })
  return createSession(result, '体验账号')
}
