import {surveyGeometry} from './campus-geometry';

export type MatchStatus = 'guide-matched' | 'needs-review';
export type BuildingAssignment = {
  handles: readonly string[];
  status: MatchStatus;
  note: string;
  sources: readonly ('guide2027' | 'guide2026' | 'guide2021' | 'education')[];
};

export const matchingSources = {
  guide2027: {title:'2027학년도 수시모집요강 · 도림캠퍼스 안내',page:85,url:'https://file.megastudy.net/FileServer/UNI_HWP/non_file/27susi/X27C07011.pdf#page=85'},
  guide2026: {title:'2026학년도 수시모집요강 · 도림캠퍼스 안내',page:81,url:'https://file.megastudy.net/FileServer/UNI_HWP/non_file/26susi/X26C07011.pdf#page=81'},
  guide2021: {title:'2021학년도 정시모집요강 · 사범관 표시 배치도',page:49,url:'https://file.megastudy.net/FileServer/UNI_HWP/non_file/21jungsi/X21E07011.pdf#page=49'},
  education: {title:'국립목포대학교 사범대학 위치 안내',url:'https://education.mokpo.ac.kr/education/2292/subview.do'},
} as const;

const matched=(handles:readonly string[],note:string):BuildingAssignment=>({handles,status:'guide-matched',note,sources:['guide2027','guide2026']});

// These are visual correspondences between the university's illustrated guides and
// the supplied DXF. They are not surveyed building IDs or a live occupancy record.
// DXF handles remain distinct from university building codes (e.g. A38 != handle A38).
export const buildingAssignments:Record<string,BuildingAssignment>={
  A1:matched(['9EE'],'대학본부: 70주년기념관과 정보종합센터 사이의 윤곽.'),
  A2:matched([],'운동장 위치는 캠퍼스 안내도와 대조했습니다. 트랙 형상은 단순화한 모형입니다.'),
  A3:matched(['9EA'],'학군단: 창조관 동쪽의 별도 막대형 건물. 이전 9E6 연결을 해제했습니다.'),
  A4:matched(['9ED'],'체육관: 종합운동장 동쪽, 박물관 서쪽.'),
  A5:matched(['9EF'],'박물관: 체육관과 사회과학대학 사이.'),
  A6:matched(['9F0'],'고시생활관: 사회과학대학 남쪽의 독립 건물.'),
  A8:matched(['A19'],'사회과학대학·경영대학의 연결된 윤곽.'),
  A9:matched(['A32','A33'],'도서관 본관·연결 동을 묶고, 정보종합센터에 해당하는 A2E를 분리했습니다.'),
  A10:matched(['A2E'],'정보종합센터: 대학본부 동쪽, 도서관 북쪽. 플라자60 윤곽과 구분했습니다.'),
  A12:matched(['A1A'],'중앙공급실: 플라자60 뒤쪽의 가로로 긴 별도 건물.'),
  A13:matched(['9EB'],'학생편의관: 중앙공급실 동쪽의 작은 독립 건물.'),
  A14:matched(['9DE'],'학생회관: 인문대학 남쪽, 정보종합센터 북동쪽.'),
  A38:matched(['A18'],'창조관: 운동장 남쪽의 큰 복합 윤곽. 학군단과 분리했습니다.'),
  A60:matched(['9E4'],'플라자60: 대학본부 북쪽, 중앙공급실 앞의 긴 건물.'),
  A70:matched(['A0F'],'70주년기념관: 운동장과 대학본부 사이의 곡선형 건물.'),
  B15:matched(['A36'],'인문대학: 사범관에 연결했던 A28 윤곽을 별도로 분리했습니다.'),
  B16:matched(['9F1'],'공동실험실습관: 교수회관 서쪽의 긴 건물.'),
  B17:matched(['9E9'],'교수회관: 공동실험실습관 동쪽, 인문대학 북쪽.'),
  B18:matched(['A38'],'공과대학1호관: 공과대학2호관 남쪽에 이어지는 별도 동.'),
  B19:matched(['A37'],'공과대학2호관: 공과대학1호관에 연결했던 A38을 분리했습니다.'),
  B20:matched(['D08'],'공과대학3호관: 공과대학2호관 동쪽의 긴 독립 동.'),
  B21:matched(['9EC'],'공과대학4호관: 공과대학1호관 동쪽, 생활과학관 서쪽의 U자 윤곽.'),
  B22:matched(['BEE'],'교수아파트: 공과대학2호관 북쪽의 독립 주거 건물.'),
  B23:matched(['D0C'],'생활과학관: 공과대학4호관 동쪽의 꺾인 건물.'),
  B24:matched(['D15','D16'],'대외협력관의 연결 동 두 개를 묶고 공과대학5호관과 구분했습니다.'),
  B25:matched(['D0D'],'스포츠센터: 공과대학5호관 북쪽.'),
  B26:matched(['663','660'],'공과대학5호관: 대외협력관 동쪽의 독립 건물. 같은 건물의 중첩 윤곽을 한 코드로 연결했습니다.'),
  B27:matched(['D0F'],'부속공장: 생활과학관 동쪽, 창업보육센터 서쪽의 별도 건물.'),
  B28:matched(['D0E'],'창업보육센터: 동쪽 진입 도로의 큰 꺾인 건물. 농장 구역의 E25 연결을 해제했습니다.'),
  B29:{handles:['D12','E25'],status:'needs-review',note:'안내도의 부속농장 구역에 있는 두 윤곽을 임시로 묶었습니다. 어느 동까지 B29에 속하는지는 추가 확인이 필요합니다.',sources:['guide2027','guide2026']},
  B40:{handles:['A28'],status:'needs-review',note:'2021 안내도의 사범관 표시와 현재 사범대학 위치 안내를 참고해 인문대학 동쪽 연결 동에 대응했습니다. 최신 배치도는 B40를 따로 표시하지 않아 동 경계는 추가 확인이 필요합니다.',sources:['guide2021','education']},
  C30:matched(['9E8'],'자연과학대학1호관: 인문대학 남동쪽의 큰 복합 동. 사범관 연결을 해제했습니다.'),
  C31:matched(['9E7'],'자연과학대학2호관: 자연과학대학1호관 남동쪽의 긴 건물.'),
  C32:matched(['9E1'],'학생생활관 관리동: 가람관 북쪽의 별도 동.'),
  C33:matched(['9E0'],'가람관: 기숙사 구역 서쪽, 관리동 남쪽의 동.'),
  C34:matched(['9F2'],'다래관: 가람관 동쪽에 연결되는 동.'),
  C35:matched(['9DF'],'햇귀관: 가람관·다래관 북쪽의 동.'),
  C36:matched(['A02'],'한울관: 기숙사 구역 동쪽의 곡선형 동. 마루·다솜관과 바뀐 연결을 수정했습니다.'),
  C37:matched(['A34','A35'],'마루·다솜관: 기숙사 구역 남쪽의 연결 동 두 개. 한울관과 분리했습니다.'),
  C39:matched(['9F6','A46'],'약학관: 자연과학대학2호관 서쪽의 연결 동을 묶었습니다.'),
};

