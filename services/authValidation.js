const { fail } = require('../utils/authError');
const text = (value, max, code) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\x00-\x1f\x7f]/.test(value)) fail(400, code);
  return value.trim();
};
const phone = value => {
  if (typeof value !== 'string' || !/^010\d{8}$/.test(value)) fail(400, 'INVALID_PHONE');
  return value;
};
const nickname = value => text(value, 100, 'INVALID_NICKNAME');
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
module.exports = { phone, nickname, password, profile, signupProfile, token };
