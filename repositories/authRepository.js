// All values are bound parameters. No SQL/table names come from requests.
const PROFILE_COLUMNS = { nickname:'nickname', name:'name', birthDate:'birth_date', gender:'gender', profileImageUrl:'profile_image_url' };
const createAuthRepository = (pool, { recentContentEnabled = () => process.env.RECENT_CONTENT_ENABLED === 'true' } = {}) => {
  // UTC only in this repository; do not alter legacy connection time settings.
  const params = args => args.map(value => value instanceof Date ? value.toISOString().replace('T',' ').replace('Z','') : value);
  const options = sql => ({sql,timezone:'Z',supportBigNumbers:true,bigNumberStrings:true});
  const one = async (sql, args, db = pool) => (await db.execute(options(sql), params(args)))[0][0] || null;
  const execute = async (sql, args, db = pool) => (await db.execute(options(sql), params(args)))[0];
  return {
    async transaction(work) {
      const connection = await pool.getConnection();
      try { await connection.beginTransaction(); const result = await work(connection); await connection.commit(); return result; }
      catch (error) { await connection.rollback(); throw error; }
      finally { connection.release(); }
    },
    userByPhone: (phone, db, lock = false) => one('SELECT * FROM `user` WHERE phone = ?' + (lock ? ' FOR UPDATE' : ''), [phone], db),
    userById: (id, db, lock = false) => one('SELECT * FROM `user` WHERE user_id = ?' + (lock ? ' FOR UPDATE' : ''), [id], db),
    userByNickname: (nick, db) => one('SELECT user_id FROM `user` WHERE nickname = ?', [nick], db),
    async createUser(profile, hash, db) {
      const r = await execute('INSERT INTO `user` (name,nickname,email,phone,phone_verified_at,password,birth_date,gender,profile_image_url,profile_image_source) VALUES (?,?,?,?,CASE WHEN ? IS NULL THEN NULL ELSE UTC_TIMESTAMP(3) END,?,?,?,?,?)',
        [profile.name,profile.nickname,profile.email ?? null,profile.phone,profile.phone,hash,profile.birthDate,profile.gender,profile.profileImageUrl ?? null,profile.profileImageSource ?? null], db);
      return { user_id: String(r.insertId), nickname: profile.nickname, status: 'ACTIVE', profile_image_url: profile.profileImageUrl ?? null };
    },
    password: (id, hash, db) => execute('UPDATE `user` SET password=? WHERE user_id=?', [hash,id], db),
    async challenge(phone, purpose, db) {
      // Insert placeholder serializes concurrent first sends on the unique key.
      await execute('INSERT IGNORE INTO auth_phone_challenge (phone,purpose,code_hash,expires_at,sent_at,used) VALUES (?,?,?,UTC_TIMESTAMP(3),?,true)', [phone,purpose,'', new Date(0)], db);
      return one('SELECT * FROM auth_phone_challenge WHERE phone=? AND purpose=? FOR UPDATE', [phone,purpose], db);
    },
    saveChallenge: (p, purpose, hash, expiry, now, db) => execute('UPDATE auth_phone_challenge SET code_hash=?,expires_at=?,sent_at=?,attempts=0,used=false WHERE phone=? AND purpose=?', [hash,expiry,now,p,purpose], db),
    attempt: (p, purpose, db) => execute('UPDATE auth_phone_challenge SET attempts=attempts+1 WHERE phone=? AND purpose=?', [p,purpose], db),
    useChallenge: (p, purpose, db) => execute('UPDATE auth_phone_challenge SET used=true WHERE phone=? AND purpose=?', [p,purpose], db),
    invalidateProofs: (p, purpose, db) => execute('UPDATE auth_proof SET consumed=true WHERE phone=? AND purpose=?', [p,purpose], db),
    addProof: (hash,p,purpose,expiry,db) => execute('INSERT INTO auth_proof(token_hash,phone,purpose,expires_at) VALUES (?,?,?,?)', [hash,p,purpose,expiry],db),
    proof: (hash,db) => one('SELECT * FROM auth_proof WHERE token_hash=? FOR UPDATE', [hash],db),
    useProof: (hash,db) => execute('UPDATE auth_proof SET consumed=true WHERE token_hash=?',[hash],db),
    social: (provider,id,db) => one('SELECT user_id FROM user_social_account WHERE provider=? AND provider_user_id=?',[provider,id],db),
    addSocial: (uid,provider,id,db) => execute('INSERT INTO user_social_account(user_id,provider,provider_user_id) VALUES (?,?,?)',[uid,provider,id],db),
    // email column: scripts/migrations/20261021-social-email-and-scene-end-time.sql
    addGrant: (hash,provider,id,expiry,db,email=null,image=null) => execute('INSERT INTO auth_social_grant(token_hash,provider,provider_user_id,email,profile_image_url,expires_at) VALUES (?,?,?,?,?,?)',[hash,provider,id,email,image,expiry],db),
    // Same rule as the active_email unique key, without depending on that generated column
    // (it exists in schema.sql but no migration creates it on older databases).
    userByActiveEmail: (email,db) => one('SELECT user_id FROM `user` WHERE email = ? AND deleted_at IS NULL LIMIT 1',[email],db),
    // Login methods of a member: linked social providers, EMAIL for an email account (password and
    // verified email), PHONE when a phone is registered. Before the email migration
    // (email_verified_at missing) EMAIL is simply never reported.
    async loginMethods(uid,db) {
      const rows = (await (db || pool).execute(options('SELECT provider FROM user_social_account WHERE user_id=?'),params([uid])))[0];
      let user;
      try {
        user = await one('SELECT phone, (password IS NOT NULL AND email_verified_at IS NOT NULL) AS email_account FROM `user` WHERE user_id=?',[uid],db);
      } catch (error) {
        if (error?.code !== 'ER_BAD_FIELD_ERROR') throw error;
        user = await one('SELECT phone, 0 AS email_account FROM `user` WHERE user_id=?',[uid],db);
      }
      return [...rows.map(row => row.provider), ...(Number(user?.email_account) ? ['EMAIL'] : []), ...(user?.phone ? ['PHONE'] : [])];
    },
    // Email sign-in (scripts/migrations/proposed_20261026_email_auth.sql).
    userByEmail: (email,db,lock=false) => one('SELECT * FROM `user` WHERE email = ? AND deleted_at IS NULL ORDER BY user_id LIMIT 1' + (lock ? ' FOR UPDATE' : ''),[email],db),
    async createEmailUser(profile, hash, db) {
      const r = await execute('INSERT INTO `user` (name,nickname,email,email_verified_at,password,birth_date,gender) VALUES (?,?,?,UTC_TIMESTAMP(3),?,?,?)',
        [profile.name,profile.nickname,profile.email,hash,profile.birthDate,profile.gender], db);
      return { user_id: String(r.insertId), nickname: profile.nickname, status: 'ACTIVE' };
    },
    async emailChallenge(email, purpose, db) {
      await execute('INSERT IGNORE INTO auth_email_challenge (email,purpose,code_hash,expires_at,sent_at,used) VALUES (?,?,?,UTC_TIMESTAMP(3),?,true)', [email,purpose,'',new Date(0)], db);
      return one('SELECT * FROM auth_email_challenge WHERE email=? AND purpose=? FOR UPDATE', [email,purpose], db);
    },
    saveEmailChallenge: (email,purpose,hash,expiry,now,db) => execute('UPDATE auth_email_challenge SET code_hash=?,expires_at=?,sent_at=?,attempts=0,used=false WHERE email=? AND purpose=?', [hash,expiry,now,email,purpose], db),
    emailAttempt: (email,purpose,db) => execute('UPDATE auth_email_challenge SET attempts=attempts+1 WHERE email=? AND purpose=?', [email,purpose], db),
    useEmailChallenge: (email,purpose,db) => execute('UPDATE auth_email_challenge SET used=true WHERE email=? AND purpose=?', [email,purpose], db),
    invalidateEmailProofs: (email,purpose,db) => execute('UPDATE auth_email_proof SET consumed=true WHERE email=? AND purpose=?', [email,purpose], db),
    addEmailProof: (hash,email,purpose,expiry,db) => execute('INSERT INTO auth_email_proof(token_hash,email,purpose,expires_at) VALUES (?,?,?,?)', [hash,email,purpose,expiry], db),
    emailProof: (hash,db) => one('SELECT * FROM auth_email_proof WHERE token_hash=? FOR UPDATE', [hash], db),
    useEmailProof: (hash,db) => execute('UPDATE auth_email_proof SET consumed=true WHERE token_hash=?', [hash], db),
    // Failed-password counter (auth_rate_limit bucket): read without counting, and clear.
    rateState: (key,db) => one('SELECT hits,expires_at FROM auth_rate_limit WHERE bucket_hash=?', [key], db),
    rateClear: (key,db) => execute('DELETE FROM auth_rate_limit WHERE bucket_hash=?', [key], db),
    setEmailIfEmpty: (uid,email,db) => execute("UPDATE `user` SET email=? WHERE user_id=? AND (email IS NULL OR email='') AND status='ACTIVE' AND deleted_at IS NULL",[email,uid],db),
    // Only an empty image of no known origin, or the same provider's own image. A USER source means
    // the member set or cleared the image themselves, so a social login leaves it alone.
    updateSocialProfileImage: (uid,provider,image,db) => execute("UPDATE `user` SET profile_image_url=?,profile_image_source=? WHERE user_id=? AND status='ACTIVE' AND deleted_at IS NULL AND ((profile_image_source IS NULL AND (profile_image_url IS NULL OR profile_image_url='')) OR profile_image_source=?)",[image,provider,uid,provider],db),
    grant: (hash,db) => one('SELECT * FROM auth_social_grant WHERE token_hash=? FOR UPDATE',[hash],db),
    useGrant: (hash,db) => execute('UPDATE auth_social_grant SET consumed=true WHERE token_hash=?',[hash],db),
    addSession: (sid,uid,expiry,db) => execute('INSERT INTO auth_session(session_id,user_id,expires_at) VALUES (?,?,?)',[sid,uid,expiry],db),
    session: (sid,db,lock=false) => one('SELECT * FROM auth_session WHERE session_id=?'+(lock?' FOR UPDATE':''),[sid],db),
    revokeSession: (sid,db) => execute('UPDATE auth_session SET revoked=true WHERE session_id=?',[sid],db),
    revokeUser: (uid,db) => execute('UPDATE auth_session SET revoked=true WHERE user_id=?',[uid],db),
    // Column names come only from this fixed map, never from request keys.
    updateProfile(uid, changes, db) {
      const keys = Object.keys(PROFILE_COLUMNS).filter(key => Object.hasOwn(changes,key));
      if (!keys.length) return null;
      return execute('UPDATE `user` SET ' + keys.map(key => `${PROFILE_COLUMNS[key]}=?`).join(',')
        + (Object.hasOwn(changes,'profileImageUrl') ? ',profile_image_source=?,profile_image_key=NULL' : '')
        + " WHERE user_id=? AND status='ACTIVE' AND deleted_at IS NULL",
        // Clearing (null) is the member's choice too: USER keeps a later social login from refilling it.
        [...keys.map(key => changes[key]),...(Object.hasOwn(changes,'profileImageUrl') ? ['USER'] : []),uid], db);
    },
    setProfileImage: (uid,url,key,db) => execute("UPDATE `user` SET profile_image_url=?,profile_image_key=?,profile_image_source='USER' WHERE user_id=? AND status='ACTIVE' AND deleted_at IS NULL",[url,key,uid],db),
    // Withdrawal: refresh tokens are marked used (no revoked column); rows are kept for FK/audit.
    revokeUserRefresh: (uid,db) => execute('UPDATE auth_refresh_token rt INNER JOIN auth_session s ON s.session_id=rt.session_id SET rt.used=true WHERE s.user_id=?',[uid],db),
    deleteSocial: (uid,db) => execute('DELETE FROM user_social_account WHERE user_id=?',[uid],db),
    // active_email is generated from deleted_at, so it becomes NULL here automatically.
    async withdrawUser(uid,db) {
      // Enabled only after the history migration/privacy policy has been approved.
      // Runs in withdrawal's existing transaction while the user row is locked.
      if (recentContentEnabled()) await execute('DELETE FROM user_content_view_history WHERE user_id=?',[uid],db);
      return execute("UPDATE `user` SET status='DELETED',deleted_at=UTC_TIMESTAMP(),nickname=CONCAT('deleted_',user_id),name=NULL,email=NULL,phone=NULL,phone_verified_at=NULL,birth_date=NULL,gender=NULL,profile_image_url=NULL,profile_image_source=NULL,profile_image_key=NULL WHERE user_id=? AND status='ACTIVE' AND deleted_at IS NULL",[uid],db);
    },
    addRefresh: (hash,sid,expiry,db) => execute('INSERT INTO auth_refresh_token(token_hash,session_id,expires_at) VALUES (?,?,?)',[hash,sid,expiry],db),
    refresh: (hash,db,lock=false) => one('SELECT * FROM auth_refresh_token WHERE token_hash=?'+(lock?' FOR UPDATE':''),[hash],db),
    useRefresh: (hash,db) => execute('UPDATE auth_refresh_token SET used=true WHERE token_hash=?',[hash],db),
    async rate(key,limit,seconds,now) {
      return this.transaction(async db => {
        await execute('INSERT IGNORE INTO auth_rate_limit(bucket_hash,hits,expires_at) VALUES (?,0,?)',[key,new Date(now.getTime()+seconds*1000)],db);
        const row = await one('SELECT * FROM auth_rate_limit WHERE bucket_hash=? FOR UPDATE',[key],db);
        const expired = new Date(row.expires_at) <= now;
        const hits = expired ? 1 : row.hits+1;
        await execute('UPDATE auth_rate_limit SET hits=?,expires_at=? WHERE bucket_hash=?',[hits,expired?new Date(now.getTime()+seconds*1000):row.expires_at,key],db);
        return hits <= limit;
      });
    },
  };
};
module.exports = { createAuthRepository };
