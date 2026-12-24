# Phase 3 — Metro Integration & Immersive 3D Experience Report

**Project:** BmtcRadar / TrainRadar (`bmtcradar`)  
**Phase:** Phase 3 — Metro Integration & Immersive 3D Experience  
**Date:** 2026-12-24  

---

## 1. Executive Summary

Phase 3 integrates the Namma Metro schedule simulation, multi-train fleet motion, and Phase 2 multi-level Bengaluru corridor infrastructure into a cohesive 3D journey experience. Trains track smoothed elevated/at-grade/underground rail splines with wheelsets aligned to standard-gauge rails, animated road traffic populates both ground arterials and elevated ~8 m flyovers, concrete/road materials and under-deck shading add multi-level depth across Day/Sunset/Night lighting, and all three camera modes (`Front`, `Chase`, `Orbit`) transition smoothly across elevation changes without jumps or clipping.

---

## 2. Implemented Changes

### 2.1 Metro Train Integration & Track Alignment
- **Wheel-to-Rail Standard-Gauge Alignment (`src/features/metro/metro-train-model.ts`):** Adjusted `addBogiesAndUnderframe()` wheelset lateral spacing from `±0.88 m` to `±0.72 m` so steel wheel treads sit centered on the `±0.635..0.805 m` running rails (`1.435 m` gauge), and aligned bogie sideframes (`±0.98 m`), axleboxes (`±1.0 m`), and 750 V DC third-rail collector shoes (`±1.15 m`) with the third rail (`-1.16 m`).
- **Smoothed Track Synchronization (`src/features/metro/metro-tracking.ts`, `src/features/metro/metro-fleet-motion.ts`):** Applied `smoothMetroTrackPoints()` when decoding GTFS shape polylines in `buildLegTrackGeometry()` and `buildMetroNetworkTrackGeometries()` so journey trains and fleet trains follow the exact same spur-collapsed, corner-filleted track geometry rendered in 3D while preserving GTFS timetable calculations and station positions.
- **Elevation Sync & Sub-Leg Viaduct Continuity (`src/features/metro/metro-ride3d.ts`):**
  - Mapped `legElevSampler` proportionally from smoothed track distance onto `rawElevSampler` so rails, sleepers, platforms, and car heights stay aligned across curves and ramps.
  - Updated `resolveCarElevation()` to resolve rendered track `metroZ + 0.18` and signed `pitchRad` directly against `legEntries` (with per-car `zMeters`/`pitchRad` fallback).
  - Replaced full-line `contextTracks` filtering with `sliceContextTrackOutsideActive()` so sub-leg journeys (such as `Ragigudda → Central Silk Board`) render continuous viaducts beyond journey endpoints without Z-fighting or floating fleet trains.

### 2.2 Realistic Urban Environment & Road Traffic
- **Ground & Flyover Road Traffic (`src/features/metro/metro-traffic3d.ts`):**
  - Implemented `createMetroTrafficSystem()` using 4 shared `InstancedMesh` batches (body hull with per-instance color, dark glass cabin strip, headlights, taillights) for sedans, hatchbacks/autos, SUVs, and BMTC-style buses.
  - Populated left-hand Indian traffic lanes along ground arterials (`z = 0.04 m`), ~8 m elevated double-decker flyovers (`roadFlyoverZ`), and standalone `roadDecks` (Silk Board ramps and cross-arterials), with pitch alignment on ramps, distance culling (`680 m`), `compact` capacity scaling, and Day/Sunset/Night headlight/taillight synchronization.
- **Concrete Materials, Shadows & Environmental Details (`src/features/metro/metro-infrastructure3d.ts`, `src/features/metro/metro-environment3d.ts`, `src/features/metro/metro-ride3d.ts`):**
  - Added procedural `createConcreteSurfaceTexture()` (aggregate grain and precast segmental seams) and UVs on `buildVariableZBoxGirder()` and `buildVariableZWall()`, applied across `concreteDeck`, `concreteGirder`, `concretePier`, `parapet`, `roadMedianCurb`, and `barrier`.
  - Added soft under-deck shadow ribbons (`underShadow`) beneath elevated metro viaducts (on ground and on the 8 m flyover deck) and beneath elevated flyovers, plus a cool sky fill directional light (`fillLight`) in `metro-ride3d.ts`.
  - Added instanced boulevard avenue trees (`avenueTrunk`, `avenueCanopy`) flanking elevated arterial curbs, overhead directional flyover sign gantries (`gantryPost`, `gantryBeam`, `gantrySign`) on double-decker corridors, and center lane markings (`envRoadMarkMat`) on major CARTO-harvested ground roads.

