'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createRecentContentController } = require('../controllers/recentContentController');
const { createRecentContentRepository } = require('../repositories/recentContentRepository');
const { createAuthRepository } = require('../repositories/authRepository');
const { createAuthenticate } = require('../middleware/authenticate');
const { authorizeUser } = require('../middleware/authorizeUser');

async function fixture({ enabled = true } = {}) {
  const history = new Map(), calls = [];
  let sequence = 0;
  const repository = {
    async record(uid, cid) {
      calls.push({ uid, cid });
      if (cid === '404') return { status: 'CONTENT_NOT_FOUND' };
      if (cid === '500') throw Object.assign(new Error('synthetic'), { code: 'ER_TEST' });
      const row = { contentId: cid, lastViewedAt: new Date(1000 * ++sequence).toISOString() };
      history.set(`${uid}:${cid}`, row);
      return { status: 'RECORDED', ...row };
    },
    async list(uid, limit) {
      calls.push({ uid, limit });
      return [...history.entries()].filter(([key]) => key.startsWith(`${uid}:`)).map(([, row]) => row)
        .sort((a,b) => b.lastViewedAt.localeCompare(a.lastViewedAt)).slice(0, limit);
    },
  };
  const controller = createRecentContentController({ repository, enabled: () => enabled });
  const auth = createAuthenticate(() => ({ async authenticate(token) {
    if (!['A','B'].includes(token)) throw Object.assign(new Error('synthetic'), { status: 401, code: 'INVALID_ACCESS_TOKEN' });
    return { id: token === 'A' ? '7' : '8' };
  } }));
  const app = express();
  app.use(express.json());
  app.get('/api/recent-contents', auth, authorizeUser, controller.list);
  app.put('/api/contents/:contentId/view-history', auth, authorizeUser, controller.record);
  app.use((e,req,res,next) => res.status(e.status || 500).json({ success: false, code: e.code || 'INTERNAL_SERVER_ERROR' }));
  const server = await new Promise(resolve => { const s = app.listen(0,'127.0.0.1',() => resolve(s)); });
  return { calls, async close() { await new Promise(resolve => server.close(resolve)); },
    async request(method, path, { body, token = 'A' } = {}) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json(), cache: response.headers.get('Cache-Control') };
    },
  };
}

test('recent views: fresh clients, re-view order, user isolation and bounded list', async () => {
  const f = await fixture();
  try {
    assert.deepEqual((await f.request('GET','/api/recent-contents')).body.contents, []);
    for (const cid of ['9007199254740993','2','9007199254740993']) {
      const saved = await f.request('PUT',`/api/contents/${cid}/view-history`,{ body: {} });
      assert.equal(saved.status,200); assert.equal(saved.body.contentId,cid); assert.equal(saved.cache,'no-store');
    }
    const list = await f.request('GET','/api/recent-contents?limit=1');
    assert.deepEqual(list.body.contents.map(row => row.contentId),['9007199254740993']);
    assert.equal((await f.request('GET','/api/recent-contents')).body.contents.length,2);
    assert.deepEqual((await f.request('GET','/api/recent-contents',{ token:'B' })).body.contents,[]);
  } finally { await f.close(); }
});

test('recent views: missing/invalid JWT and forged identity never reach the repository', async () => {
  const f = await fixture();
  try {
    for (const token of [null,'expired']) assert.equal((await f.request('PUT','/api/contents/1/view-history',{ token })).status,401);
    assert.equal((await f.request('PUT','/api/contents/1/view-history',{body:{userId:'8'}})).status,403);
    assert.equal(f.calls.length,0);
  } finally { await f.close(); }
});

test('recent views: feature disabled blocks reads and writes without accessing DB', async () => {
  const f = await fixture({ enabled: false });
  try {
    for (const [method,path] of [['GET','/api/recent-contents'],['PUT','/api/contents/1/view-history']]) {
      const result = await f.request(method,path); assert.equal(result.status,503); assert.equal(result.body.code,'RECENT_CONTENT_DISABLED');
    }
    assert.equal(f.calls.length,0);
  } finally { await f.close(); }
});

