-- Let the daily All time board read the top posts for each quality straight
-- off an index instead of scanning every post's totals five times
-- (server/ranking.server.ts, workOutAllTime).
CREATE INDEX post_totals_novel ON post_totals (novel DESC, post_id) WHERE novel > 0;
CREATE INDEX post_totals_fresh ON post_totals (fresh DESC, post_id) WHERE fresh > 0;
CREATE INDEX post_totals_clear ON post_totals (clear DESC, post_id) WHERE clear > 0;
CREATE INDEX post_totals_sharp ON post_totals (sharp DESC, post_id) WHERE sharp > 0;
CREATE INDEX post_totals_moving ON post_totals (moving DESC, post_id) WHERE moving > 0;
