# UX Testing & Validation Report — BmtcRadar

**Date:** 24 December 2026  
**Environment:** Windows PowerShell, Node.js `v24.22.1`, Vite `v8.4.3`, TypeScript `tsc --noEmit`, Headless Google Chrome via Playwright `1.66.0`.  
**Baseline vs. Post-Fix Comparison:** [FULL_APPLICATION_UX_AUDIT.md](file:///d:/Learning%20-%20Dev/train_radar/bmtcradar/FULL_APPLICATION_UX_AUDIT.md) · [UX_IMPLEMENTATION_REPORT.md](file:///d:/Learning%20-%20Dev/train_radar/bmtcradar/UX_IMPLEMENTATION_REPORT.md)

---

## 1. Automated Unit Tests & Production Build

| Check | Command | Result | Details |
| --- | --- | :---: | --- |
| Unit & integration tests | `npm test` | **PASS** | **98 pass, 0 fail** (33 suites, 5.8s). Zero regressions across BMTC, Metro routing, fares, double-track geometry, fleet motion, 3D disposal, and mode isolation. |
| TypeScript typecheck | `npm run typecheck` | **PASS** | `0` errors. |
| Production build | `npm run build` | **PASS** | Built cleanly in `1.76s` (`dist/assets/index-DVddJFHo.css`, `dist/assets/index-Dpod8T6X.js`). Only pre-existing Rolldown `"use client"` warnings from Radix/Lucide dependencies. |
| Formatting check | `npm run format:check` | Pre-existing warnings | 36 files flagged (unchanged scope; deferred to a dedicated formatting commit per Roadmap #20). |

---

## 2. Live Browser Accessibility, Contrast & Responsive Matrix (Post-Fix)

Automated Playwright DOM + visual screenshot audit executed against `vite preview` across **10 views/states** (external basemap tiles and live GTFS-RT endpoint stubbed/aborted for offline sandbox determinism):

| View / Breakpoint | Horizontal Overflow | Floating Overlaps | H1 Count | Unlabelled Inputs | Targets < 24px (WCAG 2.5.8) | Low Contrast < 4.5:1 (WCAG 1.4.3) | `From` Input Above Fold |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Desktop `1440×900` — BMTC Light | No | 0 | 1 | 0 | **0** *(was 3)* | **0** *(was 9)* | Yes |
| Desktop `1440×900` — Map Time Dialog | No | 0 | 1 | 0 | **0** *(was 4)* | **0** *(was 12, worst 1.07:1)* | Yes |
| Desktop `1440×900` — BMTC Dark | No | 0 | 1 | 0 | **0** *(was 3)* | **0** *(was 3, worst 2.83:1)* | Yes |
| Desktop `1440×900` — Metro Light | No | 0 | 1 | 0 | **0** *(was 3)* | **0** *(was 11)* | Yes |
| Desktop `1440×900` — Metro Dark | No | 0 | 1 | 0 | **0** *(was 3)* | **0** *(was 0)* | Yes |
| Desktop `1440×900` — Metro Route + Fare | No | 0 | 1 | 0 | **0** *(was 5)* | **0** *(was 13)* | Yes |
| Tablet `768×1024` — BMTC Light | No | **0** *(was 1: 69×28px)* | 1 | 0 | **0** *(was 3)* | **0** *(was 8)* | Yes |
| Tablet `768×1024` — Metro Light | No | 0 | 1 | 0 | **0** *(was 3)* | **0** *(was 10)* | Yes |
| Mobile `390×844` — BMTC Light | No | 0 | 1 | 0 | **0** *(was 3)* | **0** *(was 8)* | Yes |
| Mobile `390×844` — Metro Light | No | 0 | 1 | 0 | **0** *(was 3)* | **0** *(was 10)* | **Yes** *(was cut off)* |

### Console & Runtime Errors
- **Application / JS runtime errors:** **`0`**
- **Network console messages during offline audit:** `2` expected browser resource messages caused solely by the sandbox blocking external hosts (`basemaps.cartocdn.com` / `maps.reclaim.city`: `net::ERR_NAME_NOT_RESOLVED`, `net::ERR_FAILED`).

---

## 3. Functional, Keyboard & Regression Flow Validation

Executed automated end-to-end assertions in headless Chrome (`ux-flows.mjs`) — **all passed (`ALL_UX_FLOW_CHECKS_PASSED`)**:

| Flow Tested | Expected Behavior | Verified Result |
| --- | --- | :---: |
| Multimodal metadata | `document.title` and `<meta name="description">` mention Metro | PASS — `BmtcRadar — Bengaluru bus & Metro map` |
| Quick action focus efficiency | Clicking `"Explore routes"` focuses the BMTC search input immediately | PASS — `document.activeElement` matches search input |
| BMTC `StopPicker` keyboard navigation | `ArrowDown` → `ArrowUp` → `Enter` selects option | PASS — selected `Kempegowda Bus Station(Majestic/KBS)` |
| BMTC same-stop error prevention | Selecting identical origin and destination shows `role="status"` notice | PASS — `"Choose two different stops to find direct buses."` |
| BMTC `StopPicker` clear button | Clicking clear (`X`) resets input cleanly | PASS — both `From` and `To` reset to `""` |
| Map Time Dialog day guards | `Previous day` and `Next day` disabled when no session history exists | PASS — both `disabled === true` |
| Map Time Dialog button contrast | `Pause` and `Back to now` computed text color is white | PASS — `rgb(255, 255, 255)` |
| Map Time Dialog keyboard dismissal | Pressing `Escape` closes the dialog cleanly | PASS — hidden after `Escape` |
| Geolocation denial recovery | Denied permission renders inline notice & dismiss button clears it | PASS — visible then hidden on dismiss |
| Metro honest status badge | Status badge never claims `"Live trains"` for timetable simulation | PASS — `"Namma Metro47 scheduled · until 00:35 next day IST"` |

---

## 4. Visual Screenshot Verification

Inspected rendered post-fix PNG captures directly:
- **Map Time Dialog (Desktop Light):** Crisp white-on-emerald `Pause` and `Back to now` buttons, balanced 4-column playback grid (`[Pause (2)] [1×] [2×]` / `[4×] [10×] [60×] [300×]`), disabled prev/next day arrows, honest session capture message.
- **Tablet `768×1024` (BMTC Light):** `.map-status` pill rests cleanly underneath `.map-top-controls` with zero overlap or clipping.
- **Desktop `1440×900` (Metro Route + Fare):** Both `Start · Majestic` and `End · Indiranagar` markers and labels are clearly framed between the left sidebar and right map control rail.
- **Desktop `1440×900` (BMTC Dark):** `From` / `To` labels, disabled `Find buses`, quick actions, and footer links are legible and balanced.
- **Mobile `390×844` (Metro Light):** Full `From` input sits cleanly above the fold; `Legend` trigger stays pinned visible beside the faded horizontal filter scroll track.

---

## 5. Known Limitations & Remaining Recommendations

1. **External network / live feed verification:** Because this audit ran inside an offline sandbox, live CARTO basemap tiles and the live `maps.reclaim.city` protobuf feed were not hit over the internet. Re-verify visual contrast of floating map badges over real satellite/street basemap tiles and confirm live bus marker movement on staging/production.
2. **Manual assistive-technology testing:** Automated checks validated contrast, target sizes, semantics, ARIA labels, live regions, and keyboard flows. A manual pass with NVDA (Windows) and VoiceOver (iOS/macOS) is still recommended for full WCAG 2.2 AA certification, especially around MapLibre canvas focus and 3D Ride keyboard shortcuts.
3. **Remaining P3 roadmap items:**
   - Dedicated `bus-electric.svg` marker icon so EV buses are visually distinct from ordinary BMTC on the map (#19).
   - Standalone formatting commit to resolve the 36 pre-existing Prettier warnings (#20).
   - Privacy-preserving analytics instrumentation for **Weekly Completed Commute Lookups (WCCL)** and supporting UX metrics (#21).
   - Explicit `type="button"` hygiene across unmodified components + lint enforcement (#23).
4. **Future high-value enhancements:** Recent trips / favorite stops (`localStorage`) and multimodal BMTC + Metro transfer planning.
