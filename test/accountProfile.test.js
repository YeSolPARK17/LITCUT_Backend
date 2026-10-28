const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const { createAuthService } = require('../services/authService');
const { createAuthRepository } = require('../repositories/authRepository');
const { getAuthConfig } = require('../config/auth');
const { createMemoryRepository } = require('./helpers/authMemoryRepository');
const { createAuthRouter } = require('../routes/authRoutes');

// 2026-10-17 01:00 KST: "today" for birthDate validation is 2026-10-17.
const fixture = () => {
  const repo = createMemoryRepository();
  const now = new Date('2026-10-16T16:00:00Z');
  const config = getAuthConfig({ JWT_SECRET:crypto.randomBytes(32).toString('hex'),AUTH_OTP_SECRET:crypto.randomBytes(32).toString('hex') });
  const service = createAuthService({repository:repo,config,clock:()=>now,sms:()=>({async sendVerification(){}}),verifier:{async verify(provider,body){return {providerUserId:body.identity};}}});
  const kakao = async (identity='kakao-1',nickname='first') => {
    const pending = await service.social('KAKAO',{identity});
    return service.socialSignup({socialSignupToken:pending.socialSignupToken,nickname});
  };
  const current = async issued => service.authenticate(issued.accessToken);
  return {repo,service,kakao,current};
};
const rejects = (fn,code) => assert.rejects(fn,e=>e.code===code);

test('PATCH /me updates each field and answers in the GET /me shape',async()=>{
  const f=fixture(),me=await f.current(await f.kakao());
  const updated=await f.service.updateMe({nickname:'renamed',name:'홍길동',birthDate:'2000-02-29',gender:'FEMALE',profileImageUrl:'https://cdn.example.com/a.png'},me);
  assert.deepEqual(updated,{user:{id:'1',nickname:'renamed',email:null,name:'홍길동',birthDate:'2000-02-29',gender:'FEMALE',profileImageUrl:'https://cdn.example.com/a.png'}});
  assert.deepEqual(await f.service.me(me),updated);
  for(const [field,value] of [['nickname','solo'],['name','이름'],['birthDate','1999-12-31'],['gender','OTHER'],['profileImageUrl','https://img.example.com/p.png']]){
    const result=await f.service.updateMe({[field]:value},me);assert.equal(result.user[field],value);
  }
});

test('omitted fields are kept and null clears; nickname cannot be null or blank',async()=>{
  const f=fixture(),me=await f.current(await f.kakao());
  await f.service.updateMe({name:'이름',birthDate:'2001-01-01',gender:'MALE',profileImageUrl:'https://cdn.example.com/a.png'},me);
  const kept=await f.service.updateMe({gender:'UNSPECIFIED'},me);
  assert.deepEqual(kept.user,{id:'1',nickname:'first',email:null,name:'이름',birthDate:'2001-01-01',gender:'UNSPECIFIED',profileImageUrl:'https://cdn.example.com/a.png'});
  const cleared=await f.service.updateMe({name:null,birthDate:null,gender:null,profileImageUrl:null},me);
  assert.deepEqual(cleared.user,{id:'1',nickname:'first',email:null,name:null,birthDate:null,gender:null,profileImageUrl:null});
  for(const nickname of [null,'','   ',123])await rejects(()=>f.service.updateMe({nickname},me),'INVALID_NICKNAME');
  assert.equal((await f.service.me(me)).user.nickname,'first');
});

test('duplicate nickname is 409; the caller may keep or re-case its own nickname',async()=>{
  const f=fixture(),me=await f.current(await f.kakao('kakao-1','first'));await f.kakao('kakao-2','taken');
  await rejects(()=>f.service.updateMe({nickname:'taken'},me),'NICKNAME_UNAVAILABLE');
  await rejects(()=>f.service.updateMe({nickname:'TAKEN'},me),'NICKNAME_UNAVAILABLE');
  assert.equal((await f.service.updateMe({nickname:'first',name:'kept'},me)).user.nickname,'first');
  assert.equal((await f.service.updateMe({nickname:'First'},me)).user.nickname,'First');
});

