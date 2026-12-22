"""Monitor verified official BMRCL fare and ticket policy sources."""

from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.parse
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

THIS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(THIS_DIR))

from common import (
    APPROVED_BMRCL_HOSTS,
    CURRENT_FARES_PATH,
    LEGACY_FARES_PATH,
    METADATA_PATH,
    fetch_url_with_retry,
    load_json,
    sha256_bytes,
    sha256_json,
    utc_now_iso,
)

OFFICIAL_BMRCL_TICKETS_URL = "https://english.bmrc.co.in/tickets/"

MONTH_MAP = {
    "jan": "01",
    "january": "01",
    "feb": "02",
    "february": "02",
    "mar": "03",
    "march": "03",
    "apr": "04",
    "april": "04",
    "may": "05",
    "jun": "06",
    "june": "06",
    "jul": "07",
    "july": "07",
    "aug": "08",
    "august": "08",
    "sep": "09",
    "sept": "09",
    "september": "09",
    "oct": "10",
    "october": "10",
    "nov": "11",
    "november": "11",
    "dec": "12",
    "december": "12",
}


class _BmrclHtmlExtractor(HTMLParser):
    """Extract normalized visible text, HTML tables, and fare-related official links."""

    def __init__(self, base_url: str) -> None:
        super().__init__(convert_charrefs=True)
        self.base_url = base_url
        self._skip_depth = 0
        self._text_parts: list[str] = []
        self._in_table = False
        self._in_row = False
        self._in_cell = False
        self._tables: list[list[list[str]]] = []
        self._current_table: list[list[str]] = []
        self._current_row: list[str] = []
        self._current_cell: list[str] = []
        self._links: list[dict[str, str]] = []
        self._active_href: str | None = None
        self._active_link_text: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in {"script", "style", "noscript", "svg"}:
            self._skip_depth += 1
            return
        if self._skip_depth:
            return
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if t in {"p", "div", "li", "h1", "h2", "h3", "h4", "tr", "br", "footer", "header", "section"}:
            self._text_parts.append("\n")
        if t == "table":
            self._in_table = True
            self._current_table = []
        elif t == "tr" and self._in_table:
            self._in_row = True
            self._current_row = []
        elif t in {"td", "th"} and self._in_row:
            self._in_cell = True
            self._current_cell = []
        elif t == "a" and attr_map.get("href"):
            self._active_href = urllib.parse.urljoin(self.base_url, attr_map["href"].strip())
            self._active_link_text = []

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in {"script", "style", "noscript", "svg"} and self._skip_depth:
            self._skip_depth -= 1
            return
        if self._skip_depth:
            return
        if t in {"td", "th"} and self._in_cell:
            self._current_row.append(" ".join("".join(self._current_cell).split()))
            self._in_cell = False
        elif t == "tr" and self._in_row:
            if any(self._current_row):
                self._current_table.append(self._current_row)
            self._in_row = False
        elif t == "table" and self._in_table:
            if self._current_table:
                self._tables.append(self._current_table)
            self._in_table = False
        elif t == "a" and self._active_href is not None:
            label = " ".join("".join(self._active_link_text).split())
            self._links.append({"label": label, "url": self._active_href})
            self._active_href = None
            self._active_link_text = []
        if t in {"p", "div", "li", "h1", "h2", "h3", "h4", "tr", "br"}:
            self._text_parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth:
            return
        cleaned = " ".join(data.split())
        if not cleaned:
            return
        self._text_parts.append(cleaned + " ")
        if self._in_cell:
            self._current_cell.append(cleaned + " ")
        if self._active_href is not None:
            self._active_link_text.append(cleaned + " ")

    def result(self) -> tuple[str, list[list[list[str]]], list[dict[str, str]]]:
        lines = [line.strip() for line in "".join(self._text_parts).splitlines()]
        normalized_lines = [line for line in lines if line]
        # Ignore volatile page-generated timestamp/copyright lines so benign page refreshes don't false-trigger.
        filtered = [
            line
            for line in normalized_lines
            if not re.match(r"^(last updated|updated on|copyright|©)\b", line, re.I)
        ]
        return "\n".join(filtered), self._tables, self._links


