"""Comprehensive unit and integration tests for Metro Phase 5 fare monitoring."""

from __future__ import annotations

import copy
import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

THIS_DIR = Path(__file__).resolve().parent
ROOT = THIS_DIR.parents[1]
sys.path.insert(0, str(THIS_DIR))

from common import LEGACY_FARES_PATH, NETWORK_PATH, load_json, validate_approved_url
from detect_changes import detect_changes
from fetch_bmrcl import fetch_bmrcl_snapshot, parse_bmrcl_html
from fetch_gtfs import fetch_gtfs_snapshot, inspect_gtfs_bytes
from generate_report import generate_reports
from publish_fares import publish_candidate, rollback_version, stage_for_approval
from run_pipeline import run_monitoring_pipeline
from validate_fares import evaluate_publishing_decision, validate_catalog


def make_gtfs_zip_bytes(
    *,
    price_a_b: str = "20",
    feed_version: str = "2026-12-23-test",
    corrupt: bool = False,
) -> bytes:
    if corrupt:
        return b"not-a-valid-zip-archive"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "routes.txt",
            "route_id,agency_id,route_short_name,route_long_name,route_type,route_color,route_text_color\n"
            "purple,bmrcl,P,Purple Line,1,92278E,FFFFFF\n",
        )
        zf.writestr(
            "stops.txt",
            "stop_id,stop_name,stop_lat,stop_lon,zone_id,location_type,parent_station\n"
            "majestic,Majestic,12.9757,77.5728,majestic,0,\n"
            "mg_road,MG Road,12.9755,77.6066,mg_road,0,\n",
        )
        zf.writestr(
            "trips.txt",
            "route_id,service_id,trip_id,trip_headsign,direction_id,shape_id\n"
            "purple,MF,t1,MG Road,0,\n",
        )
        zf.writestr(
            "stop_times.txt",
            "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n"
            "t1,06:00:00,06:00:00,majestic,1\n"
            "t1,06:05:00,06:05:00,mg_road,2\n",
        )
        zf.writestr(
            "feed_info.txt",
            "feed_publisher_name,feed_publisher_url,feed_lang,feed_version\n"
            f"India GTFS,https://github.com/reclaimchennai/India_GTFS,en,{feed_version}\n",
        )
        zf.writestr(
            "fare_attributes.txt",
            "fare_id,price,currency_type,payment_method,transfers,agency_id\n"
            f"bmrcl_INR{price_a_b},{price_a_b},INR,1,,bmrcl\n",
        )
        zf.writestr(
            "fare_rules.txt",
            "fare_id,route_id,origin_id,destination_id\n"
            f"bmrcl_INR{price_a_b},purple,majestic,mg_road\n",
        )
    return buf.getvalue()


SAMPLE_BMRCL_HTML = """<!doctype html>
<html>
  <head><title>BMRCL Tickets</title></head>
  <body>
    <main>
      <h1>Namma Metro Tickets & Fares</h1>
      <p>Effective from 2026-12-23</p>
      <p>Token single-journey fare ranges from Rs. 10 to Rs. 90.</p>
      <p>Smart Card users receive 5% discount in peak hours and 10% discount in off-peak hours.</p>
      <p>Group Ticket: 25 to 99 passengers get 15% discount; 100 to 1000 passengers get 20% discount.</p>
      <table>
        <tr><th>Pass</th><th>Fare</th></tr>
        <tr><td>1-Day Mobile QR Pass</td><td>Rs. 250</td></tr>
        <tr><td>3-Day Mobile QR Pass</td><td>Rs. 550</td></tr>
        <tr><td>5-Day Mobile QR Pass</td><td>Rs. 850</td></tr>
      </table>
      <a href="/uploads/fare-chart-2026.pdf">Download Official Tariff PDF</a>
    </main>
    <footer><p>Last Updated: 23 Dec 2026 00:05 IST</p></footer>
  </body>
</html>
"""


class FareMonitorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.real_catalog = load_json(LEGACY_FARES_PATH)
        cls.real_network = load_json(NETWORK_PATH)

    def test_gtfs_monitoring_changes_duplicates_invalid_and_unavailable(self) -> None:
        raw_v1 = make_gtfs_zip_bytes(price_a_b="20", feed_version="v1")
        snap1 = inspect_gtfs_bytes(raw_v1, source_url="https://github.com/reclaimchennai/India_GTFS/raw/main/karnataka/bengaluru/metro.zip")
        self.assertEqual(snap1["status"], "INITIALIZED")
        self.assertEqual(snap1["feedVersion"], "v1")

        # Duplicate identical archive -> UNCHANGED
        snap_dup = inspect_gtfs_bytes(
            raw_v1,
            source_url="https://github.com/reclaimchennai/India_GTFS/raw/main/karnataka/bengaluru/metro.zip",
            previous_gtfs_fares=snap1["gtfsFares"],
            previous_file_checksums=snap1["fileChecksums"],
        )
        self.assertEqual(snap_dup["status"], "UNCHANGED")
        self.assertFalse(snap_dup["fareFilesChanged"])

        # Changed fare -> UPDATED
        raw_v2 = make_gtfs_zip_bytes(price_a_b="25", feed_version="v2")
        snap2 = inspect_gtfs_bytes(
            raw_v2,
            source_url="https://github.com/reclaimchennai/India_GTFS/raw/main/karnataka/bengaluru/metro.zip",
            previous_gtfs_fares=snap1["gtfsFares"],
            previous_file_checksums=snap1["fileChecksums"],
        )
        self.assertEqual(snap2["status"], "UPDATED")
        self.assertTrue(snap2["fareFilesChanged"])

        # Corrupt ZIP -> INVALID
        bad_zip = inspect_gtfs_bytes(b"corrupt", source_url="https://github.com/reclaimchennai/India_GTFS/raw/main/karnataka/bengaluru/metro.zip")
        self.assertEqual(bad_zip["status"], "INVALID")

        # Unavailable archive -> UNAVAILABLE (never UNCHANGED)
        missing = fetch_gtfs_snapshot(archive_path=Path("nonexistent-metro.zip"))
        self.assertEqual(missing["status"], "UNAVAILABLE")

    def test_bmrcl_monitoring_ignores_volatile_timestamps_and_rejects_invalid_and_unapproved(self) -> None:
        p1 = parse_bmrcl_html(SAMPLE_BMRCL_HTML.encode("utf-8"))
        self.assertEqual(p1["status"], "INITIALIZED")
        self.assertEqual(p1["extractionConfidence"], "STRUCTURED")
        self.assertEqual(p1["extractedPolicy"]["dayPasses"]["1-Day"], 250.0)
        self.assertEqual(p1["extractedPolicy"]["effectiveFrom"], "2026-12-23")

        # Changing only the footer timestamp does NOT trigger a false fare change
        modified_ts = SAMPLE_BMRCL_HTML.replace("23 Dec 2026 00:05 IST", "24 Dec 2026 09:00 IST")
        p_same = parse_bmrcl_html(modified_ts.encode("utf-8"), previous_content_sha=p1["contentSha256"])
        self.assertEqual(p_same["status"], "UNCHANGED")

        # Changing actual Day Pass price triggers UPDATED
        modified_price = SAMPLE_BMRCL_HTML.replace("Rs. 250", "Rs. 260")
        p_changed = parse_bmrcl_html(modified_price.encode("utf-8"), previous_content_sha=p1["contentSha256"])
        self.assertEqual(p_changed["status"], "UPDATED")
        self.assertEqual(p_changed["extractedPolicy"]["dayPasses"]["1-Day"], 260.0)

        # Invalid HTML / empty response
        bad_html = parse_bmrcl_html(b"plain text without tags")
        self.assertEqual(bad_html["status"], "INVALID")

        # Unavailable file
        unavail = fetch_bmrcl_snapshot(html_path=Path("nonexistent-bmrcl.html"))
        self.assertEqual(unavail["status"], "UNAVAILABLE")

        # Unapproved host blocked
        with self.assertRaises(ValueError):
            validate_approved_url("https://evil.example.com/tickets/")

    def test_validation_checks_catch_invalid_fields_values_dates_refs_and_conflicts(self) -> None:
        valid = validate_catalog(self.real_catalog, network=self.real_network)
        self.assertTrue(valid["valid"])

        # Missing required fields
        missing_fields = copy.deepcopy(self.real_catalog)
        del missing_fields["products"]
        self.assertFalse(validate_catalog(missing_fields)["valid"])

        # Negative fare & bad currency
        bad_val = copy.deepcopy(self.real_catalog)
        bad_val["rules"][0]["baseFare"] = -10
        bad_val["rules"][0]["currency"] = "USD"
        res_bad_val = validate_catalog(bad_val)
        self.assertFalse(res_bad_val["valid"])
        self.assertGreaterEqual(res_bad_val["errorCount"], 2)

        # Invalid effective dates
        bad_dates = copy.deepcopy(self.real_catalog)
        bad_dates["versions"][0]["effectiveFrom"] = "2026-12-30"
        bad_dates["versions"][0]["effectiveTo"] = "2026-12-01"
        self.assertFalse(validate_catalog(bad_dates)["valid"])

        # Unsupported discount on DAY_PASS & unknown station reference
        bad_rule = copy.deepcopy(self.real_catalog)
        day_pass_rule = next(r for r in bad_rule["rules"] if r["fareProductId"] == "prod-day-pass")
        day_pass_rule["discountPercentage"] = 10
        bad_rule["rules"][0]["originStationId"] = "nonexistent_station"
        res_bad_rule = validate_catalog(bad_rule, network=self.real_network)
        self.assertFalse(res_bad_rule["valid"])

    def test_publishing_policies_auto_publish_gtfs_only_conflict_and_rollback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            fares_dir = tmp_path / "fares"
            legacy_fares = tmp_path / "fares.json"
            gtfs_fares_path = tmp_path / "fares-gtfs.json"
            reports_dir = tmp_path / "reports"

            # Seed initial version in temp dir
            base_catalog = copy.deepcopy(self.real_catalog)
            legacy_fares.write_text(json.dumps(base_catalog), encoding="utf-8")
            gtfs_snap_init = inspect_gtfs_bytes(
                make_gtfs_zip_bytes(price_a_b="20", feed_version="v1"),
                source_url="https://github.com/reclaimchennai/India_GTFS/raw/main/karnataka/bengaluru/metro.zip",
            )
            gtfs_fares_path.write_text(json.dumps(gtfs_snap_init["gtfsFares"]), encoding="utf-8")

            # 1. GTFS-only fare change -> MANUAL_APPROVAL_REQUIRED (must NOT auto-publish)
            gtfs_zip_v1 = tmp_path / "gtfs_v1.zip"
            gtfs_zip_v1.write_bytes(make_gtfs_zip_bytes(price_a_b="20", feed_version="v1"))
            gtfs_zip_changed = tmp_path / "gtfs_v2.zip"
            gtfs_zip_changed.write_bytes(make_gtfs_zip_bytes(price_a_b="30", feed_version="v2"))
            bmrcl_same_json = tmp_path / "bmrcl_same.json"
            bmrcl_same_json.write_text(json.dumps(base_catalog), encoding="utf-8")

            # Prime metadata with both sources matching baseline -> NO_CHANGE
            res_prime = run_monitoring_pipeline(
                gtfs_archive=gtfs_zip_v1,
                bmrcl_json=bmrcl_same_json,
                fares_dir=fares_dir,
                legacy_fares_path=legacy_fares,
                gtfs_fares_path=gtfs_fares_path,
                network_path=None,
                reports_dir=reports_dir,
            )
            self.assertEqual(res_prime["decision"], "NO_CHANGE")

            res_gtfs_only = run_monitoring_pipeline(
                gtfs_archive=gtfs_zip_changed,
                bmrcl_json=bmrcl_same_json,
                fares_dir=fares_dir,
                legacy_fares_path=legacy_fares,
                gtfs_fares_path=gtfs_fares_path,
                network_path=None,
                reports_dir=reports_dir,
            )
            self.assertEqual(res_gtfs_only["decision"], "MANUAL_APPROVAL_REQUIRED")
            self.assertIsNotNone(res_gtfs_only["stagedPath"])
            # Active version must remain unchanged!
            self.assertEqual(load_json(legacy_fares)["activeVersionId"], "bmrcl-2026-12-v1")

            # 2. Confirmed official structured BMRCL change -> AUTO_PUBLISH
            official_updated = copy.deepcopy(base_catalog)
            official_updated["versions"][0]["effectiveFrom"] = "2026-01-01"
            for r in official_updated["rules"]:
                if r.get("passCode") == "DAY_PASS_1D_QR":
                    r["baseFare"] = 260
            bmrcl_updated_json = tmp_path / "bmrcl_updated.json"
            bmrcl_updated_json.write_text(json.dumps(official_updated), encoding="utf-8")

            res_auto = run_monitoring_pipeline(
                gtfs_archive=gtfs_zip_v1,
                bmrcl_json=bmrcl_updated_json,
                fares_dir=fares_dir,
                legacy_fares_path=legacy_fares,
                gtfs_fares_path=gtfs_fares_path,
                network_path=None,
                reports_dir=reports_dir,
            )
            self.assertEqual(res_auto["decision"], "AUTO_PUBLISH")
            published_id = res_auto["publishResult"]["versionId"]
            self.assertEqual(load_json(fares_dir / "current.json")["activeVersionId"], published_id)
            self.assertEqual(load_json(legacy_fares)["activeVersionId"], published_id)
            self.assertTrue((fares_dir / "versions" / f"{published_id}.json").is_file())
            self.assertTrue((fares_dir / "versions" / "bmrcl-2026-12-v1.json").is_file())

            # 3. Future effective date -> SCHEDULED without replacing active current price early
            future_catalog = copy.deepcopy(load_json(fares_dir / "current.json"))
            future_catalog["versions"][-1]["effectiveFrom"] = "2099-01-01"
            for r in future_catalog["rules"]:
                if r.get("passCode") == "DAY_PASS_1D_QR":
                    r["baseFare"] = 300
            sched_res = publish_candidate(
                candidate_catalog=future_catalog,
                change_summary="Future tariff schedule",
                validation_result={"valid": True, "errorCount": 0, "warningCount": 0},
                fares_dir=fares_dir,
                legacy_fares_path=legacy_fares,
                gtfs_fares_path=None,
                today_iso="2026-12-23",
            )
            self.assertTrue(sched_res["scheduled"])
            # Active version stays published_id, NOT future scheduled id!
            self.assertEqual(load_json(fares_dir / "current.json")["activeVersionId"], published_id)

            # 4. Validation failure refuses publish and retains previous active config
            broken_catalog = copy.deepcopy(load_json(fares_dir / "current.json"))
            broken_catalog["rules"][0]["baseFare"] = -99
            with self.assertRaises(ValueError):
                publish_candidate(
                    candidate_catalog=broken_catalog,
                    change_summary="Broken fare",
                    validation_result={"valid": False, "errorCount": 1, "warningCount": 0},
                    fares_dir=fares_dir,
                    legacy_fares_path=legacy_fares,
                    gtfs_fares_path=None,
                )
            self.assertEqual(load_json(fares_dir / "current.json")["activeVersionId"], published_id)

            # 5. Rollback restores v1 while preserving newer version snapshots and audit history
            rb = rollback_version(
                target_version_id="bmrcl-2026-12-v1",
                reason="Revert test update",
                actor="qa-reviewer",
                fares_dir=fares_dir,
                legacy_fares_path=legacy_fares,
            )
            self.assertEqual(rb["restoredVersionId"], "bmrcl-2026-12-v1")
            self.assertEqual(load_json(fares_dir / "current.json")["activeVersionId"], "bmrcl-2026-12-v1")
            self.assertTrue((fares_dir / "versions" / f"{published_id}.json").is_file())
            meta = load_json(fares_dir / "metadata.json")
            self.assertEqual(meta["auditLog"][-1]["action"], "ROLLED_BACK")
            self.assertGreaterEqual(len(meta["versions"]), 3)

            # 6. Reports generated on disk
            self.assertTrue((reports_dir / "latest-report.md").is_file())
            self.assertTrue((reports_dir / "latest-report.json").is_file())

    def test_ci_workflow_has_schedule_dispatch_concurrency_and_secret_protection(self) -> None:
        wf_path = ROOT / ".github" / "workflows" / "metro-fare-monitor.yml"
        self.assertTrue(wf_path.is_file(), "Missing CI workflow file")
        wf_text = wf_path.read_text(encoding="utf-8")
        self.assertIn("schedule:", wf_text)
        self.assertIn("cron:", wf_text)
        self.assertIn("workflow_dispatch:", wf_text)
        self.assertIn("cancel-in-progress: false", wf_text)
        self.assertIn("secrets.GITHUB_TOKEN", wf_text)
        self.assertIn("upload-artifact", wf_text)
        self.assertIn("gh pr create", wf_text)


if __name__ == "__main__":
    unittest.main()
