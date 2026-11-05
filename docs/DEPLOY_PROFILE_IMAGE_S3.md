# 운영 적용: 프로필 사진 저장소(S3) (2026-11-05)

프로필 사진을 같은 AWS 계정의 S3에 저장한다. 이 설정 전에는 업로드가 503 `IMAGE_STORAGE_UNAVAILABLE`이고, 서버의 다른 기능은 정상이다.

**새 서버 AWS 설정은 완료됐다(2026-11-05).** 버킷은 `litcut-profile-images-0117`(서울), `profile-images/*`만 공개 읽기이고, EC2 IAM 역할은 `litcut-ec2-profile-images`(`PutObject`, `DeleteObject`, `profile-images/*` 한정, IMDSv2 필수)다. 2절은 같은 구성을 다시 만들 때의 기준이다.

- 코드: `services/profileImageStorage.js`, `services/profileImageProcessor.js`, `middleware/profileImageUpload.js`.
- 앱 문서: [FRONT_PROFILE_IMAGE_UPLOAD.md](FRONT_PROFILE_IMAGE_UPLOAD.md).

## 1. 적용 순서

1. **마이그레이션을 먼저 실행한다:** `scripts/migrations/20261105-user-profile-image-key.sql`. 이 컬럼 없이 배포하면 **회원 탈퇴까지 실패한다.** 전제인 `20261028-social-profile-image.sql`도 적용되어 있어야 한다.
2. 코드를 배포하고 `npm ci`를 실행한다. `sharp`가 새로 추가됐다.
3. 2절대로 버킷과 IAM 역할을 만든다.
4. 3절의 `.env`를 넣고 서버를 재시작한다.
5. 4절대로 확인한다.

## 2. AWS 설정

### 버킷

- 리전: 서울(`ap-northeast-2`). 이름에 점(`.`)을 넣지 않는다.
- 객체 소유권: `BucketOwnerEnforced`(ACL 비활성).
- 버저닝: 끔. 켜면 삭제해도 이전 버전이 남는다.
- 기본 암호화: SSE-S3.
- 퍼블릭 액세스 차단: `BlockPublicPolicy`, `RestrictPublicBuckets`만 끄고 ACL 관련 2개는 켜 둔다. 계정 수준 설정도 켜져 있으면 함께 확인한다.

