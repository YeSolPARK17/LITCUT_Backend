"""Preprocess the Kaggle test datasets used by the LITCUT recommendation PoC.

This script is intentionally limited to copied Kaggle data under recommendation/data/raw.
It must not be reused for production LITCUT user data, where missing values have different
semantics. Only the Python standard library is required.
"""

from __future__ import annotations

import ast
import csv
import hashlib
import html
import json
import math
import re
import statistics
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any, Callable


BASE_DIR = Path(__file__).resolve().parents[1]
RAW_DIR = BASE_DIR / "data" / "raw"
PROCESSED_DIR = BASE_DIR / "data" / "processed"
REPORT_PATH = BASE_DIR / "reports" / "preprocessing_report.md"

MISSING_MARKERS = {"", "null", "none", "nan", "na", "n/a"}
HTML_TAG_RE = re.compile(r"<[^>]+>")
WHITESPACE_RE = re.compile(r"\s+")

FILE_CONFIGS: dict[str, dict[str, Any]] = {
    "Koreanmovie_review.csv": {
        "output": "Koreanmovie_review_processed.csv",
        "id_keys": ["review_id"],
        "text_fill": [
            "review", "DRCTR_NM", "MAKR_NM", "DISTB_CMPNY_NM", "MOVIE_TY_NM",
            "MOVIE_STLE_NM", "NLTY_NM", "GENRE_NM", "GRAD_NM", "MOVIE_SDIV_NM",
        ],
        "clean_text": ["review"],
        "trim_text": [
            "MOVIE_NM", "DRCTR_NM", "MAKR_NM", "DISTB_CMPNY_NM", "MOVIE_TY_NM",
            "MOVIE_STLE_NM", "NLTY_NM", "GENRE_NM", "GRAD_NM", "MOVIE_SDIV_NM",
        ],
        "rating_columns": ["rating"],
        "mean_fill": ["rating"],
        "title_columns": ["MOVIE_NM"],
        "date_columns": ["OPN_DE"],
        "year_columns": [],
    },
    "korean_drama.csv": {
        "output": "korean_drama_processed.csv",
        "id_keys": ["kdrama_id", "drama_name"],
        "text_fill": ["director", "screenwriter", "aired_on", "org_net", "synopsis"],
        "clean_text": ["synopsis"],
        "trim_text": [
            "drama_name", "director", "screenwriter", "country", "type", "aired_on",
            "org_net", "content_rt",
        ],
        "rating_columns": [],
        "mean_fill": [],
        "title_columns": ["drama_name"],
        "date_columns": ["start_dt", "end_dt"],
        "year_columns": ["year"],
    },
    "recommendations.csv": {
        "output": "recommendations_processed.csv",
        "id_keys": ["kdrama_name"],
        "text_fill": [],
        "clean_text": [],
        "trim_text": ["kdrama_name"],
        "rating_columns": [],
        "mean_fill": [],
        "title_columns": ["kdrama_name"],
        "date_columns": [],
        "year_columns": [],
    },
    "reviews.csv": {
        "output": "reviews_processed.csv",
        "id_keys": ["user_id", "title"],
        "text_fill": ["review_text"],
        "clean_text": ["review_text"],
        "trim_text": ["title"],
        "rating_columns": [
            "overall_score", "story_score", "acting_cast_score", "music_score",
            "rewatch_value_score",
        ],
        "mean_fill": [],
        "title_columns": ["title"],
        "date_columns": [],
        "year_columns": [],
    },
    "wiki_actors.csv": {
        "output": "wiki_actors_processed.csv",
        "id_keys": ["actor_id", "drama_name", "character_name", "role"],
        "text_fill": ["actor_name", "drama_name", "character_name", "role"],
        "clean_text": [],
        "trim_text": ["actor_name", "drama_name", "character_name", "role"],
        "rating_columns": [],
        "mean_fill": [],
        "title_columns": [],
        "date_columns": [],
        "year_columns": [],
    },
}


