# Phase 4 — Metro 3D Optimization & Final Verification Report

**Project:** BmtcRadar / TrainRadar (`bmtcradar`)  
**Phase:** Phase 4 — Metro 3D Optimization & Final Verification  
**Date:** 2026-12-24  

---

## 1. Executive Summary

Phase 4 optimizes the completed Bengaluru multi-level Metro 3D experience for geometry/memory efficiency, distance-based culling, multi-tier Level of Detail (LOD), and complete WebGL resource disposal, while verifying all four metro lines, all five infrastructure types, all three camera modes (`Front`, `Chase`, `Orbit`), desktop/mobile/low-end responsiveness, and BMTC/Metro regressions.

Deterministic full-network scene profiling (`Ragigudda → Central Silk Board` with full Bengaluru context network) confirms:
- **Geometry buffer memory reduced by 54.0%** (`46,088.2 KB → 21,206.6 KB`, saving `~24.3 MB`)
- **Total scene triangles reduced by 30.8%** (`2,703,196 → 1,869,632`)
- **Unique materials reduced by 39.3%** (`244 → 148`)
- **Unique textures reduced by 3.0%** (`100 → 97`)
- **`InstancedMesh` GPU buffer disposal improved from 0% to 100%** (`0/153 → 151/151` disposed)
- **Visual defect resolved:** Eliminated duplicate opposite-side station canopies/nameboards at sub-leg boundaries (`Ragigudda`, `Indiranagar`, `Cubbon Park`) in `sliceContextTrackOutsideActive()`.

---

## 2. Rendering Optimizations Implemented

### 2.1 Geometry, Texture & Material Optimization
- **Adaptive Infrastructure Sampling (`src/features/metro/metro-infrastructure3d.ts`):** Updated `sampleInfrastructureFrames()` to retain full `stepMeters` resolution on curves (`|Δangle| ≥ 0.025 rad`), elevation ramps (`Δz ≥ 0.06 m`), structural transitions, and knots while coalescing collinear constant-grade points up to `4× stepMeters`.
- **Lean Avenue Tree Canopy (`src/features/metro/metro-environment3d.ts`, `src/features/metro/metro-infrastructure3d.ts`):** Added `createAvenueTreeCanopyGeometry()` (single dodecahedron crown vs 3-tier merged park canopy) for boulevard avenue trees and widened `treeStep` (`34 m / 52 m → 44 m / 64 m` desktop/compact). Park trees retain the full multi-tier canopy.
- **Shared Road Surface Texture (`src/features/metro/metro-infrastructure3d.ts`):** Reused one 256×256 procedural asphalt/lane-marking `CanvasTexture` across both `roadGround` and `roadFlyover` instead of generating two identical textures.
- **Shared Station & Line Materials (`src/features/metro/metro-ride3d.ts`):** Added `sharedSignBackMat` (1 shared material instead of 1 per station) and `lineEdgeMaterialsByLine` (1 per line instead of 1 per corridor leg).
- **Lean Sleeper Spacing on Compact Devices (`src/features/metro/metro-ride3d.ts`):** Scaled track sleeper spacing to `2.4 m` on `compact` mobile/low-end tiers while keeping `1.9 m` on desktop.

### 2.2 Level of Detail (LOD) & Distance Culling
- **Two-Tier Train Consist LOD (`src/features/metro/metro-train-model.ts`, `src/features/metro/metro-ride3d.ts`):**
  - **LOD 0** (selected train or distance `≤ 280 m` desktop / `210 m` compact): Full high-detail `MetroSolid` consist (bogies, steel wheels, third-rail collector shoes, HVAC units, wipers, sliding doors, contact shadow, LED brow display, beams/halos).
  - **LOD 1** (`280–1300 m` desktop / `210–950 m` compact): Shared 2-mesh low-poly body + line-colored stripe shell (2 draw calls / 24 tris per car instead of 10 material groups / ~3,200 tris), keeping line stripe color synchronized via `setStripeMaterial()`.
  - **Train Culling:** Non-selected trains beyond `1300 m` (desktop) / `950 m` (compact) are hidden before running `resolveCarElevation()`.
- **Corridor Leg & Station Distance Culling (`src/features/metro/metro-ride3d.ts`):**
  - Added leg-local bounding boxes (`minX, maxX, minY, maxY`, including standalone road decks) to cull entire distant corridors beyond `1500 m` (desktop) / `1100 m` (compact) and short-circuit `resolveCarElevation()` segment projections when bbox distance exceeds `180 m`.
  - Wrapped each station in `stationGroup` (culled beyond `1250 m` desktop / `900 m` compact) and small trackside platform nameboards in `detailGroup` (culled beyond `380 m` desktop / `260 m` compact).
