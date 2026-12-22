import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_TRANSPORT_MODE,
  createEmptyTransientState,
  isModeResponseCurrent,
  isTransportMode,
  switchTransportModeState,
  type ModeSwitchSessionState,
} from '../../src/core/transport-mode.ts'

describe('Transport mode selection and state isolation', () => {
  it('defaults to BMTC and validates exclusive mode identifiers', () => {
    assert.equal(DEFAULT_TRANSPORT_MODE, 'bmtc')
    assert.equal(isTransportMode('bmtc'), true)
    assert.equal(isTransportMode('metro'), true)
    assert.equal(isTransportMode(''), false)
    assert.equal(isTransportMode('bus'), false)
  })

  it('clears incompatible BMTC and Metro state during mode switching while preserving preferences', () => {
    const initial: ModeSwitchSessionState<{
      themeMode: 'dark'
      sidebarCollapsed: boolean
      location: { lat: number; lon: number }
    }> = {
      mode: 'bmtc',
      epoch: 0,
      preferences: {
        themeMode: 'dark',
        sidebarCollapsed: true,
        location: { lat: 12.9716, lon: 77.5946 },
      },
      transient: {
        bmtc: {
          query: '335E',
          showResults: true,
          selectedRouteId: 'r-335e',
          selectedPatternId: 'p-1',
          selectedStopId: 's-1',
          selectedVehicleId: 'KA01-1234',
          followVehicleId: 'KA01-1234',
          rideVehicleId: 'KA01-1234',
          originQuery: 'Majestic',
          destinationQuery: 'Whitefield',
          originStopId: 's-1',
          destinationStopId: 's-2',
          activeJourneyField: 'origin',
          journeyError: 'Previous error',
          journeyLoading: true,
          mapTime: 1_766_400_000_000,
          playbackRate: 2,
          timeDialogOpen: true,
        },
        metro: {
          ...createEmptyTransientState().metro,
          query: 'Purple',
          showResults: true,
          selectedLineId: 'purple',
          selectedDirection: '0',
          selectedStationId: 'majestic',
        },
      },
    }

    const metroState = switchTransportModeState(initial, 'metro')
    assert.equal(metroState.mode, 'metro')
    assert.equal(metroState.epoch, 1)
    assert.deepEqual(metroState.preferences, initial.preferences)
    assert.deepEqual(metroState.transient, createEmptyTransientState())

    // Switching to the already active mode is a no-op.
    assert.equal(switchTransportModeState(metroState, 'metro'), metroState)

    // Populate Metro state, switch back to BMTC, and confirm clean reset + preserved preferences.
    const dirtyMetro: typeof metroState = {
      ...metroState,
      transient: {
        ...metroState.transient,
        metro: {
          ...createEmptyTransientState().metro,
          query: 'Indiranagar',
          showResults: true,
          selectedLineId: 'purple',
          selectedDirection: '1',
          selectedStationId: 'indiranagar',
        },
      },
    }

    const bmtcRestored = switchTransportModeState(dirtyMetro, 'bmtc')
    assert.equal(bmtcRestored.mode, 'bmtc')
    assert.equal(bmtcRestored.epoch, 2)
    assert.deepEqual(bmtcRestored.preferences, initial.preferences)
    assert.deepEqual(bmtcRestored.transient, createEmptyTransientState())
  })

  it('rejects stale asynchronous responses from previous modes or epochs', () => {
    assert.equal(isModeResponseCurrent('bmtc', 0, 'bmtc', 0), true)
    assert.equal(isModeResponseCurrent('bmtc', 0, 'metro', 1), false)
    assert.equal(isModeResponseCurrent('metro', 1, 'bmtc', 2), false)
    assert.equal(isModeResponseCurrent('metro', 1, 'metro', 3), false)
  })
})
