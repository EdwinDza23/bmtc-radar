"""Validate and compile a Bengaluru Metro GTFS archive into normalized browser snapshots."""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import math
import os
import re
import shutil
import sys
import tempfile
import zipfile
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, TextIO

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ARCHIVE = ROOT / "public" / "data" / "metro-source.zip"
DEFAULT_STATUS_FILE = ROOT / "scripts" / "metro_status.json"
DEFAULT_OUT_DIR = ROOT / "public" / "data" / "metro"
GTFS_SOURCE_URL = "https://github.com/reclaimchennai/India_GTFS/blob/main/karnataka/bengaluru/metro.zip"

REQUIRED_FILES = {"routes.txt", "stops.txt", "trips.txt", "stop_times.txt"}
OPTIONAL_FILES = {
    "agency.txt",
    "calendar.txt",
    "calendar_dates.txt",
    "frequencies.txt",
    "transfers.txt",
    "fare_attributes.txt",
    "fare_rules.txt",
    "feed_info.txt",
    "shapes.txt",
    "translations.txt",
}
JOURNEY_ENABLED_STATUSES = {"OPERATIONAL", "PARTIALLY_OPERATIONAL"}
VISIBLE_STATUSES = {
    "OPERATIONAL",
    "PARTIALLY_OPERATIONAL",
    "UNDER_CONSTRUCTION",
    "APPROVED",
    "PLANNED",
    "PROPOSED",
    "TEMPORARILY_SUSPENDED",
}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65_536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def iter_rows(archive: zipfile.ZipFile, name: str):
    with archive.open(name) as raw:
        stream: TextIO = io.TextIOWrapper(raw, encoding="utf-8-sig", newline="")
        yield from csv.DictReader(stream)


def read_rows(archive: zipfile.ZipFile, names: set[str], name: str) -> list[dict[str, str]]:
    if name not in names:
        return []
    return list(iter_rows(archive, name))


def parse_gtfs_time_seconds(value: str) -> int | None:
    text = value.strip()
    if not text:
        return None
    parts = text.split(":")
    if len(parts) != 3:
        return None
    try:
        hours, minutes, seconds = int(parts[0]), int(parts[1]), int(parts[2])
    except ValueError:
        return None
    if minutes < 0 or minutes >= 60 or seconds < 0 or seconds >= 60 or hours < 0:
        return None
    return hours * 3600 + minutes * 60 + seconds


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6_371_000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    q = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return r * 2 * math.atan2(math.sqrt(q), math.sqrt(1 - q))


def polyline(points: list[tuple[float, float]]) -> str:
    output: list[str] = []
    prev_lat = prev_lon = 0
    for lat, lon in points:
        lat_i, lon_i = round(lat * 100_000), round(lon * 100_000)
        for delta in (lat_i - prev_lat, lon_i - prev_lon):
            value = ~(delta << 1) if delta < 0 else delta << 1
            while value >= 0x20:
                output.append(chr((0x20 | (value & 0x1F)) + 63))
                value >>= 5
            output.append(chr(value + 63))
        prev_lat, prev_lon = lat_i, lon_i
    return "".join(output)


def canonical_line_key(route_row: dict[str, str]) -> str:
    """Group GTFS routes representing the same physical line without hardcoding stations."""
    long_name = re.sub(r"\s+line$", "", route_row.get("route_long_name", "").strip(), flags=re.I)
    short_name = route_row.get("route_short_name", "").strip()
    route_id = route_row.get("route_id", "").strip()
    base = long_name or short_name or route_id
    slug = re.sub(r"[^a-z0-9]+", "_", base.casefold()).strip("_")
    return slug or route_id.casefold()


def load_status_manifest(status_path: Path | None) -> dict[str, Any]:
    if status_path is None or not status_path.is_file():
        return {"lines": {}}
    return json.loads(status_path.read_text(encoding="utf-8"))


