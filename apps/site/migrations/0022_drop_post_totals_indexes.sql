-- Drop the five per-quality indexes on post_totals (0021_post_totals_indexes.sql).
-- The reaction triggers update all five quality columns in one SET clause, so
-- SQLite maintains all five indexes on every reaction — trading extra writes on
-- the hottest write path for a once-a-day scan in workOutAllTime().
DROP INDEX IF EXISTS post_totals_novel;
DROP INDEX IF EXISTS post_totals_fresh;
DROP INDEX IF EXISTS post_totals_clear;
DROP INDEX IF EXISTS post_totals_sharp;
DROP INDEX IF EXISTS post_totals_moving;
