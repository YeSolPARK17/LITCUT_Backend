-- OPTIONAL legacy delta, already included in schema.sql; never run after fresh bootstrap.
-- Apply only if ALL three columns are absent after inspecting actual DDL.
-- If partially present, prepare a reviewed delta for missing columns only.
-- content 테이블에 release_date, popularity, vote_average 컬럼 추가
ALTER TABLE `content`
  ADD COLUMN `release_date`  date           DEFAULT NULL AFTER `release_year`,
  ADD COLUMN `popularity`    decimal(10,3)  DEFAULT NULL AFTER `poster_url`,
  ADD COLUMN `vote_average`  decimal(4,2)   DEFAULT NULL AFTER `popularity`;