def normalize_effective_date(raw_text: str) -> str | None:
    iso_match = re.search(
        r"(?:effective\s+from|w\.?e\.?f\.?|from)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2})",
        raw_text,
        re.I,
    )
    if iso_match:
        return iso_match.group(1)

    dmy_num = re.search(
        r"(?:effective\s+from|w\.?e\.?f\.?|from)\s*[:\-]?\s*(\d{1,2})[./-](\d{1,2})[./-](\d{4})",
        raw_text,
        re.I,
    )
    if dmy_num:
        d, m, y = int(dmy_num.group(1)), int(dmy_num.group(2)), int(dmy_num.group(3))
        if 1 <= m <= 12 and 1 <= d <= 31:
            return f"{y:04d}-{m:02d}-{d:02d}"

    dmy_word = re.search(
        r"(?:effective\s+from|w\.?e\.?f\.?|from)\s*[:\-]?\s*(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})",
        raw_text,
        re.I,
    )
    if dmy_word:
        d = int(dmy_word.group(1))
        month = MONTH_MAP.get(dmy_word.group(2).casefold())
        y = int(dmy_word.group(3))
        if month and 1 <= d <= 31:
            return f"{y:04d}-{month}-{d:02d}"

    return None


def _extract_structured_from_text(text: str, tables: list[list[list[str]]]) -> dict[str, Any]:
    """Extract verifiable BMRCL policy signals without fragile CSS/DOM assumptions."""
    extracted: dict[str, Any] = {}
    low = text.casefold()

    # Minimum / maximum token fare slab mention, e.g. "Rs. 10 to Rs. 90" or "₹10 - ₹90"
    slab_match = re.search(
        r"(?:minimum|fare|token)[^.\n]{0,40}?(?:rs\.?|inr|₹)\s*(\d+)[^.\n]{0,20}?(?:to|-|–)\s*(?:rs\.?|inr|₹)?\s*(\d+)",
        text,
        re.I,
    )
    if slab_match:
        extracted["baseFareRangeInr"] = {
            "min": int(slab_match.group(1)),
            "max": int(slab_match.group(2)),
        }

    # Smart card peak / off-peak discounts
    peak_match = re.search(
        r"(\d+(?:\.\d+)?)\s*%\s*(?:discount|concession)?[^.\n]{0,50}?peak",
        text,
        re.I,
    )
    offpeak_match = re.search(
        r"(\d+(?:\.\d+)?)\s*%\s*(?:discount|concession)?[^.\n]{0,50}?off[- ]?peak",
        text,
        re.I,
    )
    generic_sc_match = re.search(
        r"smart\s*card[^.\n]{0,80}?(\d+(?:\.\d+)?)\s*%",
        text,
        re.I,
    )
    smart_card: dict[str, float] = {}
    if peak_match:
        smart_card["peakDiscountPercentage"] = float(peak_match.group(1))
    elif generic_sc_match:
        smart_card["peakDiscountPercentage"] = float(generic_sc_match.group(1))
    if offpeak_match:
        smart_card["offPeakDiscountPercentage"] = float(offpeak_match.group(1))
    if smart_card:
        extracted["smartCard"] = smart_card

    # Group ticket tiers
    group_tiers: list[dict[str, Any]] = []
    for match in re.finditer(
        r"(\d+)\s*(?:to|-|–)\s*(\d+)\s*passengers?[^.\n]{0,50}?(\d+(?:\.\d+)?)\s*%",
        text,
        re.I,
    ):
        group_tiers.append(
            {
                "minimumPassengers": int(match.group(1)),
                "maximumPassengers": int(match.group(2)),
                "discountPercentage": float(match.group(3)),
            }
        )
    if group_tiers:
        extracted["groupTiers"] = group_tiers

    # Day passes from text or table rows
    day_passes: dict[str, float] = {}
    for days, label in (("1", "1-Day"), ("3", "3-Day"), ("5", "5-Day")):
        m = re.search(
            rf"{days}[- ]?day[^.\n]{{0,50}}?(?:rs\.?|inr|₹)\s*(\d+(?:\.\d+)?)",
            text,
            re.I,
        )
        if m:
            day_passes[label] = float(m.group(1))
    for table in tables:
        for row in table:
            joined = " ".join(row)
            for days, label in (("1", "1-Day"), ("3", "3-Day"), ("5", "5-Day")):
                if re.search(rf"\b{days}[- ]?day\b", joined, re.I):
                    price_m = re.search(r"(?:rs\.?|inr|₹)\s*(\d+(?:\.\d+)?)", joined, re.I)
                    if price_m:
                        day_passes.setdefault(label, float(price_m.group(1)))
    if day_passes:
        extracted["dayPasses"] = day_passes

    # Categories mentioned
    categories: list[str] = []
    for keyword, code in (
        ("token", "TOKEN"),
        ("qr", "QR"),
        ("smart card", "SMART_CARD"),
        ("ncmc", "SMART_CARD"),
        ("group ticket", "GROUP"),
        ("day pass", "DAY_PASS"),
    ):
        if keyword in low and code not in categories:
            categories.append(code)
    if categories:
        extracted["categories"] = categories

    eff_date = normalize_effective_date(text)
    if eff_date:
        extracted["effectiveFrom"] = eff_date

    return extracted


