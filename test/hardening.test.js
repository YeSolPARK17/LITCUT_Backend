const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const express = require('express');
const { createCorsMiddleware } = require('../config/security');
const { redact } = require('../utils/redact');

const root = path.join(__dirname, '..');
const isolated = (script, env = {}) => {
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: root, encoding: 'utf8', timeout: 15000,
    // Host credentials/flags can be short values (e.g. "0") and cause the redactor
    // to mask synthetic diagnostics. Only explicit fixture secrets belong here.
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/authorization|cookie|password|passwd|secret|token|apikey|credential|phone|birthdate|name|smscode|otp/i.test(key.replace(/[^a-z0-9]/gi, '')))), ...env },
  });
  // Do not print child output, which may contain the synthetic leak sentinels.
  assert.equal(result.error, undefined, 'isolated check could not complete');
  assert.equal(result.status, 0, 'isolated security check failed');
};

const corsRequest = async (env, origin, method = 'GET') => {
  const app = express();
  app.use(createCorsMiddleware(env));
  app.get('/probe', (req, res) => res.json({ status: 'ok' }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const headers = origin === undefined ? {} : { Origin: origin };
    if (method === 'OPTIONS') headers['Access-Control-Request-Method'] = 'PUT';
    const response = await fetch(`http://127.0.0.1:${server.address().port}/probe`, { method, headers });
    await response.text();
    return { status: response.status, origin: response.headers.get('access-control-allow-origin'),
      credentials: response.headers.get('access-control-allow-credentials') };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

test('development preserves permissive missing/empty CORS and explicit allowlists', async () => {
  for (const value of [undefined, '', '*']) {
    const result = await corsRequest({ NODE_ENV: 'development', CORS_ORIGINS: value }, 'http://localhost:5173');
    assert.equal(result.origin, 'http://localhost:5173');
  }
  assert.equal((await corsRequest({ CORS_ORIGINS: 'http://localhost:5173' }, 'https://other.invalid')).origin, null);
});

for (const [label, value] of Object.entries({
  missing: undefined, empty: '', whitespace: '  ', wildcard: '*', malformed: 'not-an-origin',
  mixed: 'https://app.example,*', path: 'https://app.example/api',
  credentials: 'https://user:pass@app.example', opaque: 'null',
  wildcardHost: 'https://*.example', query: 'https://app.example?token=test',
})) {
  test(`production CORS fails closed: ${label}`, async () => {
    const env = { NODE_ENV: 'production', CORS_ORIGINS: value, CORS_CREDENTIALS: 'true' };
    const result = await corsRequest(env, 'https://app.example');
    assert.equal(result.status, 200); // CORS is browser response policy, not API authorization.
    assert.equal(result.origin, null);
    assert.equal(result.credentials, null);
    assert.equal((await corsRequest(env, 'https://app.example', 'OPTIONS')).origin, null);
  });
}

test('production allows exact origins/preflight and keeps native no-Origin requests working', async () => {
  const env = { NODE_ENV: 'production', CORS_ORIGINS: 'https://app.example, https://docs.example', CORS_CREDENTIALS: 'true' };
  const result = await corsRequest(env, 'https://app.example', 'OPTIONS');
  assert.equal(result.status, 204);
  assert.equal(result.origin, 'https://app.example');
  assert.equal(result.credentials, 'true');
  assert.equal((await corsRequest(env, 'https://app.example.attacker.invalid')).origin, null);
  assert.equal((await corsRequest({ NODE_ENV: 'production' }, undefined)).status, 200);
});

test('redaction handles nested secrets, case/separators, arrays, cycles without mutating input', () => {
  const source = { method: 'GET', nested: [{ Authorization: 'Bearer synthetic',
    password: 'synthetic', accessToken: 'synthetic', refresh_token: 'synthetic',
    'X-API-Key': 'synthetic', cookie: 'synthetic', DB_PASSWORD: 'synthetic' }] };
  source.loop = source;
  const result = redact(source);
  assert.equal(result.method, 'GET');
  assert(Object.values(result.nested[0]).every((value) => value === '[REDACTED]'));
  assert.equal(result.loop, '[Circular]');
  assert.equal(source.nested[0].password, 'synthetic');
});

test('redaction masks configured secrets, labeled text, URL credentials and raw Error details', () => {
  isolated(`
    const assert=require('node:assert/strict');
    const {redact,redactText}=require('./utils/redact');
    const input='unlabeled '+process.env.DB_PASSWORD+' '+encodeURIComponent(process.env.DB_PASSWORD)
      +' Bearer fake-bearer-value apiKey=fake-api-value password="fake spaced value"'
      +' mysql://fake-user:fake-password@db.invalid/db';
    const output=redactText(input);
    for(const value of [process.env.DB_PASSWORD,encodeURIComponent(process.env.DB_PASSWORD),
      'fake-bearer-value','fake-api-value','fake spaced value','fake-user','fake-password'])
      assert(!output.includes(value));
    const e=Object.assign(new Error('unlabeled personal data'),{code:'ER_TEST',sql:'sensitive SQL',cause:'secret'});
    assert.deepEqual(redact(e),{code:'ER_TEST',message:'[REDACTED]'});
    for(const input of ['{"cookie":"fake-cookie-value"}', 'API Key: fake-cookie-value',
      'Cookie: sid=fake-cookie-value; theme=private', 'cookie=sid=fake-cookie-value'])
      assert(!redactText(input).includes('fake-cookie-value'));
  `, { DB_PASSWORD: 'fake/db+password' });
});

test('file and console logs omit query/body/header/response/error secrets but retain request diagnostics', () => {
  isolated(`
    const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
    const {EventEmitter}=require('node:events');
    process.env.LOG_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'litcut-redaction-test-'));
    process.env.LOG_FILE_ENABLED='true';process.env.LOG_CONSOLE_ENABLED='true';
    const captured=[];console.log=(line)=>captured.push(line);
    const {requestLogger,logException}=require('./utils/logger');
    const marker='synthetic-private-sentinel';
    const req={originalUrl:'/api/example?apiKey='+marker+'&unknown='+marker,
      method:'POST',route:{path:'/example'},headers:{authorization:'Bearer '+marker,
      cookie:marker,'x-request-id':marker,'user-agent':marker,'x-forwarded-for':marker},body:{password:marker}};
    const res=new EventEmitter();res.locals={};res.statusCode=500;res.setHeader=()=>{};res.json=()=>res;
    requestLogger(req,res,()=>{});
    res.json({code:'DATABASE_ERROR',message:marker,password:marker});res.emit('finish');
    logException(Object.assign(new Error(marker),{code:'ER_TEST',sql:marker}),req);
    const deadline=Date.now()+5000;
    (async()=>{
      let files='';
      while(Date.now()<deadline){
        files=fs.readdirSync(process.env.LOG_DIR).map(f=>fs.readFileSync(path.join(process.env.LOG_DIR,f),'utf8')).join('');
        if(files.trim().split('\\n').length===3)break;
        await new Promise(r=>setTimeout(r,20));
      }
      assert.equal(files.trim().split('\\n').length,3);
      assert.equal(captured.length,3);assert(!files.includes(marker));assert(!captured.join('').includes(marker));
      const entry=JSON.parse(captured[0]);assert.equal(entry.method,'POST');assert.equal(entry.path,'/api/example');
      assert.equal(entry.statusCode,500);assert.equal(typeof entry.durationMs,'number');
      assert.match(entry.requestId,/^[0-9a-f-]{36}$/);
      assert(!('stack' in JSON.parse(captured[2])));
    })().catch(()=>{process.exitCode=1});
  `);
});

test('production health and Swagger work with closed CORS and mocked startup DB only', () => {
  isolated(`
    const assert=require('node:assert/strict');
    const {once}=require('node:events');
    Object.assign(process.env,{NODE_ENV:'production',CORS_ORIGINS:'',PORT:'0',HOST:'127.0.0.1',
      PUBLIC_BASE_URL:'/',LOG_FILE_ENABLED:'false',LOG_CONSOLE_ENABLED:'false',
      DB_HOST:'127.0.0.1',DB_PORT:'3306',DB_USER:'test',DB_PASSWORD:'synthetic',DB_NAME:'test'});
    require('./config/env').loadEnv=()=>{};
    let queries=0;require.cache[require.resolve('./config/db')]={exports:{query:async(sql)=>{
      assert.equal(sql,'SELECT 1');queries++;return [[]];}}};
    console.log=()=>{};
    (async()=>{
      const app=require('./app');const server=await app.startServer();
      try{
        if(!server.listening)await once(server,'listening');
        const base='http://127.0.0.1:'+server.address().port;
        for(const route of ['/health','/api-docs/','/api-docs/swagger-ui.css','/api-docs/swagger-ui-init.js','/api-docs.json']){
          const r=await fetch(base+route);assert.equal(r.status,200);
          if(route==='/health')assert.deepEqual(await r.json(),{status:'ok',message:'LITCUT backend is running',similarityProvider:'disabled'});
          else if(route==='/api-docs.json')assert.equal((await r.json()).servers[0].url,'/');
          else await r.text();
        }
        assert.equal(queries,1);
      }finally{await new Promise(r=>server.close(r))}
    })().catch(()=>{process.exitCode=1});
  `);
});

test('DB config loads supplied environment and rejects invalid port without connecting', () => {
  isolated(`
    const assert=require('node:assert/strict');
    Object.assign(process.env,{DB_HOST:'db.invalid',DB_PORT:'3307',DB_USER:'test',DB_PASSWORD:'synthetic',DB_NAME:'test',DB_CONNECTION_LIMIT:'4'});
    const env=require('./config/env');env.validateEnv();let options;
    require.cache[require.resolve('mysql2/promise')]={exports:{createPool:(o)=>{options=o;return {}}}};
    require('./config/db');
    assert.equal(options.host,'db.invalid');assert.equal(options.port,3307);
    assert.equal(options.connectionLimit,4);assert.equal(options.password,process.env.DB_PASSWORD);
    process.env.DB_PORT='invalid';assert.throws(()=>env.validateEnv(),/DB_PORT/);
  `);
});

test('fresh schema covers runtime columns, preserves constraints, and separates reference seed', () => {
  const schema = fs.readFileSync(path.join(root, 'scripts/schema.sql'), 'utf8');
  const tables = Object.fromEntries([...schema.matchAll(/CREATE TABLE `([^`]+)` \(([\s\S]*?)\) ENGINE=/g)]
    .map((match) => [match[1], match[2]]));
  assert.equal(Object.keys(tables).length, 13);
  const required = {
    content: ['content_id','tmdb_id','title','content_type','release_year','release_date','overview','poster_url','popularity','vote_average','created_at','updated_at','deleted_at'],
    user: ['user_id','nickname','email','password','status','deleted_at'],
    user_content_status: ['user_content_id','user_id','content_id','watch_status','is_favorite','first_recorded_at','last_recorded_at','completed_at','deleted_at','active_user_id','active_content_id'],
    scene_record: ['scene_record_id','user_id','content_id','episode_number','scene_title','scene_time','scene_end_time','image_url','one_line_review','display_order','created_at','updated_at','deleted_at'],
    overall_review: ['overall_review_id','user_id','content_id','review_text','created_at','updated_at','deleted_at'],
    episode_record: ['episode_record_id','user_id','content_id','episode_number','review_text','created_at','updated_at','deleted_at'],
    episode_record_emotion: ['episode_record_id','emotion_id'], emotion: ['emotion_id','emotion_name','chip_image_url'],
    recommendation: ['recommendation_id','user_id','content_id','created_at','updated_at'],
    genre: ['genre_id','genre_name'], content_genre: ['content_id','genre_id'],
    ott_provider: ['ott_id','ott_name'], content_ott: ['content_id','ott_id'],
  };
  for (const [table, columns] of Object.entries(required)) {
    const actual = new Set([...tables[table].matchAll(/^  `([^`]+)` /gm)].map((m) => m[1]));
    for (const column of columns) assert(actual.has(column), `${table}.${column} is absent`);
  }
  assert.match(tables.recommendation, /`updated_at` datetime DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP/);
  assert.match(tables.user_content_status, /UNIQUE KEY `uk_active_user_content` \(`active_user_id`,`active_content_id`\)/);
  assert.match(tables.user_content_status, /REFERENCES `user`/);
  assert.match(tables.episode_record_emotion, /REFERENCES `emotion`/);
  assert(!/FOREIGN_KEY_CHECKS\s*=\s*0|CREATE TABLE IF NOT EXISTS|INSERT INTO|INSERT IGNORE/i.test(schema));
  const legacy = fs.readFileSync(path.join(root, 'scripts/create-user-content-status.sql'), 'utf8');
  assert.equal(legacy.slice(legacy.indexOf('CREATE TABLE')).trim(), schema.slice(schema.indexOf('CREATE TABLE `user_content_status`')).trim());
  assert(!/^tj\s*$/m.test(legacy));
  const seed = fs.readFileSync(path.join(root, 'scripts/seeds/reference-data.sql'), 'utf8');
  for (const [id, name] of ['설레요','놀랐어요','애매해요','화나요','슬퍼요'].entries()) assert(seed.includes(`(${id + 1}, '${name}')`));
  assert(!/INSERT INTO `?user\b|ON DUPLICATE|INSERT IGNORE/i.test(seed));
});
