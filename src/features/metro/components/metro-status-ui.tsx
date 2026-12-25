import {
  AlertTriangle,
  Ban,
  CalendarClock,
  CheckCircle2,
  Compass,
  Construction,
  FileCheck2,
  HelpCircle,
} from 'lucide-react'
import { getLineRenderStyle, getLineStatusLabel } from '../metro-network'
import type { MetroLineRenderStyle, MetroLineStatus } from '../metro.types'

export function MetroLineSwatch({
  renderStyle,
  color = 'currentColor',
  width = 26,
}: {
  renderStyle: MetroLineRenderStyle
  color?: string
  width?: number
}) {
  const dashArray =
    renderStyle === 'under_construction'
      ? '6 3.5'
      : renderStyle === 'approved'
        ? '9 3'
        : renderStyle === 'planned'
          ? '4 4'
          : renderStyle === 'proposed'
            ? '1.5 3.5'
            : renderStyle === 'suspended'
              ? '4 2.5'
              : undefined

  return (
    <svg
      width={width}
      height="10"
      viewBox={`0 0 ${width} 10`}
      aria-hidden="true"
      className="metro-line-swatch"
    >
      <line
        x1="1.5"
        y1="5"
        x2={width - 1.5}
        y2="5"
        stroke={color}
        strokeWidth={renderStyle === 'proposed' ? 2.4 : 2.8}
        strokeLinecap={renderStyle === 'proposed' ? 'round' : 'butt'}
        strokeDasharray={dashArray}
        strokeOpacity={renderStyle === 'planned' ? 0.76 : renderStyle === 'proposed' ? 0.68 : 1}
      />
    </svg>
  )
}

export function MetroStatusBadge({ status }: { status: MetroLineStatus }) {
  const label = getLineStatusLabel(status)
  const Icon =
    status === 'OPERATIONAL'
      ? CheckCircle2
      : status === 'PARTIALLY_OPERATIONAL'
        ? AlertTriangle
        : status === 'UNDER_CONSTRUCTION'
          ? Construction
          : status === 'APPROVED'
            ? FileCheck2
            : status === 'PLANNED'
              ? CalendarClock
              : status === 'PROPOSED'
                ? Compass
                : status === 'TEMPORARILY_SUSPENDED'
                  ? Ban
                  : HelpCircle

  return (
    <span className={`metro-status-badge status-${status.toLowerCase()}`}>
      <Icon size={12} aria-hidden="true" />
      <span>{label}</span>
    </span>
  )
}

const LEGEND_ITEMS: {
  status: MetroLineStatus
  color: string
  availability: string
  split?: boolean
}[] = [
  { status: 'OPERATIONAL', color: '#92278E', availability: 'Journeys enabled' },
  {
    status: 'PARTIALLY_OPERATIONAL',
    color: '#E4317F',
    availability: 'Operational section only',
    split: true,
  },
  { status: 'UNDER_CONSTRUCTION', color: '#0072CE', availability: 'Not journey-enabled' },
  { status: 'APPROVED', color: '#E67E22', availability: 'Not built yet' },
  { status: 'PLANNED', color: '#D64545', availability: 'Waiting for approval' },
  { status: 'PROPOSED', color: '#64748B', availability: 'Being studied, listed only' },
  { status: 'TEMPORARILY_SUSPENDED', color: '#C14343', availability: 'Service unavailable' },
]

export function MetroLegend({ compact = false }: { compact?: boolean }) {
  return (
    <div
      className={`metro-legend${compact ? ' is-compact' : ''}`}
      aria-label="Metro network status legend"
    >
      <div className="metro-legend-grid">
        {LEGEND_ITEMS.map(({ status, color, availability, split }) => (
          <div key={status} className="metro-legend-item">
            <span className="metro-legend-visual" aria-hidden="true">
              {split ? (
                <span className="metro-legend-split">
                  <MetroLineSwatch renderStyle="operational" color={color} width={14} />
                  <MetroLineSwatch renderStyle="under_construction" color={color} width={14} />
                </span>
              ) : (
                <MetroLineSwatch
                  renderStyle={getLineRenderStyle(status)}
                  color={color}
                  width={28}
                />
              )}
            </span>
            <span className="metro-legend-copy">
              <strong>{getLineStatusLabel(status)}</strong>
              <small>{availability}</small>
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
