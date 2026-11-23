CREATE TABLE IF NOT EXISTS offline_device_proofs (
    proof_hash TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1))
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_offline_device_account ON offline_device_proofs(account_id) WHERE deleted = 0;
CREATE TRIGGER IF NOT EXISTS ft_music_offline_account_deleted AFTER DELETE ON accounts BEGIN
    UPDATE offline_device_proofs SET deleted = 1 WHERE account_id = OLD.account_id AND deleted = 0;
END;

-- Only the reserved Android event IDs need durable retry receipts. Keep the
-- recent events, counters and retention policy separate from these keys.
CREATE TABLE IF NOT EXISTS Member_Offline_Play_Keys (
    account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    PRIMARY KEY (account_id, event_id)
) WITHOUT ROWID;
INSERT OR IGNORE INTO Member_Offline_Play_Keys(account_id, event_id)
    SELECT account_id, event_id FROM Member_All_Play_Events
    WHERE substr(event_id, 1, 8) = 'offline_';
CREATE TRIGGER IF NOT EXISTS ft_music_offline_local_dedupe BEFORE INSERT ON Member_Play_Events
WHEN substr(NEW.event_id, 1, 8) = 'offline_' AND EXISTS (
    SELECT 1 FROM Member_Offline_Play_Keys WHERE account_id = NEW.account_id AND event_id = NEW.event_id
) BEGIN
    SELECT RAISE(IGNORE);
END;
CREATE TRIGGER IF NOT EXISTS ft_music_offline_external_dedupe BEFORE INSERT ON Member_External_Play_Events
WHEN substr(NEW.event_id, 1, 8) = 'offline_' AND EXISTS (
    SELECT 1 FROM Member_Offline_Play_Keys WHERE account_id = NEW.account_id AND event_id = NEW.event_id
) BEGIN
    SELECT RAISE(IGNORE);
END;
CREATE TRIGGER IF NOT EXISTS ft_music_offline_local_key AFTER INSERT ON Member_Play_Events
WHEN substr(NEW.event_id, 1, 8) = 'offline_' BEGIN
    INSERT INTO Member_Offline_Play_Keys(account_id, event_id) VALUES (NEW.account_id, NEW.event_id);
END;
CREATE TRIGGER IF NOT EXISTS ft_music_offline_external_key AFTER INSERT ON Member_External_Play_Events
WHEN substr(NEW.event_id, 1, 8) = 'offline_' BEGIN
    INSERT INTO Member_Offline_Play_Keys(account_id, event_id) VALUES (NEW.account_id, NEW.event_id);
END;

CREATE TABLE IF NOT EXISTS Song_Audio_Properties (
    object_key TEXT PRIMARY KEY,
    audio_version TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    analysis_state TEXT NOT NULL DEFAULT 'pending' CHECK (analysis_state IN ('pending', 'complete', 'failed')),
    track_gain_db REAL,
    track_peak REAL,
    failure_reason TEXT,
    updated_at INTEGER NOT NULL,
    CHECK (
      (analysis_state = 'complete' AND track_gain_db IS NOT NULL AND track_peak > 0 AND failure_reason IS NULL)
      OR (analysis_state = 'failed' AND track_gain_db IS NULL AND track_peak IS NULL AND failure_reason IS NOT NULL)
      OR (analysis_state = 'pending' AND track_gain_db IS NULL AND track_peak IS NULL AND failure_reason IS NULL)
    )
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_songs_audio_pending ON Song_Audio_Properties(updated_at, object_key)
    WHERE analysis_state = 'pending';
