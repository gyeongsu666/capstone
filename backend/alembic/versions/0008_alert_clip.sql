-- 0008: 출현 알림 앞뒤 영상(짧은 MP4)과 인물 박스. 감시 워커가 알림 몇 초 뒤에 채운다.
-- clip_started_at은 알림과 함께 정해지고(영상을 만들 예정), 파일이 준비되면 나머지 열이 찬다. 라이브 스트림은 모두 NULL.
ALTER TABLE watch_alerts ADD COLUMN clip_started_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE watch_alerts ADD COLUMN clip_path TEXT;
ALTER TABLE watch_alerts ADD COLUMN clip_duration_s REAL;
ALTER TABLE watch_alerts ADD COLUMN clip_width INTEGER;
ALTER TABLE watch_alerts ADD COLUMN clip_height INTEGER;
ALTER TABLE watch_alerts ADD COLUMN clip_trajectory JSONB DEFAULT '[]'::jsonb NOT NULL;
