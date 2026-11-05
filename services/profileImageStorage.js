const { randomUUID } = require('node:crypto');
const { S3Client, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { fail } = require('../utils/authError');
const { logWarning } = require('../utils/logger');
const { safeProfileImageUrl } = require('./social/profileImageUrl');

const KEY_PATTERN = /^profile-images\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/;
const REQUEST_TIMEOUT_MS = 10000;
// A new key per upload, so an object never changes and can be cached for good.
const CACHE_CONTROL = 'public, max-age=31536000, immutable';
const identifier = value => (typeof value === 'string' && /^[\w.-]{1,100}$/.test(value) ? value : null);

// No access keys here: the SDK takes credentials from the EC2 instance role.
const createProfileImageStorage = ({ env = process.env, clientFactory = region => new S3Client({ region }), logFailure = logWarning } = {}) => {
  let client;
  const settings = () => {
    const region = env.AWS_REGION?.trim();
    const bucket = env.PROFILE_IMAGE_BUCKET?.trim();
    const baseUrl = env.PROFILE_IMAGE_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '');
    // An address the auth responses would drop (http, IP, query string) counts as no setting.
    if (!region || !bucket || !baseUrl || !safeProfileImageUrl(`${baseUrl}/profile-images/${randomUUID()}.webp`)) return null;
    return { region, bucket, baseUrl };
  };
  const required = () => settings() || fail(503, 'IMAGE_STORAGE_UNAVAILABLE');
  const send = async (operation, region, command) => {
    client ||= clientFactory(region);
    try {
      await client.send(command, { abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      // The error class and status say enough (AccessDenied, CredentialsProviderError...). Never the message.
      logFailure('profile_image_storage_failed', { operation, reason: identifier(error?.name), httpStatus: error?.$metadata?.httpStatusCode ?? null });
      fail(503, 'IMAGE_STORAGE_UNAVAILABLE');
    }
  };
  return {
    configured: () => settings() !== null,
    async store(image) {
      const { region, bucket, baseUrl } = required();
      const key = `profile-images/${randomUUID()}.webp`;
      await send('PUT', region, new PutObjectCommand({ Bucket: bucket, Key: key, Body: image, ContentType: 'image/webp', CacheControl: CACHE_CONTROL }));
      return { key, url: `${baseUrl}/${key}` };
    },
    async remove(key) {
      const { region, bucket } = required();
      if (!KEY_PATTERN.test(String(key))) fail(503, 'IMAGE_STORAGE_UNAVAILABLE');
      await send('DELETE', region, new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
};

module.exports = { createProfileImageStorage, KEY_PATTERN };