버킷 정책 (`profile-images/`만 공개, 목록 조회는 허용하지 않음):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "PublicReadProfileImages",
      "Effect": "Allow",
      "Principal": "*",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::litcut-profile-images-0117/profile-images/*"
    },
    {
      "Sid": "DenyInsecureTransport",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:*",
      "Resource": ["arn:aws:s3:::litcut-profile-images-0117", "arn:aws:s3:::litcut-profile-images-0117/*"],
      "Condition": { "Bool": { "aws:SecureTransport": "false" } }
    }
  ]
}
```

### EC2 IAM 역할

신뢰 대상이 EC2인 역할을 만들고, EC2 콘솔의 "IAM 역할 수정"에서 인스턴스에 연결한다. 메타데이터는 IMDSv2 필수로 둔다. Docker 없이 실행하면 hop limit은 1로 충분하다.

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "ec2.amazonaws.com" },
    "Action": "sts:AssumeRole"
  }]
}
```

권한 정책:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "ManageProfileImages",
    "Effect": "Allow",
    "Action": ["s3:PutObject", "s3:DeleteObject"],
    "Resource": "arn:aws:s3:::litcut-profile-images-0117/profile-images/*"
  }]
}
```

## 3. 운영 `.env`

| 변수 | 값 | 설명 |
|---|---|---|
| `AWS_REGION` | `ap-northeast-2` | 필수 |
| `PROFILE_IMAGE_BUCKET` | `litcut-profile-images-0117` | 필수 |
| `PROFILE_IMAGE_PUBLIC_BASE_URL` | `https://litcut-profile-images-0117.s3.ap-northeast-2.amazonaws.com` | 필수. `https`, 도메인 주소만 가능. http나 IP면 설정이 없는 것으로 처리 |

**액세스 키를 넣지 않는다.** 예전 값이 남아 있는지 아래 명령으로 확인한다. 값은 출력하지 않고 이름과 상태만 보여 준다.

```bash
awk '/^[[:space:]]*(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|AWS_EC2_METADATA_DISABLED)[[:space:]]*=/ { name=$0; sub(/[[:space:]]*=.*/,"",name); gsub(/[[:space:]]/,"",name); v=$0; sub(/^[^=]*=/,"",v); gsub(/[[:space:]"\047]/,"",v); print name, (v=="" ? "empty" : "HAS VALUE") }' .env
ls -l ~/.aws/credentials 2>/dev/null
```

| 결과 | 동작 | 조치 |
|---|---|---|
| 출력 없음, 또는 모두 `empty` | IAM 역할 사용. 빈 값은 건너뛴다 | 없음. 줄을 지우지 않아도 된다 |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`가 둘 다 `HAS VALUE` | **그 키가 IAM 역할보다 먼저 쓰인다.** 옛 계정 키면 업로드가 실패한다 | 아래 명령으로 삭제 |
| 둘 중 하나만 `HAS VALUE` | IAM 역할 사용 | 쓰지 않는 값이니 삭제 권장 |
| `AWS_EC2_METADATA_DISABLED`가 `HAS VALUE` | `true`면 역할을 읽지 못해 503 | 삭제 |
| `~/.aws/credentials`가 있음 | IAM 역할보다 먼저 쓰일 수 있다 | 내용을 확인해 정리 |

`HAS VALUE`가 있을 때만 실행한다. 이 네 변수의 줄만 지우고, 주석과 다른 줄은 그대로 둔다. 키 값을 `.env` 백업에 남기지 않도록 백업 파일은 만들지 않는다.

```bash
sed -i '/^[[:space:]]*\(AWS_ACCESS_KEY_ID\|AWS_SECRET_ACCESS_KEY\|AWS_SESSION_TOKEN\|AWS_EC2_METADATA_DISABLED\)[[:space:]]*=/d' .env
```

지운 뒤 서버를 재시작한다. pm2를 쓰면 `pm2 env <앱 id> | grep -o '^AWS_[A-Z_]*'`로 프로세스에 남은 변수 이름도 확인한다. 프로세스 환경변수는 `.env`보다 우선한다. 지운 키가 더 필요 없으면 옛 계정에서 비활성화한다.

## 4. 확인

- `npm ci` 후 `node -e "require('sharp'); console.log('ok')"`. 실패하면 업로드만 503이고 서버의 다른 기능은 정상이다.
- 업로드 후 응답의 `profileImageUrl`을 로그인 없이 열 수 있어야 한다.
- 버킷 주소(`PROFILE_IMAGE_PUBLIC_BASE_URL`)를 로그인 없이 열면 목록이 보이지 않고 거부되어야 한다.
- 사진을 교체하거나 지운 뒤 이전 주소가 더 이상 열리지 않아야 한다.
- Nginx를 쓰면 `client_max_body_size 6m;`가 필요하다. 기본값은 1MB라 413이 난다.

## 5. 장애 확인

`logs/error.log`(`LOG_DIR` 기준)의 이벤트를 본다. 파일 내용, 사용자 정보, S3 오류 메시지는 남기지 않는다.

| event | 뜻 |
|---|---|
| `profile_image_storage_failed` | S3 실패. `operation`(PUT/DELETE), `reason`(`AccessDenied`, `CredentialsProviderError` 등), `httpStatus` |
| `profile_image_delete_failed` | 삭제 실패로 파일이 남음. `imageKey`로 직접 지운다 |
| `profile_image_processor_unavailable` | `sharp` 로드 실패. `npm ci`를 다시 확인한다 |

`profile_image_delete_failed`가 남으면 DB는 이미 그 파일을 가리키지 않으니, 탈퇴 사용자의 사진이 공개된 채 남지 않도록 `imageKey`의 파일을 수동으로 지운다.
