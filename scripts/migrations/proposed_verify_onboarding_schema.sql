-- READ ONLY. Compare the table, column, index and FK inventories to the
-- proposed DDL after creation; an incomplete inventory is a stop condition.
SELECT table_name, engine, table_collation
FROM information_schema.tables
WHERE table_schema = DATABASE()
  AND table_name IN (
    'user_onboarding_profile', 'user_preferred_genre', 'user_interested_content',
    'onboarding_mood', 'user_preferred_mood', 'user_preferred_ott'
  )
ORDER BY table_name;

SELECT table_name, column_name, column_type, is_nullable
FROM information_schema.columns
WHERE table_schema = DATABASE()
  AND table_name IN (
    'user_onboarding_profile', 'user_preferred_genre', 'user_interested_content',
    'onboarding_mood', 'user_preferred_mood', 'user_preferred_ott'
  )
ORDER BY table_name, ordinal_position;

SELECT table_name, index_name, non_unique, seq_in_index, column_name
FROM information_schema.statistics
WHERE table_schema = DATABASE()
  AND table_name IN (
    'user_onboarding_profile', 'user_preferred_genre', 'user_interested_content',
    'onboarding_mood', 'user_preferred_mood', 'user_preferred_ott'
  )
ORDER BY table_name, index_name, seq_in_index;

SELECT table_name, constraint_name, constraint_type
FROM information_schema.table_constraints
WHERE constraint_schema = DATABASE()
  AND table_name IN (
    'user_onboarding_profile', 'user_preferred_genre', 'user_interested_content',
    'onboarding_mood', 'user_preferred_mood', 'user_preferred_ott'
  )
ORDER BY table_name, constraint_type, constraint_name;
