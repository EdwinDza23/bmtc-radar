"""Generate human-readable Markdown and JSON fare monitoring reports."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

THIS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(THIS_DIR))

from common import REPORTS_DIR, load_json, utc_now_iso, write_json_atomic, write_text_atomic


def render_markdown_report(report_data: dict[str, Any]) -> str:
    generated_at = report_data["generatedAt"]
    decision = report_data["decision"]
    validation = report_data["validation"]
    diff = report_data["diff"]
    ev = diff.get("evidence", {})
    gtfs = ev.get("gtfs", {})
    bmrcl = ev.get("bmrcl", {})

    lines = [
        "# Bengaluru Metro Fare Monitoring Report",
        "",
        f"- **Generated (UTC):** {generated_at}",
        f"- **Decision:** `{decision['decision']}`",
        f"- **Summary:** {decision['reason']}",
        f"- **Changes detected:** {diff.get('changeCount', 0)} ({diff.get('fareChangeCount', 0)} fare-related)",
        f"- **Change fingerprint:** `{diff.get('changeFingerprint', '')[:16]}`",
        "",
        "## 1. Source Monitoring Status",
        "",
        "| Source | Status | Version / Confidence | Checksum (SHA-256) | URL |",
        "|---|---|---|---|---|",
        f"| GTFS | `{gtfs.get('status', 'N/A')}` | `{gtfs.get('feedVersion', '—')}` | `{str(gtfs.get('archiveSha256', '—'))[:16]}` | {gtfs.get('sourceUrl', '—')} |",
        f"| BMRCL Official | `{bmrcl.get('status', 'N/A')}` | `{bmrcl.get('extractionConfidence', '—')}` | `{str(bmrcl.get('contentSha256', '—'))[:16]}` | {bmrcl.get('sourceUrl', '—')} |",
        "",
    ]

    if gtfs.get("error"):
        lines.append(f"> **GTFS error:** {gtfs['error']}")
    if bmrcl.get("error"):
        lines.append(f"> **BMRCL error:** {bmrcl['error']}")
    if gtfs.get("error") or bmrcl.get("error"):
        lines.append("")

    lines.extend([
        "## 2. Validation Results",
        "",
        f"- **Valid:** `{validation.get('valid')}`",
        f"- **Errors:** {validation.get('errorCount', 0)}",
        f"- **Warnings:** {validation.get('warningCount', 0)}",
        "",
    ])

    for err in validation.get("errors", []):
        lines.append(f"- [ERROR] {err}")
    for warn in validation.get("warnings", []):
        lines.append(f"- [WARN] {warn}")
    if validation.get("errors") or validation.get("warnings"):
        lines.append("")

    lines.extend(["## 3. Detected Changes", ""])
    events = diff.get("events", [])
    if not events:
        lines.append("No fare or source structure changes detected.")
    else:
        lines.extend([
            "| Type | Source | Entity | Previous | Detected |",
            "|---|---|---|---|---|",
        ])
        for event in events[:50]:
            prev_val = json.dumps(event.get("previousValue"), ensure_ascii=False)
            det_val = json.dumps(event.get("detectedValue"), ensure_ascii=False)
            lines.append(
                f"| `{event.get('changeType')}` | {event.get('source')} | `{event.get('entityId', '')}` | `{prev_val[:60]}` | `{det_val[:60]}` |"
            )
        if len(events) > 50:
            lines.append(f"\n_Showing first 50 of {len(events)} change events._")

    if decision.get("requiresManualApproval"):
        lines.extend([
            "",
            "## 4. Manual Approval Checklist",
            "",
            "- [ ] Confirm official BMRCL notice/tariff matches proposed candidate rules.",
            "- [ ] Verify effective date and affected ticket categories.",
            "- [ ] Run `python scripts/fare-monitor/publish_fares.py approve` or merge approved PR.",
        ])

    return "\n".join(lines) + "\n"


def generate_reports(
    *,
    diff_result: dict[str, Any],
    validation_result: dict[str, Any],
    decision_result: dict[str, Any],
    out_dir: Path = REPORTS_DIR,
    write_timestamped: bool = True,
) -> dict[str, Path]:
    generated_at = utc_now_iso()
    report_payload = {
        "schema": 1,
        "generatedAt": generated_at,
        "decision": decision_result,
        "validation": validation_result,
        "diff": {k: v for k, v in diff_result.items() if k not in {"candidateCatalog", "candidateGtfsFares"}},
    }
    markdown = render_markdown_report(report_payload)

    latest_json = out_dir / "latest-report.json"
    latest_md = out_dir / "latest-report.md"
    json_targets: dict[Path, Any] = {latest_json: report_payload}

    written: dict[str, Path] = {"latestJson": latest_json, "latestMd": latest_md}
    if write_timestamped:
        stamp = generated_at.replace(":", "").replace("-", "").replace("+00:00", "Z")
        ts_json = out_dir / f"{stamp}-fare-report.json"
        ts_md = out_dir / f"{stamp}-fare-report.md"
        json_targets[ts_json] = report_payload
        write_text_atomic(ts_md, markdown)
        written["timestampedJson"] = ts_json
        written["timestampedMd"] = ts_md

    write_json_atomic(json_targets)
    write_text_atomic(latest_md, markdown)
    return written


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--diff", type=Path, required=True)
    parser.add_argument("--validation", type=Path, required=True)
    parser.add_argument("--out-dir", type=Path, default=REPORTS_DIR)
    args = parser.parse_args()

    diff_data = load_json(args.diff)
    val_payload = load_json(args.validation)
    paths = generate_reports(
        diff_result=diff_data,
        validation_result=val_payload["validation"],
        decision_result=val_payload["decision"],
        out_dir=args.out_dir,
    )
    print(json.dumps({k: str(v) for k, v in paths.items()}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
