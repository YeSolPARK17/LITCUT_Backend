const { fail } = require('../utils/authError');
const { createOpenAIChatClient } = require('./openaiChatClient');
const { createChatRecommendationService } = require('./chatRecommendationService');
const { redactText } = require('../utils/redact');
const { createChatHybridService } = require('./chatHybridService');
const { displayGenre } = require('./chatGenres');

const createChatService = ({ai=createOpenAIChatClient(),recommendations=createChatRecommendationService(),clock=Date.now,env=process.env,hybrid}={}) => {
  const requests=new Map();
  const daily=new Map();
  const inFlight=new Set();
  let hybridInstance=hybrid;
  return {
    async chat(userId,body) {
      if(typeof body?.message!=='string'||!body.message.trim()||body.message.length>2000)fail(400,'INVALID_CHAT_MESSAGE');
      const limit=body.limit===undefined?5:body.limit;
      if(!Number.isInteger(limit)||limit<1||limit>10)fail(400,'INVALID_CHAT_LIMIT');
      if(!/^[1-9][0-9]{0,19}$/.test(String(userId)))fail(401,'AUTHENTICATION_REQUIRED');
      ai.configured();
      const now=clock();for(const [id,r]of requests)if(r.expires<=now)requests.delete(id);
      if(!requests.has(userId)&&requests.size>=5000)fail(503,'CHAT_BUSY');
      const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
      for(const [id,value] of daily)if(value.day!==day)daily.delete(id);
      if(!daily.has(userId)&&daily.size>=5000)fail(503,'CHAT_BUSY');
      const used=daily.get(userId)||{day,hits:0};
      const configuredDaily=Number(env.CHAT_DAILY_LIMIT||50);
      if(!Number.isInteger(configuredDaily)||configuredDaily<1||configuredDaily>1000)fail(503,'CHAT_CONFIG_INVALID');
      if(used.hits>=configuredDaily)fail(429,'CHAT_DAILY_LIMITED');
      used.hits++;daily.set(userId,used);
      const rate=requests.get(userId)||{hits:0,expires:now+60000};requests.set(userId,rate);
      if(++rate.hits>10)fail(429,'CHAT_RATE_LIMITED');
      const message=redactText(body.message.trim());
      if (env.CHAT_RECOMMENDATION_MODE === 'hybrid') {
        if (inFlight.has(String(userId))) fail(409,'CHAT_IN_PROGRESS');
        if (inFlight.size >= 4) fail(503,'CHAT_BUSY');
        inFlight.add(String(userId));
        try {
          hybridInstance ||= createChatHybridService({env});
          return await hybridInstance.chat(String(userId),{message,limit});
        } finally { inFlight.delete(String(userId)); }
      }
      if (env.CHAT_RECOMMENDATION_MODE && env.CHAT_RECOMMENDATION_MODE !== 'legacy') fail(503,'CHAT_CONFIG_INVALID');
      const intent=await ai.understand(message);
      if(!intent||!['ANY','MOVIE','DRAMA'].includes(intent.contentType)||!Array.isArray(intent.genres)||!Array.isArray(intent.keywords)||
        [...intent.genres,...intent.keywords].some(s=>typeof s!=='string'||!s.trim()||s.length>80)||intent.genres.length>5||intent.keywords.length>5)fail(502,'OPENAI_INVALID_RESPONSE');
      intent.genres=intent.genres.map(displayGenre);
      let items;
      try{items=await recommendations.recommend({userId:String(userId),intent,limit});}catch{fail(503,'RECOMMENDATIONS_UNAVAILABLE');}
      if(!items.length)return {success:true,reply:'조건에 맞는 추천 콘텐츠가 없습니다. 조건을 조금 바꿔 주세요.',intent,recommendations:[]};
      // Shape first, then 해요체: a malformed response must be 502, never a TypeError (500).
      const checkShape=e=>{if(!e||typeof e.reply!=='string'||!e.reply.trim()||e.reply.length>2000||!Array.isArray(e.reasons)||e.reasons.length!==items.length||
        e.reasons.some(r=>!r||typeof r.reason!=='string'))fail(502,'OPENAI_INVALID_RESPONSE');return e;};
      const formal=value=>/(?:습니다|ㅂ니다|습니까)(?:[.!?\s]|$)/u.test(value);
      const isFormal=e=>formal(e.reply)||e.reasons.some(r=>formal(r.reason));
      let explanation=checkShape(await ai.explain(message,intent,items));
      if(isFormal(explanation)){
        explanation=checkShape(await ai.explain(message,intent,items,true));
        if(isFormal(explanation))fail(502,'OPENAI_INVALID_RESPONSE');
      }
      const reasons=new Map();
      for(const r of explanation.reasons){if(!r||!items.some(i=>i.contentId===r.contentId)||reasons.has(r.contentId)||typeof r.reason!=='string'||!r.reason.trim()||r.reason.length>500)fail(502,'OPENAI_INVALID_RESPONSE');reasons.set(r.contentId,redactText(r.reason));}
      return {success:true,reply:redactText(explanation.reply),intent,recommendations:items.map(({algorithmReason,...item})=>({...item,reason:reasons.get(item.contentId)}))};
    },
  };
};
module.exports = {createChatService};
