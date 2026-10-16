const { timingSafeEqual } = require('node:crypto');

function imageUploadAuth(req, res, next) {
  const expectedKey = process.env.IMAGE_UPLOAD_API_KEY;
  const providedKey = req.get('x-image-upload-key');

  if (!expectedKey) {
    return res.status(503).json({
      success: false,
      message: '이미지 업로드 인증 설정이 필요합니다.',
    });
  }

  if (!providedKey) {
    return res.status(401).json({
      success: false,
      message: '인증 키가 필요합니다.',
    });
  }

  const expected = Buffer.from(expectedKey);
  const provided = Buffer.from(providedKey);

  if (
    expected.length !== provided.length ||
    !timingSafeEqual(expected, provided)
  ) {
    return res.status(403).json({
      success: false,
      message: '인증 키가 올바르지 않습니다.',
    });
  }

  next();
}

module.exports = imageUploadAuth;
