const express = require('express');
const contentController = require('../controllers/contentController');
const recordController = require('../controllers/recordController');
const favoriteController = require('../controllers/favoriteController');
const recentContentController = require('../controllers/recentContentController').createRecentContentController();
const imageController = require('../controllers/imageController');
const imageUpload = require('../config/imageUpload');
const imageUploadAuth = require('../middleware/imageUploadAuth');
const defaultAuthenticate = require('../middleware/authenticate');
const { authorizeUser,requireAdmin } = require('../middleware/authorizeUser');
const { createDemoOnly } = require('../middleware/demoOnly');

const createContentRouter = ({ authenticate = defaultAuthenticate, demo = false, env = process.env } = {}) => {
const router = express.Router();
if (!demo) {
// 명장면 이미지 업로드 API (개발용)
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

}

const personal = [demo ? createDemoOnly(env) : authenticate,authorizeUser];

router.get('/home', ...personal, contentController.getHomeView);
router.get('/recommendations/explore', ...personal, contentController.getExploreView);
router.get('/favorites', ...personal, favoriteController.listFavorites);
router.get('/recent-contents', ...personal, recentContentController.list);
router.put('/contents/:contentId/view-history', ...personal, recentContentController.record);
router.get('/contents/tmdb/:contentType/:tmdbId/user-state', ...personal, favoriteController.getTmdbState);
router.put('/contents/tmdb/:contentType/:tmdbId/user-state', ...personal, favoriteController.putTmdbState);
router.post('/contents', ...personal, requireAdmin);
router.get('/contents/autocomplete', contentController.getContentAutocomplete);
router.get('/contents', contentController.getContents);

router.get('/emotions', recordController.getEmotions);
router.get('/records/contents', ...personal, recordController.getRecordContents);
router.get('/contents/:contentId/records', ...personal, recordController.getContentRecords);
router.delete('/contents/:contentId/records', ...personal, recordController.deleteContentRecords);
router.put('/contents/:contentId/watch-status', ...personal, recordController.updateWatchStatus);
router.put('/contents/:contentId/archive-status', ...personal, recordController.updateArchiveStatus);
router.get('/contents/:contentId/user-state', ...personal, recordController.getUserContentState);
router.put('/contents/:contentId/user-state', ...personal, recordController.updateUserContentState);

router.post('/contents/:contentId/scene-records', ...personal, recordController.createSceneRecord);
router.get('/contents/:contentId/scene-records', ...personal, recordController.getSceneRecords);
router.get('/scene-records/:sceneRecordId', ...personal, recordController.getSceneRecord);
router.patch('/scene-records/:sceneRecordId', ...personal, recordController.updateSceneRecord);
router.delete('/scene-records/:sceneRecordId', ...personal, recordController.deleteSceneRecord);

router.post('/contents/:contentId/overall-reviews', ...personal, recordController.createOverallReview);
router.get('/contents/:contentId/overall-reviews', ...personal, recordController.getOverallReviews);
router.get('/overall-reviews/:overallReviewId', ...personal, recordController.getOverallReview);
router.patch('/overall-reviews/:overallReviewId', ...personal, recordController.updateOverallReview);
router.delete('/overall-reviews/:overallReviewId', ...personal, recordController.deleteOverallReview);

router.post('/contents/:contentId/episode-records', ...personal, recordController.createEpisodeRecord);
router.get('/contents/:contentId/episode-records', ...personal, recordController.getEpisodeRecords);
router.get('/episode-records/:episodeRecordId', ...personal, recordController.getEpisodeRecord);
router.patch('/episode-records/:episodeRecordId', ...personal, recordController.updateEpisodeRecord);
router.delete('/episode-records/:episodeRecordId', ...personal, recordController.deleteEpisodeRecord);

router.get('/contents/:contentType/:contentId/me', ...personal, contentController.getPersonalContentDetail);
router.get('/contents/tmdb/:contentType/:tmdbId/detail', contentController.getTmdbContentPageDetail);
router.get('/contents/:contentType/:contentId/detail', contentController.getContentPageDetail);
router.get('/contents/:contentType/:contentId', contentController.getContentDetails);

router.get('/videos', contentController.getVideos);

return router;
};
module.exports = createContentRouter();
module.exports.createContentRouter = createContentRouter;
