const { fail } = require('../utils/authError');
const text = (value, max, code) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\x00-\x1f\x7f]/.test(value)) fail(400, code);
  return value.trim();
};
const phone = value => {
  if (typeof value !== 'string' || !/^010\d{8}$/.test(value)) fail(400, 'INVALID_PHONE');
  return value;
};
// Withdrawn accounts are renamed to deleted_<user_id>; keep that namespace free
// on every path that accepts a nickname (signup, check-nickname, PATCH /me).
const WITHDRAWN_NICKNAME = /^deleted_/i;
const nickname = value => {
  const nick = text(value, 100, 'INVALID_NICKNAME');
  if (WITHDRAWN_NICKNAME.test(nick)) fail(400, 'INVALID_NICKNAME');
  return nick;
};
const password = (value, confirmation) => {
  if (typeof value !== 'string' || value.length < 10 || Buffer.byteLength(value) > 72 ||
      !/[A-Za-z]/.test(value) || !/\d/.test(value) || !/[^A-Za-z0-9\s]/.test(value)) fail(400, 'INVALID_PASSWORD');
  if (value !== confirmation) fail(400, 'PASSWORD_MISMATCH');
  return value;
};
const profile = (body, now = new Date()) => {
  const name = text(body.name, 100, 'INVALID_NAME');
  const nick = nickname(body.nickname);
  const number = phone(body.phone);
  const birth = body.birthDate;
  const date = typeof birth === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(birth) ? new Date(`${birth}T00:00:00Z`) : new Date(NaN);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== birth || birth < '1900-01-01' || birth > today) fail(400, 'INVALID_BIRTH_DATE');
  if (!['MALE','FEMALE','OTHER','UNSPECIFIED'].includes(body.gender)) fail(400, 'INVALID_GENDER');
  return { name, nickname: nick, phone: number, birthDate: birth, gender: body.gender };
};
// Email sign-in: trimmed and lower-cased; at most 254 characters, local@domain.tld.
const email = value => {
  if (typeof value !== 'string') fail(400, 'INVALID_EMAIL');
  const address = value.trim().toLowerCase();
  if (address.length > 254 || /[\x00-\x1f\x7f\s]/.test(address) || !/^[^@]+@[^@]+\.[^@.]+$/.test(address)) fail(400, 'INVALID_EMAIL');
  return address;
};
// Email account password: 8 characters or more with a letter and a digit, at most 72 UTF-8 bytes
// (bcrypt). The phone-era rule (password above) is unchanged.
const emailPassword = (value, confirmation) => {
  if (typeof value !== 'string' || value.length < 8 || Buffer.byteLength(value) > 72 || !/[A-Za-z]/.test(value) || !/\d/.test(value)) fail(400, 'INVALID_PASSWORD');
  if (value !== confirmation) fail(400, 'PASSWORD_MISMATCH');
  return value;
};
const token = value => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) fail(401, 'INVALID_TOKEN');
  return value;
};
// Passwordless signup accepts only a nickname plus explicitly supplied optional fields.
const signupProfile = (body, now = new Date()) => {
  const result = { nickname: nickname(body.nickname), name: null, birthDate: null, gender: null };
  if (body.name !== undefined && body.name !== null) result.name = text(body.name, 100, 'INVALID_NAME');
  if (body.birthDate !== undefined && body.birthDate !== null) {
    const birth = body.birthDate;
    const date = typeof birth === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(birth) ? new Date(`${birth}T00:00:00Z`) : new Date(NaN);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== birth || birth < '1900-01-01' || birth > today) fail(400, 'INVALID_BIRTH_DATE');
    result.birthDate = birth;
  }
  if (body.gender !== undefined && body.gender !== null) {
    if (!['MALE','FEMALE','OTHER','UNSPECIFIED'].includes(body.gender)) fail(400, 'INVALID_GENDER');
    result.gender = body.gender;
  }
  return result;
};
// PATCH /me. Omitted field = keep, null = clear (nickname cannot be cleared).
const GENDERS = ['MALE','FEMALE','OTHER','UNSPECIFIED'];
const PROFILE_UPDATE_FIELDS = ['nickname','name','birthDate','gender','profileImageUrl'];
const birthDate = (birth, now) => {
  const date = typeof birth === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(birth) ? new Date(`${birth}T00:00:00Z`) : new Date(NaN);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== birth || birth < '1900-01-01' || birth > today) fail(400, 'INVALID_BIRTH_DATE');
  return birth;
};
const profileUpdate = (body, now = new Date()) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'INVALID_REQUEST');
  const keys = Object.keys(body);
  if (keys.some(key => !PROFILE_UPDATE_FIELDS.includes(key))) fail(400, 'FIELD_NOT_EDITABLE');
  if (!keys.length) fail(400, 'EMPTY_PROFILE_UPDATE');
  const has = key => Object.hasOwn(body, key);
  const changes = {};
  if (has('nickname')) changes.nickname = nickname(body.nickname);
  if (has('name')) changes.name = body.name === null ? null : text(body.name, 100, 'INVALID_NAME');
  if (has('birthDate')) changes.birthDate = body.birthDate === null ? null : birthDate(body.birthDate, now);
  if (has('gender')) {
    if (body.gender !== null && !GENDERS.includes(body.gender)) fail(400, 'INVALID_GENDER');
    changes.gender = body.gender;
  }
  // Only null (delete). An image is set by POST /api/auth/me/profile-image, never from a client URL.
  if (has('profileImageUrl')) {
    if (body.profileImageUrl !== null) fail(400, 'INVALID_PROFILE_IMAGE_URL');
    changes.profileImageUrl = null;
  }
  return changes;
};
// Nickname length policy (config nicknameMaxLength), counted in code points so an emoji is one
// character. Applied only when a nickname is set (signup, check-nickname, a changed nickname on
// PATCH /me); existing nicknames are never re-checked. 400 INVALID_NICKNAME with maxLength.
const nicknameLength = (nick, maxLength) => {
  if (Array.from(nick).length > maxLength) fail(400, 'INVALID_NICKNAME', { maxLength });
  return nick;
};
module.exports = { phone, nickname, nicknameLength, password, profile, signupProfile, profileUpdate, token, email, emailPassword };
