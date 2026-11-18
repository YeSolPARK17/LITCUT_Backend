const { fail } = require('../utils/authError');
const { createOpenAIChatClient } = require('./openaiChatClient');
const { createChatRecommendationService } = require('./chatRecommendationService');
const { redactText } = require('../utils/redact');
const { createChatHybridService } = require('./chatHybridService');
const { normalizeIntent, publicIntent, relaxedIntents } = require('./chatIntent');
const { mentionedOtts, ottKeyOf, ottLabel } = require('./chatOtt');
const { canonicalGenre, genreLabels } = require('./chatGenres');
const { parseChatHistory, hasHistory } = require('./chatHistory');
const { FOLLOW_UPS } = require('./openaiChatClient');

const SPARE_CANDIDATES = 3;
const EMPTY_REPLY = '조건에 맞는 작품을 찾지 못했어요. 조건을 조금 바꿔 주세요.';
const NEUTRAL_REPLY = '요청에 맞춰 골라 봤어요.';
const NO_MORE_REPLY = '같은 조건으로는 더 찾지 못했어요. 조건을 조금 바꿔 주세요.';
const OFF_TOPIC_REPLY = '저는 영화·드라마 추천을 도와드려요. 보고 싶은 분위기나 장르, 지금 기분을 말해 주세요.';
const isFormal = value => /(?:습니다|ㅂ니다|습니까)(?:[.!?\s]|$)/u.test(value);
// Korean, Latin letters, digits and basic punctuation only; quoted titles are exempt (they may be in any language).
const ALLOWED = /^[\p{Script=Hangul}A-Za-z0-9\s.,!?~'"()\[\]{}\-–—:;·…%/&+*#@=_^<>‘’“”「」『』《》〈〉]*$/u;
function hasForeignScript(text, titles) {
  let rest = String(text);
  for (const title of [...titles].sort((a, b) => b.length - a.length)) if (title) rest = rest.split(title).join(' ');
  return !ALLOWED.test(rest);
}
// At most floor(limit/2) cards share a genre. Drama and the genres the search used (asked for, or from the
// mood/situation) are not counted. Works over the cap are skipped and come back, in their original order,
// only when there are too few cards otherwise.
function diversify(items, limit, searchGenres = []) {
  const cap = Math.floor(limit / 2);
  if (cap < 1) return items.slice(0, limit);
  const exempt = new Set(['drama', ...searchGenres.map(canonicalGenre)]);
  const counts = new Map();
  const picked = new Set();
  for (const item of items) {
    if (picked.size >= limit) break;
    const keys = [...new Set(genreLabels(item.genres).map(canonicalGenre))].filter(key => !exempt.has(key));
    if (keys.some(key => (counts.get(key) || 0) >= cap)) continue;
    for (const key of keys) counts.set(key, (counts.get(key) || 0) + 1);
    picked.add(item);
  }
  for (const item of items) { if (picked.size >= limit) break; picked.add(item); }
  return items.filter(item => picked.has(item));
}
// The server notice already says what was picked, so leading model sentences that only announce the
// selection ("로맨스 작품들로 골라봤어요.") are dropped to avoid saying it twice.
const SELECTION_SENTENCE = /(골라|골랐|모아\s?봤|준비했|추천해\s?드|추천할게|추천해요|가져왔)/u;
function joinReply(notice, modelReply) {
  if (!notice) return modelReply;
  const sentences = modelReply.split(/(?<=[.!?~])\s+/u).filter(Boolean);
  while (sentences.length && SELECTION_SENTENCE.test(sentences[0])) sentences.shift();
  return [notice, ...sentences].join(' ');
}
// Fact sentence built from the final cards, never from the model.
function ottNotice(intent, kept) {
  if (!intent.ott || intent.ott === 'NONE') return '';
  const label = ottLabel(intent.ott);
  const onRequested = kept.filter(i => (i.ottProviders || []).some(p => ottKeyOf(p.name) === intent.ott)).length;
  if (onRequested === kept.length) return `${label}에 등록된 작품으로 골랐어요.`;
  if (onRequested) return `${label}에 등록된 작품은 ${onRequested}편이에요.`;
  return kept.some(i => (i.ottProviders || []).length)
    ? `${label}에서는 찾지 못했어요. 대신 다른 OTT에 등록된 작품을 추천해요.`
    : `${label}에서는 찾지 못했어요. 대신 비슷한 작품을 추천해요.`;
}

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
      // Checked before the rate limits, like the message: a malformed history costs no request.
      const history=parseChatHistory(body.history);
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
          // hybrid does not use the conversation yet (validated above, then ignored).
          return await hybridInstance.chat(String(userId),{message,limit});
        } finally { inFlight.delete(String(userId)); }
      }
      if (env.CHAT_RECOMMENDATION_MODE && env.CHAT_RECOMMENDATION_MODE !== 'legacy') fail(503,'CHAT_CONFIG_INVALID');
      // One intent call either way; with a conversation it also returns followUp (NEW/REFINE/ANOTHER).
      const previous=hasHistory(history)?{requests:history.requests,intent:history.previousIntent}:null;
      const raw=previous?await ai.understand(message,previous):await ai.understand(message);
      if(previous&&!FOLLOW_UPS.includes(raw?.followUp))fail(502,'OPENAI_INVALID_RESPONSE');
      const followUp=previous?raw.followUp:'NEW';
      if(!raw||!['ANY','MOVIE','DRAMA'].includes(raw.contentType)||!Array.isArray(raw.genres)||!Array.isArray(raw.keywords)||
        [...raw.genres,...raw.keywords].some(s=>typeof s!=='string'||!s.trim()||s.length>80)||raw.genres.length>5||raw.keywords.length>5)fail(502,'OPENAI_INVALID_RESPONSE');
      // Message rules (adult request, light request, human drama) read the earlier requests too when the
      // message continues them ("다른 거" after "청불 영화").
      const ruleText=followUp==='NEW'?message:[...history.requests,message].join(' ');
      const parsed=normalizeIntent(raw,ruleText);
      if(!parsed)fail(502,'OPENAI_INVALID_RESPONSE');
      // Not a recommendation request: answer without searching or a second OpenAI call.
      if(parsed.offTopic)return {success:true,reply:OFF_TOPIC_REPLY,intent:publicIntent(parsed),recommendations:[]};
      let intent=parsed;
      // Spare candidates replace works the explanation marks fits=false.
      const fetchLimit=Math.min(limit+SPARE_CANDIDATES,10);
      // REFINE/ANOTHER leave out what the conversation already showed. REFINE searches again without that
      // exclusion when nothing is left; ANOTHER keeps it (the same list again would not be "another").
      const shown=followUp==='NEW'?[]:history.shownContentIds;
      let items;
      const search=async excludeContentIds=>{
        intent=parsed;
        let found=await recommendations.recommend({userId:String(userId),intent,limit:fetchLimit,excludeContentIds});
        for(const looser of relaxedIntents(parsed)){
          if(found.length)break;
          intent=looser;found=await recommendations.recommend({userId:String(userId),intent,limit:fetchLimit,excludeContentIds});
        }
        return found;
      };
      try{
        items=await search(shown);
        if(!items.length&&followUp==='REFINE'&&shown.length)items=await search([]);
      }catch{fail(503,'RECOMMENDATIONS_UNAVAILABLE');}
      const shownIntent=publicIntent(intent);
      if(!items.length)return {success:true,reply:followUp==='ANOTHER'&&shown.length?NO_MORE_REPLY:EMPTY_REPLY,intent:shownIntent,recommendations:[]};
      // Shape first, then wording: a malformed response must be 502, never a TypeError (500).
      const checkShape=e=>{if(!e||typeof e.reply!=='string'||!e.reply.trim()||e.reply.length>2000||!Array.isArray(e.reasons)||e.reasons.length!==items.length||
        e.reasons.some(r=>!r||typeof r.reason!=='string'||(r.fits!==undefined&&typeof r.fits!=='boolean')))fail(502,'OPENAI_INVALID_RESPONSE');return e;};
      const titles=items.map(i=>i.title);
      const issuesOf=e=>{
        const texts=[e.reply,...e.reasons.map(r=>r.reason)];
        return [texts.some(isFormal)&&'FORMAL',texts.some(t=>hasForeignScript(t,titles))&&'SCRIPT',
          texts.some(t=>mentionedOtts(t).length)&&'OTT'].filter(Boolean);
      };
      const explainIntent={...shownIntent,mood:intent.mood};
      let explanation=checkShape(await ai.explain(message,explainIntent,items));
      let issues=issuesOf(explanation);
      if(issues.length){
        // The single retry covers every wording problem at once.
        explanation=checkShape(await ai.explain(message,explainIntent,items,true,issues));
        issues=issuesOf(explanation);
        if(issues.includes('FORMAL')||issues.includes('SCRIPT'))fail(502,'OPENAI_INVALID_RESPONSE');
      }
      const reasons=new Map();
      for(const r of explanation.reasons){if(!r||!items.some(i=>i.contentId===r.contentId)||reasons.has(r.contentId)||typeof r.reason!=='string'||!r.reason.trim()||r.reason.length>500)fail(502,'OPENAI_INVALID_RESPONSE');reasons.set(r.contentId,r);}
      // OTT facts come from the server, so a model sentence naming an OTT is dropped (reply) or its work is (reason).
      const kept=diversify(items.filter(i=>reasons.get(i.contentId).fits!==false&&!mentionedOtts(reasons.get(i.contentId).reason).length),limit,intent.genres);
      if(!kept.length)return {success:true,reply:EMPTY_REPLY,intent:shownIntent,recommendations:[]};
      const modelReply=mentionedOtts(explanation.reply).length?NEUTRAL_REPLY:explanation.reply;
      const reply=joinReply(ottNotice(intent,kept),modelReply);
      return {success:true,reply:redactText(reply),intent:shownIntent,recommendations:kept.map(({algorithmReason,...item})=>({...item,reason:redactText(reasons.get(item.contentId).reason)}))};
    },
  };
};
module.exports = {createChatService, hasForeignScript, ottNotice, joinReply, diversify};
