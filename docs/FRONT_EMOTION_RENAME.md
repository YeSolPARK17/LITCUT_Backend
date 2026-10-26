# 프론트 전달: 감정 칩 이름·순서 변경 (2026-10-26)

감정 칩을 **설레요 / 놀랐어요 / 화나요 / 애매해요 / 슬퍼요** 순서로 바꾼다. **감정 ID는 그대로**이고 이름과 화면 순서만 바뀐다. 저장·조회 API(`emotionIds`)는 바뀌지 않는다.

## 1. 매핑 표

| 화면 순서(`displayOrder`) | 아이콘(`EmotionIcons.drawables` 인덱스) | 감정 ID | 이름(변경 후) | 이전 이름 |
|---|---|---|---|---|
| 1 | `emotion_excited` (0) | 1 | 설레요 | 설레요 |
| 2 | `emotion_interested` (1, 놀란 얼굴) | 2 | **놀랐어요** | 인상적이에요 |
| 3 | `emotion_angry` (2) | 4 | 화나요 | 화나요 |
| 4 | `emotion_thinking` (3, 애매한 얼굴) | 3 | **애매해요** | 흥미로워요 |
| 5 | `emotion_sad` (4) | 5 | 슬퍼요 | 슬퍼요 |

- `login-app-qa-check` `dev` `5325848` 기준 `RecordRepository.kt:30` `EMOTION_IDS = [1, 2, 4, 3, 5]`와 `EmotionIcons.drawables` 순서가 이 표와 같다. **앱 매핑은 수정하지 않아도 된다.**
- 이 매핑은 `a514f29`(2026-10-26 14:07)부터다. 그 전 빌드는 `[1, 3, 4, 2, 5]`라서 놀란 얼굴이 3, 애매한 얼굴이 2로 저장됐다. 해당 기록(2·3번 13건, 대부분 탈퇴한 테스트 계정)은 서버에서 바꾸지 않았다. 팀 계정에 그 시기 2·3번 기록이 있으면 아이콘이 반대로 보일 수 있으니, 필요하면 다시 저장한다.

## 2. `GET /api/emotions`

화면 순서대로 오고, 항목마다 `displayOrder`가 추가됐다(추가만, 기존 필드 그대로).

```json
{
  "success": true,
  "emotions": [
    { "emotionId": 1, "emotionName": "설레요", "chipImageUrl": null, "displayOrder": 1 },
    { "emotionId": 2, "emotionName": "놀랐어요", "chipImageUrl": null, "displayOrder": 2 },
    { "emotionId": 4, "emotionName": "화나요", "chipImageUrl": null, "displayOrder": 3 },
    { "emotionId": 3, "emotionName": "애매해요", "chipImageUrl": null, "displayOrder": 4 },
    { "emotionId": 5, "emotionName": "슬퍼요", "chipImageUrl": null, "displayOrder": 5 }
  ]
}
```

- 지금 앱은 이 API를 부르지 않는다(`ApiService.getEmotions()` 선언만 있음). 칩 아래에 이름을 표시하게 되면 이 API의 `emotionName`을 쓴다. 이름은 서버 DB 값이라 앱 배포 없이 바뀔 수 있다.
- 순서는 `displayOrder` 오름차순(= 응답 배열 순서)이다. 아이콘은 지금처럼 앱 리소스를 쓰고, `emotionId`로 위 표의 아이콘을 고른다.
- 온보딩 투어의 "놀란팝콘 / 애매팝콘" 표기는 칩 이름(놀랐어요 / 애매해요)과 맞출지 디자인에서 확인한다.

## 3. 추천 탭 영향 (서버만 변경)

- 감정 섹션(`RECORD_EMOTION`)은 기록에 붙은 가장 최근 감정을 근거로 한다.
- **놀랐어요(2)**: 미스터리·스릴러·범죄, 반전(plot twist)·음모·수사 키워드로 추천한다. 문구 예: "〈시그널〉처럼 반전에 놀라게 될 작품", "예상 못 한 반전이 필요한 날엔", "〈시그널〉만큼 뒤통수 치는 작품"(공통 문구에서는 명사 "놀라움").
- **애매해요(3)**: 근거로 쓰지 않는다. 애매해요만 기록한 사용자는 감정 섹션이 `EMPTY`라 숨겨진다(기존 처리 그대로). 다른 감정이 붙은 기록이 있으면 그 기록이 근거가 된다.
- 응답 형식은 바뀌지 않는다.

## 4. 서버 적용

- DB: `scripts/migrations/20261026-rename-emotions.sql`(이름 2건 UPDATE, ID 유지, 스키마 변경 없음).
- 코드: `controllers/recordController.js` `EMOTION_OPTIONS`(이름, 순서, `displayOrder`), `config/emotionMapping.json`, `config/recommendationCopy.json`.
- DB 변경과 코드 배포는 순서와 관계없다. 둘 다 끝나면 위 2절 응답이 된다.

## 5. 확인 체크리스트

- [ ] `GET /api/emotions` → ID 1, 2, 4, 3, 5 순서, 이름 설레요·놀랐어요·화나요·애매해요·슬퍼요, `displayOrder` 1~5
- [ ] 회차 기록·총평에서 놀란 얼굴 선택 → 저장된 `emotionIds`가 `[2]`
- [ ] 애매한 얼굴 선택 → `[3]`
- [ ] 놀랐어요 기록이 가장 최근인 사용자 → 추천 탭 감정 섹션 제목이 반전 문구
- [ ] 애매해요만 기록한 사용자 → 감정 섹션 숨김
