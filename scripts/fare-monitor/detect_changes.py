"""Normalize and detect changes between retrieved GTFS/BMRCL data and published fares."""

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
    GTFS_FARES_PATH,
    LEGACY_FARES_PATH,
    load_json,
    sha256_json,
    utc_now_iso,
)


def _normalize_gtfs_fares(gtfs_fares: dict[str, Any] | None) -> dict[str, dict[str, float]]:
    """Expand GTFS origin->dest->fare_id into normalized origin->dest->price(INR)."""
    if not gtfs_fares:
        return {}
    attrs = gtfs_fares.get("attributes", {})
    matrix = gtfs_fares.get("rulesMatrix", {})
    normalized: dict[str, dict[str, float]] = {}
    for orig in sorted(matrix):
        dest_map: dict[str, float] = {}
        for dest in sorted(matrix[orig]):
            fid = matrix[orig][dest]
            price = attrs.get(fid, {}).get("price")
            if isinstance(price, (int, float)):
                dest_map[dest] = round(float(price), 2)
        if dest_map:
            normalized[orig] = dest_map
    return normalized


def _normalize_catalog_rules(catalog: dict[str, Any]) -> dict[str, dict[str, Any]]:
    products_by_id = {p["id"]: p for p in catalog.get("products", []) if isinstance(p, dict) and "id" in p}
    out: dict[str, dict[str, Any]] = {}
    for rule in catalog.get("rules", []):
        if not isinstance(rule, dict) or "id" not in rule:
            continue
        prod = products_by_id.get(rule.get("fareProductId", ""), {})
        out[rule["id"]] = {
            "id": rule["id"],
            "productCode": prod.get("code", rule.get("fareProductId", "")),
            "category": prod.get("category", "OTHER"),
            "baseFare": rule.get("baseFare"),
            "discountPercentage": rule.get("discountPercentage"),
            "peakDiscountPercentage": rule.get("peakDiscountPercentage"),
            "offPeakDiscountPercentage": rule.get("offPeakDiscountPercentage"),
            "holidayDiscountPercentage": rule.get("holidayDiscountPercentage"),
            "minimumPassengers": rule.get("minimumPassengers"),
            "maximumPassengers": rule.get("maximumPassengers"),
            "effectiveFrom": rule.get("effectiveFrom"),
            "effectiveTo": rule.get("effectiveTo"),
            "passCode": rule.get("passCode"),
        }
    return dict(sorted(out.items()))


def _diff_gtfs_matrices(
    current_gtfs: dict[str, Any] | None,
    new_gtfs: dict[str, Any] | None,
    retrieved_at: str,
) -> list[dict[str, Any]]:
    old_norm = _normalize_gtfs_fares(current_gtfs)
    new_norm = _normalize_gtfs_fares(new_gtfs)
    if not new_norm:
        return []

    changes: list[dict[str, Any]] = []
    all_origins = sorted(set(old_norm) | set(new_norm))
    for orig in all_origins:
        old_dests = old_norm.get(orig, {})
        new_dests = new_norm.get(orig, {})
        for dest in sorted(set(old_dests) | set(new_dests)):
            old_val = old_dests.get(dest)
            new_val = new_dests.get(dest)
            if old_val is None and new_val is not None:
                changes.append(
                    {
                        "changeType": "BASE_FARE_ADDED",
                        "source": "GTFS",
                        "entity": "FARE_RULE",
                        "entityId": f"{orig}->{dest}",
                        "previousValue": None,
                        "detectedValue": new_val,
                        "detectedAt": retrieved_at,
                    }
                )
            elif old_val is not None and new_val is None:
                changes.append(
                    {
                        "changeType": "BASE_FARE_REMOVED",
                        "source": "GTFS",
                        "entity": "FARE_RULE",
                        "entityId": f"{orig}->{dest}",
                        "previousValue": old_val,
                        "detectedValue": None,
                        "detectedAt": retrieved_at,
                    }
                )
            elif old_val != new_val:
                changes.append(
                    {
                        "changeType": "BASE_FARE_MODIFIED",
                        "source": "GTFS",
                        "entity": "FARE_RULE",
                        "entityId": f"{orig}->{dest}",
                        "previousValue": old_val,
                        "detectedValue": new_val,
                        "detectedAt": retrieved_at,
                    }
                )
    return changes


