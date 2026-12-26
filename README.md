# Namma Radar

> **Your City. Your Movement.** — Bengaluru's Connected Mobility Platform.

An interactive map for exploring BMTC bus routes, Namma Metro lines, fares, stops, and live reported vehicles across Bengaluru. Search by bus number or station, plan a trip, filter buses by service type, and zoom in for route and stop detail. The app does not sell tickets or present schedule predictions as live arrivals.

## Run locally

Use Node.js 24, npm, and Python 3.12 or newer. The browser app uses the bundled network snapshot, so it starts without an API key.

```sh
npm ci
npm run dev
```

If the network snapshot needs a refresh, download the Bengaluru BMTC GTFS archive from the [India GTFS project](https://github.com/reclaimchennai/India_GTFS/tree/main/karnataka/bengaluru), save it as `public/data/bmtc-source.zip`, then run:

```sh
npm run data:import
```

The importer writes `public/data/network.json`, a compact route-shape file at `public/data/shapes.json`, and small lazy-loaded pattern shards under `public/data/patterns/`. The source archive is ignored by Git; the derived snapshot is kept with the app so route search works offline.

The app itself loads two smaller files that `npm run data:pack` makes from `network.json`: `public/data/bus/routes.json` for the first screen and `public/data/bus/stops.json` after it. `data:import` runs this step for you.

### Metro GTFS and planned network data

Place the Bengaluru Metro GTFS archive at `public/data/metro-source.zip` (ignored by Git) and run:

```sh
npm run data:import:metro
```

The Metro importer (`scripts/import_metro_gtfs.py`) validates required and optional GTFS tables, consolidates interchange stations, verifies line operational status against `scripts/metro_status.json`, and atomically writes `network.json`, `shapes.json`, `schedules.json`, `fares-gtfs.json`, and `validation-report.json` under `public/data/metro/`.

Lines that are under construction, approved, planned or proposed are kept separately in `public/data/metro/planned-network.json` and are never used for journeys. Edit their facts in `scripts/planned_corridors.json`, then rebuild the file with routes and stations from OpenStreetMap:

```sh
npm run data:import:planned
```

The BMTC and the Metro ride run through the same 3D city. Its buildings, trees and streets are in `public/data/city/`. Rebuild them after a new line opens (it can take an hour), with [uv](https://docs.astral.sh/uv/) installed:

```sh
uv run scripts/build_city_tiles.py
```

The satellite photos under them need a licensed source in production. Set `VITE_SATELLITE_TILES` before building, as described in [DATA-SOURCES.md](DATA-SOURCES.md); without it the ride shows the same city over a plain street map.

Switching between **BMTC Bus** and **Namma Metro** clears incompatible mode state, cancels stale asynchronous requests, and removes Metro MapLibre sources and layers when returning to BMTC.

## Page speed

Measure with Lighthouse against a production build (`npm run build`, then `npm run preview`). `npm run dev` serves unbundled, unminified code and always scores far lower.

`src/map-shaders.json` lists the shaders the opening map needs, so they compile in a worker while the map downloads. After updating `maplibre-gl` or changing the map's style or layers, run `npm run build` and `npm run map:shaders`; a unit test fails if the file belongs to another MapLibre version.

## Live positions

The browser reads the community-hosted [BMTC GTFS-Realtime vehicle position feed](https://maps.reclaim.city/bengaluru/rt/vehicle_positions.pb). It checks on open and refreshes every 20 seconds while the tab is visible. The map moves markers between reports using reported speed or recent observed movement and shows feed age. It skips position reports older than four minutes. Feed coverage, route mapping, and reported coordinates can be incomplete; an empty result does not mean that no bus is running.

The map includes BMTC, Vajra, Vayu Vajra, Electric, and KSRTC service filters, accessible zoom controls, wheel and pinch zoom, light/dark/system appearance, and an IST map clock. Map time can replay positions observed in the current browser session for up to six hours. The public feed does not publish archived positions or trip schedules, so this is not a historical timetable playback feature.

Static routes, stops, and shapes come from [India GTFS](https://github.com/reclaimchennai/India_GTFS/tree/main/karnataka/bengaluru), which lists the Bengaluru feed under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/). The feed is assembled from community-maintained BMTC data and can contain missing or inaccurate service details. The live endpoint is also a third-party feed, not a BMTC guarantee.

The base map uses CARTO and OpenStreetMap data and includes their attribution control.

## Technology

- React and TypeScript, built with Vite
- MapLibre GL for the city map, stop clusters, route shapes, and live bus markers
- Prebuilt shadcn UI components (the same component source format used by 21st.dev) for map controls, filters, and the time dialog
- Static GTFS import for route and stop browsing
- A small browser-side GTFS-Realtime protobuf reader for vehicle positions
