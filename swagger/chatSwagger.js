const operation={tags:['챗봇'],summary:'JWT 인증 기반 영화·드라마 추천 대화',
  description:'OpenAI로 자연어 요청을 해석하고 추천 이유를 설명하며, 추천 후보는 기존 추천 결과(legacy: 개인화 CSV → recommendation 테이블 → 시청 상태 많은 순)에서 가져옵니다. OPENAI_CHAT_ENABLED=true일 때만 실제 요청을 처리합니다. 대화 이력은 저장하지 않습니다(요청마다 독립). 사용자당 60초에 10회(서버 메모리 기준). 응답은 data로 감싸지 않습니다. 상세: CHAT_API_SPEC.md 및 docs/FRONT_CHAT_HYBRID.md.',
  security:[{bearerAuth:[]}],'x-access-policy':'AUTH_REQUIRED',
  requestBody:{required:true,content:{'application/json':{schema:{type:'object',required:['message'],properties:{message:{type:'string',minLength:1,maxLength:2000},limit:{type:'integer',minimum:1,maximum:10,default:5}}}}}},
  responses:{200:{description:'답변·해석된 요청 의도·순위별 추천 목록 반환 성공',content:{'application/json':{schema:{$ref:'#/components/schemas/ChatResponse'}}}},
    ...Object.fromEntries([400,401,403,413,429,500,502,503].map(n=>[n,{description:({400:'INVALID_CHAT_MESSAGE(message 없음·공백뿐·2000자 초과), INVALID_CHAT_LIMIT(limit가 1~10 정수 아님), INVALID_USER_ID(보낸 userId 형식 오류), INVALID_JSON',401:'AUTHENTICATION_REQUIRED(헤더 없음·형식 오류), INVALID_ACCESS_TOKEN',403:'USER_ID_MISMATCH(보낸 userId가 JWT 사용자와 다름)',413:'PAYLOAD_TOO_LARGE',429:'CHAT_RATE_LIMITED(사용자당 60초 10회 초과), CHAT_DAILY_LIMITED(한국 시간 하루 기본 50회 초과)',500:'CHAT_INTERNAL_ERROR',502:'OPENAI_INVALID_RESPONSE(응답 형식·후보 검증 실패), OPENAI_UNAVAILABLE(호출 실패·시간 초과)',503:'CHAT_DISABLED(OPENAI_CHAT_ENABLED가 true 아님), OPENAI_NOT_CONFIGURED(키·모델 없음), OPENAI_RATE_LIMITED(OpenAI 429), CHAT_BUSY(제한 대상 사용자 5000명 초과), RECOMMENDATIONS_UNAVAILABLE(추천 후보 조회 실패)'})[n],content:{'application/json':{schema:{$ref:'#/components/schemas/ApiError'}}}}]))},
};
const schemas={ChatResponse:{type:'object',required:['success','reply','intent','recommendations'],properties:{success:{type:'boolean'},reply:{type:'string'},intent:{type:'object',properties:{contentType:{type:'string',enum:['ANY','MOVIE','DRAMA']},genres:{type:'array',items:{type:'string'}},keywords:{type:'array',items:{type:'string'}}}},recommendations:{type:'array',items:{type:'object',properties:{contentId:{type:'string'},title:{type:'string'},contentType:{type:'string',enum:['MOVIE','DRAMA']},genres:{type:'string'},posterUrl:{type:'string',nullable:true},detailPath:{type:'string'},source:{type:'string',enum:['TFIDF_PROFILE','STORED_RECOMMENDATION','POPULAR_FALLBACK','GENRE_MATCH']},reason:{type:'string'}}}}}}};
operation.description += ' CHAT_RECOMMENDATION_MODE=hybrid일 때 배치 REAL_DB 취향 점수, 현재 메시지 임베딩 유사도, 준비된 TMDB/DB 조건 점수를 50/30/20으로 합산합니다. 기본값 legacy는 기존 추천을 유지합니다. hybrid 응답에는 type과 scoreBreakdown이 추가됩니다. Python/TMDB 조회/작품 임베딩은 요청 중 수행하지 않습니다. 배치 미준비는 503, 사용자별 점수 대기는 CLARIFICATION입니다. 기록이 없으면 CLARIFICATION, 조건에 맞는 후보가 없으면 NO_RESULTS입니다. conversationId/대화 저장은 이번 버전에서 지원하지 않습니다.';
operation.responses[409]={description:'동일 사용자의 이전 하이브리드 추천 요청이 처리 중 (CHAT_IN_PROGRESS)',content:{'application/json':{schema:{$ref:'#/components/schemas/ApiError'}}}};
operation.responses[503].description += ', CHAT_CONFIG_INVALID, CHAT_BATCH_NOT_READY, CHAT_CATALOG_INVALID, CHAT_SCORES_INVALID, CHAT_CATALOG_TOO_LARGE, CHAT_HISTORY_TOO_LARGE, HYBRID_RECOMMENDATIONS_UNAVAILABLE. hybrid 동시 4요청 초과도 CHAT_BUSY.';
schemas.ChatScoreBreakdown={type:'object',properties:{
  version:{type:'string',example:'hybrid-v1'},
  weights:{type:'object',properties:{preference:{type:'number',example:0.5},situation:{type:'number',example:0.3},conditions:{type:'number',example:0.2}}},
  scores:{type:'object',description:'각 성분 0~100점. 만족 확률이 아님',additionalProperties:{type:'number'}},
  contributions:{type:'object',description:'가중치가 반영된 점수',additionalProperties:{type:'number'}},
  finalScore:{type:'number',minimum:0,maximum:100},
}};
Object.assign(schemas.ChatResponse.properties,{
  type:{type:'string',enum:['RECOMMENDATION','CLARIFICATION','NO_RESULTS'],description:'hybrid 모드에서 반환'},
  code:{type:'string',description:'hybrid 확인 질문/결과 없음의 원인'},
  scoring:{type:'object',properties:{mode:{type:'string',enum:['HYBRID']},candidateLimit:{type:'integer'}}},
});
schemas.ChatResponse.properties.intent.description='legacy의 contentType/genres/keywords를 유지. hybrid는 conditions, moodPreferences, situationSummary 등 추가 필드 반환.';
Object.assign(schemas.ChatResponse.properties.recommendations.items.properties,{
  tmdbId:{type:'string',description:'TMDB ID. contentId는 내부 DB PK'},
  scoreBreakdown:{$ref:'#/components/schemas/ChatScoreBreakdown'},
  evidence:{type:'object',description:'기존 점수, 모델 및 조건별 계산 근거'},
  algorithmReason:{type:'string',description:'기존 추천 모델 근거. reason은 LLM의 작품별 한국어 설명.'},
});
Object.assign(schemas.ChatResponse.properties.recommendations.items.properties,{
  overview:{type:'string',description:'DB에 저장된 작품 줄거리 요약. 없으면 빈 문자열'},
  ottProviders:{type:'array',description:'DB content_ott 연결 정보. 현재 시청 가능 여부를 보증하지 않음',items:{type:'object',properties:{name:{type:'string'},logoUrl:{type:'string',nullable:true},watchUrl:{type:'string',nullable:true}}}},
});
schemas.ChatResponse.properties.reply.maxLength=2000;
for(const name of ['genres','keywords']) Object.assign(schemas.ChatResponse.properties.intent.properties[name],{maxItems:5,items:{type:'string',maxLength:80}});
schemas.ChatResponse.properties.recommendations.items.properties.title.maxLength=300;
schemas.ChatResponse.properties.recommendations.items.properties.reason.maxLength=500;
// Conversation context (2026-11-18): the app sends recent turns; the server stores nothing.
schemas.ChatHistoryItem={type:'object',required:['role'],description:'최근 대화 한 항목(오래된 것부터). user는 text 필수, assistant는 직전 응답 값을 그대로 넣는다. assistant text는 형식만 검사하고 모델에 보내지 않는다.',
  properties:{role:{type:'string',enum:['user','assistant']},
    text:{type:'string',description:'user: 1~500자(필수). assistant: 2000자 이하(선택, 서버가 사용하지 않음)'},
    recommendedContentIds:{type:'array',maxItems:10,items:{oneOf:[{type:'string',pattern:'^[1-9][0-9]{0,19}$'},{type:'integer',minimum:1}]},description:'assistant만. 그 응답의 recommendations[].contentId'},
    intent:{type:'object',description:'assistant만. 그 응답의 intent 그대로',properties:{contentType:{type:'string',enum:['ANY','MOVIE','DRAMA']},genres:{type:'array',maxItems:5,items:{type:'string',maxLength:80}},keywords:{type:'array',maxItems:5,items:{type:'string',maxLength:80}}}}}};