def _diff_catalogs(
    current_catalog: dict[str, Any],
    candidate_catalog: dict[str, Any],
    retrieved_at: str,
) -> list[dict[str, Any]]:
    changes: list[dict[str, Any]] = []

    old_prods = {p["code"]: p for p in current_catalog.get("products", []) if "code" in p}
    new_prods = {p["code"]: p for p in candidate_catalog.get("products", []) if "code" in p}
    for code in sorted(set(old_prods) | set(new_prods)):
        if code not in old_prods:
            changes.append(
                {
                    "changeType": "PRODUCT_ADDED",
                    "source": "OFFICIAL",
                    "entity": "FARE_PRODUCT",
                    "entityId": code,
                    "previousValue": None,
                    "detectedValue": new_prods[code],
                    "detectedAt": retrieved_at,
                }
            )
        elif code not in new_prods:
            changes.append(
                {
                    "changeType": "PRODUCT_REMOVED",
                    "source": "OFFICIAL",
                    "entity": "FARE_PRODUCT",
                    "entityId": code,
                    "previousValue": old_prods[code],
                    "detectedValue": None,
                    "detectedAt": retrieved_at,
                }
            )
        elif old_prods[code] != new_prods[code]:
            changes.append(
                {
                    "changeType": "PRODUCT_MODIFIED",
                    "source": "OFFICIAL",
                    "entity": "FARE_PRODUCT",
                    "entityId": code,
                    "previousValue": old_prods[code],
                    "detectedValue": new_prods[code],
                    "detectedAt": retrieved_at,
                }
            )

    old_rules = _normalize_catalog_rules(current_catalog)
    new_rules = _normalize_catalog_rules(candidate_catalog)
    for rid in sorted(set(old_rules) | set(new_rules)):
        if rid not in old_rules:
            changes.append(
                {
                    "changeType": "RULE_ADDED",
                    "source": "OFFICIAL",
                    "entity": "FARE_RULE",
                    "entityId": rid,
                    "previousValue": None,
                    "detectedValue": new_rules[rid],
                    "detectedAt": retrieved_at,
                }
            )
        elif rid not in new_rules:
            changes.append(
                {
                    "changeType": "RULE_REMOVED",
                    "source": "OFFICIAL",
                    "entity": "FARE_RULE",
                    "entityId": rid,
                    "previousValue": old_rules[rid],
                    "detectedValue": None,
                    "detectedAt": retrieved_at,
                }
            )
        elif old_rules[rid] != new_rules[rid]:
            old_r, new_r = old_rules[rid], new_rules[rid]
            change_type = "RULE_MODIFIED"
            if (
                old_r.get("discountPercentage") != new_r.get("discountPercentage")
                or old_r.get("peakDiscountPercentage") != new_r.get("peakDiscountPercentage")
                or old_r.get("offPeakDiscountPercentage") != new_r.get("offPeakDiscountPercentage")
                or old_r.get("holidayDiscountPercentage") != new_r.get("holidayDiscountPercentage")
            ):
                change_type = "DISCOUNT_MODIFIED"
            elif (
                old_r.get("minimumPassengers") != new_r.get("minimumPassengers")
                or old_r.get("maximumPassengers") != new_r.get("maximumPassengers")
            ):
                change_type = "ELIGIBILITY_MODIFIED"
            elif (
                old_r.get("effectiveFrom") != new_r.get("effectiveFrom")
                or old_r.get("effectiveTo") != new_r.get("effectiveTo")
            ):
                change_type = "EFFECTIVE_DATE_MODIFIED"

            changes.append(
                {
                    "changeType": change_type,
                    "source": "OFFICIAL",
                    "entity": "FARE_RULE",
                    "entityId": rid,
                    "previousValue": old_r,
                    "detectedValue": new_r,
                    "detectedAt": retrieved_at,
                }
            )

    old_ov = current_catalog.get("officialBaseFareOverrides", {})
    new_ov = candidate_catalog.get("officialBaseFareOverrides", {})
    if old_ov != new_ov:
        changes.append(
            {
                "changeType": "OFFICIAL_OVERRIDE_MODIFIED",
                "source": "OFFICIAL",
                "entity": "BASE_FARE_OVERRIDE",
                "entityId": "officialBaseFareOverrides",
                "previousValue": old_ov,
                "detectedValue": new_ov,
                "detectedAt": retrieved_at,
            }
        )

    return changes


