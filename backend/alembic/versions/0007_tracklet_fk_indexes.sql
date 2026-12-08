-- tracklets 삭제 시 decisions / search_candidates 외래 키 참조 검사 및 CASCADE 속도 개선용 인덱스
CREATE INDEX IF NOT EXISTS ix_decisions_tracklet_id
    ON decisions (tracklet_id)
    WHERE tracklet_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_search_candidates_tracklet_id
    ON search_candidates (tracklet_id);
