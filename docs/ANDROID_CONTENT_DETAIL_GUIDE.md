# Android 변경 가이드: 작품 상세 TMDB 개선 (2026-10-20)

백엔드 브랜치 `feat/content-detail-tmdb` 기준이다. 서버 응답은 필드 추가만 했으므로 **아래 변경 없이도 현재 앱은 깨지지 않는다.**
줄 번호는 `login-app-team/login-app` `dev` 브랜치 `0c02e38` 기준이다.

## 0. 지금 그대로 둬도 되는 것

| 화면 동작 | 현재 코드 | 서버 변경 후 |
| --- | --- | --- |
| OTT 클릭 | `ContentDetailActivity.kt:230`, `DramaDetailActivity.kt:265`의 `provider.watchUrl ?: provider.fallbackUrl` | `watchUrl`에 검색/홈/JustWatch 링크가 채워져 바로 OTT로 이동한다 |
| 줄거리 | `ContentDetailActivity.kt:156`, `DramaDetailActivity.kt:192`의 `overview?.takeIf { it.isNotBlank() }` | 빈 값은 `null`로 오지만 모든 모델이 `String?`이라 안전하다 |
| 예고편 | `videos[].videoId/title/thumbnailUrl` | 그대로 온다. 공식 영상만 오고, 없으면 `[]`라 기존처럼 섹션이 숨겨진다 |
| 등급 배지 | `RatingBadge.drawableFor(content.watchGrade)` | 그대로 온다. KR 등급이 비어 있으면 US로 넘어가도록 서버 버그를 고쳤다 |

## 1. 회차 16 하드코딩 제거 (필수)

### 대상

- `home/detail/EpisodeRecordActivity.kt:473` `for (i in 1..16)` (`showEpisodePopup`)
- `home/detail/HighlightRecordActivity.kt:288` `for (i in 1..16)` (`showEpisodePopup`, 드라마일 때만 노출)

### 서버 값

`GET /api/contents/DRAMA/{contentId}/detail` → `content`

```json
"seasons": [
  { "seasonNumber": 1, "name": "시즌 1", "episodeCount": 16 },
  { "seasonNumber": 2, "name": "시즌 2", "episodeCount": 8 }
],
"totalEpisodes": 24
```

- 회차 번호는 **통산 번호**(1..`totalEpisodes`)이다. DB(`episode_record.episode_number`, `scene_record.episode_number`)와 기록 API는 바뀌지 않았다.
- `seasons`는 시즌 번호순이고 스페셜(시즌 0)은 빠져 있다. 시즌 내 회차 표시용으로만 쓴다.
- `totalEpisodes`가 `null`이면 회차 정보가 없는 것이다(영화 또는 TMDB 정보 없음).

### 값 가져오기 (권장)

두 화면으로 들어오는 경로가 여러 곳이다(`DramaDetailActivity.kt:442`, `:647`, `EpisodeDetailActivity.kt:300`, `HighlightListActivity.kt:123`, `:197`, `DramaDetailActivity.kt:396`, `:638`).
Intent extra를 전부 고치지 말고, 기록 화면 `onCreate`에서 상세 API를 한 번 부른다. 서버가 12시간 캐시하므로 부담이 작다.
`contentId`는 지금 받는 값(`intent.getIntExtra("contentId", 0)`) 그대로 쓴다. 상세 API는 내부 ID를 먼저 찾고, 없으면 TMDB ID로 해석한다.

`network/ContentDetailPageModels.kt`의 `ContentDetailInfo`에 필드를 추가한다(Gson은 모르는 필드를 무시하므로 필요한 것만 넣는다).

```kotlin
data class SeasonDto(
    val seasonNumber: Int = 0,
    val name: String? = null,
    val episodeCount: Int = 0
)

data class ContentDetailInfo(
    val watchGrade: String? = null,
    val overview: String? = null,
    val releaseDate: String? = null,
    // 추가
    val overviewLanguage: String? = null,       // "ko" | "en" | null
    val ageRating: AgeRatingDto? = null,
    val seasons: List<SeasonDto> = emptyList(),
    val totalEpisodes: Int? = null
)

data class AgeRatingDto(val code: String? = null, val source: String? = null, val raw: String? = null)
```

### 회차 목록 만들기

