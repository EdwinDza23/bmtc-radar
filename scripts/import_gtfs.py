"""Build a compact browser snapshot from a BMTC GTFS schedule archive."""

from __future__ import annotations

import argparse
import csv
import io
import json
import re
import sys
import zipfile
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, TextIO

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ARCHIVE = ROOT / "public" / "data" / "bmtc-source.zip"
DATA_DIR = ROOT / "public" / "data"
PATTERN_BUCKETS = 32
SOURCE = "https://github.com/reclaimchennai/India_GTFS/tree/main/karnataka/bengaluru"


def iter_rows(archive: zipfile.ZipFile, name: str):
    with archive.open(name) as raw:
        stream: TextIO = io.TextIOWrapper(raw, encoding="utf-8-sig", newline="")
        yield from csv.DictReader(stream)


def rows(archive: zipfile.ZipFile, name: str) -> list[dict[str, str]]:
    return list(iter_rows(archive, name))


def polyline(points: list[tuple[float, float]]) -> str:
    """Encode (latitude, longitude) points using Google's polyline format."""
    output: list[str] = []
    previous_lat = previous_lon = 0
    for lat, lon in points:
        latitude, longitude = round(lat * 100_000), round(lon * 100_000)
        for delta in (latitude - previous_lat, longitude - previous_lon):
            value = ~(delta << 1) if delta < 0 else delta << 1
            while value >= 0x20:
                output.append(chr((0x20 | (value & 0x1F)) + 63))
                value >>= 5
            output.append(chr(value + 63))
        previous_lat, previous_lon = latitude, longitude
    return "".join(output)


def simplify(points: list[tuple[float, float]], limit: int = 850) -> list[tuple[float, float]]:
    if len(points) <= limit:
        return points
    stride = (len(points) - 1) / (limit - 1)
    selected = [points[round(index * stride)] for index in range(limit)]
    return list(dict.fromkeys(selected))


def natural_key(value: str) -> tuple[Any, ...]:
    return tuple(int(part) if part.isdigit() else part.casefold() for part in re.split(r"(\d+)", value))


def pattern_bucket(route_id: str) -> int:
    return sum((index + 1) * ord(character) for index, character in enumerate(route_id)) % PATTERN_BUCKETS


