-- 0009: 작업 종류에 case_export(확정 동선 내려받기 ZIP) 추가.
ALTER TABLE tasks DROP CONSTRAINT tasks_kind_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_kind_check
  CHECK (kind IN ('video_analysis','query_embedding','candidate_search','walk_graph_recalculation','case_export'));
