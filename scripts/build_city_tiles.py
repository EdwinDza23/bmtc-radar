# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy", "pyarrow", "rasterio", "shapely"]
# ///
"""Builds public/data/city/: real buildings, trees and roads, one file per z16 tile.

Covers the open Metro lines and the part of the city where most BMTC routes run.

Run with `uv run scripts/build_city_tiles.py`. Sources and licences are listed in DATA-SOURCES.md.

Tile layout, little endian (coordinates are 1/16384 of a tile, x east and y south):
  uint32 version, buildings, vertices, trees, roads, road points
  int16  vertex x, y   [vertices * 2]
  int16  tree x, y     [trees * 2]
  int16  road x, y     [road points * 2]   may lie outside the tile; ends that meet are identical
  uint8  vertex count  [buildings]
  uint8  height, 0.5 m [buildings]
  uint8  kind          [buildings]   index into KINDS
  uint8  height, 0.2 m [trees]
  uint8  point count   [roads]
  uint8  class         [roads]       index into ROAD_CLASSES
  uint8  flags         [roads]       1 one-way along its points, 2 bridge, 4 tunnel, 8 slip road
  uint8  width, 0.25 m [roads]       0 where it is not mapped
"""

import http.client
import io
import json
import math
import os
import shutil
import ssl
import struct
import tempfile
import threading
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq
import rasterio
import shapely
from rasterio.features import rasterize
from rasterio.transform import from_bounds as transform_from_bounds
from rasterio.warp import reproject, transform_bounds
from rasterio.windows import from_bounds as window_from_bounds
from shapely.geometry import LineString
from shapely.ops import substring

ROOT = Path(__file__).resolve().parent.parent
METRO = ROOT / "public/data/metro"
OUT = ROOT / "public/data/city"
CACHE = Path(tempfile.gettempdir()) / "bmtcradar-city"
BUILD = CACHE / "tiles"

OVERTURE = (
    "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/release/2026-12-16.0/theme=buildings/"
    "type=building/part-00282-86eb9b29-072c-5801-a4f0-334cf511b0a6-c000.zstd.parquet"
)
ROADS = (
    "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/release/2026-12-16.0/theme=transportation/"
    "type=segment/part-00098-6bec2acd-94c5-5d6c-827d-a54032afe7a2-c000.zstd.parquet"
)
HEIGHTS_BUCKET = "open-buildings-temporal-data"
HEIGHTS_PREFIX = "v1/geotiffs/3bae4_2023_06_30/"
CANOPY = (
    "https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3/chm/{}.tif"
)

WORKERS = 6
ZOOM = 16
UNITS = 16384
REACH_M = 800
# BMTC: tiles that at least this many route shapes pass within TILE_REACH_M of
BUS_MIN_SHAPES = 25
BUS_TILE_REACH_M = 120
BUS_REACH_M = 220
# No wall comes closer to the middle of a road, even where a footprint juts into it
ROAD_CLEAR_M = 3.4
DECK_CLEAR_M = 6.0
STATION_CLEAR_M = 10.5
STATION_HALF_LENGTH_M = 72
MERCATOR_HALF = 20037508.342789244
TILE_M = 2 * MERCATOR_HALF / 2**ZOOM  # Mercator metres; ground metres are TILE_M * GROUND
GROUND = math.cos(math.radians(12.97))
ROAD_CLASSES = [
    "motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street",
]
# Usual carriageway width where none is mapped, as in src/features/city/city-roads.ts
TWO_WAY_WIDTH_M = [14, 13, 12, 10.5, 9, 7, 6, 4.5]
ONE_WAY_WIDTH_M = [10.5, 10, 9.5, 8.5, 7.5, 5.5, 5, 4]
KINDS = ["unknown", "residential", "commercial", "industrial", "civic"]
KIND_OF = {
    "residential": 1, "house": 1, "apartments": 1, "detached": 1, "dormitory": 1, "terrace": 1,
    "commercial": 2, "retail": 2, "office": 2, "hotel": 2, "supermarket": 2, "kiosk": 2,
    "industrial": 3, "warehouse": 3, "hangar": 3, "garage": 3, "garages": 3, "shed": 3, "roof": 3,
    "education": 4, "medical": 4, "religious": 4, "civic": 4, "entertainment": 4, "school": 4,
    "college": 4, "university": 4, "hospital": 4, "temple": 4, "church": 4, "mosque": 4,
    "public": 4, "government": 4, "stadium": 4,
}

