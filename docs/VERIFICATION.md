# Architecture & Verification Summary

Engineering reference documenting design decisions, exact specification compliance, performance optimizations, and live verification results for **RouteWeather — Weather-Aware Truck Routing**.

---

## 1. Specification Compliance Matrix

| Requirement | Implementation | Verified |
|---|---|---|
| React + Django full-stack web app | React 19 + TypeScript + Vite + MapLibre GL (`frontend/`); Django 5.2 + DRF (`backend/`) | Yes |
| User inputs: Origin, Destination, Departure, Load Weight | `PlaceSearchInput` (with Swap & 4 US presets), `datetime-local` with live origin IANA timezone pill, `0–80,000 lb` slider + numeric box | Yes |
| 3 distinct route options via routing API | Valhalla native truck costing (`costing="truck"`, 72 ft / 13.5 ft / 8.5 ft / 5 axles / 35,000 lb tare + cargo, `use_ferry=0`, US border penalty) up to 925 mi straight-line; parallel OSRM fallback (`65 mph` cap) beyond 925 mi; optional TomTom / OpenRouteService HGV via `.env` | Yes (50+ live trips) |
| Weather every `10 / 25 / 50` miles at checkpoint ETA | Strictly validated `ChoiceField([10, 25, 50])`; Voronoi midpoint segment ownership conserves exact route distance; UTC arrival math displayed in each checkpoint's local IANA timezone (DST-safe via `tzfpy` + `zoneinfo`) | Yes |
| Exact wind, rain, snow & load-weight rules | Pure domain functions in `backend/routing_engine/domain/risk.py` mirrored in `frontend/src/engine/riskRules.ts` — no premature rounding, conservative higher tier on shared boundaries, load rules never downgrade rain or snow | Yes (74 unit tests + 26 live trips / 78 routes) |
| Route recommendation order | Tier 0 `No Travel miles` safety guard, then exact spec order: **Severe miles → High miles → Distance-weighted Average Risk → Travel Time**; Do Not Travel advisory when all routes hit No Travel; explains Moderate-avoidance vs Low-mile dilution when a slower route wins | Yes |
| Interactive map with routes, checkpoints, risk, ETAs & summaries | MapLibre GL Positron vector map with risk-colored segments, clickable route pills, risk-sorted WebGL checkpoint dots, telemetry popups, filterable Checkpoints drawer, responsive from `390×844` mobile to `1440×900` desktop | Yes |
| Weather heatmap along corridor + `0–48h` forecast slider | One-shot `POST /api/trips/heatmap/` (49 hourly frames across up to 240 corridor cells); zero API calls during scrub/play; `Risk` (with live Peak Wind/Rain/Snow chips + hover tooltip), `Wind`, `Rain`, and `Snow` layers; Play/Pause (`1x`/`2x`/`4x`), keyboard scrubbing, time-synced truck markers (`R1`/`R2`/`R3`) | Yes (`4–9 ms`/step) |

---

## 2. Key Engineering Decisions

### Multi-Stage 3-Route Generation (`providers/routing.py`)
1. **Primary Alternatives:** Requests native alternatives from the active router (rejecting endpoints snapped >30 mi away to block ocean-spanning false routes such as `Dallas → London`).
2. **Domestic US Border Guard & Pene-Exclave Handling:** Applies `country_crossing_penalty=43200` on contiguous US hauls (so `Detroit → Buffalo` stays domestic via I-90), with an automatic retry when a border penalty forces an absurd detour (`> max(120 mi, 3.5× straight-line)`, e.g. `Bellingham → Point Roberts`).
3. **Highway Stretch Exclusion (Valhalla):** Uses `exclude_locations` (3 spread points along already-accepted corridors) to discover parallel interstates cleanly.
4. **Adaptive Via-Waypoints:** Uses wide chord-perpendicular offsets (`±14%–26%`) on long/OSRM hauls (6 parallel probes with `7.5s` timeout, `retries=0`, and an `8.5s` wall-clock cap via `as_completed`) and dual-scale road-relative offsets on narrow peninsulas/coastal corridors. Filters routes with `>=86%` overlap, backtracking spurs, or `>2.35×` duration ratio.