def build(archive_path: Path) -> tuple[dict[str, Any], dict[str, str], list[list[dict[str, Any]]]]:
    with zipfile.ZipFile(archive_path) as archive:
        names = set(archive.namelist())
        needed = {"routes.txt", "trips.txt", "stops.txt", "stop_times.txt", "shapes.txt"}
        missing = sorted(needed - names)
        if missing:
            raise ValueError("GTFS archive is missing: " + ", ".join(missing))

        route_rows = rows(archive, "routes.txt")
        stop_rows = rows(archive, "stops.txt")
        trip_rows = rows(archive, "trips.txt")
        routes: dict[str, dict[str, Any]] = {}
        for row in route_rows:
            route_id = row.get("route_id", "").strip()
            if not route_id:
                continue
            number = row.get("route_short_name", "").strip()
            name = row.get("route_long_name", "").strip()
            routes[route_id] = {
                "id": route_id,
                "number": number or name or route_id,
                "name": name,
                "color": row.get("route_color", "").strip().removeprefix("#") or "158263",
                "patterns": [],
            }

        stops: dict[str, dict[str, Any]] = {}
        for row in stop_rows:
            stop_id = row.get("stop_id", "").strip()
            try:
                lat = float(row.get("stop_lat", ""))
                lon = float(row.get("stop_lon", ""))
            except ValueError:
                continue
            if not stop_id or not (-90 <= lat <= 90 and -180 <= lon <= 180):
                continue
            stops[stop_id] = {
                "id": stop_id,
                "name": row.get("stop_name", "").strip() or stop_id,
                "lat": lat,
                "lon": lon,
                "routes": [],
            }

        trips: dict[str, dict[str, str]] = {}
        for row in trip_rows:
            trip_id = row.get("trip_id", "").strip()
            route_id = row.get("route_id", "").strip()
            if trip_id and route_id in routes:
                trips[trip_id] = {
                    "route": route_id,
                    "direction": row.get("direction_id", "").strip() or "0",
                    "shape": row.get("shape_id", "").strip(),
                    "headsign": row.get("trip_headsign", "").strip(),
                }

        # Keep only stop IDs and sequence numbers while reading the large file.
        trip_stops: dict[str, list[tuple[int, str]]] = defaultdict(list)
        for row in iter_rows(archive, "stop_times.txt"):
            trip_id = row.get("trip_id", "").strip()
            stop_id = row.get("stop_id", "").strip()
            if trip_id in trips and stop_id in stops:
                try:
                    sequence = int(row.get("stop_sequence", "0"))
                except ValueError:
                    sequence = 0
                trip_stops[trip_id].append((sequence, stop_id))

        pattern_index: dict[tuple[str, str, str, tuple[str, ...]], dict[str, Any]] = {}
        for trip_id, meta in trips.items():
            calls = trip_stops.get(trip_id)
            if not calls:
                continue
            stop_ids = tuple(stop_id for _, stop_id in sorted(calls))
            key = (meta["route"], meta["direction"], meta["shape"], stop_ids)
            if key in pattern_index:
                continue
            pattern_id = f"p{len(pattern_index)}"
            pattern = {
                "id": pattern_id,
                "routeId": meta["route"],
                "direction": meta["direction"],
                "headsign": meta["headsign"],
                "shapeId": meta["shape"],
                "stopIds": list(stop_ids),
            }
            pattern_index[key] = pattern
            routes[meta["route"]]["patterns"].append(pattern_id)
            for stop_id in stop_ids:
                stop_routes = stops[stop_id]["routes"]
                if meta["route"] not in stop_routes:
                    stop_routes.append(meta["route"])

        used_shapes = {
            pattern["shapeId"]
            for pattern in pattern_index.values()
            if pattern["shapeId"]
        }
        shape_points: dict[str, list[tuple[int, float, float]]] = defaultdict(list)
        for row in iter_rows(archive, "shapes.txt"):
            shape_id = row.get("shape_id", "").strip()
            if shape_id not in used_shapes:
                continue
            try:
                sequence = int(row.get("shape_pt_sequence", "0"))
                lat = float(row.get("shape_pt_lat", ""))
                lon = float(row.get("shape_pt_lon", ""))
            except ValueError:
                continue
            shape_points[shape_id].append((sequence, lat, lon))

    routes = routes
    shapes: dict[str, str] = {}
    for shape_id, points in shape_points.items():
        points.sort(key=lambda point: point[0])
        coordinates = [(point[1], point[2]) for point in points]
        if len(coordinates) >= 2:
            shapes[shape_id] = polyline(simplify(coordinates))

    patterns = list(pattern_index.values())
    pattern_buckets: list[list[dict[str, Any]]] = [[] for _ in range(PATTERN_BUCKETS)]
    for pattern in patterns:
        pattern_buckets[pattern_bucket(pattern["routeId"])].append(pattern)
    for route in routes.values():
        route["patternCount"] = len(route.pop("patterns"))
        route["patternBucket"] = pattern_bucket(route["id"])
    for stop in stops.values():
        stop["routes"].sort(key=lambda route_id: natural_key(routes[route_id]["number"]))

    network = {
        "schema": 1,
        "builtAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": SOURCE,
        "license": "ODbL-1.0",
        "routes": sorted(routes.values(), key=lambda route: natural_key(route["number"])),
        "stops": sorted(stops.values(), key=lambda stop: natural_key(stop["name"])),
        "counts": {
            "routes": len(routes),
            "stops": len(stops),
            "patterns": len(patterns),
            "shapes": len(shapes),
        },
    }
    return network, shapes, pattern_buckets


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", nargs="?", type=Path, default=DEFAULT_ARCHIVE)
    args = parser.parse_args()
    if not args.archive.is_file():
        print(f"GTFS archive not found: {args.archive}", file=sys.stderr)
        return 2

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    network, shapes, pattern_buckets = build(args.archive)
    (DATA_DIR / "network.json").write_text(
        json.dumps(network, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    (DATA_DIR / "shapes.json").write_text(
        json.dumps(shapes, separators=(",", ":")), encoding="utf-8"
    )
    pattern_dir = DATA_DIR / "patterns"
    pattern_dir.mkdir(exist_ok=True)
    for bucket, patterns in enumerate(pattern_buckets):
        (pattern_dir / f"{bucket:02d}.json").write_text(
            json.dumps(patterns, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
        )
    print("Imported BMTC GTFS data:")
    print(json.dumps(network["counts"], indent=2))
    print(f"Wrote network and shapes, plus {len(pattern_buckets)} route-pattern shards.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
