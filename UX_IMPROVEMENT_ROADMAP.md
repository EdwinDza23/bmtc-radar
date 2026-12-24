# UX Improvement Roadmap — BmtcRadar

**Date:** 24 December 2026  
**Companion Report:** [FULL_APPLICATION_UX_AUDIT.md](file:///d:/Learning%20-%20Dev/train_radar/bmtcradar/FULL_APPLICATION_UX_AUDIT.md)

This roadmap organizes all 24 verified UX/UI findings by **user impact, business value, frequency, and implementation effort** into three clear execution waves.

---

## Wave 1 — Immediate High-Impact Fixes (Implemented in This Cycle)

Covers all **P0 Critical** issues, all **P1 High** issues, and high-value **P2 Medium** quick wins that carry zero API/data-contract risk.

| ID | Priority | Change | Effort | Files Affected | Expected Outcome |
| --- | :---: | --- | :---: | --- | --- |
| #1 | **P0** | Fix Map Time Dialog primary button contrast (`Pause`, `Back to now`) | Low | `src/style.css` | Contrast rises from `1.07:1` / `3.54:1` to `> 4.5:1` |
| #2 | **P0** | Eliminate Tablet (768–1150px) `.map-status` × `.map-top-controls` overlap | Low | `src/style.css` | Zero collisions across all viewports |
| #3 | **P0** | Replace misleading rotating `"Live trains"` Metro badge with honest static copy | Low | `src/App.tsx` | 100% honest live vs. simulated status across header & sidebar |
| #4 | **P1** | Fix all WCAG 2.2 AA contrast failures (Light & Dark modes) | Low | `src/style.css` | Zero active text contrast failures `< 4.5:1` |
| #5 | **P1** | Raise micro-typography (`8px`–`10.5px`) to readable floor (`≥ 11px` metadata, `11.5–12px` labels) | Medium | `src/style.css` | Eliminates `8px`–`9.5px` micro-text across entire app |
| #6 | **P1** | Guard Map Time day buttons to session range + balance playback speed grid (4-col) | Low | `src/App.tsx`, `src/style.css` | Prevents dead-end date clicks; removes orphan row |
| #7 | **P1** | Constrain long BMTC route badge text with ellipsis + `title` tooltip | Low | `src/App.tsx`, `src/style.css` | Stops `2-E IPN6-VSD` badge overflow |
| #8 | **P1** | Increase desktop map right padding (`70` → `108`) | Low | `src/MapCanvas.tsx` | Fitted destinations (e.g., Indiranagar) clear right control rail |
| #9 | **P1** | Fix WCAG 2.2 AA 2.5.8 target sizes (`< 24px`) across dialog close, inputs, footer links, leg endpoints, fleet switcher | Low | `src/components/ui/dialog.tsx`, `src/style.css` | Zero interactive targets `< 24×24px` |
| #10 | **P1** | Tighten mobile bottom-sheet top chrome so planner inputs appear above the fold | Low | `src/style.css` | Faster mobile trip planning without initial scroll |
| #11 | **P1** | Add horizontal scroll fade cues on filter bars + pin Metro `Legend` button outside scroll track | Medium | `src/features/metro/components/metro-network-filters.tsx`, `src/style.css` | Improves filter & legend discoverability on mobile/tablet |
| #12 | **P1** | BMTC `StopPicker` clear (`X`) button + inline notice when `origin === destination` | Low | `src/App.tsx`, `src/style.css` | Feature parity with Metro; clear error prevention |
| #13 | **P2** | Disclose and toggle routes past 40 in BMTC Stop Detail | Low | `src/App.tsx`, `src/style.css` | Eliminates silent route truncation |
| #14 | **P2** | Focus search input when clicking `"Explore routes"` / `"Find a stop"` | Low | `src/App.tsx` | Saves 1 click/tap on every browse flow |
| #15 | **P2** | Inline status/error feedback when geolocation is denied/unavailable | Low | `src/App.tsx`, `src/MapCanvas.tsx` | Clear recovery instead of silent spinner stop |
| #16 | **P2** | Update `index.html` title & description for both BMTC and Namma Metro | Low | `index.html` | Accurate tab/SEO/share identity |
| #17 | **P2** | Prefer terminal/headsign over raw `"Direction 1"` in BMTC route summary | Low | `src/App.tsx` | Cleaner, rider-friendly route summary |
| #18 | **P2** | Compact Metro stacked status strips on mobile | Low | `src/style.css` | Recovers vertical screen real estate for Metro planner |
| #22 | **P2** | Cross-modal Namma Metro suggestion when no direct BMTC bus is found | Low | `src/App.tsx`, `src/style.css` | Helpful dead-end recovery across modes |
| #24 | **P2** | Add `role="status" aria-live="polite"` for planner/location/truncation notices | Low | `src/App.tsx` | Accessible async state announcements |

---

## Wave 2 — Next Sprint (Medium-Effort Enhancements)

| ID | Priority | Initiative | Effort | Rationale |
| --- | :---: | --- | :---: | --- |
| #19 | **P3** | Distinct `bus-electric.svg` map marker icon | Low | Matches the green/teal Electric filter dot so EV buses are distinguishable on the map. |
| #21 | **P3** | Privacy-preserving UX event instrumentation (WCCL, time-on-task, error rates) | Medium | Enables objective tracking of North Star Metric and post-release regressions. |
| #23 | **P3** | Enforce explicit `type="button"` across remaining components + ESLint rule | Low | Eliminates accidental form-submit regressions. |
| — | **P2** | Optional **Recent Trips / Favorite Stops & Stations** (`localStorage`) | Medium | Daily commuters repeat the same 2–3 pairs; huge reduction in keystrokes & time on task. |
| — | **P2** | Keyboard-accessible map layer jump / stop list shortcut | Medium | Improves non-pointer exploration alongside MapLibre canvas. |

---

## Wave 3 — Strategic / Longer-Term

| Initiative | Effort | Impact | Notes |
| --- | :---: | :---: | --- |
| **Multimodal BMTC + Metro transfer planning** | High | Very High | Combine last-mile BMTC buses with Namma Metro trunks for true city-wide routing. |
| **Formatting hygiene commit (#20)** | Low | Low | Run `npm run format` in a standalone PR to clear the 36 pre-existing Prettier warnings without polluting feature diffs. |
| **Actual BMRCL real-time feed integration** | External | Very High | Replace timetable simulation if/when an official real-time Metro position API becomes publicly available. |
| **WCAG 2.2 AA manual screen-reader pass (NVDA / VoiceOver)** | Medium | High | Validate live announcements, MapLibre ARIA interactions, and 3D Ride keyboard shortcut discoverability with assistive tech users. |