test('a nickname taken between check and UPDATE still maps to 409',async()=>{
  const f=fixture(),me=await f.current(await f.kakao());
  f.repo.userByNickname=async()=>null;f.repo.updateProfile=async()=>{throw Object.assign(new Error('dup'),{code:'ER_DUP_ENTRY'});};
  await rejects(()=>f.service.updateMe({nickname:'race'},me),'NICKNAME_UNAVAILABLE');
});

test('PATCH /me validation failures are 400 and change nothing',async()=>{
  const f=fixture(),me=await f.current(await f.kakao());
  const cases=[
    [{birthDate:'2026-10-18'},'INVALID_BIRTH_DATE'],[{birthDate:'2026-02-30'},'INVALID_BIRTH_DATE'],[{birthDate:'2000-1-01'},'INVALID_BIRTH_DATE'],[{birthDate:'1899-12-31'},'INVALID_BIRTH_DATE'],
    [{gender:'male'},'INVALID_GENDER'],[{gender:''},'INVALID_GENDER'],
    [{name:''},'INVALID_NAME'],[{name:'x'.repeat(101)},'INVALID_NAME'],
    [{nickname:'x'.repeat(101)},'INVALID_NICKNAME'],[{nickname:'deleted_7'},'INVALID_NICKNAME'],[{nickname:'Deleted_x'},'INVALID_NICKNAME'],
    [{profileImageUrl:'http://cdn.example.com/a.png'},'INVALID_PROFILE_IMAGE_URL'],[{profileImageUrl:'javascript:alert(1)'},'INVALID_PROFILE_IMAGE_URL'],
    [{profileImageUrl:'https://user:pw@cdn.example.com/a.png'},'INVALID_PROFILE_IMAGE_URL'],[{profileImageUrl:`https://cdn.example.com/${'a'.repeat(480)}`},'INVALID_PROFILE_IMAGE_URL'],
    [{profileImageUrl:'https://cdn.example.com/a b.png'},'INVALID_PROFILE_IMAGE_URL'],[{profileImageUrl:'/relative.png'},'INVALID_PROFILE_IMAGE_URL'],
    [{id:'2'},'FIELD_NOT_EDITABLE'],[{email:'a@example.com'},'FIELD_NOT_EDITABLE'],[{phone:'01000000000'},'FIELD_NOT_EDITABLE'],[{status:'DELETED'},'FIELD_NOT_EDITABLE'],[{nickname:'ok',unknown:1},'FIELD_NOT_EDITABLE'],
    [{},'EMPTY_PROFILE_UPDATE'],[[],'INVALID_REQUEST'],[null,'INVALID_REQUEST'],
  ];
  for(const [body,code] of cases)await rejects(()=>f.service.updateMe(body,me),code);
  assert.equal((await f.service.updateMe({birthDate:'2026-10-17'},me)).user.birthDate,'2026-10-17');
  assert.equal((await f.service.updateMe({profileImageUrl:`https://cdn.example.com/${'a'.repeat(476)}`},me)).user.profileImageUrl.length,500);
  assert.equal(f.repo.state.users[0].nickname,'first');assert.equal(f.repo.state.users[0].status,'ACTIVE');
});

test('withdraw soft-deletes, clears PII, revokes every session and refresh, removes social link',async()=>{
  const f=fixture(),issued=await f.kakao();const me=await f.current(issued);
  await f.service.updateMe({name:'이름',birthDate:'2000-01-01',gender:'MALE',profileImageUrl:'https://cdn.example.com/a.png'},me);
  Object.assign(f.repo.state.users[0],{phone:'01000000000',phone_verified_at:new Date(),email:'legacy@example.com'});
  const second=await f.service.social('KAKAO',{identity:'kakao-1'}); // second device session
  assert.deepEqual(await f.service.withdraw(me),{success:true});
  const user=f.repo.state.users[0];
  assert.equal(user.status,'DELETED');assert(user.deleted_at instanceof Date);assert.equal(user.nickname,'deleted_1');
  for(const k of ['name','phone','phone_verified_at','birth_date','gender','profile_image_url'])assert.equal(user[k],null,k);
  assert(Object.values(f.repo.state.sessions).length>=2&&Object.values(f.repo.state.sessions).every(s=>s.revoked));
  assert(Object.values(f.repo.state.refresh).every(r=>r.used));
  assert.equal(f.repo.state.social.length,0);
  for(const token of [issued,second]){
    await rejects(()=>f.service.authenticate(token.accessToken),'INVALID_ACCESS_TOKEN');
    await rejects(()=>f.service.refresh(token),'INVALID_REFRESH_TOKEN');
  }
  await rejects(()=>f.service.withdraw(me),'INVALID_ACCESS_TOKEN');
  await rejects(()=>f.service.me(me),'INVALID_ACCESS_TOKEN');
});

