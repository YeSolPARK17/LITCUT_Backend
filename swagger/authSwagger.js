const ref = name => ({ $ref:`#/components/schemas/${name}` });
const object = (properties,required=Object.keys(properties)) => ({ type:'object',properties,required,additionalProperties:false });
const string = { type:'string' };
const phone = { type:'string',pattern:'^010[0-9]{8}$',description:'숫자만 사용하는 국내 휴대전화 번호. 실제 전화번호는 예시에 사용하지 않습니다.' };
const password = { type:'string',format:'password',minLength:10,writeOnly:true,description:'영문자·숫자·특수문자를 포함한 10자 이상 문자열. UTF-8 기준 최대 72바이트입니다.' };
const token = { type:'string',writeOnly:true,description:'내부 내용을 해석하지 않고 전달하는 인증 정보. 로그에 남기지 마세요.' };
const profile = { name:string,nickname:{type:'string',maxLength:12,description:'앞뒤 공백을 제거한 1~12자(유니코드 코드포인트 기준: 한글·이모지 1개 = 1자, 서버 설정 AUTH_NICKNAME_MAX_LENGTH, 기본 12) 문자열이며 제어 문자는 허용하지 않습니다. 탈퇴 계정용 접두어인 deleted_로 시작할 수 없습니다(대소문자 구분 없음). 위반하면 400 INVALID_NICKNAME을 반환합니다(길이 초과면 응답에 maxLength). 2026-11-21 이전에는 100자.'},phone,verificationToken:token,birthDate:{type:'string',format:'date'},gender:{type:'string',enum:['MALE','FEMALE','OTHER','UNSPECIFIED']} };
const email = { type:'string',format:'email',maxLength:254,description:'앞뒤 공백 제거·소문자로 처리합니다. 형식 오류는 400 INVALID_EMAIL' };
const emailPassword = { type:'string',format:'password',minLength:8,writeOnly:true,description:'8자 이상, 영문과 숫자 포함. UTF-8 기준 최대 72바이트. 위반은 400 INVALID_PASSWORD, 확인 불일치는 400 PASSWORD_MISMATCH' };
const optionalProfile = { nickname:profile.nickname,name:{...string,nullable:true},birthDate:{...profile.birthDate,nullable:true},gender:{...profile.gender,nullable:true} };
const schemas = {
  Phone:object({phone}), VerifyPhone:object({phone,code:{type:'string',pattern:'^[0-9]{6}$',writeOnly:true}}),
  Signup:object({...profile,password,passwordConfirm:password}), Login:object({phone,password}),
  Reset:object({phone,verificationToken:token,password,passwordConfirm:password}), Refresh:object({refreshToken:token}),
  SocialAccess:object({accessToken:token}),SocialId:object({idToken:token}),
  PhoneLogin:object({phone,verificationToken:token}),
  EmailAddress:object({email}), EmailVerify:object({email,code:{type:'string',pattern:'^[0-9]{6}$',writeOnly:true}}),
  EmailLogin:object({email,password:{type:'string',format:'password',writeOnly:true}}),
  EmailReset:object({verificationToken:token,password:emailPassword,passwordConfirm:emailPassword}),
  PhoneSignup:object({...optionalProfile,phoneSignupToken:token},['nickname','phoneSignupToken']),
  SocialSignup:object({...optionalProfile,socialSignupToken:token},['nickname','socialSignupToken']),SocialLink:object({phone,verificationToken:token,socialSignupToken:token}),
  User:object({id:{type:'string'},nickname:string,profileImageUrl:{type:'string',format:'uri',nullable:true,
    description:'사용자 설정 또는 동의받은 소셜 프로필 이미지 HTTPS URL. 없으면 null이며 앱 기본 이미지를 표시합니다.'}}),
  Tokens:object({accessToken:string,refreshToken:string,tokenType:{type:'string',enum:['Bearer']},expiresIn:{type:'integer'},user:ref('User')}),
  Verification:object({verificationToken:string,expiresIn:{type:'integer'}}),
  Delivery:object({accepted:{type:'boolean'},expiresIn:{type:'integer'},resendAfter:{type:'integer'}}),
  Success:object({success:{type:'boolean'}}),Available:object({available:{type:'boolean'}}),
  SignupResult:object({user:ref('User')}),Me:object({user:object({id:{type:'string'},nickname:{type:'string'},
    email:{type:'string',nullable:true,description:'소셜 계정에서 확인된 이메일(카카오: 동의·검증된 경우, 구글: email_verified=true인 경우). 없으면 null. 수정 불가 (2026-10-21 추가)'},
    name:{type:'string',nullable:true},birthDate:{type:'string',format:'date',nullable:true},
    gender:{type:'string',enum:['MALE','FEMALE','OTHER','UNSPECIFIED'],nullable:true},
    profileImageUrl:{type:'string',format:'uri',nullable:true}},['id','nickname'])}),
  SocialPending:object({requiresSignup:{type:'boolean'},socialSignupToken:string,expiresIn:{type:'integer'},requiredFields:{type:'array',items:string}}),
  PhonePending:object({requiresSignup:{type:'boolean'},phoneSignupToken:string,expiresIn:{type:'integer'},requiredFields:{type:'array',items:string}}),
  AuthError:object({success:{type:'boolean'},code:string,message:string}),
};
const paths = {};
const add = (path,summary,request,response,secured=false,created=false) => {
  paths[`/api/auth${path}`] = { post:{ tags:['인증·회원'],summary,
    ...(secured?{security:[{bearerAuth:[]}]}:{}),
    ...(request?{requestBody:{required:true,content:{'application/json':{schema:ref(request)}}}}:{}),
    responses:{ [created?201:200]:{description:'요청 처리 성공',content:{'application/json':{schema:typeof response==='string'?ref(response):response}}},
      ...Object.fromEntries([400,401,403,409,429,503].map(status=>[status,{description:status===429?'요청 횟수 제한 초과':'요청 거부',content:{'application/json':{schema:ref('AuthError')}}}])) },
  } };
};
add('/phone/send-code','휴대전화 인증번호 발송','Phone','Delivery');
add('/phone/verify-code','휴대전화 인증번호 확인','VerifyPhone','Verification');
add('/phone/login','휴대전화 인증 로그인 및 신규 회원 가입 안내','PhoneLogin',{oneOf:[ref('Tokens'),ref('PhonePending')]});
add('/phone/signup','휴대전화 인증 회원가입 완료','PhoneSignup','Tokens',false,true);
add('/signup','회원가입','Signup','SignupResult',false,true);
add('/login','로그인','Login','Tokens');
add('/token/refresh','토큰 재발급 및 교체(재사용 시 세션 해지)','Refresh','Tokens');
add('/logout','로그아웃(현재 세션 해지)',null,'Success',true);
add('/password/send-code','비밀번호 재설정 인증번호 발송','Phone','Delivery');
add('/password/verify-code','비밀번호 재설정 휴대전화 인증','VerifyPhone','Verification');
add('/password/reset','비밀번호 재설정(모든 세션 해지)','Reset','Success');
for (const provider of ['kakao','naver','google']) add(`/social/${provider}`,`${{kakao:'카카오',naver:'네이버',google:'구글'}[provider]} 로그인`,provider==='google'?'SocialId':'SocialAccess',{oneOf:[ref('Tokens'),ref('SocialPending')]});
add('/social/signup','소셜 회원가입 완료(닉네임 필수, SMS 인증 불필요)','SocialSignup','Tokens',false,true);
for (const path of ['/signup','/login','/password/send-code','/password/verify-code','/password/reset']) {
  paths[`/api/auth${path}`].post.deprecated = true;
}
add('/social/link/send-code','계정 연결용 인증번호 별도 발송','Phone','Delivery',true);
add('/social/link/verify-code','계정 연결용 휴대전화 인증','VerifyPhone','Verification',true);
add('/social/link','인증된 소셜 계정을 내 계정에 연결','SocialLink','Success',true);
schemas.EmailSignup = object({ nickname:{type:'string',maxLength:12,description:'1~12자(코드포인트 기준, AUTH_NICKNAME_MAX_LENGTH). 초과하면 400 INVALID_NICKNAME(maxLength 포함)'},name:{type:'string',nullable:true},birthDate:{type:'string',format:'date',nullable:true},gender:{type:'string',enum:['MALE','FEMALE','OTHER','UNSPECIFIED'],nullable:true},verificationToken:token,password:emailPassword,passwordConfirm:emailPassword },['nickname','verificationToken','password','passwordConfirm']);
add('/email/signup/send-code','이메일 가입 인증번호 발송','EmailAddress','Delivery');
add('/email/signup/verify-code','이메일 가입 인증번호 확인','EmailVerify','Verification');
add('/email/signup','이메일 회원가입 완료','EmailSignup','Tokens',false,true);
add('/email/login','이메일 로그인','EmailLogin','Tokens');
add('/email/password/send-code','이메일 비밀번호 재설정 인증번호 발송','EmailAddress','Delivery');
add('/email/password/verify-code','이메일 비밀번호 재설정 인증번호 확인','EmailVerify','Verification');
add('/email/password/reset','이메일 비밀번호 재설정(모든 세션 해지)','EmailReset','Success');
paths['/api/auth/check-nickname']={get:{tags:['인증·회원'],summary:'닉네임 중복 확인',parameters:[{name:'nickname',in:'query',required:true,schema:{type:'string',maxLength:12,description:'가입과 같은 규칙: 앞뒤 공백을 제거한 1~12자(코드포인트 기준, 서버 설정 AUTH_NICKNAME_MAX_LENGTH), 제어 문자 불가, deleted_로 시작 불가. 위반하면 400 INVALID_NICKNAME(길이 초과면 maxLength 포함)을 반환합니다.'}}],responses:{200:{description:'닉네임 사용 가능 여부',content:{'application/json':{schema:ref('Available')}}},400:{description:'길이 초과(maxLength 포함)·예약된 deleted_ 접두어 등 닉네임 규칙 위반(INVALID_NICKNAME)'},429:{description:'요청 횟수 제한 초과'}}}};
schemas.ProfileUpdate = {
  type:'object',additionalProperties:false,minProperties:1,
  description:'일부 필드만 수정합니다. 생략한 필드는 유지하고 null을 보낸 필드는 초기화합니다. nickname에는 null을 사용할 수 없습니다. id, email, phone, status, password 등 수정 허용 목록에 없는 필드는 400 FIELD_NOT_EDITABLE로 거부합니다.',
  properties:{
    nickname:{type:'string',minLength:1,maxLength:12,description:'가입 시와 같이 앞뒤 공백을 제거한 1~12자(코드포인트 기준, 서버 설정 AUTH_NICKNAME_MAX_LENGTH) 문자열이며 제어 문자는 허용하지 않습니다. deleted_로 시작할 수 없습니다(대소문자 구분 없음). 다른 사용자와 중복될 수 없으며 본인의 현재 닉네임은 사용할 수 있습니다. 길이 규칙은 닉네임을 바꿀 때만 검사하므로, 12자를 넘는 기존 닉네임을 그대로 보내는 것은 허용됩니다.'},
    name:{type:'string',minLength:1,maxLength:100,nullable:true,description:'앞뒤 공백을 제거한 1~100자 문자열. 제어 문자는 허용하지 않습니다.'},
    birthDate:{type:'string',format:'date',nullable:true,description:'YYYY-MM-DD 형식의 실제 날짜. 1900-01-01부터 한국 시간(Asia/Seoul) 기준 오늘까지 허용합니다.'},
    gender:{type:'string',enum:['MALE','FEMALE','OTHER','UNSPECIFIED'],nullable:true},
    profileImageUrl:{type:'string',nullable:true,description:'null(사진 삭제)만 허용합니다. DELETE /api/auth/me/profile-image와 같은 처리입니다. 주소를 보내면 400 INVALID_PROFILE_IMAGE_URL입니다. 사진 설정은 POST /api/auth/me/profile-image로 합니다. 지운 사진은 이후 카카오·네이버 로그인이 다시 채우지 않습니다.'},
  },
  example:{nickname:'litcut',name:null,birthDate:'2000-01-31',gender:'FEMALE'},
};
schemas.ProfileImageUpload = {
  type:'object',required:['image'],
  properties:{image:{type:'string',format:'binary',description:'JPEG, PNG, WebP. 최대 5MB, 4천만 픽셀. HEIC는 앱에서 JPEG로 변환해 보냅니다.'}},
};
const meExample = {user:{id:'1',nickname:'litcut',email:'user@kakao.example',name:null,birthDate:'2000-01-31',gender:'FEMALE',profileImageUrl:'https://cdn.example.com/profile.png'}};
const authError = (description,examples) => ({description,content:{'application/json':{schema:ref('AuthError'),
  examples:Object.fromEntries(examples.map(code=>[code,{value:{success:false,code,message:code}}]))}}});
