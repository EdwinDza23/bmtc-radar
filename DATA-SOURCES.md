# Data sources and attribution

## BMTC static network

The bundled routes, stop points, stop sequences, and route shapes are derived from the Bengaluru feed maintained in [reclaimchennai/India_GTFS](https://github.com/reclaimchennai/India_GTFS/tree/main/karnataka/bengaluru). That feed lists an ODbL 1.0 licence and cites [Vonter/bmtc-gtfs](https://github.com/Vonter/bmtc-gtfs) together with additional routes available in the Namma BMTC app. Keep the attribution and ODbL terms with redistributed derived database contents.

The feed snapshot used to create this project lists 5,359 routes, 10,165 stops, and 76,675 trips. These counts describe the downloaded snapshot; they are not a service guarantee. The source maintainers note that routes and timings can be incomplete or inaccurate.

## Live positions

Vehicle positions are fetched from the community GTFS-Realtime endpoint at `https://maps.reclaim.city/bengaluru/rt/vehicle_positions.pb`. This is not a BMTC-operated endpoint. Feed timestamps and report age are displayed so a visitor can see when the data was refreshed.

The map refreshes the feed every 20 seconds while the tab is visible. Where the feed reports a vehicle speed, the map advances that marker for up to 18 seconds between position reports. When speed is absent, it estimates speed and direction from consecutive reports. This makes marker motion easier to follow; positions between reports are estimates, not additional BMTC GPS fixes. The map groups stop points at city scale and reveals individual stop names as you zoom in.

## BMTC 2.0 and community alternatives

The [official Namma BMTC 2.0 app](https://play.google.com/store/apps/details?id=com.bmtc.bmtcavls.two) is a product reference for live tracking and source-to-destination journey planning. Its official app listing describes live bus tracking, timetables, and a journey planner.

For data, this app uses the community-hosted GTFS-Realtime feed above and the static [India GTFS Bengaluru feed](https://github.com/reclaimchennai/India_GTFS/tree/main/karnataka/bengaluru). The community project [Vonter/open-bmtc-2.0](https://github.com/Vonter/open-bmtc-2.0) documents reverse-engineered Namma BMTC 2.0 APIs, and [bengawalk/kia-live-serverside](https://github.com/bengawalk/kia-live-serverside) shows a BMTC-backed semi-live feed pipeline. These are community references, not BMTC-supported public API guarantees; BmtcRadar does not call the reverse-engineered BMTC endpoints directly.

## Base map

The visual basemap is provided by CARTO using OpenStreetMap data. The MapLibre attribution control stays visible on the map.

## Namma Metro network and status

Operational Bengaluru Metro lines, stations, interchanges, and shapes are imported from the `india_gtfs` Bengaluru Metro feed (`karnataka/bengaluru/metro.zip`) and validated against `scripts/metro_status.json` (`BMRCL Official`). Planned and future corridors (`public/data/metro/planned-network.json`) are stored separately from GTFS operational data and carry source attribution and verification dates without fabricated coordinates, station counts, or opening dates.

Station-to-station Metro base fare slabs (`public/data/metro/fares-gtfs.json`) are combined with versioned ticketing policies in `public/data/metro/fares.json` verified against [BMRCL Official Tickets](https://english.bmrc.co.in/tickets/). Displayed Metro fares are estimates and TrainRadar does not issue Metro tickets.
