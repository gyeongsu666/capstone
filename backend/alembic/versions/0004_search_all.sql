-- 0004: 후보 검색 방향에 all(모든 시간대, 첫 검색) 추가.
ALTER TABLE search_runs DROP CONSTRAINT search_runs_direction_check;
ALTER TABLE search_runs ADD CONSTRAINT search_runs_direction_check CHECK (direction IN ('forward','backward','all'));