### Weather Fetching & Sub-Hour Sampling (`providers/weather.py`)
- Batches up to `90` unique coordinates per Open-Meteo call with up to 4 concurrent workers.
- Verifies returned `hourly_units` dynamically (converting cm/mm → inches if ever returned).
- Sums stratiform `rain` + convective `showers` for total rain rate (`in/hr`).
- Linearly interpolates instantaneous `wind_speed_10m` and `temperature_2m` at exact minute ETA; selects the enclosing 1-hour accumulation bucket (`floor(hours) + 1`) for rain, snow, and gusts.
- Caches forecasts for `45 min` in Django cache; hashes geocoding cache keys (`sha256`, `24h` TTL) to avoid `CacheKeyWarning` on multi-word queries.

### High-Speed Corridor Heatmap (`frontend/src/engine/heatmapRenderer.ts`)
- Precomputes Mercator-aligned corridor mask, C² quintic smootherstep weights for **only active corridor pixels**, and `512`-entry packed RGBA lookup tables once per trip.
- Each slider/animation frame performs a flat zero-allocation `Uint32Array` pass directly into a MapLibre `CanvasSource` (skipping rain/snow interpolation entirely on dry hours).
- `continuousRiskScore` strictly bounds heavy-load wind escalations to exact cutoff boundaries (`>40,000 lb`: `25–34.9 mph` stays Moderate; `30,001–40,000 lb`: `35–44.9 mph` stays High).
- Measured browser render cost: **4–9 ms per step (100+ FPS)**, down from ~23 ms before optimization.

---

## 3. Automated & Live Verification Results

### Automated Tests (Zero Network Dependency)
- **Backend (`pytest`):** **66 passed** (`test_risk.py`, `test_ranking.py`, `test_geometry_checkpoints.py`, `test_providers_and_api.py`).
- **Frontend (`vitest` + `tsc --noEmit`):** **8 passed**, 0 TypeScript errors.

### Live Production Verification (`routeweather-truck-routing.netlify.app`)
- **Corridor coverage & speed:**
  - `Denver → Chicago` (preset, 42,000 lb, 25 mi): 3 Valhalla truck routes (`truck_profile: true`, 0 fallback notices).
  - `Sacramento → Reno`, `Norfolk → Nags Head`, `Boston → Provincetown`, `NYC → Montauk`, `Santa Rosa → Ukiah`: 3 Valhalla truck routes each.
  - `Detroit → Buffalo`: 3 domestic US Valhalla truck routes (`crosses_border: false`).
  - `Detroit → Toronto` & `Bellingham → Point Roberts`: 3 Valhalla truck routes each (`crosses_border: true` warning displayed; Point Roberts `~58 mi` direct).
  - `Dallas → London`: cleanly rejected (`HTTP 422`).
  - Long-haul corridors (`LA → NYC`, `Seattle → Chicago`, `Denver → Atlanta`, `Houston → Minneapolis`, `Miami → Chicago`): 3 routes each in **3–5 seconds** after capping extra OSRM probe timeouts (`7.5s` / `8.5s`).
- **Risk & Load Validation:** Verified live across 26 trips (78 routes) — including `46 mph` wind producing **No Travel** at `35,000 lb` and **Severe** at `30,000 lb`.
- **Responsive Viewports:** Verified at `1440×900`, `1024×768`, `768×900`, and `390×844` — scrolling map, unobstructed Checkpoints drawer last rows, and full forecast legend clearance above Netlify's badge.
- **Railway Operational Audit:** Investigated a transient failure seen around `08:31 UTC` on `2026-12-26`; Railway logs confirmed **0 HTTP 5xx errors and 0 Python tracebacks** during that hour (`146` 2xx, `30` 4xx), coinciding with the replica rolling restart (`08:32:02 UTC`) from a docs push (`d52368c`).

---

## 4. Known Caveats
- **Wind `≥55 mph`:** Covered by automated unit tests (`pytest` & `vitest`), though no live storm corridor reached `≥55 mph` during testing.
- **Trips `>925 mi` straight-line (no key):** Fall back from Valhalla truck costing to OSRM with a `65 mph` speed cap and a clear driver advisory to verify bridge heights and weight limits.
- **Open-Meteo free-tier quota:** Rapid bursts (`~15+` uncached trips inside 1 minute) can trigger a polite `429` retry countdown; single-trip usage stays well inside limits.
- **Physical mobile device:** Responsive layouts were verified via viewport emulation rather than a physical handset.
