const test = require('node:test');
const assert = require('node:assert/strict');
const { createAuthRepository } = require('../repositories/authRepository');
test('auth SQL binds injection payloads and preserves UTC/big integer IDs',async()=>{
  const calls=[];const pool={async execute(options,args){calls.push({options,args});return [[{user_id:'9007199254740993'}]];}};
  const repo=createAuthRepository(pool);const attack="x' OR 1=1 --";
  const user=await repo.userByPhone(attack);assert.equal(user.user_id,'9007199254740993');assert(!calls[0].options.sql.includes(attack));assert.deepEqual(calls[0].args,[attack]);assert.equal(calls[0].options.timezone,'Z');assert.equal(calls[0].options.bigNumberStrings,true);
  await repo.addProof('hash','phone','SIGNUP',new Date('2026-10-04T01:02:03.456Z'));
  assert.equal(calls[1].args[3],'2026-10-04 01:02:03.456');
});

test('social signup has no verified phone timestamp; phone signup binds verified identity',async()=>{
  const calls=[];const repo=createAuthRepository({async execute(options,args){calls.push({options,args});return [{insertId:1}];}});
  await repo.createUser({nickname:'social',phone:null,name:null,birthDate:null,gender:null},null);
  assert.match(calls[0].options.sql,/CASE WHEN \? IS NULL THEN NULL ELSE UTC_TIMESTAMP/);
  assert.deepEqual(calls[0].args,[null,'social',null,null,null,null,null,null,null,null]);
  await repo.createUser({nickname:'phone',phone:'01000000000',name:null,birthDate:null,gender:null},null);
  assert.deepEqual(calls[1].args,[null,'phone',null,'01000000000','01000000000',null,null,null,null,null]);
  await repo.createUser({nickname:'kakao',phone:null,email:'a@example.test',name:null,birthDate:null,gender:null},null);
  assert.match(calls[2].options.sql,/\(name,nickname,email,phone,/);
  assert.deepEqual(calls[2].args,[null,'kakao','a@example.test',null,null,null,null,null,null,null]);
});
test('email ownership check does not depend on the active_email generated column',async()=>{
  const calls=[];const repo=createAuthRepository({async execute(options,args){calls.push({options,args});return [[]];}});
  assert.equal(await repo.userByActiveEmail('a@example.test'),null);
  assert.match(calls[0].options.sql,/WHERE email = \? AND deleted_at IS NULL/);
  assert.doesNotMatch(calls[0].options.sql,/active_email/);
  assert.deepEqual(calls[0].args,['a@example.test']);
});
test('auth transactions commit successful work, roll back errors, always release',async()=>{
  const events=[];const connection={async beginTransaction(){events.push('begin');},async commit(){events.push('commit');},async rollback(){events.push('rollback');},release(){events.push('release');}};
  const repo=createAuthRepository({async getConnection(){return connection;}});
  assert.equal(await repo.transaction(async db=>{assert.equal(db,connection);return 7;}),7);
  await assert.rejects(()=>repo.transaction(async()=>{throw new Error('synthetic');}));assert.deepEqual(events,['begin','commit','release','begin','rollback','release']);
});

test('loginMethods: EMAIL for an email account; before the email migration (no email_verified_at) EMAIL is skipped, not an error', async () => {
  const pool = (hasColumn, row) => ({ async execute(options) {
    if (/user_social_account/.test(options.sql)) return [[{ provider: 'KAKAO' }]];
    if (/email_verified_at/.test(options.sql) && !hasColumn) throw Object.assign(new Error('Unknown column'), { code: 'ER_BAD_FIELD_ERROR' });
    return [[row]];
  } });
  assert.deepEqual(await createAuthRepository(pool(true, { phone: '01000000000', email_account: 1 })).loginMethods('1'), ['KAKAO', 'EMAIL', 'PHONE']);
  assert.deepEqual(await createAuthRepository(pool(true, { phone: null, email_account: 0 })).loginMethods('1'), ['KAKAO']);
  assert.deepEqual(await createAuthRepository(pool(false, { phone: null, email_account: 0 })).loginMethods('1'), ['KAKAO']);
  const broken = { async execute(options) { if (/user_social_account/.test(options.sql)) return [[]]; throw Object.assign(new Error('down'), { code: 'ECONNRESET' }); } };
  await assert.rejects(createAuthRepository(broken).loginMethods('1'), (e) => e.code === 'ECONNRESET');
});

test('email repository SQL: createEmailUser marks the email verified; codes and proofs bind values', async () => {
  const calls = [];
  const repo = createAuthRepository({ async execute(options, args) { calls.push({ sql: options.sql, args }); return [{ insertId: 5 }]; } });
  const user = await repo.createEmailUser({ nickname: 'n', email: 'a@mail.test', name: null, birthDate: null, gender: null }, '$2b$12$hash');
  assert.equal(user.user_id, '5');
  assert.match(calls[0].sql, /email_verified_at.*UTC_TIMESTAMP\(3\)/s);
  assert.deepEqual(calls[0].args, [null, 'n', 'a@mail.test', '$2b$12$hash', null, null]);
  await repo.addEmailProof('h', "x' OR 1=1 --", 'SIGNUP', new Date('2026-10-26T00:00:00.000Z'));
  assert.ok(!calls[1].sql.includes('OR 1=1'));
  assert.equal(calls[1].args[3], '2026-10-26 00:00:00.000');
});
