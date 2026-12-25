/**
 * Satellite photo shown on the ground and on roofs during the 3D rides. Esri's open endpoint
 * serves development only: a deployment needs its own licensed source (see DATA-SOURCES.md), and
 * without one the ride falls back to the street map and plain roofs.
 */
export const SATELLITE_TILES: string | undefined =
  import.meta.env.VITE_SATELLITE_TILES ||
  (import.meta.env.DEV
    ? 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
    : undefined)

export const SATELLITE_ATTRIBUTION: string =
  import.meta.env.VITE_SATELLITE_ATTRIBUTION ||
  'Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community'

/** Zoom of the sharpest tiles the source has across Bengaluru. */
export const SATELLITE_MAX_ZOOM = 19

/** Footprints, heights, streets and trees of the 3D city (public/data/city). */
export const CITY_ATTRIBUTION =
  'Buildings and streets © OpenStreetMap contributors, Overture Maps, Microsoft, Google; trees: Meta, WRI'