```kotlin
// 통산 번호 → (시즌 번호, 시즌 내 회차). 시즌이 1개 이하면 null.
fun seasonLabel(absolute: Int, seasons: List<SeasonDto>): String? {
    if (seasons.size <= 1) return null
    var start = 1
    for (s in seasons) {
        if (absolute < start + s.episodeCount) return "${s.name ?: "시즌 ${s.seasonNumber}"} · ${absolute - start + 1}화"
        start += s.episodeCount
    }
    return null
}

// showEpisodePopup 안에서 for (i in 1..16) 대신
val total = totalEpisodes ?: 0
for (i in 1..total) {
    val label = seasonLabel(i, seasons)?.let { "$it (통산 ${i}화)" } ?: "${i}화"
    // 기존 TextView 생성 코드 그대로, text = label
}
```

- 버튼과 Toast 문구(`EpisodeRecordActivity.kt:219`, `:446`, `HighlightRecordActivity.kt:200`)는 지금처럼 `"${selectedEpisode}화"`로 둔다. 저장 형식(`"3화"` → 3, `RecordRepository.kt:48-53`)도 그대로다.
- `totalEpisodes`가 `null`이거나 API가 실패하면 팝업을 열지 말고 "회차 정보가 없어요"를 보여 준다(또는 버튼 비활성화). 16으로 대체하지 않는다.
- 수정 모드에서 `selectedEpisode`가 `totalEpisodes`보다 크면(예전에 16 기준으로 저장한 기록) 그 값도 목록 끝에 남겨 선택이 사라지지 않게 한다.

## 2. 예고편을 YouTube 앱으로 열기 (권장)

대상: `ContentDetailActivity.kt:272`, `DramaDetailActivity.kt:316` `openYoutubeVideo`

`ContentDetailVideoDto`에 `webUrl`, `appUrlAndroid`를 추가한다(`videoId`, `title`, `thumbnailUrl`은 그대로 온다).

```kotlin
data class ContentDetailVideoDto(
    val videoId: String = "",
    val title: String = "",
    val thumbnailUrl: String? = null,
    val webUrl: String? = null,
    val appUrlAndroid: String? = null
)

private fun openYoutubeVideo(video: ContentDetailVideoDto) {
    val web = video.webUrl ?: "https://www.youtube.com/watch?v=${video.videoId}"
    try {
        // 1) appUrlAndroid(vnd.youtube:{key})로 YouTube 앱 실행 시도
        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(video.appUrlAndroid ?: "vnd.youtube:${video.videoId}")))
    } catch (e: ActivityNotFoundException) {
        // 2) 앱이 없으면 webUrl(App Link라 앱이 생기면 앱, 아니면 브라우저)
        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(web)))
    }
}
```

- 클릭 리스너(`ContentDetailActivity.kt:266`, `DramaDetailActivity.kt:310`)는 `openYoutubeVideo(video)`로 바꾼다.
- Android 11+에서 `resolveActivity`로 앱 설치 여부를 먼저 확인하려면 `AndroidManifest.xml`에 `<queries>`가 필요하다. 위처럼 `try/catch`로 실행만 시도하면 필요 없다.
- `GET /api/videos`는 앱에서 쓰지 않으므로 바꿀 곳이 없다. 다만 `ContentDetailActivity.kt:142`, `DramaDetailActivity.kt:178`, `ContentDetailPageModels.kt:12`의 "서버 에러" 주석은 사실과 달라졌으니 정리한다.

## 3. OTT 링크 (선택)

`OttProviderDto`에 `linkUrl: String? = null`을 추가하고 `provider.linkUrl ?: provider.fallbackUrl`로 바꾸면 의미가 더 분명하다. `watchUrl`과 값이 같으므로 지금 코드로도 동작은 같다.
`ContentDetailPageModels.kt:29-30` 주석("watchUrl은 항상 null")은 사실과 달라졌으니 고친다.

## 4. 등급 배지 (선택)

`RatingBadge.drawableFor(watchGrade)` 대신 `content.ageRating?.code`(`ALL`/`12`/`15`/`19`/`UNKNOWN`)로 바꾸면 해외 등급 매핑을 앱에서 관리하지 않아도 된다.
서버 매핑은 앱의 현재 매핑과 같고, 추가로 `TV-PG`→12, KR `7`→ALL, KR `18`/`Restricted Screening`→19를 처리한다. `UNKNOWN`과 `null`은 배지를 숨긴다.

## 5. 줄거리 언어 (선택)

`content.overviewLanguage == "en"`이면 한국어 줄거리가 없어 영어로 대체된 것이다. 필요하면 "영문 줄거리" 표시를 붙인다. `overview == null`이면 엠티뷰.
