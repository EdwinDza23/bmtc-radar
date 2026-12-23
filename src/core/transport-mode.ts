import type { RideCamera } from './tracking.ts'

export type TransportMode = 'bmtc' | 'metro'

export type SharedLocation = { lat: number; lon: number }

export type ModeResetPolicy = {
  clearSearch: true
  clearSelection: true
  clearPlanner: true
  clearTracking: true
  clearPlayback: true
}

export const MODE_RESET_POLICY: ModeResetPolicy = {
  clearSearch: true,
  clearSelection: true,
  clearPlanner: true,
  clearTracking: true,
  clearPlayback: true,
}

export const DEFAULT_TRANSPORT_MODE: TransportMode = 'bmtc'

export function isTransportMode(value: unknown): value is TransportMode {
  return value === 'bmtc' || value === 'metro'
}

export type ModeTransientState = {
  bmtc: {
    query: string
    showResults: boolean
    selectedRouteId: string
    selectedPatternId: string
    selectedStopId: string
    selectedVehicleId: string
    followVehicleId: string
    rideVehicleId: string
    originQuery: string
    destinationQuery: string
    originStopId: string
    destinationStopId: string
    activeJourneyField: 'origin' | 'destination' | ''
    journeyError: string
    journeyLoading: boolean
    mapTime: number | null
    playbackRate: number
    timeDialogOpen: boolean
  }
  metro: {
    query: string
    showResults: boolean
    selectedLineId: string
    selectedDirection: string
    selectedStationId: string
    originStationId: string
    destinationStationId: string
    selectedJourneyId: string
    departureTimeSec: number | null
    fareCategory: string
    passengerCount: number
    followActive: boolean
    rideActive: boolean
    rideCamera: RideCamera
    playbackPaused: boolean
    playbackSpeed: 1 | 2 | 4
  }
}

export type ModeSwitchSessionState<TPreferences = Record<string, unknown>> = {
  mode: TransportMode
  epoch: number
  preferences: TPreferences
  transient: ModeTransientState
}

export function createEmptyTransientState(): ModeTransientState {
  return {
    bmtc: {
      query: '',
      showResults: false,
      selectedRouteId: '',
      selectedPatternId: '',
      selectedStopId: '',
      selectedVehicleId: '',
      followVehicleId: '',
      rideVehicleId: '',
      originQuery: '',
      destinationQuery: '',
      originStopId: '',
      destinationStopId: '',
      activeJourneyField: '',
      journeyError: '',
      journeyLoading: false,
      mapTime: null,
      playbackRate: 0,
      timeDialogOpen: false,
    },
    metro: {
      query: '',
      showResults: false,
      selectedLineId: '',
      selectedDirection: '',
      selectedStationId: '',
      originStationId: '',
      destinationStationId: '',
      selectedJourneyId: '',
      departureTimeSec: null,
      fareCategory: 'SMART_CARD',
      passengerCount: 25,
      followActive: false,
      rideActive: false,
      rideCamera: 'chase',
      playbackPaused: false,
      playbackSpeed: 1,
    },
  }
}

export function switchTransportModeState<TPreferences>(
  current: ModeSwitchSessionState<TPreferences>,
  nextMode: TransportMode,
): ModeSwitchSessionState<TPreferences> {
  if (current.mode === nextMode) return current
  return {
    mode: nextMode,
    epoch: current.epoch + 1,
    preferences: current.preferences,
    transient: createEmptyTransientState(),
  }
}

export function isModeResponseCurrent(
  expectedMode: TransportMode,
  expectedEpoch: number,
  activeMode: TransportMode,
  activeEpoch: number,
): boolean {
  return expectedMode === activeMode && expectedEpoch === activeEpoch
}
