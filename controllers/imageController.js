const { uploadImage, getImageUrl } = require('../services/s3Service');
const pool = require('../config/db');
const uploadSceneImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: '이미지 파일이 필요합니다.',
      });
    }

    const result = await uploadImage(req.file);

    return res.status(201).json({
      success: true,
      imageKey: result.key,
    });
  } catch (error) {
    console.error('S3 upload error:', error);

    return res.status(error.status || 500).json({
      success: false,
      message:
        error.status && error.status < 500
          ? error.message
          : '이미지 업로드에 실패했습니다.',
    });
  }
};
// 개발용: S3 이미지 임시 URL 발급
const getSceneImageUrl = async (req, res) => {
  try {
    const { imageKey } = req.body || {};

    if (
      typeof imageKey !== 'string' ||
      !/^scene-images\/[0-9a-f-]{36}\.(jpg|png|webp)$/.test(imageKey)
    ) {
      return res.status(400).json({
        success: false,
        message: '올바른 이미지 키가 필요합니다.',
      });
    }

    const imageUrl = await getImageUrl(imageKey);

    return res.status(200).json({
      success: true,
      imageUrl,
      expiresIn: 300,
    });
  } catch (error) {
    console.error('S3 image URL error:', error);

    return res.status(500).json({
      success: false,
      message: '이미지 조회 URL 생성에 실패했습니다.',
    });
  }
};

// 개발용: 명장면 기록 ID로 S3 이미지 조회
const getSceneRecordImage = async (req, res) => {
  const sceneRecordId = Number(req.params.sceneRecordId);

  if (!Number.isSafeInteger(sceneRecordId) || sceneRecordId <= 0) {
    return res.status(400).json({
      success: false,
      message: '올바른 명장면 기록 ID가 필요합니다.',
    });
  }

  try {
    const [rows] = await pool.execute(
      `
        SELECT image_url
        FROM scene_record
        WHERE scene_record_id = ?
          AND deleted_at IS NULL
        LIMIT 1
      `,
      [sceneRecordId]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: '명장면 기록을 찾을 수 없습니다.',
      });
    }

    const imageKey = rows[0].image_url;

    if (!imageKey) {
      return res.status(404).json({
        success: false,
        message: '등록된 이미지가 없습니다.',
      });
    }

    // 기존 외부 URL과 S3 이미지 키 구분
    if (!/^scene-images\/[0-9a-f-]{36}\.(jpg|png|webp)$/.test(imageKey)) {
      return res.status(400).json({
        success: false,
        message: 'S3 이미지 키가 아닌 기록입니다.',
      });
    }

    const imageUrl = await getImageUrl(imageKey);

    return res.status(200).json({
      success: true,
      sceneRecordId,
      imageUrl,
      expiresIn: 300,
    });
  } catch (error) {
    console.error('Scene record image error:', error);

    return res.status(500).json({
      success: false,
      message: '명장면 이미지 조회에 실패했습니다.',
    });
  }
};

module.exports = {
  uploadSceneImage,
  getSceneImageUrl,
  getSceneRecordImage,
};
