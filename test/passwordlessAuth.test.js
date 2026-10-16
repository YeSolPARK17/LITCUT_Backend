const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const { createAuthService } = require('../services/authService');
const { getAuthConfig } = require('../config/auth');
const { createMemoryRepository } = require('./helpers/authMemoryRepository');
const { createAuthRouter } = require('../routes/authRoutes');
const { getSmsProvider } = require('../services/sms/smsProvider');
const { redact } = require('../utils/redact');
const phone = '01000000000';
function fixture() {
  const repo = createMemoryRepository();
  let now = new Date('2026-10-14T00:00:00Z'), delivery;
  const config = getAuthConfig({ JWT_SECRET:crypto.randomBytes(32).toString('hex'),AUTH_OTP_SECRET:crypto.randomBytes(32).toString('hex') });
  const service = createAuthService({repository:repo,config,clock:()=>now,sms:()=>({async sendVerification(input){delivery=input;}}),verifier:{async verify(provider,body){return {providerUserId:body.identity || provider};}}});
  const verify = async (p=phone) => { await service.sendCode({phone:p},'PHONE_AUTH');return (await service.verifyCode({phone:p,code:delivery.code},'PHONE_AUTH')).verificationToken; };
  const pending = async (p=phone) => service.phoneLogin({phone:p,verificationToken:await verify(p)});
  return {repo,config,service,verify,pending,get delivery(){return delivery;},advance(seconds){now=new Date(+now+seconds*1000);}};
}
const rejects = (fn,code) => assert.rejects(fn,e=>e.code===code);

test('new phone signup needs nickname only and issues JWT/rotating refresh',async()=>{
  const f=fixture(), pending=await f.pending();
  assert.deepEqual(pending.requiredFields,['nickname']);assert.equal(f.repo.state.users.length,0);
  const issued=await f.service.phoneSignup({...pending,nickname:'first',phone:'01000000099',userId:'99',password:'ignored'});
  assert.equal(issued.user.id,'1');assert.equal(f.repo.state.users[0].phone,phone);assert.equal(f.repo.state.users[0].password,null);
  for(const k of ['name','birthDate','gender'])assert.equal(f.repo.state.users[0][k],null);
  assert.equal((await f.service.authenticate(issued.accessToken)).id,'1');
  const refreshed=await f.service.refresh(issued);assert.notEqual(refreshed.refreshToken,issued.refreshToken);
  await rejects(()=>f.service.refresh(issued),'INVALID_REFRESH_TOKEN');
  await rejects(()=>f.service.authenticate(refreshed.accessToken),'INVALID_ACCESS_TOKEN');
});

test('existing verified phone logs into its user; userId and password are ignored',async()=>{
  const f=fixture();await f.repo.createUser({nickname:'old',phone},null);const issued=await f.service.phoneLogin({phone,verificationToken:await f.verify(),userId:'999'});
  assert.equal(issued.user.id,'1');assert.equal(issued.requiresSignup,undefined);assert.equal(f.repo.state.users.length,1);
  await f.service.logout(await f.service.authenticate(issued.accessToken));await rejects(()=>f.service.authenticate(issued.accessToken),'INVALID_ACCESS_TOKEN');
});

test('legacy signup/login remain compatible with modern phone proof without proof reuse',async()=>{
  const f=fixture(), verificationToken=await f.verify();
  const password='Legacy-password-913!';
  await f.service.signup({phone,verificationToken,nickname:'legacy',name:'Legacy',birthDate:'2000-01-01',gender:'UNSPECIFIED',password,passwordConfirm:password});
  assert.equal((await f.service.login({phone,password})).user.id,'1');
  await rejects(()=>f.service.phoneLogin({phone,verificationToken}),'PHONE_VERIFICATION_REQUIRED');
});

