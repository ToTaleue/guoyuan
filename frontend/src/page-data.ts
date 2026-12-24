import { request } from './api'

const cacheDuration = 60_000

export function createSessionCache<T>(maxEntries: number, shouldCache: (value: T) => boolean = () => true) {
  type Entry = { value: T; expiresAt: number }
  let session: {
    token: string
    controller: AbortController
    entries: Map<string, Entry>
    pending: Map<string, Promise<T>>
  } | undefined

  function clear() {
    session?.controller.abort()
    session = undefined
  }

  function read(token: string, key: string) {
    const entry = session?.token === token ? session.entries.get(key) : undefined
    return entry && entry.expiresAt > Date.now() ? entry.value : undefined
  }

  async function load(token: string, key: string, fetchData: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const value = read(token, key)
    if (value !== undefined) return value

    if (session?.token !== token) {
      clear()
      session = { token, controller: new AbortController(), entries: new Map(), pending: new Map() }
    }
    const current = session
    const pending = current.pending.get(key)
    if (pending) return pending

    // A preload and a mounted page can share the request until the session ends.
    const result = fetchData(current.controller.signal).then(value => {
      if (session === current && shouldCache(value)) {
        current.entries.delete(key)
        current.entries.set(key, { value, expiresAt: Date.now() + cacheDuration })
        const oldest = current.entries.keys().next().value
        if (current.entries.size > maxEntries && oldest !== undefined) current.entries.delete(oldest)
      }
      return value
    }).finally(() => current.pending.delete(key))
    current.pending.set(key, result)
    return result
  }

  return { clear, read, load }
}

const pageData = createSessionCache<unknown>(16)

export const datasetPath = '/api/data/datasets'
export const calendarQualityPath = '/api/data/calendar/quality'
export const publishersPath = '/api/data/content/publishers'
export const calendarPath = (date: string) => date ? `/api/data/calendar?date=${encodeURIComponent(date)}` : '/api/data/calendar'

export const clearPageData = pageData.clear

export function readPageData<T>(path: string, token: string) {
  return pageData.read(token, path) as T | undefined
}

export function loadPageData<T>(path: string, token: string) {
  return pageData.load(token, path, signal => request<T>(path, { signal }, token)) as Promise<T>
}
