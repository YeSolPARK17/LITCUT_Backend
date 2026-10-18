require('../config/env').loadEnv();

const {
  extractWatchIntent,
  generateGroundedReply,
} = require('../services/openAiChatService');

const message = process.argv.slice(2).join(' ').trim()
  || '친구와 오늘 밤 가볍게 볼 한국 영화 추천을 받고 싶어요.';

const main = async () => {
  const intent = await extractWatchIntent({ message });
  console.log('추출된 추천 조건:');
  console.log(JSON.stringify(intent, null, 2));

  const reply = await generateGroundedReply({
    userMessage: message,
    intent,
    recommendations: [],
  });
  console.log('\n추천 데이터가 아직 없을 때의 응답:');
  console.log(reply);
};

main().catch((error) => {
  console.error(`[${error.code || 'OPENAI_ERROR'}] ${error.message}`);
  process.exitCode = 1;
});
