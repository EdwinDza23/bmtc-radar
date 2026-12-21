import { setWorkerUrl } from 'maplibre-gl'
import worker from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'

setWorkerUrl(worker)

export * from 'maplibre-gl'