def build(
    archive_path: Path, status_path: Path | None = DEFAULT_STATUS_FILE
) -> tuple[dict[str, Any], dict[str, str], dict[str, Any], dict[str, Any], dict[str, Any]]:
    status_manifest = load_status_manifest(status_path)
    verified_lines: dict[str, dict[str, Any]] = status_manifest.get("lines", {})
    warnings: list[str] = []
    errors: list[str] = []

    with zipfile.ZipFile(archive_path) as archive:
        corrupt = archive.testzip()
        if corrupt is not None:
            raise ValueError(f"Corrupt ZIP entry in Metro GTFS archive: {corrupt}")

        names = set(archive.namelist())
        missing_required = sorted(REQUIRED_FILES - names)
        if missing_required:
            raise ValueError("Metro GTFS archive is missing required files: " + ", ".join(missing_required))

        present_files = sorted(names & (REQUIRED_FILES | OPTIONAL_FILES))
        missing_optional = sorted(OPTIONAL_FILES - names)
        for opt in missing_optional:
            warnings.append(f"Optional GTFS file absent: {opt}")

        agencies_raw = read_rows(archive, names, "agency.txt")
        feed_info_raw = read_rows(archive, names, "feed_info.txt")
        routes_raw = read_rows(archive, names, "routes.txt")
        stops_raw = read_rows(archive, names, "stops.txt")
        trips_raw = read_rows(archive, names, "trips.txt")
        calendar_raw = read_rows(archive, names, "calendar.txt")
        calendar_dates_raw = read_rows(archive, names, "calendar_dates.txt")
        frequencies_raw = read_rows(archive, names, "frequencies.txt")
        transfers_raw = read_rows(archive, names, "transfers.txt")
        fare_attributes_raw = read_rows(archive, names, "fare_attributes.txt")
        fare_rules_raw = read_rows(archive, names, "fare_rules.txt")
        translations_raw = read_rows(archive, names, "translations.txt")
        shapes_raw = read_rows(archive, names, "shapes.txt")

        agencies = [
            {
                "id": row.get("agency_id", "").strip() or "default",
                "name": row.get("agency_name", "").strip(),
                "url": row.get("agency_url", "").strip(),
                "timezone": row.get("agency_timezone", "").strip() or "Asia/Kolkata",
                "lang": row.get("agency_lang", "").strip() or "en",
            }
            for row in agencies_raw
            if row.get("agency_name", "").strip()
        ]
        agency_ids = {a["id"] for a in agencies}

        feed_info = {}
        if feed_info_raw:
            fi = feed_info_raw[0]
            feed_info = {
                "publisherName": fi.get("feed_publisher_name", "").strip(),
                "publisherUrl": fi.get("feed_publisher_url", "").strip(),
                "lang": fi.get("feed_lang", "").strip(),
                "startDate": fi.get("feed_start_date", "").strip(),
                "endDate": fi.get("feed_end_date", "").strip(),
                "version": fi.get("feed_version", "").strip(),
                "contactUrl": fi.get("feed_contact_url", "").strip(),
            }

        # Translations indexed by (table_name, record_id) -> {lang: translation}
        translations: dict[tuple[str, str], dict[str, str]] = defaultdict(dict)
        for row in translations_raw:
            tbl = row.get("table_name", "").strip()
            rec_id = row.get("record_id", "").strip()
            lang = row.get("language", "").strip()
            text = row.get("translation", "").strip()
            if tbl and rec_id and lang and text:
                translations[(tbl, rec_id)][lang] = text

        # Parse & validate routes -> physical lines
        gtfs_routes: dict[str, dict[str, Any]] = {}
        lines_by_id: dict[str, dict[str, Any]] = {}
        for row in routes_raw:
            route_id = row.get("route_id", "").strip()
            if not route_id:
                errors.append("routes.txt contains a row with empty route_id")
                continue
            if route_id in gtfs_routes:
                errors.append(f"Duplicate route_id in routes.txt: {route_id}")
                continue
            agency_id = row.get("agency_id", "").strip()
            if agency_ids and agency_id and agency_id not in agency_ids:
                warnings.append(f"Route {route_id} references unknown agency_id {agency_id}")

            line_id = canonical_line_key(row)
            gtfs_routes[route_id] = {
                "routeId": route_id,
                "lineId": line_id,
                "shortName": row.get("route_short_name", "").strip() or route_id,
                "longName": row.get("route_long_name", "").strip() or route_id,
                "color": "#" + (row.get("route_color", "").strip().removeprefix("#") or "168567"),
                "textColor": "#" + (row.get("route_text_color", "").strip().removeprefix("#") or "FFFFFF"),
            }
            if line_id not in lines_by_id:
                verified = verified_lines.get(line_id)
                if verified:
                    status = verified["status"]
                    is_visible = status in VISIBLE_STATUSES
                    is_journey_enabled = status in JOURNEY_ENABLED_STATUSES
                    source = verified.get("source", "BMRCL Official")
                    source_url = verified.get("sourceUrl", "")
                    last_verified_at = verified.get("lastVerifiedAt", "")
                    operational_note = verified.get("operationalNote", "")
                else:
                    status = "DATA_UNAVAILABLE"
                    is_visible = False
                    is_journey_enabled = False
                    source = feed_info.get("publisherName") or "India GTFS"
                    source_url = GTFS_SOURCE_URL
                    last_verified_at = ""
                    operational_note = "Line status not yet verified against official BMRCL data."
                    warnings.append(f"Unverified line status for line '{line_id}' (route_id '{route_id}'); journey planning disabled.")

                lines_by_id[line_id] = {
                    "id": line_id,
                    "name": row.get("route_long_name", "").strip() or row.get("route_short_name", "").strip() or line_id,
                    "shortName": row.get("route_short_name", "").strip() or line_id,
                    "color": gtfs_routes[route_id]["color"],
                    "textColor": gtfs_routes[route_id]["textColor"],
                    "status": status,
                    "operationalNote": operational_note,
                    "gtfsRouteIds": [route_id],
                    "shapeIds": [],
                    "stationIds": [],
                    "directions": [],
                    "isVisible": is_visible,
                    "isJourneyEnabled": is_journey_enabled,
                    "source": source,
                    "sourceUrl": source_url,
                    "lastVerifiedAt": last_verified_at,
                }
            else:
                lines_by_id[line_id]["gtfsRouteIds"].append(route_id)

        if not gtfs_routes:
            raise ValueError("No valid routes found in routes.txt")

        # Parse & validate stops + parent stations
        raw_stops: dict[str, dict[str, Any]] = {}
        for row in stops_raw:
            stop_id = row.get("stop_id", "").strip()
            if not stop_id:
                errors.append("stops.txt contains a row with empty stop_id")
                continue
            if stop_id in raw_stops:
                errors.append(f"Duplicate stop_id in stops.txt: {stop_id}")
                continue
            try:
                lat = float(row.get("stop_lat", ""))
                lon = float(row.get("stop_lon", ""))
            except ValueError:
                errors.append(f"Invalid coordinates for stop {stop_id}")
                continue
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                errors.append(f"Out-of-range coordinates for stop {stop_id}: ({lat}, {lon})")
                continue
            if not (12.5 <= lat <= 13.4 and 77.2 <= lon <= 78.0):
                warnings.append(f"Stop {stop_id} coordinates ({lat}, {lon}) lie outside expected Bengaluru bounds")
            raw_stops[stop_id] = {
                "id": stop_id,
                "name": row.get("stop_name", "").strip() or stop_id,
                "desc": row.get("stop_desc", "").strip(),
                "lat": lat,
                "lon": lon,
                "zoneId": row.get("zone_id", "").strip(),
                "locationType": row.get("location_type", "").strip() or "0",
                "parentStation": row.get("parent_station", "").strip(),
            }

        for stop in raw_stops.values():
            parent_id = stop["parentStation"]
            if parent_id and parent_id not in raw_stops:
                errors.append(f"Stop {stop['id']} references missing parent_station {parent_id}")

        def physical_station_id(stop_id: str) -> str:
            stop = raw_stops[stop_id]
            return stop["parentStation"] if stop["parentStation"] in raw_stops else stop_id

        # Calendars
        calendars: dict[str, dict[str, Any]] = {}
        for row in calendar_raw:
            sid = row.get("service_id", "").strip()
            if not sid:
                continue
            calendars[sid] = {
                "serviceId": sid,
                "days": [
                    row.get(day, "0").strip() == "1"
                    for day in ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
                ],
                "startDate": row.get("start_date", "").strip(),
                "endDate": row.get("end_date", "").strip(),
            }

        calendar_dates: list[dict[str, Any]] = []
        exception_services: set[str] = set()
        for row in calendar_dates_raw:
            sid = row.get("service_id", "").strip()
            dt = row.get("date", "").strip()
            exc = row.get("exception_type", "").strip()
            if sid and dt and exc in {"1", "2"}:
                exception_services.add(sid)
                calendar_dates.append({"serviceId": sid, "date": dt, "exceptionType": int(exc)})

        valid_service_ids = set(calendars.keys()) | exception_services
        if not valid_service_ids:
            warnings.append("No active service calendars or calendar_dates found")

        # Shapes
        shape_points: dict[str, list[tuple[int, float, float]]] = defaultdict(list)
        for row in shapes_raw:
            sid = row.get("shape_id", "").strip()
            if not sid:
                continue
            try:
                seq = int(row.get("shape_pt_sequence", "0"))
                lat = float(row.get("shape_pt_lat", ""))
                lon = float(row.get("shape_pt_lon", ""))
            except ValueError:
                warnings.append(f"Invalid shape point in shape_id {sid}")
                continue
            if -90 <= lat <= 90 and -180 <= lon <= 180:
                shape_points[sid].append((seq, lat, lon))

        shapes: dict[str, str] = {}
        for sid, pts in shape_points.items():
            pts.sort(key=lambda item: item[0])
            coords = [(p[1], p[2]) for p in pts]
            if len(coords) >= 2:
                shapes[sid] = polyline(coords)

        # Trips
        trips: dict[str, dict[str, Any]] = {}
        for row in trips_raw:
            trip_id = row.get("trip_id", "").strip()
            route_id = row.get("route_id", "").strip()
            service_id = row.get("service_id", "").strip()
            shape_id = row.get("shape_id", "").strip()
            if not trip_id or route_id not in gtfs_routes:
                errors.append(f"Trip '{trip_id}' has missing or unknown route_id '{route_id}'")
                continue
            if valid_service_ids and service_id not in valid_service_ids:
                warnings.append(f"Trip {trip_id} references unknown service_id {service_id}")
            if shape_id and shape_id not in shapes:
                warnings.append(f"Trip {trip_id} references missing shape_id {shape_id}")
            trips[trip_id] = {
                "id": trip_id,
                "routeId": route_id,
                "lineId": gtfs_routes[route_id]["lineId"],
                "serviceId": service_id,
                "direction": row.get("direction_id", "").strip() or "0",
                "headsign": row.get("trip_headsign", "").strip(),
                "shapeId": shape_id,
            }

        # Stop times
        trip_stop_times: dict[str, list[tuple[int, str, int | None, int | None]]] = defaultdict(list)
        for row in iter_rows(archive, "stop_times.txt"):
            trip_id = row.get("trip_id", "").strip()
            stop_id = row.get("stop_id", "").strip()
            if trip_id not in trips:
                warnings.append(f"stop_times references unknown trip_id {trip_id}")
                continue
            if stop_id not in raw_stops:
                errors.append(f"stop_times for trip {trip_id} references unknown stop_id {stop_id}")
                continue
            try:
                seq = int(row.get("stop_sequence", "0"))
            except ValueError:
                errors.append(f"Invalid stop_sequence in trip {trip_id}")
                continue
            arr = parse_gtfs_time_seconds(row.get("arrival_time", ""))
            dep = parse_gtfs_time_seconds(row.get("departure_time", ""))
            trip_stop_times[trip_id].append((seq, stop_id, arr, dep))

        # Frequencies
        frequencies_by_trip: dict[str, list[dict[str, int]]] = defaultdict(list)
        for row in frequencies_raw:
            trip_id = row.get("trip_id", "").strip()
            if trip_id not in trips:
                warnings.append(f"frequencies.txt references unknown trip_id {trip_id}")
                continue
            start_s = parse_gtfs_time_seconds(row.get("start_time", ""))
            end_s = parse_gtfs_time_seconds(row.get("end_time", ""))
            try:
                headway = int(row.get("headway_secs", "0"))
                exact = int(row.get("exact_times", "0") or "0")
            except ValueError:
                warnings.append(f"Invalid frequency row for trip {trip_id}")
                continue
            if start_s is not None and end_s is not None and headway > 0:
                frequencies_by_trip[trip_id].append(
                    {"startSec": start_s, "endSec": end_s, "headwaySecs": headway, "exactTimes": exact}
                )

        # Normalize patterns & compact trips
        patterns_by_key: dict[tuple[str, str, str, tuple[str, ...]], dict[str, Any]] = {}
        compact_trips: list[dict[str, Any]] = []
        station_lines: dict[str, set[str]] = defaultdict(set)
        station_platforms: dict[str, set[str]] = defaultdict(set)
        line_directions: dict[str, dict[str, dict[str, Any]]] = defaultdict(dict)

        for trip_id, meta in trips.items():
            calls = trip_stop_times.get(trip_id)
            if not calls:
                warnings.append(f"Trip {trip_id} has no stop_times")
                continue
            calls.sort(key=lambda item: item[0])
            phys_stop_ids = tuple(physical_station_id(stop_id) for _, stop_id, _, _ in calls)
            for _, raw_sid, _, _ in calls:
                phys_id = physical_station_id(raw_sid)
                station_lines[phys_id].add(meta["lineId"])
                station_platforms[phys_id].add(raw_sid)

            key = (meta["lineId"], meta["direction"], meta["shapeId"], phys_stop_ids)
            pattern = patterns_by_key.get(key)
            if pattern is None:
                pattern = {
                    "id": f"{meta['lineId']}-d{meta['direction']}-p{len(patterns_by_key)}",
                    "lineId": meta["lineId"],
                    "routeId": meta["routeId"],
                    "direction": meta["direction"],
                    "headsign": meta["headsign"],
                    "shapeId": meta["shapeId"],
                    "stationIds": list(phys_stop_ids),
                }
                patterns_by_key[key] = pattern
                line = lines_by_id[meta["lineId"]]
                if meta["shapeId"] and meta["shapeId"] not in line["shapeIds"]:
                    line["shapeIds"].append(meta["shapeId"])
                dir_key = meta["direction"]
                if dir_key not in line_directions[meta["lineId"]]:
                    line_directions[meta["lineId"]][dir_key] = {
                        "direction": dir_key,
                        "headsign": meta["headsign"],
                        "shapeId": meta["shapeId"],
                        "stationIds": list(phys_stop_ids),
                    }

            compact_trips.append(
                {
                    "id": trip_id,
                    "patternId": pattern["id"],
                    "lineId": meta["lineId"],
                    "serviceId": meta["serviceId"],
                    "times": [[arr, dep] for _, _, arr, dep in calls],
                    **({"frequencies": frequencies_by_trip[trip_id]} if trip_id in frequencies_by_trip else {}),
                }
            )

        # Build physical stations (exclude child platforms from top-level user-facing list)
        stations: dict[str, dict[str, Any]] = {}
        for stop_id, stop in raw_stops.items():
            if stop["parentStation"]:
                continue
            line_ids = sorted(station_lines.get(stop_id, set()))
            platforms = sorted(station_platforms.get(stop_id, {stop_id}))
            line_statuses = [lines_by_id[lid]["status"] for lid in line_ids if lid in lines_by_id]
            any_visible = any(lines_by_id[lid]["isVisible"] for lid in line_ids if lid in lines_by_id)
            any_enabled = any(lines_by_id[lid]["isJourneyEnabled"] for lid in line_ids if lid in lines_by_id)

            # Determine station status from associated lines
            if not line_ids:
                st_status = "DATA_UNAVAILABLE"
            elif "OPERATIONAL" in line_statuses:
                st_status = "OPERATIONAL"
            elif "PARTIALLY_OPERATIONAL" in line_statuses:
                st_status = "PARTIALLY_OPERATIONAL"
            else:
                st_status = line_statuses[0]

            station_sources = [lines_by_id[lid]["lastVerifiedAt"] for lid in line_ids if lines_by_id[lid]["lastVerifiedAt"]]
            zone_id = stop["zoneId"]
            if not zone_id:
                for p_id in platforms:
                    if raw_stops.get(p_id, {}).get("zoneId"):
                        zone_id = raw_stops[p_id]["zoneId"]
                        break

            stations[stop_id] = {
                "id": stop_id,
                "name": stop["name"],
                "lat": stop["lat"],
                "lon": stop["lon"],
                "zoneId": zone_id or stop_id,
                "platformStopIds": platforms,
                "lineIds": line_ids,
                "isInterchange": len(line_ids) > 1 or len(platforms) > 1,
                "status": st_status,
                "isVisible": any_visible,
                "isJourneyEnabled": any_enabled,
                "translations": translations.get(("stops", stop_id), {}),
                "source": "BMRCL Official / India GTFS" if station_sources else "India GTFS",
                "lastVerifiedAt": max(station_sources) if station_sources else "",
            }

        # Detect potential ungrouped duplicates (name collisions or < 50m)
        seen_names: dict[str, str] = {}
        station_list = list(stations.values())
        for idx, st in enumerate(station_list):
            norm = st["name"].casefold()
            if norm in seen_names:
                warnings.append(f"Duplicate physical station name '{st['name']}': {seen_names[norm]} and {st['id']}")
            seen_names[norm] = st["id"]
            for other in station_list[idx + 1 :]:
                if haversine_meters(st["lat"], st["lon"], other["lat"], other["lon"]) < 50:
                    warnings.append(f"Stations {st['id']} and {other['id']} are <50m apart without parent_station")

        # Line segments & stationIds per line
        segments: list[dict[str, Any]] = []
        for line_id, line in lines_by_id.items():
            dirs = sorted(line_directions.get(line_id, {}).values(), key=lambda d: d["direction"])
            line["directions"] = dirs
            if dirs:
                line["stationIds"] = dirs[0]["stationIds"]
                segments.append(
                    {
                        "id": f"{line_id}-main",
                        "lineId": line_id,
                        "startStationId": dirs[0]["stationIds"][0],
                        "endStationId": dirs[0]["stationIds"][-1],
                        "stationIds": dirs[0]["stationIds"],
                        "shapeIds": line["shapeIds"],
                        "status": line["status"],
                        "isVisible": line["isVisible"],
                        "isJourneyEnabled": line["isJourneyEnabled"],
                        "source": line["source"],
                        "sourceUrl": line["sourceUrl"],
                        "lastVerifiedAt": line["lastVerifiedAt"],
                    }
                )

        # Transfers
        transfers: list[dict[str, Any]] = []
        for row in transfers_raw:
            from_raw = row.get("from_stop_id", "").strip()
            to_raw = row.get("to_stop_id", "").strip()
            if from_raw not in raw_stops or to_raw not in raw_stops:
                warnings.append(f"transfers.txt references unknown stop ({from_raw} -> {to_raw})")
                continue
            try:
                transfer_type = int(row.get("transfer_type", "0") or "0")
                min_time = int(row.get("min_transfer_time", "0") or "0")
            except ValueError:
                warnings.append(f"Invalid transfer timing for {from_raw} -> {to_raw}")
                continue
            transfers.append(
                {
                    "fromStopId": from_raw,
                    "toStopId": to_raw,
                    "fromStationId": physical_station_id(from_raw),
                    "toStationId": physical_station_id(to_raw),
                    "transferType": transfer_type,
                    "minTransferTimeSec": min_time,
                }
            )

        # Fares (raw GTFS normalized)
        fare_attributes: dict[str, dict[str, Any]] = {}
        for row in fare_attributes_raw:
            fid = row.get("fare_id", "").strip()
            if not fid:
                continue
            try:
                price = float(row.get("price", ""))
            except ValueError:
                errors.append(f"Invalid fare price for fare_id {fid}")
                continue
            if price < 0:
                errors.append(f"Negative fare price for fare_id {fid}")
                continue
            fare_attributes[fid] = {
                "id": fid,
                "price": price,
                "currency": row.get("currency_type", "").strip() or "INR",
                "paymentMethod": int(row.get("payment_method", "1") or "1"),
                "transfers": row.get("transfers", "").strip(),
                "agencyId": row.get("agency_id", "").strip(),
            }

        known_zones = {s["zoneId"] for s in stations.values() if s["zoneId"]}
        fare_matrix: dict[str, dict[str, str]] = defaultdict(dict)
        fare_rule_count = 0
        for row in fare_rules_raw:
            fid = row.get("fare_id", "").strip()
            orig = row.get("origin_id", "").strip()
            dest = row.get("destination_id", "").strip()
            if fid not in fare_attributes:
                errors.append(f"fare_rules references unknown fare_id {fid}")
                continue
            if orig not in known_zones or dest not in known_zones:
                warnings.append(f"fare_rules references unknown zone ({orig} -> {dest})")
                continue
            fare_matrix[orig][dest] = fid
            fare_rule_count += 1

    if errors:
        raise ValueError("Metro GTFS validation failed:\n- " + "\n- ".join(errors[:20]))

    archive_sha = sha256_file(archive_path)
    built_at = datetime.now(timezone.utc).isoformat(timespec="seconds")

    validation = {
        "valid": True,
        "archiveSha256": archive_sha,
        "presentFiles": present_files,
        "missingOptionalFiles": missing_optional,
        "warningCount": len(warnings),
        "warnings": warnings,
        "errorCount": 0,
    }

    network_json = {
        "schema": 1,
        "mode": "metro",
        "builtAt": built_at,
        "source": GTFS_SOURCE_URL,
        "sourceSha256": archive_sha,
        "feedInfo": feed_info,
        "agencies": agencies,
        "lines": sorted(lines_by_id.values(), key=lambda l: l["id"]),
        "segments": segments,
        "stations": sorted(stations.values(), key=lambda s: s["name"].casefold()),
        "transfers": transfers,
        "calendars": sorted(calendars.values(), key=lambda c: c["serviceId"]),
        "calendarDates": calendar_dates,
        "counts": {
            "lines": len(lines_by_id),
            "segments": len(segments),
            "stations": len(stations),
            "interchangeStations": sum(1 for s in stations.values() if s["isInterchange"]),
            "rawStops": len(raw_stops),
            "patterns": len(patterns_by_key),
            "trips": len(compact_trips),
            "shapes": len(shapes),
            "transfers": len(transfers),
            "fareAttributes": len(fare_attributes),
            "fareRules": fare_rule_count,
        },
        "validation": {
            "warningCount": len(warnings),
            "presentFiles": present_files,
            "missingOptionalFiles": missing_optional,
        },
    }

    schedules_json = {
        "schema": 1,
        "builtAt": built_at,
        "sourceSha256": archive_sha,
        "patterns": list(patterns_by_key.values()),
        "trips": compact_trips,
    }

    fares_gtfs_json = {
        "schema": 1,
        "builtAt": built_at,
        "source": GTFS_SOURCE_URL,
        "sourceSha256": archive_sha,
        "feedVersion": feed_info.get("version", ""),
        "attributes": fare_attributes,
        "rulesMatrix": {k: dict(v) for k, v in sorted(fare_matrix.items())},
        "ruleCount": fare_rule_count,
    }

    return network_json, shapes, schedules_json, fares_gtfs_json, validation


