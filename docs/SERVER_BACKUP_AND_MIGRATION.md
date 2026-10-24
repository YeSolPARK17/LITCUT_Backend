# 서버 백업과 이전 (2026-10-23)

운영 서버를 백업하고 새 서버로 옮기는 절차다. 비밀값은 이 문서에 쓰지 않는다. 명령의 `<...>`는 실제 값으로 바꿔 쓴다.
이 문서는 저장소와 기존 문서(`docs/AWS_MIGRATION.md`)를 바탕으로 작성했고, 운영 서버에 직접 접속해 확인한 것이 아니다. "확인 필요" 표시는 서버에서 직접 확인할 항목이다.

## 1. 현재 구성

| 항목 | 값 |
|---|---|
| 서버 | AWS EC2, Ubuntu |
| 앱 | `/home/ubuntu/LITCUT_Backend`, pm2 앱 이름 `litcut-backend`, `node app.js`(`npm start`와 같음) |
| DB | AWS RDS MySQL 8.4, 데이터베이스 `login_db` |
| 코드 배포 | GitHub 저장소를 Deploy Key(읽기 전용 SSH 키)로 `git pull` |
| 이미지 | S3 `project13-113-calif-s3`(us-west-1, `services/s3Service.js`에 고정). 자격 증명은 AWS SDK 기본 체인(EC2 IAM 역할 또는 `~/.aws/credentials`) — 어느 쪽인지 확인 필요 |
| 외부 API | TMDB, OpenAI(챗봇, `OPENAI_CHAT_ENABLED`로 켬), 소셜 로그인 |
| Node | 저장소에 버전 고정 없음(`package.json` engines 없음). 로컬 검증 버전 v24.14.1(Node 24 LTS). 운영 서버 버전은 `node -v`로 확인 필요 |

앱은 업로드 파일을 디스크에 저장하지 않는다(`config/imageUpload.js`는 memoryStorage 후 S3). 추천 기능의 캐시는 프로세스 메모리라 백업 대상이 아니다(재시작하면 다시 채워진다).

## 2. 백업

### 2-1. DB (RDS → 덤프 파일)

EC2에서 RDS로 접속해 덤프한다. 클라이언트는 MySQL 8.4 계열을 쓴다(`mysqldump --version`). 비밀번호는 명령에 쓰지 않고 프롬프트로 입력한다.

```bash
STAMP=$(date +%Y%m%d_%H%M%S)
mysqldump \
  --host=<RDS 엔드포인트> --port=3306 --user=<백업 계정> -p \
  --ssl-mode=REQUIRED \
  --single-transaction --quick \
  --routines --triggers --events \
  --set-gtid-purged=OFF \
  --no-tablespaces \
  --hex-blob \
  --default-character-set=utf8mb4 \
  --databases login_db \
  --result-file="$HOME/backups/login_db_${STAMP}.sql"
gzip "$HOME/backups/login_db_${STAMP}.sql"
sha256sum "$HOME/backups/login_db_${STAMP}.sql.gz" > "$HOME/backups/login_db_${STAMP}.sql.gz.sha256"
```

- `--single-transaction`: InnoDB를 잠그지 않고 일관된 시점으로 덤프. 덤프 중 DDL(마이그레이션)은 하지 않는다.
- `--set-gtid-purged=OFF`: RDS에서 복원할 때 GTID 오류를 피한다. `--no-tablespaces`: PROCESS 권한 없이 덤프.
- `--routines --triggers --events`: 지금은 없을 수 있지만, 있으면 빠뜨리지 않는다. RDS 복원 시 DEFINER가 다른 계정이면 실패하므로 덤프 안의 `DEFINER=` 줄을 확인한다.
- 덤프 파일에는 사용자 정보가 들어 있다. 권한 600, 서버 밖으로는 암호화해서 옮기고, 저장소·공유 드라이브에 올리지 않는다.
- RDS 자동 스냅샷/수동 스냅샷도 함께 쓴다(콘솔에서 "Take snapshot"). 덤프는 다른 서버·다른 계정으로 옮길 때 필요하다.

