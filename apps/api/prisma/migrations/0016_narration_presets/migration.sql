ALTER TABLE "narration_takes"
    DROP CONSTRAINT "narration_takes_voice_check",
    ADD CONSTRAINT "narration_takes_voice_check"
        CHECK ("voice" IN ('River', 'Cedar', 'A3', 'C3', 'D', 'Puck', 'Heart')),
    DROP CONSTRAINT "narration_takes_beat_check",
    ADD CONSTRAINT "narration_takes_beat_check"
        CHECK ("beat" IN ('Hook', 'Setup', 'Change', 'Result', 'Takeaway', 'Continuous')),
    ADD COLUMN "speed" INTEGER NOT NULL DEFAULT 100
        CONSTRAINT "narration_takes_speed_check" CHECK ("speed" BETWEEN 75 AND 125);