test('recent views: invalid limit/IDs/body and client timestamps are rejected before DB', async () => {
  const f = await fixture();
  try {
    for (const query of ['limit=0','limit=51','limit=-1','limit=1.5','limit=1&limit=2','page=1','limit='])
      assert.equal((await f.request('GET',`/api/recent-contents?${query}`)).status,400);
    for (const cid of ['0','01','18446744073709551616','MOVIE'])
      assert.equal((await f.request('PUT',`/api/contents/${cid}/view-history`)).status,400);
    for (const body of [{userId:'7'},{lastViewedAt:'2020-01-01'},[],null])
      assert.equal((await f.request('PUT','/api/contents/1/view-history',{body})).status,400);
    assert.equal((await f.request('PUT','/api/contents/1/view-history?tmdbId=2')).status,400);
    assert.equal(f.calls.length,0);
  } finally { await f.close(); }
});

test('recent views: unavailable content is 404 and DB errors never claim success', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.request('PUT','/api/contents/404/view-history')).status,404);
    const failed = await f.request('PUT','/api/contents/500/view-history');
    assert.equal(failed.status,500); assert.equal(failed.body.code,'DATABASE_ERROR');
    assert.deepEqual((await f.request('GET','/api/recent-contents')).body.contents,[]);
  } finally { await f.close(); }
});

function sqlFixture({ inactive = false, missing = false, failPrune = false } = {}) {
  const calls = [], events = [];
  const db = {
    async execute(option,args) {
      const sql=option.sql; calls.push({sql,args});
      assert.equal(option.timezone,'Z'); assert.equal(option.bigNumberStrings,true);
      if (sql.startsWith('SELECT user_id')) return [inactive ? [] : [{user_id:'7'}]];
      if (sql.startsWith('SELECT content_id FROM content ')) return [missing ? [] : [{content_id:'9007199254740993'}]];
      if (sql.startsWith('SELECT content_id FROM user_content_view_history')) return [[{content_id:'9007199254740993'}]];
      if (sql.includes('NOT IN') && failPrune) throw Object.assign(new Error('synthetic'),{code:'ER_TEST'});
      if (sql.startsWith('SELECT CAST(content_id')) return [[{contentId:'9007199254740993',lastViewedAt:'2026-10-17T00:00:00Z'}]];
      return [{affectedRows:1}];
    },
    async beginTransaction(){events.push('begin');}, async commit(){events.push('commit');},
    async rollback(){events.push('rollback');}, release(){events.push('release');},
  };
  return {calls,events,repo:createRecentContentRepository({getConnection:async()=>db,execute:db.execute})};
}

