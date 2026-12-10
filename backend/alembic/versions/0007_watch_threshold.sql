-- 0007: 실시간 감시 유사도 기준을 사건 유사도 기준(동선 추적 후보 기준)과 따로 둔다. NULL이면 사건 기준을 따른다.
ALTER TABLE cases ADD COLUMN watch_similarity_threshold REAL;
ALTER TABLE cases ADD CONSTRAINT cases_watch_threshold_check
  CHECK (watch_similarity_threshold IS NULL OR watch_similarity_threshold BETWEEN 0 AND 1);