const unauthenticated = authError('Bearer 토큰이 없거나 유효하지 않음, 또는 탈퇴·비활성 계정',['AUTHENTICATION_REQUIRED','INVALID_ACCESS_TOKEN']);
const rateLimited = authError('해당 IP의 인증 요청 횟수 제한 초과',['RATE_LIMITED']);
paths['/api/auth/me']={
  get:{tags:['인증·회원'],summary:'내 회원정보 조회',security:[{bearerAuth:[]}],responses:{
    200:{description:'내 회원정보 조회 성공',content:{'application/json':{schema:ref('Me'),example:meExample}}},401:unauthenticated}},
  patch:{tags:['인증·회원'],summary:'내 회원정보 수정',security:[{bearerAuth:[]}],
    description:'요청에 포함된 필드만 하나의 트랜잭션으로 수정하며 GET /api/auth/me와 같은 구조로 반환합니다. birthDate는 DATE로 저장하고 시간대 변환 없이 반환합니다.',
    requestBody:{required:true,content:{'application/json':{schema:ref('ProfileUpdate'),examples:{
      rename:{summary:'닉네임만 수정',value:{nickname:'new-nick'}},
      clear:{summary:'선택 필드 초기화',value:{name:null,birthDate:null,gender:null,profileImageUrl:null}},
    }}}},
    responses:{
      200:{description:'회원정보 수정 성공(GET /api/auth/me와 같은 응답 구조)',content:{'application/json':{schema:ref('Me'),example:meExample}}},
      400:authError('요청 본문 또는 필드 값 오류',['INVALID_REQUEST','INVALID_JSON','EMPTY_PROFILE_UPDATE','FIELD_NOT_EDITABLE','INVALID_NICKNAME','INVALID_NAME','INVALID_BIRTH_DATE','INVALID_GENDER','INVALID_PROFILE_IMAGE_URL']),
      401:unauthenticated,
      409:authError('다른 계정에서 사용 중인 닉네임',['NICKNAME_UNAVAILABLE']),
      429:rateLimited,
    }},
  delete:{tags:['인증·회원'],summary:'회원 탈퇴',security:[{bearerAuth:[]}],
    description:'현재 QA 정책에 따라 하나의 트랜잭션으로 처리합니다. 업로드한 프로필 사진은 커밋 후 저장소에서도 삭제합니다(삭제 실패는 서버 로그에 남기고 탈퇴는 성공합니다). user.status를 DELETED로 변경하고 deleted_at을 설정합니다. name, phone, phone_verified_at, birth_date, gender, profile_image_url을 비우고 nickname을 deleted_<userId>로 변경합니다. 모든 세션과 Refresh Token을 무효화하고 소셜 계정 연결 정보를 삭제하므로 같은 카카오 계정으로 새로 가입할 수 있습니다. 감상 기록·즐겨찾기·추천·온보딩 취향은 보존합니다. 카카오 연결 해제는 수행하지 않습니다. 재인증은 요구하지 않으며 앱에서 먼저 탈퇴 의사를 확인해야 합니다. 탈퇴 후 기존 Access Token 요청은 401 INVALID_ACCESS_TOKEN, 토큰 재발급은 401 INVALID_REFRESH_TOKEN을 반환합니다.',
    responses:{
      200:{description:'회원 탈퇴 완료',content:{'application/json':{schema:ref('Success'),example:{success:true}}}},
      401:unauthenticated,
      409:authError('동시 요청으로 계정 상태가 변경되어 처리하지 않음',['ACCOUNT_CONFLICT']),
      429:rateLimited,
    }},
};
const profileImageExample = {user:{...meExample.user,profileImageUrl:'https://litcut-profile-images-0117.s3.ap-northeast-2.amazonaws.com/profile-images/3f2b8c1e-6d4a-4e9b-9a7c-1d2e3f4a5b6c.webp'}};
paths['/api/auth/me/profile-image']={
  post:{tags:['인증·회원'],summary:'프로필 사진 업로드',security:[{bearerAuth:[]}],
    description:'multipart/form-data의 image 파일 하나를 받아 512x512 WebP로 다시 인코딩(EXIF 회전 적용, 위치 정보 등 메타데이터 제거)해 저장하고 profileImageUrl과 source=USER를 저장합니다. 이전에 업로드한 사진은 저장 후 삭제합니다. 업로드마다 URL이 바뀌므로 응답의 주소를 그대로 씁니다. 사용자당 시간당 10회. 상세: docs/FRONT_PROFILE_IMAGE_UPLOAD.md',
    requestBody:{required:true,content:{'multipart/form-data':{schema:ref('ProfileImageUpload')}}},
    responses:{
      200:{description:'업로드 성공(GET /api/auth/me와 같은 응답 구조)',content:{'application/json':{schema:ref('Me'),example:profileImageExample}}},
      400:authError('파일이 없거나(필드 이름은 image) 이미지로 읽을 수 없음',['IMAGE_REQUIRED','INVALID_IMAGE']),
      401:unauthenticated,
      413:authError('5MB 또는 4천만 픽셀 초과',['IMAGE_TOO_LARGE']),
      415:authError('JPEG, PNG, WebP가 아님(파일 내용으로 판별)',['UNSUPPORTED_IMAGE_TYPE']),
      429:authError('요청 횟수 또는 동시 업로드 수 제한 초과',['RATE_LIMITED']),
    }},
  delete:{tags:['인증·회원'],summary:'프로필 사진 삭제',security:[{bearerAuth:[]}],
    description:'프로필 사진을 지우고 업로드한 파일을 저장소에서도 삭제합니다. PATCH /api/auth/me {"profileImageUrl":null}과 같은 처리입니다. source=USER를 유지하므로 이후 카카오·네이버 로그인이 사진을 다시 채우지 않습니다. 사진이 없어도 200입니다.',
    responses:{
      200:{description:'삭제 성공(GET /api/auth/me와 같은 응답 구조)',content:{'application/json':{schema:ref('Me'),example:{user:{...meExample.user,profileImageUrl:null}}}}},
      401:unauthenticated,
      429:rateLimited,
    }},
};
module.exports = { paths,schemas };
