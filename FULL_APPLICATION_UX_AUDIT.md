# Full Application UX Audit — BmtcRadar

**Date:** 24 December 2026  
**Scope:** Entire application — BMTC Bus Explorer, BMTC Journey Planner, Stop/Route/Vehicle Detail, Map Time Playback Dialog, Namma Metro Explorer, Metro Journey Planner & Fare Engine, Metro Follow & Fleet Tracking, 3D Ride HUD (BMTC & Metro), Theme Modes (Light / Dark / System), and Responsive Layouts (Desktop 1440×900, Tablet 768×1024, Mobile 390×844).  
**Method:** Static architecture and code audit across `src/`, automated unit test baseline (`98/98` pass), production build baseline (`tsc --noEmit` + `vite build` pass), live headless Chromium audit via Playwright (computed WCAG 2.2 AA contrast ratios, bounding-box target sizes, viewport overlap checks, and visual screenshot inspection).

> **Note on data integrity:** No user analytics, session telemetry, or user interview data exists in this repository. All metrics, contrast ratios, pixel measurements, and font counts below are directly verified from the current codebase and live Chromium renders. Proposed product metrics and targets are clearly marked as recommendations requiring instrumentation.

---

## 1. Executive Summary

BmtcRadar is a technically ambitious, well-engineered multimodal Bengaluru transit explorer combining **BMTC Bus** (live GTFS-Realtime protobuf positions, 5,359 route records, 10,165 stop records, direct trip planning, session replay, 3D bus ride) and **Namma Metro** (4 operational GTFS lines, 88 stations, 3 interchanges, 3 future corridors, multi-line routing, versioned fare engine with Smart Card/Group/Day Pass rules, timetable-simulated fleet tracking, and 3D multi-level ride mode).

While the engineering foundations are strong (clean React + Radix UI primitives, honest disclaimers in Metro fleet strip, proper `prefers-reduced-motion` support, semantic `<label>`/`role="combobox"`/`role="listbox"` bindings, 0 unlabelled inputs, 0 horizontal page overflow), the live audit identified **24 genuine UX, accessibility, layout, honesty, and workflow issues**:

| Priority | Count | Definition |
| --- | :---: | --- |
| **P0 Critical** | 3 | Blocks readability, breaks layout via control collision, or misleads users about live vs. simulated data |
| **P1 High** | 9 | Fails WCAG 2.2 AA contrast/target-size, degrades mobile first-fold usability, clips map destinations, or creates significant workflow friction |
| **P2 Medium** | 8 | Inconsistencies across modes, missing error/truncation transparency, redundant UI chrome, or discoverability gaps |
| **P3 Low** | 4 | Metadata polish, minor visual inconsistencies, and longer-term instrumentation/feature improvements |
| **Total** | **24** | Verified issues across the application |

---

## 2. Product Strategy & North Star Metric Evaluation

### 2.1 North Star Metric (NSM) — Recommended
> **Weekly Completed Commute Lookups (WCCL):** Number of weekly sessions where a rider either (a) identifies a live bus/route/stop approaching them, or (b) completes a Metro/BMTC journey lookup and views route options, fare, or live/scheduled tracking.

*Why this NSM?* BmtcRadar does not sell tickets; its core user value is **reducing transit uncertainty in Bengaluru**. Passive map pans or 3D ride curiosity do not measure commuter utility. Completed lookups tie directly to repeat daily habit formation.

### 2.2 Supporting Input Metrics (Instrumentation Required)
No analytics SDK is currently wired into the app. Before setting numeric OKRs, instrument privacy-preserving, cookieless event tracking for:
- **Task Completion Rate** — % of sessions that start typing in From/To or Search and select a valid stop/station/route.
- **Time on Task** — Median seconds from landing on mobile to completing a journey plan (currently penalized on mobile Metro by excessive above-the-fold chrome).
- **Mode Switch Adoption** — % of users discovering and toggling between BMTC Bus and Namma Metro.
- **Error & Dead-End Rate** — % of geolocation attempts denied, % of Map Time day-step clicks yielding empty results, % of `origin === destination` silent dead-ends.
- **Filter & Feature Discoverability** — % of mobile sessions interacting with clipped filter pills (`Electric`, `KSRTC`, `Proposed`, `Legend`).
- **Return Rate / Retention** — 7-day repeat usage during weekday peak windows (08:00–11:00 and 17:00–21:00 IST).

