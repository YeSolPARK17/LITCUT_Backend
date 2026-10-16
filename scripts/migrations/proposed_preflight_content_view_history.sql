-- READ-ONLY PROPOSAL: use only after the exact AWS DB/endpoint is verified.
-- Never print credentials, user rows or history rows. No migration/seed/backfill.
SELECT DATABASE() AS selected_database, VERSION() AS mysql_version;
SELECT TABLE_NAME, TABLE_TYPE, ENGINE, TABLE_COLLATION
FROM information_schema.TABLES
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('user','content','user_content_view_history');
SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA=DATABASE() AND (
  (TABLE_NAME='user' AND COLUMN_NAME IN ('user_id','status','deleted_at')) OR
  (TABLE_NAME='content' AND COLUMN_NAME IN ('content_id','deleted_at')) OR
  (TABLE_NAME='user_content_status' AND COLUMN_NAME='is_favorite') OR
  TABLE_NAME='user_content_view_history');
SELECT TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('user','content','user_content_status','user_content_view_history')
ORDER BY TABLE_NAME,INDEX_NAME,SEQ_IN_INDEX;
SELECT CONSTRAINT_NAME,COLUMN_NAME,REFERENCED_TABLE_SCHEMA,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME
FROM information_schema.KEY_COLUMN_USAGE
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='user_content_view_history'
ORDER BY CONSTRAINT_NAME,ORDINAL_POSITION;
SELECT CONSTRAINT_NAME,UPDATE_RULE,DELETE_RULE
FROM information_schema.REFERENTIAL_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME='user_content_view_history';
