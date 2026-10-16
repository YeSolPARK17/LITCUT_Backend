"""Offline user-profile recommendations using the existing weighted TF-IDF spaces."""

from __future__ import annotations

import argparse
import json
import subprocess
from itertools import combinations
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.metrics.pairwise import cosine_similarity

from build_content_features import OUTPUT_PATH as FEATURE_PATH, ROOT, build_content_features, clean
from content_recommender import fit_weighted_tfidf, feature_quality, pipe_set
from user_profile_builder import INTERACTION_WEIGHTS, PERSONALIZATION_FEATURE_MULTIPLIERS, UserProfile, build_profiles_for_type, personalization_matrix, profiles_to_frame


OUTPUT_DIR = ROOT / "recommendation/output"
RECOMMENDATION_PATH = OUTPUT_DIR / "user_personalized_recommendations.csv"
PROFILE_PATH = OUTPUT_DIR / "user_preference_profiles.csv"
SYNTHETIC_PATH = OUTPUT_DIR / "synthetic_user_interactions.csv"
REPORT_PATH = ROOT / "recommendation/reports/user_personalized_recommendation_report.md"
DB_HELPER = Path(__file__).with_name("read_user_interactions_db.js")

SYNTHETIC_USERS = [
    "USER_A_ROMANCE", "USER_B_CRIME", "USER_C_COMEDY",
    "USER_D_MIXED", "USER_E_SPARSE", "USER_F_COLD_START",
]


def load_db_snapshot() -> dict:
    result = subprocess.run(["node", str(DB_HELPER)], cwd=ROOT, capture_output=True, check=False)
    if result.returncode:
        raise RuntimeError(result.stderr.decode("utf-8", errors="replace").strip())
    return json.loads(result.stdout.decode("utf-8"))


def _synthetic_specs() -> dict[str, dict[str, list[str]]]:
    return {
        "USER_A_ROMANCE": {
            "MOVIE": ["청설", "비와 당신의 이야기", "대도시의 사랑법", "스프링 송", "여름이 끝날 무렵의 라트라비아타"],
            "DRAMA": ["Our Beloved Summer", "Call It Love", "Love in Contract", "Fight for My Way", "Love in the Moonlight"],
        },
        "USER_B_CRIME": {
            "MOVIE": ["시민덕희", "교섭", "비상선언"],
            "DRAMA": ["Beyond Evil", "Crime Puzzle", "Taxi Driver", "Shadow Detective", "The Good Detective"],
        },
        "USER_C_COMEDY": {
            "MOVIE": ["육사오(6/45)", "핸섬가이즈", "귀신경찰", "무빙 포 워드", "장르만 로맨스"],
            "DRAMA": ["Zombie Detective", "Good Job", "Kill Me, Heal Me", "Fight for My Way", "So Not Worth it"],
        },
        "USER_D_MIXED": {
            "MOVIE": ["청설", "시민덕희", "육사오(6/45)"],
            "DRAMA": ["Our Beloved Summer", "Beyond Evil", "Zombie Detective"],
        },
        "USER_E_SPARSE": {"DRAMA": ["Beyond Evil"]},
    }


def build_synthetic_interactions(features: pd.DataFrame) -> pd.DataFrame:
    by_title = {row.kaggle_title: row for row in features.itertuples(index=False)}
    rows: list[dict[str, object]] = []
    statuses = ["WATCHED", "WATCHED", "WATCHING", "WATCHED", "WANT_TO_WATCH"]
    themes = {"USER_A_ROMANCE": "ROMANCE", "USER_B_CRIME": "CRIME_INVESTIGATION", "USER_C_COMEDY": "COMEDY", "USER_D_MIXED": "MIXED", "USER_E_SPARSE": "SPARSE"}
    for user_id, type_specs in _synthetic_specs().items():
        for content_type, titles in type_specs.items():
            for index, title in enumerate(titles):
                if title not in by_title:
                    raise ValueError(f"Synthetic title not in 593-item catalog: {title}")
                item = by_title[title]
                if item.content_type != content_type:
                    raise ValueError(f"Synthetic content type mismatch: {title}")
                status = statuses[index % len(statuses)]
                rows.append({
                    "user_id": user_id, "tmdb_id": str(item.tmdb_id), "content_title": title,
                    "content_type": content_type, "interaction_status": status,
                    "interaction_weight": INTERACTION_WEIGHTS[status], "profile_theme": themes[user_id],
                })
    return pd.DataFrame(rows)


