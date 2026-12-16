-- Do not rewrite existing receipts or infer historical origins. Context is
-- staged immediately before its new receipt within the same D1 batch.
CREATE TABLE IF NOT EXISTS member_play_context (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('manual','auto','repeat')),
  origin_kind TEXT CHECK(origin_kind IN ('artist','album','playlist')),
  origin_id TEXT,
  PRIMARY KEY (account_id,event_id),
  CHECK((origin_kind IS NULL) = (origin_id IS NULL))
);
CREATE TABLE IF NOT EXISTS member_history (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('track','artist','album','playlist')),
  item_id TEXT NOT NULL,
  played_at TEXT NOT NULL,
  event_id TEXT NOT NULL,
  play_count INTEGER NOT NULL,
  manual_count INTEGER NOT NULL,
  last_manual_at TEXT,
  PRIMARY KEY (account_id,kind,item_id)
);
CREATE INDEX IF NOT EXISTS idx_history_recent ON member_history(account_id,kind,played_at DESC,item_id);
CREATE TABLE IF NOT EXISTS member_history_state (
  account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  clears INTEGER NOT NULL DEFAULT 0,
  operation_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS member_history_clears (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('track','artist','album','playlist')),
  item_id TEXT NOT NULL DEFAULT '',
  cleared_at TEXT NOT NULL,
  PRIMARY KEY (account_id,kind,item_id)
);

-- Copy one summary per known recording. A retry cannot re-expose cleared items
-- or change lifetime counters, and requires no scan of the event log.
-- A clear permanently excludes the affected rows from legacy import. The
-- trigger below alone admits subsequent listens, even after clock skew.
INSERT INTO member_history(account_id,kind,item_id,played_at,event_id,play_count,manual_count)
SELECT p.account_id, 'track', p.track_id, p.last_played_at, 'legacy:' || p.track_id, p.play_count, 0
FROM member_track_plays p WHERE p.play_count > 0 AND NOT EXISTS (
  SELECT 1 FROM member_history_clears c WHERE c.account_id = p.account_id AND c.kind = 'track'
    AND c.item_id IN ('', p.track_id))
ON CONFLICT DO NOTHING;

CREATE TRIGGER IF NOT EXISTS trg_member_listening_history AFTER INSERT ON member_play_events BEGIN
  INSERT INTO member_history(account_id,kind,item_id,played_at,event_id,play_count,manual_count,last_manual_at)
  SELECT new.account_id, h.kind, h.item_id, min(new.played_at, new.received_at), new.event_id, 1,
    CASE WHEN h.mode = 'manual' THEN 1 ELSE 0 END,
    CASE WHEN h.mode = 'manual' THEN min(new.played_at, new.received_at) END
  FROM (
    SELECT 'track' AS kind, new.track_id AS item_id,
      (SELECT mode FROM member_play_context WHERE account_id = new.account_id AND event_id = new.event_id) AS mode
    UNION ALL
    SELECT origin_kind, origin_id, mode FROM member_play_context
      WHERE account_id = new.account_id AND event_id = new.event_id AND origin_kind IS NOT NULL
  ) h
  WHERE NOT EXISTS (SELECT 1 FROM member_history_clears c
    WHERE c.account_id = new.account_id AND c.kind = h.kind AND c.item_id IN ('', h.item_id)
      AND c.cleared_at >= min(new.played_at,new.received_at))
  ON CONFLICT(account_id,kind,item_id) DO UPDATE SET
    play_count = member_history.play_count + 1,
    manual_count = member_history.manual_count + excluded.manual_count,
    last_manual_at = CASE WHEN excluded.last_manual_at > COALESCE(member_history.last_manual_at,'')
      THEN excluded.last_manual_at ELSE member_history.last_manual_at END,
    event_id = CASE WHEN (excluded.played_at, excluded.event_id) > (member_history.played_at, member_history.event_id)
      THEN excluded.event_id ELSE member_history.event_id END,
    played_at = max(member_history.played_at, excluded.played_at);
END;
CREATE TRIGGER IF NOT EXISTS trg_member_listening_playlist AFTER DELETE ON member_playlists BEGIN
  DELETE FROM member_history WHERE account_id = old.account_id AND kind = 'playlist' AND item_id = old.id;
END;
