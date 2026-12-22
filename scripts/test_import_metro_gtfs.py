"""Unit and integration tests for scripts/import_metro_gtfs.py."""

from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from import_metro_gtfs import build, main, write_atomic


def make_zip(path: Path, files: dict[str, str]) -> None:
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, content in files.items():
            zf.writestr(name, content)


MINIMAL_VALID_FILES = {
    "routes.txt": (
        "route_id,agency_id,route_short_name,route_long_name,route_type,route_color,route_text_color\n"
        "purple,bmrcl,P,Purple Line,1,92278E,FFFFFF\n"
        "green,bmrcl,G,Green Line,1,4CAF47,000000\n"
    ),
    "stops.txt": (
        "stop_id,stop_name,stop_lat,stop_lon,zone_id,location_type,parent_station\n"
        "majestic,Majestic,12.9757,77.5728,,1,\n"
        "majestic:purple,Majestic,12.9757,77.5728,majestic,0,majestic\n"
        "majestic:green,Majestic,12.9757,77.5728,majestic,0,majestic\n"
        "mg_road,MG Road,12.9755,77.6066,mg_road,0,\n"
        "lalbagh,Lalbagh,12.9467,77.5801,lalbagh,0,\n"
    ),
    "calendar.txt": (
        "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
        "MF,1,1,1,1,1,0,0,20261207,20271207\n"
    ),
    "shapes.txt": (
        "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n"
        "p_shape,12.9757,77.5728,1\n"
        "p_shape,12.9755,77.6066,2\n"
    ),
    "trips.txt": (
        "route_id,service_id,trip_id,trip_headsign,direction_id,shape_id\n"
        "purple,MF,t_p1,MG Road,0,p_shape\n"
        "green,MF,t_g1,Lalbagh,0,\n"
    ),
    "stop_times.txt": (
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n"
        "t_p1,06:00:00,06:00:00,majestic:purple,1\n"
        "t_p1,06:05:00,06:05:00,mg_road,2\n"
        "t_g1,06:10:00,06:10:00,majestic:green,1\n"
        "t_g1,06:15:00,06:15:00,lalbagh,2\n"
    ),
}


class MetroGtfsImporterTests(unittest.TestCase):
    def test_consolidates_interchange_and_handles_missing_optional_files(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            zip_path = tmp_path / "metro.zip"
            status_path = tmp_path / "status.json"
            make_zip(zip_path, MINIMAL_VALID_FILES)
            status_path.write_text(
                json.dumps(
                    {
                        "lines": {
                            "purple": {"status": "OPERATIONAL", "source": "BMRCL", "lastVerifiedAt": "2026-12-22"},
                            # green intentionally omitted to test unverified line guardrail
                        }
                    }
                ),
                encoding="utf-8",
            )

            network, shapes, schedules, fares, validation = build(zip_path, status_path)
            self.assertEqual(network["counts"]["stations"], 3)
            self.assertEqual(network["counts"]["interchangeStations"], 1)
            majestic = next(s for s in network["stations"] if s["id"] == "majestic")
            self.assertTrue(majestic["isInterchange"])
            self.assertEqual(majestic["lineIds"], ["green", "purple"])
            self.assertEqual(majestic["platformStopIds"], ["majestic:green", "majestic:purple"])

            purple = next(l for l in network["lines"] if l["id"] == "purple")
            green = next(l for l in network["lines"] if l["id"] == "green")
            self.assertTrue(purple["isJourneyEnabled"])
            self.assertEqual(green["status"], "DATA_UNAVAILABLE")
            self.assertFalse(green["isJourneyEnabled"])
            self.assertIn("p_shape", shapes)
            self.assertEqual(len(schedules["trips"]), 2)
            self.assertEqual(fares["ruleCount"], 0)
            self.assertTrue(validation["valid"])

    def test_rejects_broken_coordinates_and_preserves_existing_atomic_output(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            out_dir = tmp_path / "out"
            write_atomic(out_dir, {"network.json": {"schema": 1, "marker": "previous"}})

            bad_zip = tmp_path / "bad.zip"
            bad_files = dict(MINIMAL_VALID_FILES)
            bad_files["stops.txt"] = (
                "stop_id,stop_name,stop_lat,stop_lon,zone_id,location_type,parent_station\n"
                "bad,Bad Stop,199.0,77.5,bad,0,\n"
            )
            make_zip(bad_zip, bad_files)

            exit_code = main_with_args(bad_zip, out_dir)
            self.assertEqual(exit_code, 1)
            preserved = json.loads((out_dir / "network.json").read_text(encoding="utf-8"))
            self.assertEqual(preserved["marker"], "previous")

    def test_rejects_missing_required_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            zip_path = Path(tmp) / "missing.zip"
            files = dict(MINIMAL_VALID_FILES)
            del files["trips.txt"]
            make_zip(zip_path, files)
            with self.assertRaises(ValueError):
                build(zip_path, None)


def main_with_args(zip_path: Path, out_dir: Path) -> int:
    import sys

    prev = sys.argv
    try:
        sys.argv = ["import_metro_gtfs.py", str(zip_path), "--out-dir", str(out_dir)]
        return main()
    finally:
        sys.argv = prev


if __name__ == "__main__":
    unittest.main()