- **Traffic Lane Bounding-Box Culling (`src/features/metro/metro-traffic3d.ts`):** Added O(1) per-lane bounding-box checks before per-vehicle sampling and tightened mobile/compact traffic radius (`680 m → 480 m`).
- **Urban Environment Device Tiers (`src/features/metro/metro-environment3d.ts`):** Scaled visible/eviction radii for compact devices (`740 m / 1180 m → 520 m / 860 m`) and reduced per-frame cell build budget (`10 → 6` desktop / `3` compact) to smooth frame pacing. Expanded `compact` detection in `metro-ride3d.ts` to check `navigator.deviceMemory ≤ 4`.
- **Zero-Allocation Frame Loop (`src/features/metro/metro-ride3d.ts`):** Reused a preallocated `orderedTrainsBuf` array and reused each lead car's `MercatorCoordinate` instead of allocating arrays and projecting twice per frame.

### 2.3 Memory Usage & Resource Disposal
- Added `trafficSystem.dispose()` (`src/features/metro/metro-traffic3d.ts`) to free all 4 traffic `InstancedMesh` GPU buffers.
- Updated `metro-environment3d.ts` cell eviction and `dispose()` to dispose `InstancedMesh` buffers alongside cell geometries.
- Updated `metro-ride3d.ts` `onRemove()` to clear `lineEdgeMaterialsByLine`, call `trafficSystem.dispose()`, and traverse `scene` to call `.dispose()` on every `InstancedMesh`.

### 2.4 Visual Defect Fix
- **Duplicate Boundary Station Canopies (`src/features/metro/metro-ride3d.ts`):** Visual inspection of `p4-dd-chase-day.png`, `p4-purple-atgrade-chase.png`, and `p4-purple-underground-chase.png` revealed that `sliceContextTrackOutsideActive()` kept stations belonging to active legs within `±10 m` of slice endpoints, rendering a second canopy/signboard on the opposite side of boundary stations (`Ragigudda`, `Indiranagar`, `Cubbon Park`). Filtering out `activeStationIds` resolved this cleanly across all sub-leg journeys.

---

## 3. Measured Performance & Resource Comparison

### 3.1 Full-Network Scene Metrics (Baseline vs Phase 4)
Measured via headless Node probe on real `public/data/metro/*` data (`Ragigudda → Central Silk Board` + full network `contextTracks`, pre-cull scene graph):

| Metric | Baseline (Pre-Phase 4) | Phase 4 Final | Change |
|---|---:|---:|---:|
| Geometry Buffer Memory | `46,088.2 KB` (45.0 MB) | `21,206.6 KB` (20.7 MB) | **-54.0%** |
| Total Triangles (Full Network) | `2,703,196` | `1,869,632` | **-30.8%** |
| Visible Triangles (Pre-Cull) | `2,693,504` | `1,859,868` | **-31.0%** |
| Total Instances | `101,582` | `99,355` | **-2.2%** |
| Unique Geometries | `859` | `847` | **-1.4%** |
| Unique Materials | `244` | `148` | **-39.3%** |
| Unique Textures | `100` | `97` | **-3.0%** |
| `InstancedMesh` Buffers Disposed | `0 / 153` (0%) | `151 / 151` (100%) | **+100% freed** |
| Node Heap Snapshot (Post-Build) | `86.4 MB` | `66.0 MB` | **-23.6%** |

*Note:* Per-frame runtime culling further hides distant legs, stations, trackside nameboards, trains, and traffic lanes beyond the configured radii. Also, SwiftShader FPS numbers reflect software WebGL rather than physical GPU hardware; see §3.2 for exact measured figures without extrapolated claims.

### 3.2 Browser Performance & Compatibility Matrix (Playwright Chromium + SwiftShader WebGL)
Source: `tests/e2e/metro-phase4-final.mjs` (final post-fix run; desktop `1280×800`, mobile `390×844` touch, low-end `640×480` with `4×` CDP CPU throttling):

| Scenario | FPS | Avg Frame (ms) | p95 Frame (ms) | Max Frame (ms) | JS Heap Used |
|---|---:|---:|---:|---:|---:|
| Desktop — Double-Decker (`Chase`) | `59.6` | `17.1` | `17.4` | `33.4` | `117.6 MB` |
| Desktop — Double-Decker (`Orbit` + drag + wheel) | `60.6` | `16.7` | `17.0` | `17.9` | `115.6 MB` |
| Desktop — Double-Decker (`Front`) | `60.4` | `16.9` | `16.9` | `33.6` | `127.2 MB` |
| Desktop — Purple Elevated/At-Grade | `60.7` | `16.7` | `16.8` | `17.0` | `203.2 MB` |
| Desktop — Purple Underground | `60.4` | `16.7` | `16.8` | `16.9` | `94.9 MB` (post-GC) |
| Desktop — Multi-Train Fleet 3D Ride | `60.4` | `16.7` | `16.9` | `17.1` | `99.5 MB` |
| Desktop — Post-BMTC Switch & Re-Init | — | — | — | — | `115.5 MB` |
| Mobile (`390×844` touch) — Double-Decker | `60.5` | `16.7` | `16.8` | `17.7` | `96.2 MB` |
| Low-End (`640×480`, `4×` CPU throttle) | `19.8` | `52.9` | `100.0` | `100.0` | `103.3 MB` |

