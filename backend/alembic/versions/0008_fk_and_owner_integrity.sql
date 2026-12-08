-- 0008: 외래키 삭제 정책 정합화 및 주 담당자(cases.owner_id ↔ case_assignees.is_owner) 일치 보장

-- 1) 감시 이력 무음 소실 방지: 카메라 삭제 시 watch_coverage가 CASCADE로 지워지지 않게 차단
ALTER TABLE watch_coverage DROP CONSTRAINT IF EXISTS watch_coverage_camera_id_fkey;
ALTER TABLE watch_coverage
  ADD CONSTRAINT watch_coverage_camera_id_fkey
  FOREIGN KEY (camera_id) REFERENCES cameras (node_id) ON DELETE RESTRICT;

-- 2) "판단 기록은 지우지 않는다" 원칙 강제: 사건 삭제 시 decisions CASCADE 차단
ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_case_id_fkey;
ALTER TABLE decisions
  ADD CONSTRAINT decisions_case_id_fkey
  FOREIGN KEY (case_id) REFERENCES cases (id) ON DELETE RESTRICT;

-- 3) 알림 보관 기간 정리 허용: watch_alerts 삭제 시 decisions.alert_id만 NULL로 두고 판단 기록 보존
ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_alert_fkey;
ALTER TABLE decisions
  ADD CONSTRAINT decisions_alert_fkey
  FOREIGN KEY (alert_id, case_id) REFERENCES watch_alerts (id, case_id) ON DELETE SET NULL (alert_id);

ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_source_ref_check;
ALTER TABLE decisions
  ADD CONSTRAINT decisions_source_ref_check CHECK (
    (source_type = 'tracklet' AND tracklet_id IS NOT NULL AND alert_id IS NULL)
    OR (source_type = 'alert' AND tracklet_id IS NULL AND search_id IS NULL)
  );

-- 4) cases.owner_id와 case_assignees(is_owner=true)가 트랜잭션 커밋 시 항상 일치하도록 강제
CREATE OR REPLACE FUNCTION check_case_owner_assignee_sync() RETURNS trigger AS $$
DECLARE
  v_case_id INTEGER;
  v_owner_id INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'cases' THEN
    v_case_id := NEW.id;
  ELSE
    v_case_id := COALESCE(NEW.case_id, OLD.case_id);
  END IF;

  SELECT owner_id INTO v_owner_id FROM cases WHERE id = v_case_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM case_assignees
    WHERE case_id = v_case_id AND user_id = v_owner_id AND is_owner
  ) THEN
    RAISE EXCEPTION
      'cases.owner_id (%) must match the unique is_owner=true row in case_assignees for case %',
      v_owner_id, v_case_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cases_owner_assignee_sync_trg ON cases;
CREATE CONSTRAINT TRIGGER cases_owner_assignee_sync_trg
  AFTER INSERT OR UPDATE OF owner_id ON cases
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION check_case_owner_assignee_sync();

DROP TRIGGER IF EXISTS case_assignees_owner_sync_trg ON case_assignees;
CREATE CONSTRAINT TRIGGER case_assignees_owner_sync_trg
  AFTER INSERT OR UPDATE OF is_owner, user_id OR DELETE ON case_assignees
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION check_case_owner_assignee_sync();
