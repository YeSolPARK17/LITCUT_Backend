const express = require('express');
const contentController = require('../controllers/contentController');
const recordController = require('../controllers/recordController');

const imageController = require('../controllers/imageController');
const imageUpload = require('../config/imageUpload');
const imageUploadAuth = require('../middleware/imageUploadAuth');

const router = express.Router();

// Development-only S3 routes; requires IMAGE_UPLOAD_API_KEY.
router.post(
  '/images/scene',
  imageUploadAuth,
  (req, res, next) => {
    imageUpload.single('image')(req, res, (error) => {
      if (!error) return next();

      return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({
        success: false,
        message:
          error.code === 'LIMIT_FILE_SIZE'
            ? '이미지는 최대 5MB까지 업로드할 수 있습니다.'
            : '이미지 업로드 요청이 올바르지 않습니다.',
      });
    });
  },
  imageController.uploadSceneImage
);
// 개발용: S3 이미지 임시 URL 조회
router.post(
  '/images/scene/url',
  imageUploadAuth,
  imageController.getSceneImageUrl
);




router.get('/scene-records/:sceneRecordId/image', imageUploadAuth, imageController.getSceneRecordImage);


router.get('/home', contentController.getHomeView);
router.post('/contents', contentController.createContent);
router.get('/contents/autocomplete', contentController.getContentAutocomplete);
router.get('/contents', contentController.getContents);

router.get('/emotions', recordController.getEmotions);
router.get('/records/contents', recordController.getRecordContents);
router.get('/contents/:contentId/records', recordController.getContentRecords);
router.put('/contents/:contentId/watch-status', recordController.updateWatchStatus);

router.post('/contents/:contentId/scene-records', recordController.createSceneRecord);
router.get('/contents/:contentId/scene-records', recordController.getSceneRecords);
router.patch('/scene-records/:sceneRecordId', recordController.updateSceneRecord);
router.delete('/scene-records/:sceneRecordId', recordController.deleteSceneRecord);

router.post('/contents/:contentId/overall-reviews', recordController.createOverallReview);
router.get('/contents/:contentId/overall-reviews', recordController.getOverallReviews);
router.patch('/overall-reviews/:overallReviewId', recordController.updateOverallReview);
router.delete('/overall-reviews/:overallReviewId', recordController.deleteOverallReview);

router.post('/contents/:contentId/episode-records', recordController.createEpisodeRecord);
router.get('/contents/:contentId/episode-records', recordController.getEpisodeRecords);
router.patch('/episode-records/:episodeRecordId', recordController.updateEpisodeRecord);
router.delete('/episode-records/:episodeRecordId', recordController.deleteEpisodeRecord);

router.get('/contents/:contentType/:contentId/detail', contentController.getContentPageDetail);
router.get('/contents/:contentType/:contentId', contentController.getContentDetails);

router.get('/videos', contentController.getVideos);

module.exports = router;