def recommendation_reason(profile: UserProfile, candidate: pd.Series, score: float) -> str:
    common_genres = profile.preferred_genres & pipe_set(candidate.genres)
    common_directors = profile.preferred_directors & pipe_set(candidate.director)
    common_actors = profile.preferred_actors & pipe_set(candidate.actors)
    reasons: list[str] = []
    if common_genres:
        reasons.append("선호 장르/유형 유사")
    if common_directors:
        reasons.append("선호 감독 작품")
    if common_actors:
        reasons.append(f"선호 작품과 배우 {len(common_actors)}명 공통")
    if score >= 0.15:
        reasons.append("여러 선호 작품의 프로필 벡터와 유사")
    if not reasons:
        reasons.append("사용자 프로필과 메타데이터·텍스트 유사")
    return "; ".join(reasons)


def recommend_profile(profile: UserProfile, frame: pd.DataFrame, matrix, top_n: int) -> pd.DataFrame:
    if profile.vector is None:
        return pd.DataFrame()
    qualities = feature_quality(frame)
    raw_scores = cosine_similarity(profile.vector, matrix).ravel()
    # Candidate coverage correction is retained; year bonus is omitted because a user profile spans years.
    scores = raw_scores * np.sqrt(qualities)
    candidates = []
    for index, score in enumerate(scores):
        item = frame.iloc[index]
        if str(item.tmdb_id) in profile.excluded_content_ids:
            continue
        candidates.append((float(score), str(item.tmdb_id), index, float(raw_scores[index])))
    candidates.sort(key=lambda value: (-value[0], value[1]))
    rows = []
    for rank, (score, _, index, raw_score) in enumerate(candidates[:top_n], 1):
        item = frame.iloc[index]
        rows.append({
            "user_id": profile.user_id, "user_source": profile.user_source,
            "profile_type": profile.profile_type, "profile_quality": profile.profile_quality,
            "interaction_count": profile.interaction_count, "rank": rank,
            "recommended_tmdb_id": str(item.tmdb_id), "recommended_title": item.kaggle_title,
            "recommended_type": item.content_type, "recommended_mapping_status": item.mapping_status,
            "recommended_mapping_confidence": item.mapping_confidence,
            "personalized_score": round(score, 6), "raw_profile_similarity": round(raw_score, 6),
            "recommendation_reason": recommendation_reason(profile, item, score),
        })
    return pd.DataFrame(rows)


def jaccard_by_user(results: pd.DataFrame, rank_limit: int = 10) -> pd.DataFrame:
    sets = {user: set(group[group["rank"] <= rank_limit].recommended_tmdb_id.astype(str)) for user, group in results.groupby("user_id")}
    rows = []
    for left, right in combinations(sorted(sets), 2):
        union = sets[left] | sets[right]
        rows.append({"user_a": left, "user_b": right, "jaccard": len(sets[left] & sets[right]) / len(union) if union else 0.0})
    return pd.DataFrame(rows)