def is_missing(value: Any) -> bool:
    return value is None or str(value).strip().lower() in MISSING_MARKERS


def detect_encoding(path: Path) -> str:
    raw = path.read_bytes()
    for encoding in ("utf-8-sig", "utf-8", "cp949"):
        try:
            raw.decode(encoding)
            return encoding
        except UnicodeDecodeError:
            continue
    raise UnicodeError(f"Unsupported encoding: {path}")


def read_csv(path: Path) -> tuple[list[str], list[dict[str, str]], dict[str, Any]]:
    encoding = detect_encoding(path)
    rows: list[dict[str, str]] = []
    parsing_errors = 0
    malformed_rows = 0
    with path.open("r", encoding=encoding, newline="") as handle:
        reader = csv.reader(handle)
        try:
            headers = next(reader)
        except StopIteration:
            return [], [], {"encoding": encoding, "parsing_errors": 0, "malformed_rows": 0}
        for line_number, values in enumerate(reader, start=2):
            if len(values) != len(headers):
                malformed_rows += 1
                if len(values) < len(headers):
                    values += [""] * (len(headers) - len(values))
                else:
                    values = values[:len(headers)]
            try:
                rows.append(dict(zip(headers, values)))
            except (csv.Error, ValueError):
                parsing_errors += 1
                print(f"  parsing error at physical row {line_number}")
    return headers, rows, {
        "encoding": encoding,
        "parsing_errors": parsing_errors,
        "malformed_rows": malformed_rows,
    }


def infer_type(values: list[str]) -> str:
    present = [str(value).strip() for value in values if not is_missing(value)]
    if not present:
        return "empty"
    try:
        for value in present:
            int(value)
        return "integer"
    except ValueError:
        pass
    try:
        for value in present:
            number = float(value)
            if not math.isfinite(number):
                raise ValueError
        return "float"
    except ValueError:
        return "string"


def duplicate_count(rows: list[dict[str, str]], headers: list[str]) -> int:
    seen: set[tuple[str, ...]] = set()
    duplicates = 0
    for row in rows:
        key = tuple(row.get(header, "") for header in headers)
        if key in seen:
            duplicates += 1
        else:
            seen.add(key)
    return duplicates


def identifier_duplicates(rows: list[dict[str, str]], keys: list[str]) -> dict[str, int]:
    counts: Counter[tuple[str, ...]] = Counter()
    blank_key_rows = 0
    for row in rows:
        key = tuple(row.get(column, "").strip() for column in keys)
        if any(is_missing(value) for value in key):
            blank_key_rows += 1
            continue
        counts[key] += 1
    duplicate_keys = sum(1 for count in counts.values() if count > 1)
    duplicate_rows = sum(count - 1 for count in counts.values() if count > 1)
    return {
        "duplicate_keys": duplicate_keys,
        "duplicate_rows": duplicate_rows,
        "blank_key_rows": blank_key_rows,
    }


def profile(headers: list[str], rows: list[dict[str, str]], config: dict[str, Any], meta: dict[str, Any]) -> dict[str, Any]:
    missing = {header: sum(is_missing(row.get(header, "")) for row in rows) for header in headers}
    return {
        "rows": len(rows),
        "columns": len(headers),
        "headers": headers,
        "types": {header: infer_type([row.get(header, "") for row in rows]) for header in headers},
        "missing": missing,
        "missing_ratios": {
            header: (count / len(rows) * 100 if rows else 0.0) for header, count in missing.items()
        },
        "exact_duplicates": duplicate_count(rows, headers),
        "identifier_duplicates": identifier_duplicates(rows, config["id_keys"]),
        **meta,
    }


