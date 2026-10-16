-- READ ONLY. Compare these two table definitions and constraints to the
-- canonical proposed_create_tmdb_reference_mapping_tables.sql.
SELECT table_name, engine, table_collation
FROM information_schema.tables
WHERE table_schema = DATABASE()
  AND table_name IN ('tmdb_genre_mapping', 'tmdb_ott_provider_mapping')
ORDER BY table_name;

SELECT table_name, column_name, column_type, is_nullable
FROM information_schema.columns
WHERE table_schema = DATABASE()
  AND table_name IN ('tmdb_genre_mapping', 'tmdb_ott_provider_mapping')
ORDER BY table_name, ordinal_position;

SELECT table_name, index_name, non_unique, seq_in_index, column_name
FROM information_schema.statistics
WHERE table_schema = DATABASE()
  AND table_name IN ('tmdb_genre_mapping', 'tmdb_ott_provider_mapping')
ORDER BY table_name, index_name, seq_in_index;

SELECT table_name, constraint_name, constraint_type
FROM information_schema.table_constraints
WHERE constraint_schema = DATABASE()
  AND table_name IN ('tmdb_genre_mapping', 'tmdb_ott_provider_mapping')
ORDER BY table_name, constraint_type, constraint_name;
