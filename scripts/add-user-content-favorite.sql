-- OPTIONAL legacy delta; schema.sql already includes this column.
-- Apply only if is_favorite is absent and the rest of the table matches the canonical DDL.
ALTER TABLE user_content_status
  ADD COLUMN is_favorite BOOLEAN NOT NULL DEFAULT FALSE AFTER watch_status;
