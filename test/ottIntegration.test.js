const test = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const tmdbPath = require.resolve('../services/tmdbClient');
const cachePath = require.resolve('../services/memoryCache');

test('HEAD Swagger loads and agrees with the OTT-only OpenAPI schema', () => {
  const spec = require('../swagger/index');
  const doc = require('../openapi.json');
  const route = '/api/contents/{contentType}/{contentId}/detail';
  assert.deepEqual(Object.keys(spec.paths), Object.keys(doc.paths));
  const properties = value => value.paths[route].get.responses['200'].content['application/json'].schema.properties;
  assert.deepEqual(properties(spec).ottProviders, properties(doc).ottProviders);
  assert.deepEqual(properties(spec).ottProvidersStatus, properties(doc).ottProvidersStatus);
  assert(!Object.keys(spec.paths).some(p => /\/auth\/|\/chat$|\/me$/.test(p)));
});

async function fixture(t, provider) {
  const oldFetch = global.fetch, oldKey = process.env.TMDB_API_KEY;
  delete require.cache[tmdbPath]; delete require.cache[cachePath];
  process.env.TMDB_API_KEY = 'synthetic-verification';
  global.fetch = async (url, options) => {
    const pathname = new URL(url).pathname;
    if (pathname.endsWith('/watch/providers')) return provider(options);
    if (pathname.endsWith('/credits')) return {ok:true,json:async()=>({cast:[]})};
    if (pathname.endsWith('/videos')) return {ok:true,json:async()=>({results:[
      {key:'ordinary',name:'Trailer',site:'YouTube',type:'Trailer',official:false},
      {key:'official-title',name:'공식 예고편',site:'YouTube',type:'Trailer',official:false},
    ]})};
    if (/\/(similar|release_dates|content_ratings)$/.test(pathname)) return {ok:true,json:async()=>({results:[]})};
    return {ok:true,json:async()=>({id:101,title:'Synthetic',genres:[]})};
  };
  t.after(()=>{global.fetch=oldFetch;if(oldKey===undefined)delete process.env.TMDB_API_KEY;else process.env.TMDB_API_KEY=oldKey;delete require.cache[tmdbPath];delete require.cache[cachePath];});
  return require('../services/tmdbClient');
}
test('HEAD policy has no network retry and preserves existing video ordering', async t => {
  let attempts=0;
  const client=await fixture(t, async options=>{
    attempts++;assert(options.signal instanceof AbortSignal);
    if(attempts===1)throw new Error('synthetic network failure');
    return {ok:true,json:async()=>({results:{KR:{flatrate:[{provider_id:8,provider_name:'Synthetic'}]}}})};
  });
  const args={contentId:101,contentType:'MOVIE'};
  const first=await client.getContentPageDetailFromTmdb(args);
  assert.equal(attempts,1);assert.equal(first.ottProvidersStatus,'ERROR');
  const recovered=await client.getContentPageDetailFromTmdb(args);
  assert.equal(attempts,2);assert.equal(recovered.ottProvidersStatus,'AVAILABLE');
  assert.equal(recovered.videos[0].videoId,'ordinary');
});
test('provider response body has an overall five-second deadline', async t => {
  const signals=[];
  const client=await fixture(t,async options=>{
    signals.push(options.signal);

    return {ok:true,json:()=>new Promise((resolve,reject)=>{
      const keepAlive=setTimeout(()=>reject(new Error('deadline missing')),8000);
      const abort=()=>{clearTimeout(keepAlive);reject(options.signal.reason);};
      if(options.signal.aborted)abort();else options.signal.addEventListener('abort',abort,{once:true});
    })};
  });
  const start=performance.now();
  const result=await client.getContentPageDetailFromTmdb({contentId:101,contentType:'MOVIE'});
  const elapsed=performance.now()-start;
  assert.equal(result.ottProvidersStatus,'ERROR');assert.deepEqual(result.ottProviders,[]);
  assert.equal(signals.length,1);assert(elapsed>=4700&&elapsed<6500,`elapsed ${elapsed}`);
  assert.equal(result.content.title,'Synthetic');
});
