-- Apply only after the dedicated speaker routes and writers have been retired.
-- No shared sessions, media or playback checkpoints are stored here.
DELETE FROM extensions WHERE id = 'xiaomi' AND kind = 'output';
DROP TABLE IF EXISTS xiaomi_connections;