### 2.3 Strategic Gaps Observed
1. **Brand & discovery mismatch:** `index.html` title and meta description advertise only BMTC buses, under-positioning Namma Metro for search engines and shared links.
2. **BMTC ↔ Metro value asymmetry:** Metro has a mature journey planner (clear buttons, fare comparison, day pass, preset times, interchange hints); BMTC has a more basic planner (no clear button, silent disabled state, no route-count transparency beyond 40).
3. **Simulated vs. Live trust risk:** Trust is a transit app's moat. Labelling timetable-simulated Metro trains as `"Live trains"` in the rotating map badge contradicts the honest `"Not live GPS"` disclaimer in the sidebar and erodes credibility once riders notice discrepancies at a platform.

---

## 3. Baseline Audit Metrics (Verified)

### 3.1 Automated Build & Test Baseline
- `npm test` (`node --test tests/unit/*.test.ts`): **98 pass, 0 fail** (33 suites, 5.45s).
- `npm run typecheck` (`tsc --noEmit`): **0 errors**.
- `npm run build` (`vite build`): **Pass** (1.63s; Rolldown emits expected `"use client"` warnings from Radix/Lucide dependencies).
- `npm run format:check`: **36 files** flagged with formatting diffs (pre-existing).

### 3.2 CSS Typography Distribution (`src/style.css`)
Out of **200** `font-size` declarations in `src/style.css`, **110 (55%) are `≤ 10.5px`**:
- `8px`: 3 declarations (rendered on mobile `≤ 390px`)
- `9px`: 33 declarations
- `9.5px`: 17 declarations
- `10px`: 43 declarations
- `10.5px`: 14 declarations
- `11px–12.5px`: 60 declarations
- `≥ 13px`: 30 declarations

### 3.3 Live Headless Chromium Audit Summary (Baseline)

| View / Breakpoint | Overflow | Real Layout Overlaps | H1 | Unlabelled Inputs | Targets < 24px | Low-Contrast Elements |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Desktop 1440×900 — BMTC Light | No | 0 | 1 | 0 | 3 | 9 |
| Desktop 1440×900 — Map Time Dialog | No | 0 | 1 | 0 | 4 | **12 (worst 1.07:1)** |
| Desktop 1440×900 — BMTC Dark | No | 0 | 1 | 0 | 3 | **3 (worst 2.83:1)** |
| Desktop 1440×900 — Metro Light | No | 0 | 1 | 0 | 3 | 11 |
| Desktop 1440×900 — Metro Dark | No | 0 | 1 | 0 | 3 | 0 |
| Desktop 1440×900 — Metro Route + Fare | No | 0 | 1 | 0 | 5 | **13** |
| Tablet 768×1024 — BMTC Light | No | **1 (`.map-status` × `.map-top-controls`, 69×28px)** | 1 | 0 | 3 | 8 |
| Tablet 768×1024 — Metro Light | No | 0 | 1 | 0 | 3 | 10 |
| Mobile 390×844 — BMTC Light | No | 0 | 1 | 0 | 3 | 8 |
| Mobile 390×844 — Metro Light | No | 0 | 1 | 0 | 3 | 10 |

*(Note: The script initially also flagged `.service-filter` nested inside `.metro-filter-shell`; manual DOM verification confirms `.metro-network-filter` carries the `.service-filter` class as a child wrapper, not a sibling collision. Only the Tablet `.map-status` × `.map-top-controls` collision is a real overlap.)*

---

## 4. Detailed Findings Table