test('wrong OTP attempts persist, exhaust limit, and expired OTP cannot verify',async()=>{
  const f=fixture();await f.service.sendCode({phone},'PHONE_AUTH');assert.match(f.delivery.code,/^\d{6}$/);
  const wrong=f.delivery.code==='000000'?'000001':'000000';
  for(let i=0;i<f.config.otpAttempts;i++)await rejects(()=>f.service.verifyCode({phone,code:wrong},'PHONE_AUTH'),'INVALID_OR_EXPIRED_CODE');
  assert.equal(f.repo.state.challenges[phone+'PHONE_AUTH'].attempts,f.config.otpAttempts);
  await rejects(()=>f.service.verifyCode({phone,code:f.delivery.code},'PHONE_AUTH'),'INVALID_OR_EXPIRED_CODE');
  const g=fixture();await g.service.sendCode({phone},'PHONE_AUTH');g.advance(g.config.otpSeconds+1);
  await rejects(()=>g.service.verifyCode({phone,code:g.delivery.code},'PHONE_AUTH'),'INVALID_OR_EXPIRED_CODE');
});

test('OTP and verification proof are single use and purpose/phone bound',async()=>{
  const f=fixture(), verificationToken=await f.verify();
  await rejects(()=>f.service.verifyCode({phone,code:f.delivery.code},'PHONE_AUTH'),'INVALID_OR_EXPIRED_CODE');
  await rejects(()=>f.service.phoneLogin({phone:'01000000001',verificationToken}),'PHONE_VERIFICATION_REQUIRED');
  await f.service.phoneLogin({phone,verificationToken});
  await rejects(()=>f.service.phoneLogin({phone,verificationToken}),'PHONE_VERIFICATION_REQUIRED');
  const g=fixture();await g.service.sendCode({phone},'SIGNUP');const legacy=(await g.service.verifyCode({phone,code:g.delivery.code},'SIGNUP')).verificationToken;
  await rejects(()=>g.service.phoneLogin({phone,verificationToken:legacy}),'PHONE_VERIFICATION_REQUIRED');
});

test('signup grant expires, cannot replay, and duplicate nickname can be corrected',async()=>{
  const f=fixture();await f.repo.createUser({nickname:'taken',phone:'01000000001'},null);const pending=await f.pending();
  await rejects(()=>f.service.phoneSignup({...pending,nickname:'TAKEN'}),'NICKNAME_UNAVAILABLE');
  const issued=await f.service.phoneSignup({...pending,nickname:'unique'});assert.equal(issued.user.id,'2');
  await rejects(()=>f.service.phoneSignup({...pending,nickname:'another'}),'INVALID_PHONE_SIGNUP_TOKEN');
  const g=fixture(), expired=await g.pending();g.advance(g.config.proofSeconds+1);
  await rejects(()=>g.service.phoneSignup({...expired,nickname:'new'}),'INVALID_PHONE_SIGNUP_TOKEN');
});

test('proof expires, invalid phones fail, resend is limited, no preverification existence signal',async()=>{
  const f=fixture(), proof=await f.verify();f.advance(f.config.proofSeconds+1);
  await rejects(()=>f.service.phoneLogin({phone,verificationToken:proof}),'PHONE_VERIFICATION_REQUIRED');
  for(const p of ['bad','+821000000000',1000000000])await rejects(()=>f.service.sendCode({phone:p},'PHONE_AUTH'),'INVALID_PHONE');
  const g=fixture();const sent=await g.service.sendCode({phone},'PHONE_AUTH');
  await rejects(()=>g.service.sendCode({phone},'PHONE_AUTH'),'OTP_RESEND_LIMITED');
  const h=fixture();await h.repo.createUser({phone,nickname:'existing'},null);
  assert.deepEqual(await h.service.sendCode({phone},'PHONE_AUTH'),sent);
  assert.deepEqual(Object.keys(await h.service.verifyCode({phone,code:h.delivery.code},'PHONE_AUTH')).sort(),['expiresIn','verificationToken']);
});

