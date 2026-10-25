// Local, single-user test harness only. Not mounted in the team's chat API.
require('../config/env').loadEnv();
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { recommendForUser } = require('../scripts/lib/demoRecommendationService');
const { createHybridRecommender } = require('../services/hybridRecommendationService');
const root = path.resolve(__dirname, '..');
const port = Number(process.env.HYBRID_DEMO_PORT || 4177);
const origin = `http://127.0.0.1:${port}`;
const token = randomBytes(32).toString('hex');
const python = process.env.RECOMMENDATION_PYTHON || path.join(root, 'recommendation/.venv/bin/python');
const features = process.env.RECOMMENDATION_FEATURE_PATH || path.join(root, 'recommendation/output/content_features.csv');
const catalog = JSON.parse(execFileSync(python, [path.join(__dirname, 'load_demo_catalog.py'), features], { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 }));
const run = createHybridRecommender({ recommend: recommendForUser });
let busy = false;

function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.headers.host !== `127.0.0.1:${port}`) return send(res, 403, { error: '로컬 주소로 접속해 주세요.' });
  if (req.method === 'GET' && req.url === '/') {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(__dirname, 'hybrid-demo.html'), 'utf8').replace('__DEMO_TOKEN__', token));
  }
  if (req.method === 'GET' && req.url === '/catalog') {
    return send(res, 200, catalog.map(({ tmdbId, title, aliases }) => ({ tmdbId, title, aliases })));
  }
  if (req.method !== 'POST' || req.url !== '/run') return send(res, 404, { error: '찾을 수 없는 페이지예요.' });
  if (req.headers.origin !== origin || req.headers['x-demo-token'] !== token
      || !req.headers['content-type']?.startsWith('application/json')) return send(res, 403, { error: '테스트 화면을 새로 열어 주세요.' });
  if (busy) return send(res, 409, { error: '이전 추천이 끝난 후 다시 시도해 주세요.' });
  busy = true;
  try {
    let body = '';
    for await (const chunk of req) {
      body += chunk.toString();
      if (Buffer.byteLength(body) > 20000) { send(res, 413, { error: '입력이 너무 길어요.' }); return; }
    }
    let input;
    try { input = JSON.parse(body); } catch { return send(res, 400, { error: '입력을 다시 확인해 주세요.' }); }
    const { message, watchedIds } = input;
    if (typeof message !== 'string' || !message.trim() || message.length > 4000
        || !Array.isArray(watchedIds) || watchedIds.length > 5
        || watchedIds.some((id) => !catalog.some((c) => c.tmdbId === id))) {
      return send(res, 400, { error: '메시지와 시청 작품을 확인해 주세요. 작품은 최대 5개까지 선택할 수 있어요.' });
    }
    const userId = 'LOCAL_DEMO_USER';
    const interactions = [...new Set(watchedIds)].map((id) => ({ user_id: userId, tmdb_id: id, content_type: 'DRAMA', interaction_status: 'WATCHED' }));
    const rows = await recommendForUser({ userId, interactions });
    // Keep the demo bounded and reuse public embedding cache across requests.
    const shortlist = new Set(rows.filter((r) => r.recommended_type === 'DRAMA' && catalog.some((c) => c.tmdbId === r.recommended_tmdb_id)).slice(0, 20).map((r) => r.recommended_tmdb_id));
    const result = await run({ userId, interactions, message,
      catalog: catalog.filter((c) => shortlist.has(c.tmdbId)), limit: 3 });
    send(res, 200, { ...result, demo: { candidateCount: shortlist.size, watchedCount: interactions.length, syntheticHistory: true } });
  } catch (error) {
    const code = typeof error.code === 'string' && /^[A-Z_]+$/.test(error.code) ? error.code : 'DEMO_FAILED';
    const explanations = {
      OPENAI_TIMEOUT: '응답 시간이 길어졌어요. 잠시 후 다시 시도해 주세요.',
      OPENAI_NOT_CONFIGURED: '서버의 OpenAI 설정을 확인해 주세요.',
      RECOMMENDER_UNAVAILABLE: '추천 모델 환경 또는 데이터 파일을 확인해 주세요.',
    };
    send(res, 502, { error: explanations[code] || '추천을 완료하지 못했어요. 잠시 후 다시 시도해 주세요.', code });
  } finally { busy = false; }
});
server.requestTimeout = 120000;
server.on('error', () => { console.error('테스트 서버를 열지 못했습니다. 포트 사용 여부를 확인하세요.'); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => console.log(`로컬 추천 테스트: ${origin} (OpenAI 유료 호출, 종료: Ctrl+C)`));