| # | Module / Screen | Issue | Evidence | UX Principle | User Impact | Business Impact | Priority | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Map Time Dialog (`src/style.css`, `src/App.tsx`) | Primary dialog buttons (`Pause`, `Back to now`) suffer critical color contrast failures | `Pause`: `rgb(104,115,110)` on `rgb(22,133,103)` (**1.07:1**); `Back to now`: `rgb(23,35,31)` on `rgb(22,133,103)` (**3.54:1**). Global `button { color: inherit }` and `.playback-options button` override Tailwind `text-primary-foreground`. | WCAG 2.2 AA 1.4.3 Contrast (Minimum); Aesthetic-Usability Effect | Users cannot reliably read the active speed or primary reset action in the dialog. | Erodes perceived polish and blocks session replay accessibility. | **P0** | Restore high-contrast white `#ffffff` foreground on `default` variant buttons inside `.playback-options` and `.back-to-now` (and scope `button { color: inherit }` via `@layer base`). |
| 2 | Tablet Layout (`701px–1024px`, `src/style.css`) | `.map-status` pill collides underneath `.map-top-controls` clock trigger | Screenshot `tablet-768-bmtc.png`: `69×28px` overlap clips `"Bus stop network"` to `"• Bus s"`. | Gestalt Proximity; Visibility of System Status; Responsive Usability | Status message is unreadable on iPad/tablet portrait viewports. | Breaks core feed-status awareness on a major commuter device class. | **P0** | On `701px–1150px` when sidebar is open, hide or stack `.map-status` cleanly below `.map-top-controls` (or shift to bottom/top-right non-overlapping slot) so it never collides with clock/theme buttons. |
| 3 | Metro Top Status Badge (`src/App.tsx`) | Rotating badge labels timetable-simulated Metro trains as `"Live trains"` | `App.tsx` swaps badge title every 6s between `"Namma Metro"` and `"Live trains"` even though `metro-fleet-panel.tsx` states `"Scheduled / Estimated · Not live GPS"`. | Nielsen H1 (Visibility of System Status); Anti-Dark-Pattern Transparency; Motion stability | Riders may mistakenly believe a train marker reflects live GPS telemetry and miss trains. | Severe trust risk when real-world arrivals diverge from simulated markers. | **P0** | Remove the 6s rotating label flip and replace `"Live trains"` with honest static wording: `"Namma Metro"` + `"47 scheduled · 05:00–00:35 next day IST"` (with a subtle `"Est."` clarity cue). |
| 4 | Global Light & Dark Themes (`src/style.css`) | Multiple active text elements fail WCAG 2.2 AA 4.5:1 contrast | Light: disabled `Find buses` (2.07:1), `.landing-actions small` (3.67:1), `.map-status` (3.70:1), `.service-count` (4.04:1), `.landing-panel > p` (4.18:1), `.panel-footer a` (4.26:1), `.brand-name span` (4.32:1), `.metro-fare-savings` / legend small (4.38:1), `IST` (4.40:1). Dark: `From`/`To` labels (2.83:1), disabled `Find buses` (3.55:1). | WCAG 2.2 AA 1.4.3 Contrast (Minimum) | Low-vision users and outdoor commuters in bright sunlight struggle to read labels, counts, fares, and metadata. | Excludes accessibility-sensitive users and degrades outdoor mobile usability. | **P1** | Darken light-mode muted/secondary text tokens (`#505f56`–`#58665e` range, achieving ≥ 5.0:1 on off-white surfaces) and add dark-mode overrides for `.journey-field label` (`#9fb5aa`) and `.journey-submit:disabled`. |
| 5 | Global Typography (`src/style.css`) | Systemic micro-typography below legible thresholds | 110 / 200 CSS `font-size` rules are `≤ 10.5px` (`8px`×3, `9px`×33, `9.5px`×17, `10px`×43, `10.5px`×14). | WCAG Readability; Cognitive Load Theory; Aesthetic-Usability Effect | High eye strain and slow scanning at bus stops and metro stations, especially on small phones. | Increases time on task and abandonment on mobile devices. | **P1** | Establish a minimum readable floor of `11px` for secondary metadata/badges and `11.5px–12px` for labels/captions/table facts, removing all `8px`, `9px`, and `9.5px` body/label rules. |
| 6 | Map Time Dialog (`src/App.tsx`, `src/style.css`) | Misleading Previous/Next day buttons + orphan 2-button playback grid | 7 buttons (`Pause`, `1×`, `2×`, `4×`, `10×`, `60×`, `300×`) in `grid-template-columns: repeat(5, 1fr)` leave an orphan row. Prev/Next day buttons let users jump to dates that can never contain session history (max 6 hours). | Nielsen H5 (Error Prevention); Consistency & Standards; Anti-Pattern Elimination | Users click `<` expecting yesterday's bus history and hit a dead-end `"No captured positions at this time"`. | Wastes user time and creates confusion about product capabilities. | **P1** | Disable Previous/Next day navigation when outside the captured session range (with an honest inline note showing actual session range when available) and change `.playback-options` to a balanced 4-column or clean responsive grid (`grid-template-columns: repeat(4, minmax(0, 1fr))` with Pause spanning or a clean flex-wrap layout). |
| 7 | BMTC Route Badges (`src/style.css`) | Long route numbers overflow badge container | Visible on `tablet-768-bmtc.png`: `2-E IPN6-VSD` pushes/clips awkwardly inside the fixed-height `.route-badge`. | Gestalt Alignment; Consistency & Standards | Clipped text damages scannability and looks broken in route lists. | Slows route number identification. | **P1** | Constrain `.route-badge` with `max-width: 118px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;` and sensible font sizing, plus `title={route.number}` tooltip for full visibility. |
| 8 | Map Right Padding (`src/MapCanvas.tsx`) | Fitted Metro/BMTC routes render destination markers behind the right control rail | Screenshot `desktop-metro-route-fare.png`: `"End · Indiranagar"` sits directly behind `.map-control-rail`. `mapPadding()` only reserves `right: 70px`. | Fitts's Law; Recognition Rather Than Recall; Visual Clarity | Users cannot see or tap their destination marker after planning a route without manually panning. | Undermines core route-planning payoff (Peak-End Rule). | **P1** | Increase desktop `mapPadding().right` from `70` to `108` so fitted route bounds stay clear of the floating right control rail. |
| 9 | Interactive Target Sizes (`src/components/ui/dialog.tsx`, `src/style.css`) | Several interactive elements fail WCAG 2.2 AA 2.5.8 (`24×24px` minimum) | Dialog close button: `16×16px`; Footer links: `14px` tall; Metro leg endpoint buttons: `20px` tall; `StopPicker`/`MetroStationPicker` `<input>`: `17px` tall inside a `38px` wrapper. | WCAG 2.2 AA 2.5.8 Target Size (Minimum); Fitts's Law | Difficult to click/tap accurately on touchscreens or with motor impairments. | Higher mis-tap rate and frustration, especially on mobile. | **P1** | Set dialog close button to `min-w-8 min-h-8 flex items-center justify-center` (`32×32px`), footer links `min-height: 24px`, Metro leg endpoint buttons `min-height: 28px`, `<input>` in `.journey-input-wrap` to `height: 100%`, and fleet switch buttons to `28×28px`. |
| 10 | Mobile Bottom Sheet (`≤ 700px`, `src/style.css`) | Excessive above-the-fold chrome hides trip planner inputs on mobile | Screenshot `mobile-390-metro.png`: Brand + mode switcher + search + 2 status strips + eyebrow + H1 + intro paragraph push the `"From"` input off the bottom edge of the initial viewport. | Progressive Disclosure; Hick's Law; Fitts's Law | First-time mobile commuters must scroll inside the bottom sheet just to start planning a trip. | Directly increases mobile time-on-task and bounce rate. | **P1** | Tighten mobile (`≤ 700px`) vertical padding, collapse decorative eyebrow/long intro line density, and make `.metro-feed-strip` compact on mobile so the `From`/`To` planner inputs appear immediately above the fold. |
| 11 | Mobile/Tablet Filter Bars (`src/style.css`) | Clipped filter bars lack visual overflow cues | `tablet-768-bmtc.png` clips `Vayu Vajra`, hides `Electric`/`KSRTC`; `mobile-390-metro.png` clips `Approved / planned`, hides `Proposed` and `Legend`. | Discoverability; Affordance / Signifiers; Recognition Rather Than Recall | Users do not know additional transit filters or the Metro legend exist off-screen. | Reduces adoption of service filters and status legend. | **P1** | Add subtle CSS right-edge scroll fade mask (`mask-image` or gradient indicator) on scrollable filter bars and keep the Metro `Legend` button pinned visible outside the horizontal scroll container! |
| 12 | BMTC Journey Planner (`src/App.tsx`) | Feature-parity and error-prevention gaps vs. Metro planner | `StopPicker` has no clear (`X`) button; selecting identical origin and destination silently disables `"Find buses"` with zero explanation. | Jakob's Law; Consistency & Standards; Nielsen H5 & H9 (Error Prevention & Recovery) | Users get confused why `"Find buses"` stays disabled and must manually backspace to clear a selected stop. | Slows BMTC trip lookup and increases abandonment. | **P1** | Add clear (`X`) buttons to BMTC `StopPicker` (matching `MetroStationPicker`), and display an inline helper notice (`role="status"`) when `originStopId === destinationStopId`. |
| 13 | BMTC Stop Detail (`src/App.tsx`) | Silent truncation of routes at busy stops | `selectedStop.routes.slice(0, 40)` hides remaining routes with zero count or expand control. | Nielsen H1 (Visibility of System Status); User Control & Freedom | At major hubs (e.g., Kempegowda/Majestic), riders may think a route does not serve the stop when it is simply past index 40. | Breaks trust in route completeness. | **P2** | Show a `"Show all N routes"` button / explicit `"Showing 40 of N routes"` disclosure whenever a stop serves > 40 routes. |
| 14 | BMTC Landing Quick Actions (`src/App.tsx`) | `"Explore routes"` / `"Find a stop"` open search popover without focusing the input | Clicking either card sets `showResults(true)` without calling `.focus()` on the search input. | Fitts's Law; Doherty Threshold / Friction reduction | Requires an extra click/tap before typing a bus number or stop name. | Adds unnecessary interaction count. | **P2** | Focus the BMTC search input ref immediately when either quick action is clicked. |
| 15 | Geolocation Feedback (`src/App.tsx`, `src/MapCanvas.tsx`) | Silent failure when geolocation is denied, timed out, or unavailable | `handleLocate` calls `setLocating(false)` with no error/status feedback when `getCurrentPosition` fails. | Nielsen H1 & H9 (Visibility of System Status & Error Recovery) | User taps "Use my location", sees nothing happen, and retries repeatedly. | Poor perceived reliability. | **P2** | Surface a concise, dismissible inline status message explaining when location access is denied or unavailable. |
| 16 | `index.html` Metadata | Title & meta description omit Namma Metro | `<title>BmtcRadar — Bengaluru bus map</title>`, `<meta name="description" content="Find BMTC buses, routes, and stops across Bengaluru." />`. | Consistency & Standards; Discoverability / SEO | Shared links and initial browser tab misrepresent the multimodal product. | Misses organic discovery for Bengaluru Metro searches. | **P2** | Update default title/description to mention both BMTC buses and Namma Metro. |
| 17 | BMTC Route Detail (`src/App.tsx`) | Raw numeric `"Direction 1"` / `"Direction 2"` adds little rider meaning | `Direction {Number(selectedPattern.direction) + 1}` shown even when a pattern already has a descriptive headsign. | Recognition Rather Than Recall; Match Between System & Real World | Riders care about the terminal/headsign, not GTFS `direction_id + 1`. | Minor cognitive load during quick checks. | **P2** | Prefer the pattern's headsign/endpoint summary over raw `"Direction 1"` when available. |
| 18 | Metro Fleet & Network Strips (`src/features/metro/components/metro-sidebar.tsx`) | Stacked status strips consume ~120px of vertical height on landing | `.metro-feed-strip` ("4 GTFS lines · 88 stations · 3 interchanges") sits directly above `.metro-fleet-strip` ("47 active trains on map"), duplicating network presence info. | Miller's Law; Progressive Disclosure; Visual Hierarchy | Pushes journey planner down on both desktop and mobile. | Delays access to the primary Metro task. | **P2** | Keep both honest signals readable while tightening padding/margins on mobile and consolidating redundant vertical gap. |
| 19 | BMTC Electric Vehicle Marker (`src/vehicleMarkers.ts`) | Electric filter pill uses a teal dot, but map markers use ordinary blue bus icons | `vehicleMarker()` returns `'bus-blue'` for `'electric'`, making Electric visually indistinguishable from ordinary BMTC on the map. | Consistency & Standards; Recognition Rather Than Recall | Users filtering or scanning for EV buses cannot visually distinguish them from ordinary buses on the map. | Weakens EV filter utility. | **P3** | Add a dedicated `bus-electric` SVG marker asset or clearly document color grouping in the legend (roadmap P3). |
| 20 | Code Formatting (`npm run format:check`) | 36 source files fail Prettier checks | `prettier --check` flags CRLF/formatting drift across `src/`. | Maintainability & Standards | Noisy diffs during future design-system edits. | Slows PR reviews. | **P3** | Normalize formatting incrementally or in a dedicated formatting commit (do not mix into functional UX diff). |
| 21 | Analytics / UX Instrumentation | No product telemetry for WCCL, task completion, or error rates | Zero tracking hooks found in `src/`. | Product Strategy & Measurement | Team cannot measure before/after UX impact quantitatively. | Limits data-driven prioritization. | **P3** | Add optional privacy-preserving event interface for search, planner, fare, follow, 3D ride, and geolocation errors. |
| 22 | BMTC Planner Scope | BMTC planner supports direct buses only (no transfer routing) | `matchDirectBmtcJourneys` matches only common routes between origin and destination. | User Goals & Completeness | Commuters needing a transfer between BMTC routes see `"No direct bus route was found"` with no Metro alternative suggestion. | Missed cross-modal conversion (suggesting Namma Metro when direct bus is unavailable). | **P2** | Show a helpful suggestion button to check Namma Metro when no direct BMTC route is found (future P2 enhancement or quick link). |
| 23 | Button `type` Attributes (`src/App.tsx`, Metro components) | Numerous `<button>` elements omit explicit `type="button"` | Static scan detected 40+ `<button>` tags without `type=`. | Semantic HTML & Defensive Accessibility | Safe outside `<form>`, but fragile if ever wrapped in a form. | Low risk, clean hygiene improvement. | **P3** | Add `type="button"` on modified interactive buttons and enforce via lint rule in roadmap. |
| 24 | Live Regions for Async Planner Feedback (`src/App.tsx`) | `journeyError` paragraph lacks `role="status"` / `aria-live` | Screen readers may not announce `"No direct bus route was found..."` or fetch errors after clicking `"Find buses"`. | WCAG 2.2 AA 4.1.3 Status Messages | Screen reader users receive no confirmation of empty/error journey results. | Accessibility gap on primary flow. | **P2** | Add `role="status" aria-live="polite"` to `journeyError`, geolocation notices, and truncated-route notices. |

