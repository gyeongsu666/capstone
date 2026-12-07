import { useState } from 'react';
import {
  App,
  Button,
  Card,
  InputNumber,
  Popover,
  Space,
  Table,
  Tag,
  Typography,
  type TableProps,
} from 'antd';
import { AimOutlined, CloseOutlined, UndoOutlined, WarningOutlined } from '@ant-design/icons';
import { useCorrectWalkEdge, useSettingsForm } from '@/api/admin';
import { isApiError } from '@/api/client';
import type { LatLngView, WalkEdgeView } from '@/api/view';
import { pathLengthM } from '@/map/geo';
import { edgeDraftFullPath, type EdgePathDraft } from '@/pages/admin/camera-map/edgeDraft';
import { statusColor } from '@/theme';

const fmtDist = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)}km` : `${Math.round(m)}m`);

const fmtDuration = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}초`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r === 0 ? `${m}분` : `${m}분 ${r}초`;
};

function CorrectionEditor({
  edge,
  walkSpeedMps,
  onStartDraw,
  onClose,
}: {
  edge: WalkEdgeView;
  walkSpeedMps: number;
  onStartDraw?: () => void;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const correct = useCorrectWalkEdge();
  const [dist, setDist] = useState<number | null>(edge.distanceM);
  const [sec, setSec] = useState<number | null>(edge.durationSec ?? edge.minutes * 60);

  const onDistChange = (val: number | null) => {
    setDist(val);
    if (val && walkSpeedMps > 0) {
      setSec(Math.max(1, Math.round(val / walkSpeedMps)));
    }
  };

  const save = () =>
    dist &&
    sec !== null &&
    correct.mutate(
      { id: edge.id, version: edge.version, distanceM: dist, durationSec: sec },
      {
        onSuccess: () => {
          message.success('보정값을 저장했어요.');
          onClose();
        },
        onError: (e) => message.error(isApiError(e) ? e.detail : '저장하지 못했어요.'),
      },
    );

  return (
    <Space direction="vertical" size={8} style={{ width: 250 }}>
      <Space>
        <InputNumber
          min={1}
          value={dist}
          onChange={onDistChange}
          suffix="m"
          style={{ width: 115 }}
        />
        <InputNumber
          min={1}
          value={sec}
          onChange={setSec}
          suffix="초"
          style={{ width: 115 }}
        />
      </Space>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        설정 보행 속도({walkSpeedMps.toFixed(1)} m/s) 기준으로 거리를 바꾸면 시간이 자동 계산돼요.
        {sec ? ` (약 ${fmtDuration(sec)})` : ''}
      </Typography.Text>
      {onStartDraw && (
        <Button
          size="small"
          icon={<AimOutlined />}
          block
          onClick={() => {
            onClose();
            onStartDraw();
          }}
        >
          지도에서 경로 직접 그리기
        </Button>
      )}
      <Button
        size="small"
        type="primary"
        block
        loading={correct.isPending}
        disabled={!dist || sec === null}
        onClick={save}
      >
        저장
      </Button>
    </Space>
  );
}

interface WalkEdgePanelProps {
  edges: WalkEdgeView[];
  codeById: Record<string, string>;
  locationById?: Record<string, LatLngView>;
  selectedId: string | null;
  onSelect: (edge: WalkEdgeView) => void;
  onClearSelection?: () => void;
  edgeDraft?: EdgePathDraft | null;
  onEdgeDraftChange?: (draft: EdgePathDraft | null) => void;
}

/** 도보 경로 보정: 수치지도 기반 자동 계산 + 지도 경로 직접 그리기 + 보행 속도 연동 */
export function WalkEdgePanel({
  edges,
  codeById,
  locationById,
  selectedId,
  onSelect,
  onClearSelection,
  edgeDraft,
  onEdgeDraftChange,
}: WalkEdgePanelProps) {
  const { message } = App.useApp();
  const { data: settings } = useSettingsForm();
  const walkSpeedMps = settings?.walkSpeeds.adult.speedMps ?? 1.2;
  const correct = useCorrectWalkEdge();
  const [editing, setEditing] = useState<string | null>(null);

  const sorted = [...edges].sort(
    (a, b) => Number(b.detourSuspected) - Number(a.detourSuspected) || Number(a.id) - Number(b.id),
  );
  const detourCount = edges.filter((e) => e.detourSuspected).length;

  const draftPath = edgeDraftFullPath(edgeDraft ?? null);
  const draftDist = draftPath.length >= 2 ? pathLengthM(draftPath) : 0;
  const draftSec = walkSpeedMps > 0 ? Math.max(1, Math.round(draftDist / walkSpeedMps)) : 0;

  const saveDraftPath = () => {
    if (!edgeDraft || draftPath.length < 2) return;
    correct.mutate(
      {
        id: edgeDraft.edge.id,
        version: edgeDraft.edge.version,
        distanceM: Math.max(1, Math.round(draftDist)),
        durationSec: draftSec,
        path: draftPath,
      },
      {
        onSuccess: () => {
          message.success(
            `경로를 저장했어요 (${fmtDist(draftDist)} · ${fmtDuration(draftSec)}).`,
          );
          onEdgeDraftChange?.(null);
        },
        onError: (e) => message.error(isApiError(e) ? e.detail : '경로를 저장하지 못했어요.'),
      },
    );
  };

  const startDraw = (edge: WalkEdgeView) => {
    const from = locationById?.[edge.fromCameraId] ?? edge.path[0];
    const to = locationById?.[edge.toCameraId] ?? edge.path[edge.path.length - 1];
    if (!from || !to) {
      message.warning('양끝 카메라 좌표를 찾을 수 없어요.');
      return;
    }
    onSelect(edge);
    onEdgeDraftChange?.({
      edge,
      from,
      to,
      waypoints: [],
    });
  };

  const columns: TableProps<WalkEdgeView>['columns'] = [
    {
      title: '구간',
      key: 'edge',
      render: (_, e) => (
        <span className="num" style={{ whiteSpace: 'nowrap' }}>
          {e.detourSuspected && (
            <WarningOutlined style={{ color: statusColor.pending, marginRight: 4 }} />
          )}
          {codeById[e.fromCameraId] ?? '?'} → {codeById[e.toCameraId] ?? '?'}
        </span>
      ),
    },
    {
      title: '거리 · 시간',
      key: 'value',
      render: (_, e) => {
        const sec = e.durationSec ?? e.minutes * 60;
        return (
          <Popover
            trigger="click"
            open={editing === e.id}
            onOpenChange={(o) => setEditing(o ? e.id : null)}
            title={`${codeById[e.fromCameraId]} → ${codeById[e.toCameraId]} 보정`}
            content={
              <CorrectionEditor
                edge={e}
                walkSpeedMps={walkSpeedMps}
                onStartDraw={onEdgeDraftChange ? () => startDraw(e) : undefined}
                onClose={() => setEditing(null)}
              />
            }
          >
            <Button size="small" onClick={(ev) => ev.stopPropagation()}>
              <span className="num">
                {fmtDist(e.distanceM)} · {fmtDuration(sec)}
              </span>
            </Button>
          </Popover>
        );
      },
    },
    {
      title: '값',
      key: 'source',
      render: (_, e) =>
        e.source === 'manual' ? (
          <Tag color="blue">직접 수정</Tag>
        ) : e.detourSuspected || e.needsManual ? (
          <Tag color="orange">보정 필요</Tag>
        ) : (
          <Tag color="green">캠퍼스 길</Tag>
        ),
    },
  ];

  return (
    <Card
      size="small"
      title={
        <Space size={6} wrap>
          <span>도보 경로 보정</span>
          <Tag style={{ marginInlineEnd: 0 }}>{walkSpeedMps.toFixed(1)} m/s</Tag>
          {detourCount > 0 && <Tag color="orange">우회 의심 {detourCount}건</Tag>}
        </Space>
      }
      extra={
        selectedId && !edgeDraft && onClearSelection ? (
          <Button size="small" icon={<CloseOutlined />} onClick={onClearSelection}>
            선택 해제
          </Button>
        ) : null
      }
      styles={{ body: { padding: 0 } }}
    >
      {edgeDraft && (
        <div
          style={{
            padding: '10px 12px',
            background: '#eff6ff',
            borderBottom: '1px solid #bfdbfe',
          }}
        >
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>
            경로 편집: {codeById[edgeDraft.edge.fromCameraId]} → {codeById[edgeDraft.edge.toCameraId]}
          </div>
          <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.65)', marginBottom: 8 }}>
            지도를 클릭해 경유점을 찍으세요. 경유점 {edgeDraft.waypoints.length}개 ·{' '}
            <strong className="num">
              {fmtDist(draftDist)} · {fmtDuration(draftSec)}
            </strong>
          </div>
          <Space size={6} wrap>
            <Button
              size="small"
              icon={<UndoOutlined />}
              disabled={edgeDraft.waypoints.length === 0}
              onClick={() =>
                onEdgeDraftChange?.({
                  ...edgeDraft,
                  waypoints: edgeDraft.waypoints.slice(0, -1),
                })
              }
            >
              되돌리기
            </Button>
            <Button
              size="small"
              disabled={edgeDraft.waypoints.length === 0}
              onClick={() => onEdgeDraftChange?.({ ...edgeDraft, waypoints: [] })}
            >
              초기화
            </Button>
            <Button size="small" type="primary" loading={correct.isPending} onClick={saveDraftPath}>
              이 경로로 저장
            </Button>
            <Button size="small" onClick={() => onEdgeDraftChange?.(null)}>
              취소
            </Button>
          </Space>
        </div>
      )}
      <Table<WalkEdgeView>
        size="small"
        rowKey="id"
        columns={columns}
        dataSource={sorted}
        pagination={{ pageSize: 8, size: 'small', hideOnSinglePage: true }}
        onRow={(e) => ({
          onClick: () => (e.id === selectedId && onClearSelection ? onClearSelection() : onSelect(e)),
          style: { cursor: 'pointer', background: e.id === selectedId ? '#e6f0ff' : undefined },
        })}
      />
    </Card>
  );
}
