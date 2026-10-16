-- OPTIONAL legacy delta; schema.sql already includes this column.
-- Apply only if chip_image_url is absent after inspecting actual DDL.
ALTER TABLE emotion
  ADD COLUMN chip_image_url VARCHAR(500) NULL AFTER emotion_name;
