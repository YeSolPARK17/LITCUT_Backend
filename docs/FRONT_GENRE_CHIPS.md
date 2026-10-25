# 프론트 전달: 장르 칩 (2026-10-23)

서버의 장르 표시 방식이 바뀌었다. 검색 화면은 앱 수정 없이 좋아지고, 기록 탭은 앱 수정이 필요하다. 코드 위치는 `login-app-qa-check` `dev` `a2f3d2d` 기준이다.

## 1. 서버에서 바뀐 것

- `genres`: 장르 목록 문자열(쉼표 구분, 형식은 그대로). **순서가 바뀌었다.**
  1. 애니메이션이 있으면 맨 앞
  2. 그다음 TMDB가 준 장르 순서
  3. 휴먼·드라마는 다른 장르가 없을 때만 앞에 온다(한국 드라마 대부분에 붙는 장르라 맨 뒤)
  4. 이전에는 이름순이었다(예: "SF"가 항상 첫 칸)
- `genre`: 이제 **대표 장르 1개**(`genres`의 첫 항목)다. 이전에는 `genres`와 같은 목록 문자열이었다.
- 새 내부 장르가 칩·검색 필터에 나온다: 휴먼·드라마, 가족, 역사·시대극, 전쟁, 다큐, 음악. **온보딩·마이페이지 장르 선택에는 나오지 않는다**(기존 9개 그대로).
- TV 드라마의 로맨스·사극도 이제 분류된다(TMDB 키워드 기준).
- 가족·애니 모험 영화에 "액션"이 붙던 문제를 고쳤다(예: 모아나 2026 실사판).
- 적용 API: `GET /api/contents`(검색), `GET /api/home`(카드), `GET /api/recommendations/explore`, `GET /api/records/contents`(기록 탭, 이번에 추가).

예시(로컬에서 실제 TMDB 데이터로 확인):

| 작품 | genres | 칩(첫 항목) |
|---|---|---|
| 모아나 (2026, 실사) | 가족, 판타지, 코미디 | 가족 |
| 모아나 (2016) | 애니메이션, 코미디, 가족 | 애니메이션 |
| 연인 | 역사·시대극, 스릴러, 로맨스, 휴먼·드라마 | 역사·시대극 |
| 사랑의 불시착 | 코미디, 로맨스, 휴먼·드라마 | 코미디 |
| 대장금 | 역사·시대극, 휴먼·드라마 | 역사·시대극 |

## 2. 검색 화면: 앱 수정 없이 개선됨

- `ContentModels.kt:88` `toDisplayGenre()`는 `(genres ?: genre)`의 첫 항목을 칩으로 쓴다. 서버 순서가 바뀌었으므로 **수정 없이** 대표 장르가 칩에 나온다.
- `toTypeLabel()`의 "애니" 판정(문자열에 애니메이션 포함 여부)도 그대로 동작한다.
- 확인 권장: 장르 칩 너비가 `sdp(40)` 고정이다(`SearchActivity.kt:335`). "역사·시대극", "휴먼·드라마", "애니메이션"처럼 5~6자 이름은 잘릴 수 있으니, 장르 칩만 `wrap_content` + 좌우 패딩으로 바꾸는 것을 권장한다.
- 선택: 장르 칩을 2개까지 보여주는 안은 `docs/GENRE_DISPLAY_PROPOSAL.md` 3절(유형 칩이 "애니"이고 첫 장르가 애니메이션이면 중복 제외).

## 3. 기록 탭: 앱 수정 필요

서버 `GET /api/records/contents`의 각 항목에 `genre`, `genres`가 추가됐다(검색과 같은 형식·정렬, 없으면 null).

```json
{
  "contentId": 31,
  "title": "연인",
  "contentType": "DRAMA",
  "releaseYear": 2023,
  "posterUrl": "https://image.tmdb.org/t/p/w500/...",
  "genre": "역사·시대극",
  "genres": "역사·시대극, 스릴러, 로맨스, 휴먼·드라마",
  "archiveStatus": "IN_PROGRESS",
  "totalRecordCount": 3,
  "latestRecordAt": "2026-10-23T05:12:00.000Z"
}
```

| 위치 | 지금 | 바꿀 것 |
|---|---|---|
| `network/RecordModels.kt:148-162` `RecordedContentDto` | 장르 필드 없음 | `val genre: String? = null`, `val genres: String? = null` 추가 |
| `archive/MainActivity.kt:80-90` `toArchiveItem()` | 장르를 채우지 않음 | `genre = genre ?: genres?.split(",")?.firstOrNull()?.trim() ?: ""` |
| `common/ArchiveModels.kt:21` `ArchiveItem.genre` | 기본값 **"사극"(더미)** | **반드시 `""`로 변경**(채우지 않은 항목에 "사극"이 보이지 않게) |
| `archive/ArchiveWatchingView.kt:126-131` | 유형·연도 칩만 | 연도 칩 뒤에 `item.genre`가 비어 있지 않을 때 장르 칩 추가(검색 칩과 같은 색 `#C9E6FF`, 너비는 2절 권장대로) |
| `archive/ArchiveCompletedView.kt` | 포스터 그리드(칩 없음) | 디자인 확인 후 결정(필수 아님) |

서버 값은 한글 장르명이라 `translateGenre`를 거치지 않아도 된다(거쳐도 그대로 나온다).

## 4. 하위 호환

- 필드는 추가만 했다. 기록 탭 구버전 앱은 새 필드를 무시한다.
- `genre`의 의미가 목록 → 대표 1개로 바뀌었다. 현재 앱은 `genres`를 먼저 읽으므로 영향이 없다. `genre`만 읽는 코드를 새로 쓴다면 대표 장르 하나로 생각하면 된다.
- 온보딩 장르 목록(`GET /api/onboarding/options`)은 그대로 9개다. 새 장르 id를 저장하려고 하면 400(`UNKNOWN_REFERENCE_ID`)이다.
- 서버 적용 전에는 기록 탭 `genre`/`genres`가 없거나 null이다. 칩은 값이 있을 때만 그리면 된다.
