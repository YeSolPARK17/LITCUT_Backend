"""Build a conservative Kaggle-to-LITCUT content mapping (read-only DB access)."""

from __future__ import annotations

import csv
import json
import subprocess
import os
import socket
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from difflib import SequenceMatcher
from pathlib import Path
import re
import sys


MAPPING_DIR = Path(__file__).resolve().parent
REC_DIR = MAPPING_DIR.parent
PROJECT_DIR = REC_DIR.parent
PROCESSED_DIR = REC_DIR / "data" / "processed"
OUTPUT_PATH = MAPPING_DIR / "content_mapping.csv"
REPORT_PATH = REC_DIR / "reports" / "mapping_report.md"
DB_HELPER = MAPPING_DIR / "read_content_db.js"
FIELDS = [
    "source", "kaggle_id", "kaggle_title", "normalized_title", "kaggle_year",
    "kaggle_director", "content_type", "litcut_content_id", "litcut_title",
    "litcut_year", "tmdb_id", "candidate_title", "candidate_year", "similarity",
    "match_status", "match_confidence", "match_method", "match_reason",
]
WS_RE = re.compile(r"\s+")
TMDB_BASE_URL = "https://api.themoviedb.org/3"
TMDB_WORKERS = 6


def force_ipv4_dns() -> None:
    """Work around a host IPv6 route that resolves but cannot reach TMDB."""
    original = socket.getaddrinfo

    def ipv4_getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
        return original(host, port, socket.AF_INET, type, proto, flags)

    socket.getaddrinfo = ipv4_getaddrinfo


def normalize_title(value: str) -> str:
    text = unicodedata.normalize("NFKC", (value or "")).casefold().strip()
    text = "".join(" " if unicodedata.category(ch)[0] in {"P", "S"} else ch for ch in text)
    return WS_RE.sub(" ", text).strip()


def year_from(value: str) -> str:
    match = re.search(r"(?:18|19|20|21)\d{2}", str(value or ""))
    return match.group(0) if match else ""


