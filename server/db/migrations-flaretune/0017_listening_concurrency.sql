CREATE TABLE IF NOT EXISTS Member_Android_Play_Ranges (
    account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
    stream_id TEXT NOT NULL CHECK (length(stream_id) = 32 AND stream_id NOT GLOB '*[^0-9a-f]*'),
    first_sequence INTEGER NOT NULL CHECK (first_sequence >= 1),
    last_sequence INTEGER NOT NULL CHECK (last_sequence BETWEEN first_sequence AND 9007199254740991),
    PRIMARY KEY (account_id, stream_id, first_sequence)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_android_play_range_end ON Member_Android_Play_Ranges(account_id, stream_id, last_sequence);

-- The only writer inputs are single accepted sequence numbers. Merge each
-- with its adjacent intervals in the same transaction as the play increment.
CREATE TRIGGER IF NOT EXISTS ft_music_android_range_dedupe BEFORE INSERT ON Member_Android_Play_Ranges
WHEN NEW.first_sequence <= (
    SELECT last_sequence FROM Member_Android_Play_Ranges
    WHERE account_id = NEW.account_id AND stream_id = NEW.stream_id AND first_sequence <= NEW.first_sequence
    ORDER BY first_sequence DESC LIMIT 1
) BEGIN
    SELECT RAISE(IGNORE);
END;
CREATE TRIGGER IF NOT EXISTS ft_music_android_range_merge AFTER INSERT ON Member_Android_Play_Ranges BEGIN
    UPDATE Member_Android_Play_Ranges SET last_sequence = COALESCE((
        SELECT last_sequence FROM Member_Android_Play_Ranges
        WHERE account_id = NEW.account_id AND stream_id = NEW.stream_id AND first_sequence = NEW.last_sequence + 1
    ), NEW.last_sequence)
    WHERE account_id = NEW.account_id AND stream_id = NEW.stream_id AND first_sequence = NEW.first_sequence;
    DELETE FROM Member_Android_Play_Ranges
    WHERE account_id = NEW.account_id AND stream_id = NEW.stream_id AND first_sequence = NEW.last_sequence + 1;
    UPDATE Member_Android_Play_Ranges SET last_sequence = (
        SELECT last_sequence FROM Member_Android_Play_Ranges
        WHERE account_id = NEW.account_id AND stream_id = NEW.stream_id AND first_sequence = NEW.first_sequence
    ) WHERE account_id = NEW.account_id AND stream_id = NEW.stream_id AND last_sequence = NEW.first_sequence - 1;
    DELETE FROM Member_Android_Play_Ranges
    WHERE account_id = NEW.account_id AND stream_id = NEW.stream_id AND first_sequence = NEW.first_sequence
      AND NEW.first_sequence <= (
        SELECT last_sequence FROM Member_Android_Play_Ranges
        WHERE account_id = NEW.account_id AND stream_id = NEW.stream_id AND first_sequence < NEW.first_sequence
        ORDER BY first_sequence DESC LIMIT 1
      );
END;

-- Leave the 0016 exact-key read guards in place. Old hosts can already have
-- accepted the current ID format, and old Android clients still send random IDs.

DROP TRIGGER IF EXISTS ft_music_offline_local_key;
CREATE TRIGGER ft_music_offline_local_key AFTER INSERT ON Member_Play_Events
WHEN substr(NEW.event_id, 1, 8) = 'offline_' AND NOT (
    length(NEW.event_id) BETWEEN 45 AND 60
    AND substr(NEW.event_id, 12, 32) NOT GLOB '*[^0-9a-f]*'
    AND CAST(substr(NEW.event_id, 45) AS INTEGER) BETWEEN 1 AND 9007199254740991
    AND NEW.event_id = printf('offline_v2_%s_%d', substr(NEW.event_id, 12, 32), CAST(substr(NEW.event_id, 45) AS INTEGER))
) BEGIN
    INSERT INTO Member_Offline_Play_Keys(account_id, event_id) VALUES (NEW.account_id, NEW.event_id);
END;
CREATE TRIGGER IF NOT EXISTS ft_music_android_local_dedupe BEFORE INSERT ON Member_Play_Events
WHEN substr(NEW.event_id, 1, 11) = 'offline_v2_' AND (
    length(NEW.event_id) BETWEEN 45 AND 60
    AND substr(NEW.event_id, 12, 32) NOT GLOB '*[^0-9a-f]*'
    AND CAST(substr(NEW.event_id, 45) AS INTEGER) BETWEEN 1 AND 9007199254740991
    AND NEW.event_id = printf('offline_v2_%s_%d', substr(NEW.event_id, 12, 32), CAST(substr(NEW.event_id, 45) AS INTEGER))
) AND CAST(substr(NEW.event_id, 45) AS INTEGER) <= (
    SELECT last_sequence FROM Member_Android_Play_Ranges
    WHERE account_id = NEW.account_id AND stream_id = substr(NEW.event_id, 12, 32) AND first_sequence <= CAST(substr(NEW.event_id, 45) AS INTEGER)
    ORDER BY first_sequence DESC LIMIT 1
) BEGIN
    SELECT RAISE(IGNORE);
END;
CREATE TRIGGER IF NOT EXISTS ft_music_android_local_range AFTER INSERT ON Member_Play_Events
WHEN substr(NEW.event_id, 1, 11) = 'offline_v2_' AND (
    length(NEW.event_id) BETWEEN 45 AND 60
    AND substr(NEW.event_id, 12, 32) NOT GLOB '*[^0-9a-f]*'
    AND CAST(substr(NEW.event_id, 45) AS INTEGER) BETWEEN 1 AND 9007199254740991
    AND NEW.event_id = printf('offline_v2_%s_%d', substr(NEW.event_id, 12, 32), CAST(substr(NEW.event_id, 45) AS INTEGER))
) BEGIN
    INSERT INTO Member_Android_Play_Ranges(account_id, stream_id, first_sequence, last_sequence)
    VALUES (NEW.account_id, substr(NEW.event_id, 12, 32), CAST(substr(NEW.event_id, 45) AS INTEGER), CAST(substr(NEW.event_id, 45) AS INTEGER));
END;

DROP TRIGGER IF EXISTS ft_music_offline_external_key;
CREATE TRIGGER ft_music_offline_external_key AFTER INSERT ON Member_External_Play_Events
WHEN substr(NEW.event_id, 1, 8) = 'offline_' AND NOT (
    length(NEW.event_id) BETWEEN 45 AND 60
    AND substr(NEW.event_id, 12, 32) NOT GLOB '*[^0-9a-f]*'
    AND CAST(substr(NEW.event_id, 45) AS INTEGER) BETWEEN 1 AND 9007199254740991
    AND NEW.event_id = printf('offline_v2_%s_%d', substr(NEW.event_id, 12, 32), CAST(substr(NEW.event_id, 45) AS INTEGER))
) BEGIN
    INSERT INTO Member_Offline_Play_Keys(account_id, event_id) VALUES (NEW.account_id, NEW.event_id);
END;
CREATE TRIGGER IF NOT EXISTS ft_music_android_external_dedupe BEFORE INSERT ON Member_External_Play_Events
WHEN substr(NEW.event_id, 1, 11) = 'offline_v2_' AND (
    length(NEW.event_id) BETWEEN 45 AND 60
    AND substr(NEW.event_id, 12, 32) NOT GLOB '*[^0-9a-f]*'
    AND CAST(substr(NEW.event_id, 45) AS INTEGER) BETWEEN 1 AND 9007199254740991
    AND NEW.event_id = printf('offline_v2_%s_%d', substr(NEW.event_id, 12, 32), CAST(substr(NEW.event_id, 45) AS INTEGER))
) AND CAST(substr(NEW.event_id, 45) AS INTEGER) <= (
    SELECT last_sequence FROM Member_Android_Play_Ranges
    WHERE account_id = NEW.account_id AND stream_id = substr(NEW.event_id, 12, 32) AND first_sequence <= CAST(substr(NEW.event_id, 45) AS INTEGER)
    ORDER BY first_sequence DESC LIMIT 1
) BEGIN
    SELECT RAISE(IGNORE);
END;
CREATE TRIGGER IF NOT EXISTS ft_music_android_external_range AFTER INSERT ON Member_External_Play_Events
WHEN substr(NEW.event_id, 1, 11) = 'offline_v2_' AND (
    length(NEW.event_id) BETWEEN 45 AND 60
    AND substr(NEW.event_id, 12, 32) NOT GLOB '*[^0-9a-f]*'
    AND CAST(substr(NEW.event_id, 45) AS INTEGER) BETWEEN 1 AND 9007199254740991
    AND NEW.event_id = printf('offline_v2_%s_%d', substr(NEW.event_id, 12, 32), CAST(substr(NEW.event_id, 45) AS INTEGER))
) BEGIN
    INSERT INTO Member_Android_Play_Ranges(account_id, stream_id, first_sequence, last_sequence)
    VALUES (NEW.account_id, substr(NEW.event_id, 12, 32), CAST(substr(NEW.event_id, 45) AS INTEGER), CAST(substr(NEW.event_id, 45) AS INTEGER));
END;

-- A missing-object marker retains the generation barrier across deletion.
ALTER TABLE Song_Audio_Properties ADD COLUMN object_generation TEXT NOT NULL DEFAULT '';
ALTER TABLE Song_Audio_Properties ADD COLUMN storage_version TEXT NOT NULL DEFAULT '';
ALTER TABLE Song_Audio_Properties ADD COLUMN object_missing INTEGER NOT NULL DEFAULT 0 CHECK (object_missing IN (0, 1));
ALTER TABLE Song_Audio_Properties ADD COLUMN lease_token TEXT;
ALTER TABLE Song_Audio_Properties ADD COLUMN lease_until INTEGER NOT NULL DEFAULT 0;
UPDATE Song_Audio_Properties SET analysis_state = 'failed', failure_reason = 'unsupported_format'
    WHERE analysis_state = 'pending'
      AND lower(substr(object_key, -4)) NOT IN ('.mp3', '.wav', '.ogg', '.m4a', '.aac', '.wma')
      AND lower(substr(object_key, -5)) <> '.flac';
CREATE INDEX IF NOT EXISTS idx_songs_audio_claim ON Song_Audio_Properties(updated_at, object_key, lease_until)
    WHERE analysis_state = 'pending' AND object_missing = 0;