test('concurrent verification, login and signup each consume credentials once',async()=>{
  const f=fixture();await f.service.sendCode({phone},'PHONE_AUTH');
  const verified=await Promise.allSettled([1,2].map(()=>f.service.verifyCode({phone,code:f.delivery.code},'PHONE_AUTH')));
  assert.equal(verified.filter(r=>r.status==='fulfilled').length,1);const verificationToken=verified.find(r=>r.status==='fulfilled').value.verificationToken;
  const logged=await Promise.allSettled([1,2].map(()=>f.service.phoneLogin({phone,verificationToken})));
  assert.equal(logged.filter(r=>r.status==='fulfilled').length,1);const pending=logged.find(r=>r.status==='fulfilled').value;
  const signed=await Promise.allSettled([1,2].map(()=>f.service.phoneSignup({...pending,nickname:'once'})));
  assert.equal(signed.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.repo.state.users.length,1);
});

test('social signup requires no SMS; providers stay separate and ignore unverified phone',async()=>{
  const f=fixture();for(const provider of ['KAKAO','NAVER','GOOGLE']){
    const pending=await f.service.social(provider,{identity:'same-id'});assert.deepEqual(pending.requiredFields,['nickname']);
    const issued=await f.service.socialSignup({...pending,nickname:provider,phone,userId:'99'});
    assert.equal(f.repo.state.users.at(-1).phone,null);assert.equal((await f.service.social(provider,{identity:'same-id'})).user.id,issued.user.id);
    await rejects(()=>f.service.socialSignup({...pending,nickname:'replay'}),'INVALID_SOCIAL_GRANT');
  }assert.equal(f.repo.state.users.length,3);assert.equal(f.delivery,undefined);
});

test('optional profile fields are validated; inactive accounts cannot phone-login',async()=>{
  const f=fixture(),pending=await f.pending();
  for(const patch of [{nickname:''},{birthDate:'2000-02-30'},{birthDate:'2030-01-01'},{name:''},{gender:'bad'}])await assert.rejects(()=>f.service.phoneSignup({...pending,nickname:'valid',...patch}));
  await f.service.phoneSignup({...pending,nickname:'valid',name:'Optional',birthDate:'2000-01-01',gender:'UNSPECIFIED'});
  f.repo.state.users[0].status='DELETED';f.advance(61);
  const proof=await f.verify();await rejects(()=>f.service.phoneLogin({phone,verificationToken:proof}),'INVALID_LOGIN');
});

test('HTTP phone flow, Swagger and mock-only SMS contract',async()=>{
  const f=fixture(),app=express();app.use(express.json());app.use('/api/auth',createAuthRouter(()=>f.service));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const call=async(path,body)=>{const res=await fetch(`http://127.0.0.1:${server.address().port}/api/auth${path}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:res.status,headers:res.headers,body:await res.json()};};
  try{
    const sent=await call('/phone/send-code',{phone});assert.equal(sent.status,200);assert.equal(sent.body.code,undefined);assert.equal(sent.body.requiresSignup,undefined);
    const verified=await call('/phone/verify-code',{phone,code:f.delivery.code});assert.equal(verified.status,200);
    const login=await call('/phone/login',{phone,...verified.body});assert.equal(login.status,200);assert(login.body.requiresSignup);
    const signup=await call('/phone/signup',{...login.body,nickname:'http'});assert.equal(signup.status,201);assert(signup.body.accessToken);assert.equal(signup.headers.get('cache-control'),'no-store');
    assert.equal((await call('/phone/signup',{...login.body,nickname:'again'})).status,401);
    assert.equal((await call('/token/refresh',{refreshToken:signup.body.refreshToken})).status,200);
  }finally{await new Promise(resolve=>server.close(resolve));}
  const spec=require('../swagger/authSwagger');assert.deepEqual(spec.schemas.PhoneSignup.required,['nickname','phoneSignupToken']);assert.deepEqual(spec.schemas.SocialSignup.required,['nickname','socialSignupToken']);
  const mock=getSmsProvider({NODE_ENV:'development',SMS_PROVIDER:'mock'});await mock.sendVerification({phone,code:'123456',purpose:'PHONE_AUTH'});assert.equal(mock.lastDelivery.purpose,'PHONE_AUTH');
  assert.equal(redact({otp:'123456',password:'private'}).otp,'[REDACTED]');
});
