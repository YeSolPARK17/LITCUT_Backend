const net = require('node:net');

// Only a public, absolute HTTPS image address may leave the auth boundary. Query strings and
// fragments are rejected because providers can put credentials or signed tokens there.
const safeProfileImageUrl = value => {
  if (typeof value !== 'string' || !value || value.length > 500 || /[\s\x00-\x1f\x7f]/.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || !host || url.username || url.password || url.search || url.hash
    || url.port || net.isIP(host) || host === 'localhost' || host.endsWith('.localhost')
    || host.endsWith('.local') || !host.includes('.') || url.href !== value) return null;
  return value;
};

module.exports = { safeProfileImageUrl };
