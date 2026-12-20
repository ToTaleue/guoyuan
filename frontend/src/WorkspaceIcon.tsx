const icons = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z',
  chart: 'M3 3v17h18M6 15l5-5 4 3 6-7',
  compass: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM16 8l-2.5 5.5L8 16l2.5-5.5L16 8Z',
  lineage: 'M8 12h5m0-7v14m0-14h3m-3 7h3m-3 7h3M5 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM19 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM19 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  database: 'M4 6c0-2 3.6-3.5 8-3.5s8 1.5 8 3.5-3.6 3.5-8 3.5S4 8 4 6Zm0 0v12c0 2 3.6 3.5 8 3.5s8-1.5 8-3.5V6M4 12c0 2 3.6 3.5 8 3.5s8-1.5 8-3.5',
  table: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm-1 6h18M9 9v12M3 15h18',
  inbox: 'M5 3h14l3 12v5H2v-5L5 3Zm-3 12h6l2 3h4l2-3h6',
  globe: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM2 12h20M12 2c-5 5-5 15 0 20 5-5 5-15 0-20Z',
  user: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2',
  help: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM9 9a3 3 0 1 1 4 2.8c-1 .5-1 1.2-1 2.2m0 3h.01',
  settings: 'M10 2h4l1 3 3 1 3 3-1 3 1 3-3 3-3 1-1 3h-4l-1-3-3-1-3-3 1-3-1-3 3-3 3-1 1-3Zm2 14a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
  moon: 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11ZM18 2v4m-2-2h4m-4 5h4',
  exit: 'M10 3h8a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-8M3 12h12m-4-4 4 4-4 4',
  languages: 'M3 5h12M9 2v3m4 0c-1 6-5 10-10 12m3-8c2 3 5 6 9 8m0 4 4-10 4 10m-7-3h6',
  right: 'm9 6 6 6-6 6', up: 'm6 15 6-6 6 6', down: 'm6 9 6 6 6-6', both: 'm8 8 4-4 4 4m-8 8 4 4 4-4',
  panel: 'M4 3h16v18H4zM9 3v18', grid: 'M3 4h8v16H3zM13 4h8v16h-8z', list: 'M4 3h16v7H4zM4 14h16v7H4z',
  calendar: 'M4 5h16a1 1 0 0 1 1 1v14H3V6a1 1 0 0 1 1-1Zm3-3v6m10-6v6M3 10h18',
  layers: 'm12 2 10 5-10 5L2 7l10-5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  check: 'M8 4H5v17h14V4h-3M9 2h6v5H9zM8 13l3 3 5-6',
  heart: 'M3 12h4l2-4 4 8 2-4h4M4 8C4 3 10 2 12 6c3-4 9-3 9 2 0 5-5 9-9 13l-5-5',
  search: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm5-2 6 6',
  arrow: 'M5 19 19 5M8 5h11v11', star: 'm12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z',
  close: 'm6 6 12 12M6 18 18 6', spark: 'm12 2 2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5Z',
} as const

export type IconName = keyof typeof icons
export function Icon({ name, size = 19, filled = false }: { name: IconName; size?: number; filled?: boolean }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]}/></svg>
}

