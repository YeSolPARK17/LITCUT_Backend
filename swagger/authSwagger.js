const ref = name => ({ $ref:`#/components/schemas/${name}` });
const object = (properties,required=Object.keys(properties)) => ({ type:'object',properties,required,additionalProperties:false });
const string = { type:'string' };
const phone = { type:'string',pattern:'^010[0-9]{8}$',description:'Korean mobile number, digits only. No real phone examples.' };
const password = { type:'string',format:'password',minLength:10,writeOnly:true,description:'10+ characters with letter, digit and symbol; maximum 72 UTF-8 bytes.' };
const token = { type:'string',writeOnly:true,description:'Opaque credential. Never log.' };
const profile = { name:string,nickname:{type:'string',maxLength:100,description:'Trimmed; 1-100 characters, no control characters. Must not start with "deleted_" (case-insensitive) - reserved for withdrawn accounts; violations return 400 INVALID_NICKNAME.'},phone,verificationToken:token,birthDate:{type:'string',format:'date'},gender:{type:'string',enum:['MALE','FEMALE','OTHER','UNSPECIFIED']} };
const optionalProfile = { nickname:profile.nickname,name:{...string,nullable:true},birthDate:{...profile.birthDate,nullable:true},gender:{...profile.gender,nullable:true} };
const schemas = {
  Phone:object({phone}), VerifyPhone:object({phone,code:{type:'string',pattern:'^[0-9]{6}$',writeOnly:true}}),
  Signup:object({...profile,password,passwordConfirm:password}), Login:object({phone,password}),
  Reset:object({phone,verificationToken:token,password,passwordConfirm:password}), Refresh:object({refreshToken:token}),
  SocialAccess:object({accessToken:token}),SocialId:object({idToken:token}),
  PhoneLogin:object({phone,verificationToken:token}),
  PhoneSignup:object({...optionalProfile,phoneSignupToken:token},['nickname','phoneSignupToken']),
  SocialSignup:object({...optionalProfile,socialSignupToken:token},['nickname','socialSignupToken']),SocialLink:object({phone,verificationToken:token,socialSignupToken:token}),
  User:object({id:{type:'string'},nickname:string}),
  Tokens:object({accessToken:string,refreshToken:string,tokenType:{type:'string',enum:['Bearer']},expiresIn:{type:'integer'},user:ref('User')}),
  Verification:object({verificationToken:string,expiresIn:{type:'integer'}}),
  Delivery:object({accepted:{type:'boolean'},expiresIn:{type:'integer'},resendAfter:{type:'integer'}}),
  Success:object({success:{type:'boolean'}}),Available:object({available:{type:'boolean'}}),
  SignupResult:object({user:ref('User')}),Me:object({user:object({id:{type:'string'},nickname:{type:'string'},
    name:{type:'string',nullable:true},birthDate:{type:'string',format:'date',nullable:true},
    gender:{type:'string',enum:['MALE','FEMALE','OTHER','UNSPECIFIED'],nullable:true},
    profileImageUrl:{type:'string',nullable:true}},['id','nickname'])}),
  SocialPending:object({requiresSignup:{type:'boolean'},socialSignupToken:string,expiresIn:{type:'integer'},requiredFields:{type:'array',items:string}}),
  PhonePending:object({requiresSignup:{type:'boolean'},phoneSignupToken:string,expiresIn:{type:'integer'},requiredFields:{type:'array',items:string}}),
  AuthError:object({success:{type:'boolean'},code:string,message:string}),
};
const paths = {};
const add = (path,summary,request,response,secured=false,created=false) => {
  paths[`/api/auth${path}`] = { post:{ tags:['Auth'],summary,
    ...(secured?{security:[{bearerAuth:[]}]}:{}),
    ...(request?{requestBody:{required:true,content:{'application/json':{schema:ref(request)}}}}:{}),
    responses:{ [created?201:200]:{description:'Success',content:{'application/json':{schema:typeof response==='string'?ref(response):response}}},
      ...Object.fromEntries([400,401,403,409,429,503].map(status=>[status,{description:status===429?'Rate limited':'Request rejected',content:{'application/json':{schema:ref('AuthError')}}}])) },
  } };
};
add('/phone/send-code','Send Phone Verification','Phone','Delivery');
add('/phone/verify-code','Verify Phone','VerifyPhone','Verification');
add('/phone/login','Passwordless phone login; verified new users complete signup','PhoneLogin',{oneOf:[ref('Tokens'),ref('PhonePending')]});
add('/phone/signup','Complete passwordless phone signup','PhoneSignup','Tokens',false,true);
add('/signup','Signup','Signup','SignupResult',false,true);
add('/login','Login','Login','Tokens');
add('/token/refresh','Refresh Token (rotation; replay revokes session)','Refresh','Tokens');
add('/logout','Logout (revoke this session)',null,'Success',true);
add('/password/send-code','Forgot Password: send verification','Phone','Delivery');
add('/password/verify-code','Forgot Password: verify phone','VerifyPhone','Verification');
add('/password/reset','Reset Password (revokes all sessions)','Reset','Success');
for (const provider of ['kakao','naver','google']) add(`/social/${provider}`,`${provider} Login`,provider==='google'?'SocialId':'SocialAccess',{oneOf:[ref('Tokens'),ref('SocialPending')]});
add('/social/signup','Complete social signup; nickname required, SMS not required','SocialSignup','Tokens',false,true);
for (const path of ['/signup','/login','/password/send-code','/password/verify-code','/password/reset']) {
  paths[`/api/auth${path}`].post.deprecated = true;
}
add('/social/link/send-code','Send separate linking verification','Phone','Delivery',true);
add('/social/link/verify-code','Verify linking phone','VerifyPhone','Verification',true);
add('/social/link','Link verified identity to current user','SocialLink','Success',true);
paths['/api/auth/check-nickname']={get:{tags:['Auth'],summary:'Check Nickname',parameters:[{name:'nickname',in:'query',required:true,schema:{type:'string',maxLength:100,description:'Trimmed; 1-100 characters, no control characters. Must not start with "deleted_" (case-insensitive) - reserved for withdrawn accounts; violations return 400 INVALID_NICKNAME.'}}],responses:{200:{description:'Availability',content:{'application/json':{schema:ref('Available')}}},400:{description:'Invalid nickname (INVALID_NICKNAME), including the reserved deleted_ prefix'},429:{description:'Rate limited'}}}};
schemas.ProfileUpdate = {
  type:'object',additionalProperties:false,minProperties:1,
  description:'Partial update. Omitted field = unchanged; null = cleared. nickname cannot be null. Any other field (id, email, phone, status, password, ...) is rejected with 400 FIELD_NOT_EDITABLE.',
  properties:{
    nickname:{type:'string',minLength:1,maxLength:100,description:'Trimmed; 1-100 characters, no control characters (same rule as signup). Must not start with "deleted_" (case-insensitive). Unique across users; the caller\'s own current nickname is allowed.'},
    name:{type:'string',minLength:1,maxLength:100,nullable:true,description:'Trimmed; 1-100 characters, no control characters.'},
    birthDate:{type:'string',format:'date',nullable:true,description:'YYYY-MM-DD, a real calendar date from 1900-01-01 to today (Asia/Seoul).'},
    gender:{type:'string',enum:['MALE','FEMALE','OTHER','UNSPECIFIED'],nullable:true},
    profileImageUrl:{type:'string',format:'uri',maxLength:500,nullable:true,description:'Absolute https URL without whitespace or user:password credentials. Upload is not handled by this API.'},
  },
  example:{nickname:'litcut',name:null,birthDate:'2000-01-31',gender:'FEMALE',profileImageUrl:'https://cdn.example.com/profile.png'},
};
const meExample = {user:{id:'1',nickname:'litcut',name:null,birthDate:'2000-01-31',gender:'FEMALE',profileImageUrl:'https://cdn.example.com/profile.png'}};
const authError = (description,examples) => ({description,content:{'application/json':{schema:ref('AuthError'),
  examples:Object.fromEntries(examples.map(code=>[code,{value:{success:false,code,message:code}}]))}}});
