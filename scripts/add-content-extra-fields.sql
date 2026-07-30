-- content 테이블에 release_date, popularity, vote_average 컬럼 추가
ALTER TABLE `content`
  ADD COLUMN `release_date`  date           DEFAULT NULL AFTER `release_year`,
  ADD COLUMN `popularity`    decimal(10,3)  DEFAULT NULL AFTER `poster_url`,
  ADD COLUMN `vote_average`  decimal(4,2)   DEFAULT NULL AFTER `popularity`;
