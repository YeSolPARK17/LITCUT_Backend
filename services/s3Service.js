const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { randomUUID } = require('node:crypto');
const FileType = require('file-type');

const REGION = 'us-west-1';
const BUCKET = 'project13-113-calif-s3';

const s3 = new S3Client({ region: REGION });
const SCENE_IMAGE_KEY_PATTERN = /^scene-images\/[0-9a-f-]{36}\.(jpg|png|webp)$/;
const DELETE_TIMEOUT_MS = 5000;

// image_url can also hold a device URI or an external URL; only our S3 keys match.
const isSceneImageKey = (key) => typeof key === 'string' && SCENE_IMAGE_KEY_PATTERN.test(key);

const allowedTypes = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

async function uploadImage(file) {
  if (!file || !Buffer.isBuffer(file.buffer)) {
    const error = new Error('이미지 파일이 필요합니다.');
    error.status = 400;
    throw error;
  }

  if (file.size > 5 * 1024 * 1024) {
    const error = new Error('이미지는 최대 5MB까지 업로드할 수 있습니다.');
    error.status = 413;
    throw error;
  }

  const detected = await FileType.fromBuffer(file.buffer);

  if (!detected || !allowedTypes[detected.mime]) {
    const error = new Error('지원하지 않는 이미지 형식입니다.');
    error.status = 400;
    throw error;
  }

  const extension = allowedTypes[detected.mime];
  const key = `scene-images/${randomUUID()}.${extension}`;

  await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: key,
      Body: file.buffer,
      ContentType: detected.mime,
    })
  );

  return {
    key,
    bucket: BUCKET,
  };
}

// S3 이미지 임시 접근 URL 생성
async function getImageUrl(key) {
  if (
    typeof key !== 'string' ||
    !/^scene-images\/[0-9a-f-]{36}\.(jpg|png|webp)$/.test(key)
  ) {
    throw new Error('올바르지 않은 이미지 키입니다.');
  }

  const command = new GetObjectCommand({
    Bucket: BUCKET,
    Key: key,
  });

  return getSignedUrl(s3, command, {
    expiresIn: 300,
  });
}

// 명장면 이미지 삭제(기록 삭제 후 정리용)
async function deleteImage(key) {
  if (!isSceneImageKey(key)) {
    throw new Error('올바르지 않은 이미지 키입니다.');
  }

  await s3.send(
    new DeleteObjectCommand({
      Bucket: BUCKET,
      Key: key,
    }),
    { abortSignal: AbortSignal.timeout(DELETE_TIMEOUT_MS) }
  );
}

module.exports = { uploadImage, getImageUrl, deleteImage, isSceneImageKey };// S3 이미지 임시 접근 URL 생성
