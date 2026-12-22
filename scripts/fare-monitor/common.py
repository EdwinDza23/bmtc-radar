"""Shared utilities for Bengaluru Metro fare monitoring and atomic publishing."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
METRO_DATA_DIR = ROOT / "public" / "data" / "metro"
FARES_DIR = METRO_DATA_DIR / "fares"
VERSIONS_DIR = FARES_DIR / "versions"
CURRENT_FARES_PATH = FARES_DIR / "current.json"
LEGACY_FARES_PATH = METRO_DATA_DIR / "fares.json"
METADATA_PATH = FARES_DIR / "metadata.json"
GTFS_FARES_PATH = METRO_DATA_DIR / "fares-gtfs.json"
NETWORK_PATH = METRO_DATA_DIR / "network.json"
REPORTS_DIR = ROOT / "planning" / "metro" / "fare-monitoring" / "reports"

APPROVED_BMRCL_HOSTS = frozenset({"english.bmrc.co.in", "bmrc.co.in", "www.bmrc.co.in"})
APPROVED_GTFS_HOSTS = frozenset(
    {"github.com", "raw.githubusercontent.com", "api.github.com", "maps.reclaim.city"}
)
APPROVED_ALL_HOSTS = APPROVED_BMRCL_HOSTS | APPROVED_GTFS_HOSTS

USER_AGENT = "TrainRadar-FareMonitor/1.0 (+https://github.com/reclaimchennai/India_GTFS)"


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def ist_today_iso() -> str:
    # IST is fixed UTC+05:30 (no DST).
    now_ist = datetime.now(timezone.utc).timestamp() + 19_800
    return datetime.fromtimestamp(now_ist, tz=timezone.utc).strftime("%Y-%m-%d")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_json(payload: Any) -> str:
    canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def validate_approved_url(url: str, allowed_hosts: frozenset[str] = APPROVED_ALL_HOSTS) -> str:
    parsed = urllib.parse.urlparse(url.strip())
    if parsed.scheme != "https" or not parsed.hostname:
        raise ValueError(f"Only HTTPS URLs are allowed for monitoring sources: {url}")
    host = parsed.hostname.casefold()
    if host not in allowed_hosts:
        raise ValueError(f"Unapproved source host '{host}' in URL: {url}")
    return url.strip()


def fetch_url_with_retry(
    url: str,
    *,
    allowed_hosts: frozenset[str],
    etag: str | None = None,
    timeout_sec: float = 20.0,
    max_attempts: int = 3,
    backoff_base_sec: float = 1.0,
    extra_headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Fetch HTTPS content safely with allowlist validation, ETag support, and retry."""
    safe_url = validate_approved_url(url, allowed_hosts)
    headers = {"User-Agent": USER_AGENT}
    if etag:
        headers["If-None-Match"] = etag
    if extra_headers:
        headers.update(extra_headers)

    last_error = ""
    for attempt in range(1, max_attempts + 1):
        req = urllib.request.Request(safe_url, headers=headers, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
                body = resp.read()
                return {
                    "ok": True,
                    "notModified": False,
                    "statusCode": resp.status,
                    "url": resp.geturl() or safe_url,
                    "etag": resp.headers.get("ETag", ""),
                    "lastModified": resp.headers.get("Last-Modified", ""),
                    "contentType": resp.headers.get("Content-Type", ""),
                    "body": body,
                    "sha256": sha256_bytes(body),
                    "retrievedAt": utc_now_iso(),
                }
        except urllib.error.HTTPError as exc:
            if exc.code == 304:
                return {
                    "ok": True,
                    "notModified": True,
                    "statusCode": 304,
                    "url": safe_url,
                    "etag": etag or "",
                    "lastModified": exc.headers.get("Last-Modified", "") if exc.headers else "",
                    "contentType": "",
                    "body": b"",
                    "sha256": "",
                    "retrievedAt": utc_now_iso(),
                }
            last_error = f"HTTP {exc.code}: {exc.reason}"
            if exc.code in {400, 401, 403, 404, 410} or attempt == max_attempts:
                break
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_error = str(exc)
            if attempt == max_attempts:
                break
        time.sleep(backoff_base_sec * (2 ** (attempt - 1)))

    return {
        "ok": False,
        "notModified": False,
        "statusCode": 0,
        "url": safe_url,
        "error": last_error or "Unknown network error",
        "retrievedAt": utc_now_iso(),
    }


def load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json_atomic(targets: dict[Path, Any], *, pretty: bool = True) -> None:
    """Write multiple JSON targets atomically using sibling staging files."""
    staged: list[tuple[Path, Path]] = []
    try:
        for dest, payload in targets.items():
            dest.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp_name = tempfile.mkstemp(prefix=f".staging-{dest.name}-", dir=dest.parent)
            os.close(fd)
            tmp_path = Path(tmp_name)
            text = (
                json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
                if pretty
                else json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
            )
            tmp_path.write_text(text, encoding="utf-8")
            json.loads(tmp_path.read_text(encoding="utf-8"))
            staged.append((tmp_path, dest))

        for tmp_path, dest in staged:
            os.replace(tmp_path, dest)
    finally:
        for tmp_path, _ in staged:
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)


def write_text_atomic(dest: Path, text: str) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".staging-{dest.name}-", dir=dest.parent)
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        tmp_path.write_text(text, encoding="utf-8")
        os.replace(tmp_path, dest)
    finally:
        if tmp_path.exists():
            shutil.rmtree(tmp_path, ignore_errors=True)