test('the same Kakao account re-signs up as a new user and may reuse the old nickname',async()=>{
  const f=fixture(),me=await f.current(await f.kakao('kakao-1','first'));
  await f.service.withdraw(me);
  const pending=await f.service.social('KAKAO',{identity:'kakao-1'});
  assert.equal(pending.requiresSignup,true);
  const again=await f.service.socialSignup({socialSignupToken:pending.socialSignupToken,nickname:'first'});
  assert.equal(again.user.id,'2');assert.deepEqual(f.repo.state.social.map(s=>String(s.user_id)),['2']);
  assert.equal(f.repo.state.users[0].status,'DELETED');
});

test('withdraw is one transaction: a late failure rolls everything back',async()=>{
  const f=fixture(),issued=await f.kakao();const me=await f.current(issued);
  f.repo.withdrawUser=async()=>{throw new Error('synthetic failure');};
  await assert.rejects(()=>f.service.withdraw(me),/synthetic failure/);
  assert.equal(f.repo.state.users[0].status,'ACTIVE');assert.equal(f.repo.state.users[0].nickname,'first');
  assert.equal(f.repo.state.social.length,1);
  assert(Object.values(f.repo.state.sessions).every(s=>!s.revoked));assert(Object.values(f.repo.state.refresh).every(r=>!r.used));
  assert.equal((await f.service.authenticate(issued.accessToken)).id,'1');
});

test('withdraw stops when the user row was not updated',async()=>{
  const f=fixture(),me=await f.current(await f.kakao());
  f.repo.withdrawUser=async()=>({affectedRows:0});
  await rejects(()=>f.service.withdraw(me),'ACCOUNT_CONFLICT');
  assert.equal(f.repo.state.social.length,1);assert.equal(f.repo.state.users[0].status,'ACTIVE');
});

