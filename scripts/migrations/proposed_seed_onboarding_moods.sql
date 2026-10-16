-- PROPOSAL ONLY. Run only after the six onboarding tables exist and
-- onboarding_mood is empty. Use an interactive session. This intentionally
-- has no COMMIT: validate the 12 rows in the same session, then COMMIT;
-- otherwise ROLLBACK;. A duplicate run must fail on the primary/unique key.
START TRANSACTION;

INSERT INTO `onboarding_mood` (`mood_code`, `display_name`, `sort_order`) VALUES
  ('IMMERSIVE', '몰입감 있는', 1),
  ('MOVING', '감동적인', 2),
  ('CHEERFUL', '유쾌한', 3),
  ('SUSPENSEFUL', '긴장감 넘치는', 4),
  ('CALM', '잔잔한', 5),
  ('EXCITING', '설레는', 6),
  ('THOUGHT_PROVOKING', '생각할 거리가 있는', 7),
  ('WARM', '따뜻한', 8),
  ('SATISFYING', '통쾌한', 9),
  ('LINGERING', '여운이 남는', 10),
  ('SPOOKY', '오싹한', 11),
  ('UNPREDICTABLE', '예측할 수 없는', 12);

-- Validate SELECT COUNT(*) and the complete code/name/order set before COMMIT.