복원 확인(새 DB 또는 테스트 DB에서):

```bash
gunzip -c login_db_<STAMP>.sql.gz | mysql --host=<대상> --user=<계정> -p --default-character-set=utf8mb4
mysql --host=<대상> --user=<계정> -p login_db -e "SELECT COUNT(*) FROM user; SELECT COUNT(*) FROM content; SELECT COUNT(*) FROM content_ott;"
```

### 2-2. 서버에만 있는 파일

| 대상 | 위치 | 비고 |
|---|---|---|
| `.env` | `/home/ubuntu/LITCUT_Backend/.env` | 비밀값. 암호화해서 보관(예: `gpg -c`), 권한 600. 저장소에 없음 |
| pm2 설정 | `~/.pm2/dump.pm2`(`pm2 save` 결과), ecosystem 파일이 있으면 그 파일 | 환경 변수가 들어 있을 수 있어 `.env`와 같은 수준으로 관리 |
| pm2 로그 | `~/.pm2/logs/` | 필요한 기간만 |
| 앱 로그 | `LOG_DIR`(없으면 `/home/ubuntu/LITCUT_Backend/logs`) | 필요한 기간만 |
| 백필 보고서 | `/home/ubuntu/LITCUT_Backend/artifacts/` | 실행 기록용 |
| 챗봇 CSV | `CHAT_RECOMMENDATIONS_CSV`가 가리키는 파일(설정했을 때만) | 저장소 밖 파일이면 함께 백업 |
| Nginx 설정 | `/etc/nginx/sites-available/`, `sites-enabled/` | 확인 필요 |
| TLS 인증서 | 예: `/etc/letsencrypt/` | 확인 필요. 새 서버에서는 재발급이 기본 |
| crontab | `crontab -l` | 백필 등 정기 작업이 있으면 |
| AWS 자격 증명 | `~/.aws/`(쓰는 경우만) | IAM 역할을 쓰면 파일 없음. 확인 필요 |
| Deploy Key | `~/.ssh/` | **옮기지 않고** 새 서버에서 새로 만드는 것을 권장(4절) |

```bash
cd /home/ubuntu
pm2 save
tar czf "litcut_server_files_$(date +%Y%m%d).tar.gz" \
  LITCUT_Backend/.env .pm2/dump.pm2 LITCUT_Backend/artifacts
gpg -c "litcut_server_files_$(date +%Y%m%d).tar.gz"   # 암호화본만 서버 밖으로
pm2 jlist > /dev/null && pm2 describe litcut-backend | head -40   # 실행 경로·인자 확인(출력에 환경 변수가 나올 수 있으니 공유하지 않음)
node -v; npm -v; pm2 -v; git -C LITCUT_Backend log --oneline -1   # 이전할 버전 기록
```

## 3. 필요한 환경 변수 (이름만)

`.env.example` 기준. 값은 기존 서버의 `.env`에서 옮기고 이 문서에 쓰지 않는다.