---

## 5. UX Laws & Heuristics Applied

- **WCAG 2.2 AA (1.4.3 Contrast, 2.5.8 Target Size, 4.1.3 Status Messages):** Anchored our P0/P1 findings with live Chromium-measured contrast ratios (`1.07:1` → target `≥ 4.5:1`), exact target dimensions (`14px–20px` → target `≥ 24×24px`), and live-region annotations.
- **Jakob's Law & Consistency:** Aligned BMTC `StopPicker` with `MetroStationPicker` (clear buttons, consistent inline feedback) and aligned Electric marker expectations.
- **Fitts's Law:** Enlarged small interactive targets (dialog close, footer links, input hit-area, leg endpoints), focused search input on quick-action click, and elevated primary trip inputs above the mobile fold.
- **Visibility of System Status & Anti-Pattern Honesty:** Eliminated misleading `"Live trains"` rotating label, prevented silent geolocation failures, disabled unreachable Map Time day buttons, and exposed hidden route truncation past 40 routes.
- **Error Prevention & Recovery:** Inline notice for `origin === destination` in BMTC planner, explicit retry affordances, cross-modal fallback suggestion when no direct bus is found.
- **Recognition Rather Than Recall:** Scroll fade indicators on clipped filter bars, pinned Metro Legend trigger, headsign-first route labels, and route badge full-name `title` tooltip.
- **Peak-End Rule:** Ensured fitted routes and destinations (e.g., `Indiranagar`) are no longer hidden behind the right map control rail.

---

## 6. Design & Research References

- **W3C WCAG 2.2 — Success Criterion 2.5.8 Target Size (Minimum) & 1.4.3 Contrast (Minimum):** https://www.w3.org/WAI/standards-guidelines/wcag/
- **Nielsen Norman Group — 10 Usability Heuristics for User Interface Design (Visibility of System Status, Error Prevention, Recognition Rather Than Recall):** https://www.nngroup.com/articles/
- **Laws of UX (Jakob's Law, Fitts's Law, Hick's Law, Miller's Law, Peak-End Rule, Doherty Threshold, Tesler's Law):** https://lawsofux.com/
- **UX Collective — Transit UX, Mobile Bottom Sheets & Trust in Real-Time vs. Scheduled Data:** https://uxdesign.cc/
