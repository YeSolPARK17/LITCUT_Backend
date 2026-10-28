# 사람 평가 도구 (TF-IDF STORY 정책)

앱 코드와 분리된 로컬 도구. 형식은 [docs/HUMAN_EVAL_FORMAT.md](../../docs/HUMAN_EVAL_FORMAT.md).

## 평가자

1. `index.html`을 브라우저(Chrome·Edge)로 연다. 이 폴더의 `evalCore.js`가 같이 있어야 한다.
2. 이름을 입력하고 표본 파일(JSON)을 고른다.
3. 후보마다 관련 있음 / 애매함 / 관련 없음을 고른다. 진행 상황은 같은 브라우저에 자동 저장된다.
4. 끝나면(중간에도) "결과 내려받기" → `human_eval_<표본>_<이름>.json`을 담당자에게 보낸다.

## 집계

```bash
node tools/human-eval/aggregate.js 표본.json 결과1.json 결과2.json
node tools/human-eval/aggregate.js 표본.json 결과*.json --json > 집계.json
```

형식 확인용 예시 표본: `sample.example.json`(가짜 작품). 실제 표본은 Codex가 만든다.
