// Transactional fake used only in tests; production always uses MySQL.
const createMemoryRepository = () => {
  let state = { users:[],challenges:{},proofs:{},grants:{},social:[],sessions:{},refresh:{},rates:{},emailChallenges:{},emailProofs:{} };
  let tail = Promise.resolve();
  const repo = {
    get state() { return state; },
    transaction(work) {
      const next = tail.then(async () => { const before=structuredClone(state);try{return await work(repo);}catch(e){state=before;throw e;} });
      tail=next.catch(()=>{});return next;
    },
    async userByPhone(p) { return state.users.find(u=>u.phone===p)||null; },
    async userById(id) { return state.users.find(u=>String(u.user_id)===String(id))||null; },
    async userByNickname(n) { return state.users.find(u=>u.nickname.toLowerCase()===n.toLowerCase())||null; },
    async createUser(p,password) {const u={...p,user_id:String(state.users.length+1),password,status:'ACTIVE',deleted_at:null,profile_image_url:p.profileImageUrl??null,profile_image_source:p.profileImageSource??null};state.users.push(u);return u;},
    async password(id,hash) {(await repo.userById(id)).password=hash;},
    async challenge(p,purpose) {return state.challenges[p+purpose] ||= {phone:p,purpose,code_hash:'',sent_at:new Date(0),expires_at:new Date(0),attempts:0,used:true};},
    async saveChallenge(p,purpose,hash,expires_at,sent_at) {Object.assign(await repo.challenge(p,purpose),{code_hash:hash,expires_at,sent_at,attempts:0,used:false});},
    async attempt(p,purpose) {(await repo.challenge(p,purpose)).attempts++;},
    async useChallenge(p,purpose) {(await repo.challenge(p,purpose)).used=true;},
    async invalidateProofs(p,purpose) {for(const r of Object.values(state.proofs))if(r.phone===p&&r.purpose===purpose)r.consumed=true;},
    async addProof(h,phone,purpose,expires_at) {state.proofs[h]={phone,purpose,expires_at,consumed:false};},
    async proof(h) {return state.proofs[h]||null;}, async useProof(h) {state.proofs[h].consumed=true;},
    async social(provider,id) {return state.social.find(s=>s.provider===provider&&s.provider_user_id===id)||null;},
    async addSocial(user_id,provider,id) {if(state.social.some(s=>s.provider===provider&&(s.provider_user_id===id||String(s.user_id)===String(user_id))))throw Object.assign(new Error(),{code:'ER_DUP_ENTRY'});state.social.push({user_id,provider,provider_user_id:id});},
    async addGrant(h,provider,provider_user_id,expires_at,db,email=null,image=null) {state.grants[h]={provider,provider_user_id,email,profile_image_url:image,expires_at,consumed:false};},
    async userByActiveEmail(email) {return state.users.find(u=>u.email===email&&u.status==='ACTIVE'&&!u.deleted_at)||null;},
    async loginMethods(uid) {const user=state.users.find(u=>String(u.user_id)===String(uid));return [...state.social.filter(s=>String(s.user_id)===String(uid)).map(s=>s.provider),...(user?.password&&user?.email_verified_at?['EMAIL']:[]),...(user?.phone?['PHONE']:[])];},
    async userByEmail(email) {return state.users.find(u=>String(u.email||'').toLowerCase()===email.toLowerCase()&&!u.deleted_at)||null;},
    async createEmailUser(p,password) {const u={...p,phone:null,user_id:String(state.users.length+1),password,email_verified_at:new Date(),status:'ACTIVE',deleted_at:null};state.users.push(u);return u;},
    async emailChallenge(email,purpose) {const k=`${email}:${purpose}`;state.emailChallenges[k] ||= {email,purpose,code_hash:'',expires_at:new Date(0),sent_at:new Date(0),attempts:0,used:true};return state.emailChallenges[k];},
    async saveEmailChallenge(email,purpose,code_hash,expires_at,sent_at) {Object.assign(state.emailChallenges[`${email}:${purpose}`],{code_hash,expires_at,sent_at,attempts:0,used:false});},
    async emailAttempt(email,purpose) {state.emailChallenges[`${email}:${purpose}`].attempts+=1;},
    async useEmailChallenge(email,purpose) {state.emailChallenges[`${email}:${purpose}`].used=true;},
    async invalidateEmailProofs(email,purpose) {for(const p of Object.values(state.emailProofs))if(p.email===email&&p.purpose===purpose)p.consumed=true;},
    async addEmailProof(token_hash,email,purpose,expires_at) {state.emailProofs[token_hash]={token_hash,email,purpose,expires_at,consumed:false};},
    async emailProof(hash) {return state.emailProofs[hash]||null;},
    async useEmailProof(hash) {state.emailProofs[hash].consumed=true;},
    async rateState(key) {const r=state.rates[key];return r?{hits:r.hits,expires_at:r.expires}:null;},
    async rateClear(key) {delete state.rates[key];},
    async setEmailIfEmpty(uid,email) {const u=state.users.find(x=>String(x.user_id)===String(uid)&&x.status==='ACTIVE'&&!x.deleted_at);if(u&&!u.email)u.email=email;},
    async updateSocialProfileImage(uid,provider,image) {const u=await repo.userById(uid);if(u&&u.status==='ACTIVE'&&!u.deleted_at&&((u.profile_image_source==null&&!u.profile_image_url)||u.profile_image_source===provider)){u.profile_image_url=image;u.profile_image_source=provider;}},
    async grant(h) {return state.grants[h]||null;},async useGrant(h) {state.grants[h].consumed=true;},
    async addSession(session_id,user_id,expires_at) {state.sessions[session_id]={session_id,user_id,expires_at,revoked:false};},
    async session(sid) {return state.sessions[sid]||null;},async revokeSession(sid) {if(state.sessions[sid])state.sessions[sid].revoked=true;},
    async revokeUser(uid) {for(const s of Object.values(state.sessions))if(String(s.user_id)===String(uid))s.revoked=true;},
    async updateProfile(uid,changes) {
      const columns={nickname:'nickname',name:'name',birthDate:'birth_date',gender:'gender',profileImageUrl:'profile_image_url'};
      const user=await repo.userById(uid);
      if(Object.hasOwn(changes,'nickname')&&state.users.some(u=>u!==user&&u.nickname.toLowerCase()===changes.nickname.toLowerCase()))throw Object.assign(new Error(),{code:'ER_DUP_ENTRY'});
      for(const [key,column] of Object.entries(columns))if(Object.hasOwn(changes,key))user[column]=changes[key];
      if(Object.hasOwn(changes,'profileImageUrl')){user.profile_image_source='USER';user.profile_image_key=null;}
    },
    async setProfileImage(uid,url,key) {Object.assign(await repo.userById(uid),{profile_image_url:url,profile_image_key:key,profile_image_source:'USER'});},
    async revokeUserRefresh(uid) {for(const r of Object.values(state.refresh))if(String(state.sessions[r.session_id]?.user_id)===String(uid))r.used=true;},
    async deleteSocial(uid) {state.social=state.social.filter(s=>String(s.user_id)!==String(uid));},
    async withdrawUser(uid) {
      const user=state.users.find(u=>String(u.user_id)===String(uid)&&u.status==='ACTIVE'&&!u.deleted_at);if(!user)return {affectedRows:0};
      Object.assign(user,{status:'DELETED',deleted_at:new Date(),nickname:`deleted_${uid}`,name:null,email:null,phone:null,phone_verified_at:null,birth_date:null,gender:null,profile_image_url:null,profile_image_source:null,profile_image_key:null});
      return {affectedRows:1};
    },
    async addRefresh(h,session_id,expires_at) {state.refresh[h]={session_id,expires_at,used:false};},
    async refresh(h) {return state.refresh[h]||null;},async useRefresh(h) {state.refresh[h].used=true;},
    async rate(key,limit,seconds,now) {let r=state.rates[key];if(!r||r.expires<=now)r=state.rates[key]={hits:0,expires:new Date(+now+seconds*1000)};return ++r.hits<=limit;},
  };return repo;
};
module.exports = { createMemoryRepository };
