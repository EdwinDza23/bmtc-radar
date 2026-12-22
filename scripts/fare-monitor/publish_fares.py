"""Atomic Metro fare publishing, staging, version history, and rollback manager."""

from __future__ import annotations

import argparse
import copy
import json
import sys
from pathlib import Path
from typing import Any

THIS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(THIS_DIR))

from common import (
    CURRENT_FARES_PATH,
    FARES_DIR,
    GTFS_FARES_PATH,
    LEGACY_FARES_PATH,
    METADATA_PATH,
    NETWORK_PATH,
    VERSIONS_DIR,
    ist_today_iso,
    load_json,
    sha256_json,
    utc_now_iso,
    write_json_atomic,
)
from validate_fares import validate_catalog


def _build_initial_metadata(catalog: dict[str, Any], gtfs_fares: dict[str, Any] | None = None) -> dict[str, Any]:
    active_id = catalog["activeVersionId"]
    versions_audit: list[dict[str, Any]] = []
    for ver in catalog.get("versions", []):
        vid = ver["id"]
        versions_audit.append(
            {
                "id": vid,
                "version": ver["version"],
                "source": ver["source"],
                "sourceUrl": ver["sourceUrl"],
                "gtfsFeedVersion": ver.get("gtfsFeedVersion", ""),
                "retrievedAt": ver["retrievedAt"],
                "verifiedAt": ver.get("verifiedAt", ver["retrievedAt"]),
                "publishedAt": ver.get("publishedAt", ver.get("verifiedAt", ver["retrievedAt"])),
                "effectiveFrom": ver["effectiveFrom"],
                "effectiveTo": ver.get("effectiveTo"),
                "previousVersionId": None,
                "changeSummary": ver.get("changeSummary", "Initial verified Metro fare catalog."),
                "validationResult": {"valid": True, "errorCount": 0, "warningCount": 0},
                "publishingStatus": "APPROVED_PUBLISHED" if ver.get("status") == "ACTIVE" else ver.get("status", "ACTIVE"),
                "approvalInfo": None,
                "configChecksum": sha256_json(catalog),
            }
        )
    return {
        "schema": 1,
        "activeVersionId": active_id,
        "scheduledVersionId": None,
        "lastCheckedAt": utc_now_iso(),
        "lastGtfsSyncAt": (gtfs_fares or {}).get("builtAt"),
        "lastBmrclCheckAt": catalog["versions"][0].get("verifiedAt") if catalog.get("versions") else None,
        "lastDecision": "INITIALIZED",
        "pendingApprovalCount": 0,
        "sources": {
            "gtfs": {
                "sourceUrl": (gtfs_fares or {}).get("source", ""),
                "archiveSha256": (gtfs_fares or {}).get("sourceSha256", ""),
                "feedVersion": (gtfs_fares or {}).get("feedVersion", ""),
                "etag": "",
                "commitSha": "",
                "fileChecksums": {},
            },
            "bmrcl": {
                "sourceUrl": catalog["versions"][0].get("sourceUrl", "") if catalog.get("versions") else "",
                "contentSha256": "",
                "etag": "",
            },
        },
        "versions": versions_audit,
        "auditLog": [
            {
                "timestamp": utc_now_iso(),
                "action": "INITIALIZED",
                "versionId": active_id,
                "actor": "system",
                "summary": "Initialized immutable fare version history and metadata.",
            }
        ],
    }


def _next_version_ids(versions_audit: list[dict[str, Any]], today_iso: str) -> tuple[str, str]:
    ym = today_iso[:7]
    prefix = f"bmrcl-{ym}-v"
    existing_nums = []
    for v in versions_audit:
        vid = str(v.get("id", ""))
        if vid.startswith(prefix):
            try:
                existing_nums.append(int(vid[len(prefix) :]))
            except ValueError:
                pass
    seq = (max(existing_nums) + 1) if existing_nums else 1
    new_id = f"{prefix}{seq}"
    new_ver = f"{today_iso[:4]}.{int(today_iso[5:7])}.{seq}"
    return new_id, new_ver


