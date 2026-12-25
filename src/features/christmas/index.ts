export {
  CHRISTMAS_GREETING_STORAGE_KEY,
  CHRISTMAS_MODE_DEFAULT,
  CHRISTMAS_SNOW_2D_MAX_PARTICLES,
  CHRISTMAS_SNOW_2D_REDUCED_PARTICLES,
  CHRISTMAS_SNOW_3D_MAX_PARTICLES,
  CHRISTMAS_SNOW_3D_REDUCED_PARTICLES,
  CHRISTMAS_SNOW_3D_VOLUME,
  CHRISTMAS_SNOW_LIGHTING,
  CHRISTMAS_STORAGE_KEY,
  CHRISTMAS_TRACK_SNOW_ACCUMULATE_SEC,
  CHRISTMAS_TRACK_SNOW_BERM_RECOVERY_SEC,
  CHRISTMAS_TRACK_SNOW_FIELD_SIZE,
  CHRISTMAS_TRACK_SNOW_FIELD_SIZE_COMPACT,
  CHRISTMAS_TRACK_SNOW_LIGHTING,
  CHRISTMAS_TRACK_SNOW_RECOVERY_SEC,
  CHRISTMAS_TRACK_SNOW_SCATTER_COMPACT_PARTICLES,
  CHRISTMAS_TRACK_SNOW_SCATTER_MAX_PARTICLES,
  CHRISTMAS_TRACK_SNOW_SCATTER_REDUCED_PARTICLES,
  CHRISTMAS_TRACK_SNOW_WAKE_DECAY_SEC,
  CHRISTMAS_TRACK_SNOW_WINDOW_METERS,
  CHRISTMAS_TRAIN_BERM_OUTER_RADIUS_METERS,
  CHRISTMAS_TRAIN_CAR_HALF_LENGTH_METERS,
  CHRISTMAS_TRAIN_CAR_HALF_WIDTH_METERS,
  CHRISTMAS_TRAIN_PLOW_LEAD_METERS,
  isChristmasModeEnvEnabled,
  prefersReducedMotion,
  resolveInitialChristmasMode,
  resolveSnowParticleBudget,
  saveChristmasMode,
  type ChristmasSnowLightingPreset,
  type ChristmasTrackSnowLightingPreset,
  type SnowParticleBudget,
} from './christmas-config.ts'
export {
  createChristmasRideScene,
  type ChristmasRideFrame,
  type ChristmasRideLeg,
  type ChristmasRideScene,
  type ChristmasRideSceneOptions,
} from './christmas-ride-scene.ts'
export {
  createChristmasSnowSystem,
  type ChristmasSnow3DOptions,
  type ChristmasSnow3DSystem,
  type ChristmasSnow3DUpdateParams,
} from './christmas-snow3d.ts'
export {
  buildTrackSnowRibbonGeometry,
  createChristmasTrackSnowSystem,
  type ChristmasTrackSnowOptions,
  type ChristmasTrackSnowSystem,
  type ChristmasTrackSnowUpdateParams,
  type TrackSnowFieldSample,
  type TrackSnowLegRegistration,
  type TrackSnowMeshEntry,
  type TrackSnowTrainCarInput,
} from './christmas-track-snow.ts'
export {
  createChristmasFestiveSystem,
  type ChristmasFestiveOptions,
  type ChristmasFestiveSystem,
  type ChristmasFestiveUpdateParams,
} from './christmas-festive.ts'
export {
  buildSleighFlightPath,
  createChristmasSleigh,
  sampleSleighPass,
  type FestiveLeg,
  type SleighFlightPath,
} from './christmas-sleigh3d.ts'
export { createChristmasTrainDecor, type FestiveConsist } from './christmas-train-decor.ts'
export {
  createChristmasCityDecor,
  extractFestiveBuildings,
  footprintClearance,
} from './christmas-city-decor.ts'
export { createFestiveFrameUniforms, resolveProjectionEye } from './christmas-festive-materials.ts'
