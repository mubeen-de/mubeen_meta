-- Add kitchen department station_id column to menu_categories so category-to-KDS TV routing persists
ALTER TABLE menu_categories
  ADD COLUMN IF NOT EXISTS station_id UUID REFERENCES stations(id) ON DELETE SET NULL;

-- Backfill category station_id from existing mapped items in each category where unset
UPDATE menu_categories mc
SET station_id = sub.station_id
FROM (
  SELECT DISTINCT ON (category_id) category_id, station_id
  FROM menu_items
  WHERE station_id IS NOT NULL
  ORDER BY category_id, updated_at DESC
) sub
WHERE mc.id = sub.category_id
  AND mc.station_id IS NULL;