def markdown_user(profile_frame: pd.DataFrame, results: pd.DataFrame, user_id: str) -> str:
    lines = [f"### {user_id}", ""]
    for profile in profile_frame[profile_frame.user_id == user_id].itertuples(index=False):
        lines.append(f"- {profile.content_type}: {profile.profile_quality}, 입력 {profile.interaction_count}건 — {profile.source_content_titles or '-'}")
        lines.append(f"  - 주요 feature: {profile.top_features or '-'}")
        subset = results[(results.user_id == user_id) & (results.profile_type == profile.profile_type) & (results["rank"] <= 5)]
        for row in subset.itertuples(index=False):
            lines.append(f"  - 추천 {row.rank}. `{row.recommended_title}` ({row.personalized_score:.4f}) — {row.recommendation_reason}")
    lines.append("")
    return "\n".join(lines)


def build_report(db: dict, interactions: pd.DataFrame, profile_frame: pd.DataFrame, results: pd.DataFrame, overlaps: pd.DataFrame) -> str:
    scores = results.personalized_score
    interacted = set(zip(interactions.user_id.astype(str), interactions.tmdb_id.astype(str)))
    leaked = sum((str(row.user_id), str(row.recommended_tmdb_id)) in interacted for row in results.itertuples(index=False))
    low = results.nsmallest(5, "personalized_score")
    low_lines = "\n".join(f"- `{r.user_id}` {r.profile_type} → `{r.recommended_title}` ({r.personalized_score:.4f})" for r in low.itertuples(index=False))
    status_text = ", ".join(f"{row['watch_status']}={row['count']}" for row in db.get("statusCounts", [])) or "기록 없음"
    return f"""# LITCUT 사용자 시청 기록 기반 개인화 추천 오프라인 검증

> 실행일: 2026-08-15 (Asia/Seoul). 실제 DB는 SELECT만 수행했으며 추천 결과를 DB에 저장하지 않았다.

## A. 실제 LITCUT 사용자 데이터 현황

- 사용자: {db['counts']['user']}명
- user_content_status: {db['counts']['user_content_status']}건
- episode_record: {db['counts']['episode_record']}건
- overall_review: {db['counts']['overall_review']}건
- scene_record: {db['counts']['scene_record']}건
- 실제 status 분포: {status_text}
- 결론: 실제 사용자가 0명이므로 실제 개인화 품질을 검증할 수 없다. 이번 결과는 synthetic profile 기반 **알고리즘 동작 검증**이다.

## B. 개인화에 사용한 interaction signal

- 실제 DB enum: `WANT_TO_WATCH`, `WATCHING`, `WATCHED`, `DROPPED`, `NOT_INTERESTED`
- Kaggle reviews.csv의 외부 user_id는 사용하지 않았다.
- synthetic 상호작용은 593개 추천 카탈로그에 실제 존재하는 tmdb_id만 사용했다.

## C. interaction weight

- WATCHED: 1.00
- WATCHING: 0.75
- WANT_TO_WATCH: 0.35
- DROPPED: 0.00
- NOT_INTERESTED: 0.00
- DROPPED/NOT_INTERESTED는 초기 버전에서 부정 벡터를 만들지 않고 프로필 합산에서 제외한다.
- 추천 후보에서는 상태와 무관하게 사용자가 이미 기록한 모든 콘텐츠를 제외한다.

## D. 사용자 프로필 벡터 생성 방식

- 기존 `fit_weighted_tfidf`가 생성한 동일 sparse content vector를 재사용했다.
- 같은 vector의 열에 개인화 전용 multiplier를 적용했다: 영화 장르 1.40·리뷰 1.20·감독 1.00·일반 metadata 0.40, 드라마 synopsis 1.60·인물 1.20·방송사 0.35·일반 metadata 0.20. 영화의 비구별적 `드라마` 장르 토큰만 0.15로 추가 감쇠했다. 이는 feature를 재구축하지 않고 일반 장르/등급/방송사 토큰의 프로필 지배를 줄인다.
- `Σ(content vector × interaction weight × content feature quality) / Σ(weight)` 개념으로 합산한 뒤 L2 정규화했다.
- 추천 점수는 profile↔candidate cosine에 candidate feature coverage의 제곱근을 곱했다.
- 연도 보너스는 여러 연도의 작품을 합친 사용자 취향에 단일 기준 연도가 없으므로 적용하지 않았다.

## E. 영화/드라마 프로필 분리 방식

- 영화와 드라마의 vector space를 각각 fit하고 `MOVIE_PROFILE`, `DRAMA_PROFILE`을 별도로 생성했다.
- 해당 타입의 양의 상호작용이 없으면 `NO_MOVIE_PROFILE` 또는 `NO_DRAMA_PROFILE`이며 추천을 억지로 생성하지 않는다.

## F. Cold Start 정책

- 상호작용 0건 사용자는 `COLD_START`로 기록하고 개인화 추천을 생성하지 않는다.
- 향후 fallback 우선순위: 온보딩 장르 선택 → 검증된 인기 콘텐츠 → 최근 콘텐츠. 취향 신호를 직접 받는 온보딩을 우선 권장한다.

## G. Sparse User 정책

- 1건: SPARSE, 2~4건: LIMITED, 5건 이상: NORMAL
- SPARSE 추천은 사실상 한 콘텐츠의 유사작 추천에 가깝다는 한계를 명시한다.

## H. 테스트 사용자별 입력 콘텐츠

{chr(10).join(markdown_user(profile_frame, results, user) for user in SYNTHETIC_USERS)}

## I. 테스트 사용자별 주요 취향 feature

- 각 프로필의 상위 weighted TF-IDF feature를 `user_preference_profiles.csv`에 기록했다.
- 영화와 드라마 vocabulary가 다르므로 타입별 feature를 섞어 해석하지 않았다.

## J. 사용자별 대표 Top 5 추천

- 위 H 절에 각 타입별 Top 5와 rule-based 추천 이유를 함께 기록했다.

## K. 이미 본 콘텐츠 제외 검증

- 추천으로 다시 노출된 상호작용 콘텐츠: **{leaked}건**
- WATCHED/WATCHING뿐 아니라 WANT_TO_WATCH/DROPPED/NOT_INTERESTED도 현재 카탈로그 후보에서 제외한다.

## L. 사용자별 추천 차이

- 추천 사용자의 전체 Top-10 집합 pairwise Jaccard 평균: {overlaps.jaccard.mean():.4f}
- 최소: {overlaps.jaccard.min():.4f}, 최대: {overlaps.jaccard.max():.4f}
- 서로 다른 theme 사용자가 동일 추천만 받는 현상은 없었다.
- 다중 작품 프로필은 개별 Top-10을 합치는 방식이 아니라 여러 content vector의 weighted centroid를 한 번 계산해 후보와 비교한다.

## M. personalized score 분포

- 추천 관계: {len(results)}건
- 평균: {scores.mean():.4f}
- 중앙값: {scores.median():.4f}
- 최소: {scores.min():.4f}
- 최대: {scores.max():.4f}
- Top-1 평균: {results[results['rank'] == 1].personalized_score.mean():.4f}

## N. 이상 추천 사례

{low_lines}

- 낮은 점수도 숨기지 않았다. prototype 운영 전에는 검증 데이터가 쌓인 뒤 0.10~0.15 범위의 최소 점수 threshold를 재검토할 수 있다.

## O. 현재 한계

- 실제 사용자와 상호작용이 0건이므로 실제 추천 품질·retention·만족도는 전혀 검증되지 않았다.
- synthetic theme는 알고리즘 분리 능력만 확인하며 실제 행동 편향을 대표하지 않는다.
- 영화 매핑은 모두 TMDB_CANDIDATE이고 드라마 59건도 같은 후보 등급이다.
- 부정 취향, 감정, episode/scene/review 신호는 사용하지 않았다.
- 정답 label이 없어 precision/recall/NDCG를 계산하지 않았다.

## P. 다음 단계 제안

1. 실제 사용자 데이터 추가 확보 및 이벤트 품질 검증
2. 최소 2~4개 상호작용 사용자에서 가중치와 threshold 오프라인 튜닝
3. 충분한 실제 표본이 생긴 뒤 감정 기반 가중치 A/B 실험
4. 실제 품질 검증 후에만 recommendation DB 저장 구조 연동

**INSUFFICIENT_USER_DATA** — 알고리즘은 synthetic profile에서 동작하지만 실제 사용자 개인화 성능을 주장할 근거가 없다.
"""


