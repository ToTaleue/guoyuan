import {
  Bell, Radar, Play, SlidersHorizontal, Activity, ArrowDown, ArrowUp, ArrowUpRight, CalendarDays, ChartNoAxesCombined,
  Check, ChevronLeft, ChevronRight, ChevronsUpDown, Compass, Database, Download,
  GitFork, Globe, House, Inbox, Layers, LayoutGrid, List, LogOut, Moon, PanelLeft,
  RotateCcw, Search, Sparkles, Star, Table2, UserPlus, X, Menu,
  MonitorDot, Sun, PlayCircle, PanelLeftOpen,
} from 'lucide-react'

const icons = {
  monitor: MonitorDot, sun: Sun, replay: PlayCircle, menu: Menu, expand: PanelLeftOpen, bell: Bell, radar: Radar, play: Play, sliders: SlidersHorizontal,
  home: House, chart: ChartNoAxesCombined, compass: Compass, lineage: GitFork,
  database: Database, table: Table2, inbox: Inbox, globe: Globe, moon: Moon, exit: LogOut,
  right: ChevronRight, left: ChevronLeft, both: ChevronsUpDown,
  panel: PanelLeft, grid: LayoutGrid, list: List, calendar: CalendarDays, layers: Layers,
  check: Check, heart: Activity, search: Search, arrow: ArrowUpRight, star: Star,
  addUser: UserPlus, close: X, spark: Sparkles, rise: ArrowUp, fall: ArrowDown, reset: RotateCcw, download: Download,
} as const

export type IconName = keyof typeof icons
export function Icon({ name, size = 19, filled = false }: { name: IconName; size?: number; filled?: boolean }) {
  const Symbol = icons[name]
  return <Symbol aria-hidden="true" size={size} fill={filled ? 'currentColor' : 'none'} strokeWidth={1.8}/>
}