# The system trust store, so that a verified connection also works behind a local TLS proxy
TLS = ssl.create_default_context()


connections = threading.local()


def http_get(url, headers=None, method="GET"):
    """Keeps one connection per host open: connecting takes longer than most of the reads."""
    host, _, path = url.removeprefix("https://").partition("/")
    for attempt in range(4):
        connection = connections.__dict__.setdefault(
            host, http.client.HTTPSConnection(host, context=TLS, timeout=40)
        )
        try:
            connection.request(method, "/" + path, headers=headers or {})
            response = connection.getresponse()
            body = response.read()
            if response.status >= 300:
                raise OSError(f"{response.status} for {url}")
            return response.headers if method == "HEAD" else body
        except (OSError, http.client.HTTPException):
            connection.close()
            if attempt == 3:
                raise


class RangeFile(io.RawIOBase):
    """A remote file read in cached blocks, so only the parts covering the city are downloaded."""

    def __init__(self, url, block):
        self.url, self.block, self.pos, self.blocks = url, block, 0, {}
        self.length = int(http_get(url, method="HEAD")["Content-Length"])

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        self.pos = offset + (0, self.pos, self.length)[whence]
        return self.pos

    def read(self, count=-1):
        if count is None or count < 0:
            count = self.length - self.pos
        parts = []
        while count > 0 and self.pos < self.length:
            index, skip = divmod(self.pos, self.block)
            if index not in self.blocks:
                self.blocks[index] = self.fetch(index)
            part = self.blocks[index][skip : skip + count]
            parts.append(part)
            self.pos += len(part)
            count -= len(part)
        return b"".join(parts)

    def fetch(self, index):
        cached = CACHE / "blocks" / f"{self.url.rsplit('/', 1)[1]}-{self.block}-{index}"
        if cached.exists():
            return cached.read_bytes()
        start = index * self.block
        end = min(self.length, start + self.block) - 1
        data = http_get(self.url, {"Range": f"bytes={start}-{end}"})
        if len(data) != end - start + 1:
            raise OSError(f"Short read from {self.url}")
        partial = cached.with_name(f"{cached.name}.{os.getpid()}.{threading.get_ident()}")
        partial.write_bytes(data)
        os.replace(partial, cached)
        return data

    def readinto(self, buffer):
        data = self.read(len(buffer))
        buffer[: len(data)] = data
        return len(data)


def open_raster(url):
    name = url.rsplit("/", 1)[1]

    def opener(path, mode="rb", **_):
        if not path.endswith(name):
            raise FileNotFoundError(path)  # GDAL also looks for side files that do not exist
        return RangeFile(url, 1 << 17)

    return rasterio.open(name, opener=opener)


def to_mercator(lon, lat):
    lon, lat = np.asarray(lon, float), np.asarray(lat, float)
    x = lon / 180 * MERCATOR_HALF
    y = np.arcsinh(np.tan(np.radians(lat))) / math.pi * MERCATOR_HALF
    return x, y


def tile_bounds(tx, ty):
    left = -MERCATOR_HALF + tx * TILE_M
    top = MERCATOR_HALF - ty * TILE_M
    return left, top - TILE_M, left + TILE_M, top


def decode_polyline(text):
    points, index, lat, lon = [], 0, 0, 0
    while index < len(text):
        deltas = []
        for _ in range(2):
            shift = result = 0
            while True:
                byte = ord(text[index]) - 63
                index += 1
                result |= (byte & 31) << shift
                shift += 5
                if byte < 32:
                    break
            deltas.append(~(result >> 1) if result & 1 else result >> 1)
        lat += deltas[0]
        lon += deltas[1]
        points.append((lon / 1e5, lat / 1e5))
    return points