**Loading Metrics (Desktop):**
- `domContentLoaded`: `637 ms` (earlier run: `422 ms`)
- `metroReady`: `3,337 ms` (earlier run: `2,927 ms`)
- `infrastructure.json`: HTTP `200`
- First 3D Ride open latency: `506 ms` desktop / `350 ms` mobile

**Stability:**
- `0` page errors, `0` console errors, `0` failed local HTTP requests across desktop, mobile, and low-end runs.
- `0` mobile horizontal overflow (`scrollWidth <= innerWidth`).
- Heap returned from `203.2 MB` peak down to `94.9–115.5 MB` across 6 sequential 3D Ride sessions and BMTC/Metro mode switches, confirming V8 garbage collection reclaims released 3D scenes with no retained leak.

**Additional Regression E2E FPS Readings (SwiftShader):**
- `tests/e2e/metro-immersive-phase3.mjs`: `49.1 FPS` (Desktop & Mobile passed)
- `tests/e2e/metro-infrastructure-phase2.mjs`: `36.6 FPS` (Desktop & Mobile passed)

*Production Build Bundle Sizes (`vite build`):*
- `dist/assets/metro-ride3d-OKhlQhsy.js`: `62.10 kB` (`gzip: 20.60 kB`, lazily code-split)
- `dist/assets/index-B5sBJUgm.js`: `406.71 kB` (`gzip: 123.35 kB`)
- `dist/assets/three.core-CqZTym4r.js`: `217.22 kB` (`gzip: 59.44 kB`)

---

## 4. Visual, Infrastructure & Alignment Verification

Inspected rendered screenshots in `C:/Users/Edwin/.gemini/antigravity/brain/eb1ad102-7516-4ac8-94ee-1781a03196f2/scratch/phase4-screenshots/`:
- **Double-Decker (`Ragigudda → Central Silk Board`):** Verified `Chase` (Day, Sunset, Night), `Orbit` (with pointer drag + wheel zoom out), `Front`, and Mobile `390×844`. All three vertical tiers (ground arterial, 8 m flyover, 16 m metro viaduct), clear-span straddle portal bents, precast concrete textures, road markings, lane traffic, headlights/taillights, and English/Kannada signage align cleanly. Confirmed duplicate canopy fix on `p4-dd-chase-day.png`.
- **Normal Elevated & At-Grade (`Indiranagar → Baiyappanahalli`):** Verified curved viaduct continuity, chamfered piers with orange collars, smooth Purple-livery 3-car consist tracking, and road traffic alignment (`p4-purple-atgrade-chase.png`, `p4-purple-atgrade-orbit.png`).
- **Interchange Corridor (`RV Road → Bommanahalli`):** Verified parallel Green Line and Yellow Line tracks/stations sit cleanly beside one another with no clipping (`p4-jayadeva-interchange-orbit.png`).
- **Underground (`Cubbon Park → KSR Railway Station`, `Mantri Square → Chickpete`):** Verified tracks, sleepers, third rail, orange brackets, and underground station platform render without Z-fighting against the MapLibre background (`p4-purple-underground-chase.png`, `p4-purple-underground-front.png`, `p4-green-underground-chase.png`). Confirmed single clean canopy at `Cubbon Park`.
- **Multi-Train Fleet 3D Ride:** Verified Green Line active trains (`1/46`, `2/46`) with selection ring, line livery switching, and smooth camera follow (`p4-fleet-multitrain-chase.png`, `p4-fleet-switched-train.png`).

---

## 5. Automated Test & Build Verification

- `npm run build` (`tsc --noEmit && vite build`): **Passed** (0 TypeScript errors; built in `3.13 s`).
- `npm test` (`node --test tests/unit/*.test.ts`): **81/81 passed** across 28 suites (including 4 new Phase 4 tests in `tests/unit/metro-phase4-optimization.test.ts` covering LOD switching & stripe sync, adaptive sampling & shared road texture, traffic lane culling & disposal, and `InstancedMesh` disposal on `createRideMetroLayer()`).
- `node tests/e2e/metro-phase4-final.mjs`: **Passed** (Desktop, Mobile, `4×` CPU-throttled Low-End).
- `node tests/e2e/bmtc-baseline.mjs`: **Passed** (Desktop & Mobile).
- `node tests/e2e/metro-immersive-phase3.mjs`: **Passed** (Desktop & Mobile).
- `node tests/e2e/metro-infrastructure-phase2.mjs`: **Passed** (Desktop & Mobile).

---

## 6. Files Created & Modified

### Created
- `tests/unit/metro-phase4-optimization.test.ts`
- `tests/e2e/metro-phase4-final.mjs`
- `METRO_INFRASTRUCTURE_PHASE4_REPORT.md`

### Modified
- `src/features/metro/metro-environment3d.ts`
- `src/features/metro/metro-infrastructure3d.ts`
- `src/features/metro/metro-traffic3d.ts`
- `src/features/metro/metro-train-model.ts`
- `src/features/metro/metro-ride3d.ts`
