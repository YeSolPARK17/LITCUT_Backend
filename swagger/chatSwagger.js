const operation={tags:['챗봇'],summary:'JWT 인증 기반 영화·드라마 추천 대화',
  description:'OpenAI로 자연어 요청을 해석하고 추천 이유를 설명하며, 추천 후보는 기존 추천 시스템에서 가져옵니다. OPENAI_CHAT_ENABLED=true일 때만 실제 요청을 처리합니다. 대화 이력은 저장하지 않습니다.',
  security:[{bearerAuth:[]}],'x-access-policy':'AUTH_REQUIRED',
  requestBody:{required:true,content:{'application/json':{schema:{type:'object',required:['message'],properties:{message:{type:'string',minLength:1,maxLength:2000},limit:{type:'integer',minimum:1,maximum:10,default:5}}}}}},
  responses:{200:{description:'답변·해석된 요청 의도·순위별 추천 목록 반환 성공',content:{'application/json':{schema:{$ref:'#/components/schemas/ChatResponse'}}}},
    ...Object.fromEntries([400,401,403,429,500,502,503].map(n=>[n,{description:({400:'message 또는 limit 값 오류',401:'JWT 인증 필요',403:'기존 userId가 JWT 인증 사용자와 다름',429:'챗봇 요청 횟수 제한 초과',500:'서버 내부 오류',502:'OpenAI 응답이 유효하지 않거나 서비스를 사용할 수 없음',503:'챗봇 비활성화·설정 누락 또는 추천 데이터 조회 불가'})[n]}]))},
};
const schemas={ChatResponse:{type:'object',required:['success','reply','intent','recommendations'],properties:{success:{type:'boolean'},reply:{type:'string'},intent:{type:'object',properties:{contentType:{type:'string',enum:['ANY','MOVIE','DRAMA']},genres:{type:'array',items:{type:'string'}},keywords:{type:'array',items:{type:'string'}}}},recommendations:{type:'array',items:{type:'object',properties:{contentId:{type:'string'},title:{type:'string'},contentType:{type:'string',enum:['MOVIE','DRAMA']},genres:{type:'string'},posterUrl:{type:'string',nullable:true},detailPath:{type:'string'},source:{type:'string',enum:['TFIDF_PROFILE','STORED_RECOMMENDATION','POPULAR_FALLBACK']},reason:{type:'string'}}}}}}};
operation.description += ' CHAT_RECOMMENDATION_MODE=hybrid일 때 사용자 기록 기반 TF-IDF 점수, 상황 임베딩, TMDB 조건 점수를 50/30/20으로 합산합니다. 기본값 legacy는 기존 추천을 유지합니다. hybrid 응답에는 type과 scoreBreakdown이 추가됩니다. 기록이 없으면 CLARIFICATION, 조건에 맞는 후보가 없으면 NO_RESULTS입니다. conversationId/대화 저장은 이번 버전에서 지원하지 않습니다.';
operation.responses[409]={description:'동일 사용자의 이전 하이브리드 추천 요청이 처리 중 (CHAT_IN_PROGRESS)'};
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
});
module.exports={paths:{'/chat':{post:operation},'/api/chat':{post:operation}},schemas};