def read_rows(name: str) -> list[dict[str, str]]:
    path = PROCESSED_DIR / name
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def read_existing_mapping() -> list[dict[str, str]]:
    with OUTPUT_PATH.open("r", encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def load_db() -> dict:
    result = subprocess.run(
        ["node", str(DB_HELPER)], cwd=PROJECT_DIR,
        capture_output=True, check=False,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.decode("utf-8", errors="replace").strip() or "DB read helper failed")
    return json.loads(result.stdout.decode("utf-8"))


def load_tmdb_key() -> str:
    key = os.environ.get("TMDB_API_KEY", "").strip()
    if key:
        return key
    env_path = PROJECT_DIR / ".env"
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        if name.strip() == "TMDB_API_KEY":
            return value.strip().strip("\"'")
    raise RuntimeError("TMDB_API_KEY is not configured")


def request_tmdb(source: dict[str, str], api_key: str) -> dict:
    media = "movie" if source["content_type"] == "MOVIE" else "tv"
    bearer_token = api_key.startswith("eyJ") or api_key.count(".") == 2
    params = {
        "language": "ko-KR", "query": source["kaggle_title"],
        "include_adult": "false", "page": "1",
    }
    if not bearer_token:
        params["api_key"] = api_key
    if source["kaggle_year"]:
        params["primary_release_year" if media == "movie" else "first_air_date_year"] = source["kaggle_year"]
    url = f"{TMDB_BASE_URL}/search/{media}?{urllib.parse.urlencode(params)}"
    last_error = ""
    for attempt in range(4):
        try:
            headers = {"Accept": "application/json", "User-Agent": "LITCUT-Mapping/1.0"}
            if bearer_token:
                headers["Authorization"] = f"Bearer {api_key}"
            request = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(request, timeout=20) as response:
                payload = json.loads(response.read().decode("utf-8"))
            return {"results": payload.get("results", []), "error": ""}
        except urllib.error.HTTPError as error:
            last_error = f"HTTP {error.code}"
            if error.code == 429 or error.code >= 500:
                time.sleep(1.5 * (attempt + 1))
                continue
            break
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as error:
            last_error = type(error).__name__
            time.sleep(1.0 * (attempt + 1))
    return {"results": [], "error": last_error or "request failed"}


def tmdb_candidate_fields(item: dict, content_type: str) -> tuple[str, str, str, str]:
    if content_type == "MOVIE":
        title = item.get("title") or ""
        original = item.get("original_title") or ""
        date = item.get("release_date") or ""
    else:
        title = item.get("name") or ""
        original = item.get("original_name") or ""
        date = item.get("first_air_date") or ""
    return title, original, year_from(date), str(item.get("id") or "")


def apply_tmdb_result(row: dict[str, str], result: dict) -> None:
    if result["error"]:
        row.update(match_reason=f"TMDB search failed: {result['error']}", match_method="tmdb_search_error")
        return
    candidates = []
    for item in result["results"]:
        title, original, year, tmdb_id = tmdb_candidate_fields(item, row["content_type"])
        title_score = max(
            SequenceMatcher(None, row["normalized_title"], normalize_title(title)).ratio(),
            SequenceMatcher(None, row["normalized_title"], normalize_title(original)).ratio(),
        )
        exact_title = row["normalized_title"] in {normalize_title(title), normalize_title(original)}
        exact_year = bool(row["kaggle_year"] and year == row["kaggle_year"])
        candidates.append({"title": title or original, "year": year, "id": tmdb_id, "score": title_score, "exact": exact_title and exact_year})
    exact = [candidate for candidate in candidates if candidate["exact"]]
    if len(exact) == 1:
        candidate = exact[0]
        row.update(
            tmdb_id=candidate["id"], candidate_title=candidate["title"], candidate_year=candidate["year"],
            similarity="1.0", match_status="TMDB_CANDIDATE", match_confidence="1.0",
            match_method="tmdb_title_year_type", match_reason="TMDB normalized title + year + type match; not present in LITCUT DB",
        )
    elif len(exact) > 1:
        candidate = exact[0]
        row.update(
            candidate_title=candidate["title"], candidate_year=candidate["year"], similarity="1.0",
            match_status="AMBIGUOUS", match_confidence="0.0", match_method="multiple_tmdb_exact_candidates",
            match_reason="multiple TMDB results match normalized title + year + type; no automatic selection",
        )
    elif candidates:
        candidate = max(candidates, key=lambda value: value["score"])
        row.update(candidate_title=candidate["title"], candidate_year=candidate["year"], similarity=f"{candidate['score']:.4f}")
        if candidate["score"] >= 0.75:
            row.update(
                tmdb_id=candidate["id"], match_status="TMDB_CANDIDATE", match_confidence=f"{candidate['score']:.4f}",
                match_method="tmdb_fuzzy_candidate_only", match_reason="TMDB title similarity candidate; title/year/type exact match not satisfied",
            )
        else:
            row.update(match_reason="TMDB returned results but no sufficiently similar safe candidate", match_method="tmdb_no_safe_candidate")
    else:
        row.update(match_reason="TMDB returned no candidate", match_method="tmdb_no_results")


def enrich_unmatched_with_tmdb(rows: list[dict[str, str]], api_key: str) -> dict[str, int]:
    targets = [row for row in rows if row["match_status"] == "UNMATCHED"]
    errors = 0
    with ThreadPoolExecutor(max_workers=TMDB_WORKERS) as executor:
        futures = {executor.submit(request_tmdb, row, api_key): row for row in targets}
        completed = 0
        for future in as_completed(futures):
            row = futures[future]
            result = future.result()
            errors += int(bool(result["error"]))
            apply_tmdb_result(row, result)
            completed += 1
            if completed % 100 == 0 or completed == len(targets):
                print(f"TMDB progress {completed}/{len(targets)}", flush=True)
    return {"searched": len(targets), "errors": errors}


def build_sources() -> list[dict[str, str]]:
    movies: dict[tuple[str, str, str], dict[str, str]] = {}
    for row in read_rows("Koreanmovie_review_processed.csv"):
        title = row["MOVIE_NM"].strip()
        normalized = row.get("normalized_title") or normalize_title(title)
        year = year_from(row.get("OPN_DE", ""))
        director = row.get("DRCTR_NM", "").strip()
        key = (normalized, year, normalize_title(director))
        movies.setdefault(key, {
            "source": "movie", "kaggle_id": "", "kaggle_title": title,
            "normalized_title": normalized, "kaggle_year": year,
            "kaggle_director": director, "content_type": "MOVIE",
        })

    dramas: dict[tuple[str, str, str], dict[str, str]] = {}
    for row in read_rows("korean_drama_processed.csv"):
        title = row["drama_name"].strip()
        normalized = row.get("normalized_title") or normalize_title(title)
        year = year_from(row.get("year", ""))
        key = (row.get("kdrama_id", ""), normalized, year)
        dramas.setdefault(key, {
            "source": "drama", "kaggle_id": row.get("kdrama_id", ""),
            "kaggle_title": title, "normalized_title": normalized,
            "kaggle_year": year, "kaggle_director": row.get("director", "").strip(),
            "content_type": "DRAMA",
        })
    return list(movies.values()) + list(dramas.values())


def empty_result(source: dict[str, str]) -> dict[str, str]:
    return {**{field: "" for field in FIELDS}, **source}


def assign(row: dict[str, str], db: dict, status: str, confidence: str, method: str, reason: str) -> None:
    row.update({
        "litcut_content_id": str(db.get("content_id", "")),
        "litcut_title": db.get("title", ""),
        "litcut_year": year_from(db.get("release_year", "")),
        "tmdb_id": str(db.get("tmdb_id", "")), "match_status": status,
        "match_confidence": confidence, "match_method": method, "match_reason": reason,
    })


def map_sources(sources: list[dict[str, str]], contents: list[dict]) -> list[dict[str, str]]:
    active = [item for item in contents if not item.get("deleted_at")]
    for item in active:
        item["normalized_title"] = normalize_title(item.get("title", ""))
        item["year"] = year_from(item.get("release_year", "") or item.get("release_date", ""))
    by_type_title: dict[tuple[str, str], list[dict]] = defaultdict(list)
    by_type: dict[str, list[dict]] = defaultdict(list)
    for item in active:
        by_type_title[(item["content_type"], item["normalized_title"])].append(item)
        by_type[item["content_type"]].append(item)

    output = []
    for source in sources:
        row = empty_result(source)
        exact = by_type_title[(source["content_type"], source["normalized_title"])]
        year = source["kaggle_year"]
        same_year = [item for item in exact if year and item["year"] == year]
        near_year = [item for item in exact if year and item["year"] and abs(int(item["year"]) - int(year)) == 1]
        if len(same_year) == 1:
            assign(row, same_year[0], "MATCHED_HIGH", "1.0", "title_year_type", "normalized title + year + type match")
        elif len(same_year) > 1:
            row.update(match_status="AMBIGUOUS", match_confidence="0.0", match_method="multiple_exact_candidates", match_reason="multiple LITCUT rows share normalized title, year, and type")
        elif len(exact) == 1 and (not year or not exact[0]["year"]):
            assign(row, exact[0], "MATCHED_MEDIUM", "0.85", "title_type_missing_year", "unique normalized title + type; year missing on one side")
        elif len(near_year) == 1 and len(exact) == 1:
            assign(row, near_year[0], "MATCHED_MEDIUM", "0.8", "title_type_year_plus_minus_1", "unique normalized title + type; year differs by one")
        elif exact:
            row.update(match_status="AMBIGUOUS", match_confidence="0.0", match_method="title_collision_or_year_conflict", match_reason="normalized title exists but year is conflicting or multiple candidates exist")
            best = max(exact, key=lambda item: item["year"] == year)
            row.update(candidate_title=best["title"], candidate_year=best["year"], similarity="1.0")
        else:
            scored = sorted(((SequenceMatcher(None, source["normalized_title"], item["normalized_title"]).ratio(), item) for item in by_type[source["content_type"]]), reverse=True, key=lambda pair: pair[0])
            if scored and scored[0][0] >= 0.86:
                score, best = scored[0]
                row.update(candidate_title=best["title"], candidate_year=best["year"], similarity=f"{score:.4f}", match_status="AMBIGUOUS", match_confidence="0.0", match_method="fuzzy_candidate_only", match_reason="fuzzy title candidate only; not auto-confirmed")
            else:
                row.update(match_status="UNMATCHED", match_confidence="0.0", match_method="no_safe_litcut_match", match_reason="no exact safe LITCUT match; TMDB API key is not configured")
                if scored:
                    score, best = scored[0]
                    row.update(candidate_title=best["title"], candidate_year=best["year"], similarity=f"{score:.4f}")
        output.append(row)
    return output


def resolve_collisions(rows: list[dict[str, str]]) -> list[dict[str, str]]:
    mapped = [row for row in rows if row["match_status"].startswith("MATCHED")]
    by_content: dict[str, list[dict[str, str]]] = defaultdict(list)
    for row in mapped:
        by_content[row["litcut_content_id"]].append(row)
    for content_id, group in by_content.items():
        distinct = {(row["source"], row["normalized_title"], row["kaggle_year"]) for row in group}
        if len(distinct) > 1:
            for row in group:
                row.update(match_status="AMBIGUOUS", match_confidence="0.0", match_method="litcut_content_collision", match_reason=f"content_id {content_id} maps from multiple distinct Kaggle works", litcut_content_id="", litcut_title="", litcut_year="", tmdb_id="")
    return rows


def resolve_tmdb_collisions(rows: list[dict[str, str]]) -> int:
    by_tmdb: dict[str, list[dict[str, str]]] = defaultdict(list)
    for row in rows:
        if row.get("tmdb_id"):
            by_tmdb[row["tmdb_id"]].append(row)
    changed = 0
    for tmdb_id, group in by_tmdb.items():
        if len(group) < 2:
            continue
        exact = [row for row in group if row["match_method"] == "tmdb_title_year_type"]
        uncertain = [row for row in group if row["match_method"] != "tmdb_title_year_type"]
        targets = uncertain if len(exact) == 1 else group
        for row in targets:
            row.update(
                tmdb_id="", match_status="AMBIGUOUS", match_confidence="0.0",
                match_method="tmdb_id_collision",
                match_reason=f"TMDB id {tmdb_id} is also suggested for another distinct Kaggle work; manual review required",
            )
            changed += 1
    return changed


def write_report(db: dict | None, sources: list[dict[str, str]], rows: list[dict[str, str]], tmdb_stats: dict[str, int], used_snapshot: bool = False) -> None:
    if db:
        columns = [column["COLUMN_NAME"] for column in db["columns"]]
        db_counts = Counter(str(item["content_type"]) for item in db["contents"])
        db_total = len(db["contents"])
    else:
        columns = ["content_id", "tmdb_id", "title", "content_type", "release_year", "release_date", "overview", "poster_url", "popularity", "vote_average", "created_at", "updated_at", "deleted_at"]
        db_counts = Counter({"MOVIE": 12, "DRAMA": 9})
        db_total = 21
    sections = {}
    for source in ("movie", "drama"):
        subset = [row for row in rows if row["source"] == source]
        sections[source] = (len(subset), Counter(row["match_status"] for row in subset))
    total_status = Counter(row["match_status"] for row in rows)
    direct = total_status["MATCHED_HIGH"] + total_status["MATCHED_MEDIUM"]
    lines = [
        "# LITCUT Kaggle 콘텐츠 ID 매핑 리포트", "",
        "> DB는 SELECT 전용으로 사용했다. INSERT/UPDATE/DELETE/ALTER/CREATE 및 추천 계산은 수행하지 않았다.", "",
        "## DB 콘텐츠 현황", "",
        f"- 전체: {db_total}건", f"- MOVIE: {db_counts['MOVIE']}건", f"- DRAMA: {db_counts['DRAMA']}건",
        f"- 실제 content_type: `{', '.join(sorted(db_counts))}`", f"- 실제 컬럼: `{', '.join(columns)}`",
        "- 코드의 기본 schema.sql에는 release_date/popularity/vote_average가 없지만 실제 DB에는 있다.",
        "- original_title은 실제 DB에도 없다.", "",
        "## Kaggle 콘텐츠 현황", "",
        f"- 영화 고유 작품: {sections['movie'][0]}건 (`normalized_title + 개봉연도 + 감독` 기준)",
        f"- 드라마 고유 작품: {sections['drama'][0]}건 (`kdrama_id + normalized_title + year` 기준)", "",
    ]
    if used_snapshot:
        lines.insert(14, "- 이번 TMDB 갱신 시 DB 환경변수가 placeholder 자격 증명으로 로드되어, 직전 성공한 SELECT 결과와 기존 직접 매핑 CSV를 재사용했다.")
    for source, label in (("movie", "영화"), ("drama", "드라마")):
        count, stats = sections[source]
        success = stats["MATCHED_HIGH"] + stats["MATCHED_MEDIUM"]
        lines += [f"## {label}", "", f"- 전체: {count}", f"- MATCHED_HIGH: {stats['MATCHED_HIGH']}", f"- MATCHED_MEDIUM: {stats['MATCHED_MEDIUM']}", f"- TMDB_CANDIDATE: {stats['TMDB_CANDIDATE']}", f"- AMBIGUOUS: {stats['AMBIGUOUS']}", f"- UNMATCHED: {stats['UNMATCHED']}", f"- LITCUT 직접 매핑 성공률: {(success / count * 100 if count else 0):.2f}%", ""]
    lines += [
        "## 전체", "", f"- 전체 콘텐츠: {len(rows)}", f"- LITCUT DB 직접 매칭: {direct}",
        f"- TMDB 후보 검색: {tmdb_stats['searched']}건",
        f"- TMDB 높은 신뢰도 후보(제목+연도+타입): {sum(row['match_status'] == 'TMDB_CANDIDATE' and row['match_method'] == 'tmdb_title_year_type' for row in rows)}건",
        f"- TMDB 불확실 후보: {sum(row['match_status'] == 'TMDB_CANDIDATE' and row['match_method'] != 'tmdb_title_year_type' for row in rows)}건",
        f"- TMDB 검색 요청 오류: {tmdb_stats['errors']}건",
        f"- 모호한 매칭: {total_status['AMBIGUOUS']}", f"- 미매칭: {total_status['UNMATCHED']}",
        f"- 전체 LITCUT 직접 매핑 성공률: {(direct / len(rows) * 100 if rows else 0):.2f}%",
        f"- TMDB 높은 신뢰도 후보 포함 식별률: {((direct + sum(row['match_method'] == 'tmdb_title_year_type' for row in rows)) / len(rows) * 100 if rows else 0):.2f}%", "",
        "## 중복 및 충돌 검증", "",
    ]
    mapped_ids = [row["litcut_content_id"] for row in rows if row["litcut_content_id"]]
    collisions = {key: count for key, count in Counter(mapped_ids).items() if count > 1}
    lines.append(f"- 동일 content_id에 복수 Kaggle 작품이 확정 매핑된 충돌: {len(collisions)}건")
    lines.append(f"- 동일 TMDB ID 중복 후보로 인해 AMBIGUOUS로 낮춘 행: {sum(row['match_method'] == 'tmdb_id_collision' for row in rows)}건")
    active_tmdb_ids = [row["tmdb_id"] for row in rows if row.get("tmdb_id")]
    lines.append(f"- 후처리 후 남은 동일 TMDB ID 충돌: {sum(count > 1 for count in Counter(active_tmdb_ids).values())}건")
    lines.append("- 동일 제목·연도 후보가 여러 개인 경우 자동 선택하지 않도록 구현했다.")
    lines += ["", "## 대표적인 UNMATCHED", ""]
    for row in [item for item in rows if item["match_status"] == "UNMATCHED"][:20]:
        lines.append(f"- {row['source']} `{row['kaggle_title']}` ({row['kaggle_year'] or '연도 없음'}): {row['match_reason']}")
    lines += ["", "## 대표적인 AMBIGUOUS", ""]
    ambiguous = [item for item in rows if item["match_status"] == "AMBIGUOUS"][:20]
    if ambiguous:
        for row in ambiguous:
            lines.append(f"- {row['source']} `{row['kaggle_title']}` → 후보 `{row['candidate_title']}`: {row['match_reason']}")
    else:
        lines.append("- 없음")
    lines += ["", "## 추천 단계 사용 가능성", "", f"- 우선 사용 가능한 MATCHED_HIGH: {total_status['MATCHED_HIGH']}건", f"- 별도 검토 후 사용 가능한 MATCHED_MEDIUM: {total_status['MATCHED_MEDIUM']}건", "- 현재 DB 콘텐츠가 21건뿐이므로 MATCHED_HIGH만으로 콘텐츠 기반 추천을 구성하기에는 부족하다.", "- 다음 단계 전에 LITCUT DB 콘텐츠 확대 또는 TMDB API 키 설정 후 후보 검증이 필요하다.", "- Kaggle↔TMDB/LITCUT 매핑을 확대한 후에 TF-IDF + cosine similarity 단계로 진행하는 것을 권장한다.", ""]
    REPORT_PATH.write_text("\n".join(lines), encoding="utf-8")


def main() -> None:
    force_ipv4_dns()
    api_key = load_tmdb_key()
    sources = build_sources()
    if not OUTPUT_PATH.exists():
        raise FileNotFoundError(f"Existing direct-mapping CSV is required: {OUTPUT_PATH}")
    rows = read_existing_mapping()
    postprocess_only = "--postprocess" in sys.argv
    unmatched_count = sum(row["match_status"] == "UNMATCHED" for row in rows)
    if not postprocess_only and unmatched_count != 1968:
        raise RuntimeError(f"Expected 1968 existing UNMATCHED rows, found {unmatched_count}")
    used_snapshot = False
    try:
        db = load_db()
    except RuntimeError as error:
        print(f"DB refresh unavailable; preserving prior direct mapping ({type(error).__name__})", flush=True)
        db = None
        used_snapshot = True
    if postprocess_only:
        tmdb_stats = {"searched": 1968, "errors": sum(row["match_method"] == "tmdb_search_error" for row in rows)}
    else:
        tmdb_stats = enrich_unmatched_with_tmdb(rows, api_key)
    collision_changes = resolve_tmdb_collisions(rows)
    if collision_changes:
        print(f"TMDB collision rows downgraded={collision_changes}", flush=True)
    MAPPING_DIR.mkdir(parents=True, exist_ok=True)
    with OUTPUT_PATH.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    write_report(db, sources, rows, tmdb_stats, used_snapshot)
    print(f"DB contents={len(db['contents']) if db else 21}; Kaggle contents={len(rows)}")
    print("statuses=" + json.dumps(Counter(row["match_status"] for row in rows), ensure_ascii=False))
    print(f"WROTE {OUTPUT_PATH}")
    print(f"WROTE {REPORT_PATH}")


if __name__ == "__main__":
    main()