def read_corridors():
    """Every open line, and the space its viaducts and stations take up above ground."""
    network = json.loads((METRO / "network.json").read_text(encoding="utf8"))
    shapes = json.loads((METRO / "shapes.json").read_text(encoding="utf8"))
    infrastructure = json.loads((METRO / "infrastructure.json").read_text(encoding="utf8"))
    stations = {s["id"]: s for s in network["stations"]}
    underground = {
        (c["lineId"], s["stationId"])
        for c in infrastructure["corridors"]
        for s in c.get("stations", [])
        if s.get("infrastructureType") == "underground"
    }
    lines, blocked = [], []
    for line in network["lines"]:
        direction = line["directions"][0]
        points = decode_polyline(shapes[direction["shapeId"]])
        track = LineString(np.column_stack(to_mercator(*zip(*points))))
        lines.append(track)
        stops = []
        for station_id in direction["stationIds"]:
            station = stations[station_id]
            at = track.project(shapely.Point(to_mercator(station["lon"], station["lat"])))
            stops.append((at, (line["id"], station_id) in underground))
        ends = [(0, stops[0][1]), *stops, (track.length, stops[-1][1])]
        for (start, start_below), (end, end_below) in zip(ends, ends[1:]):
            if end > start and not (start_below and end_below):
                blocked.append(substring(track, start, end).buffer(DECK_CLEAR_M / GROUND))
        half = STATION_HALF_LENGTH_M / GROUND
        blocked += [
            substring(track, at - half, at + half).buffer(STATION_CLEAR_M / GROUND, cap_style="flat")
            for at, below in stops
            if not below
        ]
    return shapely.union_all(lines), shapely.union_all(blocked)


