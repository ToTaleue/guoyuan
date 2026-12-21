import {
  Activity, ArrowDown, ArrowUp, ArrowUpRight, CalendarDays, ChartNoAxesCombined,
  Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ChevronsUpDown,
  CircleHelp, Compass, Database, Download, GitFork, Globe, House, Inbox, Languages,
  Layers, LayoutGrid, List, LogOut, Moon, PanelLeft, RotateCcw, Search, Settings,
  Sparkles, Star, Table2, UserRound, X,
} from 'lucide-react'

const icons = {
  home: House, chart: ChartNoAxesCombined, compass: Compass, lineage: GitFork,
  database: Database, table: Table2, inbox: Inbox, globe: Globe, user: UserRound,
  help: CircleHelp, settings: Settings, moon: Moon, exit: LogOut, languages: Languages,
  right: ChevronRight, left: ChevronLeft, up: ChevronUp, down: ChevronDown, both: ChevronsUpDown,
  panel: PanelLeft, grid: LayoutGrid, list: List, calendar: CalendarDays, layers: Layers,
  check: Check, heart: Activity, search: Search, arrow: ArrowUpRight, star: Star,
  close: X, spark: Sparkles, rise: ArrowUp, fall: ArrowDown, reset: RotateCcw, download: Download,
} as const

export type IconName = keyof typeof icons
export function Icon({ name, size = 19, filled = false }: { name: IconName; size?: number; filled?: boolean }) {
  const Symbol = icons[name]
  return <Symbol aria-hidden="true" size={size} fill={filled ? 'currentColor' : 'none'} strokeWidth={1.8}/>
}
