"""JSON stdin/stdout adapter. No database access, synthetic users or CSV writes."""
import json
import sys
import pandas as pd
from content_recommender import fit_weighted_tfidf
from user_profile_builder import build_profiles_for_type, personalization_matrix
from user_personalized_recommender import recommend_profile


def recommend(payload, feature_path):
    user_id = str(payload['userId'])
    features = pd.read_csv(feature_path, dtype=str).fillna('')
    interactions = pd.DataFrame(payload['interactions'], columns=[
        'user_id', 'tmdb_id', 'content_type', 'interaction_status'])
    if not interactions.empty and set(interactions.user_id.astype(str)) != {user_id}:
        raise ValueError('Mixed-user interactions are forbidden')
    interactions = interactions.drop_duplicates(['user_id', 'content_type', 'tmdb_id'], keep='last')
    results = []
    for kind in ('MOVIE', 'DRAMA'):
        frame = features[features.content_type == kind].reset_index(drop=True)
        if frame.empty:
            continue
        matrix, _, names = fit_weighted_tfidf(frame)
        matrix = personalization_matrix(matrix, names, kind)
        # TMDB movie and TV identifiers occupy different namespaces.
        typed = interactions[interactions.content_type == kind]
        profile = build_profiles_for_type(features, matrix, names, typed, [user_id], 'APP_INPUT', kind)[0]
        rows = recommend_profile(profile, frame, matrix, len(frame))
        if not rows.empty:
            results.extend(rows.to_dict(orient='records'))
    return results


if __name__ == '__main__':
    try:
        print(json.dumps(recommend(json.load(sys.stdin), sys.argv[1]), ensure_ascii=False, allow_nan=False))
    except Exception:
        print('Recommendation bridge failed; check feature CSV, dependencies and input.', file=sys.stderr)
        sys.exit(1)