const unauthenticated = authError('No/invalid Bearer token, or the account was withdrawn/deactivated',['AUTHENTICATION_REQUIRED','INVALID_ACCESS_TOKEN']);
const rateLimited = authError('Too many auth requests from this IP',['RATE_LIMITED']);
paths['/api/auth/me']={
  get:{tags:['Auth'],summary:'Current authenticated user',security:[{bearerAuth:[]}],responses:{
    200:{description:'Current user',content:{'application/json':{schema:ref('Me'),example:meExample}}},401:unauthenticated}},
  patch:{tags:['Auth'],summary:'Update my profile',security:[{bearerAuth:[]}],
    description:'Updates only the supplied fields in one transaction and returns the same body as GET /api/auth/me. birthDate is stored as a DATE and returned without timezone shift.',
    requestBody:{required:true,content:{'application/json':{schema:ref('ProfileUpdate'),examples:{
      rename:{summary:'Change nickname only',value:{nickname:'new-nick'}},
      clear:{summary:'Clear optional fields',value:{name:null,birthDate:null,gender:null,profileImageUrl:null}},
    }}}},
    responses:{
      200:{description:'Updated profile (GET /me shape)',content:{'application/json':{schema:ref('Me'),example:meExample}}},
      400:authError('Invalid body or field value',['INVALID_REQUEST','INVALID_JSON','EMPTY_PROFILE_UPDATE','FIELD_NOT_EDITABLE','INVALID_NICKNAME','INVALID_NAME','INVALID_BIRTH_DATE','INVALID_GENDER','INVALID_PROFILE_IMAGE_URL']),
      401:unauthenticated,
      409:authError('Nickname already used by another account',['NICKNAME_UNAVAILABLE']),
      429:rateLimited,
    }},
  delete:{tags:['Auth'],summary:'Withdraw my account',security:[{bearerAuth:[]}],
    description:'QA policy, one transaction: user.status=DELETED and deleted_at set; name, phone, phone_verified_at, birth_date, gender, profile_image_url cleared; nickname becomes deleted_<userId>; every session revoked and every refresh token invalidated; social links removed so the same Kakao account can sign up again as a new user. Viewing records, favorites, recommendations and onboarding preferences are kept. Kakao unlink is not performed. No re-authentication is required; the app must confirm first. Afterwards every existing access token returns 401 INVALID_ACCESS_TOKEN and refresh returns 401 INVALID_REFRESH_TOKEN.',
    responses:{
      200:{description:'Withdrawn',content:{'application/json':{schema:ref('Success'),example:{success:true}}}},
      401:unauthenticated,
      409:authError('Account state changed concurrently; nothing was changed',['ACCOUNT_CONFLICT']),
      429:rateLimited,
    }},
};
module.exports = { paths,schemas };
