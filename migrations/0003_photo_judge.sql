-- Who (if anyone) overruled the AI judge's "not convinced" verdict on a photo.
ALTER TABLE stop_photos ADD COLUMN ai_overruled_by TEXT;
