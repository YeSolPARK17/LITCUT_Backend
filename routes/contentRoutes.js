const express = require('express');
const contentController = require('../controllers/contentController');
const recordController = require('../controllers/recordController');

const router = express.Router();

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