def print_profile(filename: str, result: dict[str, Any], keys: list[str]) -> None:
    print(f"\n=== {filename} ===")
    print(f"rows={result['rows']}, columns={result['columns']}, encoding={result['encoding']}")
    print(f"columns: {', '.join(result['headers'])}")
    print("types: " + ", ".join(f"{key}={value}" for key, value in result["types"].items()))
    print("missing: " + ", ".join(
        f"{key}={result['missing'][key]} ({result['missing_ratios'][key]:.2f}%)"
        for key in result["headers"]
    ))
    identifier = result["identifier_duplicates"]
    print(f"exact duplicate rows={result['exact_duplicates']}")
    print(
        f"identifier ({'+'.join(keys)}) duplicate keys={identifier['duplicate_keys']}, "
        f"extra rows={identifier['duplicate_rows']}, blank-key rows={identifier['blank_key_rows']}"
    )
    print(f"parsing errors={result['parsing_errors']}, malformed rows={result['malformed_rows']}")


def remove_exact_duplicates(rows: list[dict[str, str]], headers: list[str]) -> tuple[list[dict[str, str]], int]:
    seen: set[tuple[str, ...]] = set()
    unique: list[dict[str, str]] = []
    removed = 0
    for row in rows:
        key = tuple(row.get(header, "") for header in headers)
        if key in seen:
            removed += 1
            continue
        seen.add(key)
        unique.append(dict(row))
    return unique, removed


def clean_text(value: str) -> str:
    if is_missing(value):
        return ""
    text = html.unescape(str(value))
    text = HTML_TAG_RE.sub(" ", text)
    text = "".join(
        " " if unicodedata.category(char) == "Cc" else char
        for char in text
    )
    return WHITESPACE_RE.sub(" ", text).strip()


def normalize_title(value: str) -> str:
    text = unicodedata.normalize("NFKC", clean_text(value)).casefold()
    text = "".join(
        " " if unicodedata.category(char)[0] in {"P", "S"} else char
        for char in text
    )
    return WHITESPACE_RE.sub(" ", text).strip()


DATE_FORMATS = (
    "%Y-%m-%d", "%Y/%m/%d", "%Y.%m.%d", "%Y%m%d", "%m/%d/%Y", "%d/%m/%Y",
    "%b %d, %Y", "%B %d, %Y", "%b %d %Y", "%B %d %Y",
)


def normalize_date(value: str) -> tuple[str, bool]:
    if is_missing(value):
        return "", False
    text = clean_text(value)
    for date_format in DATE_FORMATS:
        try:
            return datetime.strptime(text, date_format).date().isoformat(), False
        except ValueError:
            continue
    return "", True


def normalize_year(value: str) -> tuple[str, bool]:
    if is_missing(value):
        return "", False
    text = str(value).strip()
    try:
        year = int(float(text))
    except ValueError:
        return "", True
    if 1800 <= year <= 2100:
        return str(year), False
    return "", True


def numeric_values(rows: list[dict[str, str]], column: str) -> list[float]:
    values = []
    for row in rows:
        if is_missing(row.get(column, "")):
            continue
        try:
            value = float(row[column])
        except ValueError:
            continue
        if math.isfinite(value):
            values.append(value)
    return values


def format_number(value: float) -> str:
    return f"{value:.6f}".rstrip("0").rstrip(".")


def normalize_rating_columns(rows: list[dict[str, str]], columns: list[str]) -> dict[str, Any]:
    results: dict[str, Any] = {}
    for column in columns:
        values = numeric_values(rows, column)
        if not values:
            results[column] = {
                "min": None,
                "max": None,
                "converted": False,
                "method": "no_numeric_values",
                "invalid": 0,
            }
            continue
        minimum, maximum = min(values), max(values)
        converted = False
        method = "already_0_to_10"
        invalid = 0
        transform: Callable[[float], float] | None = None
        if minimum >= 0 and maximum <= 5:
            converted = True
            method = "multiply_by_2_from_0_to_5"
            transform = lambda value: value * 2
        elif not (minimum >= 0 and maximum <= 10) and maximum > minimum:
            converted = True
            method = "min_max_to_0_to_10"
            transform = lambda value: (value - minimum) / (maximum - minimum) * 10

        if transform is not None:
            for row in rows:
                if is_missing(row.get(column, "")):
                    continue
                try:
                    value = float(row[column])
                except ValueError:
                    invalid += 1
                    row[column] = ""
                    continue
                row[column] = format_number(transform(value))
        results[column] = {
            "min": minimum,
            "max": maximum,
            "converted": converted,
            "method": method,
            "invalid": invalid,
        }
    return results


