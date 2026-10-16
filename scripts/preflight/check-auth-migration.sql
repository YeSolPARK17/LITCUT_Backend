-- READ ONLY. Select the intended LOCAL database in your client first.
-- Run metadata section first. If user is uppercase on a case-sensitive server,
-- stop: do not blindly execute the lowercase user queries below.
SELECT DATABASE() AS selected_database, VERSION() AS mysql_version,
       @@lower_case_table_names AS lower_case_table_names,
       @@character_set_database AS database_charset,
       @@collation_database AS database_collation, @@sql_mode AS sql_mode;
SHOW TABLES;
SELECT TABLE_NAME, ENGINE, TABLE_COLLATION
FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
AND (LOWER(TABLE_NAME) = 'user' OR TABLE_NAME IN
('auth_phone_challenge','auth_proof','user_social_account','auth_social_grant',
 'auth_session','auth_refresh_token','auth_rate_limit'));
SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,COLLATION_NAME
FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND LOWER(TABLE_NAME)='user';
SELECT TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME
FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND LOWER(TABLE_NAME)='user';
SELECT TABLE_NAME,CONSTRAINT_NAME,COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME
FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE()
AND (LOWER(TABLE_NAME)='user' OR LOWER(REFERENCED_TABLE_NAME)='user');
SHOW CREATE TABLE `user`;
SELECT COUNT(*) AS user_count, SUM(nickname IS NULL) AS null_nickname,
 SUM(email IS NULL) AS null_email, SUM(password IS NULL) AS null_password,
 SUM(nickname IS NOT NULL AND CHAR_LENGTH(TRIM(nickname))=0) AS blank_nickname,
 MAX(CHAR_LENGTH(email)) AS max_email_length, MAX(CHAR_LENGTH(password)) AS max_password_length
FROM `user`;
-- Counts only: avoids printing existing personal values. Uses actual nickname collation.
SELECT COUNT(*) AS duplicate_nickname_groups FROM
(SELECT nickname FROM `user` GROUP BY nickname HAVING COUNT(*)>1) AS duplicates;
-- Baseline must have NO phone column; all newly added phone values will be NULL.
-- If phone already exists, this is NOT a clean one-shot migration. Stop and run
-- these optional SELECT statements individually after confirming the column:
-- SELECT COUNT(*) AS duplicate_phone_groups FROM
-- (SELECT phone FROM `user` WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*)>1) d;
-- SELECT SUM(phone IS NULL) AS null_phone,
-- SUM(phone IS NOT NULL AND phone NOT REGEXP '^010[0-9]{8}$') AS invalid_phone FROM `user`;