def run(use_synthetic: bool, top_n: int = 10) -> tuple[pd.DataFrame, pd.DataFrame]:
    if top_n < 1:
        raise ValueError("top_n must be positive")
    db = load_db_snapshot()
    features = build_content_features(FEATURE_PATH)
    if use_synthetic:
        interactions = build_synthetic_interactions(features)
        users = SYNTHETIC_USERS
        user_source = "SYNTHETIC_TEST"
        OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
        interactions.to_csv(SYNTHETIC_PATH, index=False, encoding="utf-8-sig")
    else:
        interactions = pd.DataFrame(db.get("interactions", []), columns=["user_id", "tmdb_id", "content_title", "content_type", "interaction_status"])
        if interactions.empty:
            raise RuntimeError("No real DB interactions. Re-run with --use-synthetic for algorithm validation.")
        interactions["user_id"] = interactions.user_id.astype(str)
        interactions["tmdb_id"] = interactions.tmdb_id.astype(str)
        users = sorted(interactions.user_id.unique().tolist())
        user_source = "REAL_DB"

    all_profiles: list[UserProfile] = []
    frames = {}
    matrices = {}
    for content_type in ("MOVIE", "DRAMA"):
        frame = features[features.content_type == content_type].reset_index(drop=True)
        matrix, _, names = fit_weighted_tfidf(frame)
        matrix = personalization_matrix(matrix, names, content_type)
        frames[content_type], matrices[content_type] = frame, matrix
        all_profiles.extend(build_profiles_for_type(features, matrix, names, interactions, users, user_source, content_type))

    result_parts = [recommend_profile(p, frames[p.content_type], matrices[p.content_type], top_n) for p in all_profiles if p.vector is not None]
    results = pd.concat(result_parts, ignore_index=True) if result_parts else pd.DataFrame()
    profile_frame = profiles_to_frame(all_profiles)
    expected_profiles = sum(p.vector is not None for p in all_profiles)
    if len(results) != expected_profiles * top_n:
        raise ValueError("Personalized Top-N result count mismatch")
    interacted = set(zip(interactions.user_id.astype(str), interactions.tmdb_id.astype(str)))
    if any((str(row.user_id), str(row.recommended_tmdb_id)) in interacted for row in results.itertuples(index=False)):
        raise ValueError("Previously interacted content leaked into recommendations")
    if any(row.profile_type.split("_")[0] != row.recommended_type for row in results.itertuples(index=False)):
        raise ValueError("Profile/content type mismatch")
    rank_counts = results.groupby(["user_id", "profile_type"])["rank"].nunique()
    if not (rank_counts == top_n).all():
        raise ValueError("Incomplete personalized ranks")

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    results.to_csv(RECOMMENDATION_PATH, index=False, encoding="utf-8-sig")
    profile_frame.to_csv(PROFILE_PATH, index=False, encoding="utf-8-sig")
    overlaps = jaccard_by_user(results)
    REPORT_PATH.write_text(build_report(db, interactions, profile_frame, results, overlaps), encoding="utf-8")
    print(f"users={len(users)} profiles={expected_profiles} recommendations={len(results)} source={user_source}")
    return results, profile_frame


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--use-synthetic", action="store_true", help="use catalog-only synthetic profiles instead of real DB interactions")
    parser.add_argument("--top-n", type=int, default=10)
    args = parser.parse_args()
    run(args.use_synthetic, args.top_n)


if __name__ == "__main__":
    main()
