"""End-to-end Metro fare monitoring pipeline CLI for local runs and CI."""

from __future__ import annotations

import argparse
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
    REPORTS_DIR,
    load_json,
)
from detect_changes import detect_changes
from fetch_bmrcl import fetch_bmrcl_snapshot
from fetch_gtfs import fetch_gtfs_snapshot
from generate_report import generate_reports
from publish_fares import publish_candidate, stage_for_approval, update_check_metadata
from validate_fares import evaluate_publishing_decision, validate_catalog


def run_monitoring_pipeline(
    *,
    gtfs_archive: Path | None = None,
    bmrcl_json: Path | None = None,
    bmrcl_html: Path | None = None,
    fares_dir: Path = FARES_DIR,
    legacy_fares_path: Path | None = LEGACY_FARES_PATH,
    gtfs_fares_path: Path | None = GTFS_FARES_PATH,
    network_path: Path | None = NETWORK_PATH,
    reports_dir: Path = REPORTS_DIR,
    dry_run: bool = False,
    skip_gtfs: bool = False,
    skip_bmrcl: bool = False,
) -> dict[str, Any]:
    current_path = fares_dir / "current.json"
    catalog_path = current_path if current_path.is_file() else legacy_fares_path
    if not catalog_path or not catalog_path.is_file():
        raise FileNotFoundError("Active Metro fare catalog not found.")

    current_catalog = load_json(catalog_path)
    current_gtfs = load_json(gtfs_fares_path) if gtfs_fares_path and gtfs_fares_path.is_file() else None
    metadata_path = fares_dir / "metadata.json"
    previous_meta = load_json(metadata_path) if metadata_path.is_file() else None
    network = load_json(network_path) if network_path and network_path.is_file() else None

    gtfs_snap = (
        None
        if skip_gtfs
        else fetch_gtfs_snapshot(
            archive_path=gtfs_archive,
            previous_gtfs_fares=current_gtfs,
            previous_metadata=previous_meta,
        )
    )
    bmrcl_snap = (
        None
        if skip_bmrcl
        else fetch_bmrcl_snapshot(
            official_json_path=bmrcl_json,
            html_path=bmrcl_html,
            previous_metadata=previous_meta,
        )
    )

    diff = detect_changes(
        current_catalog=current_catalog,
        current_gtfs_fares=current_gtfs,
        gtfs_snapshot=gtfs_snap,
        bmrcl_snapshot=bmrcl_snap,
    )
    validation = validate_catalog(
        diff["candidateCatalog"],
        network=network,
        gtfs_fares=diff.get("candidateGtfsFares"),
        current_catalog=current_catalog,
    )
    decision = evaluate_publishing_decision(
        diff_result=diff,
        validation_result=validation,
        gtfs_snapshot=gtfs_snap,
        bmrcl_snapshot=bmrcl_snap,
    )

    report_paths = generate_reports(
        diff_result=diff,
        validation_result=validation,
        decision_result=decision,
        out_dir=reports_dir,
    )

    publish_result: dict[str, Any] | None = None
    staged_path: Path | None = None

    if not dry_run:
        prev_fp = (previous_meta or {}).get("lastChangeFingerprint", "")
        cur_fp = diff.get("changeFingerprint", "")
        is_duplicate_change = bool(diff["hasChanges"] and cur_fp and cur_fp == prev_fp)

        if is_duplicate_change:
            update_check_metadata(
                metadata_path=metadata_path,
                fares_dir=fares_dir,
                decision="NO_CHANGE_DUPLICATE",
                gtfs_snapshot=gtfs_snap,
                bmrcl_snapshot=bmrcl_snap,
            )
        elif decision["decision"] == "AUTO_PUBLISH":
            publish_result = publish_candidate(
                candidate_catalog=diff["candidateCatalog"],
                candidate_gtfs_fares=diff.get("candidateGtfsFares"),
                change_summary=decision["reason"],
                validation_result=validation,
                publishing_status="AUTO_PUBLISHED",
                gtfs_snapshot=gtfs_snap,
                bmrcl_snapshot=bmrcl_snap,
                fares_dir=fares_dir,
                legacy_fares_path=legacy_fares_path,
                gtfs_fares_path=gtfs_fares_path,
                network=network,
            )
        elif decision["decision"] == "MANUAL_APPROVAL_REQUIRED":
            staged_path = stage_for_approval(
                diff_result=diff,
                validation_result=validation,
                decision_result=decision,
                fares_dir=fares_dir,
            )
            update_check_metadata(
                metadata_path=metadata_path,
                fares_dir=fares_dir,
                decision=decision["decision"],
                gtfs_snapshot=gtfs_snap,
                bmrcl_snapshot=bmrcl_snap,
            )
            if metadata_path.is_file():
                meta_obj = load_json(metadata_path)
                meta_obj["lastChangeFingerprint"] = cur_fp
                from common import write_json_atomic
                write_json_atomic({metadata_path: meta_obj})
        else:
            update_check_metadata(
                metadata_path=metadata_path,
                fares_dir=fares_dir,
                decision=decision["decision"],
                gtfs_snapshot=gtfs_snap,
                bmrcl_snapshot=bmrcl_snap,
            )

    return {
        "decision": decision["decision"],
        "reason": decision["reason"],
        "changeCount": diff["changeCount"],
        "validationValid": validation["valid"],
        "publishResult": publish_result,
        "stagedPath": str(staged_path) if staged_path else None,
        "reports": {k: str(v) for k, v in report_paths.items()},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gtfs-archive", type=Path)
    parser.add_argument("--bmrcl-json", type=Path)
    parser.add_argument("--bmrcl-html", type=Path)
    parser.add_argument("--reports-dir", type=Path, default=REPORTS_DIR)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--skip-gtfs", action="store_true")
    parser.add_argument("--skip-bmrcl", action="store_true")
    args = parser.parse_args()

    result = run_monitoring_pipeline(
        gtfs_archive=args.gtfs_archive,
        bmrcl_json=args.bmrcl_json,
        bmrcl_html=args.bmrcl_html,
        reports_dir=args.reports_dir,
        dry_run=args.dry_run,
        skip_gtfs=args.skip_gtfs,
        skip_bmrcl=args.skip_bmrcl,
    )
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