| 분류 | 이름 |
|---|---|
| 서버 | `PORT`, `HOST`, `PUBLIC_BASE_URL`, `NODE_ENV` |
| DB | `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_CONNECTION_LIMIT` |
| CORS | `CORS_ORIGINS`, `CORS_CREDENTIALS` |
| 외부 API | `TMDB_API_KEY` |
| 로그 | `LOG_DIR`, `LOG_FILE_ENABLED`, `LOG_CONSOLE_ENABLED` |
| 인증 | `JWT_SECRET`, `AUTH_OTP_SECRET`, `AUTH_ACCESS_TTL_SECONDS`, `AUTH_REFRESH_TTL_SECONDS`, `AUTH_OTP_TTL_SECONDS`, `AUTH_OTP_RESEND_SECONDS`, `AUTH_OTP_MAX_ATTEMPTS`, `AUTH_PROOF_TTL_SECONDS`, `AUTH_BCRYPT_COST`, `AUTH_DEMO_ENABLED` |
| SMS | `SMS_PROVIDER`, `SMS_API_KEY`, `SMS_API_SECRET`, `SMS_SENDER` |
| 소셜 로그인 | `KAKAO_APP_ID`, `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET`, `GOOGLE_WEB_CLIENT_ID` |
| 챗봇 | `OPENAI_API_KEY`, `OPENAI_TEXT_MODEL`, `OPENAI_CHAT_ENABLED`, `CHAT_RECOMMENDATIONS_CSV` |
| 추천 탭 유사도 | `SIMILARITY_PROVIDER` — **운영은 `stub` 유지**(아래 참고) |

코드에서 읽지만 `.env.example`에 없는 이름: `IMAGE_UPLOAD_API_KEY`(개발용 이미지 업로드 API 키), `RECENT_CONTENT_ENABLED`(최근 본 콘텐츠 기능 스위치). 운영 `.env`에 있는지 확인하고, 필요하면 `.env.example`에 추가한다.

필수(없으면 시작 실패, `config/env.js`): `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`. 운영에서 `AUTH_DEMO_ENABLED`는 켜지 않는다(`NODE_ENV=production`이면 어차피 꺼짐).

## 4. 새 서버 설치 순서

1. EC2(Ubuntu LTS) 생성. 보안 그룹: 22(관리 IP만), 80/443. 3000번은 외부에 열지 않는다(Nginx 뒤). RDS 보안 그룹에 새 EC2를 추가한다. S3를 IAM 역할로 쓰고 있었다면 같은 역할을 새 인스턴스에 붙인다.
2. Node 설치: 기존 서버와 같은 메이저(Node 24 LTS)를 공식 배포본으로 설치하고 `node -v`를 기록한다. Ubuntu 기본 apt의 nodejs 버전을 그대로 쓰지 않는다.
   ```bash
   # 예: NodeSource 저장소 또는 공식 tarball(검증 후). 설치 방법은 docs/AWS_MIGRATION.md 7절.
   node -v && npm -v
   sudo npm install --global pm2@<기존 서버와 같은 버전>
   ```
3. Deploy Key 새로 만들기(기존 키를 복사하지 않는다):
   ```bash
   ssh-keygen -t ed25519 -C "litcut-backend deploy <새 서버 이름>" -f ~/.ssh/litcut_deploy -N ""
   cat ~/.ssh/litcut_deploy.pub   # GitHub 저장소 Settings → Deploy keys → Add (Allow write access 체크하지 않음)
   cat >> ~/.ssh/config <<'CFG'
   Host github-litcut
     HostName github.com
     User git
     IdentityFile ~/.ssh/litcut_deploy
     IdentitiesOnly yes
   CFG
   ssh -T github-litcut   # "successfully authenticated" 확인
   ```
4. 코드 받기와 의존성:
   ```bash
   cd /home/ubuntu
   git clone github-litcut:<owner>/LITCUT_Backend.git
   cd LITCUT_Backend
   git checkout <배포 브랜치>
   npm ci --omit=dev     # package-lock.json 그대로 설치
   ```
5. `.env` 복원: 암호화 백업을 풀어 `/home/ubuntu/LITCUT_Backend/.env`에 두고 `chmod 600 .env`. DB가 바뀌면 `DB_HOST` 등을 새 값으로 바꾼다. `PUBLIC_BASE_URL`, `CORS_ORIGINS`도 새 도메인에 맞춘다.
6. DB: 같은 RDS를 계속 쓰면 할 일 없음. 새 RDS로 옮기면 2-1의 덤프를 복원하고 건수를 대조한다. 복원 전후 같은 마이그레이션 상태인지 `scripts/migrations/`의 verify 쿼리로 확인한다.
7. 첫 실행과 pm2 등록:
   ```bash
   node app.js          # "Database connection verified." 확인 후 Ctrl+C
   pm2 start app.js --name litcut-backend --cwd /home/ubuntu/LITCUT_Backend --time
   pm2 startup systemd -u ubuntu --hp /home/ubuntu   # 출력된 sudo 명령을 검토 후 실행
   pm2 save
   ```
