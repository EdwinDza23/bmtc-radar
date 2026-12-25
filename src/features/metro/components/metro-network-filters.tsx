import { useEffect, useRef, useState } from 'react'
import { Info, X } from 'lucide-react'
import { ToggleGroup, ToggleGroupItem } from '../../../components/ui/toggle-group'
import {
  DEFAULT_METRO_FILTERS,
  METRO_NETWORK_FILTERS,
  matchesMetroNetworkFilter,
} from '../metro-network'
import type { MetroLine, MetroNetworkFilterCategory } from '../metro.types'
import { MetroLegend, MetroLineSwatch } from './metro-status-ui'

type Props = {
  lines: readonly MetroLine[]
  activeFilters: MetroNetworkFilterCategory[]
  onFiltersChange: (filters: MetroNetworkFilterCategory[]) => void
}

export function MetroNetworkFilters({ lines, activeFilters, onFiltersChange }: Props) {
  const [legendOpen, setLegendOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const showsAll = activeFilters.length === METRO_NETWORK_FILTERS.length

  useEffect(() => {
    if (!legendOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLegendOpen(false)
    }
    const onPointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setLegendOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [legendOpen])

  return (
    <div
      ref={containerRef}
      className="metro-filter-shell"
      role="group"
      aria-label="Filter Metro lines by network status"
    >
      {legendOpen && (
        <div
          className="metro-legend-popover"
          role="region"
          aria-label="Metro network status legend"
        >
          <div className="metro-legend-popover-head">
            <strong>Network status legend</strong>
            <button
              type="button"
              className="metro-legend-close"
              onClick={() => setLegendOpen(false)}
              aria-label="Close legend"
            >
              <X size={14} />
            </button>
          </div>
          <MetroLegend compact />
        </div>
      )}
      <div className="service-filter metro-network-filter">
        <button
          type="button"
          className={`metro-legend-trigger${showsAll ? ' is-active' : ''}`}
          onClick={() =>
            onFiltersChange(
              showsAll ? [...DEFAULT_METRO_FILTERS] : METRO_NETWORK_FILTERS.map(({ id }) => id),
            )
          }
          aria-pressed={showsAll}
          aria-label="Show lines of every status"
        >
          All
        </button>
        <div className="metro-filter-scroll">
          <ToggleGroup
            type="multiple"
            value={activeFilters}
            onValueChange={(value) => onFiltersChange(value as MetroNetworkFilterCategory[])}
            variant="outline"
            size="sm"
            spacing={1}
            aria-label="Metro network statuses"
          >
            {METRO_NETWORK_FILTERS.map(({ id, label, renderStyle }) => {
              const count = lines.filter((line) =>
                matchesMetroNetworkFilter(line.status, [id]),
              ).length
              return (
                <ToggleGroupItem
                  key={id}
                  value={id}
                  aria-label={`${label}, ${count} lines`}
                  className="service-filter-item metro-filter-item"
                >
                  <MetroLineSwatch renderStyle={renderStyle} width={18} />
                  <span>{label}</span>
                  <span className="service-count">{count}</span>
                </ToggleGroupItem>
              )
            })}
          </ToggleGroup>
        </div>
        <button
          type="button"
          className={`metro-legend-trigger${legendOpen ? ' is-active' : ''}`}
          onClick={() => setLegendOpen((open) => !open)}
          aria-expanded={legendOpen}
          aria-label="Toggle network status legend"
          title="Network status legend"
        >
          <Info size={14} />
          <span>Legend</span>
        </button>
      </div>
    </div>
  )
}
