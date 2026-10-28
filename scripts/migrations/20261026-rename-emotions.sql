-- 2026-10-26: emotion names. 2 인상적이에요 -> 놀랐어요, 3 흥미로워요 -> 애매해요.
-- REVIEW ONLY. Never executed by the application. MySQL 8 / InnoDB, database login_db.
-- Run manually. Order with the backend deploy does not matter: GET /api/emotions reads the
-- names from this table, and the screen order (displayOrder 1, 2, 4, 3, 5) comes from the code
-- (controllers/recordController.js EMOTION_OPTIONS), not from the DB.
--
-- Effect on existing data: only emotion.emotion_name of IDs 2 and 3 changes. emotion_id values,
-- episode_record_emotion and overall_review_emotion are not touched, so existing records keep
-- their IDs and now show the new names. Records saved by the Android build before a514f29
-- (2026-10-26 14:07 KST, mapping [1,3,4,2,5]) were not swapped: as checked on 2026-10-26 the
-- ID 2/3 records were 13, mostly from withdrawn test accounts (see docs/FRONT_EMOTION_RENAME.md).
--
-- No schema change. emotion_name is UNIQUE; the new names do not collide with any other row.

-- 0. Read-only check. Expect 1 설레요, 2 인상적이에요, 3 흥미로워요, 4 화나요, 5 슬퍼요.
SELECT emotion_id, emotion_name, chip_image_url FROM emotion ORDER BY emotion_id;

-- 1. Rename. Each UPDATE must report 1 row affected; if one reports 0, ROLLBACK and check step 0.
START TRANSACTION;
UPDATE emotion SET emotion_name = '놀랐어요' WHERE emotion_id = 2 AND emotion_name = '인상적이에요';
UPDATE emotion SET emotion_name = '애매해요' WHERE emotion_id = 3 AND emotion_name = '흥미로워요';
-- Expect 1 설레요, 2 놀랐어요, 3 애매해요, 4 화나요, 5 슬퍼요. Otherwise ROLLBACK instead of COMMIT.
SELECT emotion_id, emotion_name FROM emotion ORDER BY emotion_id;
COMMIT;

-- 2. After the backend deploy: GET /api/emotions returns
--    [1 설레요, 2 놀랐어요, 4 화나요, 3 애매해요, 5 슬퍼요] with displayOrder 1..5.

-- Rollback (only if needed):
-- START TRANSACTION;
-- UPDATE emotion SET emotion_name = '인상적이에요' WHERE emotion_id = 2 AND emotion_name = '놀랐어요';
-- UPDATE emotion SET emotion_name = '흥미로워요' WHERE emotion_id = 3 AND emotion_name = '애매해요';
-- COMMIT;
