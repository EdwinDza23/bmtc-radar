"""Monitor Bengaluru Metro GTFS repository and extract normalized fare/network state."""

from __future__ import annotations

import argparse
import csv
import io
import json
import os
import sys
import zipfile
from collections import defaultdict
from pathlib import Path
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
THIS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS_DIR))
sys.path.insert(0, str(THIS_DIR))

from common import (
    APPROVED_GTFS_HOSTS,
    GTFS_FARES_PATH,
    METADATA_PATH,
    fetch_url_with_retry,
    load_json,
    sha256_bytes,
    utc_now_iso,
)
from import_metro_gtfs import canonical_line_key, sha256_file

DEFAULT_GTFS_ARCHIVE_URL = (
    "https://raw.githubusercontent.com/reclaimchennai/India_GTFS/main/karnataka/bengaluru/metro.zip"
)
DEFAULT_GTFS_COMMITS_API = (
    "https://api.github.com/repos/reclaimchennai/India_GTFS/commits"
    "?path=karnataka/bengaluru/metro.zip&per_page=1"
)
FALLBACK_GTFS_ARCHIVE_URL = "https://maps.reclaim.city/gtfs/bengaluru-india-metro.zip"

MONITORED_GTFS_FILES = (
    "fare_attributes.txt",
    "fare_rules.txt",
    "routes.txt",
    "stops.txt",
    "feed_info.txt",
)


def _read_csv_from_zip(archive: zipfile.ZipFile, filename: str) -> list[dict[str, str]]:
    if filename not in archive.namelist():
        return []
    with archive.open(filename) as raw:
        stream = io.TextIOWrapper(raw, encoding="utf-8-sig", newline="")
        return list(csv.DictReader(stream))


