"""Local test catalog with verified Korean titles; never translate titles with an LLM."""
import csv
import json
from pathlib import Path
import re
import sys


def load_catalog(feature_path, validation_path):
    with open(validation_path, encoding='utf-8-sig') as file:
        titles = {
            row['tmdb_id']: row['tmdb_original_name'].strip()
            for row in csv.DictReader(file)
            if row['validation_status'] == 'SAFE'
            and row['original_language'] == 'ko'
            and re.search('[가-힣]', row['tmdb_original_name'])
        }
    with open(feature_path, encoding='utf-8-sig') as file:
        rows = list(csv.DictReader(file))
    return [dict(contentId=str(i + 1), tmdbId=row['tmdb_id'], contentType='DRAMA',
                 title=titles[row['tmdb_id']], aliases=[row['kaggle_title']], overview=row['synopsis'])
            for i, row in enumerate(rows)
            if row['content_type'] == 'DRAMA' and row['synopsis'] and row['tmdb_id'] in titles]


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    print(json.dumps(load_catalog(sys.argv[1], root / 'recommendation/mapping/drama_alt_title_high_full_validation.csv'), ensure_ascii=False))
