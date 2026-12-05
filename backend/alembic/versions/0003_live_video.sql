-- 0003: 시연용 실시간 영상. 카메라에 올린 영상을 live_starts_at부터 실시간처럼 재생해 감시한다.
ALTER TABLE cameras ADD COLUMN live_video_path TEXT;
ALTER TABLE cameras ADD COLUMN live_starts_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE cameras ADD COLUMN live_duration_s DOUBLE PRECISION;
ALTER TABLE cameras ADD CONSTRAINT cameras_live_video_check CHECK (
  (live_video_path IS NULL AND live_starts_at IS NULL AND live_duration_s IS NULL)
  OR (live_video_path IS NOT NULL AND live_starts_at IS NOT NULL AND live_duration_s > 0)
);
