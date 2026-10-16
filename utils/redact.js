const REDACTED = '[REDACTED]';
const sensitiveKey = (key) => /authorization|cookie|password|passwd|secret|token|apikey|credential|phone|birthdate|name|smscode|otp/i
  .test(String(key).replace(/[^a-z0-9]/gi, ''));

const redactText = (value) => {
  let text = String(value);
  // Include configured secrets even when the message does not label them.
  const secrets = Object.entries(process.env)
    .filter(([key, secret]) => sensitiveKey(key) && secret)
    .map(([, secret]) => secret)
    .sort((a, b) => b.length - a.length);
  for (const secret of secrets) {
    for (const variant of new Set([secret, encodeURIComponent(secret)])) {
      text = text.split(variant).join(REDACTED);
    }
  }
  return text
    .replace(/\b(Bearer|Basic)\s+[^\s,;"']+/gi, `$1 ${REDACTED}`)
    .replace(/((?:authorization|(?:set-)?cookie)\s*[:=]\s*)[^\r\n]+/gi, `$1${REDACTED}`)
    .replace(/(["']?(?:[a-z0-9_-]*(?:authorization|cookie|password|passwd|secret|token|api[ _-]?key|credential)[a-z0-9_-]*)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;}]+)/gi, `$1${REDACTED}`)
    .replace(/(["']?(?:phone|name|nickname|birthDate|birth_date|code|otp|smsCode)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;}]+)/gi, `$1${REDACTED}`)
    .replace(/\b010[- ]?\d{4}[- ]?\d{4}\b/g, REDACTED)
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, `$1${REDACTED}@`);
};

// Raw errors can contain SQL, request bodies and unlabeled personal data.
// Keep only diagnostic codes; do not try to serialize message/stack/cause/sql.
const errorCode = (error) => {
  const code = error?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code)
    ? redactText(code) : 'UNCLASSIFIED_ERROR';
};

const redact = (value, seen = new WeakSet()) => {
  if (typeof value === 'string') return redactText(value);
  if (value instanceof Error) return { code: errorCode(value), message: REDACTED };
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  const result = Array.isArray(value)
    ? value.map((item) => redact(item, seen))
    : Object.fromEntries(Object.entries(value).map(([key, item]) => [
      redactText(key), sensitiveKey(key) || (key.toLowerCase() === 'code' && /^\d{6}$/.test(String(item))) ? REDACTED : redact(item, seen),
    ]));
  seen.delete(value);
  return result;
};

module.exports = { redact, redactText, errorCode };