def parse_bmrcl_html(
    html_bytes: bytes,
    *,
    source_url: str = OFFICIAL_BMRCL_TICKETS_URL,
    previous_content_sha: str = "",
) -> dict[str, Any]:
    """Parse official BMRCL HTML safely, extracting text, tables, PDF links, and confidence."""
    retrieved_at = utc_now_iso()
    raw_sha = sha256_bytes(html_bytes)
    try:
        html_text = html_bytes.decode("utf-8")
    except UnicodeDecodeError:
        html_text = html_bytes.decode("latin-1", errors="replace")

    if not html_text.strip() or "<" not in html_text:
        return {
            "sourceName": "BMRCL Official Tickets",
            "sourceType": "OFFICIAL",
            "sourceUrl": source_url,
            "retrievedAt": retrieved_at,
            "status": "INVALID",
            "error": "Official BMRCL response is empty or not valid HTML.",
            "rawSha256": raw_sha,
        }

    parser = _BmrclHtmlExtractor(source_url)
    parser.feed(html_text)
    parser.close()
    normalized_text, tables, links = parser.result()

    if len(normalized_text) < 40:
        return {
            "sourceName": "BMRCL Official Tickets",
            "sourceType": "OFFICIAL",
            "sourceUrl": source_url,
            "retrievedAt": retrieved_at,
            "status": "INVALID",
            "error": "Official BMRCL page contained insufficient readable content.",
            "rawSha256": raw_sha,
        }

    fare_links = [
        lnk
        for lnk in links
        if any(tok in (lnk["label"] + " " + lnk["url"]).casefold() for tok in ("fare", "tariff", "ticket", "pass", ".pdf"))
    ]
    content_payload = {"text": normalized_text, "tables": tables, "fareLinks": fare_links}
    content_sha = sha256_json(content_payload)
    extracted = _extract_structured_from_text(normalized_text, tables)

    has_clear_structure = bool(
        extracted.get("smartCard")
        or extracted.get("dayPasses")
        or extracted.get("baseFareRangeInr")
        or extracted.get("groupTiers")
    )
    confidence = "STRUCTURED" if has_clear_structure and extracted.get("effectiveFrom") else "AMBIGUOUS"

    if previous_content_sha and content_sha == previous_content_sha:
        status = "UNCHANGED"
    else:
        status = "UPDATED" if previous_content_sha else "INITIALIZED"

    return {
        "sourceName": "BMRCL Official Tickets",
        "sourceType": "OFFICIAL",
        "sourceUrl": source_url,
        "retrievedAt": retrieved_at,
        "status": status,
        "rawSha256": raw_sha,
        "contentSha256": content_sha,
        "extractionConfidence": confidence,
        "extractedPolicy": extracted,
        "linkedDocuments": fare_links[:20],
        "tables": tables[:10],
        "evidenceExcerpt": normalized_text[:4000],
    }


def parse_bmrcl_structured_json(
    raw_json: dict[str, Any],
    *,
    source_url: str = OFFICIAL_BMRCL_TICKETS_URL,
    previous_content_sha: str = "",
) -> dict[str, Any]:
    """Load an official structured BMRCL fare dataset (preferred over HTML scraping)."""
    retrieved_at = utc_now_iso()
    if not isinstance(raw_json, dict) or "versions" not in raw_json and "extractedPolicy" not in raw_json and "products" not in raw_json:
        return {
            "sourceName": "BMRCL Official Structured Dataset",
            "sourceType": "OFFICIAL",
            "sourceUrl": source_url,
            "retrievedAt": retrieved_at,
            "status": "INVALID",
            "error": "Structured official BMRCL document missing required fare keys.",
        }

    # Normalize volatile timestamps if comparing content
    comparable = {k: v for k, v in raw_json.items() if k not in {"retrievedAt", "checkedAt"}}
    content_sha = sha256_json(comparable)
    status = "UNCHANGED" if previous_content_sha and content_sha == previous_content_sha else ("UPDATED" if previous_content_sha else "INITIALIZED")

    return {
        "sourceName": str(raw_json.get("source") or "BMRCL Official Structured Dataset"),
        "sourceType": "OFFICIAL",
        "sourceUrl": str(raw_json.get("sourceUrl") or source_url),
        "retrievedAt": retrieved_at,
        "status": status,
        "rawSha256": content_sha,
        "contentSha256": content_sha,
        "extractionConfidence": "STRUCTURED",
        "structuredCatalog": raw_json if {"products", "rules"}.issubset(raw_json.keys()) else None,
        "extractedPolicy": raw_json.get("extractedPolicy", {}),
        "linkedDocuments": raw_json.get("linkedDocuments", []),
    }


