'use strict';

// Documentation-only corrections applied on top of the generated spec. Every item here was
// checked against the controllers/services on this branch (Codex Swagger review, 2026-10-16).
// Deployment-status annotations are intentionally not part of the contract.
module.exports = spec => {
  const ref = name => ({ $ref: `#/components/schemas/${name}` });
  const json = (schema, extra = {}) => ({ content: { 'application/json': { schema, ...extra } } });
  const examples = codes => ({ examples: Object.fromEntries(codes.map(code => [code, { value: { success: false, code, message: code } }])) });
  const schemas = spec.components.schemas;
  const noStore = { 'Cache-Control': { description: '사용자별 응답 캐시 방지', schema: { type: 'string', enum: ['no-store'] } } };

  schemas.ApiError = {
    type: 'object', required: ['success', 'code', 'message'],
    properties: { success: { type: 'boolean', enum: [false] }, code: { type: 'string' }, message: { type: 'string' } },
  };

  // ── Auth (routes/authRoutes.js, services/authService.js, config/auth.js, app.js error handler)
  const userId = { type: 'string', pattern: '^[1-9][0-9]*$', description: '내부 사용자 BIGINT ID의 10진 문자열' };
  schemas.User.properties.id = { ...userId };
  schemas.User.example = { id: '1', nickname: 'litcut', profileImageUrl: 'https://cdn.example.com/profile.png' };
  schemas.Tokens.example = { accessToken: '<access-token>', refreshToken: '<refresh-token>', tokenType: 'Bearer',
    expiresIn: 900, user: schemas.User.example };
  schemas.User.properties.profileImageUrl.example = 'https://cdn.example.com/profile.png';
  schemas.Me.properties.user.properties.profileImageUrl.description = '사용자 설정 또는 동의받은 소셜 이미지의 HTTPS URL. 이미지가 없으면 null입니다.';
  schemas.Me.properties.user.properties.id = { ...userId };
  // profileUser() always emits every field; missing values are null, never omitted.
  schemas.Me.properties.user.required = ['id', 'nickname', 'email', 'name', 'birthDate', 'gender', 'profileImageUrl'];
  schemas.Refresh.properties.refreshToken.pattern = '^[A-Za-z0-9_-]{43}$';
  for (const [path, item] of Object.entries(spec.paths)) {
    if (!path.startsWith('/api/auth/')) continue;
    for (const op of Object.values(item)) {
      op.responses['500'] ||= { description: 'INTERNAL_SERVER_ERROR: 내부 처리 오류', ...json(ref('AuthError'), examples(['INTERNAL_SERVER_ERROR'])) };
      op.responses['503'] = { description: 'AUTH_NOT_CONFIGURED / AUTH_CONFIG_INVALID. 소셜 로그인은 SOCIAL_NOT_CONFIGURED / SOCIAL_PROVIDER_UNAVAILABLE 가능', ...json(ref('AuthError'), examples(['AUTH_NOT_CONFIGURED', 'AUTH_CONFIG_INVALID'])) };
      for (const status of ['200', '201']) if (op.responses[status]) op.responses[status].headers = { ...noStore };
    }
  }
  spec.paths['/api/auth/social/kakao'].post.description = '카카오 SDK accessToken을 서버에서 검증합니다. 연결된 활성 회원은 Tokens, 미가입 카카오 계정은 requiresSignup=true와 일회용 socialSignupToken을 반환합니다. 클라이언트 userId로 로그인하지 않습니다. 온보딩 상태는 이 응답에 포함되지 않으며 로그인 후 GET /api/onboarding으로 조회합니다.';
  // Google sign-in (services/social/providerVerifier.js, docs/FRONT_GOOGLE_LOGIN.md).
  schemas.EmailConflict = {
    type: 'object', required: ['success', 'code', 'message', 'existingLoginMethods'],
    properties: {
      success: { type: 'boolean', enum: [false] },
      code: { type: 'string', enum: ['EMAIL_ALREADY_REGISTERED'] },
      message: { type: 'string' },
      existingLoginMethods: { type: 'array', items: { type: 'string', enum: ['KAKAO', 'NAVER', 'GOOGLE', 'EMAIL', 'PHONE'] }, description: '그 이메일을 쓰는 기존 계정의 로그인 방식. 이 방식으로 로그인하도록 안내합니다' },
    },
    example: { success: false, code: 'EMAIL_ALREADY_REGISTERED', message: 'EMAIL_ALREADY_REGISTERED', existingLoginMethods: ['KAKAO'] },
  };
  const naverLogin = spec.paths['/api/auth/social/naver'].post;
  for (const path of ['/api/auth/social/kakao', '/api/auth/social/naver']) {
    spec.paths[path].post.responses['200'].description = '기존 계정은 Tokens(user.profileImageUrl 포함), 신규 제공사 ID는 SocialPending을 반환합니다.';
  }
  naverLogin.description = '네이버 로그인 SDK가 준 accessToken을 서버에서 네이버 프로필 API(/v1/nid/me)로 검증합니다. 회원 식별은 네이버가 애플리케이션마다 따로 발급하는 response.id입니다. 네이버 프로필 이메일(제공 정보 「이메일 주소」)을 계정 이메일로 씁니다. 연결된 활성 회원은 Tokens, 처음이면 requiresSignup=true와 socialSignupToken(이후 POST /api/auth/social/signup, 카카오와 같은 흐름). 새 네이버 계정의 이메일을 다른 활성 회원이 이미 쓰면 구글과 같이 409 EMAIL_ALREADY_REGISTERED와 existingLoginMethods를 반환합니다(자동 연결 없음).';
  naverLogin.responses['409'] = { description: 'EMAIL_ALREADY_REGISTERED: 네이버 이메일을 다른 활성 회원이 사용 중. existingLoginMethods로 로그인 후 계정 연결 안내', ...json(ref('EmailConflict')) };
  naverLogin.responses['401'] = { description: 'INVALID_SOCIAL_CREDENTIAL: 토큰 무효·만료(네이버 401 resultcode 024), 결과 코드 이상, accessToken 형식 오류', ...json(ref('AuthError'), examples(['INVALID_SOCIAL_CREDENTIAL'])) };
  naverLogin.responses['503'] = { description: 'SOCIAL_NOT_CONFIGURED(서버에 NAVER_CLIENT_ID 없음) / SOCIAL_PROVIDER_UNAVAILABLE(네이버 5xx·네트워크·시간 초과). 잠시 후 다시 시도', ...json(ref('AuthError'), examples(['SOCIAL_NOT_CONFIGURED', 'SOCIAL_PROVIDER_UNAVAILABLE'])) };
  // Email sign-in (services/authService.js email*, docs/FRONT_EMAIL_LOGIN.md).
  schemas.LoginLocked = {
    type: 'object', required: ['success', 'code', 'message', 'retryAfterSeconds'],
    properties: { success: { type: 'boolean', enum: [false] }, code: { type: 'string', enum: ['LOGIN_LOCKED'] }, message: { type: 'string' }, retryAfterSeconds: { type: 'integer', description: '잠금이 풀릴 때까지 남은 초' } },
    example: { success: false, code: 'LOGIN_LOCKED', message: 'LOGIN_LOCKED', retryAfterSeconds: 540 },
  };
  const emailOp = (path) => spec.paths[`/api/auth/email${path}`].post;
  const mailError = { description: 'MAIL_NOT_CONFIGURED(메일 발송 수단 없음: AUTH_MAIL_PROVIDER=smtp와 SMTP_HOST·SMTP_PORT·SMTP_USER·SMTP_PASS가 모두 있어야 함) / MAIL_DELIVERY_FAILED(SMTP 로그인 실패·10초 타임아웃·연결 실패·거부. 인증번호는 저장되지 않으며 다시 요청 가능) / MAIL_DAILY_LIMIT_REACHED(서버 하루 발송 한도 AUTH_MAIL_DAILY_LIMIT, 기본 400. 다음 날 다시) / AUTH_NOT_CONFIGURED / AUTH_CONFIG_INVALID', ...json(ref('AuthError'), examples(['MAIL_NOT_CONFIGURED', 'MAIL_DELIVERY_FAILED', 'MAIL_DAILY_LIMIT_REACHED'])) };
  for (const path of ['/signup/send-code', '/password/send-code']) {
    const op = emailOp(path);
    op.responses['400'] = { description: 'INVALID_EMAIL', ...json(ref('AuthError'), examples(['INVALID_EMAIL'])) };
    op.responses['429'] = { description: 'OTP_RESEND_LIMITED(같은 이메일·목적 재발송 간격 AUTH_OTP_RESEND_SECONDS, 기본 60초) / RATE_LIMITED(같은 이메일·목적 시간당 5회, 또는 같은 이메일 하루 AUTH_EMAIL_DAILY_SEND_LIMIT회, 기본 10회, 가입·재설정 합산, 또는 같은 IP 요청 과다)', ...json(ref('AuthError'), examples(['OTP_RESEND_LIMITED', 'RATE_LIMITED'])) };
    op.responses['503'] = mailError;
  }
  emailOp('/signup/send-code').description = '이메일로 6자리 인증번호를 보냅니다. 응답은 가입 여부와 관계없이 같습니다(이미 가입된 이메일은 인증번호 확인 단계에서 409). 재발송 간격 AUTH_OTP_RESEND_SECONDS, 유효 시간은 응답 expiresIn(초).';
  emailOp('/password/send-code').description = '비밀번호 재설정 인증번호를 보냅니다. 이메일로 가입한 계정(비밀번호 있음)일 때만 실제로 발송하고, 응답은 항상 같습니다.';
  for (const path of ['/signup/verify-code', '/password/verify-code']) {
    emailOp(path).responses['400'] = { description: 'INVALID_EMAIL / INVALID_CODE / INVALID_OR_EXPIRED_CODE(틀림·만료·시도 초과)', ...json(ref('AuthError'), examples(['INVALID_CODE', 'INVALID_OR_EXPIRED_CODE'])) };
  }
  emailOp('/signup/verify-code').description = '인증번호를 확인하고 가입용 verificationToken을 줍니다. 그 이메일을 이미 다른 활성 회원이 쓰면(소셜 가입 포함) 409 EMAIL_ALREADY_REGISTERED와 existingLoginMethods.';
  emailOp('/signup/verify-code').responses['409'] = { description: 'EMAIL_ALREADY_REGISTERED: 이미 가입된 이메일. existingLoginMethods로 안내', ...json(ref('EmailConflict')) };
  emailOp('/password/verify-code').description = '인증번호를 확인하고 재설정용 verificationToken을 줍니다.';
  emailOp('/signup').description = 'verificationToken(가입용), password, passwordConfirm, nickname으로 가입합니다(201 Tokens, 이메일 인증 완료 상태). name/birthDate/gender는 선택.';
  emailOp('/signup').responses['400'] = { description: 'INVALID_PASSWORD / PASSWORD_MISMATCH / INVALID_NICKNAME / INVALID_NAME / INVALID_BIRTH_DATE / INVALID_GENDER', ...json(ref('AuthError'), examples(['INVALID_PASSWORD', 'PASSWORD_MISMATCH', 'INVALID_NICKNAME', 'INVALID_NAME', 'INVALID_BIRTH_DATE', 'INVALID_GENDER'])) };
  emailOp('/signup').responses['403'] = { description: 'EMAIL_VERIFICATION_REQUIRED: verificationToken 만료·사용됨·용도 다름', ...json(ref('AuthError'), examples(['EMAIL_VERIFICATION_REQUIRED'])) };
  emailOp('/signup').responses['409'] = { description: 'NICKNAME_UNAVAILABLE, EMAIL_ALREADY_REGISTERED(existingLoginMethods 포함) 또는 ACCOUNT_CONFLICT(저장 중 중복)', ...json({ oneOf: [ref('AuthError'), ref('EmailConflict')] }) };
  emailOp('/login').description = '이메일로 가입한 계정의 로그인. 이메일·비밀번호가 틀리면(가입되지 않은 이메일, 소셜 전용 계정 포함) 모두 401 INVALID_LOGIN. 같은 이메일로 AUTH_LOGIN_FAILURE_WINDOW_SECONDS(기본 900초) 안에 AUTH_LOGIN_MAX_FAILURES(기본 5)회 틀리면 그 창이 끝날 때까지 429 LOGIN_LOCKED. 성공하면 실패 횟수를 초기화합니다.';
  emailOp('/login').responses['401'] = { description: 'INVALID_LOGIN', ...json(ref('AuthError'), examples(['INVALID_LOGIN'])) };
  emailOp('/login').responses['429'] = { description: 'LOGIN_LOCKED(retryAfterSeconds 포함) 또는 RATE_LIMITED(IP 제한)', ...json({ oneOf: [ref('LoginLocked'), ref('AuthError')] }) };
  emailOp('/password/reset').description = '재설정용 verificationToken과 새 비밀번호로 바꿉니다. 그 계정의 모든 세션을 해지하고 로그인 실패 횟수를 초기화합니다. 응답은 항상 success=true.';
  emailOp('/password/reset').responses['400'] = { description: 'INVALID_PASSWORD / PASSWORD_MISMATCH', ...json(ref('AuthError'), examples(['INVALID_PASSWORD', 'PASSWORD_MISMATCH'])) };
  emailOp('/password/reset').responses['403'] = { description: 'EMAIL_VERIFICATION_REQUIRED', ...json(ref('AuthError'), examples(['EMAIL_VERIFICATION_REQUIRED'])) };
  emailOp('/login').responses['400'] = { description: 'INVALID_EMAIL', ...json(ref('AuthError'), examples(['INVALID_EMAIL'])) };
  for (const path of ['/signup', '/password/reset']) {
    emailOp(path).responses['401'] = { description: 'INVALID_TOKEN: verificationToken 형식 오류', ...json(ref('AuthError'), examples(['INVALID_TOKEN'])) };
  }
  for (const path of ['/signup/verify-code', '/password/verify-code', '/signup', '/password/reset']) {
    emailOp(path).responses['429'] = { description: 'RATE_LIMITED: 같은 IP(인증번호 확인은 같은 이메일 포함) 요청 과다', ...json(ref('AuthError'), examples(['RATE_LIMITED'])) };
  }
  // authSwagger.js adds every status to every path; drop the ones these endpoints never return.
  const unusedEmailStatuses = { '/signup/send-code': [401, 403, 409], '/signup/verify-code': [401, 403], '/login': [403, 409],
    '/password/send-code': [401, 403, 409], '/password/verify-code': [401, 403, 409], '/password/reset': [409] };
  for (const [path, statuses] of Object.entries(unusedEmailStatuses)) {
    for (const status of statuses) delete emailOp(path).responses[status];
  }
  // Profile image (services/profileImageStorage.js, docs/FRONT_PROFILE_IMAGE_UPLOAD.md). After the loop above, which sets every 503.
  const imageStorageError = description => ({ description, ...json(ref('AuthError'), examples(['IMAGE_STORAGE_UNAVAILABLE', 'AUTH_NOT_CONFIGURED', 'AUTH_CONFIG_INVALID'])) });
  spec.paths['/api/auth/me/profile-image'].post.responses['503'] = imageStorageError('IMAGE_STORAGE_UNAVAILABLE(저장소 설정 없음·S3 실패·이미지 처리 모듈 로드 실패. 사진은 바뀌지 않음) / AUTH_NOT_CONFIGURED / AUTH_CONFIG_INVALID');
  const imageDeleteError = imageStorageError('IMAGE_STORAGE_UNAVAILABLE(업로드한 사진이 있는데 저장소 설정이 없음. 아무것도 바뀌지 않음) / AUTH_NOT_CONFIGURED / AUTH_CONFIG_INVALID');
  spec.paths['/api/auth/me/profile-image'].delete.responses['503'] = imageDeleteError;
  spec.paths['/api/auth/me'].patch.responses['503'] = imageDeleteError;
  const googleLogin = spec.paths['/api/auth/social/google'].post;
  googleLogin.description = 'Android Credential Manager로 받은 Google ID 토큰(idToken)을 서버에서 검증합니다: Google 공개키 서명, aud(GOOGLE_WEB_CLIENT_ID·GOOGLE_ALLOWED_AUDIENCES), iss, exp. 이메일은 email_verified=true일 때만 씁니다. 연결된 활성 회원은 Tokens, 처음이면 requiresSignup=true와 socialSignupToken(이후 POST /api/auth/social/signup, 카카오와 같은 흐름). 새 Google 계정의 확인된 이메일을 다른 활성 회원이 이미 쓰면 자동으로 연결하지 않고 409 EMAIL_ALREADY_REGISTERED와 기존 로그인 방식(existingLoginMethods)을 반환합니다.';
  googleLogin.responses['401'] = { description: 'INVALID_SOCIAL_CREDENTIAL: 서명·aud·iss·만료 검증 실패 또는 idToken 형식 오류', ...json(ref('AuthError'), examples(['INVALID_SOCIAL_CREDENTIAL'])) };
  googleLogin.responses['503'] = { description: 'SOCIAL_NOT_CONFIGURED(서버에 클라이언트 ID 없음) / SOCIAL_PROVIDER_UNAVAILABLE(Google 공개키를 받지 못함). 잠시 후 다시 시도', ...json(ref('AuthError'), examples(['SOCIAL_NOT_CONFIGURED', 'SOCIAL_PROVIDER_UNAVAILABLE'])) };
  googleLogin.responses['409'] = { description: 'EMAIL_ALREADY_REGISTERED: 확인된 이메일을 다른 활성 회원이 사용 중. existingLoginMethods로 로그인 후 계정 연결 안내', ...json(ref('EmailConflict')) };
  spec.paths['/api/auth/social/signup'].post.responses['409'] = { description: 'NICKNAME_UNAVAILABLE(닉네임 중복) 또는 EMAIL_ALREADY_REGISTERED(구글·네이버 로그인 후 가입 전에 같은 이메일이 다른 계정에 등록됨, existingLoginMethods 포함)', ...json({ oneOf: [ref('AuthError'), ref('EmailConflict')] }) };
  spec.paths['/api/auth/social/signup'].post.description = '미가입 소셜 로그인에서 받은 socialSignupToken과 nickname으로 가입합니다(201 Tokens). SMS 인증은 필수가 아닙니다. name/birthDate/gender는 선택 필드이며 null을 허용합니다. grant는 만료·일회성이고 닉네임 중복은 409 NICKNAME_UNAVAILABLE입니다. 가입 직후 온보딩 프로필이 없으므로 GET /api/onboarding은 REQUIRED입니다.';
  const refresh = spec.paths['/api/auth/token/refresh'].post;
  refresh.description = '43자 base64url refreshToken을 보내 새 accessToken/refreshToken으로 교체합니다. 이미 사용한 refreshToken을 다시 보내면 세션을 해지하고 INVALID_REFRESH_TOKEN(401)을 반환합니다. 형식 오류는 INVALID_TOKEN(401)입니다.';
  refresh.responses['401'] = { description: '토큰 형식 오류 또는 유효하지 않은 Refresh Token(INVALID_TOKEN / INVALID_REFRESH_TOKEN)', ...json(ref('AuthError'), examples(['INVALID_TOKEN', 'INVALID_REFRESH_TOKEN'])) };
  spec.paths['/api/auth/me'].get.description = 'JWT 인증 사용자 프로필만 반환합니다. user.id는 문자열이고 name/birthDate/gender/profileImageUrl은 값이 없으면 null입니다. 전화번호·이메일·온보딩 상태·비밀정보는 포함하지 않습니다. 온보딩 상태는 GET /api/onboarding으로 조회합니다.';

  // ── Onboarding (services/onboardingService.js, controllers/onboardingController.js, routes/onboardingRoutes.js)
  schemas.InternalId = {
    type: 'string', pattern: '^[1-9][0-9]{0,19}$', maxLength: 20, example: '1201',
    description: '양의 uint64 내부 DB ID를 10진 문자열로 전달합니다(최댓값 18446744073709551615). 숫자형, 0, 선행 0, 범위 초과는 400입니다. TMDB ID가 아닙니다.',
  };
  const prefs = schemas.OnboardingPreferences;
  for (const name of ['interestedContentIds', 'genreIds', 'ottIds']) prefs.properties[name].items = ref('InternalId');
  prefs.description = '5개 필드를 모두 보내 전체 교체합니다. 각 배열은 비어 있으면 안 되며 중복을 허용하지 않습니다. options API가 반환한 내부 ID와 분위기 코드를 사용합니다. userId 및 추가 필드는 거부합니다.';
  const object = (properties, required = Object.keys(properties)) => ({ type: 'object', required, properties });
  schemas.OnboardingPendingResponse = object({
    success: { type: 'boolean', enum: [true] },
    status: { type: 'string', enum: ['REQUIRED', 'LEGACY_SKIPPED'] },
    preferences: { type: 'object', nullable: true, enum: [null], description: '미완료·기존 사용자 면제 상태에서는 null입니다. completedAt 필드는 생략됩니다.' },
  });
  schemas.OnboardingCompletedResponse = object({
    success: { type: 'boolean', enum: [true] },
    status: { type: 'string', enum: ['COMPLETED'] },
    completedAt: { type: 'string', format: 'date-time', nullable: true, description: '최초 완료 시각(UTC). 다시 저장해도 유지합니다.' },
    preferences: ref('OnboardingPreferences'),
  });
  schemas.OnboardingStateResponse = {
    description: 'REQUIRED: 신규·프로필 없음. COMPLETED: 저장 완료. LEGACY_SKIPPED: 기존 사용자 면제. 앱은 REQUIRED일 때만 초기 온보딩을 표시합니다.',
    oneOf: [ref('OnboardingPendingResponse'), ref('OnboardingCompletedResponse')],
  };
  schemas.OnboardingNamedOption = object({ id: ref('InternalId'), name: { type: 'string' }, displayName: { type: 'string' } });
  schemas.OnboardingContentTypeOption = object({ code: { type: 'string', enum: ['MOVIE', 'DRAMA', 'BOTH'] }, displayName: { type: 'string' } });
  schemas.OnboardingMoodOption = object({ code: structuredClone(prefs.properties.moodCodes.items), displayName: { type: 'string' } });
  schemas.OnboardingContentOption = object({
    contentId: ref('InternalId'), title: { type: 'string' }, contentType: { type: 'string', enum: ['MOVIE', 'DRAMA'] },
    releaseYear: { type: 'integer', nullable: true }, posterUrl: { type: 'string', nullable: true },
  });
  schemas.OnboardingContentPage = object({
    contents: { type: 'array', items: ref('OnboardingContentOption') },
    page: { type: 'integer', minimum: 0, maximum: 1000000 }, size: { type: 'integer', minimum: 1, maximum: 50 },
    totalElements: { type: 'integer', minimum: 0 }, totalPages: { type: 'integer', minimum: 0 }, hasNext: { type: 'boolean' },
  });
  schemas.OnboardingOptionsResponse = object({
    success: { type: 'boolean', enum: [true] },
    options: object({
      preferredContentTypes: { type: 'array', items: ref('OnboardingContentTypeOption') },
      genres: { type: 'array', items: ref('OnboardingNamedOption') },
      moodCodes: { type: 'array', items: ref('OnboardingMoodOption') },
      ottProviders: { type: 'array', items: ref('OnboardingNamedOption') },
      interestedContents: ref('OnboardingContentPage'),
    }),
  });
  const onboardingError = (description, codes) => ({ description, ...json(ref('ApiError'), examples(codes)) });
  const operationIds = { '/api/onboarding': { get: 'getOnboardingState', put: 'replaceOnboardingPreferences' }, '/api/onboarding/options': { get: 'getOnboardingOptions' } };
  for (const [path, item] of Object.entries(operationIds)) {
    for (const [method, operationId] of Object.entries(item)) {
      const op = spec.paths[path][method];
      op.operationId = operationId;
      op.description = 'Authorization: Bearer <accessToken> 필수. 사용자는 검증된 JWT로만 식별하며 userId를 보내지 않습니다.';
      op.responses['200'].headers = { ...noStore };
      op.responses['401'] = onboardingError('인증 헤더 누락·형식 오류, 만료·변조 토큰, 해지된 세션, 비활성 사용자', ['AUTHENTICATION_REQUIRED', 'INVALID_ACCESS_TOKEN']);
      op.responses['500'] = { description: '온보딩 처리·DB 오류. 내부 상세는 반환하지 않습니다.', ...json(ref('ApiError'), { examples: { INTERNAL_ERROR: { value: { success: false, code: 'INTERNAL_ERROR', message: 'Request could not be completed.' } } } }) };
      op.responses['503'] = onboardingError('인증 서버 설정 누락 또는 잘못된 설정', ['AUTH_NOT_CONFIGURED', 'AUTH_CONFIG_INVALID']);
    }
  }
  const put = spec.paths['/api/onboarding'].put;
  put.description += ' 전체 교체이며 같은 요청을 다시 보내도 안전합니다. 이미 완료한 사용자는 최초 완료 시각을 유지합니다.';
  put.responses['400'] = {
    description: 'INVALID_REQUEST: 누락·추가 필드, 빈 배열, 중복, 잘못된 타입·값, 개수 초과(작품 50·장르 20·분위기 12·OTT 20). UNKNOWN_REFERENCE_ID: 없거나 삭제된 작품·장르·OTT 또는 비활성 분위기. INVALID_JSON: JSON 구문 오류(전역 body parser).',
    ...json(ref('ApiError'), { examples: {
      INVALID_REQUEST: { value: { success: false, code: 'INVALID_REQUEST', message: 'INVALID_REQUEST' } },
      UNKNOWN_REFERENCE_ID: { value: { success: false, code: 'UNKNOWN_REFERENCE_ID', message: 'UNKNOWN_REFERENCE_ID' } },
      INVALID_JSON: { value: { success: false, code: 'INVALID_JSON', message: 'Request body must be valid JSON.' } },
    } }),
  };
  put.responses['413'] = { description: 'JSON 본문 크기 제한 초과(전역 body parser)', ...json(ref('ApiError'), { examples: { PAYLOAD_TOO_LARGE: { value: { success: false, code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' } } } }) };
  const options = spec.paths['/api/onboarding/options'].get;
  options.description += ' 장르·OTT·분위기·작품은 현재 DB 옵션이며 빈 목록일 수 있습니다. 작품 검색은 DB만 조회하고 TMDB 저장을 일으키지 않습니다. 알 수 없는 query 키는 400입니다. 장르·OTT는 이름순으로 정렬됩니다.';
  options.parameters.find(p => p.name === 'page').schema.maximum = 1000000;
  options.parameters.find(p => p.name === 'contentQuery').description = '앞뒤 공백을 제거한 검색어, 최대 100자. 생략하거나 빈 문자열이면 검색어 제한 없음.';
  const contentType = options.parameters.find(p => p.name === 'contentType');
  contentType.schema.enum = ['MOVIE', 'DRAMA', ''];
  contentType.description = '생략하거나 빈 문자열이면 영화·드라마 전체. BOTH는 이 필터에서 허용하지 않습니다.';
  options.responses['400'] = onboardingError('알 수 없는 query 키, 잘못된 필터·페이지·크기', ['INVALID_REQUEST']);

  // ── Content search (controllers/contentController.js getContents / findContentsFromDb)
  const search = spec.paths['/api/contents'].get;
  // sort=rating vote floor (controllers/contentController.js RATING_MIN_VOTE_COUNT, needs content.vote_count)
  const sortParam = search.parameters.find((parameter) => parameter.name === 'sort');
  sortParam.description += '. rating은 TMDB 투표 수 50표 이상인 작품만 포함합니다(투표 수를 모르는 작품 제외, content.vote_count 컬럼 적용 후). 다른 정렬과 검색어 조회에는 영향이 없습니다.';
  search.description = 'DB 검색 및 장르·OTT 이름 필터. keyword가 query보다 우선합니다. DB 결과가 없으면 TMDB 검색 결과를 저장하고 같은 필터로 DB를 다시 조회합니다(source=TMDB_SAVED_TO_DB, upstream에 TMDB 총계). totalElements는 필터를 적용한 DB 콘텐츠 수입니다. genre·platform은 이름 조건이며 온보딩 genreIds/ottIds 필터가 아닙니다.';
  search.parameters.push(
    { name: 'keyword', in: 'query', description: 'query의 별칭. 둘 다 있으면 keyword 우선.', schema: { type: 'string' } },
    { name: 'releaseYear', in: 'query', schema: { type: 'integer', minimum: 1900, maximum: 2155 } },
  );
  search.parameters.find(p => p.name === 'size').schema.maximum = 50;
  const result = search.responses['200'].content['application/json'].schema.properties;
  delete result.success; // getContents responds without a success wrapper
  Object.assign(result, {
    totalPages: { type: 'integer' }, hasNext: { type: 'boolean' },
    sort: { type: 'string', enum: ['latest', 'title', 'popularity', 'rating', 'releaseYear'] },
    filters: { type: 'object', properties: { query: { type: 'string', nullable: true }, contentType: { type: 'string', nullable: true }, releaseYear: { type: 'integer', nullable: true }, genre: { type: 'string', nullable: true }, platform: { type: 'string', nullable: true } } },
    source: { type: 'string', enum: ['DB', 'TMDB_SAVED_TO_DB'] },
    upstream: { type: 'object', description: 'source=TMDB_SAVED_TO_DB일 때만', properties: { totalElements: { type: 'integer' }, totalPages: { type: 'integer' } } },
  });
  search.responses['400'] = { description: '페이지·크기·필터·정렬 값 오류(INVALID_PAGE / INVALID_SIZE / INVALID_FILTER / INVALID_SORT)', ...json(ref('ApiError'), examples(['INVALID_PAGE', 'INVALID_SIZE', 'INVALID_FILTER', 'INVALID_SORT'])) };
  search.responses['500'] = { description: '콘텐츠 목록 조회 실패(CONTENT_LOOKUP_ERROR)', ...json(ref('ApiError'), examples(['CONTENT_LOOKUP_ERROR'])) };

  // ── Home (controllers/contentController.js getHomeView, services/homeService.js)
  const home = spec.paths['/api/home'].get;
  // user.user_id comes from the DB driver (number); without a user row the token ID string is echoed.
  home.responses['200'].content['application/json'].schema.properties.data.properties.user.properties.userId = {
    oneOf: [{ type: 'integer', minimum: 1 }, { type: 'string', pattern: '^[1-9][0-9]*$' }],
    description: '사용자 행이 있으면 DB의 정수 ID, 없으면 토큰의 사용자 ID 문자열',
  };
  // Home cold start (services/homeService.js tiers, services/koreanPopularContents.js)
  schemas.HomeRecommendationSection = {
    type: 'object',
    required: ['source', 'sources', 'origins', 'count', 'limit'],
    description: '섹션을 어떤 기준으로 채웠는지. 줄별 안내 문구를 고를 때 씁니다.',
    properties: {
      source: { ...ref('HomeRecommendationSource'), description: 'recommendationSources와 같은 값(첫 항목 출처, 비면 EMPTY)' },
      sources: { type: 'array', items: { type: 'string', enum: ['RECORD', 'INTERESTED_SIMILAR', 'ONBOARDING_PREFERENCE', 'POPULAR_FALLBACK', 'ALGORITHM'] }, description: '섹션에 들어간 출처를 채운 순서대로(중복 없음). 비면 []' },
      origins: {
        type: 'array',
        items: { type: 'string', enum: ['RECORD', 'INTERESTED_SIMILAR', 'ONBOARDING', 'TMDB_KR_POPULAR', 'DB_POPULAR'] },
        description: '실제로 항목을 채운 단계(순서대로). INTERESTED_SIMILAR=좋아한 작품과 비슷한 작품, TMDB_KR_POPULAR=TMDB 국내 인기작, DB_POPULAR=TMDB 실패·부족 시 DB 인기순. 비면 []',
      },
      count: { type: 'integer', minimum: 0, maximum: 10 },
      limit: { type: 'integer', example: 10, description: '섹션 최대 개수' },
    },
    example: { source: 'ONBOARDING_PREFERENCE', sources: ['ONBOARDING_PREFERENCE', 'POPULAR_FALLBACK'], origins: ['ONBOARDING', 'TMDB_KR_POPULAR'], count: 10, limit: 10 },
  };
  const homeData = home.responses['200'].content['application/json'].schema.properties.data.properties;
  homeData.recommendationSections = {
    type: 'object',
    description: '섹션별 채움 정보(추가 필드)',
    properties: { recommendedMovies: ref('HomeRecommendationSection'), recommendedDramas: ref('HomeRecommendationSection') },
  };
  for (const example of Object.values(home.responses['200'].content['application/json'].examples)) {
    const data = example.value.data;
    const section = (items) => ({
      source: items.length ? items[0].recommendationSource : 'EMPTY',
      sources: [...new Set(items.map((item) => item.recommendationSource))],
      origins: items.length ? [items[0].recommendationSource === 'ONBOARDING_PREFERENCE' ? 'ONBOARDING' : 'TMDB_KR_POPULAR'] : [],
      count: items.length,
      limit: 10,
    });
    data.recommendationSections = { recommendedMovies: section(data.recommendedMovies), recommendedDramas: section(data.recommendedDramas) };
  }
  home.responses['500'] = { description: '예기치 않은 내부 오류(HOME_LOOKUP_ERROR). 추천·최근 기록·온보딩 조회 실패는 500이 아니라 격리되어 200으로 응답합니다.', ...json(ref('ApiError'), examples(['HOME_LOOKUP_ERROR'])) };
  // Home rows (services/homeRows.js, services/homeCommonRows.js, config/recommendationCopy.json)
  home.parameters = [...(home.parameters || []), {
    name: 'layout', in: 'query', required: false, schema: { type: 'string', enum: ['rows'] },
    description: 'rows면 기존 필드에 rows(홈 5줄)를 추가합니다. 없거나 다른 값이면 기존 응답 그대로입니다.',
  }, {
    name: 'prevTitleIds', in: 'query', required: false, schema: { type: 'string', example: 'home.popular.1,home.onAir.1' },
    description: '직전 응답에서 표시한 titleId들(쉼표 구분, 선택). 다른 후보 문구가 있으면 이 문구는 고르지 않습니다. 형식이 맞지 않는 값은 무시하며(400 아님) 최대 30개까지 씁니다.',
  }];
  schemas.HomeRowItem = {
    type: 'object',
    description: '카드. recommendedMovies 항목과 같은 필드에서 recommendationSource만 없습니다.',
    required: ['contentId', 'title', 'contentType', 'detailPath', 'reason'],
    properties: {
      contentId: { type: 'integer', description: '내부 content_id' },
      title: { type: 'string' },
      posterUrl: { type: 'string', nullable: true },
      contentType: { type: 'string', enum: ['MOVIE', 'DRAMA'] },
      releaseYear: { type: 'integer', nullable: true },
      genre: { type: 'string', nullable: true },
      genres: { type: 'string', nullable: true },
      detailPath: { type: 'string', example: '/api/contents/DRAMA/31/detail' },
      tmdbId: { type: 'integer', nullable: true },
      releaseDate: { type: 'string', nullable: true },
      overview: { type: 'string', nullable: true },
      popularity: { type: 'number', nullable: true },
      voteAverage: { type: 'number', nullable: true },
      reason: { type: 'string', nullable: true, description: '카드별 추천 이유. 홈 줄은 현재 모두 null' },
    },
  };
  schemas.HomeRow = {
    type: 'object',
    required: ['key', 'title', 'titleId', 'status', 'anchor', 'items'],
    description: '홈 한 줄. status가 OK가 아니면 앱은 줄을 숨깁니다.',
    properties: {
      key: { type: 'string', enum: ['POPULAR', 'NOW_PLAYING', 'ON_AIR', 'ONBOARDING_GENRE', 'INTERESTED_SIMILAR'], description: 'POPULAR·ON_AIR는 한국 작품을 먼저 채우고 모자라면 나머지로 채웁니다. 1~3줄은 모든 사용자 공통. ONBOARDING_GENRE에서 로맨스 드라마는 TMDB TV에 Romance 장르가 없어 로맨스 키워드로 찾습니다(한국 작품 우선)' },
      title: { type: 'string', nullable: true, description: '서버 설정 문구. 개인 줄이 OK가 아니면 null' },
      titleId: { type: 'string', nullable: true, description: '사용한 문구 ID. 키에 문구 후보가 여러 개면 요청마다 무작위로 하나를 고른다(prevTitleIds에 있는 문구는 다른 후보가 남아 있으면 제외). 앱은 title을 그대로 표시하고, 다음 요청의 prevTitleIds로 돌려준다' },
      status: { type: 'string', enum: ['OK', 'ONBOARDING_REQUIRED', 'EMPTY', 'ERROR'] },
      anchor: {
        type: 'object', nullable: true, description: 'INTERESTED_SIMILAR의 근거 작품',
        properties: { contentId: { type: 'integer' }, title: { type: 'string' } },
      },
      items: { type: 'array', maxItems: 10, items: ref('HomeRowItem'), description: '후보 최대 20개 중 요청마다 무작위 10개(원래 순서 유지). 후보가 10개 이하면 전부. 2026-11-21 이전에는 10개 중 5개' },
    },
    example: {
      key: 'INTERESTED_SIMILAR', title: '〈사랑의 불시착〉을 좋아한다면, 이 작품도', titleId: 'home.interestedSimilar.1', status: 'OK',
      anchor: { contentId: 30, title: '사랑의 불시착' }, items: [],
    },
  };
  homeData.rows = { type: 'array', items: ref('HomeRow'), description: 'layout=rows일 때만 포함. POPULAR, NOW_PLAYING, ON_AIR, ONBOARDING_GENRE, INTERESTED_SIMILAR 순서 고정' };

  // ── Explore tab (controllers/contentController.js getExploreView, services/exploreService.js)
  schemas.ExploreItem = {
    allOf: [ref('HomeRowItem'), {
      type: 'object',
      required: ['ottStatus', 'ottNames'],
      properties: {
        reason: { type: 'string', nullable: true, description: 'ONBOARDING_GENRE=작품 장르(키워드로 찾은 로맨스 드라마는 "로맨스"), RECORD_PEOPLE="류승룡 출연", RECORD_STORY="#키워드" 최대 3개, RECORD_GENRE="스릴러 · 액션", RECORD_EMOTION=null' },
        ottStatus: { type: 'string', nullable: true, enum: ['AVAILABLE', 'UNKNOWN', null], description: 'AVAILABLE=사용자 OTT에서 시청 가능, UNKNOWN=확인 실패(3개 미만일 때만 보충, 배지 표시). OTT 필터 미적용이면 null' },
        ottNames: { type: 'array', items: { type: 'string' }, description: '사용자 OTT 중 볼 수 있는 곳. 확인 경로에 따라 AVAILABLE이어도 []일 수 있음' },
      },
    }],
  };
  schemas.ExploreSection = {
    type: 'object',
    required: ['key', 'title', 'titleId', 'status', 'anchor', 'items', 'emptyMessage'],
    properties: {
      key: { type: 'string', enum: ['ONBOARDING_GENRE', 'RECORD_PEOPLE', 'RECORD_STORY', 'RECORD_GENRE', 'RECORD_EMOTION'] },
      title: { type: 'string', nullable: true, description: '서버 설정 문구. OK가 아니면 null' },
      titleId: { type: 'string', nullable: true, description: '사용한 문구 ID. 키에 문구 후보가 여러 개면 요청마다 무작위로 하나를 고른다(prevTitleIds에 있는 문구는 다른 후보가 남아 있으면 제외). 앱은 title을 그대로 표시하고, 다음 요청의 prevTitleIds로 돌려준다' },
      status: {
        type: 'string', enum: ['OK', 'RECORD_REQUIRED', 'ONBOARDING_REQUIRED', 'INSUFFICIENT', 'EMPTY', 'ERROR'],
        description: 'RECORD_REQUIRED는 emptyMessage를 엠티뷰로 표시합니다. 나머지 OK가 아닌 상태는 섹션을 숨깁니다.',
      },
      anchor: { type: 'object', nullable: true, description: '기록 기반 섹션의 근거 작품', properties: { contentId: { type: 'integer' }, title: { type: 'string' } } },
      items: { type: 'array', maxItems: 10, items: ref('ExploreItem'), description: '후보 최대 20개 중 요청마다 무작위 10개(원래 순서 유지). 후보가 10개 이하면 전부. 2026-11-21 이전에는 10개 중 5개. 홈 줄도 같음' },
      emptyMessage: { type: 'string', nullable: true, example: '작품을 기록하면 예솔님만을 위한 추천이 열려요' },
    },
  };
  spec.paths['/api/recommendations/explore'] = {
    get: {
      tags: ['홈'],
      summary: '추천 탭(나를 위한 추천) 조회',
      description: [
        'JWT 사용자의 추천 탭 5개 섹션을 순서대로 반환합니다: ONBOARDING_GENRE(온보딩 장르), RECORD_PEOPLE(기록 작품 출연진), RECORD_STORY(줄거리·키워드 유사), RECORD_GENRE(장르 유사), RECORD_EMOTION(기록 감정).',
        '모든 섹션은 기록·상태·좋아요가 있는 작품, 온보딩 관심 작품, 앞 섹션에 나온 작품을 제외하고, 온보딩에서 고른 OTT에서 볼 수 있는 작품만 담습니다. 홈(layout=rows)에 방금 나온 작품은 빼도 3개 이상 남을 때만 뺍니다.',
        '기록이 없으면 RECORD_* 섹션은 items=[], status=RECORD_REQUIRED, emptyMessage를 내립니다. 섹션 하나가 실패해도 나머지는 200으로 응답합니다.',
        'RECORD_PEOPLE·RECORD_STORY·RECORD_GENRE는 TF-IDF 연결 전까지 EMPTY입니다.',
      ].join('\n\n'),
      security: [{ bearerAuth: [] }],
      'x-access-policy': 'AUTH_REQUIRED',
      parameters: [{
        name: 'prevTitleIds', in: 'query', required: false, schema: { type: 'string', example: 'explore.header.1,explore.recordStory.1' },
        description: '직전 응답에서 표시한 titleId들(쉼표 구분, 선택). 다른 후보 문구가 있으면 이 문구는 고르지 않습니다. 형식이 맞지 않는 값은 무시하며(400 아님) 최대 30개까지 씁니다.',
      }],
      responses: {
        200: { description: '추천 탭 조회 성공', ...json({
          type: 'object',
          required: ['success', 'data'],
          properties: {
            success: { type: 'boolean', enum: [true] },
            data: {
              type: 'object',
              required: ['header', 'recordStatus', 'sections'],
              properties: {
                header: {
                  type: 'object',
                  required: ['ottFilterApplied', 'ottNames', 'title', 'titleId'],
                  properties: {
                    ottFilterApplied: { type: 'boolean', description: 'false면 OTT를 고르지 않아 필터 없이 추천' },
                    ottNames: { type: 'array', items: { type: 'string' }, example: ['넷플릭스', '티빙'] },
                    title: { type: 'string', example: '넷플릭스, 티빙에서 바로 볼 수 있는 작품만 골랐어요' },
                    titleId: { type: 'string', description: '사용한 문구 ID. 키에 문구 후보가 여러 개면 요청마다 무작위로 하나를 고른다(prevTitleIds에 있는 문구는 다른 후보가 남아 있으면 제외). 앱은 title을 그대로 표시하고, 다음 요청의 prevTitleIds로 돌려준다' },
                  },
                },
                recordStatus: { type: 'string', enum: ['HAS_RECORDS', 'RECORD_REQUIRED', 'UNKNOWN'], description: 'UNKNOWN은 기록 조회 실패(RECORD_* 섹션 ERROR)' },
                sections: { type: 'array', items: ref('ExploreSection') },
              },
            },
          },
        }, {
          examples: {
            withRecords: {
              summary: '기록 있음(2~4번은 TF-IDF 연결 전 EMPTY)',
              value: {
                success: true,
                data: {
                  header: { ottFilterApplied: true, ottNames: ['왓챠'], title: '왓챠에서 바로 볼 수 있는 작품만 골랐어요', titleId: 'explore.header.1' },
                  recordStatus: 'HAS_RECORDS',
                  sections: [
                    {
                      key: 'RECORD_EMOTION', title: '〈더 보이즈〉에서 느낀 설렘을 다시', titleId: 'explore.recordEmotion.1', status: 'OK',
                      anchor: { contentId: 4, title: '더 보이즈' },
                      items: [{
                        contentId: 267, title: '그 시절, 우리가 좋아했던 소녀', posterUrl: null, contentType: 'MOVIE', releaseYear: 2025, genre: null, genres: null,
                        detailPath: '/api/contents/MOVIE/267/detail', tmdbId: 1290182, releaseDate: '2025-02-21', overview: null, popularity: 5.952, voteAverage: 8.4,
                        reason: null, ottStatus: 'AVAILABLE', ottNames: ['왓챠'],
                      }],
                      emptyMessage: null,
                    },
                    { key: 'RECORD_PEOPLE', title: null, titleId: null, status: 'EMPTY', anchor: null, items: [], emptyMessage: null },
                  ],
                },
              },
            },
            noRecords: {
              summary: '기록 없음',
              value: {
                success: true,
                data: {
                  header: { ottFilterApplied: false, ottNames: [], title: '예솔님을 위해 골랐어요', titleId: 'explore.headerNoOtt.1' },
                  recordStatus: 'RECORD_REQUIRED',
                  sections: [
                    { key: 'RECORD_PEOPLE', title: null, titleId: null, status: 'RECORD_REQUIRED', anchor: null, items: [], emptyMessage: '작품을 기록하면 예솔님만을 위한 추천이 열려요' },
                  ],
                },
              },
            },
          },
        }) },
        401: { description: 'Access Token이 없거나 유효하지 않음·해지됨·만료됨' },
        403: { description: '요청한 사용자 ID가 JWT 인증 사용자와 다름' },
        500: { description: '예기치 않은 내부 오류(EXPLORE_LOOKUP_ERROR)', ...json(ref('ApiError'), examples(['EXPLORE_LOOKUP_ERROR'])) },
      },
    },
  };

  // ── Genre fields (repositories/genreListSql.js): genre = representative, genres = ordered list
  const genreDescription = '대표 장르 1개(genres의 첫 항목). 내부 장르가 없으면 null';
  const genresDescription = '내부 장르 목록(쉼표 구분). 애니메이션이 있으면 맨 앞, 그다음 TMDB 장르 순서, 휴먼·드라마는 다른 장르가 없을 때만 앞에 옴. 검색·홈·추천 탭·기록 탭이 같은 순서';
  for (const name of ['ContentSummary', 'HomeContentSummary', 'HomeRowItem']) {
    const properties = schemas[name]?.properties;
    if (!properties?.genre) throw new Error(`${name}.genre missing; update latestContracts`);
    properties.genre = { ...properties.genre, example: '판타지', description: genreDescription };
    properties.genres = { ...(properties.genres || { type: 'string', nullable: true }), example: '판타지, 코미디', description: genresDescription };
  }

  // ── Onboarding genres: only genre.is_onboarding_visible = 1 (repositories/onboardingRepository.js)
  const optionsOperation = spec.paths['/api/onboarding/options'].get;
  optionsOperation.description += ' genres에는 온보딩 노출 장르만 들어갑니다(분류 전용 장르인 휴먼·드라마, 가족, 역사·시대극, 전쟁, 다큐, 음악은 제외). 마이페이지 장르 선택도 같은 목록입니다.';
  const onboardingPut = spec.paths['/api/onboarding'].put;
  onboardingPut.responses['400'].description += ' 온보딩 비노출 장르 id도 UNKNOWN_REFERENCE_ID입니다. 이미 저장된 선호 장르는 바뀌지 않습니다.';

  // ── Onboarding liked-title list (services/onboardingService.js, services/onboardingPopularContents.js)
  const onboardingOptions = spec.paths['/api/onboarding/options'].get;
  const dbOnlySentence = '작품 검색은 DB만 조회하고 TMDB 저장을 일으키지 않습니다.';
  if (!onboardingOptions.description.includes(dbOnlySentence)) throw new Error('onboarding options description changed; update latestContracts');
  onboardingOptions.description = onboardingOptions.description.replace(dbOnlySentence,
    'contentQuery가 있으면 DB 제목 검색만 하고 TMDB 저장을 일으키지 않습니다. contentQuery가 없으면 작품 목록은 TMDB 한국 인기작 상위권에서 장르를 섞어 영화·드라마를 번갈아 고른 공통 목록(24시간 캐시, DB에 저장된 내부 contentId)이고, contentType이 있으면 그 타입만 냅니다. TMDB를 쓸 수 없으면 DB 인기순입니다. 응답 필드는 같습니다.');

  // ── Content detail (getContentPageDetail, services/tmdbClient.js, services/ottProviders.js)
  const detail = spec.paths['/api/contents/{contentType}/{contentId}/detail'].get;
  detail.description += ' OTT 로고는 응답 ottProviders의 name·logoUrl을 사용하며 KR 구독형 flatrate만 표시합니다. AVAILABLE은 목록 있음, EMPTY는 정보 없음, ERROR는 선택적 OTT 조회 실패입니다. EMPTY·ERROR여도 작품 상세를 표시하고 없는 플랫폼을 생성하지 않습니다. 클릭은 linkUrl(= watchUrl, 작품 검색 → OTT 홈 → TMDB/JustWatch 순)을 사용하며 null이면 비활성화합니다. 시청 제공 정보의 출처를 JustWatch로 표기해야 합니다.';
  detail.description += ' contentId는 내부 ID 조회를 우선하고 없으면 TMDB ID로 해석합니다. 응답 content.contentId는 내부 DB ID, tmdbId는 TMDB ID입니다. content.genres는 TMDB 장르 객체이며 온보딩 genreIds와 다릅니다. ottProviders는 KR flatrate만이며 대여·구매는 watchProviders에만 있습니다. TMDB 부가 데이터(등급·영상·OTT·출연진·유사작) 일부가 실패해도 상세는 200이고 해당 필드만 null/[]입니다. TMDB 상세 조회가 10초를 넘으면 502 UPSTREAM_API_ERROR입니다. 넷플릭스와 넷플릭스 광고형이 함께 있으면 ottProviders에는 넷플릭스 하나만 옵니다.';
  const detailProps = detail.responses['200'].content['application/json'].schema.properties;
  if (detailProps.myRecord) detailProps.myRecord.description = '공개 상세에서는 항상 null';
  detailProps.userState = { type: 'object', nullable: true, description: '공개 상세에서는 항상 null' };
  detail.responses['500'] = { description: 'CONTENT_DETAIL_LOOKUP_ERROR: DB 오류', ...json(ref('ApiError'), examples(['CONTENT_DETAIL_LOOKUP_ERROR'])) };
  schemas.ContentDetail.properties.tmdbId = { type: 'integer', description: 'TMDB 원본 ID' };
  if (schemas.ContentDetail.properties.posterUrl) schemas.ContentDetail.properties.posterUrl.nullable = true;
  schemas.ContentDetail.properties.genres.items = { type: 'object', properties: { id: { type: 'integer', description: 'TMDB 장르 ID(온보딩 내부 genreIds와 다름)' }, name: { type: 'string' } } };

  // ── TMDB-ID detail route (contentController.getTmdbContentPageDetail)
  const internalDetail = spec.paths['/api/contents/{contentType}/{contentId}/detail'].get;
  internalDetail.description += ' 경로의 contentId는 내부 ID를 먼저, 없으면 TMDB ID로 해석합니다. TMDB ID가 다른 작품의 내부 ID와 같을 수 있으므로 TMDB ID만 있을 때는 GET /api/contents/tmdb/{contentType}/{tmdbId}/detail을 씁니다.';
  const tmdbDetail = JSON.parse(JSON.stringify(internalDetail));
  tmdbDetail.summary = '컨텐츠 페이지 전체 데이터 조회 (TMDB ID)';
  tmdbDetail.description = '경로의 tmdbId를 항상 TMDB ID로만 해석합니다(내부 content_id로 찾지 않음). 응답은 /api/contents/{contentType}/{contentId}/detail과 같고, 필요하면 작품을 DB에 저장한 뒤 content.contentId에 내부 ID를 넣습니다. 이후 기록·찜·열람 API에는 이 내부 ID를 씁니다. 유사 콘텐츠(similarContents)의 detailPath가 이 경로입니다. 같은 숫자라도 MOVIE와 DRAMA는 다른 작품입니다.';
  tmdbDetail.parameters = [
    { name: 'contentType', in: 'path', required: true, description: '컨텐츠 유형', schema: { type: 'string', enum: ['MOVIE', 'DRAMA'], example: 'DRAMA' } },
    { name: 'tmdbId', in: 'path', required: true, description: 'TMDB 컨텐츠 ID', schema: { type: 'string', pattern: '^[1-9][0-9]*$', example: '94796' } },
  ];
  tmdbDetail.responses['400'] = { description: 'INVALID_FILTER(contentType) / INVALID_REQUEST(tmdbId 형식)', ...json(ref('ApiError'), examples(['INVALID_FILTER', 'INVALID_REQUEST'])) };
  spec.paths['/api/contents/tmdb/{contentType}/{tmdbId}/detail'] = { get: tmdbDetail };

  // ── Emotions and records (controllers/recordController.js)
  spec.paths['/api/emotions'].get.description = '감정 칩 5종 목록입니다. DB의 5개 행이 모두 있으면 DB 값을, 아니면 구현의 기본 5개를 반환합니다. 총평과 회차 기록의 emotionIds에 쓰는 ID이며 온보딩 moodCodes와 별개입니다.';
  for (const [resource, id, schema] of [
    ['scene-records', 'sceneRecordId', 'SceneRecord'],
    ['overall-reviews', 'overallReviewId', 'OverallReviewRecord'],
    ['episode-records', 'episodeRecordId', 'EpisodeRecord'],
  ]) {
    const op = spec.paths[`/api/${resource}/{${id}}`].get;
    op.responses['200'] = { description: '본인 소유의 삭제되지 않은 기록. 응답 키는 record입니다.', ...json({ type: 'object', required: ['success', 'record'], properties: { success: { type: 'boolean', enum: [true] }, record: ref(schema) } }) };
    op.responses['400'] = { description: 'INVALID_REQUEST: 기록 ID 형식 오류', ...json(ref('ApiError'), examples(['INVALID_REQUEST'])) };
    op.responses['500'] = { description: 'DB 처리 오류(DATABASE_ERROR)', ...json(ref('ApiError'), examples(['DATABASE_ERROR'])) };
  }
  const scene = spec.components.requestBodies.SceneRecord.content['application/json'].schema;
  scene.required = ['sceneTitle', 'sceneTime'];
  scene.description = 'JWT 사용자 본인의 기록. sceneTime·sceneEndTime은 초 단위 정수입니다. sceneEndTime은 선택이며 sceneTime 이상이어야 합니다.';
  for (const path of ['/api/contents/{contentId}/overall-reviews', '/api/overall-reviews/{overallReviewId}']) {
    for (const method of ['post', 'patch']) {
      const op = spec.paths[path]?.[method];
      if (!op) continue;
      op.description = `${op.description || ''} emotionIds는 서로 다른 양의 정수 배열입니다. 생성 시 생략하면 [], 수정 시 생략하면 유지, []이면 모두 해제합니다. 존재하지 않는 감정 ID는 INVALID_EMOTION_IDS(400)입니다.`.trim();
      op.responses['400'] = { description: '요청 값 또는 감정 ID 오류(INVALID_REQUEST / INVALID_EMOTION_IDS)', ...json(ref('ApiError'), examples(['INVALID_REQUEST', 'INVALID_EMOTION_IDS'])) };
    }
  }

  // ── Record deletion (controllers/recordController.js deleteOwnedRecord / deleteContentRecords)
  schemas.ArchiveState = {
    type: 'object',
    required: ['inArchive', 'archiveStatus', 'completedAt', 'overallReviewCount', 'sceneRecordCount', 'episodeRecordCount'],
    description: '이 작품의 내 기록 상태(삭제 직후, 또는 PUT archive-status 직후). GET /api/records/contents의 archiveStatus와 같은 규칙입니다: 총평이 1개 이상 있거나 completedAt이 있으면 COMPLETED, 그 밖에 명장면·회차만 있으면 IN_PROGRESS, 기록이 없으면 목록에서 빠짐(이때 completedAt도 지워짐). 마지막 총평을 지우면 총평 때문에 생긴 completedAt(총평 작성 시각부터 5초 안)도 지워져 IN_PROGRESS가 됩니다. 총평 전에 스와이프로 완료한 작품은 COMPLETED로 남습니다(2026-11-21).',
    properties: {
      inArchive: { type: 'boolean', description: 'false면 기록 탭 목록에서 이 작품을 뺍니다.' },
      archiveStatus: { type: 'string', enum: ['COMPLETED', 'IN_PROGRESS'], nullable: true, description: 'inArchive가 false면 null' },
      completedAt: { type: 'string', format: 'date-time', nullable: true, description: '총평 없이 완료한 시각 또는 첫 총평 시각(user_content_status.completed_at). 완료한 적 없거나 inArchive가 false면 null, 총평 때문에 생긴 값은 마지막 총평 삭제 때 null (2026-10-26 추가, 2026-11-21 변경)' },
      overallReviewCount: { type: 'integer', minimum: 0 },
      sceneRecordCount: { type: 'integer', minimum: 0 },
      episodeRecordCount: { type: 'integer', minimum: 0 },
    },
    example: { inArchive: true, archiveStatus: 'IN_PROGRESS', completedAt: null, overallReviewCount: 0, sceneRecordCount: 1, episodeRecordCount: 2 },
  };
  const deleteNote = '소프트 삭제(deleted_at)이며 감정 선택은 그대로 남지만 어디서도 조회되지 않습니다. 삭제와 상태 재계산은 한 트랜잭션입니다. 시청 상태·좋아요(user-state)는 바뀌지 않습니다.';
  for (const [path, id, label, image] of [
    ['/api/scene-records/{sceneRecordId}', 'sceneRecordId', '명장면', true],
    ['/api/overall-reviews/{overallReviewId}', 'overallReviewId', '총평', false],
    ['/api/episode-records/{episodeRecordId}', 'episodeRecordId', '회차 기록', false],
  ]) {
    const op = spec.paths[path].delete;
    op.description = `${op.description || ''} ${label} 1개를 삭제하고, 응답 archive에 바뀐 기록 상태를 담습니다. ${deleteNote}${image ? ' imageUrl이 서버 S3 키(scene-images/...)이면 커밋 후 파일도 지웁니다. 다른 기록이 같은 키를 쓰면 지우지 않고, 파일 삭제가 실패해도 200입니다(서버 경고 로그). 기기 사진 URI·외부 URL은 건드리지 않습니다.' : ''}`.trim();
    op.responses['200'] = {
      description: '삭제 성공',
      ...json({
        type: 'object', required: ['success', id, 'contentId', 'archive'],
        properties: { success: { type: 'boolean', enum: [true] }, [id]: { type: 'integer', example: 14 }, contentId: { type: 'integer', description: '내부 콘텐츠 ID', example: 25 }, archive: ref('ArchiveState') },
      }),
    };
    op.responses['400'] = { description: `INVALID_REQUEST: ${id} 형식 오류`, ...json(ref('ApiError'), examples(['INVALID_REQUEST'])) };
    op.responses['404'] = { description: 'NOT_FOUND: 없는 기록, 다른 사용자의 기록, 이미 삭제된 기록(모두 같은 응답)', ...json(ref('ApiError'), examples(['NOT_FOUND'])) };
    op.responses['500'] = { description: 'DB 처리 오류(DATABASE_ERROR). 전부 롤백되어 아무것도 삭제되지 않습니다.', ...json(ref('ApiError'), examples(['DATABASE_ERROR'])) };
  }
  const contentRecords = spec.paths['/api/contents/{contentId}/records'];
  contentRecords.delete = {
    tags: contentRecords.get.tags,
    summary: '작품 기록 전체 삭제(현재 앱 UI에서 미사용)',
    description: `**현재 앱 UI에서 미사용** (2026-10-21 UX: 삭제는 각 기록 상세 화면의 단건 삭제만 사용). 내 총평·명장면·회차 기록을 이 작품에 대해 모두 삭제합니다. ${deleteNote} 중간에 실패하면 전부 롤백합니다. 명장면 이미지는 단건 삭제와 같은 규칙으로 커밋 후 정리합니다. 성공하면 archive.inArchive는 항상 false입니다. userId를 보내지 않습니다(토큰 사용자와 다르면 403).`,
    security: contentRecords.get.security,
    parameters: [{ $ref: '#/components/parameters/contentId' }],
    responses: {
      200: {
        description: '삭제 성공',
        ...json({
          type: 'object', required: ['success', 'contentId', 'deletedCounts', 'archive'],
          properties: {
            success: { type: 'boolean', enum: [true] },
            contentId: { type: 'integer', example: 25 },
            deletedCounts: {
              type: 'object', required: ['overallReviewCount', 'sceneRecordCount', 'episodeRecordCount'],
              properties: { overallReviewCount: { type: 'integer' }, sceneRecordCount: { type: 'integer' }, episodeRecordCount: { type: 'integer' } },
              example: { overallReviewCount: 1, sceneRecordCount: 2, episodeRecordCount: 3 },
            },
            archive: ref('ArchiveState'),
          },
        }),
      },
      400: { description: 'INVALID_REQUEST: contentId 형식 오류', ...json(ref('ApiError'), examples(['INVALID_REQUEST'])) },
      401: { description: '인증 필요', ...json(ref('ApiError'), examples(['AUTHENTICATION_REQUIRED'])) },
      403: { description: 'FORBIDDEN: 요청 userId가 토큰 사용자와 다름', ...json(ref('ApiError'), examples(['FORBIDDEN'])) },
      404: { description: 'NOT_FOUND: 이 작품에 내 기록이 없음(이미 모두 삭제된 경우 포함)', ...json(ref('ApiError'), examples(['NOT_FOUND'])) },
      500: { description: 'DB 처리 오류(DATABASE_ERROR). 전부 롤백되어 아무것도 삭제되지 않습니다.', ...json(ref('ApiError'), examples(['DATABASE_ERROR'])) },
    },
  };

  // ── Archive completion without an overall review (controllers/recordController.js updateArchiveStatus)
  const watchStatus = spec.paths['/api/contents/{contentId}/watch-status'].put;
  spec.paths['/api/contents/{contentId}/archive-status'] = {
    put: {
      tags: watchStatus.tags,
      summary: '기록 완료/기록 중 전환(총평 없이 완료)',
      description: '기록 탭의 완료 상태를 바꿉니다(2026-10-26). completed=true: 총평 없이 COMPLETED로 바꾸고 완료 시각(completedAt)을 저장합니다. 이미 완료 시각이 있으면 그대로 둡니다. 기록(총평·명장면·회차)이 하나도 없는 작품은 기록 탭에 없으므로 409 ARCHIVE_RECORD_REQUIRED입니다. completed=false: 완료 시각을 지워 IN_PROGRESS로 돌립니다. 총평이 남아 있으면 그것만으로 COMPLETED이므로 409 OVERALL_REVIEW_EXISTS이며 아무것도 바뀌지 않습니다. 첫 총평을 작성해도 완료 시각이 채워집니다. 총평을 모두 지우면 총평 때문에 생긴 완료 시각(총평 작성 시각부터 5초 안)은 지워져 IN_PROGRESS가 되고, 총평 전에 이 API로 완료한 작품은 COMPLETED로 남습니다(2026-11-21). 작품의 기록이 모두 삭제되면 완료 시각도 지워집니다. 시청 상태(watch-status, user-state의 watchStatus)와는 별개이며 바꾸지 않습니다. 시청 상태 행이 없던 작품을 완료하면 행이 새로 생기고 그 watchStatus는 WATCHED입니다. userId를 보내지 않습니다(토큰 사용자).',
      security: watchStatus.security,
      parameters: [{ $ref: '#/components/parameters/contentId' }],
      requestBody: {
        required: true,
        ...json({ type: 'object', required: ['completed'], additionalProperties: false, properties: { completed: { type: 'boolean', description: 'true: 완료, false: 기록 중' } }, example: { completed: true } }),
      },
      responses: {
        200: {
          description: '변경 성공(같은 상태로 다시 보내도 200)',
          ...json({
            type: 'object', required: ['success', 'contentId', 'archive'],
            properties: { success: { type: 'boolean', enum: [true] }, contentId: { type: 'integer', description: '내부 콘텐츠 ID', example: 25 }, archive: ref('ArchiveState') },
            example: { success: true, contentId: 25, archive: { inArchive: true, archiveStatus: 'COMPLETED', completedAt: '2026-10-26T09:00:00.000Z', overallReviewCount: 0, sceneRecordCount: 2, episodeRecordCount: 1 } },
          }),
        },
        400: { description: 'INVALID_REQUEST: contentId 형식 오류 또는 completed가 boolean이 아님', ...json(ref('ApiError'), examples(['INVALID_REQUEST'])) },
        401: { description: '인증 필요', ...json(ref('ApiError'), examples(['AUTHENTICATION_REQUIRED'])) },
        404: { description: 'NOT_FOUND: 없는(또는 삭제된) 콘텐츠', ...json(ref('ApiError'), examples(['NOT_FOUND'])) },
        409: { description: 'ARCHIVE_RECORD_REQUIRED: 기록이 없는 작품을 완료하려 함 / OVERALL_REVIEW_EXISTS: 총평이 있는 작품을 기록 중으로 돌리려 함. 둘 다 아무것도 바뀌지 않습니다.', ...json(ref('ApiError'), examples(['ARCHIVE_RECORD_REQUIRED', 'OVERALL_REVIEW_EXISTS'])) },
        500: { description: 'DB 처리 오류(DATABASE_ERROR). 롤백되어 아무것도 바뀌지 않습니다.', ...json(ref('ApiError'), examples(['DATABASE_ERROR'])) },
      },
    },
  };
};