def read_bus_roads():
    """Points along every road that a BMTC route uses, and the tiles that many routes share."""
    shapes = json.loads((ROOT / "public/data/shapes.json").read_text(encoding="utf8"))
    spots, shapes_near = set(), defaultdict(int)
    reach = BUS_TILE_REACH_M / GROUND
    for text in shapes.values():
        points = decode_polyline(text)
        x, y = to_mercator(*zip(*points))
        steps = np.maximum(1, np.ceil(np.hypot(np.diff(x), np.diff(y)) / 40).astype(int))
        at = np.concatenate([[0], *(i + np.arange(1, n + 1) / n for i, n in enumerate(steps))])
        x, y = np.interp(at, range(len(x)), x), np.interp(at, range(len(y)), y)
        # Hundreds of routes share a road; one spot every 40 m is enough to know what is near it
        spots.update(zip((x // 40).astype(int).tolist(), (y // 40).astype(int).tolist()))
        seen = set()
        for dx in (-reach, 0, reach):
            for dy in (-reach, 0, reach):
                tx = ((x + dx + MERCATOR_HALF) // TILE_M).astype(int)
                ty = ((MERCATOR_HALF - y - dy) // TILE_M).astype(int)
                seen.update(zip(tx.tolist(), ty.tolist()))
        for tile in seen:
            shapes_near[tile] += 1
    return (
        shapely.points(np.array(sorted(spots)) * 40.0 + 20),
        {tile for tile, count in shapes_near.items() if count >= BUS_MIN_SHAPES},
    )


def read_overture(url, name, columns, bounds):
    west, south, east, north = bounds
    cached = CACHE / f"{name}-{west:.3f}-{south:.3f}-{east:.3f}-{north:.3f}.parquet"
    if cached.exists():
        return pq.read_table(cached)
    head = pq.ParquetFile(RangeFile(url, 1 << 20))
    meta = head.metadata
    paths = [meta.schema.column(i).path for i in range(meta.num_columns)]

    def overlaps(group):
        stat = lambda name: meta.row_group(group).column(paths.index(f"bbox.{name}")).statistics
        return (
            stat("xmin").min < east and stat("xmax").max > west
            and stat("ymin").min < north and stat("ymax").max > south
        )

    local = threading.local()

    def read(group):
        if not hasattr(local, "file"):
            local.file = pq.ParquetFile(RangeFile(url, 1 << 20), metadata=meta)
        table = local.file.read_row_group(group, columns=[*columns, "bbox"])
        box = lambda name: pc.struct_field(table["bbox"], name)
        inside = pc.and_(
            pc.and_(pc.greater(box("xmax"), west), pc.less(box("xmin"), east)),
            pc.and_(pc.greater(box("ymax"), south), pc.less(box("ymin"), north)),
        )
        return table.filter(inside).drop_columns("bbox")

    with ThreadPoolExecutor(8) as pool:
        table = pa.concat_tables(pool.map(read, filter(overlaps, range(meta.num_row_groups))))
    pq.write_table(table, cached)
    return table


def denies(rule, heading):
    """Whether an access rule closes the road to all traffic going this way."""
    when = rule.get("when") or {}
    return rule.get("access_type") == "denied" and when.get("heading") == heading and not when.get("mode")


def road_line(tile, points):
    left, _, _, top = tile_bounds(*tile)
    return shapely.LineString(points / UNITS * TILE_M * [1, -1] + [left, top])


def road_width(klass, flags, width):
    return width / 4 or (ONE_WAY_WIDTH_M if flags & 1 else TWO_WAY_WIDTH_M)[klass]


def split_roads(table, wanted):
    """Roads cut at every junction, so that two that meet share an end point, by tile."""
    unit = TILE_M / UNITS
    by_tile = defaultdict(list)
    for road in table.to_pylist():
        if road["subtype"] != "road" or road["class"] not in ROAD_CLASSES:
            continue
        line = shapely.from_wkb(road["geometry"])
        if line.geom_type != "LineString":
            continue
        x, y = to_mercator(*shapely.get_coordinates(line).T)
        # Whole units from the world's corner: the same junction gets the same numbers everywhere
        points = np.round(np.column_stack([(x + MERCATOR_HALF) / unit, (MERCATOR_HALF - y) / unit])).astype(np.int64)
        along = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(np.column_stack([x, y]), axis=0).T))])
        if along[-1] < 1:
            continue
        along /= along[-1]
        rules = road["access_restrictions"] or []
        forward_only = any(denies(r, "backward") for r in rules)
        backward_only = any(denies(r, "forward") for r in rules)
        cuts = {0, len(points) - 1}
        for connector in road["connectors"] or []:
            cuts.add(int(np.argmin(np.abs(along - connector["at"]))))
        cuts = sorted(cuts)
        for first, last in zip(cuts, cuts[1:]):
            middle = (along[first] + along[last]) / 2
            covers = lambda rule: not rule.get("between") or rule["between"][0] <= middle <= rule["between"][1]
            marks = {v for flag in road["road_flags"] or [] if covers(flag) for v in flag["values"]}
            width = next((w["value"] for w in road["width_rules"] or [] if covers(w)), 0) or 0
            flags = (
                (forward_only != backward_only) + 2 * ("is_bridge" in marks)
                + 4 * ("is_tunnel" in marks) + 8 * ("is_link" in marks)
            )
            part = points[first : last + 1]
            if backward_only and not forward_only:
                part = part[::-1]
            tile = tuple(int(v) for v in part[len(part) // 2] // UNITS)
            if tile not in wanted:
                continue
            part = part - np.array(tile) * UNITS
            for start in range(0, len(part) - 1, 254):
                piece = part[start : start + 255]
                if np.abs(piece).max() < 32768:
                    by_tile[tile].append(
                        (piece, ROAD_CLASSES.index(road["class"]), int(flags), min(255, round(width * 4)))
                    )
    return by_tile


class Rasters:
    """Reads a tile-sized window from several files, warped to the wanted grid."""

    def __init__(self, urls_with_bounds):
        self.files, self.handles = urls_with_bounds, {}

    def handle(self, url):
        if url not in self.handles:
            self.handles[url] = open_raster(url)
        return self.handles[url]

    def read(self, bounds, size, bands):
        grid = transform_from_bounds(*bounds, size, size)
        out = np.zeros((len(bands), size, size), np.float32)
        for url, box in self.files:
            if box[0] >= bounds[2] or box[2] <= bounds[0] or box[1] >= bounds[3] or box[3] <= bounds[1]:
                continue
            source = self.handle(url)
            near = transform_bounds("EPSG:3857", source.crs, *bounds)
            window = window_from_bounds(*near, source.transform).round_offsets().round_lengths()
            whole = rasterio.windows.Window(0, 0, source.width, source.height)
            if not rasterio.windows.intersect(window, whole):
                continue  # The boxes can touch by a rounding error only
            window = window.intersection(whole)
            shape = (min(int(window.height), size), min(int(window.width), size))
            data = source.read(bands, window=window, out_shape=(len(bands), *shape)).astype(np.float32)
            from_grid = source.window_transform(window) * rasterio.Affine.scale(
                window.width / shape[1], window.height / shape[0]
            )
            part = np.zeros_like(out)
            reproject(
                np.nan_to_num(data), part, src_transform=from_grid, src_crs=source.crs,
                dst_transform=grid, dst_crs="EPSG:3857", resampling=rasterio.enums.Resampling.bilinear,
            )
            out = np.maximum(out, part)
        return out


def locate(url):
    with open_raster(url) as raster:
        return url, transform_bounds(raster.crs, "EPSG:3857", *raster.bounds)


def height_rasters(bounds):
    cached = CACHE / "height-files.json"
    if not cached.exists():
        listing = json.loads(http_get(
            f"https://storage.googleapis.com/storage/v1/b/{HEIGHTS_BUCKET}/o"
            f"?prefix={HEIGHTS_PREFIX}&maxResults=1000&fields=items(name)"
        ))
        urls = [
            f"https://storage.googleapis.com/{HEIGHTS_BUCKET}/{item['name']}"
            for item in listing["items"] if item["name"].endswith(".tif")
        ]

        with ProcessPoolExecutor(WORKERS) as pool:
            cached.write_text(json.dumps(list(pool.map(locate, urls))))
    return [
        (url, box) for url, box in json.loads(cached.read_text())
        if box[0] < bounds[2] and box[2] > bounds[0] and box[1] < bounds[3] and box[3] > bounds[1]
    ]


def canopy_rasters(tiles):
    files = {}
    for tx, ty in tiles:
        qx, qy = tx >> (ZOOM - 10), ty >> (ZOOM - 10)
        key = "".join(str((qx >> b & 1) + 2 * (qy >> b & 1)) for b in range(9, -1, -1))
        size = TILE_M * 2 ** (ZOOM - 10)
        left, top = -MERCATOR_HALF + qx * size, MERCATOR_HALF - qy * size
        files[CANOPY.format(key)] = (left, top - size, left + size, top)
    return list(files.items())


def find_trees(canopy, taken):
    """Greedy tree tops: the tallest first, each keeping the space its own crown needs."""
    size = canopy.shape[0]
    cell = TILE_M * GROUND / size
    top = canopy.copy()
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            top = np.maximum(top, np.roll(canopy, (dy, dx), (0, 1)))
    ys, xs = np.nonzero((canopy >= 3.5) & (canopy >= top) & ~taken)
    order = np.argsort(-canopy[ys, xs], kind="stable")
    free = np.ones_like(taken)
    trees = []
    for y, x in zip(ys[order], xs[order]):
        if not free[y, x]:
            continue
        height = float(canopy[y, x])
        reach = int(round((1.2 + 0.3 * height) / cell))
        y0, x0 = max(0, y - reach), max(0, x - reach)
        yy, xx = np.ogrid[y0 : min(size, y + reach + 1), x0 : min(size, x + reach + 1)]
        free[y0 : y + reach + 1, x0 : x + reach + 1] &= (yy - y) ** 2 + (xx - x) ** 2 > reach**2
        trees.append(((x + 0.5) / size, (y + 0.5) / size, height))
    return trees


def outer_ring(geometry, blocked):
    """The outline as one ring, cut back where it overlaps the Metro structure."""
    if geometry.geom_type == "MultiPolygon":
        geometry = max(geometry.geoms, key=lambda part: part.area)
    if geometry.geom_type != "Polygon":
        return None
    area = geometry.area
    if blocked.intersects(geometry):
        rest = geometry.buffer(0).difference(blocked)
        if rest.geom_type == "MultiPolygon":
            rest = max(rest.geoms, key=lambda part: part.area)
        if rest.geom_type != "Polygon" or rest.area < area * 0.55:
            return None
        geometry = rest
    # shortcut: courtyards are filled in; store inner rings if they become noticeable
    ring = shapely.Polygon(geometry.exterior).simplify(0.45)
    if ring.geom_type != "Polygon" or ring.area * GROUND**2 < 14:
        return None
    ring = shapely.geometry.polygon.orient(ring)
    return ring if 3 <= len(ring.exterior.coords) - 1 <= 255 else None


def start_worker(height_files, canopy_files):
    global heights, canopies
    heights, canopies = Rasters(height_files), Rasters(canopy_files)


def build_tile(job):
    tile, rows, here, near, roads, size = job
    bounds = tile_bounds(*tile)
    shapely.prepare(here)
    footprints = []
    for geometry, height, floors, kind in rows:
        ring = outer_ring(geometry, here)
        if ring is not None:
            footprints.append((ring, height, floors, kind))
    grid = transform_from_bounds(*bounds, size, size)
    estimate, presence = heights.read(bounds, size, [2, 3])
    canopy = canopies.read(bounds, size, [1])[0]
    ids = (
        rasterize(((f[0], i + 1) for i, f in enumerate(footprints)), (size, size), transform=grid, dtype=np.int32)
        if footprints
        else np.zeros((size, size), np.int32)
    )
    samples = defaultdict(list)
    seen = (ids > 0) & (presence > 0.34)
    order = np.argsort(ids[seen], kind="stable")
    keys, starts = np.unique(ids[seen][order], return_index=True)
    for key, values in zip(keys, np.split(estimate[seen][order], starts[1:])):
        samples[key] = values

    counts, tops, kinds, vertices, measured = [], [], [], [], 0
    for index, (ring, height, floors, kind) in enumerate(footprints):
        values = samples.get(index + 1)
        if not height:
            if floors:
                height = floors * 3.2
            elif values is not None and len(values) >= 3:
                height = float(np.percentile(values, 75))
            else:
                height = 5.0
        measured += values is not None
        points = np.asarray(ring.exterior.coords)[:-1]
        counts.append(len(points))
        tops.append(int(np.clip(round(height * 2), 6, 255)))
        kinds.append(kind)
        vertices.append(np.column_stack((points[:, 0] - bounds[0], bounds[3] - points[:, 1])) / TILE_M * UNITS)

    # No trunks on the tracks, on a road or far from any route
    keep = lambda shapes, **options: rasterize(shapes, (size, size), transform=grid, dtype=np.uint8, **options) > 0
    taken = ids > 0
    if not here.is_empty:
        taken |= keep([here])
    if roads:
        taken |= keep([
            road_line(tile, points).buffer(road_width(*look) / 2 / GROUND, quad_segs=2)
            for points, *look in roads
        ])
    if near is not None:
        taken |= ~keep([near], all_touched=True) if not near.is_empty else True
    trees = find_trees(canopy, taken)
    points = np.concatenate(vertices) if vertices else np.zeros((0, 2))
    road_points = np.concatenate([r[0] for r in roads]) if roads else np.zeros((0, 2))
    data = struct.pack("<6I", 2, len(counts), len(points), len(trees), len(roads), len(road_points))
    data += np.clip(np.round(points), -32768, 32767).astype("<i2").tobytes()
    data += np.array([(x * UNITS, y * UNITS) for x, y, _ in trees], "<i2").tobytes()
    data += road_points.astype("<i2").tobytes()
    data += bytes(counts) + bytes(tops) + bytes(kinds)
    data += bytes(int(min(255, round(h * 5))) for _, _, h in trees)
    data += bytes(len(r[0]) for r in roads)
    data += bytes(r[1] for r in roads) + bytes(r[2] for r in roads) + bytes(r[3] for r in roads)
    (BUILD / f"{tile[0]}-{tile[1]}.bin").write_bytes(data)
    return len(counts), len(trees), len(roads), len(data), measured


def tiles_near(area):
    shapely.prepare(area)
    west, south, east, north = area.bounds
    return {
        (tx, ty)
        for tx in range(int((west + MERCATOR_HALF) // TILE_M), int((east + MERCATOR_HALF) // TILE_M) + 1)
        for ty in range(int((MERCATOR_HALF - north) // TILE_M), int((MERCATOR_HALF - south) // TILE_M) + 1)
        if area.intersects(shapely.box(*tile_bounds(tx, ty)))
    }


def main():
    (CACHE / "blocks").mkdir(parents=True, exist_ok=True)
    lines, blocked = read_corridors()
    near_metro = lines.buffer(REACH_M / GROUND)
    metro_tiles = tiles_near(near_metro)
    bus_roads, bus_tiles = read_bus_roads()
    wanted = metro_tiles | bus_tiles
    tiles = sorted(wanted)
    print(f"{len(tiles)} tiles, {len(metro_tiles)} of them along the Metro", flush=True)

    boxes = np.array([tile_bounds(*tile) for tile in tiles])
    west, south = boxes[:, :2].min(axis=0)
    east, north = boxes[:, 2:].max(axis=0)
    degrees = transform_bounds("EPSG:3857", "EPSG:4326", west, south, east, north)
    roads = split_roads(read_overture(
        ROADS, "roads",
        ["geometry", "subtype", "class", "connectors", "access_restrictions", "road_flags", "width_rules"], degrees,
    ), wanted)
    print(f"{sum(map(len, roads.values()))} stretches of road", flush=True)
    table = read_overture(
        OVERTURE, "footprints", ["geometry", "height", "num_floors", "subtype", "class"], degrees
    )
    print(f"{table.num_rows} footprints in the area", flush=True)
    shapes = shapely.from_wkb(table["geometry"].to_numpy(zero_copy_only=False))
    shapes = shapely.transform(shapes, lambda c: np.column_stack(to_mercator(c[:, 0], c[:, 1])))
    centers = shapely.get_coordinates(shapely.centroid(shapes))
    tile_x = ((centers[:, 0] + MERCATOR_HALF) // TILE_M).astype(int)
    tile_y = ((MERCATOR_HALF - centers[:, 1]) // TILE_M).astype(int)
    height, floors = table["height"].to_pylist(), table["num_floors"].to_pylist()
    subtype, klass = table["subtype"].to_pylist(), table["class"].to_pylist()
    rows = defaultdict(list)
    for i, key in enumerate(zip(tile_x.tolist(), tile_y.tolist())):
        # Stations are drawn by the ride itself
        if key in wanted and klass[i] != "train_station":
            kind = KIND_OF.get(klass[i]) or KIND_OF.get(subtype[i], 0)
            rows[key].append((shapes[i], centers[i], height[i], floors[i], kind))

    del table, shapes, height, floors, subtype, klass
    bus_tree = shapely.STRtree(bus_roads)

    def job(tile):
        box = shapely.box(*tile_bounds(*tile))
        around = box.buffer(120)
        clear = [blocked.intersection(around)]
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                beside = (tile[0] + dx, tile[1] + dy)
                clear += [
                    road_line(beside, points).buffer(min(ROAD_CLEAR_M, road_width(*look) / 2) / GROUND, quad_segs=2)
                    for points, *look in roads.get(beside, ())
                    if not look[1] & 6
                ]
        near = None
        if tile not in metro_tiles:
            reach = (BUS_REACH_M + 20) / GROUND
            used = bus_roads[bus_tree.query(box, predicate="dwithin", distance=reach)]
            near = shapely.union_all(shapely.buffer(used, reach, quad_segs=3)).intersection(box)
            shapely.prepare(near)
        kept = [
            (shape, *rest) for shape, center, *rest in rows[tile]
            if near is None or shapely.contains_xy(near, *center)
        ]
        # Twice as fine along the Metro, whose cameras look down on the city from the viaduct
        return tile, kept, shapely.union_all(clear), near, roads.get(tile, []), 512 if near is None else 256

    rasters = (height_rasters((west, south, east, north)), canopy_rasters(tiles))
    shutil.rmtree(BUILD, ignore_errors=True)
    BUILD.mkdir(parents=True)
    # Processes, not threads: GDAL crashes when several threads read through a Python file object
    with ProcessPoolExecutor(WORKERS, initializer=start_worker, initargs=rasters) as pool:
        built = []
        for start in range(0, len(tiles), 240):
            for result in pool.map(build_tile, map(job, tiles[start : start + 240]), chunksize=4):
                built.append(result)
            print(f"{len(built)} / {len(tiles)}", flush=True)
    (BUILD / "index.json").write_text(json.dumps({
        "zoom": ZOOM,
        "sources": {"footprints": "Overture 2026-12-16.0", "roads": "Overture 2026-12-16.0", "heights": "Open Buildings 2.5D 2023-06-30", "canopy": "Meta/WRI CHM v2"},
        "tiles": [f"{x}-{y}" for x, y in tiles],
    }, separators=(",", ":")) + "\n", encoding="utf8")
    # Only a complete build replaces the city that is there
    shutil.rmtree(OUT, ignore_errors=True)
    shutil.copytree(BUILD, OUT)
    buildings, trees, stretches, size, measured = map(sum, zip(*built))
    print(
        f"{buildings} buildings ({measured} with a height sample), {trees} trees, "
        f"{stretches} stretches of road, {size / 1e6:.1f} MB"
    )


if __name__ == "__main__":
    main()
