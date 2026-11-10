// One real OpenAI call through the same adapter POST /api/chat uses (paid, small). Fixed synthetic input.
// Usage: node scripts/diagnose_chat_openai.cjs [--stage=intent|explanation]
// Prints runtime facts and error identifiers only: never the key, the input or the response body.
const SDK_ENV = ['OPENAI_ORG_ID', 'OPENAI_PROJECT_ID', 'OPENAI_BASE_URL', 'OPENAI_ADMIN_KEY', 'OPENAI_CUSTOM_HEADERS', 'OPENAI_LOG'];
const source = name => (process.env[name] === undefined ? 'dotenv' : 'process-env');
const keySource = source('OPENAI_API_KEY');
const modelSource = source('OPENAI_TEXT_MODEL');

require('../config/env').loadEnv();

const { VERSION } = require('openai/version');
const { createOpenAIChatClient } = require('../services/openaiChatClient');
const { errorCode } = require('../utils/redact');

const stage = (process.argv.find(arg => arg.startsWith('--stage=')) || '--stage=intent').slice('--stage='.length);
const print = entry => console.log(JSON.stringify(entry, null, 2));

const main = async () => {
  if (!['intent', 'explanation'].includes(stage)) {
    print({ ok: false, error: 'INVALID_STAGE', allowed: ['intent', 'explanation'] });
    process.exitCode = 2;
    return;
  }
  print({
    node: process.version,
    openaiSdk: VERSION,
    model: process.env.OPENAI_TEXT_MODEL || null,
    modelSource,
    chatEnabled: process.env.OPENAI_CHAT_ENABLED === 'true',
    keyConfigured: Boolean(process.env.OPENAI_API_KEY?.trim()),
    keySource,
    // The SDK reads these by itself, so a curl without them can succeed while the server fails.
    sdkEnvSet: SDK_ENV.filter(name => process.env[name]),
    stage,
  });

  let failure = null;
  const ai = createOpenAIChatClient({ logFailure: (event, details) => { failure = details; } });
  const startedAt = performance.now();
  try {
    const intent = { contentType: 'ANY', genres: [], keywords: [] };
    if (stage === 'intent') await ai.understand('주말에 가볍게 볼 영화 추천해 줘');
    else {
      await ai.explain('주말에 가볍게 볼 영화 추천해 줘', intent, [{
        contentId: '1', title: 'Synthetic movie', contentType: 'MOVIE', genres: '코미디', algorithmReason: 'synthetic',
      }]);
    }
    print({ ok: true, stage, durationMs: Math.round(performance.now() - startedAt) });
  } catch (error) {
    print({ ok: false, appCode: errorCode(error), ...(failure || { stage, durationMs: Math.round(performance.now() - startedAt) }) });
    process.exitCode = 1;
  }
};

main();