def update_check_metadata(
    *,
    metadata_path: Path = METADATA_PATH,
    fares_dir: Path = FARES_DIR,
    decision: str,
    gtfs_snapshot: dict[str, Any] | None = None,
    bmrcl_snapshot: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Update monitoring timestamps & source metadata without changing active fares."""
    now = utc_now_iso()
    current_path = fares_dir / "current.json"
    if metadata_path.is_file():
        meta = load_json(metadata_path)
    elif current_path.is_file():
        meta = _build_initial_metadata(load_json(current_path))
    else:
        meta = _build_initial_metadata(load_json(LEGACY_FARES_PATH))

    meta["lastCheckedAt"] = now
    meta["lastDecision"] = decision
    if decision == "MANUAL_APPROVAL_REQUIRED":
        meta["pendingApprovalCount"] = 1
    elif decision in {"NO_CHANGE", "AUTO_PUBLISHED", "APPROVED_PUBLISHED"}:
        meta["pendingApprovalCount"] = 0
    if gtfs_snapshot and gtfs_snapshot.get("status") in {"UNCHANGED", "UPDATED", "INITIALIZED"}:
        meta["lastGtfsSyncAt"] = gtfs_snapshot.get("retrievedAt", now)
        meta.setdefault("sources", {})["gtfs"] = {
            "sourceUrl": gtfs_snapshot.get("sourceUrl", ""),
            "archiveSha256": gtfs_snapshot.get("archiveSha256", ""),
            "feedVersion": gtfs_snapshot.get("feedVersion", ""),
            "etag": gtfs_snapshot.get("etag", ""),
            "commitSha": gtfs_snapshot.get("commitSha", ""),
            "fileChecksums": gtfs_snapshot.get("fileChecksums", {}),
        }
    if bmrcl_snapshot and bmrcl_snapshot.get("status") in {"UNCHANGED", "UPDATED", "INITIALIZED"}:
        meta["lastBmrclCheckAt"] = bmrcl_snapshot.get("retrievedAt", now)
        meta.setdefault("sources", {})["bmrcl"] = {
            "sourceUrl": bmrcl_snapshot.get("sourceUrl", ""),
            "contentSha256": bmrcl_snapshot.get("contentSha256", ""),
            "etag": bmrcl_snapshot.get("etag", ""),
        }

    write_json_atomic({metadata_path: meta})
    return meta


def publish_candidate(
    *,
    candidate_catalog: dict[str, Any],
    candidate_gtfs_fares: dict[str, Any] | None = None,
    change_summary: str,
    validation_result: dict[str, Any],
    publishing_status: str = "AUTO_PUBLISHED",
    approval_info: dict[str, Any] | None = None,
    gtfs_snapshot: dict[str, Any] | None = None,
    bmrcl_snapshot: dict[str, Any] | None = None,
    fares_dir: Path = FARES_DIR,
    legacy_fares_path: Path | None = LEGACY_FARES_PATH,
    gtfs_fares_path: Path | None = GTFS_FARES_PATH,
    network: dict[str, Any] | None = None,
    today_iso: str | None = None,
) -> dict[str, Any]:
    """Validate, snapshot, and atomically publish or schedule a verified Metro fare version."""
    today = today_iso or ist_today_iso()
    now = utc_now_iso()
    current_path = fares_dir / "current.json"
    versions_dir = fares_dir / "versions"
    metadata_path = fares_dir / "metadata.json"

    current_catalog = load_json(current_path) if current_path.is_file() else (
        load_json(legacy_fares_path) if legacy_fares_path and legacy_fares_path.is_file() else None
    )
    meta = (
        load_json(metadata_path)
        if metadata_path.is_file()
        else _build_initial_metadata(current_catalog or candidate_catalog, candidate_gtfs_fares)
    )

    staged_catalog = copy.deepcopy(candidate_catalog)
    new_id, new_ver = _next_version_ids(meta.get("versions", []), today)

    prev_active_id = meta.get("activeVersionId") or (current_catalog or {}).get("activeVersionId")
    bmrcl_ev = bmrcl_snapshot or {}
    gtfs_ev = gtfs_snapshot or {}

    base_ver = copy.deepcopy(
        next(
            (v for v in staged_catalog.get("versions", []) if v.get("id") == staged_catalog.get("activeVersionId")),
            staged_catalog.get("versions", [{}])[0],
        )
    )
    eff_from = (bmrcl_ev.get("extractedPolicy") or {}).get("effectiveFrom") or base_ver.get("effectiveFrom") or today
    is_future = eff_from > today

    source_checksum = bmrcl_ev.get("contentSha256") or gtfs_ev.get("archiveSha256") or sha256_json(staged_catalog)
    new_version_entry = {
        "id": new_id,
        "version": new_ver,
        "source": bmrcl_ev.get("sourceName") or base_ver.get("source", "BMRCL Official"),
        "sourceUrl": bmrcl_ev.get("sourceUrl") or base_ver.get("sourceUrl", "https://english.bmrc.co.in/tickets/"),
        "gtfsFeedVersion": gtfs_ev.get("feedVersion") or base_ver.get("gtfsFeedVersion", ""),
        "retrievedAt": bmrcl_ev.get("retrievedAt") or now,
        "verifiedAt": today,
        "effectiveFrom": eff_from,
        "staleAfterDays": base_ver.get("staleAfterDays", 120),
        "status": "SCHEDULED" if is_future else "ACTIVE",
        "changeSummary": change_summary,
    }

    if is_future:
        # Keep currently active version active, add scheduled version cleanly without activating future fares early.
        updated_catalog = copy.deepcopy(current_catalog or staged_catalog)
        updated_catalog["versions"].append(new_version_entry)
        for rule in staged_catalog.get("rules", []):
            if rule.get("fareVersionId") == prev_active_id or not rule.get("fareVersionId"):
                r_copy = copy.deepcopy(rule)
                r_copy["id"] = f"{rule['id']}-{new_id}"
                r_copy["fareVersionId"] = new_id
                r_copy["effectiveFrom"] = eff_from
                updated_catalog["rules"].append(r_copy)
    else:
        for ver in staged_catalog.get("versions", []):
            if ver.get("status") == "ACTIVE":
                ver["status"] = "SUPERSEDED"
                ver["effectiveTo"] = ver.get("effectiveTo") or today
        staged_catalog["versions"].append(new_version_entry)
        staged_catalog["activeVersionId"] = new_id
        for rule in staged_catalog.get("rules", []):
            rule["fareVersionId"] = new_id
        updated_catalog = staged_catalog

    # Validate staged catalog before touching any live file!
    recheck = validate_catalog(
        updated_catalog,
        network=network,
        gtfs_fares=candidate_gtfs_fares,
        current_catalog=current_catalog,
    )
    if not recheck["valid"]:
        raise ValueError("Refusing to publish invalid fare catalog: " + "; ".join(recheck["errors"]))

    config_checksum = sha256_json(updated_catalog)
    version_snapshot_path = versions_dir / f"{new_id}.json"

    audit_entry = {
        "id": new_id,
        "version": new_ver,
        "source": new_version_entry["source"],
        "sourceUrl": new_version_entry["sourceUrl"],
        "sourceChecksum": source_checksum,
        "gtfsFeedVersion": new_version_entry["gtfsFeedVersion"],
        "retrievedAt": new_version_entry["retrievedAt"],
        "verifiedAt": new_version_entry["verifiedAt"],
        "publishedAt": now,
        "effectiveFrom": eff_from,
        "effectiveTo": None,
        "previousVersionId": prev_active_id,
        "changeSummary": change_summary,
        "validationResult": {
            "valid": recheck["valid"],
            "errorCount": recheck["errorCount"],
            "warningCount": recheck["warningCount"],
        },
        "publishingStatus": "SCHEDULED" if is_future else publishing_status,
        "approvalInfo": approval_info,
        "configChecksum": config_checksum,
    }

    meta["versions"].append(audit_entry)
    meta["lastCheckedAt"] = now
    meta["lastDecision"] = "SCHEDULED" if is_future else publishing_status
    if is_future:
        meta["scheduledVersionId"] = new_id
    else:
        meta["activeVersionId"] = new_id
        meta["pendingApprovalCount"] = 0
    if gtfs_snapshot and gtfs_snapshot.get("status") in {"UNCHANGED", "UPDATED", "INITIALIZED"}:
        meta["lastGtfsSyncAt"] = gtfs_snapshot.get("retrievedAt", now)
        meta.setdefault("sources", {})["gtfs"] = {
            "sourceUrl": gtfs_snapshot.get("sourceUrl", ""),
            "archiveSha256": gtfs_snapshot.get("archiveSha256", ""),
            "feedVersion": gtfs_snapshot.get("feedVersion", ""),
            "etag": gtfs_snapshot.get("etag", ""),
            "commitSha": gtfs_snapshot.get("commitSha", ""),
            "fileChecksums": gtfs_snapshot.get("fileChecksums", {}),
        }
    if bmrcl_snapshot and bmrcl_snapshot.get("status") in {"UNCHANGED", "UPDATED", "INITIALIZED"}:
        meta["lastBmrclCheckAt"] = bmrcl_snapshot.get("retrievedAt", now)
        meta.setdefault("sources", {})["bmrcl"] = {
            "sourceUrl": bmrcl_snapshot.get("sourceUrl", ""),
            "contentSha256": bmrcl_snapshot.get("contentSha256", ""),
            "etag": bmrcl_snapshot.get("etag", ""),
        }

    meta.setdefault("auditLog", []).append(
        {
            "timestamp": now,
            "action": "SCHEDULED" if is_future else "PUBLISHED",
            "versionId": new_id,
            "previousVersionId": prev_active_id,
            "actor": (approval_info or {}).get("approvedBy", "fare-monitor-ci"),
            "summary": change_summary,
        }
    )

    targets: dict[Path, Any] = {
        version_snapshot_path: updated_catalog,
        current_path: updated_catalog,
        metadata_path: meta,
    }
    if current_catalog and prev_active_id:
        prev_snapshot_path = versions_dir / f"{prev_active_id}.json"
        if not prev_snapshot_path.is_file():
            targets[prev_snapshot_path] = current_catalog
    if legacy_fares_path is not None:
        targets[legacy_fares_path] = updated_catalog
    if gtfs_fares_path is not None and candidate_gtfs_fares is not None:
        targets[gtfs_fares_path] = candidate_gtfs_fares

    write_json_atomic(targets)
    return {"versionId": new_id, "scheduled": is_future, "configChecksum": config_checksum}


def stage_for_approval(
    *,
    diff_result: dict[str, Any],
    validation_result: dict[str, Any],
    decision_result: dict[str, Any],
    fares_dir: Path = FARES_DIR,
) -> Path:
    """Write a pending-review bundle without touching active fares."""
    staged_path = fares_dir / "pending-review.json"
    payload = {
        "schema": 1,
        "stagedAt": utc_now_iso(),
        "decision": decision_result,
        "validation": validation_result,
        "changeFingerprint": diff_result.get("changeFingerprint", ""),
        "events": diff_result.get("events", []),
        "candidateCatalog": diff_result.get("candidateCatalog"),
        "candidateGtfsFares": diff_result.get("candidateGtfsFares"),
        "evidence": diff_result.get("evidence", {}),
    }
    write_json_atomic({staged_path: payload})
    return staged_path


def rollback_version(
    *,
    target_version_id: str,
    reason: str,
    actor: str = "operator",
    fares_dir: Path = FARES_DIR,
    legacy_fares_path: Path | None = LEGACY_FARES_PATH,
    network: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Restore a previously verified fare version while preserving complete audit history."""
    now = utc_now_iso()
    versions_dir = fares_dir / "versions"
    current_path = fares_dir / "current.json"
    metadata_path = fares_dir / "metadata.json"

    target_file = versions_dir / f"{target_version_id}.json"
    if not target_file.is_file():
        raise FileNotFoundError(f"Verified version snapshot not found: {target_file}")

    restored_catalog = load_json(target_file)
    check = validate_catalog(restored_catalog, network=network)
    if not check["valid"]:
        raise ValueError(f"Target version '{target_version_id}' failed validation: {'; '.join(check['errors'])}")

    meta = load_json(metadata_path)
    previous_active = meta.get("activeVersionId")
    meta["activeVersionId"] = target_version_id
    meta["lastCheckedAt"] = now
    meta["lastDecision"] = "ROLLED_BACK"
    meta.setdefault("auditLog", []).append(
        {
            "timestamp": now,
            "action": "ROLLED_BACK",
            "versionId": target_version_id,
            "previousVersionId": previous_active,
            "actor": actor,
            "summary": reason,
        }
    )

    targets: dict[Path, Any] = {
        current_path: restored_catalog,
        metadata_path: meta,
    }
    if legacy_fares_path is not None:
        targets[legacy_fares_path] = restored_catalog

    write_json_atomic(targets)
    return {
        "restoredVersionId": target_version_id,
        "previousVersionId": previous_active,
        "configChecksum": sha256_json(restored_catalog),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    init_p = sub.add_parser("init", help="Seed fares/current.json, versions/, and metadata.json")
    init_p.add_argument("--fares-dir", type=Path, default=FARES_DIR)

    approve_p = sub.add_parser("approve", help="Approve and publish staged pending-review.json")
    approve_p.add_argument("--staged", type=Path, default=FARES_DIR / "pending-review.json")
    approve_p.add_argument("--approved-by", required=True)
    approve_p.add_argument("--notes", default="")
    approve_p.add_argument("--fares-dir", type=Path, default=FARES_DIR)

    rb_p = sub.add_parser("rollback", help="Rollback to a verified historical version")
    rb_p.add_argument("--version", required=True)
    rb_p.add_argument("--reason", required=True)
    rb_p.add_argument("--actor", default="operator")
    rb_p.add_argument("--fares-dir", type=Path, default=FARES_DIR)

    args = parser.parse_args()
    network = load_json(NETWORK_PATH) if NETWORK_PATH.is_file() else None

    if args.command == "init":
        catalog = load_json(LEGACY_FARES_PATH)
        gtfs = load_json(GTFS_FARES_PATH) if GTFS_FARES_PATH.is_file() else None
        active_id = catalog["activeVersionId"]
        meta = _build_initial_metadata(catalog, gtfs)
        write_json_atomic(
            {
                args.fares_dir / "current.json": catalog,
                args.fares_dir / "versions" / f"{active_id}.json": catalog,
                args.fares_dir / "metadata.json": meta,
            }
        )
        print(f"Initialized version {active_id} in {args.fares_dir}")
        return 0

    if args.command == "approve":
        staged = load_json(args.staged)
        candidate = staged["candidateCatalog"]
        gtfs_fares = staged.get("candidateGtfsFares")
        val = validate_catalog(candidate, network=network, gtfs_fares=gtfs_fares)
        if not val["valid"]:
            print("Approval aborted; validation failed:", val["errors"], file=sys.stderr)
            return 1
        res = publish_candidate(
            candidate_catalog=candidate,
            candidate_gtfs_fares=gtfs_fares,
            change_summary=f"Approved staged fare update ({staged.get('changeFingerprint', '')[:12]}).",
            validation_result=val,
            publishing_status="APPROVED_PUBLISHED",
            approval_info={
                "approvedBy": args.approved_by,
                "approvedAt": utc_now_iso(),
                "decision": "APPROVED",
                "comments": args.notes,
            },
            gtfs_snapshot=staged.get("evidence", {}).get("gtfs"),
            bmrcl_snapshot=staged.get("evidence", {}).get("bmrcl"),
            fares_dir=args.fares_dir,
            network=network,
        )
        if args.staged.exists():
            args.staged.unlink()
        print(json.dumps(res, indent=2))
        return 0

    if args.command == "rollback":
        res = rollback_version(
            target_version_id=args.version,
            reason=args.reason,
            actor=args.actor,
            fares_dir=args.fares_dir,
            network=network,
        )
        print(json.dumps(res, indent=2))
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