test('HTTP: PATCH and DELETE /me need Bearer; old token is 401 after DELETE',async()=>{
  const f=fixture(),issued=await f.kakao();
  const app=express();app.use(express.json());app.use('/api/auth',createAuthRouter(()=>f.service));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const call=async(method,body,token)=>{
    const res=await fetch(`http://127.0.0.1:${server.address().port}/api/auth/me`,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
    return {status:res.status,cache:res.headers.get('cache-control'),body:await res.json()};
  };
  try{
    for(const method of ['PATCH','DELETE'])assert.deepEqual((await call(method,method==='PATCH'?{name:'x'}:undefined)).body.code,'AUTHENTICATION_REQUIRED');
    assert.equal((await call('PATCH',{name:'x'},'not-a-jwt')).status,401);
    const patched=await call('PATCH',{name:'이름',gender:'OTHER'},issued.accessToken);
    assert.equal(patched.status,200);assert.equal(patched.cache,'no-store');
    assert.deepEqual(patched.body,(await call('GET',undefined,issued.accessToken)).body);
    const bad=await call('PATCH',{email:'a@example.com'},issued.accessToken);
    assert.equal(bad.status,400);assert.deepEqual(bad.body,{success:false,code:'FIELD_NOT_EDITABLE',message:'FIELD_NOT_EDITABLE'});
    assert.equal((await call('PATCH',{},issued.accessToken)).body.code,'EMPTY_PROFILE_UPDATE');
    await f.kakao('kakao-2','taken');
    const conflict=await call('PATCH',{nickname:'taken'},issued.accessToken);assert.equal(conflict.status,409);assert.equal(conflict.body.code,'NICKNAME_UNAVAILABLE');
    const removed=await call('DELETE',undefined,issued.accessToken);
    assert.equal(removed.status,200);assert.deepEqual(removed.body,{success:true});assert.equal(removed.cache,'no-store');
    for(const method of ['GET','PATCH','DELETE']){
      const after=await call(method,method==='PATCH'?{name:'y'}:undefined,issued.accessToken);
      assert.equal(after.status,401);assert.equal(after.body.code,'INVALID_ACCESS_TOKEN');
    }
  }finally{await new Promise(resolve=>server.close(resolve));}
});

test('SQL: profile columns come from a fixed map and values are bound',async()=>{
  const calls=[];const repo=createAuthRepository({async execute(options,args){calls.push({options,args});return [{affectedRows:1}];}});
  await repo.updateProfile('9007199254740993',{name:null,birthDate:'2000-01-01',profileImageUrl:"https://x.example.com/'; DROP TABLE user; --"});
  assert.equal(calls[0].options.sql,"UPDATE `user` SET name=?,birth_date=?,profile_image_url=?,profile_image_source=? WHERE user_id=? AND status='ACTIVE' AND deleted_at IS NULL");
  assert.deepEqual(calls[0].args,[null,'2000-01-01',"https://x.example.com/'; DROP TABLE user; --",'USER','9007199254740993']);
  assert.equal(calls[0].options.timezone,'Z');
  assert.equal(await repo.updateProfile('1',{['nickname=1, status']:'x'}),null);assert.equal(calls.length,1);
});

test('SQL: withdraw runs child-to-parent in one transaction and never touches records or onboarding',async()=>{
  const sql=[];const events=[];
  const connection={
    async beginTransaction(){events.push('begin');},async commit(){events.push('commit');},async rollback(){events.push('rollback');},release(){events.push('release');},
    async execute(options,args){sql.push(options.sql);if(options.sql.startsWith('SELECT * FROM `user`'))return [[{user_id:'5',nickname:'n',status:'ACTIVE',deleted_at:null}]];return [{affectedRows:1}];},
  };
  const repository=createAuthRepository({getConnection:async()=>connection});
  const config=getAuthConfig({JWT_SECRET:crypto.randomBytes(32).toString('hex'),AUTH_OTP_SECRET:crypto.randomBytes(32).toString('hex')});
  const service=createAuthService({repository,config,sms:()=>{},verifier:{}});
  await service.withdraw({id:'5',sessionId:'s'});
  assert.deepEqual(events,['begin','commit','release']);
  assert.match(sql[0],/FROM `user` WHERE user_id = \? FOR UPDATE/);
  assert.match(sql[1],/^UPDATE auth_refresh_token rt INNER JOIN auth_session s/);
  assert.match(sql[2],/^UPDATE auth_session SET revoked=true WHERE user_id=\?/);
  assert.match(sql[3],/^DELETE FROM user_social_account WHERE user_id=\?/);
  assert.match(sql[4],/status='DELETED',deleted_at=UTC_TIMESTAMP\(\),nickname=CONCAT\('deleted_',user_id\),name=NULL,email=NULL,phone=NULL,phone_verified_at=NULL,birth_date=NULL,gender=NULL,profile_image_url=NULL/);
  assert.equal(sql.length,5);
  assert(!sql.some(s=>/onboarding|user_preferred|record|review|favorite|recommendation|user_content_status/i.test(s)));
});

test('Swagger documents PATCH/DELETE /me with Bearer, body rules and error codes',()=>{
  const spec=require('../swagger/index');const me=spec.paths['/api/auth/me'];
  for(const method of ['get','patch','delete'])assert.deepEqual(me[method].security,[{bearerAuth:[]}]);
  assert.deepEqual(Object.keys(spec.components.schemas.ProfileUpdate.properties),['nickname','name','birthDate','gender','profileImageUrl']);
  assert.equal(spec.components.schemas.ProfileUpdate.additionalProperties,false);
  assert.equal(spec.components.schemas.ProfileUpdate.properties.nickname.nullable,undefined);
  assert(me.patch.responses[400].content['application/json'].examples.FIELD_NOT_EDITABLE);
  assert(me.patch.responses[409].content['application/json'].examples.NICKNAME_UNAVAILABLE);
  assert.deepEqual(me.delete.responses[200].content['application/json'].example,{success:true});
});

test('every nickname-accepting path rejects the reserved deleted_ prefix; other rules unchanged',async()=>{
  const v=require('../services/authValidation');
  for(const nick of ['deleted_1','DELETED_x','Deleted_','  deleted_9  ']){
    assert.throws(()=>v.nickname(nick),e=>e.code==='INVALID_NICKNAME');
    assert.throws(()=>v.signupProfile({nickname:nick}),e=>e.code==='INVALID_NICKNAME');
    assert.throws(()=>v.profile({nickname:nick,name:'n',phone:'01000000000',birthDate:'2000-01-01',gender:'MALE'}),e=>e.code==='INVALID_NICKNAME');
  }
  for(const nick of ['deleted','deleted-1','undeleted_1','deletedx_1','삭제_1',' ok '])assert.equal(v.nickname(nick),nick.trim());
  for(const bad of ['','   ','x'.repeat(101),'a\nb',null,7])assert.throws(()=>v.nickname(bad),e=>e.code==='INVALID_NICKNAME');
  assert.equal(v.nickname('x'.repeat(100)).length,100);
});

test('Kakao and phone signup reject deleted_ nicknames without consuming the signup grant',async()=>{
  const f=fixture();
  const pending=await f.service.social('KAKAO',{identity:'kakao-9'});
  await rejects(()=>f.service.socialSignup({socialSignupToken:pending.socialSignupToken,nickname:'deleted_1'}),'INVALID_NICKNAME');
  assert.equal(f.repo.state.users.length,0);
  assert.equal((await f.service.socialSignup({socialSignupToken:pending.socialSignupToken,nickname:'fine'})).user.nickname,'fine');

  const repo=createMemoryRepository();let code;
  const config=getAuthConfig({JWT_SECRET:crypto.randomBytes(32).toString('hex'),AUTH_OTP_SECRET:crypto.randomBytes(32).toString('hex')});
  const service=createAuthService({repository:repo,config,clock:()=>new Date('2026-10-16T16:00:00Z'),sms:()=>({async sendVerification(input){code=input.code;}}),verifier:{}});
  await service.sendCode({phone:'01000000000'},'PHONE_AUTH');
  const {verificationToken}=await service.verifyCode({phone:'01000000000',code},'PHONE_AUTH');
  const phonePending=await service.phoneLogin({phone:'01000000000',verificationToken});
  await rejects(()=>service.phoneSignup({phoneSignupToken:phonePending.phoneSignupToken,nickname:'Deleted_2'}),'INVALID_NICKNAME');
  assert.equal(repo.state.users.length,0);
  assert.equal((await service.phoneSignup({phoneSignupToken:phonePending.phoneSignupToken,nickname:'phone-user'})).user.nickname,'phone-user');
});

test('check-nickname applies the same rule over HTTP',async()=>{
  const f=fixture();await f.kakao('kakao-1','taken');
  await rejects(()=>f.service.checkNickname({nickname:'deleted_1'}),'INVALID_NICKNAME');
  const app=express();app.use(express.json());app.use('/api/auth',createAuthRouter(()=>f.service));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const check=async nick=>{const res=await fetch(`http://127.0.0.1:${server.address().port}/api/auth/check-nickname?nickname=${encodeURIComponent(nick)}`);return {status:res.status,body:await res.json()};};
  try{
    assert.deepEqual(await check('deleted_1'),{status:400,body:{success:false,code:'INVALID_NICKNAME',message:'INVALID_NICKNAME'}});
    assert.deepEqual(await check('taken'),{status:200,body:{available:false}});
    assert.deepEqual(await check('free'),{status:200,body:{available:true}});
  }finally{await new Promise(resolve=>server.close(resolve));}
});