def fetch_bmrcl_snapshot(
    *,
    official_json_path: Path | None = None,
    html_path: Path | None = None,
    source_url: str = OFFICIAL_BMRCL_TICKETS_URL,
    previous_metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Monitor official BMRCL sources, preferring structured data over HTML parsing."""
    prev_meta = (previous_metadata or {}).get("sources", {}).get("bmrcl", {})
    prev_sha = prev_meta.get("contentSha256", "")
    prev_etag = prev_meta.get("etag", "")

    if official_json_path is not None:
        if not official_json_path.is_file():
            return {
                "sourceName": "BMRCL Official Tickets",
                "sourceType": "OFFICIAL",
                "sourceUrl": str(official_json_path),
                "retrievedAt": utc_now_iso(),
                "status": "UNAVAILABLE",
                "error": f"Official structured JSON file not found: {official_json_path}",
            }
        try:
            data = load_json(official_json_path)
        except (OSError, json.JSONDecodeError) as exc:
            return {
                "sourceName": "BMRCL Official Tickets",
                "sourceType": "OFFICIAL",
                "sourceUrl": str(official_json_path),
                "retrievedAt": utc_now_iso(),
                "status": "INVALID",
                "error": f"Malformed official JSON document: {exc}",
            }
        return parse_bmrcl_structured_json(data, source_url=source_url, previous_content_sha=prev_sha)

    if html_path is not None:
        if not html_path.is_file():
            return {
                "sourceName": "BMRCL Official Tickets",
                "sourceType": "OFFICIAL",
                "sourceUrl": str(html_path),
                "retrievedAt": utc_now_iso(),
                "status": "UNAVAILABLE",
                "error": f"Official HTML file not found: {html_path}",
            }
        return parse_bmrcl_html(html_path.read_bytes(), source_url=source_url, previous_content_sha=prev_sha)

    resp = fetch_url_with_retry(
        source_url,
        allowed_hosts=APPROVED_BMRCL_HOSTS,
        etag=prev_etag or None,
    )
    if not resp.get("ok"):
        return {
            "sourceName": "BMRCL Official Tickets",
            "sourceType": "OFFICIAL",
            "sourceUrl": source_url,
            "retrievedAt": resp["retrievedAt"],
            "status": "UNAVAILABLE",
            "error": str(resp.get("error", "Official BMRCL endpoint unreachable")),
        }

    if resp.get("notModified"):
        return {
            "sourceName": "BMRCL Official Tickets",
            "sourceType": "OFFICIAL",
            "sourceUrl": source_url,
            "retrievedAt": resp["retrievedAt"],
            "status": "UNCHANGED",
            "contentSha256": prev_sha,
            "etag": prev_etag,
            "extractionConfidence": "STRUCTURED",
            "extractedPolicy": {},
            "linkedDocuments": [],
        }

    ctype = str(resp.get("contentType", "")).casefold()
    if "application/json" in ctype:
        try:
            payload = json.loads(resp["body"].decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            return {
                "sourceName": "BMRCL Official Tickets",
                "sourceType": "OFFICIAL",
                "sourceUrl": resp["url"],
                "retrievedAt": resp["retrievedAt"],
                "status": "INVALID",
                "error": f"Malformed official JSON response: {exc}",
            }
        result = parse_bmrcl_structured_json(payload, source_url=resp["url"], previous_content_sha=prev_sha)
        result["etag"] = resp.get("etag", "")
        return result

    result = parse_bmrcl_html(resp["body"], source_url=resp["url"], previous_content_sha=prev_sha)
    result["etag"] = resp.get("etag", "")
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--official-json", type=Path, help="Optional structured official JSON file")
    parser.add_argument("--html", type=Path, help="Optional local official HTML snapshot")
    parser.add_argument("--url", default=OFFICIAL_BMRCL_TICKETS_URL)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()

    prev_meta = load_json(METADATA_PATH) if METADATA_PATH.is_file() else None
    result = fetch_bmrcl_snapshot(
        official_json_path=args.official_json,
        html_path=args.html,
        source_url=args.url,
        previous_metadata=prev_meta,
    )
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    else:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] in {"UNCHANGED", "UPDATED", "INITIALIZED"} else 1


if __name__ == "__main__":
    raise SystemExit(main())