8. Nginx와 HTTPS: 기존 설정을 옮기거나 `docs/AWS_MIGRATION.md` 8절대로 새로 구성하고 인증서를 발급한다. `sudo nginx -t` 후 reload.
9. 확인: `curl -s localhost:3000/health`, `https://<도메인>/api-docs/`, Android 앱 로그인·홈·추천 탭. 문제가 없으면 DNS를 새 서버로 바꾸고, 기존 서버의 Deploy Key를 GitHub에서 삭제한다.

## 5. 배포 체크리스트 (기존 서버에서 새 버전 배포)

```bash
cd /home/ubuntu/LITCUT_Backend
git status --short                    # 서버에서 직접 고친 파일이 없는지
git fetch origin && git log --oneline HEAD..origin/<배포 브랜치>   # 들어올 커밋 확인
git pull --ff-only origin <배포 브랜치>
git diff --stat HEAD@{1} HEAD -- package.json package-lock.json   # 바뀌었으면 다음 줄
npm ci --omit=dev
ls scripts/migrations/ | grep -v '^proposed_' ; git diff --name-only HEAD@{1} HEAD -- scripts/migrations/   # 이번에 추가된 SQL 확인
```

- [ ] `package.json`/`package-lock.json`이 바뀌었으면 `npm ci --omit=dev`
- [ ] 새 마이그레이션이 있으면: 백업(2-1 또는 RDS 스냅샷) → verify 쿼리(읽기 전용) → 적용 → verify 재확인. `proposed_*` 파일은 승인된 것만 사람이 실행한다.
- [ ] `.env`에 새 환경 변수가 필요한지(`.env.example`과 비교: `grep -oE '^[A-Z_]+=' .env.example | sort` vs `.env`)
- [ ] `SIMILARITY_PROVIDER`가 없거나 `stub`인지(`grep -E '^SIMILARITY_PROVIDER=' .env`). 운영에서 `tfidf`로 바꾸려면 litcut 운영 DB용 메타데이터·이웃 테이블과 모델 아티팩트 배포가 먼저 필요하다. 그 전에 `tfidf`로 켜면 출연진·줄거리·장르 섹션이 오류(ERROR)로 숨겨진다
- [ ] `pm2 restart litcut-backend --update-env`
- [ ] `pm2 logs litcut-backend --lines 50`에서 "Database connection verified." 와 오류 없음
- [ ] `https://<도메인>/api-docs/`가 열리고 새 API가 보이는지
- [ ] `curl -s https://<도메인>/health`
- [ ] Android로 로그인 → 홈 → 추천 탭 → 상세 확인
- [ ] 되돌리기가 필요하면 `git reset --hard <이전 커밋>` → `npm ci --omit=dev` → `pm2 restart litcut-backend`(마이그레이션은 별도 롤백 SQL로만)

## 6. 이번 변경과 관련된 배포 메모

- `scripts/migrations/proposed_add_content_vote_count.sql`을 적용하면 앱 재시작이 필요하다(content 컬럼 목록을 프로세스당 한 번 읽음). 적용 직후 백필로 vote_count를 채운다.
- 장르 매핑 추가(`proposed_add_movie_genre_mappings_20261023.sql`) 후에는 content_genre 백필을 돌린다.
- 홈·추천·온보딩 목록 캐시는 메모리라 재시작 직후 첫 요청이 느리다(로컬 기준 0.5~1.8초, 이후 수십 ms 이하).