def _build_candidate_from_bmrcl_policy(
    current_catalog: dict[str, Any],
    bmrcl_snapshot: dict[str, Any],
    gtfs_snapshot: dict[str, Any] | None,
) -> dict[str, Any]:
    """Build a candidate FareCatalog from structured official BMRCL data or extracted policy."""
    structured = bmrcl_snapshot.get("structuredCatalog")
    if isinstance(structured, dict):
        return copy.deepcopy(structured)

    candidate = copy.deepcopy(current_catalog)
    extracted = bmrcl_snapshot.get("extractedPolicy") or {}
    if not extracted:
        return candidate

    active_id = candidate.get("activeVersionId", "")
    active_version = next(
        (v for v in candidate.get("versions", []) if v.get("id") == active_id),
        candidate.get("versions", [{}])[0],
    )
    eff_from = extracted.get("effectiveFrom") or active_version.get("effectiveFrom", "")

    smart = extracted.get("smartCard") or {}
    day_passes = extracted.get("dayPasses") or {}
    group_tiers = extracted.get("groupTiers") or []

    for rule in candidate.get("rules", []):
        pid = rule.get("fareProductId")
        if pid == "prod-smart-card" and smart:
            if "peakDiscountPercentage" in smart:
                rule["peakDiscountPercentage"] = smart["peakDiscountPercentage"]
            if "offPeakDiscountPercentage" in smart:
                rule["offPeakDiscountPercentage"] = smart["offPeakDiscountPercentage"]
            if eff_from:
                rule["effectiveFrom"] = eff_from
        elif pid == "prod-day-pass" and day_passes:
            pcode = str(rule.get("passCode", ""))
            if pcode.startswith("DAY_PASS_1D_QR") and "1-Day" in day_passes:
                rule["baseFare"] = day_passes["1-Day"]
            elif pcode.startswith("DAY_PASS_3D") and "3-Day" in day_passes:
                rule["baseFare"] = day_passes["3-Day"]
            elif pcode.startswith("DAY_PASS_5D") and "5-Day" in day_passes:
                rule["baseFare"] = day_passes["5-Day"]
            if eff_from:
                rule["effectiveFrom"] = eff_from
        elif pid == "prod-group" and group_tiers:
            for tier in group_tiers:
                if (
                    rule.get("minimumPassengers") == tier.get("minimumPassengers")
                    and rule.get("maximumPassengers") == tier.get("maximumPassengers")
                ):
                    rule["discountPercentage"] = tier["discountPercentage"]
                    if eff_from:
                        rule["effectiveFrom"] = eff_from

    if gtfs_snapshot and gtfs_snapshot.get("feedVersion") and active_version:
        active_version["gtfsFeedVersion"] = gtfs_snapshot["feedVersion"]
    return candidate


