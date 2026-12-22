import type { TransportMode } from './transport-mode.ts'

export type RideCamera = 'chase' | 'front' | 'orbit'

export type JourneyViewMode = 'FOLLOW' | 'RIDE_3D'

export type TrackingSource = 'LIVE' | 'SCHEDULED' | 'ESTIMATED' | 'UNAVAILABLE'

export type TrackingStatus = 'UPCOMING' | 'IN_PROGRESS' | 'AT_STATION' | 'COMPLETED'

export type TrackingPoint = {
  lat: number
  lon: number
  bearing?: number
  speedKmh?: number
}

export type JourneyTrackingState = {
  mode: TransportMode
  journeyId: string
  tripId?: string
  position?: TrackingPoint
  currentStopId?: string
  nextStopId?: string
  nextStopDistanceMeters?: number
  progressPercentage?: number
  trackingSource: TrackingSource
  status: TrackingStatus
  updatedAtMs: number
}