test('recent repository: UTC upsert, user lock, retention and capped pruning are atomic and scoped', async () => {
  const f=sqlFixture(); const saved=await f.repo.record('7','9007199254740993');
  assert.equal(saved.contentId,'9007199254740993'); assert.deepEqual(f.events,['begin','commit','release']);
  assert.match(f.calls[0].sql,/status='ACTIVE'.*deleted_at IS NULL FOR UPDATE/);
  assert.match(f.calls[1].sql,/deleted_at IS NULL FOR SHARE/);
  assert.match(f.calls[2].sql,/ON DUPLICATE KEY UPDATE[\s\S]*GREATEST\(UTC_TIMESTAMP\(6\), TIMESTAMPADD/);
  assert.deepEqual(f.calls[2].args,['7','9007199254740993']);
  assert.match(f.calls[3].sql,/user_id=\?.*INTERVAL 30 DAY/);
  assert.match(f.calls[4].sql,/WHERE user_id=\? ORDER BY last_viewed_at DESC,content_id DESC LIMIT 100/);
  assert.match(f.calls[5].sql,/WHERE user_id=\? AND content_id NOT IN \(\?\)/);
  assert.deepEqual(f.calls[5].args,['7','9007199254740993']);
});

test('recent repository: inactive/deleted user, missing/deleted content, and pruning errors roll back', async () => {
  for (const [options,status] of [[{inactive:true},'INACTIVE_USER'],[{missing:true},'CONTENT_NOT_FOUND']]) {
    const f=sqlFixture(options); assert.equal((await f.repo.record('7','1')).status,status);
    assert.deepEqual(f.events,['begin','rollback','release']); assert(!f.calls.some(call=>call.sql.startsWith('INSERT')));
  }
  const f=sqlFixture({failPrune:true}); await assert.rejects(f.repo.record('7','1'),{code:'ER_TEST'});
  assert.deepEqual(f.events,['begin','rollback','release']);
});

test('recent repository: list uses authenticated user, active content, expiry and stable descending order', async () => {
  const f=sqlFixture(); await f.repo.list('7',20);
  const {sql,args}=f.calls[0];
  assert.deepEqual(args,['7',20]); assert.match(sql,/c.deleted_at IS NULL/);
  assert.match(sql,/u.status='ACTIVE' AND u.deleted_at IS NULL/);
  assert.match(sql,/h.user_id=\?.*h.last_viewed_at > DATE_SUB/);
  assert.match(sql,/ORDER BY h.last_viewed_at DESC, h.content_id DESC LIMIT \?/);
});

test('withdrawal: enabled history is erased inside the caller transaction; disabled mode needs no table', async () => {
  for (const enabled of [false,true]) {
    const calls=[]; const db={async execute(option,args){calls.push({sql:option.sql,args});return [{affectedRows:1}];}};
    const repo=createAuthRepository(db,{recentContentEnabled:()=>enabled});
    await repo.withdrawUser('7',db);
    assert.equal(calls.length,enabled?2:1);
    if (enabled) assert.deepEqual(calls[0],{sql:'DELETE FROM user_content_view_history WHERE user_id=?',args:['7']});
    assert.match(calls.at(-1).sql,/status='DELETED'/);
  }
});

test('withdrawal: a history deletion failure rolls back session changes and prevents account deletion', async () => {
  const events=[],sql=[];
  const db={
    async execute(option) {
      sql.push(option.sql);
      if(option.sql.startsWith('SELECT * FROM `user`'))return [[{user_id:'7',status:'ACTIVE',deleted_at:null}]];
      if(option.sql.startsWith('DELETE FROM user_content_view_history'))throw Object.assign(new Error('synthetic'),{code:'ER_TEST'});
      return [{affectedRows:1}];
    },
    async beginTransaction(){events.push('begin');},async commit(){events.push('commit');},
    async rollback(){events.push('rollback');},release(){events.push('release');},
  };
  const repository=createAuthRepository({getConnection:async()=>db},{recentContentEnabled:()=>true});
  const service=require('../services/authService').createAuthService({repository,config:{},sms:()=>{},verifier:{}});
  await assert.rejects(service.withdraw({id:'7'}),{code:'ER_TEST'});
  assert.deepEqual(events,['begin','rollback','release']);
  assert(!sql.some(statement=>statement.startsWith('UPDATE `user` SET')));
});

test('recent documentation: existing routes preserved and new operations opt in with JWT', () => {
  const spec=require('../swagger/index');
  const router=require('../routes/contentRoutes');
  for (const [path,method] of [['/recent-contents','get'],['/contents/:contentId/view-history','put']]) {
    const route=router.stack.find(layer=>layer.route?.path===path)?.route;
    assert(route?.methods[method]); assert.equal(route.stack.length,3);
    assert.equal(route.stack[1].handle,authorizeUser);
  }
  for (const [path,method] of [['/api/recent-contents','get'],['/api/contents/{contentId}/view-history','put']]) {
    const op=spec.paths[path][method]; assert.deepEqual(op.security,[{bearerAuth:[]}]); assert(op.responses[503]); assert(op.responses[401]);
  }
});

test('recent views: production default is disabled when opt-in is absent', async () => {
  const old=process.env.RECENT_CONTENT_ENABLED;
  delete process.env.RECENT_CONTENT_ENABLED;
  try {
    const controller=createRecentContentController({repository:{list(){assert.fail('DB must not be called');}}});
    const res={status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};
    await controller.list({user:{id:'7'},query:{}},res);
    assert.equal(res.statusCode,503); assert.equal(res.body.code,'RECENT_CONTENT_DISABLED');
  } finally { if(old===undefined)delete process.env.RECENT_CONTENT_ENABLED; else process.env.RECENT_CONTENT_ENABLED=old; }
});
