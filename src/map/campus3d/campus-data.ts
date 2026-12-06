import {buildingAssignments,getBuildingPlacement,type MatchStatus} from './campus-assignments';
export type Category = '학술' | '행정' | '생활' | '문화';
export type Building = { id:string; name:string; category:Category; x:number; z:number; w:number; d:number; h:number; form?:'L'|'U'|'hall'|'tower'|'stadium'; description:string; landmark?:boolean; labelX:number; labelZ:number; matchStatus:MatchStatus; matchNote:string; footprintCount:number };
export const categories:Category[]=['학술','행정','생활','문화'];
export const colors:Record<Category,string>={학술:'#a6c4c7',행정:'#dac6a8',생활:'#c9b9ce',문화:'#d4b6a1'};
type BuildingDefinition=Omit<Building,'x'|'z'|'w'|'d'|'labelX'|'labelZ'|'matchStatus'|'matchNote'|'footprintCount'>;
const baseBuildings:BuildingDefinition[]=[
{id:'A1',name:'대학본부',category:'행정',h:12,form:'U',description:'대학 행정의 중심 공간입니다.',landmark:true},
{id:'A2',name:'종합운동장',category:'문화',h:1,form:'stadium',description:'트랙과 필드가 있는 캠퍼스의 야외 체육 공간입니다.',landmark:true},
{id:'A3',name:'학생군사교육단',category:'행정',h:7,description:'학생군사교육단의 교육 및 운영 공간입니다.'},
{id:'A4',name:'체육관',category:'문화',h:10,form:'hall',description:'실내 체육 활동을 위한 공간입니다.'},
{id:'A5',name:'박물관',category:'문화',h:11,description:'대학의 역사·문화 자료를 만나는 공간입니다.'},
{id:'A6',name:'고시생활관',category:'생활',h:7,description:'학습과 생활을 지원하는 시설입니다.'},
{id:'A8',name:'사회과학대학·경영대학',category:'학술',h:14,form:'L',description:'사회과학과 경영 분야의 교육·연구 공간입니다.'},
{id:'A9',name:'도서관',category:'학술',h:16,form:'L',description:'자료 열람과 개인·그룹 학습을 위한 캠퍼스의 중심 공간입니다.',landmark:true},
{id:'A10',name:'정보종합센터',category:'행정',h:15,description:'교내 정보 서비스를 지원하는 공간입니다.'},
{id:'A12',name:'중앙공급실',category:'행정',h:6,description:'캠퍼스 운영을 지원하는 시설입니다.'},
{id:'A13',name:'학생편의관',category:'생활',h:6,description:'학생들의 캠퍼스 생활을 지원하는 편의 공간입니다.'},
{id:'A14',name:'학생회관',category:'생활',h:10,form:'L',description:'학생 자치와 교류를 위한 공간입니다.',landmark:true},
{id:'A38',name:'창조관',category:'학술',h:10,description:'공식 캠퍼스 안내에 수록된 교육 시설입니다.'},
{id:'A60',name:'플라자60',category:'생활',h:8,description:'캠퍼스 생활과 교류를 위한 시설입니다.'},
{id:'A70',name:'70주년기념관',category:'문화',h:12,form:'hall',description:'대학의 역사를 기념하는 캠퍼스 시설입니다.',landmark:true},
{id:'B15',name:'인문대학',category:'학술',h:13,form:'L',description:'인문 분야의 교육·연구 공간입니다.'},
{id:'B16',name:'공동실험실습관',category:'학술',h:10,description:'실험·실습과 공동 연구를 지원하는 시설입니다.'},
{id:'B17',name:'교수회관',category:'행정',h:12,description:'공식 캠퍼스 안내에 수록된 교수 지원 시설입니다.'},
{id:'B18',name:'공과대학1호관',category:'학술',h:16,form:'L',description:'공학 분야의 교육과 연구를 위한 공간입니다.',landmark:true},
{id:'B19',name:'공과대학2호관',category:'학술',h:13,description:'공과대학의 강의·실험·연구 공간입니다.'},
{id:'B20',name:'공과대학3호관',category:'학술',h:15,description:'공과대학의 강의·실험·연구 공간입니다.'},
{id:'B21',name:'공과대학4호관',category:'학술',h:14,description:'공과대학의 강의·실험·연구 공간입니다.'},
{id:'B22',name:'교수아파트',category:'생활',h:17,description:'공식 캠퍼스 안내에 수록된 주거 시설입니다.'},
{id:'B23',name:'생활과학관',category:'학술',h:14,description:'생활과학 분야의 교육·연구 공간입니다.'},
{id:'B24',name:'대외협력관',category:'행정',h:16,form:'U',description:'대외 교류와 협력을 위한 시설입니다.'},
{id:'B25',name:'스포츠센터',category:'문화',h:9,form:'hall',description:'스포츠와 신체 활동을 위한 시설입니다.'},
{id:'B26',name:'공과대학5호관',category:'학술',h:13,description:'공과대학의 강의·실험·연구 공간입니다.'},
{id:'B27',name:'부속공장',category:'학술',h:7,form:'hall',description:'실습과 연구 활동을 지원하는 시설입니다.'},
{id:'B28',name:'창업보육센터',category:'행정',h:8,description:'창업과 기업 성장을 지원하는 공간입니다.'},
{id:'B29',name:'부속농장',category:'학술',h:5,description:'교육·연구를 위한 부속 농장 시설입니다.'},
{id:'B40',name:'사범관',category:'학술',h:13,description:'사범대학의 교육 공간입니다.'},
{id:'C30',name:'자연과학대학1호관',category:'학술',h:15,description:'자연과학 분야의 교육·실험·연구 공간입니다.'},
{id:'C31',name:'자연과학대학2호관',category:'학술',h:14,description:'자연과학 분야의 교육·실험·연구 공간입니다.'},
{id:'C32',name:'학생생활관 관리동',category:'생활',h:9,description:'학생생활관 운영을 지원하는 시설입니다.'},
{id:'C33',name:'가람관',category:'생활',h:18,description:'학생생활관의 주거 공간입니다.'},
{id:'C34',name:'다래관',category:'생활',h:20,description:'학생생활관의 주거 공간입니다.'},
{id:'C35',name:'햇귀관',category:'생활',h:18,form:'L',description:'학생생활관의 주거 공간입니다.'},
{id:'C36',name:'한울관',category:'생활',h:18,form:'U',description:'학생생활관의 주거 공간입니다.'},
{id:'C37',name:'마루·다솜관',category:'생활',h:24,form:'tower',description:'공식 캠퍼스 안내의 BTL 학생생활관입니다.',landmark:true},
{id:'C39',name:'약학관',category:'학술',h:14,description:'약학 분야의 교육·연구 공간입니다.'}
];

export const buildings:Building[]=baseBuildings.map(b=>({...b,h:b.h,...getBuildingPlacement(b.id),matchStatus:buildingAssignments[b.id].status,matchNote:buildingAssignments[b.id].note}));
