-- 0002: OpenStreetMap 길 지도(도보 그래프의 길). 좌표는 PostGIS 없이 숫자·JSON으로 둔다(계산은 앱 메모리에서).
CREATE TABLE road_nodes (
  id SERIAL NOT NULL,
  osm_node_id BIGINT,
  lon DOUBLE PRECISION NOT NULL,
  lat DOUBLE PRECISION NOT NULL,
  source VARCHAR(10) DEFAULT 'osm' NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT road_nodes_source_check CHECK (source IN ('osm','manual')),
  CONSTRAINT road_nodes_lon_check CHECK (lon >= -180 AND lon <= 180),
  CONSTRAINT road_nodes_lat_check CHECK (lat >= -90 AND lat <= 90)
);

CREATE TABLE road_edges (
  id SERIAL NOT NULL,
  from_road_node_id INTEGER NOT NULL,
  to_road_node_id INTEGER NOT NULL,
  osm_way_id BIGINT,
  highway VARCHAR(30),
  name VARCHAR(200),
  distance_m REAL NOT NULL,
  coords JSONB NOT NULL,
  source VARCHAR(10) DEFAULT 'osm' NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT road_edges_source_check CHECK (source IN ('osm','manual')),
  CONSTRAINT road_edges_distance_check CHECK (distance_m >= 0),
  CONSTRAINT road_edges_coords_check CHECK (jsonb_typeof(coords) = 'array' AND jsonb_array_length(coords) >= 2),
  FOREIGN KEY(from_road_node_id) REFERENCES road_nodes (id) ON DELETE CASCADE,
  FOREIGN KEY(to_road_node_id) REFERENCES road_nodes (id) ON DELETE CASCADE
);
CREATE INDEX road_edges_from_idx ON road_edges (from_road_node_id);
CREATE INDEX road_edges_to_idx ON road_edges (to_road_node_id);