export const matchStatusLabel:Record<MatchStatus,string>={
  'guide-matched':'안내도 대조',
  'needs-review':'추가 확인 필요',
};

export type SurveyFootprint={handle:string;layer:string;campus:boolean;points:readonly (readonly number[])[];x:number;z:number;w:number;d:number;area:number};
export type CampusFootprint=SurveyFootprint&{buildingId:string|null};
const ownerByHandle=new Map<string,string>();
for(const [id,assignment] of Object.entries(buildingAssignments)){
  for(const handle of assignment.handles){
    if(ownerByHandle.has(handle))throw new Error(`DXF handle assigned to multiple buildings: ${handle}`);
    ownerByHandle.set(handle,id);
  }
}
const allHandles=new Set(surveyGeometry.footprints.map(f=>f.handle as string));
for(const handle of ownerByHandle.keys())if(!allHandles.has(handle))throw new Error(`Assigned DXF outline is missing: ${handle}`);
export const campusFootprints:CampusFootprint[]=surveyGeometry.footprints.map(foot=>({...foot,buildingId:ownerByHandle.get(foot.handle)??null}));

function pointInside(x:number,z:number,points:SurveyFootprint['points']){
  let inside=false;
  for(let i=0,j=points.length-1;i<points.length;j=i++){
    const a=points[i],b=points[j];
    if((a[1]>z)!==(b[1]>z)&&x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0])inside=!inside;
  }
  return inside;
}
function pointOnBuilding(foot:SurveyFootprint){
  // Prefer the bounding-box center; U/L shaped buildings need an interior point
  // so the label refers to a roof rather than an empty courtyard.
  if(pointInside(foot.x,foot.z,foot.points))return {x:foot.x,z:foot.z};
  const minX=Math.min(...foot.points.map(p=>p[0])),minZ=Math.min(...foot.points.map(p=>p[1]));
  let best:{x:number;z:number;distance:number}|null=null;
  for(let i=1;i<12;i++)for(let j=1;j<12;j++){
    const x=minX+foot.w*i/12,z=minZ+foot.d*j/12;
    if(!pointInside(x,z,foot.points))continue;
    const distance=(x-foot.x)**2+(z-foot.z)**2;
    if(!best||distance<best.distance)best={x,z,distance};
  }
  return best??{x:foot.points[0][0],z:foot.points[0][1]};
}

export function getBuildingPlacement(id:string){
  const footprints=campusFootprints.filter(f=>f.buildingId===id);
  if(id==='A2')return {x:-500.5,z:354.3,w:124,d:152.6,labelX:-500.5,labelZ:354.3,footprintCount:0};
  if(!footprints.length)throw new Error(`Building has no mapped geometry: ${id}`);
  const points=footprints.flatMap(f=>f.points);
  const xs=points.map(p=>p[0]),zs=points.map(p=>p[1]);
  const left=Math.min(...xs),right=Math.max(...xs),back=Math.min(...zs),front=Math.max(...zs);
  const main=footprints.reduce((a,b)=>a.area>=b.area?a:b);
  const label=pointOnBuilding(main);
  return {x:(left+right)/2,z:(back+front)/2,w:right-left,d:front-back,labelX:label.x,labelZ:label.z,footprintCount:footprints.length};
}
export const matchingSummary={
  matched:Object.values(buildingAssignments).filter(a=>a.status==='guide-matched').length,
  needsReview:Object.values(buildingAssignments).filter(a=>a.status==='needs-review').length,
  outlines:campusFootprints.length,
};
