-- 0006: 실시간 감시가 사건별로 카메라를 실제로 본 시간대. 현재 위치 범위의 '안 찍힌 카메라' 근거.
CREATE TABLE watch_coverage (
  id BIGSERIAL NOT NULL, 
  case_id INTEGER NOT NULL, 
  camera_id INTEGER NOT NULL, 
  started_at TIMESTAMP WITH TIME ZONE NOT NULL, 
  ended_at TIMESTAMP WITH TIME ZONE NOT NULL, 
  PRIMARY KEY (id), 
  CONSTRAINT watch_coverage_time_check CHECK (ended_at >= started_at), 
  FOREIGN KEY(case_id) REFERENCES cases (id) ON DELETE CASCADE, 
  FOREIGN KEY(camera_id) REFERENCES cameras (node_id) ON DELETE CASCADE
);
CREATE INDEX watch_coverage_case_camera_idx ON watch_coverage (case_id, camera_id, ended_at);
