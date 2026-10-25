# 사람 평가 표본·결과 형식 (TF-IDF STORY 정책 B/C/D, 2026-10-25)

평가 도구: `tools/human-eval/` (앱 코드와 분리).
- `index.html`: 평가 페이지. 브라우저에서 파일을 직접 연다(서버 불필요).
- `aggregate.js`: 결과 집계.

이 문서는 **Codex가 만들 표본 파일의 예상 형식**과 평가 결과 파일 형식을 정한다. 표본 형식을 바꾸면 이 문서와 `tools/human-eval/evalCore.js`의 검사도 같이 바꾼다.

## 1. 표본 파일 (Codex → 평가 페이지)

파일 이름 예: `story_policy_eval_sample_v1.json`. UTF-8 JSON.

```json
{
  "kind": "litcut-human-eval-sample",
  "formatVersion": 1,
  "sampleId": "story-policy-bcd-2026-10-26",
  "createdAt": "2026-10-26T10:00:00+09:00",
  "modelVersion": "9d44ab54...",
  "policies": ["B", "C", "D"],
  "topK": 5,
  "items": [
    {
      "itemId": "q001",
      "anchor": {
        "contentId": "267",
        "title": "그 시절, 우리가 좋아했던 소녀",
        "contentType": "MOVIE",
        "releaseYear": 2018,
        "overview": "고등학교 시절 첫사랑을 그린 이야기 ...",
        "keywords": ["고등학교", "첫사랑"]
      },
      "candidatesByPolicy": {
        "B": [
          { "contentId": "960", "title": "이상한 나라의 수학자", "contentType": "MOVIE", "keywords": ["고등학교"], "score": 0.11468353 }
        ],
        "C": [],
        "D": []
      }
    }
  ]
}
```

### 필드 규칙

| 필드 | 필수 | 규칙 |
|---|---|---|
| `kind` | 필수 | 항상 `"litcut-human-eval-sample"` |
| `formatVersion` | 필수 | `1` |
| `sampleId` | 필수 | 표본을 구분하는 문자열(영문·숫자·`-_.`, 1~80자). 결과 파일이 이 값으로 표본을 찾는다. **내용을 바꾸면 새 sampleId** |
| `createdAt`, `modelVersion` | 선택 | 기록용 |
| `policies` | 필수 | 정책 이름 2~6개, 서로 다름(예: `["B","C","D"]`). **평가자에게는 보이지 않는다** |
| `topK` | 선택 | 정책별 후보 수 상한(기본 5). 후보가 더 적어도 된다 |
| `items` | 필수 | 1개 이상. 순서대로 평가 페이지에 나온다(평가자별로 섞지 않음) |
| `items[].itemId` | 필수 | 표본 안에서 유일(영문·숫자·`-_.`, 1~40자) |
| `items[].anchor` | 필수 | 근거 작품. `contentId`(문자열), `title` 필수. `contentType`(`MOVIE`/`DRAMA`), `releaseYear`, `overview`, `keywords`(한국어 표시 키워드) 선택 |
| `items[].candidatesByPolicy` | 필수 | `policies`의 **모든** 정책을 키로 가진다. 값은 그 정책의 STORY 결과 순위순 배열(0~topK개) |
| 후보 `contentId` | 필수 | 문자열(내부 content_id). 한 정책 목록 안에서 중복 금지. **정책 사이에는 같은 작품이 있어도 된다** |
| 후보 `title` | 필수 | 표시 제목 |
| 후보 `contentType`, `releaseYear`, `overview` | 선택 | 평가자 참고용 |
| 후보 `keywords` | 선택 | 근거 키워드(한국어 표시 라벨, 앱과 같은 기준). 평가자에게 보인다 |
| 후보 `score` | 선택 | 0~1. **평가자에게는 보이지 않고** 집계 기록용 |

- 개인정보(사용자 ID, 기록 원문)는 넣지 않는다. 근거 작품과 후보 작품의 공개 메타데이터만 넣는다.
- 영문 키워드는 넣지 않거나 한국어 라벨로 바꿔서 넣는다(앱 표시 기준과 같게).

## 2. 평가 페이지 동작

- 평가자가 이름을 입력하고 표본 파일을 연다.
- 항목마다 근거 작품, 그리고 정책별 목록을 **목록 A / B / C**로 보여 준다.
  - 어느 글자가 어느 정책인지는 항목마다 섞는다. 같은 평가자·표본이면 다시 열어도 같게 섞는다.
  - 정책 이름과 점수는 화면에 나오지 않는다.
- 후보마다 **관련 있음 / 애매함 / 관련 없음**을 고르고 메모를 남길 수 있다.
  - 같은 작품이 여러 목록에 있으면 평가는 한 번만 한다. 한 곳에서 고르면 다른 목록에도 같이 표시된다.
- 진행 상황은 브라우저(localStorage)에 자동 저장한다. 같은 브라우저에서 이어서 할 수 있다.
- "결과 내려받기"로 아래 결과 파일을 저장한다. 평가하지 않은 후보가 있어도 저장되며, 집계에서는 빠진다.

## 3. 결과 파일 (평가 페이지 → 집계)

```json
{
  "kind": "litcut-human-eval-result",
  "formatVersion": 1,
  "sampleId": "story-policy-bcd-2026-10-26",
  "evaluator": "평가자1",
  "savedAt": "2026-10-27T15:30:00.000Z",
  "assignments": { "q001": { "A": "C", "B": "D", "C": "B" } },
  "ratings": [
    { "itemId": "q001", "contentId": "960", "label": "RELEVANT", "note": "" }
  ],
  "itemNotes": { "q001": "근거 작품 줄거리가 짧아 판단 어려움" }
}
```

| 필드 | 규칙 |
|---|---|
| `assignments` | 항목별 화면 글자 → 정책 이름. 집계 확인용(평가자 화면과 같은 섞기) |
| `ratings[].label` | `RELEVANT`(관련 있음) / `UNSURE`(애매함) / `NOT_RELEVANT`(관련 없음) |
| `ratings[].note` | 후보 메모(최대 500자) |
| `itemNotes` | 항목 메모(최대 1000자) |

## 4. 집계

```bash
node tools/human-eval/aggregate.js <표본.json> <결과1.json> <결과2.json> ... [--json]
```

| 지표 | 정의 |
|---|---|
| 정책별 정밀도 | 그 정책 Top-K 후보 칸 중 **관련 있음** 비율. 평가된 칸만 센다(평가자 × 항목 × 후보). 애매함 비율·관련 없음 비율도 같이 보여 준다 |
| 정책별 정밀도(평가자 평균) | 평가자마다 정밀도를 구한 뒤 평균 |
| 항목별 비교 | 항목마다 정책별 관련 있음 수(평가자 평균) |
| 평가자 간 일치도 | 평가자가 2명 이상일 때, 모두 평가한 (항목, 작품) 단위로 계산. 단순 일치율, 두 명씩 Cohen's kappa, 전체 Fleiss' kappa(3분류) |

- 같은 작품이 여러 정책에 있으면, 그 작품 하나의 평가가 각 정책의 칸에 모두 들어간다.
- 결과 파일의 `sampleId`가 표본과 다르거나, `assignments`가 표본 정책과 맞지 않으면 그 파일은 집계하지 않고 이유를 출력한다.
- 같은 평가자 이름의 파일이 여러 개면 마지막 파일(`savedAt` 기준)만 쓴다.
