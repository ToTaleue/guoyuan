import type { ReactNode } from 'react'

export function LoadingSpinner({ className = '' }: { className?: string }) {
  return <span className={`loading-spinner ${className}`} aria-hidden="true"/>
}

export function LoadingText({ children }: { children: ReactNode }) {
  return <span className="loading-text" role="status"><LoadingSpinner/>{children}</span>
}
