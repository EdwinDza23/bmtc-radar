# UX Implementation Report — BmtcRadar

**Date:** 24 December 2026  
**Companion Audit:** [FULL_APPLICATION_UX_AUDIT.md](file:///d:/Learning%20-%20Dev/train_radar/bmtcradar/FULL_APPLICATION_UX_AUDIT.md)  
**Companion Roadmap:** [UX_IMPROVEMENT_ROADMAP.md](file:///d:/Learning%20-%20Dev/train_radar/bmtcradar/UX_IMPROVEMENT_ROADMAP.md)  
**Testing Report:** [UX_TESTING_REPORT.md](file:///d:/Learning%20-%20Dev/train_radar/bmtcradar/UX_TESTING_REPORT.md)

---

## 1. Summary

- **Total issues identified:** 24 (`P0`: 3, `P1`: 9, `P2`: 8, `P3`: 4)
- **Issues resolved in this cycle:** **20** (all **3 P0**, all **9 P1**, and all **8 P2** findings)
- **Issues remaining on roadmap:** **4** (`P3` #19, #20, #21, #23 — see [UX_IMPROVEMENT_ROADMAP.md](file:///d:/Learning%20-%20Dev/train_radar/bmtcradar/UX_IMPROVEMENT_ROADMAP.md))
- **Business logic / API / data-contract breaks:** **0** (all GTFS, GTFS-RT, fare engine, routing, tracking, and 3D Ride contracts preserved)

---

## 2. Changes Implemented & Files Affected

### 2.1 [index.html](file:///d:/Learning%20-%20Dev/train_radar/bmtcradar/index.html)
- **Issue #16 (P2):** Updated `<title>` to `BmtcRadar — Bengaluru bus & Metro map` and `<meta name="description">` to cover both BMTC buses and Namma Metro lines, fares, routes, and stops.

### 2.2 [src/components/ui/dialog.tsx](file:///d:/Learning%20-%20Dev/train_radar/bmtcradar/src/components/ui/dialog.tsx)
- **Issue #9 (P1):** Enlarged dialog close button hit target from `16×16px` to `32×32px` (`size-8 flex items-center justify-center rounded-md hover:bg-accent`) to exceed WCAG 2.2 AA 2.5.8 (`24×24px` minimum).

### 2.3 [src/MapCanvas.tsx](file:///d:/Learning%20-%20Dev/train_radar/bmtcradar/src/MapCanvas.tsx)
- **Issue #8 (P1):** Adjusted desktop `mapPadding()` from `left: 420, right: 70` to `left: 456, right: 108` so fitted route endpoints clear both the left explorer panel and the right floating map control rail (verified on `Majestic → Indiranagar`).
- **Issue #15 (P2):** Updated geolocation callback signature (`onLocate(position, errorMessage?)`) to pass clear, actionable failure messages for `PERMISSION_DENIED`, `TIMEOUT`, unsupported browsers, and generic errors instead of failing silently.

### 2.4 [src/features/metro/components/metro-network-filters.tsx](file:///d:/Learning%20-%20Dev/train_radar/bmtcradar/src/features/metro/components/metro-network-filters.tsx)
- **Issue #11 (P1):** Wrapped the status filter `ToggleGroup` inside a dedicated `.metro-filter-scroll` container and pinned the `Legend` trigger outside the horizontal scroll track so users can always see and open the network status legend on mobile and tablet viewports.

### 2.5 [src/features/metro/components/metro-sidebar.tsx](file:///d:/Learning%20-%20Dev/train_radar/bmtcradar/src/features/metro/components/metro-sidebar.tsx)
- **Issue #15 / #24 (P2):** Added optional `locationError` and `onDismissLocationError` props with a dismissible `role="status" aria-live="polite"` banner so Metro users also receive feedback when geolocation fails.

### 2.6 [src/App.tsx](file:///d:/Learning%20-%20Dev/train_radar/bmtcradar/src/App.tsx)
- **Issue #3 (P0):** Removed the 6-second rotating `metroBadgePhase` timer and replaced the misleading `"Live trains"` label with honest static text (`"Namma Metro"` + `"47 scheduled · until 00:35 next day IST"`), matching the sidebar `"Scheduled / Estimated · Not live GPS"` disclaimer.
- **Issue #6 (P1):** Guarded Map Time Dialog `Previous day` / `Next day` buttons by disabling them whenever the target day lies outside the actual session capture window, and replaced the static note with the exact captured time window when present.
- **Issue #7 (P1):** Added `title={route.number}` on `RouteBadge` so truncated long route identifiers remain discoverable on hover.
- **Issue #12 (P1):** Added clear (`X`) buttons to BMTC `StopPicker` (matching `MetroStationPicker` parity) and added an explicit `role="status" aria-live="polite"` helper notice when `originStopId === destinationStopId`.
- **Issue #13 (P2):** Added route count heading (`Routes at this stop (N)`) and a `"Show all N routes"` / `"Show fewer routes"` disclosure toggle whenever a stop serves more than 40 routes.
- **Issue #14 (P2):** Added `bmtcSearchInputRef` and focused it via `requestAnimationFrame` when clicking `"Explore routes"` or `"Find a stop"` landing cards.
- **Issue #15 (P2):** Wired `locationError` state and dismissible inline notice banner in both BMTC and Metro modes.
- **Issue #16 (P2):** Updated BMTC-mode `document.title` to `BmtcRadar — Bengaluru bus & Metro map`.
- **Issue #17 (P2):** Preferred `selectedPattern.headsign` over raw `"Direction N"` in BMTC route detail summaries.
- **Issue #22 (P2):** Added a cross-modal `"Check Namma Metro instead"` button inside `.journey-error-box` when no direct BMTC route is found.
- **Issue #24 (P2):** Added `role="status" aria-live="polite"` on `journeyError`, identical-stop validation, and geolocation notices.

### 2.7 [src/style.css](file:///d:/Learning%20-%20Dev/train_radar/bmtcradar/src/style.css)
- **Issue #1 (P0):** Restored `#ffffff` foreground on `#0f7257` background for `.playback-options button[data-variant='default']` (`Pause`) and `.back-to-now` (`Back to now`). Contrast improved from **1.07:1 / 3.54:1** to **≥ 5.8:1**.
- **Issue #2 (P0):** Repositioned `.map-status` on tablet/medium viewports (`701px–1150px`) to `top: 62px; right: 18px; left: auto; transform: none; max-width: calc(100vw - 455px);`, eliminating the `69×28px` collision with `.map-top-controls`.
- **Issue #4 (P1):** Darkened light-mode muted/secondary text tokens (`--muted-foreground: #506057`, `--green-dark: #0c5945`, `.landing-panel > p`, `.landing-actions small`, `.map-status`, `.service-count`, `.panel-footer`, `.brand-name span`, `.map-time-trigger > span`) and fixed dark-mode `.journey-field > label` (`#a5bbb0`) and duplicate `.dark .journey-submit:disabled` (`#9cb4a8` on `#1d2f28`, line 2109).
- **Issue #5 (P1):** Elevated micro-typography (`8px`–`10.5px`) across user-facing labels, metadata, fare disclaimers, legend descriptions, and fleet cards to a readable `11px`–`12.5px` range.
- **Issue #6 (P1):** Changed `.playback-options` from `repeat(5, 1fr)` (7 buttons → orphan row) to a balanced `repeat(4, 1fr)` grid with `Pause` spanning 2 columns (`[Pause (2)] [1×] [2×]` / `[4×] [10×] [60×] [300×]`).
- **Issue #7 (P1):** Constrained `.route-badge` with `max-width: 112px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;`.
- **Issue #9 (P1):** Enlarged interactive hit areas: `.journey-input-wrap input` (`height: 100%`), `.panel-footer a` (`min-height: 24px`), `.metro-leg-endpoints button` (`min-height: 28px`), `.metro-leg-station-list button` (`min-height: 28px`), `.metro-fleet-switch-btn` (`28×28px`), and `.metro-field-clear` (`28×28px`).
- **Issue #10 (P1):** Compacted mobile (`≤ 700px`) landing header and status strips (`.metro-feed-strip`, `.metro-fleet-strip`, `.landing-panel > .eyebrow`, margins) so the trip planner `From` input is visible above the fold on `390×844`.
- **Issue #11 (P1):** Added horizontal scroll fade masks (`mask-image`) on `.metro-filter-scroll` and narrow `.service-filter` bars to visually cue off-screen filter pills.
- **Issue #18 (P2):** Reduced stacked mobile padding/margins on `.metro-feed-strip` and `.metro-fleet-strip`.

---

## 3. Before-and-After Impact Summary

| Dimension | Before (Baseline) | After (Verified) |
| --- | --- | --- |
| Map Time Dialog `Pause` button contrast | **1.07:1** (unreadable) | **5.8:1+** (`#ffffff` on `#0f7257`) |
| Map Time Dialog `Back to now` contrast | **3.54:1** (fail) | **5.8:1+** (`#ffffff` on `#0f7257`) |
| Tablet `768×1024` header overlaps | **1 collision (`69×28px`)** | **0 overlaps** across all 10 audited views |
| Metro top status badge honesty | Rotated `"Live trains"` every 6s | Static `"Namma Metro · 47 scheduled · until 00:35 next day IST"` |
| Low-contrast text elements (< 4.5:1) | **8–13 per light view, 3 dark BMTC** | **0 across ALL 10 audited views** |
| Interactive targets < 24×24px | **3–5 per view** | **0 across ALL 10 audited views** |
| Mobile `390×844` Metro `"From"` input above fold | Cut off / requires scroll | **Visible & tappable (`fromInputVisible: true`)** |
| Desktop fitted route clearance (`Majestic → Indiranagar`) | Destination under right rail | Both `Start · Majestic` & `End · Indiranagar` clearly framed |
| Map Time Dialog speed grid | 5-col grid (2-button orphan row) | Symmetrical 4-col grid (`Pause` spans 2) |
| BMTC Stop Detail > 40 routes | Silently truncated | Explicit count + `"Show all N routes"` toggle |
| BMTC `StopPicker` clear / same-stop notice | Missing | Clear (`X`) button + `role="status"` notice |
| Geolocation failure | Silent spinner stop | Dismissible inline `role="status"` message |
| Metro `Legend` button on mobile | Hidden off horizontal scroll | Pinned visible beside faded scroll track |
