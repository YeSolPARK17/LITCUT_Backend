-- PROPOSAL ONLY. Same interactive MySQL session must remain open through all
-- reference apply/verify files. Preflight must be clean first. No COMMIT here.
START TRANSACTION;
INSERT INTO `genre` (`genre_name`) VALUES
  ('액션'), ('로맨스'), ('SF'), ('코미디'), ('애니메이션'),
  ('스릴러'), ('공포'), ('판타지'), ('히어로');
