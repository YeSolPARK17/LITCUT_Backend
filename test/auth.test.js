const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const express = require('express');
const { createAuthService } = require('../services/authService');
const { createMemoryRepository } = require('./helpers/authMemoryRepository');
const { createProviderVerifier } = require('../services/social/providerVerifier');
const { createAuthRouter } = require('../routes/authRoutes');
const { getAuthConfig } = require('../config/auth');
const { getSmsProvider } = require('../services/sms/smsProvider');
const { redact,redactText } = require('../utils/redact');
const { fail } = require('../utils/authError');
const phone='01000000000'; // synthetic test data only
const pw='Test-password-913!';
const fixture = () => {
  const repo=createMemoryRepository();let now=new Date('2026-10-04T00:00:00Z');let sent;
  const config={...getAuthConfig({JWT_SECRET:crypto.randomBytes(32).toString('hex'),AUTH_OTP_SECRET:crypto.randomBytes(32).toString('hex')}),bcryptCost:4};
  const service=createAuthService({repository:repo,config,clock:()=>now,sms:()=>({async sendVerification(data){sent=data;}}),verifier:{async verify(provider,body){if(body.accessToken!=='valid-test'&&body.idToken!=='valid-test')fail(401,'INVALID_SOCIAL_CREDENTIAL');return {providerUserId:`${provider}-test-user`};}}});
  const profile={name:'테스트',nickname:'test-user',phone,birthDate:'2000-01-01',gender:'FEMALE',password:pw,passwordConfirm:pw};
  const verify=async (purpose='SIGNUP',p=phone)=>{await service.sendCode({phone:p},purpose);return (await service.verifyCode({phone:p,code:sent.code},purpose)).verificationToken;};
  const signup=async ()=>service.signup({...profile,verificationToken:await verify()});
  return {repo,service,config,profile,verify,signup,get sent(){return sent;},advance(seconds){now=new Date(+now+seconds*1000);}};
};
const rejects=(fn,code)=>assert.rejects(fn,e=>e.code===code);
test('signup stores bcrypt hash, omits secret, consumes phone proof',async()=>{
  const f=fixture();const proof=await f.verify();const result=await f.service.signup({...f.profile,verificationToken:proof});
  assert.equal(result.user.id,'1');assert.equal(result.user.password,undefined);assert(await bcrypt.compare(pw,f.repo.state.users[0].password));
  assert.notEqual(f.repo.state.users[0].password,pw);assert.equal(f.repo.state.users[0].passwordConfirm,undefined);
  await rejects(()=>f.service.signup({...f.profile,verificationToken:proof}),'PHONE_VERIFICATION_REQUIRED');
});
test('signup rejects client verification flag, missing proof and password mismatch',async()=>{
  const f=fixture();await assert.rejects(()=>f.service.signup({...f.profile,phoneVerified:true}));
  await rejects(()=>f.service.signup({...f.profile,passwordConfirm:'different'}),'PASSWORD_MISMATCH');assert.equal(f.repo.state.users.length,0);
});
test('signup rejects duplicate phone and nickname without consuming proof',async()=>{
  const f=fixture();await f.signup();f.advance(61);const proof=await f.verify();
  await rejects(()=>f.service.signup({...f.profile,nickname:'second',verificationToken:proof}),'PHONE_UNAVAILABLE');
  const other='01000000001';const otherProof=await f.verify('SIGNUP',other);
  await rejects(()=>f.service.signup({...f.profile,phone:other,nickname:'TEST-USER',verificationToken:otherProof}),'NICKNAME_UNAVAILABLE');
  await f.service.signup({...f.profile,phone:other,nickname:'unique',verificationToken:otherProof});
});
test('validates future/invalid birth dates, gender, phone and password policy',async()=>{
  for(const patch of [{birthDate:'2027-01-01'},{birthDate:'2000-02-30'},{gender:'invalid'},{phone:'bad'},{name:''},{password:'weak',passwordConfirm:'weak'}]) {const f=fixture();await assert.rejects(()=>f.service.signup({...f.profile,...patch}));}
});
test('OTP hash, expiry, incorrect attempts and attempt limit persist; replay rejected',async()=>{
  const f=fixture();await f.service.sendCode({phone},'SIGNUP');assert(!Object.values(f.repo.state.challenges)[0].code_hash.includes(f.sent.code));
  const wrong=f.sent.code==='000000'?'000001':'000000';
  for(let i=0;i<5;i++)await rejects(()=>f.service.verifyCode({phone,code:wrong},'SIGNUP'),'INVALID_OR_EXPIRED_CODE');
  assert.equal(f.repo.state.challenges[phone+'SIGNUP'].attempts,5);
  await rejects(()=>f.service.verifyCode({phone,code:f.sent.code},'SIGNUP'),'INVALID_OR_EXPIRED_CODE');
  f.advance(301);await f.service.sendCode({phone},'SIGNUP');f.advance(301);
  await rejects(()=>f.service.verifyCode({phone,code:f.sent.code},'SIGNUP'),'INVALID_OR_EXPIRED_CODE');
  const g=fixture();await g.verify();await rejects(()=>g.service.verifyCode({phone,code:g.sent.code},'SIGNUP'),'INVALID_OR_EXPIRED_CODE');
});
test('OTP resend and phone send rate limits',async()=>{
  const f=fixture();await f.service.sendCode({phone},'SIGNUP');await rejects(()=>f.service.sendCode({phone},'SIGNUP'),'OTP_RESEND_LIMITED');
  for(let i=0;i<3;i++){f.advance(61);await f.service.sendCode({phone},'SIGNUP');}
  f.advance(61);await rejects(()=>f.service.sendCode({phone},'SIGNUP'),'RATE_LIMITED');
});
test('login authenticates JWT, rejects wrong password, forged and expired token',async()=>{
  const f=fixture();await f.signup();const login=await f.service.login({phone,password:pw});assert.equal((await f.service.authenticate(login.accessToken)).id,'1');
  await rejects(()=>f.service.login({phone,password:'wrong'}),'INVALID_LOGIN');
  await rejects(()=>f.service.authenticate(login.accessToken+'x'),'INVALID_ACCESS_TOKEN');
  const expired=jwt.sign({sid:'fake'},f.config.jwtSecret,{algorithm:'HS256',subject:'1',issuer:f.config.issuer,audience:f.config.audience,expiresIn:-1});
  await rejects(()=>f.service.authenticate(expired),'INVALID_ACCESS_TOKEN');
});
test('refresh rotates; replay revokes entire session including access tokens',async()=>{
  const f=fixture();await f.signup();const first=await f.service.login({phone,password:pw});const second=await f.service.refresh(first);
  assert.notEqual(first.refreshToken,second.refreshToken);assert.equal((await f.service.authenticate(second.accessToken)).id,'1');
  await rejects(()=>f.service.refresh(first),'INVALID_REFRESH_TOKEN');await rejects(()=>f.service.authenticate(second.accessToken),'INVALID_ACCESS_TOKEN');await rejects(()=>f.service.refresh(second),'INVALID_REFRESH_TOKEN');
  assert(!Object.keys(f.repo.state.refresh).includes(first.refreshToken));
});
test('logout revokes access and refresh; refresh expiry',async()=>{
  const f=fixture();await f.signup();const t=await f.service.login({phone,password:pw});await f.service.logout(await f.service.authenticate(t.accessToken));
  await rejects(()=>f.service.authenticate(t.accessToken),'INVALID_ACCESS_TOKEN');await rejects(()=>f.service.refresh(t),'INVALID_REFRESH_TOKEN');
  const g=fixture();await g.signup();const expired=await g.service.login({phone,password:pw});g.advance(g.config.refreshSeconds+1);await rejects(()=>g.service.refresh(expired),'INVALID_REFRESH_TOKEN');
});
test('password reset requires purpose-bound proof, revokes sessions and is one-time',async()=>{
  const f=fixture();await f.signup();const t=await f.service.login({phone,password:pw});
  await assert.rejects(()=>f.service.resetPassword({...f.profile}));f.advance(61);const signupProof=await f.verify();
  await rejects(()=>f.service.resetPassword({...f.profile,verificationToken:signupProof}),'PHONE_VERIFICATION_REQUIRED');
  const verificationToken=await f.verify('RESET');const body={phone,verificationToken,password:'New-password-945!',passwordConfirm:'New-password-945!'};
  await f.service.resetPassword(body);await rejects(()=>f.service.resetPassword(body),'PHONE_VERIFICATION_REQUIRED');
  await rejects(()=>f.service.authenticate(t.accessToken),'INVALID_ACCESS_TOKEN');await rejects(()=>f.service.login({phone,password:pw}),'INVALID_LOGIN');
  await f.service.login({phone,password:body.password});
});
test('reset responses do not disclose absent accounts',async()=>{
  const f=fixture();const result=await f.service.resetPassword({...f.profile,verificationToken:await f.verify('RESET')});assert.deepEqual(result,{success:true});assert.equal(f.repo.state.users.length,0);
});
for(const provider of ['KAKAO','NAVER','GOOGLE'])test(`${provider}: forged credential rejected, new signup and existing login`,async()=>{
  const f=fixture();await rejects(()=>f.service.social(provider,{providerUserId:'fake'}),'INVALID_SOCIAL_CREDENTIAL');
  const pending=await f.service.social(provider,{accessToken:'valid-test',idToken:'valid-test'});assert(pending.requiresSignup);
  const t=await f.service.socialSignup({nickname:f.profile.nickname,...pending});assert.equal(t.user.id,'1');assert.equal(f.repo.state.users[0].password,null);assert.equal(f.repo.state.users[0].phone,null);
  await rejects(()=>f.service.socialSignup({...f.profile,...pending}),'INVALID_SOCIAL_GRANT');
  const login=await f.service.social(provider,{accessToken:'valid-test',idToken:'valid-test'});assert(login.accessToken);assert(!JSON.stringify(f.repo.state).includes('valid-test'));
});
test('duplicate nickname rolls back social grant; explicit linking requires session and separate phone proof',async()=>{
  const f=fixture();await f.signup();const pending=await f.service.social('KAKAO',{accessToken:'valid-test'});f.advance(61);const signupProof=await f.verify();
  await rejects(()=>f.service.socialSignup({...f.profile,...pending,verificationToken:signupProof}),'NICKNAME_UNAVAILABLE');assert.equal(f.repo.state.users.length,1);
  const login=await f.service.login({phone,password:pw});const user=await f.service.authenticate(login.accessToken);
  await rejects(()=>f.service.linkSocial({...pending,phone,verificationToken:signupProof},user),'PHONE_VERIFICATION_REQUIRED');
  const proof=await f.verify('LINK');await f.service.linkSocial({...pending,phone,verificationToken:proof},user);assert.equal(f.repo.state.social[0].user_id,'1');
});
test('proof expiry and revoked-session linking protection',async()=>{
  const f=fixture();const verificationToken=await f.verify();f.advance(f.config.proofSeconds+1);await rejects(()=>f.service.signup({...f.profile,verificationToken}),'PHONE_VERIFICATION_REQUIRED');
  const g=fixture();await g.signup();const login=await g.service.login({phone,password:pw});const current=await g.service.authenticate(login.accessToken);const pending=await g.service.social('NAVER',{accessToken:'valid-test'});const proof=await g.verify('LINK');await g.service.logout(current);
  await rejects(()=>g.service.linkSocial({...pending,phone,verificationToken:proof},current),'ACCOUNT_LINK_DENIED');
});
test('provider verifier rejects Kakao app mismatch, Naver errors and Google forgery without real HTTP',async()=>{
  let calls=0;const verifier=createProviderVerifier({env:{KAKAO_APP_ID:'expected',NAVER_CLIENT_ID:'test',NAVER_CLIENT_SECRET:'test',GOOGLE_WEB_CLIENT_ID:'test'},http:async()=>{calls++;return {ok:true,json:async()=>({app_id:'wrong',id:1,expires_in:60,resultcode:'024'})};},google:{async verifyIdToken(){throw new Error('invalid');}}});
  for(const p of ['KAKAO','NAVER','GOOGLE'])await rejects(()=>verifier.verify(p,{accessToken:'fake',idToken:'fake'}),'INVALID_SOCIAL_CREDENTIAL');assert.equal(calls,2);
});
test('provider verifier validates official responses and configured audience',async()=>{
  const verifier=createProviderVerifier({env:{KAKAO_APP_ID:'42',NAVER_CLIENT_ID:'test',NAVER_CLIENT_SECRET:'test',GOOGLE_WEB_CLIENT_ID:'audience'},http:async url=>({ok:true,json:async()=>url.includes('access_token_info')?{app_id:42,id:19,expires_in:30}:url.includes('kakao')?{id:19}:{resultcode:'00',response:{id:'naver-sub'}}}),google:{async verifyIdToken(options){assert.deepEqual(options.audience,['audience']);return {getPayload:()=>({sub:'google-sub',iss:'https://accounts.google.com',aud:'audience',exp:Math.floor(Date.now()/1000)+600})};}}});
  assert.deepEqual(await verifier.verify('KAKAO',{accessToken:'fake'}),{providerUserId:'19',email:null,profileImageUrl:null});assert.deepEqual(await verifier.verify('NAVER',{accessToken:'fake'}),{providerUserId:'naver-sub',email:null,profileImageUrl:null});assert.deepEqual(await verifier.verify('GOOGLE',{idToken:'fake'}),{providerUserId:'google-sub',email:null});
});
test('missing config fails closed; mock SMS forbidden in production',()=>{
  assert.throws(()=>getAuthConfig({}),e=>e.code==='AUTH_NOT_CONFIGURED');assert.throws(()=>getSmsProvider({NODE_ENV:'production',SMS_PROVIDER:'mock'}),e=>e.code==='SMS_NOT_CONFIGURED');
});
test('redaction covers passwords, credentials, OTP and personal data, preserving diagnostic codes',()=>{
  const result=redact({password:pw,passwordConfirm:pw,authorization:'Bearer test',accessToken:'test',refreshToken:'test',idToken:'test',credential:'test',code:'123456',phone,name:'test',birthDate:'2000-01-01'});
  assert(Object.values(result).every(x=>x==='[REDACTED]'));assert.equal(redact({code:'INVALID_LOGIN'}).code,'INVALID_LOGIN');
  assert(!redactText('code=123456 phone=01000000000 password=secret').includes('123456'));
});
test('HTTP middleware requires bearer, login/me/refresh/logout work, rate limit returns 429',async()=>{
  const f=fixture();await f.signup();const app=express();app.use(express.json());app.use('/api/auth',createAuthRouter(()=>f.service));const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const call=async(path,body,token)=>{const response=await fetch(`http://127.0.0.1:${server.address().port}/api/auth${path}`,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:response.status,body:await response.json()};};
  try {assert.equal((await call('/me')).status,401);const login=await call('/login',{phone,password:pw});assert.equal(login.status,200);assert.equal((await call('/me',null,login.body.accessToken)).body.user.id,'1');const refreshed=await call('/token/refresh',{refreshToken:login.body.refreshToken});assert.equal(refreshed.status,200);assert.equal((await call('/logout',{},refreshed.body.accessToken)).status,200);assert.equal((await call('/me',null,refreshed.body.accessToken)).status,401);
    for(let i=0;i<9;i++)await call('/login',{phone,password:'bad'});assert.equal((await call('/login',{phone,password:'bad'})).status,429);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
test('concurrent OTP verification issues exactly one proof',async()=>{
  const f=fixture();await f.service.sendCode({phone},'SIGNUP');
  const results=await Promise.allSettled([f.service.verifyCode({phone,code:f.sent.code},'SIGNUP'),f.service.verifyCode({phone,code:f.sent.code},'SIGNUP')]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(Object.keys(f.repo.state.proofs).length,1);
});
test('concurrent signup cannot reuse one proof',async()=>{
  const f=fixture();const verificationToken=await f.verify();
  const results=await Promise.allSettled([f.service.signup({...f.profile,verificationToken}),f.service.signup({...f.profile,verificationToken})]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.repo.state.users.length,1);
});
test('concurrent refresh detects replay and revokes winning token family',async()=>{
  const f=fixture();await f.signup();const login=await f.service.login({phone,password:pw});
  const results=await Promise.allSettled([f.service.refresh(login),f.service.refresh(login)]);
  const successes=results.filter(r=>r.status==='fulfilled');assert.equal(successes.length,1);
  await rejects(()=>f.service.authenticate(successes[0].value.accessToken),'INVALID_ACCESS_TOKEN');
});
test('linking another verified phone cannot take over an existing account',async()=>{
  const f=fixture();await f.signup();const login=await f.service.login({phone,password:pw});const current=await f.service.authenticate(login.accessToken);
  const pending=await f.service.social('GOOGLE',{idToken:'valid-test'});const other='01000000001';const verificationToken=await f.verify('LINK',other);
  await rejects(()=>f.service.linkSocial({...pending,phone:other,verificationToken},current),'ACCOUNT_LINK_DENIED');assert.equal(f.repo.state.social.length,0);
});
test('GET /me returns allow-listed profile fields, nulls for missing ones, 401 without token or for deleted users',async()=>{
  const f=fixture();await f.signup();
  // DB-shaped columns as mysql2 returns them (DATE read with timezone 'Z' → UTC midnight Date).
  Object.assign(f.repo.state.users[0],{birth_date:new Date('2000-01-01T00:00:00Z'),profile_image_url:'https://img.example/p.png',email:'synthetic@example.test'});
  const app=express();app.use(express.json());app.use('/api/auth',createAuthRouter(()=>f.service));const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const me=async token=>{const response=await fetch(`http://127.0.0.1:${server.address().port}/api/auth/me`,{headers:token?{Authorization:`Bearer ${token}`}:{}});return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json()};};
  try {
    const noToken=await me();assert.equal(noToken.status,401);assert.equal(noToken.body.code,'AUTHENTICATION_REQUIRED');
    const login=await f.service.login({phone,password:pw});
    const full=await me(login.accessToken);
    assert.equal(full.status,200);assert.equal(full.cache,'no-store');
    // email was hidden until 2026-10-21; it is now part of the profile (verified social email or null).
    assert.deepEqual(full.body,{user:{id:'1',nickname:'test-user',email:'synthetic@example.test',name:'테스트',birthDate:'2000-01-01',gender:'FEMALE',profileImageUrl:'https://img.example/p.png'}});
    for(const hidden of ['phone','password','status','phone_verified_at','deleted_at','active_email'])assert.equal(hidden in full.body.user,false,hidden);
    // Social-only signup shape: nickname only, every optional field null (not undefined/omitted).
    Object.assign(f.repo.state.users[0],{email:null,name:null,birth_date:null,gender:null,profile_image_url:null});
    const sparse=await me(login.accessToken);
    assert.deepEqual(sparse.body,{user:{id:'1',nickname:'test-user',email:null,name:null,birthDate:null,gender:null,profileImageUrl:null}});
    f.repo.state.users[0].deleted_at=new Date('2026-10-04T00:00:00Z');
    const deleted=await me(login.accessToken);assert.equal(deleted.status,401);assert.equal(deleted.body.code,'INVALID_ACCESS_TOKEN');
  }finally{await new Promise(resolve=>server.close(resolve));}
});
test('me() rejects a user deactivated after authentication with the same code as authenticate()',async()=>{
  const f=fixture();await f.signup();const login=await f.service.login({phone,password:pw});const current=await f.service.authenticate(login.accessToken);
  f.repo.state.users[0].status='DELETED';
  await rejects(()=>f.service.me(current),'INVALID_ACCESS_TOKEN');
  await rejects(()=>f.service.authenticate(login.accessToken),'INVALID_ACCESS_TOKEN');
});
