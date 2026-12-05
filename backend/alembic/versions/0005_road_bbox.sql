-- 0005: OSM 길 지도를 가져온 범위(남,서,북,동). 범위 계산에서 '이 너머 길 정보 없음' 길 끝을 찾을 때 쓴다.
ALTER TABLE system_settings ADD COLUMN road_map_bbox jsonb;