### 2.3 Camera Experience (`Front`, `Chase`, `Orbit`)
- **Grade-Aware Camera Pitch (`src/core/tracking.ts`):** Added optional `pitchRad` input to `computeRideCameraTarget()` so `Front` aims up/down along climbing/descending ramps (`Math.sin(pitchRad) * 76`), `Chase` applies subtle grade pitch compensation, and `Orbit` clamps pitch to `[22, 74]` in Metro mode to prevent deck clipping.
- **Smooth Pointer Interaction (`src/MapCanvas.tsx`):**
  - Disabled MapLibre `dragPan` and `dragRotate` during `Front` and `Chase` cameras so pointer look controls do not conflict with map panning/rotation.
  - Enabled `dragRotate` with `dragPan` disabled in `Orbit`, and kept `Orbit` position/elevation tracking active while dragging (`isOrbitDragging`) so releasing the pointer after rotating around a moving train produces no camera jump.

---

## 3. Verification & Test Results

### 3.1 Build & Unit Tests
- `npm run build` (`tsc --noEmit && vite build`): **Passed** (0 TypeScript errors; production bundle built cleanly).
- `npm test` (`node --test tests/unit/*.test.ts`): **77/77 passed** across 27 suites, including `tests/unit/metro-immersive-phase3.test.ts` covering:
  - Wheel-to-rail gauge alignment (`±0.72 m` on `±0.635..0.805 m` rails) and curved Green Line (`goraguntepalya → sandal_soap_factory`) geometry smoothing.
  - Ground and flyover traffic lane generation, `680 m` culling, lighting updates, and disposal.
  - `Front` / `Chase` / `Orbit` camera pitch behavior across climbing/descending ramps and pitch clamping.
  - Sub-leg `createRideMetroLayer()` (`ragigudda → central_silk_board`) with clipped `contextTracks` and deterministic disposal (`>= 45` geometries).

### 3.2 Browser E2E & Visual Verification (Playwright Chromium + SwiftShader WebGL)
- `node tests/e2e/metro-immersive-phase3.mjs`: **Passed** on desktop (`1280×800`) and mobile (`390×844`) — **57.9 FPS** in SwiftShader WebGL, zero page/console/local HTTP errors, zero mobile horizontal overflow. Covers `Ragigudda → Central Silk Board` (`Chase`, `Orbit` with drag, `Front`, `Day`/`Sunset`/`Night`), multi-train Fleet 3D Ride switching, and BMTC mode switching.
- `node tests/e2e/metro-infrastructure-phase2.mjs`: **Passed** on desktop (`1280×800`) and mobile (`390×844`) — **59.7 FPS** in SwiftShader WebGL, verifying double-decker corridor, `RV Road → Bommanahalli` transitions, and BMTC mode switch.
- `node tests/e2e/metro-3d-phase4.mjs`: **Passed** across desktop (`1280×800`), mobile (`390×844`), and WebGL-unavailable fallback.
- `node tests/e2e/bmtc-baseline.mjs`: **Passed** across desktop and mobile viewports.

### 3.3 Visual Inspection Summary
Inspected rendered desktop and mobile screenshots across `Day`, `Sunset`, and `Night` presets:
- Verified ground arterial traffic and elevated ~8 m flyover traffic move along left-hand lanes with glowing headlights/taillights at Sunset and Night.
- Verified precast concrete textures, under-viaduct/under-flyover shadow bands, boulevard avenue trees, and highway gantry signs read clearly across all three vertical levels.
- Caught and resolved a viaduct context slice gap behind `Ragigudda` on mobile (`sliceContextTrackOutsideActive()` index bounds), re-ran builds, unit tests, and E2E suites, and confirmed continuous viaduct rendering in updated screenshots.

---

## 4. Files Created & Modified

### Created
- `src/features/metro/metro-traffic3d.ts`
- `tests/unit/metro-immersive-phase3.test.ts`
- `tests/e2e/metro-immersive-phase3.mjs`
- `METRO_IMMERSIVE_PHASE3_REPORT.md`

### Modified
- `src/core/tracking.ts`
- `src/MapCanvas.tsx`
- `src/features/metro/metro-train-model.ts`
- `src/features/metro/metro-tracking.ts`
- `src/features/metro/metro-fleet-motion.ts`
- `src/features/metro/metro-infrastructure3d.ts`
- `src/features/metro/metro-environment3d.ts`
- `src/features/metro/metro-ride3d.ts`
