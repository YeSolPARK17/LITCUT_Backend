-- LEGACY maintenance script: changes existing reference labels. NOT a bootstrap seed.
-- Keep for reviewed maintenance only. Fresh DBs use seeds/reference-data.sql instead.
INSERT INTO emotion (emotion_id, emotion_name, chip_image_url)
VALUES
  (1, '설레요', NULL),
  (2, '인상적이에요', NULL),
  (3, '흥미로워요', NULL),
  (4, '화나요', NULL),
  (5, '슬퍼요', NULL)
ON DUPLICATE KEY UPDATE
  emotion_name = VALUES(emotion_name);