def detect_changes(
    *,
    current_catalog: dict[str, Any],
    current_gtfs_fares: dict[str, Any] | None,
    gtfs_snapshot: dict[str, Any] | None = None,
    bmrcl_snapshot: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compare retrieved GTFS + official BMRCL snapshots against current published fares."""
    detected_at = utc_now_iso()
    events: list[dict[str, Any]] = []

    gtfs_status = (gtfs_snapshot or {}).get("status", "UNAVAILABLE")
    bmrcl_status = (bmrcl_snapshot or {}).get("status", "UNAVAILABLE")

    new_gtfs_fares = (
        gtfs_snapshot.get("gtfsFares")
        if gtfs_snapshot and gtfs_status in {"UPDATED", "INITIALIZED", "UNCHANGED"}
        else None
    )

    if gtfs_snapshot and gtfs_status in {"UPDATED", "INITIALIZED"}:
        gtfs_events = _diff_gtfs_matrices(current_gtfs_fares, new_gtfs_fares, detected_at)
        events.extend(gtfs_events)

        old_feed = (current_gtfs_fares or {}).get("feedVersion", "")
        new_feed = gtfs_snapshot.get("feedVersion", "")
        if old_feed != new_feed:
            events.append(
                {
                    "changeType": "GTFS_FEED_VERSION_UPDATED",
                    "source": "GTFS",
                    "entity": "FEED_INFO",
                    "entityId": "feed_version",
                    "previousValue": old_feed,
                    "detectedValue": new_feed,
                    "detectedAt": detected_at,
                }
            )
        if gtfs_snapshot.get("networkDepsChanged"):
            events.append(
                {
                    "changeType": "NETWORK_DEPENDENCY_CHANGED",
                    "source": "GTFS",
                    "entity": "STATIONS_OR_ROUTES",
                    "entityId": "routes_stops",
                    "previousValue": None,
                    "detectedValue": {
                        "lineIds": gtfs_snapshot.get("lineIds", []),
                        "stationCount": len(gtfs_snapshot.get("stationIds", [])),
                    },
                    "detectedAt": detected_at,
                }
            )

    candidate_catalog = copy.deepcopy(current_catalog)
    if bmrcl_snapshot and bmrcl_status in {"UPDATED", "INITIALIZED"}:
        candidate_catalog = _build_candidate_from_bmrcl_policy(
            current_catalog, bmrcl_snapshot, gtfs_snapshot
        )
        official_events = _diff_catalogs(current_catalog, candidate_catalog, detected_at)
        events.extend(official_events)

        if not official_events and bmrcl_status == "UPDATED":
            events.append(
                {
                    "changeType": "OFFICIAL_NOTICE_CHANGED",
                    "source": "OFFICIAL",
                    "entity": "DOCUMENT",
                    "entityId": bmrcl_snapshot.get("sourceUrl", ""),
                    "previousValue": None,
                    "detectedValue": {
                        "contentSha256": bmrcl_snapshot.get("contentSha256", ""),
                        "extractionConfidence": bmrcl_snapshot.get("extractionConfidence", "AMBIGUOUS"),
                        "linkedDocuments": bmrcl_snapshot.get("linkedDocuments", []),
                    },
                    "detectedAt": detected_at,
                }
            )

    fare_change_types = {
        "BASE_FARE_ADDED",
        "BASE_FARE_REMOVED",
        "BASE_FARE_MODIFIED",
        "PRODUCT_ADDED",
        "PRODUCT_REMOVED",
        "PRODUCT_MODIFIED",
        "RULE_ADDED",
        "RULE_REMOVED",
        "RULE_MODIFIED",
        "DISCOUNT_MODIFIED",
        "ELIGIBILITY_MODIFIED",
        "EFFECTIVE_DATE_MODIFIED",
        "OFFICIAL_OVERRIDE_MODIFIED",
        "OFFICIAL_NOTICE_CHANGED",
    }
    fare_events = [e for e in events if e["changeType"] in fare_change_types]
    fingerprint_source = [
        {k: v for k, v in e.items() if k != "detectedAt"} for e in events
    ]
    change_fingerprint = sha256_json(fingerprint_source)

    return {
        "detectedAt": detected_at,
        "hasChanges": len(events) > 0,
        "hasFareChanges": len(fare_events) > 0,
        "changeCount": len(events),
        "fareChangeCount": len(fare_events),
        "changeFingerprint": change_fingerprint,
        "events": events,
        "candidateCatalog": candidate_catalog,
        "candidateGtfsFares": new_gtfs_fares or current_gtfs_fares,
        "evidence": {
            "gtfs": {k: v for k, v in (gtfs_snapshot or {}).items() if k != "gtfsFares"},
            "bmrcl": {k: v for k, v in (bmrcl_snapshot or {}).items() if k != "structuredCatalog"},
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gtfs", type=Path, required=True, help="Path to fetch_gtfs JSON output")
    parser.add_argument("--bmrcl", type=Path, required=True, help="Path to fetch_bmrcl JSON output")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()

    catalog_path = CURRENT_FARES_PATH if CURRENT_FARES_PATH.is_file() else LEGACY_FARES_PATH
    current_catalog = load_json(catalog_path)
    current_gtfs = load_json(GTFS_FARES_PATH) if GTFS_FARES_PATH.is_file() else None
    gtfs_snap = load_json(args.gtfs)
    bmrcl_snap = load_json(args.bmrcl)

    diff = detect_changes(
        current_catalog=current_catalog,
        current_gtfs_fares=current_gtfs,
        gtfs_snapshot=gtfs_snap,
        bmrcl_snapshot=bmrcl_snap,
    )
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(diff, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    else:
        summary = {k: v for k, v in diff.items() if k not in {"candidateCatalog", "candidateGtfsFares"}}
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