def fill_numeric_means(rows: list[dict[str, str]], columns: list[str]) -> dict[str, Any]:
    results: dict[str, Any] = {}
    for column in columns:
        values = numeric_values(rows, column)
        if not values:
            results[column] = {"filled": 0, "mean": None}
            continue
        mean = statistics.fmean(values)
        filled = 0
        for row in rows:
            if is_missing(row.get(column, "")):
                row[column] = format_number(mean)
                filled += 1
        results[column] = {"filled": filled, "mean": mean}
    return results


def parse_genre(value: str) -> list[str]:
    if is_missing(value):
        return []
    parts = re.split(r"\s*(?:\||,|/|;|·)\s*", clean_text(value))
    output: list[str] = []
    seen: set[str] = set()
    for part in parts:
        if part and part not in seen:
            output.append(part)
            seen.add(part)
    return output


def analyze_bert(rows: list[dict[str, str]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for column in ("bert_label", "pos_score", "neg_score"):
        values = [row.get(column, "") for row in rows]
        missing = sum(is_missing(value) for value in values)
        present = [value for value in values if not is_missing(value)]
        if column == "bert_label":
            result[column] = {
                "missing": missing,
                "distribution": dict(sorted(Counter(present).items(), key=lambda item: item[0])),
            }
        else:
            numeric = [float(value) for value in present]
            result[column] = {
                "missing": missing,
                "min": min(numeric) if numeric else None,
                "max": max(numeric) if numeric else None,
            }
    return result


def analyze_recommendations(rows: list[dict[str, str]]) -> dict[str, Any]:
    present = [row.get("recommendations", "").strip() for row in rows if not is_missing(row.get("recommendations", ""))]
    literal_lists = 0
    for value in present:
        try:
            parsed = ast.literal_eval(value)
            if isinstance(parsed, (list, tuple, set)):
                literal_lists += 1
        except (SyntaxError, ValueError):
            pass
    delimiter_counts = {
        "pipe": sum("|" in value for value in present),
        "comma": sum("," in value for value in present),
        "semicolon": sum(";" in value for value in present),
    }
    return {
        "present": len(present),
        "missing": len(rows) - len(present),
        "python_literal_lists": literal_lists,
        "delimiter_counts": delimiter_counts,
        "samples": present[:3],
    }


def count_suspicious_text(rows: list[dict[str, str]], columns: list[str]) -> dict[str, int]:
    markers = ("\ufffd", "Ã", "Â", "ì", "ë", "?ㅻ", "?몄")
    return {
        column: sum(any(marker in row.get(column, "") for marker in markers) for row in rows)
        for column in columns
    }


def preprocess_file(filename: str, headers: list[str], source_rows: list[dict[str, str]], config: dict[str, Any]) -> tuple[list[dict[str, str]], list[str], dict[str, Any]]:
    rows, exact_removed = remove_exact_duplicates(source_rows, headers)
    before_id_duplicates = identifier_duplicates(rows, config["id_keys"])
    changes: dict[str, Any] = {
        "exact_duplicates_removed": exact_removed,
        "identifier_duplicates_preserved": before_id_duplicates,
        "text_fills": {},
        "text_cleaned": {},
        "invalid_dates": {},
        "invalid_years": {},
        "suspicious_text_before": count_suspicious_text(rows, config["clean_text"]),
    }

    for column in config["text_fill"]:
        filled = 0
        for row in rows:
            if is_missing(row.get(column, "")):
                row[column] = ""
                filled += 1
        changes["text_fills"][column] = filled

    for column in config["clean_text"]:
        changed = 0
        for row in rows:
            original = row.get(column, "")
            cleaned = clean_text(original)
            if original != cleaned:
                changed += 1
            row[column] = cleaned
        changes["text_cleaned"][column] = changed

    for column in config["trim_text"]:
        for row in rows:
            if column in row and not is_missing(row[column]):
                row[column] = clean_text(row[column])

    changes["rating_ranges"] = normalize_rating_columns(rows, config["rating_columns"])
    changes["numeric_mean_fills"] = fill_numeric_means(rows, config["mean_fill"])

    output_headers = list(headers)
    for column in config["title_columns"]:
        normalized_column = "normalized_title" if len(config["title_columns"]) == 1 else f"normalized_{column.lower()}"
        if normalized_column not in output_headers:
            output_headers.append(normalized_column)
        for row in rows:
            row[normalized_column] = normalize_title(row.get(column, ""))

    for column in config["date_columns"]:
        invalid = 0
        for row in rows:
            row[column], failed = normalize_date(row.get(column, ""))
            invalid += int(failed)
        changes["invalid_dates"][column] = invalid

    for column in config["year_columns"]:
        invalid = 0
        for row in rows:
            row[column], failed = normalize_year(row.get(column, ""))
            invalid += int(failed)
        changes["invalid_years"][column] = invalid

    if filename == "Koreanmovie_review.csv":
        output_headers.append("genre_list")
        for row in rows:
            row["genre_list"] = json.dumps(parse_genre(row.get("GENRE_NM", "")), ensure_ascii=False)
        changes["bert"] = analyze_bert(rows)

    if filename == "recommendations.csv":
        changes["recommendations_format"] = analyze_recommendations(rows)

    if filename == "wiki_actors.csv":
        output_headers.append("normalized_drama_title")
        for row in rows:
            row["normalized_drama_title"] = normalize_title(row.get("drama_name", ""))

    changes["suspicious_text_after"] = count_suspicious_text(rows, config["clean_text"])
    return rows, output_headers, changes


def write_csv(path: Path, headers: list[str], rows: list[dict[str, str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=headers, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)


def table_for_missing(before: dict[str, int], after: dict[str, int], row_count: int) -> list[str]:
    lines = ["| 컬럼 | 원본 결측 | 원본 비율 | 처리 후 결측 |", "|---|---:|---:|---:|"]
    for column in before:
        ratio = before[column] / row_count * 100 if row_count else 0
        lines.append(f"| `{column}` | {before[column]} | {ratio:.2f}% | {after.get(column, 0)} |")
    return lines


def generate_report(results: dict[str, dict[str, Any]]) -> str:
    lines = [
        "# LITCUT Kaggle 테스트 데이터 전처리 리포트",
        "",
        "> 이 전처리 규칙은 Kaggle 추천 알고리즘 검증용 데이터에만 적용한다. 실제 LITCUT 사용자 데이터에는 재사용하지 않는다.",
        "> Downloads의 ZIP과 `data/raw` 원본 CSV는 수정하지 않았으며, BERT 재계산·추천 계산·DB 작업은 수행하지 않았다.",
        "",
        "## 전체 요약",
        "",
        "| 파일 | 원본 행 | 처리 후 행 | 완전 중복 제거 | 파싱 오류 | 출력 인코딩 |",
        "|---|---:|---:|---:|---:|---|",
    ]
    for filename, result in results.items():
        lines.append(
            f"| `{filename}` | {result['before']['rows']} | {result['after']['rows']} | "
            f"{result['changes']['exact_duplicates_removed']} | {result['before']['parsing_errors']} | UTF-8 BOM |"
        )

    for filename, result in results.items():
        before, after, changes = result["before"], result["after"], result["changes"]
        config = FILE_CONFIGS[filename]
        lines.extend([
            "", f"## {filename}", "",
            f"- 컬럼 수: {before['columns']} → {after['columns']}",
            f"- 원본 인코딩: `{before['encoding']}`",
            f"- 파싱 오류/비정상 길이 행: {before['parsing_errors']} / {before['malformed_rows']}",
            f"- 식별자 기준: `{' + '.join(config['id_keys'])}`",
            f"- 식별자 중복 키/추가 행: {before['identifier_duplicates']['duplicate_keys']} / {before['identifier_duplicates']['duplicate_rows']}",
            f"- 식별자 결측 포함 행: {before['identifier_duplicates']['blank_key_rows']}",
            "", "### 컬럼 및 추론 데이터 타입", "",
            "| 컬럼 | 원본 추론 타입 |", "|---|---|",
        ])
        lines.extend(f"| `{column}` | {before['types'][column]} |" for column in before["headers"])
        lines.extend(["", "### 결측치", ""])
        lines.extend(table_for_missing(before["missing"], after["missing"], before["rows"]))
        lines.extend(["", "### 적용한 처리", ""])
        for column, count in changes["text_fills"].items():
            lines.append(f"- `{column}`: 텍스트 결측 {count}건을 빈 문자열로 유지/대체")
        for column, info in changes["numeric_mean_fills"].items():
            if info["mean"] is not None:
                lines.append(f"- `{column}`: 결측 {info['filled']}건을 유효값 평균 {info['mean']:.6f}으로 대체")
        for column, count in changes["text_cleaned"].items():
            lines.append(f"- `{column}`: HTML/제어문자/공백 정제로 {count}건 변경")
        for column, count in changes["invalid_dates"].items():
            lines.append(f"- `{column}`: ISO `YYYY-MM-DD`로 정규화, 해석 불가 {count}건은 결측 처리")
        for column, count in changes["invalid_years"].items():
            lines.append(f"- `{column}`: 4자리 연도로 정규화, 해석 불가 {count}건은 결측 처리")
        if config["title_columns"]:
            lines.append(f"- 제목 원본을 보존하고 `normalized_title` 추가: NFKC, 소문자화, 일부 문장부호 제거, 공백 통일")
        lines.append(
            f"- 완전히 동일한 행 {changes['exact_duplicates_removed']}건 제거. "
            "결측 식별자는 데이터 행 자체가 다르므로 임의 삭제하지 않음."
        )
        if changes["rating_ranges"]:
            lines.extend(["", "### 평점 범위", ""])
            for column, info in changes["rating_ranges"].items():
                if info["method"] == "multiply_by_2_from_0_to_5":
                    conversion = "0~5 척도로 판단하여 2배한 0~10 척도로 변환"
                elif info["method"] == "min_max_to_0_to_10":
                    conversion = "원본 최솟값·최댓값 기준 0~10 척도로 변환"
                else:
                    conversion = "변환하지 않음(이미 0~10 척도)"
                lines.append(f"- `{column}`: {info['min']} ~ {info['max']}; {conversion}")
        if filename == "Koreanmovie_review.csv":
            lines.extend(["", "### 장르 및 기존 BERT 컬럼", ""])
            lines.append("- `GENRE_NM` 원본을 보존하고 JSON 배열 문자열인 `genre_list`를 추가했다.")
            for column, info in changes["bert"].items():
                if column == "bert_label":
                    lines.append(f"- `{column}`: 결측 {info['missing']}건, 분포 `{json.dumps(info['distribution'], ensure_ascii=False)}`")
                else:
                    lines.append(f"- `{column}`: 결측 {info['missing']}건, 범위 {info['min']} ~ {info['max']}")
            lines.append("- 세 컬럼은 재계산·대체·라벨 해석 없이 원래 값을 보존했다.")
        if filename == "recommendations.csv":
            info = changes["recommendations_format"]
            lines.extend(["", "### 추천 관계 컬럼 형식", ""])
            lines.append(f"- 값 있음 {info['present']}건, 결측 {info['missing']}건, Python 리스트 리터럴로 해석 가능 {info['python_literal_lists']}건")
            lines.append(f"- 구분자 포함 행: `{json.dumps(info['delimiter_counts'], ensure_ascii=False)}`")
            lines.append("- 관계 원문을 분해하거나 삭제하지 않고 그대로 보존했다. 제목 키만 정규화했다.")
        if filename == "wiki_actors.csv":
            lines.append("- 배우/배역 문자열을 정리하고 `normalized_drama_title`을 추가했으며 DB에는 삽입하지 않았다.")
        lines.extend(["", "### 이상 및 보존 사항", ""])
        lines.append(f"- 깨진 문자 의심 건수(정제 대상 기준): 전 {changes['suspicious_text_before']} / 후 {changes['suspicious_text_after']}")
        lines.append("- 의미 있는 한국어·영어·이모지·특수문자는 일괄 삭제하지 않았다.")

    lines.extend([
        "", "## 향후 추천 구현 전 확인 사항", "",
        "- Kaggle 영화 데이터에는 안정적인 영화 ID와 줄거리가 없다.",
        "- Kaggle 콘텐츠와 LITCUT `content.tmdb_id`를 제목·연도·유형으로 매핑하는 별도 검증 단계가 필요하다.",
        "- 동명 작품, 번역 제목, 개봉 연도 차이 때문에 `normalized_title`만으로 자동 확정하면 안 된다.",
        "- 드라마 데이터에는 장르 컬럼이 없어 임의 생성하지 않았다.",
        "- 외부 `user_id`는 LITCUT 사용자 ID와 무관하므로 직접 결합하면 안 된다.",
        "- `bert_label` 의미와 점수 생성 모델은 데이터셋 문서로 확인해야 한다.",
        "- 추천 관계 문자열은 향후 콘텐츠 매핑이 확정된 후 별도 관계 테이블/구조로 파싱해야 한다.",
        "- 이 단계에서는 TF-IDF, 코사인 유사도, 추천 생성, BERT 실행 및 DB 변경을 수행하지 않았다.",
        "",
    ])
    return "\n".join(lines)


def main() -> None:
    PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
    REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    results: dict[str, dict[str, Any]] = {}

    print("LITCUT Kaggle test-data preprocessing")
    print(f"raw={RAW_DIR}")
    print("Preflight profiles (printed before preprocessing):")

    loaded: dict[str, tuple[list[str], list[dict[str, str]], dict[str, Any]]] = {}
    for filename, config in FILE_CONFIGS.items():
        source = RAW_DIR / filename
        if not source.exists():
            raise FileNotFoundError(f"Missing raw input: {source}")
        headers, rows, meta = read_csv(source)
        before = profile(headers, rows, config, meta)
        print_profile(filename, before, config["id_keys"])
        loaded[filename] = (headers, rows, before)

    print("\nPreflight complete. Starting preprocessing...")
    for filename, config in FILE_CONFIGS.items():
        headers, source_rows, before = loaded[filename]
        processed_rows, output_headers, changes = preprocess_file(filename, headers, source_rows, config)
        output_path = PROCESSED_DIR / config["output"]
        write_csv(output_path, output_headers, processed_rows)
        verified_headers, verified_rows, verified_meta = read_csv(output_path)
        after = profile(verified_headers, verified_rows, {**config, "id_keys": config["id_keys"]}, verified_meta)
        if len(verified_rows) != len(processed_rows):
            raise RuntimeError(f"Output row-count verification failed: {output_path}")
        results[filename] = {"before": before, "after": after, "changes": changes}
        digest = hashlib.sha256(output_path.read_bytes()).hexdigest()
        print(f"WROTE {output_path.name}: {len(source_rows)} -> {len(processed_rows)} rows, sha256={digest}")

    REPORT_PATH.write_text(generate_report(results), encoding="utf-8")
    print(f"WROTE {REPORT_PATH}")
    print("Preprocessing and output verification completed successfully.")


if __name__ == "__main__":
    main()
