import { useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import { Button, Select } from 'antd';
import * as THREE from 'three';
import type { CameraView, LatLngView } from '@/api/view';
import { haversineM } from '@/map/geo';
import { MapOverlay } from '@/map/primitives';
import { buildings } from './campus-data';
import { latLngToScene, sceneToLatLng } from './campusGeo';

const buildingOptions = buildings.map((b) => ({
  value: `building-${b.id}`,
  code: b.id,
  label: `${b.id} · ${b.name}`,
  location: sceneToLatLng(b.labelX, b.labelZ),
}));

export function CampusPlaceSearch({
  cameras,
  onFocus,
}: {
  cameras: CameraView[];
  onFocus: (position: LatLngView) => void;
}) {
  const [selected, setSelected] = useState<string>();
  const options = useMemo(
    () => [
      ...buildingOptions,
      ...cameras.map((c) => ({
        value: `camera-${c.id}`,
        code: c.code,
        label: `카메라 · ${c.code === c.name ? c.name : c.code + ' ' + c.name}`,
        location: c.location,
      })),
    ],
    [cameras],
  );
  const place = options.find((option) => option.value === selected);
  return (
    <>
      <Select
        aria-label="건물명·카메라 코드 검색"
        placeholder="건물명·카메라 코드 검색"
        size="small"
        allowClear
        showSearch
        optionFilterProp="label"
        filterSort={(a, b, { searchValue }) => {
          const code = searchValue.trim().toLowerCase();
          return Number(b.code.toLowerCase() === code) - Number(a.code.toLowerCase() === code);
        }}
        notFoundContent="검색 결과 없음"
        style={{ position: 'absolute', right: 12, top: 48, width: 210, zIndex: 12 }}
        options={options}
        value={place?.value}
        onChange={setSelected}
        onSelect={(_, option) => onFocus(option.location)}
      />
      {place && (
        <MapOverlay position={place.location} yAnchor={1} zIndex={50}>
          <span className="campus-place-label">{place.label}</span>
        </MapOverlay>
      )}
    </>
  );
}

export type MeasureClick = ((position: LatLngView) => void) | null;

export function PlanDistanceTool({
  clickRef,
  groupRef,
  hostRef,
  invalidate,
}: {
  clickRef: React.MutableRefObject<MeasureClick>;
  groupRef: RefObject<THREE.Group>;
  hostRef: RefObject<HTMLDivElement>;
  invalidate: () => void;
}) {
  const [points, setPoints] = useState<LatLngView[] | null>(null);
  const active = points !== null;

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!active || !host) return;
    host.dataset.measuring = 'true';
    clickRef.current = (point) =>
      setPoints((old) => (old?.length === 1 ? [...old, point] : [point]));
    const cancel = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPoints(null);
    };
    window.addEventListener('keydown', cancel);
    return () => {
      delete host.dataset.measuring;
      clickRef.current = null;
      window.removeEventListener('keydown', cancel);
    };
  }, [active, clickRef, hostRef]);

  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group || points?.length !== 2) return;
    const vertices = points.map((point) => {
      const { x, z } = latLngToScene(point);
      return new THREE.Vector3(x, 0.5, z);
    });
    const geometry = new THREE.BufferGeometry().setFromPoints(vertices);
    const material = new THREE.LineBasicMaterial({
      color: '#003a8c',
      depthTest: false,
      depthWrite: false,
    });
    const line = new THREE.Line(geometry, material);
    line.renderOrder = 100;
    group.add(line);
    invalidate();
    return () => {
      group.remove(line);
      geometry.dispose();
      material.dispose();
      invalidate();
    };
  }, [points, groupRef, invalidate]);

  return (
    <>
      <div className="campus-measure">
        {active && (
          <span role="status">
            {points.length === 2
              ? `직선거리 ${haversineM(points[0], points[1]).toFixed(1)} m`
              : points.length === 1
                ? '끝점을 찍으세요'
                : '시작점을 찍으세요'}
          </span>
        )}
        <Button size="small" aria-pressed={active} onClick={() => setPoints(active ? null : [])}>
          {active ? '측정 종료' : '거리 측정'}
        </Button>
      </div>
      {points?.map((point, index) => (
        <MapOverlay key={index} position={point} elevation={0.5} zIndex={60}>
          <span className="campus-distance-point">{index + 1}</span>
        </MapOverlay>
      ))}
    </>
  );
}