operation.requestBody.content['application/json'].schema.properties.history={type:'array',items:{$ref:'#/components/schemas/ChatHistoryItem'},
  description:'선택. 최근 대화(현재 message 제외, 오래된 것부터). 생략·빈 배열이면 기존과 같다. 6개를 넘으면 최근 6개만 쓴다(오류 아님). 전체 16KB 이하. "드라마로는?"(조건 수정)·"다른 거"(같은 조건 다른 작품)를 이전 요청에 이어서 해석하고, 이어지는 요청이면 앞서 보여준 작품을 뺀다. hybrid 모드에서는 검사만 하고 사용하지 않는다.'};
operation.requestBody.content['application/json'].example={message:'드라마로는?',limit:5,history:[{role:'user',text:'로맨스 추천해줘'},{role:'assistant',text:'설레는 작품으로 골랐어요.',recommendedContentIds:['101','205','330'],intent:{contentType:'ANY',genres:['로맨스'],keywords:[]}}]};
operation.responses[400].description+=', INVALID_CHAT_HISTORY(history가 배열 아님·role 오류·user text 없음·ID/intent 형식 오류), CHAT_HISTORY_LIMIT_EXCEEDED(user text 500자·assistant text 2000자·항목당 ID 10개·전체 16KB 초과)';
operation.description=operation.description.replace('대화 이력은 저장하지 않습니다(요청마다 독립).','대화 이력은 저장하지 않습니다. 이전 대화를 이어가려면 앱이 history로 최근 대화를 보냅니다.');
module.exports={paths:{'/chat':{post:operation},'/api/chat':{post:operation}},schemas};
