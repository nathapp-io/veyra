ALTER TABLE "narration_takes"
    DROP CONSTRAINT "narration_takes_voice_check",
    ADD CONSTRAINT "narration_takes_voice_check"
        CHECK ("voice" IN ('River', 'Cedar', 'A3'));