def write_atomic(out_dir: Path, payloads: dict[str, Any]) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=".staging-metro-", dir=out_dir))
    try:
        for filename, data in payloads.items():
            target = staging / filename
            target.write_text(
                json.dumps(data, ensure_ascii=False, separators=(",", ":")),
                encoding="utf-8",
            )
            # Re-parse written JSON as a sanity check before promoting.
            json.loads(target.read_text(encoding="utf-8"))

        for filename in payloads:
            os.replace(staging / filename, out_dir / filename)
    finally:
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", nargs="?", type=Path, default=DEFAULT_ARCHIVE)
    parser.add_argument("--status-file", type=Path, default=DEFAULT_STATUS_FILE)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    args = parser.parse_args()

    if not args.archive.is_file():
        print(f"Metro GTFS archive not found: {args.archive}", file=sys.stderr)
        return 2

    try:
        network_json, shapes_json, schedules_json, fares_gtfs_json, validation = build(
            args.archive, args.status_file
        )
    except Exception as exc:
        print(f"Metro GTFS import aborted: {exc}", file=sys.stderr)
        return 1

    write_atomic(
        args.out_dir,
        {
            "network.json": network_json,
            "shapes.json": shapes_json,
            "schedules.json": schedules_json,
            "fares-gtfs.json": fares_gtfs_json,
            "validation-report.json": validation,
        },
    )
    print("Imported Metro GTFS data:")
    print(json.dumps(network_json["counts"], indent=2))
    print(f"Warnings: {validation['warningCount']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