def inspect_gtfs_bytes(
    archive_bytes: bytes,
    *,
    source_url: str,
    etag: str = "",
    commit_sha: str = "",
    previous_gtfs_fares: dict[str, Any] | None = None,
    previous_file_checksums: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Parse GTFS zip bytes in memory, validate fare files, and record checksums."""
    retrieved_at = utc_now_iso()
    archive_sha = sha256_bytes(archive_bytes)

    try:
        zf = zipfile.ZipFile(io.BytesIO(archive_bytes))
    except zipfile.BadZipFile as exc:
        return {
            "sourceName": "India GTFS Bengaluru Metro",
            "sourceType": "GTFS",
            "sourceUrl": source_url,
            "retrievedAt": retrieved_at,
            "status": "INVALID",
            "error": f"Corrupt GTFS ZIP archive: {exc}",
            "archiveSha256": archive_sha,
            "etag": etag,
            "commitSha": commit_sha,
        }

    with zf:
        present = set(zf.namelist())
        required_network = {"routes.txt", "stops.txt", "trips.txt", "stop_times.txt"}
        missing_required = sorted(required_network - present)
        if missing_required:
            return {
                "sourceName": "India GTFS Bengaluru Metro",
                "sourceType": "GTFS",
                "sourceUrl": source_url,
                "retrievedAt": retrieved_at,
                "status": "INVALID",
                "error": f"Missing required GTFS files: {', '.join(missing_required)}",
                "archiveSha256": archive_sha,
                "etag": etag,
                "commitSha": commit_sha,
            }

        file_checksums: dict[str, str] = {}
        for name in MONITORED_GTFS_FILES:
            if name in present:
                file_checksums[name] = sha256_bytes(zf.read(name))

        feed_rows = _read_csv_from_zip(zf, "feed_info.txt")
        feed_info = feed_rows[0] if feed_rows else {}
        feed_version = feed_info.get("feed_version", "").strip()

        routes_rows = _read_csv_from_zip(zf, "routes.txt")
        stops_rows = _read_csv_from_zip(zf, "stops.txt")
        fare_attr_rows = _read_csv_from_zip(zf, "fare_attributes.txt")
        fare_rule_rows = _read_csv_from_zip(zf, "fare_rules.txt")

        line_ids = sorted({canonical_line_key(r) for r in routes_rows if canonical_line_key(r)})
        route_ids = sorted({r.get("route_id", "").strip() for r in routes_rows if r.get("route_id", "").strip()})

        physical_by_raw: dict[str, str] = {}
        zone_by_raw: dict[str, str] = {}
        stations_by_id: dict[str, dict[str, Any]] = {}
        for row in stops_rows:
            stop_id = row.get("stop_id", "").strip()
            if not stop_id:
                continue
            loc_type = row.get("location_type", "").strip()
            parent = row.get("parent_station", "").strip()
            zone = row.get("zone_id", "").strip()
            phys = parent if parent else stop_id
            physical_by_raw[stop_id] = phys
            if zone:
                zone_by_raw[stop_id] = zone
            if loc_type == "1" or not parent:
                stations_by_id.setdefault(
                    phys,
                    {
                        "id": phys,
                        "name": row.get("stop_name", "").strip(),
                        "zoneId": zone or phys,
                    },
                )
        for row in stops_rows:
            stop_id = row.get("stop_id", "").strip()
            zone = row.get("zone_id", "").strip()
            phys = physical_by_raw.get(stop_id, stop_id)
            if phys in stations_by_id and zone and stations_by_id[phys]["zoneId"] == phys:
                stations_by_id[phys]["zoneId"] = zone

        known_zones = {s["zoneId"] for s in stations_by_id.values() if s["zoneId"]}
        attributes: dict[str, dict[str, Any]] = {}
        parse_errors: list[str] = []
        for row in fare_attr_rows:
            fid = row.get("fare_id", "").strip()
            if not fid:
                continue
            try:
                price = float(row.get("price", ""))
            except ValueError:
                parse_errors.append(f"Invalid fare price for fare_id '{fid}'")
                continue
            attributes[fid] = {
                "id": fid,
                "price": price,
                "currency": (row.get("currency_type", "").strip() or "INR"),
                "paymentMethod": int(row.get("payment_method", "1") or "1"),
                "transfers": row.get("transfers", "").strip(),
                "agencyId": row.get("agency_id", "").strip(),
            }

        rules_matrix: dict[str, dict[str, str]] = defaultdict(dict)
        route_applicability: dict[str, set[str]] = defaultdict(set)
        rule_count = 0
        for row in fare_rule_rows:
            fid = row.get("fare_id", "").strip()
            orig = row.get("origin_id", "").strip()
            dest = row.get("destination_id", "").strip()
            rid = row.get("route_id", "").strip()
            if fid not in attributes:
                parse_errors.append(f"fare_rules.txt references unknown fare_id '{fid}'")
                continue
            if not orig or not dest:
                parse_errors.append(f"fare_rules.txt missing origin_id or destination_id for '{fid}'")
                continue
            rules_matrix[orig][dest] = fid
            if rid:
                route_applicability[fid].add(rid)
            rule_count += 1

        if parse_errors:
            return {
                "sourceName": "India GTFS Bengaluru Metro",
                "sourceType": "GTFS",
                "sourceUrl": source_url,
                "retrievedAt": retrieved_at,
                "status": "INVALID",
                "error": "; ".join(parse_errors[:10]),
                "archiveSha256": archive_sha,
                "feedVersion": feed_version,
                "fileChecksums": file_checksums,
            }

    prev_sha = (previous_gtfs_fares or {}).get("sourceSha256", "")
    prev_files = previous_file_checksums or {}
    fare_files_changed = any(
        file_checksums.get(f, "") != prev_files.get(f, "")
        for f in ("fare_attributes.txt", "fare_rules.txt")
        if prev_files
    )
    if not prev_files and previous_gtfs_fares:
        fare_files_changed = (
            attributes != previous_gtfs_fares.get("attributes", {})
            or {k: dict(v) for k, v in rules_matrix.items()} != previous_gtfs_fares.get("rulesMatrix", {})
        )
    network_deps_changed = any(
        file_checksums.get(f, "") != prev_files.get(f, "")
        for f in ("routes.txt", "stops.txt")
        if prev_files
    )

    if prev_sha and archive_sha == prev_sha:
        status = "UNCHANGED"
    elif previous_gtfs_fares and not fare_files_changed and not network_deps_changed and archive_sha == prev_sha:
        status = "UNCHANGED"
    else:
        status = "UPDATED" if previous_gtfs_fares else "INITIALIZED"

    gtfs_fares_snapshot = {
        "schema": 1,
        "builtAt": retrieved_at,
        "source": source_url,
        "sourceSha256": archive_sha,
        "feedVersion": feed_version,
        "attributes": attributes,
        "rulesMatrix": {k: dict(v) for k, v in sorted(rules_matrix.items())},
        "ruleCount": rule_count,
    }

    return {
        "sourceName": "India GTFS Bengaluru Metro",
        "sourceType": "GTFS",
        "sourceUrl": source_url,
        "retrievedAt": retrieved_at,
        "status": status,
        "archiveSha256": archive_sha,
        "etag": etag,
        "commitSha": commit_sha,
        "feedVersion": feed_version,
        "feedStartDate": feed_info.get("feed_start_date", "").strip(),
        "feedEndDate": feed_info.get("feed_end_date", "").strip(),
        "fileChecksums": file_checksums,
        "fareFilesChanged": fare_files_changed,
        "networkDepsChanged": network_deps_changed,
        "stationIds": sorted(stations_by_id.keys()),
        "knownZones": sorted(known_zones),
        "lineIds": line_ids,
        "routeIds": route_ids,
        "routeApplicability": {k: sorted(v) for k, v in sorted(route_applicability.items())},
        "gtfsFares": gtfs_fares_snapshot,
    }


def fetch_gtfs_snapshot(
    *,
    archive_path: Path | None = None,
    source_url: str = DEFAULT_GTFS_ARCHIVE_URL,
    commits_api_url: str = DEFAULT_GTFS_COMMITS_API,
    previous_gtfs_fares: dict[str, Any] | None = None,
    previous_metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Fetch and inspect GTFS from local file or remote repository without pointless re-downloads."""
    prev_gtfs_meta = (previous_metadata or {}).get("sources", {}).get("gtfs", {})
    prev_files = prev_gtfs_meta.get("fileChecksums", {})
    prev_etag = prev_gtfs_meta.get("etag", "")
    prev_commit = prev_gtfs_meta.get("commitSha", "")

    if archive_path is not None:
        if not archive_path.is_file():
            return {
                "sourceName": "India GTFS Bengaluru Metro",
                "sourceType": "GTFS",
                "sourceUrl": str(archive_path),
                "retrievedAt": utc_now_iso(),
                "status": "UNAVAILABLE",
                "error": f"Local GTFS archive not found: {archive_path}",
            }
        if previous_gtfs_fares and sha256_file(archive_path) == previous_gtfs_fares.get("sourceSha256"):
            return {
                "sourceName": "India GTFS Bengaluru Metro",
                "sourceType": "GTFS",
                "sourceUrl": str(archive_path),
                "retrievedAt": utc_now_iso(),
                "status": "UNCHANGED",
                "archiveSha256": previous_gtfs_fares.get("sourceSha256", ""),
                "feedVersion": previous_gtfs_fares.get("feedVersion", ""),
                "fileChecksums": prev_files,
                "fareFilesChanged": False,
                "networkDepsChanged": False,
                "gtfsFares": previous_gtfs_fares,
            }
        return inspect_gtfs_bytes(
            archive_path.read_bytes(),
            source_url=str(archive_path),
            previous_gtfs_fares=previous_gtfs_fares,
            previous_file_checksums=prev_files,
        )

    # Check GitHub commit SHA cheaply when monitoring the GitHub feed.
    commit_sha = ""
    if commits_api_url:
        gh_headers = {"Accept": "application/vnd.github+json"}
        token = os.environ.get("GITHUB_TOKEN", "").strip()
        if token:
            gh_headers["Authorization"] = f"Bearer {token}"
        commit_resp = fetch_url_with_retry(
            commits_api_url,
            allowed_hosts=APPROVED_GTFS_HOSTS,
            timeout_sec=10.0,
            max_attempts=2,
            extra_headers=gh_headers,
        )
        if commit_resp.get("ok") and commit_resp.get("body"):
            try:
                commits = json.loads(commit_resp["body"].decode("utf-8"))
                if isinstance(commits, list) and commits and isinstance(commits[0], dict):
                    commit_sha = str(commits[0].get("sha", ""))
            except (UnicodeDecodeError, json.JSONDecodeError):
                commit_sha = ""

    if commit_sha and prev_commit and commit_sha == prev_commit and previous_gtfs_fares:
        return {
            "sourceName": "India GTFS Bengaluru Metro",
            "sourceType": "GTFS",
            "sourceUrl": source_url,
            "retrievedAt": utc_now_iso(),
            "status": "UNCHANGED",
            "archiveSha256": previous_gtfs_fares.get("sourceSha256", ""),
            "etag": prev_etag,
            "commitSha": commit_sha,
            "feedVersion": previous_gtfs_fares.get("feedVersion", ""),
            "fileChecksums": prev_files,
            "fareFilesChanged": False,
            "networkDepsChanged": False,
            "gtfsFares": previous_gtfs_fares,
        }

    urls = [source_url]
    if source_url == DEFAULT_GTFS_ARCHIVE_URL:
        urls.append(FALLBACK_GTFS_ARCHIVE_URL)

    last_error = ""
    for candidate_url in urls:
        resp = fetch_url_with_retry(
            candidate_url,
            allowed_hosts=APPROVED_GTFS_HOSTS,
            etag=prev_etag if candidate_url == source_url else None,
        )
        if not resp.get("ok"):
            last_error = str(resp.get("error", "Fetch failed"))
            continue
        if resp.get("notModified") and previous_gtfs_fares:
            return {
                "sourceName": "India GTFS Bengaluru Metro",
                "sourceType": "GTFS",
                "sourceUrl": candidate_url,
                "retrievedAt": resp["retrievedAt"],
                "status": "UNCHANGED",
                "archiveSha256": previous_gtfs_fares.get("sourceSha256", ""),
                "etag": prev_etag,
                "commitSha": commit_sha or prev_commit,
                "feedVersion": previous_gtfs_fares.get("feedVersion", ""),
                "fileChecksums": prev_files,
                "fareFilesChanged": False,
                "networkDepsChanged": False,
                "gtfsFares": previous_gtfs_fares,
            }
        return inspect_gtfs_bytes(
            resp["body"],
            source_url=resp["url"],
            etag=resp.get("etag", ""),
            commit_sha=commit_sha,
            previous_gtfs_fares=previous_gtfs_fares,
            previous_file_checksums=prev_files,
        )

    return {
        "sourceName": "India GTFS Bengaluru Metro",
        "sourceType": "GTFS",
        "sourceUrl": source_url,
        "retrievedAt": utc_now_iso(),
        "status": "UNAVAILABLE",
        "error": last_error or "All configured GTFS URLs failed",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, help="Optional local metro.zip path")
    parser.add_argument("--url", default=DEFAULT_GTFS_ARCHIVE_URL)
    parser.add_argument("--out", type=Path, help="Write JSON result to file")
    args = parser.parse_args()

    prev_gtfs = load_json(GTFS_FARES_PATH) if GTFS_FARES_PATH.is_file() else None
    prev_meta = load_json(METADATA_PATH) if METADATA_PATH.is_file() else None
    result = fetch_gtfs_snapshot(
        archive_path=args.archive,
        source_url=args.url,
        previous_gtfs_fares=prev_gtfs,
        previous_metadata=prev_meta,
    )
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    else:
        compact = {k: v for k, v in result.items() if k != "gtfsFares"}
        print(json.dumps(compact, ensure_ascii=False, indent=2))
    return 0 if result["status"] in {"UNCHANGED", "UPDATED", "INITIALIZED"} else 1


if __name__ == "__main__":
    raise SystemExit(main())
