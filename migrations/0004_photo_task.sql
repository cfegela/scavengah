-- Which task (challenge or bonus) a photo was taken for, so photos and judge notes show under that task
-- and the judge's verdict can gate that task's points. NULL on photos uploaded before this migration.
ALTER TABLE stop_photos ADD COLUMN task TEXT;
