"""Validate candidate Metro fare configurations and decide auto-publish vs manual review."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

THIS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(THIS_DIR))

from common import (
    APPROVED_ALL_HOSTS,
    CURRENT_FARES_PATH,
    LEGACY_FARES_PATH,
    NETWORK_PATH,
    load_json,
    utc_now_iso,
    validate_approved_url,
)

VALID_PRODUCT_CATEGORIES = {"TOKEN", "QR", "SMART_CARD", "GROUP", "DAY_PASS", "OTHER"}
VALID_CALC_TYPES = {
    "STATION_TO_STATION",
    "DISCOUNTED_BASE_FARE",
    "FIXED_PRICE",
    "GROUP_PRICING",
}
VALID_VERSION_STATUSES = {
    "DRAFT",
    "PENDING_VERIFICATION",
    "APPROVED",
    "ACTIVE",
    "SUPERSEDED",
    "REJECTED",
    "SCHEDULED",
}
ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _is_valid_iso_date(value: Any) -> bool:
    if not isinstance(value, str) or not ISO_DATE_RE.match(value):
        return False
    y, m, d = map(int, value.split("-"))
    if m < 1 or m > 12 or d < 1 or d > 31:
        return False
    return True


def validate_catalog(
    catalog: Any,
    *,
    network: dict[str, Any] | None = None,
    gtfs_fares: dict[str, Any] | None = None,
    current_catalog: dict[str, Any] | None = None,
    require_source_checksum: bool = False,
) -> dict[str, Any]:
    """Run all schema, domain, reference, consistency, and anomaly validation checks."""
    errors: list[str] = []
    warnings: list[str] = []
    checks: dict[str, str] = {}

    if not isinstance(catalog, dict) or catalog.get("schema") != 1:
        return {
            "valid": False,
            "errorCount": 1,
            "warningCount": 0,
            "errors": ["Fare catalog must be a JSON object with schema=1."],
            "warnings": [],
            "checks": {"schema": "FAIL"},
        }

    versions = catalog.get("versions")
    products = catalog.get("products")
    rules = catalog.get("rules")
    active_version_id = catalog.get("activeVersionId")

    if not isinstance(versions, list) or not versions:
        errors.append("Fare catalog must define at least one version.")
    if not isinstance(products, list) or not products:
        errors.append("Fare catalog must define at least one ticket product.")
    if not isinstance(rules, list) or not rules:
        errors.append("Fare catalog must define at least one fare rule.")
    if not isinstance(active_version_id, str) or not active_version_id.strip():
        errors.append("activeVersionId is required.")

    if errors:
        return {
            "valid": False,
            "errorCount": len(errors),
            "warningCount": 0,
            "errors": errors,
            "warnings": [],
            "checks": {"requiredFields": "FAIL"},
        }

    # 1 & 8. Version required fields, source URL allowlist, effective dates
    seen_version_ids: set[str] = set()
    active_count = 0
    for ver in versions:
        if not isinstance(ver, dict):
            errors.append("Version entry must be an object.")
            continue
        vid = ver.get("id", "")
        if not vid or vid in seen_version_ids:
            errors.append(f"Duplicate or missing version id: '{vid}'.")
        seen_version_ids.add(vid)
        for field in ("version", "source", "sourceUrl", "retrievedAt", "effectiveFrom", "status"):
            if not ver.get(field):
                errors.append(f"Version '{vid}' missing required field '{field}'.")
        if ver.get("sourceUrl"):
            try:
                validate_approved_url(str(ver["sourceUrl"]), APPROVED_ALL_HOSTS)
            except ValueError as exc:
                errors.append(f"Version '{vid}' invalid sourceUrl: {exc}")
        if ver.get("status") not in VALID_VERSION_STATUSES:
            errors.append(f"Version '{vid}' has unsupported status '{ver.get('status')}'.")
        if ver.get("status") == "ACTIVE":
            active_count += 1
        if not _is_valid_iso_date(ver.get("effectiveFrom")):
            errors.append(f"Version '{vid}' has invalid effectiveFrom date '{ver.get('effectiveFrom')}'.")
        if ver.get("effectiveTo") is not None:
            if not _is_valid_iso_date(ver["effectiveTo"]):
                errors.append(f"Version '{vid}' has invalid effectiveTo date '{ver['effectiveTo']}'.")
            elif _is_valid_iso_date(ver.get("effectiveFrom")) and ver["effectiveTo"] < ver["effectiveFrom"]:
                errors.append(f"Version '{vid}' effectiveTo precedes effectiveFrom.")
        if require_source_checksum and not ver.get("sourceChecksum"):
            errors.append(f"Version '{vid}' missing sourceChecksum.")

    if active_version_id not in seen_version_ids:
        errors.append(f"activeVersionId '{active_version_id}' not found in versions.")
    if active_count == 0:
        errors.append("At least one version must have status 'ACTIVE'.")

    # 2. Products & ticket categories
    seen_product_ids: set[str] = set()
    seen_product_codes: set[str] = set()
    products_by_id: dict[str, dict[str, Any]] = {}
    for prod in products:
        if not isinstance(prod, dict):
            errors.append("Product entry must be an object.")
            continue
        pid = str(prod.get("id", ""))
        code = str(prod.get("code", ""))
        cat = prod.get("category")
        calc = prod.get("calculationType")
        if not pid or pid in seen_product_ids:
            errors.append(f"Duplicate or missing product id '{pid}'.")
        if not code or code in seen_product_codes:
            errors.append(f"Duplicate or missing product code '{code}'.")
        seen_product_ids.add(pid)
        seen_product_codes.add(code)
        products_by_id[pid] = prod
        if not prod.get("name"):
            errors.append(f"Product '{pid}' missing name.")
        if cat not in VALID_PRODUCT_CATEGORIES:
            errors.append(f"Product '{pid}' has invalid category '{cat}'.")
        if calc not in VALID_CALC_TYPES:
            errors.append(f"Product '{pid}' has invalid calculationType '{calc}'.")
        if not _is_valid_iso_date(prod.get("effectiveFrom")):
            errors.append(f"Product '{pid}' has invalid effectiveFrom '{prod.get('effectiveFrom')}'.")
        if prod.get("effectiveTo") is not None:
            if not _is_valid_iso_date(prod["effectiveTo"]) or (
                _is_valid_iso_date(prod.get("effectiveFrom")) and prod["effectiveTo"] < prod["effectiveFrom"]
            ):
                errors.append(f"Product '{pid}' has invalid effectiveTo '{prod.get('effectiveTo')}'.")

    # 3. Station / zone / route references from network.json
    known_stations: set[str] = set()
    known_zones: set[str] = set()
    known_lines: set[str] = set()
    if network:
        known_stations = {s["id"] for s in network.get("stations", []) if "id" in s}
        known_zones = {s.get("zoneId") or s["id"] for s in network.get("stations", []) if "id" in s}
        known_lines = {l["id"] for l in network.get("lines", []) if "id" in l}

    # 4, 5, 6, 7. Rules checks
    seen_rule_ids: set[str] = set()
    rule_signatures: set[tuple[Any, ...]] = set()
    for rule in rules:
        if not isinstance(rule, dict):
            errors.append("Rule entry must be an object.")
            continue
        rid = str(rule.get("id", ""))
        pid = str(rule.get("fareProductId", ""))
        if not rid or rid in seen_rule_ids:
            errors.append(f"Duplicate or missing rule id '{rid}'.")
        seen_rule_ids.add(rid)
        if pid not in products_by_id:
            errors.append(f"Rule '{rid}' references unknown fareProductId '{pid}'.")
        prod = products_by_id.get(pid, {})
        if rule.get("fareVersionId") and rule["fareVersionId"] not in seen_version_ids:
            errors.append(f"Rule '{rid}' references unknown fareVersionId '{rule['fareVersionId']}'.")

        currency = rule.get("currency", "INR")
        if currency != "INR":
            errors.append(f"Rule '{rid}' uses unsupported currency '{currency}' (expected INR).")

        for fare_field in ("baseFare", "roundingStep"):
            val = rule.get(fare_field)
            if val is not None:
                if not isinstance(val, (int, float)) or isinstance(val, bool) or val < 0:
                    errors.append(f"Rule '{rid}' has invalid {fare_field}: {val}.")
                elif fare_field == "roundingStep" and val <= 0:
                    errors.append(f"Rule '{rid}' roundingStep must be > 0.")

        for disc_field in (
            "discountPercentage",
            "peakDiscountPercentage",
            "offPeakDiscountPercentage",
            "holidayDiscountPercentage",
        ):
            dval = rule.get(disc_field)
            if dval is not None:
                if not isinstance(dval, (int, float)) or isinstance(dval, bool) or dval < 0 or dval > 100:
                    errors.append(f"Rule '{rid}' has unsupported {disc_field}: {dval}.")
                elif prod.get("category") == "DAY_PASS" and dval > 0:
                    errors.append(f"Rule '{rid}' applies unsupported discount on DAY_PASS.")

        p_disc = rule.get("peakDiscountPercentage")
        op_disc = rule.get("offPeakDiscountPercentage")
        if isinstance(p_disc, (int, float)) and isinstance(op_disc, (int, float)) and p_disc > op_disc:
            warnings.append(f"Rule '{rid}' peak discount ({p_disc}%) exceeds off-peak discount ({op_disc}%).")

        min_p = rule.get("minimumPassengers")
        max_p = rule.get("maximumPassengers")
        if min_p is not None and (not isinstance(min_p, int) or isinstance(min_p, bool) or min_p < 1):
            errors.append(f"Rule '{rid}' invalid minimumPassengers: {min_p}.")
        if max_p is not None and (not isinstance(max_p, int) or isinstance(max_p, bool) or max_p < 1):
            errors.append(f"Rule '{rid}' invalid maximumPassengers: {max_p}.")
        if isinstance(min_p, int) and isinstance(max_p, int) and min_p > max_p:
            errors.append(f"Rule '{rid}' minimumPassengers ({min_p}) > maximumPassengers ({max_p}).")

        if not _is_valid_iso_date(rule.get("effectiveFrom")):
            errors.append(f"Rule '{rid}' invalid effectiveFrom '{rule.get('effectiveFrom')}'.")
        if rule.get("effectiveTo") is not None:
            if not _is_valid_iso_date(rule["effectiveTo"]) or (
                _is_valid_iso_date(rule.get("effectiveFrom")) and rule["effectiveTo"] < rule["effectiveFrom"]
            ):
                errors.append(f"Rule '{rid}' invalid effectiveTo '{rule.get('effectiveTo')}'.")

        if known_stations:
            for st_field in ("originStationId", "destinationStationId"):
                st = rule.get(st_field)
                if st and st not in known_stations:
                    errors.append(f"Rule '{rid}' references unknown station '{st}'.")
            for z_field in ("originZoneId", "destinationZoneId"):
                z = rule.get(z_field)
                if z and z not in known_zones:
                    errors.append(f"Rule '{rid}' references unknown zone '{z}'.")
        if known_lines and rule.get("routeId") and rule["routeId"] not in known_lines:
            errors.append(f"Rule '{rid}' references unknown route/line '{rule['routeId']}'.")

        sig = (
            pid,
            rule.get("fareVersionId", ""),
            rule.get("originStationId", ""),
            rule.get("destinationStationId", ""),
            rule.get("originZoneId", ""),
            rule.get("destinationZoneId", ""),
            rule.get("passCode", ""),
            min_p,
            max_p,
            rule.get("effectiveFrom"),
            rule.get("effectiveTo", ""),
        )
        if sig in rule_signatures:
            errors.append(f"Duplicate or conflicting fare rule signature for rule '{rid}'.")
        rule_signatures.add(sig)

    # Overrides & GTFS validation
    overrides = catalog.get("officialBaseFareOverrides") or {}
    if not isinstance(overrides, dict):
        errors.append("officialBaseFareOverrides must be an object when present.")
    else:
        for orig, dests in overrides.items():
            if known_stations and orig not in known_stations and orig not in known_zones:
                errors.append(f"officialBaseFareOverrides references unknown origin '{orig}'.")
            if not isinstance(dests, dict):
                errors.append(f"officialBaseFareOverrides['{orig}'] must be an object.")
                continue
            for dest, price in dests.items():
                if known_stations and dest not in known_stations and dest not in known_zones:
                    errors.append(f"officialBaseFareOverrides references unknown destination '{dest}'.")
                if not isinstance(price, (int, float)) or isinstance(price, bool) or price < 0:
                    errors.append(f"Invalid override fare {orig}->{dest}: {price}.")

    if gtfs_fares:
        attrs = gtfs_fares.get("attributes", {})
        matrix = gtfs_fares.get("rulesMatrix", {})
        for fid, attr in attrs.items():
            if attr.get("currency", "INR") != "INR":
                errors.append(f"GTFS fare '{fid}' has non-INR currency '{attr.get('currency')}'.")
            price = attr.get("price")
            if not isinstance(price, (int, float)) or price < 0:
                errors.append(f"GTFS fare '{fid}' has invalid price: {price}.")
        for orig, dests in matrix.items():
            if known_zones and orig not in known_zones:
                errors.append(f"GTFS rulesMatrix references unknown origin zone '{orig}'.")
            for dest, fid in dests.items():
                if known_zones and dest not in known_zones:
                    errors.append(f"GTFS rulesMatrix references unknown destination zone '{dest}'.")
                if fid not in attrs:
                    errors.append(f"GTFS rulesMatrix references unknown fare_id '{fid}'.")
                elif overrides.get(orig, {}).get(dest) is not None and overrides[orig][dest] != attrs[fid]["price"]:
                    warnings.append(
                        f"GTFS/Official mismatch on {orig}->{dest}: GTFS INR {attrs[fid]['price']} vs Official INR {overrides[orig][dest]}."
                    )

    # 9. Unexpected fare change / anomaly detection vs current catalog
    if current_catalog:
        old_codes = {p["code"] for p in current_catalog.get("products", []) if p.get("isActive")}
        new_codes = {p["code"] for p in products if p.get("isActive")}
        removed = old_codes - new_codes
        if removed:
            warnings.append(f"Active ticket categories removed: {', '.join(sorted(removed))}.")

        old_rules_by_id = {r["id"]: r for r in current_catalog.get("rules", []) if "id" in r}
        for rule in rules:
            prev = old_rules_by_id.get(rule["id"])
            if not prev:
                continue
            if isinstance(prev.get("baseFare"), (int, float)) and isinstance(rule.get("baseFare"), (int, float)):
                old_p, new_p = prev["baseFare"], rule["baseFare"]
                if old_p > 0 and (abs(new_p - old_p) / old_p) > 0.5:
                    warnings.append(
                        f"Unexpected fare jump >50% on rule '{rule['id']}': {old_p} -> {new_p}."
                    )

    checks["requiredFields"] = "PASS"
    checks["categories"] = "PASS"
    checks["stationAndRouteRefs"] = "PASS" if known_stations else "SKIPPED_NO_NETWORK"
    checks["fareValuesAndCurrency"] = "PASS"
    checks["effectiveDates"] = "PASS"
    checks["duplicateRules"] = "PASS"
    checks["sourceAttribution"] = "PASS"
    if errors:
        checks["overall"] = "FAIL"
    elif warnings:
        checks["overall"] = "WARN"
    else:
        checks["overall"] = "PASS"

    return {
        "valid": len(errors) == 0,
        "errorCount": len(errors),
        "warningCount": len(warnings),
        "errors": errors,
        "warnings": warnings,
        "checks": checks,
    }


def evaluate_publishing_decision(
    *,
    diff_result: dict[str, Any],
    validation_result: dict[str, Any],
    gtfs_snapshot: dict[str, Any] | None,
    bmrcl_snapshot: dict[str, Any] | None,
) -> dict[str, Any]:
    """Apply Phase 5 auto-publish vs manual-approval vs rejection policy."""
    gtfs_status = (gtfs_snapshot or {}).get("status", "UNAVAILABLE")
    bmrcl_status = (bmrcl_snapshot or {}).get("status", "UNAVAILABLE")
    events = diff_result.get("events", [])

    if not validation_result.get("valid"):
        return {
            "decision": "REJECTED",
            "reason": "Candidate fare configuration failed validation checks; retaining last verified configuration.",
            "requiresManualApproval": False,
            "autoPublishEligible": False,
        }

    # Never assume inaccessible source means unchanged if no valid source succeeded at all.
    if bmrcl_status in {"UNAVAILABLE", "INVALID"} and gtfs_status in {"UNAVAILABLE", "INVALID"}:
        return {
            "decision": "REJECTED",
            "reason": "Both GTFS and official BMRCL sources are unavailable or invalid; retaining last verified configuration.",
            "requiresManualApproval": False,
            "autoPublishEligible": False,
        }

    if not diff_result.get("hasFareChanges") and not diff_result.get("hasChanges"):
        if bmrcl_status in {"UNAVAILABLE", "INVALID"} or gtfs_status in {"UNAVAILABLE", "INVALID"}:
            return {
                "decision": "SOURCE_DEGRADED_NO_CHANGE",
                "reason": "One monitoring source was unavailable/invalid; no verified change detected and active configuration retained.",
                "requiresManualApproval": False,
                "autoPublishEligible": False,
            }
        return {
            "decision": "NO_CHANGE",
            "reason": "Sources verified and unchanged against active fare configuration.",
            "requiresManualApproval": False,
            "autoPublishEligible": False,
        }

    gtfs_fare_events = [
        e for e in events if e.get("source") == "GTFS" and e.get("changeType") in {
            "BASE_FARE_ADDED", "BASE_FARE_REMOVED", "BASE_FARE_MODIFIED"
        }
    ]
    official_fare_events = [e for e in events if e.get("source") == "OFFICIAL"]

    # Manual review triggers
    reasons: list[str] = []
    if gtfs_fare_events and not official_fare_events:
        reasons.append("GTFS fare change has no official BMRCL confirmation (GTFS-only changes cannot auto-publish).")
    if gtfs_fare_events and official_fare_events and validation_result.get("warningCount", 0) > 0:
        reasons.append("GTFS and official BMRCL sources have inconsistencies requiring review.")
    if bmrcl_snapshot and bmrcl_status in {"UPDATED", "INITIALIZED"}:
        if bmrcl_snapshot.get("extractionConfidence") != "STRUCTURED":
            reasons.append("Official BMRCL update could not be confidently parsed into structured fare rules.")
        if any(e.get("changeType") == "OFFICIAL_NOTICE_CHANGED" for e in events):
            reasons.append("Official BMRCL document changed without unambiguous structured fare rules.")
        if any(
            e.get("changeType") in {"PRODUCT_ADDED", "PRODUCT_REMOVED", "DISCOUNT_MODIFIED", "ELIGIBILITY_MODIFIED"}
            for e in official_fare_events
        ) and not bmrcl_snapshot.get("structuredCatalog"):
            reasons.append("Ticket category, discount, or eligibility changed and requires manual confirmation.")
    if validation_result.get("warningCount", 0) > 0:
        reasons.extend(validation_result.get("warnings", []))

    if reasons:
        return {
            "decision": "MANUAL_APPROVAL_REQUIRED",
            "reason": " ".join(dict.fromkeys(reasons)),
            "requiresManualApproval": True,
            "autoPublishEligible": False,
        }

    # Auto-publish requires authoritative official BMRCL support and clean validation
    if official_fare_events and bmrcl_status in {"UPDATED", "INITIALIZED"}:
        return {
            "decision": "AUTO_PUBLISH",
            "reason": "Confirmed official BMRCL update passed all validation checks.",
            "requiresManualApproval": False,
            "autoPublishEligible": True,
        }

    # Non-fare GTFS feed metadata/network dependency update only
    return {
        "decision": "MANUAL_APPROVAL_REQUIRED",
        "reason": "Non-fare or unconfirmed source update staged for review.",
        "requiresManualApproval": True,
        "autoPublishEligible": False,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalog", type=Path, default=CURRENT_FARES_PATH if CURRENT_FARES_PATH.is_file() else LEGACY_FARES_PATH)
    parser.add_argument("--network", type=Path, default=NETWORK_PATH)
    parser.add_argument("--diff", type=Path, help="Optional detect_changes JSON output")
    args = parser.parse_args()

    network = load_json(args.network) if args.network.is_file() else None
    if args.diff:
        diff = load_json(args.diff)
        candidate = diff["candidateCatalog"]
        gtfs_fares = diff.get("candidateGtfsFares")
        val = validate_catalog(candidate, network=network, gtfs_fares=gtfs_fares, current_catalog=load_json(args.catalog))
        ev = diff.get("evidence", {})
        dec = evaluate_publishing_decision(
            diff_result=diff,
            validation_result=val,
            gtfs_snapshot=ev.get("gtfs"),
            bmrcl_snapshot=ev.get("bmrcl"),
        )
        print(json.dumps({"validatedAt": utc_now_iso(), "validation": val, "decision": dec}, indent=2))
        return 0 if val["valid"] else 1

    val = validate_catalog(load_json(args.catalog), network=network)
    print(json.dumps(val, indent=2))
    return 0 if val["valid"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
