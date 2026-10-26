-- Required reference data, NOT demo users or recommendation fixtures.
-- Run once after schema.sql on a NEW EMPTY database.
-- Plain INSERT intentionally fails on conflicts: never overwrite existing emotion IDs.
INSERT INTO `emotion` (`emotion_id`, `emotion_name`) VALUES
(1, '설레요'),
(2, '놀랐어요'),
(3, '애매해요'),
(4, '화나요'),
(5, '슬퍼요');
