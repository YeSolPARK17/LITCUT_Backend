-- PROPOSAL ONLY. Run only after genre insert succeeds, in the same transaction.
-- No INSERT IGNORE: duplicates must fail visibly. No COMMIT here.
INSERT INTO `ott_provider` (`ott_name`) VALUES
  ('Netflix'), ('TVING'), ('Coupang Play'), ('Disney+'), ('WATCHA'),
  ('Wavve'), ('Laftel'), ('Apple TV+'), ('Amazon Prime Video');
