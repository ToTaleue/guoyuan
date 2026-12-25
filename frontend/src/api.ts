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

export async function login(username: string, password: string): Promise<Session> {
  const result = await request<{ accessToken: string; expiresIn: number; roles: string[] }>('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  return { accessToken: result.accessToken, expiresAt: Date.now() + result.expiresIn * 1000, username, roles: result.roles }
}
