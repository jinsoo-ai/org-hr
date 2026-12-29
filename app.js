/* =========================================================
   조직 인사데이터 — app.js
   - 기본 내장 데모 모드(localStorage) + Google Apps Script(Code.gs) 양방향 연동
   - 직책 계층: 부장 → 총무/서무 → 과장 → 주교사 → 교사 → 학생들
   - 권한: 서무(전체 관리·설정) / 과장 이상(전체 열람·관리) / 주교사(자기 학년) / 교사(자기 부서)
   ========================================================= */
(() => {
'use strict';

/* =========================================================
   1. 상수 · 아이콘
   ========================================================= */
/* =
   직책 정의 — config_org의 role_defs로 서무가 이름 변경·추가·삭제할 수 있다.
   한 직책: { id, name, tier, style, is_admin, is_club_teacher }
   tier 1 부장(전체) / 2 총무·서무(전체, is_admin=관리자) / 3 과장(전체) /
        4 주교사(담당 학년 전체) / 5 교사(담당 학년+부서, 동아리 교사는 담당 동아리)
   ========================================================= */
const DEFAULT_ROLE_DEFS = [
  { id: 'head', name: '부장', tier: 1, style: 'head', is_admin: false },
  { id: 'general', name: '총무', tier: 2, style: 'general', is_admin: false },
  { id: 'admin', name: '서무', tier: 2, style: 'admin', is_admin: true },
  { id: 'manager', name: '과장', tier: 3, style: 'manager', is_admin: false },
  { id: 'edu', name: '교육과장', tier: 3, style: 'manager', is_admin: false },
  { id: 'counsel', name: '상담과장', tier: 3, style: 'manager', is_admin: false },
  { id: 'culture', name: '문화과장', tier: 3, style: 'manager', is_admin: false },
  { id: 'lead', name: '주교사', tier: 4, style: 'lead', is_admin: false },
  { id: 'teacher', name: '교사', tier: 5, style: 'teacher', is_admin: false },
  { id: 'club', name: '동아리 교사', tier: 5, style: 'club_teacher', is_admin: false, is_club_teacher: true }
];
const ROLE_TIER_STYLES = { 1: 'head', 2: 'general', 3: 'manager', 4: 'lead', 5: 'teacher' };
/* 역할 구분 라벨 — 등급 표현 없이 직책 이름으로만 표시 */
const ROLE_TIER_LABELS = { 1: '부장', 2: '총무 · 서무', 3: '과장', 4: '주교사', 5: '교사' };
const ROLE_TIER_DESCS = { 1: '조직 총괄', 2: '행정 · 주 관리', 3: '과장 직책' };

const INTERNAL_ITEMS = [
  { key: 'in_teacher',  label: '교사에 대한 마음',              lines: ['교사에 대한', '마음'] },
  { key: 'in_faith',    label: '하나님에 대한 믿음',            lines: ['하나님에 대한', '믿음'] },
  { key: 'in_bible',    label: '성경이 사실 인정',              lines: ['성경이', '사실 인정'] },
  { key: 'in_hope',     label: '천국과 영생에 대한 소망',       lines: ['천국과 영생에', '대한 소망'] },
  { key: 'in_discern',  label: '미혹 승리 믿음(선악분별)',      lines: ['미혹 승리 믿음', '(선악분별)'] },
  { key: 'in_worddate', label: '말씀데이트 하고자 하는 마음',   lines: ['말씀데이트 하고자', '하는 마음'] },
  { key: 'in_shepherd', label: '약속의 목자에 대한 마음',       lines: ['약속의 목자에', '대한 마음'] }
];
const EXTERNAL_ITEMS = [
  { key: 'ex_teacher', label: '교사에 대한 마음',  lines: ['교사에 대한', '마음'] },
  { key: 'ex_worship', label: '주일 대면 출석',    lines: ['주일', '대면 출석'] },
  { key: 'ex_club',    label: '동아리 활동',       lines: ['동아리 활동'] },
  { key: 'ex_event',   label: '행사 참여',         lines: ['행사 참여'] },
  { key: 'ex_friend',  label: '천국친구',          lines: ['천국친구'] },
  { key: 'ex_hobby',   label: '취미공유',          lines: ['취미공유'] },
  { key: 'ex_time',    label: '시간관리',          lines: ['시간관리'] }
];
const ALL_ITEMS = INTERNAL_ITEMS.concat(EXTERNAL_ITEMS);

/* 1~3단계(부장·총무/서무·과장) 상단 티어는 role_defs에서 동적으로 만든다 (roleTiers()).
 * 4·5단계(주교사 → 교사)는 과장 아래에서 학년(주교사)별 산하 교사 브랜치로 좌우 분기하고,
 * 동아리 교사는 문화과장 산하 동아리부 브랜치에 표시한다 */

const STORE_KEYS = {
  sheetUrl: 'org_hr_sheet_url_v1',
  demoData: 'org_hr_demo_data_v1',
  session: 'org_hr_session_v1',
  gateSession: 'org_hr_gate_v1',          /* sessionStorage: 탭이 열려 있는 동안만 입장 통과 유지 */
  demoGatePassword: 'org_hr_gate_password_v1', /* localStorage: 데모 모드 입장 비밀번호 */
  attTargets: 'org_hr_att_targets_v1'     /* localStorage: 주일·수요 출석 목표 (데모 데이터 pack v8d와 분리 저장) */
};
const GATE_DEFAULT_PASSWORD = '1234';     /* 데모 모드 기본 입장 비밀번호 (시트 모드는 Code.gs 스크립트 속성 ORG_GATE_PASSWORD) */
const DEMO_SEED_VERSION = 8;     /* 데모 시드 개편 버전 — localStorage의 시드 버전이 다르면 최신 DEMO_SEED로 자동 재초기화 (v5: 전 부서 10명 = 600명 / v6: 사명자 외적 A 일치 / v7: 6개월·컴팩트 저장 / v8: 2026-01-01~2026-12-27 1년치 12개월·4분기 데이터 · 초경량 저장 pack v8d) */
const GATE_PASSWORD_MIN = 4;
const GATE_PASSWORD_MAX = 20;

/* ---------- v9s1: 주일·수요 출석 목표 (전체 기본 + 학년별 개별) ----------
 * 데모 데이터(org_hr_demo_data_v1 · pack v8d · DEMO_SEED_VERSION 8)를 건드리지 않도록
 * 전용 localStorage 키(org_hr_att_targets_v1)에 따로 저장한다. */
const ATT_TARGET_DEFAULTS = { show: true, sunday: 80, wednesday: 65 };
const ATT_TARGET_MIN = 1;
const ATT_TARGET_MAX = 100;
function attTargetNum(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  const n = Number(s);
  if (!isFinite(n) || n < ATT_TARGET_MIN || n > ATT_TARGET_MAX) return null;
  return Math.round(n);
}
function normalizeAttTargets(raw) {
  const out = { show: true, sunday: ATT_TARGET_DEFAULTS.sunday, wednesday: ATT_TARGET_DEFAULTS.wednesday, byGrade: {} };
  if (!raw || typeof raw !== 'object') return out;
  out.show = raw.show !== false;
  const s = attTargetNum(raw.sunday);
  const w = attTargetNum(raw.wednesday);
  if (s !== null) out.sunday = s;
  if (w !== null) out.wednesday = w;
  const bg = raw.byGrade && typeof raw.byGrade === 'object' && !Array.isArray(raw.byGrade) ? raw.byGrade : {};
  Object.keys(bg).forEach(g => {
    const key = String(g || '').trim();
    const e = bg[g];
    if (!key || !e || typeof e !== 'object') return;
    const gs = attTargetNum(e.sunday);
    const gw = attTargetNum(e.wednesday);
    if (gs === null && gw === null) return;
    out.byGrade[key] = { sunday: gs, wednesday: gw };
  });
  return out;
}
function loadAttTargets() {
  try {
    const raw = localStorage.getItem(STORE_KEYS.attTargets);
    return normalizeAttTargets(raw ? JSON.parse(raw) : null);
  } catch (e) { return normalizeAttTargets(null); }
}
function cacheAttTargets(t) {
  const norm = normalizeAttTargets(t);
  try { state.attTargets = norm; } catch (e) {}
  try { localStorage.setItem(STORE_KEYS.attTargets, JSON.stringify(norm)); } catch (e) {}
  return norm;
}
function currentAttTargets() {
  if (!state.attTargets) state.attTargets = loadAttTargets();
  return state.attTargets;
}
/* 특정 학년(gradeName)이 있으면 그 학년의 개별 목표(1~100)를 쓰고, 비어 있으면 전체 기본값을 상속한다. */
function getAttTarget(gradeName) {
  const t = currentAttTargets();
  const g = String(gradeName || '').trim();
  const e = g && t.byGrade && t.byGrade[g] ? t.byGrade[g] : null;
  const gs = e ? attTargetNum(e.sunday) : null;
  const gw = e ? attTargetNum(e.wednesday) : null;
  return {
    show: t.show !== false,
    grade: g,
    sunday: gs !== null ? gs : t.sunday,
    wednesday: gw !== null ? gw : t.wednesday,
    overall: { sunday: t.sunday, wednesday: t.wednesday },
    customSunday: gs !== null,
    customWednesday: gw !== null,
    custom: gs !== null || gw !== null
  };
}
function fmtGoalPct(v) {
  const n = Number(v);
  if (!isFinite(n)) return '–';
  return Number.isInteger(n) ? `${n}%` : `${n.toFixed(1).replace(/\.0$/, '')}%`;
}
function attTargetsAvg(t) { return (Number(t.sunday) + Number(t.wednesday)) / 2; }
function attEstTextW(txt, fs) {
  let w = 0;
  for (const ch of String(txt || '')) {
    const code = ch.codePointAt(0) || 0;
    w += code > 0x2E80 ? fs : (ch === ' ' ? fs * 0.32 : fs * 0.58);
  }
  return w;
}
function migrateAttTargetsForGradeRename(oldName, newName) {
  if (!oldName || !newName || oldName === newName) return;
  const t = currentAttTargets();
  if (!t.byGrade || !t.byGrade[oldName]) return;
  if (!t.byGrade[newName]) t.byGrade[newName] = t.byGrade[oldName];
  delete t.byGrade[oldName];
  cacheAttTargets(t);
}
function pruneAttTargetsForGradeDelete(name) {
  if (!name) return;
  const t = currentAttTargets();
  if (t.byGrade && t.byGrade[name]) { delete t.byGrade[name]; cacheAttTargets(t); }
}

/* ---------- 출결 관리 (2026-01-01~2026-12-27 1년치 주일·수요예배) ---------- */
const ATT_START_DATE = '2026-01-01';
const DEMO_DATA_START = '2026-01-01';
const DEMO_DATA_END = '2026-12-27';
/* 출결 5종 고정 색상 (사용자 확정) — 분포 막대 · 배지 · 보고서 100% 누적 막대 공통 */
const ATT_STATUS_COLORS = {
  '본예배': '#16a34a',
  '당일 회관 교사대체': '#4ade80',
  '이외 교사 대체': '#99f6e4',
  '영상': '#38bdf8',
  '결석': '#fde04a'
};
/* 연한 배경 위 글자색(잉크) · 보더 */
const ATT_STATUS_INKS = {
  '본예배': '#ffffff',
  '당일 회관 교사대체': '#14532d',
  '이외 교사 대체': '#115e59',
  '영상': '#0c4a6e',
  '결석': '#713f12'
};
const ATT_STATUS_BORDERS = {
  '본예배': '#15803d',
  '당일 회관 교사대체': '#22c55e',
  '이외 교사 대체': '#2dd4bf',
  '영상': '#0ea5e9',
  '결석': '#eab308'
};
const ATT_MISSING_COLOR = '#e5e7eb';
const ATT_MISSING_INK = '#475569';
const ATT_SERVICE_TYPES = ['주일', '수요'];
const ATT_STATUSES = ['본예배', '당일 회관 교사대체', '이외 교사 대체', '영상', '결석'];
const ATT_MAIN_STATUS = '본예배';
const ATT_REASONS = ['병가', '타지', '가정행사', '유약', '학업', '장결', '선입교'];
const ATT_STATUS_CLASS = { '본예배': 'present', '당일 회관 교사대체': 'hall', '이외 교사 대체': 'other', '영상': 'video', '결석': 'absent' };
const ATT_PERIODS = [
  { id: 'week', label: '주간' },
  { id: 'month', label: '월간' },
  { id: 'quarter', label: '분기' },
  { id: 'year', label: '연간' }
];
const ARCHIVE_SCORE_RESET = 3;   /* 새 학년 내·외적 점수 초기값 (기본 3점) */

/* ---------- 회비 관리 (2026-01부터 월 10,000원) ---------- */
const DUES_START_MONTH = '2026-01';
const DUES_END_MONTH = '2026-12';
const DUES_DEFAULT_AMOUNT = 10000;
const DUES_STATUSES = ['완납', '미납', '면제'];
const DUES_STATUS_CLASS = { '완납': 'paid', '미납': 'unpaid', '면제': 'exempt' };

/* ---------- 교사 캘린더 · 활동 기록 · 주간보고서 ---------- */
const CAL_TYPES = ['말씀데이트', '심방', '상담', '행사', '자기개발', '개인업무', '기타'];
const CAL_TYPE_CLASS = { '말씀데이트': 'worddate', '심방': 'visit', '상담': 'counsel', '행사': 'event', '자기개발': 'growth', '개인업무': 'work', '기타': 'etc' };
const CAL_TYPE_SHORT = { '말씀데이트': '말', '심방': '심', '상담': '상', '행사': '행', '자기개발': '자', '개인업무': '개', '기타': '기' };
const CAL_EVENT_PLAN_TYPES = ['행사', '기타'];   /* 차주 계획의 행사(이벤트) 섹션에 끌어오는 유형 */
const CAL_STUDENT_TYPES = ['말씀데이트', '심방', '상담'];   /* 학생 연결 · 활동 이력 자동 저장 대상 유형 */
const CAL_REPORT_TYPES = ['말씀데이트', '심방', '상담'];
const CAL_STATUS_PLANNED = '예정';   /* 미진행 (빗금 표시) */
const CAL_STATUS_DONE = '완료';      /* 진행 완료 (활성화) */
const CAL_STATUSES = [CAL_STATUS_PLANNED, CAL_STATUS_DONE];

/* ---------- 600명 규모 목록 페이지네이션 ---------- */
const PAGE_SIZE_LIST = 24;        /* 학생 목록 카드 (24장 = 3열×8행) */
const PAGE_SIZE_ATT = 50;         /* 출결 명단 */
const PAGE_SIZE_DUES = 50;        /* 회비 명단 */
const PAGE_SIZE_STAGE = 30;       /* 성장 추이 표 */
const PAGE_SIZE_MISSED = 20;      /* 두 달 연속 미만남 주의 학생 */
const PAGE_SIZE_PLACEMENT = 50;   /* 서무 조직 배치 명단 */
const CAL_PICKER_LIMIT = 60;      /* 캘린더 학생 선택: 필터 결과 최대 표시 인원 */

/* ---------- 학생 사명(직분·역할) — 프로필 라벨 · 학년별 사명 이력 ---------- */
const DUTY_PRESETS = ['학생회장', '총무', '서기', '학년장', '구역장', '부구역장', '동아리 단장', '동아리 부단장', '팀장', '파트장', '기능부 사명자'];

/* ---------- 0~8단계 성장 체크리스트 (교사시트샘플 설정 탭 문구 그대로, 총 49항목) ---------- */
const STAGE_DEFS = [
  { stage: 0, title: '교사에게 마음열기', items: [
    { id: '0-1', text: '교사와 연락이 된다.' },
    { id: '0-2', text: '자신의 이야기(개인적,신앙적)를 편하게 이야기 한다.' },
    { id: '0-3', text: '교사의 말씀데이트 제안에 응해준다.' },
  ] },
  { stage: 1, title: '하나님의 존재성', items: [
    { id: '1-1', text: '보이지 않는 영혼이 있을 수 있겠다고 생각한다.' },
    { id: '1-2', text: '창조주로서 하나님이 계실 가능성에 대해 이야기한다.(거부감 없이 들음)' },
    { id: '1-3', text: '창조주 하나님과 피조물인 사람의 관계(연관성)를 인지하고 차이점을 이해한다.' },
    { id: '1-4', text: '월 1회 이상 교사와의 만남 또는 말씀데이트 약속을 지키고 있다.' },
  ] },
  { stage: 2, title: '성경이 사실임을 인정', items: [
    { id: '2-1', text: '성경이 신의 글이며, 사실일 가능성이 높다고 말한다.' },
    { id: '2-2', text: '참 종교와 경서를 알아야 하는 이유를 수긍한다.' },
    { id: '2-3', text: '월 1회 이상 말씀데이트 또는 회관방문 중이다.' },
  ] },
  { stage: 3, title: '말씀의 중요성', items: [
    { id: '3-1', text: '말씀이 곧 하나님임을 이해한다.' },
    { id: '3-2', text: '말씀이 학교공부만큼 혹은 그 이상 시간을 들일 가치가 있다고 생각한다.' },
    { id: '3-3', text: '성경 말씀을 알지 못하면 하나님의 자녀가 될 수 없음을 깨닫는다.' },
    { id: '3-4', text: '하나님의 조직에도 마음을 두어, 회관친구를 사귀고자 한다.' },
    { id: '3-5', text: '월 1회 이상 회관방문 혹은 본예배 출석중이다.' },
    { id: '3-6', text: '고정 말씀데이트 시간이 잡혔다.' },
  ] },
  { stage: 4, title: '예언과 성취에 대한 믿음', items: [
    { id: '4-1', text: '성경은 하나님의 약속으로 하나님은 약속하시고 반드시 이루시는 분임을 믿는다.' },
    { id: '4-2', text: '예수님이 구약의 예언대로 오신 구원자임을 깨닫는다.' },
    { id: '4-3', text: '6000년 역사를 통해 오늘날이 재창조 계시 시대임을 인정한다. (계시록 성취 때라고 인지한다)' },
    { id: '4-4', text: '성경이 나와 관련되어 있음을 인지한다.' },
    { id: '4-5', text: '월 2회 이상 회관방문 혹은 본예배 출석중이다.' },
    { id: '4-6', text: '말씀데이트 시간을 잘 지킨다.' },
  ] },
  { stage: 5, title: '선악 분별 (미혹 승리 믿음)', items: [
    { id: '5-1', text: '창조주 하나님과 사단의 관계를 이해하고 두 가지 신이 있음을 이해한다' },
    { id: '5-2', text: '두 가지 신이 들어 역사하는 두 가지 사람(목자)가 있음을 깨닫는다. (영은 육을 들어 역사함을 깨닫는다)' },
    { id: '5-3', text: '두 가지 신의 역사를 분별하는 방법을 알고(선악 구분의 기준은 말씀과 행함), 나는 어디에 속했는지 돌아본다.' },
    { id: '5-4', text: '오늘날 신천지가 핍박 받는 이유를 이해한다.' },
    { id: '5-5', text: '영의 역사를 인지하고 하나님께서 나를 늘 지켜보고 계신다고 생각한다' },
    { id: '5-6', text: '매주 회관방문 혹은 본예배 출석중이다.' },
    { id: '5-7', text: '말씀데이트 시간을 잘 지킨다.' },
  ] },
  { stage: 6, title: '신앙의 자기발전과 환경극복', items: [
    { id: '6-1', text: '네 가지 밭의 특징과 속뜻을 깨닫고, 나는 현재 어떤 밭이며 어떤 밭으로 변화되어야 하는지 돌아보고 목표를 세운다.' },
    { id: '6-2', text: '말씀을 들을 때 사단의 방해를 이겨야 함을 깨닫고 자신의 환경을 스스로 만들어 인내로 결실하도록 다짐한다.' },
    { id: '6-3', text: '신앙의 습관을 만들어가고 있다. (성경 묵상, 기도 등)' },
    { id: '6-4', text: '타인(교사, 가족, 친구)에 의한 신앙이 아닌 독립적(자발적)인 신앙이 중요함을 인지하고 있다.' },
    { id: '6-5', text: '월 1회 이상 부서행사 또는 단합에 참여하고 있다.' },
    { id: '6-6', text: '월 2회 고정 말씀데이트 시간을 잘 지킨다.' },
    { id: '6-7', text: '주일 예배 지각이 월 2회 미만이다.' },
    { id: '6-8', text: '동아리에 관심이 있거나 체험중이다.' },
  ] },
  { stage: 7, title: '감사와 은혜, 순종과 믿음', items: [
    { id: '7-1', text: '하나님의 씨로 나서 추수되어 12지파에 소속됨에 감사한다.' },
    { id: '7-2', text: '작은 사명에도 순종한다. (조장, 봉사 및 청소 등)' },
    { id: '7-3', text: '분반, 부서 행사, 바이블온에 감사함으로 참여한다.' },
    { id: '7-4', text: '하나님께 내가 소중한 존재임에 감사하며, 신앙의 지체(가족, 친구)를 소중하게 대하고 도와줘야 함을 알고 실천한다.' },
    { id: '7-5', text: '월 2회 고정 말씀데이트 시간을 잘 지킨다.' },
    { id: '7-6', text: '학생회에 마음을 두고 동아리 가입하여 문화 발전에 힘쓰고 있다.' },
  ] },
  { stage: 8, title: '약속의 목자와 성전에 대한 믿음', items: [
    { id: '8-1', text: '신천지가 급성장하는 이유는 하나님(말씀)이 함께하시기 때문임을 깨닫는다.' },
    { id: '8-2', text: '재림 때 약속의 목자를 찾고 믿는 것의 중요성을 깨닫고, 오늘날 약속의 목자는 이긴자 총회장님임을 인정한다.' },
    { id: '8-3', text: '약속한 성전을 깨닫고, 나 자신도 하나님께서 거하실 수 있는 성전이 되기 위해 노력한다. (자발적 사명자 지원)' },
    { id: '8-4', text: '신천지 12지파는 성경대로 이루어진 하나님의 나라임을 인정한다.' },
    { id: '8-5', text: '월 1회 고정 말씀데이트 시간을 잘 지킨다.' },
    { id: '8-6', text: '사명에 지원하여 감당하기 위해 노력한다.(혹은 사명자가 되기 위해 노력한다.)' },
  ] },
];
const STAGE_ITEMS = STAGE_DEFS.reduce((acc, def) => acc.concat(def.items.map(it => ({ ...it, stage: def.stage }))), []);
const STAGE_ITEM_IDS = STAGE_ITEMS.map(it => it.id);
const STAGE_MAX = 8;
const STAGE_MEETING_TYPES = ['말씀데이트', '심방'];
const STAGE_START_MONTH = '2026-01';

/* ---------- 룸 신청 · 문화부 협조 ---------- */
const ROOM_TIME_START_MIN = 8 * 60;            /* 08:00 */
const ROOM_TIME_END_MIN = 22 * 60 + 50;        /* 22:50 */
const ROOM_TIME_STEP_MIN = 10;                 /* 10분 단위 */
const ROOM_TIME_OPTIONS = (() => {
  const out = [];
  for (let m = ROOM_TIME_START_MIN; m <= ROOM_TIME_END_MIN; m += ROOM_TIME_STEP_MIN) {
    out.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  }
  return out;
})();
const ROOM_TIME_HHMM_RE = /^([01]\d|2[0-3]):[0-5]0$/;   /* 분이 10분 단위(00·10·…·50)인 HH:MM */
function isValidRoomTime(v) {
  const s = String(v || '').trim();
  if (!ROOM_TIME_HHMM_RE.test(s)) return false;
  const [h, m] = s.split(':').map(Number);
  return h >= 8 && h <= 22 && m % 10 === 0 && (h < 22 || m <= 50) && (s >= '08:00' && s <= '22:50');
}
const ROOM_BOOKING_STATUSES = ['대기', '승인', '반려'];
const ROOM_STATUS_CLASS = { '대기': 'pending', '승인': 'approved', '반려': 'rejected' };
const CULTURE_STATUSES = ['요청', '수정요청', '진행중', '완료'];
const CULTURE_STATUS_CLASS = { '요청': 'requested', '수정요청': 'revision', '진행중': 'progress', '완료': 'done' };

function defaultPlacementState() {
  return {
    grade: '', dept: '', q: '',
    selected: [],
    targetGrade: '', targetDepartment: '',
    mode: 'promote',              /* 'promote' 새 학년 진급 | 'transfer' 학기 중 이동 */
    effectiveDate: todayYmd(),    /* 학기 중 이동 적용 기준일 (기본 오늘) */
    archiveMode: null,            /* null = 자동(학년이 바뀌면 ON) | true | false */
    resetScores: true,            /* 진급 아카이브 시 점수 초기화 (기본 ON) */
    syncAttendance: false,
    keepDuties: false,            /* 진급 시 현재 사명 유지 (기본: 이력에 보관하고 비움) */
    applying: false
  };
}

/* 테스트용 1개 부서(사랑부) 중심 + 권한 격리 확인용 타 부서(소망부) 1명 */
const DEMO_SEED = {
  "seedVersion": 4,
  "role_defs": [
    {
      "id": "head",
      "name": "부장",
      "tier": 1,
      "style": "head",
      "is_admin": false
    },
    {
      "id": "general",
      "name": "총무",
      "tier": 2,
      "style": "general",
      "is_admin": false
    },
    {
      "id": "admin",
      "name": "서무",
      "tier": 2,
      "style": "admin",
      "is_admin": true
    },
    {
      "id": "manager",
      "name": "과장",
      "tier": 3,
      "style": "manager",
      "is_admin": false
    },
    {
      "id": "edu",
      "name": "교육과장",
      "tier": 3,
      "style": "manager",
      "is_admin": false
    },
    {
      "id": "counsel",
      "name": "상담과장",
      "tier": 3,
      "style": "manager",
      "is_admin": false
    },
    {
      "id": "culture",
      "name": "문화과장",
      "tier": 3,
      "style": "manager",
      "is_admin": false
    },
    {
      "id": "lead",
      "name": "주교사",
      "tier": 4,
      "style": "lead",
      "is_admin": false
    },
    {
      "id": "teacher",
      "name": "교사",
      "tier": 5,
      "style": "teacher",
      "is_admin": false
    },
    {
      "id": "club",
      "name": "동아리 교사",
      "tier": 5,
      "style": "club_teacher",
      "is_admin": false,
      "is_club_teacher": true
    }
  ],
  "grades": [
    "중1",
    "중2",
    "중3",
    "고1",
    "고2",
    "고3"
  ],
  "departments": [
    "1부",
    "2부",
    "3부",
    "4부",
    "5부",
    "6부",
    "7부",
    "8부",
    "9부",
    "10부"
  ],
  "grade_departments": {
    "중1": [
      "1부",
      "2부",
      "3부",
      "4부",
      "5부",
      "6부",
      "7부",
      "8부",
      "9부",
      "10부"
    ],
    "중2": [
      "1부",
      "2부",
      "3부",
      "4부",
      "5부",
      "6부",
      "7부",
      "8부",
      "9부",
      "10부"
    ],
    "중3": [
      "1부",
      "2부",
      "3부",
      "4부",
      "5부",
      "6부",
      "7부",
      "8부",
      "9부",
      "10부"
    ],
    "고1": [
      "1부",
      "2부",
      "3부",
      "4부",
      "5부",
      "6부",
      "7부",
      "8부",
      "9부",
      "10부"
    ],
    "고2": [
      "1부",
      "2부",
      "3부",
      "4부",
      "5부",
      "6부",
      "7부",
      "8부",
      "9부",
      "10부"
    ],
    "고3": [
      "1부",
      "2부",
      "3부",
      "4부",
      "5부",
      "6부",
      "7부",
      "8부",
      "9부",
      "10부"
    ]
  },
  "clubs": [
    "찬양동아리",
    "또래상담동아리",
    "밴드동아리",
    "축구동아리",
    "봉사동아리",
    "코딩동아리",
    "미술동아리",
    "농구동아리",
    "오케스트라",
    "문학동아리",
    "댄스동아리"
  ],
  "staff": [
    {
      "id": "M01",
      "name": "박정민",
      "role": "부장",
      "grade": "",
      "department": "",
      "pin": "1000",
      "sort": 1,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M02",
      "name": "이수진",
      "role": "총무",
      "grade": "",
      "department": "",
      "pin": "1001",
      "sort": 2,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M03",
      "name": "김은혜",
      "role": "서무",
      "grade": "",
      "department": "",
      "pin": "1002",
      "sort": 3,
      "can_manage_rooms": true,
      "can_manage_culture": true,
      "club": ""
    },
    {
      "id": "M04",
      "name": "최민수",
      "role": "교육과장",
      "grade": "",
      "department": "",
      "pin": "1003",
      "sort": 4,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M09",
      "name": "박지훈",
      "role": "상담과장",
      "grade": "",
      "department": "",
      "pin": "1008",
      "sort": 5,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M10",
      "name": "서지영",
      "role": "문화과장",
      "grade": "",
      "department": "",
      "pin": "1009",
      "sort": 6,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M05",
      "name": "정하늘",
      "role": "주교사",
      "grade": "중1",
      "department": "",
      "pin": "1004",
      "sort": 7,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M06",
      "name": "윤서연",
      "role": "주교사",
      "grade": "중2",
      "department": "",
      "pin": "1005",
      "sort": 8,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M11",
      "name": "김도현",
      "role": "주교사",
      "grade": "중3",
      "department": "",
      "pin": "1010",
      "sort": 9,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M12",
      "name": "이하은",
      "role": "주교사",
      "grade": "고1",
      "department": "",
      "pin": "1011",
      "sort": 10,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M13",
      "name": "박서준",
      "role": "주교사",
      "grade": "고2",
      "department": "",
      "pin": "1012",
      "sort": 11,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M14",
      "name": "최유진",
      "role": "주교사",
      "grade": "고3",
      "department": "",
      "pin": "1013",
      "sort": 12,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M07",
      "name": "한지민",
      "role": "교사",
      "grade": "중1",
      "department": "1부",
      "pin": "1006",
      "sort": 13,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M15",
      "name": "이준호",
      "role": "교사",
      "grade": "중1",
      "department": "2부",
      "pin": "1014",
      "sort": 14,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M16",
      "name": "정예린",
      "role": "교사",
      "grade": "중2",
      "department": "1부",
      "pin": "1015",
      "sort": 15,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M17",
      "name": "강수빈",
      "role": "교사",
      "grade": "중2",
      "department": "2부",
      "pin": "1016",
      "sort": 16,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M18",
      "name": "조성민",
      "role": "교사",
      "grade": "중3",
      "department": "1부",
      "pin": "1017",
      "sort": 17,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M08",
      "name": "오세훈",
      "role": "교사",
      "grade": "중3",
      "department": "2부",
      "pin": "1007",
      "sort": 18,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M19",
      "name": "한유진",
      "role": "교사",
      "grade": "고1",
      "department": "1부",
      "pin": "1018",
      "sort": 19,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M20",
      "name": "김민석",
      "role": "교사",
      "grade": "고1",
      "department": "2부",
      "pin": "1019",
      "sort": 20,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M21",
      "name": "김하늘",
      "role": "교사",
      "grade": "고2",
      "department": "1부",
      "pin": "1020",
      "sort": 21,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M22",
      "name": "박서영",
      "role": "교사",
      "grade": "고2",
      "department": "2부",
      "pin": "1021",
      "sort": 22,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M23",
      "name": "이서연",
      "role": "교사",
      "grade": "고3",
      "department": "1부",
      "pin": "1022",
      "sort": 23,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M24",
      "name": "최준혁",
      "role": "교사",
      "grade": "고3",
      "department": "2부",
      "pin": "1023",
      "sort": 24,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M25",
      "name": "서하준",
      "role": "교사",
      "grade": "중1",
      "department": "3부",
      "pin": "1100",
      "sort": 25,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M26",
      "name": "권나윤",
      "role": "교사",
      "grade": "중1",
      "department": "4부",
      "pin": "1101",
      "sort": 26,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M27",
      "name": "황시은",
      "role": "교사",
      "grade": "중1",
      "department": "5부",
      "pin": "1102",
      "sort": 27,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M28",
      "name": "문지호",
      "role": "교사",
      "grade": "중1",
      "department": "6부",
      "pin": "1103",
      "sort": 28,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M29",
      "name": "백서연",
      "role": "교사",
      "grade": "중1",
      "department": "7부",
      "pin": "1104",
      "sort": 29,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M30",
      "name": "유하람",
      "role": "교사",
      "grade": "중1",
      "department": "8부",
      "pin": "1105",
      "sort": 30,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M31",
      "name": "전민서",
      "role": "교사",
      "grade": "중1",
      "department": "9부",
      "pin": "1106",
      "sort": 31,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M32",
      "name": "홍도현",
      "role": "교사",
      "grade": "중1",
      "department": "10부",
      "pin": "1107",
      "sort": 32,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M33",
      "name": "신우진",
      "role": "교사",
      "grade": "중2",
      "department": "3부",
      "pin": "1108",
      "sort": 33,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M34",
      "name": "오채원",
      "role": "교사",
      "grade": "중2",
      "department": "4부",
      "pin": "1109",
      "sort": 34,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M35",
      "name": "배지훈",
      "role": "교사",
      "grade": "중2",
      "department": "5부",
      "pin": "1110",
      "sort": 35,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M36",
      "name": "하은서",
      "role": "교사",
      "grade": "중2",
      "department": "6부",
      "pin": "1111",
      "sort": 36,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M37",
      "name": "임재현",
      "role": "교사",
      "grade": "중2",
      "department": "7부",
      "pin": "1112",
      "sort": 37,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M38",
      "name": "공유나",
      "role": "교사",
      "grade": "중2",
      "department": "8부",
      "pin": "1113",
      "sort": 38,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M39",
      "name": "송다인",
      "role": "교사",
      "grade": "중2",
      "department": "9부",
      "pin": "1114",
      "sort": 39,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M40",
      "name": "진서우",
      "role": "교사",
      "grade": "중2",
      "department": "10부",
      "pin": "1115",
      "sort": 40,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M41",
      "name": "차예준",
      "role": "교사",
      "grade": "중3",
      "department": "3부",
      "pin": "1116",
      "sort": 41,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M42",
      "name": "노아름",
      "role": "교사",
      "grade": "중3",
      "department": "4부",
      "pin": "1117",
      "sort": 42,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M43",
      "name": "남기훈",
      "role": "교사",
      "grade": "중3",
      "department": "5부",
      "pin": "1118",
      "sort": 43,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M44",
      "name": "하윤서",
      "role": "교사",
      "grade": "중3",
      "department": "6부",
      "pin": "1119",
      "sort": 44,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M45",
      "name": "유건우",
      "role": "교사",
      "grade": "중3",
      "department": "7부",
      "pin": "1120",
      "sort": 45,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M46",
      "name": "장세아",
      "role": "교사",
      "grade": "중3",
      "department": "8부",
      "pin": "1121",
      "sort": 46,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M47",
      "name": "안도영",
      "role": "교사",
      "grade": "중3",
      "department": "9부",
      "pin": "1122",
      "sort": 47,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M48",
      "name": "원가온",
      "role": "교사",
      "grade": "중3",
      "department": "10부",
      "pin": "1123",
      "sort": 48,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M49",
      "name": "구민준",
      "role": "교사",
      "grade": "고1",
      "department": "3부",
      "pin": "1124",
      "sort": 49,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M50",
      "name": "문소율",
      "role": "교사",
      "grade": "고1",
      "department": "4부",
      "pin": "1125",
      "sort": 50,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M51",
      "name": "양지환",
      "role": "교사",
      "grade": "고1",
      "department": "5부",
      "pin": "1126",
      "sort": 51,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M52",
      "name": "손하은",
      "role": "교사",
      "grade": "고1",
      "department": "6부",
      "pin": "1127",
      "sort": 52,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M53",
      "name": "엄태윤",
      "role": "교사",
      "grade": "고1",
      "department": "7부",
      "pin": "1128",
      "sort": 53,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M54",
      "name": "여서진",
      "role": "교사",
      "grade": "고1",
      "department": "8부",
      "pin": "1129",
      "sort": 54,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M55",
      "name": "추민혁",
      "role": "교사",
      "grade": "고1",
      "department": "9부",
      "pin": "1130",
      "sort": 55,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M56",
      "name": "설아린",
      "role": "교사",
      "grade": "고1",
      "department": "10부",
      "pin": "1131",
      "sort": 56,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M57",
      "name": "표정우",
      "role": "교사",
      "grade": "고2",
      "department": "3부",
      "pin": "1132",
      "sort": 57,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M58",
      "name": "하지안",
      "role": "교사",
      "grade": "고2",
      "department": "4부",
      "pin": "1133",
      "sort": 58,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M59",
      "name": "봉예서",
      "role": "교사",
      "grade": "고2",
      "department": "5부",
      "pin": "1134",
      "sort": 59,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M60",
      "name": "장윤호",
      "role": "교사",
      "grade": "고2",
      "department": "6부",
      "pin": "1135",
      "sort": 60,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M61",
      "name": "국서아",
      "role": "교사",
      "grade": "고2",
      "department": "7부",
      "pin": "1136",
      "sort": 61,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M62",
      "name": "은도윤",
      "role": "교사",
      "grade": "고2",
      "department": "8부",
      "pin": "1137",
      "sort": 62,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M63",
      "name": "명재하",
      "role": "교사",
      "grade": "고2",
      "department": "9부",
      "pin": "1138",
      "sort": 63,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M64",
      "name": "범수아",
      "role": "교사",
      "grade": "고2",
      "department": "10부",
      "pin": "1139",
      "sort": 64,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M65",
      "name": "탁이준",
      "role": "교사",
      "grade": "고3",
      "department": "3부",
      "pin": "1140",
      "sort": 65,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M66",
      "name": "편나경",
      "role": "교사",
      "grade": "고3",
      "department": "4부",
      "pin": "1141",
      "sort": 66,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M67",
      "name": "연서준",
      "role": "교사",
      "grade": "고3",
      "department": "5부",
      "pin": "1142",
      "sort": 67,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M68",
      "name": "어시현",
      "role": "교사",
      "grade": "고3",
      "department": "6부",
      "pin": "1143",
      "sort": 68,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M69",
      "name": "남궁민",
      "role": "교사",
      "grade": "고3",
      "department": "7부",
      "pin": "1144",
      "sort": 69,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M70",
      "name": "계하은",
      "role": "교사",
      "grade": "고3",
      "department": "8부",
      "pin": "1145",
      "sort": 70,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M71",
      "name": "반지성",
      "role": "교사",
      "grade": "고3",
      "department": "9부",
      "pin": "1146",
      "sort": 71,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M72",
      "name": "도영서",
      "role": "교사",
      "grade": "고3",
      "department": "10부",
      "pin": "1147",
      "sort": 72,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": ""
    },
    {
      "id": "M73",
      "name": "차은재",
      "role": "동아리 교사",
      "grade": "",
      "department": "",
      "pin": "1148",
      "sort": 73,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": "찬양동아리"
    },
    {
      "id": "M74",
      "name": "하지수",
      "role": "동아리 교사",
      "grade": "",
      "department": "",
      "pin": "1149",
      "sort": 74,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": "또래상담동아리"
    },
    {
      "id": "M75",
      "name": "윤태오",
      "role": "동아리 교사",
      "grade": "",
      "department": "",
      "pin": "1150",
      "sort": 75,
      "can_manage_rooms": false,
      "can_manage_culture": false,
      "club": "봉사동아리"
    }
  ],
  "students": [
    {
      "id": "S01",
      "name": "김하은",
      "grade": "중1",
      "department": "1부",
      "birthdate": "2013-04-12",
      "club": "찬양동아리",
      "photo_url": "",
      "in_teacher": 4,
      "in_faith": 4,
      "in_bible": 5,
      "in_hope": 4,
      "in_discern": 3,
      "in_worddate": 4,
      "in_shepherd": 4,
      "ex_teacher": 4,
      "ex_worship": 5,
      "ex_club": 4,
      "ex_event": 4,
      "ex_friend": 4,
      "ex_hobby": 3,
      "ex_time": 3,
      "updated_at": "2026-12-19T06:10:00.000Z",
      "duties": [
        "구역장",
        "찬양동아리 단장"
      ],
      "duty_history": []
    },
    {
      "id": "S02",
      "name": "박준서",
      "grade": "중1",
      "department": "2부",
      "birthdate": "2013-08-03",
      "club": "또래상담동아리",
      "photo_url": "",
      "in_teacher": 3,
      "in_faith": 4,
      "in_bible": 4,
      "in_hope": 3,
      "in_discern": 3,
      "in_worddate": 3,
      "in_shepherd": 4,
      "ex_teacher": 4,
      "ex_worship": 4,
      "ex_club": 3,
      "ex_event": 3,
      "ex_friend": 2,
      "ex_hobby": 3,
      "ex_time": 3,
      "updated_at": "2026-12-19T05:40:00.000Z",
      "duties": [],
      "duty_history": []
    },
    {
      "id": "S03",
      "name": "이채원",
      "grade": "중2",
      "department": "1부",
      "birthdate": "2012-11-21",
      "club": "밴드동아리",
      "photo_url": "",
      "in_teacher": 4,
      "in_faith": 4,
      "in_bible": 4,
      "in_hope": 5,
      "in_discern": 3,
      "in_worddate": 5,
      "in_shepherd": 4,
      "ex_teacher": 5,
      "ex_worship": 4,
      "ex_club": 4,
      "ex_event": 5,
      "ex_friend": 4,
      "ex_hobby": 4,
      "ex_time": 3,
      "updated_at": "2026-12-18T13:05:00.000Z",
      "duties": [
        "학생회장",
        "밴드동아리 단장"
      ],
      "duty_history": [
        {
          "year_label": "2025",
          "grade": "중1",
          "department": "1부",
          "duties": [
            "부구역장",
            "팀장"
          ],
          "updated_at": "2025-12-28T09:00:00.000Z",
          "note": "중1 사명"
        }
      ]
    },
    {
      "id": "S04",
      "name": "최시우",
      "grade": "중2",
      "department": "2부",
      "birthdate": "2012-02-17",
      "club": "축구동아리",
      "photo_url": "",
      "in_teacher": 3,
      "in_faith": 3,
      "in_bible": 4,
      "in_hope": 3,
      "in_discern": 2,
      "in_worddate": 3,
      "in_shepherd": 3,
      "ex_teacher": 4,
      "ex_worship": 3,
      "ex_club": 5,
      "ex_event": 4,
      "ex_friend": 4,
      "ex_hobby": 2,
      "ex_time": 2,
      "updated_at": "2026-12-18T10:20:00.000Z",
      "duties": [],
      "duty_history": []
    },
    {
      "id": "S05",
      "name": "한예린",
      "grade": "중3",
      "department": "1부",
      "birthdate": "2011-09-09",
      "club": "봉사동아리",
      "photo_url": "",
      "in_teacher": 5,
      "in_faith": 5,
      "in_bible": 4,
      "in_hope": 5,
      "in_discern": 4,
      "in_worddate": 4,
      "in_shepherd": 5,
      "ex_teacher": 5,
      "ex_worship": 5,
      "ex_club": 3,
      "ex_event": 4,
      "ex_friend": 5,
      "ex_hobby": 4,
      "ex_time": 4,
      "updated_at": "2026-12-19T01:15:00.000Z",
      "duties": [
        "학년장",
        "봉사동아리 부단장"
      ],
      "duty_history": [
        {
          "year_label": "2025",
          "grade": "중2",
          "department": "1부",
          "duties": [
            "서기",
            "구역장"
          ],
          "updated_at": "2025-12-28T09:10:00.000Z",
          "note": "중2 사명"
        }
      ]
    },
    {
      "id": "S06",
      "name": "강도윤",
      "grade": "중3",
      "department": "2부",
      "birthdate": "2011-06-30",
      "club": "코딩동아리",
      "photo_url": "",
      "in_teacher": 3,
      "in_faith": 3,
      "in_bible": 3,
      "in_hope": 3,
      "in_discern": 2,
      "in_worddate": 2,
      "in_shepherd": 3,
      "ex_teacher": 3,
      "ex_worship": 4,
      "ex_club": 4,
      "ex_event": 3,
      "ex_friend": 3,
      "ex_hobby": 2,
      "ex_time": 2,
      "updated_at": "2026-12-17T14:30:00.000Z",
      "duties": [],
      "duty_history": []
    },
    {
      "id": "S07",
      "name": "윤지아",
      "grade": "고1",
      "department": "1부",
      "birthdate": "2010-03-15",
      "club": "미술동아리",
      "photo_url": "",
      "in_teacher": 4,
      "in_faith": 4,
      "in_bible": 4,
      "in_hope": 4,
      "in_discern": 3,
      "in_worddate": 4,
      "in_shepherd": 4,
      "ex_teacher": 4,
      "ex_worship": 4,
      "ex_club": 4,
      "ex_event": 4,
      "ex_friend": 4,
      "ex_hobby": 3,
      "ex_time": 4,
      "updated_at": "2026-12-18T08:20:00.000Z",
      "duties": [
        "총무",
        "미술동아리 단장"
      ],
      "duty_history": [
        {
          "year_label": "2025",
          "grade": "중3",
          "department": "1부",
          "duties": [
            "파트장",
            "기능부 사명자"
          ],
          "updated_at": "2025-12-28T09:20:00.000Z",
          "note": "중3 사명"
        }
      ]
    },
    {
      "id": "S08",
      "name": "서준호",
      "grade": "고1",
      "department": "2부",
      "birthdate": "2010-07-22",
      "club": "농구동아리",
      "photo_url": "",
      "in_teacher": 3,
      "in_faith": 3,
      "in_bible": 4,
      "in_hope": 3,
      "in_discern": 3,
      "in_worddate": 3,
      "in_shepherd": 3,
      "ex_teacher": 4,
      "ex_worship": 3,
      "ex_club": 5,
      "ex_event": 4,
      "ex_friend": 3,
      "ex_hobby": 3,
      "ex_time": 3,
      "updated_at": "2026-12-18T09:10:00.000Z",
      "duties": [],
      "duty_history": []
    },
    {
      "id": "S09",
      "name": "임하윤",
      "grade": "고2",
      "department": "1부",
      "birthdate": "2009-05-09",
      "club": "오케스트라",
      "photo_url": "",
      "in_teacher": 4,
      "in_faith": 4,
      "in_bible": 4,
      "in_hope": 4,
      "in_discern": 4,
      "in_worddate": 4,
      "in_shepherd": 4,
      "ex_teacher": 4,
      "ex_worship": 5,
      "ex_club": 4,
      "ex_event": 4,
      "ex_friend": 4,
      "ex_hobby": 4,
      "ex_time": 4,
      "updated_at": "2026-12-18T11:30:00.000Z",
      "duties": [],
      "duty_history": []
    },
    {
      "id": "S10",
      "name": "한시윤",
      "grade": "고2",
      "department": "2부",
      "birthdate": "2009-10-30",
      "club": "문학동아리",
      "photo_url": "",
      "in_teacher": 4,
      "in_faith": 3,
      "in_bible": 4,
      "in_hope": 4,
      "in_discern": 3,
      "in_worddate": 4,
      "in_shepherd": 4,
      "ex_teacher": 4,
      "ex_worship": 3,
      "ex_club": 4,
      "ex_event": 3,
      "ex_friend": 4,
      "ex_hobby": 4,
      "ex_time": 3,
      "updated_at": "2026-12-17T10:05:00.000Z",
      "duties": [],
      "duty_history": []
    },
    {
      "id": "S11",
      "name": "정민재",
      "grade": "고3",
      "department": "1부",
      "birthdate": "2008-02-11",
      "club": "봉사동아리",
      "photo_url": "",
      "in_teacher": 4,
      "in_faith": 4,
      "in_bible": 5,
      "in_hope": 4,
      "in_discern": 4,
      "in_worddate": 4,
      "in_shepherd": 4,
      "ex_teacher": 5,
      "ex_worship": 5,
      "ex_club": 4,
      "ex_event": 4,
      "ex_friend": 5,
      "ex_hobby": 4,
      "ex_time": 4,
      "updated_at": "2026-12-19T03:20:00.000Z",
      "duties": [],
      "duty_history": []
    },
    {
      "id": "S12",
      "name": "오하린",
      "grade": "고3",
      "department": "2부",
      "birthdate": "2008-08-19",
      "club": "댄스동아리",
      "photo_url": "",
      "in_teacher": 3,
      "in_faith": 4,
      "in_bible": 4,
      "in_hope": 3,
      "in_discern": 3,
      "in_worddate": 4,
      "in_shepherd": 4,
      "ex_teacher": 4,
      "ex_worship": 4,
      "ex_club": 4,
      "ex_event": 4,
      "ex_friend": 3,
      "ex_hobby": 4,
      "ex_time": 3,
      "updated_at": "2026-12-16T12:45:00.000Z",
      "duties": [],
      "duty_history": []
    }
  ],
  "attendance": [
    {
      "id": "A01",
      "date": "2026-12-02",
      "service_type": "수요",
      "student_id": "S01",
      "student_name": "김하은",
      "grade": "중1",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "한지민",
      "updated_at": "2026-12-02T11:31:00.000Z"
    },
    {
      "id": "A02",
      "date": "2026-12-06",
      "service_type": "주일",
      "student_id": "S01",
      "student_name": "김하은",
      "grade": "중1",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "한지민",
      "updated_at": "2026-12-06T11:32:00.000Z"
    },
    {
      "id": "A03",
      "date": "2026-12-09",
      "service_type": "수요",
      "student_id": "S01",
      "student_name": "김하은",
      "grade": "중1",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "한지민",
      "updated_at": "2026-12-09T11:33:00.000Z"
    },
    {
      "id": "A04",
      "date": "2026-12-13",
      "service_type": "주일",
      "student_id": "S01",
      "student_name": "김하은",
      "grade": "중1",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "한지민",
      "updated_at": "2026-12-13T11:34:00.000Z"
    },
    {
      "id": "A05",
      "date": "2026-12-16",
      "service_type": "수요",
      "student_id": "S01",
      "student_name": "김하은",
      "grade": "중1",
      "department": "1부",
      "status": "이외 교사 대체",
      "reason": "학업",
      "memo": "시험 기간",
      "recorded_by": "한지민",
      "updated_at": "2026-12-16T11:35:00.000Z"
    },
    {
      "id": "A06",
      "date": "2026-12-02",
      "service_type": "수요",
      "student_id": "S02",
      "student_name": "박준서",
      "grade": "중1",
      "department": "2부",
      "status": "영상",
      "reason": "학업",
      "memo": "",
      "recorded_by": "이준호",
      "updated_at": "2026-12-02T11:36:00.000Z"
    },
    {
      "id": "A07",
      "date": "2026-12-06",
      "service_type": "주일",
      "student_id": "S02",
      "student_name": "박준서",
      "grade": "중1",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "이준호",
      "updated_at": "2026-12-06T11:37:00.000Z"
    },
    {
      "id": "A08",
      "date": "2026-12-09",
      "service_type": "수요",
      "student_id": "S02",
      "student_name": "박준서",
      "grade": "중1",
      "department": "2부",
      "status": "이외 교사 대체",
      "reason": "타지",
      "memo": "타 지역 방문",
      "recorded_by": "이준호",
      "updated_at": "2026-12-09T11:38:00.000Z"
    },
    {
      "id": "A09",
      "date": "2026-12-13",
      "service_type": "주일",
      "student_id": "S02",
      "student_name": "박준서",
      "grade": "중1",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "이준호",
      "updated_at": "2026-12-13T11:39:00.000Z"
    },
    {
      "id": "A10",
      "date": "2026-12-16",
      "service_type": "수요",
      "student_id": "S02",
      "student_name": "박준서",
      "grade": "중1",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "이준호",
      "updated_at": "2026-12-16T11:40:00.000Z"
    },
    {
      "id": "A11",
      "date": "2026-12-02",
      "service_type": "수요",
      "student_id": "S03",
      "student_name": "이채원",
      "grade": "중2",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "정예린",
      "updated_at": "2026-12-02T11:41:00.000Z"
    },
    {
      "id": "A12",
      "date": "2026-12-06",
      "service_type": "주일",
      "student_id": "S03",
      "student_name": "이채원",
      "grade": "중2",
      "department": "1부",
      "status": "당일 회관 교사대체",
      "reason": "가정행사",
      "memo": "가족 행사 참석",
      "recorded_by": "정예린",
      "updated_at": "2026-12-06T11:42:00.000Z"
    },
    {
      "id": "A13",
      "date": "2026-12-09",
      "service_type": "수요",
      "student_id": "S03",
      "student_name": "이채원",
      "grade": "중2",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "정예린",
      "updated_at": "2026-12-09T11:43:00.000Z"
    },
    {
      "id": "A14",
      "date": "2026-12-13",
      "service_type": "주일",
      "student_id": "S03",
      "student_name": "이채원",
      "grade": "중2",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "정예린",
      "updated_at": "2026-12-13T11:44:00.000Z"
    },
    {
      "id": "A15",
      "date": "2026-12-16",
      "service_type": "수요",
      "student_id": "S03",
      "student_name": "이채원",
      "grade": "중2",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "정예린",
      "updated_at": "2026-12-16T11:45:00.000Z"
    },
    {
      "id": "A16",
      "date": "2026-12-02",
      "service_type": "수요",
      "student_id": "S04",
      "student_name": "최시우",
      "grade": "중2",
      "department": "2부",
      "status": "결석",
      "reason": "병가",
      "memo": "감기 몸살",
      "recorded_by": "강수빈",
      "updated_at": "2026-12-02T11:46:00.000Z"
    },
    {
      "id": "A17",
      "date": "2026-12-06",
      "service_type": "주일",
      "student_id": "S04",
      "student_name": "최시우",
      "grade": "중2",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "강수빈",
      "updated_at": "2026-12-06T11:47:00.000Z"
    },
    {
      "id": "A18",
      "date": "2026-12-09",
      "service_type": "수요",
      "student_id": "S04",
      "student_name": "최시우",
      "grade": "중2",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "강수빈",
      "updated_at": "2026-12-09T11:48:00.000Z"
    },
    {
      "id": "A19",
      "date": "2026-12-13",
      "service_type": "주일",
      "student_id": "S04",
      "student_name": "최시우",
      "grade": "중2",
      "department": "2부",
      "status": "당일 회관 교사대체",
      "reason": "선입교",
      "memo": "선행 입교 프로그램",
      "recorded_by": "강수빈",
      "updated_at": "2026-12-13T11:49:00.000Z"
    },
    {
      "id": "A20",
      "date": "2026-12-16",
      "service_type": "수요",
      "student_id": "S04",
      "student_name": "최시우",
      "grade": "중2",
      "department": "2부",
      "status": "결석",
      "reason": "병가",
      "memo": "감기 몸살",
      "recorded_by": "강수빈",
      "updated_at": "2026-12-16T11:50:00.000Z"
    },
    {
      "id": "A21",
      "date": "2026-12-02",
      "service_type": "수요",
      "student_id": "S05",
      "student_name": "한예린",
      "grade": "중3",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "조성민",
      "updated_at": "2026-12-02T11:51:00.000Z"
    },
    {
      "id": "A22",
      "date": "2026-12-06",
      "service_type": "주일",
      "student_id": "S05",
      "student_name": "한예린",
      "grade": "중3",
      "department": "1부",
      "status": "영상",
      "reason": "유약",
      "memo": "몸이 좋지 않음",
      "recorded_by": "조성민",
      "updated_at": "2026-12-06T11:52:00.000Z"
    },
    {
      "id": "A23",
      "date": "2026-12-09",
      "service_type": "수요",
      "student_id": "S05",
      "student_name": "한예린",
      "grade": "중3",
      "department": "1부",
      "status": "결석",
      "reason": "장결",
      "memo": "장기 결석",
      "recorded_by": "조성민",
      "updated_at": "2026-12-09T11:53:00.000Z"
    },
    {
      "id": "A24",
      "date": "2026-12-13",
      "service_type": "주일",
      "student_id": "S05",
      "student_name": "한예린",
      "grade": "중3",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "조성민",
      "updated_at": "2026-12-13T11:54:00.000Z"
    },
    {
      "id": "A25",
      "date": "2026-12-16",
      "service_type": "수요",
      "student_id": "S05",
      "student_name": "한예린",
      "grade": "중3",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "조성민",
      "updated_at": "2026-12-16T11:30:00.000Z"
    },
    {
      "id": "A26",
      "date": "2026-12-02",
      "service_type": "수요",
      "student_id": "S06",
      "student_name": "강도윤",
      "grade": "중3",
      "department": "2부",
      "status": "결석",
      "reason": "타지",
      "memo": "본가 방문",
      "recorded_by": "오세훈",
      "updated_at": "2026-12-02T11:31:00.000Z"
    },
    {
      "id": "A27",
      "date": "2026-12-06",
      "service_type": "주일",
      "student_id": "S06",
      "student_name": "강도윤",
      "grade": "중3",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "오세훈",
      "updated_at": "2026-12-06T11:32:00.000Z"
    },
    {
      "id": "A28",
      "date": "2026-12-09",
      "service_type": "수요",
      "student_id": "S06",
      "student_name": "강도윤",
      "grade": "중3",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "오세훈",
      "updated_at": "2026-12-09T11:33:00.000Z"
    },
    {
      "id": "A29",
      "date": "2026-12-13",
      "service_type": "주일",
      "student_id": "S06",
      "student_name": "강도윤",
      "grade": "중3",
      "department": "2부",
      "status": "결석",
      "reason": "가정행사",
      "memo": "가족 행사",
      "recorded_by": "오세훈",
      "updated_at": "2026-12-13T11:34:00.000Z"
    },
    {
      "id": "A30",
      "date": "2026-12-16",
      "service_type": "수요",
      "student_id": "S06",
      "student_name": "강도윤",
      "grade": "중3",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "오세훈",
      "updated_at": "2026-12-16T11:35:00.000Z"
    },
    {
      "id": "A31",
      "date": "2026-12-02",
      "service_type": "수요",
      "student_id": "S07",
      "student_name": "윤지아",
      "grade": "고1",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "한유진",
      "updated_at": "2026-12-02T11:36:00.000Z"
    },
    {
      "id": "A32",
      "date": "2026-12-06",
      "service_type": "주일",
      "student_id": "S07",
      "student_name": "윤지아",
      "grade": "고1",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "한유진",
      "updated_at": "2026-12-06T11:37:00.000Z"
    },
    {
      "id": "A33",
      "date": "2026-12-09",
      "service_type": "수요",
      "student_id": "S07",
      "student_name": "윤지아",
      "grade": "고1",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "한유진",
      "updated_at": "2026-12-09T11:38:00.000Z"
    },
    {
      "id": "A34",
      "date": "2026-12-13",
      "service_type": "주일",
      "student_id": "S07",
      "student_name": "윤지아",
      "grade": "고1",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "한유진",
      "updated_at": "2026-12-13T11:39:00.000Z"
    },
    {
      "id": "A35",
      "date": "2026-12-16",
      "service_type": "수요",
      "student_id": "S07",
      "student_name": "윤지아",
      "grade": "고1",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "한유진",
      "updated_at": "2026-12-16T11:40:00.000Z"
    },
    {
      "id": "A36",
      "date": "2026-12-02",
      "service_type": "수요",
      "student_id": "S08",
      "student_name": "서준호",
      "grade": "고1",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "김민석",
      "updated_at": "2026-12-02T11:41:00.000Z"
    },
    {
      "id": "A37",
      "date": "2026-12-06",
      "service_type": "주일",
      "student_id": "S08",
      "student_name": "서준호",
      "grade": "고1",
      "department": "2부",
      "status": "영상",
      "reason": "유약",
      "memo": "감기 기운",
      "recorded_by": "김민석",
      "updated_at": "2026-12-06T11:42:00.000Z"
    },
    {
      "id": "A38",
      "date": "2026-12-09",
      "service_type": "수요",
      "student_id": "S08",
      "student_name": "서준호",
      "grade": "고1",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "김민석",
      "updated_at": "2026-12-09T11:43:00.000Z"
    },
    {
      "id": "A39",
      "date": "2026-12-13",
      "service_type": "주일",
      "student_id": "S08",
      "student_name": "서준호",
      "grade": "고1",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "김민석",
      "updated_at": "2026-12-13T11:44:00.000Z"
    },
    {
      "id": "A40",
      "date": "2026-12-16",
      "service_type": "수요",
      "student_id": "S08",
      "student_name": "서준호",
      "grade": "고1",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "김민석",
      "updated_at": "2026-12-16T11:45:00.000Z"
    },
    {
      "id": "A41",
      "date": "2026-12-02",
      "service_type": "수요",
      "student_id": "S09",
      "student_name": "임하윤",
      "grade": "고2",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "김하늘",
      "updated_at": "2026-12-02T11:46:00.000Z"
    },
    {
      "id": "A42",
      "date": "2026-12-06",
      "service_type": "주일",
      "student_id": "S09",
      "student_name": "임하윤",
      "grade": "고2",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "김하늘",
      "updated_at": "2026-12-06T11:47:00.000Z"
    },
    {
      "id": "A43",
      "date": "2026-12-09",
      "service_type": "수요",
      "student_id": "S09",
      "student_name": "임하윤",
      "grade": "고2",
      "department": "1부",
      "status": "이외 교사 대체",
      "reason": "학업",
      "memo": "모의고사",
      "recorded_by": "김하늘",
      "updated_at": "2026-12-09T11:48:00.000Z"
    },
    {
      "id": "A44",
      "date": "2026-12-13",
      "service_type": "주일",
      "student_id": "S09",
      "student_name": "임하윤",
      "grade": "고2",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "김하늘",
      "updated_at": "2026-12-13T11:49:00.000Z"
    },
    {
      "id": "A45",
      "date": "2026-12-16",
      "service_type": "수요",
      "student_id": "S09",
      "student_name": "임하윤",
      "grade": "고2",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "김하늘",
      "updated_at": "2026-12-16T11:50:00.000Z"
    },
    {
      "id": "A46",
      "date": "2026-12-02",
      "service_type": "수요",
      "student_id": "S10",
      "student_name": "한시윤",
      "grade": "고2",
      "department": "2부",
      "status": "영상",
      "reason": "가정행사",
      "memo": "가족 행사",
      "recorded_by": "박서영",
      "updated_at": "2026-12-02T11:51:00.000Z"
    },
    {
      "id": "A47",
      "date": "2026-12-06",
      "service_type": "주일",
      "student_id": "S10",
      "student_name": "한시윤",
      "grade": "고2",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "박서영",
      "updated_at": "2026-12-06T11:52:00.000Z"
    },
    {
      "id": "A48",
      "date": "2026-12-09",
      "service_type": "수요",
      "student_id": "S10",
      "student_name": "한시윤",
      "grade": "고2",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "박서영",
      "updated_at": "2026-12-09T11:53:00.000Z"
    },
    {
      "id": "A49",
      "date": "2026-12-13",
      "service_type": "주일",
      "student_id": "S10",
      "student_name": "한시윤",
      "grade": "고2",
      "department": "2부",
      "status": "결석",
      "reason": "병가",
      "memo": "몸살",
      "recorded_by": "박서영",
      "updated_at": "2026-12-13T11:54:00.000Z"
    },
    {
      "id": "A50",
      "date": "2026-12-16",
      "service_type": "수요",
      "student_id": "S10",
      "student_name": "한시윤",
      "grade": "고2",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "박서영",
      "updated_at": "2026-12-16T11:30:00.000Z"
    },
    {
      "id": "A51",
      "date": "2026-12-02",
      "service_type": "수요",
      "student_id": "S11",
      "student_name": "정민재",
      "grade": "고3",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "이서연",
      "updated_at": "2026-12-02T11:31:00.000Z"
    },
    {
      "id": "A52",
      "date": "2026-12-06",
      "service_type": "주일",
      "student_id": "S11",
      "student_name": "정민재",
      "grade": "고3",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "이서연",
      "updated_at": "2026-12-06T11:32:00.000Z"
    },
    {
      "id": "A53",
      "date": "2026-12-09",
      "service_type": "수요",
      "student_id": "S11",
      "student_name": "정민재",
      "grade": "고3",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "이서연",
      "updated_at": "2026-12-09T11:33:00.000Z"
    },
    {
      "id": "A54",
      "date": "2026-12-13",
      "service_type": "주일",
      "student_id": "S11",
      "student_name": "정민재",
      "grade": "고3",
      "department": "1부",
      "status": "당일 회관 교사대체",
      "reason": "선입교",
      "memo": "선입교 프로그램",
      "recorded_by": "이서연",
      "updated_at": "2026-12-13T11:34:00.000Z"
    },
    {
      "id": "A55",
      "date": "2026-12-16",
      "service_type": "수요",
      "student_id": "S11",
      "student_name": "정민재",
      "grade": "고3",
      "department": "1부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "이서연",
      "updated_at": "2026-12-16T11:35:00.000Z"
    },
    {
      "id": "A56",
      "date": "2026-12-02",
      "service_type": "수요",
      "student_id": "S12",
      "student_name": "오하린",
      "grade": "고3",
      "department": "2부",
      "status": "결석",
      "reason": "타지",
      "memo": "본가 방문",
      "recorded_by": "최준혁",
      "updated_at": "2026-12-02T11:36:00.000Z"
    },
    {
      "id": "A57",
      "date": "2026-12-06",
      "service_type": "주일",
      "student_id": "S12",
      "student_name": "오하린",
      "grade": "고3",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "최준혁",
      "updated_at": "2026-12-06T11:37:00.000Z"
    },
    {
      "id": "A58",
      "date": "2026-12-09",
      "service_type": "수요",
      "student_id": "S12",
      "student_name": "오하린",
      "grade": "고3",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "최준혁",
      "updated_at": "2026-12-09T11:38:00.000Z"
    },
    {
      "id": "A59",
      "date": "2026-12-13",
      "service_type": "주일",
      "student_id": "S12",
      "student_name": "오하린",
      "grade": "고3",
      "department": "2부",
      "status": "본예배",
      "reason": "",
      "memo": "",
      "recorded_by": "최준혁",
      "updated_at": "2026-12-13T11:39:00.000Z"
    },
    {
      "id": "A60",
      "date": "2026-12-16",
      "service_type": "수요",
      "student_id": "S12",
      "student_name": "오하린",
      "grade": "고3",
      "department": "2부",
      "status": "영상",
      "reason": "유약",
      "memo": "몸이 좋지 않음",
      "recorded_by": "최준혁",
      "updated_at": "2026-12-16T11:40:00.000Z"
    }
  ],
  "scheduledPlacements": [],
  "archives": [
    {
      "id": "AR_DEMO_S04_1",
      "type": "promotion",
      "kind": "진급",
      "student_id": "S04",
      "student_name": "최시우",
      "grade": "중1",
      "department": "2부",
      "next_grade": "중2",
      "next_department": "2부",
      "effective_date": "",
      "archived_at": "2026-11-30T14:00:00.000Z",
      "archived_by": "김은혜",
      "scores": {
        "in_teacher": 3,
        "in_faith": 3,
        "in_bible": 3,
        "in_hope": 3,
        "in_discern": 2,
        "in_worddate": 3,
        "in_shepherd": 3,
        "ex_teacher": 4,
        "ex_worship": 3,
        "ex_club": 4,
        "ex_event": 3,
        "ex_friend": 4,
        "ex_hobby": 2,
        "ex_time": 2
      },
      "internal_avg": 2.86,
      "external_avg": 3.14,
      "total_avg": 3.0,
      "attendance": {
        "total": 24,
        "main": 18,
        "alt": 2,
        "video": 2,
        "absent": 2,
        "rate": 75,
        "reasons": {
          "병가": 1,
          "타지": 1,
          "가정행사": 0,
          "유약": 0,
          "학업": 0,
          "장결": 0,
          "선입교": 0
        },
        "recent": [
          {
            "date": "2026-11-29",
            "service_type": "주일",
            "status": "본예배",
            "reason": ""
          },
          {
            "date": "2026-11-25",
            "service_type": "수요",
            "status": "영상",
            "reason": "유약"
          },
          {
            "date": "2026-11-22",
            "service_type": "주일",
            "status": "본예배",
            "reason": ""
          },
          {
            "date": "2026-11-18",
            "service_type": "수요",
            "status": "결석",
            "reason": "병가"
          },
          {
            "date": "2026-11-15",
            "service_type": "주일",
            "status": "본예배",
            "reason": ""
          }
        ],
        "from": "2026-03-01",
        "to": "2026-11-29"
      },
      "duties": [
        "부구역장"
      ]
    }
  ],
  "dues": [
    {
      "id": "D01",
      "student_id": "S01",
      "month": "2026-12",
      "amount": 10000,
      "status": "완납",
      "paid_date": "2026-12-06",
      "memo": "",
      "updated_by": "한지민",
      "updated_at": "2026-12-06T12:00:00.000Z"
    },
    {
      "id": "D02",
      "student_id": "S02",
      "month": "2026-12",
      "amount": 10000,
      "status": "미납",
      "paid_date": "",
      "memo": "다음 주 납부 예정",
      "updated_by": "이준호",
      "updated_at": "2026-12-06T12:01:00.000Z"
    },
    {
      "id": "D03",
      "student_id": "S03",
      "month": "2026-12",
      "amount": 0,
      "status": "면제",
      "paid_date": "",
      "memo": "형편상 면제",
      "updated_by": "정예린",
      "updated_at": "2026-12-06T12:02:00.000Z"
    },
    {
      "id": "D04",
      "student_id": "S04",
      "month": "2026-12",
      "amount": 10000,
      "status": "완납",
      "paid_date": "2026-12-13",
      "memo": "",
      "updated_by": "강수빈",
      "updated_at": "2026-12-13T12:00:00.000Z"
    },
    {
      "id": "D05",
      "student_id": "S05",
      "month": "2026-12",
      "amount": 10000,
      "status": "완납",
      "paid_date": "2026-12-06",
      "memo": "",
      "updated_by": "조성민",
      "updated_at": "2026-12-06T12:04:00.000Z"
    },
    {
      "id": "D06",
      "student_id": "S06",
      "month": "2026-12",
      "amount": 10000,
      "status": "미납",
      "paid_date": "",
      "memo": "",
      "updated_by": "오세훈",
      "updated_at": "2026-12-06T12:05:00.000Z"
    },
    {
      "id": "D07",
      "student_id": "S07",
      "month": "2026-12",
      "amount": 10000,
      "status": "완납",
      "paid_date": "2026-12-06",
      "memo": "",
      "updated_by": "한유진",
      "updated_at": "2026-12-06T12:06:00.000Z"
    },
    {
      "id": "D08",
      "student_id": "S08",
      "month": "2026-12",
      "amount": 10000,
      "status": "완납",
      "paid_date": "2026-12-13",
      "memo": "",
      "updated_by": "김민석",
      "updated_at": "2026-12-13T12:07:00.000Z"
    },
    {
      "id": "D09",
      "student_id": "S09",
      "month": "2026-12",
      "amount": 10000,
      "status": "미납",
      "paid_date": "",
      "memo": "",
      "updated_by": "김하늘",
      "updated_at": "2026-12-06T12:08:00.000Z"
    },
    {
      "id": "D10",
      "student_id": "S10",
      "month": "2026-12",
      "amount": 0,
      "status": "면제",
      "paid_date": "",
      "memo": "교회 장학생",
      "updated_by": "박서영",
      "updated_at": "2026-12-06T12:09:00.000Z"
    },
    {
      "id": "D11",
      "student_id": "S11",
      "month": "2026-12",
      "amount": 10000,
      "status": "완납",
      "paid_date": "2026-12-13",
      "memo": "",
      "updated_by": "이서연",
      "updated_at": "2026-12-13T12:10:00.000Z"
    },
    {
      "id": "D12",
      "student_id": "S12",
      "month": "2026-12",
      "amount": 10000,
      "status": "미납",
      "paid_date": "",
      "memo": "",
      "updated_by": "최준혁",
      "updated_at": "2026-12-06T12:11:00.000Z"
    }
  ],
  "teacherCalendar": [
    {
      "id": "T01",
      "teacher_id": "M07",
      "teacher_name": "한지민",
      "date": "2026-12-12",
      "start_time": "10:00",
      "end_time": "11:00",
      "type": "상담",
      "title": "진로 고민 상담",
      "student_ids": [
        "S01"
      ],
      "student_names": [
        "김하은"
      ],
      "memo": "",
      "status": "완료",
      "activity": "진로 고민 상담 — 간호·보건 계열 희망, 신앙 진로 기도제목 나눔",
      "completed_at": "2026-12-12T11:10:00.000Z",
      "updated_by": "한지민",
      "updated_at": "2026-12-12T11:10:00.000Z"
    },
    {
      "id": "T02",
      "teacher_id": "M07",
      "teacher_name": "한지민",
      "date": "2026-12-16",
      "start_time": "17:00",
      "end_time": "18:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 김하은",
      "student_ids": [
        "S01"
      ],
      "student_names": [
        "김하은"
      ],
      "memo": "주일 설교 본문 나눔 예정",
      "status": "완료",
      "activity": "주일 설교(눅 2:8-20) 말씀 나눔 · QT 노트 확인, 기도제목 나눔",
      "completed_at": "2026-12-16T18:05:00.000Z",
      "updated_by": "한지민",
      "updated_at": "2026-12-16T18:05:00.000Z"
    },
    {
      "id": "T03",
      "teacher_id": "M07",
      "teacher_name": "한지민",
      "date": "2026-12-17",
      "start_time": "19:00",
      "end_time": "21:00",
      "type": "자기개발",
      "title": "성경 읽기 지도법 특강 수강",
      "student_ids": [],
      "student_names": [],
      "memo": "온라인 특강",
      "status": "예정",
      "activity": "",
      "completed_at": "",
      "updated_by": "한지민",
      "updated_at": "2026-12-15T09:00:00.000Z"
    },
    {
      "id": "T04",
      "teacher_id": "M15",
      "teacher_name": "이준호",
      "date": "2026-12-18",
      "start_time": "16:30",
      "end_time": "17:30",
      "type": "상담",
      "title": "학업 스트레스 상담",
      "student_ids": [
        "S02"
      ],
      "student_names": [
        "박준서"
      ],
      "memo": "",
      "status": "완료",
      "activity": "시험 기간 학업 스트레스 상담 · 공부 계획 함께 세움, 기도제목 나눔",
      "completed_at": "2026-12-18T17:40:00.000Z",
      "updated_by": "이준호",
      "updated_at": "2026-12-18T17:40:00.000Z"
    },
    {
      "id": "T05",
      "teacher_id": "M15",
      "teacher_name": "이준호",
      "date": "2026-12-19",
      "start_time": "14:00",
      "end_time": "15:30",
      "type": "심방",
      "title": "박준서 가정 심방",
      "student_ids": [
        "S02"
      ],
      "student_names": [
        "박준서"
      ],
      "memo": "",
      "status": "완료",
      "activity": "가정 심방 — 부모님과 신앙 대화, 가정 예배 회복 나눔",
      "completed_at": "2026-12-19T15:50:00.000Z",
      "updated_by": "이준호",
      "updated_at": "2026-12-19T15:50:00.000Z"
    },
    {
      "id": "T06",
      "teacher_id": "M07",
      "teacher_name": "한지민",
      "date": "2026-12-20",
      "start_time": "13:00",
      "end_time": "14:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 김하은",
      "student_ids": [
        "S01"
      ],
      "student_names": [
        "김하은"
      ],
      "memo": "주일 점심 후 만나기로 함",
      "status": "예정",
      "activity": "",
      "completed_at": "",
      "updated_by": "한지민",
      "updated_at": "2026-12-19T20:00:00.000Z"
    },
    {
      "id": "T07",
      "teacher_id": "M07",
      "teacher_name": "한지민",
      "date": "2026-12-22",
      "start_time": "17:00",
      "end_time": "18:00",
      "type": "상담",
      "title": "진로 상담 — 김하은",
      "student_ids": [
        "S01"
      ],
      "student_names": [
        "김하은"
      ],
      "memo": "",
      "status": "예정",
      "activity": "",
      "completed_at": "",
      "updated_by": "한지민",
      "updated_at": "2026-12-19T20:10:00.000Z"
    },
    {
      "id": "T08",
      "teacher_id": "M06",
      "teacher_name": "윤서연",
      "date": "2026-12-11",
      "start_time": "15:00",
      "end_time": "16:00",
      "type": "심방",
      "title": "최시우 가정 심방",
      "student_ids": [
        "S04"
      ],
      "student_names": [
        "최시우"
      ],
      "memo": "",
      "status": "완료",
      "activity": "가정 심방 — 가족과 친밀한 대화, 주일 출석 격려",
      "completed_at": "2026-12-11T16:20:00.000Z",
      "updated_by": "윤서연",
      "updated_at": "2026-12-11T16:20:00.000Z"
    },
    {
      "id": "T09",
      "teacher_id": "M06",
      "teacher_name": "윤서연",
      "date": "2026-12-17",
      "start_time": "16:00",
      "end_time": "16:50",
      "type": "상담",
      "title": "리더십 고민 상담",
      "student_ids": [
        "S03"
      ],
      "student_names": [
        "이채원"
      ],
      "memo": "",
      "status": "완료",
      "activity": "반장 리더십 고민 상담 · 경청과 격려, 기도제목 나눔",
      "completed_at": "2026-12-17T17:00:00.000Z",
      "updated_by": "윤서연",
      "updated_at": "2026-12-17T17:00:00.000Z"
    },
    {
      "id": "T10",
      "teacher_id": "M08",
      "teacher_name": "오세훈",
      "date": "2026-12-15",
      "start_time": "19:30",
      "end_time": "20:30",
      "type": "심방",
      "title": "강도윤 가정 심방",
      "student_ids": [
        "S06"
      ],
      "student_names": [
        "강도윤"
      ],
      "memo": "",
      "status": "완료",
      "activity": "가정 심방 — 부모님과 출석 격려, 코딩 동아리 이야기 나눔",
      "completed_at": "2026-12-15T20:50:00.000Z",
      "updated_by": "오세훈",
      "updated_at": "2026-12-15T20:50:00.000Z"
    },
    {
      "id": "T11",
      "teacher_id": "M18",
      "teacher_name": "조성민",
      "date": "2026-10-05",
      "start_time": "19:00",
      "end_time": "20:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 한예린",
      "student_ids": [
        "S05"
      ],
      "student_names": [
        "한예린"
      ],
      "memo": "",
      "status": "완료",
      "activity": "창세기 1장 말씀 나눔 · QT 나눔",
      "completed_at": "2026-10-05T20:00:00.000Z",
      "updated_by": "조성민",
      "updated_at": "2026-10-05T20:00:00.000Z"
    },
    {
      "id": "T12",
      "teacher_id": "M18",
      "teacher_name": "조성민",
      "date": "2026-10-19",
      "start_time": "15:00",
      "end_time": "16:00",
      "type": "심방",
      "title": "한예린 가정 심방",
      "student_ids": [
        "S05"
      ],
      "student_names": [
        "한예린"
      ],
      "memo": "",
      "status": "완료",
      "activity": "가정 심방 — 부모님과 신앙 대화 나눔",
      "completed_at": "2026-10-19T16:00:00.000Z",
      "updated_by": "조성민",
      "updated_at": "2026-10-19T16:00:00.000Z"
    },
    {
      "id": "T13",
      "teacher_id": "M19",
      "teacher_name": "한유진",
      "date": "2026-10-04",
      "start_time": "14:00",
      "end_time": "15:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 윤지아",
      "student_ids": [
        "S07"
      ],
      "student_names": [
        "윤지아"
      ],
      "memo": "",
      "status": "완료",
      "activity": "출애굽기 3장 말씀 나눔 · 기도제목 나눔",
      "completed_at": "2026-10-04T15:00:00.000Z",
      "updated_by": "한유진",
      "updated_at": "2026-10-04T15:00:00.000Z"
    },
    {
      "id": "T14",
      "teacher_id": "M19",
      "teacher_name": "한유진",
      "date": "2026-10-27",
      "start_time": "19:00",
      "end_time": "20:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 윤지아",
      "student_ids": [
        "S07"
      ],
      "student_names": [
        "윤지아"
      ],
      "memo": "",
      "status": "완료",
      "activity": "요한복음 1장 말씀 나눔 · 신앙 질문 나눔",
      "completed_at": "2026-10-27T20:00:00.000Z",
      "updated_by": "한유진",
      "updated_at": "2026-10-27T20:00:00.000Z"
    },
    {
      "id": "T15",
      "teacher_id": "M20",
      "teacher_name": "김민석",
      "date": "2026-10-11",
      "start_time": "13:00",
      "end_time": "14:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 서준호",
      "student_ids": [
        "S08"
      ],
      "student_names": [
        "서준호"
      ],
      "memo": "",
      "status": "완료",
      "activity": "창세기 12장 말씀 나눔 · QT 노트 확인",
      "completed_at": "2026-10-11T14:00:00.000Z",
      "updated_by": "김민석",
      "updated_at": "2026-10-11T14:00:00.000Z"
    },
    {
      "id": "T16",
      "teacher_id": "M21",
      "teacher_name": "김하늘",
      "date": "2026-10-03",
      "start_time": "11:00",
      "end_time": "12:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 임하윤",
      "student_ids": [
        "S09"
      ],
      "student_names": [
        "임하윤"
      ],
      "memo": "",
      "status": "완료",
      "activity": "시편 23편 말씀 나눔 · 기도제목 나눔",
      "completed_at": "2026-10-03T12:00:00.000Z",
      "updated_by": "김하늘",
      "updated_at": "2026-10-03T12:00:00.000Z"
    },
    {
      "id": "T17",
      "teacher_id": "M21",
      "teacher_name": "김하늘",
      "date": "2026-10-18",
      "start_time": "15:00",
      "end_time": "16:00",
      "type": "심방",
      "title": "임하윤 가정 심방",
      "student_ids": [
        "S09"
      ],
      "student_names": [
        "임하윤"
      ],
      "memo": "",
      "status": "완료",
      "activity": "가정 심방 — 부모님과 신앙 대화 나눔",
      "completed_at": "2026-10-18T16:00:00.000Z",
      "updated_by": "김하늘",
      "updated_at": "2026-10-18T16:00:00.000Z"
    },
    {
      "id": "T18",
      "teacher_id": "M22",
      "teacher_name": "박서영",
      "date": "2026-10-10",
      "start_time": "14:00",
      "end_time": "15:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 한시윤",
      "student_ids": [
        "S10"
      ],
      "student_names": [
        "한시윤"
      ],
      "memo": "",
      "status": "완료",
      "activity": "마태복음 5장 말씀 나눔 · QT 노트 확인",
      "completed_at": "2026-10-10T15:00:00.000Z",
      "updated_by": "박서영",
      "updated_at": "2026-10-10T15:00:00.000Z"
    },
    {
      "id": "T19",
      "teacher_id": "M23",
      "teacher_name": "이서연",
      "date": "2026-10-12",
      "start_time": "19:00",
      "end_time": "20:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 정민재",
      "student_ids": [
        "S11"
      ],
      "student_names": [
        "정민재"
      ],
      "memo": "",
      "status": "완료",
      "activity": "로마서 8장 말씀 나눔 · 기도제목 나눔",
      "completed_at": "2026-10-12T20:00:00.000Z",
      "updated_by": "이서연",
      "updated_at": "2026-10-12T20:00:00.000Z"
    },
    {
      "id": "T20",
      "teacher_id": "M24",
      "teacher_name": "최준혁",
      "date": "2026-10-17",
      "start_time": "13:00",
      "end_time": "14:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 오하린",
      "student_ids": [
        "S12"
      ],
      "student_names": [
        "오하린"
      ],
      "memo": "",
      "status": "완료",
      "activity": "사도행전 2장 말씀 나눔 · QT 노트 확인",
      "completed_at": "2026-10-17T14:00:00.000Z",
      "updated_by": "최준혁",
      "updated_at": "2026-10-17T14:00:00.000Z"
    },
    {
      "id": "T21",
      "teacher_id": "M18",
      "teacher_name": "조성민",
      "date": "2026-11-09",
      "start_time": "19:00",
      "end_time": "20:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 한예린",
      "student_ids": [
        "S05"
      ],
      "student_names": [
        "한예린"
      ],
      "memo": "",
      "status": "완료",
      "activity": "출애굽기 20장 말씀 나눔 · 신앙 습관 나눔",
      "completed_at": "2026-11-09T20:00:00.000Z",
      "updated_by": "조성민",
      "updated_at": "2026-11-09T20:00:00.000Z"
    },
    {
      "id": "T22",
      "teacher_id": "M20",
      "teacher_name": "김민석",
      "date": "2026-11-08",
      "start_time": "13:00",
      "end_time": "14:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 서준호",
      "student_ids": [
        "S08"
      ],
      "student_names": [
        "서준호"
      ],
      "memo": "",
      "status": "완료",
      "activity": "여호수아 1장 말씀 나눔 · 기도제목 나눔",
      "completed_at": "2026-11-08T14:00:00.000Z",
      "updated_by": "김민석",
      "updated_at": "2026-11-08T14:00:00.000Z"
    },
    {
      "id": "T23",
      "teacher_id": "M20",
      "teacher_name": "김민석",
      "date": "2026-11-22",
      "start_time": "15:00",
      "end_time": "16:00",
      "type": "심방",
      "title": "서준호 가정 심방",
      "student_ids": [
        "S08"
      ],
      "student_names": [
        "서준호"
      ],
      "memo": "",
      "status": "완료",
      "activity": "가정 심방 — 가족과 신앙 대화 나눔",
      "completed_at": "2026-11-22T16:00:00.000Z",
      "updated_by": "김민석",
      "updated_at": "2026-11-22T16:00:00.000Z"
    },
    {
      "id": "T24",
      "teacher_id": "M22",
      "teacher_name": "박서영",
      "date": "2026-11-15",
      "start_time": "14:00",
      "end_time": "15:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 한시윤",
      "student_ids": [
        "S10"
      ],
      "student_names": [
        "한시윤"
      ],
      "memo": "",
      "status": "완료",
      "activity": "마태복음 6장 말씀 나눔 · QT 노트 확인",
      "completed_at": "2026-11-15T15:00:00.000Z",
      "updated_by": "박서영",
      "updated_at": "2026-11-15T15:00:00.000Z"
    },
    {
      "id": "T25",
      "teacher_id": "M23",
      "teacher_name": "이서연",
      "date": "2026-11-03",
      "start_time": "19:00",
      "end_time": "20:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 정민재",
      "student_ids": [
        "S11"
      ],
      "student_names": [
        "정민재"
      ],
      "memo": "",
      "status": "완료",
      "activity": "고린도전서 13장 말씀 나눔 · 기도제목 나눔",
      "completed_at": "2026-11-03T20:00:00.000Z",
      "updated_by": "이서연",
      "updated_at": "2026-11-03T20:00:00.000Z"
    },
    {
      "id": "T26",
      "teacher_id": "M23",
      "teacher_name": "이서연",
      "date": "2026-11-17",
      "start_time": "15:00",
      "end_time": "16:00",
      "type": "심방",
      "title": "정민재 가정 심방",
      "student_ids": [
        "S11"
      ],
      "student_names": [
        "정민재"
      ],
      "memo": "",
      "status": "완료",
      "activity": "가정 심방 — 부모님과 신앙 대화 나눔",
      "completed_at": "2026-11-17T16:00:00.000Z",
      "updated_by": "이서연",
      "updated_at": "2026-11-17T16:00:00.000Z"
    },
    {
      "id": "T27",
      "teacher_id": "M24",
      "teacher_name": "최준혁",
      "date": "2026-11-21",
      "start_time": "13:00",
      "end_time": "14:00",
      "type": "말씀데이트",
      "title": "말씀데이트 — 오하린",
      "student_ids": [
        "S12"
      ],
      "student_names": [
        "오하린"
      ],
      "memo": "",
      "status": "완료",
      "activity": "사도행전 16장 말씀 나눔 · QT 노트 확인",
      "completed_at": "2026-11-21T14:00:00.000Z",
      "updated_by": "최준혁",
      "updated_at": "2026-11-21T14:00:00.000Z"
    },
    {
      "id": "T28",
      "teacher_id": "M02",
      "teacher_name": "이수진",
      "date": "2026-12-21",
      "start_time": "18:30",
      "end_time": "20:00",
      "type": "행사",
      "title": "12월 전체 교사 회의",
      "student_ids": [],
      "student_names": [],
      "memo": "각 부서 12월 사역 나눔 · 1월 계획",
      "status": "예정",
      "activity": "",
      "completed_at": "",
      "updated_by": "이수진",
      "updated_at": "2026-12-19T09:00:00.000Z",
      "is_shared": true
    },
    {
      "id": "T29",
      "teacher_id": "M02",
      "teacher_name": "이수진",
      "date": "2026-12-19",
      "start_time": "14:00",
      "end_time": "16:00",
      "type": "행사",
      "title": "성탄절 연합예배 준비",
      "student_ids": [],
      "student_names": [],
      "memo": "찬양팀 · 영상팀 리허설 및 성탄 장식",
      "status": "완료",
      "activity": "성탄절 연합예배 리허설 완료 · 찬양팀·영상팀 역할 분담 확인",
      "completed_at": "2026-12-19T16:10:00.000Z",
      "updated_by": "이수진",
      "updated_at": "2026-12-19T16:10:00.000Z",
      "is_shared": true
    }
  ],
  "rooms": [
    {
      "id": "R01",
      "name": "1층 대예배실",
      "capacity": 250,
      "location": "본관 1층",
      "memo": "음향 · 빔프로젝터 완비",
      "active": true,
      "sort": 1,
      "updated_at": "2026-12-01T00:00:00.000Z"
    },
    {
      "id": "R02",
      "name": "2층 소예배실",
      "capacity": 60,
      "location": "본관 2층",
      "memo": "피아노 · 마이크 있음",
      "active": true,
      "sort": 2,
      "updated_at": "2026-12-01T00:00:00.000Z"
    },
    {
      "id": "R03",
      "name": "3층 세미나실 A",
      "capacity": 24,
      "location": "본관 3층",
      "memo": "화이트보드 · TV",
      "active": true,
      "sort": 3,
      "updated_at": "2026-12-01T00:00:00.000Z"
    },
    {
      "id": "R04",
      "name": "지하 미디어실",
      "capacity": 12,
      "location": "지하 1층",
      "memo": "녹음 장비 — 승인 후 사용",
      "active": true,
      "sort": 4,
      "updated_at": "2026-12-01T00:00:00.000Z"
    },
    {
      "id": "R05",
      "name": "구관 유년부실",
      "capacity": 20,
      "location": "구관 2층",
      "memo": "리모델링으로 사용 중지",
      "active": false,
      "sort": 5,
      "updated_at": "2026-12-01T00:00:00.000Z"
    }
  ],
  "roomBookings": [
    {
      "id": "B01",
      "room_id": "R02",
      "room_name": "2층 소예배실",
      "date": "2026-12-20",
      "start_time": "13:00",
      "end_time": "15:00",
      "purpose": "학생부 연합 찬양 연습",
      "department": "1부",
      "applicant_id": "M07",
      "applicant_name": "한지민",
      "memo": "마이크 2개 필요",
      "status": "승인",
      "reject_reason": "",
      "reviewed_by": "김은혜",
      "reviewed_at": "2026-12-17T10:00:00.000Z",
      "created_at": "2026-12-16T09:00:00.000Z",
      "updated_at": "2026-12-17T10:00:00.000Z",
      "reviewed_by_role": "서무"
    },
    {
      "id": "B02",
      "room_id": "R03",
      "room_name": "3층 세미나실 A",
      "date": "2026-12-21",
      "start_time": "18:00",
      "end_time": "20:00",
      "purpose": "주교사 회의",
      "department": "",
      "applicant_id": "M05",
      "applicant_name": "정하늘",
      "memo": "",
      "status": "대기",
      "reject_reason": "",
      "reviewed_by": "",
      "reviewed_at": "",
      "created_at": "2026-12-18T09:00:00.000Z",
      "updated_at": "2026-12-18T09:00:00.000Z",
      "reviewed_by_role": ""
    },
    {
      "id": "B03",
      "room_id": "R02",
      "room_name": "2층 소예배실",
      "date": "2026-12-22",
      "start_time": "10:00",
      "end_time": "12:00",
      "purpose": "학부모 간담회",
      "department": "2부",
      "applicant_id": "M08",
      "applicant_name": "오세훈",
      "memo": "",
      "status": "반려",
      "reject_reason": "같은 시간 소예배실 정기 행사가 있어 사용이 어렵습니다.",
      "reviewed_by": "김은혜",
      "reviewed_at": "2026-12-18T14:00:00.000Z",
      "created_at": "2026-12-18T11:00:00.000Z",
      "updated_at": "2026-12-18T14:00:00.000Z",
      "reviewed_by_role": "서무"
    },
    {
      "id": "B04",
      "room_id": "R01",
      "room_name": "1층 대예배실",
      "date": "2026-12-27",
      "start_time": "09:00",
      "end_time": "12:00",
      "purpose": "송년 감사주일 예배",
      "department": "",
      "applicant_id": "M03",
      "applicant_name": "김은혜",
      "memo": "음향팀 08:30 사전 점검",
      "status": "승인",
      "reject_reason": "",
      "reviewed_by": "김은혜",
      "reviewed_at": "2026-12-19T09:00:00.000Z",
      "created_at": "2026-12-18T16:00:00.000Z",
      "updated_at": "2026-12-19T09:00:00.000Z",
      "reviewed_by_role": "서무"
    }
  ],
  "cultureRequests": [
    {
      "id": "C01",
      "title": "송년 감사영상 제작 협조",
      "desired_datetime": "2026-12-27 10:00",
      "place": "본당 1층 대예배실 · 송년감사주일",
      "content": "학생부 송년 감사영상(3분 분량) 편집과 예배 중 영상 송출 협조를 요청드립니다.",
      "status": "요청",
      "requester_id": "M07",
      "requester_name": "한지민",
      "history": [],
      "created_at": "2026-12-18T09:30:00.000Z",
      "updated_by": "한지민",
      "updated_at": "2026-12-18T09:30:00.000Z",
      "reviewed_by": "",
      "reviewed_by_role": "",
      "reviewed_status": "",
      "reviewed_at": ""
    },
    {
      "id": "C02",
      "title": "성탄 축하 카드 디자인 · 인쇄",
      "desired_datetime": "2026-12-22 12:00",
      "place": "각 부서 · 성탄주일",
      "content": "학생 이름이 들어간 성탄 축하 카드 120장 인쇄와 디자인을 협조 요청드립니다.",
      "status": "수정요청",
      "requester_id": "M06",
      "requester_name": "윤서연",
      "history": [
        {
          "at": "2026-12-18T13:20:00.000Z",
          "by": "김은혜",
          "by_role": "서무",
          "status": "수정요청",
          "note": "카드 문구를 교회 표준 인사 문구로 통일해 주세요."
        }
      ],
      "created_at": "2026-12-17T10:00:00.000Z",
      "updated_by": "김은혜",
      "updated_at": "2026-12-18T13:20:00.000Z",
      "reviewed_by": "김은혜",
      "reviewed_by_role": "서무",
      "reviewed_status": "수정요청",
      "reviewed_at": "2026-12-18T13:20:00.000Z"
    },
    {
      "id": "C03",
      "title": "주일 찬양팀 악보 복사",
      "desired_datetime": "2026-12-20 08:00",
      "place": "본당 1층 · 주일예배",
      "content": "학생 찬양팀 3곡 악보 15부 복사와 정리를 요청드립니다.",
      "status": "진행중",
      "requester_id": "M07",
      "requester_name": "한지민",
      "history": [
        {
          "at": "2026-12-18T15:00:00.000Z",
          "by": "김은혜",
          "by_role": "서무",
          "status": "진행중",
          "note": "악보 복사 진행 중입니다."
        }
      ],
      "created_at": "2026-12-17T14:00:00.000Z",
      "updated_by": "김은혜",
      "updated_at": "2026-12-18T15:00:00.000Z",
      "reviewed_by": "김은혜",
      "reviewed_by_role": "서무",
      "reviewed_status": "진행중",
      "reviewed_at": "2026-12-18T15:00:00.000Z"
    },
    {
      "id": "C04",
      "title": "수요예배 PPT 제작",
      "desired_datetime": "2026-12-16 19:00",
      "place": "본당 1층 · 수요예배",
      "content": "수요예배 찬양 가사와 말씀 제목 슬라이드 제작을 요청드립니다.",
      "status": "완료",
      "requester_id": "M08",
      "requester_name": "오세훈",
      "history": [
        {
          "at": "2026-12-15T18:00:00.000Z",
          "by": "김은혜",
          "by_role": "서무",
          "status": "완료",
          "note": "PPT 제작 완료하여 공유드렸습니다."
        }
      ],
      "created_at": "2026-12-14T09:00:00.000Z",
      "updated_by": "김은혜",
      "updated_at": "2026-12-16T09:00:00.000Z",
      "reviewed_by": "김은혜",
      "reviewed_by_role": "서무",
      "reviewed_status": "완료",
      "reviewed_at": "2026-12-16T09:00:00.000Z"
    }
  ],
  "stageChecks": [
    {
      "student_id": "S01",
      "month": "2026-10",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true
      },
      "updated_at": "2026-10-31T10:00:00.000Z",
      "updated_by": "한지민"
    },
    {
      "student_id": "S01",
      "month": "2026-11",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true,
        "3-1": true,
        "3-2": true,
        "3-3": true,
        "3-4": true,
        "3-5": true,
        "3-6": true
      },
      "updated_at": "2026-11-30T10:00:00.000Z",
      "updated_by": "한지민"
    },
    {
      "student_id": "S01",
      "month": "2026-12",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true,
        "3-1": true,
        "3-2": true,
        "3-3": true,
        "3-4": true,
        "3-5": true,
        "3-6": true,
        "4-1": true,
        "4-2": true,
        "4-3": true,
        "4-4": true,
        "4-5": true,
        "4-6": true,
        "5-1": true
      },
      "updated_at": "2026-12-20T10:00:00.000Z",
      "updated_by": "한지민"
    },
    {
      "student_id": "S02",
      "month": "2026-10",
      "checked_items": {
        "0-1": true
      },
      "updated_at": "2026-10-31T10:00:00.000Z",
      "updated_by": "이준호"
    },
    {
      "student_id": "S02",
      "month": "2026-11",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true
      },
      "updated_at": "2026-11-30T10:00:00.000Z",
      "updated_by": "이준호"
    },
    {
      "student_id": "S02",
      "month": "2026-12",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true
      },
      "updated_at": "2026-12-20T10:00:00.000Z",
      "updated_by": "이준호"
    },
    {
      "student_id": "S03",
      "month": "2026-11",
      "checked_items": {
        "0-1": true
      },
      "updated_at": "2026-11-30T10:00:00.000Z",
      "updated_by": "정예린"
    },
    {
      "student_id": "S03",
      "month": "2026-12",
      "checked_items": {
        "0-1": true
      },
      "updated_at": "2026-12-20T10:00:00.000Z",
      "updated_by": "정예린"
    },
    {
      "student_id": "S04",
      "month": "2026-10",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true,
        "3-1": true,
        "3-2": true,
        "3-3": true,
        "3-4": true,
        "3-5": true,
        "3-6": true
      },
      "updated_at": "2026-10-31T10:00:00.000Z",
      "updated_by": "강수빈"
    },
    {
      "student_id": "S04",
      "month": "2026-11",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true,
        "3-1": true,
        "3-2": true,
        "3-3": true,
        "3-4": true,
        "3-5": true,
        "3-6": true
      },
      "updated_at": "2026-11-30T10:00:00.000Z",
      "updated_by": "강수빈"
    },
    {
      "student_id": "S04",
      "month": "2026-12",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true,
        "3-1": true,
        "3-2": true
      },
      "updated_at": "2026-12-20T10:00:00.000Z",
      "updated_by": "강수빈"
    },
    {
      "student_id": "S05",
      "month": "2026-10",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true
      },
      "updated_at": "2026-10-31T10:00:00.000Z",
      "updated_by": "조성민"
    },
    {
      "student_id": "S05",
      "month": "2026-11",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true
      },
      "updated_at": "2026-11-30T10:00:00.000Z",
      "updated_by": "조성민"
    },
    {
      "student_id": "S05",
      "month": "2026-12",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true
      },
      "updated_at": "2026-12-20T10:00:00.000Z",
      "updated_by": "조성민"
    },
    {
      "student_id": "S06",
      "month": "2026-10",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true,
        "3-1": true,
        "3-2": true,
        "3-3": true,
        "3-4": true,
        "3-5": true,
        "3-6": true,
        "4-1": true,
        "4-2": true,
        "4-3": true,
        "4-4": true,
        "4-5": true,
        "4-6": true
      },
      "updated_at": "2026-10-31T10:00:00.000Z",
      "updated_by": "오세훈"
    },
    {
      "student_id": "S06",
      "month": "2026-11",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true,
        "3-1": true,
        "3-2": true,
        "3-3": true,
        "3-4": true,
        "3-5": true,
        "3-6": true,
        "4-1": true,
        "4-2": true,
        "4-3": true,
        "4-4": true,
        "4-5": true,
        "4-6": true,
        "5-1": true,
        "5-2": true,
        "5-3": true,
        "5-4": true,
        "5-5": true,
        "5-6": true,
        "5-7": true
      },
      "updated_at": "2026-11-30T10:00:00.000Z",
      "updated_by": "오세훈"
    },
    {
      "student_id": "S06",
      "month": "2026-12",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true,
        "3-1": true,
        "3-2": true,
        "3-3": true,
        "3-4": true,
        "3-5": true,
        "3-6": true,
        "4-1": true,
        "4-2": true,
        "4-3": true,
        "4-4": true,
        "4-5": true,
        "4-6": true,
        "5-1": true,
        "5-2": true,
        "5-3": true,
        "5-4": true,
        "5-5": true,
        "5-6": true,
        "5-7": true,
        "6-1": true,
        "6-2": true,
        "6-3": true
      },
      "updated_at": "2026-12-20T10:00:00.000Z",
      "updated_by": "오세훈"
    },
    {
      "student_id": "S07",
      "month": "2026-10",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true
      },
      "updated_at": "2026-10-31T10:00:00.000Z",
      "updated_by": "한유진"
    },
    {
      "student_id": "S07",
      "month": "2026-11",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true
      },
      "updated_at": "2026-11-30T10:00:00.000Z",
      "updated_by": "한유진"
    },
    {
      "student_id": "S07",
      "month": "2026-12",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true
      },
      "updated_at": "2026-12-20T10:00:00.000Z",
      "updated_by": "한유진"
    },
    {
      "student_id": "S08",
      "month": "2026-10",
      "checked_items": {
        "0-1": true,
        "0-2": true
      },
      "updated_at": "2026-10-31T10:00:00.000Z",
      "updated_by": "김민석"
    },
    {
      "student_id": "S08",
      "month": "2026-11",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true
      },
      "updated_at": "2026-11-30T10:00:00.000Z",
      "updated_by": "김민석"
    },
    {
      "student_id": "S08",
      "month": "2026-12",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true
      },
      "updated_at": "2026-12-20T10:00:00.000Z",
      "updated_by": "김민석"
    },
    {
      "student_id": "S09",
      "month": "2026-10",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true
      },
      "updated_at": "2026-10-31T10:00:00.000Z",
      "updated_by": "김하늘"
    },
    {
      "student_id": "S09",
      "month": "2026-11",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true
      },
      "updated_at": "2026-11-30T10:00:00.000Z",
      "updated_by": "김하늘"
    },
    {
      "student_id": "S09",
      "month": "2026-12",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true
      },
      "updated_at": "2026-12-20T10:00:00.000Z",
      "updated_by": "김하늘"
    },
    {
      "student_id": "S10",
      "month": "2026-10",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true
      },
      "updated_at": "2026-10-31T10:00:00.000Z",
      "updated_by": "박서영"
    },
    {
      "student_id": "S10",
      "month": "2026-11",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true
      },
      "updated_at": "2026-11-30T10:00:00.000Z",
      "updated_by": "박서영"
    },
    {
      "student_id": "S10",
      "month": "2026-12",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true,
        "3-1": true,
        "3-2": true,
        "3-3": true,
        "3-4": true,
        "3-5": true,
        "3-6": true
      },
      "updated_at": "2026-12-20T10:00:00.000Z",
      "updated_by": "박서영"
    },
    {
      "student_id": "S11",
      "month": "2026-10",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true,
        "3-1": true,
        "3-2": true,
        "3-3": true,
        "3-4": true,
        "3-5": true,
        "3-6": true
      },
      "updated_at": "2026-10-31T10:00:00.000Z",
      "updated_by": "이서연"
    },
    {
      "student_id": "S11",
      "month": "2026-11",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true,
        "3-1": true,
        "3-2": true,
        "3-3": true,
        "3-4": true,
        "3-5": true,
        "3-6": true,
        "4-1": true,
        "4-2": true,
        "4-3": true,
        "4-4": true,
        "4-5": true,
        "4-6": true
      },
      "updated_at": "2026-11-30T10:00:00.000Z",
      "updated_by": "이서연"
    },
    {
      "student_id": "S11",
      "month": "2026-12",
      "checked_items": {
        "0-1": true,
        "0-2": true,
        "0-3": true,
        "1-1": true,
        "1-2": true,
        "1-3": true,
        "1-4": true,
        "2-1": true,
        "2-2": true,
        "2-3": true,
        "3-1": true,
        "3-2": true,
        "3-3": true,
        "3-4": true,
        "3-5": true,
        "3-6": true,
        "4-1": true,
        "4-2": true,
        "4-3": true,
        "4-4": true,
        "4-5": true,
        "4-6": true
      },
      "updated_at": "2026-12-20T10:00:00.000Z",
      "updated_by": "이서연"
    },
    {
      "student_id": "S12",
      "month": "2026-10",
      "checked_items": {
        "0-1": true
      },
      "updated_at": "2026-10-31T10:00:00.000Z",
      "updated_by": "최준혁"
    },
    {
      "student_id": "S12",
      "month": "2026-11",
      "checked_items": {
        "0-1": true
      },
      "updated_at": "2026-11-30T10:00:00.000Z",
      "updated_by": "최준혁"
    },
    {
      "student_id": "S12",
      "month": "2026-12",
      "checked_items": {
        "0-1": true
      },
      "updated_at": "2026-12-20T10:00:00.000Z",
      "updated_by": "최준혁"
    }
  ]
};

/* =========================================================
   2-1. 600명 데모 시드 확장 — 중1~고3 × 1~10부 = 60개 부서마다 학생 10명
   기존 S01~S12(각 학년 1·2부)의 데이터는 그대로 두고, 나머지 588명과
   출결·회비·성장단계 체크·일부 말씀데이트 일정(양식 포함)을 결정적으로 생성한다.
   ========================================================= */
const DEMO_STUDENTS_PER_DEPT = 10;
const DEMO_STUDENT_SCORE_KEYS = ['in_teacher', 'in_faith', 'in_bible', 'in_hope', 'in_discern', 'in_worddate', 'in_shepherd', 'ex_teacher', 'ex_worship', 'ex_club', 'ex_event', 'ex_friend', 'ex_hobby', 'ex_time'];
const DEMO_ATT_SERVICES = [
  { date: '2026-12-02', service: '수요' }, { date: '2026-12-06', service: '주일' }, { date: '2026-12-09', service: '수요' },
  { date: '2026-12-13', service: '주일' }, { date: '2026-12-16', service: '수요' }
];
const DEMO_STAGE_TARGET_PATTERN = [4, 3, 2, 5, 1, 0, 3, 2, 4, 6];
const DEMO_WD_GOALS = [
  '죄로 인해 사람이 죽게 됨을 깨닫고, 예수님께서 죄의 해결책임을 이해한다.',
  '하나님께서 모든 사람을 구원하기 위해 6천년이 걸릴 수 밖에 없음을 이해한다.',
  '창조주 하나님과 피조물인 사람의 관계(연관성)를 이해한다.',
  '성경이 하나님의 약속이며 반드시 이루시는 말씀임을 믿는다.',
  '말씀을 들을 때 사단의 방해를 이겨야 함을 깨닫고 자신의 환경을 만들어 간다.'
];
const DEMO_WD_CONTENTS = [
  '아담의 범죄 이후 하나님과 사람의 관계, 그리고 예수님을 통한 죄의 해결을 함께 나눔.',
  '창조주 하나님과 피조물인 사람의 차이, 그리고 성경의 약속이 이루어지는 과정을 나눔.',
  '성경이 신의 글이며 사실임을 인정하는 것에서 시작해 말씀의 중요성을 함께 살펴봄.',
  '선악을 분별하는 기준이 말씀과 행함에 있음을 깨닫고 내가 어디에 속했는지 돌아봄.',
  '신앙의 습관(성경 묵상·기도)을 만들어 가며 환경을 극복하는 이야기를 나눔.'
];
const DEMO_WD_REACTIONS = [
  '질문에 솔직하게 답하고, 이해한 부분과 더 생각해 볼 부분을 구분해서 이야기함.',
  '처음에는 어색해했지만 대화가 이어지며 자신의 이야기를 편하게 나눔.',
  '예시를 들어 설명하자 고개를 끄덕이며 “그렇게 이해된다”고 말함.',
  '마음에 와닿는 부분과 그렇지 않은 부분을 솔직하게 표현함.'
];
const DEMO_WD_TITLES = ['하나님의 존재성', '성경은 사실이다', '종교(1)', '종교(2)', '말씀의 중요성'];

/* ---------- 외적 단계 (A ~ G) 기준표 — 조진수 님 제공 표 사진 그대로 ---------- */
const EXTERNAL_STAGE_DEFS = [
  { code: 'A', label: '사명자',
    activity: ['사명유지', '바이블 온 참여', '한 달에 한 번 분반 진행', '한 달에 한 번 외부 심방 진행'],
    meet: ['말씀데이트 월 1회'],
    quarter: '활동기준 중 사명유지 포함 총 3개 달성 + 말씀데이트 총 3회',
    goal: '바이블 온 참석 및 사명유지' },
  { code: 'B', label: '예배출석 및 활동자',
    activity: ['바이블 온 참여', '사명자로 지원', '학생회 행사 월 1회 이상 참여', '동아리 가입'],
    meet: ['말씀데이트 2주 1회'],
    quarter: '활동기준 중 총 2개 달성 + 말씀데이트 총 6회',
    goal: '바이블 온 참석 및 사명자 지원' },
  { code: 'C', label: '예배출석만',
    activity: ['동아리 체험', '부서행사, 단합 참여 (월 1회 이상)', '주일 예배 지각 월 2회 미만'],
    meet: ['말씀데이트 2주 1회'],
    quarter: '활동기준 총 2개 달성 + 말씀데이트 총 6회',
    goal: '바이블 온 참석 및 활동자' },
  { code: 'D-1', label: '사유출석자 1 (주일)', groupLabel: 'D',
    activity: ['주일 본예배 출석 월 4회', '친구만들기 분기 1명'],
    meet: ['대체예배 시 말씀데이트 진행 주 1회'],
    quarter: '주일 본예배 출석 12회',
    goal: '본 예배 출석' },
  { code: 'D-2', label: '사유출석자 2 (월,화)', groupLabel: 'D',
    activity: ['주일 회관 출석 월 1회', '친구만들기 분기 1명'],
    meet: ['대체예배 시 말씀데이트 진행 주 1회'],
    quarter: '주일에(외부장소 포함) 말씀데이트를 진행 총 12회',
    goal: '주일 사유 출석' },
  { code: 'E', label: '습관결석자',
    activity: ['만남 월 1회', '말씀데이트 월 1회'],
    meet: ['만남 or 말씀데이트 월 2회'],
    quarter: '만남 or 말씀데이트 총 6회',
    goal: '사유 출석 고정' },
  { code: 'F', label: '장기결석자',
    activity: ['문고리 심방 월 1회', '어머님 및 학생 만남 월 1회'],
    meet: ['문고리 심방 월 1회', '어머님 및 학생 만남 월 1회'],
    quarter: '총 3회 만남 (말씀 X)',
    goal: '교사와의 만남' },
  { code: 'G', label: '선입교자',
    activity: ['학부모 회의 주 1회', '교사매칭', '밭갈이 1회 이상 진행'],
    meet: ['단계향상 회의 주 1회'],
    quarter: '수시 단계향상 가능 / 밭갈이 1회 이상 진행',
    goal: '복음방 교사 매칭' }
];
const EXTERNAL_STAGE_CODES = EXTERNAL_STAGE_DEFS.map(d => d.code);
/* D는 D-1(주일) / D-2(월,화) 두 갈래로 저장하고, 화면에는 D-1 / D(주일) 표기를 모두 허용한다. */
function normalizeExternalStage(v) {
  const s = String(v === null || v === undefined ? '' : v).trim().toUpperCase().replace(/\s+/g, '');
  if (!s) return '';
  if (s === 'D1' || s === 'D-1' || s === 'D(주일)' || s === 'D주일') return 'D-1';
  if (s === 'D2' || s === 'D-2' || s === 'D(월,화)' || s === 'D(월화)' || s === 'D(월,화)') return 'D-2';
  return EXTERNAL_STAGE_CODES.includes(s) ? s : '';
}
function externalStageDef(code) {
  const c = normalizeExternalStage(code);
  return c ? (EXTERNAL_STAGE_DEFS.find(d => d.code === c) || null) : null;
}
function externalStageBadgeText(code) {
  const c = normalizeExternalStage(code);
  if (!c) return '미설정';
  return c;
}
function externalStageTitle(code) {
  const def = externalStageDef(code);
  return def ? `${def.code} · ${def.label}` : '';
}
/* S01~S12 대표 학생의 외적 단계 — 사명자(사명 1개 이상: S01·S03·S05·S07)는 모두 A */
const DEMO_BASE_EXTERNAL_STAGES = { S01: 'A', S02: 'D-1', S03: 'A', S04: 'C', S05: 'A', S06: 'E', S07: 'A', S08: 'B', S09: 'B', S10: 'D-1', S11: 'A', S12: 'E' };
/* 생성 학생: 내적 목표 단계(target)에 따라 자연스러운 외적 단계 풀에서 고른다. */
const DEMO_EXT_STAGE_POOL = {
  6: ['A'], 5: ['A', 'B'], 4: ['B', 'C'], 3: ['C', 'B'],
  2: ['C', 'D-1'], 1: ['D-1', 'D-2', 'E'], 0: ['E', 'F', 'G']
};
function externalStageOf(student) {
  return normalizeExternalStage(student && student.external_stage);
}
/* 프로필 상단 배지: 외적단계 A · 내적단계 4단계 */
function profileStageBadgesHTML(student) {
  const ext = externalStageOf(student);
  const intStage = student && student.id ? stageMonthStatus(student.id, todayMonth()).stage : null;
  const intTxt = intStage === null || intStage === undefined ? '미측정' : `${intStage}단계`;
  const extHtml = ext
    ? `<span class="badge badge-ext-stage" data-testid="profile-external-stage" data-stage="${escAttr(ext)}" title="${escAttr(externalStageTitle(ext))}">외적단계 ${esc(ext)}</span>`
    : `<span class="badge badge-ext-stage unset" data-testid="profile-external-stage" data-stage="">외적단계 미설정</span>`;
  return `${extHtml}<span class="badge badge-int-stage" data-testid="profile-internal-stage" data-stage="${intStage === null || intStage === undefined ? '' : escAttr(String(intStage))}">내적단계 ${esc(intTxt)}</span>`;
}

function demoPad2(n) { return String(n).padStart(2, '0'); }
function demoStudentNames(count) {
  const sur = ['김', '이', '박', '최', '정', '강', '조', '윤', '장', '임', '한', '오', '서', '신', '권', '황', '안', '송', '전', '홍', '유', '고', '문', '양', '손', '배', '백', '허', '남', '심', '노', '하', '곽', '성', '차', '주', '우', '구', '원', '진', '민', '천', '방', '공', '현', '함', '염', '여', '추', '변', '탁', '편', '연', '어', '계', '반', '도', '국', '봉', '은', '명', '범', '설', '엄', '표', '위'];
  const g1 = ['하', '서', '지', '예', '시', '도', '준', '윤', '민', '수', '은', '채', '아', '유', '나', '다', '주', '연', '재', '현', '우', '건', '태', '성', '진', '휘', '람', '온', '결', '빈'];
  const g2 = ['은', '윤', '서', '아', '원', '린', '율', '찬', '성', '민', '준', '현', '우', '진', '영', '빈', '희', '호', '수', '경', '하', '연', '지', '결', '담', '솔', '온', '율', '나', '빈'];
  const out = [];
  const seen = new Set();
  let i = 0;
  while (out.length < count && i < 40000) {
    const block = Math.floor(i / sur.length);
    const nm = sur[i % sur.length] + g1[(i * 7 + block * 11) % g1.length] + g2[(i * 13 + block * 17) % g2.length];
    if (!seen.has(nm)) { seen.add(nm); out.push(nm); }
    i++;
  }
  return out;
}
function demoStageMapFor(targetStage, partial, prevOnly) {
  const out = {};
  STAGE_DEFS.forEach(def => {
    if (prevOnly) {
      if (def.stage < targetStage) def.items.forEach(it => { out[it.id] = true; });
    } else {
      if (def.stage < targetStage) def.items.forEach(it => { out[it.id] = true; });
      else if (def.stage === targetStage) def.items.slice(0, partial).forEach(it => { out[it.id] = true; });
    }
  });
  return out;
}
function demoFrontierFromChecked(checkedMap) {
  let frontier = 0;
  for (const def of STAGE_DEFS) {
    frontier = def.stage;
    if (!def.items.every(it => checkedMap[it.id])) break;
  }
  const def = STAGE_DEFS.find(x => x.stage === frontier) || STAGE_DEFS[0];
  return { stage: def.stage, title: def.title, items: def.items.map(it => ({ id: it.id, text: it.text, checked: !!checkedMap[it.id] })) };
}
function demoWordDateReport(stu, date, round, title, prevTitles, frontier, seedNum) {
  const goals = [
    { text: DEMO_WD_GOALS[seedNum % DEMO_WD_GOALS.length], done: seedNum % 3 !== 0 },
    { text: DEMO_WD_GOALS[(seedNum + 2) % DEMO_WD_GOALS.length], done: seedNum % 2 === 0 }
  ];
  const nextD = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)) + 7));
  const nextDate = `${nextD.getUTCFullYear()}-${demoPad2(nextD.getUTCMonth() + 1)}-${demoPad2(nextD.getUTCDate())}`;
  return {
    v: 1, name: stu.name,
    place: ['카페', '회관', '도서관'][seedNum % 3],
    situation: '주일 예배 잘 참석하고 있으며, 신앙에 대한 질문을 조금씩 나누기 시작함.',
    round, stage: frontier.stage, stage_title: frontier.title, stage_items: frontier.items,
    titles: prevTitles.concat([{ round, title }]),
    goals,
    content: DEMO_WD_CONTENTS[seedNum % DEMO_WD_CONTENTS.length],
    understanding: ['상', '중', '하'][seedNum % 3],
    reaction: DEMO_WD_REACTIONS[seedNum % DEMO_WD_REACTIONS.length],
    next_date: nextDate,
    notes: '회관에서 진행. 다음 모임 시간 약속 확인.'
  };
}
function expandDemoSeed(seed) {
  const d = seed;
  if (!d || d.demoExpanded || !Array.isArray(d.students) || !Array.isArray(d.grades) || !Array.isArray(d.departments)) return d;
  const totalTarget = d.grades.length * d.departments.length * DEMO_STUDENTS_PER_DEPT;
  if (d.students.length >= totalTarget && totalTarget > 0) { d.demoExpanded = true; return d; }
  const existingNames = new Set(d.students.map(s => s.name));
  const namePool = demoStudentNames(800).filter(n => !existingNames.has(n));
  const byGradeDept = {};
  d.students.forEach(s => {
    const key = `${s.grade}|${s.department}`;
    if (!byGradeDept[key]) byGradeDept[key] = [];
    byGradeDept[key].push(s);
  });
  const teacherByDept = {};
  (d.staff || []).forEach(m => {
    if (m.role === '교사' && m.grade && m.department) teacherByDept[`${m.grade}|${m.department}`] = m;
  });
  if (!Array.isArray(d.attendance)) d.attendance = [];
  if (!Array.isArray(d.dues)) d.dues = [];
  if (!Array.isArray(d.stageChecks)) d.stageChecks = [];
  if (!Array.isArray(d.teacherCalendar)) d.teacherCalendar = [];
  /* 기존 S01~S12(대표 학생)를 먼저 두고, 새로 생성한 588명을 학년·부서 순으로 뒤에 붙인다. */
  const ordered = d.students.slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  let nextId = 13, nameIdx = 0, attSeq = d.attendance.length + 1, duesSeq = d.dues.length + 1, calSeq = d.teacherCalendar.length + 1;
  d.grades.forEach((g, gi) => {
    d.departments.forEach((dep, di) => {
      const key = `${g}|${dep}`;
      const existing = byGradeDept[key] || [];
      const need = Math.max(0, DEMO_STUDENTS_PER_DEPT - existing.length);
      const teacher = teacherByDept[key] || { id: 'M07', name: '한지민' };
      const deptNo = gi * 10 + di;
      for (let k = 0; k < need; k++) {
        const seedNum = deptNo * 10 + k;
        const id = 'S' + String(nextId++);
        const nm = namePool[nameIdx++] || ('학생' + id);
        const birthYear = 2013 - gi;
        const mm = ((deptNo * 7 + k * 5 + 3) % 12) + 1;
        const dd = ((deptNo * 3 + k * 11 + 5) % 28) + 1;
        const club = d.clubs[(seedNum * 3 + gi + di) % d.clubs.length];
        const extTarget = DEMO_STAGE_TARGET_PATTERN[(k + di) % DEMO_STAGE_TARGET_PATTERN.length];
        const extPool = DEMO_EXT_STAGE_POOL[extTarget] || ['C'];
        const stu = { id, name: nm, grade: g, department: dep, birthdate: `${birthYear}-${demoPad2(mm)}-${demoPad2(dd)}`, club, photo_url: '', external_stage: extPool[(deptNo + k) % extPool.length] };
        DEMO_STUDENT_SCORE_KEYS.forEach((sk, j) => { stu[sk] = 2 + ((seedNum * 7 + j * 5 + di * 3) % 4); });
        stu.updated_at = `2026-12-19T06:${demoPad2(seedNum % 60)}:00.000Z`;
        stu.duties = [];
        stu.duty_history = [];
        ordered.push(stu);
        /* 출결 5회분 */
        DEMO_ATT_SERVICES.forEach((sv, si) => {
          const v = (seedNum * 13 + si * 17 + gi * 5) % 100;
          let status = '본예배', reason = '', memo = '';
          if (v >= 68 && v < 77) { status = '영상'; reason = '학업'; }
          else if (v >= 77 && v < 85) { status = '이외 교사 대체'; reason = seedNum % 2 === 0 ? '학업' : '타지'; memo = reason === '타지' ? '타 지역 방문' : ''; }
          else if (v >= 85 && v < 92) { status = '당일 회관 교사대체'; reason = seedNum % 2 === 0 ? '가정행사' : '병가'; memo = reason === '가정행사' ? '가족 행사' : ''; }
          else if (v >= 92 && v < 98) { status = '결석'; reason = ['병가', '장결', '학업'][seedNum % 3]; }
          d.attendance.push({
            id: 'A' + String(attSeq++).padStart(2, '0'), date: sv.date, service_type: sv.service, student_id: id, student_name: nm,
            grade: g, department: dep, status, reason, memo, recorded_by: teacher.name,
            updated_at: `${sv.date}T11:${demoPad2(30 + (seedNum % 25))}:00.000Z`
          });
        });
        /* 회비 2026-12 */
        const dv = (seedNum * 3 + di) % 100;
        const dStatus = dv < 62 ? '완납' : dv < 93 ? '미납' : '면제';
        d.dues.push({
          id: 'D' + String(duesSeq++).padStart(2, '0'), student_id: id, month: '2026-12',
          amount: dStatus === '면제' ? 0 : 10000, status: dStatus,
          paid_date: dStatus === '완납' ? (seedNum % 2 === 0 ? '2026-12-06' : '2026-12-13') : '',
          memo: dStatus === '면제' ? '형편상 면제' : '',
          updated_by: teacher.name, updated_at: `2026-12-${dStatus === '완납' && seedNum % 2 !== 0 ? '13' : '06'}T12:${demoPad2(seedNum % 60)}:00.000Z`
        });
        /* 0~8단계 성장 체크리스트: 2026-12 전원 + 일부는 2026-11 (상향 확인용) */
        const target = DEMO_STAGE_TARGET_PATTERN[(k + di) % DEMO_STAGE_TARGET_PATTERN.length];
        const targetDef = STAGE_DEFS.find(x => x.stage === target) || STAGE_DEFS[0];
        const full = k % 4 === 0;
        const partial = full ? targetDef.items.length : Math.min(targetDef.items.length - 1, (seedNum + k) % targetDef.items.length);
        const decChecked = demoStageMapFor(target, partial, false);
        d.stageChecks.push({ student_id: id, month: '2026-12', checked_items: decChecked, updated_at: `2026-12-20T10:${demoPad2(seedNum % 60)}:00.000Z`, updated_by: teacher.name });
        if (k % 3 === 0) {
          const prevTarget = Math.max(0, target - 1);
          const novChecked = demoStageMapFor(prevTarget, 0, false);
          STAGE_DEFS.find(x => x.stage === prevTarget).items.forEach(it => { novChecked[it.id] = true; });
          d.stageChecks.push({ student_id: id, month: '2026-11', checked_items: novChecked, updated_at: `2026-11-30T10:${demoPad2(seedNum % 60)}:00.000Z`, updated_by: teacher.name });
        }
        /* 말씀데이트 일정: 부서별 첫 2명(완료·양식 포함) — 첫 학생은 11월·12월 2회 */
        if (k < 2) {
          const frontier = demoFrontierFromChecked(decChecked);
          const mkEv = (dateYmd, round, title, prevTitles) => {
            const rep = demoWordDateReport(stu, dateYmd, round, title, prevTitles, frontier, seedNum + round);
            const startT = ['13:00', '15:00', '17:00', '19:00'][(seedNum + round) % 4];
            const endT = `${demoPad2(Number(startT.slice(0, 2)) + 1)}:00`;
            d.teacherCalendar.push({
              id: 'T' + String(calSeq++).padStart(2, '0'), teacher_id: teacher.id, teacher_name: teacher.name,
              date: dateYmd, start_time: startT, end_time: endT, type: '말씀데이트', title: `말씀데이트 — ${nm}`,
              student_ids: [id], student_names: [nm], memo: '', status: '완료', activity: rep.content,
              completed_at: `${dateYmd}T${demoPad2(Number(startT.slice(0, 2)) + 1)}:10:00.000Z`, updated_by: teacher.name, updated_at: `${dateYmd}T10:00:00.000Z`,
              word_date_report: JSON.stringify(rep)
            });
          };
          if (k === 0) {
            const novDate = `2026-11-${demoPad2(4 + ((di * 5 + gi * 2) % 22))}`;
            mkEv(novDate, 1, DEMO_WD_TITLES[0], []);
            const decDate = `2026-12-${demoPad2(3 + ((di * 3 + gi) % 16))}`;
            mkEv(decDate, 2, DEMO_WD_TITLES[1], [{ round: 1, title: DEMO_WD_TITLES[0] }]);
          } else {
            const decDate = `2026-12-${demoPad2(4 + ((di * 4 + gi + 5) % 16))}`;
            mkEv(decDate, 1, DEMO_WD_TITLES[0], []);
          }
        }
      }
    });
  });
  d.students = ordered;
  d.demoExpanded = true;
  return d;
}
function buildDemoSeedData() {
  const d = deepClone(DEMO_SEED);
  d.seedVersion = DEMO_SEED_VERSION;
  d.role_defs = normalizeRoleDefs(d.role_defs);
  (d.staff || []).forEach(s => {
    if (s.can_manage_rooms === undefined) s.can_manage_rooms = isAdminRole(s.role, d.role_defs);
    if (s.can_manage_culture === undefined) s.can_manage_culture = isAdminRole(s.role, d.role_defs);
  });
  (d.students || []).forEach(s => {
    if (!s.external_stage) s.external_stage = DEMO_BASE_EXTERNAL_STAGES[s.id] || '';
    /* 사명자(사명 1개 이상)는 외적 단계 A로 일치시킨다 */
    if (normalizeDutyList(s.duties || []).length) s.external_stage = 'A';
  });
  const out = expandDemoSeed(d);
  applyYearDemoHistory(out);
  return out;
}

/* =========================================================
   2-2. 1년치 데이터 (2026-01-01 ~ 2026-12-27 · v8)
   - 600명 전원: 주일·수요 출결(103회 × 600 = 61,800건), 회비(1~12월 7,200건),
     내적 성장 체크리스트(월별 7,200건), 교사 캘린더 활동(연 7천여 건)
   - 1Q 출발 → 2Q 소폭 상승 → 3Q 여름 소폭 변동 → 4Q 상승의 계절성과
     학년별 차이(출석률 · 회비 납부율 · 사역 활동 건수 · 두 달 연속 미만남)를 결정적으로 설계
   - 모두 결정적(seedless) 생성 — 같은 시드는 같은 결과
   ========================================================= */
function demoHash01(n) {
  let x = (Number(n) | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}
function demoServiceDatesInRange(startYmd, endYmd) {
  const out = [];
  const s = parseYmd(startYmd), e = parseYmd(endYmd);
  if (!s || !e) return out;
  const d = new Date(s.getFullYear(), s.getMonth(), s.getDate());
  while (d <= e) {
    const dow = d.getDay();
    if (dow === 0 || dow === 3) out.push({ date: ymdOf(d), service_type: dow === 0 ? '주일' : '수요' });
    d.setDate(d.getDate() + 1);
  }
  return out;
}
function demoExtLevel(ext) {
  const c = normalizeExternalStage(ext);
  if (c === 'A') return 1.0;
  if (c === 'B') return 0.8;
  if (c === 'C') return 0.6;
  if (c === 'D-1' || c === 'D-2') return 0.45;
  if (c === 'E') return 0.3;
  if (c === 'F' || c === 'G') return 0.1;
  return 0.5;
}
/* 월별 계수 — 1Q 출발 → 2Q 소폭 상승 → 3Q(여름) 소폭 변동 → 4Q 상승 */
const DEMO_MONTH_TREND = { 1: -0.050, 2: -0.030, 3: -0.015, 4: 0.000, 5: 0.020, 6: 0.030, 7: 0.010, 8: -0.005, 9: 0.020, 10: 0.035, 11: 0.055, 12: 0.075 };
const DEMO_DUES_MONTH_OFFSET = { '2026-01': -0.050, '2026-02': -0.025, '2026-03': -0.010, '2026-04': 0.005, '2026-05': 0.020, '2026-06': 0.030, '2026-07': 0.000, '2026-08': 0.010, '2026-09': 0.025, '2026-10': 0.040, '2026-11': 0.055, '2026-12': 0.070 };
const DEMO_ACT_MONTH = { 1: 0.70, 2: 0.76, 3: 0.84, 4: 0.92, 5: 0.98, 6: 1.03, 7: 0.90, 8: 0.80, 9: 0.93, 10: 1.05, 11: 1.16, 12: 1.30 };
/* 학년별 특성 — 출석률(+p) · 회비 납부율(+p) · 사역 활동 배수 · 두 달 연속 미만남 비율
   중1~고3이 서로 다른 흐름을 보이도록 자연스러운 차이를 둔다. */
const DEMO_GRADE_PROFILE = {
  '중1': { att: 0.030, dues: 0.065, act: 1.12, inactive: 0.080 },
  '중2': { att: 0.010, dues: 0.030, act: 1.02, inactive: 0.100 },
  '중3': { att: -0.012, dues: -0.010, act: 0.94, inactive: 0.120 },
  '고1': { att: 0.022, dues: 0.045, act: 1.06, inactive: 0.090 },
  '고2': { att: -0.015, dues: -0.035, act: 0.90, inactive: 0.140 },
  '고3': { att: -0.040, dues: -0.085, act: 0.80, inactive: 0.190 }
};
const DEMO_GRADE_PROFILE_DEFAULT = { att: 0, dues: 0, act: 1, inactive: 0.12 };
function demoGradeProfile(grade) { return DEMO_GRADE_PROFILE[grade] || DEMO_GRADE_PROFILE_DEFAULT; }
const DEMO_REASON_MEMOS = { '병가': '감기 몸살', '타지': '타 지역 방문', '가정행사': '가족 행사', '유약': '몸이 좋지 않음', '학업': '시험 기간', '장결': '장기 결석', '선입교': '선행 입교 프로그램' };
const DEMO_MONTHS_12 = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
function demoPickWeighted(weights, t) {
  let acc = 0;
  for (let i = 0; i < weights.length; i++) { acc += weights[i]; if (t < acc) return i; }
  return weights.length - 1;
}
function demoTeacherForDept(d, grade, dept) {
  const list = (d.staff || []).filter(m => m.role === '교사' && m.grade === grade && m.department === dept);
  if (list.length) return list[0];
  return { id: 'M07', name: '한지민' };
}
function demoDateInMonth(month, daySeed) {
  return `${month}-${demoPad2(1 + (daySeed % 27))}`;
}
function demoMonthSundays(month) {
  return demoServiceDatesInRange(`${month}-01`, `${month}-31`).filter(x => x.service_type === '주일').map(x => x.date);
}

function applyYearDemoHistory(d) {
  const students = d.students || [];
  const services = demoServiceDatesInRange(DEMO_DATA_START, DEMO_DATA_END);
  const att = [];
  let attSeq = 1;
  /* ---------- 1) 출결: 600명 × 주일·수요 전체(103회) ---------- */
  const weekNoise = {};
  for (let i = 0; i < services.length; i++) {
    const wk = Math.floor(i / 2);
    weekNoise[wk] = (demoHash01(wk * 7919 + 131) - 0.5) * 0.055;
  }
  const statusRest = ['영상', '이외 교사 대체', '당일 회관 교사대체', '결석'];
  const restWeights = [0.30, 0.24, 0.22, 0.24];
  const reasonWeights = [0.20, 0.16, 0.12, 0.10, 0.20, 0.10, 0.12];
  students.forEach((stu, i) => {
    const level = demoExtLevel(stu.external_stage);
    const gprof = demoGradeProfile(stu.grade);
    const stuBias = (demoHash01(i * 15485863 + 97) - 0.5) * 0.10;
    const teacher = demoTeacherForDept(d, stu.grade, stu.department);
    services.forEach((sv, si) => {
      const month = Number(sv.date.slice(5, 7));
      const svcOff = sv.service_type === '주일' ? 0.085 : -0.035;
      const wkNoise = weekNoise[Math.floor(si / 2)] || 0;
      const recNoise = (demoHash01(i * 104729 + si * 15485863 + 17) - 0.5) * 0.12;
      let p = 0.42 + 0.30 * level + svcOff + (DEMO_MONTH_TREND[month] || 0) + gprof.att + wkNoise + stuBias + recNoise;
      p = Math.max(0.04, Math.min(0.96, p));
      const v = demoHash01(i * 73856093 + si * 19349663 + 3);
      let status = '본예배', reason = '', memo = '';
      if (v >= p) {
        const r = (v - p) / Math.max(0.01, 1 - p);
        status = statusRest[demoPickWeighted(restWeights, Math.min(0.999, r))];
        const rt = demoHash01(i * 83492791 + si * 51539607 + 29);
        reason = ATT_REASONS[demoPickWeighted(reasonWeights, rt)];
        if (demoHash01(i * 2654435761 + si * 40503 + 7) < 0.32) memo = DEMO_REASON_MEMOS[reason] || '';
      }
      att.push({
        id: 'A' + String(attSeq).padStart(5, '0'),
        date: sv.date, service_type: sv.service_type, student_id: stu.id, student_name: stu.name,
        grade: stu.grade, department: stu.department, status, reason, memo,
        recorded_by: teacher.name, updated_at: `${sv.date}T11:00:00.000Z`
      });
      attSeq += 1;
    });
  });
  d.attendance = att;

  /* ---------- 2) 회비: 2026-01 ~ 2026-12 월 10,000원 ---------- */
  const dues = [];
  let duesSeq = 1;
  students.forEach((stu, i) => {
    const level = demoExtLevel(stu.external_stage);
    const gprof = demoGradeProfile(stu.grade);
    const teacher = demoTeacherForDept(d, stu.grade, stu.department);
    DEMO_MONTHS_12.forEach((month, mi) => {
      const hv = demoHash01(i * 19349663 + mi * 83492791 + 41);
      let status = '완납';
      let pp = 0.56 + 0.26 * level + (DEMO_DUES_MONTH_OFFSET[month] || 0) + gprof.dues + (demoHash01(i * 7919 + 11) - 0.5) * 0.12;
      pp = Math.max(0.1, Math.min(0.95, pp));
      if (hv >= pp + 0.035) status = '미납';
      else if (hv >= pp) status = '면제';
      const sundays = demoMonthSundays(month);
      let paidDate = '';
      if (status === '완납') {
        const idx = (i + mi) % Math.max(1, Math.min(2, sundays.length - 1));
        paidDate = sundays[idx] || `${month}-10`;
      }
      const amt = status === '면제' ? 0 : DUES_DEFAULT_AMOUNT;
      dues.push({
        id: 'D' + String(duesSeq).padStart(5, '0'), student_id: stu.id, month, amount: amt, status,
        paid_date: paidDate, memo: status === '면제' ? '형편상 면제' : '',
        updated_by: teacher.name, updated_at: `${paidDate || `${month}-06`}T12:00:00.000Z`
      });
      duesSeq += 1;
    });
  });
  d.dues = dues;

  /* ---------- 3) 내적 성장 체크리스트: 2026-01 ~ 2026-12 월별 ---------- */
  const stageChecks = [];
  students.forEach((stu, i) => {
    const level = demoExtLevel(stu.external_stage);
    const teacher = demoTeacherForDept(d, stu.grade, stu.department);
    const baseFinal = level >= 1 ? 6 : level >= 0.8 ? 5 : level >= 0.6 ? 4 : level >= 0.4 ? 3 : level >= 0.25 ? 2 : 1;
    const finalStage = Math.max(0, Math.min(STAGE_MAX, baseFinal + ((demoHash01(i * 40503 + 9) < 0.35) ? 1 : 0) - ((demoHash01(i * 40503 + 19) < 0.25) ? 1 : 0)));
    const span = 1 + (demoHash01(i * 7919 + 3) < 0.55 ? 1 : 0);
    const startStage = Math.max(0, finalStage - span);
    DEMO_MONTHS_12.forEach((month, mi) => {
      const f = mi / (DEMO_MONTHS_12.length - 1);
      const lv = startStage + (finalStage - startStage) * f;
      const achieved = Math.floor(lv + 1e-9);
      const frac = lv - achieved;
      const trueMap = {};
      STAGE_DEFS.forEach(def => { if (def.stage <= achieved) def.items.forEach(it => { trueMap[it.id] = true; }); });
      const nextDef = STAGE_DEFS.find(x => x.stage === achieved + 1);
      if (nextDef && frac > 0.05) {
        const k = Math.min(nextDef.items.length - 1, Math.floor(frac * nextDef.items.length));
        nextDef.items.slice(0, k).forEach(it => { trueMap[it.id] = true; });
      }
      stageChecks.push({
        student_id: stu.id, month, checked_items: trueMap,
        updated_at: `${month}-${mi === 11 ? '20' : '28'}T10:00:00.000Z`, updated_by: teacher.name
      });
    });
  });
  d.stageChecks = stageChecks;

  /* ---------- 4) 교사 캘린더: 말씀데이트·심방·상담·행사·자기개발·개인업무·기타 ---------- */
  const calendar = [];
  let calSeq = 1;
  const times = ['10:00', '13:00', '15:00', '17:00', '19:00'];
  const wdRound = {};
  const wdTitles = {};
  const mkEv = (o) => {
    const st = o.start_time || times[calSeq % times.length];
    const sh = Number(st.slice(0, 2));
    const endT = `${demoPad2(Math.min(23, sh + 1))}:${st.slice(3)}`;
    const done = o.status === '완료';
    const ev = {
      id: 'T' + String(calSeq).padStart(5, '0'),
      teacher_id: o.teacher.id, teacher_name: o.teacher.name, date: o.date, start_time: st, end_time: endT,
      type: o.type, title: o.title, student_ids: o.student_ids || [], student_names: o.student_names || [],
      memo: o.memo || '', status: done ? '완료' : '예정', activity: o.activity || '',
      completed_at: done ? `${o.date}T${demoPad2(Math.min(23, sh + 1))}:10:00.000Z` : '',
      updated_by: o.teacher.name, updated_at: `${o.date}T08:00:00.000Z`,
      is_shared: o.is_shared === true
    };
    if (o.wdRep) ev.word_date_report = JSON.stringify(o.wdRep);
    calendar.push(ev);
    calSeq += 1;
  };
  const depts = [];
  (d.grades || []).forEach((g, gi) => (d.departments || []).forEach((dep, di) => depts.push({ grade: g, dept: dep, gi, di })));
  const byDept = {};
  students.forEach(s => { const key = `${s.grade}|${s.department}`; (byDept[key] = byDept[key] || []).push(s); });
  /* 두 달 연속 미만남 주의 학생이 현실적으로 생기도록, 학년별 비율만큼은 최근 만남 대상에서 제외되는 '잠잠한' 학생으로 둔다 */
  const activeFlag = new Map();
  students.forEach((s, i) => activeFlag.set(s.id, demoHash01(i * 3571 + 23) >= demoGradeProfile(s.grade).inactive));
  depts.forEach((unit, deptNo) => {
    const teacher = demoTeacherForDept(d, unit.grade, unit.dept);
    const gprof = demoGradeProfile(unit.grade);
    const list = (byDept[`${unit.grade}|${unit.dept}`] || []).slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
    if (!list.length) return;
    const activeList = list.filter(s => activeFlag.get(s.id));
    const pickFrom = activeList.length >= 5 ? activeList : list;
    const pickStu = rawIdx => {
      const len = pickFrom.length;
      for (let t = 0; t < len; t++) { const s = pickFrom[(((rawIdx + t) % len) + len) % len]; if (activeFlag.get(s.id) || pickFrom === list) return s; }
      return pickFrom[rawIdx % len];
    };
    /* 말씀데이트·심방 대상은 커서로 활성 학생을 고루 순환해, 두 달 연속 미만남이 '잠잠한' 학생에게만 생기게 한다 */
    let meetCursor = deptNo % 5;
    const pickMeetStu = () => { const s = pickStu(meetCursor); meetCursor += 1; return s; };
    DEMO_MONTHS_12.forEach((month, mi) => {
      /* 활동 강도: 1Q 출발 → 2Q 상승 → 3Q 여름 소폭 변동 → 4Q 상승 (부서별 ±10% 변동, 학년별 배수) */
      const monthNo = Number(month.slice(5, 7));
      const actFactor = (DEMO_ACT_MONTH[monthNo] || 1) * gprof.act;
      const jitter = 0.9 + 0.2 * demoHash01(deptNo * 97 + mi * 131 + 7);
      const nWd = Math.max(1, Math.min(6, Math.round(4 * actFactor * jitter)));
      const nVisit = Math.max(1, Math.min(4, Math.round(2 * actFactor * jitter)));
      const nCounsel = Math.max(1, Math.min(4, Math.round(1.6 * actFactor * jitter)));
      /* 말씀데이트 (완료) */
      for (let j = 0; j < nWd; j++) {
        const stu = pickMeetStu();
        if (!stu) continue;
        const day = demoDateInMonth(month, deptNo * 5 + mi * 7 + j * 3 + 2);
        const round = (wdRound[stu.id] || 0) + 1;
        const prevTitles = wdTitles[stu.id] || [];
        const title = DEMO_WD_TITLES[(round - 1) % DEMO_WD_TITLES.length];
        let wdRep = null;
        if ((deptNo * 7 + mi * 3 + j) % 8 === 0) {
          const decChecked = stageChecks.find(r => r.student_id === stu.id && r.month === '2026-12');
          const frontier = demoFrontierFromChecked(decChecked ? decChecked.checked_items : {});
          wdRep = demoWordDateReport(stu, day, round, title, prevTitles, frontier, deptNo + mi + j + round);
          wdTitles[stu.id] = prevTitles.concat([{ round, title }]);
        }
        wdRound[stu.id] = round;
        mkEv({ teacher, date: day, type: '말씀데이트', title: `말씀데이트 — ${stu.name}`, student_ids: [stu.id], student_names: [stu.name],
          status: '완료', activity: '말씀 나눔 · 목표 점검 및 다음 모임 약속', wdRep });
      }
      /* 심방 (완료) */
      for (let j = 0; j < nVisit; j++) {
        const stu = pickMeetStu();
        if (!stu) continue;
        const day = demoDateInMonth(month, deptNo * 3 + mi * 5 + j * 11 + 6);
        mkEv({ teacher, date: day, type: '심방', title: `심방 — ${stu.name}`, student_ids: [stu.id], student_names: [stu.name],
          status: '완료', activity: '가정 방문 · 안부 확인 및 말씀 나눔' });
      }
      /* 상담 (완료) */
      for (let j = 0; j < nCounsel; j++) {
        const stu = pickStu(mi * 3 + 7 + j);
        if (!stu) continue;
        const day = demoDateInMonth(month, deptNo * 11 + mi * 2 + j * 13 + 9);
        mkEv({ teacher, date: day, type: '상담', title: `상담 — ${stu.name}`, student_ids: [stu.id], student_names: [stu.name],
          status: '완료', activity: '학교 생활·신앙 고민 상담' });
      }
      /* 개인업무(월 1회) · 자기개발(격월) · 기타(격월) */
      const isDec = mi === 11;
      mkEv({ teacher, date: isDec ? '2026-12-30' : demoDateInMonth(month, deptNo + mi * 4 + 14), type: '개인업무', title: '개인업무 — 주간 보고 정리',
        status: isDec ? '예정' : '완료', activity: isDec ? '' : '주간 보고 · 출결 정리' });
      if (mi % 2 === 0) mkEv({ teacher, date: demoDateInMonth(month, deptNo * 7 + mi + 18), type: '자기개발', title: '자기개발 — 말씀 묵상', status: '완료', activity: '말씀 묵상 · 교사 훈련' });
      if (mi % 2 === 1) mkEv({ teacher, date: demoDateInMonth(month, deptNo * 13 + mi + 21), type: '기타', title: '기타 — 부서 분반 준비', status: '완료', activity: '분반 자료 준비' });
    });
    /* 이번 주(2026-12-28~2027-01-03) 예정 일정 */
    const nextStu = pickStu(11 * 3 + 4);
    if (nextStu) {
      mkEv({ teacher, date: deptNo % 2 === 0 ? '2026-12-30' : '2026-12-31', type: '말씀데이트', title: `말씀데이트 — ${nextStu.name}`, student_ids: [nextStu.id], student_names: [nextStu.name], status: '예정' });
    }
    if (deptNo % 2 === 0) {
      const vs = pickStu(11 * 2 + 7);
      mkEv({ teacher, date: '2026-12-31', type: '심방', title: `심방 — ${vs.name}`, student_ids: [vs.id], student_names: [vs.name], status: '예정' });
    }
    if (deptNo % 3 === 0) {
      const cs = pickStu(11 * 3 + 8);
      mkEv({ teacher, date: '2027-01-02', type: '상담', title: `상담 — ${cs.name}`, student_ids: [cs.id], student_names: [cs.name], status: '예정' });
    }
  });
  /* 전체 공지 · 행사 (총무 / 서무) — 월 1~2건 */
  const gm = (d.staff || []).find(m => !isAdminRole(m.role, d.role_defs) && roleTierOf(m.role, d.role_defs) === 2) || (d.staff || [])[0] || { id: 'M04', name: '최민수' };
  const adm = (d.staff || []).find(m => isAdminRole(m.role, d.role_defs)) || gm;
  DEMO_MONTHS_12.forEach((month, mi) => {
    const sundays = demoMonthSundays(month);
    const sun = sundays[Math.min(1, sundays.length - 1)] || `${month}-14`;
    const mm = Number(month.slice(5, 7));
    mkEv({ teacher: gm, date: sun, type: '행사', title: `${mm}월 학생회 행사`, status: mi === 11 ? '예정' : '완료', is_shared: true,
      activity: mi === 11 ? '' : '학생회 월간 행사 진행', memo: '전체 교사 공유' });
    mkEv({ teacher: adm, date: `${month}-05`, type: '기타', title: `${mm}월 전체 공지`, status: '완료', is_shared: true, activity: '월간 공지 전달', memo: '전체 교사 공유' });
    if (mi % 2 === 0) mkEv({ teacher: adm, date: `${month}-19`, type: '기타', title: `${mm}월 중간 공지`, status: '완료', is_shared: true, activity: '월간 공지 전달', memo: '전체 교사 공유' });
  });
  mkEv({ teacher: gm, date: '2027-01-02', type: '행사', title: '신년 학생회 행사', status: '예정', is_shared: true, memo: '전체 교사 공유' });
  d.teacherCalendar = calendar;
  return d;
}

const ICONS = {
  org: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  students: '<path d="M22 10 12 5 2 10l10 5 10-5Z"/><path d="M6 12.5V17c3 2.5 9 2.5 12 0v-4.5"/><path d="M22 10v6"/>',
  admin: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  edit: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  trash: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6M14 11v6"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  school: '<path d="M3 21h18M5 21V8l7-4 7 4v13"/><path d="M9 21v-5h6v5"/><path d="M9 11h.01M15 11h.01"/>',
  cake: '<path d="M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8"/><path d="M4 16s.5-1 2-1 2 2 4 2 2-2 4-2 2 2 4 2 2-1 2-1"/><path d="M2 21h20M7 8v3M12 8v3M17 8v3M7 4h.01M12 4h.01M17 4h.01"/>',
  phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
  club: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
  camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
  checkSquare: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="m9 12 2 2 4-4"/>',
  wallet: '<path d="M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5"/><path d="M16 13h2"/>',
  calendar: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  door: '<path d="M13 4h3a2 2 0 0 1 2 2v14M2 20h20M6 20V6a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v14"/><circle cx="11" cy="12" r=".5"/>',
  megaphone: '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  trendUp: '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
  listCheck: '<line x1="10" x2="21" y1="6" y2="6"/><line x1="10" x2="21" y1="12" y2="12"/><line x1="10" x2="21" y1="18" y2="18"/><polyline points="3 6 4 7 6 5"/><polyline points="3 12 4 13 6 11"/><polyline points="3 18 4 19 6 17"/>',
  home: '<path d="m3 10 9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M9 22V12h6v10"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  sort: '<path d="m3 16 4 4 4-4"/><path d="M7 20V4"/><path d="m21 8-4-4-4 4"/><path d="M17 4v16"/>',
  menu: '<line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="18" y2="18"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  book: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/>'
};

function icon(name, size = 18, cls = '') {
  return `<svg class="ico ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

/* =========================================================
   2. 유틸리티
   ========================================================= */
const $ = (sel, root = document) => root.querySelector(sel);

function esc(v) {
  return String(v === null || v === undefined ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
const escAttr = esc;

function deepClone(o) { return JSON.parse(JSON.stringify(o)); }

function fail(code, message) {
  const err = new Error(message || '요청을 처리하지 못했습니다.');
  err.code = code || 'error';
  throw err;
}

function genId(prefix) {
  return prefix + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 46656).toString(36).toUpperCase().padStart(3, '0');
}

function nowISO() { return new Date().toISOString(); }

function num(v, fallback = 3) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(5, Math.max(1, Math.round(n)));
}
function avgInternal(s) {
  const vals = INTERNAL_ITEMS.map(it => num(s[it.key]));
  return vals.reduce((a, b) => a + b, 0) / INTERNAL_ITEMS.length;
}
function avgExternal(s) {
  const vals = EXTERNAL_ITEMS.map(it => num(s[it.key]));
  return vals.reduce((a, b) => a + b, 0) / EXTERNAL_ITEMS.length;
}

function formatDateTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ---------- 동적 직책(role_defs) 공용 헬퍼 ---------- */
let __roleDefsOverride = null;
function roleStyleForTier(tier) { return ROLE_TIER_STYLES[Number(tier)] || 'teacher'; }
function normalizeRoleDefs(list) {
  const src = Array.isArray(list) && list.length ? list : DEFAULT_ROLE_DEFS;
  const out = [];
  src.forEach((r, i) => {
    if (!r || typeof r !== 'object') return;
    const name = String(r.name || '').trim();
    if (!name) return;
    if (out.some(x => x.name === name)) return;
    let tier = Math.round(Number(r.tier));
    if (!Number.isFinite(tier) || tier < 1 || tier > 5) tier = 5;
    const id = String(r.id || '').trim() || `role_${i + 1}`;
    const style = String(r.style || '').trim() || roleStyleForTier(tier);
    const isClubTeacher = r.is_club_teacher === true || r.is_club_teacher === 'true' || r.is_club_teacher === 1 || style === 'club_teacher';
    out.push({ id, name, tier, style, is_admin: r.is_admin === true || r.is_admin === 'true' || r.is_admin === 1, is_club_teacher: isClubTeacher });
  });
  if (!out.length) return DEFAULT_ROLE_DEFS.map(r => ({ ...r }));
  return out;
}
function activeRoleDefs() {
  if (__roleDefsOverride) return __roleDefsOverride;
  const rd = state.org && state.org.role_defs;
  return Array.isArray(rd) && rd.length ? rd : DEFAULT_ROLE_DEFS;
}
function roleDefs() { return activeRoleDefs(); }
function roleDefsSorted(defs) {
  const list = (defs || roleDefs()).slice();
  const idx = new Map(list.map((d, i) => [d.id || d.name, i]));
  return list.sort((a, b) => (Number(a.tier) || 5) - (Number(b.tier) || 5) || ((idx.get(a.id || a.name) || 0) - (idx.get(b.id || b.name) || 0)));
}
function roleNames(defs) { return roleDefsSorted(defs).map(d => d.name); }
function findRoleDefExact(role, defs) {
  const n = String(role || '').trim();
  if (!n) return null;
  const list = defs || roleDefs();
  return list.find(d => d.name === n || d.id === n) || null;
}
function roleDefOf(role, defs) {
  const n = String(role || '').trim();
  if (!n) return null;
  const list = defs || roleDefs();
  const d = findRoleDefExact(n, list);
  if (d) return d;
  if (n === '심방과장') return list.find(x => x.id === 'counsel' || x.name === '상담과장') || null;
  return null;
}
function roleTierOf(role, defs) { const d = roleDefOf(role, defs); return d ? Number(d.tier) || 9 : 9; }
function roleClass(role, defs) {
  const d = roleDefOf(role, defs);
  if (d) return d.style || roleStyleForTier(d.tier);
  return (!defs && __roleDefsOverride) ? (__roleDefsOverride.find(x => x.name === role) || {}).style || 'teacher' : 'teacher';
}
function isManagerRole(role, defs) { const d = roleDefOf(role, defs); return !!d && Number(d.tier) <= 3; }
function isManagerUp(staff) { return !!staff && isManagerRole(staff.role); }
function isAdminRole(role, defs) { const d = roleDefOf(role, defs); return !!d && d.is_admin === true; }
function isAdmin(staff) { return !!staff && isAdminRole(staff.role); }
function isLeadTeacherRole(role, defs) { const d = roleDefOf(role, defs); return !!d && Number(d.tier) === 4; }
function isTeacherRole(role, defs) { const d = roleDefOf(role, defs); return !!d && Number(d.tier) === 5; }
function isClubTeacherRole(role, defs) { const d = roleDefOf(role, defs); return !!d && (d.is_club_teacher === true || d.style === 'club_teacher'); }
function roleTierLabel(tier, def) {
  if (def && (def.is_club_teacher === true || def.style === 'club_teacher')) return def.name || '동아리 교사';
  return ROLE_TIER_LABELS[Number(tier)] || `${tier}단계`;
}
function roleTiers() {
  const defs = roleDefsSorted();
  const namesOf = t => defs.filter(d => Number(d.tier) === t).map(d => d.name);
  const fallback = { 1: '부장', 2: '총무 · 서무', 3: '과장' };
  return [1, 2, 3].map(step => {
    const roles = namesOf(step);
    const title = roles.join(' · ') || fallback[step];
    const desc = step === 3 ? (roles.join(' · ') || ROLE_TIER_DESCS[3]) : ROLE_TIER_DESCS[step];
    return { step, tier: step, title, roles, desc };
  });
}
/* 메뉴별 관리 권한 위임 — 관리자(is_admin) 직책은 기본 보유, 그 외는 서무가 부여한 플래그로 결정 */
function canManageRooms(staff) { return !!staff && (isAdminRole(staff.role) || staff.can_manage_rooms === true); }
function canManageCulture(staff) { return !!staff && (isAdminRole(staff.role) || staff.can_manage_culture === true); }
function canDeleteStudents(staff) { return isManagerUp(staff); }
/* 전체 교사 공유 일정 등록 권한 — 부장·총무·서무(역할 구분 tier 1~2) */
function canShareCalendar(staff) { return !!staff && roleTierOf(staff.role) <= 2; }
/* 룸 신청 메뉴 노출 — 주교사 이상(tier<=4) 또는 룸 관리 권한을 위임받은 교사. 일반 교사·동아리 교사는 숨김 */
function canViewRoomsMenu(staff) { return !!staff && (!isTeacherRole(staff.role) || canManageRooms(staff)); }
/* 승인 관리 전용 탭: 서무 또는 룸/문화부 관리 권한을 하나 이상 위임받은 담당 관리자 */
function canAccessApprovals(staff) { return canManageRooms(staff) || canManageCulture(staff); }
/* 처리자 라벨 — 이름과 직책을 함께 표시 (예: 김은혜 (서무)) */
function staffRoleByName(name) {
  if (!name) return '';
  if (state.me && state.me.name === name) return state.me.role || '';
  const s = (state.staff || []).find(x => x.name === name);
  return s ? s.role : '';
}
function roleWithName(name, role) {
  const n = String(name || '').trim();
  if (!n) return '';
  const r = String(role || '').trim() || staffRoleByName(n);
  return r ? `${n} (${r})` : n;
}
function roomReviewLabel(b) {
  if (!b || (b.status !== '승인' && b.status !== '반려')) return '';
  const who = roleWithName(b.reviewed_by, b.reviewed_by_role);
  const parts = [b.status];
  if (who) parts.push(who);
  if (b.reviewed_at) parts.push(formatDateTime(b.reviewed_at));
  return parts.join(' · ');
}
function cultureReviewerLabel(c) {
  if (!c || !c.reviewed_by) return '';
  const who = roleWithName(c.reviewed_by, c.reviewed_by_role);
  return `${c.reviewed_status || c.status} · ${who}${c.reviewed_at ? ' · ' + formatDateTime(c.reviewed_at) : ''}`;
}
function historyByLabel(h) {
  const who = roleWithName(h && h.by, h && h.by_role);
  return `${who}${h && h.at ? ' · ' + formatDateTime(h.at) : ''}`;
}
/* 승인 관리 탭 배지: 내가 처리할 수 있는 대기 건수 (룸 승인 대기 + 문화부 신규/수정요청) */
function approvalPendingCounts() {
  const me = state.me;
  const rooms = canManageRooms(me) ? (state.roomBookings || []).filter(b => b.status === '대기').length : 0;
  const culture = canManageCulture(me) ? (state.cultureRequests || []).filter(c => c.status === '요청' || c.status === '수정요청').length : 0;
  return { rooms, culture, total: rooms + culture };
}

/* 교사 권한 범위 — grade+department가 모두 있으면 두 조건을 모두 만족하는 학생만.
 * grade가 비어 있는 레거시 교사만 department 기준을 유지한다. */
function teacherScopeMatches(staff, grade, department) {
  if (!staff || !staff.department || department !== staff.department) return false;
  if (staff.grade) return grade === staff.grade;
  return true;
}
function canViewStudent(staff, s) {
  if (!staff || !s) return false;
  if (isManagerUp(staff)) return true;
  if (isLeadTeacherRole(staff.role)) return !!staff.grade && s.grade === staff.grade;
  if (isTeacherRole(staff.role)) {
    /* 동아리 담당(club) 교사 — 학년·부서와 무관하게 같은 동아리 학생을 합집합으로 허용 */
    if (staff.club && s.club && staff.club === s.club) return true;
    return teacherScopeMatches(staff, s.grade, s.department);
  }
  return false;
}

function sortStaff(a, b, defs) {
  return roleTierOf(a.role, defs) - roleTierOf(b.role, defs) || (Number(a.sort) || 0) - (Number(b.sort) || 0) || String(a.name).localeCompare(String(b.name), 'ko');
}

function staffScopeInfo(s) {
  if (isManagerRole(s.role)) return { scope: '전체 학생 열람·관리', type: 'all', value: '' };
  if (isLeadTeacherRole(s.role)) return { scope: s.grade ? `${s.grade} 담당` : '담당 학년 미지정', type: 'grade', value: s.grade || '' };
  if (isTeacherRole(s.role)) {
    const parts = [];
    if (s.department) parts.push(`${s.grade ? s.grade + ' ' : ''}${s.department} 담당`);
    else if (s.grade) parts.push(`${s.grade} 담당`);
    if (s.club) parts.push(`${s.club} 담당`);
    if (!parts.length) parts.push(isClubTeacherRole(s.role) ? '담당 동아리 미지정' : '담당 부서 미지정');
    return { scope: parts.join(' · '), type: s.department ? 'dept' : (s.club ? 'club' : 'dept'), value: s.department || s.club || '', grade: s.grade || '', club: s.club || '' };
  }
  return { scope: '', type: 'none', value: '' };
}

function isStaffInViewerScope(me, staff) {
  if (!me || !staff) return false;
  if (staff.id === me.id) return true;
  if (isManagerUp(me)) return true;
  /* 주교사는 자기 학년의 주교사·교사(산하 교사 브랜치)를 같은 범위로 본다 */
  if (isLeadTeacherRole(me.role)) return !!me.grade && (isLeadTeacherRole(staff.role) || isTeacherRole(staff.role)) && staff.grade === me.grade;
  if (isTeacherRole(me.role)) {
    const sameDept = isTeacherRole(staff.role) && staff.department === me.department && (!me.grade || staff.grade === me.grade);
    const sameClub = !!me.club && staff.club === me.club;
    return sameDept || sameClub;
  }
  return false;
}

/* 프로필 사진·이니셜 아바타 UI는 제거됨 (photo_url 데이터·uploadPhoto API는 기존 시트 호환용으로 유지) */

/* =========================================================
   3. 상태
   ========================================================= */
const state = {
  mode: 'demo',
  token: null,
  me: null,
  org: { grades: [], departments: [], grade_departments: {}, role_defs: DEFAULT_ROLE_DEFS.map(r => ({ ...r })) },
  staff: [],
  students: [],
  attendance: [],
  view: 'gate',
  gatePassed: false,
  gateToken: null,
  listCtx: null,
  filters: { q: '', grade: '', dept: '', ext: '', int: '', duty: false },
  currentStudentId: null,
  currentStaffId: null,
  currentDept: '',
  currentGrade: '',
  editing: false,
  draft: null,
  pendingPhoto: null,
  adminTab: 'org',
  orgEditing: null,
  orgDeptGrade: '',   /* 관리 → 학년별 부서 관리에서 선택한 학년 탭 */
  /* 출결 / 회비 학년·부서 필터 (학년을 고르면 부서 목록이 그 학년 grade_departments로 좁혀짐) */
  attGrade: '', attDept: '',
  duesGrade: '', duesDept: '',
  orgZoom: 'fit',   /* 모바일 조직도: fit(한눈에 보기) | zoom(확대 보기) */
  orgGradeFilter: '',   /* 조직도 학년 빠른 필터: '' 전체 | 학년명 | '__club__' 동아리부 */
  /* 서무 전용 — 학생 일괄 진급·조직 배치 */
  placement: defaultPlacementState(),
  /* 이전 학년 기록 아카이브 · 학기 중 이동 이력 */
  archives: [],
  archiveOpen: {},
  /* 학생 프로필 아코디언 열림 상태: { [studentId]: { duty, stages, attendance, dues, activity, archive } } */
  profileOpen: {},
  /* 조직 배치 예약 (서무 전용) */
  scheduledPlacements: [],
  /* 출결 */
  attDate: '',
  attService: '수요',
  attPeriod: 'month',
  attProfilePeriod: {},
  attModal: null,
  attSaving: false,
  attAnchor: null,   /* 테스트/디버깅용 기준일 고정 (null이면 오늘 날짜 사용) */
  /* 회비 관리 */
  dues: [],
  duesMonth: '',
  /* 600명 목록 페이지 상태 */
  listPage: 1,
  attPage: 1,
  duesPage: 1,
  stagePage: 1,
  stageMissedPage: 1,
  placementPage: 1,
  /* 교사 캘린더 */
  calendar: [],
  calMode: 'month',          /* 'month' | 'week' | 'report' */
  calAnchor: '',             /* 달력 기준일 (YYYY-MM-DD) */
  calReportAnchor: '',       /* 주간보고서 기준일 (그 주의 날짜) */
  calRepMode: '',            /* 주간보고서 보기: ''(기본) | 'grade' 학년 취합 | 'teacher' 개별 교사 */
  calRepGrade: '',           /* 관리자용 주간보고서 선택 학년 */
  calRepTeacherId: '',       /* 개별 교사 보기 선택 교사 id */
  calModal: null,
  calSelectedIds: [],        /* 일정 모달 대상 학생 선택 (필터를 바꿔도 선택 유지) */
  calStudentFilter: { grade: '', dept: '', q: '' },
  calWordDraft: null,        /* 말씀데이트 작성 양식 작업본 */
  /* 0~8단계 성장 체크리스트 · 만남 자동 집계 */
  stageChecks: [],
  stageMonth: '',            /* 학생 프로필 체크리스트 선택 월 (YYYY-MM) */
  stageCollapsed: {},        /* 단계 접기 상태 키: `${studentId}:${stage}` */
  stageAnchor: '',           /* 성장 추이 기준 월 (YYYY-MM) */
  stageMissedOpen: false,    /* 성장 추이 두 달 연속 미만남 접힘 상태 */
  stageGrade: '', stageDept: '', stageQ: '',
  stageTrendStudentId: '',   /* 성장 추이 그래프 선택 학생 */
  /* 룸 신청 · 문화부 협조 */
  rooms: [],
  roomBookings: [],
  roomDate: '',
  roomBookingEditId: null,   /* 내 대기 신청 수정 중인 id (룸 신청 탭) */
  roomHistoryFilter: '',     /* 승인 관리: 최근 룸 처리 내역 필터 ('' 전체 | '승인' | '반려') */
  cultureRequests: [],
  cultureFilter: '',
  cultureApprovalFilter: '', /* 승인 관리: 문화부 상태 필터 */
  cultureModal: null,
  /* 캘린더 검색·필터 (과장 이상은 기본 보기에서 내 일정+전체 공지만 보여 주고, 필터 시 전 학년 조회) */
  calFilter: { grade: '', dept: '', teacher: '', q: '' },
  /* 보고서 기간 퀵 탭: 'week' | 'month' | 'quarter' | 'year' */
  calRepPeriod: 'week',
  /* v9: ☰ 왼쪽 슬라이드 드로어 · 상단 글로벌 학생 검색 · 홈 대시보드 */
  drawerOpen: false,
  globalSearchQ: '',
  homeDept: '',            /* 홈 부서 필터 (과장 이상: '' 전체 | 부서명) */
  homeGrade: '',           /* 홈 학년 필터 (과장 이상: '' 전체 | 학년명) — 학년별 출석 목표선에 함께 반영 */
  homeWeekAnchor: '',      /* 홈 주간 기준일 ('' 이면 최근 기록 주로 자동) */
  homeTrendPeriod: '8w',   /* 출석률 추이: '8w' 최근 8주 | '12m' 최근 12개월 | 'quarter' 분기별 1Q~4Q */
  attTargets: null         /* 주일·수요 출석 목표 { show, sunday, wednesday, byGrade } — localStorage 전용 키에서 로드 */
};

/* =========================================================
   3-1. 학년별 부서(grade_departments) 공용 헬퍼
   ========================================================= */
/* ---------- 이름 자연 정렬 (v8s1) ----------
 * 학년: 학교급(유치 → 초 → 중 → 고 → 기타) → 숫자 오름차순 → 접미사(A/B/C…) 순.
 *   ['중1','중2','중3','고1','고2A','고3A','고2B','고3B'] → ['중1','중2','중3','고1','고2A','고2B','고3A','고3B']
 * 부서·동아리: 숫자 자연 정렬 ('1부' < '2부' < … < '9부' < '10부' < '11부') */
function naturalNameCompare(a, b) {
  const sa = String(a === null || a === undefined ? '' : a);
  const sb = String(b === null || b === undefined ? '' : b);
  return sa.localeCompare(sb, 'ko', { numeric: true, sensitivity: 'base' });
}
function gradeNameParts(name) {
  const s = String(name === null || name === undefined ? '' : name).trim();
  const m = /^(유치원|유치|유아|초등|초|중등|중|고등|고)?\s*(\d+)?\s*(.*)$/.exec(s) || ['', '', '', s];
  const prefix = m[1] || '';
  let rank = 4;
  if (/^유/.test(prefix)) rank = 0;
  else if (/^초/.test(prefix)) rank = 1;
  else if (/^중/.test(prefix)) rank = 2;
  else if (/^고/.test(prefix)) rank = 3;
  const num = m[2] !== undefined && m[2] !== '' ? Number(m[2]) : Number.POSITIVE_INFINITY;
  return { rank: rank, num: num, rest: m[3] || '' };
}
function compareGradeNames(a, b) {
  const pa = gradeNameParts(a), pb = gradeNameParts(b);
  if (pa.rank !== pb.rank) return pa.rank - pb.rank;
  if (pa.num !== pb.num) return pa.num - pb.num;
  const r = naturalNameCompare(pa.rest, pb.rest);
  if (r !== 0) return r;
  return naturalNameCompare(a, b);
}
function compareDeptNames(a, b) { return naturalNameCompare(a, b); }
function sortGradesNatural(list) { return (Array.isArray(list) ? list.slice() : []).sort(compareGradeNames); }
function sortDeptsNatural(list) { return (Array.isArray(list) ? list.slice() : []).sort(compareDeptNames); }
/* 저장 데이터(d)의 학년·학년별 부서(·옵션으로 동아리)를 이름 자연 정렬 순서로 맞춘다 */
function applyOrgNaturalOrder(d, opts) {
  if (!d) return;
  const o = opts || {};
  if (Array.isArray(d.grades)) d.grades = sortGradesNatural(d.grades);
  const gd = d.grade_departments && typeof d.grade_departments === 'object' ? d.grade_departments : null;
  if (gd) {
    const next = {};
    (d.grades || []).forEach(g => { if (Array.isArray(gd[g])) next[g] = sortDeptsNatural(gd[g]); });
    Object.keys(gd).forEach(k => { if (!(k in next)) next[k] = gd[k]; });
    d.grade_departments = next;
  }
  if (Array.isArray(d.departments)) d.departments = sortDeptsNatural(d.departments);
  if (o.clubs && Array.isArray(d.clubs)) d.clubs = sortDeptsNatural(d.clubs);
}
/* org 객체를 { grades, departments, grade_departments } 형태로 정규화.
 * grade_departments가 없는 학년은 기존 departments 목록을 기본 복사해 폴백한다.
 * 학년과 학년별 부서 목록은 항상 이름 자연 정렬 순서로 돌려준다. */
function normalizeOrgObject(org) {
  const o = org && typeof org === 'object' ? org : {};
  const grades = sortGradesNatural(Array.isArray(o.grades) ? o.grades : []);
  const legacy = sortDeptsNatural(Array.isArray(o.departments) ? o.departments : []);
  const src = o.grade_departments && typeof o.grade_departments === 'object' ? o.grade_departments : {};
  const gd = {};
  const union = [];
  grades.forEach(g => {
    const list = sortDeptsNatural(Array.isArray(src[g]) ? src[g] : legacy);
    gd[g] = list;
    list.forEach(d => { if (!union.includes(d)) union.push(d); });
  });
  legacy.forEach(d => { if (!union.includes(d)) union.push(d); });
  return { grades: grades, departments: grades.length ? sortDeptsNatural(union) : legacy, grade_departments: gd, clubs: Array.isArray(o.clubs) ? o.clubs.slice() : [], role_defs: normalizeRoleDefs(o.role_defs) };
}
function normalizeOrg(org) { return normalizeOrgObject(org); }
function gradeDepts(grade) {
  const gd = state.org && state.org.grade_departments;
  if (grade && gd && Array.isArray(gd[grade])) return gd[grade];
  return (state.org && state.org.departments) || [];
}
function gradeHasDept(grade, dept) {
  if (!dept) return true;
  if (!grade) return ((state.org && state.org.departments) || []).includes(dept);
  return gradeDepts(grade).includes(dept);
}
function deptOptionsForGrade(grade, current) {
  return selectOptions(grade ? gradeDepts(grade) : ((state.org && state.org.departments) || []), current);
}
/* 학년에 속한 부서인지 — 기존 레코드가 갖고 있던 레거시 값은 수정 시 보존 허용 */
function deptAllowedInOrg(org, grade, department, existing) {
  if (!department) return false;
  if (grade) {
    const gd = org && org.grade_departments;
    const list = (gd && Array.isArray(gd[grade])) ? gd[grade] : ((org && org.departments) || []);
    if (list.includes(department)) return true;
    if (existing && existing.grade === grade && existing.department === department) return true;
    return false;
  }
  return ((org && org.departments) || []).includes(department);
}
/* 다음 번호 부서 이름 — ['1부'..'8부'] → '9부' */
function nextDeptName(list) {
  let max = 0;
  (list || []).forEach(d => { const m = /^(\d+)부$/.exec(String(d)); if (m) max = Math.max(max, Number(m[1])); });
  return `${max + 1}부`;
}

/* ---------- 동아리(club) · 학생 사명(duties) 공용 헬퍼 ---------- */
function orgClubs() {
  const list = (state.org && Array.isArray(state.org.clubs)) ? state.org.clubs.slice() : [];
  (state.students || []).forEach(s => { if (s.club && !list.includes(s.club)) list.push(s.club); });
  (state.staff || []).forEach(x => { if (x.club && !list.includes(x.club)) list.push(x.club); });
  return list;
}
function normalizeDutyList(v) {
  let src = v;
  if (typeof src === 'string') { try { src = JSON.parse(src); } catch (e) { src = []; } }
  const out = [];
  if (!Array.isArray(src)) return out;
  src.forEach(x => {
    const t = String(x === null || x === undefined ? '' : x).trim().slice(0, 30);
    if (t && !out.includes(t)) out.push(t);
  });
  return out;
}
function normalizeDutyHistory(v) {
  let src = v;
  if (typeof src === 'string') { try { src = JSON.parse(src); } catch (e) { src = []; } }
  if (!Array.isArray(src)) return [];
  return src.filter(x => x && typeof x === 'object').map(x => ({
    year_label: String(x.year_label || '').trim(),
    grade: String(x.grade || '').trim(),
    department: String(x.department || '').trim(),
    duties: normalizeDutyList(x.duties),
    updated_at: String(x.updated_at || '').trim(),
    note: String(x.note || '').trim()
  }));
}
function dutiesOf(s) { return s ? normalizeDutyList(s.duties || []) : []; }
function dutyHistoryOf(s) { return s ? normalizeDutyHistory(s.duty_history || []) : []; }
function dutyListsDiffer(a, b) {
  const x = normalizeDutyList(a), y = normalizeDutyList(b);
  if (x.length !== y.length) return true;
  return x.some((v, i) => v !== y[i]);
}
function dutyHistoryEntry(student, duties, atIso, note) {
  let year = '';
  try { year = String(new Date(atIso).getFullYear()); } catch (e) { year = String(atIso || '').slice(0, 4); }
  return {
    year_label: year,
    grade: (student && student.grade) || '',
    department: (student && student.department) || '',
    duties: normalizeDutyList(duties),
    updated_at: atIso,
    note: note || ''
  };
}
function dutyBadgesHTML(list, testidPrefix) {
  return (list || []).map((d, i) => `<span class="duty-badge" data-testid="${escAttr(testidPrefix)}-${i}">🏅 ${esc(d)}</span>`).join('');
}

/* =========================================================
   4. 권한/검증 공용 헬퍼 (데모 스토어)
   ========================================================= */
function validateStudentInput(input, config, existing) {
  const rawDutiesIn = input.duties !== undefined && input.duties !== null ? input.duties : (existing ? existing.duties || [] : []);
  let rawDutiesArr = rawDutiesIn;
  if (typeof rawDutiesArr === 'string') { try { rawDutiesArr = JSON.parse(rawDutiesArr); } catch (e) { rawDutiesArr = []; } }
  if (!Array.isArray(rawDutiesArr)) fail('bad_request', '사명 목록 형식이 올바르지 않습니다.');
  if (rawDutiesArr.length > 20) fail('bad_request', '사명은 20개까지 입력할 수 있습니다.');
  rawDutyLimit(rawDutiesArr);
  const extRaw = input.external_stage !== undefined && input.external_stage !== null ? String(input.external_stage).trim() : (existing ? String(existing.external_stage || '') : '');
  const extStage = normalizeExternalStage(extRaw);
  if (extRaw && !extStage) fail('bad_request', '외적 단계는 A~G(D-1·D-2 포함) 중 하나여야 합니다.');
  const data = {
    name: String(input.name || '').trim(),
    grade: String(input.grade || '').trim(),
    department: String(input.department || '').trim(),
    birthdate: String(input.birthdate || '').trim(),
    club: String(input.club || '').trim(),
    external_stage: extStage,
    duties: normalizeDutyList(rawDutiesArr)
  };
  if (!data.name) fail('bad_request', '이름을 입력해 주세요.');
  if (data.name.length > 40) fail('bad_request', '이름은 40자 이하로 입력해 주세요.');
  if (!data.grade) fail('bad_request', '학년을 선택해 주세요.');
  if (!data.department) fail('bad_request', '부서를 선택해 주세요.');
  if (config.grades.indexOf(data.grade) < 0) fail('bad_request', `등록되지 않은 학년입니다: ${data.grade}`);
  /* 학년별 부서: 선택한 학년의 grade_departments에 속한 부서만 허용 (기존 레코드의 레거시 값은 수정 시 보존) */
  if (!deptAllowedInOrg(config, data.grade, data.department, existing)) fail('bad_request', `등록되지 않은 부서입니다: ${data.department}`);
  if (data.birthdate && !parseYmd(data.birthdate)) fail('bad_request', '생년월일은 YYYY-MM-DD 형식의 올바른 날짜로 입력해 주세요.');
  /* 레거시 7각형 점수 14열 — 저장 구조 호환용으로만 남긴다. 새 UI는 점수를 보내지 않으므로
   * 입력이 없으면 수정 시 기존 값 유지 · 신규는 기본값(3)으로 저장하고, 값이 있으면 1~5 정수인지 검증한다. */
  for (const it of ALL_ITEMS) {
    const raw = input[it.key];
    if (raw === undefined || raw === null || raw === '') {
      const kept = existing ? Number(existing[it.key]) : NaN;
      data[it.key] = Number.isFinite(kept) && kept >= 1 && kept <= 5 ? Math.round(kept) : 3;
      continue;
    }
    const v = Number(raw);
    if (!Number.isFinite(v) || Math.floor(v) !== v || v < 1 || v > 5) fail('bad_request', '내적·외적 점수는 1~5 사이의 정수여야 합니다.');
    data[it.key] = v;
  }
  return data;
}
function rawDutyLimit(list) {
  const raw = Array.isArray(list) ? list : [];
  for (const v of raw) {
    if (String(v === null || v === undefined ? '' : v).trim().length > 30) fail('bad_request', '사명은 각 30자 이하로 입력해 주세요.');
  }
}

/* =========================================================
   4-1. 출결 헬퍼 (주일·수요예배 · 2026-12부터)
   ========================================================= */
function pad2(n) { return String(n).padStart(2, '0'); }
function ymdOf(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function parseYmd(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (isNaN(d.getTime()) || d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
  return d;
}
function todayYmd() { return ymdOf(new Date()); }
function attAnchorYmd() { return state.attAnchor || todayYmd(); }

/* 기간 범위: 주간(월~일) · 월간(1일~말일) · 분기(1~3/4~6/7~9/10~12월) · 연간(1~12월) */
function attPeriodRange(period, anchorYmd) {
  const base = parseYmd(anchorYmd) || parseYmd(todayYmd());
  const y = base.getFullYear(), m = base.getMonth();
  let start, end;
  if (period === 'week') {
    const dow = (base.getDay() + 6) % 7;
    start = ymdOf(new Date(y, m, base.getDate() - dow));
    end = ymdOf(new Date(y, m, base.getDate() - dow + 6));
  } else if (period === 'quarter') {
    const q = Math.floor(m / 3) * 3;
    start = ymdOf(new Date(y, q, 1));
    end = ymdOf(new Date(y, q + 3, 0));
  } else if (period === 'year') {
    start = `${y}-01-01`;
    end = `${y}-12-31`;
  } else {
    start = ymdOf(new Date(y, m, 1));
    end = ymdOf(new Date(y, m + 1, 0));
  }
  return { start, end };
}
function attPeriodLabel(period, anchorYmd) {
  const r = attPeriodRange(period, anchorYmd);
  if (period === 'week') return `${r.start.slice(5).replace('-', '.')} ~ ${r.end.slice(5).replace('-', '.')}`;
  if (period === 'quarter') return `${r.start.slice(0, 4)}년 ${Math.floor((Number(r.start.slice(5, 7)) - 1) / 3) + 1}분기`;
  if (period === 'year') return `${r.start.slice(0, 4)}년`;
  return `${r.start.slice(0, 4)}년 ${Number(r.start.slice(5, 7))}월`;
}
function attPeriodLabelOf(id) { const p = ATT_PERIODS.find(x => x.id === id); return p ? p.label : id; }

/* 건수·비율 집계 — 기본 출석률 = 본예배 / 전체 기록, 5개 상태별 건수·비율, 7개 사유별 건수(계수) */
function attStats(records) {
  const counts = {}; ATT_STATUSES.forEach(s => { counts[s] = 0; });
  const reasons = {}; ATT_REASONS.forEach(r => { reasons[r] = 0; });
  let total = 0;
  records.forEach(r => {
    if (!ATT_STATUSES.includes(r.status)) return;
    total += 1;
    counts[r.status] += 1;
    if (r.status !== ATT_MAIN_STATUS && ATT_REASONS.includes(r.reason)) reasons[r.reason] += 1;
  });
  const pct = {}; ATT_STATUSES.forEach(s => { pct[s] = total ? (counts[s] / total) * 100 : 0; });
  const mainRate = total ? (counts[ATT_MAIN_STATUS] / total) * 100 : 0;
  const reasonTotal = ATT_REASONS.reduce((a, r) => a + reasons[r], 0);
  return { total, counts, pct, reasons, reasonTotal, mainRate };
}
function fmtRate(rate) {
  if (!Number.isFinite(rate)) return '–';
  const r = Math.round(rate * 10) / 10;
  return (Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)) + '%';
}
function attPctWidth(p) { return Math.max(0, Math.min(100, Number(p) || 0)).toFixed(1) + '%'; }

/* 예배 구분(주일·수요)별 출석률 — 학생 카드·프로필용 (본예배 / 전체 기록, 기록 없으면 rate = null) */
function attServiceRate(records, serviceType) {
  const st = attStats(records.filter(r => r.service_type === serviceType));
  return { total: st.total, main: st.counts[ATT_MAIN_STATUS], rate: st.total ? st.mainRate : null };
}
function attRateTone(rate) {
  if (rate === null || rate === undefined) return 'none';
  if (rate >= 80) return 'good';
  if (rate >= 50) return 'mid';
  return 'low';
}
function attRatePctText(rate) {
  return (rate === null || rate === undefined) ? '-' : `${Math.round(rate)}%`;
}
/* 학생 카드의 주일·수요 출석률 필 (색: ≥80 초록 · 50~79 노랑 · <50 빨강 · 기록 없음 회색) */
function attServicePillHtml(id, key, label, r) {
  const pct = r.rate === null ? '' : String(Math.round(r.rate));
  return `<span class="student-att-pill ${attRateTone(r.rate)}" data-testid="student-card-att-${key}-${escAttr(id)}" data-rate="${escAttr(pct)}" data-total="${r.total}" data-main="${r.main}" title="${escAttr(`${label} 출석률 · 본예배 ${r.main} / 전체 ${r.total}건`)}">${esc(label)} <b>${attRatePctText(r.rate)}</b></span>`;
}
/* 학생 프로필 출석 현황 안의 예배 구분별 출석률 카드 */
function renderStudentServiceRates(recs, prefix) {
  return `<div class="att-service-rates" data-testid="${prefix}-service-rates">
    ${ATT_SERVICE_TYPES.map(t => {
      const r = attServiceRate(recs, t);
      const key = t === '주일' ? 'sun' : 'wed';
      const pct = r.rate === null ? '' : String(Math.round(r.rate));
      return `<div class="att-service-rate ${attRateTone(r.rate)}" data-testid="${prefix}-service-rate-${key}" data-rate="${escAttr(pct)}" data-total="${r.total}" data-main="${r.main}">
        <span class="att-service-rate-label">${esc(t)} 출석률</span>
        <b class="att-service-rate-value">${attRatePctText(r.rate)}</b>
        <small class="att-service-rate-sub">본예배 ${r.main} / 전체 ${r.total}건</small>
      </div>`;
    }).join('')}
  </div>`;
}

/* 학생 조회 — 출결 집계는 기록 스냅샷(r.grade / r.department) 기준.
 * 학기 중 이동 후에도 이전 부서·학년의 과거 출결 통계가 그대로 유지된다. */
function studentById(id) { return state.students.find(s => s.id === id) || null; }
function attRecordGrade(rec) { return rec.grade || (studentById(rec.student_id) || {}).grade || ''; }
function attRecordDept(rec) { return rec.department || (studentById(rec.student_id) || {}).department || ''; }
/* 기록 스냅샷이 내 조회 범위(담당 학년·부서)에 속하는지 — 중간 이동한 학생의 이전 과거 기록 보존용 */
function recordMatchesScope(staff, rec) {
  if (!staff) return false;
  if (isManagerRole(staff.role)) return true;
  if (isLeadTeacherRole(staff.role)) return !!staff.grade && rec.grade === staff.grade;
  if (isTeacherRole(staff.role)) {
    const stu = studentById(rec.student_id);
    if (staff.club && stu && stu.club === staff.club) return true;
    return teacherScopeMatches(staff, rec.grade, rec.department);
  }
  return false;
}
/* 특정 구성원의 담당 범위에 속하는 출결 기록 — 현재 학생이 아니라 기록 스냅샷 기준 */
function attScopeRecords(staff) {
  if (!staff) return [];
  if (isManagerRole(staff.role)) return state.attendance.slice();
  if (isLeadTeacherRole(staff.role)) return state.attendance.filter(r => !!staff.grade && attRecordGrade(r) === staff.grade);
  if (isTeacherRole(staff.role)) return state.attendance.filter(r => {
    const stu = studentById(r.student_id);
    if (staff.club && stu && stu.club === staff.club) return true;
    return teacherScopeMatches(staff, attRecordGrade(r), attRecordDept(r));
  });
  return [];
}
function attRecordsByStudent(studentId) {
  const idx = attIndex();
  return idx.byStudent.get(studentId) || [];
}
function attRecordsForStudents(studentIds) {
  const set = new Set(studentIds);
  return state.attendance.filter(r => set.has(r.student_id));
}
function attFindRecord(studentId, date, serviceType) {
  return attIndex().byKey.get(`${studentId}|${date}|${serviceType}`) || null;
}
/* 1년 데이터(6만여 건) 성능용 인덱스 — 원본 배열이 바뀌면 자동 재구축 */
let __attIndexCache = null;
function attIndex() {
  const src = state.attendance || [];
  if (__attIndexCache && __attIndexCache.src === src && __attIndexCache.len === src.length) return __attIndexCache;
  const byStudent = new Map();
  const byKey = new Map();
  src.forEach(r => {
    if (!r) return;
    let list = byStudent.get(r.student_id);
    if (!list) { list = []; byStudent.set(r.student_id, list); }
    list.push(r);
    byKey.set(`${r.student_id}|${r.date}|${r.service_type}`, r);
  });
  byStudent.forEach(list => list.sort((a, b) => String(b.date + b.service_type).localeCompare(String(a.date + a.service_type))));
  __attIndexCache = { src, len: src.length, byStudent, byKey };
  return __attIndexCache;
}
function invalidateAttIndex() { __attIndexCache = null; }
/* 로그인한 사람의 담당 범위 학생 */
function attViewerScopeStudents() {
  const me = state.me;
  if (!me) return [];
  return state.students.filter(s => {
    if (!canViewStudent(me, s)) return false;
    if (isManagerUp(me)) return true;
    if (isLeadTeacherRole(me.role)) return !!me.grade && s.grade === me.grade;
    if (isTeacherRole(me.role)) return (!!me.club && s.club === me.club) || teacherScopeMatches(me, s.grade, s.department);
    return false;
  });
}
/* 특정 구성원의 담당 범위 학생 (state.students는 이미 내 조회 권한으로 걸러져 있음) */
function attStaffScopeStudents(staff) {
  const info = staffScopeInfo(staff);
  if (info.type === 'grade') return state.students.filter(s => s.grade === info.value);
  if (info.type === 'club') return state.students.filter(s => s.club === info.value);
  if (info.type === 'dept') return state.students.filter(s => s.department === info.value && (!info.grade || s.grade === info.grade));
  if (info.type === 'all') return state.students.slice();
  return [];
}
/* 2026년 12월 등 특정 연·월의 주일(일)과 수요일(수) 날짜 */
function attServiceDates(year, month) {
  const out = [];
  const d = new Date(year, month - 1, 1);
  while (d.getMonth() === month - 1) {
    const dow = d.getDay();
    if (dow === 0) out.push({ date: ymdOf(d), service_type: '주일' });
    else if (dow === 3) out.push({ date: ymdOf(d), service_type: '수요' });
    d.setDate(d.getDate() + 1);
  }
  return out;
}
function attChipDates(anchorDate) {
  const d = parseYmd(anchorDate) || parseYmd('2026-12-01');
  let y = d.getFullYear(), m = d.getMonth() + 1;
  if (ymdOf(new Date(y, m - 1, 1)) < ATT_START_DATE) { y = 2026; m = 12; }
  return { year: y, month: m, dates: attServiceDates(y, m) };
}
/* 오늘 기준 가장 최근의 주일·수요예배 날짜 (기본 선택값) */
function attDefaultSelection() {
  const d = parseYmd(todayYmd());
  for (let i = 0; i < 21; i++) {
    const ymd = ymdOf(d);
    if (ymd >= ATT_START_DATE) {
      if (d.getDay() === 0) return { date: ymd, service_type: '주일' };
      if (d.getDay() === 3) return { date: ymd, service_type: '수요' };
    }
    d.setDate(d.getDate() - 1);
  }
  return { date: '2026-12-02', service_type: '수요' };
}

/* 범위별 프로필 접근 권한 */
function canViewDeptProfile(me, name) {
  if (!me || !name) return false;
  if (isManagerUp(me)) return state.org.departments.includes(name) || state.students.some(s => s.department === name);
  if (isTeacherRole(me.role)) return name === me.department;
  return false;
}
function canViewGradeProfile(me, name) {
  if (!me || !name) return false;
  if (isManagerUp(me)) return state.org.grades.includes(name) || state.students.some(s => s.grade === name);
  if (isLeadTeacherRole(me.role)) return name === me.grade;
  return false;
}

function validateAttendanceInput(input, students) {
  const sid = String((input && input.student_id) || '').trim();
  const student = (students || []).find(s => s.id === sid);
  if (!student) fail('not_found', '학생 정보를 찾을 수 없습니다.');
  const date = String((input && input.date) || '').trim();
  if (!parseYmd(date)) fail('bad_request', '날짜는 YYYY-MM-DD 형식으로 입력해 주세요.');
  if (date < ATT_START_DATE) fail('bad_request', '출결 관리는 2026년 1월 1일부터 기록할 수 있습니다.');
  const service_type = String((input && input.service_type) || '').trim();
  if (!ATT_SERVICE_TYPES.includes(service_type)) fail('bad_request', '예배 구분은 주일 또는 수요만 가능합니다.');
  const status = String((input && input.status) || '').trim();
  if (!ATT_STATUSES.includes(status)) fail('bad_request', '출결 상태가 올바르지 않습니다.');
  let reason = String((input && input.reason) || '').trim();
  const memo = String((input && input.memo) || '').trim();
  if (status === ATT_MAIN_STATUS) reason = '';
  else if (!ATT_REASONS.includes(reason)) fail('bad_request', '사유를 선택해 주세요. (병가·타지·가정행사·유약·학업·장결·선입교)');
  if (memo.length > 200) fail('bad_request', '메모는 200자 이하로 입력해 주세요.');
  return { date, service_type, status, reason, memo, student_id: student.id, student_name: student.name, grade: student.grade, department: student.department };
}

/* ---------- 이전 학년 기록(아카이브) 헬퍼 ---------- */
function round2(n) { return Math.round(Number(n) * 100) / 100; }
function studentScoreSummary(student) {
  const scores = {};
  ALL_ITEMS.forEach(it => { scores[it.key] = num(student[it.key]); });
  const inAvg = avgInternal(student);
  const exAvg = avgExternal(student);
  return { scores, internal_avg: round2(inAvg), external_avg: round2(exAvg), total_avg: round2((inAvg + exAvg) / 2) };
}
function attSummaryForArchive(records) {
  const st = attStats(records);
  const sorted = records.slice().sort((a, b) => (b.date + b.service_type).localeCompare(a.date + a.service_type));
  const recent = sorted.slice(0, 5).map(r => ({ date: r.date, service_type: r.service_type, status: r.status, reason: r.reason || '' }));
  const dates = records.map(r => r.date).filter(Boolean).sort();
  return {
    total: st.total,
    main: st.counts[ATT_MAIN_STATUS],
    alt: st.counts['당일 회관 교사대체'] + st.counts['이외 교사 대체'],
    video: st.counts['영상'],
    absent: st.counts['결석'],
    rate: Math.round(st.mainRate * 10) / 10,
    reasons: { ...st.reasons },
    recent,
    from: dates.length ? dates[0] : '',
    to: dates.length ? dates[dates.length - 1] : ''
  };
}
function studentArchives(studentId) {
  return (state.archives || []).filter(a => a.student_id === studentId)
    .sort((a, b) => String(b.archived_at || '').localeCompare(String(a.archived_at || '')));
}

/* =========================================================
   4-2. 회비 헬퍼 (2026-12부터 월 10,000원)
   ========================================================= */
function todayMonth() { return todayYmd().slice(0, 7); }
function duesDefaultMonth() { const m = todayMonth(); return m >= DUES_START_MONTH ? m : DUES_START_MONTH; }
function isValidMonth(m) { return /^\d{4}-\d{2}$/.test(String(m || '')) && Number(String(m).slice(5, 7)) >= 1 && Number(String(m).slice(5, 7)) <= 12; }
function monthLabel(m) { return isValidMonth(m) ? `${m.slice(0, 4)}년 ${Number(m.slice(5, 7))}월` : String(m || ''); }
function shiftMonth(m, delta) {
  const base = isValidMonth(m) ? m : duesDefaultMonth();
  const d = new Date(Number(base.slice(0, 4)), Number(base.slice(5, 7)) - 1 + delta, 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}
function fmtWon(n) { return Number(n || 0).toLocaleString('ko-KR') + '원'; }
function duesRecordFor(studentId, month, dues) { return (dues || state.dues || []).find(d => d.student_id === studentId && d.month === month) || null; }
function duesStatusOf(studentId, month, dues) { const r = duesRecordFor(studentId, month, dues); return r ? r.status : '미납'; }
function duesRecordsByStudent(studentId) {
  return (state.dues || []).filter(d => d.student_id === studentId)
    .sort((a, b) => String(b.month || '').localeCompare(String(a.month || '')));
}
function duesSummaryFor(students, dues, month) {
  let paidCount = 0, unpaidCount = 0, exemptCount = 0, collected = 0;
  (students || []).forEach(s => {
    const r = duesRecordFor(s.id, month, dues);
    const st = r ? r.status : '미납';
    if (st === '완납') { paidCount++; collected += Number(r.amount) || 0; }
    else if (st === '면제') exemptCount++;
    else unpaidCount++;
  });
  return { total: (students || []).length, paidCount, unpaidCount, exemptCount, collected };
}
/* 연도 기준 회비 요약 — 기준 월이 속한 연도에서 서비스 시작 월(2026-12) 이후 ~ 기준 월까지의 대상 월 기준.
   면제는 분모에서 제외하고, 완납만 수납액에 합산한다. 분모가 0이면 0%. */
function duesYearSummaryFor(students, dues, month) {
  const year = String(month || '').slice(0, 4);
  const targetMonths = [];
  for (let m = 1; m <= 12; m++) {
    const ym = `${year}-${pad2(m)}`;
    if (ym >= DUES_START_MONTH && ym <= month) targetMonths.push(ym);
  }
  let paidSlots = 0, targetSlots = 0, collected = 0;
  (students || []).forEach(s => {
    targetMonths.forEach(ym => {
      const r = duesRecordFor(s.id, ym, dues);
      const st = r ? r.status : '미납';
      if (st === '면제') return;
      targetSlots++;
      if (st === '완납') { paidSlots++; collected += Number(r.amount) || 0; }
    });
  });
  const monthStats = duesSummaryFor(students, dues, month);
  const monthTarget = monthStats.total - monthStats.exemptCount;
  const pct = (num, den) => (den > 0 ? Math.round((num / den) * 100) : 0);
  return {
    year, targetMonths,
    total: collected, paidSlots, targetSlots,
    rate: pct(paidSlots, targetSlots),
    monthRate: pct(monthStats.paidCount, monthTarget),
    monthPaid: monthStats.paidCount, monthTarget, monthExempt: monthStats.exemptCount
  };
}
/* 학생 1명 누적 납부율 — 서비스 시작 월(2026-12)부터 기준 월까지 중 면제를 제외한 대상 월 대비 완납 월 비율.
   대상 월이 없으면(전부 면제 등) rate는 null. 수납액은 완납 월의 amount 합계. */
function duesStudentSummaryFor(student, dues, month) {
  const ymTo = isValidMonth(month) ? month : duesDefaultMonth();
  const targetMonths = [];
  for (let ym = DUES_START_MONTH; ym <= ymTo; ym = shiftMonth(ym, 1)) targetMonths.push(ym);
  let paidCount = 0, targetCount = 0, exemptCount = 0, collected = 0;
  targetMonths.forEach(ym => {
    const r = duesRecordFor(student.id, ym, dues);
    const st = r ? r.status : '미납';
    if (st === '면제') { exemptCount++; return; }
    targetCount++;
    if (st === '완납') { paidCount++; collected += Number(r.amount) || 0; }
  });
  return {
    months: targetMonths.length, targetCount, paidCount, exemptCount, collected,
    rate: targetCount > 0 ? Math.round((paidCount / targetCount) * 100) : null
  };
}
function validateDuesInput(input, students) { 
  const sid = String((input && input.student_id) || '').trim();
  const student = (students || []).find(s => s.id === sid);
  if (!student) fail('not_found', '학생 정보를 찾을 수 없습니다.');
  const month = String((input && input.month) || '').trim();
  if (!isValidMonth(month)) fail('bad_request', '월은 YYYY-MM 형식으로 입력해 주세요.');
  if (month < DUES_START_MONTH) fail('bad_request', '회비 관리는 2026년 1월부터 기록할 수 있습니다.');
  const status = String((input && input.status) || '').trim();
  if (!DUES_STATUSES.includes(status)) fail('bad_request', '납부 상태는 완납·미납·면제 중 하나여야 합니다.');
  const hasAmount = input && input.amount !== undefined && input.amount !== null && input.amount !== '';
  let amount = hasAmount ? Number(input.amount) : DUES_DEFAULT_AMOUNT;
  if (!Number.isFinite(amount) || Math.floor(amount) !== amount || amount < 0 || amount > 100000000) fail('bad_request', '납부 금액은 0원 이상의 정수로 입력해 주세요.');
  if (status === '면제') amount = 0;
  const paid_date = String((input && input.paid_date) || '').trim();
  if (paid_date && !parseYmd(paid_date)) fail('bad_request', '납부일은 YYYY-MM-DD 형식으로 입력해 주세요.');
  const memo = String((input && input.memo) || '').trim();
  if (memo.length > 200) fail('bad_request', '메모는 200자 이하로 입력해 주세요.');
  return { student_id: sid, month, amount, status, paid_date, memo };
}

/* =========================================================
   4-3. 교사 캘린더 헬퍼 (일정 · 활동 기록 · 주간보고서)
   ========================================================= */
const CAL_DOW_KO = ['일', '월', '화', '수', '목', '금', '토'];
function calTypeBadge(type) {
  const cls = CAL_TYPE_CLASS[type] || 'etc';
  return `<span class="cal-type-badge cal-type-${cls}" data-type="${escAttr(type)}">${esc(type)}</span>`;
}
function calTypeShort(type) { return CAL_TYPE_SHORT[type] || '기'; }
/* 캘린더 칸 안 칩 라벨 — 학생 이름 우선(여러 명이면 '김하은 외1'), 학생이 없으면 짧은 제목 */
function calChipLabel(ev) {
  const names = Array.isArray(ev && ev.student_names) ? ev.student_names.filter(Boolean) : [];
  if (names.length) return { text: names.length > 1 ? `${names[0]} 외${names.length - 1}` : names[0], isStudent: true };
  return { text: String((ev && ev.title) || (ev && ev.type) || ''), isStudent: false };
}
/* 교사 부서(학년·부서 또는 동아리) — 상세 모달의 작성/담당 교사 정보에 표시 */
function calAuthorStaff(ev) {
  if (!ev) return null;
  return (state.staff || []).find(x => (ev.teacher_id && x.id === ev.teacher_id) || (!ev.teacher_id && ev.teacher_name && x.name === ev.teacher_name)) || null;
}
function calAuthorDept(ev) {
  const staff = calAuthorStaff(ev);
  if (!staff) return '';
  if (staff.department) return [staff.grade, staff.department].filter(Boolean).join(' ');
  if (staff.club) return staff.club;
  return staff.grade || '';
}
function calEventDone(ev) { return !!ev && ev.status === CAL_STATUS_DONE; }
/* 전체 공유 일정 배지 라벨 — 예: '전체 · 총무' */
function calSharedLabel(ev) {
  if (!ev || !ev.is_shared) return '';
  const owner = (state.staff || []).find(x => x.id === ev.teacher_id || x.name === ev.teacher_name);
  let roleLabel = owner ? owner.role : '';
  if (owner) {
    const def = roleDefOf(owner.role);
    if (def && def.id === 'admin') roleLabel = '서무';
    else if (def && Number(def.tier) === 2) roleLabel = '총무';
    else if (def && Number(def.tier) === 1) roleLabel = '부장';
  }
  return `전체 · ${roleLabel || '교사'}`;
}
function calSharedBadgeHTML(ev, testid) {
  if (!ev || !ev.is_shared) return '';
  return `<span class="cal-shared-badge" data-testid="${escAttr(testid || ('cal-shared-badge-' + ev.id))}" title="${escAttr((ev.teacher_name || '') + ' 등록 · 전체 교사 공유 일정')}">📢 ${esc(calSharedLabel(ev))}</span>`;
}
/* 일정 작성자 라벨 — 이름 · 직책 (예: '박정민 · 부장') */
function calAuthorRole(ev) {
  if (!ev) return '';
  const staff = (state.staff || []).find(x => (ev.teacher_id && x.id === ev.teacher_id) || (!ev.teacher_id && ev.teacher_name && x.name === ev.teacher_name));
  return staff ? (staff.role || '') : '';
}
function calAuthorLabel(ev) {
  if (!ev) return '';
  const name = ev.teacher_name || '';
  const role = calAuthorRole(ev);
  return role ? `${name} · ${role}` : name;
}
/* 타인이 작성한 일정에만 작성자 이름·직책 배지를 표시 */
function calAuthorBadgeHTML(ev, me, testid) {
  if (!ev) return '';
  if (me && ev.teacher_id === me.id) return '';
  return `<span class="cal-author-badge" data-testid="${escAttr(testid || ('cal-author-' + ev.id))}" data-author-id="${escAttr(ev.teacher_id || '')}" title="작성자 ${escAttr(calAuthorLabel(ev))}">${esc(calAuthorLabel(ev))}</span>`;
}
/* 일정 조회 범위
 *  - 부장·총무·서무·과장 (tier<=3): 전체 일정
 *  - 주교사 (tier 4): 본인 일정 + 전체 공유 일정 + 담당 학년 학생이 1명이라도 연결된 모든 일정 (+ 같은 학년 교사 일정)
 *  - 교사·동아리 교사 (tier 5): 본인 일정 + 전체 공유 일정 + canViewStudent로 열람 가능한 학생이 연결된 모든 일정 */
function calendarEventVisibleFor(me, ev, students, staffList) {
  if (!me || !ev) return false;
  if (ev.is_shared === true) return true;   /* 전체 공유 일정은 모든 구성원에게 표시 */
  if (isManagerUp(me)) return true;
  if (ev.teacher_id === me.id) return true;
  const ids = Array.isArray(ev.student_ids) ? ev.student_ids : [];
  const byId = {};
  (students || []).forEach(s => { byId[s.id] = s; });
  if (isLeadTeacherRole(me.role)) {
    if (me.grade && ids.some(id => byId[id] && byId[id].grade === me.grade)) return true;
    const teacher = (staffList || []).find(x => x.id === ev.teacher_id);
    if (teacher && isLeadTeacherRole(teacher.role) && teacher.grade === me.grade) return true;
    if (teacher && isTeacherRole(teacher.role) && teacher.department) {
      if (teacher.grade && teacher.grade !== me.grade) return false;
      return (students || []).some(s => s.grade === me.grade && s.department === teacher.department);
    }
    return false;
  }
  if (isTeacherRole(me.role)) {
    /* 담당 범위(canViewStudent) 안의 학생이 연결된 일정은 작성자 직책과 무관하게 조회 가능 */
    return ids.some(id => byId[id] && canViewStudent(me, byId[id]));
  }
  return false;
}
function calendarEventsVisible(me, events, students, staffList) {
  return (events || []).filter(ev => calendarEventVisibleFor(me, ev, students, staffList));
}
/* ---------- 학생 생일 헬퍼 (교사 캘린더 표기) ---------- */
function parseBirthMmdd(s) {
  const raw = String((s && (s.birthdate || s.birth_date)) || '').trim();
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return '';
  const mm = Number(m[1]), dd = Number(m[2]);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return '';
  /* 2024년(윤년) 기준으로 실제 존재하는 월·일인지 검증 — 2월 29일 생일도 유효값으로 인정 */
  const probe = new Date(2024, mm - 1, dd);
  if (probe.getMonth() + 1 !== mm || probe.getDate() !== dd) return '';
  return `${m[1]}-${m[2]}`;
}
function isLeapYear(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }
/* 윤년이 아닌 해의 2월 29일 생일은 2월 28일로 안전하게 표시 */
function birthdayMmddInYear(mmdd, year) {
  if (!mmdd) return '';
  if (mmdd === '02-29' && !isLeapYear(year)) return '02-28';
  return mmdd;
}
function calBirthdayStudentsOn(dateYmd, students, me) {
  const d = parseYmd(dateYmd);
  if (!d) return [];
  const y = d.getFullYear();
  const md = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return (students || []).filter(s => s && canViewStudent(me, s) && parseBirthMmdd(s))
    .filter(s => birthdayMmddInYear(parseBirthMmdd(s), y) === md)
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'ko'));
}
function calBirthdaysInYearMonth(me, year, month, studentsList) {
  const monthPrefix = pad2(month);
  const out = [];
  (studentsList || state.students || []).forEach(s => {
    if (!s || !canViewStudent(me, s)) return;
    const mmdd = parseBirthMmdd(s);
    if (!mmdd) return;
    const eff = birthdayMmddInYear(mmdd, year);
    if (eff.slice(0, 2) !== monthPrefix) return;
    const day = Number(eff.slice(3));
    out.push({ student: s, date: `${year}-${monthPrefix}-${pad2(day)}`, day, actualMmdd: mmdd, feb29Fallback: mmdd === '02-29' && eff === '02-28' });
  });
  return out.sort((a, b) => a.day - b.day || String(a.student.name).localeCompare(String(b.student.name), 'ko'));
}
function calBirthdayChipHTML(s, date) {
  return `<span class="cal-bday-chip" data-testid="cal-bday-${escAttr(date)}-${escAttr(s.id)}" data-birthday="${escAttr(s.birthdate || s.birth_date || '')}" title="🎂 ${escAttr(s.name)} 생일 · ${escAttr(s.grade)} ${escAttr(s.department)}">🎂 ${esc(s.name)} 생일 <small>${esc(s.grade)} · ${esc(s.department)}</small></span>`;
}
/* 학생 프로필 활동 이력 — 말씀데이트·심방·상담 중 '진행 완료'된 일정만 (예정·미진행 제외) */
function studentActivityHistory(studentId, events) {
  return (events || state.calendar || []).filter(ev => ev.status === CAL_STATUS_DONE && CAL_STUDENT_TYPES.includes(ev.type) && Array.isArray(ev.student_ids) && ev.student_ids.includes(studentId))
    .sort((a, b) => String(b.date + ' ' + (b.start_time || '')).localeCompare(String(a.date + ' ' + (a.start_time || ''))));
}
function calTimeText(ev) {
  if (!ev) return '';
  if (ev.start_time && ev.end_time) return `${ev.start_time}~${ev.end_time}`;
  return ev.start_time || '';
}
/* =========================================================
   4-2-1. 말씀데이트 작성 양식 (word_date_report JSON)
   ========================================================= */
const WORD_DATE_UNDERSTANDING = ['상', '중', '하'];
const WORD_DATE_TITLE = '🪴말씀데이트🪴';
const WORD_DATE_MARK_OK = '⭕️';
const WORD_DATE_MARK_NO = '❌';

function wordDateFmtDate(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '').trim());
  return m ? `${m[1]}.${m[2]}.${m[3]}` : String(ymd || '').trim();
}
function wordDateClampText(v, max) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  return s.length > max ? s.slice(0, max) : s;
}
function normalizeWordDateReport(raw) {
  let obj = raw;
  if (typeof obj === 'string') {
    const s = obj.trim();
    if (!s) return null;
    try { obj = JSON.parse(s); } catch (e) { return null; }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const roundNum = Number(obj.round);
  const round = Number.isFinite(roundNum) && roundNum >= 1 ? Math.min(999, Math.floor(roundNum)) : 0;
  const stageNum = Number(obj.stage);
  const stage = Number.isFinite(stageNum) && stageNum >= 0 && stageNum <= STAGE_MAX ? Math.floor(stageNum) : 0;
  const stageItems = Array.isArray(obj.stage_items) ? obj.stage_items.filter(x => x && typeof x === 'object').slice(0, 20).map(x => ({
    id: wordDateClampText(x.id, 12),
    text: wordDateClampText(x.text, 300),
    checked: x.checked === true || x.checked === 'true'
  })) : [];
  const titles = Array.isArray(obj.titles) ? obj.titles.filter(x => x && typeof x === 'object').slice(0, 80).map(x => {
    const r = Number(x.round);
    return { round: Number.isFinite(r) && r >= 1 ? Math.min(999, Math.floor(r)) : 0, title: wordDateClampText(x.title, 160) };
  }).filter(x => x.title) : [];
  const goals = Array.isArray(obj.goals) ? obj.goals.filter(x => x && typeof x === 'object').slice(0, 30).map(x => ({
    text: wordDateClampText(x.text, 300),
    done: x.done === true || x.done === 'true'
  })) : [];
  const understanding = WORD_DATE_UNDERSTANDING.includes(String(obj.understanding || '').trim()) ? String(obj.understanding).trim() : '';
  const nextDate = /^\d{4}-\d{2}-\d{2}$/.test(String(obj.next_date || '').trim()) ? String(obj.next_date).trim() : '';
  return {
    v: 1,
    name: wordDateClampText(obj.name, 40),
    place: wordDateClampText(obj.place, 120),
    situation: wordDateClampText(obj.situation, 1000),
    round, stage,
    stage_title: wordDateClampText(obj.stage_title, 120),
    external_stage: normalizeExternalStage(obj.external_stage),
    stage_items: stageItems,
    titles,
    goals,
    content: wordDateClampText(obj.content, 2000),
    understanding,
    reaction: wordDateClampText(obj.reaction, 2000),
    next_date: nextDate,
    notes: wordDateClampText(obj.notes, 1000)
  };
}
/* 자동 채움 필드(이름·회차·현단계 스냅샷)만 있고 교사가 작성한 내용이 없으면 양식을 저장하지 않는다. */
function wordDateReportIsEmpty(rep) {
  if (!rep) return true;
  return !(rep.place || rep.situation || rep.content || rep.reaction || rep.notes || rep.understanding || rep.next_date
    || (rep.goals || []).some(g => String(g.text || '').trim()) || (rep.titles || []).some(t => String(t.title || '').trim()));
}
function serializeWordDateReport(raw) {
  const rep = normalizeWordDateReport(raw);
  if (!rep || wordDateReportIsEmpty(rep)) return '';
  const s = JSON.stringify(rep);
  if (s.length > 16000) fail('bad_request', '말씀데이트 양식 내용이 너무 깁니다. 입력 내용을 줄여 주세요.');
  return s;
}
function wordDateReportOf(ev) {
  return ev ? normalizeWordDateReport(ev.word_date_report) : null;
}
function wordDateRoundTitle(rep) {
  if (!rep) return '';
  const list = (rep.titles || []).filter(t => t && t.title);
  const cur = list.find(t => Number(t.round) === Number(rep.round));
  if (cur) return cur.title;
  const sorted = list.slice().sort((a, b) => a.round - b.round);
  return sorted.length ? sorted[sorted.length - 1].title : '';
}
function wordDateSummaryLine(ev) {
  const rep = wordDateReportOf(ev);
  if (!rep) return '';
  const parts = [];
  if (rep.round) parts.push(`${rep.round}회차`);
  const eh = wordDateRoundTitle(rep);
  if (eh) parts.push(eh);
  if (rep.understanding) parts.push(`이해도 ${rep.understanding}`);
  if (rep.next_date) parts.push(`다음 만남일 ${wordDateFmtDate(rep.next_date)}`);
  return parts.join(' · ');
}
/* 해당 학생의 완료된 말씀데이트 건수 + 1을 회차로 제안 (현재 일정 제외) */
function wordDateNextRound(studentId, excludeEventId) {
  if (!studentId) return 1;
  const n = (state.calendar || []).filter(ev => ev && ev.type === '말씀데이트' && !ev.is_shared && ev.status === CAL_STATUS_DONE
    && Array.isArray(ev.student_ids) && ev.student_ids.includes(studentId) && ev.id !== excludeEventId).length;
  return n + 1;
}
/* 이전 회차 제목 목록 — 완료된 말씀데이트의 word_date_report.titles 누적 (회차 오름차순) */
function wordDatePrevTitles(studentId, currentEventId, currentRound) {
  if (!studentId) return [];
  const byRound = {};
  (state.calendar || []).forEach(ev => {
    if (!ev || ev.type !== '말씀데이트' || ev.is_shared || ev.status !== CAL_STATUS_DONE) return;
    if (!Array.isArray(ev.student_ids) || !ev.student_ids.includes(studentId)) return;
    const rep = wordDateReportOf(ev);
    if (!rep) return;
    (rep.titles || []).forEach(t => {
      if (!t || !t.title || !t.round) return;
      if (ev.id === currentEventId && Number(t.round) === Number(currentRound)) return;
      byRound[Number(t.round)] = t.title;
    });
  });
  return Object.keys(byRound).map(k => ({ round: Number(k), title: byRound[k] })).sort((a, b) => a.round - b.round);
}
/* 현재 작업 중인 단계(0~8): 항목을 모두 채운 단계 다음, 모두 달성했으면 8단계 */
function wordDateFrontierStage(studentId, month) {
  const m = isValidMonth(month) ? month : todayMonth();
  const checked = studentId ? stageCheckedMap(studentId, m) : normalizeStageChecked(null);
  let frontier = 0;
  for (const def of STAGE_DEFS) {
    frontier = def.stage;
    if (!def.items.every(it => checked[it.id])) break;
  }
  const def = STAGE_DEFS.find(d => d.stage === frontier) || STAGE_DEFS[0];
  return { stage: def.stage, title: def.title, items: def.items.map(it => ({ id: it.id, text: it.text, checked: !!checked[it.id] })) };
}
function wordDateAutoFields(studentId, excludeEventId) {
  const s = studentId ? studentById(studentId) : null;
  const round = wordDateNextRound(studentId, excludeEventId);
  const prev = wordDatePrevTitles(studentId, excludeEventId, round);
  const stg = wordDateFrontierStage(studentId);
  return { name: s ? s.name : '', round, prevTitles: prev, stage: stg, external_stage: externalStageOf(s) };
}
function buildWordDateDraft(ev, studentId, dateYmd) {
  const sid = studentId || '';
  const s = sid ? studentById(sid) : null;
  const rep = ev ? wordDateReportOf(ev) : null;
  const date = (ev ? ev.date : (dateYmd || todayYmd())) || todayYmd();
  if (rep) {
    const round = rep.round || wordDateNextRound(sid, ev ? ev.id : '');
    const stg = wordDateFrontierStage(sid);
    const hasStage = rep.stage_items && rep.stage_items.length;
    return {
      eventId: ev ? ev.id : '', studentId: sid,
      name: rep.name || (s ? s.name : ''), date, round,
      place: rep.place || '', situation: rep.situation || '',
      stage: hasStage ? rep.stage : stg.stage,
      stage_title: hasStage ? rep.stage_title : stg.title,
      external_stage: normalizeExternalStage(rep.external_stage) || externalStageOf(s),
      stage_items: hasStage ? rep.stage_items.map(x => ({ ...x })) : stg.items,
      prevTitles: wordDatePrevTitles(sid, ev ? ev.id : '', round),
      titleInput: (rep.titles || []).filter(t => Number(t.round) === Number(round)).map(t => t.title)[0] || '',
      goals: (rep.goals || []).map(g => ({ text: g.text || '', done: g.done === true })),
      content: rep.content || '', understanding: rep.understanding || '',
      reaction: rep.reaction || '', next_date: rep.next_date || '', notes: rep.notes || '',
      hasReport: true
    };
  }
  const auto = wordDateAutoFields(sid, ev ? ev.id : '');
  return {
    eventId: ev ? ev.id : '', studentId: sid,
    name: auto.name, date, round: auto.round,
    place: '', situation: '',
    stage: auto.stage.stage, stage_title: auto.stage.title, external_stage: auto.external_stage, stage_items: auto.stage.items,
    prevTitles: auto.prevTitles, titleInput: '', goals: [],
    content: '', understanding: '', reaction: '', next_date: '', notes: '', hasReport: false
  };
}
function wordDateDraftToReport(d) {
  if (!d) return null;
  const round = Number(d.round);
  const titles = (d.prevTitles || []).map(t => ({ round: Number(t.round), title: String(t.title || '').trim() })).filter(t => t.round && t.title);
  const tInput = String(d.titleInput || '').trim();
  if (tInput && Number.isFinite(round) && round >= 1) {
    const idx = titles.findIndex(t => t.round === round);
    if (idx >= 0) titles[idx].title = tInput; else titles.push({ round, title: tInput });
  }
  titles.sort((a, b) => a.round - b.round);
  const goals = (d.goals || []).map(g => ({ text: String(g.text || '').trim(), done: g.done === true }));
  const stageItems = (d.stage_items || []).map(it => ({ id: it.id, text: it.text, checked: it.checked === true }));
  const rep = normalizeWordDateReport({
    name: d.name, place: d.place, situation: d.situation, round: Number.isFinite(round) ? round : 0,
    stage: d.stage, stage_title: d.stage_title, external_stage: d.external_stage, stage_items: stageItems, titles, goals,
    content: d.content, understanding: d.understanding, reaction: d.reaction, next_date: d.next_date, notes: d.notes
  });
  return rep;
}
/* 🪴말씀데이트🪴 양식 텍스트 그대로 만들기 */
function buildWordDateTemplate(ev, repRaw) {
  const rep = normalizeWordDateReport(repRaw || (ev && ev.word_date_report)) || {};
  const date = ev && ev.date ? ev.date : '';
  const name = rep.name || (ev && Array.isArray(ev.student_names) ? (ev.student_names[0] || '') : '');
  const round = Number(rep.round) || 0;
  const L = [];
  L.push(WORD_DATE_TITLE);
  L.push('');
  L.push(`🔸이름: ${name}`);
  L.push(`🔸만남일: ${wordDateFmtDate(date)}${round ? `(${round}회차)` : ''}`);
  L.push(`🔸장소: ${rep.place || ''}`);
  L.push(`🔸현상황: ${rep.situation || ''}`);
  L.push('');
  const stgItems = Array.isArray(rep.stage_items) ? rep.stage_items : [];
  const extCode = normalizeExternalStage(rep.external_stage);
  L.push(`🔸현단계 : ${extCode ? `외적단계 ${extCode} · ` : ''}${Number(rep.stage) || 0}단계(${rep.stage_title || ''})`);
  if (stgItems.length) stgItems.forEach((it, i) => L.push(`${i + 1}) ${it.text}(${it.checked ? WORD_DATE_MARK_OK : WORD_DATE_MARK_NO})`));
  else L.push('1) –');
  L.push('');
  L.push('1. 제목(누적하여 기록)');
  const titles = (rep.titles || []).filter(t => t && t.title).slice().sort((a, b) => a.round - b.round);
  if (titles.length) titles.forEach(t => L.push(`- ${t.round}회차: ${t.title}`)); else L.push('- 없음');
  L.push('');
  L.push('2. 학습목표');
  const goals = (rep.goals || []).filter(g => g && String(g.text || '').trim());
  if (goals.length) goals.forEach(g => L.push(`- ${g.text}`)); else L.push('- 없음');
  L.push('');
  L.push('3. 내용(간단히)');
  L.push(rep.content || '');
  L.push('');
  L.push('4. 학습목표 달성여부(2번 그대로 적고 ⭕️,❌로 표시)');
  if (goals.length) goals.forEach(g => L.push(`- ${g.text}(${g.done ? WORD_DATE_MARK_OK : WORD_DATE_MARK_NO})`)); else L.push('- 없음');
  L.push('');
  L.push(`5. 이해도: ${rep.understanding || ''}`);
  L.push('');
  L.push('6. 반응(달성여부와 이해도의 근거 포함)');
  L.push(rep.reaction || '');
  L.push('');
  L.push('7. 다음 만남일');
  L.push(rep.next_date ? wordDateFmtDate(rep.next_date) : '');
  L.push('');
  L.push('8. 특이사항');
  L.push(rep.notes || '');
  return L.join('\n');
}
/* 일정 상세 · 학생 프로필 활동 이력에 보여 줄 🪴말씀데이트🪴 카드 */
function wordDateCardHTML(ev, opts) {
  const rep = wordDateReportOf(ev);
  if (!rep) return '';
  const o = opts || {};
  const round = Number(rep.round) || 0;
  const titles = (rep.titles || []).filter(t => t && t.title).slice().sort((a, b) => a.round - b.round);
  const goals = (rep.goals || []).filter(g => g && String(g.text || '').trim());
  const stgItems = rep.stage_items || [];
  const line = (label, val, key) => val ? `<div class="wd-row"><dt>${esc(label)}</dt><dd data-testid="worddate-${key}-${escAttr(ev.id)}">${esc(val)}</dd></div>` : '';
  return `<div class="wd-card ${o.compact ? 'compact' : ''}" data-testid="worddate-card-${escAttr(ev.id)}">
    <div class="wd-card-head">
      <b>${WORD_DATE_TITLE}</b>
      ${round ? `<span class="wd-round-badge">${esc(String(round))}회차</span>` : ''}
      ${o.hideCopy ? '' : `<button type="button" class="btn btn-outline btn-sm wd-copy-btn" data-action="worddate-copy" data-id="${escAttr(ev.id)}" data-testid="worddate-copy-${escAttr(ev.id)}">📋 양식 복사</button>`}
    </div>
    <dl class="wd-list">
      <div class="wd-row"><dt>🔸이름</dt><dd data-testid="worddate-name-${escAttr(ev.id)}">${esc(rep.name || (ev.student_names || [])[0] || '')}</dd></div>
      <div class="wd-row"><dt>🔸만남일</dt><dd>${esc(wordDateFmtDate(ev.date))}${round ? `(${esc(String(round))}회차)` : ''}</dd></div>
      ${line('🔸장소', rep.place, 'place')}
      ${line('🔸현상황', rep.situation, 'situation')}
    </dl>
    <div class="wd-block" data-testid="worddate-stage-${escAttr(ev.id)}">
      <b class="wd-block-title">🔸현단계 : ${normalizeExternalStage(rep.external_stage) ? `<span class="ext-badge" data-stage="${escAttr(normalizeExternalStage(rep.external_stage))}">외적단계 ${esc(normalizeExternalStage(rep.external_stage))}</span> · ` : ''}${esc(String(Number(rep.stage) || 0))}단계(${esc(rep.stage_title || '')})</b>
      <ol class="wd-stage-list">${stgItems.length ? stgItems.map(it => `<li class="${it.checked ? 'on' : 'off'}"><span class="wd-mark" data-checked="${it.checked ? '1' : '0'}">${it.checked ? WORD_DATE_MARK_OK : WORD_DATE_MARK_NO}</span> ${esc(it.text)}</li>`).join('') : '<li>–</li>'}</ol>
    </div>
    <div class="wd-block" data-testid="worddate-titles-${escAttr(ev.id)}">
      <b class="wd-block-title">1. 제목(누적하여 기록)</b>
      <ul class="wd-plain-list">${titles.length ? titles.map(t => `<li data-round="${escAttr(String(t.round))}">- ${esc(String(t.round))}회차: ${esc(t.title)}</li>`).join('') : '<li>- 없음</li>'}</ul>
    </div>
    <div class="wd-block" data-testid="worddate-goals-${escAttr(ev.id)}">
      <b class="wd-block-title">2. 학습목표</b>
      <ul class="wd-plain-list">${goals.length ? goals.map(g => `<li>- ${esc(g.text)}</li>`).join('') : '<li>- 없음</li>'}</ul>
    </div>
    ${rep.content ? `<div class="wd-block"><b class="wd-block-title">3. 내용(간단히)</b><p class="wd-text" data-testid="worddate-content-${escAttr(ev.id)}">${esc(rep.content)}</p></div>` : ''}
    <div class="wd-block" data-testid="worddate-achievements-${escAttr(ev.id)}">
      <b class="wd-block-title">4. 학습목표 달성여부</b>
      <ul class="wd-plain-list">${goals.length ? goals.map((g, i) => `<li data-todo="${i}"><span class="wd-mark" data-done="${g.done ? '1' : '0'}">${g.done ? WORD_DATE_MARK_OK : WORD_DATE_MARK_NO}</span> - ${esc(g.text)}</li>`).join('') : '<li>- 없음</li>'}</ul>
    </div>
    ${rep.understanding ? `<div class="wd-block"><b class="wd-block-title">5. 이해도</b><p><span class="wd-und-badge und-${escAttr(rep.understanding)}" data-testid="worddate-understanding-${escAttr(ev.id)}">${esc(rep.understanding)}</span></p></div>` : ''}
    ${rep.reaction ? `<div class="wd-block"><b class="wd-block-title">6. 반응(달성여부와 이해도의 근거 포함)</b><p class="wd-text" data-testid="worddate-reaction-${escAttr(ev.id)}">${esc(rep.reaction)}</p></div>` : ''}
    ${rep.next_date ? `<div class="wd-block"><b class="wd-block-title">7. 다음 만남일</b><p data-testid="worddate-next-${escAttr(ev.id)}">${esc(wordDateFmtDate(rep.next_date))}</p></div>` : ''}
    ${rep.notes ? `<div class="wd-block"><b class="wd-block-title">8. 특이사항</b><p class="wd-text" data-testid="worddate-notes-${escAttr(ev.id)}">${esc(rep.notes)}</p></div>` : ''}
  </div>`;
}

/* =========================================================
   4-2-2. 목록 페이지네이션 공용 헬퍼 (600명 규모)
   ========================================================= */
function clampPage(page, total, size) {
  const pages = Math.max(1, Math.ceil(Number(total || 0) / size));
  return Math.min(Math.max(1, Number(page) || 1), pages);
}
function pagerInfoText(page, total, size, unit) {
  const pages = Math.max(1, Math.ceil(Number(total || 0) / size));
  const cur = Math.min(Math.max(1, Number(page) || 1), pages);
  if (!total) return `0${unit || '명'}`;
  const from = (cur - 1) * size + 1, to = Math.min(total, cur * size);
  return `${from}–${to} / ${total}${unit || '명'}`;
}
function pagerHTML(opts) {
  const o = opts || {};
  const total = Number(o.total) || 0, size = o.size || 24;
  if (total <= size) return '';
  const pages = Math.max(1, Math.ceil(total / size));
  const cur = clampPage(o.page, total, size);
  const scope = o.scope || '';
  const testid = o.testid || (scope ? `${scope}-pager` : 'pager');
  const winStart = Math.max(1, Math.min(cur - 2, pages - 4));
  const winEnd = Math.min(pages, winStart + 4);
  const nums = [];
  for (let p = winStart; p <= winEnd; p++) nums.push(p);
  const numBtn = p => `<button type="button" class="pager-num ${p === cur ? 'active' : ''}" data-action="pager-go" data-scope="${escAttr(scope)}" data-page="${p}" data-testid="${escAttr(testid)}-num-${p}" aria-current="${p === cur ? 'page' : 'false'}">${p}</button>`;
  return `<nav class="pager" data-testid="${escAttr(testid)}" data-page="${cur}" data-pages="${pages}" aria-label="${escAttr(o.label || '페이지 이동')}">
    <span class="pager-info" data-testid="${escAttr(testid)}-info">${esc(pagerInfoText(cur, total, size, o.unit || '명'))}</span>
    <div class="pager-btns">
      <button type="button" class="btn btn-ghost btn-sm pager-btn" data-action="pager-prev" data-scope="${escAttr(scope)}" data-testid="${escAttr(testid)}-prev" ${cur <= 1 ? 'disabled' : ''} aria-label="이전 페이지">${icon('back', 13)} 이전</button>
      ${winStart > 1 ? `${numBtn(1)}<span class="pager-dots">…</span>` : ''}
      ${nums.map(numBtn).join('')}
      ${winEnd < pages ? `<span class="pager-dots">…</span>${numBtn(pages)}` : ''}
      <button type="button" class="btn btn-ghost btn-sm pager-btn" data-action="pager-next" data-scope="${escAttr(scope)}" data-testid="${escAttr(testid)}-next" ${cur >= pages ? 'disabled' : ''} aria-label="다음 페이지">다음 ${icon('chevron', 13)}</button>
    </div>
  </nav>`;
}
const PAGER_SCOPE_STATE = { list: 'listPage', att: 'attPage', dues: 'duesPage', stage: 'stagePage', 'stage-missed': 'stageMissedPage', placement: 'placementPage' };
function handlePagerClick(scope, page) {
  const key = PAGER_SCOPE_STATE[scope];
  if (!key) return;
  state[key] = Math.max(1, Number(page) || 1);
  if (scope === 'placement') { updatePlacementList(); const card = document.querySelector('.placement-list-card'); if (card && card.scrollIntoView) { try { card.scrollIntoView({ block: 'start' }); } catch (e) {} } return; }
  rerenderKeepScroll();
}

function validateCalendarInput(input, students) {
  const date = String((input && input.date) || '').trim();
  if (!parseYmd(date)) fail('bad_request', '날짜는 YYYY-MM-DD 형식으로 입력해 주세요.');
  const type = String((input && input.type) || '').trim();
  if (!CAL_TYPES.includes(type)) fail('bad_request', '일정 유형이 올바르지 않습니다.');
  let title = String((input && input.title) || '').trim();
  if (!title) title = type;
  if (title.length > 60) fail('bad_request', '제목은 60자 이하로 입력해 주세요.');
  const hhmm = /^([01]\d|2[0-3]):([0-5]\d)$/;
  const start_time = String((input && input.start_time) || '').trim();
  const end_time = String((input && input.end_time) || '').trim();
  if (start_time && !hhmm.test(start_time)) fail('bad_request', '시작 시간은 HH:MM 형식으로 입력해 주세요.');
  if (end_time && !hhmm.test(end_time)) fail('bad_request', '종료 시간은 HH:MM 형식으로 입력해 주세요.');
  if (start_time && end_time && end_time <= start_time) fail('bad_request', '종료 시간은 시작 시간보다 늦어야 합니다.');
  const status = CAL_STATUSES.includes(String((input && input.status) || '').trim()) ? String(input.status).trim() : CAL_STATUS_PLANNED;
  let activity = String((input && input.activity) || '').trim();
  /* 말씀데이트 양식: word_date_report(JSON 문자열) — 말씀데이트 유형에서만 저장 */
  let word_date_report = '';
  if (type === '말씀데이트' && input && input.word_date_report !== undefined && input.word_date_report !== null) {
    const repRaw = normalizeWordDateReport(input.word_date_report);
    if (repRaw && !wordDateReportIsEmpty(repRaw)) {
      if (!activity && repRaw.content) activity = repRaw.content.slice(0, 1000);
      word_date_report = JSON.stringify(repRaw);
      if (word_date_report.length > 16000) fail('bad_request', '말씀데이트 양식 내용이 너무 깁니다. 입력 내용을 줄여 주세요.');
    }
  }
  if (status === CAL_STATUS_DONE && !activity) fail('bad_request', type === '말씀데이트' ? '진행 완료로 저장하려면 말씀데이트 “3. 내용” 또는 진행한 활동 내용을 입력해 주세요.' : '진행 완료로 저장하려면 진행한 활동 내용을 입력해 주세요.');
  if (activity.length > 1000) fail('bad_request', '활동 내용은 1000자 이하로 입력해 주세요.');
  const memo = String((input && input.memo) || '').trim();
  if (memo.length > 300) fail('bad_request', '메모는 300자 이하로 입력해 주세요.');
  let student_ids = [];
  if (CAL_STUDENT_TYPES.includes(type) && Array.isArray(input && input.student_ids)) {
    input.student_ids.forEach(v => { const id = String(v || '').trim(); if (id && !student_ids.includes(id)) student_ids.push(id); });
  }
  const byId = {};
  (students || []).forEach(s => { byId[s.id] = s; });
  for (const id of student_ids) { if (!byId[id]) fail('not_found', '대상 학생 정보를 찾을 수 없습니다.'); }
  const student_names = student_ids.map(id => byId[id].name);
  return { date, type, title, start_time, end_time, student_ids, student_names, memo, status, activity, word_date_report };
}
function calWeekRange(anchorYmd) { return attPeriodRange('week', anchorYmd || todayYmd()); }
function shiftCalAnchor(delta) {
  const cur = parseYmd(state.calAnchor || todayYmd()) || parseYmd(todayYmd());
  if (state.calMode === 'week') cur.setDate(cur.getDate() + delta * 7);
  else { const d = new Date(cur.getFullYear(), cur.getMonth() + delta, 1); cur.setTime(d.getTime()); }
  state.calAnchor = ymdOf(cur);
  render();
}
function buildWeeklyReportData(events, weekStart, weekEnd, me) {
  const inWeek = (events || []).filter(ev => !ev.is_shared && ev.status === CAL_STATUS_DONE && CAL_REPORT_TYPES.includes(ev.type) && ev.date >= weekStart && ev.date <= weekEnd);
  /* 교사는 본인 활동만, 주교사는 자기 학년 범위(이미 조회 범위로 걸러진 목록), 과장 이상·서무는 전체 */
  const scoped = (me && !isManagerUp(me) && isTeacherRole(me.role)) ? inWeek.filter(ev => ev.teacher_id === me.id) : inWeek;
  const byType = {}; CAL_REPORT_TYPES.forEach(t => { byType[t] = 0; });
  const byStudent = {}, byTeacher = {};
  scoped.forEach(ev => {
    byType[ev.type] = (byType[ev.type] || 0) + 1;
    const tk = ev.teacher_name || '';
    if (!byTeacher[tk]) byTeacher[tk] = { name: tk, total: 0, byType: {} };
    byTeacher[tk].total++; byTeacher[tk].byType[ev.type] = (byTeacher[tk].byType[ev.type] || 0) + 1;
    const ids = Array.isArray(ev.student_ids) ? ev.student_ids : [];
    const names = Array.isArray(ev.student_names) ? ev.student_names : [];
    ids.forEach((id, i) => {
      const nm = names[i] || (studentById(id) || {}).name || id;
      if (!byStudent[nm]) byStudent[nm] = { name: nm, total: 0, byType: {}, events: [] };
      byStudent[nm].total++; byStudent[nm].byType[ev.type] = (byStudent[nm].byType[ev.type] || 0) + 1; byStudent[nm].events.push(ev.id);
    });
  });
  const total = scoped.length;
  const studentList = Object.values(byStudent).sort((a, b) => b.total - a.total || String(a.name).localeCompare(String(b.name), 'ko'));
  const teacherList = Object.values(byTeacher).sort((a, b) => b.total - a.total || String(a.name).localeCompare(String(b.name), 'ko'));
  const list = scoped.slice().sort((a, b) => String(a.date + ' ' + (a.start_time || '')).localeCompare(String(b.date + ' ' + (b.start_time || ''))));
  const wordDates = list.filter(ev => ev.type === '말씀데이트' && wordDateReportOf(ev)).map(ev => ({ event: ev, report: wordDateReportOf(ev), summary: wordDateSummaryLine(ev) }));
  return { weekStart, weekEnd, total, byType, studentList, teacherList, list, wordDates };
}
function calTypeSummaryText(obj) {
  return CAL_REPORT_TYPES.filter(t => (obj && obj[t]) > 0).map(t => `${t} ${obj[t]}`).join(' · ');
}
function buildWeeklyReportText(report) {
  const r = report;
  const fmtD = ymd => { const d = parseYmd(ymd); return d ? `${d.getMonth() + 1}/${d.getDate()}(${CAL_DOW_KO[d.getDay()]})` : ymd; };
  const lines = [];
  lines.push(`[교사 주간보고서] ${r.weekStart} ~ ${r.weekEnd}`);
  lines.push(`기간: ${r.weekStart} ~ ${r.weekEnd}`);
  lines.push('');
  lines.push('■ 유형별 건수');
  CAL_REPORT_TYPES.forEach(t => lines.push(`- ${t}: ${r.byType[t] || 0}건`));
  lines.push(`- 합계: ${r.total}건`);
  lines.push('');
  lines.push('■ 학생별');
  if (!r.studentList.length) lines.push('- 없음');
  r.studentList.forEach(s => lines.push(`- ${s.name}: ${s.total}건 (${calTypeSummaryText(s.byType)})`));
  lines.push('');
  lines.push('■ 교사별');
  if (!r.teacherList.length) lines.push('- 없음');
  r.teacherList.forEach(t => lines.push(`- ${t.name}: ${t.total}건 (${calTypeSummaryText(t.byType)})`));
  lines.push('');
  lines.push('■ 활동 내역');
  if (!r.list.length) lines.push('- 진행 완료된 말씀데이트·심방·상담 활동이 없습니다.');
  r.list.forEach(ev => {
    const who = (ev.student_names || []).join(', ');
    lines.push(`- ${fmtD(ev.date)} [${ev.type}] ${ev.title}${who ? ` · 대상: ${who}` : ''} · 담당: ${ev.teacher_name || ''}`);
    if (ev.activity) lines.push(`  진행 내용: ${ev.activity}`);
    if (ev.type === '말씀데이트' && wordDateReportOf(ev)) {
      const rep = wordDateReportOf(ev);
      const brief = wordDateSummaryLine(ev);
      if (brief) lines.push(`  말씀데이트: ${brief}`);
      const goals = (rep.goals || []).filter(g => g && String(g.text || '').trim());
      if (goals.length) lines.push(`  학습목표: ${goals.map(g => `${g.text}(${g.done ? WORD_DATE_MARK_OK : WORD_DATE_MARK_NO})`).join(' / ')}`);
      if (rep.notes) lines.push(`  특이사항: ${rep.notes}`);
    }
  });
  return lines.join('\n');
}

/* =========================================================
   4-3-1. 0~8단계 성장 체크리스트 · 만남(말씀데이트·심방) 자동 집계 헬퍼
   ========================================================= */
function normalizeStageChecked(src) {
  let obj = src;
  if (typeof obj === 'string') { try { obj = JSON.parse(obj); } catch (e) { obj = {}; } }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) obj = {};
  const out = {};
  STAGE_ITEM_IDS.forEach(id => { out[id] = obj[id] === true || obj[id] === 'true' || obj[id] === 'TRUE'; });
  return out;
}
function stageTrueMap(checked) {
  const out = {};
  STAGE_ITEM_IDS.forEach(id => { if (checked && checked[id] === true) out[id] = true; });
  return out;
}
/* 1년 데이터(7,200건 체크리스트 · 6천여 일정) 성능용 인덱스 */
let __stageIndexCache = null;
function stageIndex() {
  const sc = state.stageChecks || [];
  const cal = state.calendar || [];
  if (__stageIndexCache && __stageIndexCache.sc === sc && __stageIndexCache.scLen === sc.length && __stageIndexCache.cal === cal && __stageIndexCache.calLen === cal.length) return __stageIndexCache;
  const recBySM = new Map();
  sc.forEach(r => { if (r) recBySM.set(r.student_id + '|' + r.month, r); });
  const meetByS = new Map();
  cal.forEach(ev => {
    if (!ev || ev.is_shared || ev.status !== CAL_STATUS_DONE || !STAGE_MEETING_TYPES.includes(ev.type)) return;
    const d = String(ev.date || '');
    if (!d) return;
    (Array.isArray(ev.student_ids) ? ev.student_ids : []).forEach(sid => {
      let m = meetByS.get(sid);
      if (!m) { m = { dates: [], byMonth: new Map(), events: [] }; meetByS.set(sid, m); }
      m.dates.push(d); m.events.push(ev);
      const mon = d.slice(0, 7);
      m.byMonth.set(mon, (m.byMonth.get(mon) || 0) + 1);
    });
  });
  meetByS.forEach(m => m.dates.sort());
  __stageIndexCache = { sc, scLen: sc.length, cal, calLen: cal.length, recBySM, meetByS };
  return __stageIndexCache;
}
function invalidateStageIndex() { __stageIndexCache = null; }
function stageCheckRecordFor(studentId, month) {
  return stageIndex().recBySM.get(studentId + '|' + month) || null;
}
function stageCheckedMap(studentId, month) {
  const rec = stageCheckRecordFor(studentId, month);
  return normalizeStageChecked(rec ? rec.checked_items : null);
}
function stageCheckedCountOf(checked) {
  let n = 0;
  STAGE_ITEM_IDS.forEach(id => { if (checked && checked[id]) n++; });
  return n;
}
function stageAchievedList(checked) {
  const out = [];
  STAGE_DEFS.forEach(def => {
    if (def.items.every(it => checked && checked[it.id])) out.push(def.stage);
  });
  return out;
}
function stageRecordFor(studentId, month) {
  const rec = stageCheckRecordFor(studentId, month);
  const checked = normalizeStageChecked(rec ? rec.checked_items : null);
  return { rec, checked, checks: stageCheckedCountOf(checked), achieved: stageAchievedList(checked) };
}
/* 말씀데이트 · 심방 완료 일정 = 만남 기록 (이중 입력 없이 교사 캘린더에서 자동 집계) */
function stageMeetingEvents(studentId) {
  const m = stageIndex().meetByS.get(studentId);
  return m ? m.events : [];
}
function stageMeetingCount(studentId, month) {
  const m = stageIndex().meetByS.get(studentId);
  return m ? (m.byMonth.get(month) || 0) : 0;
}
function stageLastMeeting(studentId) {
  const m = stageIndex().meetByS.get(studentId);
  return m && m.dates.length ? m.dates[m.dates.length - 1] : '';
}
function stageDaysBetween(fromYmd, toYmd) {
  const a = parseYmd(fromYmd), b = parseYmd(toYmd);
  if (!a || !b) return null;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}
function stageDaysSinceLastMeeting(studentId) {
  const last = stageLastMeeting(studentId);
  if (!last) return null;
  const d = stageDaysBetween(last, todayYmd());
  return d === null ? null : Math.max(0, d);
}
function prevMonthOf(month) { return shiftMonth(month, -1); }
/* 월별 단계 상태: 그 달에 체크된 항목도 없고 만나 한 번도 없으면 빈칸(null, 미측정) */
function stageMonthStatus(studentId, month) {
  const r = stageRecordFor(studentId, month);
  const meetings = stageMeetingCount(studentId, month);
  const blank = r.checks === 0 && meetings === 0;
  const stage = blank ? null : (r.achieved.length ? Math.max.apply(null, r.achieved) : 0);
  return { month, stage, checks: r.checks, meetings, blank, achieved: r.achieved, rec: r.rec };
}
function stageChangeOf(studentId, month) {
  const cur = stageMonthStatus(studentId, month);
  const prev = stageMonthStatus(studentId, prevMonthOf(month));
  if (cur.stage === null || prev.stage === null) return '';
  if (cur.stage > prev.stage) return 'up';
  if (cur.stage < prev.stage) return 'down';
  return 'same';
}
function stageChangeLabel(kind) { return kind === 'up' ? '▲ 상향' : kind === 'down' ? '▼ 하향' : kind === 'same' ? '= 유지' : ''; }
function stageChangeClass(kind) { return kind === 'up' ? 'up' : kind === 'down' ? 'down' : kind === 'same' ? 'same' : 'none'; }
function stageMeetingSummary(studentId, month) {
  const thisCount = stageMeetingCount(studentId, month);
  const prevCount = stageMeetingCount(studentId, prevMonthOf(month));
  const lastDate = stageLastMeeting(studentId);
  const elapsed = stageDaysSinceLastMeeting(studentId);
  return { thisCount, prevCount, lastDate, elapsed, consecutiveZero: thisCount === 0 && prevCount === 0 };
}
function stageSummarize(month) {
  const list = (state.students || []).map(s => {
    const st = stageMonthStatus(s.id, month);
    const change = stageChangeOf(s.id, month);
    const meet = stageMeetingSummary(s.id, month);
    return { student: s, stage: st.stage, blank: st.blank, change, meet };
  });
  const measured = list.filter(x => x.stage !== null);
  const avg = measured.length ? Math.round((measured.reduce((a, x) => a + x.stage, 0) / measured.length) * 10) / 10 : null;
  return {
    month, list, measured, avg,
    up: list.filter(x => x.change === 'up').length,
    down: list.filter(x => x.change === 'down').length,
    missed: list.filter(x => x.meet.consecutiveZero)
  };
}
/* 추이 그래프용 월 목록: 기준 월에서 거슬러 올라가되 데모 시작 월(2026-10) 이전은 표시하지 않음 */
function stageTrendMonths(anchor, maxCount) {
  const out = [];
  let m = anchor;
  for (let i = 0; i < (maxCount || 6); i++) {
    out.unshift(m);
    if (m <= STAGE_START_MONTH) break;
    m = shiftMonth(m, -1);
  }
  return out;
}
function stageTrendSeries(studentId, anchor, maxCount) {
  return stageTrendMonths(anchor, maxCount).map(m => ({ month: m, stage: stageMonthStatus(studentId, m).stage }));
}
/* 월별 단계 추이 SVG 꺾은선 그래프 */
function buildStageTrendSvg(series, opts) {
  const o = opts || {};
  const W = 560, H = 220, padL = 74, padR = 44, padT = 34, padB = 38;
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const n = Math.max(1, series.length);
  const xOf = i => n === 1 ? padL + innerW / 2 : padL + (innerW * i) / (n - 1);
  const yOf = v => padT + innerH - (innerH * Math.max(0, Math.min(STAGE_MAX, v)) / STAGE_MAX);
  let grid = '';
  for (let v = 0; v <= STAGE_MAX; v++) {
    const y = yOf(v).toFixed(1);
    grid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#e2e8f0" stroke-width="1"${v === 0 ? '' : ' stroke-dasharray="3 3"'}/>`;
    grid += `<text x="${padL - 10}" y="${Number(y) + 3.5}" text-anchor="end" class="stage-trend-tick">${v}</text>`;
  }
  let labels = '';
  series.forEach((p, i) => {
    const x = xOf(i).toFixed(1);
    const mm = Number(String(p.month).slice(5, 7));
    labels += `<text x="${x}" y="${H - 14}" text-anchor="middle" class="stage-trend-month">${mm}월</text>`;
  });
  let paths = '';
  let cur = [];
  const flush = () => {
    if (!cur.length) return;
    paths += `<path d="${cur.map((s, k) => `${k ? 'L' : 'M'}${s.x.toFixed(1)} ${s.y.toFixed(1)}`).join(' ')}" class="stage-trend-line"/>`;
    cur = [];
  };
  let dots = '';
  let blanks = '';
  series.forEach((p, i) => {
    const x = xOf(i);
    if (p.stage === null || p.stage === undefined) {
      flush();
      blanks += `<text x="${x.toFixed(1)}" y="${(padT + innerH - 6).toFixed(1)}" text-anchor="middle" class="stage-trend-blank">미측정</text>`;
      return;
    }
    const y = yOf(p.stage);
    cur.push({ x, y });
    /* 첫·마지막 데이터 라벨은 바깥쪽 정렬해 Y축 눈금 숫자·그래프 밖으로 넘치지 않게 한다 (2단계↔2 겹침 방지) */
    const anchor = i === 0 ? 'start' : (i === n - 1 ? 'end' : 'middle');
    const lx = i === 0 ? x + 2 : (i === n - 1 ? x - 2 : x);
    dots += `<g class="stage-trend-pt" data-month="${escAttr(p.month)}" data-stage="${p.stage}"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5"/><text x="${lx.toFixed(1)}" y="${(y - 12).toFixed(1)}" text-anchor="${anchor}" class="stage-trend-val">${p.stage}단계</text></g>`;
  });
  flush();
  return `<svg class="stage-trend-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escAttr(o.label || '단계향상 추이')}" data-testid="${escAttr(o.testid || 'stage-trend-svg')}"${o.studentId ? ` data-student-id="${escAttr(o.studentId)}"` : ''}>${grid}${labels}${paths}${dots}${blanks}</svg>`;
}

/* =========================================================
   4-4. 룸 신청 · 문화부 협조 헬퍼
   ========================================================= */
function timeToMin(t) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(t || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}
function roomById(id) { return (state.rooms || []).find(r => r.id === id) || null; }
function roomsSorted(rooms) {
  return (rooms || []).slice().sort((a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0) || String(a.name || '').localeCompare(String(b.name || ''), 'ko'));
}
function roomBookingConflict(bookings, roomId, date, start, end, ignoreId) {
  const s = timeToMin(start), e = timeToMin(end);
  return (bookings || []).find(b => b.id !== ignoreId && b.room_id === roomId && b.date === date && b.status !== '반려' && timeToMin(b.start_time) < e && s < timeToMin(b.end_time)) || null;
}
function roomBookingBadge(status) {
  const cls = ROOM_STATUS_CLASS[status] || 'pending';
  return `<span class="room-status-badge room-status-${cls}" data-status="${escAttr(status)}">${esc(status)}</span>`;
}
function cultureStatusBadge(status) {
  const cls = CULTURE_STATUS_CLASS[status] || 'requested';
  return `<span class="culture-status-badge culture-status-${cls}" data-status="${escAttr(status)}">${esc(status)}</span>`;
}
function normalizeDateTimeText(v) {
  const s = String(v || '').trim().replace('T', ' ').slice(0, 16);
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s) ? s : s;
}
function datetimeLocalValue(v) {
  const s = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s)) return s.replace(' ', 'T');
  return s;
}

/* =========================================================
   5. 데모 스토어 (localStorage)
   ---------------------------------------------------------
   v8부터 1년치 데이터(출결 6만여 건 · 회비 7,200건 · 체크리스트 7,200건 · 캘린더 6천여 건)를
   그대로 JSON으로 저장하면 localStorage 5MB를 넘기므로, 배열을 그리드 문자 인코딩/컬럼 인코딩으로
   압축해 저장하고 불러올 때 원래 객체 모양으로 복원한다. (pack: 'v8d')
   - 출결 : (예배일 × 학생) 셀 1글자(상태 5종 × 사유 7종) + 희소 예외 맵(메모·스냅샷·기록자·수정시각)
   - 회비 : (월 × 학생) 셀 2글자(상태·납부일) + 희소 예외 맵(금액·메모·납부일·기록자·수정시각)
   - 성장 체크리스트 : (월 × 학생) 토큰 1개 — 접두형 'p<개수>' 또는 비트마스크 'b<36진>'
   - 교사 캘린더 : 컬럼 배열 + 문자열 테이블(말씀데이트 양식은 사전 치환으로 압축) + 희소 예외 맵
   - 학생 : 컬럼 배열(키 이름 1회)
   사용자 수정분은 같은 인코딩 안에 덮어쓰기/예외 맵/추가 행(extra)으로 반영되어 새로고침 뒤에도 유지된다.
   ========================================================= */
const DEMO_PACK_TAG = 'v8d';
const PACK64 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_';
const PACK_EMPTY = '.';
const PACK64_MAP = (() => { const m = {}; for (let i = 0; i < PACK64.length; i++) m[PACK64.charAt(i)] = i; return m; })();

function packStrTable() {
  const list = [''];
  const map = new Map([['', 0]]);
  return {
    list,
    idx(s) {
      const v = s === null || s === undefined ? '' : String(s);
      if (map.has(v)) return map.get(v);
      const i = list.length;
      list.push(v); map.set(v, i);
      return i;
    }
  };
}
/* ---------- 학생 (컬럼 배열) ---------- */
const STU_PACK_COLS = ['id', 'name', 'grade', 'department', 'birthdate', 'club', 'photo_url', 'external_stage']
  .concat(DEMO_STUDENT_SCORE_KEYS).concat(['updated_at', 'duties', 'duty_history']);
function packStudents(students) {
  const list = students || [];
  const x = {};
  const rows = list.map((s, i) => {
    let extra = null;
    Object.keys(s).forEach(k => { if (!STU_PACK_COLS.includes(k)) { (extra = extra || {})[k] = s[k]; } });
    if (extra) x[i] = extra;
    return STU_PACK_COLS.map(k => { const v = s[k]; return (v === undefined || v === '') ? 0 : v; });
  });
  const out = { c: STU_PACK_COLS, r: rows };
  if (Object.keys(x).length) out.x = x;
  return out;
}
function unpackStudents(P) {
  const cols = (P && P.c) || STU_PACK_COLS;
  const numCols = new Set(DEMO_STUDENT_SCORE_KEYS);
  return ((P && P.r) || []).map((row, i) => {
    const o = {};
    cols.forEach((k, j) => { const v = row[j]; o[k] = (v === 0 && !numCols.has(k)) ? '' : v; });
    if (P && P.x && P.x[i]) Object.assign(o, P.x[i]);
    return o;
  });
}
/* ---------- 출결 (그리드 1글자 + 희소 예외) ---------- */
function packAttendance(d, stuIdx, n, byTab, baseBy, bys) {
  const rows = d.attendance || [];
  const svcs = [];
  const svcMap = new Map();
  rows.forEach(r => { if (r && r.archived !== true) { const k = `${r.date}|${r.service_type}`; if (!svcMap.has(k)) { svcMap.set(k, -1); svcs.push(k); } } });
  svcs.sort();
  svcs.forEach((k, i) => svcMap.set(k, i));
  const S = svcs.length;
  const code = new Array(S * n).fill(PACK_EMPTY);
  const memo = {}, snap = {}, by = {}, upd = {};
  const extra = [];
  rows.forEach(r => {
    if (!r) return;
    const ui = stuIdx.has(r.student_id) ? stuIdx.get(r.student_id) : -1;
    const key = `${r.date}|${r.service_type}`;
    const si = svcMap.has(key) ? svcMap.get(key) : -1;
    const stI = ATT_STATUSES.indexOf(r.status);
    if (r.archived === true || ui < 0 || si < 0 || stI < 0) { extra.push(deepClone(r)); return; }
    const cell = si * n + ui;
    if (code[cell] !== PACK_EMPTY) { extra.push(deepClone(r)); return; }
    const rsI = (stI === 0 || !ATT_REASONS.includes(r.reason)) ? 0 : 1 + ATT_REASONS.indexOf(r.reason);
    code[cell] = PACK64.charAt(stI * 8 + rsI);
    const stu = d.students[ui];
    if (r.student_name !== stu.name || r.grade !== stu.grade || r.department !== stu.department) {
      snap[cell] = [r.student_id || '', r.student_name || '', r.grade || '', r.department || ''];
    }
    const m = r.memo || '';
    if (m) memo[cell] = String(m);
    const bv = r.recorded_by || '';
    if (bv !== (bys[baseBy[ui]] || '')) by[cell] = byTab.idx(bv);
    const defUpd = `${r.date}T11:00:00.000Z`;
    if (r.updated_at !== defUpd) upd[cell] = r.updated_at || '';
  });
  const out = { svcs, codes: code.join(''), extra };
  if (Object.keys(memo).length) out.memo = memo;
  if (Object.keys(snap).length) out.snap = snap;
  if (Object.keys(by).length) out.by = by;
  if (Object.keys(upd).length) out.upd = upd;
  return out;
}
function unpackAttendance(P, students, bys, baseBy) {
  const svcs = (P && P.svcs) || [];
  const S = svcs.length, n = students.length;
  const codes = (P && P.codes) || '';
  const memo = (P && P.memo) || {};
  const snap = (P && P.snap) || {};
  const byX = (P && P.by) || {};
  const upd = (P && P.upd) || {};
  const out = [];
  let seq = 0;
  for (let u = 0; u < n; u++) {
    const stu = students[u];
    const baseName = bys[baseBy[u]] || '';
    for (let s = 0; s < S; s++) {
      const cell = s * n + u;
      const ch = codes.charAt(cell);
      if (!ch || ch === PACK_EMPTY) continue;
      const v = PACK64_MAP[ch];
      if (v === undefined) continue;
      const stI = Math.floor(v / 8), rsI = v % 8;
      const key = svcs[s] || '|';
      const cut = key.indexOf('|');
      const date = key.slice(0, cut), service_type = key.slice(cut + 1);
      const st = ATT_STATUSES[stI] || ATT_MAIN_STATUS;
      const reason = rsI > 0 ? (ATT_REASONS[rsI - 1] || '') : '';
      const sn = snap[cell];
      const m = memo[cell];
      seq += 1;
      out.push({
        id: 'A' + String(seq).padStart(5, '0'), date, service_type,
        student_id: sn ? sn[0] : stu.id, student_name: sn ? sn[1] : stu.name,
        grade: sn ? sn[2] : stu.grade, department: sn ? sn[3] : stu.department,
        status: st, reason: st === ATT_MAIN_STATUS ? '' : reason,
        memo: (m !== undefined && m !== null) ? m : '',
        recorded_by: (byX[cell] !== undefined && byX[cell] !== null) ? (bys[byX[cell]] || '') : baseName,
        updated_at: (upd[cell] !== undefined && upd[cell] !== null) ? upd[cell] : `${date}T11:00:00.000Z`
      });
    }
  }
  /* 그리드에 담지 못한 행(아카이브 · 중복 등)은 뒤에 그대로 붙인다 */
  ((P && P.extra) || []).forEach(r => {
    seq += 1;
    const row = deepClone(r);
    if (!row.id) row.id = 'A' + String(seq).padStart(5, '0');
    out.push(row);
  });
  return out;
}
/* ---------- 회비 (월 × 학생, 셀 2글자) ---------- */
function packDues(d, stuIdx, n, byTab, baseBy, bys) {
  const rows = d.dues || [];
  const months = [];
  const monthMap = new Map();
  rows.forEach(r => { if (r && r.month && !monthMap.has(r.month)) { monthMap.set(r.month, -1); months.push(r.month); } });
  months.sort();
  months.forEach((m, i) => monthMap.set(m, i));
  const M = months.length;
  const code = new Array(M * n * 2).fill(PACK_EMPTY);
  const amtX = {}, memoX = {}, dateX = {}, byX = {}, updX = {};
  const extra = [];
  rows.forEach(r => {
    if (!r) return;
    const ui = stuIdx.has(r.student_id) ? stuIdx.get(r.student_id) : -1;
    const mi = monthMap.has(r.month) ? monthMap.get(r.month) : -1;
    const stI = DUES_STATUSES.indexOf(r.status);
    if (ui < 0 || mi < 0 || stI < 0) { extra.push(deepClone(r)); return; }
    const cell = mi * n + ui;
    if (code[cell * 2] !== PACK_EMPTY) { extra.push(deepClone(r)); return; }
    const month = r.month;
    const pd = String(r.paid_date || '');
    let day = 0;
    const md = /^(\d{4}-\d{2})-(\d{2})$/.exec(pd);
    if (md && md[1] === month) day = Number(md[2]);
    else if (pd) dateX[cell] = pd;
    code[cell * 2] = PACK64.charAt(stI);
    code[cell * 2 + 1] = PACK64.charAt(Math.max(0, Math.min(63, day)));
    const defAmt = stI === 2 ? 0 : DUES_DEFAULT_AMOUNT;
    const amt = Number(r.amount) || 0;
    if (amt !== defAmt) amtX[cell] = amt;
    const defMemo = stI === 2 ? '형편상 면제' : '';
    if ((r.memo || '') !== defMemo) memoX[cell] = r.memo || '';
    const bv = r.updated_by || '';
    if (bv !== (bys[baseBy[ui]] || '')) byX[cell] = byTab.idx(bv);
    const defUpd = `${pd || `${month}-06`}T12:00:00.000Z`;
    if (r.updated_at !== defUpd) updX[cell] = r.updated_at || '';
  });
  const out = { months, codes: code.join(''), extra };
  if (Object.keys(amtX).length) out.amt = amtX;
  if (Object.keys(memoX).length) out.memo = memoX;
  if (Object.keys(dateX).length) out.date = dateX;
  if (Object.keys(byX).length) out.by = byX;
  if (Object.keys(updX).length) out.upd = updX;
  return out;
}
function unpackDues(P, students, bys, baseBy) {
  const months = (P && P.months) || [];
  const M = months.length, n = students.length;
  const codes = (P && P.codes) || '';
  const amtX = (P && P.amt) || {}, memoX = (P && P.memo) || {}, dateX = (P && P.date) || {};
  const byX = (P && P.by) || {}, updX = (P && P.upd) || {};
  const out = [];
  let seq = 0;
  for (let u = 0; u < n; u++) {
    const baseName = bys[baseBy[u]] || '';
    for (let m = 0; m < M; m++) {
      const cell = m * n + u;
      const c0 = codes.charAt(cell * 2);
      if (!c0 || c0 === PACK_EMPTY) continue;
      const stI = PACK64_MAP[c0];
      if (stI === undefined) continue;
      const day = PACK64_MAP[codes.charAt(cell * 2 + 1)] || 0;
      const month = months[m];
      const status = DUES_STATUSES[stI] || '미납';
      const paid_date = (dateX[cell] !== undefined && dateX[cell] !== null) ? dateX[cell] : (day ? `${month}-${pad2(day)}` : '');
      const amount = (amtX[cell] !== undefined && amtX[cell] !== null) ? Number(amtX[cell]) : (stI === 2 ? 0 : DUES_DEFAULT_AMOUNT);
      const memo = (memoX[cell] !== undefined && memoX[cell] !== null) ? memoX[cell] : (stI === 2 ? '형편상 면제' : '');
      seq += 1;
      out.push({
        id: 'D' + String(seq).padStart(5, '0'), student_id: students[u].id, month, amount, status, paid_date, memo,
        updated_by: (byX[cell] !== undefined && byX[cell] !== null) ? (bys[byX[cell]] || '') : baseName,
        updated_at: (updX[cell] !== undefined && updX[cell] !== null) ? updX[cell] : `${paid_date || `${month}-06`}T12:00:00.000Z`
      });
    }
  }
  ((P && P.extra) || []).forEach(r => {
    seq += 1;
    const row = deepClone(r);
    if (!row.id) row.id = 'D' + String(seq).padStart(5, '0');
    out.push(row);
  });
  return out;
}
/* ---------- 성장 체크리스트 (월 × 학생, 토큰 1개) ---------- */
function packStageChecks(d, stuIdx, n, byTab, baseBy, bys) {
  const rows = d.stageChecks || [];
  const months = [];
  const monthMap = new Map();
  rows.forEach(r => { if (r && r.month && !monthMap.has(r.month)) { monthMap.set(r.month, -1); months.push(r.month); } });
  months.sort();
  months.forEach((m, i) => monthMap.set(m, i));
  const M = months.length;
  const toks = new Array(M * n).fill(PACK_EMPTY);
  const byX = {}, updX = {};
  const extra = [];
  const known = new Set(STAGE_ITEM_IDS);
  rows.forEach(r => {
    if (!r) return;
    const ui = stuIdx.has(r.student_id) ? stuIdx.get(r.student_id) : -1;
    const mi = monthMap.has(r.month) ? monthMap.get(r.month) : -1;
    if (ui < 0 || mi < 0) { extra.push(deepClone(r)); return; }
    const cell = mi * n + ui;
    if (toks[cell] !== PACK_EMPTY) { extra.push(deepClone(r)); return; }
    const raw = r.checked_items || {};
    let unknown = false;
    Object.keys(raw).forEach(k => { if (!known.has(k) && (raw[k] === true || raw[k] === 'true' || raw[k] === 'TRUE')) unknown = true; });
    if (unknown) { extra.push(deepClone(r)); return; }
    const checked = normalizeStageChecked(raw);
    let count = 0, mask = 0;
    for (let i = STAGE_ITEM_IDS.length - 1; i >= 0; i--) { const b = checked[STAGE_ITEM_IDS[i]] ? 1 : 0; mask = mask * 2 + b; if (b) count += 1; }
    let prefix = true;
    for (let i = 0; i < STAGE_ITEM_IDS.length; i++) { if (!!checked[STAGE_ITEM_IDS[i]] !== (i < count)) { prefix = false; break; } }
    toks[cell] = prefix ? 'p' + count.toString(36) : 'b' + mask.toString(36);
    const bv = r.updated_by || '';
    if (bv !== (bys[baseBy[ui]] || '')) byX[cell] = byTab.idx(bv);
    const defUpd = `${r.month}-${r.month === '2026-12' ? '20' : '28'}T10:00:00.000Z`;
    if (r.updated_at !== defUpd) updX[cell] = r.updated_at || '';
  });
  const out = { months, codes: toks.join('|'), extra };
  if (Object.keys(byX).length) out.by = byX;
  if (Object.keys(updX).length) out.upd = updX;
  return out;
}
function unpackStageChecks(P, students, bys, baseBy) {
  const months = (P && P.months) || [];
  const M = months.length, n = students.length;
  const toks = ((P && P.codes) || '').split('|');
  const byX = (P && P.by) || {}, updX = (P && P.upd) || {};
  const out = [];
  for (let u = 0; u < n; u++) {
    const baseName = bys[baseBy[u]] || '';
    for (let m = 0; m < M; m++) {
      const cell = m * n + u;
      const tk = toks[cell];
      if (!tk || tk === PACK_EMPTY) continue;
      const checked = {};
      if (tk.charAt(0) === 'p') {
        const k = parseInt(tk.slice(1), 36) || 0;
        for (let i = 0; i < k && i < STAGE_ITEM_IDS.length; i++) checked[STAGE_ITEM_IDS[i]] = true;
      } else if (tk.charAt(0) === 'b') {
        let mask = parseInt(tk.slice(1), 36) || 0;
        for (let i = STAGE_ITEM_IDS.length - 1; i >= 0; i--) { if (mask % 2 === 1) checked[STAGE_ITEM_IDS[i]] = true; mask = Math.floor(mask / 2); }
      }
      const month = months[m];
      out.push({
        student_id: students[u].id, month, checked_items: checked,
        updated_at: (updX[cell] !== undefined && updX[cell] !== null) ? updX[cell] : `${month}-${month === '2026-12' ? '20' : '28'}T10:00:00.000Z`,
        updated_by: (byX[cell] !== undefined && byX[cell] !== null) ? (bys[byX[cell]] || '') : baseName
      });
    }
  }
  ((P && P.extra) || []).forEach(r => out.push(deepClone(r)));
  return out;
}
/* ---------- 말씀데이트 양식 문자열 사전 압축 ---------- */
const WDR_KEY_SHORT = { v: 'v', name: 'n', place: 'p', situation: 's', round: 'r', stage: 'g', stage_title: 't', stage_items: 'i', titles: 'l', goals: 'o', content: 'c', understanding: 'u', reaction: 'e', next_date: 'd', notes: 'm', id: '#', text: 'x', checked: 'k', title: 'T', done: 'D' };
const WDR_KEY_REV = (() => { const o = {}; Object.keys(WDR_KEY_SHORT).forEach(k => { o[WDR_KEY_SHORT[k]] = k; }); return o; })();
let __wdrDictCache = null;
function wdrDictList() {
  if (__wdrDictCache) return __wdrDictCache;
  const out = []; const seen = new Set();
  const add = x => { if (typeof x === 'string' && x && !seen.has(x)) { seen.add(x); out.push(x); } };
  STAGE_DEFS.forEach(def => { add(def.title); (def.items || []).forEach(it => add(it.text)); });
  DEMO_WD_GOALS.forEach(add); DEMO_WD_CONTENTS.forEach(add); DEMO_WD_REACTIONS.forEach(add); DEMO_WD_TITLES.forEach(add);
  add('주일 예배 잘 참석하고 있으며, 신앙에 대한 질문을 조금씩 나누기 시작함.');
  add('회관에서 진행. 다음 모임 시간 약속 확인.');
  ['카페', '회관', '도서관'].forEach(add);
  __wdrDictCache = out;
  return out;
}
function packWdrStr(raw) {
  const s = String(raw || '');
  if (s.charAt(0) !== '{') return s;
  let obj; try { obj = JSON.parse(s); } catch (e) { return s; }
  if (!obj || typeof obj !== 'object') return s;
  const dict = wdrDictList();
  const dmap = new Map(dict.map((x, i) => [x, i]));
  const conv = v => {
    if (typeof v === 'string') {
      if (dmap.has(v)) return '§' + dmap.get(v);
      if (v.charAt(0) === '§') return '§' + v;
      return v;
    }
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (Array.isArray(v)) return v.map(conv);
    if (v && typeof v === 'object') {
      const o = {};
      Object.keys(v).forEach(k => { o[Object.prototype.hasOwnProperty.call(WDR_KEY_SHORT, k) ? WDR_KEY_SHORT[k] : k] = conv(v[k]); });
      return o;
    }
    return v;
  };
  return JSON.stringify(conv(obj));
}
function unpackWdrStr(raw) {
  const s = String(raw || '');
  if (s.charAt(0) !== '{') return s;
  let obj; try { obj = JSON.parse(s); } catch (e) { return s; }
  if (!obj || typeof obj !== 'object') return s;
  const dict = wdrDictList();
  const deconv = (v, key) => {
    if (typeof v === 'string') {
      if (v.charAt(0) === '§') {
        if (v.charAt(1) === '§') return v.slice(1);
        const n = Number(v.slice(1));
        if (Number.isInteger(n) && n >= 0 && n < dict.length) return dict[n];
      }
      return v;
    }
    if (typeof v === 'number' && (key === 'checked' || key === 'done')) return !!v;
    if (Array.isArray(v)) return v.map(x => deconv(x, ''));
    if (v && typeof v === 'object') {
      const o = {};
      Object.keys(v).forEach(k => {
        const ok = Object.prototype.hasOwnProperty.call(WDR_KEY_REV, k) ? WDR_KEY_REV[k] : k;
        o[ok] = deconv(v[k], ok);
      });
      return o;
    }
    return v;
  };
  return JSON.stringify(deconv(obj, ''));
}
/* ---------- 교사 캘린더 (컬럼 + 문자열 테이블) ---------- */
function packCalendar(d) {
  const students = d.students || [];
  const stuIdx = new Map(students.map((s, i) => [s.id, i]));
  const strTab = packStrTable();
  const tchList = []; const tchMap = new Map();
  const tchIdx = (id, name) => {
    const key = `${id || ''}\u0001${name || ''}`;
    if (tchMap.has(key)) return tchMap.get(key);
    const i = tchList.length; tchList.push([id || '', name || '']); tchMap.set(key, i);
    return i;
  };
  const timeList = ['']; const timeMap = new Map([['', 0]]);
  const timeIdx = v => {
    const s = String(v || '');
    if (timeMap.has(s)) return timeMap.get(s);
    const i = timeList.length; timeList.push(s); timeMap.set(s, i);
    return i;
  };
  const events = d.teacherCalendar || [];
  const rows = []; const extra = [];
  const idX = {}, cx = {}, ubX = {}, ux = {};
  const baseDate = Date.UTC(2026, 0, 1);
  const derivedTitle = (type, snames) => snames.length ? `${type} — ${snames.join(', ')}` : `${type}`;
  events.forEach(ev => {
    if (!ev) return;
    const dp = parseYmd(String(ev.date || ''));
    const typeIdx = CAL_TYPES.indexOf(ev.type);
    if (!dp || typeIdx < 0) { extra.push(deepClone(ev)); return; }
    const date = String(ev.date);
    const d36 = Math.round((Date.UTC(dp.getFullYear(), dp.getMonth(), dp.getDate()) - baseDate) / 86400000).toString(36);
    const tch = tchIdx(ev.teacher_id, ev.teacher_name);
    const sids = Array.isArray(ev.student_ids) ? ev.student_ids.slice() : [];
    const snames = Array.isArray(ev.student_names) ? ev.student_names.slice() : [];
    let stu = 0, sidsRef = 0, snamesRef = 0;
    if (sids.length === 0) {
      stu = 0;
      if (snames.length) snamesRef = strTab.idx(snames.join(','));
    } else if (sids.length === 1 && stuIdx.has(sids[0])) {
      const si = stuIdx.get(sids[0]);
      stu = si + 1;
      if (snames.length) {
        if (!(snames.length === 1 && snames[0] === students[si].name)) snamesRef = strTab.idx(snames.join(','));
      } else {
        snamesRef = 0; /* 비어 있으면 학생 이름으로 복원 */
      }
    } else {
      stu = -1;
      sidsRef = strTab.idx(sids.join(','));
      if (snames.length) snamesRef = strTab.idx(snames.join(','));
    }
    const done = ev.status === CAL_STATUS_DONE;
    const flags = (done ? 1 : 0) | (ev.is_shared === true ? 2 : 0);
    const titleRef = (ev.title === derivedTitle(ev.type, snames)) ? 0 : strTab.idx(ev.title || '');
    const actRef = strTab.idx(ev.activity || '');
    const memoRef = strTab.idx(ev.memo || '');
    const wdrRaw = ev.word_date_report ? String(ev.word_date_report) : '';
    const wdrRef = wdrRaw ? strTab.idx(packWdrStr(wdrRaw)) : 0;
    const startIdx = timeIdx(ev.start_time);
    const endIdx = timeIdx(ev.end_time);
    const rid = rows.length;
    rows.push([d36, typeIdx, tch, titleRef, stu, sidsRef, snamesRef, flags, startIdx, endIdx, actRef, memoRef, wdrRef]);
    const derivedId = 'T' + String(rid + 1).padStart(5, '0');
    if ((ev.id || '') !== derivedId) idX[rid] = ev.id || '';
    /* 완료 시각 기본값: 시작 시각 + 1시간 :10 */
    let derivedDone = '';
    if (done) {
      const st = String(ev.start_time || '');
      const hh = Number(st.slice(0, 2));
      if (st && Number.isFinite(hh)) derivedDone = `${date}T${pad2(Math.min(23, hh + 1))}:10:00.000Z`;
    }
    if (done && (ev.completed_at || '') !== derivedDone) cx[rid] = ev.completed_at || '';
    if (!done && ev.completed_at) cx[rid] = ev.completed_at || '';
    if ((ev.updated_by || '') !== (ev.teacher_name || '')) ubX[rid] = strTab.idx(ev.updated_by || '');
    if ((ev.updated_at || '') !== `${date}T08:00:00.000Z`) ux[rid] = ev.updated_at || '';
  });
  const out = { s: strTab.list, tch: tchList, tm: timeList, r: rows, extra };
  if (Object.keys(idX).length) out.id = idX;
  if (Object.keys(cx).length) out.cx = cx;
  if (Object.keys(ubX).length) out.ubx = ubX;
  if (Object.keys(ux).length) out.ux = ux;
  return out;
}
function unpackCalendar(P, students) {
  const str = (P && P.s) || [''];
  const tch = (P && P.tch) || [];
  const tm = (P && P.tm) || [''];
  const idX = (P && P.id) || {}, cx = (P && P.cx) || {}, ubX = (P && P.ubx) || {}, ux = (P && P.ux) || {};
  const stuById = new Map(students.map(s => [s.id, s]));
  const baseDate = Date.UTC(2026, 0, 1);
  const out = [];
  ((P && P.r) || []).forEach((r, rid) => {
    const off = parseInt(r[0], 36) || 0;
    const dt = new Date(baseDate + off * 86400000);
    const date = `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
    const type = CAL_TYPES[r[1]] || CAL_TYPES[CAL_TYPES.length - 1];
    const pair = tch[r[2]] || ['', ''];
    const stu = Number(r[4]) || 0;
    let sids = [], snames = [];
    if (stu > 0) {
      const s = students[stu - 1];
      if (s) { sids = [s.id]; snames = [s.name]; }
    } else if (stu < 0) {
      sids = (str[r[5]] || '').split(',').filter(Boolean);
      if (r[6]) snames = (str[r[6]] || '').split(',').filter(Boolean);
      else snames = sids.map(id => (stuById.get(id) || {}).name || '').filter(Boolean);
    } else if (r[6]) {
      snames = (str[r[6]] || '').split(',').filter(Boolean);
    }
    if (stu > 0 && r[6]) snames = (str[r[6]] || '').split(',').filter(Boolean);
    const flags = Number(r[7]) || 0;
    const done = (flags & 1) === 1;
    const isShared = (flags & 2) === 2;
    const title = r[3] ? (str[r[3]] || '') : (snames.length ? `${type} — ${snames.join(', ')}` : `${type}`);
    const ev = {
      id: (idX[rid] !== undefined && idX[rid] !== null) ? idX[rid] : ('T' + String(rid + 1).padStart(5, '0')),
      teacher_id: pair[0] || '', teacher_name: pair[1] || '', date,
      start_time: tm[r[8]] || '', end_time: tm[r[9]] || '',
      type, title, student_ids: sids, student_names: snames,
      memo: str[r[11]] || '', status: done ? CAL_STATUS_DONE : CAL_STATUS_PLANNED, activity: str[r[10]] || '',
      completed_at: (cx[rid] !== undefined && cx[rid] !== null) ? cx[rid] : (done && tm[r[8]] ? `${date}T${pad2(Math.min(23, Number(tm[r[8]].slice(0, 2)) + 1))}:10:00.000Z` : ''),
      updated_by: (ubX[rid] !== undefined && ubX[rid] !== null) ? (str[ubX[rid]] || '') : (pair[1] || ''),
      updated_at: (ux[rid] !== undefined && ux[rid] !== null) ? ux[rid] : `${date}T08:00:00.000Z`,
      is_shared: isShared
    };
    if (r[12]) ev.word_date_report = unpackWdrStr(str[r[12]] || '');
    out.push(ev);
  });
  ((P && P.extra) || []).forEach(ev => out.push(deepClone(ev)));
  return out;
}
function packDemoData(d) {
  if (!d) return d;
  const students = d.students || [];
  const n = students.length;
  const stuIdx = new Map(students.map((s, i) => [s.id, i]));
  const out = { ...d };
  out.pack = DEMO_PACK_TAG;
  out.seedVersion = d.seedVersion || DEMO_SEED_VERSION;
  const byTab = packStrTable();
  const baseBy = new Array(n).fill(0);
  /* 기록자(recorded_by/updated_by) 기본값: 학생별 첫 출결 기록의 기록자 */
  (d.attendance || []).forEach(r => {
    if (!r || r.archived === true) return;
    const ui = stuIdx.has(r.student_id) ? stuIdx.get(r.student_id) : -1;
    if (ui < 0 || baseBy[ui] !== 0) return;
    if (r.recorded_by) baseBy[ui] = byTab.idx(r.recorded_by);
  });
  out.stuP = packStudents(students); delete out.students;
  out.attP = packAttendance(d, stuIdx, n, byTab, baseBy, byTab.list); delete out.attendance;
  out.duesP = packDues(d, stuIdx, n, byTab, baseBy, byTab.list); delete out.dues;
  out.scP = packStageChecks(d, stuIdx, n, byTab, baseBy, byTab.list); delete out.stageChecks;
  out.calP = packCalendar(d); delete out.teacherCalendar;
  out.byP = { s: byTab.list, b: baseBy };
  return out;
}
function unpackDemoData(raw) {
  if (!raw || raw.pack !== DEMO_PACK_TAG) return raw;
  const d = { ...raw };
  delete d.pack; delete d.stuP; delete d.attP; delete d.duesP; delete d.scP; delete d.calP; delete d.byP;
  const bys = (raw.byP && raw.byP.s) || [''];
  const baseBy = (raw.byP && raw.byP.b) || [];
  d.students = unpackStudents(raw.stuP);
  d.attendance = unpackAttendance(raw.attP, d.students, bys, baseBy);
  d.dues = unpackDues(raw.duesP, d.students, bys, baseBy);
  d.stageChecks = unpackStageChecks(raw.scP, d.students, bys, baseBy);
  d.teacherCalendar = unpackCalendar(raw.calP, d.students);
  return d;
}
const DemoStore = {
  _data: null,
  load() {
    if (this._data) return this._data;
    let d = null;
    try { d = JSON.parse(localStorage.getItem(STORE_KEYS.demoData) || 'null'); } catch (e) { d = null; }
    if (d && d.pack === DEMO_PACK_TAG) {
      try { d = unpackDemoData(d); } catch (e) { d = null; }
    }
    /* 구버전 시드(seedVersion 불일치)나 깨진 저장 데이터는 최신 DEMO_SEED로 깨끗이 재초기화한다. */
    const invalid = !d || !Array.isArray(d.staff) || !Array.isArray(d.students) || !Array.isArray(d.grades) || !Array.isArray(d.departments);
    if (invalid || d.seedVersion !== DEMO_SEED_VERSION) {
      d = buildDemoSeedData();
      this._data = d;
      if (state && state.org) state.org.role_defs = d.role_defs;
      this.save();
      return d;
    }
    d.role_defs = normalizeRoleDefs(d.role_defs);
    /* 기존 저장 데이터(출결·아카이브 추가 전)에는 샘플을 채워 넣어 마이그레이션 */
    if (!Array.isArray(d.attendance)) d.attendance = deepClone(DEMO_SEED.attendance);
    if (!Array.isArray(d.archives)) d.archives = deepClone(DEMO_SEED.archives || []);
    if (!Array.isArray(d.scheduledPlacements)) d.scheduledPlacements = deepClone(DEMO_SEED.scheduledPlacements || []);
    /* 기존 저장 데이터(회비·교사 캘린더·룸·문화부 협조 추가 전)에는 샘플을 채워 넣어 마이그레이션 */
    if (!Array.isArray(d.dues)) d.dues = deepClone(DEMO_SEED.dues || []);
    if (!Array.isArray(d.teacherCalendar)) d.teacherCalendar = deepClone(DEMO_SEED.teacherCalendar || []);
    if (!Array.isArray(d.rooms)) d.rooms = deepClone(DEMO_SEED.rooms || []);
    if (!Array.isArray(d.roomBookings)) d.roomBookings = deepClone(DEMO_SEED.roomBookings || []);
    if (!Array.isArray(d.cultureRequests)) d.cultureRequests = deepClone(DEMO_SEED.cultureRequests || []);
    if (!Array.isArray(d.stageChecks)) d.stageChecks = deepClone(DEMO_SEED.stageChecks || []);
    (d.staff || []).forEach(s => {
      if (s.can_manage_rooms === undefined) s.can_manage_rooms = isAdminRole(s.role, d.role_defs);
      if (s.can_manage_culture === undefined) s.can_manage_culture = isAdminRole(s.role, d.role_defs);
    });
    /* 학년별 부서 마이그레이션 — grade_departments가 없으면 기존 departments를 학년마다 복사해 채운다 */
    const orderSig = x => JSON.stringify([x.grades || [], Object.keys(x.grade_departments || {}).sort().map(k => [k, x.grade_departments[k] || []])]);
    const orderBefore = orderSig(d);
    const norm = normalizeOrgObject(d);
    d.grades = norm.grades;
    d.departments = norm.departments;
    d.grade_departments = norm.grade_departments;
    if (!Array.isArray(d.clubs)) d.clubs = deepClone(DEMO_SEED.clubs || []);
    d.role_defs = norm.role_defs;
    (d.staff || []).forEach(s => { if (s.club === undefined) s.club = ''; });
    (d.students || []).forEach(s => { s.duties = normalizeDutyList(s.duties || []); s.duty_history = normalizeDutyHistory(s.duty_history || []); });
    (d.archives || []).forEach(a => { if (!Array.isArray(a.duties)) a.duties = []; });
    const orderChanged = orderSig(d) !== orderBefore;
    this._data = d;
    if (state && state.org) state.org.role_defs = d.role_defs;
    /* 이름 자연 정렬(v8s1)로 순서가 바뀌었으면 그 순서를 그대로 저장해 둔다 (시드 버전은 8 유지 — 사용자 데이터 보존) */
    if (orderChanged) this.save();
    return d;
  },
  save() {
    if (this._persistOff) return;
    try {
      localStorage.setItem(STORE_KEYS.demoData, JSON.stringify(packDemoData(this._data)));
    } catch (e) {
      try {
        localStorage.removeItem(STORE_KEYS.demoData);
        localStorage.setItem(STORE_KEYS.demoData, JSON.stringify(packDemoData(this._data)));
      } catch (e2) {
        this._persistOff = true;
        try { console.warn('org-hr: localStorage 용량 초과 — 이번 세션은 메모리에만 유지합니다.', e2); } catch (e3) {}
      }
    }
  },
  packedJson() { return JSON.stringify(packDemoData(this._data)); },
  reset() { this._data = buildDemoSeedData(); this.save(); if (state && state.org) state.org.role_defs = this._data.role_defs; },
  _publicStaff(s) {
    return { id: s.id, name: s.name, role: s.role, grade: s.grade || '', department: s.department || '', sort: s.sort || 0,
      can_manage_rooms: isAdminRole(s.role) || s.can_manage_rooms === true,
      can_manage_culture: isAdminRole(s.role) || s.can_manage_culture === true,
      club: s.club || '' };
  },
  _meFromToken(token) {
    if (!token || !String(token).startsWith('demo:')) fail('unauthorized', '로그인이 필요합니다.');
    const id = String(token).slice(5);
    const s = this.load().staff.find(x => x.id === id);
    if (!s) fail('unauthorized', '로그인 정보를 찾을 수 없습니다. 다시 로그인해 주세요.');
    return s;
  },
  _visibleAttendance(me, d) {
    const byId = {};
    d.students.forEach(s => { byId[s.id] = s; });
    return (d.attendance || []).filter(r => {
      if (r.archived === true) return false;   /* 이전 학년 아카이브(archived) 행은 현재 출결에서 제외 */
      const s = byId[r.student_id];
      if (s && canViewStudent(me, s)) return true;   /* 권한 밖 학생 출결은 응답에서 완전 제외 */
      return recordMatchesScope(me, r);              /* 중간 이동 전 과거 기록은 소속 스냅샷으로 보존 */
    }).map(r => {
      const s = byId[r.student_id];
      return {
        ...r,
        student_name: s ? s.name : (r.student_name || ''),
        grade: r.grade || (s ? s.grade : ''),
        department: r.department || (s ? s.department : '')
      };
    });
  },
  _visibleArchives(me, d) {
    const visible = new Set(d.students.filter(s => canViewStudent(me, s)).map(s => s.id));
    return (d.archives || []).filter(a => visible.has(a.student_id)).map(a => deepClone(a));
  },
  _visibleDues(me, d) {
    const visible = new Set(d.students.filter(s => canViewStudent(me, s)).map(s => s.id));
    return (d.dues || []).filter(x => visible.has(x.student_id)).map(x => deepClone(x))
      .sort((a, b) => String(a.month || '').localeCompare(String(b.month || '')) || String(a.student_id || '').localeCompare(String(b.student_id || '')));
  },
  _visibleCalendar(me, d) {
    return calendarEventsVisible(me, d.teacherCalendar || [], d.students, d.staff).map(ev => deepClone(ev))
      .sort((a, b) => String(a.date + ' ' + (a.start_time || '')).localeCompare(String(b.date + ' ' + (b.start_time || ''))));
  },
  _visibleStageChecks(me, d) {
    const visible = new Set(d.students.filter(s => canViewStudent(me, s)).map(s => s.id));
    return (d.stageChecks || []).filter(r => r && visible.has(r.student_id))
      .map(r => ({ student_id: r.student_id, month: r.month, checked_items: stageTrueMap(normalizeStageChecked(r.checked_items)), updated_at: r.updated_at || '', updated_by: r.updated_by || '' }))
      .sort((a, b) => String(a.month).localeCompare(String(b.month)) || String(a.student_id).localeCompare(String(b.student_id)));
  },
  _payload(me, token) {
    const d = this.load();
    const out = {
      ok: true,
      token,
      me: this._publicStaff(me),
      org: { grades: [...d.grades], departments: [...d.departments], grade_departments: deepClone(d.grade_departments || {}), clubs: deepClone(d.clubs || []), role_defs: deepClone(d.role_defs || DEFAULT_ROLE_DEFS) },
      staff: d.staff.map(s => this._publicStaff(s)).sort((a, b) => sortStaff(a, b, d.role_defs)),
      students: d.students.filter(s => canViewStudent(me, s)).map(s => ({ ...s })),
      attendance: this._visibleAttendance(me, d),
      archives: this._visibleArchives(me, d),
      dues: this._visibleDues(me, d),
      teacherCalendar: this._visibleCalendar(me, d),
      stageChecks: this._visibleStageChecks(me, d),
      rooms: deepClone(d.rooms || []),
      roomBookings: deepClone(d.roomBookings || []).sort((a, b) => String(a.date + a.start_time).localeCompare(String(b.date + b.start_time))),
      cultureRequests: deepClone(d.cultureRequests || []).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))),
      attTargets: loadAttTargets()
    };
    if (isAdminRole(me.role, d.role_defs)) out.scheduledPlacements = this._visibleScheduled(d);
    return out;
  },
  /* 출석 목표 저장 (데모: 전용 localStorage 키 — 데모 데이터 pack v8d와 분리 · 권한 재검증) */
  async saveAttTargets(token, targets) {
    const me = this._meFromToken(token);
    const norm = applyAttTargetsForStaff(me, targets);
    cacheAttTargets(norm);
    return { ok: true, attTargets: norm };
  },
  _visibleScheduled(d) {
    return (d.scheduledPlacements || []).map(x => deepClone(x))
      .sort((a, b) => String(a.effective_date || '').localeCompare(String(b.effective_date || '')) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
  },
  async ping() { return { ok: true, service: 'org-hr-api (demo)', version: '1.0.0' }; },
  /* ---------- 웹 입구 잠금 (데모: localStorage, 기본값 1234) ---------- */
  gatePassword() {
    try {
      const saved = localStorage.getItem(STORE_KEYS.demoGatePassword);
      return saved && String(saved).trim() ? String(saved) : GATE_DEFAULT_PASSWORD;
    } catch (e) { return GATE_DEFAULT_PASSWORD; }
  },
  async verifyGatePassword(password) {
    const pw = String(password === null || password === undefined ? '' : password).trim();
    if (!pw) fail('bad_request', '입장 비밀번호를 입력해 주세요.');
    if (pw !== this.gatePassword()) fail('bad_gate', '입장 비밀번호가 올바르지 않습니다.');
    return { ok: true, gateToken: 'demo-gate' };
  },
  async updateGatePassword(token, newPassword) {
    const me = this._meFromToken(token);
    if (!isAdmin(me)) fail('forbidden', '웹 입장 비밀번호는 서무만 변경할 수 있습니다.');
    const pw = String(newPassword === null || newPassword === undefined ? '' : newPassword).trim();
    if (pw.length < GATE_PASSWORD_MIN || pw.length > GATE_PASSWORD_MAX) fail('bad_request', `입장 비밀번호는 ${GATE_PASSWORD_MIN}~${GATE_PASSWORD_MAX}자로 입력해 주세요.`);
    if (pw === this.gatePassword()) fail('same_password', '현재 입장 비밀번호와 다른 새 비밀번호를 입력해 주세요.');
    try { localStorage.setItem(STORE_KEYS.demoGatePassword, pw); } catch (e) { fail('storage', '브라우저 저장소에 입장 비밀번호를 저장하지 못했습니다.'); }
    return { ok: true, message: '입장 비밀번호를 변경했습니다. 다음 접속부터 새 비밀번호를 사용합니다.' };
  },
  async login(name, pin) {
    const d = this.load();
    const s = d.staff.find(x => x.name === String(name || '').trim());
    if (!s || String(s.pin) !== String(pin || '').trim()) fail('bad_credentials', '이름 또는 PIN이 올바르지 않습니다.');
    this._processDuePlacements(d);
    return this._payload(s, 'demo:' + s.id);
  },
  async quickLogin(id) {
    const d = this.load();
    const s = d.staff.find(x => x.id === id);
    if (!s) fail('not_found', '데모 계정을 찾을 수 없습니다.');
    this._processDuePlacements(d);
    return this._payload(s, 'demo:' + s.id);
  },
  async getData(token) {
    const me = this._meFromToken(token);
    this._processDuePlacements(this.load());
    return this._payload(me, token);
  },
  /* ---------- 출결 ---------- */
  async getAttendance(token) {
    const me = this._meFromToken(token);
    return { ok: true, attendance: this._visibleAttendance(me, this.load()) };
  },
  async saveAttendance(token, input) {
    const me = this._meFromToken(token);
    const d = this.load();
    const sid = String((input && input.student_id) || '').trim();
    const target = d.students.find(s => s.id === sid);
    if (!target) fail('not_found', '학생 정보를 찾을 수 없습니다.');
    if (!canViewStudent(me, target)) fail('forbidden', '이 학생의 출결에 대한 접근 권한이 없습니다.');
    const data = validateAttendanceInput(input, d.students);
    let rec = d.attendance.find(r => r.archived !== true && r.student_id === data.student_id && r.date === data.date && r.service_type === data.service_type);
    const now = nowISO();
    if (rec) {
      Object.assign(rec, data, { recorded_by: me.name, updated_at: now });
    } else {
      rec = { id: genId('A'), ...data, recorded_by: me.name, updated_at: now };
      d.attendance.push(rec);
    }
    this.save();
    return { ok: true, record: { ...rec }, attendance: this._visibleAttendance(me, d) };
  },
  async saveStudent(token, input) {
    const me = this._meFromToken(token);
    const d = this.load();
    const id = String(input.id || '').trim();
    const existing = id ? d.students.find(s => s.id === id) : null;
    if (id && !existing) fail('not_found', '학생 정보를 찾을 수 없습니다.');
    if (existing && !canViewStudent(me, existing)) fail('forbidden', '이 학생에 대한 접근 권한이 없습니다.');
    const raw = { ...input };
    if (isLeadTeacherRole(me.role)) {
      if (!String(raw.grade || '').trim()) raw.grade = me.grade;
      if (String(raw.grade).trim() !== me.grade) fail('forbidden', '주교사는 자기 학년 학생만 저장할 수 있습니다.');
    }
    if (isTeacherRole(me.role)) {
      const clubOk = !!(me.club && String(raw.club || '').trim() && me.club === String(raw.club || '').trim());
      if (!clubOk) {
        if (!String(raw.department || '').trim()) raw.department = me.department;
        if (String(raw.department).trim() !== me.department) fail('forbidden', '교사는 자기 담당 부서 학생만 저장할 수 있습니다.');
        if (me.grade) {
          if (!String(raw.grade || '').trim()) raw.grade = me.grade;
          if (String(raw.grade).trim() !== me.grade) fail('forbidden', '교사는 자기 담당 학년·부서 학생만 저장할 수 있습니다.');
        }
      } else if (!String(raw.department || '').trim() && existing) {
        raw.department = existing.department;
      }
    }
    const data = validateStudentInput(raw, d, existing);
    const now = nowISO();
    const hist = existing ? normalizeDutyHistory(existing.duty_history || []) : [];
    if (existing && dutyListsDiffer(existing.duties || [], data.duties) && normalizeDutyList(existing.duties || []).length) {
      hist.push(dutyHistoryEntry(existing, existing.duties, now, '사명 변경'));
    }
    data.duty_history = hist;
    if (existing) {
      Object.assign(existing, data, { updated_at: now });
      this.save();
      return { ok: true, student: { ...existing } };
    }
    const student = { id: genId('S'), photo_url: '', ...data, updated_at: now };
    d.students.push(student);
    this.save();
    return { ok: true, student: { ...student } };
  },
  async deleteStudent(token, id) {
    const me = this._meFromToken(token);
    if (!canDeleteStudents(me)) fail('forbidden', '삭제는 과장 이상과 서무만 할 수 있습니다.');
    const d = this.load();
    const idx = d.students.findIndex(s => s.id === id);
    if (idx < 0) fail('not_found', '학생 정보를 찾을 수 없습니다.');
    if (!canViewStudent(me, d.students[idx])) fail('forbidden', '접근 권한이 없습니다.');
    d.students.splice(idx, 1);
    d.attendance = (d.attendance || []).filter(r => r.student_id !== id);  /* 삭제한 학생의 출결 기록 정리 */
    d.archives = (d.archives || []).filter(a => a.student_id !== id);      /* 삭제한 학생의 아카이브 기록 정리 */
    d.dues = (d.dues || []).filter(x => x.student_id !== id);              /* 삭제한 학생의 회비 기록 정리 */
    d.stageChecks = (d.stageChecks || []).filter(x => x.student_id !== id); /* 삭제한 학생의 성장 체크리스트 정리 */
    this.save();
    return { ok: true, id };
  },
  async uploadPhoto(token, id, dataUrl) {
    const me = this._meFromToken(token);
    const d = this.load();
    const s = d.students.find(x => x.id === id);
    if (!s) fail('not_found', '학생 정보를 찾을 수 없습니다.');
    if (!canViewStudent(me, s)) fail('forbidden', '접근 권한이 없습니다.');
    if (!/^data:image\/(jpeg|jpg|png|webp);base64,/.test(String(dataUrl || ''))) fail('bad_request', '이미지 데이터가 올바르지 않습니다.');
    s.photo_url = dataUrl;
    s.updated_at = nowISO();
    this.save();
    return { ok: true, id, photo_url: dataUrl };
  },
  async orgConfig(token, op, type, name, newName, grade) {
    const me = this._meFromToken(token);
    if (!isAdmin(me)) fail('forbidden', '학년·부서·동아리 관리는 서무만 할 수 있습니다.');
    if (type !== 'grade' && type !== 'department' && type !== 'club') fail('bad_request', 'type이 올바르지 않습니다.');
    const d = this.load();
    const nm = String(name || '').trim();
    const nn = String(newName || '').trim();
    const gr = String(grade || '').trim();
    if (nm.length > 30 || nn.length > 30) fail('bad_request', '이름은 30자 이하로 입력해 주세요.');
    const gd = d.grade_departments || (d.grade_departments = {});
    if (type === 'club') {
      const label = '동아리';
      if (!Array.isArray(d.clubs)) d.clubs = [];
      if (op === 'sort') {
        /* 이름순 정렬만 — 아래 공통 저장에서 자연 정렬을 적용한다 */
      } else if (op === 'add') {
        if (!nm) fail('bad_request', label + ' 이름을 입력해 주세요.');
        if (d.clubs.includes(nm)) fail('duplicate', `'${nm}' ${label}은(는) 이미 있습니다.`);
        d.clubs.push(nm);
      } else if (op === 'rename') {
        if (!d.clubs.includes(nm)) fail('not_found', `'${nm}' ${label}을(를) 찾을 수 없습니다.`);
        if (!nn) fail('bad_request', '새 이름을 입력해 주세요.');
        if (nn === nm) return this._payload(me, token);
        if (d.clubs.includes(nn)) fail('duplicate', `'${nn}' ${label}은(는) 이미 있습니다.`);
        d.clubs[d.clubs.indexOf(nm)] = nn;
        d.students.forEach(s => { if (s.club === nm) s.club = nn; });
        d.staff.forEach(m => { if (m.club === nm) m.club = nn; });
      } else if (op === 'delete') {
        if (!d.clubs.includes(nm)) fail('not_found', `'${nm}' ${label}을(를) 찾을 수 없습니다.`);
        const stCount = d.students.filter(s => s.club === nm).length;
        const sfCount = d.staff.filter(m => m.club === nm).length;
        if (stCount + sfCount > 0) fail('in_use', `'${nm}' ${label}에는 학생 ${stCount}명 · 담당 구성원 ${sfCount}명이 소속되어 있어 삭제할 수 없습니다. 먼저 소속을 다른 ${label}(으)로 옮겨 주세요.`);
        d.clubs.splice(d.clubs.indexOf(nm), 1);
      } else {
        fail('bad_request', '지원하지 않는 요청입니다.');
      }
      applyOrgNaturalOrder(d, { clubs: true });
      this.save();
      return this._payload(me, token);
    }
    if (type === 'grade') {
      const label = '학년';
      if (op === 'sort') {
        /* 이름순 정렬만 — 아래 공통 저장에서 자연 정렬을 적용한다 */
      } else if (op === 'add') {
        if (!nm) fail('bad_request', label + ' 이름을 입력해 주세요.');
        if (d.grades.includes(nm)) fail('duplicate', `'${nm}' ${label}은(는) 이미 있습니다.`);
        const base = d.grades.length ? (Array.isArray(gd[d.grades[0]]) ? gd[d.grades[0]] : d.departments).slice() : d.departments.slice();
        d.grades.push(nm);
        gd[nm] = base;
      } else if (op === 'rename') {
        if (!d.grades.includes(nm)) fail('not_found', `'${nm}' ${label}을(를) 찾을 수 없습니다.`);
        if (!nn) fail('bad_request', '새 이름을 입력해 주세요.');
        if (nn === nm) return this._payload(me, token);
        if (d.grades.includes(nn)) fail('duplicate', `'${nn}' ${label}은(는) 이미 있습니다.`);
        d.grades[d.grades.indexOf(nm)] = nn;
        if (Array.isArray(gd[nm])) { gd[nn] = gd[nm]; delete gd[nm]; } else { gd[nn] = d.departments.slice(); }
        const matchGrade = obj => obj.grade === nm;
        d.students.forEach(s => { if (matchGrade(s)) s.grade = nn; });
        d.staff.forEach(m => { if (matchGrade(m)) m.grade = nn; });
        (d.attendance || []).forEach(r => { if (matchGrade(r)) r.grade = nn; });
        (d.archives || []).forEach(a => { if (a.grade === nm) a.grade = nn; if (a.next_grade === nm) a.next_grade = nn; });
        (d.scheduledPlacements || []).forEach(x => { if (x.target_grade === nm) x.target_grade = nn; });
        if (state.orgDeptGrade === nm) state.orgDeptGrade = nn;
      } else if (op === 'delete') {
        if (!d.grades.includes(nm)) fail('not_found', `'${nm}' ${label}을(를) 찾을 수 없습니다.`);
        const stCount = d.students.filter(s => s.grade === nm).length;
        const sfCount = d.staff.filter(m => m.grade === nm).length;
        if (stCount + sfCount > 0) fail('in_use', `'${nm}' ${label}에는 학생 ${stCount}명 · 담당 구성원 ${sfCount}명이 소속되어 있어 삭제할 수 없습니다. 먼저 소속을 다른 ${label}(으)로 옮겨 주세요.`);
        d.grades.splice(d.grades.indexOf(nm), 1);
        delete gd[nm];
      } else {
        fail('bad_request', '지원하지 않는 요청입니다.');
      }
    } else {
      const label = '부서';
      const scoped = !!gr;
      if (scoped && !d.grades.includes(gr)) fail('bad_request', `등록되지 않은 학년입니다: ${gr}`);
      const targetGrades = scoped ? [gr] : d.grades.slice();
      const listOf = g => (Array.isArray(gd[g]) ? gd[g] : d.departments.slice());
      const prefix = scoped ? `'${gr}'에 ` : '';
      const present = targetGrades.filter(g => listOf(g).includes(nm));
      if (op === 'sort') {
        /* 이름순 정렬만 — 아래 공통 저장에서 자연 정렬을 적용한다 */
      } else if (op === 'add') {
        if (!nm) fail('bad_request', label + ' 이름을 입력해 주세요.');
        targetGrades.forEach(g => { if (listOf(g).includes(nm)) fail('duplicate', `${prefix}'${nm}' ${label}은(는) 이미 있습니다.`); });
        targetGrades.forEach(g => { gd[g] = listOf(g).slice(); gd[g].push(nm); });
      } else if (op === 'rename') {
        if (!present.length) fail('not_found', `${prefix}'${nm}' ${label}을(를) 찾을 수 없습니다.`);
        if (!nn) fail('bad_request', '새 이름을 입력해 주세요.');
        if (nn === nm) return this._payload(me, token);
        present.forEach(g => { if (listOf(g).includes(nn)) fail('duplicate', `${prefix}'${nn}' ${label}은(는) 이미 있습니다.`); });
        present.forEach(g => { gd[g] = listOf(g).slice().map(x => x === nm ? nn : x); });
        /* 학년별 부서 이름변경: 해당 학년 소속 + grade가 비어 있는 레거시 레코드까지 함께 따라가게 한다 */
        const match = obj => obj.department === nm && (!scoped || !obj.grade || obj.grade === gr);
        d.students.forEach(s => { if (match(s)) s.department = nn; });
        d.staff.forEach(m => { if (match(m)) m.department = nn; });
        (d.attendance || []).forEach(r => { if (match(r)) r.department = nn; });
        (d.archives || []).forEach(a => {
          if (a.department === nm && (!scoped || !a.grade || a.grade === gr)) a.department = nn;
          if (a.next_department === nm && (!scoped || !a.next_grade || a.next_grade === gr)) a.next_department = nn;
        });
        (d.scheduledPlacements || []).forEach(x => {
          if (x.target_department === nm && (!scoped || !x.target_grade || x.target_grade === gr)) x.target_department = nn;
        });
        if (!scoped) (d.roomBookings || []).forEach(b => { if (b.department === nm) b.department = nn; });
        /* 레거시(grade가 빈 값) 교사·학생은 이 학년 소속 부서로 귀속해 소속이 끊기지 않게 한다 */
        if (scoped) {
          d.staff.forEach(m => { if (isTeacherRole(m.role) && !String(m.grade || '').trim() && m.department === nn) m.grade = gr; });
          d.students.forEach(s => { if (!String(s.grade || '').trim() && s.department === nn) s.grade = gr; });
        }
      } else if (op === 'delete') {
        if (!present.length) fail('not_found', `${prefix}'${nm}' ${label}을(를) 찾을 수 없습니다.`);
        const match = obj => obj.department === nm && (!scoped || !obj.grade || obj.grade === gr);
        const stCount = d.students.filter(match).length;
        const sfCount = d.staff.filter(match).length;
        if (stCount + sfCount > 0) fail('in_use', `${prefix}'${nm}' ${label}에는 학생 ${stCount}명 · 담당 구성원 ${sfCount}명이 소속되어 있어 삭제할 수 없습니다. 먼저 소속을 다른 ${label}(으)로 옮겨 주세요.`);
        targetGrades.forEach(g => { gd[g] = listOf(g).slice().filter(x => x !== nm); });
      } else {
        fail('bad_request', '지원하지 않는 요청입니다.');
      }
    }
    applyOrgNaturalOrder(d, { clubs: type === 'club' });
    const norm = normalizeOrgObject(d);
    d.grades = norm.grades;
    d.departments = norm.departments;
    d.grade_departments = norm.grade_departments;
    this.save();
    return this._payload(me, token);
  },
  /* ---------- 직책 관리 (서무 전용) ---------- */
  _cascadeRoleRename(oldName, newName) {
    const d = this.load();
    d.staff.forEach(s => { if (s.role === oldName) s.role = newName; });
    const roleKeys = ['reviewed_by_role', 'requester_role', 'decided_by_role', 'applicant_role'];
    const fix = obj => { if (!obj) return; roleKeys.forEach(k => { if (obj[k] === oldName) obj[k] = newName; }); };
    (d.roomBookings || []).forEach(fix);
    (d.cultureRequests || []).forEach(c => {
      fix(c);
      if (Array.isArray(c.history)) c.history.forEach(h => fix(h));
      if (Array.isArray(c.history)) c.history.forEach(h => { if (h && h.by_role === oldName) h.by_role = newName; });
    });
  },
  async renameRole(token, name, newName) {
    const me = this._meFromToken(token);
    if (!isAdmin(me)) fail('forbidden', '직책 관리는 서무만 할 수 있습니다.');
    const d = this.load();
    const nm = String(name || '').trim();
    const nn = String(newName || '').trim();
    if (!nm) fail('bad_request', '변경할 직책을 지정해 주세요.');
    if (!nn) fail('bad_request', '새 직책 이름을 입력해 주세요.');
    if (nn.length > 30) fail('bad_request', '직책 이름은 30자 이하로 입력해 주세요.');
    const defs = d.role_defs;
    const idx = defs.findIndex(r => r.name === nm || r.id === nm);
    if (idx < 0) fail('not_found', `'${nm}' 직책을 찾을 수 없습니다.`);
    const cur = defs[idx].name;
    if (cur === nn) { const sameMe = d.staff.find(s => s.id === me.id) || me; return this._payload(sameMe, token); }
    if (defs.some(r => r.name === nn)) fail('duplicate', `'${nn}' 직책은(는) 이미 있습니다.`);
    defs[idx] = { ...defs[idx], name: nn };
    this._cascadeRoleRename(cur, nn);
    this.save();
    const freshMe = d.staff.find(s => s.id === me.id) || me;
    return this._payload(freshMe, token);
  },
  async addRole(token, name, tier) {
    const me = this._meFromToken(token);
    if (!isAdmin(me)) fail('forbidden', '직책 관리는 서무만 할 수 있습니다.');
    const d = this.load();
    const nm = String(name || '').trim();
    const t = Math.round(Number(tier));
    if (!nm) fail('bad_request', '직책 이름을 입력해 주세요.');
    if (nm.length > 30) fail('bad_request', '직책 이름은 30자 이하로 입력해 주세요.');
    if (!Number.isFinite(t) || t < 1 || t > 5) fail('bad_request', '역할 구분이 올바르지 않습니다.');
    if (d.role_defs.some(r => r.name === nm)) fail('duplicate', `'${nm}' 직책은(는) 이미 있습니다.`);
    const style = t === 2 ? 'general' : roleStyleForTier(t);
    d.role_defs.push({ id: genId('R'), name: nm, tier: t, style, is_admin: false });
    this.save();
    return this._payload(me, token);
  },
  async deleteRole(token, name) {
    const me = this._meFromToken(token);
    if (!isAdmin(me)) fail('forbidden', '직책 관리는 서무만 할 수 있습니다.');
    const d = this.load();
    const nm = String(name || '').trim();
    if (!nm) fail('bad_request', '삭제할 직책을 지정해 주세요.');
    const idx = d.role_defs.findIndex(r => r.name === nm || r.id === nm);
    if (idx < 0) fail('not_found', `'${nm}' 직책을 찾을 수 없습니다.`);
    const target = d.role_defs[idx];
    const use = d.staff.filter(s => s.role === target.name).length;
    if (use > 0) fail('in_use', `'${target.name}' 직책에는 구성원 ${use}명이 있어 삭제할 수 없습니다. 먼저 구성원의 직책을 다른 직책으로 변경해 주세요.`);
    if (target.is_admin === true && d.role_defs.filter(r => r.is_admin === true).length <= 1) fail('last_admin', `'${target.name}'은(는) 마지막 관리자 직책이라 삭제할 수 없습니다.`);
    d.role_defs.splice(idx, 1);
    this.save();
    return this._payload(me, token);
  },
  /* 배치 실행 코어 — 아카이브 스냅샷 · students 갱신 · attendance 처리 (검증은 호출자가 완료) */
  _applyPlacementCore(me, opt) {
    const d = this.load();
    const studentIds = opt.studentIds;
    const targetGrade = opt.targetGrade || '';
    const targetDepartment = opt.targetDepartment || '';
    const mode = opt.mode === 'transfer' ? 'transfer' : 'promote';
    const effectiveDate = opt.effectiveDate || '';
    const archiveRecords = mode === 'promote' ? opt.archiveRecords === true : false;
    const syncAttendance = opt.syncAttendance === true;
    const resetScores = opt.resetScores !== false;
    const keepDuties = opt.keepDuties === true;
    const targets = studentIds.map(id => d.students.find(s => s.id === id) || null);
    const missing = studentIds.filter((id, i) => !targets[i]);
    if (missing.length) fail('not_found', `학생 정보를 찾을 수 없습니다: ${missing.join(', ')}`);
    if (!Array.isArray(d.archives)) d.archives = [];
    const now = nowISO();
    let archivedCount = 0, attendanceArchived = 0, attendanceUpdated = 0, scoresReset = 0;
    const pre = new Map(targets.map(s => [s.id, { grade: s.grade, department: s.department, duties: normalizeDutyList(s.duties || []) }]));

    /* 1) 아카이브 스냅샷 (변경 전 직전 소속·점수·출결 기준) */
    targets.forEach(s => {
      let kind = '';
      if (mode === 'transfer') kind = '중간이동';
      else if (archiveRecords) kind = '진급';
      if (!kind) return;
      const activeRecs = (d.attendance || []).filter(r => r.student_id === s.id && r.archived !== true);
      const sum = studentScoreSummary(s);
      d.archives.push({
        id: genId('AR'), type: mode === 'transfer' ? 'transfer' : 'promotion', kind,
        student_id: s.id, student_name: s.name,
        grade: s.grade, department: s.department,
        next_grade: targetGrade || s.grade, next_department: targetDepartment || s.department,
        effective_date: mode === 'transfer' ? effectiveDate : '',
        archived_at: now, archived_by: (me && me.name) || '예약 자동 실행',
        scores: sum.scores, internal_avg: sum.internal_avg, external_avg: sum.external_avg, total_avg: sum.total_avg,
        attendance: attSummaryForArchive(activeRecs),
        duties: pre.get(s.id).duties.slice()
      });
      archivedCount++;
    });

    /* 2) 학생 현재 소속·점수 갱신 */
    targets.forEach(s => {
      const old = pre.get(s.id);
      if (targetGrade) s.grade = targetGrade;
      if (targetDepartment) s.department = targetDepartment;
      if (mode === 'promote' && archiveRecords && resetScores) {
        ALL_ITEMS.forEach(it => { s[it.key] = ARCHIVE_SCORE_RESET; });
        scoresReset++;
      }
      /* 진급 아카이브: 그때 맡았던 사명을 사명 이력에 보관하고, keepDuties가 아니면 현재 사명은 비운다 */
      if (mode === 'promote' && archiveRecords && old.duties.length) {
        const hist = normalizeDutyHistory(s.duty_history || []);
        hist.push(dutyHistoryEntry({ grade: old.grade, department: old.department }, old.duties, now, '진급'));
        s.duty_history = hist;
        if (!keepDuties) s.duties = [];
      }
      s.updated_at = now;
    });

    /* 3) 출결 시트 — 모드별 처리 */
    (d.attendance || []).forEach(r => {
      if (!studentIds.includes(r.student_id)) return;
      if (r.archived === true) return;
      if (mode === 'transfer') {
        if (r.date < effectiveDate) return;   /* 기준일 이전 출결은 원래 학년·부서 스냅샷 그대로 보존 */
        let ch = false;
        if (targetGrade) { r.grade = targetGrade; ch = true; }
        if (targetDepartment) { r.department = targetDepartment; ch = true; }
        if (ch) attendanceUpdated++;
      } else if (archiveRecords) {
        r.archived = true;        /* 이전 학년 아카이브 — 새 학년 출석률에서 제외 */
        attendanceArchived++;
      } else if (syncAttendance) {
        let ch = false;
        if (targetGrade) { r.grade = targetGrade; ch = true; }
        if (targetDepartment) { r.department = targetDepartment; ch = true; }
        if (ch) attendanceUpdated++;
      }
    });
    this.save();
    return { updatedCount: studentIds.length, attendanceUpdated, attendanceArchived, archivedCount, scoresReset, mode, effectiveDate, archiveRecords, syncAttendance, targetGrade, targetDepartment, keepDuties };
  },
  _normalizePlacement(p) {
    const d = this.load();
    const rawIds = Array.isArray(p.studentIds) ? p.studentIds : [];
    const studentIds = [];
    rawIds.forEach(v => { const id = String(v === null || v === undefined ? '' : v).trim(); if (id && !studentIds.includes(id)) studentIds.push(id); });
    if (!studentIds.length) fail('bad_request', '배치할 학생을 한 명 이상 선택해 주세요.');
    const targetGrade = String(p.targetGrade || '').trim();
    const targetDepartment = String(p.targetDepartment || '').trim();
    if (!targetGrade && !targetDepartment) fail('bad_request', '변경할 학년 또는 부서를 하나 이상 선택해 주세요.');
    if (targetGrade && d.grades.indexOf(targetGrade) < 0) fail('bad_request', `등록되지 않은 학년입니다: ${targetGrade}`);
    if (targetDepartment && !deptAllowedInOrg(d, targetGrade, targetDepartment, null)) fail('bad_request', `등록되지 않은 부서입니다: ${targetDepartment}`);
    const mode = String(p.mode || 'promote').trim();
    if (mode !== 'promote' && mode !== 'transfer') fail('bad_request', '배치 모드는 promote(새 학년 진급) 또는 transfer(학기 중 이동)만 가능합니다.');
    let effectiveDate = '';
    if (mode === 'transfer') {
      effectiveDate = String(p.effectiveDate || '').trim();
      if (!parseYmd(effectiveDate)) fail('bad_request', '적용 기준일(effectiveDate)은 YYYY-MM-DD 형식으로 입력해 주세요.');
    }
    return {
      studentIds, targetGrade, targetDepartment, mode, effectiveDate,
      archiveRecords: mode === 'promote' ? p.archiveRecords === true : false,
      syncAttendance: p.syncAttendance === true,
      resetScores: p.resetScores !== false,
      keepDuties: p.keepDuties === true
    };
  },
  async batchAssignStudents(token, payload) {
    const me = this._meFromToken(token);
    if (!isAdmin(me)) fail('forbidden', '학생 일괄 학년·부서 배치는 서무만 할 수 있습니다.');
    const p = payload && typeof payload === 'object' ? payload : {};
    const opt = this._normalizePlacement(p);
    const counts = this._applyPlacementCore(me, opt);
    return { ...this._payload(me, token), ...counts };
  },
  async schedulePlacement(token, payload) {
    const me = this._meFromToken(token);
    if (!isAdmin(me)) fail('forbidden', '조직 배치 예약은 서무만 할 수 있습니다.');
    const p = payload && typeof payload === 'object' ? payload : {};
    const opt = this._normalizePlacement(p);
    const effectiveDate = String(p.effectiveDate || opt.effectiveDate || '').trim();
    if (opt.mode === 'promote' && !parseYmd(effectiveDate)) fail('bad_request', '예약일(effectiveDate)은 YYYY-MM-DD 형식으로 입력해 주세요.');
    opt.effectiveDate = effectiveDate;
    const d = this.load();
    if (!Array.isArray(d.scheduledPlacements)) d.scheduledPlacements = [];
    const names = opt.studentIds.map(id => { const s = d.students.find(x => x.id === id); if (!s) fail('not_found', `학생 정보를 찾을 수 없습니다: ${id}`); return s.name; });
    const sid = genId('SP');
    d.scheduledPlacements.push({
      id: sid, status: 'pending', mode: opt.mode, effective_date: opt.effectiveDate,
      student_ids: opt.studentIds.slice(), student_names: names,
      target_grade: opt.targetGrade, target_department: opt.targetDepartment,
      archive_records: opt.archiveRecords === true, reset_scores: opt.resetScores !== false, sync_attendance: opt.syncAttendance === true, keep_duties: opt.keepDuties === true,
      created_at: nowISO(), created_by: me.name, executed_at: '', executed_by: '', result_summary: ''
    });
    this.save();
    return { ...this._payload(me, token), scheduledPlacementId: sid };
  },
  async cancelScheduledPlacement(token, id) {
    const me = this._meFromToken(token);
    if (!isAdmin(me)) fail('forbidden', '조직 배치 예약 취소는 서무만 할 수 있습니다.');
    const d = this.load();
    const list = d.scheduledPlacements || [];
    const target = list.find(x => x.id === id);
    if (!target) fail('not_found', '예약을 찾을 수 없습니다.');
    if (target.status !== 'pending') fail('bad_request', '대기 중인 예약만 취소할 수 있습니다.');
    d.scheduledPlacements = list.filter(x => x.id !== id);
    this.save();
    return this._payload(me, token);
  },
  async runScheduledPlacement(token, id) {
    const me = this._meFromToken(token);
    if (!isAdmin(me)) fail('forbidden', '조직 배치 예약 실행은 서무만 할 수 있습니다.');
    const d = this.load();
    const item = (d.scheduledPlacements || []).find(x => x.id === id);
    if (!item) fail('not_found', '예약을 찾을 수 없습니다.');
    if (item.status !== 'pending') fail('bad_request', '대기 중인 예약만 실행할 수 있습니다.');
    const validIds = (item.student_ids || []).filter(sid => d.students.some(s => s.id === sid));
    if (!validIds.length) fail('not_found', '예약 대상 학생이 남아 있지 않습니다.');
    const counts = this._applyPlacementCore(me, {
      studentIds: validIds, targetGrade: item.target_grade, targetDepartment: item.target_department,
      mode: item.mode === 'transfer' ? 'transfer' : 'promote', effectiveDate: item.effective_date,
      archiveRecords: item.mode === 'promote' ? item.archive_records === true : false,
      syncAttendance: item.sync_attendance === true, resetScores: item.reset_scores !== false, keepDuties: item.keep_duties === true
    });
    const now = nowISO();
    item.status = 'completed'; item.executed_at = now; item.executed_by = me.name + ' (즉시 실행)';
    item.result_summary = `학생 ${counts.updatedCount}명 배치` + (counts.archivedCount ? ` · 아카이브 ${counts.archivedCount}건` : '') + (counts.attendanceArchived ? ` · 기존 출결 분리 ${counts.attendanceArchived}건` : '') + (counts.attendanceUpdated ? ` · 출결 갱신 ${counts.attendanceUpdated}건` : '') + (counts.scoresReset ? ` · 점수 초기화 ${counts.scoresReset}명` : '');
    this.save();
    return { ...this._payload(me, token), ...counts };
  },
  /* 예정일(effective_date)이 오늘(KST) 이하인 pending 예약 자동 실행 (접속 시 안전장치 ①) */
  _processDuePlacements(d) {
    if (!d || !Array.isArray(d.scheduledPlacements) || !d.scheduledPlacements.length) return 0;
    const today = todayYmd();
    let processed = 0;
    d.scheduledPlacements.slice().forEach(item => {
      if (item.status !== 'pending') return;
      if (String(item.effective_date || '') > today) return;
      const now = nowISO();
      try {
        const validIds = (item.student_ids || []).filter(id => d.students.some(s => s.id === id));
        if (!validIds.length) {
          item.status = 'completed'; item.executed_at = now; item.executed_by = '자동 실행'; item.result_summary = '대상 학생 없음 (건너뜀)';
          processed++; return;
        }
        const counts = this._applyPlacementCore({ name: item.created_by || '예약 자동 실행' }, {
          studentIds: validIds,
          targetGrade: item.target_grade, targetDepartment: item.target_department,
          mode: item.mode === 'transfer' ? 'transfer' : 'promote',
          effectiveDate: item.effective_date,
          archiveRecords: item.mode === 'promote' ? item.archive_records === true : false,
          syncAttendance: item.sync_attendance === true,
          resetScores: item.reset_scores !== false,
          keepDuties: item.keep_duties === true
        });
        item.status = 'completed'; item.executed_at = now; item.executed_by = '자동 실행';
        item.result_summary = `학생 ${counts.updatedCount}명 배치` + (counts.archivedCount ? ` · 아카이브 ${counts.archivedCount}건` : '') + (counts.attendanceArchived ? ` · 기존 출결 분리 ${counts.attendanceArchived}건` : '') + (counts.attendanceUpdated ? ` · 출결 갱신 ${counts.attendanceUpdated}건` : '') + (counts.scoresReset ? ` · 점수 초기화 ${counts.scoresReset}명` : '');
        processed++;
      } catch (err) {
        item.status = 'completed'; item.executed_at = now; item.executed_by = '자동 실행'; item.result_summary = '실패: ' + ((err && err.message) || String(err));
        processed++;
      }
    });
    if (processed) this.save();
    return processed;
  },
  async saveStaff(token, input) {
    const me = this._meFromToken(token);
    if (!isAdmin(me)) fail('forbidden', '조직 인원 관리는 서무만 할 수 있습니다.');
    const d = this.load();
    const id = String(input.id || '').trim();
    const existing = id ? d.staff.find(s => s.id === id) : null;
    if (id && !existing) fail('not_found', '구성원을 찾을 수 없습니다.');
    const name = String(input.name || '').trim();
    const role = String(input.role || '').trim();
    let grade = String(input.grade || '').trim();
    let department = String(input.department || '').trim();
    let club = String(input.club || '').trim();
    const pinRaw = input.pin === null || input.pin === undefined ? '' : String(input.pin).trim();
    if (!name) fail('bad_request', '이름을 입력해 주세요.');
    if (name.length > 20) fail('bad_request', '이름은 20자 이하로 입력해 주세요.');
    if (!findRoleDefExact(role, d.role_defs)) fail('bad_request', '직책이 올바르지 않습니다.');
    if (d.staff.some(s => s.name === name && (!existing || s.id !== existing.id))) fail('duplicate', `'${name}' 이름은 이미 등록되어 있습니다.`);
    if (isLeadTeacherRole(role, d.role_defs)) {
      if (!grade) fail('bad_request', '주교사는 담당 학년을 선택해 주세요.');
      if (!d.grades.includes(grade)) fail('bad_request', `등록되지 않은 학년입니다: ${grade}`);
      department = '';
      club = '';
    } else if (isTeacherRole(role, d.role_defs)) {
      const clubsList = Array.isArray(d.clubs) ? d.clubs : [];
      if (isClubTeacherRole(role, d.role_defs)) {
        if (!club) fail('bad_request', '동아리 교사는 담당 동아리를 선택해 주세요.');
        if (!clubsList.includes(club)) fail('bad_request', `등록되지 않은 동아리입니다: ${club}`);
        grade = '';
        department = '';
      } else {
        if (!department) fail('bad_request', '교사는 담당 부서를 선택해 주세요.');
        /* 학년을 고른 교사는 그 학년의 grade_departments[grade]에 있는 부서만 선택 가능 (학년 미배정은 전체 합집합) */
        if (!deptAllowedInOrg(d, grade, department, existing)) fail('bad_request', `등록되지 않은 부서입니다: ${department}`);
        /* 교사의 grade는 조직도 학년(주교사) 산하 브랜치 소속(선택). 권한 범위는 기존처럼 department 기준 */
        if (grade && !d.grades.includes(grade)) fail('bad_request', `등록되지 않은 학년입니다: ${grade}`);
        if (!grade) grade = '';
        if (club && !clubsList.includes(club)) fail('bad_request', `등록되지 않은 동아리입니다: ${club}`);
      }
    } else { grade = ''; department = ''; club = ''; }
    let pin = existing ? existing.pin : '';
    if (pinRaw) {
      if (!/^\d{4,8}$/.test(pinRaw)) fail('bad_request', 'PIN은 숫자 4~8자리로 입력해 주세요.');
      pin = pinRaw;
    } else if (!existing) {
      fail('bad_request', 'PIN은 숫자 4~8자리로 입력해 주세요.');
    }
    if (existing && isAdminRole(existing.role, d.role_defs) && !isAdminRole(role, d.role_defs)) {
      if (d.staff.filter(s => isAdminRole(s.role, d.role_defs)).length <= 1) fail('last_admin', '서무가 최소 1명은 있어야 합니다. 다른 서무를 먼저 지정해 주세요.');
    }
    if (existing) {
      Object.assign(existing, { name, role, grade, department, club, pin });
    } else {
      const maxSort = d.staff.reduce((m, s) => Math.max(m, Number(s.sort) || 0), 0);
      d.staff.push({ id: genId('M'), name, role, grade, department, club, pin, sort: maxSort + 1, can_manage_rooms: isAdminRole(role, d.role_defs), can_manage_culture: isAdminRole(role, d.role_defs) });
    }
    this.save();
    const freshMe = d.staff.find(s => s.id === me.id) || me;
    return this._payload(freshMe, token);
  },
  async deleteStaff(token, id) {
    const me = this._meFromToken(token);
    if (!isAdmin(me)) fail('forbidden', '조직 인원 관리는 서무만 할 수 있습니다.');
    const d = this.load();
    const target = d.staff.find(s => s.id === id);
    if (!target) fail('not_found', '구성원을 찾을 수 없습니다.');
    if (target.id === me.id) fail('self_delete', '현재 로그인한 본인 계정은 삭제할 수 없습니다.');
    if (isAdminRole(target.role) && d.staff.filter(s => isAdminRole(s.role)).length <= 1) fail('last_admin', '서무가 최소 1명은 있어야 합니다.');
    d.staff = d.staff.filter(s => s.id !== id);
    this.save();
    return this._payload(me, token);
  },
  /* ---------- 회비 관리 ---------- */
  async saveDues(token, input) {
    const me = this._meFromToken(token);
    const d = this.load();
    const sid = String((input && input.student_id) || '').trim();
    const target = d.students.find(s => s.id === sid);
    if (!target) fail('not_found', '학생 정보를 찾을 수 없습니다.');
    if (!canViewStudent(me, target)) fail('forbidden', '이 학생의 회비에 대한 접근 권한이 없습니다.');
    const data = validateDuesInput(input, d.students);
    if (!Array.isArray(d.dues)) d.dues = [];
    let rec = d.dues.find(x => x.student_id === data.student_id && x.month === data.month);
    const now = nowISO();
    if (rec) {
      Object.assign(rec, data, { updated_by: me.name, updated_at: now });
    } else {
      rec = { id: genId('D'), ...data, updated_by: me.name, updated_at: now };
      d.dues.push(rec);
    }
    this.save();
    return { ...this._payload(me, token), savedDuesId: rec.id };
  },
  /* ---------- 교사 캘린더 · 활동 기록 ---------- */
  async saveCalendarEvent(token, input) {
    const me = this._meFromToken(token);
    const d = this.load();
    if (!Array.isArray(d.teacherCalendar)) d.teacherCalendar = [];
    const id = String((input && input.id) || '').trim();
    const existing = id ? d.teacherCalendar.find(ev => ev.id === id) : null;
    if (id && !existing) fail('not_found', '일정을 찾을 수 없습니다.');
    if (existing && existing.teacher_id !== me.id && !isAdmin(me)) fail('forbidden', '본인이 등록한 일정 또는 서무만 수정할 수 있습니다.');
    const raw = { ...(input || {}) };
    const sharedReq = raw.is_shared === true || raw.is_shared === 'true' || raw.is_shared === 1 || raw.is_shared === '1';
    let isShared = canShareCalendar(me) ? sharedReq : false;
    if (existing && existing.teacher_id === me.id && existing.is_shared === true && raw.is_shared === undefined) isShared = canShareCalendar(me);
    if (existing && existing.teacher_id !== me.id && existing.is_shared === true && raw.is_shared === undefined) isShared = canShareCalendar(me);
    if (isShared) { raw.student_ids = []; }
    if (!isShared && Array.isArray(raw.student_ids)) {
      raw.student_ids.forEach(v => {
        const sid = String(v || '').trim();
        if (!sid) return;
        const s = d.students.find(x => x.id === sid);
        if (!s) fail('not_found', '대상 학생 정보를 찾을 수 없습니다.');
        if (!canViewStudent(me, s)) fail('forbidden', '담당 범위 밖 학생은 일정에 연결할 수 없습니다.');
      });
    }
    const data = validateCalendarInput(raw, d.students);
    data.is_shared = isShared;
    if (isShared) data.word_date_report = '';
    if (existing && raw.word_date_report === undefined && data.type === '말씀데이트' && !isShared) data.word_date_report = existing.word_date_report || '';
    const now = nowISO();
    if (existing) {
      Object.assign(existing, data, { updated_by: me.name, updated_at: now });
      if (data.status === CAL_STATUS_DONE && !existing.completed_at) existing.completed_at = now;
      if (data.status !== CAL_STATUS_DONE) existing.completed_at = '';
      this.save();
      return { ...this._payload(me, token), savedEventId: existing.id };
    }
    const ev = { id: genId('T'), teacher_id: me.id, teacher_name: me.name, ...data, completed_at: data.status === CAL_STATUS_DONE ? now : '', updated_by: me.name, updated_at: now };
    d.teacherCalendar.push(ev);
    this.save();
    return { ...this._payload(me, token), savedEventId: ev.id };
  },
  async deleteCalendarEvent(token, id) {
    const me = this._meFromToken(token);
    const d = this.load();
    const ev = (d.teacherCalendar || []).find(x => x.id === String(id || ''));
    if (!ev) fail('not_found', '일정을 찾을 수 없습니다.');
    if (ev.teacher_id !== me.id && !isAdmin(me)) fail('forbidden', '본인이 등록한 일정 또는 서무만 삭제할 수 있습니다.');
    d.teacherCalendar = d.teacherCalendar.filter(x => x.id !== ev.id);
    this.save();
    return this._payload(me, token);
  },
  /* ---------- 0~8단계 성장 체크리스트 ---------- */
  async getStageChecks(token) {
    const me = this._meFromToken(token);
    return { ok: true, stageChecks: this._visibleStageChecks(me, this.load()) };
  },
  async saveStageCheck(token, input) {
    const me = this._meFromToken(token);
    const d = this.load();
    const sid = String((input && input.student_id) || '').trim();
    const target = d.students.find(s => s.id === sid);
    if (!target) fail('not_found', '학생 정보를 찾을 수 없습니다.');
    if (!canViewStudent(me, target)) fail('forbidden', '이 학생의 성장 체크리스트에 대한 접근 권한이 없습니다.');
    const month = String((input && input.month) || '').trim();
    if (!isValidMonth(month)) fail('bad_request', '월은 YYYY-MM 형식으로 입력해 주세요.');
    const raw = input && input.checked_items;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('bad_request', '체크 항목 데이터가 올바르지 않습니다.');
    const checked_items = stageTrueMap(normalizeStageChecked(raw));
    if (!Array.isArray(d.stageChecks)) d.stageChecks = [];
    let rec = d.stageChecks.find(x => x.student_id === sid && x.month === month);
    const now = nowISO();
    if (rec) Object.assign(rec, { checked_items, updated_by: me.name, updated_at: now });
    else { rec = { student_id: sid, month, checked_items, updated_by: me.name, updated_at: now }; d.stageChecks.push(rec); }
    this.save();
    return { ...this._payload(me, token), savedStageMonth: month };
  },
  /* ---------- 룸 신청 · 룸 관리 ---------- */
  async saveRoom(token, input) {
    const me = this._meFromToken(token);
    if (!canManageRooms(me)) fail('forbidden', '룸 관리 권한이 없습니다. 서무 또는 룸 관리 권한자만 룸을 관리할 수 있습니다.');
    const d = this.load();
    if (!Array.isArray(d.rooms)) d.rooms = [];
    const id = String((input && input.id) || '').trim();
    const existing = id ? d.rooms.find(r => r.id === id) : null;
    if (id && !existing) fail('not_found', '룸 정보를 찾을 수 없습니다.');
    const name = String((input && input.name) || '').trim();
    if (!name) fail('bad_request', '룸 이름을 입력해 주세요.');
    if (name.length > 40) fail('bad_request', '룸 이름은 40자 이하로 입력해 주세요.');
    if (d.rooms.some(r => r.name === name && (!existing || r.id !== existing.id))) fail('duplicate', `'${name}' 룸은 이미 등록되어 있습니다.`);
    const capNum = Number((input && input.capacity) === '' || (input && input.capacity) === undefined || (input && input.capacity) === null ? 0 : input.capacity);
    if (!Number.isFinite(capNum) || Math.floor(capNum) !== capNum || capNum < 0 || capNum > 10000) fail('bad_request', '수용인원은 0 이상의 정수로 입력해 주세요.');
    const location = String((input && input.location) || '').trim();
    const memo = String((input && input.memo) || '').trim();
    if (location.length > 60) fail('bad_request', '위치/비고는 60자 이하로 입력해 주세요.');
    if (memo.length > 200) fail('bad_request', '메모는 200자 이하로 입력해 주세요.');
    const active = !(input && (input.active === false || input.active === 'false' || input.active === 0));
    const now = nowISO();
    if (existing) {
      Object.assign(existing, { name, capacity: capNum, location, memo, active, updated_at: now });
      this.save();
      return { ...this._payload(me, token), savedRoomId: existing.id };
    }
    const maxSort = d.rooms.reduce((m, r) => Math.max(m, Number(r.sort) || 0), 0);
    const room = { id: genId('R'), name, capacity: capNum, location, memo, active, sort: maxSort + 1, updated_at: now };
    d.rooms.push(room);
    this.save();
    return { ...this._payload(me, token), savedRoomId: room.id };
  },
  async deleteRoom(token, id) {
    const me = this._meFromToken(token);
    if (!canManageRooms(me)) fail('forbidden', '룸 관리 권한이 없습니다. 서무 또는 룸 관리 권한자만 룸을 관리할 수 있습니다.');
    const d = this.load();
    const room = (d.rooms || []).find(r => r.id === String(id || ''));
    if (!room) fail('not_found', '룸 정보를 찾을 수 없습니다.');
    d.rooms = d.rooms.filter(r => r.id !== room.id);
    this.save();
    return this._payload(me, token);
  },
  async saveRoomBooking(token, input) {
    const me = this._meFromToken(token);
    const d = this.load();
    if (!Array.isArray(d.roomBookings)) d.roomBookings = [];
    const roomId = String((input && input.room_id) || '').trim();
    const room = (d.rooms || []).find(r => r.id === roomId);
    if (!room) fail('not_found', '선택한 룸을 찾을 수 없습니다.');
    if (room.active === false) fail('bad_request', '현재 사용 중지된 룸입니다. 다른 룸을 선택해 주세요.');
    const date = String((input && input.date) || '').trim();
    if (!parseYmd(date)) fail('bad_request', '대여 날짜는 YYYY-MM-DD 형식으로 입력해 주세요.');
    const start_time = String((input && input.start_time) || '').trim();
    const end_time = String((input && input.end_time) || '').trim();
    const hhmm = /^([01]\d|2[0-3]):([0-5]\d)$/;
    if (!hhmm.test(start_time) || !hhmm.test(end_time)) fail('bad_request', '시작·종료 시간을 HH:MM 형식으로 입력해 주세요.');
    if (!isValidRoomTime(start_time) || !isValidRoomTime(end_time)) fail('bad_request', '룸 대여 시간은 08:00~22:50 사이 10분 단위로 선택해 주세요.');
    if (end_time <= start_time) fail('bad_request', '종료 시간은 시작 시간보다 늦어야 합니다.');
    const purpose = String((input && input.purpose) || '').trim();
    if (!purpose) fail('bad_request', '사용 목적을 입력해 주세요.');
    if (purpose.length > 80) fail('bad_request', '사용 목적은 80자 이하로 입력해 주세요.');
    const department = String((input && input.department) || '').trim();
    if (department.length > 30) fail('bad_request', '부서명은 30자 이하로 입력해 주세요.');
    const memo = String((input && input.memo) || '').trim();
    if (memo.length > 200) fail('bad_request', '메모는 200자 이하로 입력해 주세요.');
    const id = String((input && input.id) || '').trim();
    const existing = id ? d.roomBookings.find(b => b.id === id) : null;
    if (id && !existing) fail('not_found', '룸 대여 신청을 찾을 수 없습니다.');
    if (existing) {
      /* 본인 신청(대기 중) 수정 · 서무·룸 관리 권한자는 대기 신청 정리 가능 */
      if (existing.status !== '대기') fail('bad_request', '승인·반려된 신청은 수정할 수 없습니다.');
      if (existing.applicant_id !== me.id && !canManageRooms(me)) fail('forbidden', '본인이 신청한 룸 대여만 수정할 수 있습니다.');
    }
    const ignoreId = existing ? existing.id : undefined;
    const conflict = roomBookingConflict(d.roomBookings, roomId, date, start_time, end_time, ignoreId);
    if (conflict) fail('conflict', `같은 시간에 이미 예약(신청)이 있습니다: ${conflict.start_time}~${conflict.end_time} ${conflict.purpose}(${conflict.status})`);
    const now = nowISO();
    if (existing) {
      Object.assign(existing, { room_id: roomId, room_name: room.name, date, start_time, end_time, purpose, department, memo, updated_at: now });
      this.save();
      return { ...this._payload(me, token), savedBookingId: existing.id };
    }
    const bk = { id: genId('B'), room_id: roomId, room_name: room.name, date, start_time, end_time, purpose, department, applicant_id: me.id, applicant_name: me.name, memo, status: '대기', reject_reason: '', reviewed_by: '', reviewed_by_role: '', reviewed_at: '', created_at: now, updated_at: now };
    d.roomBookings.push(bk);
    this.save();
    return { ...this._payload(me, token), savedBookingId: bk.id };
  },
  async deleteRoomBooking(token, id) {
    const me = this._meFromToken(token);
    const d = this.load();
    const bk = (d.roomBookings || []).find(b => b.id === String(id || ''));
    if (!bk) fail('not_found', '룸 대여 신청을 찾을 수 없습니다.');
    if (bk.status !== '대기') fail('bad_request', '승인 대기 중인 신청만 취소할 수 있습니다.');
    if (bk.applicant_id !== me.id && !canManageRooms(me)) fail('forbidden', '본인이 신청한 룸 대여만 취소할 수 있습니다.');
    d.roomBookings = d.roomBookings.filter(b => b.id !== bk.id);
    this.save();
    return this._payload(me, token);
  },
  async reviewRoomBooking(token, id, action, reason) {
    const me = this._meFromToken(token);
    if (!canManageRooms(me)) fail('forbidden', '룸 예약 승인·반려 권한이 없습니다. 서무 또는 룸 관리 권한자만 처리할 수 있습니다.');
    const d = this.load();
    const bk = (d.roomBookings || []).find(b => b.id === String(id || ''));
    if (!bk) fail('not_found', '룸 대여 신청을 찾을 수 없습니다.');
    if (bk.status !== '대기') fail('bad_request', '승인 대기 중인 신청만 처리할 수 있습니다.');
    const act = String(action || '').trim();
    const now = nowISO();
    if (act === 'approve') {
      bk.status = '승인'; bk.reject_reason = '';
    } else if (act === 'reject') {
      const rs = String(reason || '').trim();
      if (!rs) fail('bad_request', '반려 사유를 입력해 주세요.');
      if (rs.length > 200) fail('bad_request', '반려 사유는 200자 이하로 입력해 주세요.');
      bk.status = '반려'; bk.reject_reason = rs;
    } else {
      fail('bad_request', '지원하지 않는 처리입니다.');
    }
    bk.reviewed_by = me.name; bk.reviewed_by_role = me.role; bk.reviewed_at = now; bk.updated_at = now;
    this.save();
    return this._payload(me, token);
  },
  /* ---------- 문화부 협조 요청 ---------- */
  _validateCultureInput(input) {
    const title = String((input && input.title) || '').trim();
    if (!title) fail('bad_request', '제목을 입력해 주세요.');
    if (title.length > 80) fail('bad_request', '제목은 80자 이하로 입력해 주세요.');
    const desired_datetime = normalizeDateTimeText(input && input.desired_datetime);
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(desired_datetime) || !parseYmd(desired_datetime.slice(0, 10))) fail('bad_request', '희망 일시를 날짜와 시간으로 입력해 주세요.');
    const place = String((input && input.place) || '').trim();
    if (place.length > 80) fail('bad_request', '장소/행사는 80자 이하로 입력해 주세요.');
    const content = String((input && input.content) || '').trim();
    if (!content) fail('bad_request', '협조 요청 내용을 입력해 주세요.');
    if (content.length > 1000) fail('bad_request', '협조 요청 내용은 1000자 이하로 입력해 주세요.');
    return { title, desired_datetime, place, content };
  },
  async saveCultureRequest(token, input) {
    const me = this._meFromToken(token);
    const d = this.load();
    if (!Array.isArray(d.cultureRequests)) d.cultureRequests = [];
    const id = String((input && input.id) || '').trim();
    const existing = id ? d.cultureRequests.find(c => c.id === id) : null;
    if (id && !existing) fail('not_found', '협조 요청을 찾을 수 없습니다.');
    if (existing && existing.requester_id !== me.id && !canManageCulture(me)) fail('forbidden', '본인이 등록한 요청 또는 문화부 협조 관리 권한자만 수정할 수 있습니다.');
    const data = this._validateCultureInput(input);
    const now = nowISO();
    if (existing) {
      Object.assign(existing, data);
      if (existing.requester_id === me.id && existing.status === '수정요청') existing.status = '요청';
      existing.updated_by = me.name; existing.updated_at = now;
      this.save();
      return { ...this._payload(me, token), savedCultureId: existing.id };
    }
    const req = { id: genId('C'), ...data, status: '요청', requester_id: me.id, requester_name: me.name, history: [], created_at: now, updated_by: me.name, updated_at: now, reviewed_by: '', reviewed_by_role: '', reviewed_status: '', reviewed_at: '' };
    d.cultureRequests.push(req);
    this.save();
    return { ...this._payload(me, token), savedCultureId: req.id };
  },
  async deleteCultureRequest(token, id) {
    const me = this._meFromToken(token);
    const d = this.load();
    const req = (d.cultureRequests || []).find(c => c.id === String(id || ''));
    if (!req) fail('not_found', '협조 요청을 찾을 수 없습니다.');
    if (req.requester_id !== me.id && !canManageCulture(me)) fail('forbidden', '본인이 등록한 요청 또는 문화부 협조 관리 권한자만 삭제할 수 있습니다.');
    d.cultureRequests = d.cultureRequests.filter(c => c.id !== req.id);
    this.save();
    return this._payload(me, token);
  },
  async reviewCultureRequest(token, id, status, note) {
    const me = this._meFromToken(token);
    if (!canManageCulture(me)) fail('forbidden', '문화부 협조 관리 권한이 없습니다. 서무 또는 문화부 협조 관리 권한자만 처리할 수 있습니다.');
    const d = this.load();
    const req = (d.cultureRequests || []).find(c => c.id === String(id || ''));
    if (!req) fail('not_found', '협조 요청을 찾을 수 없습니다.');
    let nextStatus = String(status || req.status || '').trim();
    if (!CULTURE_STATUSES.includes(nextStatus)) fail('bad_request', '상태가 올바르지 않습니다.');
    const nt = String(note || '').trim();
    if (nt.length > 500) fail('bad_request', '수정 지시사항은 500자 이하로 입력해 주세요.');
    const now = nowISO();
    if (nt) {
      if (!Array.isArray(req.history)) req.history = [];
      if (nextStatus === '요청') nextStatus = '수정요청';
      req.history.push({ at: now, by: me.name, by_role: me.role, status: nextStatus, note: nt });
    }
    req.status = nextStatus;
    req.reviewed_by = me.name; req.reviewed_by_role = me.role; req.reviewed_status = nextStatus; req.reviewed_at = now;
    req.updated_by = me.name; req.updated_at = now;
    this.save();
    return this._payload(me, token);
  },
  /* ---------- 메뉴별 관리 권한 위임 (서무 전용) ---------- */
  async saveStaffPermissions(token, id, perms) {
    const me = this._meFromToken(token);
    if (!isAdmin(me)) fail('forbidden', '메뉴별 관리 권한 위임은 서무만 할 수 있습니다.');
    const d = this.load();
    const target = d.staff.find(s => s.id === String(id || ''));
    if (!target) fail('not_found', '구성원을 찾을 수 없습니다.');
    if (isAdminRole(target.role)) fail('bad_request', '서무는 룸 관리·문화부 협조 관리 권한을 기본적으로 모두 가집니다.');
    const p = perms && typeof perms === 'object' ? perms : {};
    target.can_manage_rooms = p.can_manage_rooms === true;
    target.can_manage_culture = p.can_manage_culture === true;
    this.save();
    return this._payload(me, token);
  }
};

/* =========================================================
   6. 원격(Apps Script) API + 모드 전환
   ========================================================= */
function sheetUrl() { return (localStorage.getItem(STORE_KEYS.sheetUrl) || '').trim(); }
function appMode() { return sheetUrl() ? 'sheet' : 'demo'; }

function isValidSheetUrl(u) {
  return /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/(exec|dev)(\?.*)?$/.test(String(u || '').trim());
}

async function callRemote(payload, urlOverride) {
  const url = (urlOverride || sheetUrl() || '').trim();
  if (!url) fail('no_url', 'Apps Script 웹 앱 URL이 설정되어 있지 않습니다.');
  let res;
  try {
    /* CORS preflight를 피하려고 text/plain + JSON 문자열로 전송 (Code.gs doPost에서 파싱) */
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow'
    });
  } catch (e) {
    fail('network', '구글 시트 서버에 연결하지 못했습니다. 인터넷 연결과 웹 앱 배포 설정(모든 사용자 공개)을 확인해 주세요.');
  }
  if (!res.ok) fail('http_' + res.status, '서버 응답 오류(' + res.status + ')가 발생했습니다.');
  let data;
  try { data = await res.json(); } catch (e) { fail('bad_response', '서버 응답을 해석할 수 없습니다. Apps Script 웹 앱 URL을 확인해 주세요.'); }
  if (!data || data.ok !== true) fail((data && data.error) || 'server_error', (data && data.message) || '요청을 처리하지 못했습니다.');
  return data;
}

const Api = {
  async verifyGatePassword(password) {
    if (appMode() === 'demo') return DemoStore.verifyGatePassword(password);
    return callRemote({ action: 'verifyGatePassword', password });
  },
  async updateGatePassword(token, newPassword) {
    if (appMode() === 'demo') return DemoStore.updateGatePassword(token, newPassword);
    return callRemote({ action: 'updateGatePassword', token, newPassword });
  },
  async saveAttTargets(token, targets) {
    if (appMode() === 'demo') return DemoStore.saveAttTargets(token, targets);
    return callRemote({ action: 'saveAttTargets', token, targets });
  },
  async login(name, pin, gateToken) {
    if (appMode() === 'demo') return DemoStore.login(name, pin);
    return callRemote({ action: 'login', name, pin, gateToken: gateToken || '' });
  },
  async getData(token) {
    if (appMode() === 'demo') return DemoStore.getData(token);
    return callRemote({ action: 'getData', token });
  },
  async saveStudent(token, student) {
    if (appMode() === 'demo') return DemoStore.saveStudent(token, student);
    return callRemote({ action: 'saveStudent', token, student });
  },
  async deleteStudent(token, id) {
    if (appMode() === 'demo') return DemoStore.deleteStudent(token, id);
    return callRemote({ action: 'deleteStudent', token, id });
  },
  async uploadPhoto(token, id, dataUrl) {
    if (appMode() === 'demo') return DemoStore.uploadPhoto(token, id, dataUrl);
    return callRemote({ action: 'uploadPhoto', token, id, dataUrl });
  },
  async orgConfig(token, op, type, name, newName, grade) {
    if (appMode() === 'demo') return DemoStore.orgConfig(token, op, type, name, newName, grade);
    return callRemote({ action: 'orgConfig', token, op, type, name, newName: newName || '', grade: grade || '' });
  },
  async renameRole(token, name, newName) {
    if (appMode() === 'demo') return DemoStore.renameRole(token, name, newName);
    return callRemote({ action: 'renameRole', token, name, newName });
  },
  async addRole(token, name, tier) {
    if (appMode() === 'demo') return DemoStore.addRole(token, name, tier);
    return callRemote({ action: 'addRole', token, name, tier });
  },
  async deleteRole(token, name) {
    if (appMode() === 'demo') return DemoStore.deleteRole(token, name);
    return callRemote({ action: 'deleteRole', token, name });
  },
  async saveStaff(token, staff) {
    if (appMode() === 'demo') return DemoStore.saveStaff(token, staff);
    return callRemote({ action: 'saveStaff', token, staff });
  },
  async deleteStaff(token, id) {
    if (appMode() === 'demo') return DemoStore.deleteStaff(token, id);
    return callRemote({ action: 'deleteStaff', token, id });
  },
  async getAttendance(token) {
    if (appMode() === 'demo') return DemoStore.getAttendance(token);
    return callRemote({ action: 'getAttendance', token });
  },
  async saveAttendance(token, attendance) {
    if (appMode() === 'demo') return DemoStore.saveAttendance(token, attendance);
    return callRemote({ action: 'saveAttendance', token, attendance });
  },
  async batchAssignStudents(token, payload) {
    if (appMode() === 'demo') return DemoStore.batchAssignStudents(token, payload || {});
    const p = payload || {};
    return callRemote({
      action: 'batchAssignStudents', token,
      studentIds: p.studentIds || [],
      targetGrade: p.targetGrade || '', targetDepartment: p.targetDepartment || '',
      mode: p.mode || 'promote',
      archiveRecords: p.archiveRecords === true,
      resetScores: p.resetScores !== false,
      syncAttendance: p.syncAttendance === true,
      effectiveDate: p.effectiveDate || ''
    });
  },
  async schedulePlacement(token, payload) {
    if (appMode() === 'demo') return DemoStore.schedulePlacement(token, payload || {});
    const p = payload || {};
    return callRemote({
      action: 'schedulePlacement', token,
      studentIds: p.studentIds || [],
      targetGrade: p.targetGrade || '', targetDepartment: p.targetDepartment || '',
      mode: p.mode || 'promote',
      archiveRecords: p.archiveRecords === true,
      resetScores: p.resetScores !== false,
      syncAttendance: p.syncAttendance === true,
      effectiveDate: p.effectiveDate || ''
    });
  },
  async cancelScheduledPlacement(token, id) {
    if (appMode() === 'demo') return DemoStore.cancelScheduledPlacement(token, id);
    return callRemote({ action: 'cancelScheduledPlacement', token, id });
  },
  async runScheduledPlacement(token, id) {
    if (appMode() === 'demo') return DemoStore.runScheduledPlacement(token, id);
    return callRemote({ action: 'runScheduledPlacement', token, id });
  },
  /* ---------- 회비 관리 ---------- */
  async saveDues(token, input) {
    if (appMode() === 'demo') return DemoStore.saveDues(token, input);
    return callRemote({ action: 'saveDues', token, dues: input });
  },
  /* ---------- 교사 캘린더 ---------- */
  async saveCalendarEvent(token, input) {
    if (appMode() === 'demo') return DemoStore.saveCalendarEvent(token, input);
    return callRemote({ action: 'saveCalendarEvent', token, event: input });
  },
  async deleteCalendarEvent(token, id) {
    if (appMode() === 'demo') return DemoStore.deleteCalendarEvent(token, id);
    return callRemote({ action: 'deleteCalendarEvent', token, id });
  },
  /* ---------- 0~8단계 성장 체크리스트 ---------- */
  async getStageChecks(token) {
    if (appMode() === 'demo') return DemoStore.getStageChecks(token);
    return callRemote({ action: 'getStageChecks', token });
  },
  async saveStageCheck(token, input) {
    if (appMode() === 'demo') return DemoStore.saveStageCheck(token, input);
    return callRemote({ action: 'saveStageCheck', token, stageCheck: input });
  },
  /* ---------- 룸 신청 · 룸 관리 ---------- */
  async saveRoom(token, input) {
    if (appMode() === 'demo') return DemoStore.saveRoom(token, input);
    return callRemote({ action: 'saveRoom', token, room: input });
  },
  async deleteRoom(token, id) {
    if (appMode() === 'demo') return DemoStore.deleteRoom(token, id);
    return callRemote({ action: 'deleteRoom', token, id });
  },
  async saveRoomBooking(token, input) {
    if (appMode() === 'demo') return DemoStore.saveRoomBooking(token, input);
    return callRemote({ action: 'saveRoomBooking', token, booking: input });
  },
  async reviewRoomBooking(token, id, action, reason) {
    if (appMode() === 'demo') return DemoStore.reviewRoomBooking(token, id, action, reason);
    return callRemote({ action: 'reviewRoomBooking', token, id, decision: action, reason: reason || '' });
  },
  async deleteRoomBooking(token, id) {
    if (appMode() === 'demo') return DemoStore.deleteRoomBooking(token, id);
    return callRemote({ action: 'deleteRoomBooking', token, id });
  },
  /* ---------- 문화부 협조 ---------- */
  async saveCultureRequest(token, input) {
    if (appMode() === 'demo') return DemoStore.saveCultureRequest(token, input);
    return callRemote({ action: 'saveCultureRequest', token, request: input });
  },
  async deleteCultureRequest(token, id) {
    if (appMode() === 'demo') return DemoStore.deleteCultureRequest(token, id);
    return callRemote({ action: 'deleteCultureRequest', token, id });
  },
  async reviewCultureRequest(token, id, status, note) {
    if (appMode() === 'demo') return DemoStore.reviewCultureRequest(token, id, status, note);
    return callRemote({ action: 'reviewCultureRequest', token, id, status, note: note || '' });
  },
  /* ---------- 메뉴별 관리 권한 위임 ---------- */
  async saveStaffPermissions(token, id, perms) {
    if (appMode() === 'demo') return DemoStore.saveStaffPermissions(token, id, perms);
    return callRemote({ action: 'saveStaffPermissions', token, id, can_manage_rooms: perms && perms.can_manage_rooms === true, can_manage_culture: perms && perms.can_manage_culture === true });
  },
  async ping(url) {
    if (!url && appMode() === 'demo') return DemoStore.ping();
    return callRemote({ action: 'ping' }, url || sheetUrl());
  }
};

/* 세션 */
function saveSession(token) { try { localStorage.setItem(STORE_KEYS.session, JSON.stringify({ token })); } catch (e) {} }
function loadSession() { try { return JSON.parse(localStorage.getItem(STORE_KEYS.session) || 'null'); } catch (e) { return null; } }
function clearSession() { try { localStorage.removeItem(STORE_KEYS.session); } catch (e) {} }

/* 입구 잠금(Gate Lock) 세션 — sessionStorage: 탭이 열려 있는 동안 새로고침해도 유지 */
function loadGateSession() {
  try {
    const g = JSON.parse(sessionStorage.getItem(STORE_KEYS.gateSession) || 'null');
    if (!g || g.passed !== true) return null;
    if (g.mode !== appMode()) return null; /* 시트/데모 모드가 바뀌면 다시 입장 */
    return g;
  } catch (e) { return null; }
}
function saveGateSession(gateToken) {
  try {
    sessionStorage.setItem(STORE_KEYS.gateSession, JSON.stringify({ passed: true, mode: appMode(), gateToken: gateToken || '' }));
  } catch (e) {}
}
function clearGateSession() {
  try { sessionStorage.removeItem(STORE_KEYS.gateSession); } catch (e) {}
  state.gatePassed = false;
  state.gateToken = null;
}
function isGatePassed() { return state.gatePassed === true; }

/* =========================================================
   7. 토스트 · 모달
   ========================================================= */
function toast(message, type = 'info') {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('data-testid', 'toast');
  el.innerHTML = `${icon(type === 'success' ? 'check' : 'info', 16)}<span>${esc(message)}</span>`;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 320);
  }, type === 'error' ? 4200 : 2800);
}

const modalState = { open: false, onConfirm: null };
function modalOpen(html) {
  const root = document.getElementById('modal-root');
  root.innerHTML = `<div class="modal-backdrop"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`;
  modalState.open = true;
  document.body.classList.add('modal-open');
}
function closeModal() {
  modalState.open = false;
  modalState.onConfirm = null;
  state.attModal = null;
  const root = document.getElementById('modal-root');
  if (root) root.innerHTML = '';
  document.body.classList.remove('modal-open');
}
function confirmAction(title, message, onYes, okLabel = '삭제') {
  modalState.onConfirm = onYes;
  modalOpen(`
    <div class="modal-head"><h2>${esc(title)}</h2><button class="icon-btn" data-action="modal-close" aria-label="닫기">${icon('x', 18)}</button></div>
    <p class="modal-message">${esc(message)}</p>
    <div class="modal-actions">
      <button class="btn btn-ghost" data-action="modal-close" data-testid="confirm-cancel">취소</button>
      <button class="btn btn-danger" data-action="confirm-yes" data-testid="confirm-yes">${esc(okLabel)}</button>
    </div>`);
}

function handleApiError(err, fallback) {
  if (err && err.code === 'unauthorized') {
    clearSession();
    showLogin();
    toast('로그인이 만료되었습니다. 다시 로그인해 주세요.', 'error');
    return;
  }
  toast((err && err.message) || fallback || '요청을 처리하지 못했습니다.', 'error');
}

/* =========================================================
   8. 내적·외적 단계 요약 카드 (기존 7각형 그래프 삭제 · 외적단계 A~G · 내적단계 0~8단계)
   ========================================================= */
function stageDefByNo(stage) {
  return STAGE_DEFS.find(d => d.stage === Number(stage)) || null;
}
function internalStageCardSummary(student) {
  const month = stageMonthValue();
  const st = stageMonthStatus(student.id, month);
  const change = stageChangeOf(student.id, month);
  const checked = stageCheckedMap(student.id, month);
  const def = st.stage === null ? null : stageDefByNo(st.stage);
  const curItems = def ? def.items : [];
  const curDone = curItems.filter(it => checked[it.id]).length;
  return {
    month, stage: st.stage, blank: st.blank, def,
    achievedCount: st.achieved.length, stageCount: STAGE_DEFS.length,
    curDone, curTotal: curItems.length,
    checkedCount: stageCheckedCountOf(checked), itemCount: STAGE_ITEM_IDS.length,
    meetings: st.meetings, change
  };
}
function renderInternalStageSummaryCard(student) {
  const s = internalStageCardSummary(student);
  const measured = s.stage !== null;
  const stageBadge = `<span class="badge badge-int-stage stage-card-badge" data-testid="profile-internal-card-badge" data-stage="${measured ? escAttr(String(s.stage)) : ''}">내적단계 ${measured ? `${esc(String(s.stage))}단계` : '미측정'}</span>`;
  const changeHtml = s.change
    ? `<span class="stage-change stage-change-${stageChangeClass(s.change)}" data-testid="profile-internal-card-change">${stageChangeLabel(s.change)}</span>`
    : `<span class="stage-change stage-change-none" data-testid="profile-internal-card-change">비교 없음</span>`;
  const title = measured ? `${esc(String(s.stage))}단계 · ${esc(s.def ? s.def.title : '')}` : '아직 성장 기록이 없습니다';
  const curProgress = measured && s.curTotal
    ? `<b data-testid="profile-internal-card-cur">${s.curDone} / ${s.curTotal}</b><small>항목</small>`
    : `<b data-testid="profile-internal-card-cur">–</b><small>항목</small>`;
  return `
  <section class="chart-panel internal stage-card" data-testid="profile-internal-card" data-stage="${measured ? escAttr(String(s.stage)) : ''}" data-month="${escAttr(s.month)}">
    <header class="chart-head">
      <div class="chart-title">
        <span class="group-badge internal">내적 부분</span>
        <h2>마음의 내적 성장</h2>
      </div>
      ${stageBadge}
    </header>
    <p class="stage-card-title" data-testid="profile-internal-card-title">${title}</p>
    <div class="stage-card-stats">
      <div class="stage-stat">
        <small>완료 단계</small>
        <span><b data-testid="profile-internal-card-achieved">${s.achievedCount} / ${s.stageCount}</b><small>단계</small></span>
      </div>
      <div class="stage-stat">
        <small>현재 단계 달성 항목</small>
        <span>${curProgress}</span>
      </div>
      <div class="stage-stat">
        <small>이번 달 체크</small>
        <span><b data-testid="profile-internal-card-checks">${s.checkedCount} / ${s.itemCount}</b><small>항목</small></span>
      </div>
      <div class="stage-stat">
        <small>전월 대비</small>
        <span>${changeHtml}</span>
      </div>
    </div>
    <p class="stage-card-meta" data-testid="profile-internal-card-meta">${esc(monthLabel(s.month))} 기준 · 이번 달 만남 <b data-testid="profile-internal-card-meetings">${s.meetings}회</b></p>
    <p class="stage-card-note stage-card-foot-note">${icon('info', 13)} 0~8단계 체크 입력은 상단 <b>정보 수정</b>에서 합니다.</p>
  </section>`;
}
function renderExternalStageSummaryCard(student) {
  const ext = externalStageOf(student);
  const def = externalStageDef(ext);
  const badge = ext
    ? `<span class="badge badge-ext-stage stage-card-badge" data-testid="profile-external-card-badge" data-stage="${escAttr(ext)}">외적단계 ${esc(ext)}</span>`
    : `<span class="badge badge-ext-stage unset stage-card-badge" data-testid="profile-external-card-badge" data-stage="">외적단계 미설정</span>`;
  return `
  <section class="chart-panel external stage-card" data-testid="profile-external-card" data-stage="${escAttr(ext)}">
    <header class="chart-head">
      <div class="chart-title">
        <span class="group-badge external">외적 부분</span>
        <h2>삶의 외적 실천</h2>
      </div>
      ${badge}
    </header>
    ${def ? `<p class="stage-card-title" data-testid="profile-external-card-title">${esc(def.label)}</p>` : ''}
    <div class="ext-stage-detail profile-ext-detail" data-testid="profile-external-card-detail">${renderExtStageDetailHTML(ext)}</div>
    <p class="stage-card-note stage-card-foot-note">${icon('info', 13)} 외적 단계 선택은 <b>정보 수정</b>에서 합니다.</p>
  </section>`;
}

/* =========================================================
   9. 라우팅 · 인증 흐름
   ========================================================= */
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const parts = pathPart.split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s); } catch (e) { return s; } });
  return { parts };
}
function navigate(path) {
  const target = path.startsWith('#') ? path : '#' + path;
  if (location.hash === target) { routeFromHash(); } else { location.hash = target; }
}

function applyAuth(data) {
  state.mode = appMode();
  state.token = data.token || state.token;
  state.me = data.me;
  state.org = normalizeOrg(data.org);
  state.staff = data.staff || [];
  state.students = data.students || [];
  state.attendance = data.attendance || [];
  state.archives = data.archives || [];
  state.scheduledPlacements = data.scheduledPlacements || [];
  state.dues = data.dues || [];
  state.calendar = data.teacherCalendar || [];
  state.rooms = data.rooms || [];
  state.roomBookings = data.roomBookings || [];
  state.cultureRequests = data.cultureRequests || [];
  state.view = 'org';
  state.listCtx = null;
  state.filters = { q: '', grade: '', dept: '', ext: '', int: '', duty: false };
  state.orgGradeFilter = '';
  state.currentStudentId = null;
  state.currentStaffId = null;
  state.currentDept = '';
  state.currentGrade = '';
  state.editing = false;
  state.draft = null;
  state.pendingPhoto = null;
  state.adminTab = 'org';
  state.orgEditing = null;
  state.orgDeptGrade = state.org.grades[0] || '';
  state.attGrade = ''; state.attDept = '';
  state.duesGrade = ''; state.duesDept = '';
  state.placement = defaultPlacementState();
  state.archiveOpen = {};
  state.profileOpen = {};
  const att0 = attDefaultSelection();
  state.attDate = att0.date;
  state.attService = att0.service_type;
  state.attPeriod = 'month';
  state.attProfilePeriod = {};
  state.attModal = null;
  state.attSaving = false;
  state.duesMonth = duesDefaultMonth();
  state.calMode = 'month';
  state.calAnchor = todayYmd();
  state.calReportAnchor = attDefaultSelection().date;
  state.calRepMode = '';
  state.calRepGrade = '';
  state.calRepTeacherId = '';
  state.calModal = null;
  state.stageChecks = data.stageChecks || [];
  state.stageMonth = todayMonth();
  state.stageCollapsed = {};
  state.stageAnchor = todayMonth();
  state.stageGrade = ''; state.stageDept = ''; state.stageQ = '';
  state.stageTrendStudentId = '';
  state.roomDate = todayYmd();
  state.roomBookingEditId = null;
  state.roomHistoryFilter = '';
  state.cultureFilter = '';
  state.cultureApprovalFilter = '';
  state.cultureModal = null;
  state.calFilter = { grade: '', dept: '', teacher: '', q: '' };
  state.calRepPeriod = 'week';
  state.drawerOpen = false;
  state.globalSearchQ = '';
  state.homeDept = '';
  state.homeGrade = '';
  state.homeWeekAnchor = '';
  state.homeTrendPeriod = '8w';
  state.attTargets = loadAttTargets();
  invalidateAttIndex(); invalidateStageIndex();
}
function applyDataPayload(data) {
  if (data.me) state.me = data.me;
  if (data.org) state.org = normalizeOrg(data.org);
  if (data.attTargets) { try { cacheAttTargets(data.attTargets); } catch (e) {} }
  if (state.homeGrade && !state.org.grades.includes(state.homeGrade)) state.homeGrade = '';
  if (state.orgDeptGrade && !state.org.grades.includes(state.orgDeptGrade)) state.orgDeptGrade = state.org.grades[0] || '';
  if (state.attGrade && !state.org.grades.includes(state.attGrade)) state.attGrade = '';
  if (state.attDept && !gradeHasDept(state.attGrade, state.attDept)) state.attDept = '';
  if (state.duesGrade && !state.org.grades.includes(state.duesGrade)) state.duesGrade = '';
  if (state.duesDept && !gradeHasDept(state.duesGrade, state.duesDept)) state.duesDept = '';
  if (data.staff) state.staff = data.staff;
  if (data.students) state.students = data.students;
  if (data.attendance) state.attendance = data.attendance;
  if (data.archives) state.archives = data.archives;
  if (data.scheduledPlacements) state.scheduledPlacements = data.scheduledPlacements;
  if (data.dues) state.dues = data.dues;
  if (data.teacherCalendar) state.calendar = data.teacherCalendar;
  if (data.stageChecks) state.stageChecks = data.stageChecks;
  if (data.rooms) state.rooms = data.rooms;
  if (data.roomBookings) state.roomBookings = data.roomBookings;
  if (data.cultureRequests) state.cultureRequests = data.cultureRequests;
  if (data.token) state.token = data.token;
  invalidateAttIndex(); invalidateStageIndex();
  sanitizeOrgStateRefs();
}

function enterApp(data) {
  applyAuth(data);
  saveSession(data.token);
  const h = location.hash;
  if (!h || h === '#' || h === '#/login' || h === '#/org') {
    /* v7: 기본 진입 화면은 대/중/소 메뉴 홈 (#/home) — #/org는 그대로 조직도 */
    history.replaceState(null, '', location.pathname + location.search + '#/home');
  }
  routeFromHash();
}

function routeFromHash() {
  if (!isGatePassed()) { showGate(); return; } /* 게이트 통과 전에는 어떤 해시(#/admin 등)도 무시하고 게이트 화면만 */
  if (!state.token) { showLogin(); return; }
  if (state.drawerOpen) closeDrawer();
  const { parts } = parseHash();
  const p0 = parts[0] || 'home';
  if (p0 === 'home') {
    state.view = 'home';
    render();
  } else if (p0 === 'my') {
    state.view = 'my';
    render();
  } else if (p0 === 'org') {
    state.view = 'org';
    render();
  } else if (p0 === 'students') {
    state.view = 'list';
    render();
  } else if (p0 === 'student') {
    const id = parts[1];
    const s = state.students.find(x => x.id === id);
    if (!s) {
      toast('해당 학생을 찾을 수 없거나 조회 권한이 없습니다.', 'error');
      state.view = 'list';
      history.replaceState(null, '', location.pathname + location.search + '#/students');
      render();
      return;
    }
    state.view = 'profile';
    state.currentStudentId = id;
    state.editing = false;
    state.draft = null;
    state.pendingPhoto = null;
    render();
  } else if (p0 === 'new') {
    openNewStudent();
  } else if (p0 === 'attendance') {
    if (!state.attDate) { const d0 = attDefaultSelection(); state.attDate = d0.date; state.attService = d0.service_type; }
    state.view = 'attendance';
    render();
  } else if (p0 === 'dues') {
    if (!state.duesMonth) state.duesMonth = duesDefaultMonth();
    state.view = 'dues';
    render();
  } else if (p0 === 'calendar') {
    if (!state.calAnchor) state.calAnchor = todayYmd();
    if (!state.calReportAnchor) state.calReportAnchor = attDefaultSelection().date;
    /* #/calendar 로 새로 진입하면 월간 달력부터 — 주간보고서는 #/report 또는 서브탭으로 연다 */
    state.calMode = 'month';
    state.view = 'calendar';
    render();
  } else if (p0 === 'report') {
    /* #/report — 일정·보고 → 보고서 탭 바로 열기 */
    if (!state.calAnchor) state.calAnchor = todayYmd();
    if (!state.calReportAnchor) state.calReportAnchor = attDefaultSelection().date;
    state.calMode = 'report';
    state.view = 'calendar';
    render();
  } else if (p0 === 'stages') {
    if (!isValidMonth(state.stageAnchor)) state.stageAnchor = todayMonth();
    state.view = 'stages';
    render();
  } else if (p0 === 'rooms') {
    if (!canViewRoomsMenu(state.me)) {
      toast('룸 신청 메뉴는 주교사 이상 또는 룸 관리 권한을 위임받은 교사만 사용할 수 있습니다.', 'error');
      history.replaceState(null, '', location.pathname + location.search + '#/home');
      state.view = 'home';
      render();
      return;
    }
    if (!state.roomDate) state.roomDate = todayYmd();
    state.view = 'rooms';
    render();
  } else if (p0 === 'culture') {
    state.view = 'culture';
    render();
  } else if (p0 === 'approvals') {
    if (!canAccessApprovals(state.me)) {
      toast('승인 관리는 서무 또는 권한을 위임받은 담당 관리자만 접근할 수 있습니다.', 'error');
      history.replaceState(null, '', location.pathname + location.search + '#/home');
      state.view = 'home';
      render();
      return;
    }
    state.view = 'approvals';
    render();
  } else if (p0 === 'staff') {
    const id = parts[1];
    const target = state.staff.find(x => x.id === id);
    if (!target || !isStaffInViewerScope(state.me, target)) {
      toast('해당 교사 프로필은 조회 범위 밖입니다.', 'error');
      history.replaceState(null, '', location.pathname + location.search + '#/home');
      state.view = 'home';
      render();
      return;
    }
    state.view = 'staffProfile';
    state.currentStaffId = id;
    render();
  } else if (p0 === 'dept') {
    const name = parts[1] || '';
    if (!canViewDeptProfile(state.me, name)) {
      toast('해당 부서 프로필은 조회 범위 밖입니다.', 'error');
      history.replaceState(null, '', location.pathname + location.search + '#/home');
      state.view = 'home';
      render();
      return;
    }
    state.view = 'deptProfile';
    state.currentDept = name;
    render();
  } else if (p0 === 'grade') {
    const name = parts[1] || '';
    if (!canViewGradeProfile(state.me, name)) {
      toast('해당 학년 프로필은 조회 범위 밖입니다.', 'error');
      history.replaceState(null, '', location.pathname + location.search + '#/home');
      state.view = 'home';
      render();
      return;
    }
    state.view = 'gradeProfile';
    state.currentGrade = name;
    render();
  } else if (p0 === 'admin') {
    if (!isAdmin(state.me)) {
      toast('조직 관리는 서무만 접근할 수 있습니다.', 'error');
      history.replaceState(null, '', location.pathname + location.search + '#/home');
      state.view = 'home';
      render();
      return;
    }
    state.view = 'admin';
    const tab = parts[1];
    if (['org', 'staff', 'placement', 'sheet', 'security'].includes(tab)) state.adminTab = tab;
    state.orgEditing = null;
    render();
  } else {
    history.replaceState(null, '', location.pathname + location.search + '#/home');
    state.view = 'home';
    render();
  }
}

/* =========================================================
   9-1. 웹 입구 잠금 화면 (Gate Screen)
   ========================================================= */
function showGateError(msg) {
  const el = document.getElementById('gate-error');
  if (!el) return;
  el.hidden = !msg;
  el.textContent = msg || '';
}

function renderGateView() {
  const mode = appMode();
  return `
  <div class="login-wrap gate-wrap" data-testid="gate-view">
    <div class="login-card gate-card">
      <div class="login-brand"><span class="brand-mark lg gate-mark">${icon('lock', 27)}</span></div>
      <h1>입장 비밀번호</h1>
      <p class="login-sub">조직 인사데이터는 조직 공통 <b>입장 비밀번호</b>를<br>먼저 확인한 뒤 로그인 화면으로 이동합니다.</p>
      <div class="login-mode ${mode}">${mode === 'sheet' ? `${icon('link', 14)} 구글 시트 연동 모드 · Apps Script에서 입장 비밀번호를 확인합니다` : `${icon('info', 14)} 지금은 체험용 데모 모드입니다`}</div>
      <div class="login-note">${mode === 'sheet'
        ? '관리자가 안내한 <b>조직 공통 입장 비밀번호</b>를 입력해 주세요.'
        : '입장 비밀번호를 통과하면 이름 + PIN 로그인 화면이 나타납니다.'}</div>
      <form id="gate-form" class="login-form gate-form" data-testid="gate-form" novalidate>
        <div class="field">
          <label for="gate-input">입장 비밀번호</label>
          <input id="gate-input" name="gatePassword" type="password" maxlength="20" placeholder="조직 공통 입장 비밀번호" autocomplete="off" autocapitalize="off" spellcheck="false" data-testid="gate-input">
        </div>
        <div class="login-error" id="gate-error" role="alert" hidden data-testid="gate-error"></div>
        <button type="submit" class="btn btn-primary btn-lg btn-block gate-submit" data-testid="gate-submit">${icon('lock', 16)} 입장하기</button>
      </form>
      ${mode === 'demo'
        ? `<div class="gate-hint" data-testid="gate-hint">${icon('info', 14)}<span><b>데모 모드</b> 테스트용 초기 입장 비밀번호는 <code>1234</code>입니다. 서무가 <b>관리 → 보안 설정</b>에서 변경할 수 있어요.</span></div>`
        : `<div class="gate-hint sheet" data-testid="gate-hint">${icon('shield', 14)}<span>입장 비밀번호는 Apps Script 스크립트 속성 <code>ORG_GATE_PASSWORD</code>에 저장되며, 서무가 <b>관리 → 보안 설정</b>에서 변경할 수 있습니다.</span></div>`}
      <div class="login-foot">
        <button type="button" class="link-btn" data-action="open-sheet-modal" data-testid="gate-sheet-settings">${icon('link', 13)} ${mode === 'sheet' ? '시트 연동 설정 변경 · 데모로 전환' : '시트 연동 설정'}</button>
      </div>
    </div>
    <p class="login-copy">Google 스프레드시트 · Apps Script로 조직 데이터를 함께 관리합니다.</p>
  </div>`;
}

function showGate(message) {
  state.view = 'gate';
  state.token = null; state.me = null;
  state.students = []; state.staff = []; state.attendance = []; state.draft = null; state.pendingPhoto = null;
  state.editing = false; state.listCtx = null; state.orgEditing = null;
  state.attModal = null; state.currentStaffId = null; state.currentDept = ''; state.currentGrade = '';
  state.filters = { q: '', grade: '', dept: '' };
  state.mode = appMode();
  closeModal();
  const app = document.getElementById('app');
  if (!app) return;
  app.innerHTML = renderGateView();
  if (message) showGateError(message);
  window.scrollTo(0, 0);
}

async function handleGateSubmit() {
  const form = document.getElementById('gate-form');
  if (!form) return;
  const input = document.getElementById('gate-input');
  const pw = (input && input.value ? input.value : '').trim();
  const btn = form.querySelector('button[type="submit"]');
  showGateError('');
  if (!pw) { showGateError('입장 비밀번호를 입력해 주세요.'); if (input) { try { input.focus(); } catch (e) {} } return; }
  if (btn && btn.disabled) return;
  if (btn) { btn.disabled = true; btn.innerHTML = '확인 중…'; }
  try {
    const res = await Api.verifyGatePassword(pw);
    state.gatePassed = true;
    state.gateToken = res.gateToken || '';
    saveGateSession(state.gateToken);
    showLogin(); /* 게이트 통과 후에만 로그인 화면 진입 */
  } catch (err) {
    showGateError((err && err.message) || '입장 비밀번호가 올바르지 않습니다.');
    if (btn) { btn.disabled = false; btn.innerHTML = `${icon('lock', 16)} 입장하기`; }
    if (input) { try { input.focus(); input.select(); } catch (e) {} }
  }
}

/* =========================================================
   10. 로그인 화면
   ========================================================= */
function showLoginError(msg) {
  const el = document.getElementById('login-error');
  if (!el) return;
  el.hidden = !msg;
  el.textContent = msg || '';
}

function renderLoginView() {
  const mode = appMode();
  /* 데모 원클릭 계정의 직책은 현재 role_defs(이름 변경 반영)에서 동적으로 읽는다 */
  const demoData = mode === 'demo' ? (() => { try { return DemoStore.load(); } catch (e) { return null; } })() : null;
  const demoDefs = demoData ? demoData.role_defs : DEFAULT_ROLE_DEFS;
  const demoButtons = [
    { id: 'M03', role: '서무',   name: '김은혜', desc: '전체 관리 · 조직/시트 설정' },
    { id: 'M04', role: '교육과장', name: '최민수', desc: '과장 이상 전체 학생 열람·관리' },
    { id: 'M05', role: '주교사', name: '정하늘', desc: '중1 담당' },
    { id: 'M07', role: '교사',   name: '한지민', desc: '중1 1부 담당' },
    { id: 'M73', role: '동아리 교사', name: '차은재', desc: '찬양동아리 담당' }
  ].map(b => {
    const st = demoData && (demoData.staff || []).find(x => x.id === b.id);
    const role = st ? st.role : b.role;
    return { ...b, role, cls: roleClass(role, demoDefs) };
  });
  return `
  <div class="login-wrap" data-testid="login-view">
    <div class="login-card">
      <div class="login-brand"><span class="brand-mark lg">${icon('org', 28)}</span></div>
      <h1>조직 인사데이터</h1>
      <p class="login-sub">우리 조직의 구성원과 학생 인사 정보를<br>한눈에 보고 함께 관리하는 공간입니다.</p>
      <div class="login-mode ${mode}">${mode === 'sheet' ? `${icon('link', 14)} 구글 시트 연동 모드 · Apps Script 웹 앱에 연결됩니다` : `${icon('info', 14)} 지금은 체험용 데모 모드입니다`}</div>
      <div class="login-note">${mode === 'sheet'
        ? '구글 시트에 등록된 <b>이름</b>과 <b>PIN</b>으로 로그인하세요.'
        : '데모 데이터로 바로 체험할 수 있어요. 실제 구글 시트와 연결하려면 아래 <b>시트 연동 설정</b>을 눌러 주세요.'}</div>
      <form id="login-form" class="login-form" data-testid="login-form" novalidate>
        <div class="field">
          <label for="login-name">이름</label>
          <input id="login-name" name="name" type="text" placeholder="예: 김은혜" autocomplete="username" data-testid="login-name">
        </div>
        <div class="field">
          <label for="login-pin">PIN</label>
          <input id="login-pin" name="pin" type="password" inputmode="numeric" maxlength="8" placeholder="4~8자리 숫자" autocomplete="current-password" data-testid="login-pin">
        </div>
        <div class="login-error" id="login-error" role="alert" hidden data-testid="login-error"></div>
        <button type="submit" class="btn btn-primary btn-lg btn-block" data-testid="login-submit">로그인</button>
      </form>
      ${mode === 'demo' ? `
      <div class="login-divider"><span>데모 모드 원클릭 체험</span></div>
      <div class="quick-logins">
        ${demoButtons.map(b => `
        <button type="button" class="quick-login" data-action="quick-login" data-id="${b.id}" data-testid="quick-login-${b.cls}">
          <span class="role-badge role-${b.cls}">${esc(b.role)}</span>
          <span class="quick-login-text"><b>${esc(b.name)}</b><small>${esc(b.desc)}</small></span>
          ${icon('chevron', 15)}
        </button>`).join('')}
      </div>` : ''}
      <div class="login-foot">
        <button type="button" class="link-btn" data-action="open-sheet-modal" data-testid="login-sheet-settings">${icon('link', 13)} ${mode === 'sheet' ? '시트 연동 설정 변경 · 데모로 전환' : '시트 연동 설정'}</button>
      </div>
    </div>
    <p class="login-copy">Google 스프레드시트 · Apps Script로 조직 데이터를 함께 관리합니다.</p>
  </div>`;
}

function showLogin() {
  if (!isGatePassed()) { showGate(); return; } /* 게이트 통과 전에는 로그인 화면을 노출하지 않음 */
  state.token = null; state.me = null; state.view = 'login';
  state.students = []; state.staff = []; state.attendance = []; state.draft = null; state.pendingPhoto = null;
  state.editing = false; state.listCtx = null; state.filters = { q: '', grade: '', dept: '' }; state.orgEditing = null;
  state.attModal = null; state.currentStaffId = null; state.currentDept = ''; state.currentGrade = '';
  state.mode = appMode();
  closeModal();
  const app = document.getElementById('app');
  if (!app) return;
  app.innerHTML = renderLoginView();
  window.scrollTo(0, 0);
}

async function handleLogin() {
  const form = document.getElementById('login-form');
  if (!form) return;
  const nameEl = document.getElementById('login-name');
  const pinEl = document.getElementById('login-pin');
  const name = nameEl.value.trim();
  const pin = pinEl.value.trim();
  const btn = form.querySelector('button[type="submit"]');
  showLoginError('');
  if (!name || !pin) { showLoginError('이름과 PIN을 모두 입력해 주세요.'); return; }
  if (btn.disabled) return;
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = '로그인 중…';
  try {
    const data = await Api.login(name, pin, state.gateToken);
    enterApp(data);
  } catch (err) {
    if (err && err.code === 'gate_locked') {
      /* 시트 모드에서 입장 토큰이 만료/무효화된 경우 → 게이트 화면으로 되돌림 */
      clearGateSession();
      showGate((err && err.message) || '입장 비밀번호를 다시 확인해 주세요.');
      return;
    }
    showLoginError((err && err.message) || '로그인하지 못했습니다.');
    btn.disabled = false;
    btn.textContent = label || '로그인';
  }
}

async function handleQuickLogin(id) {
  if (appMode() === 'sheet') { toast('원클릭 체험은 데모 모드에서만 사용할 수 있습니다.', 'info'); return; }
  try {
    const data = await DemoStore.quickLogin(id);
    enterApp(data);
  } catch (err) {
    handleApiError(err, '데모 로그인에 실패했습니다.');
  }
}

function handleLogout() {
  clearSession();
  clearGateSession(); /* 로그아웃하면 입구도 다시 잠금 */
  state.token = null; state.me = null;
  history.replaceState(null, '', location.pathname + location.search + '#/login');
  showGate();
  toast('로그아웃되었습니다. 입구가 다시 잠겼습니다.', 'info');
}

function handleLockGate() {
  /* 잠금 버튼: 로그인 세션과 입장 통과를 모두 해제하고 게이트 화면으로 */
  clearSession();
  clearGateSession();
  state.token = null; state.me = null;
  history.replaceState(null, '', location.pathname + location.search + '#/login');
  showGate();
  toast('입구를 다시 잠갔습니다. 입장 비밀번호를 입력해 주세요.', 'info');
}

/* =========================================================
   11. 앱 셸 렌더링
   ========================================================= */
function render() {
  const app = document.getElementById('app');
  if (!app) return;
  if (!isGatePassed()) { showGate(); return; }
  if (!state.token || !state.me) { showLogin(); return; }
  app.innerHTML = renderShell();
  window.scrollTo(0, 0);
  ensureBottomNavActiveVisible();
  applyRepStackFits();
  if (state.view === 'org') { applyOrgChartScale(); if (typeof requestAnimationFrame === 'function') requestAnimationFrame(applyOrgChartScale); }
}

/* 모바일 하단 내비게이션(가로 스크롤)에서 현재 탭이 잘리지 않도록 화면 안으로 가져온다 */
function ensureBottomNavActiveVisible() {
  const nav = document.querySelector('.bottomnav');
  const act = nav && nav.querySelector('.bottomnav-item.active');
  if (!nav || !act) return;
  const navRect = nav.getBoundingClientRect();
  const r = act.getBoundingClientRect();
  if (r.left < navRect.left || r.right > navRect.right) {
    try { nav.scrollLeft = Math.max(0, act.offsetLeft - (nav.clientWidth - act.clientWidth) / 2); } catch (e) {}
  }
}

/* 모바일(<=820px) 조직도: .org-chart-scroll 내부에서만 축소(fit)·가로 스크롤(zoom)을 처리해
 * 트리 도형과 가지선을 그대로 유지하면서 페이지 전체 가로 넘침을 막는다. */
function applyOrgChartScale() {
  const wrap = document.querySelector('[data-testid="org-chart-scroll"]');
  if (!wrap) return;
  const chart = wrap.querySelector('.org-chart');
  if (!chart) return;
  const mobile = (window.innerWidth || 0) <= 820;
  if (!mobile) {
    chart.style.transform = '';
    wrap.style.height = '';
    wrap.classList.remove('is-scaled');
    return;
  }
  const mode = state.orgZoom === 'zoom' ? 'zoom' : 'fit';
  const naturalWidth = chart.scrollWidth || 1120;
  const naturalHeight = chart.scrollHeight || 0;
  const avail = wrap.clientWidth || 360;
  if (mode === 'zoom') {
    chart.style.transform = 'none';
    wrap.style.height = '';
    wrap.classList.remove('is-scaled');
    if (wrap.dataset.centered !== '1') {
      wrap.dataset.centered = '1';
      try { wrap.scrollLeft = Math.max(0, Math.round((naturalWidth - avail) / 2)); } catch (e) {}
    }
  } else {
    const scale = Math.min(1, avail / naturalWidth);
    chart.style.transformOrigin = 'top left';
    chart.style.transform = `scale(${scale})`;
    wrap.style.height = `${Math.ceil(naturalHeight * scale)}px`;
    wrap.classList.add('is-scaled');
  }
}

/* v9: ☰ 왼쪽 슬라이드 드로어 메뉴 모델 — 기존 대/중/소 메뉴 구조와 직책별 권한을 100% 반영한다.
   · 홈(종합 현황) · 나의 페이지
   · 조직 · 학생 / 출결 · 회비 / 일정 · 보고 / 협조 · 룸(권한자만) / 관리(서무 전용) */
function drawerMenuModel() {
  const me = state.me;
  const ap = approvalPendingCounts();
  const inReport = state.view === 'calendar' && state.calMode === 'report';
  const groups = [];
  groups.push({
    title: '기본', id: 'base', items: [
      { id: 'home', label: '종합 현황', icon: 'home', href: '#/home', active: state.view === 'home' },
      { id: 'my', label: '나의 페이지', icon: 'star', href: '#/my', active: state.view === 'my' }
    ]
  });
  groups.push({
    title: '조직 · 학생', id: 'orgstudents', items: [
      { id: 'org', label: '조직도', icon: 'org', href: '#/org', active: state.view === 'org' },
      { id: 'students', label: '학생 관리', icon: 'students', href: '#/students', active: state.view === 'list' || state.view === 'profile' },
      { id: 'stages', label: '성장 현황', icon: 'trendUp', href: '#/stages', active: state.view === 'stages' }
    ]
  });
  groups.push({
    title: '출결 · 회비', id: 'attdues', items: [
      { id: 'attendance', label: '예배 출결', icon: 'checkSquare', href: '#/attendance', active: state.view === 'attendance' },
      { id: 'dues', label: '회비', icon: 'wallet', href: '#/dues', active: state.view === 'dues' }
    ]
  });
  groups.push({
    title: '일정 · 보고', id: 'calrep', items: [
      { id: 'calendar', label: '캘린더', icon: 'calendar', href: '#/calendar', active: state.view === 'calendar' && !inReport },
      { id: 'report', label: '보고서', icon: 'listCheck', href: '#/report', active: state.view === 'calendar' && inReport }
    ]
  });
  const collabItems = [];
  if (canViewRoomsMenu(me)) collabItems.push({ id: 'rooms', label: '룸 신청', icon: 'door', href: '#/rooms', active: state.view === 'rooms' });
  collabItems.push({ id: 'culture', label: '문화부 협조', icon: 'megaphone', href: '#/culture', active: state.view === 'culture' });
  if (canAccessApprovals(me)) collabItems.push({ id: 'approvals', label: '승인 관리', icon: 'shield', href: '#/approvals', active: state.view === 'approvals', badge: ap.total });
  if (collabItems.length) groups.push({ title: '협조 · 룸', id: 'collab', items: collabItems });
  if (isAdmin(me)) {
    groups.push({
      title: '관리', id: 'admin', adminOnly: true, items: [
        { id: 'admin-org', label: '학년 · 부서 · 동아리 · 직책', icon: 'admin', href: '#/admin/org', active: state.view === 'admin' && state.adminTab === 'org' },
        { id: 'admin-staff', label: '조직 인원 · 권한', icon: 'org', href: '#/admin/staff', active: state.view === 'admin' && state.adminTab === 'staff' },
        { id: 'admin-placement', label: '조직 배치', icon: 'students', href: '#/admin/placement', active: state.view === 'admin' && state.adminTab === 'placement' },
        { id: 'admin-sheet', label: '시스템', icon: 'shield', href: '#/admin/sheet', active: state.view === 'admin' && state.adminTab === 'sheet' }
      ]
    });
  }
  return groups;
}
function staffScopeSuffix(me) {
  if (!me) return '';
  if (isLeadTeacherRole(me.role)) return me.grade ? ` · ${me.grade}` : '';
  if (isTeacherRole(me.role)) {
    const parts = [];
    if (me.grade) parts.push(me.grade);
    if (me.department) parts.push(me.department);
    if (me.club) parts.push(me.club);
    return parts.length ? ` · ${parts.join(' ')}` : '';
  }
  return '';
}
function nameInitial(name) {
  const t = String(name === null || name === undefined ? '' : name).trim();
  return t ? Array.from(t)[0] : '?';
}
function renderDrawer() {
  const me = state.me;
  const mode = state.mode;
  const groups = drawerMenuModel();
  const open = state.drawerOpen === true;
  const groupsHtml = groups.map(g => `
    <div class="drawer-group ${g.adminOnly ? 'is-admin' : ''}" data-drawer-group="${g.id}">
      <div class="drawer-group-title"><span>${esc(g.title)}</span>${g.adminOnly ? '<span class="drawer-group-tag">서무 전용</span>' : ''}</div>
      ${g.items.map(it => `<a class="drawer-item ${it.active ? 'active' : ''}" href="${it.href}" data-action="drawer-nav" data-drawer-item="${it.id}" data-testid="drawer-item-${it.id}"${it.active ? ' aria-current="page"' : ''}>
        ${icon(it.icon, 19)}<span class="drawer-item-label">${esc(it.label)}</span>${it.badge ? `<span class="drawer-item-badge" data-testid="drawer-badge-${it.id}">${it.badge}</span>` : ''}
      </a>`).join('')}
    </div>`).join('');
  return `
  <div class="drawer-backdrop ${open ? 'open' : ''}" id="drawer-backdrop" data-action="drawer-close" data-testid="drawer-backdrop" aria-hidden="true"></div>
  <aside class="drawer ${open ? 'open' : ''}" id="app-drawer" data-testid="app-drawer" aria-label="메인 메뉴" aria-hidden="${open ? 'false' : 'true'}"${open ? '' : ' inert'}>
    <div class="drawer-head">
      <div class="drawer-head-top">
        <a class="drawer-brand" href="#/home" data-action="drawer-nav" data-testid="drawer-brand" aria-label="조직 인사데이터 홈">
          <span class="brand-mark drawer-mark">${icon('org', 18)}</span>
          <span class="drawer-brand-text"><b>조직 인사데이터</b><small>Organization HR</small></span>
        </a>
        <button type="button" class="drawer-close" data-action="drawer-close" data-testid="drawer-close" aria-label="메뉴 닫기">${icon('x', 20)}</button>
      </div>
      <div class="drawer-user" data-testid="drawer-user">
        <span class="drawer-avatar" aria-hidden="true">${esc(nameInitial(me.name))}</span>
        <span class="drawer-user-text"><b data-testid="drawer-user-name">${esc(me.name)}</b><small data-testid="drawer-user-role">${esc(me.role)}${esc(staffScopeSuffix(me))}</small></span>
      </div>
    </div>
    <nav class="drawer-nav" aria-label="전체 메뉴">${groupsHtml}</nav>
    <div class="drawer-foot">
      <button type="button" class="mode-badge drawer-mode ${mode}" data-action="open-sheet-modal" title="시트 연동 설정" data-testid="mode-badge">${icon(mode === 'sheet' ? 'link' : 'info', 14)}<span>${mode === 'sheet' ? '구글 시트 연동' : '데모 모드'}</span></button>
      <div class="drawer-foot-actions">
        <button type="button" class="drawer-foot-btn" data-action="lock-gate" data-testid="lock-gate">${icon('lock', 15)} 잠금</button>
        <button type="button" class="drawer-foot-btn" data-action="logout" data-testid="logout">${icon('logout', 15)} 로그아웃</button>
      </div>
    </div>
  </aside>`;
}
function setDrawerOpenDom(open) {
  const d = document.getElementById('app-drawer');
  const bd = document.getElementById('drawer-backdrop');
  if (d) {
    d.classList.toggle('open', open);
    d.setAttribute('aria-hidden', open ? 'false' : 'true');
    try { d.inert = !open; } catch (e) {}
  }
  if (bd) bd.classList.toggle('open', open);
  const hb = document.querySelector('[data-testid="drawer-open"]');
  if (hb) hb.setAttribute('aria-expanded', open ? 'true' : 'false');
  document.body.classList.toggle('drawer-open', !!open);
}
function openDrawer() {
  state.drawerOpen = true;
  setDrawerOpenDom(true);
  const c = document.querySelector('[data-testid="drawer-close"]');
  if (c) { try { c.focus({ preventScroll: true }); } catch (e) {} }
}
function closeDrawer() {
  state.drawerOpen = false;
  setDrawerOpenDom(false);
}

/* ---------- 상단 바: 알림(승인 대기 / 내 이번 주 미진행 일정) · 글로벌 학생 검색 ---------- */
function topbarBellInfo() {
  const me = state.me;
  if (!me) return { count: 0, target: '#/home', kind: 'none', label: '알림' };
  if (canAccessApprovals(me)) {
    const ap = approvalPendingCounts();
    return { count: ap.total, target: '#/approvals', kind: 'approvals', label: ap.total > 0 ? `승인 대기 ${ap.total}건 — 승인 관리로 이동` : '승인 관리' };
  }
  const wk = calWeekRange(todayYmd());
  const n = (state.calendar || []).filter(ev => ev && ev.teacher_id === me.id && ev.status !== CAL_STATUS_DONE && ev.date >= wk.start && ev.date <= wk.end).length;
  return { count: n, target: '#/my', kind: 'my-week', label: n > 0 ? `이번 주 미진행 일정 ${n}건 — 나의 페이지로 이동` : '나의 페이지로 이동' };
}
function renderGlobalSearchBox() {
  return `<div class="global-search" data-testid="global-search">
      ${icon('search', 17, 'global-search-ico')}
      <input id="global-search-input" class="global-search-input" type="search" placeholder="학생 검색" autocomplete="off" autocapitalize="off" spellcheck="false" value="${escAttr(state.globalSearchQ || '')}" data-testid="global-search-input" aria-label="학생 검색" role="combobox" aria-expanded="false" aria-controls="global-search-drop">
      <div class="global-search-drop" id="global-search-drop" data-testid="global-search-drop" role="listbox" aria-label="학생 검색 결과" hidden></div>
    </div>`;
}
/* 글로벌 학생 검색 결과 — 권한 범위(canViewStudent) 안에서만: 교사=담당 부서(+동아리), 주교사=담당 학년, 과장 이상=전 학년 */
function globalSearchResults(q) {
  const t = String(q || '').trim().toLowerCase();
  if (!t) return [];
  const me = state.me;
  const scored = [];
  (state.students || []).forEach(s => {
    if (!s || !canViewStudent(me, s)) return;
    const name = String(s.name || '').toLowerCase();
    const hay = `${s.name || ''} ${s.grade || ''} ${s.department || ''} ${s.club || ''}`.toLowerCase();
    if (!hay.includes(t)) return;
    let score = 3;
    if (name === t) score = 0;
    else if (name.startsWith(t)) score = 1;
    else if (name.includes(t)) score = 2;
    scored.push({ s, score });
  });
  scored.sort((a, b) => a.score - b.score || compareGradeNames(a.s.grade, b.s.grade) || compareDeptNames(a.s.department, b.s.department) || String(a.s.name).localeCompare(String(b.s.name), 'ko'));
  return scored.slice(0, 8).map(x => x.s);
}
function updateGlobalSearchDrop() {
  const input = document.getElementById('global-search-input');
  const drop = document.getElementById('global-search-drop');
  if (!input || !drop) return;
  const q = String(input.value || '');
  state.globalSearchQ = q;
  const t = q.trim();
  if (!t) { drop.hidden = true; drop.innerHTML = ''; input.setAttribute('aria-expanded', 'false'); return; }
  const results = globalSearchResults(t);
  const scopeNote = isManagerUp(state.me) ? '전 학년에서 검색' : '내 조회 범위에서 검색';
  if (!results.length) {
    drop.innerHTML = `<div class="global-search-empty" data-testid="global-search-empty">${icon('search', 16)}<span>'${esc(t)}' 검색 결과가 없습니다. <small>${esc(scopeNote)}</small></span></div>`;
  } else {
    drop.innerHTML = `<div class="global-search-head"><span>학생 <b>${results.length}</b>건</span><small>${esc(scopeNote)}</small></div>` + results.map(s => `<button type="button" class="global-search-item" role="option" data-action="global-search-pick" data-id="${escAttr(s.id)}" data-testid="global-search-item-${escAttr(s.id)}">
        <span class="gs-avatar" aria-hidden="true">${esc(nameInitial(s.name))}</span>
        <span class="gs-text"><b>${esc(s.name)}</b><small>${esc(s.grade)} · ${esc(s.department)}${s.club ? ` · ${esc(s.club)}` : ''}</small></span>
        ${icon('chevron', 15, 'gs-chev')}
      </button>`).join('');
  }
  drop.hidden = false;
  input.setAttribute('aria-expanded', 'true');
}
function hideGlobalSearchDrop() {
  const drop = document.getElementById('global-search-drop');
  const input = document.getElementById('global-search-input');
  if (drop) { drop.hidden = true; drop.innerHTML = ''; }
  if (input) input.setAttribute('aria-expanded', 'false');
}
function globalSearchPick(id) {
  const s = (state.students || []).find(x => x.id === id);
  if (!s || !canViewStudent(state.me, s)) { toast('해당 학생은 조회 범위 밖입니다.', 'error'); return; }
  state.globalSearchQ = '';
  hideGlobalSearchDrop();
  navigate('#/student/' + encodeURIComponent(id));
}

/* 통합 탭 안의 상단 서브탭(조직도↔학생↔성장 · 출결↔회비 · 룸↔문화부↔승인 관리) */
function renderSectionSubtabs(kind) {
  const me = state.me;
  const badge = (n, testid) => n > 0 ? `<span class="nav-badge" data-testid="${testid}">${n}</span>` : '';
  if (kind === 'students' || kind === 'orgstudents') {
    const inOrg = state.view === 'org';
    const inStages = state.view === 'stages';
    const inList = !inOrg && !inStages;
    return `<nav class="subtabs section-subtabs" role="tablist" aria-label="조직·학생 보기 전환" data-testid="students-subtabs">
      <a class="subtab ${inOrg ? 'active' : ''}" href="#/org" role="tab" aria-selected="${inOrg}" data-testid="orgstudents-subtab-org">${icon('org', 15)} 조직도</a>
      <a class="subtab ${inList ? 'active' : ''}" href="#/students" role="tab" aria-selected="${inList}" data-testid="students-subtab-list">${icon('students', 15)} 학생</a>
      <a class="subtab ${inStages ? 'active' : ''}" href="#/stages" role="tab" aria-selected="${inStages}" data-testid="students-subtab-stages">${icon('trendUp', 15)} 성장</a>
    </nav>`;
  }
  if (kind === 'attendance') {
    const inDues = state.view === 'dues';
    return `<nav class="subtabs section-subtabs" role="tablist" aria-label="출결·회비 보기 전환" data-testid="attendance-subtabs">
      <a class="subtab ${!inDues ? 'active' : ''}" href="#/attendance" role="tab" aria-selected="${!inDues}" data-testid="attendance-subtab-att">${icon('checkSquare', 15)} 출결</a>
      <a class="subtab ${inDues ? 'active' : ''}" href="#/dues" role="tab" aria-selected="${inDues}" data-testid="attendance-subtab-dues">${icon('wallet', 15)} 회비</a>
    </nav>`;
  }
  if (kind === 'collab') {
    const canRooms = canViewRoomsMenu(me);
    const canAp = canAccessApprovals(me);
    const ap = approvalPendingCounts();
    return `<nav class="subtabs section-subtabs" role="tablist" aria-label="협조·룸 보기 전환" data-testid="collab-subtabs">
      ${canRooms ? `<a class="subtab ${state.view === 'rooms' ? 'active' : ''}" href="#/rooms" role="tab" aria-selected="${state.view === 'rooms'}" data-testid="collab-subtab-rooms">${icon('door', 15)} 룸 신청</a>` : ''}
      <a class="subtab ${state.view === 'culture' ? 'active' : ''}" href="#/culture" role="tab" aria-selected="${state.view === 'culture'}" data-testid="collab-subtab-culture">${icon('megaphone', 15)} 문화부 협조</a>
      ${canAp ? `<a class="subtab ${state.view === 'approvals' ? 'active' : ''}" href="#/approvals" role="tab" aria-selected="${state.view === 'approvals'}" data-testid="collab-subtab-approvals">${icon('checkSquare', 15)} 승인 관리${badge(ap.total, 'collab-approvals-badge')}</a>` : ''}
    </nav>`;
  }
  return '';
}

function renderShell() {
  const me = state.me;
  const mode = state.mode;
  const viewHtml =
    state.view === 'home' ? renderHomeView() :
    state.view === 'my' ? renderMyPageView() :
    state.view === 'org' ? renderOrgView() :
    state.view === 'list' ? renderListView() :
    state.view === 'profile' ? renderProfileView() :
    state.view === 'attendance' ? renderAttendanceView() :
    state.view === 'dues' ? renderDuesView() :
    state.view === 'calendar' ? renderCalendarView() :
    state.view === 'stages' ? renderStagesView() :
    state.view === 'rooms' ? renderRoomsView() :
    state.view === 'culture' ? renderCultureView() :
    state.view === 'approvals' ? renderApprovalsView() :
    state.view === 'staffProfile' ? renderStaffProfileView() :
    state.view === 'deptProfile' ? renderScopeProfileView('dept', state.currentDept) :
    state.view === 'gradeProfile' ? renderScopeProfileView('grade', state.currentGrade) :
    state.view === 'admin' ? renderAdminView() : '';
  const scopeLabel = staffScopeSuffix(me);
  const bell = topbarBellInfo();
  return `
  ${renderDrawer()}
  <header class="topbar v9-topbar" data-testid="topbar">
    <div class="topbar-inner">
      <button type="button" class="hamburger-btn" data-action="drawer-open" data-testid="drawer-open" aria-label="메뉴 열기" aria-controls="app-drawer" aria-expanded="${state.drawerOpen ? 'true' : 'false'}">${icon('menu', 22)}</button>
      <a class="brand topbar-brand" href="#/home" aria-label="조직 인사데이터 홈" data-testid="topbar-brand">
        <span class="brand-mark">${icon('org', 19)}</span>
        <span class="brand-text"><b>조직 인사데이터</b><small>Organization HR</small></span>
      </a>
      ${renderGlobalSearchBox()}
      <div class="topbar-right">
        <button type="button" class="topbar-icon-btn bell-btn" data-action="topbar-bell" data-testid="topbar-bell" data-count="${bell.count}" data-kind="${escAttr(bell.kind)}" title="${escAttr(bell.label)}" aria-label="${escAttr(bell.label)}">
          ${icon('bell', 20)}
          ${bell.count > 0 ? `<span class="bell-badge" data-testid="topbar-bell-badge">${bell.count > 99 ? '99+' : bell.count}</span>` : ''}
        </button>
        <button type="button" class="avatar-chip" data-action="drawer-open" data-testid="user-chip" title="${escAttr(`${me.name} · ${me.role}`)}" aria-label="메뉴 · 내 정보 (${escAttr(me.name)})">
          <span class="avatar-circle" data-testid="user-avatar" aria-hidden="true">${esc(nameInitial(me.name))}</span>
          <span class="avatar-chip-text" data-testid="user-chip-text"><b>${esc(me.name)}</b><span class="role-badge role-${roleClass(me.role)}">${esc(me.role)}${esc(scopeLabel)}</span></span>
        </button>
      </div>
    </div>
  </header>
  <main class="main" id="main">${viewHtml}</main>`;
}

/* =========================================================
   11-1. 홈 (대/중/소 메뉴 목록) · ★ 나의 페이지
   ========================================================= */
function myScopeStudents() {
  const me = state.me;
  if (!me) return [];
  if (isManagerUp(me)) return (state.students || []).slice();
  return attViewerScopeStudents();
}
function myLatestServiceRate(records, serviceType) {
  let latest = '';
  records.forEach(r => { if (r.service_type === serviceType && r.date > latest) latest = r.date; });
  if (!latest) return null;
  const st = attStats(records.filter(r => r.service_type === serviceType && r.date === latest));
  return { date: latest, rate: st.total ? st.mainRate : null, main: st.counts[ATT_MAIN_STATUS], total: st.total };
}
function mySummaryData() {
  const me = state.me;
  const students = myScopeStudents();
  const ids = new Set(students.map(s => s.id));
  const recs = (state.attendance || []).filter(r => ids.has(r.student_id) && r.archived !== true);
  const sun = myLatestServiceRate(recs, '주일');
  const wed = myLatestServiceRate(recs, '수요');
  const month = duesDefaultMonth();
  const dm = duesSummaryFor(students, state.dues, month);
  const dmTarget = dm.total - dm.exemptCount;
  const duesRate = dmTarget > 0 ? Math.round(dm.paidCount / dmTarget * 100) : 0;
  const curM = todayMonth();
  const prevM = shiftMonth(curM, -1);
  let missed = 0;
  students.forEach(s => { if (stageMeetingCount(s.id, curM) === 0 && stageMeetingCount(s.id, prevM) === 0) missed += 1; });
  const wk = calWeekRange(todayYmd());
  const myWeekPlanned = (state.calendar || []).filter(ev => ev && ev.teacher_id === me.id && ev.status !== CAL_STATUS_DONE && ev.date >= wk.start && ev.date <= wk.end)
    .sort((a, b) => String(a.date + ' ' + (a.start_time || '')).localeCompare(String(b.date + ' ' + (b.start_time || ''))));
  const myWeekDoneCounts = { '말씀데이트': 0, '심방': 0, '상담': 0 };
  (state.calendar || []).forEach(ev => {
    if (!ev || ev.teacher_id !== me.id || ev.status !== CAL_STATUS_DONE) return;
    if (ev.date < wk.start || ev.date > wk.end) return;
    if (myWeekDoneCounts[ev.type] !== undefined) myWeekDoneCounts[ev.type] += 1;
  });
  return { students, count: students.length, sun, wed, dues: dm, duesRate, duesMonth: month, missed, curM, prevM, myWeekPlanned, myWeekDoneCounts, weekRange: wk };
}
function myScopeLinks(me) {
  const links = [];
  const profile = { label: '내 프로필', href: `#/staff/${encodeURIComponent(me.id)}`, icon: 'user', testid: 'my-link-profile' };
  if (isManagerUp(me)) {
    links.push({ label: '전체 조직도', href: '#/org', icon: 'org', testid: 'my-link-org' });
    links.push({ label: '전체 학생', href: '#/students', icon: 'students', testid: 'my-link-students' });
    links.push({ label: '성장 현황', href: '#/stages', icon: 'trendUp', testid: 'my-link-stages' });
    if (me.grade && state.org.grades.includes(me.grade)) links.push({ label: `나의 소속 · ${me.grade}`, href: `#/grade/${encodeURIComponent(me.grade)}`, icon: 'school', testid: 'my-link-own-grade' });
    if (me.department) links.push({ label: `나의 소속 · ${me.department}`, href: `#/dept/${encodeURIComponent(me.department)}`, icon: 'org', testid: 'my-link-own-dept' });
    links.push(profile);
  } else if (isLeadTeacherRole(me.role)) {
    links.push({ label: `${me.grade} 학년 프로필`, href: `#/grade/${encodeURIComponent(me.grade || '')}`, icon: 'school', testid: 'my-link-grade' });
    links.push({ label: '담당 학생 목록', href: '#/students', icon: 'students', testid: 'my-link-students' });
    links.push({ label: '출결 입력', href: '#/attendance', icon: 'checkSquare', testid: 'my-link-attendance' });
    links.push(profile);
  } else if (isTeacherRole(me.role)) {
    if (me.department) links.push({ label: `${me.grade ? me.grade + ' ' : ''}${me.department} 프로필`, href: `#/dept/${encodeURIComponent(me.department)}`, icon: 'org', testid: 'my-link-dept' });
    links.push({ label: me.club ? `${me.club} · 담당 학생` : '담당 학생 목록', href: '#/students', icon: 'students', testid: 'my-link-students' });
    links.push({ label: '출결 입력', href: '#/attendance', icon: 'checkSquare', testid: 'my-link-attendance' });
    links.push(profile);
  } else {
    links.push(profile);
  }
  return links;
}
function renderMyProfileCard() {
  const me = state.me;
  const info = staffScopeInfo(me);
  const cls = roleClass(me.role);
  const subParts = [];
  if (isLeadTeacherRole(me.role) && me.grade) subParts.push(`${me.grade} 담당`);
  if (isTeacherRole(me.role)) {
    if (me.department) subParts.push(`${me.grade ? me.grade + ' ' : ''}${me.department} 담당`);
    if (me.club) subParts.push(`${me.club} 담당`);
  }
  if (isManagerUp(me)) subParts.push(info.scope || '전체 학생 열람·관리');
  return `<section class="my-profile-card" data-testid="my-profile-card">
    <span class="my-avatar" aria-hidden="true">${icon('user', 24)}</span>
    <div class="my-profile-main">
      <div class="my-profile-name">
        <b data-testid="my-profile-name">${esc(me.name)}</b>
        <span class="role-badge role-${cls}" data-testid="my-profile-role">${esc(me.role)}</span>
      </div>
      <p class="my-profile-scope" data-testid="my-profile-scope">${esc(subParts.join(' · ') || '조직 구성원')}</p>
    </div>
    <span class="my-profile-tag">${icon('star', 13)} 나</span>
  </section>`;
}
function renderMySummaryCards(sum) {
  const sunTxt = sum.sun && sum.sun.rate !== null ? fmtRate(sum.sun.rate) : '–';
  const wedTxt = sum.wed && sum.wed.rate !== null ? fmtRate(sum.wed.rate) : '–';
  const card = (testid, label, value, unit, sub, tone) => `<div class="my-stat ${tone || ''}" data-testid="${testid}">
      <small>${esc(label)}</small>
      <b>${esc(value)}${unit ? `<span>${esc(unit)}</span>` : ''}</b>
      <span class="my-stat-sub">${esc(sub)}</span>
    </div>`;
  return `<div class="my-stat-grid" data-testid="my-summary-cards">
    ${card('my-stat-count', '담당 학생', String(sum.count), '명', isManagerUp(state.me) ? '전체 학생' : '내 조회 범위')}
    ${card('my-stat-sun', '최근 주일 출석률', sunTxt, '', sum.sun ? `${sum.sun.date} · 본예배 ${sum.sun.main}/${sum.sun.total}` : '기록 없음', sunTxt !== '–' ? 'sun' : '')}
    ${card('my-stat-wed', '최근 수요 출석률', wedTxt, '', sum.wed ? `${sum.wed.date} · 본예배 ${sum.wed.main}/${sum.wed.total}` : '기록 없음', wedTxt !== '–' ? 'wed' : '')}
    ${card('my-stat-dues', `${Number(sum.duesMonth.slice(5, 7))}월 회비 납부율`, String(sum.duesRate), '%', `완납 ${sum.dues.paidCount} / 면제 제외 ${sum.dues.total - sum.dues.exemptCount}명`, 'dues')}
    ${card('my-stat-missed', '두 달 연속 미만남', String(sum.missed), '명', `${Number(sum.prevM.slice(5, 7))}·${Number(sum.curM.slice(5, 7))}월 말씀데이트·심방 0회`, sum.missed ? 'warn' : '')}
  </div>`;
}
function renderMyWeekSection(sum) {
  const me = state.me;
  const d0 = parseYmd(sum.weekRange.start), d1 = parseYmd(sum.weekRange.end);
  const rangeTxt = `${d0 ? `${d0.getMonth() + 1}/${d0.getDate()}` : sum.weekRange.start} ~ ${d1 ? `${d1.getMonth() + 1}/${d1.getDate()}` : sum.weekRange.end}`;
  const quick = [['말씀데이트', 'worddate'], ['심방', 'visit'], ['상담', 'counsel']].map(([t, cls]) =>
    `<button type="button" class="btn btn-outline btn-sm my-quick-btn q-${cls}" data-action="quick-cal-new" data-type="${escAttr(t)}" data-testid="my-quick-${cls}">${icon('plus', 14)} ${esc(t)} 등록</button>`).join('');
  const rows = sum.myWeekPlanned.map(ev => {
    const d = parseYmd(ev.date);
    const dTxt = d ? `${d.getMonth() + 1}/${d.getDate()}(${CAL_DOW_KO[d.getDay()]})` : ev.date;
    return `<button type="button" class="my-week-row cal-list-${CAL_TYPE_CLASS[ev.type] || 'etc'}" data-action="calendar-open" data-id="${escAttr(ev.id)}" data-testid="my-week-ev-${escAttr(ev.id)}">
      ${calTypeBadge(ev.type)}
      <span class="my-week-title"><b>${esc(ev.title || ev.type)}</b><small>${esc(dTxt)}${calTimeText(ev) ? ` ${esc(calTimeText(ev))}` : ''}</small></span>
      <span class="my-week-status">예정</span>
    </button>`;
  }).join('');
  return `<section class="my-section" data-testid="my-week-section">
    <header class="my-section-head">
      <h2>${icon('clock', 17)} 이번 주 일정 &amp; 할 일</h2>
      <span class="my-week-range">${esc(rangeTxt)} · 이번 주 내 완료 말씀데이트 ${sum.myWeekDoneCounts['말씀데이트']} · 심방 ${sum.myWeekDoneCounts['심방']} · 상담 ${sum.myWeekDoneCounts['상담']}</span>
    </header>
    <div class="my-quick-row" data-testid="my-quick-row">${quick}</div>
    <div class="my-week-list" data-testid="my-week-list">
      ${rows || '<p class="att-empty" data-testid="my-week-empty">이번 주에 미진행(예정) 일정이 없습니다. 위 버튼으로 말씀데이트·심방·상담을 바로 등록할 수 있어요.</p>'}
    </div>
  </section>`;
}
function renderMyReportCard(sum) {
  return `<section class="my-section my-report-card" data-testid="my-report-section">
    <header class="my-section-head"><h2>${icon('listCheck', 17)} 내 보고서</h2></header>
    <div class="my-report-body">
      <div class="my-report-text">
        <b>이번 주 내 활동</b>
        <small>말씀데이트 ${sum.myWeekDoneCounts['말씀데이트']}건 · 심방 ${sum.myWeekDoneCounts['심방']}건 · 상담 ${sum.myWeekDoneCounts['상담']}건 완료</small>
      </div>
      <a class="btn btn-primary" href="#/report" data-action="open-week-report" data-testid="my-report-link">${icon('calendar', 15)} 이번 주 주간보고서 열기</a>
    </div>
  </section>`;
}
function renderMyHomeCard() {
  const me = state.me;
  const sum = mySummaryData();
  const sunTxt = sum.sun && sum.sun.rate !== null ? fmtRate(sum.sun.rate) : '–';
  const wedTxt = sum.wed && sum.wed.rate !== null ? fmtRate(sum.wed.rate) : '–';
  const info = staffScopeInfo(me);
  const cls = roleClass(me.role);
  const scopeTxt = [
    isLeadTeacherRole(me.role) && me.grade ? `${me.grade} 담당` : '',
    isTeacherRole(me.role) ? `${me.grade ? me.grade + ' ' : ''}${me.department || ''}${me.club ? `${me.department ? ' · ' : ''}${me.club}` : ''}`.trim() : '',
    isManagerUp(me) ? (info.scope || '전체 학생 열람·관리') : ''
  ].filter(Boolean).join(' · ') || '조직 구성원';
  return `<section class="my-home-card v9-my-card" data-testid="my-home-section">
    <div class="my-home-top">
      <div class="my-home-title">${icon('star', 14)} 나의 페이지</div>
      <a class="my-home-more" href="#/my" data-testid="my-home-link-page">전체 보기 ${icon('chevron', 13)}</a>
    </div>
    <div class="v9-my-body">
      <a class="v9-my-profile" href="#/my" data-testid="my-home-profile-link" aria-label="나의 페이지로 이동">
        <span class="my-avatar v9-my-avatar" aria-hidden="true">${icon('user', 18)}</span>
        <span class="v9-my-id">
          <span class="v9-my-name"><b>${esc(me.name)}</b><span class="role-badge role-${cls}">${esc(me.role)}</span></span>
          <small>${esc(scopeTxt)}</small>
        </span>
      </a>
      <div class="my-home-stats v9-my-stats" data-testid="my-home-stats">
        <span class="my-home-pill"><small>담당</small><b>${sum.count}명</b></span>
        <span class="my-home-pill sun"><small>주일</small><b>${esc(sunTxt)}</b></span>
        <span class="my-home-pill wed"><small>수요</small><b>${esc(wedTxt)}</b></span>
        <span class="my-home-pill dues"><small>회비</small><b>${sum.duesRate}%</b></span>
        <span class="my-home-pill ${sum.missed ? 'warn' : ''}"><small>두 달 미만남</small><b>${sum.missed}명</b></span>
      </div>
    </div>
  </section>`;
}
function renderMyPageView() {
  const me = state.me;
  const sum = mySummaryData();
  const links = myScopeLinks(me).map(l => `<a class="my-link-chip" href="${l.href}" data-testid="${l.testid}">${icon(l.icon, 15)} ${esc(l.label)}</a>`).join('');
  return `<div class="page my-page" data-testid="my-page-view">
    <div class="page-head">
      <div><h1><span aria-hidden="true">★</span> 나의 페이지</h1><p>${esc(me.name)} 님의 담당 요약과 이번 주 할 일, 바로가기를 한곳에 모았습니다.</p></div>
    </div>
    ${renderMyProfileCard()}
    <section class="my-section" data-testid="my-links-section">
      <header class="my-section-head"><h2>${icon('link', 17)} 내 담당 바로가기</h2></header>
      <div class="my-link-grid" data-testid="my-links">${links}</div>
    </section>
    <section class="my-section" data-testid="my-summary-section">
      <header class="my-section-head"><h2>${icon('students', 17)} 내 학생 요약</h2></header>
      ${renderMySummaryCards(sum)}
    </section>
    ${renderMyWeekSection(sum)}
    ${renderMyReportCard(sum)}
  </div>`;
}
/* =========================================================
   11-1-1. v9 홈 대시보드 (종합 현황) — 스파크라인 KPI 4종 · 출석률 추이 영역 그래프 · 주간 이동
   ========================================================= */
const HOME_ACTIVITY_TYPES = ['말씀데이트', '심방', '상담'];
function homeWeekAnchorYmd() {
  const a = state.homeWeekAnchor;
  if (a && parseYmd(a)) return a;
  /* 기본: 이번 주에 출석 기록이 있으면 오늘, 없으면 가장 최근 기록이 있는 날(최근 기록 주) */
  const today = todayYmd();
  const cur = calWeekRange(today);
  const recs = state.attendance || [];
  let maxDate = '';
  let hasCur = false;
  for (let i = 0; i < recs.length; i++) {
    const d = recs[i] && recs[i].date;
    if (!d) continue;
    if (d > maxDate) maxDate = d;
    if (d >= cur.start && d <= cur.end) hasCur = true;
  }
  if (hasCur) return today;
  return maxDate || today;
}
function homeWeekRangeLabel(start, end) {
  const s = String(start || '').replace(/-/g, '.');
  const sameYear = String(start || '').slice(0, 4) === String(end || '').slice(0, 4);
  const e = sameYear ? String(end || '').slice(5).replace(/-/g, '.') : String(end || '').replace(/-/g, '.');
  return `${s} - ${e}`;
}
function homeScopeStudents() {
  const me = state.me;
  let list = myScopeStudents();
  if (isManagerUp(me)) {
    const grade = state.homeGrade || '';
    const dept = state.homeDept || '';
    if (grade) list = list.filter(s => s.grade === grade);
    else if (dept) list = list.filter(s => s.department === dept);
  }
  return list;
}
/* 홈 그래프에 적용할 출석 목표의 학년 — 과장 이상은 선택한 학년(전체면 기본값), 교사·주교사는 본인 담당 학년 */
function homeAttTargetGrade() {
  const me = state.me;
  if (!me) return '';
  if (isManagerUp(me)) return state.homeGrade || '';
  return me.grade || '';
}
function homeDashboardModel() {
  const me = state.me;
  const anchor = homeWeekAnchorYmd();
  const range = calWeekRange(anchor);
  const prevRange = calWeekRange(addDaysYmd(range.start, -7));
  const students = homeScopeStudents();
  const idSet = new Set(students.map(s => s.id));
  const baseMonth = String(anchor).slice(0, 7);
  /* 최근 8주 (끝 = 선택한 주) */
  const weeks = [];
  const dayWk = {};
  for (let i = 7; i >= 0; i--) {
    const start = addDaysYmd(range.start, -7 * i);
    const end = addDaysYmd(start, 6);
    weeks.push({ start, end, label: `${Number(end.slice(5, 7))}/${end.slice(8, 10)}` });
  }
  weeks.forEach((w, i) => { for (let d = 0; d < 7; d++) dayWk[addDaysYmd(w.start, d)] = i; });
  /* 최근 12개월 (끝 = 기준월) · 회비는 그중 뒤 8개월 */
  const months = [];
  for (let i = 11; i >= 0; i--) months.push(shiftMonth(baseMonth, -i));
  const monthIdx = {}; months.forEach((m, i) => { monthIdx[m] = i; });
  const duesMonths = months.slice(4);
  const duesIdx = {}; duesMonths.forEach((m, i) => { duesIdx[m] = i; });
  const wStats = weeks.map(() => ({ total: 0, main: 0 }));
  const wPresent = weeks.map(() => new Set());
  const mStats = months.map(() => ({ total: 0, main: 0 }));
  const qStats = [0, 1, 2, 3].map(() => ({ total: 0, main: 0 }));
  const qYear = String(anchor).slice(0, 4);
  (state.attendance || []).forEach(r => {
    if (!r || r.archived === true || !idSet.has(r.student_id)) return;
    if (!ATT_STATUSES.includes(r.status)) return;
    const isMain = r.status === ATT_MAIN_STATUS;
    const wi = dayWk[r.date];
    if (wi !== undefined) {
      wStats[wi].total += 1;
      if (isMain) { wStats[wi].main += 1; wPresent[wi].add(r.student_id); }
    }
    const mi = monthIdx[String(r.date || '').slice(0, 7)];
    if (mi !== undefined) {
      mStats[mi].total += 1;
      if (isMain) mStats[mi].main += 1;
    }
    if (String(r.date || '').slice(0, 4) === qYear) {
      const q = Math.floor((Number(String(r.date).slice(5, 7)) - 1) / 3);
      if (qStats[q]) { qStats[q].total += 1; if (isMain) qStats[q].main += 1; }
    }
  });
  /* 회비 — 월별 완료·면제 건수 (면제 제외 대상 = 학생 수 - 면제) */
  const dStats = duesMonths.map(() => ({ paid: 0, exempt: 0, seen: 0 }));
  (state.dues || []).forEach(d => {
    if (!d || !idSet.has(d.student_id)) return;
    const di = duesIdx[d.month];
    if (di === undefined) return;
    dStats[di].seen += 1;
    if (d.status === '완납') dStats[di].paid += 1;
    else if (d.status === '면제') dStats[di].exempt += 1;
  });
  const duesRateOf = (i) => {
    if (!dStats[i] || dStats[i].seen === 0) return null;
    const target = students.length - dStats[i].exempt;
    if (target <= 0) return null;
    return (dStats[i].paid / target) * 100;
  };
  /* 말씀데이트·심방·상담 (진행 완료) — 주별 건수 */
  const evWeeks = weeks.map(() => 0);
  const curByType = { '말씀데이트': 0, '심방': 0, '상담': 0 };
  (state.calendar || []).forEach(ev => {
    if (!ev || ev.status !== CAL_STATUS_DONE) return;
    if (!HOME_ACTIVITY_TYPES.includes(ev.type)) return;
    const ids = Array.isArray(ev.student_ids) ? ev.student_ids : [];
    if (!ids.some(id => idSet.has(id))) return;
    const wi = dayWk[ev.date];
    if (wi === undefined) return;
    evWeeks[wi] += 1;
    if (wi === 7 && curByType[ev.type] !== undefined) curByType[ev.type] += 1;
  });
  const rateOf = st => (st && st.total > 0 ? (st.main / st.total) * 100 : null);
  const wRates = wStats.map(rateOf);
  const mRates = mStats.map(rateOf);
  const qRates = qStats.map(rateOf);
  const wPresentCounts = wPresent.map(set => set.size);
  const duesRates = duesMonths.map((_, i) => duesRateOf(i));
  const curDuesIdx = duesMonths.length - 1;
  const prevDuesIdx = duesMonths.length - 2;
  const curDuesPaid = dStats[curDuesIdx] ? dStats[curDuesIdx].paid : 0;
  const curDuesExempt = dStats[curDuesIdx] ? dStats[curDuesIdx].exempt : 0;
  return {
    me, anchor, range, prevRange, students, scopeCount: students.length,
    baseMonth, weeks, months, duesMonths, qYear,
    wStats, mStats, qStats, wRates, mRates, qRates, wPresentCounts, duesRates, evWeeks,
    curRate: wRates[7], prevRate: wRates[6],
    curPresent: wStats[7].total ? wPresentCounts[7] : null, prevPresent: wStats[6].total ? wPresentCounts[6] : null,
    curEv: evWeeks[7], prevEv: evWeeks[6], curByType,
    curDuesRate: duesRateOf(curDuesIdx), prevDuesRate: duesRateOf(prevDuesIdx),
    curDuesPaid, curDuesExempt, curDuesTarget: students.length - curDuesExempt,
    curRangeLabel: homeWeekRangeLabel(range.start, range.end),
    prevRangeLabel: homeWeekRangeLabel(prevRange.start, prevRange.end)
  };
}
function homeSmoothPath(pts) {
  if (!pts || !pts.length) return '';
  if (pts.length === 1) return `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  let d = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  const tension = 0.85;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1.x + ((p2.x - p0.x) / 6) * tension;
    let c1y = p1.y + ((p2.y - p0.y) / 6) * tension;
    const c2x = p2.x - ((p3.x - p1.x) / 6) * tension;
    let c2y = p2.y - ((p3.y - p1.y) / 6) * tension;
    const loY = Math.min(p1.y, p2.y), hiY = Math.max(p1.y, p2.y);
    c1y = Math.max(loY, Math.min(hiY, c1y));
    c2y = Math.max(loY, Math.min(hiY, c2y));
    d += ` C${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}
function homeSparkSvg(values, color, testid) {
  const vals = (values || []).map(v => (v === null || v === undefined || Number.isNaN(Number(v))) ? null : Number(v));
  const W = 104, H = 38, padX = 4, padY = 6;
  const pts = vals.map((v, i) => ({ v, i })).filter(p => p.v !== null);
  if (!pts.length) return `<svg class="home-spark" viewBox="0 0 ${W} ${H}" data-testid="${escAttr(testid)}" aria-hidden="true"></svg>`;
  let minV = Math.min(...pts.map(p => p.v)), maxV = Math.max(...pts.map(p => p.v));
  if (maxV - minV < 1e-9) { maxV += 1; minV -= 1; }
  const xOf = i => padX + (W - padX * 2) * (vals.length <= 1 ? 0.5 : i / (vals.length - 1));
  const yOf = v => padY + (H - padY * 2) * (1 - (v - minV) / (maxV - minV));
  const xy = pts.map(p => ({ x: xOf(p.i), y: yOf(p.v) }));
  const line = homeSmoothPath(xy);
  const baseY = H - 1;
  const area = xy.length >= 2 ? `${line} L${xy[xy.length - 1].x.toFixed(1)} ${baseY} L${xy[0].x.toFixed(1)} ${baseY} Z` : '';
  const last = xy[xy.length - 1];
  return `<svg class="home-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" data-testid="${escAttr(testid)}" aria-hidden="true">
    ${area ? `<path d="${area}" fill="${color}" fill-opacity="0.13" stroke="none"/>` : ''}
    <path d="${line}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    ${last ? `<circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="2.6" fill="${color}"/>` : ''}
  </svg>`;
}
function buildHomeTrendSvg(opts) {
  const compact = typeof window !== 'undefined' && (window.innerWidth || 1280) <= 640;
  const labels = opts.labels || [];
  const values = (opts.values || []).map(v => (v === null || v === undefined || Number.isNaN(Number(v))) ? null : Number(v));
  const n = Math.max(1, labels.length);
  const vals = values.filter(v => v !== null);
  if (!vals.length) return `<div class="home-trend-empty" data-testid="home-trend-empty">${icon('info', 16)} 이 기간에는 출석 기록이 없습니다.</div>`;
  /* v9s1: 주일·수요 목표선 — opts.targets { show, sunday, wednesday, grade } (show=false면 목표선·라벨 없음) */
  const tRaw = opts.targets && typeof opts.targets === 'object' ? opts.targets : null;
  const tSun = tRaw && tRaw.show !== false ? attTargetNum(tRaw.sunday) : null;
  const tWed = tRaw && tRaw.show !== false ? attTargetNum(tRaw.wednesday) : null;
  const tShow = tSun !== null && tWed !== null;
  const tGrade = tShow ? String(tRaw.grade || '').trim() : '';
  const tMerged = tShow && tSun === tWed;
  const W = compact ? 360 : 640, H = compact ? 200 : 268;
  const padL = compact ? 32 : 44, padR = compact ? 14 : 20, padT = compact ? 24 : 34, padB = compact ? 26 : 34;
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const tVals = tShow ? (tMerged ? [tSun] : [tSun, tWed]) : [];
  const lo = Math.min(...vals, ...tVals), hi = Math.max(...vals, ...tVals);
  let yMin = Math.max(0, Math.floor((lo - 2) / 10) * 10);
  let yMax = Math.min(100, Math.ceil((hi + 2) / 10) * 10);
  if (yMax - yMin < 15) { yMin = Math.max(0, yMin - 5); yMax = Math.min(100, yMax + 5); }
  const span = Math.max(10, yMax - yMin);
  const step = span <= 25 ? 5 : (span <= 50 ? 10 : 20);
  const baseY = padT + innerH;
  const xOf = i => (n === 1 ? padL + innerW / 2 : padL + (innerW * i) / (n - 1));
  const yOf = v => padT + innerH * (1 - (v - yMin) / (yMax - yMin));
  let grid = '';
  for (let val = yMin; val <= yMax + 0.001; val += step) {
    const y = yOf(val).toFixed(1);
    grid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#e2e8f0" stroke-width="1"${val === yMin ? '' : ' stroke-dasharray="3 4"'}/>`;
    grid += `<text x="${padL - 7}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" class="home-trend-tick">${Math.round(val)}%</text>`;
  }
  let target = '';
  if (tShow) {
    const mk = (val, color, testid, cls) => {
      const y = yOf(val).toFixed(1);
      return `<line class="home-trend-target${cls ? ' ' + cls : ''}" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${color}" stroke-width="1.7" stroke-dasharray="6 5" stroke-opacity="0.9" data-testid="${testid}" data-target="${val}"/>`;
    };
    target = tMerged ? mk(tSun, '#3b82f6', 'home-trend-target', 'is-merged')
      : mk(tSun, '#60a5fa', 'home-trend-target', 'is-sun') + mk(tWed, '#2dd4bf', 'home-trend-target-wed', 'is-wed');
  }
  let xlab = '';
  const spacing = n > 1 ? innerW / (n - 1) : innerW;
  const stride = spacing < (compact ? 25 : 27) ? 2 : 1;
  labels.forEach((lb, i) => {
    if ((n - 1 - i) % stride !== 0) return;
    xlab += `<text x="${xOf(i).toFixed(1)}" y="${H - 10}" text-anchor="middle" class="home-trend-xlab">${esc(lb)}</text>`;
  });
  const runs = [];
  let cur = [];
  values.forEach((v, i) => {
    if (v === null) { if (cur.length) { runs.push(cur); cur = []; } }
    else cur.push({ x: xOf(i), y: yOf(v), i, v });
  });
  if (cur.length) runs.push(cur);
  const gid = 'homeTrendFill';
  let area = '', lines = '', dots = '';
  runs.forEach(run => {
    const d = homeSmoothPath(run);
    if (run.length >= 2) {
      area += `<path class="home-trend-area" d="${d} L${run[run.length - 1].x.toFixed(1)} ${baseY.toFixed(1)} L${run[0].x.toFixed(1)} ${baseY.toFixed(1)} Z" fill="url(#${gid})"/>`;
    }
    lines += `<path class="home-trend-line" data-testid="home-trend-line" d="${d}" fill="none" stroke="#2563eb" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;
    run.forEach((p, k) => {
      const isLast = (k === run.length - 1) && (run === runs[runs.length - 1]);
      dots += isLast
        ? `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="10" fill="#2563eb" fill-opacity="0.16"/><circle class="home-trend-point is-last" data-testid="home-trend-point-${p.i}" data-index="${p.i}" data-value="${escAttr(p.v.toFixed(1))}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="5.2" fill="#2563eb" stroke="#fff" stroke-width="2.2"><title>${esc(`${labels[p.i] || ''} · ${p.v.toFixed(1)}%`)}</title></circle>`
        : `<circle class="home-trend-point" data-testid="home-trend-point-${p.i}" data-index="${p.i}" data-value="${escAttr(p.v.toFixed(1))}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.2" fill="#fff" stroke="#2563eb" stroke-width="2.6"><title>${esc(`${labels[p.i] || ''} · ${p.v.toFixed(1)}%`)}</title></circle>`;
    });
  });
  let badge = '', badgeBox = null;
  const lastRun = runs[runs.length - 1];
  if (lastRun && lastRun.length) {
    const lp = lastRun[lastRun.length - 1];
    const txt = `${lp.v.toFixed(1)}%`;
    const bw = Math.max(48, txt.length * 7.4 + 18), bh = compact ? 24 : 26;
    let bx = lp.x - bw / 2;
    bx = Math.max(4, Math.min(W - bw - 4, bx));
    let by = lp.y - bh - 14;
    if (by < 2) by = Math.min(H - bh - 2, lp.y + 14);
    badgeBox = { x: bx, y: by, w: bw, h: bh };
    badge = `<g class="home-trend-badge-g" data-testid="home-trend-badge" data-value="${escAttr(lp.v.toFixed(1))}">
      <rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh}" rx="${(bh / 2).toFixed(1)}" fill="#163063"/>
      <text x="${(bx + bw / 2).toFixed(1)}" y="${(by + bh / 2 + 4.4).toFixed(1)}" text-anchor="middle" class="home-trend-badge-text">${esc(txt)}</text>
    </g>`;
  }
  /* 목표선 라벨 — 마지막 값 말풍선·서로 겹치지 않는 자리(오른쪽 위 → 왼쪽 위 → 아래)를 골라 배치 */
  let targetLabels = '';
  if (tShow) {
    const fs = compact ? 9.4 : 9.8;
    const th = 11;
    const entries = tMerged
      ? [{ key: 'sun', val: tSun, color: '#1d4ed8', testid: 'home-trend-target-label', text: `${tGrade ? tGrade + ' ' : ''}목표 ${fmtGoalPct(tSun)}` }]
      : [
          { key: 'sun', val: tSun, color: '#1d4ed8', testid: 'home-trend-target-label-sun', text: `${tGrade ? tGrade + ' ' : ''}주일 목표 ${fmtGoalPct(tSun)}` },
          { key: 'wed', val: tWed, color: '#0f766e', testid: 'home-trend-target-label-wed', text: `${tGrade ? tGrade + ' ' : ''}수요 목표 ${fmtGoalPct(tWed)}` }
        ];
    const close = !tMerged && Math.abs(tSun - tWed) < 5;
    const placed = [];
    const hit = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
    entries.forEach((e, idx) => {
      const y = yOf(e.val);
      const tw = attEstTextW(e.text, fs);
      const boxAt = (x, yy) => ({ x, y: yy, w: tw, h: th });
      const rightX = W - padR - 2 - tw;
      const leftX = padL + 4;
      const yRows = close && idx === 1 ? [y + 4, y - th - 4] : [y - th - 4, y + 4];
      const cands = [];
      yRows.forEach(yy => {
        cands.push({ x: rightX, y: yy, anchor: 'end', tx: W - padR - 2 });
        cands.push({ x: leftX, y: yy, anchor: 'start', tx: leftX });
      });
      let pick = null;
      for (const c of cands) {
        const b = boxAt(c.x, c.y);
        if (c.y < 2 || c.y + th > H - 2) continue;
        if (badgeBox && hit(b, badgeBox)) continue;
        if (placed.some(p => hit(b, p))) continue;
        pick = c; break;
      }
      if (!pick) {
        const c = cands[0];
        pick = { x: c.x, y: Math.max(2, Math.min(H - th - 2, c.y)), anchor: c.anchor, tx: c.tx };
      }
      placed.push(boxAt(pick.x, pick.y));
      targetLabels += `<text x="${pick.tx.toFixed(1)}" y="${(pick.y + th - 2.2).toFixed(1)}" text-anchor="${pick.anchor}" class="home-trend-target-label" fill="${e.color}" data-testid="${e.testid}" style="paint-order:stroke;stroke:#fff;stroke-width:3px;stroke-linejoin:round">${esc(e.text)}</text>`;
    });
  }
  return `<svg class="home-trend-svg${compact ? ' is-compact' : ''}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escAttr(opts.label || '출석률 추이 그래프')}" data-testid="home-trend-svg" preserveAspectRatio="xMidYMid meet">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#2563eb" stop-opacity="0.30"/><stop offset="100%" stop-color="#2563eb" stop-opacity="0.02"/></linearGradient></defs>
    ${grid}${target}${xlab}${area}${lines}${dots}${badge}${targetLabels}
  </svg>`;
}
function homeKpiCardHtml(o) {
  return `<article class="home-kpi ${o.toneClass || ''}" data-testid="home-kpi-${o.key}" data-value="${escAttr(o.rawValue || '')}">
    <div class="home-kpi-head">
      <span class="home-kpi-ico">${icon(o.icon, 18)}</span>
      <span class="home-kpi-label">${o.labelShort ? `<span class="lbl-full">${esc(o.label)}</span><span class="lbl-short">${esc(o.labelShort)}</span>` : esc(o.label)}</span>
    </div>
    <div class="home-kpi-body">
      <div class="home-kpi-main">
        <div class="home-kpi-value"><b data-testid="home-kpi-${o.key}-value">${esc(o.value)}</b>${o.unit ? `<span>${esc(o.unit)}</span>` : ''}</div>
        <div class="home-kpi-sub" data-testid="home-kpi-${o.key}-sub">${esc(o.sub || '')}</div>
      </div>
      <div class="home-kpi-spark" aria-hidden="true">${o.spark}</div>
    </div>
    <div class="home-kpi-foot"><span class="home-kpi-cmp">${esc(o.compareLabel)}</span><span data-testid="home-kpi-${o.key}-delta">${o.deltaHtml}</span></div>
  </article>`;
}
const HOME_QUICK_TYPES = [
  { type: '말씀데이트', cls: 'worddate', icon: 'book', desc: '말씀 나눔 · 작성 양식 포함' },
  { type: '심방', cls: 'visit', icon: 'home', desc: '가정·학생 방문 기록' },
  { type: '상담', cls: 'counsel', icon: 'message', desc: '학생 상담 내용 기록' }
];
function openHomeQuickAddModal() {
  modalOpen(`
    <div class="modal-head"><h2>${icon('plus', 18)} 기록 추가</h2><button type="button" class="icon-btn" data-action="modal-close" aria-label="닫기" data-testid="home-quick-close">${icon('x', 18)}</button></div>
    <p class="modal-message">어떤 기록을 추가할까요? 유형을 선택하면 일정 등록 창이 열립니다.</p>
    <div class="quick-add-grid" data-testid="home-quick-add-modal">
      ${HOME_QUICK_TYPES.map(t => `<button type="button" class="quick-add-card q-${t.cls}" data-action="home-quick-type" data-type="${escAttr(t.type)}" data-testid="home-quick-type-${escAttr(t.type)}">
        <span class="quick-add-ico">${icon(t.icon, 22)}</span>
        <b>${esc(t.type)}</b>
        <small>${esc(t.desc)}</small>
      </button>`).join('')}
    </div>
    <div class="modal-actions"><button type="button" class="btn btn-ghost" data-action="modal-close" data-testid="home-quick-cancel">닫기</button></div>`);
}

function renderHomeView() {
  const me = state.me;
  const mode = state.mode;
  const canRooms = canViewRoomsMenu(me);
  const canAp = canAccessApprovals(me);
  const ap = approvalPendingCounts();
  const sections = [
    { no: 1, id: 'orgstudents', title: '조직 · 학생', icon: 'org', items: [
      { label: '조직도', desc: '전체 조직도 · 교사 프로필', href: '#/org', icon: 'org', testid: 'home-menu-org' },
      { label: '학생 관리', desc: '학생 목록 · 학생 프로필', href: '#/students', icon: 'students', testid: 'home-menu-students' },
      { label: '성장 현황', desc: '단계 분포 · 두 달 연속 미만남', href: '#/stages', icon: 'trendUp', testid: 'home-menu-stages' }
    ] },
    { no: 2, id: 'attdues', title: '출결 · 회비', icon: 'checkSquare', items: [
      { label: '예배 출결', desc: '주일·수요 출결 입력 · 출석 통계', href: '#/attendance', icon: 'checkSquare', testid: 'home-menu-attendance' },
      { label: '회비', desc: '납부 기록 · 납부 요약', href: '#/dues', icon: 'wallet', testid: 'home-menu-dues' }
    ] },
    { no: 3, id: 'calrep', title: '일정 · 보고', icon: 'calendar', items: [
      { label: '캘린더', desc: '월간/주간 달력 · 일정 등록', href: '#/calendar', icon: 'calendar', testid: 'home-menu-calendar' },
      { label: '보고서', desc: '주간·월간·분기·연간 · 비교·그래프', href: '#/report', icon: 'listCheck', testid: 'home-menu-report' }
    ] }
  ];
  const collabItems = [];
  if (canRooms) collabItems.push({ label: '룸 신청', desc: '룸 대여 신청 · 내 신청 관리', href: '#/rooms', icon: 'door', testid: 'home-menu-rooms' });
  collabItems.push({ label: '문화부 협조', desc: '협조 요청 · 진행 상태 확인', href: '#/culture', icon: 'megaphone', testid: 'home-menu-culture' });
  if (canAp) collabItems.push({ label: '승인 관리', desc: '룸 승인·반려 · 문화부 수정 지시' + (ap.total ? ` · 대기 ${ap.total}건` : ''), href: '#/approvals', icon: 'shield', testid: 'home-menu-approvals', badge: ap.total });
  if (collabItems.length) sections.push({ no: 4, id: 'collab', title: '협조 · 룸', icon: 'megaphone', items: collabItems });
  if (isAdmin(me)) {
    sections.push({ no: 5, id: 'admin', title: '관리', icon: 'admin', adminOnly: true, items: [
      { label: '학년 · 부서 · 동아리 · 직책 설정', desc: '조직 구조 관리', href: '#/admin/org', icon: 'admin', testid: 'home-menu-admin-org' },
      { label: '조직 인원 · 권한 관리', desc: '구성원 · 권한 위임', href: '#/admin/staff', icon: 'org', testid: 'home-menu-admin-staff' },
      { label: '조직 배치', desc: '진급 · 이동 · 예약 배치', href: '#/admin/placement', icon: 'students', testid: 'home-menu-admin-placement' },
      { label: '시스템', desc: '구글 시트 연동 · 보안 설정', href: '#/admin/sheet', icon: 'shield', testid: 'home-menu-admin-system' }
    ] });
  }
  const sectionsHtml = sections.map(sec => `
    <section class="home-section ${sec.adminOnly ? 'is-admin' : ''}" data-testid="home-section-${sec.id}">
      <header class="home-section-head">
        <span class="home-section-no">${sec.no}</span>
        <h2>${esc(sec.title)}</h2>
        ${sec.adminOnly ? `<span class="admin-only-badge">${icon('shield', 12)} 서무 전용</span>` : ''}
      </header>
      <div class="home-menu-grid">
        ${sec.items.map(it => `<a class="home-menu-card" href="${it.href}" data-testid="${it.testid}">
          <span class="home-menu-ico">${icon(it.icon, 19)}</span>
          <span class="home-menu-text"><b>${esc(it.label)}${it.badge ? ` <span class="nav-badge inline">${it.badge}</span>` : ''}</b><small>${esc(it.desc)}</small></span>
          ${icon('chevron', 16, 'home-menu-chev')}
        </a>`).join('')}
      </div>
    </section>`).join('');

  /* ---------- v9 대시보드 데이터 ---------- */
  const m = homeDashboardModel();
  const isMgr = isManagerUp(me);
  const depts = (state.org && state.org.departments) || [];
  const grades = (state.org && state.org.grades) || [];
  const gradeSel = isMgr && state.homeGrade && grades.includes(state.homeGrade) ? state.homeGrade : '';
  const deptSel = isMgr && !gradeSel && state.homeDept && depts.includes(state.homeDept) ? state.homeDept : '';
  const scopeLabel = gradeSel || deptSel;
  const scopeTxt = isMgr
    ? (scopeLabel ? `${scopeLabel} · ${m.scopeCount}명` : `전체 학생 ${m.scopeCount}명`)
    : `${staffScopeInfo(me).scope || me.role} · ${m.scopeCount}명`;
  const selValue = gradeSel ? `grade:${gradeSel}` : deptSel;
  const scopeControl = isMgr
    ? `<label class="home-scope-select-wrap">${icon('org', 15)}<select id="home-dept-filter" class="home-scope-select" data-testid="home-dept-filter" aria-label="학년·부서 필터"><option value="">전체 범위</option>${grades.length ? `<optgroup label="학년">${grades.map(g => `<option value="grade:${escAttr(g)}" ${selValue === 'grade:' + g ? 'selected' : ''}>${esc(g)}</option>`).join('')}</optgroup>` : ''}${depts.length ? `<optgroup label="부서">${depts.map(d => `<option value="${escAttr(d)}" ${deptSel === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}</optgroup>` : ''}</select></label>`
    : `<span class="home-scope-chip" data-testid="home-scope-chip">${icon('lock', 12)} ${esc(staffScopeInfo(me).scope || me.role)}</span>`;
  const kpiStudents = homeKpiCardHtml({
    key: 'students', toneClass: 'tone-blue', icon: 'students',
    label: isMgr ? (scopeLabel ? `${scopeLabel} 학생` : '전체 학생') : '담당 학생',
    value: String(m.scopeCount), unit: '명', rawValue: String(m.scopeCount),
    sub: m.curPresent === null ? '이번 주 출석 기록 없음' : `본예배 출석 ${m.curPresent}명`,
    spark: homeSparkSvg(m.wPresentCounts, '#2563eb', 'home-kpi-spark-students'),
    compareLabel: '지난주 대비',
    deltaHtml: repDeltaHtml(m.curPresent, m.prevPresent, '명')
  });
  const kpiAtt = homeKpiCardHtml({
    key: 'attendance', toneClass: 'tone-sky', icon: 'checkSquare',
    label: '주간 출석률',
    value: m.curRate === null ? '–' : fmtRate(m.curRate), unit: '', rawValue: m.curRate === null ? '' : m.curRate.toFixed(1),
    sub: m.wStats[7].total ? `본예배 ${m.wStats[7].main} / ${m.wStats[7].total}건` : '이번 주 기록 없음',
    spark: homeSparkSvg(m.wRates, '#0284c7', 'home-kpi-spark-attendance'),
    compareLabel: '지난주 대비',
    deltaHtml: repDeltaHtml(m.curRate, m.prevRate, '%p')
  });
  const kpiDues = homeKpiCardHtml({
    key: 'dues', toneClass: 'tone-indigo', icon: 'wallet',
    label: '회비 납부율',
    value: m.curDuesRate === null ? '–' : fmtRate(m.curDuesRate), unit: '', rawValue: m.curDuesRate === null ? '' : m.curDuesRate.toFixed(1),
    sub: `${Number(m.baseMonth.slice(5, 7))}월 · 완납 ${m.curDuesPaid}/${m.curDuesTarget}`,
    spark: homeSparkSvg(m.duesRates, '#4f46e5', 'home-kpi-spark-dues'),
    compareLabel: '지난달 대비',
    deltaHtml: repDeltaHtml(m.curDuesRate, m.prevDuesRate, '%p')
  });
  const kpiAct = homeKpiCardHtml({
    key: 'activity', toneClass: 'tone-amber', icon: 'message',
    label: '말씀데이트·심방·상담', labelShort: '말씀·심방·상담',
    value: String(m.curEv), unit: '건', rawValue: String(m.curEv),
    sub: `말씀 ${m.curByType['말씀데이트']} · 심방 ${m.curByType['심방']} · 상담 ${m.curByType['상담']}`,
    spark: homeSparkSvg(m.evWeeks, '#ea580c', 'home-kpi-spark-activity'),
    compareLabel: '지난주 대비',
    deltaHtml: repDeltaHtml(m.curEv, m.prevEv, '건')
  });
  const period = ['8w', '12m', 'quarter'].includes(state.homeTrendPeriod) ? state.homeTrendPeriod : '8w';
  let tLabels, tVals, tLabel, tLegend;
  if (period === '12m') {
    tLabels = m.months.map(x => `${Number(x.slice(5, 7))}월`); tVals = m.mRates;
    tLabel = '최근 12개월 월간 출석률'; tLegend = '월간 출석률';
  } else if (period === 'quarter') {
    tLabels = ['1Q', '2Q', '3Q', '4Q']; tVals = m.qRates;
    tLabel = `${m.qYear}년 분기별 1Q~4Q`; tLegend = '분기 출석률';
  } else {
    tLabels = m.weeks.map(w => w.label); tVals = m.wRates;
    tLabel = '최근 8주 주간 출석률'; tLegend = '주간 출석률';
  }
  const tgt = getAttTarget(homeAttTargetGrade());
  const goalPrefix = tgt.grade ? `${tgt.grade} ` : '';
  const trendSvg = buildHomeTrendSvg({ labels: tLabels, values: tVals, label: `출석률 추이 — ${tLabel}`, targets: { show: tgt.show, sunday: tgt.sunday, wednesday: tgt.wednesday, grade: tgt.grade } });
  const goalLegend = !tgt.show ? '' : (tgt.sunday === tgt.wednesday
    ? `<span class="home-trend-legend-item is-target" data-testid="home-trend-legend-target"><i class="dash" style="border-top-color:#60a5fa"></i>${esc(`${goalPrefix}목표 ${fmtGoalPct(tgt.sunday)}`)}</span>`
    : `<span class="home-trend-legend-item is-target" data-testid="home-trend-legend-target"><i class="dash" style="border-top-color:#60a5fa"></i>${esc(`${goalPrefix}주일 목표 ${fmtGoalPct(tgt.sunday)}`)}</span><span class="home-trend-legend-item is-target" data-testid="home-trend-legend-target-wed"><i class="dash" style="border-top-color:#2dd4bf"></i>${esc(`${goalPrefix}수요 목표 ${fmtGoalPct(tgt.wednesday)}`)}</span>`);
  return `<div class="page home-page v9-home" data-testid="home-view">
    <div class="home-top" data-testid="home-top">
      <div class="home-top-title">
        <h1 data-testid="home-title">종합 현황</h1>
        <span class="home-mode-pill ${mode}" data-testid="home-mode-pill">${mode === 'sheet' ? '시트 연동' : '데모'}</span>
        <p class="home-greeting" data-testid="home-greeting">${esc(me.name)} 님, 안녕하세요</p>
      </div>
      <button type="button" class="btn btn-primary home-add-btn" data-action="home-quick-add" data-testid="home-quick-add">${icon('plus', 17)} 기록 추가</button>
    </div>
    ${renderMyHomeCard()}
    <div class="home-scope-bar" data-testid="home-scope-bar">
      <div class="home-scope-left">${scopeControl}</div>
      <div class="home-week-nav" data-testid="home-week-nav">
        <button type="button" class="home-week-btn" data-action="home-week-prev" data-testid="home-week-prev" aria-label="이전 주">${icon('back', 17)}</button>
        <button type="button" class="home-week-label" data-action="home-week-now" data-testid="home-week-label" title="최근 기록 주로 이동">${esc(m.curRangeLabel)}</button>
        <button type="button" class="home-week-btn" data-action="home-week-next" data-testid="home-week-next" aria-label="다음 주">${icon('chevron', 17)}</button>
      </div>
    </div>
    <div class="home-kpi-grid" data-testid="home-kpi-grid" data-week="${escAttr(m.range.start)}~${escAttr(m.range.end)}">${kpiStudents}${kpiAtt}${kpiDues}${kpiAct}</div>
    <section class="home-trend-card" data-testid="home-trend-card" data-target-show="${tgt.show ? '1' : '0'}" data-target-grade="${escAttr(tgt.grade)}" data-target-sunday="${escAttr(String(tgt.sunday))}" data-target-wednesday="${escAttr(String(tgt.wednesday))}">
      <header class="home-trend-head">
        <div class="home-trend-title">
          <h2>${icon('trendUp', 17)} 출석률 추이</h2>
          <p data-testid="home-trend-sub">${esc(scopeTxt)} · ${esc(tLabel)}</p>
        </div>
        <div class="home-trend-tools">
          ${canEditAttTarget(me) ? `<button type="button" class="btn btn-outline btn-sm home-target-btn" data-action="att-target-open" data-testid="att-target-open" aria-label="출석 목표 설정">${icon('target', 13)} 목표 설정</button>` : ''}
          <select id="home-trend-select" class="home-trend-select" data-testid="home-trend-select" aria-label="출석률 추이 기간">
            <option value="8w" ${period === '8w' ? 'selected' : ''}>최근 8주</option>
            <option value="12m" ${period === '12m' ? 'selected' : ''}>최근 12개월</option>
            <option value="quarter" ${period === 'quarter' ? 'selected' : ''}>분기별 1Q~4Q</option>
          </select>
        </div>
      </header>
      <div class="home-trend-legend" data-testid="home-trend-legend">
        <span class="home-trend-legend-item"><i class="line" style="background:#2563eb"></i>${esc(tLegend)}</span>
        ${goalLegend}
      </div>
      <div class="home-trend-chart" data-testid="home-trend-chart">${trendSvg}</div>
    </section>
    <div class="home-menu-list" data-testid="home-menu">${sectionsHtml}</div>
  </div>`;
}

/* =========================================================
   12. 조직도
   ========================================================= */
function targetScopeCount(staff) {
  /* state.students는 이미 권한으로 걸러진 목록 → 범위 밖 인원 수가 새어 나가지 않음 */
  if (isManagerRole(staff.role)) return state.students.length;
  /* 주교사(tier 4)는 담당 학년의 모든 부서 학생 — 학년 전체 인원 */
  if (isLeadTeacherRole(staff.role)) return !!staff.grade ? state.students.filter(s => s.grade === staff.grade).length : 0;
  if (isTeacherRole(staff.role)) return state.students.filter(s => (staff.club && s.club === staff.club) || teacherScopeMatches(staff, s.grade, s.department)).length;
  return 0;
}
/* 동아리부로 분류되는 교사 — 동아리 교사 직책이거나, 학년·부서 없이 동아리만 담당하는 교사 */
function isClubOnlyStaff(s) {
  if (!s || !isTeacherRole(s.role)) return false;
  return isClubTeacherRole(s.role) || (!!s.club && !s.department);
}

function renderPersonCard(s, compact) {
  const me = state.me;
  const inScope = isStaffInViewerScope(me, s);
  const count = targetScopeCount(s);
  const isMe = s.id === me.id;
  const isLead = isLeadTeacherRole(s.role);
  const isTeacher = isTeacherRole(s.role);
  const isStudentFacing = isLead || isTeacher;
  const roleLabel = isTeacher
    ? (s.department ? `${s.department} ${s.role}` : s.role)
    : s.role;
  /* 주교사 카드(student-tier 4)는 담당 학년 전체 인원임이 드러나게 '중1 총 2명' / 학년 미지정이면 '총 2명' */
  const countText = isLead
    ? `${s.grade ? `${s.grade} ` : ''}총 ${count}명`
    : `학생 ${count}명`;
  const roleCls = roleClass(s.role);
  const aria = isStudentFacing
    ? `${s.name} ${roleLabel} ${countText} 보기`
    : `${s.name} ${s.role} 프로필 보기`;
  return `
  <button class="person-card org-node org-node-slim ${isStudentFacing ? 'org-node-staff' : 'org-node-manager'} ${compact ? 'org-node-compact' : ''} role-${roleCls} ${inScope ? '' : 'out-of-scope'} ${isMe ? 'is-me' : ''}" data-action="open-staff" data-id="${escAttr(s.id)}" data-testid="person-card-${escAttr(s.name)}" aria-label="${escAttr(aria)}">
    <span class="org-slim-role-row"><span class="role-badge role-${roleCls}">${esc(roleLabel)}</span></span>
    <span class="org-slim-name-row"><b class="org-slim-name">${esc(s.name)}</b>${isMe ? '<span class="me-chip">나</span>' : ''}</span>
    ${isStudentFacing && inScope ? `<span class="org-slim-count-row"><span class="person-count">${esc(countText)}</span></span>` : ''}
    ${!inScope ? `<span class="lock-chip">${icon('lock', 10)} 조회 범위 밖</span>` : ''}
  </button>`;
}

/* 미배정 부서 요약 라벨 — ['3부'..'10부'] → '3~10부' */
function deptRangeLabel(list) {
  if (!list.length) return '';
  const nums = list.map(d => { const m = String(d).match(/^(\d+)부$/); return m ? Number(m[1]) : null; });
  if (list.length > 1 && nums.every(n => n !== null)) {
    const sorted = nums.slice().sort((a, b) => a - b);
    const consecutive = sorted.every((n, i) => i === 0 || n === sorted[i - 1] + 1);
    if (consecutive) return sorted.length === 2 ? `${sorted[0]}·${sorted[1]}부` : `${sorted[0]}~${sorted[sorted.length - 1]}부`;
  }
  return list.join('·');
}

/* 학년(주교사)별 산하 교사 브랜치 데이터
   - 설정된 학년 순서대로 브랜치를 만들고, 주교사·교사가 참조하는 미등록 학년도 빠뜨리지 않는다.
   - 학년이 배정되지 않은 주교사·교사는 "학년 미배정" 브랜치로 모아 예외 없이 보여 준다. */
function orgGradeBranches() {
  const grades = state.org.grades.slice();
  const leads = state.staff.filter(s => isLeadTeacherRole(s.role)).sort(sortStaff);
  /* 동아리 교사(동아리부 브랜치로 표시)는 학년 브랜치에서 제외한다 */
  const teachers = state.staff.filter(s => isTeacherRole(s.role) && !isClubOnlyStaff(s)).sort(sortStaff);
  const ensureGrade = (g) => { if (g && !grades.includes(g)) grades.push(g); };
  leads.forEach(s => ensureGrade(s.grade));
  teachers.forEach(s => ensureGrade(s.grade));
  const branches = grades.map(g => ({
    key: g,
    grade: g,
    leads: leads.filter(s => s.grade === g),
    teachers: teachers.filter(s => s.grade === g)
  }));
  const unassignedLeads = leads.filter(s => !s.grade);
  const unassignedTeachers = teachers.filter(s => !s.grade);
  if (unassignedLeads.length || unassignedTeachers.length) {
    branches.push({ key: '__unassigned__', grade: '', leads: unassignedLeads, teachers: unassignedTeachers });
  }
  return branches;
}

function renderGradeBranch(branch) {
  const key = branch.grade ? escAttr(branch.grade) : 'unassigned';
  const label = branch.grade || '학년 미배정';
  /* 미배정 부서 요약은 그 학년의 grade_departments만 기준 (다른 학년에 붙인 부서는 보이지 않음) */
  const departmentNames = branch.grade ? gradeDepts(branch.grade).slice() : state.org.departments.slice();
  branch.teachers.forEach(t => { if (t.department && !departmentNames.includes(t.department)) departmentNames.push(t.department); });
  const assignedDepts = new Set(branch.teachers.map(t => t.department).filter(Boolean));
  const missingDepts = departmentNames.filter(d => !assignedDepts.has(d));
  const leadsHtml = branch.leads.length
    ? branch.leads.map((lead, i) => `${i ? '<div class="grade-branch-link" aria-hidden="true"></div>' : ''}${renderPersonCard(lead)}`).join('')
    : `<div class="org-placeholder org-placeholder-lead" data-testid="grade-lead-empty-${key}">주교사 미배정</div>`;
  const teachersHtml = branch.teachers.length
    ? branch.teachers.map((t, i) => `${i ? '<div class="grade-branch-link grade-branch-link-sm" aria-hidden="true"></div>' : ''}${renderPersonCard(t, true)}`).join('')
    : '';
  const unassignedChip = missingDepts.length ? `
      <div class="grade-unassigned-chip ${branch.teachers.length ? '' : 'is-empty'}" data-testid="grade-unassigned-${key}" data-count="${missingDepts.length}" title="미배정 부서: ${escAttr(missingDepts.join(', '))}">
        ${icon('info', 11)} 미배정 ${missingDepts.length}개 부서 (${esc(deptRangeLabel(missingDepts))})
      </div>` : `
      <div class="grade-unassigned-chip all-assigned" data-testid="grade-unassigned-${key}" data-count="0">${icon('check', 11)} 모든 부서 배정 완료</div>`;
  return `
    <section class="grade-branch" data-testid="grade-branch-${key}" data-grade="${escAttr(branch.grade)}" aria-label="${escAttr(label)} 브랜치">
      <div class="grade-branch-head">
        <span class="grade-branch-name">${esc(label)}</span>
        <span class="grade-branch-counts">주교사 ${branch.leads.length} · 교사 ${branch.teachers.length}</span>
      </div>
      <div class="grade-branch-link" aria-hidden="true"></div>
      <div class="grade-branch-leads">${leadsHtml}</div>
      <div class="grade-branch-link" aria-hidden="true"></div>
      <div class="grade-branch-teachers">${teachersHtml || '<div class="grade-branch-empty-teachers" data-testid="grade-teachers-empty-' + key + '">배정된 교사 없음</div>'}</div>
      ${unassignedChip}
    </section>`;
}

/* 동아리부 브랜치 데이터 — 문화과장 산하, 동아리 담당 교사(club) 기준 */
function orgClubListWithStaff() {
  const clubs = orgClubs();
  const clubStaff = state.staff.filter(s => isTeacherRole(s.role) && !!s.club).sort(sortStaff);
  clubStaff.forEach(s => { if (!clubs.includes(s.club)) clubs.push(s.club); });
  return clubs.map(c => ({ club: c, teachers: clubStaff.filter(s => s.club === c) }));
}
function renderClubTeacherCard(s) {
  const me = state.me;
  const inScope = isManagerUp(me) || (isTeacherRole(me.role) && !!me.club && me.club === s.club) || (isLeadTeacherRole(me.role) && state.students.some(st => st.club === s.club && st.grade === me.grade));
  const count = state.students.filter(st => st.club === s.club).length;
  const isMe = s.id === me.id;
  const roleLabel = `${s.club} 교사`;
  const countText = `학생 ${count}명`;
  const roleCls = roleClass(s.role);
  return `
  <button class="person-card org-node org-node-slim org-node-staff org-node-compact role-${roleCls} ${inScope ? '' : 'out-of-scope'} ${isMe ? 'is-me' : ''}" data-action="open-club-staff" data-id="${escAttr(s.id)}" data-club="${escAttr(s.club || '')}" data-testid="club-card-${escAttr(s.name)}" aria-label="${escAttr(`${s.name} ${roleLabel} ${countText} 보기`)}">
    <span class="org-slim-role-row"><span class="role-badge role-${roleCls}">${esc(roleLabel)}</span></span>
    <span class="org-slim-name-row"><b class="org-slim-name">${esc(s.name)}</b>${isMe ? '<span class="me-chip">나</span>' : ''}</span>
    ${inScope ? `<span class="org-slim-count-row"><span class="person-count">${esc(countText)}</span></span>` : ''}
    ${!inScope ? `<span class="lock-chip">${icon('lock', 10)} 조회 범위 밖</span>` : ''}
  </button>`;
}
function renderOrgClubBranch() {
  const units = orgClubListWithStaff();
  const withTeacher = units.filter(u => u.teachers.length);
  const unassigned = units.filter(u => !u.teachers.length).map(u => u.club);
  if (!units.length) return '';
  const cultureManager = state.staff.find(s => {
    const d = roleDefOf(s.role);
    return d && (d.id === 'culture' || d.name === '문화과장');
  });
  const cards = withTeacher.map(u => u.teachers.map(t => `${renderClubTeacherCard(t)}`).join('')).join('');
  const unassignedChip = unassigned.length
    ? `<div class="grade-unassigned-chip" data-testid="club-unassigned" data-count="${unassigned.length}" title="담당 교사 미배정 동아리: ${escAttr(unassigned.join(', '))}">${icon('info', 11)} 담당 교사 미배정 동아리 ${unassigned.length}개 (${esc(unassigned.join('·'))})</div>`
    : `<div class="grade-unassigned-chip all-assigned" data-testid="club-unassigned" data-count="0">${icon('check', 11)} 모든 동아리에 담당 교사 배정 완료</div>`;
  return `
  <section class="club-branch" data-testid="club-branch" aria-label="동아리부 브랜치">
    <div class="club-branch-head" data-testid="club-branch-head">
      <span class="club-branch-title">동아리부</span>
      <span class="club-branch-counts">문화과장${cultureManager ? ` ${esc(cultureManager.name)}` : ''} 산하 · 동아리 교사 ${withTeacher.reduce((n, u) => n + u.teachers.length, 0)}명</span>
    </div>
    <div class="club-branch-cards" data-testid="club-branch-cards">${cards || '<div class="tier-empty">배정된 동아리 교사가 없습니다.</div>'}</div>
    ${unassignedChip}
  </section>`;
}

function renderOrgView() {
  const me = state.me;
  const visibleCount = state.students.length;
  const connector = (n) => `<div class="org-connector" data-testid="org-connector-${n}" aria-hidden="true"></div>`;
  /* 학년 빠른 필터: 전체 | 중1~고3 | 동아리 — 고른 학년/동아리만 크게 본다 */
  const allBranches = orgGradeBranches();
  const gradeNames = allBranches.filter(b => b.grade).map(b => b.grade);
  const hasClub = orgClubListWithStaff().length > 0;
  const rawFilter = state.orgGradeFilter || '';
  const activeFilter = (rawFilter === '__club__' && hasClub) || (rawFilter && gradeNames.includes(rawFilter)) ? rawFilter : '';
  const showCore = !activeFilter;
  const tiersHtml = showCore ? roleTiers().map(tier => {
    /* 동적 role_defs 기준으로 해당 tier 직책을 가진 구성원을 모은다 (이름 변경·추가 직책도 자동 표시) */
    const members = state.staff.filter(s => roleTierOf(s.role) === tier.tier).sort(sortStaff);
    return `
    <section class="tier org-tier tone-${tier.step}" data-testid="tier-${tier.step}">
      <div class="tier-cards org-branch ${members.length > 1 ? 'multi' : 'single'}">${members.length ? members.map(renderPersonCard).join('') : '<div class="tier-empty">등록된 구성원이 없습니다.</div>'}</div>
    </section>
    ${connector(tier.step)}`;
  }).join('') : '';

  /* 4·5단계: 과장 아래에서 학년(주교사)별 산하 교사 브랜치로 좌우 분기 */
  const branches = !activeFilter ? allBranches : (activeFilter === '__club__' ? [] : allBranches.filter(b => b.grade === activeFilter));
  const branchesHtml = branches.length
    ? `<div class="grade-branches ${branches.length > 1 ? 'multi' : 'single'}" data-testid="grade-branches">${branches.map(renderGradeBranch).join('')}</div>`
    : (activeFilter === '__club__' ? '' : `<div class="grade-branches-empty" data-testid="grade-branches-empty">등록된 학년 · 주교사 · 교사가 없습니다.</div>`);
  /* 문화과장 산하 동아리부 브랜치 — 학년과 별개로 동아리에 가입한 학생들을 동아리 담당 교사가 관리 */
  const clubBranchHtml = (showCore || activeFilter === '__club__') ? renderOrgClubBranch() : '';

  const studentTier = showCore ? `
  <section class="tier org-tier tier-students tone-6" data-testid="tier-6">
    <div class="tier-cards org-branch single">
      <button class="student-summary-card org-node-empty" data-action="go-students" data-testid="all-students-card">
        <span class="summary-icon">${icon('students', 22)}</span>
        <span class="summary-text"><b>학생 ${visibleCount}명</b><small>${isManagerUp(me) ? '전체 학생 목록 보기' : '내가 볼 수 있는 학생 목록 보기'}</small></span>
        ${icon('chevron', 18)}
      </button>
    </div>
  </section>` : '';

  const filterChipsHtml = `<div class="org-grade-filter" data-testid="org-grade-filter" role="group" aria-label="학년 빠른 필터">
    <button type="button" class="org-filter-chip ${!activeFilter ? 'active' : ''}" data-action="org-grade-filter" data-grade="" aria-pressed="${!activeFilter}" data-testid="org-grade-chip-all">전체</button>
    ${gradeNames.map(g => `<button type="button" class="org-filter-chip ${activeFilter === g ? 'active' : ''}" data-action="org-grade-filter" data-grade="${escAttr(g)}" aria-pressed="${activeFilter === g}" data-testid="org-grade-chip-${escAttr(g)}">${esc(g)}</button>`).join('')}
    ${hasClub ? `<button type="button" class="org-filter-chip ${activeFilter === '__club__' ? 'active' : ''}" data-action="org-grade-filter" data-grade="__club__" aria-pressed="${activeFilter === '__club__'}" data-testid="org-grade-chip-club">동아리</button>` : ''}
  </div>`;

  let scopeCard = '';
  /* 조직도는 도형 트리만 깔끔하게 보여 준다 — 하단의 학년·부서 빠른 탐색/출석 프로필 카드는 제거(필요한 기능은 출결 탭·학생 목록 필터에서 사용) */

  const zoomHint = state.orgZoom === 'zoom' ? '좌우로 스크롤해 확대된 조직도를 볼 수 있어요.' : (activeFilter ? '선택한 학년만 크게 볼 수 있어요. 확대 보기로 더 크게 볼 수 있어요.' : '화면 폭에 맞춘 전체 조직도예요. 확대 보기로 크게 볼 수 있어요.');
  return `
  <div class="page" data-testid="org-view">
    <div class="page-head">
      <div>
        <h1>조직도</h1>
        <p>구성원 카드를 누르면 그 인원이 담당하는 학생 목록으로 바로 이동합니다.</p>
      </div>
      <div class="stat-chips">
        <span class="stat-chip">${icon('org', 15)} 구성원 <b>${state.staff.length}</b>명</span>
        <span class="stat-chip">${icon('students', 15)} 내가 볼 수 있는 학생 <b>${visibleCount}</b>명</span>
      </div>
    </div>
    ${renderSectionSubtabs('orgstudents')}
    <div class="org-chart-toolbar" data-testid="org-chart-toolbar" role="group" aria-label="조직도 보기 방식">
      <div class="org-zoom-toggle">
        <button type="button" class="org-zoom-btn ${(state.orgZoom || 'fit') === 'fit' ? 'active' : ''}" data-action="org-zoom" data-mode="fit" data-testid="org-zoom-fit" aria-pressed="${(state.orgZoom || 'fit') === 'fit'}">${icon('grid', 13)} 한눈에 보기</button>
        <button type="button" class="org-zoom-btn ${state.orgZoom === 'zoom' ? 'active' : ''}" data-action="org-zoom" data-mode="zoom" data-testid="org-zoom-zoom" aria-pressed="${state.orgZoom === 'zoom'}">${icon('search', 13)} 확대 보기</button>
      </div>
      ${filterChipsHtml}
      <span class="org-zoom-hint">${zoomHint}</span>
    </div>
    <div class="org-chart-scroll ${state.orgZoom === 'zoom' ? 'is-zoom' : 'is-fit'}" data-testid="org-chart-scroll" data-zoom="${state.orgZoom === 'zoom' ? 'zoom' : 'fit'}">
      <div class="org-chart ${activeFilter ? 'is-filtered' : ''}" data-testid="org-chart" data-grade-filter="${escAttr(activeFilter)}">${tiersHtml}${branchesHtml}${clubBranchHtml}${showCore ? connector(6) + studentTier : ''}</div>
    </div>
  </div>`;
}

/* 조직도 하단 — 학년·부서 출석 프로필 진입 카드 (권한 범위 안에서만 보임) */
function renderOrgProfileSection() {
  const me = state.me;
  const depts = state.org.departments.filter(d => canViewDeptProfile(me, d));
  const grades = state.org.grades.filter(g => canViewGradeProfile(me, g));
  if (!depts.length && !grades.length) return '';
  const anchor = attAnchorYmd();
  const range = attPeriodRange('month', anchor);
  const card = (type, name) => {
    const students = state.students.filter(s => (type === 'dept' ? s.department : s.grade) === name);
    const scopeRecs = type === 'dept' ? state.attendance.filter(r => attRecordDept(r) === name) : state.attendance.filter(r => attRecordGrade(r) === name);
    const st = attStats(scopeRecs.filter(r => r.date >= range.start && r.date <= range.end));
    return `
    <a class="att-scope-card" href="#/${type}/${encodeURIComponent(name)}" data-testid="${type}-profile-card-${escAttr(name)}">
      <span class="att-scope-card-icon ${type}">${icon(type === 'dept' ? 'org' : 'students', 18)}</span>
      <span class="att-scope-card-body">
        <b>${esc(name)}</b>
        <small>${type === 'dept' ? '부서' : '학년'} · 학생 ${students.length}명</small>
      </span>
      <span class="att-scope-card-rate"><b>${st.total ? fmtRate(st.mainRate) : '–'}</b><small>월간 본예배</small></span>
      ${icon('chevron', 16, 'chev')}
    </a>`;
  };
  return `
  <section class="scope-card att-org-section" data-testid="org-profile-section">
    <h2>${icon('checkSquare', 15)} 학년 · 부서 출석 프로필</h2>
    <p class="att-org-desc">학년·부서를 누르면 주간·월간·분기·연간 출석률과 출결 분포, 사유별 계수를 확인합니다.</p>
    <div class="att-scope-cards">
      ${grades.map(g => card('grade', g)).join('')}
      ${depts.map(d => card('dept', d)).join('')}
    </div>
  </section>`;
}

function handleOpenClubStaff(staffId, club) {
  const target = state.staff.find(s => s.id === staffId);
  const clubName = (target && target.club) || club || '';
  if (!clubName) return;
  const me = state.me;
  const canView = isManagerUp(me) || (isTeacherRole(me.role) && !!me.club && me.club === clubName) || (isLeadTeacherRole(me.role) && state.students.some(st => st.club === clubName && st.grade === me.grade));
  if (!canView) {
    toast(`${clubName} 학생 목록은 조회 범위 밖입니다.`, 'info');
    return;
  }
  state.filters = { q: '', grade: '', dept: '' };
  openListCtx({ type: 'club', value: clubName, title: `${clubName} 학생`, subtitle: target ? `${target.name} 교사 담당` : '동아리 담당 범위', staffId: target ? target.id : undefined });
}

function handleOpenStaff(staffId) {
  const target = state.staff.find(s => s.id === staffId);
  if (!target) return;
  if (isTeacherRole(target.role) && target.club && !target.department) {
    handleOpenClubStaff(staffId, target.club);
    return;
  }
  if (isTeacherRole(target.role) && target.club && isClubTeacherRole(target.role)) {
    handleOpenClubStaff(staffId, target.club);
    return;
  }
  const me = state.me;
  state.filters = { q: '', grade: '', dept: '' };
  /* 부장·총무·서무·과장·주교사 노드는 학생 목록 대신 해당 인원의 인원 프로필로 이동한다.
     학생 목록(담당 학생·출석·사유 계수)은 담당 교사 노드나 전체 학생 카드·학생 탭에서만 연다. */
  if (!isTeacherRole(target.role)) {
    if (!isStaffInViewerScope(me, target)) {
      toast(`${target.name} ${target.role}님의 프로필은 조회 범위 밖입니다.`, 'info');
      return;
    }
    navigate('#/staff/' + encodeURIComponent(target.id));
    return;
  }
  if (isManagerUp(me)) {
    const info = staffScopeInfo(target);
    if (info.type === 'dept' && info.value) {
      state.listCtx = { type: 'dept', value: info.value, grade: info.grade || '', title: info.grade ? `${info.grade} ${info.value} 학생` : `${info.value} 학생`, subtitle: `${target.name} 교사 담당`, staffId: target.id };
    } else {
      state.listCtx = { type: 'all', title: `${target.name} ${target.role}`, subtitle: '전체 학생', staffId: target.id };
    }
    navigate('#/students');
    return;
  }
  const inScope = isStaffInViewerScope(me, target);
  if (!inScope) {
    toast(`${target.name} ${target.role}님의 담당 범위는 내 조회 범위 밖입니다. 내 담당 학생 목록으로 이동합니다.`, 'info');
  }
  state.listCtx = { type: 'mine', staffId: inScope ? target.id : me.id };
  navigate('#/students');
}

function handleGoAllStudents() {
  const me = state.me;
  state.filters = { q: '', grade: '', dept: '' };
  state.listPage = 1;
  if (isManagerUp(me)) state.listCtx = { type: 'all', title: '전체 학생', subtitle: '전체 학년 · 부서' };
  else state.listCtx = { type: 'mine' };
  navigate('#/students');
}

function openListCtx(ctx) {
  state.filters = { q: '', grade: '', dept: '' };
  state.listPage = 1;
  state.listCtx = ctx;
  navigate('#/students');
}

/* =========================================================
   13. 학생 목록
   ========================================================= */
function defaultListCtx() {
  return isManagerUp(state.me) ? { type: 'all', title: '전체 학생', subtitle: '전체 학년 · 부서' } : { type: 'mine' };
}

function resolveListCtx() {
  const me = state.me;
  let ctx = state.listCtx || defaultListCtx();
  if (!isManagerUp(me)) {
    if (isLeadTeacherRole(me.role) && ctx.type === 'grade' && ctx.value === me.grade) { /* 허용 */ }
    else if (isLeadTeacherRole(me.role) && ctx.type === 'club') { /* 허용: 조회 범위(자기 학년) 학생만 표시 */ }
    else if (isTeacherRole(me.role) && ctx.type === 'club' && !!me.club && ctx.value === me.club) { /* 허용 */ }
    else if (isTeacherRole(me.role) && ctx.type === 'dept' && ctx.value === me.department && (!me.grade || !ctx.grade || ctx.grade === me.grade)) { /* 허용 */ }
    else ctx = { type: 'mine', staffId: ctx.staffId || me.id };
  }
  let title = ctx.title || '';
  let subtitle = ctx.subtitle || '';
  let filterFn = () => true;
  if (ctx.type === 'all') {
    title = title || '전체 학생';
    subtitle = subtitle || '전체 학년 · 부서';
  } else if (ctx.type === 'grade') {
    title = title || `${ctx.value} 학생`;
    subtitle = subtitle || '학년 담당 범위';
    filterFn = s => s.grade === ctx.value;
  } else if (ctx.type === 'dept') {
    title = title || (ctx.grade ? `${ctx.grade} ${ctx.value} 학생` : `${ctx.value} 학생`);
    subtitle = subtitle || '부서 담당 범위';
    filterFn = s => s.department === ctx.value && (!ctx.grade || s.grade === ctx.grade);
  } else if (ctx.type === 'club') {
    title = title || `${ctx.value} 학생`;
    subtitle = subtitle || '동아리 담당 범위';
    filterFn = s => s.club === ctx.value;
  } else if (ctx.type === 'mine') {
    if (isLeadTeacherRole(me.role)) { title = `${me.grade} 학생`; subtitle = `${me.name} ${me.role} 담당`; filterFn = s => s.grade === me.grade; }
    else if (isTeacherRole(me.role)) {
      if (me.department) {
        title = me.grade ? `${me.grade} ${me.department} 학생` : `${me.department} 학생`;
        subtitle = me.club ? `${me.name} 교사 담당 (${me.department} · ${me.club})` : `${me.name} 교사 담당`;
        filterFn = s => (s.department === me.department && (!me.grade || s.grade === me.grade)) || (!!me.club && s.club === me.club);
      } else if (me.club) {
        title = `${me.club} 학생`;
        subtitle = `${me.name} 교사 담당`;
        filterFn = s => s.club === me.club;
      } else { title = '전체 학생'; subtitle = '전체 학년 · 부서'; }
    }
    else { title = '전체 학생'; subtitle = '전체 학년 · 부서'; }
  }
  return { ...ctx, title, subtitle, filterFn };
}

function matchesQuery(s, q) {
  const t = String(q || '').trim().toLowerCase();
  if (!t) return true;
  return [s.name, s.club, s.grade, s.department].some(v => String(v || '').toLowerCase().includes(t));
}

function filterStudents() {
  const me = state.me;
  const ctx = resolveListCtx();
  const f = state.filters;
  const month = todayMonth();
  return state.students.filter(s => {
    if (!(canViewStudent(me, s) && ctx.filterFn(s))) return false;
    if (f.grade && s.grade !== f.grade) return false;
    if (f.dept && s.department !== f.dept) return false;
    if (f.ext && externalStageOf(s) !== f.ext) return false;
    if (f.int) {
      const st = stageMonthStatus(s.id, month).stage;
      if (st === null || st === undefined || String(st) !== String(f.int)) return false;
    }
    if (f.duty && !dutiesOf(s).length) return false;
    return matchesQuery(s, f.q);
  });
}
function listFiltersActive(f) { return !!(f && (f.q || f.grade || f.dept || f.ext || f.int || f.duty)); }
function resetListFilters() { state.filters = { q: '', grade: '', dept: '', ext: '', int: '', duty: false }; state.listPage = 1; }

function renderStudentCards(list) {
  if (!list.length) {
    const hasFilter = listFiltersActive(state.filters);
    if (hasFilter) {
      return `<div class="empty-state" data-testid="empty-filtered">
        <span class="empty-icon">${icon('search', 24)}</span>
        <b>조건에 맞는 학생이 없습니다</b>
        <p>검색어나 필터를 바꿔 다시 찾아보세요.</p>
        <button class="btn btn-outline btn-sm" data-action="filter-reset" data-testid="filter-reset">${icon('refresh', 14)} 필터 초기화</button>
      </div>`;
    }
    return `<div class="empty-state" data-testid="empty-list">
      <span class="empty-icon">${icon('students', 24)}</span>
      <b>아직 등록된 학생이 없습니다</b>
      <p>오른쪽 위 <b>학생 추가</b> 버튼으로 첫 학생을 등록해 보세요.</p>
      <button class="btn btn-primary btn-sm" data-action="add-student">${icon('plus', 15)} 학생 추가</button>
    </div>`;
  }
  return list.map(s => {
    const duties = dutiesOf(s);
    const ext = externalStageOf(s);
    const intStage = stageMonthStatus(s.id, todayMonth()).stage;
    const recs = attRecordsByStudent(s.id);
    const sunRate = attServiceRate(recs, '주일');
    const wedRate = attServiceRate(recs, '수요');
    return `
    <button class="student-card" data-action="open-student" data-id="${escAttr(s.id)}" data-testid="student-card-${escAttr(s.id)}" aria-label="${escAttr(s.name)} 프로필 카드 열기">
      <span class="student-card-top">
        <span class="student-card-id">
          <span class="student-name-row">
            <b>${esc(s.name)}</b>
            ${duties.length ? `<span class="duty-badges student-card-duties" data-testid="student-duty-badges-${escAttr(s.id)}">${dutyBadgesHTML(duties, `student-duty-${s.id}`)}</span>` : ''}
          </span>
          <span class="mini-badges"><span class="badge badge-grade">${esc(s.grade)}</span><span class="badge badge-dept">${esc(s.department)}</span></span>
        </span>
        ${icon('chevron', 18, 'chev')}
      </span>
      <span class="student-card-meta">
        <span>${icon('club', 14)} ${esc(s.club || '동아리 없음')}</span>
      </span>
      <span class="student-card-bottom student-card-stages" data-testid="student-card-stages-${escAttr(s.id)}">
        <span class="student-stage-pill ext ${ext ? '' : 'unset'}" data-testid="student-card-ext-${escAttr(s.id)}" data-stage="${escAttr(ext)}" title="${escAttr(ext ? externalStageTitle(ext) : '외적 단계 미설정')}">외적 <b>${esc(ext || '-')}</b></span>
        <span class="student-stage-pill int ${intStage === null ? 'unset' : ''}" data-testid="student-card-int-${escAttr(s.id)}" data-stage="${intStage === null ? '' : escAttr(String(intStage))}" title="${escAttr(intStage === null ? '내적 단계 미측정' : `내적 ${intStage}단계`)}">내적 <b>${intStage === null ? '-' : esc(String(intStage))}</b></span>
      </span>
      <span class="student-card-bottom student-card-att" data-testid="student-card-att-${escAttr(s.id)}">
        ${attServicePillHtml(s.id, 'sun', '주일', sunRate)}
        ${attServicePillHtml(s.id, 'wed', '수요', wedRate)}
      </span>
    </button>`;
  }).join('');
}

function renderListView() {
  const me = state.me;
  const ctx = resolveListCtx();
  const f = state.filters;
  const filtered = filterStudents();
  const pageSize = PAGE_SIZE_LIST;
  state.listPage = clampPage(state.listPage, filtered.length, pageSize);
  const pageList = filtered.slice((state.listPage - 1) * pageSize, state.listPage * pageSize);
  const listPager = pagerHTML({ scope: 'list', total: filtered.length, page: state.listPage, size: pageSize, testid: 'list-pager', label: '학생 목록 페이지' });
  const baseAccessible = state.students.filter(s => canViewStudent(me, s) && ctx.filterFn(s));
  const staffCtx = ctx.staffId ? state.staff.find(s => s.id === ctx.staffId) : null;
  const teacherBanner = staffCtx ? renderTeacherBanner(staffCtx) : '';
  let scopeProfileLink = '';
  if (ctx.type === 'dept' && canViewDeptProfile(me, ctx.value)) scopeProfileLink = `<a class="btn btn-outline btn-sm" href="#/dept/${encodeURIComponent(ctx.value)}" data-testid="list-scope-profile-link">${icon('checkSquare', 14)} ${esc(ctx.value)} 부서 프로필</a>`;
  else if (ctx.type === 'grade' && canViewGradeProfile(me, ctx.value)) scopeProfileLink = `<a class="btn btn-outline btn-sm" href="#/grade/${encodeURIComponent(ctx.value)}" data-testid="list-scope-profile-link">${icon('checkSquare', 14)} ${esc(ctx.value)} 학년 프로필</a>`;

  const showGradeSelect = isManagerUp(me) || isTeacherRole(me.role);
  const showDeptSelect = isManagerUp(me) || isLeadTeacherRole(me.role);
  const gradeSource = isManagerUp(me) ? state.org.grades : Array.from(new Set(baseAccessible.map(s => s.grade)));
  /* 학년 필터를 고르면 부서 필터 옵션이 그 학년 grade_departments로 좁혀진다 (기존 선택·레거시 값은 유지) */
  const deptSource = isManagerUp(me)
    ? (f.grade ? deptOptionsForGrade(f.grade, f.dept) : selectOptions(state.org.departments, f.dept))
    : Array.from(new Set(baseAccessible.map(s => s.department)));

  const gradeSelect = showGradeSelect ? `
    <select class="filter-select" id="filter-grade" aria-label="학년 필터" data-testid="filter-grade">
      <option value="">전체 학년</option>
      ${gradeSource.map(g => `<option value="${escAttr(g)}" ${f.grade === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}
    </select>` : '';
  const deptSelect = showDeptSelect ? `
    <select class="filter-select" id="filter-dept" aria-label="부서 필터" data-testid="filter-dept">
      <option value="">전체 부서</option>
      ${deptSource.map(d => `<option value="${escAttr(d)}" ${f.dept === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}
    </select>` : '';
  const fixedChip = isLeadTeacherRole(me.role) ? `<span class="filter-chip">${icon('lock', 12)} ${esc(me.grade)} 담당</span>`
    : isTeacherRole(me.role) ? (me.department
      ? `<span class="filter-chip">${icon('lock', 12)} ${esc(me.grade ? `${me.grade} ` : '')}${esc(me.department)} 담당${me.club ? ` · ${esc(me.club)}` : ''}</span>`
      : `<span class="filter-chip">${icon('lock', 12)} ${esc(me.club || me.role)} 담당</span>`) : '';
  const extSelect = `
    <select class="filter-select" id="filter-ext" aria-label="외적 단계 필터" data-testid="filter-ext">
      <option value="">외적 단계 전체</option>
      ${EXTERNAL_STAGE_DEFS.map(d => `<option value="${escAttr(d.code)}" ${f.ext === d.code ? 'selected' : ''}>외적 ${esc(d.code)} · ${esc(d.label)}</option>`).join('')}
    </select>`;
  const intSelect = `
    <select class="filter-select" id="filter-int" aria-label="내적 단계 필터" data-testid="filter-int">
      <option value="">내적 단계 전체</option>
      ${Array.from({ length: STAGE_MAX + 1 }, (_, n) => `<option value="${n}" ${String(f.int) === String(n) ? 'selected' : ''}>내적 ${n}단계</option>`).join('')}
    </select>`;
  const dutyCheck = `<label class="filter-check ${f.duty ? 'is-on' : ''}" data-testid="filter-duty-wrap"><input type="checkbox" id="filter-duty" data-testid="filter-duty" ${f.duty ? 'checked' : ''}><span>📜 사명자만</span></label>`;
  const filterResetBtn = `<button type="button" class="btn btn-ghost btn-sm filter-reset-btn" data-action="filter-reset" data-testid="list-filter-reset">${icon('refresh', 13)} 초기화</button>`;

  return `
  <div class="page" data-testid="list-view">
    <div class="list-head">
      <a class="back-link" href="#/org" data-testid="back-to-org">${icon('back', 16)} 조직도</a>
      ${renderSectionSubtabs('orgstudents')}
      <div class="list-head-row">
        <div>
          <h1 data-testid="list-title">${esc(ctx.title)}</h1>
          <p><span data-testid="list-subtitle">${esc(ctx.subtitle)}</span> · <b id="list-count" data-testid="list-count">${filtered.length}</b>명</p>
        </div>
        <div class="list-head-actions">
          ${scopeProfileLink}
          <button class="btn btn-primary" data-action="add-student" data-testid="add-student">${icon('plus', 16)} 학생 추가</button>
        </div>
      </div>
      <div class="filter-bar">
        <label class="search-box">${icon('search', 16)}<input id="search-input" type="search" placeholder="이름 · 동아리 검색" value="${escAttr(f.q)}" data-testid="search-input" autocomplete="off" aria-label="학생 검색"></label>
        ${fixedChip}${gradeSelect}${deptSelect}${extSelect}${intSelect}${dutyCheck}${filterResetBtn}
      </div>
    </div>
    ${teacherBanner}
    <div id="student-grid" class="student-grid" data-testid="student-grid">${renderStudentCards(pageList)}</div>
    <div id="list-pager-host" data-testid="list-pager-host">${listPager}</div>
  </div>`;
}

function updateListGrid(resetPage) {
  if (resetPage !== false) state.listPage = 1;
  const filtered = filterStudents();
  const pageSize = PAGE_SIZE_LIST;
  state.listPage = clampPage(state.listPage, filtered.length, pageSize);
  const pageList = filtered.slice((state.listPage - 1) * pageSize, state.listPage * pageSize);
  const grid = document.getElementById('student-grid');
  if (grid) grid.innerHTML = renderStudentCards(pageList);
  const cnt = document.getElementById('list-count');
  if (cnt) cnt.textContent = filtered.length;
  const host = document.getElementById('list-pager-host');
  if (host) host.innerHTML = pagerHTML({ scope: 'list', total: filtered.length, page: state.listPage, size: pageSize, testid: 'list-pager', label: '학생 목록 페이지' });
}

function openStudent(id) {
  const s = state.students.find(x => x.id === id);
  if (!s) { toast('학생 정보를 찾을 수 없습니다.', 'error'); return; }
  state.pendingPhoto = null;
  navigate('#/student/' + encodeURIComponent(id));
}

/* =========================================================
   14. 프로필 카드 (보기 · 편집 · 사진)
   ========================================================= */
function selectOptions(list, current) {
  const arr = list.slice();
  if (current && !arr.includes(current)) arr.unshift(current);
  return arr;
}

function infoItem(iconName, label, value) {
  return `<div class="info-item"><dt>${icon(iconName, 13)} ${label}</dt><dd class="${value ? '' : 'empty'}">${esc(value || '-')}</dd></div>`;
}

/* ---------- 학생 프로필 아코디언 (내적·외적 그래프 외 섹션 기본 최소화 · 누르면 펼침) ---------- */
function profileAccOpen(studentId, key) {
  const map = state.profileOpen && state.profileOpen[studentId];
  return !!(map && map[key]);
}
function profileAccToggleHtml(studentId, key, opts) {
  const open = profileAccOpen(studentId, key);
  const toggleTestid = opts.toggleTestid || `profile-acc-toggle-${key}`;
  const stateTestid = opts.stateTestid || `profile-acc-state-${key}`;
  const badgeTestid = opts.badgeTestid || `profile-acc-badge-${key}`;
  return `<button type="button" class="profile-acc-toggle" data-action="toggle-profile-section" data-id="${escAttr(studentId)}" data-key="${escAttr(key)}" aria-expanded="${open}" aria-controls="profile-acc-body-${escAttr(key)}" data-testid="${escAttr(toggleTestid)}">
      <span class="profile-acc-title">${opts.titleHtml}${opts.badge != null ? ` <span class="profile-acc-badge count-badge" data-acc-badge="${escAttr(key)}" data-testid="${escAttr(badgeTestid)}">${esc(opts.badge)}</span>` : ''}</span>
      <span class="profile-acc-state" data-testid="${escAttr(stateTestid)}">${open ? '접기' : '펼쳐 보기'} ${icon('chevron', 16, 'chev')}</span>
    </button>`;
}
function profileAccSectionHtml(studentId, key, opts) {
  const open = profileAccOpen(studentId, key);
  return `
  <section class="profile-acc ${opts.sectionClass || ''} ${open ? 'open' : ''}" data-testid="${escAttr(opts.sectionTestid)}" data-acc-key="${escAttr(key)}"${opts.sectionAttrs || ''}>
    ${profileAccToggleHtml(studentId, key, opts)}
    <div class="profile-acc-body" id="profile-acc-body-${escAttr(key)}" data-testid="${escAttr(opts.bodyTestid || ('profile-acc-body-' + key))}" ${open ? '' : 'hidden'}>
      ${opts.bodyHtml}
    </div>
  </section>`;
}
function handleToggleProfileSection(studentId, key) {
  if (!studentId || !key) return;
  state.profileOpen = state.profileOpen || {};
  const map = state.profileOpen[studentId] || (state.profileOpen[studentId] = {});
  const next = !map[key];
  map[key] = next;
  if (key === 'archive') {
    state.archiveOpen = state.archiveOpen || {};
    state.archiveOpen[studentId] = next;
  }
  const sec = document.querySelector(`[data-testid="profile-view"] [data-acc-key="${key}"]`);
  if (!sec) return;
  sec.classList.toggle('open', next);
  const btn = sec.querySelector('.profile-acc-toggle');
  if (btn) btn.setAttribute('aria-expanded', String(next));
  const body = sec.querySelector('.profile-acc-body');
  if (body) body.hidden = !next;
  const st = sec.querySelector('.profile-acc-state');
  if (st) st.innerHTML = `${next ? '접기' : '펼쳐 보기'} ${icon('chevron', 16, 'chev')}`;
}

/* ---------- 학생 프로필 하단: 이전 학년 기록 (기본 접힌 아코디언) ---------- */
function renderArchiveItem(a) {
  const att = a.attendance || {};
  const reasons = att.reasons || {};
  const recent = Array.isArray(att.recent) ? att.recent : [];
  const total = Number(att.total) || 0;
  const isTransfer = a.type === 'transfer';
  const kindLabel = isTransfer ? `학기 중 이동${a.effective_date ? ` · 기준일 ${esc(a.effective_date)}` : ''}` : '진급 아카이브';
  return `<article class="archive-item" data-testid="archive-item-${escAttr(a.id)}" data-archive-type="${escAttr(a.type || 'promotion')}">
    <header class="archive-item-head">
      <div>
        <b class="archive-path"><span class="archive-from">${esc(a.grade)} · ${esc(a.department)}</span> → <span class="archive-to">${esc(a.next_grade || a.grade)} · ${esc(a.next_department || a.department)}</span></b>
        <small><span class="archive-kind ${isTransfer ? 'transfer' : 'promotion'}">${kindLabel}</span> · ${formatDateTime(a.archived_at)} 아카이브${a.archived_by ? ` · ${esc(a.archived_by)}` : ''}${isTransfer ? ' · 기존 기록 유지' : ''}</small>
        ${Array.isArray(a.duties) && a.duties.length ? `<span class="duty-badges archive-duties" data-testid="archive-duties-${escAttr(a.id)}">${a.duties.map(d => `<span class="duty-badge">🏅 ${esc(d)}</span>`).join('')}</span>` : ''}
      </div>
      <span class="archive-rate" data-testid="archive-rate">당시 출석률 <b>${total ? fmtRate(Number(att.rate) || 0) : '–'}</b></span>
    </header>
    <div class="archive-grid archive-grid-single">
      <div class="archive-block">
        <h4>당시 출석 요약 <small>${att.from || att.to ? `${esc(att.from || '')} ~ ${esc(att.to || '')}` : ''}</small></h4>
        <div class="archive-att-counts">
          <span>전체 <b>${total}</b></span><span>본예배 <b>${Number(att.main) || 0}</b></span><span>대체 <b>${Number(att.alt) || 0}</b></span><span>영상 <b>${Number(att.video) || 0}</b></span><span>결석 <b>${Number(att.absent) || 0}</b></span>
        </div>
        <div class="archive-reasons">${ATT_REASONS.map(r => `<span class="archive-reason ${Number(reasons[r]) ? '' : 'zero'}" data-reason="${escAttr(r)}">${esc(r)} <b>${Number(reasons[r]) || 0}</b></span>`).join('')}</div>
        ${recent.length ? `<ul class="archive-recent">${recent.map(r => `<li><span>${esc(r.date)} <small>${esc(r.service_type)}</small></span><span>${esc(r.status)}${r.reason ? ` <small>· ${esc(r.reason)}</small>` : ''}</span></li>`).join('')}</ul>` : `<p class="archive-empty-small">출결 기록 없음</p>`}
      </div>
    </div>
  </article>`;
}

function renderStudentArchiveSection(student) {
  const list = studentArchives(student.id);
  if (!list.length) return '';
  return profileAccSectionHtml(student.id, 'archive', {
    sectionClass: 'archive-section',
    sectionTestid: 'student-archive-section',
    toggleTestid: 'archive-toggle',
    stateTestid: 'archive-toggle-state',
    badgeTestid: 'archive-count',
    bodyTestid: 'archive-body',
    titleHtml: '📁 이전 학년 기록',
    badge: `${list.length}건`,
    bodyHtml: list.map(a => renderArchiveItem(a)).join('')
  });
}

function handleToggleArchive(studentId) {
  handleToggleProfileSection(studentId, 'archive');
}

function renderStudentDutyHistorySection(student) {
  const hist = dutyHistoryOf(student);
  return profileAccSectionHtml(student.id, 'duty', {
    sectionClass: 'duty-history-section',
    sectionTestid: 'student-duty-history-section',
    badgeTestid: 'duty-history-count',
    titleHtml: '📜 사명 이력',
    badge: `${hist.length}건`,
    bodyHtml: `<p class="profile-acc-desc">학년이 지나거나 사명이 바뀔 때마다 그때의 학년·부서와 사명을 자동으로 보관합니다.</p>
      ${hist.length ? `<ul class="duty-history-list">${hist.slice().reverse().map((h, i) => `
      <li class="duty-history-item" data-testid="duty-history-item-${i}">
        <span class="duty-history-meta"><b>${esc(h.year_label || '')}${h.year_label ? '년' : ''}</b> · ${esc(h.grade || '-')}${h.department ? ` · ${esc(h.department)}` : ''}${h.note ? ` · ${esc(h.note)}` : ''}</span>
        <span class="duty-badges">${h.duties.length ? h.duties.map(d => `<span class="duty-badge">🏅 ${esc(d)}</span>`).join('') : '<span class="duty-empty">사명 없음</span>'}</span>
        ${h.updated_at ? `<small class="duty-history-date">${formatDateTime(h.updated_at)}</small>` : ''}
      </li>`).join('')}</ul>` : `<p class="att-empty" data-testid="duty-history-empty">아직 사명 이력이 없습니다.</p>`}`
  });
}

function renderProfileView() {
  const me = state.me;
  const isNew = !state.currentStudentId;
  const student = isNew ? state.draft : state.students.find(s => s.id === state.currentStudentId);
  if (!student) {
    return `<div class="page"><div class="empty-state"><b>학생 정보를 찾을 수 없습니다.</b><a class="btn btn-outline btn-sm" href="#/students">목록으로</a></div></div>`;
  }
  const editing = state.editing;
  const data = editing ? state.draft : student;
  const ctx = resolveListCtx();
  const pendingPhoto = editing ? state.pendingPhoto : null;
  const photoUrl = pendingPhoto || data.photo_url || '';

  if (editing) return renderProfileEdit(data, photoUrl, ctx);

  return `
  <div class="page profile-page" data-testid="profile-view">
    <div class="profile-topbar">
      <a class="back-link" href="#/students" data-testid="back-to-list">${icon('back', 16)} ${esc(ctx.title)} 목록</a>
      <div class="profile-actions">
        ${canDeleteStudents(me) ? `<button class="btn btn-danger-ghost" data-action="ask-delete-student" data-testid="delete-student">${icon('trash', 15)} 삭제</button>` : ''}
        <button class="btn btn-primary" data-action="edit-student" data-testid="edit-student">${icon('edit', 15)} 정보 수정</button>
      </div>
    </div>
    <article class="profile-card" data-testid="profile-card">
      <div class="profile-cover"></div>
      <div class="profile-head">
        <div class="profile-title">
          <div class="profile-name-row">
            <h1 data-testid="profile-name">${esc(student.name)}</h1>
            ${dutiesOf(student).length ? `<span class="profile-duty-row duty-badges" data-testid="profile-duties">${dutyBadgesHTML(dutiesOf(student), `profile-duty-${student.id}`)}</span>` : ''}
          </div>
          <div class="profile-meta-row"><span class="badge badge-grade">${esc(student.grade)}</span><span class="badge badge-dept">${esc(student.department)}</span></div>
          <div class="profile-stage-badge-row" data-testid="profile-stage-badges">${profileStageBadgesHTML(student)}</div>
          <p class="profile-sub">${esc(student.club || '동아리 없음')}</p>
        </div>
      </div>
      <dl class="profile-info-grid">
        ${infoItem('cake', '생년월일', student.birthdate)}
        ${infoItem('club', '동아리', student.club)}
      </dl>
    </article>
    <div class="chart-grid stage-card-grid" data-testid="profile-stage-cards">
      ${renderInternalStageSummaryCard(student)}
      ${renderExternalStageSummaryCard(student)}
    </div>
    <div class="profile-accordion-stack" data-testid="profile-accordion-stack">
      ${renderStudentDutyHistorySection(student)}
      ${renderStudentAttendanceSection(student)}
      ${renderStudentDuesSection(student)}
      ${renderStudentActivitySection(student)}
    </div>
    ${renderStudentArchiveSection(student)}
    <p class="profile-foot">마지막 수정 ${formatDateTime(student.updated_at)}</p>
  </div>`;
}

function renderProfileEdit(draft, photoUrl, ctx) {
  const me = state.me;
  const isNew = !state.currentStudentId;
  const lockedGrade = isLeadTeacherRole(me.role) || (isTeacherRole(me.role) && !!me.grade);
  const lockedDept = isTeacherRole(me.role);
  const grades = selectOptions(state.org.grades, draft.grade);
  /* 학년별 부서: 선택한 학년의 grade_departments만 보여 주되, 기존 레거시 부서 값은 임시 옵션으로 보존 */
  const depts = deptOptionsForGrade(draft.grade, draft.department);
  return `
  <div class="page profile-page" data-testid="profile-edit-view">
    <div class="profile-topbar">
      <a class="back-link" href="#/students" data-action="cancel-edit" data-testid="back-to-list">${icon('back', 16)} ${esc(ctx.title)} 목록</a>
      <div class="profile-actions"><span class="group-badge ${isNew ? 'external' : 'internal'}">${isNew ? '새 학생 등록' : '정보 수정 중'}</span></div>
    </div>
    <form id="student-form" class="edit-form" novalidate data-testid="student-form">
      <div class="profile-card editing">
        <div class="profile-cover"></div>
        <div class="profile-head edit">
          <div class="edit-fields">
            <div class="field">
              <label for="f-name">이름 <span class="req">*</span></label>
              <input id="f-name" name="name" type="text" value="${escAttr(draft.name)}" maxlength="30" placeholder="학생 이름" autocomplete="off" data-testid="edit-name">
            </div>
            <div class="field-row">
              <div class="field">
                <label for="f-grade">학년 <span class="req">*</span>${lockedGrade ? ' <small>(담당 학년 고정)</small>' : ''}</label>
                <select id="f-grade" name="grade" ${lockedGrade ? 'disabled' : ''} data-testid="edit-grade">
                  ${grades.map(g => `<option value="${escAttr(g)}" ${draft.grade === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="f-dept">부서 <span class="req">*</span>${lockedDept ? ' <small>(담당 부서 고정)</small>' : ''}</label>
                <select id="f-dept" name="department" ${lockedDept ? 'disabled' : ''} data-testid="edit-dept">
                  ${depts.map(d => `<option value="${escAttr(d)}" ${draft.department === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}
                </select>
              </div>
            </div>
          </div>
        </div>
        <div class="edit-info-grid">
          <div class="field"><label for="f-birthdate">생년월일</label><input id="f-birthdate" name="birthdate" type="date" value="${escAttr(draft.birthdate)}" data-testid="edit-birthdate"></div>
          <div class="field"><label for="f-club">동아리</label><input id="f-club" name="club" type="text" value="${escAttr(draft.club)}" placeholder="예: 찬양동아리" maxlength="30" autocomplete="off" list="club-datalist" data-testid="edit-club"><datalist id="club-datalist">${orgClubs().map(c => `<option value="${escAttr(c)}"></option>`).join('')}</datalist></div>
        </div>
      </div>
      ${renderDutyEditSection(draft)}
      ${renderExternalStageEditSection(draft)}
      ${renderInternalStageEditSection(draft)}
      <div class="edit-actions">
        <button type="button" class="btn btn-ghost" data-action="cancel-edit" data-testid="cancel-edit">취소</button>
        <button type="submit" class="btn btn-primary btn-lg" data-testid="save-student">${icon('check', 17)} 저장</button>
      </div>
    </form>
  </div>`;
}

function openNewStudent() {
  const me = state.me;
  state.view = 'profile';
  state.currentStudentId = null;
  state.editing = true;
  state.pendingPhoto = null;
  const initGrade = isLeadTeacherRole(me.role) ? me.grade : isTeacherRole(me.role) && me.grade ? me.grade : (state.org.grades[0] || '');
  const draft = {
    id: '', name: '',
    grade: initGrade,
    department: isTeacherRole(me.role) ? me.department : (gradeDepts(initGrade)[0] || state.org.departments[0] || ''),
    birthdate: '',
    club: isTeacherRole(me.role) && !me.department && me.club ? me.club : '',
    external_stage: '',
    duties: [], duty_history: [], photo_url: '', updated_at: ''
  };
  state.draft = draft;
  render();
}

function startNewStudent() {
  if (location.hash === '#/new') openNewStudent();
  else location.hash = '#/new';
}

function startEdit() {
  const s = state.students.find(x => x.id === state.currentStudentId);
  if (!s) return;
  state.draft = { ...s, duties: dutiesOf(s).slice(), duty_history: dutyHistoryOf(s).map(h => ({ ...h, duties: h.duties.slice() })) };
  state.editing = true;
  state.pendingPhoto = null;
  render();
}

/* ---------- 학생 사명 편집 UI (프리셋 칩 + 직접 입력) ---------- */
function renderDutyEditSection(draft) {
  const sel = dutiesOf(draft);
  const customSel = sel.filter(d => !DUTY_PRESETS.includes(d));
  return `
  <section class="duty-edit-section" data-testid="duty-edit-section">
    <header class="duty-edit-head">
      <h2>🏅 사명 (직분 · 역할) <span class="count-badge" data-testid="duty-selected-count">${sel.length}</span></h2>
      <p>학생이 맡은 사명을 클릭해 선택하거나 직접 입력해 추가합니다. 여러 개를 동시에 선택할 수 있습니다.</p>
    </header>
    <div class="duty-preset-list" data-testid="duty-preset-list">
      ${DUTY_PRESETS.map(d => { const on = sel.includes(d); return `<button type="button" class="duty-chip ${on ? 'selected' : ''}" data-action="duty-toggle" data-duty="${escAttr(d)}" data-testid="duty-chip-${escAttr(d)}" aria-pressed="${on}">${on ? '✓ ' : ''}${esc(d)}</button>`; }).join('')}
    </div>
    ${customSel.length ? `<div class="duty-selected-row"><span class="duty-selected-label">직접 입력한 사명</span><span class="duty-badges">${customSel.map(d => `<button type="button" class="duty-badge duty-badge-remove" data-action="duty-toggle" data-duty="${escAttr(d)}" data-testid="duty-selected-${escAttr(d)}" title="제거">🏅 ${esc(d)} ✕</button>`).join('')}</span></div>` : ''}
    <div class="duty-custom-row">
      <input id="f-duty-custom" class="text-input" type="text" maxlength="30" placeholder="직접 입력 (예: 찬양단장, 방송부 팀장)" data-testid="edit-duty-custom" autocomplete="off">
      <button type="button" class="btn btn-outline btn-sm" data-action="duty-custom-add" data-testid="edit-duty-add">${icon('plus', 14)} 사명 추가</button>
    </div>
    <small class="field-hint">저장된 뒤 사명이 바뀌면 이전 사명이 학년·부서·연도와 함께 <b>📜 사명 이력</b>에 자동 보관됩니다.</small>
    <small class="field-hint duty-ext-auto-hint" data-testid="duty-ext-auto-hint">사명을 부여하면 외적 단계는 <b>A(사명자)</b>로 자동 선택됩니다.</small>
  </section>`;
}
/* 사명자는 외적 A 단계 — 사명을 새로 추가하면 외적 단계를 A로 맞춘다 (이후 A~G 버튼으로 언제든 변경 가능) */
function syncExternalStageForDuties(draft) {
  if (!draft) return false;
  if (!dutiesOf(draft).length) return false;
  if (externalStageOf(draft) === 'A') return false;
  draft.external_stage = 'A';
  return true;
}
function handleDutyToggle(duty) {
  if (!state.draft || !duty) return;
  collectDraftFromForm();
  const list = dutiesOf(state.draft).slice();
  const idx = list.indexOf(duty);
  let added = false;
  if (idx >= 0) list.splice(idx, 1); else if (list.length < 20) { list.push(duty); added = true; }
  state.draft.duties = list;
  if (added) syncExternalStageForDuties(state.draft);
  render();
}
function handleDutyCustomAdd() {
  if (!state.draft) return;
  const el = document.getElementById('f-duty-custom');
  const val = (el && el.value ? el.value : '').trim();
  if (!val) { toast('추가할 사명을 입력해 주세요.', 'error'); if (el) el.focus(); return; }
  if (val.length > 30) { toast('사명은 30자 이하로 입력해 주세요.', 'error'); return; }
  collectDraftFromForm();
  const list = dutiesOf(state.draft).slice();
  if (list.includes(val)) { toast('이미 선택된 사명입니다.', 'info'); return; }
  if (list.length >= 20) { toast('사명은 20개까지 입력할 수 있습니다.', 'error'); return; }
  list.push(val);
  state.draft.duties = list;
  syncExternalStageForDuties(state.draft);
  render();
  const next = document.getElementById('f-duty-custom');
  if (next) { try { next.focus(); } catch (e) {} }
}

function cancelEdit() {
  state.pendingPhoto = null;
  state.draft = null;
  state.editing = false;
  if (!state.currentStudentId) {
    navigate('#/students');
  } else {
    render();
  }
}

function collectDraftFromForm() {
  const form = document.getElementById('student-form');
  if (!form || !state.draft) return;
  const v = id => { const el = document.getElementById(id); return el ? el.value : ''; };
  const d = state.draft;
  d.name = v('f-name');
  d.grade = v('f-grade');
  d.department = v('f-dept');
  d.birthdate = v('f-birthdate');
  d.club = v('f-club');
}

function resizeImageFile(file, maxSide = 400, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth, h = img.naturalHeight;
        if (!w || !h) throw new Error('empty image');
        const side = Math.min(w, h);
        const outSize = Math.min(maxSide, side);
        const sx = (w - side) / 2, sy = (h - side) / 2;
        const canvas = document.createElement('canvas');
        canvas.width = outSize; canvas.height = outSize;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, outSize, outSize);
        ctx.drawImage(img, sx, sy, side, side, 0, 0, outSize, outSize);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch (err) {
        reject(err);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image load failed')); };
    img.src = url;
  });
}

async function handlePhotoSelected(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  if (!file.type || !file.type.startsWith('image/')) {
    toast('이미지 파일만 선택할 수 있습니다.', 'error');
    e.target.value = '';
    return;
  }
  try {
    const dataUrl = await resizeImageFile(file, 400, 0.85);
    if (!state.draft) { e.target.value = ''; return; }
    state.pendingPhoto = dataUrl;
    toast('사진이 준비되었습니다. 저장을 누르면 반영됩니다.', 'info');
  } catch (err) {
    toast('사진을 처리하지 못했습니다. 다른 이미지를 선택해 주세요.', 'error');
  }
  e.target.value = '';
}

async function handleSaveStudent(e) {
  if (e) e.preventDefault();
  if (!state.draft) return;
  collectDraftFromForm();
  const d = state.draft;
  if (!d.name.trim()) { toast('이름을 입력해 주세요.', 'error'); focusField('f-name'); return; }
  if (!d.grade) { toast('학년을 선택해 주세요.', 'error'); return; }
  if (!d.department) { toast('부서를 선택해 주세요.', 'error'); return; }
  if (d.birthdate && !parseYmd(d.birthdate)) { toast('생년월일 형식이 올바르지 않습니다.', 'error'); return; }
  const saveBtn = document.querySelector('[data-testid="save-student"]');
  if (saveBtn && saveBtn.disabled) return;
  if (saveBtn) { saveBtn.disabled = true; saveBtn.innerHTML = `${icon('refresh', 17)} 저장 중…`; }
  try {
    const payload = {
      id: d.id || undefined,
      name: d.name.trim(), grade: d.grade, department: d.department,
      birthdate: d.birthdate.trim(), club: d.club.trim(),
      external_stage: normalizeExternalStage(d.external_stage),
      duties: dutiesOf(d)
    };
    /* 레거시 7각형 점수(14개)는 보내지 않는다 — 기존 학생은 서버가 저장된 값을 유지, 신규는 기본값으로 저장 */
    const res = await Api.saveStudent(state.token, payload);
    const saved = { ...res.student };
    let photoError = null;
    if (state.pendingPhoto) {
      try {
        const up = await Api.uploadPhoto(state.token, saved.id, state.pendingPhoto);
        saved.photo_url = up.photo_url;
        state.pendingPhoto = null;
      } catch (err) {
        photoError = (err && err.message) || '사진 업로드 실패';
      }
    }
    const idx = state.students.findIndex(s => s.id === saved.id);
    if (idx >= 0) state.students[idx] = saved; else state.students.push(saved);
    const wasExisting = !!d.id;
    state.editing = false; state.draft = null; state.pendingPhoto = null;
    state.currentStudentId = saved.id;
    if (photoError) toast(`학생 정보는 저장했지만 사진은 반영하지 못했습니다: ${photoError}`, 'error');
    else toast(wasExisting ? '학생 정보를 저장했습니다.' : '새 학생을 추가했습니다.', 'success');
    const targetHash = '#/student/' + encodeURIComponent(saved.id);
    if (location.hash === targetHash) routeFromHash();
    else location.hash = targetHash;
  } catch (err) {
    handleApiError(err, '저장하지 못했습니다.');
    if (saveBtn) { saveBtn.disabled = false; saveBtn.innerHTML = `${icon('check', 17)} 저장`; }
  }
}

function focusField(id) {
  const el = document.getElementById(id);
  if (el) { try { el.focus(); } catch (e) {} }
}

function askDeleteStudent() {
  const s = state.students.find(x => x.id === state.currentStudentId);
  if (!s) return;
  confirmAction('학생 삭제', `'${s.name}' 학생의 프로필과 내적·외적 점수 기록을 삭제할까요? 삭제한 내용은 되돌릴 수 없습니다.`, async () => {
    try {
      await Api.deleteStudent(state.token, s.id);
      state.students = state.students.filter(x => x.id !== s.id);
      toast(`'${s.name}' 학생을 삭제했습니다.`, 'success');
      navigate('#/students');
    } catch (err) {
      handleApiError(err, '삭제하지 못했습니다.');
    }
  }, '삭제');
}

/* =========================================================
   15. 서무 전용 관리
   ========================================================= */
function renderAdminView() {
  const tab = state.adminTab || 'org';
  const tabs = [
    { id: 'org', label: '학년 · 부서 관리', icon: 'admin' },
    { id: 'staff', label: '조직 인원 관리', icon: 'org' },
    { id: 'placement', label: '조직 배치', icon: 'students' },
    { id: 'sheet', label: '시트 연동', icon: 'link' },
    { id: 'security', label: '보안 설정', icon: 'shield' }
  ];
  return `
  <div class="page" data-testid="admin-view">
    <div class="page-head">
      <div>
        <h1>조직 관리 <span class="admin-only-badge">${icon('shield', 13)} 서무 전용</span></h1>
        <p>학년·부서와 조직 인원, 학생 일괄 진급·조직 배치, 구글 시트 연동, 웹 입장 비밀번호를 관리합니다.</p>
      </div>
    </div>
    <div class="subtabs" role="tablist" aria-label="관리 메뉴">
      ${tabs.map(t => `<button class="subtab ${tab === t.id ? 'active' : ''}" data-action="admin-tab" data-tab="${t.id}" data-testid="admin-tab-${t.id}" role="tab" aria-selected="${tab === t.id}">${icon(t.icon, 15)} ${t.label}</button>`).join('')}
    </div>
    <div class="admin-body">
      ${tab === 'org' ? renderAdminOrg() : tab === 'staff' ? renderAdminStaff() : tab === 'placement' ? renderAdminPlacement() : tab === 'sheet' ? renderAdminSheet() : renderAdminSecurity()}
    </div>
  </div>`;
}

function configUsage(type, name, grade) {
  if (type === 'club') {
    const students = state.students.filter(s => s.club === name).length;
    const staff = state.staff.filter(m => m.club === name).length;
    return { students, staff, inUse: students + staff > 0 };
  }
  const match = obj => type === 'grade' ? obj.grade === name : (grade ? (!obj.grade || obj.grade === grade) && obj.department === name : obj.department === name);
  const students = state.students.filter(match).length;
  const staff = state.staff.filter(match).length;
  return { students, staff, inUse: students + staff > 0 };
}

function renderConfigPanel(type, label, list, opts) {
  const o = opts || {};
  const grade = o.grade || '';
  const gradeAttr = grade ? ` data-grade="${escAttr(grade)}"` : '';
  const editing = state.orgEditing && state.orgEditing.type === type && (state.orgEditing.grade || '') === grade ? state.orgEditing : null;
  const rows = list.map(name => {
    const use = configUsage(type, name, type === 'department' ? grade : '');
    if (editing && editing.name === name) {
      return `
      <li class="config-row editing" data-testid="config-row-${type}-${escAttr(name)}">
        <input class="text-input" id="org-rename-input" value="${escAttr(name)}" maxlength="30" aria-label="${escAttr(label)} 새 이름" data-testid="org-rename-input">
        <div class="config-row-actions">
          <button class="btn btn-sm btn-primary" data-action="org-rename-save" data-type="${type}" data-old="${escAttr(name)}"${gradeAttr} data-testid="org-rename-save">저장</button>
          <button class="btn btn-sm btn-ghost" data-action="org-rename-cancel" data-testid="org-rename-cancel">취소</button>
        </div>
      </li>`;
    }
    return `
    <li class="config-row" data-testid="config-row-${type}-${escAttr(name)}">
      <div class="config-row-main">
        <b>${esc(name)}</b>
        <span class="config-usage">학생 ${use.students}명 · 담당 ${use.staff}명${grade ? ` · ${esc(grade)}` : ''}</span>
      </div>
      <div class="config-row-actions">
        <button class="icon-btn sm" data-action="org-rename-start" data-type="${type}" data-name="${escAttr(name)}"${gradeAttr} title="이름 변경" aria-label="${escAttr(name)} 이름 변경" data-testid="org-rename-${type}-${escAttr(name)}">${icon('edit', 15)}</button>
        <button class="icon-btn sm danger" data-action="org-delete" data-type="${type}" data-name="${escAttr(name)}"${gradeAttr} title="${use.inUse ? '사용 중이라 삭제 불가' : '삭제'}" aria-label="${escAttr(name)} 삭제" data-testid="org-delete-${type}-${escAttr(name)}">${icon('trash', 15)}</button>
      </div>
    </li>`;
  }).join('');
  return `
  <section class="config-panel" data-testid="config-panel-${type}">
    <header class="config-head">
      <h2>${esc(label)} <span class="count-badge">${list.length}</span></h2>
      <button type="button" class="btn btn-outline btn-sm config-sort-btn" data-action="org-sort" data-type="${type}"${gradeAttr} data-testid="org-sort-${type}" aria-label="${esc(label)} 이름순 정렬" title="${esc(label)}을(를) 이름순으로 정렬합니다">${icon('sort', 14)} 이름순 정렬</button>
    </header>
    <ul class="config-list">${rows || `<li class="config-empty">등록된 ${esc(label)}가 없습니다.</li>`}</ul>
    <form class="config-add" data-form="org-add" data-type="${type}"${grade ? ` data-grade="${escAttr(grade)}"` : ''} novalidate>
      <input class="text-input" name="name" placeholder="새 ${esc(label)} 이름" maxlength="30" aria-label="새 ${esc(label)} 이름" data-testid="org-add-input-${type}" autocomplete="off">
      <button type="submit" class="btn btn-primary btn-sm" data-testid="org-add-btn-${type}">${icon('plus', 15)} 추가</button>
    </form>
  </section>`;
}

function currentOrgDeptGrade() {
  const gs = state.org.grades || [];
  return gs.includes(state.orgDeptGrade) ? state.orgDeptGrade : (gs[0] || '');
}

function roleUsageCount(name) { return (state.staff || []).filter(s => s.role === name).length; }
function renderRoleAdmin() {
  const defs = roleDefsSorted();
  const editing = state.orgEditing && state.orgEditing.type === 'role' ? state.orgEditing : null;
  const rows = defs.map(d => {
    const use = roleUsageCount(d.name);
    if (editing && editing.name === d.name) {
      return `
      <li class="config-row editing role-row" data-testid="role-row-${escAttr(d.name)}">
        <input class="text-input" id="org-rename-input" value="${escAttr(d.name)}" maxlength="30" aria-label="직책 새 이름" data-testid="role-rename-input">
        <div class="config-row-actions">
          <button class="btn btn-sm btn-primary" data-action="role-rename-save" data-old="${escAttr(d.name)}" data-testid="role-rename-save">저장</button>
          <button class="btn btn-sm btn-ghost" data-action="org-rename-cancel" data-testid="role-rename-cancel">취소</button>
        </div>
      </li>`;
    }
    return `
    <li class="config-row role-row" data-testid="role-row-${escAttr(d.name)}">
      <div class="config-row-main">
        <div class="role-row-title">
          <span class="role-badge role-${escAttr(d.style || roleStyleForTier(d.tier))}">${esc(d.name)}</span>
          <span class="role-tier-chip tier-${escAttr(String(d.tier))}">${esc(roleTierLabel(d.tier, d))}</span>
          ${d.is_admin ? '<span class="role-admin-chip">관리자</span>' : ''}
        </div>
        <span class="config-usage">구성원 ${use}명${d.is_admin ? ' · 서무 관리자 권한' : ''}</span>
      </div>
      <div class="config-row-actions">
        <button class="icon-btn sm" data-action="role-rename-start" data-name="${escAttr(d.name)}" title="이름 변경" aria-label="${escAttr(d.name)} 이름 변경" data-testid="role-rename-${escAttr(d.name)}">${icon('edit', 15)}</button>
        <button class="icon-btn sm danger" data-action="role-delete" data-name="${escAttr(d.name)}" title="${use > 0 ? '구성원이 있어 삭제 불가' : '삭제'}" aria-label="${escAttr(d.name)} 삭제" data-testid="role-delete-${escAttr(d.name)}">${icon('trash', 15)}</button>
      </div>
    </li>`;
  }).join('');
  return `
  <section class="role-admin-panel" data-testid="role-admin">
    <header class="grade-dept-head">
      <div>
        <h2>${icon('shield', 16)} 직책 관리 <span class="count-badge" data-testid="role-count">${defs.length}</span></h2>
        <p>직책 이름을 바꾸면 구성원·조직도·직책 선택 목록·권한·승인 라벨에 자동 반영됩니다. 역할 구분(부장 · 총무·서무 · 과장 · 주교사 · 교사)을 골라 새 직책도 추가할 수 있고, 구성원이 있는 직책은 삭제할 수 없습니다.</p>
      </div>
    </header>
    <ul class="config-list role-list">${rows || '<li class="config-empty">등록된 직책이 없습니다.</li>'}</ul>
    <form class="config-add role-add" data-form="role-add" novalidate>
      <input class="text-input" name="name" placeholder="새 직책 이름 (예: 새가족과장)" maxlength="30" aria-label="새 직책 이름" data-testid="role-add-input" autocomplete="off">
      <select class="text-input select role-tier-select" name="tier" data-testid="role-add-tier" aria-label="역할 구분">
        ${[1, 2, 3, 4, 5].map(t => `<option value="${t}" ${t === 3 ? 'selected' : ''}>${esc(roleTierLabel(t))}</option>`).join('')}
      </select>
      <button type="submit" class="btn btn-primary btn-sm" data-testid="role-add-btn">${icon('plus', 15)} 추가</button>
    </form>
  </section>`;
}

function renderAdminOrg() {
  const grade = currentOrgDeptGrade();
  const list = gradeDepts(grade);
  const tabs = state.org.grades.map(g => `<button type="button" class="grade-dept-tab ${g === grade ? 'active' : ''}" data-action="org-dept-grade" data-grade="${escAttr(g)}" data-testid="grade-dept-tab-${escAttr(g)}" role="tab" aria-selected="${g === grade}">${esc(g)} <span class="tab-count">${gradeDepts(g).length}</span></button>`).join('');
  const nextName = nextDeptName(list);
  return `
  <div class="org-config-stack">
    <section class="grade-admin-section" data-testid="grade-admin-section">
      ${renderConfigPanel('grade', '학년', state.org.grades)}
    </section>
    <section class="grade-dept-admin" data-testid="grade-dept-admin">
      <header class="grade-dept-head">
        <div>
          <h2>${icon('org', 16)} 학년별 부서 관리 <span class="count-badge" data-testid="grade-dept-count">${list.length}</span></h2>
          <p>학년을 고르면 그 학년에 붙어 있는 부서만 보여 줍니다. 여기서 추가·이름변경·삭제한 부서는 <b>선택한 학년(<span data-testid="org-dept-grade-name">${esc(grade)}</span>)에만</b> 적용되고 다른 학년과 섞이지 않습니다.</p>
        </div>
      </header>
      <div class="grade-dept-tabs" role="tablist" aria-label="학년별 부서 관리 학년 선택" data-testid="grade-dept-tabs">
        ${tabs}
      </div>
      <div class="grade-dept-panel">
        ${renderConfigPanel('department', `${grade} 부서`, list, { grade })}
        <div class="grade-dept-extra">
          <button type="button" class="btn btn-outline btn-sm" data-action="org-add-next-dept" data-grade="${escAttr(grade)}" data-testid="org-add-next-dept" title="${escAttr(grade)}에 다음 번호 부서(${esc(nextName)})를 바로 추가">${icon('plus', 15)} 다음 부서 추가 (${esc(nextName)})</button>
          <small class="grade-dept-hint">${icon('info', 13)} ${esc(grade)}에만 ${esc(nextName)}을(를) 붙입니다.</small>
        </div>
      </div>
    </section>
    <section class="club-admin" data-testid="club-admin">
      <header class="grade-dept-head">
        <div>
          <h2>${icon('club', 16)} 동아리 관리 <span class="count-badge" data-testid="club-count">${orgClubs().length}</span></h2>
          <p>학년·부서와 별개로 학생들이 가입해 활동하는 <b>동아리부(문화과장 산하)</b> 목록입니다. 동아리 이름을 바꾸면 학생·담당 교사의 동아리도 함께 바뀌고, 학생이나 담당 교사가 소속된 동아리는 삭제할 수 없습니다.</p>
        </div>
      </header>
      ${renderConfigPanel('club', '동아리', orgClubs())}
    </section>
    ${renderRoleAdmin()}
  </div>
  <p class="admin-note">${icon('info', 14)} 학년·부서 이름을 바꾸면 소속 학생과 담당 구성원에 자동으로 반영됩니다. 직책 이름을 바꾸면 구성원·조직도·드롭다운·권한·승인 라벨이 함께 바뀝니다. 학생이나 담당자가 소속된 항목은 삭제할 수 없으니 먼저 소속을 옮겨 주세요.</p>`;
}

function renderAdminStaff() {
  const sorted = [...state.staff].sort(sortStaff);
  return `
  <section class="staff-admin" data-testid="staff-admin">
    <div class="staff-admin-head">
      <div>
        <h2>인원 · 권한 관리 <span class="count-badge">${sorted.length}</span></h2>
        <p>${esc(roleNames().join(' · '))} 구성원의 직책과 담당 범위, PIN을 관리하고 메뉴별 관리 권한(룸 관리 · 문화부 협조 관리)을 위임합니다. 관리자 직책은 두 권한을 기본으로 가집니다.</p>
      </div>
      <button class="btn btn-primary btn-sm" data-action="staff-new" data-testid="staff-new">${icon('plus', 15)} 구성원 추가</button>
    </div>
    <ul class="staff-admin-list">
      ${sorted.map(s => {
        const info = staffScopeInfo(s);
        const isAdminRow = isAdmin(s);
        const permRooms = isAdminRow || s.can_manage_rooms === true;
        const permCulture = isAdminRow || s.can_manage_culture === true;
        return `
        <li class="staff-admin-row" data-testid="staff-row-${escAttr(s.name)}">
          <div class="staff-admin-main">
            <div class="staff-admin-name">
              <b>${esc(s.name)}</b>
              <span class="role-badge role-${roleClass(s.role)}">${esc(s.role)}</span>
              ${s.id === state.me.id ? '<span class="me-chip">나</span>' : ''}
            </div>
            <small data-testid="staff-scope-${escAttr(s.name)}">${esc(info.scope)} · PIN ${'•'.repeat(4)}</small>
          </div>
          <div class="staff-admin-actions">
            <button class="icon-btn sm" data-action="staff-edit" data-id="${escAttr(s.id)}" title="수정" aria-label="${escAttr(s.name)} 수정" data-testid="staff-edit-${escAttr(s.name)}">${icon('edit', 15)}</button>
            ${s.id === state.me.id ? '' : `<button class="icon-btn sm danger" data-action="staff-delete" data-id="${escAttr(s.id)}" title="삭제" aria-label="${escAttr(s.name)} 삭제" data-testid="staff-delete-${escAttr(s.name)}">${icon('trash', 15)}</button>`}
          </div>
          <div class="staff-perms" data-testid="staff-perms-${escAttr(s.name)}">
            <span class="staff-perms-label">${icon('shield', 12)} 권한 위임</span>
            <label class="perm-check ${isAdminRow ? 'locked' : ''}" title="${isAdminRow ? '서무는 기본 보유' : '룸 추가·수정·삭제와 대여 신청 승인·반려 권한'}">
              <input type="checkbox" data-perm-staff="${escAttr(s.id)}" data-perm="can_manage_rooms" data-testid="perm-rooms-${escAttr(s.name)}" ${permRooms ? 'checked' : ''} ${isAdminRow ? 'disabled' : ''}>
              <span>룸 관리</span>
            </label>
            <label class="perm-check ${isAdminRow ? 'locked' : ''}" title="${isAdminRow ? '서무는 기본 보유' : '문화부 협조 요청 상태 변경·수정 지시·요청 수정·삭제 권한'}">
              <input type="checkbox" data-perm-staff="${escAttr(s.id)}" data-perm="can_manage_culture" data-testid="perm-culture-${escAttr(s.name)}" ${permCulture ? 'checked' : ''} ${isAdminRow ? 'disabled' : ''}>
              <span>문화부 협조 관리</span>
            </label>
          </div>
        </li>`;
      }).join('')}
    </ul>
    <p class="admin-note">${icon('info', 14)} PIN은 저장 후 다시 표시되지 않습니다. PIN을 잊었다면 '수정'에서 새 PIN으로 변경하세요. 서무는 최소 1명이 유지되어야 합니다. 권한 체크박스는 즉시 저장되며, 부여받은 사람은 매니저 권한 없이도 해당 메뉴의 관리 기능을 사용할 수 있습니다.</p>
  </section>`;
}

/* ---------- 서무 전용: 학생 일괄 진급 · 조직 배치 · 학기 중 이동 (#/admin/placement) ---------- */
function placementSelectedSet() {
  const valid = new Set(state.students.map(s => s.id));
  return new Set((state.placement.selected || []).filter(id => valid.has(id)));
}

function placementFilteredStudents() {
  const p = state.placement;
  const q = String(p.q || '').trim().toLowerCase();
  return state.students.filter(s =>
    (!p.grade || s.grade === p.grade) &&
    (!p.dept || s.department === p.dept) &&
    (!q || String(s.name || '').toLowerCase().includes(q))
  );
}

/* 이전 학년 아카이브 옵션 자동 기본값: 학년이 바뀌는 진급이면 기본 ON, 같은 학년 내 이동이면 OFF */
function placementArchiveDefault() {
  const p = state.placement;
  if (!p.targetGrade) return false;
  const sel = placementSelectedSet();
  if (!sel.size) return true;
  const chosen = state.students.filter(s => sel.has(s.id));
  return chosen.some(s => s.grade !== p.targetGrade);
}
function placementArchiveEffective() {
  const p = state.placement;
  return p.archiveMode === null || p.archiveMode === undefined ? placementArchiveDefault() : p.archiveMode === true;
}

function placementRowsHTML() {
  const selected = placementSelectedSet();
  const visible = placementFilteredStudents();
  if (!visible.length) {
    return `<p class="placement-empty" data-testid="placement-empty">${icon('search', 16)} 조건에 맞는 학생이 없습니다.</p>`;
  }
  state.placementPage = clampPage(state.placementPage, visible.length, PAGE_SIZE_PLACEMENT);
  const pageRows = visible.slice((state.placementPage - 1) * PAGE_SIZE_PLACEMENT, state.placementPage * PAGE_SIZE_PLACEMENT);
  return pageRows.map(s => {
    const on = selected.has(s.id);
    return `<label class="placement-row ${on ? 'selected' : ''}" data-testid="placement-row-${escAttr(s.id)}">
      <input type="checkbox" data-placement-check="${escAttr(s.id)}" data-testid="placement-check-${escAttr(s.id)}" ${on ? 'checked' : ''} aria-label="${escAttr(s.name)} 선택">
      <span class="placement-row-name"><b>${esc(s.name)}</b><span class="placement-tag grade">${esc(s.grade)}</span><span class="placement-tag dept">${esc(s.department)}</span></span>
    </label>`;
  }).join('') + pagerHTML({ scope: 'placement', total: visible.length, page: state.placementPage, size: PAGE_SIZE_PLACEMENT, testid: 'placement-pager', label: '조직 배치 명단 페이지' });
}

/* ---------- 배치 예약 도우미 ---------- */
function placementDateDue() {
  const d = String(state.placement.effectiveDate || '').trim();
  if (!d) return true;
  return d <= todayYmd();
}
function placementApplyLabel(n) {
  if (n <= 0) return '선택한 0명 지금 바로 적용';
  return placementDateDue() ? `선택한 ${n}명 지금 바로 적용` : `📅 선택한 ${n}명 예약 등록`;
}
function placementDateHintText() {
  const p = state.placement;
  const d = String(p.effectiveDate || '').trim();
  if (!d) return '적용 예정일을 선택하면 그 날짜에 맞춰 적용합니다.';
  if (placementDateDue()) return `${d} — 오늘 또는 과거 날짜라서 지금 바로 적용됩니다. (예약 등록 버튼으로 대기 예약도 가능)`;
  return `${d} — 미래 날짜라서 예약 등록됩니다. 예정일이 되면 접속 시 자동 실행됩니다.`;
}
function renderScheduleCard(x, isPending) {
  const modeLabel = x.mode === 'transfer' ? '학기 중 이동' : '새 학년 진급';
  const targetTxt = [x.target_grade ? `학년 ${x.target_grade}` : '', x.target_department ? `부서 ${x.target_department}` : ''].filter(Boolean).join(' · ');
  const names = (x.student_names || []).join(', ');
  const extra = [
    x.mode === 'promote' && x.archive_records ? '이전 학년 아카이브' : '',
    x.mode === 'promote' && x.archive_records && x.reset_scores === false ? '점수 유지' : '',
    x.mode === 'transfer' ? `기준일 ${x.effective_date}` : ''
  ].filter(Boolean).join(' · ');
  return `<article class="placement-schedule-card ${isPending ? 'pending' : 'completed'}" data-testid="schedule-card-${escAttr(x.id)}" data-status="${escAttr(x.status)}">
    <div class="placement-schedule-main">
      <b><span class="sched-date">${esc(x.effective_date)}</span> · ${esc(modeLabel)} <span class="sched-badge ${isPending ? 'pending' : 'completed'}">${isPending ? '대기 중' : '완료'}</span></b>
      <small>대상 ${(x.student_ids || []).length}명${names ? ` (${esc(names)})` : ''} → ${esc(targetTxt)}${extra ? ` · ${esc(extra)}` : ''}</small>
      <small class="sched-meta">등록 ${formatDateTime(x.created_at)}${x.created_by ? ` · ${esc(x.created_by)}` : ''}${!isPending && x.executed_at ? ` · 실행 ${formatDateTime(x.executed_at)}${x.executed_by ? ` (${esc(x.executed_by)})` : ''}` : ''}${!isPending && x.result_summary ? ` · ${esc(x.result_summary)}` : ''}</small>
    </div>
    ${isPending ? `<div class="placement-schedule-actions">
      <button type="button" class="btn btn-sm btn-outline" data-action="placement-run-schedule" data-id="${escAttr(x.id)}" data-testid="schedule-run-${escAttr(x.id)}">지금 바로 실행</button>
      <button type="button" class="btn btn-sm btn-ghost danger-text" data-action="placement-cancel-schedule" data-id="${escAttr(x.id)}" data-testid="schedule-cancel-${escAttr(x.id)}">취소</button>
    </div>` : ''}
  </article>`;
}
function renderPlacementScheduleSection() {
  const list = state.scheduledPlacements || [];
  const pendingList = list.filter(x => x.status === 'pending').sort((a, b) => String(a.effective_date || '').localeCompare(String(b.effective_date || '')) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const doneList = list.filter(x => x.status === 'completed').sort((a, b) => String(b.executed_at || '').localeCompare(String(a.executed_at || '')));
  return `
  <section class="placement-schedule" data-testid="placement-schedule-section">
    <div class="placement-schedule-head">
      <h2>📅 배치 예약 목록 <span class="count-badge" data-testid="placement-schedule-count">${pendingList.length}</span></h2>
      <p>대기 중 예약은 예정일이 되면 <b>접속할 때 자동 실행</b>되고, 매일 새벽 00:05 자동 트리거(<code>runScheduledPlacements</code>)가 2중 안전장치로 실행합니다. 예정일이 지난 대기 예약은 다음 데이터 로딩 시 즉시 반영됩니다.</p>
    </div>
    <div class="placement-schedule-group" data-testid="placement-schedule-pending">
      <h3>대기 중 <span class="count-badge">${pendingList.length}</span></h3>
      ${pendingList.length ? pendingList.map(x => renderScheduleCard(x, true)).join('') : `<p class="placement-empty" data-testid="placement-schedule-empty">대기 중인 예약이 없습니다.</p>`}
    </div>
    <div class="placement-schedule-group" data-testid="placement-schedule-completed">
      <h3>완료 이력 <span class="count-badge">${doneList.length}</span></h3>
      ${doneList.length ? doneList.map(x => renderScheduleCard(x, false)).join('') : `<p class="placement-empty" data-testid="placement-schedule-completed-empty">완료된 예약이 아직 없습니다.</p>`}
    </div>
  </section>`;
}

function renderAdminPlacement() {
  const p = state.placement;
  const grades = state.org.grades;
  /* 학년 필터·목표 학년을 고르면 부서 목록이 그 학년의 grade_departments로 좁혀진다 */
  const deptFilterSource = deptOptionsForGrade(p.grade || '', p.dept);
  const targetDeptSource = deptOptionsForGrade(p.targetGrade || '', p.targetDepartment);
  const selected = placementSelectedSet();
  const visible = placementFilteredStudents();
  const allSel = visible.length > 0 && visible.every(s => selected.has(s.id));
  const isTransfer = p.mode === 'transfer';
  const archiveOn = placementArchiveEffective();
  return `
  <section class="placement-panel" data-testid="placement-panel">
    <div class="placement-guide" data-testid="placement-guide">
      <h3>${icon('students', 16)} 빠른 진급·이동 도우미</h3>
      <ol class="placement-steps">
        <li><b>배치 모드</b>를 고릅니다. — <b>새 학년 진급</b>: 이전 학년 기록을 아카이브하고 새 학년을 깨끗하게 시작 / <b>학기 중 이동</b>: 적용 기준일 기준으로 과거 데이터를 보존하며 이동</li>
        <li><b>현재 학년·부서 필터</b>와 <b>이름 검색</b>으로 대상을 추리고 <b>전체 선택 / 해제</b>(또는 학생별 체크)로 학생을 고릅니다. 부서를 통째로 옮기지 않고 <b>학생마다 자유롭게 목표 학년·부서</b>를 지정합니다.</li>
        <li><b>변경할 학년</b>·<b>변경할 부서</b>를 정하고(바꿀 항목만 지정) <b>선택한 N명 일괄 배치 적용</b>을 누르면 끝!</li>
      </ol>
    </div>

    <div class="placement-modes" role="radiogroup" aria-label="배치 모드" data-testid="placement-modes">
      <label class="placement-mode-card ${!isTransfer ? 'active' : ''}" for="placement-mode-promote">
        <input type="radio" id="placement-mode-promote" name="placement-mode" value="promote" data-testid="placement-mode-promote" ${!isTransfer ? 'checked' : ''}>
        <span>
          <b>새 학년 진급 <small>이전 학년 아카이브 후 새 학년 시작</small></b>
          <small>직전 학년·부서, 출결 요약을 <code>archives</code>에 보관하고 기존 출결은 이전 학년 기록으로 분리(archived)해 새 학년 출석률·사유 계수를 0부터 새로 시작합니다.</small>
        </span>
      </label>
      <label class="placement-mode-card ${isTransfer ? 'active' : ''}" for="placement-mode-transfer">
        <input type="radio" id="placement-mode-transfer" name="placement-mode" value="transfer" data-testid="placement-mode-transfer" ${isTransfer ? 'checked' : ''}>
        <span>
          <b>학기 중 이동 <small>지정 날짜 기준 데이터 보존</small></b>
          <small>적용 기준일 <b>이전</b> 출결은 원래 학년·부서 그대로 보존하고, 기준일 <b>이후</b> 출결과 앞으로의 기록만 새 학년·부서로 반영합니다. 기존 기록은 유지되고 이동 이력 1건이 기록됩니다.</small>
        </span>
      </label>
    </div>

    <div class="placement-filters" data-testid="placement-filters">
      <div class="placement-field">
        <label for="placement-filter-grade">현재 학년 필터</label>
        <select id="placement-filter-grade" class="text-input select" data-testid="placement-filter-grade">
          <option value="">전체 학년</option>
          ${grades.map(g => `<option value="${escAttr(g)}" ${p.grade === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}
        </select>
      </div>
      <div class="placement-field">
        <label for="placement-filter-dept">현재 부서 필터</label>
        <select id="placement-filter-dept" class="text-input select" data-testid="placement-filter-dept">
          <option value="">전체 부서</option>
          ${deptFilterSource.map(d => `<option value="${escAttr(d)}" ${p.dept === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}
        </select>
      </div>
      <div class="placement-field">
        <label for="placement-search">이름 검색</label>
        <input id="placement-search" class="text-input" type="search" value="${escAttr(p.q)}" placeholder="학생 이름 검색" autocomplete="off" data-testid="placement-search">
      </div>
    </div>

    <div class="placement-bulk" data-testid="placement-bulk">
      <div class="placement-bulk-head">
        <h2>일괄 변경</h2>
        <span class="placement-selected-chip">선택 <b data-testid="placement-selected-count">${selected.size}</b>명</span>
      </div>
      <div class="placement-bulk-row">
        <div class="placement-field">
          <label for="placement-target-grade">변경할 학년</label>
          <select id="placement-target-grade" class="text-input select" data-testid="placement-target-grade">
            <option value="">변경 안 함</option>
            ${grades.map(g => `<option value="${escAttr(g)}" ${p.targetGrade === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}
          </select>
        </div>
        <div class="placement-field">
          <label for="placement-target-dept">변경할 부서</label>
          <select id="placement-target-dept" class="text-input select" data-testid="placement-target-dept">
            <option value="">변경 안 함</option>
            ${targetDeptSource.map(d => `<option value="${escAttr(d)}" ${p.targetDepartment === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="placement-date-row">
        <div class="placement-field placement-date-field">
          <label for="placement-effective-date" data-testid="placement-effective-label">${isTransfer ? '적용 기준일 (이 날짜부터 새 학년·부서로 반영)' : '적용 예정일 (오늘·과거면 지금 바로 적용, 미래 날짜면 예약 등록)'}</label>
          <input type="date" id="placement-effective-date" class="text-input" value="${escAttr(p.effectiveDate || todayYmd())}" data-testid="placement-effective-date">
          <small class="placement-date-hint" id="placement-effective-hint" data-testid="placement-effective-hint">${placementDateHintText()}</small>
        </div>
      </div>

      <div class="placement-mode-options" data-testid="placement-promote-options" ${isTransfer ? 'hidden' : ''}>
        <label class="placement-check-card" for="placement-archive-records">
          <input type="checkbox" id="placement-archive-records" data-testid="placement-archive-records" ${archiveOn ? 'checked' : ''}>
          <span>
            <b>이전 학년 기록 아카이브 후 새 학년으로 시작 <em class="placement-auto-chip" id="placement-archive-hint" data-testid="placement-archive-hint">${p.archiveMode === null ? (archiveOn ? '기본 ON' : '같은 학년 내 이동 · 기본 OFF') : (archiveOn ? '직접 켬' : '직접 끔')}</em></b>
            <small>직전 학년·부서, 출결 요약(전체·본예배·대체·영상·결석, 출석률, 사유 7종 계수, 최근 내역)을 <code>archives</code>에 보관하고 기존 출결은 <code>archived</code>로 분리합니다. 학년이 바뀌면 기본 ON, 같은 학년 내 부서 이동이면 필요할 때만 켜세요.</small>
          </span>
        </label>
        <label class="placement-check-card ${archiveOn ? '' : 'disabled'}" for="placement-reset-scores">
          <input type="checkbox" id="placement-reset-scores" data-testid="placement-reset-scores" ${p.resetScores !== false ? 'checked' : ''} ${archiveOn ? '' : 'disabled'}>
          <span>
            <b>이전 7각형 점수 값 초기화 (시트 호환용 · 기본 ${ARCHIVE_SCORE_RESET}점)</b>
            <small>화면에는 이제 외적단계(A~G)·내적단계(0~8단계)만 표시합니다. 레거시 시트에 남아 있는 이전 점수 값을 ${ARCHIVE_SCORE_RESET}점으로 되돌립니다.</small>
          </span>
        </label>
        <label class="placement-check-card ${archiveOn ? 'disabled' : ''}" for="placement-sync-attendance">
          <input type="checkbox" id="placement-sync-attendance" data-testid="placement-sync-attendance" ${p.syncAttendance ? 'checked' : ''} ${archiveOn ? 'disabled' : ''}>
          <span>
            <b>기존 출결 기록의 학년·부서도 함께 변경</b>
            <small>아카이브를 끈 경우에만 적용됩니다. 끄면 앞으로의 소속만 바뀌고 과거 출결은 원래 학년·부서 스냅샷 그대로 보존됩니다.</small>
          </span>
        </label>
        <label class="placement-check-card ${archiveOn ? '' : 'disabled'}" for="placement-keep-duties">
          <input type="checkbox" id="placement-keep-duties" data-testid="placement-keep-duties" ${p.keepDuties ? 'checked' : ''} ${archiveOn ? '' : 'disabled'}>
          <span>
            <b>진급 시 현재 사명 유지 <em class="placement-auto-chip">${p.keepDuties ? '현재 사명 유지' : '기본 · 이력에 보관하고 비움'}</em></b>
            <small>기본(끔)은 진급 아카이브 때 그때 맡았던 사명을 학년·부서와 함께 <code>duty_history</code>(사명 이력)에 보관하고 새 학년은 사명 없이 시작합니다. 켜면 현재 사명을 그대로 유지합니다.</small>
          </span>
        </label>
      </div>

      <div class="placement-mode-options" data-testid="placement-transfer-options" ${isTransfer ? '' : 'hidden'}>
        <p class="placement-transfer-note">${icon('info', 13)} <span>기준일 <b>이전</b> 출결은 원래 학년·부서로 그대로 보존되어 이전 부서·학년 통계가 유지되고, 기준일 <b>이후</b> 출결과 앞으로 새로 기록하는 출결만 새 학년·부서로 반영됩니다. 기존 기록은 유지되며 <code>archives</code>에 <code>type: 'transfer'</code> 이력이 1건 남습니다.</span></p>
      </div>

      <div class="placement-actions">
        <button type="button" class="btn btn-outline" data-action="placement-schedule" data-testid="placement-schedule" ${selected.size === 0 ? 'disabled' : ''}>${icon('checkSquare', 15)} 📅 예약 등록</button>
        <button type="button" class="btn btn-primary" data-action="placement-apply" data-testid="placement-apply" ${selected.size === 0 ? 'disabled' : ''}>${icon('checkSquare', 16)} <span data-testid="placement-apply-label">${placementApplyLabel(selected.size)}</span></button>
      </div>
    </div>

    <div class="placement-list-card">
      <div class="placement-list-head">
        <label class="placement-select-all" for="placement-select-all">
          <input type="checkbox" id="placement-select-all" data-testid="placement-select-all" ${allSel ? 'checked' : ''}>
          <span>전체 선택 / 해제</span>
        </label>
        <span class="placement-list-count" data-testid="placement-list-count">대상 ${visible.length}명</span>
      </div>
      <div class="placement-list" id="placement-list" data-testid="placement-list">${placementRowsHTML()}</div>
    </div>
    ${renderPlacementScheduleSection()}
    <p class="admin-note">${icon('info', 14)} <span>조직 배치는 서무만 할 수 있습니다. 부서 통째 이동이 아니라 학생별 체크 선택으로 목표 학년·부서를 자유롭게 지정합니다. 예약한 배치는 예정일이 되면 <b>접속 시 자동 실행</b>되고, 매일 새벽 00:05 자동 트리거(<code>runScheduledPlacements</code>)가 2중 안전장치로 실행합니다.</span></p>
  </section>`;
}

function syncPlacementOptionsUI() {
  const p = state.placement;
  if (!p) return;
  const isTransfer = p.mode === 'transfer';
  const archiveOn = placementArchiveEffective();
  const promo = document.querySelector('[data-testid="placement-promote-options"]');
  if (promo) promo.hidden = isTransfer;
  const trans = document.querySelector('[data-testid="placement-transfer-options"]');
  if (trans) trans.hidden = !isTransfer;
  const archCb = document.getElementById('placement-archive-records');
  if (archCb) archCb.checked = archiveOn;
  const hint = document.getElementById('placement-archive-hint');
  if (hint) hint.textContent = p.archiveMode === null ? (archiveOn ? '기본 ON' : '같은 학년 내 이동 · 기본 OFF') : (archiveOn ? '직접 켬' : '직접 끔');
  const resetCb = document.getElementById('placement-reset-scores');
  if (resetCb) {
    resetCb.disabled = !archiveOn;
    if (resetCb.closest('.placement-check-card')) resetCb.closest('.placement-check-card').classList.toggle('disabled', !archiveOn);
  }
  const syncCb = document.getElementById('placement-sync-attendance');
  if (syncCb) {
    syncCb.disabled = archiveOn;
    if (syncCb.closest('.placement-check-card')) syncCb.closest('.placement-check-card').classList.toggle('disabled', archiveOn);
  }
  const keepCb = document.getElementById('placement-keep-duties');
  if (keepCb) {
    keepCb.disabled = !archiveOn;
    if (keepCb.closest('.placement-check-card')) keepCb.closest('.placement-check-card').classList.toggle('disabled', !archiveOn);
  }
}

function updatePlacementList() {
  const list = document.getElementById('placement-list');
  if (!list) return;
  const selected = placementSelectedSet();
  const visible = placementFilteredStudents();
  list.innerHTML = placementRowsHTML();
  const countEl = document.querySelector('[data-testid="placement-list-count"]');
  if (countEl) countEl.textContent = `대상 ${visible.length}명`;
  const selCountEl = document.querySelector('[data-testid="placement-selected-count"]');
  if (selCountEl) selCountEl.textContent = String(selected.size);
  refreshPlacementButtons();
  const all = document.getElementById('placement-select-all');
  if (all) {
    const allSel = visible.length > 0 && visible.every(s => selected.has(s.id));
    all.checked = allSel;
    all.indeterminate = !allSel && visible.some(s => selected.has(s.id));
  }
  syncPlacementOptionsUI();
}

function refreshPlacementButtons() {
  const p = state.placement;
  if (!p) return;
  const selected = placementSelectedSet();
  const applyBtn = document.querySelector('[data-testid="placement-apply"]');
  if (applyBtn) {
    applyBtn.disabled = selected.size === 0;
    const lb = applyBtn.querySelector('[data-testid="placement-apply-label"]');
    if (lb) lb.textContent = placementApplyLabel(selected.size);
  }
  const schedBtn = document.querySelector('[data-testid="placement-schedule"]');
  if (schedBtn) schedBtn.disabled = selected.size === 0;
  const hint = document.getElementById('placement-effective-hint');
  if (hint) hint.textContent = placementDateHintText();
  const lbl = document.querySelector('[data-testid="placement-effective-label"]');
  if (lbl) lbl.textContent = p.mode === 'transfer' ? '적용 기준일 (이 날짜부터 새 학년·부서로 반영)' : '적용 예정일 (오늘·과거면 지금 바로 적용, 미래 날짜면 예약 등록)';
}

function handlePlacementSelectAll(checked) {
  const visible = placementFilteredStudents();
  const sel = placementSelectedSet();
  visible.forEach(s => { if (checked) sel.add(s.id); else sel.delete(s.id); });
  state.placement.selected = Array.from(sel);
  updatePlacementList();
}

function handlePlacementCheck(studentId, checked) {
  const sel = placementSelectedSet();
  if (checked) sel.add(studentId); else sel.delete(studentId);
  state.placement.selected = Array.from(sel);
  updatePlacementList();
}

function handlePlacementApply() {
  const p = state.placement;
  if (p.applying) return;
  if (!placementDateDue()) { handlePlacementSchedule(); return; }
  const ids = Array.from(placementSelectedSet());
  if (!ids.length) { toast('배치할 학생을 먼저 선택해 주세요.', 'error'); return; }
  const targetGrade = p.targetGrade || '';
  const targetDepartment = p.targetDepartment || '';
  if (!targetGrade && !targetDepartment) { toast('변경할 학년 또는 부서를 하나 이상 선택해 주세요.', 'error'); return; }
  const isTransfer = p.mode === 'transfer';
  if (isTransfer && !parseYmd(p.effectiveDate)) { toast('적용 기준일을 올바른 날짜로 선택해 주세요.', 'error'); return; }
  const names = ids.map(id => (state.students.find(s => s.id === id) || {}).name).filter(Boolean);
  const changeTxt = [targetGrade ? `학년 → ${targetGrade}` : '', targetDepartment ? `부서 → ${targetDepartment}` : ''].filter(Boolean).join(' · ');
  const archiveOn = placementArchiveEffective();
  const resetScores = p.resetScores !== false;
  const sync = !archiveOn && p.syncAttendance === true;
  const keepDuties = archiveOn && p.keepDuties === true;
  let body, message;
  if (isTransfer) {
    body = { studentIds: ids, targetGrade, targetDepartment, mode: 'transfer', effectiveDate: p.effectiveDate, archiveRecords: false, resetScores: false, syncAttendance: false, keepDuties: false };
    message = `적용 기준일(${p.effectiveDate}) 기준으로 선택한 ${ids.length}명(${names.join(', ')})의 소속을 ${changeTxt}(으)로 학기 중 이동할까요? 기준일 이전 출결은 원래 학년·부서 그대로 보존되고, 기준일 이후 출결과 새 기록만 새 소속으로 반영됩니다. 기존 기록은 유지되며 이동 이력이 1건 기록됩니다.`;
  } else {
    body = { studentIds: ids, targetGrade, targetDepartment, mode: 'promote', archiveRecords: archiveOn, resetScores: resetScores, syncAttendance: sync, keepDuties: keepDuties };
    const tail = archiveOn
      ? `이전 학년 기록을 아카이브한 뒤 새 학년으로 시작합니다. 기존 출결은 이전 학년 기록으로 분리되어 새 학년 출석률은 0부터 시작합니다.${resetScores ? ` 새 학년 내·외적 점수는 ${ARCHIVE_SCORE_RESET}점으로 초기화됩니다.` : ' 점수는 그대로 유지됩니다.'}${keepDuties ? ' 현재 사명은 그대로 유지됩니다.' : ' 현재 사명은 사명 이력에 보관하고 비웁니다.'}`
      : (sync ? '아카이브 없이 소속을 바꾸며 기존 출결 기록의 학년·부서도 함께 변경됩니다.' : '아카이브 없이 앞으로의 소속만 바꾸며 기존 출결 기록은 원래 학년·부서 그대로 보존됩니다.');
    message = `선택한 ${ids.length}명(${names.join(', ')})의 소속을 ${changeTxt}(으)로 일괄 진급할까요? ${tail}`;
  }
  confirmAction(isTransfer ? '학기 중 이동 적용' : '학생 일괄 배치 적용', message,
    async () => {
      if (state.placement.applying) return;
      state.placement.applying = true;
      try {
        const data = await Api.batchAssignStudents(state.token, body);
        applyDataPayload(data);
        state.placement.applying = false;
        state.placement.selected = [];
        state.placement.archiveMode = null;
        let msg;
        if (isTransfer) msg = `선택한 ${ids.length}명을 ${p.effectiveDate} 기준으로 학기 중 이동했습니다. 이동 이력 ${data.archivedCount || 0}건 기록 · 기준일 이후 출결 ${data.attendanceUpdated || 0}건 갱신`;
        else if (archiveOn) msg = `선택한 ${ids.length}명을 일괄 진급했습니다. 이전 학년 기록 ${data.archivedCount || 0}건 아카이브 · 기존 출결 ${data.attendanceArchived || 0}건 분리${resetScores ? ' · 점수 초기화' : ''}`;
        else msg = `선택한 ${ids.length}명의 학년·부서를 일괄 배치했습니다.` + (sync ? ` 기존 출결 기록 ${data.attendanceUpdated || 0}건도 함께 변경했습니다.` : '');
        toast(msg, 'success');
        render();
      } catch (err) {
        state.placement.applying = false;
        handleApiError(err, '일괄 배치를 적용하지 못했습니다.');
      }
    }, isTransfer ? '이동 적용' : '적용');
}

function handlePlacementSchedule() {
  const p = state.placement;
  if (p.applying) return;
  const ids = Array.from(placementSelectedSet());
  if (!ids.length) { toast('배치할 학생을 먼저 선택해 주세요.', 'error'); return; }
  const targetGrade = p.targetGrade || '';
  const targetDepartment = p.targetDepartment || '';
  if (!targetGrade && !targetDepartment) { toast('변경할 학년 또는 부서를 하나 이상 선택해 주세요.', 'error'); return; }
  if (!parseYmd(p.effectiveDate)) { toast('적용 예정일을 올바른 날짜로 선택해 주세요.', 'error'); return; }
  const isTransfer = p.mode === 'transfer';
  const names = ids.map(id => (state.students.find(s => s.id === id) || {}).name).filter(Boolean);
  const changeTxt = [targetGrade ? `학년 → ${targetGrade}` : '', targetDepartment ? `부서 → ${targetDepartment}` : ''].filter(Boolean).join(' · ');
  const archiveOn = placementArchiveEffective();
  const resetScores = p.resetScores !== false;
  const sync = !archiveOn && p.syncAttendance === true;
  const keepDuties = archiveOn && p.keepDuties === true;
  const body = isTransfer
    ? { studentIds: ids, targetGrade, targetDepartment, mode: 'transfer', effectiveDate: p.effectiveDate, archiveRecords: false, resetScores: false, syncAttendance: false, keepDuties: false }
    : { studentIds: ids, targetGrade, targetDepartment, mode: 'promote', archiveRecords: archiveOn, resetScores, syncAttendance: sync, keepDuties };
  const tail = isTransfer
    ? '기준일 이전 출결은 원래 학년·부서로 보존되고 기준일 이후 출결과 새 기록만 새 소속으로 반영됩니다. 기존 기록은 유지되며 이동 이력이 1건 기록됩니다.'
    : (archiveOn ? '예정일에 이전 학년 기록을 아카이브하고 새 학년으로 시작합니다.' : '예정일에 최신 소속만 변경합니다.');
  confirmAction('📅 배치 예약 등록',
    `${p.effectiveDate} 예정으로 선택한 ${ids.length}명(${names.join(', ')})의 ${changeTxt} 배치를 예약할까요? ${tail} 예정일이 되면 접속할 때 자동 실행됩니다.`,
    async () => {
      if (state.placement.applying) return;
      state.placement.applying = true;
      try {
        const data = await Api.schedulePlacement(state.token, { ...body, effectiveDate: p.effectiveDate });
        applyDataPayload(data);
        state.placement.applying = false;
        state.placement.selected = [];
        state.placement.archiveMode = null;
        toast(`📅 ${p.effectiveDate} 배치 예약을 등록했습니다. (대상 ${ids.length}명)`, 'success');
        render();
      } catch (err) {
        state.placement.applying = false;
        handleApiError(err, '배치 예약을 등록하지 못했습니다.');
      }
    }, '예약 등록');
}

function handleScheduleCancel(id) {
  const item = (state.scheduledPlacements || []).find(x => x.id === id);
  if (!item) return;
  confirmAction('배치 예약 취소', `${item.effective_date} 예정 배치 예약(대상 ${(item.student_ids || []).length}명)을 취소할까요?`, async () => {
    try {
      const data = await Api.cancelScheduledPlacement(state.token, id);
      applyDataPayload(data);
      toast('배치 예약을 취소했습니다.', 'success');
      render();
    } catch (err) {
      handleApiError(err, '배치 예약을 취소하지 못했습니다.');
    }
  }, '취소');
}

function handleScheduleRunNow(id) {
  const item = (state.scheduledPlacements || []).find(x => x.id === id);
  if (!item) return;
  confirmAction('예약 지금 바로 실행', `${item.effective_date} 예정 배치 예약(대상 ${(item.student_ids || []).length}명)을 예정일을 기다리지 않고 지금 바로 실행할까요? 실행하면 완료 이력으로 이동합니다.`, async () => {
    try {
      const data = await Api.runScheduledPlacement(state.token, id);
      applyDataPayload(data);
      toast(`예약을 지금 실행했습니다. 대상 ${data.updatedCount || (item.student_ids || []).length}명 배치 완료`, 'success');
      render();
    } catch (err) {
      handleApiError(err, '예약을 실행하지 못했습니다.');
    }
  }, '지금 실행');
}

/* ---------- v9s1: 출석 목표 설정 (관리 → 시스템 카드 · 목표 설정 모달 · 권한 검증) ----------
 * 편집 권한: 과장(3)·총무·서무·부장 = 전체 기본 + show ON/OFF + 전 학년 개별 목표
 *            학년 주교사(4) = 본인 담당 학년의 주일/수요 목표만 (나머지 읽기 전용)
 *            일반·동아리 교사 = 편집 불가 (그래프 표시만) */
function canEditAttTargetGlobal(staff) {
  if (!staff) return false;
  const defs = state.org && state.org.role_defs;
  return isAdminRole(staff.role, defs) || isManagerRole(staff.role, defs) || roleTierOf(staff.role, defs) <= 3;
}
function canEditAttTarget(staff) {
  if (!staff) return false;
  if (canEditAttTargetGlobal(staff)) return true;
  const defs = state.org && state.org.role_defs;
  return isLeadTeacherRole(staff.role, defs) && !!String(staff.grade || '').trim();
}
function attTargetDenied(message) {
  const err = new Error(message || '출석 목표를 수정할 권한이 없습니다.');
  err.code = 'forbidden';
  return err;
}
function attTargetGradeEntryOf(raw, g) {
  const bg = raw && raw.byGrade && typeof raw.byGrade === 'object' && !Array.isArray(raw.byGrade) ? raw.byGrade : {};
  const e = Object.prototype.hasOwnProperty.call(bg, g) ? bg[g] : null;
  if (!e || typeof e !== 'object') return null;
  const s = attTargetNum(e.sunday), w = attTargetNum(e.wednesday);
  if (s === null && w === null) return null;
  return { sunday: s, wednesday: w };
}
function sameAttTargetGradeEntry(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.sunday === b.sunday && a.wednesday === b.wednesday;
}
/* 저장 권한을 다시 검증하고 — 주교사는 본인 담당 학년 항목만 바꾼다 (나머지는 기존 저장값 유지 — 권한 우회 차단) */
function applyAttTargetsForStaff(staff, incoming) {
  if (!canEditAttTarget(staff)) throw attTargetDenied('출석 목표를 수정할 권한이 없습니다.');
  const base = normalizeAttTargets(loadAttTargets());
  const inc = incoming && typeof incoming === 'object' ? incoming : {};
  if (canEditAttTargetGlobal(staff)) {
    return normalizeAttTargets({ show: inc.show, sunday: inc.sunday, wednesday: inc.wednesday, byGrade: inc.byGrade });
  }
  if (inc.show !== undefined && (inc.show !== false) !== (base.show !== false)) throw attTargetDenied('목표선 표시 설정은 과장 이상만 변경할 수 있습니다.');
  if (inc.sunday !== undefined && attTargetNum(inc.sunday) !== base.sunday) throw attTargetDenied('전체 기본 목표는 과장 이상만 변경할 수 있습니다.');
  if (inc.wednesday !== undefined && attTargetNum(inc.wednesday) !== base.wednesday) throw attTargetDenied('전체 기본 목표는 과장 이상만 변경할 수 있습니다.');
  const myGrade = String(staff.grade || '').trim();
  if (!myGrade) throw attTargetDenied('담당 학년이 없어 학년 목표를 수정할 수 없습니다.');
  const incBg = inc.byGrade && typeof inc.byGrade === 'object' && !Array.isArray(inc.byGrade) ? inc.byGrade : {};
  Object.keys(incBg).forEach(g => {
    if (g === myGrade) return;
    if (!sameAttTargetGradeEntry(attTargetGradeEntryOf(inc, g), attTargetGradeEntryOf(base, g))) throw attTargetDenied('다른 학년의 목표는 수정할 수 없습니다.');
  });
  const next = normalizeAttTargets(base);
  if (Object.prototype.hasOwnProperty.call(incBg, myGrade)) {
    const mine = attTargetGradeEntryOf(inc, myGrade);
    if (mine) next.byGrade[myGrade] = mine; else delete next.byGrade[myGrade];
  }
  return normalizeAttTargets(next);
}
function attTargetFormFieldsHtml(opts) {
  const o = opts || {};
  const me = o.me || state.me;
  const t = currentAttTargets();
  const globalEdit = canEditAttTargetGlobal(me);
  const leadGrade = !globalEdit ? String((me && me.grade) || '').trim() : '';
  const grades = (state.org && state.org.grades) || [];
  const editableGrades = globalEdit ? grades : (leadGrade ? grades.filter(g => g === leadGrade) : []);
  const gradeRows = editableGrades.map(g => {
    const e = (t.byGrade && t.byGrade[g]) || {};
    const sv = e.sunday !== null && e.sunday !== undefined ? String(e.sunday) : '';
    const wv = e.wednesday !== null && e.wednesday !== undefined ? String(e.wednesday) : '';
    return `<div class="att-grade-row" data-grade="${escAttr(g)}" data-testid="att-target-grade-row-${escAttr(g)}">
      <b class="att-grade-name">${esc(g)}</b>
      <span class="att-grade-cell"><input class="text-input att-grade-input" type="number" inputmode="numeric" min="1" max="100" step="1" value="${escAttr(sv)}" placeholder="${escAttr(String(t.sunday))}" data-grade="${escAttr(g)}" data-service="sunday" data-testid="att-target-grade-${escAttr(g)}-sunday" aria-label="${escAttr(g)} 주일예배 목표 (%)"><i>%</i></span>
      <span class="att-grade-cell"><input class="text-input att-grade-input" type="number" inputmode="numeric" min="1" max="100" step="1" value="${escAttr(wv)}" placeholder="${escAttr(String(t.wednesday))}" data-grade="${escAttr(g)}" data-service="wednesday" data-testid="att-target-grade-${escAttr(g)}-wednesday" aria-label="${escAttr(g)} 수요예배 목표 (%)"><i>%</i></span>
    </div>`;
  }).join('');
  const customCnt = Object.keys(t.byGrade || {}).filter(g => grades.includes(g)).length;
  const showBlock = globalEdit
    ? `<label class="att-toggle" for="att-target-show">
        <input class="att-toggle-input" type="checkbox" id="att-target-show" name="show" data-testid="att-target-show" ${t.show ? 'checked' : ''}>
        <span class="att-toggle-text"><b>목표선 그래프 표시</b><small>끄면 종합 현황·보고서 그래프의 목표선과 목표 범례가 모두 숨겨집니다.</small></span>
      </label>`
    : `<div class="att-readonly-line" data-testid="att-target-readonly-show"><span class="att-readonly-pill">${t.show ? '목표선 표시 중' : '목표선 숨김'}</span><small>목표선 ON/OFF와 전체 기본 목표는 과장 이상만 바꿀 수 있습니다.</small></div>`;
  const defaultBlock = globalEdit
    ? `<div class="att-target-default">
        <div class="field att-target-field">
          <label for="att-target-sunday">주일예배 목표 (%)</label>
          <div class="att-target-input-wrap"><input id="att-target-sunday" class="text-input att-target-input" type="number" inputmode="numeric" min="1" max="100" step="1" name="sunday" value="${escAttr(String(t.sunday))}" data-testid="att-target-sunday" required><span>%</span></div>
        </div>
        <div class="field att-target-field">
          <label for="att-target-wednesday">수요예배 목표 (%)</label>
          <div class="att-target-input-wrap"><input id="att-target-wednesday" class="text-input att-target-input" type="number" inputmode="numeric" min="1" max="100" step="1" name="wednesday" value="${escAttr(String(t.wednesday))}" data-testid="att-target-wednesday" required><span>%</span></div>
        </div>
      </div>`
    : `<div class="att-target-readonly" data-testid="att-target-readonly-default"><b>전체 기본 목표</b><span>주일 ${fmtGoalPct(t.sunday)} · 수요 ${fmtGoalPct(t.wednesday)}</span><small>비워 둔 학년은 이 기본값을 따릅니다. 전체 기본값은 과장 이상이 정합니다.</small></div>`;
  const gradeNote = globalEdit
    ? `선택 — 비워 두면 전체 기본값(주일 ${esc(String(t.sunday))}% · 수요 ${esc(String(t.wednesday))}%)을 적용합니다.${customCnt ? ` · 개별 설정 ${customCnt}개 학년` : ''}`
    : `${esc(leadGrade || '')} 담당 주교사 — 본인 담당 학년의 주일·수요예배 목표만 설정할 수 있습니다. 비워 두면 전체 기본값(주일 ${esc(String(t.sunday))}% · 수요 ${esc(String(t.wednesday))}%)을 따릅니다.`;
  const gradeList = editableGrades.length
    ? `<div class="att-grade-list" data-testid="att-target-grade-list" data-editable-grades="${escAttr(editableGrades.join(','))}">
        <div class="att-grade-row att-grade-cols" aria-hidden="true"><span></span><span>주일 (%)</span><span>수요 (%)</span></div>
        ${gradeRows}
      </div>`
    : `<p class="att-empty" data-testid="att-target-grade-empty">${leadGrade ? '등록된 학년 목록에서 담당 학년을 찾을 수 없습니다.' : '등록된 학년이 없습니다.'}</p>`;
  const actions = `<div class="att-target-actions">
      <button type="submit" class="btn btn-primary" data-testid="att-target-save">${icon('check', 15)} 저장</button>
      ${globalEdit ? `<button type="button" class="btn btn-ghost" data-action="att-target-reset" data-testid="att-target-reset">기본값 복원 (주일 ${ATT_TARGET_DEFAULTS.sunday}% · 수요 ${ATT_TARGET_DEFAULTS.wednesday}%)</button>` : ''}
    </div>`;
  return `<form class="att-target-form" data-form="att-targets" data-scope="${globalEdit ? 'global' : 'grade'}" data-grade="${escAttr(leadGrade)}" data-testid="att-target-form" novalidate>
    ${showBlock}
    ${defaultBlock}
    <div class="att-grade-block" data-testid="att-target-grade-block">
      <div class="att-grade-head"><b>학년별 개별 목표</b><small>${gradeNote}</small></div>
      ${gradeList}
    </div>
    ${actions}
  </form>`;
}
function attTargetSettingsCardHtml() {
  const t = currentAttTargets();
  return `<section class="att-target-card" data-testid="att-target-card">
    <header class="att-target-head">
      <div class="att-target-head-text">
        <h2>${icon('target', 18)} 출석 목표 설정</h2>
        <p>종합 현황과 보고서의 예배 출석률 그래프에 표시할 주일·수요예배 목표선을 정합니다. 학년별로 다른 목표를 둘 수 있습니다.</p>
      </div>
      <span class="att-target-badge" data-testid="att-target-badge">${t.show ? '목표선 표시 중' : '목표선 숨김'}</span>
    </header>
    ${attTargetFormFieldsHtml({ me: state.me })}
  </section>`;
}
function openAttTargetModal() {
  const me = state.me;
  if (!canEditAttTarget(me)) { toast('출석 목표를 수정할 권한이 없습니다.', 'error'); return; }
  const globalEdit = canEditAttTargetGlobal(me);
  const grade = String(me.grade || '').trim();
  const heading = globalEdit ? '출석 목표 설정' : `${grade} 출석 목표 설정`;
  modalOpen(`
    <div class="modal-head"><h2>${icon('target', 18)} ${esc(heading)}</h2><button type="button" class="icon-btn" data-action="modal-close" aria-label="닫기" data-testid="att-target-modal-close">${icon('x', 18)}</button></div>
    <div class="att-target-modal" data-testid="att-target-modal" data-scope="${globalEdit ? 'global' : 'grade'}" data-grade="${escAttr(grade)}">
      <p class="modal-message">${globalEdit ? '전체 기본 목표와 학년별 개별 목표, 목표선 표시를 설정합니다. 저장하면 종합 현황과 보고서 그래프에 바로 반영됩니다.' : `${esc(grade)} 담당 주교사입니다. 본인 담당 학년의 주일·수요예배 목표만 설정할 수 있습니다.`}</p>
      ${attTargetFormFieldsHtml({ me })}
    </div>`);
}
/* 출석 목표 저장 — 권한 재검증 후 데모는 localStorage, 시트는 Apps Script(실패 시 localStorage 폴백) */
async function persistAttTargets(next) {
  const norm = applyAttTargetsForStaff(state.me, next);
  if (appMode() === 'sheet' && state.token) {
    try {
      const data = await Api.saveAttTargets(state.token, norm);
      if (data && data.org) { applyDataPayload(data); return norm; }
      if (data && data.attTargets) return cacheAttTargets(data.attTargets);
      return cacheAttTargets(norm);
    } catch (err) {
      if (err && (err.code === 'forbidden' || err.code === 'unauthorized')) throw err;
      try { console.warn('org-hr: 시트 출석 목표 저장 실패 → 브라우저 저장소로 폴백', err && err.message ? err.message : err); } catch (e) {}
      return cacheAttTargets(norm);
    }
  }
  const res = await Api.saveAttTargets(state.token, norm);
  const saved = res && res.attTargets ? res.attTargets : norm;
  return cacheAttTargets(saved);
}

async function handleAttTargetsSave(form) {
  const me = state.me;
  if (!canEditAttTarget(me)) { toast('출석 목표를 수정할 권한이 없습니다.', 'error'); return; }
  const globalEdit = canEditAttTargetGlobal(me);
  const incoming = {};
  if (globalEdit) {
    const showEl = form.querySelector('input[name="show"]');
    const sunEl = form.querySelector('input[name="sunday"]');
    const wedEl = form.querySelector('input[name="wednesday"]');
    const sunday = attTargetNum(sunEl ? sunEl.value : '');
    const wednesday = attTargetNum(wedEl ? wedEl.value : '');
    if (sunday === null) { toast('주일예배 목표는 1~100 사이 숫자로 입력해 주세요.', 'error'); if (sunEl) sunEl.focus(); return; }
    if (wednesday === null) { toast('수요예배 목표는 1~100 사이 숫자로 입력해 주세요.', 'error'); if (wedEl) wedEl.focus(); return; }
    incoming.show = !!(showEl && showEl.checked);
    incoming.sunday = sunday;
    incoming.wednesday = wednesday;
  }
  const byGrade = {};
  const rows = Array.from(form.querySelectorAll('.att-grade-row[data-grade]'));
  for (const row of rows) {
    const g = row.getAttribute('data-grade') || '';
    if (!g) continue;
    const sEl = row.querySelector('input[data-service="sunday"]');
    const wEl = row.querySelector('input[data-service="wednesday"]');
    const sRaw = sEl ? String(sEl.value).trim() : '';
    const wRaw = wEl ? String(wEl.value).trim() : '';
    let gs = null, gw = null;
    if (sRaw !== '') {
      gs = attTargetNum(sRaw);
      if (gs === null) { toast(`${g} 주일예배 목표는 1~100 사이 숫자로 입력해 주세요.`, 'error'); if (sEl) sEl.focus(); return; }
    }
    if (wRaw !== '') {
      gw = attTargetNum(wRaw);
      if (gw === null) { toast(`${g} 수요예배 목표는 1~100 사이 숫자로 입력해 주세요.`, 'error'); if (wEl) wEl.focus(); return; }
    }
    byGrade[g] = { sunday: gs, wednesday: gw };
  }
  if (globalEdit || rows.length) incoming.byGrade = byGrade;
  const btn = form.querySelector('button[type="submit"]');
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;
  try {
    await persistAttTargets(incoming);
    const inModal = !!(form.closest && form.closest('#modal-root'));
    if (inModal) closeModal();
    toast('출석 목표를 저장했습니다.', 'success');
    render();
  } catch (err) {
    if (btn) btn.disabled = false;
    toast((err && err.message) || '출석 목표를 저장하지 못했습니다.', 'error');
  }
}

async function handleAttTargetsReset() {
  if (!canEditAttTargetGlobal(state.me)) { toast('기본값 복원은 과장 이상만 할 수 있습니다.', 'error'); return; }
  const next = normalizeAttTargets({ show: true, sunday: ATT_TARGET_DEFAULTS.sunday, wednesday: ATT_TARGET_DEFAULTS.wednesday, byGrade: {} });
  try {
    await persistAttTargets(next);
    if (document.querySelector('#modal-root .att-target-modal')) closeModal();
    toast('출석 목표를 기본값(주일 80% · 수요 65%)으로 복원했습니다.', 'success');
    render();
  } catch (err) {
    toast((err && err.message) || '기본값으로 복원하지 못했습니다.', 'error');
  }
}

function renderAdminSheet() {
  const mode = state.mode;
  const url = sheetUrl();
  return `${attTargetSettingsCardHtml()}
  <section class="sheet-panel" data-testid="sheet-panel">
    <div class="sheet-status-card ${mode}">
      <div class="sheet-status-icon">${icon(mode === 'sheet' ? 'link' : 'info', 22)}</div>
      <div>
        <b>${mode === 'sheet' ? '구글 시트 연동 모드' : '기본 데모 모드'}</b>
        <p>${mode === 'sheet'
          ? 'Apps Script 웹 앱을 통해 구글 스프레드시트와 실시간으로 주고받습니다. 모든 권한 검증은 Apps Script 서버에서 다시 확인합니다.'
          : '브라우저에 내장된 데모 데이터로 동작 중입니다. 아래에 Apps Script 웹 앱 URL을 입력하면 즉시 실제 구글 시트 연동 모드로 전환됩니다.'}</p>
      </div>
    </div>
    <div class="sheet-settings">
      <label class="field-label" for="sheet-url-input">Apps Script 웹 앱 URL</label>
      <input id="sheet-url-input" class="text-input" type="url" placeholder="https://script.google.com/macros/s/…/exec" value="${escAttr(url)}" data-testid="sheet-url-input" autocomplete="off" spellcheck="false">
      <div class="sheet-actions">
        <button class="btn btn-outline" data-action="sheet-test" data-testid="sheet-test">${icon('refresh', 15)} 연결 테스트</button>
        <button class="btn btn-primary" data-action="sheet-save" data-testid="sheet-save">${icon('check', 15)} 저장하고 시트 모드로 전환</button>
        ${mode === 'sheet' ? `<button class="btn btn-ghost" data-action="sheet-demo" data-testid="sheet-demo">데모 모드로 되돌리기</button>` : ''}
      </div>
      <div id="sheet-test-result" class="sheet-result" hidden data-testid="sheet-test-result"></div>
    </div>
    <div class="sheet-guide">
      <h3>${icon('info', 16)} 구글 시트 연동 준비 순서</h3>
      <ol>
        <li>새 Google 스프레드시트를 만들고 <b>확장 프로그램 → Apps Script</b>를 엽니다.</li>
        <li><code>projects/org-hr/Code.gs</code> 내용을 붙여넣고 저장합니다.</li>
        <li>함수 선택에서 <code>setupDemoSheets</code>를 실행하고 권한을 승인합니다. (<code>config_org</code>·<code>staff</code>·<code>students</code>·<code>attendance</code> 시트와 테스트용 샘플 데이터가 자동 생성됩니다.)</li>
        <li><b>배포 → 새 배포 → 웹 앱</b>, 실행 계정 '나', 접근 권한 <b>'모든 사용자(Anyone)'</b>로 배포합니다.</li>
        <li>발급된 <b>웹 앱 URL(…/exec)</b>을 위 입력창에 붙여넣고 <b>저장하고 시트 모드로 전환</b>을 누릅니다.</li>
      </ol>
      <p class="guide-note">웹앱에 접속하면 먼저 조직 공통 <b>입장 비밀번호</b>(스크립트 속성 <code>ORG_GATE_PASSWORD</code>, 기본값 <code>1234</code>)를 확인한 뒤 이름 + PIN 로그인을 합니다. 로그인과 데이터 요청 시 Apps Script 서버가 직책·담당 학년/부서를 확인해 권한 밖의 학생 데이터는 응답 JSON에서 완전히 제외하고 내려줍니다. 프로필 사진은 Google Drive의 <code>org-hr-photos</code> 폴더에 저장됩니다. 입장 비밀번호는 <b>보안 설정</b> 탭에서 서무가 바꿀 수 있습니다.</p>
    </div>
    <div class="danger-zone">
      <div><b>데모 데이터 초기화</b><p>데모 모드에서 수정한 내용을 처음 샘플 데이터로 되돌립니다. 웹 입장 비밀번호는 유지됩니다. (실제 구글 시트에는 영향 없음)</p></div>
      <button class="btn btn-danger-ghost" data-action="demo-reset" data-testid="demo-reset">${icon('refresh', 15)} 데모 초기화</button>
    </div>
  </section>`;
}

function renderAdminSecurity() {
  const mode = state.mode;
  const demoPw = DemoStore.gatePassword();
  return `
  <section class="security-panel" data-testid="security-panel">
    <div class="sheet-status-card gate-status">
      <div class="sheet-status-icon">${icon('lock', 22)}</div>
      <div>
        <b>웹 입구 잠금 (Gate Lock) 사용 중</b>
        <p>웹앱에 접속하면 먼저 조직 공통 <b>입장 비밀번호</b>를 확인한 뒤 이름 + PIN 로그인 화면으로 이동합니다. 입장 통과 상태는 탭이 열려 있는 동안 새로고침해도 유지되며, 상단의 <b>잠금 버튼</b>이나 <b>로그아웃</b>으로 다시 잠글 수 있습니다.</p>
      </div>
    </div>
    <div class="sheet-settings gate-settings">
      <h2 class="gate-settings-title">${icon('shield', 16)} 웹 입장 비밀번호 변경</h2>
      <p class="gate-settings-desc">${mode === 'sheet'
        ? '시트 연동 모드에서는 Apps Script 스크립트 속성 <code>ORG_GATE_PASSWORD</code>에 저장됩니다. 변경하면 이전에 발급된 입장 통과 토큰은 무효가 됩니다.'
        : '데모 모드에서는 이 브라우저의 <code>localStorage</code>에 저장됩니다. 기본 입장 비밀번호는 <code>1234</code>입니다.'}</p>
      <form class="gate-change-form" data-form="gate-password" data-testid="gate-password-form" novalidate>
        <div class="field-row">
          <div class="field">
            <label for="gate-new-input">새 입장 비밀번호 <span class="req">*</span></label>
            <input id="gate-new-input" class="text-input" name="newPassword" type="password" maxlength="20" placeholder="4~20자" autocomplete="new-password" data-testid="gate-new-input">
          </div>
          <div class="field">
            <label for="gate-confirm-input">새 입장 비밀번호 확인 <span class="req">*</span></label>
            <input id="gate-confirm-input" class="text-input" name="confirmPassword" type="password" maxlength="20" placeholder="한 번 더 입력" autocomplete="new-password" data-testid="gate-confirm-input">
          </div>
        </div>
        <div class="login-error" id="gate-change-error" role="alert" hidden data-testid="gate-change-error"></div>
        <div class="sheet-actions">
          <button type="submit" class="btn btn-primary" data-testid="gate-change-submit">${icon('shield', 15)} 입장 비밀번호 변경</button>
        </div>
      </form>
      ${mode === 'demo' ? `<div class="gate-current" data-testid="gate-current">현재 데모 입장 비밀번호: <b class="gate-current-value">${esc(demoPw)}</b></div>` : ''}
    </div>
    <p class="admin-note">${icon('info', 14)} 입장 비밀번호는 1차 입구 잠금입니다. 학생 데이터 접근 권한은 로그인 후 이름 + PIN과 Apps Script 서버 검증으로 별도로 제어됩니다. 입장 비밀번호는 4~20자로 정할 수 있습니다.</p>
  </section>`;
}

function showGateChangeError(msg) {
  const el = document.getElementById('gate-change-error');
  if (!el) return;
  el.hidden = !msg;
  el.textContent = msg || '';
}

async function handleGatePasswordChange(form) {
  const newEl = document.getElementById('gate-new-input');
  const confirmEl = document.getElementById('gate-confirm-input');
  const newPw = (newEl && newEl.value ? newEl.value : '').trim();
  const confirmPw = (confirmEl && confirmEl.value ? confirmEl.value : '').trim();
  showGateChangeError('');
  if (newPw.length < GATE_PASSWORD_MIN || newPw.length > GATE_PASSWORD_MAX) {
    showGateChangeError(`입장 비밀번호는 ${GATE_PASSWORD_MIN}~${GATE_PASSWORD_MAX}자로 입력해 주세요.`);
    if (newEl) { try { newEl.focus(); } catch (e) {} }
    return;
  }
  if (newPw !== confirmPw) {
    showGateChangeError('새 입장 비밀번호 확인이 일치하지 않습니다.');
    if (confirmEl) { try { confirmEl.focus(); } catch (e) {} }
    return;
  }
  const btn = form.querySelector('button[type="submit"]');
  if (btn && btn.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = '변경 중…'; }
  try {
    await Api.updateGatePassword(state.token, newPw);
    toast('입장 비밀번호를 변경했습니다. 다음 접속부터 새 비밀번호를 사용해 주세요.', 'success');
    render();
  } catch (err) {
    if (btn) { btn.disabled = false; btn.innerHTML = `${icon('shield', 15)} 입장 비밀번호 변경`; }
    if (err && ['bad_request', 'same_password', 'bad_gate'].includes(err.code)) {
      showGateChangeError((err && err.message) || '입장 비밀번호를 변경하지 못했습니다.');
    } else {
      handleApiError(err, '입장 비밀번호를 변경하지 못했습니다.');
    }
  }
}

/* ---------- 학년 · 학년별 부서 CRUD ---------- */
async function handleOrgAdd(form) {
  const type = form.dataset.type;
  const grade = type === 'department' ? (form.dataset.grade || currentOrgDeptGrade()) : '';
  const input = form.querySelector('input[name="name"]');
  const name = (input.value || '').trim();
  const label = type === 'grade' ? '학년' : type === 'club' ? '동아리' : '부서';
  if (!name) { toast(`${label} 이름을 입력해 주세요.`, 'error'); input.focus(); return; }
  if (name.length > 30) { toast('이름은 30자 이하로 입력해 주세요.', 'error'); return; }
  try {
    const data = await Api.orgConfig(state.token, 'add', type, name, '', grade);
    applyDataPayload(data);
    if (type === 'department' && grade) state.orgDeptGrade = grade;
    toast(type === 'department' && grade ? `'${name}' 부서을(를) '${grade}'에 추가했습니다.` : `'${name}' ${label}을(를) 추가했습니다.`, 'success');
    render();
  } catch (err) {
    handleApiError(err, `${label}을(를) 추가하지 못했습니다.`);
  }
}

async function handleOrgAddNextDept(grade) {
  const g = grade || currentOrgDeptGrade();
  if (!g) return;
  const name = nextDeptName(gradeDepts(g));
  try {
    const data = await Api.orgConfig(state.token, 'add', 'department', name, '', g);
    applyDataPayload(data);
    state.orgDeptGrade = g;
    toast(`'${name}' 부서을(를) '${g}'에 추가했습니다.`, 'success');
    render();
  } catch (err) {
    handleApiError(err, '부서를 추가하지 못했습니다.');
  }
}

/* 학년·부서 이름이 바뀐 뒤 화면 상태(필터·목록 문맥·선택값)의 옛 이름 참조를 새 이름으로 옮긴다.
 * 옛 이름이 남아 있으면 필터가 아무 학생도 보여주지 않아 “학생이 사라진 것처럼” 보이기 때문. */
function remapOrgNamesInState(type, oldName, newName, gradeScope, oldStillExistsOverride) {
  if (!oldName || !newName || oldName === newName) return;
  if (type === 'department') {
    const gr = String(gradeScope || '').trim();
    const oldStillExists = oldStillExistsOverride !== undefined ? !!oldStillExistsOverride : ((state.org && state.org.departments) || []).includes(oldName);
    const matchGrade = g => !gr || g === gr || (!g && !oldStillExists);
    if (state.filters && state.filters.dept === oldName && matchGrade(state.filters.grade)) state.filters.dept = newName;
    if (state.listCtx && state.listCtx.type === 'dept' && state.listCtx.value === oldName && matchGrade(state.listCtx.grade || '')) {
      state.listCtx = { ...state.listCtx, value: newName, title: state.listCtx.grade ? `${state.listCtx.grade} ${newName} 학생` : `${newName} 학생` };
    }
    if (state.attDept === oldName && matchGrade(state.attGrade)) state.attDept = newName;
    if (state.duesDept === oldName && matchGrade(state.duesGrade)) state.duesDept = newName;
    if (state.stageDept === oldName && matchGrade(state.stageGrade)) state.stageDept = newName;
    if (state.placement) {
      if (state.placement.dept === oldName && matchGrade(state.placement.grade)) state.placement.dept = newName;
      if (state.placement.targetDepartment === oldName && matchGrade(state.placement.targetGrade)) state.placement.targetDepartment = newName;
    }
  } else if (type === 'grade') {
    if (state.filters && state.filters.grade === oldName) state.filters.grade = newName;
    if (state.listCtx) {
      if (state.listCtx.type === 'grade' && state.listCtx.value === oldName) state.listCtx = { ...state.listCtx, value: newName, title: `${newName} 학생` };
      if (state.listCtx.grade === oldName) state.listCtx = { ...state.listCtx, grade: newName, title: `${newName} ${state.listCtx.value} 학생` };
    }
    if (state.attGrade === oldName) state.attGrade = newName;
    if (state.duesGrade === oldName) state.duesGrade = newName;
    if (state.stageGrade === oldName) state.stageGrade = newName;
    if (state.orgDeptGrade === oldName) state.orgDeptGrade = newName;
    if (state.placement) {
      if (state.placement.grade === oldName) state.placement.grade = newName;
      if (state.placement.targetGrade === oldName) state.placement.targetGrade = newName;
    }
  }
}

/* 이름 변경·삭제 등으로 조직 목록이 바뀐 뒤, 존재하지 않는 이름을 계속 가리키는 필터·목록 문맥을 정리한다 */
function sanitizeOrgStateRefs() {
  const deptUnion = (state.org && state.org.departments) || [];
  const gradeList = (state.org && state.org.grades) || [];
  const hasDeptName = d => deptUnion.includes(d) || state.students.some(s => s.department === d) || state.staff.some(m => m.department === d);
  if (state.filters && state.filters.dept && !hasDeptName(state.filters.dept)) state.filters.dept = '';
  if (state.filters && state.filters.grade && !gradeList.includes(state.filters.grade)) state.filters.grade = '';
  if (state.listCtx && state.listCtx.type === 'dept' && state.listCtx.value && !hasDeptName(state.listCtx.value)) {
    state.listCtx = defaultListCtx();
  }
  if (state.listCtx && state.listCtx.type === 'grade' && state.listCtx.value && !gradeList.includes(state.listCtx.value)) {
    state.listCtx = defaultListCtx();
  }
  if (state.listCtx && state.listCtx.grade && !gradeList.includes(state.listCtx.grade)) state.listCtx = defaultListCtx();
  if (state.attDept && !hasDeptName(state.attDept)) state.attDept = '';
  if (state.duesDept && !hasDeptName(state.duesDept)) state.duesDept = '';
  if (state.stageDept && !hasDeptName(state.stageDept)) state.stageDept = '';
  if (state.stageGrade && !gradeList.includes(state.stageGrade)) state.stageGrade = '';
  if (state.attGrade && !gradeList.includes(state.attGrade)) state.attGrade = '';
  if (state.homeGrade && !gradeList.includes(state.homeGrade)) state.homeGrade = '';
  if (state.duesGrade && !gradeList.includes(state.duesGrade)) state.duesGrade = '';
  if (state.placement) {
    if (state.placement.grade && !gradeList.includes(state.placement.grade)) state.placement.grade = '';
    if (state.placement.targetGrade && !gradeList.includes(state.placement.targetGrade)) state.placement.targetGrade = '';
    if (state.placement.dept && !hasDeptName(state.placement.dept)) state.placement.dept = '';
    if (state.placement.targetDepartment && !hasDeptName(state.placement.targetDepartment)) state.placement.targetDepartment = '';
  }
}

async function handleOrgRename(type, oldName, grade) {
  const input = document.getElementById('org-rename-input');
  const newName = input ? input.value.trim() : '';
  const label = type === 'grade' ? '학년' : type === 'club' ? '동아리' : '부서';
  const gr = type === 'department' ? (grade || '') : '';
  if (!newName) { toast('새 이름을 입력해 주세요.', 'error'); if (input) input.focus(); return; }
  if (newName === oldName) { state.orgEditing = null; render(); return; }
  try {
    const data = await Api.orgConfig(state.token, 'rename', type, oldName, newName, gr);
    const oldStill = !!(data.org && (data.org.departments || []).includes(oldName));
    remapOrgNamesInState(type, oldName, newName, gr, oldStill);
    applyDataPayload(data);
    /* 학년 이름이 바뀌면 학년별 출석 목표도 새 이름으로 따라간다 */
    if (type === 'grade') {
      migrateAttTargetsForGradeRename(oldName, newName);
      if (appMode() === 'sheet') { try { await Api.saveAttTargets(state.token, currentAttTargets()); } catch (e) {} }
    }
    state.orgEditing = null;
    toast(gr ? `'${gr}'의 '${oldName}' 부서을(를) '${newName}'(으)로 변경했습니다.` : `'${oldName}' ${label}을(를) '${newName}'(으)로 변경했습니다.`, 'success');
    render();
  } catch (err) {
    handleApiError(err, `${label} 이름을 변경하지 못했습니다.`);
  }
}

function handleOrgDelete(type, name, grade) {
  const label = type === 'grade' ? '학년' : type === 'club' ? '동아리' : '부서';
  const gr = type === 'department' ? (grade || '') : '';
  const use = configUsage(type, name, gr);
  if (use.inUse) {
    toast(`'${gr ? gr + ' ' : ''}${name}' ${label}에는 학생 ${use.students}명 · 담당 구성원 ${use.staff}명이 소속되어 있어 삭제할 수 없습니다. 먼저 소속을 다른 ${label}(으)로 옮겨 주세요.`, 'error');
    return;
  }
  confirmAction(`${label} 삭제`, gr ? `'${gr}'의 '${name}' 부서을(를) 삭제할까요? 이 학년에서만 삭제되고 다른 학년은 그대로 유지됩니다.` : `'${name}' ${label}을(를) 삭제할까요?`, async () => {
    try {
      const data = await Api.orgConfig(state.token, 'delete', type, name, '', gr);
      applyDataPayload(data);
      if (type === 'grade') {
        pruneAttTargetsForGradeDelete(name);
        if (appMode() === 'sheet') { try { await Api.saveAttTargets(state.token, currentAttTargets()); } catch (e) {} }
      }
      toast(gr ? `'${gr}'의 '${name}' 부서을(를) 삭제했습니다.` : `'${name}' ${label}을(를) 삭제했습니다.`, 'success');
      render();
    } catch (err) {
      handleApiError(err, `${label}을(를) 삭제하지 못했습니다.`);
    }
  }, '삭제');
}

/* 이름순 정렬 — 학년은 학교급→숫자→접미사, 부서·동아리는 숫자 자연 정렬 (예: 1부, 2부, …, 9부, 10부) */
async function handleOrgSort(type, grade) {
  const label = type === 'grade' ? '학년' : type === 'club' ? '동아리' : '부서';
  const gr = type === 'department' ? (grade || '') : '';
  try {
    const data = await Api.orgConfig(state.token, 'sort', type, '', '', gr);
    applyDataPayload(data);
    state.orgEditing = null;
    toast(gr ? `'${gr}' 부서를 이름순으로 정렬했습니다.` : `${label}을(를) 이름순으로 정렬했습니다.`, 'success');
    render();
  } catch (err) {
    handleApiError(err, `${label}을(를) 정렬하지 못했습니다.`);
  }
}

/* ---------- 직책 관리 (서무 전용) ---------- */
async function handleRoleAdd(form) {
  const input = form.querySelector('input[name="name"]');
  const tierEl = form.querySelector('select[name="tier"]');
  const name = (input ? input.value : '').trim();
  const tier = Number(tierEl ? tierEl.value : 3);
  if (!name) { toast('직책 이름을 입력해 주세요.', 'error'); if (input) input.focus(); return; }
  if (name.length > 30) { toast('직책 이름은 30자 이하로 입력해 주세요.', 'error'); return; }
  if (!Number.isFinite(tier) || tier < 1 || tier > 5) { toast('역할 구분을 선택해 주세요.', 'error'); return; }
  try {
    const data = await Api.addRole(state.token, name, tier);
    applyDataPayload(data);
    toast(`'${name}' 직책을 ${roleTierLabel(tier)}으로 추가했습니다.`, 'success');
    render();
  } catch (err) {
    handleApiError(err, '직책을 추가하지 못했습니다.');
  }
}

async function handleRoleRename(oldName) {
  const input = document.getElementById('org-rename-input');
  const newName = input ? input.value.trim() : '';
  if (!newName) { toast('새 직책 이름을 입력해 주세요.', 'error'); if (input) input.focus(); return; }
  if (newName.length > 30) { toast('직책 이름은 30자 이하로 입력해 주세요.', 'error'); return; }
  if (newName === oldName) { state.orgEditing = null; render(); return; }
  try {
    const data = await Api.renameRole(state.token, oldName, newName);
    applyDataPayload(data);
    state.orgEditing = null;
    toast(`'${oldName}' 직책을 '${newName}'(으)로 변경했습니다. 구성원과 관련 기록에 모두 반영됩니다.`, 'success');
    render();
  } catch (err) {
    handleApiError(err, '직책 이름을 변경하지 못했습니다.');
  }
}

function handleRoleDelete(name) {
  const def = findRoleDefExact(name);
  const use = roleUsageCount(name);
  if (use > 0) {
    toast(`'${name}' 직책에는 구성원 ${use}명이 있어 삭제할 수 없습니다. 먼저 구성원의 직책을 다른 직책으로 변경해 주세요.`, 'error');
    return;
  }
  if (def && def.is_admin === true && roleDefs().filter(d => d.is_admin === true).length <= 1) {
    toast(`'${name}'은(는) 마지막 관리자 직책이라 삭제할 수 없습니다.`, 'error');
    return;
  }
  confirmAction('직책 삭제', `'${name}' 직책을 삭제할까요?`, async () => {
    try {
      const data = await Api.deleteRole(state.token, name);
      applyDataPayload(data);
      toast(`'${name}' 직책을 삭제했습니다.`, 'success');
      render();
    } catch (err) {
      handleApiError(err, '직책을 삭제하지 못했습니다.');
    }
  }, '삭제');
}

/* ---------- 조직 인원 CRUD ---------- */
function openStaffModal(staffId) {
  const editing = staffId ? state.staff.find(s => s.id === staffId) : null;
  const defaultTeacherRole = (roleDefsSorted().find(d => Number(d.tier) === 5) || {}).name || '교사';
  const s = editing || { id: '', name: '', role: defaultTeacherRole, grade: '', department: '', pin: '' };
  const grades = state.org.grades;
  /* 교사 담당 부서: 담당 학년을 골랐으면 그 학년 grade_departments만, 미배정이면 전체 부서 (기존 레거시 값 보존) */
  const sIsTeacher = isTeacherRole(s.role);
  const sIsClubTeacher = isClubTeacherRole(s.role);
  const depts = deptOptionsForGrade(sIsTeacher ? (s.grade || '') : '', sIsTeacher ? s.department : '');
  const clubOptions = selectOptions(orgClubs(), s.club || '');
  /* 직책 드롭다운은 동적 role_defs 목록 — 예전 이름 등 목록에 없는 현재 직책은 임시 옵션으로 보존 */
  const roleOptions = roleNames();
  if (s.role && !roleOptions.includes(s.role)) roleOptions.push(s.role);
  modalOpen(`
    <div class="modal-head"><h2>${editing ? '구성원 수정' : '구성원 추가'}</h2><button class="icon-btn" data-action="modal-close" aria-label="닫기">${icon('x', 18)}</button></div>
    <form class="modal-form" data-form="staff-save" data-id="${editing ? escAttr(editing.id) : ''}" data-testid="staff-form" novalidate>
      <div class="field"><label for="m-name">이름 <span class="req">*</span></label><input id="m-name" name="name" type="text" value="${escAttr(s.name)}" maxlength="20" autocomplete="off" placeholder="예: 한지민" data-testid="staff-input-name"></div>
      <div class="field"><label for="m-role">직책 <span class="req">*</span></label>
        <select id="m-role" name="role" data-testid="staff-input-role">${roleOptions.map(r => `<option value="${escAttr(r)}" ${s.role === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select>
      </div>
      <div class="field" id="staff-grade-field" ${isLeadTeacherRole(s.role) ? '' : 'hidden'}>
        <label for="m-grade">담당 학년 <span class="req">*</span></label>
        <select id="m-grade" name="grade" data-testid="staff-input-grade"><option value="">선택</option>${grades.map(g => `<option value="${escAttr(g)}" ${s.grade === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>
      </div>
      <div class="field" id="staff-dept-field" ${sIsTeacher && !sIsClubTeacher ? '' : 'hidden'}>
        <label for="m-dept">담당 부서 <span class="req">*</span></label>
        <select id="m-dept" name="department" data-testid="staff-input-dept"><option value="">선택</option>${depts.map(d => `<option value="${escAttr(d)}" ${s.department === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select>
      </div>
      <div class="field" id="staff-teacher-grade-field" ${sIsTeacher && !sIsClubTeacher ? '' : 'hidden'}>
        <label for="m-teacher-grade">담당 학년 <small>(선택 · 비우면 부서 기준으로만 열람 · 조직도 학년 브랜치)</small></label>
        <select id="m-teacher-grade" name="teacher_grade" data-testid="staff-input-teacher-grade"><option value="">미배정</option>${grades.map(g => `<option value="${escAttr(g)}" ${s.grade === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>
      </div>
      <div class="field" id="staff-club-field" ${sIsTeacher ? '' : 'hidden'}>
        <label for="m-club">담당 동아리 <small id="staff-club-hint">${sIsClubTeacher ? '(필수 · 동아리 학생은 학년·부서와 무관하게 관리)' : '(선택 · 담당 동아리 학생도 함께 관리)'}</small></label>
        <select id="m-club" name="club" data-testid="staff-input-club"><option value="">선택</option>${clubOptions.map(c => `<option value="${escAttr(c)}" ${s.club === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
      </div>
      <div class="field">
        <label for="m-pin">PIN ${editing ? '<small>(변경할 때만 입력 · 비워두면 기존 PIN 유지)</small>' : '<span class="req">*</span>'}</label>
        <input id="m-pin" name="pin" type="password" inputmode="numeric" maxlength="8" placeholder="${editing ? '새 PIN (숫자 4~8자리)' : '숫자 4~8자리'}" autocomplete="new-password" data-testid="staff-input-pin">
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-action="modal-close" data-testid="staff-cancel">취소</button>
        <button type="submit" class="btn btn-primary" data-testid="staff-save">${editing ? '저장' : '추가'}</button>
      </div>
    </form>`);
  const nameEl = document.getElementById('m-name');
  if (nameEl) { try { nameEl.focus(); } catch (e) {} }
}

async function handleStaffSave(form) {
  const fd = new FormData(form);
  const role = String(fd.get('role') || '');
  const isLead = isLeadTeacherRole(role);
  const isTeach = isTeacherRole(role);
  const payload = {
    id: form.dataset.id || undefined,
    name: String(fd.get('name') || '').trim(),
    role,
    grade: isLead ? String(fd.get('grade') || '') : isTeach ? String(fd.get('teacher_grade') || '') : '',
    department: isTeach ? String(fd.get('department') || '') : '',
    club: isTeach ? String(fd.get('club') || '') : '',
    pin: String(fd.get('pin') || '').trim()
  };
  if (!payload.pin) delete payload.pin;
  if (!payload.name) { toast('이름을 입력해 주세요.', 'error'); return; }
  if (!findRoleDefExact(role)) { toast('직책이 올바르지 않습니다.', 'error'); return; }
  if (isLead && !payload.grade) { toast(`${role}은(는) 담당 학년을 선택해 주세요.`, 'error'); return; }
  if (isTeach && isClubTeacherRole(role) && !payload.club) { toast(`${role}은(는) 담당 동아리를 선택해 주세요.`, 'error'); return; }
  if (isTeach && !isClubTeacherRole(role) && !payload.department) { toast(`${role}은(는) 담당 부서를 선택해 주세요.`, 'error'); return; }
  if (isTeach && !isClubTeacherRole(role) && payload.grade && !state.org.grades.includes(payload.grade)) { toast('등록되지 않은 학년입니다.', 'error'); return; }
  if (payload.pin && !/^\d{4,8}$/.test(payload.pin)) { toast('PIN은 숫자 4~8자리로 입력해 주세요.', 'error'); return; }
  const btn = form.querySelector('button[type="submit"]');
  if (btn && btn.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = '저장 중…'; }
  try {
    const data = await Api.saveStaff(state.token, payload);
    applyDataPayload(data);
    const editing = !!form.dataset.id;
    closeModal();
    toast(editing ? `'${payload.name}' 구성원 정보를 저장했습니다.` : `'${payload.name}' 구성원을 추가했습니다.`, 'success');
    render();
  } catch (err) {
    if (btn) { btn.disabled = false; btn.textContent = form.dataset.id ? '저장' : '추가'; }
    handleApiError(err, '구성원 정보를 저장하지 못했습니다.');
  }
}

function handleStaffDelete(id) {
  const s = state.staff.find(x => x.id === id);
  if (!s) return;
  const info = staffScopeInfo(s);
  confirmAction('구성원 삭제', `'${s.name}' ${s.role}(${info.scope}) 구성원을 삭제할까요?`, async () => {
    try {
      const data = await Api.deleteStaff(state.token, id);
      applyDataPayload(data);
      toast(`'${s.name}' 구성원을 삭제했습니다.`, 'success');
      render();
    } catch (err) {
      handleApiError(err, '구성원을 삭제하지 못했습니다.');
    }
  }, '삭제');
}

/* ---------- 시트 연동 설정 ---------- */
function showResult(el, type, msg) {
  if (!el) return;
  el.hidden = false;
  el.className = `sheet-result ${type}`;
  el.textContent = msg;
}

function sheetSettingsModalHTML() {
  const mode = state.mode;
  return `
    <div class="modal-head"><h2>${icon('link', 18)} 시트 연동 설정</h2><button class="icon-btn" data-action="modal-close" aria-label="닫기">${icon('x', 18)}</button></div>
    <p class="modal-message">Google 스프레드시트에 연결된 Apps Script 웹 앱 URL(…/exec)을 입력하면 즉시 실제 구글 시트 연동 모드로 전환됩니다. 비워 두면 내장 데모 모드로 동작합니다.</p>
    <div class="field">
      <label for="m-sheet-url">Apps Script 웹 앱 URL</label>
      <input id="m-sheet-url" class="text-input" type="url" placeholder="https://script.google.com/macros/s/…/exec" value="${escAttr(sheetUrl())}" autocomplete="off" spellcheck="false" data-testid="sheet-modal-url">
    </div>
    <div class="sheet-actions" style="margin-top:10px">
      <button class="btn btn-outline btn-sm" data-action="sheet-test-modal" data-testid="sheet-modal-test">${icon('refresh', 14)} 연결 테스트</button>
      <button class="btn btn-primary btn-sm" data-action="sheet-save-modal" data-testid="sheet-modal-save">${icon('check', 14)} 저장하고 시트 모드로 전환</button>
      ${mode === 'sheet' ? `<button class="btn btn-ghost btn-sm" data-action="sheet-demo-modal" data-testid="sheet-modal-demo">데모 모드로 되돌리기</button>` : ''}
    </div>
    <div id="m-sheet-result" class="sheet-result" hidden style="margin-top:10px"></div>`;
}
function openSheetModal() {
  modalOpen(sheetSettingsModalHTML());
}

/* ---------- ?sheet=<Apps Script /exec URL> 원탭 연결 ----------
   URL로 넘어온 시트 주소가 유효할 때만 설정 모달을 열어 URL을 미리 채우고 연결 테스트를 자동 실행.
   조용히 저장·전환하지 않으며, 사용자가 '저장하고 시트 모드로 전환' 버튼을 한 번 눌러야 전환된다. */
let sheetLinkHandled = false;
function stripSheetQueryParam() {
  try {
    const params = new URLSearchParams(location.search || '');
    params.delete('sheet');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  } catch (e) {}
}
async function openSheetFromQueryLink() {
  if (sheetLinkHandled) return;
  let raw = '';
  try { raw = (new URLSearchParams(location.search || '').get('sheet') || '').trim(); } catch (e) { raw = ''; }
  if (!raw || !isValidSheetUrl(raw)) return; /* 없거나 유효하지 않은 URL은 무시(모달을 열지 않음) */
  sheetLinkHandled = true;
  /* 로그인된 서무가 아니면 기존 권한 규칙 유지 — 모달을 열지 않고 로그인 화면 이용을 안내 */
  if (state.token && state.me && !isAdmin(state.me)) {
    stripSheetQueryParam();
    toast('시트 연동 설정은 서무만 변경할 수 있습니다. 로그아웃 후 로그인 화면의 "시트 연동 설정"에서 변경해 주세요.', 'info');
    return;
  }
  const alreadySame = appMode() === 'sheet' && sheetUrl() === raw;
  openSheetModal();
  stripSheetQueryParam(); /* 새로고침 때 모달이 반복 팝업되지 않도록 주소창에서 sheet 파라미터만 제거(해시 유지) */
  const input = document.getElementById('m-sheet-url');
  if (input) input.value = raw;
  await handleSheetTest(true);
  if (alreadySame) {
    const resEl = document.getElementById('m-sheet-result');
    if (resEl && resEl.classList.contains('success')) resEl.textContent = '이미 이 시트와 연결되어 있습니다. 연결 상태도 정상입니다.';
  }
}

async function handleSheetTest(fromModal) {
  const input = document.getElementById(fromModal ? 'm-sheet-url' : 'sheet-url-input');
  const resultEl = document.getElementById(fromModal ? 'm-sheet-result' : 'sheet-test-result');
  const raw = (input && input.value ? input.value : '').trim();
  const url = raw || sheetUrl();
  if (!url) {
    if (appMode() === 'demo') { showResult(resultEl, 'info', 'URL을 입력하지 않아도 지금은 내장 데모 모드로 바로 체험할 수 있습니다. 구글 시트와 연결하려면 웹 앱 URL을 입력해 주세요.'); return; }
    showResult(resultEl, 'error', 'Apps Script 웹 앱 URL을 먼저 입력해 주세요.'); return;
  }
  if (!isValidSheetUrl(url)) {
    showResult(resultEl, 'error', 'URL 형식이 올바르지 않습니다. https://script.google.com/macros/s/…/exec 형식인지 확인해 주세요.');
    return;
  }
  showResult(resultEl, 'info', '연결을 확인하는 중…');
  try {
    const res = await Api.ping(url);
    showResult(resultEl, 'success', `연결 성공! ${res.service || 'org-hr-api'} 응답을 받았습니다. 이제 저장을 눌러 시트 모드로 전환하세요.`);
  } catch (err) {
    showResult(resultEl, 'error', `연결 실패: ${(err && err.message) || '응답이 없습니다.'} — 배포 설정의 접근 권한이 '모든 사용자(Anyone)'인지 확인해 주세요.`);
  }
}

function switchModeAndShowLogin(newUrl, message) {
  if (newUrl) localStorage.setItem(STORE_KEYS.sheetUrl, newUrl);
  else localStorage.removeItem(STORE_KEYS.sheetUrl);
  clearSession();
  clearGateSession(); /* 모드가 바뀌면 입장 비밀번호 검증 주체도 달라지므로 다시 잠금 */
  closeModal();
  history.replaceState(null, '', location.pathname + location.search);
  showGate();
  toast(message, 'success');
}

function handleSheetSave(fromModal) {
  const input = document.getElementById(fromModal ? 'm-sheet-url' : 'sheet-url-input');
  const resultEl = document.getElementById(fromModal ? 'm-sheet-result' : 'sheet-test-result');
  const raw = (input && input.value ? input.value : '').trim();
  if (!isValidSheetUrl(raw)) {
    showResult(resultEl, 'error', 'URL 형식이 올바르지 않습니다. https://script.google.com/macros/s/…/exec 형식의 Apps Script 웹 앱 URL을 입력해 주세요.');
    return;
  }
  switchModeAndShowLogin(raw, '구글 시트 연동 모드로 전환했습니다. 시트에 등록된 이름과 PIN으로 로그인해 주세요.');
}

function handleSheetDemo() {
  switchModeAndShowLogin('', '데모 모드로 되돌렸습니다.');
}

function handleDemoReset() {
  confirmAction('데모 데이터 초기화', '데모 모드에서 수정한 내용을 처음 샘플 데이터로 되돌릴까요? 되돌린 내용은 복구할 수 없습니다.', async () => {
    DemoStore.reset();
    if (appMode() === 'demo' && state.token) {
      try {
        const data = await Api.getData(state.token);
        applyDataPayload(data);
        toast('데모 데이터를 초기화했습니다.', 'success');
        render();
      } catch (err) {
        clearSession();
        history.replaceState(null, '', location.pathname + location.search);
        showLogin();
        toast('데모 데이터를 초기화했습니다. 다시 로그인해 주세요.', 'info');
      }
    } else {
      toast('데모 데이터를 초기화했습니다.', 'success');
    }
  }, '초기화');
}

/* =========================================================
   15-1. 출결 관리 (2026-12~ 주일·수요예배) · 출석률 · 교사 프로필
   ========================================================= */
function renderAttBadge(status) {
  const cls = ATT_STATUS_CLASS[status] || 'present';
  return `<span class="att-badge att-${cls}" data-status="${escAttr(status)}">${esc(status)}</span>`;
}

/* 주간·월간·분기·연간 본예배 출석률 카드 4장 (출석률 = 본예배 / 전체 기록) */
function renderRateCards(prefix, records, anchorYmd) {
  return `<div class="att-rate-cards" data-testid="${prefix}-rate-cards">
    ${ATT_PERIODS.map(p => {
      const r = attPeriodRange(p.id, anchorYmd);
      const st = attStats(records.filter(x => x.date >= r.start && x.date <= r.end));
      return `<div class="att-rate-card" data-testid="${prefix}-rate-${p.id}" data-total="${st.total}">
        <span class="att-rate-label">${p.label} <small>${esc(attPeriodLabel(p.id, anchorYmd))}</small></span>
        <b class="att-rate-value">${st.total ? fmtRate(st.mainRate) : '–'}</b>
        <small class="att-rate-sub">본예배 ${st.counts[ATT_MAIN_STATUS]} / 전체 ${st.total}건</small>
      </div>`;
    }).join('')}
  </div>`;
}

/* 5개 출결 상태별 건수·비율 분포 */
function renderAttDistribution(stats, prefix) {
  return `<ul class="att-dist" data-testid="${prefix}-distribution">
    ${ATT_STATUSES.map(st => {
      const c = stats.counts[st];
      const p = stats.pct[st];
      return `<li class="att-dist-row" data-testid="${prefix}-dist-${escAttr(st)}" data-count="${c}">
        <span class="att-dist-label">${esc(st)}</span>
        <span class="att-dist-bar"><i class="att-fill att-fill-${ATT_STATUS_CLASS[st]}" style="width:${attPctWidth(p)}"></i></span>
        <b class="att-dist-num">${c}건</b>
        <small class="att-dist-pct">${stats.total ? fmtRate(p) : '0%'}</small>
      </li>`;
    }).join('')}
  </ul>`;
}

/* 7개 사유별 계수(건수) 타일 — 비율이 아니라 건수로 집계 */
function renderReasonCounts(stats, prefix, heading) {
  return `<div class="att-reasons" data-testid="${prefix}-reason-counts">
    <div class="att-reasons-head">
      <h3>${esc(heading)}</h3>
      <span class="att-reason-total">총 <b data-testid="${prefix}-reason-total">${stats.reasonTotal}</b>건</span>
    </div>
    <div class="att-reason-grid">
      ${ATT_REASONS.map(r => `<div class="att-reason-tile ${stats.reasons[r] ? '' : 'zero'}" data-testid="${prefix}-reason-${escAttr(r)}" data-count="${stats.reasons[r]}">
        <span>${esc(r)}</span><b>${stats.reasons[r]}건</b>
      </div>`).join('')}
    </div>
  </div>`;
}

function renderAttPeriodTabs(prefix, key, period) {
  return `<div class="att-period-tabs" role="tablist" aria-label="출석률 기간 전환">
    ${ATT_PERIODS.map(p => `<button type="button" class="att-period-tab ${period === p.id ? 'active' : ''}" data-action="att-profile-period" data-key="${escAttr(key)}" data-period="${p.id}" role="tab" aria-selected="${period === p.id}" data-testid="${prefix}-period-${p.id}">${p.label}</button>`).join('')}
  </div>`;
}

/* ---------- 학생 프로필 카드 안의 출석 현황 ---------- */
function renderStudentAttendanceSection(student) {
  const anchor = attAnchorYmd();
  const recs = attRecordsByStudent(student.id);
  const recent = recs.slice(0, 8);
  const monthRange = attPeriodRange('month', anchor);
  const monthStats = attStats(recs.filter(r => r.date >= monthRange.start && r.date <= monthRange.end));
  const badge = `이번 달 ${monthStats.total ? fmtRate(monthStats.mainRate) : '–'}`;
  return profileAccSectionHtml(student.id, 'attendance', {
    sectionClass: 'att-profile-section',
    sectionTestid: 'student-attendance',
    titleHtml: `${icon('checkSquare', 17)} 출석 현황`,
    badge,
    bodyHtml: `<p class="profile-acc-desc">출석률 = 본예배 / 전체 기록 · 기준일 ${esc(anchor)} · ${esc(student.name)}</p>
    ${renderStudentServiceRates(recs, 'stu')}
    ${renderRateCards('stu', recs, anchor)}
    <div class="att-history" data-testid="student-att-history">
      <h3>최근 주일·수요 출결 내역 <span class="count-badge">${recs.length}</span></h3>
      ${recent.length ? `<ul class="att-history-list">${recent.map(r => `
        <li class="att-history-row" data-testid="stu-history-${escAttr(r.date)}-${escAttr(r.service_type)}">
          <span class="att-history-date">${esc(r.date)} <small>${esc(r.service_type)}</small></span>
          ${renderAttBadge(r.status)}
          <span class="att-history-reason">${r.status === ATT_MAIN_STATUS ? '' : esc(r.reason || '')}${r.memo ? `<small> · ${esc(r.memo)}</small>` : ''}</span>
        </li>`).join('')}</ul>` : `<p class="att-empty">아직 기록된 출결이 없습니다.</p>`}
    </div>`
  });
}

/* ---------- 학생 목록 상단 교사 프로필 배너 (담당 부서·학년 사유 계수 + 출석률) ---------- */
function renderTeacherBanner(staff) {
  const info = staffScopeInfo(staff);
  const scopeStudents = attStaffScopeStudents(staff);
  const recs = attScopeRecords(staff);   /* 기록 스냅샷 기준 — 중간 이동 학생의 과거 기록도 포함 */
  const st = attStats(recs);
  return `
  <section class="teacher-banner" data-testid="list-teacher-banner" data-staff-id="${escAttr(staff.id)}">
    <div class="teacher-banner-main">
      <div class="teacher-banner-text">
        <b>${esc(staff.name)} <span class="role-badge role-${roleClass(staff.role)}">${esc(staff.role)}</span> <span class="teacher-banner-scope">${esc(info.scope || '전체')}</span></b>
        <small>담당 학생 ${scopeStudents.length}명 · 전체 기간 본예배 출석률 <b data-testid="banner-rate">${st.total ? fmtRate(st.mainRate) : '–'}</b> (${st.counts[ATT_MAIN_STATUS]}/${st.total}건) · 사유 계수 총 <b data-testid="banner-reason-total">${st.reasonTotal}</b>건</small>
      </div>
      <a class="btn btn-outline btn-sm" href="#/staff/${encodeURIComponent(staff.id)}" data-testid="list-teacher-profile-link">${icon('org', 14)} 교사 프로필</a>
    </div>
    <div class="att-reason-grid compact" data-testid="list-teacher-reasons">
      ${ATT_REASONS.map(r => `<span class="att-reason-tile ${st.reasons[r] ? '' : 'zero'}" data-testid="banner-reason-${escAttr(r)}" data-count="${st.reasons[r]}"><span>${esc(r)}</span><b>${st.reasons[r]}건</b></span>`).join('')}
    </div>
  </section>`;
}

/* ---------- 출결 입력 화면 (#/attendance) ---------- */
function renderAttendanceView() {
  const me = state.me;
  const date = state.attDate || attDefaultSelection().date;
  const service = state.attService || attDefaultSelection().service_type;
  const baseVisible = state.students.filter(s => canViewStudent(me, s));
  const ag = state.attGrade || '', ad = state.attDept || '';
  /* 출결 학년·부서 필터 — 학년을 고르면 부서 목록이 그 학년 grade_departments로 좁혀진다 */
  const visible = baseVisible.filter(s => (!ag || s.grade === ag) && (!ad || s.department === ad));
  const chipInfo = attChipDates(date);
  const period = state.attPeriod || 'month';
  const range = attPeriodRange(period, date);
  const scopeStudents = attViewerScopeStudents();
  const scopeRecords = isManagerUp(me) ? state.attendance : attScopeRecords(me);
  const stats = attStats(scopeRecords.filter(r => r.date >= range.start && r.date <= range.end));
  const scopeTitle = isManagerUp(me) ? '전체 학생' : isLeadTeacherRole(me.role) ? `${me.grade} 담당` : isTeacherRole(me.role) ? `${me.grade ? `${me.grade} ` : ''}${me.department} 담당` : '';
  const savedCount = visible.filter(s => attFindRecord(s.id, date, service)).length;
  const showAttGrade = isManagerUp(me) || isTeacherRole(me.role);
  const showAttDept = isManagerUp(me) || isLeadTeacherRole(me.role);
  const attGradeSource = isManagerUp(me) ? state.org.grades : Array.from(new Set(baseVisible.map(s => s.grade)));
  const attDeptSource = isManagerUp(me) ? deptOptionsForGrade(ag, ad) : Array.from(new Set(baseVisible.map(s => s.department)));
  const attFilterBar = (showAttGrade || showAttDept) ? `
    <section class="att-filter-bar" data-testid="att-filter-bar">
      ${showAttGrade ? `<div class="att-filter-field"><label for="att-filter-grade">학년</label><select id="att-filter-grade" class="text-input select" data-testid="att-filter-grade" aria-label="출결 학년 필터"><option value="">전체 학년</option>${attGradeSource.map(g => `<option value="${escAttr(g)}" ${ag === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></div>` : ''}
      ${showAttDept ? `<div class="att-filter-field"><label for="att-filter-dept">부서</label><select id="att-filter-dept" class="text-input select" data-testid="att-filter-dept" aria-label="출결 부서 필터"><option value="">전체 부서</option>${attDeptSource.map(d => `<option value="${escAttr(d)}" ${ad === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select></div>` : ''}
      <span class="att-filter-count">${icon('students', 13)} 표시 <b data-testid="att-filter-count">${visible.length}</b>명${(ag || ad) ? ` / 전체 ${baseVisible.length}명` : ''}</span>
      ${(ag || ad) ? `<button type="button" class="btn btn-ghost btn-sm" data-action="att-filter-reset" data-testid="att-filter-reset">필터 초기화</button>` : ''}
    </section>` : '';

  /* 출결 화면 상단 바로가기는 학년 프로필만 — 부서별 프로필(1부~10부) 버튼은 두지 않는다.
     부서 출결은 교사별 프로필/학년 프로필의 교사 링크를 통해 확인한다. */
  const scopeLinks = [];
  if (isManagerUp(me)) {
    state.org.grades.forEach(g => { if (canViewGradeProfile(me, g)) scopeLinks.push({ type: 'grade', name: g }); });
  } else if (isLeadTeacherRole(me.role) && me.grade && canViewGradeProfile(me, me.grade)) {
    scopeLinks.push({ type: 'grade', name: me.grade });
  }

  const attPageSize = PAGE_SIZE_ATT;
  state.attPage = clampPage(state.attPage, visible.length, attPageSize);
  const pageStudents = visible.slice((state.attPage - 1) * attPageSize, state.attPage * attPageSize);
  const rows = pageStudents.map(s => {
    const rec = attFindRecord(s.id, date, service);
    return `
    <div class="att-row ${rec ? 'saved' : ''}" data-testid="att-row-${escAttr(s.id)}" data-student-id="${escAttr(s.id)}">
      <div class="att-row-who">
        <div class="att-row-name">
          <b>${esc(s.name)}</b>
          <span class="mini-badges"><span class="badge badge-grade">${esc(s.grade)}</span><span class="badge badge-dept">${esc(s.department)}</span></span>
        </div>
      </div>
      <div class="att-status-btns" role="group" aria-label="${escAttr(s.name)} 출결 상태 선택">
        ${ATT_STATUSES.map(st => `<button type="button" class="att-status-btn att-btn-${ATT_STATUS_CLASS[st]} ${rec && rec.status === st ? 'selected' : ''}" data-action="att-status" data-student-id="${escAttr(s.id)}" data-status="${escAttr(st)}" aria-pressed="${!!(rec && rec.status === st)}" data-testid="att-status-${escAttr(s.id)}-${escAttr(st)}">${esc(st)}</button>`).join('')}
      </div>
      <div class="att-row-state" data-testid="att-state-${escAttr(s.id)}">
        ${rec
          ? (rec.status === ATT_MAIN_STATUS
            ? `<span class="att-saved-chip present">${icon('check', 12)} 저장됨 · 본예배</span>`
            : `<span class="att-saved-chip ${ATT_STATUS_CLASS[rec.status]}">${icon('check', 12)} 저장됨 · ${esc(rec.reason || '사유 없음')}${rec.memo ? ` · ${esc(rec.memo)}` : ''}</span>`)
          : `<span class="att-unsaved-chip">미기록</span>`}
      </div>
    </div>`;
  }).join('');

  return `
  <div class="page att-page" data-testid="attendance-view">
    <div class="page-head">
      <div>
        <h1>주일 · 수요예배 출결</h1>
        <p>${esc(ATT_START_DATE)}부터의 주일·수요예배 출결을 기록합니다. <b>본예배</b>는 클릭 즉시 저장되고, 나머지 4개 상태는 사유·메모를 입력한 뒤 저장됩니다.</p>
      </div>
      <div class="stat-chips">
        <span class="stat-chip">${icon('students', 15)} 담당 학생 <b>${visible.length}</b>명</span>
        <span class="stat-chip">${icon('checkSquare', 15)} 기록 완료 <b data-testid="att-saved-count">${savedCount}</b> / ${visible.length}명</span>
      </div>
    </div>
    ${renderSectionSubtabs('attendance')}
    ${scopeLinks.length ? `<div class="att-scope-links" data-testid="att-scope-links">${scopeLinks.map(l => `<a class="att-scope-link" href="#/${l.type}/${encodeURIComponent(l.name)}" data-testid="att-scope-link-${l.type}-${escAttr(l.name)}">${icon(l.type === 'dept' ? 'org' : 'students', 13)} ${esc(l.name)} ${l.type === 'dept' ? '부서' : '학년'} 프로필</a>`).join('')}</div>` : ''}

    ${attFilterBar}
    <section class="att-picker" data-testid="att-picker">
      <div class="att-picker-row">
        <div class="field att-date-field">
          <label for="att-date-input">예배 날짜</label>
          <input type="date" id="att-date-input" class="text-input" value="${escAttr(date)}" min="${ATT_START_DATE}" data-testid="att-date-input">
        </div>
        <div class="att-service-field">
          <span class="field-label">예배 구분</span>
          <div class="att-service-toggle" role="group" aria-label="예배 구분">
            ${ATT_SERVICE_TYPES.map(t => `<button type="button" class="att-service-btn ${service === t ? 'active' : ''}" data-action="att-service" data-service="${t}" aria-pressed="${service === t}" data-testid="att-service-${t}">${t}예배</button>`).join('')}
          </div>
        </div>
        <div class="att-current-chip" data-testid="att-current-label">${icon('checkSquare', 14)} ${esc(date)} · ${esc(service)}예배</div>
      </div>
      <div class="att-chips-wrap">
        <span class="att-chips-label">${chipInfo.year}년 ${chipInfo.month}월 주일·수요일 빠른 선택</span>
        <div class="att-quick-chips" data-testid="att-quick-chips">
          ${chipInfo.dates.map(c => `<button type="button" class="att-chip ${c.date === date && c.service_type === service ? 'active' : ''}" data-action="att-chip" data-date="${c.date}" data-service="${c.service_type}" data-testid="att-chip-${c.date}-${c.service_type}">${Number(c.date.slice(5, 7))}/${Number(c.date.slice(8, 10))} (${c.service_type === '주일' ? '일' : '수'}) ${c.service_type}</button>`).join('')}
        </div>
      </div>
    </section>

    <section class="att-summary" data-testid="att-summary">
      <div class="att-summary-head">
        <div>
          <h2>출석률 요약 <span class="att-scope-chip" data-testid="att-scope-chip">${esc(scopeTitle)}</span></h2>
          <p>기준일 ${esc(date)} · ${esc(attPeriodLabel(period, date))} · 출석률 = 본예배 / 전체 기록</p>
        </div>
        <div class="att-rate-big" data-testid="att-summary-rate">
          <b>${stats.total ? fmtRate(stats.mainRate) : '–'}</b>
          <small>본예배 ${stats.counts[ATT_MAIN_STATUS]} / 전체 ${stats.total}건</small>
        </div>
      </div>
      <div class="att-period-tabs" role="tablist" aria-label="출석률 기간 전환">
        ${ATT_PERIODS.map(p => `<button type="button" class="att-period-tab ${period === p.id ? 'active' : ''}" data-action="att-period" data-period="${p.id}" role="tab" aria-selected="${period === p.id}" data-testid="att-period-${p.id}">${p.label}</button>`).join('')}
      </div>
      <div class="att-summary-body" data-testid="att-summary-body">${renderAttDistribution(stats, 'att-summary')}</div>
    </section>

    <section class="att-roster" data-testid="att-roster">
      <header class="att-roster-head">
        <h2>학생별 출결 <span class="att-roster-date" data-testid="att-roster-date">${esc(date)} · ${esc(service)}예배</span></h2>
        <span class="att-roster-hint">${icon('info', 13)} 본예배 = 즉시 저장 · 나머지 4개 = 사유 7종 + 메모</span>
      </header>
      <div class="att-rows">${rows || '<p class="att-empty">담당 범위 안에 학생이 없습니다.</p>'}</div>
      ${pagerHTML({ scope: 'att', total: visible.length, page: state.attPage, size: attPageSize, testid: 'att-pager', label: '출결 명단 페이지' })}
    </section>
  </div>`;
}

function openAttReasonModal(studentId, status) {
  const s = studentById(studentId);
  if (!s) return;
  const rec = attFindRecord(studentId, state.attDate, state.attService);
  const preReason = rec && rec.status === status && ATT_REASONS.includes(rec.reason) ? rec.reason : '';
  const preMemo = rec && rec.status === status ? (rec.memo || '') : '';
  state.attModal = { studentId, status, reason: preReason, memo: preMemo };
  modalOpen(`
    <div class="modal-head"><h2>출결 사유 · 메모</h2><button type="button" class="icon-btn" data-action="modal-close" aria-label="닫기">${icon('x', 18)}</button></div>
    <p class="modal-message"><b>${esc(s.name)}</b> · ${esc(state.attDate)} ${esc(state.attService)}예배 → ${renderAttBadge(status)}</p>
    <form class="modal-form" data-form="att-reason" data-testid="att-reason-form" novalidate>
      <div class="field">
        <label>사유 선택 <span class="req">*</span></label>
        <div class="att-reason-picks" role="group" aria-label="사유 선택">
          ${ATT_REASONS.map(r => `<button type="button" class="att-reason-pick ${preReason === r ? 'selected' : ''}" data-action="att-reason-pick" data-reason="${escAttr(r)}" aria-pressed="${preReason === r}" data-testid="att-reason-${escAttr(r)}">${esc(r)}</button>`).join('')}
        </div>
      </div>
      <div class="field">
        <label for="att-memo">메모 <small>(선택 입력 · 200자 이하)</small></label>
        <textarea id="att-memo" class="text-input att-memo" rows="2" maxlength="200" placeholder="예: 감기 몸살, 가족 행사 참석" data-testid="att-memo">${esc(preMemo)}</textarea>
      </div>
      <div class="login-error" id="att-reason-error" role="alert" hidden data-testid="att-reason-error"></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-action="modal-close" data-testid="att-reason-cancel">취소</button>
        <button type="submit" class="btn btn-primary" data-testid="att-reason-save">${icon('check', 15)} 저장</button>
      </div>
    </form>`);
}

function showAttReasonError(msg) {
  const el = document.getElementById('att-reason-error');
  if (!el) return;
  el.hidden = !msg;
  el.textContent = msg || '';
}

function pickAttReason(reason) {
  if (!state.attModal) return;
  state.attModal.reason = reason;
  document.querySelectorAll('.att-reason-pick').forEach(b => {
    const sel = b.dataset.reason === reason;
    b.classList.toggle('selected', sel);
    b.setAttribute('aria-pressed', String(sel));
  });
  showAttReasonError('');
}

async function saveAttendanceRecord(record) {
  if (state.attSaving) return null;
  state.attSaving = true;
  try {
    const res = await Api.saveAttendance(state.token, record);
    if (Array.isArray(res.attendance)) {
      state.attendance = res.attendance;
    } else if (res.record) {
      const i = state.attendance.findIndex(r => r.id === res.record.id);
      if (i >= 0) state.attendance[i] = res.record; else state.attendance.push(res.record);
    }
    invalidateAttIndex();
    return res.record || null;
  } catch (err) {
    handleApiError(err, '출결을 저장하지 못했습니다.');
    return null;
  } finally {
    state.attSaving = false;
  }
}

async function handleAttStatusClick(studentId, status) {
  const s = studentById(studentId);
  if (!s) return;
  if (status !== ATT_MAIN_STATUS) { openAttReasonModal(studentId, status); return; }
  const rec = await saveAttendanceRecord({ student_id: studentId, date: state.attDate, service_type: state.attService, status, reason: '', memo: '' });
  if (rec) {
    toast(`${s.name} — ${status}로 저장했습니다.`, 'success');
    render();
  }
}

async function handleAttReasonSave(form) {
  const m = state.attModal;
  if (!m) return;
  const memoEl = document.getElementById('att-memo');
  const memo = memoEl ? memoEl.value.trim() : '';
  showAttReasonError('');
  if (!ATT_REASONS.includes(m.reason)) { showAttReasonError('사유를 선택해 주세요. (병가·타지·가정행사·유약·학업·장결·선입교 중 하나)'); return; }
  if (memo.length > 200) { showAttReasonError('메모는 200자 이하로 입력해 주세요.'); return; }
  const btn = form.querySelector('button[type="submit"]');
  if (btn && btn.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = '저장 중…'; }
  const rec = await saveAttendanceRecord({ student_id: m.studentId, date: state.attDate, service_type: state.attService, status: m.status, reason: m.reason, memo });
  if (rec) {
    const s = studentById(m.studentId);
    state.attModal = null;
    closeModal();
    toast(`${s ? s.name + ' — ' : ''}${rec.status}(${rec.reason}) 저장했습니다.`, 'success');
    render();
  } else if (btn) {
    btn.disabled = false;
    btn.innerHTML = `${icon('check', 15)} 저장`;
  }
}

/* ---------- 교사 / 주교사 프로필 화면 (#/staff/{id}) — 사유별 계수 + 출석률 ---------- */
function renderStaffProfileView() {
  const target = state.staff.find(s => s.id === state.currentStaffId);
  const me = state.me;
  if (!target || !isStaffInViewerScope(me, target)) {
    return `<div class="page"><div class="empty-state"><b>조회 범위 밖입니다.</b><a class="btn btn-outline btn-sm" href="#/org">조직도로</a></div></div>`;
  }
  const info = staffScopeInfo(target);
  /* 학생 관련 항목(개인 담임 학생의 출석률·사유 계수·학생 목록)은 담당 교사에게만 표시.
     부장·총무·서무·과장·주교사는 그 직책이 관리·총괄하는 산하 데이터와 교사 프로필 목록을 보여 주는 인원 프로필로 연다. */
  if (!isTeacherRole(target.role)) {
    if (isLeadTeacherRole(target.role)) return renderLeadTeacherProfile(target, info);
    if (isManagerRole(target.role)) return renderManagerProfile(target, info);
    return renderStaffPersonProfile(target, info);
  }
  const scopeStudents = attStaffScopeStudents(target);
  const records = attScopeRecords(target);   /* 기록 스냅샷 기준 — 중간 이동 학생의 과거 기록 보존 */
  const anchor = attAnchorYmd();
  const key = `staff:${target.id}`;
  const period = state.attProfilePeriod[key] || 'month';
  const range = attPeriodRange(period, anchor);
  const stats = attStats(records.filter(r => r.date >= range.start && r.date <= range.end));
  const allStats = attStats(records);
  const scopeName = info.type === 'dept' ? target.department : info.type === 'grade' ? target.grade : '전체';
  const scopeKind = info.type === 'dept' ? '부서' : info.type === 'grade' ? '학년' : '';
  const periodLabel = attPeriodLabelOf(period);
  return `
  <div class="page att-scope-page" data-testid="staff-profile-view" data-staff-id="${escAttr(target.id)}">
    <div class="profile-topbar">
      <a class="back-link" href="#/org" data-testid="back-to-org">${icon('back', 16)} 조직도</a>
      <div class="profile-actions">
        ${weeklyReportJumpBtn(target, 'teacher')}
        <button type="button" class="btn btn-outline btn-sm" data-action="staff-to-students" data-id="${escAttr(target.id)}" data-testid="staff-students-btn">${icon('students', 15)} 담당 학생 목록</button>
      </div>
    </div>
    <article class="teacher-profile-card" data-testid="teacher-profile-card">
      <header class="teacher-profile-head">
        <div class="teacher-profile-title">
          <div class="profile-name-row">
            <h1 data-testid="staff-profile-name">${esc(target.name)}</h1>
            <span class="role-badge role-${roleClass(target.role)}">${esc(target.role)}</span>
            ${target.id === me.id ? '<span class="me-chip">나</span>' : ''}
          </div>
          <p class="profile-sub">${esc(info.scope)} · 담당 학생 ${scopeStudents.length}명</p>
        </div>
        <div class="att-rate-big"><b data-testid="tp-rate-overall">${allStats.total ? fmtRate(allStats.mainRate) : '–'}</b><small>전체 기간 본예배 ${allStats.counts[ATT_MAIN_STATUS]} / ${allStats.total}건</small></div>
      </header>
      <h3 class="att-sub-title">${esc(scopeName)} ${esc(scopeKind)} 출석률</h3>
      ${renderRateCards('tp', records, anchor)}
      ${renderAttPeriodTabs('tp', key, period)}
      <p class="att-period-caption">${periodLabel} · ${esc(attPeriodLabel(period, anchor))} · 출석률 = 본예배 / 전체 기록</p>
      <div class="att-panels">
        <div class="att-panel">
          <h3 class="att-panel-title">출결 분포 <small>${periodLabel}</small></h3>
          ${renderAttDistribution(stats, 'tp')}
        </div>
        <div class="att-panel">${renderReasonCounts(stats, 'tp', `사유별 계수 (${periodLabel})`)}</div>
      </div>
    </article>
  </div>`;
}

/* ---------- 인원 프로필 상단 카드 · 교사/학생 링크 카드 공용 헬퍼 ---------- */
function staffPersonPermList(target) {
  const perms = [];
  if (isAdmin(target)) perms.push('학년·부서 관리', '직책 관리', '조직 인원 관리', '조직 배치', '시트 연동', '보안 설정');
  if (isAdmin(target) || target.can_manage_rooms === true) perms.push('룸 관리');
  if (isAdmin(target) || target.can_manage_culture === true) perms.push('문화부 협조 관리');
  return perms;
}
function staffPersonCardHtml(target, info, noteHtml) {
  const me = state.me;
  const perms = staffPersonPermList(target);
  return `
    <article class="teacher-profile-card person-profile-card" data-testid="person-profile-card">
      <header class="teacher-profile-head">
        <div class="teacher-profile-title">
          <div class="profile-name-row">
            <h1 data-testid="staff-profile-name">${esc(target.name)}</h1>
            <span class="role-badge role-${roleClass(target.role)}">${esc(target.role)}</span>
            ${target.id === me.id ? '<span class="me-chip">나</span>' : ''}
          </div>
          <p class="profile-sub">${esc(info.scope || target.role)}</p>
        </div>
      </header>
      <dl class="profile-info-grid person-info-grid" data-testid="person-profile-info">
        ${infoItem('org', '직책', target.role)}
        ${infoItem('students', '담당 범위', info.scope || '-')}
        ${perms.length ? infoItem('shield', '메뉴 관리 권한', perms.join(' · ')) : ''}
      </dl>
      ${noteHtml ? `<p class="admin-note">${icon('info', 14)} ${noteHtml}</p>` : ''}
    </article>`;
}
function staffLinkCardHtml(m, testidPrefix) {
  const sAll = attStats(attScopeRecords(m));
  const isLead = isLeadTeacherRole(m.role);
  let scopeText;
  if (isClubOnlyStaff(m) && m.club) scopeText = `${m.club} 담당`;
  else if (isLead) scopeText = m.grade ? `${m.grade} 담당` : '학년 미지정';
  else if (m.department) scopeText = `${m.grade ? m.grade + ' · ' : ''}${m.department}`;
  else if (m.club) scopeText = `${m.club} 담당`;
  else scopeText = '담당 부서 미지정';
  return `<a class="att-staff-card" href="#/staff/${encodeURIComponent(m.id)}" data-testid="${escAttr(testidPrefix)}-${escAttr(m.name)}" data-staff-id="${escAttr(m.id)}">
    <span class="att-staff-card-body"><b>${esc(m.name)} <span class="role-badge role-${roleClass(m.role)}">${esc(m.role)}</span></b><small>${esc(scopeText)} · 담당 학생 ${targetScopeCount(m)}명 · 사유 계수 ${sAll.reasonTotal}건 · 본예배 출석률 ${sAll.total ? fmtRate(sAll.mainRate) : '–'}</small></span>
    ${icon('chevron', 16, 'chev')}
  </a>`;
}
function studentMiniCardHtml(s, testidPrefix, monthRange, month) {
  const recs = attRecordsByStudent(s.id).filter(r => r.date >= monthRange.start && r.date <= monthRange.end);
  const st = attStats(recs);
  const stage = stageMonthStatus(s.id, month).stage;
  return `<button type="button" class="att-mini-student" data-action="open-student" data-id="${escAttr(s.id)}" data-testid="${escAttr(testidPrefix)}-${escAttr(s.id)}">
    <span class="att-mini-student-body"><b>${esc(s.name)}</b><small>${esc(s.grade)} · ${esc(s.department)} · 성장 ${stage === null ? '미측정' : stage + '단계'}</small></span>
    <span class="att-mini-student-rate"><b>${st.total ? fmtRate(st.mainRate) : '–'}</b><small>본예배 ${st.counts[ATT_MAIN_STATUS]}/${st.total}</small></span>
    ${icon('chevron', 16, 'chev')}
  </button>`;
}

/* ---------- 주교사(tier 4) 인원 프로필 — 담당 학년 데이터 요약 · 산하 교사 프로필 · 학년 학생 목록 ---------- */
function renderLeadTeacherProfile(target, info) {
  const me = state.me;
  const grade = target.grade || '';
  const anchor = attAnchorYmd();
  const month = todayMonth();
  const monthRange = attPeriodRange('month', anchor);
  const students = grade ? state.students.filter(s => s.grade === grade) : [];
  const records = grade ? state.attendance.filter(r => attRecordGrade(r) === grade) : [];
  const monthStats = attStats(records.filter(r => r.date >= monthRange.start && r.date <= monthRange.end));
  const stages = students.map(s => stageMonthStatus(s.id, month).stage).filter(v => v !== null);
  const avgStage = stages.length ? Math.round((stages.reduce((a, b) => a + b, 0) / stages.length) * 10) / 10 : null;
  const maxStage = stages.length ? Math.max.apply(null, stages) : null;
  const staffList = grade ? state.staff.filter(m => (isLeadTeacherRole(m.role) || isTeacherRole(m.role)) && m.grade === grade && !isClubOnlyStaff(m) && isStaffInViewerScope(me, m)).sort(sortStaff) : [];
  const reasonText = monthStats.reasonTotal
    ? ATT_REASONS.map(r => ({ r, n: monthStats.reasons[r] })).filter(x => x.n > 0).sort((a, b) => b.n - a.n).map(x => `${x.r} ${x.n}`).join(' · ')
    : '사유 없음';
  const gradeBlock = grade ? `
    <section class="lead-grade-section" data-testid="lead-grade-section" data-grade="${escAttr(grade)}">
      <header class="lead-section-head">
        <div><h2>${icon('students', 17)} ${esc(grade)} 학년 데이터 요약</h2><p>${esc(target.name)} 주교사가 관리하는 ${esc(grade)} 학생·출석·성장 현황 · 이번 달(${esc(attPeriodLabel('month', anchor))}) 기준</p></div>
        <a class="btn btn-outline btn-sm" href="#/grade/${encodeURIComponent(grade)}" data-testid="lead-grade-link">${icon('org', 14)} 학년 상세 보기</a>
      </header>
      <div class="lead-kpi-grid">
        <div class="lead-kpi" data-testid="lead-grade-students"><small>소속 학생</small><b>${students.length}명</b><span>${esc(grade)} 전체 부서</span></div>
        <div class="lead-kpi" data-testid="lead-grade-att-month"><small>이번 달 출석률</small><b>${monthStats.total ? fmtRate(monthStats.mainRate) : '–'}</b><span>본예배 ${monthStats.counts[ATT_MAIN_STATUS]} / 전체 ${monthStats.total}건</span></div>
        <div class="lead-kpi" data-testid="lead-grade-reasons"><small>이번 달 사유 계수</small><b>${monthStats.reasonTotal}건</b><span>${esc(reasonText)}</span></div>
        <div class="lead-kpi" data-testid="lead-grade-stages"><small>성장 단계 (${esc(monthLabel(month))})</small><b>${avgStage === null ? '미측정' : `평균 ${avgStage}단계`}</b><span>${stages.length ? `측정 ${stages.length}명 · 최고 ${maxStage}단계` : '체크 기록 없음'}</span></div>
      </div>
      <div class="att-panels">
        <div class="att-panel"><h3 class="att-panel-title">출결 분포 <small>이번 달</small></h3>${renderAttDistribution(monthStats, 'lead')}</div>
        <div class="att-panel">${renderReasonCounts(monthStats, 'lead', '이번 달 사유별 계수')}</div>
      </div>
    </section>
    <section class="scope-staff-section lead-staff-section" data-testid="lead-staff-section">
      <h2>${esc(grade)} 산하 교사 프로필 <span class="count-badge" data-testid="lead-staff-count">${staffList.length}명</span></h2>
      ${staffList.length ? `<div class="scope-staff-cards">${staffList.map(m => staffLinkCardHtml(m, 'lead-staff-link')).join('')}</div>` : '<p class="att-empty">배정된 교사가 없습니다.</p>'}
    </section>
    <section class="att-profile-students lead-students-section" data-testid="lead-students">
      <h3>${esc(grade)} 학생 <small>이번 달 출석률 · 성장 단계 · ${esc(attPeriodLabel('month', anchor))}</small></h3>
      <div class="att-mini-students">
        ${students.length ? students.map(s => studentMiniCardHtml(s, 'lead-student', monthRange, month)).join('') : '<p class="att-empty">소속 학생이 없습니다.</p>'}
      </div>
    </section>` : `
    <section class="lead-grade-section" data-testid="lead-grade-section">
      <p class="att-empty">담당 학년이 지정되지 않았습니다. 관리 → 인원 관리에서 담당 학년을 지정해 주세요.</p>
    </section>`;
  return `
  <div class="page att-scope-page staff-person-page" data-testid="staff-profile-view" data-staff-id="${escAttr(target.id)}">
    <div class="profile-topbar">
      <a class="back-link" href="#/org" data-testid="back-to-org">${icon('back', 16)} 조직도</a>
      <div class="profile-actions">
        ${weeklyReportJumpBtn(target, 'grade')}
        <span class="group-badge internal">인원 프로필</span>
      </div>
    </div>
    ${staffPersonCardHtml(target, info, `${esc(info.scope || target.role)} 주교사 — 담당 학년의 데이터·교사 프로필·학생 목록을 아래에서 확인할 수 있습니다.`)}
    ${gradeBlock}
  </div>`;
}

/* ---------- 주교사 이상(부장·총무·서무·과장, tier<=3) 인원 프로필 — 전 학년 데이터 요약 · 각 부서·동아리 교사 프로필 ---------- */
function isClubBranchStaffForProfile(m) {
  return isTeacherRole(m.role) && (isClubOnlyStaff(m) || m.department === '동아리부');
}
function renderManagerProfile(target, info) {
  const me = state.me;
  const anchor = attAnchorYmd();
  const month = todayMonth();
  const monthRange = attPeriodRange('month', anchor);
  const grades = state.org.grades.slice();
  state.students.forEach(s => { if (s.grade && !grades.includes(s.grade)) grades.push(s.grade); });
  state.staff.forEach(m => { if (m.grade && !grades.includes(m.grade) && (isLeadTeacherRole(m.role) || isTeacherRole(m.role))) grades.push(m.grade); });
  const gradeCards = grades.map(g => {
    const students = state.students.filter(s => s.grade === g);
    const records = state.attendance.filter(r => attRecordGrade(r) === g);
    const monthStats = attStats(records.filter(r => r.date >= monthRange.start && r.date <= monthRange.end));
    const stages = students.map(s => stageMonthStatus(s.id, month).stage).filter(v => v !== null);
    const avgStage = stages.length ? Math.round((stages.reduce((a, b) => a + b, 0) / stages.length) * 10) / 10 : null;
    const leads = state.staff.filter(m => isLeadTeacherRole(m.role) && m.grade === g).sort(sortStaff);
    const teachers = state.staff.filter(m => isTeacherRole(m.role) && m.grade === g && !isClubBranchStaffForProfile(m)).sort(sortStaff);
    const leadHtml = leads.length
      ? leads.map(m => `<a class="mgr-lead-link" href="#/staff/${encodeURIComponent(m.id)}" data-testid="mgr-grade-lead-${escAttr(g)}-${escAttr(m.name)}">${esc(m.name)}${m.id === me.id ? ' <span class="me-chip">나</span>' : ''}</a>`).join(', ')
      : '<span class="mgr-none">주교사 미지정</span>';
    return `<article class="mgr-grade-card" data-testid="mgr-grade-card-${escAttr(g)}" data-grade="${escAttr(g)}">
      <header class="mgr-grade-head"><b class="mgr-grade-name">${esc(g)}</b><a class="btn btn-ghost btn-sm" href="#/grade/${encodeURIComponent(g)}" data-testid="mgr-grade-link-${escAttr(g)}">학년 상세 ${icon('chevron', 14)}</a></header>
      <dl class="mgr-grade-stats">
        <div><dt>학생</dt><dd data-testid="mgr-grade-students-${escAttr(g)}">${students.length}명</dd></div>
        <div><dt>주교사</dt><dd data-testid="mgr-grade-leads-${escAttr(g)}">${leadHtml}</dd></div>
        <div><dt>이번 달 출석률</dt><dd data-testid="mgr-grade-rate-${escAttr(g)}">${monthStats.total ? fmtRate(monthStats.mainRate) : '–'} <small>본예배 ${monthStats.counts[ATT_MAIN_STATUS]}/${monthStats.total}건</small></dd></div>
        <div><dt>이번 달 사유</dt><dd data-testid="mgr-grade-reasons-${escAttr(g)}">${monthStats.reasonTotal}건</dd></div>
        <div><dt>성장 단계</dt><dd data-testid="mgr-grade-stages-${escAttr(g)}">${avgStage === null ? '미측정' : `평균 ${avgStage}단계`}</dd></div>
        <div><dt>담당 교사</dt><dd data-testid="mgr-grade-teachers-${escAttr(g)}">${teachers.length}명</dd></div>
      </dl>
    </article>`;
  }).join('');
  const clubStaff = state.staff.filter(m => isClubBranchStaffForProfile(m)).sort(sortStaff);
  const gradeGroups = grades.map(g => {
    const list = state.staff.filter(m => (isLeadTeacherRole(m.role) || (isTeacherRole(m.role) && !isClubBranchStaffForProfile(m))) && m.grade === g).sort(sortStaff);
    return `<div class="mgr-grade-staff-group" data-testid="mgr-grade-staff-${escAttr(g)}">
      <h3>${esc(g)} 주교사 · 부서 교사 <span class="count-badge">${list.length}명</span></h3>
      ${list.length ? `<div class="scope-staff-cards">${list.map(m => staffLinkCardHtml(m, 'mgr-staff-link')).join('')}</div>` : '<p class="att-empty">배정된 교사가 없습니다.</p>'}
    </div>`;
  }).join('');
  const unassigned = state.staff.filter(m => (isLeadTeacherRole(m.role) || isTeacherRole(m.role)) && !m.grade && !isClubBranchStaffForProfile(m)).sort(sortStaff);
  const unassignedGroup = unassigned.length ? `<div class="mgr-grade-staff-group" data-testid="mgr-grade-staff-unassigned">
      <h3>학년 미배정 교사 <span class="count-badge">${unassigned.length}명</span></h3>
      <div class="scope-staff-cards">${unassigned.map(m => staffLinkCardHtml(m, 'mgr-staff-link')).join('')}</div>
    </div>` : '';
  const teacherCount = state.staff.filter(m => isLeadTeacherRole(m.role) || isTeacherRole(m.role)).length;
  return `
  <div class="page att-scope-page staff-person-page" data-testid="staff-profile-view" data-staff-id="${escAttr(target.id)}">
    <div class="profile-topbar">
      <a class="back-link" href="#/org" data-testid="back-to-org">${icon('back', 16)} 조직도</a>
      <span class="group-badge internal">인원 프로필</span>
    </div>
    ${staffPersonCardHtml(target, info, `${esc(info.scope || target.role)} ${esc(target.role)} — 전 학년 데이터와 각 부서·동아리 교사 프로필을 아래에서 확인할 수 있습니다.`)}
    <section class="mgr-grades-section" data-testid="mgr-grades-section">
      <header class="lead-section-head">
        <div><h2>${icon('students', 17)} 전 학년 데이터 요약</h2><p>학년별 학생 수 · 주교사 · 이번 달 출석률 · 성장 단계 · 이번 달(${esc(attPeriodLabel('month', anchor))}) 기준</p></div>
        <span class="att-scope-chip" data-testid="mgr-grades-count">전체 ${grades.length}개 학년</span>
      </header>
      <div class="mgr-grade-grid">${gradeCards}</div>
    </section>
    <section class="scope-staff-section mgr-staff-section" data-testid="mgr-staff-section">
      <header class="lead-section-head">
        <div><h2>${icon('org', 17)} 각 부서 교사 · 동아리 교사 프로필</h2><p>동아리부와 학년별 주교사·부서 교사 — 카드를 누르면 해당 교사 프로필로 이동합니다.</p></div>
        <span class="att-scope-chip" data-testid="mgr-staff-count">교사 ${teacherCount}명</span>
      </header>
      <div class="mgr-club-block" data-testid="mgr-club-section">
        <h3>${icon('club', 16)} 동아리부 · 동아리 교사 <span class="count-badge" data-testid="mgr-club-count">${clubStaff.length}명</span></h3>
        ${clubStaff.length ? `<div class="scope-staff-cards">${clubStaff.map(m => staffLinkCardHtml(m, 'mgr-club-staff-link')).join('')}</div>` : '<p class="att-empty">등록된 동아리 교사가 없습니다.</p>'}
      </div>
      <div class="mgr-grade-staff-groups">${gradeGroups}${unassignedGroup}</div>
    </section>
  </div>`;
}

/* ---------- 관리자(부장·총무·서무·과장)·주교사용 인원 프로필 — 아이들(학생) 항목 제외 ---------- */
function renderStaffPersonProfile(target, info) {
  return `
  <div class="page att-scope-page staff-person-page" data-testid="staff-profile-view" data-staff-id="${escAttr(target.id)}">
    <div class="profile-topbar">
      <a class="back-link" href="#/org" data-testid="back-to-org">${icon('back', 16)} 조직도</a>
      <span class="group-badge internal">인원 프로필</span>
    </div>
    ${staffPersonCardHtml(target, info, '이 화면은 인원 정보만 보여 줍니다.')}
  </div>`;
}

/* ---------- 학년 / 부서 프로필 화면 (#/grade/{name} · #/dept/{name}) ---------- */
function renderScopeProfileView(type, name) {
  const isDept = type === 'dept';
  const me = state.me;
  const allowed = isDept ? canViewDeptProfile(me, name) : canViewGradeProfile(me, name);
  if (!allowed) {
    return `<div class="page"><div class="empty-state"><b>조회 범위 밖입니다.</b><a class="btn btn-outline btn-sm" href="#/org">조직도로</a></div></div>`;
  }
  const prefix = isDept ? 'dept' : 'grade';
  const students = state.students.filter(s => (isDept ? s.department : s.grade) === name);
  /* 기록 스냅샷 기준 집계 — 학기 중 다른 부서·학년으로 이동한 학생의 과거 기록도 이 부서·학년 통계에 유지 */
  const records = isDept ? state.attendance.filter(r => attRecordDept(r) === name) : state.attendance.filter(r => attRecordGrade(r) === name);
  const anchor = attAnchorYmd();
  const key = `${type}:${name}`;
  const period = state.attProfilePeriod[key] || 'month';
  const range = attPeriodRange(period, anchor);
  const stats = attStats(records.filter(r => r.date >= range.start && r.date <= range.end));
  const allStats = attStats(records);
  const staffList = state.staff.filter(m => (isDept ? (isTeacherRole(m.role) && m.department === name) : ((isLeadTeacherRole(m.role) || isTeacherRole(m.role)) && m.grade === name)) && isStaffInViewerScope(me, m)).sort(sortStaff);
  const periodLabel = attPeriodLabelOf(period);
  const monthRange = attPeriodRange('month', anchor);
  return `
  <div class="page att-scope-page" data-testid="${prefix}-profile-view" data-scope-name="${escAttr(name)}">
    <div class="profile-topbar">
      <a class="back-link" href="#/org" data-testid="back-to-org">${icon('back', 16)} 조직도</a>
      <span class="group-badge ${isDept ? 'external' : 'internal'}">${isDept ? '부서 프로필' : '학년 프로필'}</span>
    </div>
    <article class="scope-profile-card">
      <header class="scope-profile-head">
        <span class="scope-profile-icon">${icon(isDept ? 'org' : 'students', 24)}</span>
        <div class="scope-profile-title">
          <h1 data-testid="${prefix}-profile-name">${esc(name)}</h1>
          <p>${isDept ? '부서' : '학년'} · 학생 ${students.length}명 · 담당 ${staffList.length ? staffList.map(s => esc(s.name) + ' ' + esc(s.role)).join(', ') : '미지정'}</p>
        </div>
        <div class="att-rate-big"><b data-testid="${prefix}-rate-overall">${allStats.total ? fmtRate(allStats.mainRate) : '–'}</b><small>전체 기간 본예배 ${allStats.counts[ATT_MAIN_STATUS]} / ${allStats.total}건</small></div>
      </header>
      ${renderRateCards(prefix, records, anchor)}
      ${renderAttPeriodTabs(prefix, key, period)}
      <p class="att-period-caption">${periodLabel} · ${esc(attPeriodLabel(period, anchor))} · 출석률 = 본예배 / 전체 기록</p>
      <div class="att-panels">
        <div class="att-panel">
          <h3 class="att-panel-title">출결 분포 <small>${periodLabel}</small></h3>
          ${renderAttDistribution(stats, prefix)}
        </div>
        <div class="att-panel">${renderReasonCounts(stats, prefix, `사유별 계수 (${periodLabel})`)}</div>
      </div>
    </article>
    ${staffList.length ? `<section class="scope-staff-section" data-testid="${prefix}-staff-section">
      <h2>${isDept ? '부서 담당 교사' : '학년 주교사 · 담당 교사'} 프로필</h2>
      <div class="scope-staff-cards">
        ${staffList.map(m => {
          const sInfo = staffScopeInfo(m);
          const sRecords = attScopeRecords(m);
          const sAll = attStats(sRecords);
          return `<a class="att-staff-card" href="#/staff/${encodeURIComponent(m.id)}" data-testid="${prefix}-staff-link-${escAttr(m.name)}">
            <span class="att-staff-card-body"><b>${esc(m.name)} <span class="role-badge role-${roleClass(m.role)}">${esc(m.role)}</span></b><small>${esc(sInfo.scope)} · 사유 계수 ${sAll.reasonTotal}건 · 본예배 출석률 ${sAll.total ? fmtRate(sAll.mainRate) : '–'}</small></span>
            ${icon('chevron', 16, 'chev')}
          </a>`;
        }).join('')}
      </div>
    </section>` : ''}
    <section class="att-profile-students" data-testid="${prefix}-students">
      <h3>학생별 출석 <small>이번 달 기준 · ${esc(attPeriodLabel('month', anchor))}</small></h3>
      <div class="att-mini-students">
        ${students.map(s => {
          const recs = attRecordsByStudent(s.id).filter(r => r.date >= monthRange.start && r.date <= monthRange.end);
          const st = attStats(recs);
          const rec = attFindRecord(s.id, state.attDate || attDefaultSelection().date, state.attService || attDefaultSelection().service_type);
          return `<button type="button" class="att-mini-student" data-action="open-student" data-id="${escAttr(s.id)}" data-testid="${prefix}-student-${escAttr(s.id)}">
            <span class="att-mini-student-body"><b>${esc(s.name)}</b><small>${esc(s.grade)} · ${esc(s.department)}</small></span>
            <span class="att-mini-student-rate"><b>${st.total ? fmtRate(st.mainRate) : '–'}</b><small>본예배 ${st.counts[ATT_MAIN_STATUS]}/${st.total}</small></span>
            ${rec ? renderAttBadge(rec.status) : '<span class="att-unsaved-chip">미기록</span>'}
          </button>`;
        }).join('') || '<p class="att-empty">소속 학생이 없습니다.</p>'}
      </div>
    </section>
  </div>`;
}

/* =========================================================
   15-2. 학생 회비 관리 (#/dues) · 월 10,000원
   ========================================================= */
function duesStatusBadge(status) {
  const cls = DUES_STATUS_CLASS[status] || 'unpaid';
  return `<span class="dues-badge dues-${cls}" data-status="${escAttr(status)}">${esc(status)}</span>`;
}

/* 학생 프로필 카드 안의 회비 납부 내역 요약 */
function renderStudentDuesSection(student) {
  const recs = duesRecordsByStudent(student.id);
  const curMonth = duesDefaultMonth();
  const cur = duesRecordFor(student.id, curMonth);
  const curStatus = cur ? cur.status : '미납';
  const sum = duesStudentSummaryFor(student, state.dues, curMonth);
  const rateText = sum.rate === null ? '-' : `${sum.rate}%`;
  const badge = `${cur ? `${curStatus}${cur.amount ? ' · ' + fmtWon(cur.amount) : ''}` : curStatus} · 납부율 ${rateText}`;
  return profileAccSectionHtml(student.id, 'dues', {
    sectionClass: 'dues-profile-section',
    sectionTestid: 'student-dues',
    titleHtml: `${icon('wallet', 17)} 회비 납부 내역`,
    badge,
    bodyHtml: `<p class="profile-acc-desc">월 회비 ${fmtWon(DUES_DEFAULT_AMOUNT)} · ${esc(monthLabel(curMonth))} ${esc(curStatus)} · ${esc(student.name)}<br><span class="dues-profile-rate" data-testid="student-dues-rate-summary">총 <b>${sum.paidCount}회</b> 완납 / ${sum.targetCount}개월 대상 · 납부율 <b>${esc(rateText)}</b> · 누적 <b>${fmtWon(sum.collected)}</b></span></p>
    ${recs.length ? `<ul class="dues-profile-list">${recs.map(r => `
      <li class="dues-profile-row" data-testid="student-dues-row-${escAttr(r.month)}">
        <span class="dues-profile-month">${esc(monthLabel(r.month))}</span>
        ${duesStatusBadge(r.status)}
        <b class="dues-profile-amount">${fmtWon(r.amount)}</b>
        <span class="dues-profile-meta">${r.paid_date ? `납부일 ${esc(r.paid_date)}` : ''}${r.memo ? `${r.paid_date ? ' · ' : ''}${esc(r.memo)}` : ''}</span>
      </li>`).join('')}</ul>` : `<p class="att-empty">아직 기록된 회비 납부 내역이 없습니다.</p>`}`
  });
}

function duesBreakdownRowsHTML(prefix, names, students, month) {
  if (!names.length) return '<p class="att-empty">표시할 항목이 없습니다.</p>';
  return names.map(name => {
    const list = students.filter(s => (prefix === 'dept' ? s.department : s.grade) === name);
    if (!list.length) return '';
    const sm = duesSummaryFor(list, state.dues, month);
    return `<div class="dues-breakdown-row" data-testid="dues-${prefix}-row-${escAttr(name)}">
      <span class="dues-breakdown-name">${esc(name)} <small>${list.length}명</small></span>
      <span class="dues-breakdown-stat"><b>${sm.paidCount}</b>/${list.length} 완납</span>
      <span class="dues-breakdown-stat collected"><b>${fmtWon(sm.collected)}</b></span>
      <span class="dues-breakdown-stat unpaid">미납 <b>${sm.unpaidCount}</b>명</span>
    </div>`;
  }).join('');
}

function renderDuesView() {
  const me = state.me;
  const month = state.duesMonth || duesDefaultMonth();
  const baseStudents = state.students.filter(s => canViewStudent(me, s));
  const dg = state.duesGrade || '', dd = state.duesDept || '';
  /* 회비 학년·부서 필터 — 학년을 고르면 부서 목록이 그 학년 grade_departments로 좁혀진다 */
  const students = baseStudents.filter(s => (!dg || s.grade === dg) && (!dd || s.department === dd));
  const summary = duesSummaryFor(students, state.dues, month);
  const yearSummary = duesYearSummaryFor(students, state.dues, month);
  const monthNum = Number(String(month).slice(5, 7));
  const duesYearBar = `
    <section class="dues-year-bar" data-testid="dues-year-bar" aria-label="${escAttr(yearSummary.year)}년 기준 회비 요약">
      <div class="dues-year-bar-row">
        <span class="dues-year-head">
          <span class="dues-year-chip" data-testid="dues-year-label">${esc(yearSummary.year)}년 기준</span>
          <span class="dues-year-item total" data-testid="dues-year-total">총액 <b>${fmtWon(yearSummary.total)}</b></span>
        </span>
        <span class="dues-year-rates">
          <span class="dues-year-item rate" data-testid="dues-year-rate" title="연간 대상 ${yearSummary.targetSlots}명·월 중 완납 ${yearSummary.paidSlots}명·월 (면제 제외)">연 납부율 <b>${yearSummary.rate}%</b></span>
          <span class="dues-year-sep" aria-hidden="true">/</span>
          <span class="dues-year-item month" data-testid="dues-month-rate">${monthNum}월 납부율 <b>${yearSummary.monthRate}%</b> <small>(${yearSummary.monthPaid}/${yearSummary.monthTarget}명)</small></span>
        </span>
      </div>
      <div class="dues-year-track" role="progressbar" aria-label="${escAttr(yearSummary.year)}년 연간 납부율" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${yearSummary.rate}" data-testid="dues-year-track"><i class="dues-year-fill" data-testid="dues-year-fill" style="width:${yearSummary.rate}%"></i></div>
    </section>`;
  const deptNames = state.org.departments.filter(d => students.some(s => s.department === d));
  students.forEach(s => { if (s.department && !deptNames.includes(s.department)) deptNames.push(s.department); });
  const gradeNames = state.org.grades.filter(g => students.some(s => s.grade === g));
  students.forEach(s => { if (s.grade && !gradeNames.includes(s.grade)) gradeNames.push(s.grade); });
  const scopeTitle = isManagerUp(me) ? '전체 학생' : isLeadTeacherRole(me.role) ? `${me.grade} 담당` : isTeacherRole(me.role) ? `${me.grade ? `${me.grade} ` : ''}${me.department} 담당` : '';
  const showDuesGrade = isManagerUp(me) || isTeacherRole(me.role);
  const showDuesDept = isManagerUp(me) || isLeadTeacherRole(me.role);
  const duesGradeSource = isManagerUp(me) ? state.org.grades : Array.from(new Set(baseStudents.map(s => s.grade)));
  const duesDeptSource = isManagerUp(me) ? deptOptionsForGrade(dg, dd) : Array.from(new Set(baseStudents.map(s => s.department)));
  const duesFilterBar = (showDuesGrade || showDuesDept) ? `
    <section class="dues-filter-bar" data-testid="dues-filter-bar">
      ${showDuesGrade ? `<div class="att-filter-field"><label for="dues-filter-grade">학년</label><select id="dues-filter-grade" class="text-input select" data-testid="dues-filter-grade" aria-label="회비 학년 필터"><option value="">전체 학년</option>${duesGradeSource.map(g => `<option value="${escAttr(g)}" ${dg === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></div>` : ''}
      ${showDuesDept ? `<div class="att-filter-field"><label for="dues-filter-dept">부서</label><select id="dues-filter-dept" class="text-input select" data-testid="dues-filter-dept" aria-label="회비 부서 필터"><option value="">전체 부서</option>${duesDeptSource.map(d => `<option value="${escAttr(d)}" ${dd === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select></div>` : ''}
      <span class="att-filter-count">${icon('students', 13)} 표시 <b data-testid="dues-filter-count">${students.length}</b>명${(dg || dd) ? ` / 전체 ${baseStudents.length}명` : ''}</span>
      ${(dg || dd) ? `<button type="button" class="btn btn-ghost btn-sm" data-action="dues-filter-reset" data-testid="dues-filter-reset">필터 초기화</button>` : ''}
    </section>` : '';
  const canPrev = month > DUES_START_MONTH;
  const duesPageSize = PAGE_SIZE_DUES;
  state.duesPage = clampPage(state.duesPage, students.length, duesPageSize);
  const duesPageStudents = students.slice((state.duesPage - 1) * duesPageSize, state.duesPage * duesPageSize);
  const rows = duesPageStudents.map(s => {
    const rec = duesRecordFor(s.id, month);
    const status = rec ? rec.status : '미납';
    const amount = rec ? Number(rec.amount) || 0 : DUES_DEFAULT_AMOUNT;
    return `
    <div class="dues-row" data-testid="dues-row-${escAttr(s.id)}" data-status="${escAttr(status)}">
      <div class="dues-row-who">
        <div class="dues-row-name">
          <b>${esc(s.name)}</b>
          <span class="mini-badges"><span class="badge badge-grade">${esc(s.grade)}</span><span class="badge badge-dept">${esc(s.department)}</span></span>
        </div>
      </div>
      <div class="dues-status-btns" role="group" aria-label="${escAttr(s.name)} 납부 상태">
        ${DUES_STATUSES.map(st => `<button type="button" class="dues-status-btn dues-btn-${DUES_STATUS_CLASS[st]} ${rec && rec.status === st ? 'selected' : ''}" data-action="dues-status" data-student-id="${escAttr(s.id)}" data-status="${escAttr(st)}" aria-pressed="${!!(rec && rec.status === st)}" data-testid="dues-status-${escAttr(s.id)}-${escAttr(st)}">${esc(st)}</button>`).join('')}
      </div>
      <div class="dues-row-info" data-testid="dues-info-${escAttr(s.id)}">
        <b class="dues-row-amount">${fmtWon(amount)}</b>
        <small>${rec && rec.paid_date ? `납부일 ${esc(rec.paid_date)}` : (rec && rec.memo ? esc(rec.memo) : '납부 기록 없음')}${rec && rec.paid_date && rec.memo ? ` · ${esc(rec.memo)}` : ''}</small>
        <button type="button" class="icon-btn sm" data-action="dues-detail" data-student-id="${escAttr(s.id)}" title="금액 · 납부일 · 메모 상세 입력" aria-label="${escAttr(s.name)} 회비 상세" data-testid="dues-detail-${escAttr(s.id)}">${icon('edit', 15)}</button>
      </div>
    </div>`;
  }).join('');

  return `
  <div class="page dues-page" data-testid="dues-view">
    <div class="page-head">
      <div>
        <h1>학생 회비 관리</h1>
        <p>월 회비 <b>${fmtWon(DUES_DEFAULT_AMOUNT)}</b> · 2026년 1월부터 월별 납부를 기록합니다. 상태 버튼을 누르면 바로 저장되고, 연필을 누르면 금액·납부일·메모를 상세 입력합니다.</p>
      </div>
      <div class="stat-chips">
        <span class="stat-chip">${icon('students', 15)} 담당 학생 <b>${students.length}</b>명</span>
        <span class="stat-chip">${icon('wallet', 15)} ${esc(monthLabel(month))} 수납 <b data-testid="dues-chip-collected">${fmtWon(summary.collected)}</b></span>
        <span class="stat-chip">${icon('info', 14)} ${esc(scopeTitle)}</span>
      </div>
    </div>
    ${renderSectionSubtabs('attendance')}

    <section class="dues-month-bar" data-testid="dues-month-bar">
      <button type="button" class="icon-btn" data-action="dues-month-prev" data-testid="dues-month-prev" ${canPrev ? '' : 'disabled'} aria-label="이전 달">${icon('back', 18)}</button>
      <div class="field dues-month-field">
        <label for="dues-month-input">기준 월</label>
        <input type="month" id="dues-month-input" class="text-input" min="${DUES_START_MONTH}" value="${escAttr(month)}" data-testid="dues-month-input">
      </div>
      <button type="button" class="icon-btn" data-action="dues-month-next" data-testid="dues-month-next" aria-label="다음 달">${icon('chevron', 18)}</button>
      <span class="dues-month-label" data-testid="dues-month-label">${esc(monthLabel(month))}</span>
    </section>
    ${duesFilterBar}
    ${duesYearBar}

    <section class="dues-summary-cards" data-testid="dues-summary">
      <div class="dues-summary-card paid"><small>납부 인원</small><b data-testid="dues-summary-paid">${summary.paidCount}<span> / ${summary.total}명</span></b><small>완납 기준</small></div>
      <div class="dues-summary-card collected"><small>총 수납액</small><b data-testid="dues-summary-collected">${fmtWon(summary.collected)}</b><small>완납 금액 합계</small></div>
      <div class="dues-summary-card unpaid"><small>미납 인원</small><b data-testid="dues-summary-unpaid">${summary.unpaidCount}<span>명</span></b><small>기록 없음 포함</small></div>
      <div class="dues-summary-card exempt"><small>면제 인원</small><b data-testid="dues-summary-exempt">${summary.exemptCount}<span>명</span></b><small>면제 처리</small></div>
    </section>

    <div class="dues-breakdown-grid">
      <section class="dues-breakdown" data-testid="dues-dept-summary">
        <h2>${icon('org', 15)} 부서별 수납 요약 <small>${esc(monthLabel(month))}</small></h2>
        ${duesBreakdownRowsHTML('dept', deptNames, students, month)}
      </section>
      <section class="dues-breakdown" data-testid="dues-grade-summary">
        <h2>${icon('students', 15)} 학년별 수납 요약 <small>${esc(monthLabel(month))}</small></h2>
        ${duesBreakdownRowsHTML('grade', gradeNames, students, month)}
      </section>
    </div>

    <section class="dues-roster" data-testid="dues-roster">
      <header class="att-roster-head">
        <h2>학생별 회비 <span class="att-roster-date" data-testid="dues-roster-month">${esc(monthLabel(month))}</span></h2>
        <span class="att-roster-hint">${icon('info', 13)} 완납 = 오늘 날짜로 기록 · 면제 = 0원 · 미납 = 10,000원 유지</span>
      </header>
      <div class="dues-rows">${rows || '<p class="att-empty">담당 범위 안에 학생이 없습니다.</p>'}</div>
      ${pagerHTML({ scope: 'dues', total: students.length, page: state.duesPage, size: duesPageSize, testid: 'dues-pager', label: '회비 명단 페이지' })}
    </section>
  </div>`;
}

function openDuesModal(studentId) {
  const s = studentById(studentId);
  if (!s) return;
  const month = state.duesMonth || duesDefaultMonth();
  const rec = duesRecordFor(studentId, month);
  const status = rec ? rec.status : '미납';
  const amount = rec ? Number(rec.amount) || 0 : DUES_DEFAULT_AMOUNT;
  modalOpen(`
    <div class="modal-head"><h2>회비 상세 입력</h2><button type="button" class="icon-btn" data-action="modal-close" aria-label="닫기">${icon('x', 18)}</button></div>
    <p class="modal-message"><b>${esc(s.name)}</b> · ${esc(s.grade)} ${esc(s.department)} · ${esc(monthLabel(month))} 회비</p>
    <form class="modal-form" data-form="dues-detail" data-student-id="${escAttr(studentId)}" data-testid="dues-detail-form" novalidate>
      <div class="field-row">
        <div class="field"><label for="dues-f-status">납부 상태</label>
          <select id="dues-f-status" name="status" data-testid="dues-detail-status">${DUES_STATUSES.map(st => `<option value="${st}" ${status === st ? 'selected' : ''}>${st}</option>`).join('')}</select>
        </div>
        <div class="field"><label for="dues-f-amount">납부 금액(원)</label><input id="dues-f-amount" name="amount" type="number" min="0" step="100" value="${amount}" data-testid="dues-detail-amount"></div>
      </div>
      <div class="field"><label for="dues-f-paid-date">납부일 <small>(완납일 때)</small></label><input id="dues-f-paid-date" name="paid_date" type="date" value="${escAttr(rec && rec.paid_date ? rec.paid_date : '')}" data-testid="dues-detail-paid-date"></div>
      <div class="field"><label for="dues-f-memo">메모 <small>(200자 이하)</small></label><textarea id="dues-f-memo" name="memo" class="text-input" rows="2" maxlength="200" data-testid="dues-detail-memo">${esc(rec && rec.memo ? rec.memo : '')}</textarea></div>
      <div class="login-error" id="dues-error" role="alert" hidden data-testid="dues-detail-error"></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-action="modal-close" data-testid="dues-detail-cancel">취소</button>
        <button type="submit" class="btn btn-primary" data-testid="dues-detail-save">${icon('check', 15)} 저장</button>
      </div>
    </form>`);
}

async function handleDuesStatusClick(studentId, status) {
  const s = studentById(studentId);
  if (!s) return;
  const month = state.duesMonth || duesDefaultMonth();
  const rec = duesRecordFor(studentId, month);
  const prevAmount = rec && rec.status !== '면제' ? Number(rec.amount) : DUES_DEFAULT_AMOUNT;
  const amount = status === '면제' ? 0 : (Number.isFinite(prevAmount) && prevAmount > 0 ? prevAmount : DUES_DEFAULT_AMOUNT);
  const payload = {
    student_id: studentId, month, status, amount,
    paid_date: status === '완납' ? (rec && rec.paid_date ? rec.paid_date : todayYmd()) : '',
    memo: rec ? (rec.memo || '') : ''
  };
  try {
    const data = await Api.saveDues(state.token, payload);
    applyDataPayload(data);
    toast(`${s.name} — ${monthLabel(month)} 회비를 '${status}'로 저장했습니다.`, 'success');
    render();
  } catch (err) {
    handleApiError(err, '회비를 저장하지 못했습니다.');
  }
}

async function handleDuesDetailSave(form) {
  const studentId = form.dataset.studentId;
  const month = state.duesMonth || duesDefaultMonth();
  const fd = new FormData(form);
  const status = String(fd.get('status') || '').trim();
  const amountRaw = String(fd.get('amount') || '').trim();
  const paid_date = String(fd.get('paid_date') || '').trim();
  const memo = String(fd.get('memo') || '').trim();
  const err = document.getElementById('dues-error');
  if (err) err.hidden = true;
  if (!DUES_STATUSES.includes(status)) { if (err) { err.hidden = false; err.textContent = '납부 상태를 선택해 주세요.'; } return; }
  if (amountRaw !== '' && (!Number.isFinite(Number(amountRaw)) || Number(amountRaw) < 0 || Math.floor(Number(amountRaw)) !== Number(amountRaw))) { if (err) { err.hidden = false; err.textContent = '납부 금액은 0원 이상의 정수로 입력해 주세요.'; } return; }
  if (paid_date && !parseYmd(paid_date)) { if (err) { err.hidden = false; err.textContent = '납부일 형식이 올바르지 않습니다.'; } return; }
  const btn = form.querySelector('button[type="submit"]');
  if (btn && btn.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = '저장 중…'; }
  try {
    const data = await Api.saveDues(state.token, { student_id: studentId, month, status, amount: amountRaw === '' ? undefined : Number(amountRaw), paid_date, memo });
    applyDataPayload(data);
    const s = studentById(studentId);
    closeModal();
    toast(`${s ? s.name + ' — ' : ''}${monthLabel(month)} 회비를 저장했습니다.`, 'success');
    render();
  } catch (errApi) {
    if (btn) { btn.disabled = false; btn.innerHTML = `${icon('check', 15)} 저장`; }
    if (err) { err.hidden = false; err.textContent = (errApi && errApi.message) || '회비를 저장하지 못했습니다.'; }
    handleApiError(errApi, '회비를 저장하지 못했습니다.');
  }
}

/* =========================================================
   15-3. 교사 캘린더 · 활동 기록 · 주간보고서 (#/calendar)
   ========================================================= */
function addDaysYmd(ymd, delta) {
  const d = parseYmd(ymd) || parseYmd(todayYmd());
  d.setDate(d.getDate() + delta);
  return ymdOf(d);
}
function calMonthInfo(anchorYmd) {
  const base = parseYmd(anchorYmd) || parseYmd(todayYmd());
  const y = base.getFullYear(), m = base.getMonth();
  const first = new Date(y, m, 1);
  const offset = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const weeks = Math.ceil((offset + daysInMonth) / 7);
  const start = new Date(y, m, 1 - offset);
  const grid = [];
  for (let w = 0; w < weeks; w++) {
    const row = [];
    for (let d = 0; d < 7; d++) row.push(ymdOf(new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + d)));
    grid.push(row);
  }
  return { year: y, month: m + 1, grid, start: grid[0][0], end: grid[grid.length - 1][6] };
}
function calEventChipHTML(ev, compact) {
  const planned = ev.status !== CAL_STATUS_DONE;
  const shared = ev.is_shared === true;
  const cls = `cal-ev cal-ev-${CAL_TYPE_CLASS[ev.type] || 'etc'} ${planned ? 'is-planned cal-hatched' : 'is-done'} ${shared ? 'is-shared cal-ev-shared' : ''}`;
  const lab = calChipLabel(ev);
  const tip = `${ev.title || ev.type}${ev.start_time ? ' ' + ev.start_time : ''} · ${ev.status}${shared ? ' · ' + calSharedLabel(ev) : ''} · 작성 ${calAuthorLabel(ev)}${lab.isStudent ? ' · ' + ev.type : ''}`;
  /* 날짜 칸 안: 1글자 유형 배지 + 학생 이름(없으면 제목) · 작성 교사 배지는 넣지 않음(상세 모달에서 확인) · data-author 속성은 호환성 유지 */
  return `<button type="button" class="${cls}" data-action="calendar-open" data-id="${escAttr(ev.id)}" data-testid="cal-event-${escAttr(ev.id)}" data-status="${escAttr(ev.status)}" data-shared="${shared ? '1' : '0'}" data-author="${escAttr(ev.teacher_name || '')}" data-type="${escAttr(ev.type)}" title="${escAttr(tip)}" aria-label="${escAttr(`${ev.type} ${lab.text} · ${ev.status}`)}">
    <span class="cal-ev-badge" aria-hidden="true">${esc(calTypeShort(ev.type))}</span><span class="cal-ev-title">${esc(lab.text)}</span>${shared ? `<span class="cal-ev-shared-tag">${esc(calSharedLabel(ev))}</span>` : ''}${(!compact && planned) ? '<span class="cal-ev-planned-tag">예정</span>' : ''}
  </button>`;
}
function calStatusBadge(ev) {
  return ev.status === CAL_STATUS_DONE
    ? `<span class="cal-status-badge done">${icon('check', 11)} 진행 완료</span>`
    : `<span class="cal-status-badge planned">예정 (미진행)</span>`;
}

function renderCalendarWeekNav(mode, anchor, labelText) {
  return `
    <div class="cal-toolbar" data-testid="cal-toolbar">
      <div class="cal-nav">
        <button type="button" class="icon-btn" data-action="cal-prev" data-testid="cal-prev" aria-label="이전">${icon('back', 18)}</button>
        <b class="cal-nav-label" data-testid="cal-range-label">${esc(labelText)}</b>
        <button type="button" class="icon-btn" data-action="cal-next" data-testid="cal-next" aria-label="다음">${icon('chevron', 18)}</button>
        <button type="button" class="btn btn-ghost btn-sm" data-action="cal-today" data-testid="cal-today">오늘</button>
      </div>
      <button type="button" class="btn btn-primary btn-sm" data-action="calendar-new" data-date="${escAttr(anchor)}" data-testid="cal-new">${icon('plus', 15)} 일정 등록</button>
    </div>`;
}

function renderCalendarEventList(events, rangeLabel) {
  const me = state.me;
  const sorted = events.slice().sort((a, b) => String(a.date + ' ' + (a.start_time || '')).localeCompare(String(b.date + ' ' + (b.start_time || ''))));
  if (!sorted.length) return `<p class="att-empty" data-testid="cal-list-empty">${esc(rangeLabel)}에 등록된 일정이 없습니다.</p>`;
  return `<div class="cal-list" data-testid="cal-event-list">${sorted.map(ev => {
    const planned = ev.status !== CAL_STATUS_DONE;
    const d = parseYmd(ev.date);
    const dTxt = d ? `${d.getMonth() + 1}/${d.getDate()}(${CAL_DOW_KO[d.getDay()]})` : ev.date;
    const other = me && ev.teacher_id !== me.id;
    return `<button type="button" class="cal-list-row cal-list-${CAL_TYPE_CLASS[ev.type] || 'etc'} ${planned ? 'is-planned cal-hatched' : 'is-done'} ${ev.is_shared === true ? 'is-shared' : ''} ${other ? 'is-other-author' : ''}" data-action="calendar-open" data-id="${escAttr(ev.id)}" data-testid="cal-list-${escAttr(ev.id)}" data-status="${escAttr(ev.status)}" data-shared="${ev.is_shared === true ? '1' : '0'}" data-author="${escAttr(ev.teacher_name || '')}">
      <span class="cal-list-date"><b>${esc(dTxt)}</b><small>${esc(calTimeText(ev))}</small></span>
      <span class="cal-list-main">
        <span class="cal-list-top">${calTypeBadge(ev.type)} ${calSharedBadgeHTML(ev)} <b>${esc(ev.title)}</b></span>
        <small class="cal-list-sub"><span class="cal-list-author ${other ? 'is-other' : ''}" data-testid="cal-list-author-${escAttr(ev.id)}">작성 ${esc(calAuthorLabel(ev))}</span>${(ev.student_names || []).length ? ` · 대상 ${esc((ev.student_names || []).join(', '))}` : ''}${ev.activity ? ` · ${esc(ev.activity)}` : (ev.memo ? ` · ${esc(ev.memo)}` : '')}</small>
      </span>
      ${calStatusBadge(ev)}
    </button>`;
  }).join('')}</div>`;
}

/* =========================================================
   4-2-2. 외적단계 주간보고서 (5종 네모 그래프 + 항목별 표 + 사유출석 3단)
   - ① 말씀데이트 · ② 심방 · ③ 상담 · ④ 주일예배 출결 · ⑤ 수요예배 출결
   - 칸 색: 진한 색 = 완료/본예배 · 빗금 중간 톤 = 사유출석 · 옅은 실선 = 미진행/결석 · 옅은 점선 = 미기록
   ========================================================= */
const CAL_REP_STAGE_ORDER = ['A', 'B', 'C', 'D-1', 'D-2', 'E', 'F', 'G', ''];
const CAL_REP_STAGE_PALETTE = {
  'A': { lt: '#CDEFD3', dk: '#2E7D32', ink: '#1B5E20' },
  'B': { lt: '#BCE8E3', dk: '#00796B', ink: '#004D40' },
  'C': { lt: '#C5E0FC', dk: '#1565C0', ink: '#0D47A1' },
  'D-1': { lt: '#DCD1F3', dk: '#5E35B1', ink: '#311B92' },
  'D-2': { lt: '#ECCEF2', dk: '#8E24AA', ink: '#4A148C' },
  'E': { lt: '#FFE2B8', dk: '#EF6C00', ink: '#BF360C' },
  'F': { lt: '#FFD0D5', dk: '#C62828', ink: '#8E0000' },
  'G': { lt: '#FBC8DA', dk: '#AD1457', ink: '#880E4F' },
  '': { lt: '#E5E7EB', dk: '#4B5563', ink: '#374151' }
};
const CAL_REP_STAGE_SHORT = { 'A': '사명자', 'B': '예배·활동', 'C': '예배만', 'D-1': '사유(주일)', 'D-2': '사유(월화)', 'E': '습관결석', 'F': '장기결석', 'G': '선입교자', '': '미설정' };
const CAL_REP_METRICS = [
  { key: '말씀데이트', short: '말씀데이트', label: '말씀데이트', num: '①', kind: 'activity', cls: 'worddate' },
  { key: '심방', short: '심방', label: '심방', num: '②', kind: 'activity', cls: 'visit' },
  { key: '상담', short: '상담', label: '상담', num: '③', kind: 'activity', cls: 'counsel' },
  { key: '주일', short: '주일예배 출결', label: '주일예배 출결', num: '④', kind: 'service', svc: '주일', cls: 'sun' },
  { key: '수요', short: '수요예배 출결', label: '수요예배 출결', num: '⑤', kind: 'service', svc: '수요', cls: 'wed' }
];
const CAL_REP_REASON_STATUSES = ['당일 회관 교사대체', '이외 교사 대체', '영상'];
const CAL_REP_REASON_GROUP_LABEL = { '당일 회관 교사대체': '회관', '이외 교사 대체': '이외', '영상': '영상' };
const CAL_REP_CHIP_CLASS = { '본예배': 'c-main', '당일 회관 교사대체': 'c-hall', '이외 교사 대체': 'c-other', '영상': 'c-video', '결석': 'c-absent' };

function calRepMixHex(a, b, t) {
  const pa = parseInt(String(a).slice(1), 16), pb = parseInt(String(b).slice(1), 16);
  const ar = (pa >> 16) & 255, ag = (pa >> 8) & 255, ab = pa & 255;
  const br = (pb >> 16) & 255, bg = (pb >> 8) & 255, bb = pb & 255;
  const r = Math.round(ar + (br - ar) * t), g = Math.round(ag + (bg - ag) * t), bl = Math.round(ab + (bb - ab) * t);
  return '#' + [r, g, bl].map(x => x.toString(16).padStart(2, '0')).join('');
}
function calRepStageColors(code) {
  const c = normalizeExternalStage(code) || '';
  const p = CAL_REP_STAGE_PALETTE[c] || CAL_REP_STAGE_PALETTE[''];
  return { lt: p.lt, dk: p.dk, ink: p.ink, mid: calRepMixHex(p.lt, p.dk, 0.55) };
}
function calRepStageRank(code) { const i = CAL_REP_STAGE_ORDER.indexOf(normalizeExternalStage(code) || ''); return i < 0 ? CAL_REP_STAGE_ORDER.length - 1 : i; }
function calRepFmtDate(ymd) {
  const d = parseYmd(ymd);
  return d ? `${d.getMonth() + 1}/${d.getDate()}(${CAL_DOW_KO[d.getDay()]})` : String(ymd || '');
}
function calRepStateText(st) {
  if (!st) return '';
  if (st.state === 'done') return '진행 완료';
  if (st.state === 'none') return '미진행';
  if (st.state === 'main') return '본예배';
  if (st.state === 'reason') return st.record ? st.record.status : '사유출석';
  if (st.state === 'absent') return '결석';
  if (st.state === 'norecord') return '미기록';
  return '';
}
function calRepStateRank(state) {
  const map = { done: 0, main: 0, reason: 1, none: 2, absent: 2, norecord: 3 };
  return Object.prototype.hasOwnProperty.call(map, state) ? map[state] : 4;
}

/* 한 주(월~일)의 학생별 활동(완료·예정) · 예배 출결 기록 인덱스 */
function calRepWeekCtx(weekStart, weekEnd) {
  const byStudent = {}, planned = {}, attByStudent = {};
  const events = [];
  (state.calendar || []).forEach(ev => {
    if (!ev || ev.is_shared) return;
    if (!CAL_REPORT_TYPES.includes(ev.type)) return;
    const d = String(ev.date || '');
    if (!d || d < weekStart || d > weekEnd) return;
    const done = ev.status === CAL_STATUS_DONE;
    if (done) events.push(ev);
    (Array.isArray(ev.student_ids) ? ev.student_ids : []).forEach(sid => {
      if (done) {
        if (!byStudent[sid]) byStudent[sid] = { '말씀데이트': [], '심방': [], '상담': [] };
        if (byStudent[sid][ev.type]) byStudent[sid][ev.type].push(ev);
      } else {
        if (!planned[sid]) planned[sid] = { '말씀데이트': 0, '심방': 0, '상담': 0 };
        if (planned[sid][ev.type] !== undefined) planned[sid][ev.type] += 1;
      }
    });
  });
  Object.keys(byStudent).forEach(sid => {
    Object.keys(byStudent[sid]).forEach(t => byStudent[sid][t].sort((a, b) => String(a.date + ' ' + (a.start_time || '')).localeCompare(String(b.date + ' ' + (b.start_time || '')))));
  });
  (state.attendance || []).forEach(rec => {
    if (!rec || rec.archived === true) return;
    if (rec.service_type !== '주일' && rec.service_type !== '수요') return;
    const d = String(rec.date || '');
    if (!d || d < weekStart || d > weekEnd) return;
    if (!attByStudent[rec.student_id]) attByStudent[rec.student_id] = {};
    const prev = attByStudent[rec.student_id][rec.service_type];
    if (!prev || String(rec.updated_at || '') >= String(prev.updated_at || '')) attByStudent[rec.student_id][rec.service_type] = rec;
  });
  return { weekStart, weekEnd, events, byStudent, planned, attByStudent };
}

function calRepMetricState(ctx, student, metric) {
  if (!student || !metric) return { state: 'norecord', record: null, events: [], planned: 0 };
  if (metric.kind === 'activity') {
    const evs = (ctx.byStudent[student.id] && ctx.byStudent[student.id][metric.key]) || [];
    const pl = (ctx.planned[student.id] && ctx.planned[student.id][metric.key]) || 0;
    return { state: evs.length ? 'done' : 'none', events: evs, planned: pl };
  }
  const rec = (ctx.attByStudent[student.id] || {})[metric.key] || null;
  if (!rec) return { state: 'norecord', record: null, events: [], planned: 0 };
  if (rec.status === ATT_MAIN_STATUS) return { state: 'main', record: rec, events: [], planned: 0 };
  if (CAL_REP_REASON_STATUSES.includes(rec.status)) return { state: 'reason', record: rec, events: [], planned: 0 };
  if (rec.status === '결석') return { state: 'absent', record: rec, events: [], planned: 0 };
  return { state: 'norecord', record: null, events: [], planned: 0 };
}

function calRepSortStudents(students, ctx, metric) {
  return (students || []).slice().sort((a, b) => {
    const ra = calRepStageRank(a.external_stage), rb = calRepStageRank(b.external_stage);
    if (ra !== rb) return ra - rb;
    const sa = calRepStateRank(calRepMetricState(ctx, a, metric).state), sb = calRepStateRank(calRepMetricState(ctx, b, metric).state);
    if (sa !== sb) return sa - sb;
    return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
  });
}

function calRepSummarize(ctx, students, metric) {
  const out = { total: 0, done: 0, main: 0, reason: 0, absent: 0, norecord: 0, on: 0, pct: 0,
    groups: { '당일 회관 교사대체': 0, '이외 교사 대체': 0, '영상': 0 }, reasons7: {}, reasonTotal: 0, byStage: {} };
  ATT_REASONS.forEach(r => { out.reasons7[r] = 0; });
  (students || []).forEach(s => {
    out.total += 1;
    const stg = normalizeExternalStage(s.external_stage) || '';
    if (!out.byStage[stg]) out.byStage[stg] = { on: 0, total: 0 };
    out.byStage[stg].total += 1;
    const st = calRepMetricState(ctx, s, metric);
    if (st.state === 'done') { out.done += 1; out.byStage[stg].on += 1; }
    else if (st.state === 'main') { out.main += 1; out.byStage[stg].on += 1; }
    else if (st.state === 'reason') { out.reason += 1; out.groups[st.record.status] = (out.groups[st.record.status] || 0) + 1; }
    else if (st.state === 'absent') out.absent += 1;
    else out.norecord += 1;
    if (st.record && st.state !== 'main' && ATT_REASONS.includes(st.record.reason)) out.reasons7[st.record.reason] += 1;
  });
  out.on = metric.kind === 'activity' ? out.done : out.main;
  out.pct = out.total ? Math.round(out.on / out.total * 100) : 0;
  out.reasonTotal = ATT_REASONS.reduce((a, r) => a + out.reasons7[r], 0);
  return out;
}

/* ---------- 보고서 대상 범위 ---------- */
function calRepViewerKind(me) {
  if (!me) return 'none';
  if (isManagerUp(me)) return 'manager';
  if (isLeadTeacherRole(me.role)) return 'lead';
  if (isTeacherRole(me.role)) return 'teacher';
  return 'none';
}
function calRepViewerStudents(me) {
  if (!me) return [];
  const list = state.students || [];
  if (isManagerUp(me)) return list.slice();
  if (isLeadTeacherRole(me.role)) return list.filter(s => !!me.grade && s.grade === me.grade);
  if (isTeacherRole(me.role)) return list.filter(s => teacherScopeMatches(me, s.grade, s.department) || (!!me.club && s.club === me.club));
  return [];
}
function calRepTeacherStudents(staff) {
  if (!staff) return [];
  const list = state.students || [];
  if (staff.department) return list.filter(s => teacherScopeMatches(staff, s.grade, s.department) || (!!staff.club && s.club === staff.club));
  if (staff.club) return list.filter(s => s.club === staff.club);
  return [];
}
function calRepGradeStudents(grade) { return (state.students || []).filter(s => s.grade === grade); }
function calRepDeptTeacher(grade, dept) {
  const list = (state.staff || []).filter(m => m && m.grade === grade && m.department === dept && isTeacherRole(m.role));
  if (!list.length) return null;
  return list.slice().sort((a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0) || String(a.name).localeCompare(String(b.name), 'ko'))[0];
}
function calRepDeptTeachers(grade, dept) {
  return (state.staff || []).filter(m => m && m.grade === grade && m.department === dept && isTeacherRole(m.role))
    .slice().sort((a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0) || String(a.name).localeCompare(String(b.name), 'ko'));
}
function calRepGradeTeacherOptions(grade, includeClub) {
  const out = [];
  const seen = new Set();
  gradeDepts(grade).forEach(dept => {
    /* 부서(학년)에 교사가 2명 이상이면 모두 선택지에 나온다 */
    calRepDeptTeachers(grade, dept).forEach(t => {
      if (seen.has(t.id)) return;
      seen.add(t.id);
      out.push({ id: t.id, staff: t, label: `${dept} · ${t.name}` });
    });
  });
  if (includeClub) {
    (state.staff || []).filter(m => m && isTeacherRole(m.role) && m.club).sort((a, b) => String(a.club || '').localeCompare(String(b.club || ''), 'ko') || String(a.name).localeCompare(String(b.name), 'ko')).forEach(m => {
      if (seen.has(m.id)) return;
      seen.add(m.id);
      out.push({ id: m.id, staff: m, label: `${m.club} · ${m.name}` });
    });
  }
  return out;
}
/* 주간보고서 바로가기 — 과장 이상과 같은 학년 주교사가 교사·주교사 프로필에서 해당 보고서로 이동 */
function canJumpWeeklyReport(me, target) {
  if (!me || !target) return false;
  if (isManagerUp(me)) return true;
  if (isLeadTeacherRole(me.role) && !!me.grade && (isLeadTeacherRole(target.role) || isTeacherRole(target.role)) && target.grade === me.grade) return true;
  return false;
}
function weeklyReportJumpBtn(target, mode) {
  if (!canJumpWeeklyReport(state.me, target)) return '';
  const isLead = isLeadTeacherRole(target.role);
  if (isLead && mode !== 'teacher') {
    return `<button type="button" class="btn btn-primary btn-sm" data-action="staff-weekly-report" data-id="${escAttr(target.id)}" data-mode="grade" data-testid="staff-weekly-report-btn">${icon('copy', 14)} 주간보고서 보기</button>`;
  }
  if (!isLead && !isTeacherRole(target.role)) return '';
  return `<button type="button" class="btn btn-primary btn-sm" data-action="staff-weekly-report" data-id="${escAttr(target.id)}" data-mode="teacher" data-testid="staff-weekly-report-btn">${icon('copy', 14)} 주간보고서 보기</button>`;
}
function goWeeklyReportForStaff(targetId, mode) {
  const target = (state.staff || []).find(s => s.id === targetId);
  if (!target) return;
  const grades = (state.org && state.org.grades) || [];
  const isLead = isLeadTeacherRole(target.role);
  state.calReportAnchor = state.calReportAnchor || attDefaultSelection().date;
  state.calRepPeriod = 'week';
  state.calMode = 'report';
  if (isLead && mode !== 'teacher') {
    state.calRepMode = 'grade';
    state.calRepGrade = target.grade || grades[0] || '';
    state.calRepTeacherId = '';
  } else {
    state.calRepMode = 'teacher';
    state.calRepGrade = target.grade || (grades.includes(state.calRepGrade) ? state.calRepGrade : (grades[0] || ''));
    state.calRepTeacherId = target.id;
  }
  navigate('#/report');
}
function calRepLeadTeacherOf(grade) {
  return (state.staff || []).find(m => m && isLeadTeacherRole(m.role) && m.grade === grade) || null;
}
function calRepIndividualTitle(staff) {
  if (!staff) return '';
  if (staff.department) return `${staff.grade ? staff.grade + ' ' : ''}${staff.department} 주간보고서`;
  if (staff.club) return `${staff.club} 주간보고서`;
  return `${staff.name} 교사 주간보고서`;
}

/* ---------- 공통 조각 ---------- */
function calRepLegendHtml() {
  const items = EXTERNAL_STAGE_DEFS.map(d => {
    const c = calRepStageColors(d.code);
    return `<span class="cal-rep-legend-item" data-stage="${escAttr(d.code)}" style="--sq-lt:${c.lt};--sq-dk:${c.dk}"><i></i>${esc(d.code)} ${esc(CAL_REP_STAGE_SHORT[d.code] || d.label)}</span>`;
  }).join('');
  return `<div class="cal-rep-legend" data-testid="cal-rep-legend">
    <b class="cal-rep-legend-title">외적단계 범례</b>
    <span class="cal-rep-legend-note">진한 색 = 완료·본예배 · 빗금 = 사유출석 · 옅은 실선 = 미진행·결석 · 옅은 점선 = 미기록</span>
    <div class="cal-rep-legend-items">${items}<span class="cal-rep-legend-item" data-stage="" style="--sq-lt:#E5E7EB;--sq-dk:#4B5563"><i></i>미설정</span></div>
  </div>`;
}

function calRepTilesHtml(ctx, students) {
  const tiles = CAL_REP_METRICS.map(m => {
    const sm = calRepSummarize(ctx, students, m);
    const label = m.kind === 'service' ? `${m.num} ${m.svc}예배 출결` : `${m.num} ${m.label} 완료`;
    const val = m.kind === 'service' ? `본예배 ${sm.main} / ${sm.total}명` : `${sm.done} / ${sm.total}명`;
    const pill = m.kind === 'service' ? `본예배 ${sm.pct}%` : `완료율 ${sm.pct}%`;
    return `<div class="cal-rep-tile t-${m.cls}" data-testid="cal-rep-tile-${m.cls}" data-metric="${escAttr(m.key)}" data-on="${sm.on}" data-total="${sm.total}" data-pct="${sm.pct}" data-done="${sm.done}" data-main="${sm.main}" data-reason="${sm.reason}" data-absent="${sm.absent}" data-norecord="${sm.norecord}">
      <div class="cal-rep-tile-top"><small>${esc(label)}</small><span class="pct">${esc(pill)}</span></div>
      <b>${esc(val)}</b>
    </div>`;
  }).join('');
  return `<div class="cal-rep-tiles" data-testid="cal-rep-tiles">${tiles}</div>`;
}

function calRepAttSummaryHtml(sm, metric, prefix) {
  const g = sm.groups || {};
  const hall = g['당일 회관 교사대체'] || 0, other = g['이외 교사 대체'] || 0, video = g['영상'] || 0;
  return `<div class="cal-rep-att-sum" data-testid="cal-rep-att-sum-${prefix}-${metric.cls}" data-main="${sm.main}" data-reason="${sm.reason}" data-hall="${hall}" data-other="${other}" data-video="${video}" data-absent="${sm.absent}" data-norecord="${sm.norecord}" data-reason-total="${sm.reasonTotal}">
    <div class="cal-rep-att-counts">
      <span class="cal-rep-att-kv kv-main">본예배 <b>${sm.main}</b></span>
      <span class="cal-rep-att-kv kv-reason">사유출석 <b>${sm.reason}</b> <small>(회관 ${hall} · 이외 ${other} · 영상 ${video})</small></span>
      <span class="cal-rep-att-kv kv-absent">결석 <b>${sm.absent}</b></span>
      <span class="cal-rep-att-kv kv-norecord">미기록 <b>${sm.norecord}</b></span>
    </div>
    <div class="cal-rep-reason-chips" data-testid="cal-rep-reason-chips-${prefix}-${metric.cls}">
      <span class="cal-rep-reason-title">사유 7종 <b>${sm.reasonTotal}건</b></span>
      ${ATT_REASONS.map(r => `<span class="cal-rep-reason-chip ${sm.reasons7[r] ? '' : 'is-zero'}" data-reason="${escAttr(r)}" data-count="${sm.reasons7[r]}" data-testid="cal-rep-reason-${prefix}-${metric.cls}-${escAttr(r)}">${esc(r)} <b>${sm.reasons7[r]}</b></span>`).join('')}
    </div>
  </div>`;
}

function calRepStageTotalsInner(sm) {
  const tags = CAL_REP_STAGE_ORDER.filter(stg => sm.byStage[stg]).map(stg => {
    const x = sm.byStage[stg]; const c = calRepStageColors(stg);
    return `<span class="cal-rep-stg-tag" data-stage="${escAttr(stg)}" data-on="${x.on}" data-total="${x.total}" style="--sq-dk:${c.dk}"><i></i>${esc(stg || '미설정')} ${x.on}/${x.total}</span>`;
  });
  return tags.length ? tags.join('') : '<span class="cal-rep-stg-tag">학생 없음</span>';
}

function calRepAttChipHtml(rec) {
  if (!rec) return '<span class="cal-rep-chip c-norecord" data-status="미기록">미기록</span>';
  const cls = CAL_REP_CHIP_CLASS[rec.status] || 'c-norecord';
  return `<span class="cal-rep-chip ${cls}" data-status="${escAttr(rec.status)}">${esc(rec.status)}</span>`;
}
function calRepAttNote(sun, wed) {
  const parts = [];
  [['주일', sun], ['수요', wed]].forEach(pair => {
    const rec = pair[1];
    if (!rec) return;
    const t = [rec.reason, rec.memo].filter(Boolean).join(' · ');
    if (t) parts.push(`${pair[0]} ${t}`);
  });
  return parts.length ? parts.join(' / ') : '—';
}

function calRepCellHtml(s, metric, st, opts) {
  const ext = normalizeExternalStage(s.external_stage) || '';
  const col = calRepStageColors(ext);
  const cls = ['cal-rep-sq'];
  if (st.state === 'done' || st.state === 'main') cls.push('is-on');
  else if (st.state === 'reason') cls.push('is-reason');
  else if (st.state === 'absent') cls.push('is-absent');
  else if (st.state === 'norecord') cls.push('is-norecord');
  else cls.push('is-off');
  let extra = '';
  if (st.state === 'none' && st.planned) extra += ` · 예정 ${st.planned}건`;
  if (st.record && st.record.reason) extra += ` · ${st.record.reason}`;
  if (st.record && st.record.memo) extra += ` · ${st.record.memo}`;
  const label = `${s.name} · 외적 ${ext || '미설정'}(${CAL_REP_STAGE_SHORT[ext] || '미설정'}) · ${metric.label} ${calRepStateText(st)}${extra}`;
  return `<button type="button" class="${cls.join(' ')}" data-action="cal-rep-cell" data-student="${escAttr(s.id)}" data-metric="${escAttr(metric.key)}" data-metric-cls="${escAttr(metric.cls)}" data-state="${escAttr(st.state)}" data-stage="${escAttr(ext)}" data-testid="cal-rep-cell-${escAttr(metric.cls)}-${escAttr(s.id)}" style="--sq-lt:${col.lt};--sq-dk:${col.dk};--sq-mid:${col.mid};--sq-ink:${col.ink}" title="${escAttr(label)}" aria-label="${escAttr(label)}">${(opts && opts.showCode) ? `<span class="sq-code">${esc(ext || '-')}</span>` : ''}</button>`;
}

function calRepEventDetail(ev) {
  if (!ev) return { head: '', body: '', notes: '' };
  if (ev.type === '말씀데이트') {
    const rep = wordDateReportOf(ev);
    const parts = [];
    if (rep) {
      if (rep.round) parts.push(`${rep.round}회차`);
      const t = wordDateRoundTitle(rep);
      if (t) parts.push(t);
      const goals = (rep.goals || []).filter(g => g && String(g.text || '').trim());
      if (goals.length) parts.push(`목표 ${goals.filter(g => g.done).length}/${goals.length} 달성`);
      if (rep.understanding) parts.push(`이해도 ${rep.understanding}`);
      if (rep.next_date) parts.push(`다음 ${rep.next_date.slice(5).replace('-', '/')}`);
    }
    return { head: parts.join(' · '), body: (rep && rep.content) || ev.activity || ev.memo || '', notes: (rep && rep.notes) || '' };
  }
  return { head: '', body: ev.activity || ev.memo || ev.title || '', notes: '' };
}

/* ---------- 교사용 개별 보고서 ---------- */
function calRepIndividualViewHtml(staff, students, ctx) {
  const tiles = calRepTilesHtml(ctx, students);
  const legend = calRepLegendHtml();
  const blocks = CAL_REP_METRICS.map(m => {
    const sm = calRepSummarize(ctx, students, m);
    const sorted = calRepSortStudents(students, ctx, m);
    const cells = sorted.map(s => calRepCellHtml(s, m, calRepMetricState(ctx, s, m), { showCode: true })).join('');
    const cnt = m.kind === 'service'
      ? `<b>본예배 ${sm.main} / ${sm.total}명</b><small>(${sm.pct}%) · 사유 ${sm.reason}</small>`
      : `<b>${sm.done} / ${sm.total}명</b><small>(${sm.pct}%)</small>`;
    return `<div class="cal-rep-ind-metric m-${m.cls}" data-testid="cal-rep-ind-metric-${m.cls}" data-metric="${escAttr(m.key)}" data-on="${sm.on}" data-total="${sm.total}" data-pct="${sm.pct}" data-done="${sm.done}" data-main="${sm.main}" data-reason="${sm.reason}" data-absent="${sm.absent}" data-norecord="${sm.norecord}">
      <div class="cal-rep-ind-row" data-testid="cal-rep-ind-row-${m.cls}">
        <div class="cal-rep-ind-label"><span class="num">${m.num}</span><div><b>${esc(m.short)}</b><small>${m.kind === 'service' ? '본예배 · 사유 · 결석 · 미기록' : '진행 완료'}</small></div></div>
        <div class="cal-rep-squares" data-testid="cal-rep-ind-squares-${m.cls}">${cells || '<span class="att-empty">담당 학생이 없습니다.</span>'}</div>
        <div class="cal-rep-ind-count" data-testid="cal-rep-ind-count-${m.cls}">${cnt}</div>
      </div>
      ${m.kind === 'service' ? `<div class="cal-rep-ind-att">${calRepAttSummaryHtml(sm, m, 'ind')}</div>` : ''}
    </div>`;
  }).join('');
  const scopeLabel = staff.department ? [staff.grade, staff.department].filter(Boolean).join(' ') : (staff.club || staff.name);
  const tables = CAL_REP_METRICS.slice(0, 3).map(m => calRepActivityTableHtml(m, students, ctx)).join('') + calRepAttTableHtml(students, ctx);
  return `${tiles}${legend}
    <section class="cal-rep-ind" data-testid="cal-rep-individual">
      <header class="cal-rep-ind-head"><h3>한눈에 보는 ${esc(scopeLabel)} 항목별 현황 <small>(학생 1칸 = 1명)</small></h3><span>외적단계 코드가 각 네모 칸에 표시됩니다</span></header>
      ${blocks}
    </section>
    ${tables}`;
}

function calRepActivityTableHtml(metric, students, ctx) {
  const sm = calRepSummarize(ctx, students, metric);
  const rows = [];
  (students || []).forEach(s => {
    const evs = (ctx.byStudent[s.id] && ctx.byStudent[s.id][metric.key]) || [];
    evs.forEach(ev => rows.push({ s, ev }));
  });
  rows.sort((a, b) => calRepStageRank(a.s.external_stage) - calRepStageRank(b.s.external_stage)
    || String((a.ev.date || '') + ' ' + (a.ev.start_time || '')).localeCompare(String((b.ev.date || '') + ' ' + (b.ev.start_time || ''))));
  const body = rows.length ? rows.map(({ s, ev }) => {
    const ext = normalizeExternalStage(s.external_stage) || '';
    const col = calRepStageColors(ext);
    const d = calRepEventDetail(ev);
    return `<tr data-testid="cal-rep-act-row-${escAttr(metric.cls)}-${escAttr(ev.id)}">
      <td data-label="대상 이름"><b>${esc(s.name)}</b></td>
      <td data-label="외적단계"><span class="cal-rep-ext-badge" data-stage="${escAttr(ext)}" style="--sq-lt:${col.lt};--sq-dk:${col.dk};--sq-ink:${col.ink}">${esc(ext || '미설정')}</span></td>
      <td data-label="일자">${esc(calRepFmtDate(ev.date))}</td>
      <td data-label="구분"><span class="cal-rep-type-badge t-${CAL_TYPE_CLASS[ev.type] || 'etc'}">${esc(ev.type)}</span></td>
      <td data-label="진행한 내용"><div class="cal-rep-content">${d.head ? `<b>${esc(d.head)}</b>` : ''}${d.body ? `<span>${esc(d.body)}</span>` : ''}${d.notes ? `<small>특이사항: ${esc(d.notes)}</small>` : ''}${!d.head && !d.body && !d.notes ? '<span>—</span>' : ''}</div></td>
    </tr>`;
  }).join('') : `<tr class="cal-rep-empty-row"><td colspan="5">이 주에 진행 완료된 ${esc(metric.label)} 내역이 없습니다.</td></tr>`;
  return `<section class="cal-rep-table-sec" data-testid="cal-rep-table-${metric.cls}">
    <header class="cal-rep-table-head"><h3><span class="num">${metric.num}</span> ${esc(metric.label)} 내역</h3><span class="cal-rep-pill" data-testid="cal-rep-table-pill-${metric.cls}">${sm.done} / ${sm.total}명 완료 · ${rows.length}건</span></header>
    <div class="cal-rep-table-wrap"><table class="cal-rep-table">
      <thead><tr><th>대상 이름</th><th>외적단계</th><th>일자</th><th>구분</th><th>진행한 내용</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>
  </section>`;
}

function calRepAttTableHtml(students, ctx) {
  const sorted = (students || []).slice().sort((a, b) => calRepStageRank(a.external_stage) - calRepStageRank(b.external_stage)
    || String(a.department || '').localeCompare(String(b.department || ''), 'ko') || String(a.name || '').localeCompare(String(b.name || ''), 'ko'));
  const multiDept = new Set((students || []).map(x => `${x.grade || ''}|${x.department || ''}`)).size > 1;
  const sunSm = calRepSummarize(ctx, students, CAL_REP_METRICS[3]);
  const wedSm = calRepSummarize(ctx, students, CAL_REP_METRICS[4]);
  const rowsHtml = sorted.length ? sorted.map(s => {
    const ext = normalizeExternalStage(s.external_stage) || '';
    const col = calRepStageColors(ext);
    const recs = ctx.attByStudent[s.id] || {};
    const sun = recs['주일'] || null, wed = recs['수요'] || null;
    return `<tr data-testid="cal-rep-att-row-${escAttr(s.id)}" data-stage="${escAttr(ext)}" data-sun="${escAttr(sun ? sun.status : '미기록')}" data-wed="${escAttr(wed ? wed.status : '미기록')}">
      <td data-label="대상 이름"><b>${esc(s.name)}</b>${multiDept ? `<small class="cal-rep-td-sub">${esc(s.grade || '')} ${esc(s.department || '')}</small>` : ''}</td>
      <td data-label="외적단계"><span class="cal-rep-ext-badge" data-stage="${escAttr(ext)}" style="--sq-lt:${col.lt};--sq-dk:${col.dk};--sq-ink:${col.ink}">${esc(ext || '미설정')}</span></td>
      <td data-label="주일 예배">${calRepAttChipHtml(sun)}</td>
      <td data-label="수요 예배">${calRepAttChipHtml(wed)}</td>
      <td data-label="비고 (사유·메모)" class="cal-rep-note-cell">${esc(calRepAttNote(sun, wed))}</td>
    </tr>`;
  }).join('') : '<tr class="cal-rep-empty-row"><td colspan="5">담당 학생이 없습니다.</td></tr>';
  return `<section class="cal-rep-table-sec" data-testid="cal-rep-table-att">
    <header class="cal-rep-table-head"><h3><span class="num">④</span> 예배출결 내역 <small>(담당 학생 전체 ${sorted.length}명 · 주일·수요 3단 구분)</small></h3><span class="cal-rep-pill" data-testid="cal-rep-table-pill-att" data-sun-main="${sunSm.main}" data-wed-main="${wedSm.main}">주일 본예배 ${sunSm.main} · 수요 본예배 ${wedSm.main} / ${sorted.length}명</span></header>
    <div class="cal-rep-table-wrap"><table class="cal-rep-table cal-rep-att-table">
      <thead><tr><th>대상 이름</th><th>외적단계</th><th>주일 예배</th><th>수요 예배</th><th>비고 (사유·메모)</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table></div>
  </section>`;
}

/* ---------- 주교사·관리자 학년 취합 보고서 ---------- */
function calRepGradePanelHtml(metric, grade, students, depts, ctx) {
  const sm = calRepSummarize(ctx, students, metric);
  const rows = depts.map(dept => {
    const ds = students.filter(s => s.department === dept);
    if (!ds.length) return '';
    const dsm = calRepSummarize(ctx, ds, metric);
    const sorted = calRepSortStudents(ds, ctx, metric);
    const teacher = calRepDeptTeacher(grade, dept);
    const cells = sorted.map(s => calRepCellHtml(s, metric, calRepMetricState(ctx, s, metric), { showCode: false })).join('');
    const cnt = metric.kind === 'activity'
      ? `<b>${dsm.done}/${dsm.total}</b>`
      : `<b>${dsm.main}/${dsm.total}</b><small>사 ${dsm.reason} · 결 ${dsm.absent}</small>`;
    return `<div class="cal-rep-dept-row" data-testid="cal-rep-dept-${metric.cls}-${escAttr(dept)}" data-dept="${escAttr(dept)}" data-total="${dsm.total}" data-done="${dsm.done}" data-main="${dsm.main}" data-reason="${dsm.reason}" data-absent="${dsm.absent}" data-norecord="${dsm.norecord}">
      <div class="cal-rep-dept-name"><b>${esc(dept)}</b>${teacher ? `<small>${esc(teacher.name)}</small>` : '<small class="muted">교사 미배정</small>'}</div>
      <div class="cal-rep-squares" data-testid="cal-rep-squares-${metric.cls}-${escAttr(dept)}">${cells}</div>
      <div class="cal-rep-dept-count">${cnt}</div>
    </div>`;
  }).join('');
  const noteText = metric.kind === 'service' ? '진한=본예배 · 빗금=사유출석 · 실선=결석 · 점선=미기록' : '진한=완료 · 옅은=미진행';
  return `<section class="cal-rep-panel cal-rep-panel-${metric.cls}" data-testid="cal-rep-panel-${metric.cls}" data-metric="${escAttr(metric.key)}" data-on="${sm.on}" data-total="${sm.total}" data-pct="${sm.pct}" data-done="${sm.done}" data-main="${sm.main}" data-reason="${sm.reason}" data-absent="${sm.absent}" data-norecord="${sm.norecord}">
    <header class="cal-rep-panel-head">
      <h3><span class="num">${metric.num}</span> ${esc(metric.label)} <small>${metric.kind === 'service' ? '주일·수요 3단 구분' : '진행 완료'}</small></h3>
      <span class="cal-rep-pill" data-testid="cal-rep-pill-${metric.cls}">학년 ${sm.on}/${sm.total} (${sm.pct}%)</span>
    </header>
    <div class="cal-rep-cols"><span>부서 · 교사</span><span>외적단계별 학생 ${students.length}명 (${esc(noteText)})</span><span>${metric.kind === 'service' ? '본예배/전체' : '완료/전체'}</span></div>
    <div class="cal-rep-dept-rows">${rows || '<p class="att-empty">이 학년에 배치된 학생이 없습니다.</p>'}</div>
    <div class="cal-rep-panel-foot">
      <div class="cal-rep-stage-total" data-testid="cal-rep-stage-total-${metric.cls}"><b>단계별 합계</b> ${calRepStageTotalsInner(sm)}</div>
      ${metric.kind === 'service' ? calRepAttSummaryHtml(sm, metric, 'grade') : ''}
    </div>
  </section>`;
}

function calRepSummaryPanelHtml(grade, students, ctx) {
  const stageCounts = {}; CAL_REP_STAGE_ORDER.forEach(stg => { stageCounts[stg] = 0; });
  students.forEach(s => { const stg = normalizeExternalStage(s.external_stage) || ''; stageCounts[stg] = (stageCounts[stg] || 0) + 1; });
  const chips = CAL_REP_STAGE_ORDER.filter(stg => stageCounts[stg] > 0).map(stg => {
    const c = calRepStageColors(stg);
    return `<span class="cal-rep-stg-chip" data-stage="${escAttr(stg)}" data-count="${stageCounts[stg]}" style="--sq-lt:${c.lt};--sq-dk:${c.dk};--sq-ink:${c.ink}"><i></i>${esc(stg || '미설정')} <small>${esc(CAL_REP_STAGE_SHORT[stg] || '')}</small> <b>${stageCounts[stg]}</b>명</span>`;
  }).join('');
  const block = (m) => {
    const sm = calRepSummarize(ctx, students, m);
    return `<div class="cal-rep-sum-block" data-testid="cal-rep-sum-${m.cls}">
      <h4>${m.num} ${esc(m.label)}</h4>
      ${calRepAttSummaryHtml(sm, m, 'sum')}
      <div class="cal-rep-stage-total"><b>단계별 합계</b> ${calRepStageTotalsInner(sm)}</div>
    </div>`;
  };
  return `<section class="cal-rep-panel cal-rep-summary" data-testid="cal-rep-panel-summary">
    <header class="cal-rep-panel-head"><h3><span class="num">⑥</span> 단계별 합계 · 사유출석 요약</h3><span class="cal-rep-pill">${esc(grade)} ${students.length}명</span></header>
    <div class="cal-rep-sum-block"><h4>외적단계별 학생 수</h4><div class="cal-rep-stg-chips" data-testid="cal-rep-stage-counts">${chips || '학생 없음'}</div></div>
    ${block(CAL_REP_METRICS[3])}
    ${block(CAL_REP_METRICS[4])}
  </section>`;
}

function calRepGradeViewHtml(grade, students, depts, ctx) {
  const tiles = calRepTilesHtml(ctx, students);
  const legend = calRepLegendHtml();
  const panels = CAL_REP_METRICS.map(m => calRepGradePanelHtml(m, grade, students, depts, ctx)).join('');
  return `${tiles}${legend}<div class="cal-rep-grid" data-testid="cal-rep-grid">${panels}${calRepSummaryPanelHtml(grade, students, ctx)}</div>`;
}

function calRepControlsHtml(kind, gradeSel, mode, teacherOpts, teacherId) {
  const isManager = kind === 'manager';
  const grades = (state.org && state.org.grades) || [];
  /* 과장 이상(부장·총무·서무·과장)만 '전체 학년 비교' 토글이 보인다. 주교사·교사에게는 숨김(상태값으로도 우회 불가) */
  const allBtn = isManager ? `<button type="button" class="cal-rep-seg-btn ${mode === 'all' ? 'active' : ''}" role="tab" aria-selected="${mode === 'all'}" data-action="cal-rep-mode" data-mode="all" data-testid="cal-rep-mode-all">전체 학년 비교</button>` : '';
  const seg = `<div class="cal-rep-seg" role="tablist" aria-label="보고서 보기 전환">
      ${allBtn}
      <button type="button" class="cal-rep-seg-btn ${mode === 'grade' ? 'active' : ''}" role="tab" aria-selected="${mode === 'grade'}" data-action="cal-rep-mode" data-mode="grade" data-testid="cal-rep-mode-grade">학년 취합 보기</button>
      <button type="button" class="cal-rep-seg-btn ${mode === 'teacher' ? 'active' : ''}" role="tab" aria-selected="${mode === 'teacher'}" data-action="cal-rep-mode" data-mode="teacher" data-testid="cal-rep-mode-teacher">개별 교사 보기</button>
    </div>`;
  const gradeSelectHtml = `<label class="cal-rep-sel"><span>학년</span><select id="cal-rep-grade" class="text-input" data-testid="cal-rep-grade-select">${grades.map(g => `<option value="${escAttr(g)}"${g === gradeSel ? ' selected' : ''}>${esc(g)}</option>`).join('')}</select></label>`;
  const fixedGradeHtml = `<span class="cal-rep-fixed-grade" data-testid="cal-rep-fixed-grade">${icon('students', 14)} ${esc(gradeSel)} 담당</span>`;
  const teacherSelectHtml = `<label class="cal-rep-sel"><span>부서 · 교사</span><select id="cal-rep-teacher" class="text-input" data-testid="cal-rep-teacher-select"${teacherOpts.length ? '' : ' disabled'}>${teacherOpts.length ? teacherOpts.map(o => `<option value="${escAttr(o.id)}"${o.id === teacherId ? ' selected' : ''}>${esc(o.label)}</option>`).join('') : '<option value="">담당 교사 없음</option>'}</select></label>`;
  let gradeSelHtml = fixedGradeHtml, teacherSelHtml = teacherSelectHtml;
  if (isManager) {
    if (mode === 'all') { gradeSelHtml = ''; teacherSelHtml = ''; }
    else { gradeSelHtml = gradeSelectHtml; }
  } else if (kind === 'lead' && mode !== 'teacher') {
    /* 주교사: 학년 취합 보기에서는 부서·교사 선택을 숨기고 개별 교사 보기에서만 보여 준다 */
    teacherSelHtml = '';
  }
  return `<div class="cal-rep-controls" data-testid="cal-rep-controls">${seg}${gradeSelHtml}${teacherSelHtml}</div>`;
}

/* ---------- 네모 칸 클릭 상세 모달 ---------- */
function calRepEventModalHtml(ev) {
  const d = calRepEventDetail(ev);
  return `<small>${esc(calRepFmtDate(ev.date))}${ev.start_time ? ` ${esc(ev.start_time)}` : ''} · ${esc(ev.type)} · 작성 ${esc(ev.teacher_name || '')}</small>
    <b>${esc(ev.title || ev.type)}</b>
    ${d.head ? `<span class="cal-rep-ev-head">${esc(d.head)}</span>` : ''}
    ${d.body ? `<span>${esc(d.body)}</span>` : ''}
    ${d.notes ? `<small>특이사항: ${esc(d.notes)}</small>` : ''}`;
}
function openCalRepCellModal(sid, mkey) {
  const s = studentById(sid);
  const metric = CAL_REP_METRICS.find(m => m.key === mkey);
  if (!s || !metric) return;
  const anchor = state.calReportAnchor || todayYmd();
  const range = calWeekRange(anchor);
  const ctx = calRepWeekCtx(range.start, range.end);
  const st = calRepMetricState(ctx, s, metric);
  const ext = normalizeExternalStage(s.external_stage) || '';
  const col = calRepStageColors(ext);
  const onState = (st.state === 'done' || st.state === 'main');
  let body = '';
  if (metric.kind === 'activity') {
    if (st.events.length) {
      body = `<ul class="cal-rep-modal-list" data-testid="cal-rep-modal-list">${st.events.map(ev => `<li data-testid="cal-rep-modal-ev-${escAttr(ev.id)}">${calRepEventModalHtml(ev)}</li>`).join('')}</ul>`;
    } else {
      body = `<p class="cal-rep-modal-empty" data-testid="cal-rep-modal-empty">이 주(${esc(range.start)} ~ ${esc(range.end)})에 진행 완료된 ${esc(metric.label)} 기록이 없습니다.${st.planned ? ` 예정 일정 ${st.planned}건이 있습니다.` : ''}</p>`;
    }
  } else {
    const rec = st.record;
    if (!rec) body = `<p class="cal-rep-modal-empty" data-testid="cal-rep-modal-empty">${esc(metric.svc)}예배 출결 기록이 없습니다 (미기록).</p>`;
    else body = `<dl class="cal-rep-modal-dl">
        <dt>출결 상태</dt><dd data-testid="cal-rep-modal-status">${calRepAttChipHtml(rec)}</dd>
        <dt>사유</dt><dd data-testid="cal-rep-modal-reason">${esc(rec.reason || '—')}</dd>
        <dt>메모</dt><dd data-testid="cal-rep-modal-memo">${esc(rec.memo || '—')}</dd>
        <dt>기록</dt><dd>${esc(rec.recorded_by || '—')}${rec.updated_at ? ` · ${esc(formatDateTime(rec.updated_at))}` : ''}</dd>
      </dl>`;
  }
  const statesHtml = CAL_REP_METRICS.map(m => {
    const x = calRepMetricState(ctx, s, m);
    const on = x.state === 'done' || x.state === 'main';
    return `<span class="cal-rep-modal-state ${on ? 'is-on' : ''}" data-metric="${escAttr(m.key)}" data-state="${escAttr(x.state)}">${esc(m.num)} ${esc(m.short)} · ${esc(calRepStateText(x))}</span>`;
  }).join('');
  modalOpen(`
    <div class="modal-head"><h2>주간보고서 상세</h2><button type="button" class="icon-btn" data-action="modal-close" data-testid="cal-rep-modal-close" aria-label="닫기">${icon('x', 18)}</button></div>
    <div class="cal-rep-modal" data-testid="cal-rep-modal">
      <div class="cal-rep-modal-who">
        <b data-testid="cal-rep-modal-name">${esc(s.name)}</b>
        <span class="cal-rep-ext-badge" data-stage="${escAttr(ext)}" data-testid="cal-rep-modal-stage" style="--sq-lt:${col.lt};--sq-dk:${col.dk};--sq-ink:${col.ink}">외적 ${esc(ext || '미설정')}</span>
        <small data-testid="cal-rep-modal-scope">${esc(s.grade || '')} ${esc(s.department || '')}${s.club ? ` · ${esc(s.club)}` : ''}</small>
      </div>
      <div class="cal-rep-modal-metric"><span>${esc(metric.num)} ${esc(metric.label)}</span><span class="cal-rep-modal-state ${onState ? 'is-on' : ''}" data-testid="cal-rep-modal-state">${esc(calRepStateText(st))}</span></div>
      ${body}
      <div class="cal-rep-modal-states" data-testid="cal-rep-modal-states">${statesHtml}</div>
      <p class="cal-rep-modal-foot">대상 기간: ${esc(range.start)} ~ ${esc(range.end)}</p>
    </div>`);
}

/* ---------- 차주 계획 (주간보고서 하단 · 다음 주 월~일) ---------- */
function calRepNextWeekRange(range) {
  return { start: addDaysYmd(range.start, 7), end: addDaysYmd(range.end, 7) };
}
function calRepNextWeekPlan(students, staffSel, gradeSel, nextStart, nextEnd) {
  const stuById = {};
  (state.students || []).forEach(s => { stuById[s.id] = s; });
  const scopeIds = new Set((students || []).map(s => s.id));
  const gradeStaff = gradeSel ? new Set((state.staff || []).filter(x => x && x.grade === gradeSel).map(x => x.id)) : new Set();
  const inRange = (state.calendar || []).filter(ev => ev && ev.date && ev.date >= nextStart && ev.date <= nextEnd);
  const bySort = (a, b) => String(a.date + ' ' + (a.start_time || '')).localeCompare(String(b.date + ' ' + (b.start_time || '')));
  /* 학생 활동 예정 — 말씀데이트·심방·상담 중 상태가 '예정'이고 보고서 대상 학생이 연결된 일정 */
  const activities = inRange
    .filter(ev => !ev.is_shared && CAL_STUDENT_TYPES.includes(ev.type) && ev.status !== CAL_STATUS_DONE)
    .filter(ev => (Array.isArray(ev.student_ids) ? ev.student_ids : []).some(id => scopeIds.has(id)))
    .map(ev => {
      const ids = Array.isArray(ev.student_ids) ? ev.student_ids : [];
      const names = Array.isArray(ev.student_names) ? ev.student_names.slice() : [];
      const matched = ids.map((id, i) => ({ id, s: stuById[id] || null, name: names[i] || (stuById[id] || {}).name || id }))
        .filter(x => x.s && scopeIds.has(x.id));
      return { ev, matched };
    })
    .filter(x => x.matched.length)
    .sort((a, b) => bySort(a.ev, b.ev));
  /* 예정 행사(이벤트) — 유형 '행사'·'기타' 또는 전체 공유 일정 중 아직 완료되지 않은(예정/미진행) 것만. 완료된 행사는 차주 계획에서 제외 */
  const events = inRange.filter(ev => {
    if (ev.status === CAL_STATUS_DONE) return false;
    const isEventType = CAL_EVENT_PLAN_TYPES.includes(ev.type);
    if (!isEventType && ev.is_shared !== true) return false;
    if (ev.is_shared === true) return true;
    const sids = Array.isArray(ev.student_ids) ? ev.student_ids : [];
    if (staffSel) return ev.teacher_id === staffSel.id || sids.some(id => scopeIds.has(id));
    if (gradeSel) return gradeStaff.has(ev.teacher_id) || sids.some(id => { const s = stuById[id]; return s && s.grade === gradeSel; });
    return true;
  }).sort(bySort);
  const counts = { '말씀데이트': 0, '심방': 0, '상담': 0, '행사': events.length };
  activities.forEach(x => { if (Object.prototype.hasOwnProperty.call(counts, x.ev.type)) counts[x.ev.type] += 1; });
  return { nextStart, nextEnd, activities, events, counts };
}
function calEventKindLabel(ev) {
  const shared = ev && ev.is_shared === true;
  if (ev && ev.type === '행사') return shared ? '행사 · 전체' : '행사';
  if (shared) return '전체';
  return (ev && ev.type) || '';
}
function calRepNextWeekHtml(plan) {
  const fmtShort = ymd => { const d = parseYmd(ymd); return d ? `${d.getMonth() + 1}/${d.getDate()}` : ymd; };
  const titleRange = `다음 주 ${fmtShort(plan.nextStart)}~${fmtShort(plan.nextEnd)}`;
  const chipDefs = [['말씀데이트', 'worddate'], ['심방', 'visit'], ['상담', 'counsel'], ['행사', 'event']];
  const chips = chipDefs.map(([t, cls]) => `<span class="cal-rep-nw-chip t-${cls}" data-type="${escAttr(t)}" data-count="${plan.counts[t] || 0}" data-testid="cal-rep-nw-count-${escAttr(t)}">${esc(t)}${t === '행사' ? '' : ' 예정'} <b>${plan.counts[t] || 0}</b>건</span>`).join('');
  const empty = !plan.activities.length && !plan.events.length;
  const actRows = plan.activities.map(x => {
    const ev = x.ev;
    const names = x.matched.map(m => m.name).join(', ');
    const stageBadges = x.matched.map(m => {
      const ext = normalizeExternalStage(m.s.external_stage) || '';
      const col = calRepStageColors(ext);
      return `<span class="cal-rep-ext-badge" data-stage="${escAttr(ext)}" style="--sq-lt:${col.lt};--sq-dk:${col.dk};--sq-ink:${col.ink}">${esc(ext || '미설정')}</span>`;
    }).join(' ');
    const note = ev.memo || ev.activity || ev.title || '—';
    return `<tr class="cal-rep-nw-row" data-action="calendar-open" data-id="${escAttr(ev.id)}" data-testid="cal-rep-nw-act-${escAttr(ev.id)}" tabindex="0">
      <td data-label="일자">${esc(calRepFmtDate(ev.date))}${ev.start_time ? `<small class="cal-rep-td-sub">${esc(ev.start_time)}</small>` : ''}</td>
      <td data-label="구분"><span class="cal-rep-type-badge t-${CAL_TYPE_CLASS[ev.type] || 'etc'}">${esc(ev.type)}</span></td>
      <td data-label="대상 이름"><b>${esc(names)}</b></td>
      <td data-label="외적단계">${stageBadges || '—'}</td>
      <td data-label="내용/메모">${esc(note)}</td>
    </tr>`;
  }).join('');
  const evRows = plan.events.map(ev => {
    const planned = ev.status !== CAL_STATUS_DONE;
    const note = ev.memo || ev.activity || '—';
    return `<tr class="cal-rep-nw-row" data-action="calendar-open" data-id="${escAttr(ev.id)}" data-testid="cal-rep-nw-ev-${escAttr(ev.id)}" tabindex="0">
      <td data-label="일자·시간">${esc(calRepFmtDate(ev.date))}${ev.start_time ? `<small class="cal-rep-td-sub">${esc(ev.start_time)}${ev.end_time ? '~' + esc(ev.end_time) : ''}</small>` : ''}</td>
      <td data-label="구분"><span class="cal-rep-nw-kind">${esc(calEventKindLabel(ev))}</span> <span class="cal-rep-nw-status ${planned ? 'is-planned' : 'is-done'}">${planned ? '예정' : '완료'}</span></td>
      <td data-label="행사명"><b>${esc(ev.title || ev.type)}</b></td>
      <td data-label="내용/메모">${esc(note)}</td>
    </tr>`;
  }).join('');
  return `<section class="cal-rep-nextweek" data-testid="cal-rep-nextweek" data-next-start="${escAttr(plan.nextStart)}" data-next-end="${escAttr(plan.nextEnd)}">
    <header class="cal-rep-nw-head">
      <h3>차주 계획 <small data-testid="cal-rep-nw-range">(${esc(titleRange)} · ${esc(plan.nextStart)} ~ ${esc(plan.nextEnd)})</small></h3>
      <div class="cal-rep-nw-chips" data-testid="cal-rep-nw-chips">${chips}</div>
    </header>
    ${empty ? '<p class="cal-rep-nw-empty" data-testid="cal-rep-nw-empty">다음 주 등록된 예정 일정이 없습니다.</p>' : `
    <section class="cal-rep-nw-block" data-testid="cal-rep-nw-activities">
      <h4>학생 활동 예정 <span class="cal-rep-pill">${plan.activities.length}건</span></h4>
      ${plan.activities.length ? `<div class="cal-rep-table-wrap"><table class="cal-rep-table cal-rep-nw-table">
        <thead><tr><th>일자</th><th>구분</th><th>대상 이름</th><th>외적단계</th><th>내용/메모</th></tr></thead>
        <tbody>${actRows}</tbody>
      </table></div>` : '<p class="cal-rep-nw-sub-empty">다음 주 예정된 학생 활동(말씀데이트·심방·상담)이 없습니다.</p>'}
    </section>
    <section class="cal-rep-nw-block" data-testid="cal-rep-nw-events">
      <h4>예정 행사(이벤트) <span class="cal-rep-pill">${plan.events.length}건</span></h4>
      ${plan.events.length ? `<div class="cal-rep-table-wrap"><table class="cal-rep-table cal-rep-nw-table cal-rep-nw-evtable">
        <thead><tr><th>일자·시간</th><th>구분</th><th>행사명</th><th>내용/메모</th></tr></thead>
        <tbody>${evRows}</tbody>
      </table></div>` : '<p class="cal-rep-nw-sub-empty">다음 주 등록된 행사·이벤트가 없습니다.</p>'}
    </section>`}
  </section>`;
}
function buildNextWeekPlanText(plan) {
  const lines = [];
  lines.push(`■ 차주 계획 (다음 주 ${plan.nextStart} ~ ${plan.nextEnd})`);
  lines.push(`- 요약: 말씀데이트 예정 ${plan.counts['말씀데이트']}건 · 심방 예정 ${plan.counts['심방']}건 · 상담 예정 ${plan.counts['상담']}건 · 행사 ${plan.counts['행사']}건`);
  if (!plan.activities.length && !plan.events.length) { lines.push('- 다음 주 등록된 예정 일정이 없습니다.'); return lines.join('\n'); }
  lines.push('- 학생 활동 예정: ' + (plan.activities.length ? '' : '없음'));
  plan.activities.forEach(x => {
    const ev = x.ev;
    const who = x.matched.map(m => `${m.name}(외적 ${normalizeExternalStage(m.s.external_stage) || '미설정'})`).join(', ');
    const note = ev.memo || ev.activity || '';
    lines.push(`  · ${calRepFmtDate(ev.date)}${ev.start_time ? ' ' + ev.start_time : ''} [${ev.type}] ${who}${note ? ' — ' + note : ''}`);
  });
  lines.push('- 예정 행사·이벤트: ' + (plan.events.length ? '' : '없음'));
  plan.events.forEach(ev => {
    const note = ev.memo || ev.activity || '';
    lines.push(`  · ${calRepFmtDate(ev.date)}${ev.start_time ? ' ' + ev.start_time : ''} [${calEventKindLabel(ev)}] ${ev.title || ev.type} (${ev.status})${note ? ' — ' + note : ''}`);
  });
  return lines.join('\n');
}

/* =========================================================
   4-2-3. 보고서 기간 퀵 탭 (주간 · 월간 · 분기 · 연간)
   - 비교 분석(지난 기간 대비 ▲/▼/=) · SVG 꺾은선(흐름·비율) + 막대(건수·비교) + 100% 누적 막대
   - 회비 납부율(완납 ÷ 면제 제외 대상) 추이 · 과장 이상 전용 '전체 학년 비교' 보고서 (v8)
   ========================================================= */
const REP_PERIODS = [
  { id: 'week', label: '주간', prevLabel: '지난주', thisLabel: '이번 주', lastLabel: '지난 주' },
  { id: 'month', label: '월간', prevLabel: '지난달', thisLabel: '이번 달', lastLabel: '지난 달' },
  { id: 'quarter', label: '분기', prevLabel: '지난 분기', thisLabel: '이번 분기', lastLabel: '지난 분기' },
  { id: 'year', label: '연간', prevLabel: '지난해', thisLabel: '올해', lastLabel: '지난해' }
];
function repPeriod() { return ['week', 'month', 'quarter', 'year'].includes(state.calRepPeriod) ? state.calRepPeriod : 'week'; }
function repPeriodDef(period) { return REP_PERIODS.find(p => p.id === period) || REP_PERIODS[0]; }
function repRange(period, anchorYmd) { return attPeriodRange(period, anchorYmd || todayYmd()); }
function repPrevRangeOf(period, range) { return repRange(period, addDaysYmd(range.start, -1)); }
function repShiftReportAnchor(dir) {
  const period = repPeriod();
  const anchor = state.calReportAnchor || todayYmd();
  const r = repRange(period, anchor);
  state.calReportAnchor = dir > 0 ? addDaysYmd(r.end, 1) : addDaysYmd(r.start, -1);
  render();
}
function repJumpReportPrev() {
  const period = repPeriod();
  const anchor = state.calReportAnchor || todayYmd();
  const r = repRange(period, anchor);
  state.calReportAnchor = addDaysYmd(r.start, -1);
  render();
}
function repRangeLabel(period, range) {
  const s = parseYmd(range.start), e = parseYmd(range.end);
  if (period === 'week') {
    return `${s ? `${s.getFullYear()}.${pad2(s.getMonth() + 1)}.${pad2(s.getDate())}(${CAL_DOW_KO[s.getDay()]})` : range.start} ~ ${e ? `${pad2(e.getMonth() + 1)}.${pad2(e.getDate())}(${CAL_DOW_KO[e.getDay()]})` : range.end}`;
  }
  if (period === 'month') return monthLabel(range.start.slice(0, 7));
  if (period === 'quarter') {
    const q = Math.floor((Number(range.start.slice(5, 7)) - 1) / 3) + 1;
    return `${range.start.slice(0, 4)}년 ${q}분기 (${Number(range.start.slice(5, 7))}월~${Number(range.end.slice(5, 7))}월)`;
  }
  return `${range.start.slice(0, 4)}년 연간`;
}
function repMonthRange(month) {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { start: `${month}-01`, end: `${month}-${pad2(last)}` };
}
function repQuarterRange(y, q) {
  const sm = (q - 1) * 3 + 1, em = sm + 2;
  const last = new Date(y, em, 0).getDate();
  return { start: `${y}-${pad2(sm)}-01`, end: `${y}-${pad2(em)}-${pad2(last)}` };
}
function repMonthsBetween(start, end) {
  const out = [];
  const sm = String(start || '').slice(0, 7), em = String(end || '').slice(0, 7);
  if (!isValidMonth(sm) || !isValidMonth(em) || sm > em) return out;
  let m = sm, guard = 0;
  while (m <= em && guard < 60) { out.push(m); m = shiftMonth(m, 1); guard += 1; }
  return out;
}
/* 보고서 캐시: 대상 학생의 출결 · 완료 활동(말씀데이트·심방·상담) · 월별 회비 집계 */
function repBuildCache(students) {
  const ids = new Set((students || []).map(s => s.id));
  const recs = (state.attendance || []).filter(r => r && r.archived !== true && ids.has(r.student_id));
  const events = (state.calendar || []).filter(ev => ev && ev.status === CAL_STATUS_DONE && !ev.is_shared && CAL_STUDENT_TYPES.includes(ev.type) && Array.isArray(ev.student_ids) && ev.student_ids.some(id => ids.has(id)));
  const duesByMonth = new Map();
  (state.dues || []).forEach(x => {
    if (!x || !x.month || !ids.has(x.student_id)) return;
    let o = duesByMonth.get(x.month);
    if (!o) { o = { done: 0, unpaid: 0, exempt: 0 }; duesByMonth.set(x.month, o); }
    if (x.status === '완납') o.done += 1;
    else if (x.status === '미납') o.unpaid += 1;
    else if (x.status === '면제') o.exempt += 1;
  });
  return { ids, recs, events, count: (students || []).length, duesByMonth };
}
/* 회비 납부율 = 완납 ÷ (완납 + 미납) — 면제는 대상에서 제외 */
function repDuesStats(cache, months) {
  const out = { done: 0, unpaid: 0, exempt: 0, target: 0, rate: null, months: months || [] };
  (months || []).forEach(m => {
    const o = cache && cache.duesByMonth ? cache.duesByMonth.get(m) : null;
    if (!o) return;
    out.done += o.done; out.unpaid += o.unpaid; out.exempt += o.exempt;
  });
  out.target = out.done + out.unpaid;
  out.rate = out.target ? (out.done / out.target) * 100 : null;
  return out;
}
function repDuesRateOf(d) { return (d && d.target > 0) ? d.rate : null; }
function repStatsFrom(cache, start, end, duesMonths) {
  const recs = cache.recs.filter(r => r.date >= start && r.date <= end);
  const sun = attStats(recs.filter(r => r.service_type === '주일'));
  const wed = attStats(recs.filter(r => r.service_type === '수요'));
  const all = attStats(recs);
  const counts = { '말씀데이트': 0, '심방': 0, '상담': 0 };
  let totalEv = 0;
  cache.events.forEach(ev => {
    if (ev.date < start || ev.date > end) return;
    totalEv += 1;
    if (counts[ev.type] !== undefined) counts[ev.type] += 1;
  });
  const months = duesMonths || repMonthsBetween(start, end);
  const dues = repDuesStats(cache, months);
  return { sun, wed, all, counts, totalEv, start, end, recs, dues, count: cache.count };
}
function repDataBounds(cache) {
  let min = '', max = '';
  cache.recs.forEach(r => { if (r.date) { if (!min || r.date < min) min = r.date; if (!max || r.date > max) max = r.date; } });
  return { min: min || ATT_START_DATE, max: max || todayYmd() };
}
/* 기간별 추이 시리즈 (차트·표 공용) */
function repTrendSeries(period, anchor, cache) {
  const bounds = repDataBounds(cache);
  const points = [];
  if (period === 'week') {
    const cur = calWeekRange(anchor);
    for (let i = 7; i >= 0; i--) {
      const start = addDaysYmd(cur.start, -7 * i), end = addDaysYmd(cur.end, -7 * i);
      const sd = parseYmd(start);
      points.push({ label: `${sd.getMonth() + 1}/${sd.getDate()}`, start, end, stats: repStatsFrom(cache, start, end) });
    }
    return { points, unit: 'weeks' };
  }
  if (period === 'month') {
    /* 최근 12개월 (데이터 시작 월보다 앞서지 않음) */
    const baseMonth = String(anchor).slice(0, 7);
    let startM = shiftMonth(baseMonth, -11);
    const minMonth = bounds.min.slice(0, 7);
    if (startM < minMonth) startM = minMonth;
    let m = startM, guard = 0;
    while (m <= baseMonth && guard < 24) {
      guard += 1;
      const r = repMonthRange(m);
      points.push({ label: `${Number(m.slice(5, 7))}월`, month: m, start: r.start, end: r.end, stats: repStatsFrom(cache, r.start, r.end) });
      m = shiftMonth(m, 1);
    }
    return { points, unit: 'months' };
  }
  if (period === 'quarter') {
    const endRange = repRange('quarter', anchor);
    const ey = Number(endRange.start.slice(0, 4)), eq = Math.floor((Number(endRange.start.slice(5, 7)) - 1) / 3) + 1;
    const sy = Number(bounds.min.slice(0, 4)), sm = Number(bounds.min.slice(5, 7));
    const sq = Math.floor((sm - 1) / 3) + 1;
    let y = sy, q = sq, guard = 0;
    while (guard < 24) {
      guard += 1;
      const r = repQuarterRange(y, q);
      points.push({ label: `${String(y).slice(2)} ${q}Q`, start: r.start, end: r.end, stats: repStatsFrom(cache, r.start, r.end) });
      if (y === ey && q === eq) break;
      q += 1; if (q > 4) { q = 1; y += 1; }
      if (y > ey || (y === ey && q > eq)) break;
    }
    if (points.length < 2) {
      const py = eq === 1 ? ey - 1 : ey, pq = eq === 1 ? 4 : eq - 1;
      const r = repQuarterRange(py, pq);
      points.unshift({ label: `${String(py).slice(2)} ${pq}Q`, start: r.start, end: r.end, stats: repStatsFrom(cache, r.start, r.end) });
    }
    return { points, unit: 'quarters' };
  }
  /* year: 데이터가 있는 해의 1~12월 */
  const ay = Number(String(anchor).slice(0, 4));
  const ayMonth = String(anchor).slice(0, 7);
  let startM = `${ay}-01`;
  if (bounds.min > startM) startM = bounds.min.slice(0, 7);
  let endM = `${ay}-12`;
  if (ayMonth < endM) endM = ayMonth;
  if (bounds.max.slice(0, 7) < endM && bounds.max.slice(0, 4) >= String(ay)) endM = bounds.max.slice(0, 7);
  if (startM > endM) return { points, unit: 'months-year' };
  let m = startM, guard = 0;
  while (m <= endM && guard < 12) {
    guard += 1;
    const r = repMonthRange(m);
    points.push({ label: `${Number(m.slice(5, 7))}월`, month: m, start: r.start, end: r.end, stats: repStatsFrom(cache, r.start, r.end) });
    m = shiftMonth(m, 1);
  }
  return { points, unit: 'months-year' };
}
function repDeltaHtml(cur, prev, unit) {
  if (cur === null || cur === undefined) return '<span class="rep-delta none">–</span>';
  if (prev === null || prev === undefined) return '<span class="rep-delta none">비교 없음</span>';
  const d = cur - prev;
  const eps = unit === '%p' ? 0.05 : 0.0001;
  const unitTxt = unit === '%p' ? '%p' : unit === '명' ? '명' : '건';
  if (Math.abs(d) < eps) return '<span class="rep-delta same">= 0' + unitTxt + '</span>';
  const up = d > 0;
  const txt = unit === '%p' ? `${up ? '+' : ''}${d.toFixed(1)}%p` : `${up ? '+' : ''}${Math.round(d)}${unitTxt}`;
  return `<span class="rep-delta ${up ? 'up' : 'down'}">${up ? '▲' : '▼'} ${esc(txt)}</span>`;
}
function repRateOf(st) { return st && st.total ? st.mainRate : null; }
/* 직전 기간(prev)에 실제 기록이 있는지 — 없으면 모든 비교 배지를 '비교 없음'으로 통일 */
function repPrevHasData(prev) {
  return !!(prev && ((prev.all && prev.all.total > 0) || (prev.totalEv || 0) > 0 || (prev.dues && prev.dues.target > 0)));
}
function repCompareHtml(period, cur, prev, prevRange, compareLabel) {
  const pdef = repPeriodDef(period);
  const prevHasData = repPrevHasData(prev);
  const pv = (v) => prevHasData ? v : null;
  const duesCur = cur.dues || { rate: null, target: 0, done: 0 };
  const duesPrev = prev.dues || { rate: null, target: 0 };
  const duesPrevHas = prevHasData && duesPrev.rate !== null && duesPrev.rate !== undefined;
  const items = [
    { key: 'worddate', label: '말씀데이트 완료', cur: cur.counts['말씀데이트'], prev: pv(prev.counts['말씀데이트']), unit: '건', fmt: v => `${v}건`, prevTxt: prevHasData ? `${prev.counts['말씀데이트']}건` : '데이터 없음' },
    { key: 'visit', label: '심방 완료', cur: cur.counts['심방'], prev: pv(prev.counts['심방']), unit: '건', fmt: v => `${v}건`, prevTxt: prevHasData ? `${prev.counts['심방']}건` : '데이터 없음' },
    { key: 'counsel', label: '상담 완료', cur: cur.counts['상담'], prev: pv(prev.counts['상담']), unit: '건', fmt: v => `${v}건`, prevTxt: prevHasData ? `${prev.counts['상담']}건` : '데이터 없음' },
    { key: 'sun', label: '주일 출석률', cur: repRateOf(cur.sun), prev: pv(repRateOf(prev.sun)), unit: '%p', fmt: v => fmtRate(v), prevTxt: prevHasData && prev.sun.total ? fmtRate(prev.sun.mainRate) : '데이터 없음', sub: cur.sun.total ? `본예배 ${cur.sun.counts[ATT_MAIN_STATUS]}/${cur.sun.total}` : '기록 없음' },
    { key: 'wed', label: '수요 출석률', cur: repRateOf(cur.wed), prev: pv(repRateOf(prev.wed)), unit: '%p', fmt: v => fmtRate(v), prevTxt: prevHasData && prev.wed.total ? fmtRate(prev.wed.mainRate) : '데이터 없음', sub: cur.wed.total ? `본예배 ${cur.wed.counts[ATT_MAIN_STATUS]}/${cur.wed.total}` : '기록 없음' },
    { key: 'dues', label: period === 'week' ? '회비 납부율 (기준월)' : '회비 납부율', cur: repDuesRateOf(duesCur), prev: pv(repDuesRateOf(duesPrev)), unit: '%p', fmt: v => fmtRate(v), prevTxt: duesPrevHas ? fmtRate(duesPrev.rate) : '데이터 없음', sub: duesCur.target ? `완납 ${duesCur.done}/${duesCur.target} · 면제 제외` : '기록 없음', prevPrefix: period === 'week' ? '지난달' : pdef.prevLabel }
  ];
  const cards = items.map(it => {
    const delta = (it.cur === null || it.cur === undefined || it.prev === null || it.prev === undefined) ? 'none' : (Math.abs(it.cur - it.prev) < (it.unit === '%p' ? 0.05 : 0.0001) ? 0 : (it.cur > it.prev ? 1 : -1));
    return `<div class="rep-cmp-card ${it.cur === null ? 'is-empty' : ''}" data-testid="rep-cmp-${it.key}" data-cur="${it.cur === null ? '' : escAttr(String(it.cur))}" data-prev="${it.prev === null ? '' : escAttr(String(it.prev))}" data-delta="${delta}">
      <small class="rep-cmp-label">${esc(it.label)}</small>
      <b class="rep-cmp-value">${it.cur === null || it.cur === undefined ? '–' : esc(it.fmt(it.cur))}</b>
      <span class="rep-cmp-sub">${esc(it.sub || (it.unit === '건' ? '완료 일정' : ''))}</span>
      <div class="rep-cmp-foot"><span class="rep-cmp-prev">${esc((it.prevPrefix || pdef.prevLabel) + ' ' + it.prevTxt)}</span><span data-testid="rep-cmp-${it.key}-delta">${repDeltaHtml(it.cur, it.prev, it.unit)}</span></div>
    </div>`;
  }).join('');
  const prevLb = repRangeLabel(period, prevRange);
  const headNote = prevHasData ? compareLabel : `${prevLb} 기록 없음 — 비교 데이터 없음`;
  return `<section class="rep-cmp" data-testid="rep-compare" data-period="${escAttr(period)}" data-prev-has-data="${prevHasData ? '1' : '0'}">
    <header class="rep-block-head"><h3>${icon('trendUp', 16)} ${esc(pdef.prevLabel)} 대비 증감 <small>(비교 대상: ${esc(prevLb)})</small></h3><span class="rep-block-note">${esc(headNote || '')}</span></header>
    <div class="rep-cmp-grid" data-testid="rep-cmp-grid">${cards}</div>
  </section>`;
}
function repLegendHtml(items) {
  return `<div class="rep-legend" data-testid="rep-legend">${items.map(it => `<span class="rep-legend-item${it.dash ? ' is-dash' : ''}${it.target ? ' is-target' : ''}"${it.testid ? ` data-testid="${escAttr(it.testid)}"` : ''}>${it.dash ? `<i class="dash" style="border-top-color:${it.color}"></i>` : `<i style="background:${it.color}"></i>`}${esc(it.label)}</span>`).join('')}</div>`;
}
function repNiceMax(v) {
  if (!(v > 0)) return 5;
  const steps = [5, 10, 15, 20, 30, 40, 50, 60, 80, 100, 120, 150, 200, 250, 300, 400, 500, 600, 800, 1000, 1200, 1500, 2000, 2500, 3000, 4000, 5000];
  for (let i = 0; i < steps.length; i++) if (v <= steps[i]) return steps[i];
  return Math.ceil(v / 1000) * 1000;
}
/* 끝점 말풍선 알약 폭 추정 (v9 — 글자 수에 맞춰 밀린 픽셀 없이 들어가게) */
function repEndPillWidth(txt) {
  let w = 0;
  for (const ch of String(txt || '')) {
    const code = ch.codePointAt(0) || 0;
    w += ch === '%' ? 8.4 : ch === '.' ? 3.2 : ch === ',' ? 3.0 : (ch === '-' || ch === '–') ? 4.6 : ch === '+' ? 6.4 : code > 0x2E80 ? 10.2 : 5.9;
  }
  return Math.max(30, Math.ceil(w + 12));
}
function buildRepLineSvg(opts) {
  const compact = typeof window !== 'undefined' && (window.innerWidth || 1280) <= 640;
  /* 오른쪽 여백(padR)은 끝점 수치 말풍선 전용 공간: 말풍선을 마지막 점 오른쪽에 배치하고 세로 충돌을 피해 분산 */
  const W = compact ? 360 : 560, H = compact ? 216 : 236, padL = compact ? 34 : 44, padR = compact ? 62 : 68, padT = compact ? 26 : 30, padB = compact ? 36 : 42;
  const labels = opts.labels || [];
  const series = opts.series || [];
  const n = Math.max(1, labels.length);
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const yMax = opts.yMax || 100, yMin = 0;
  const xOf = i => n === 1 ? padL + innerW / 2 : padL + (innerW * i) / (n - 1);
  const yOf = v => padT + innerH - innerH * ((Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin));
  const ticks = opts.ticks || 4;
  let grid = '';
  for (let k = 0; k <= ticks; k++) {
    const val = yMin + ((yMax - yMin) * k) / ticks;
    const y = yOf(val).toFixed(1);
    grid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#e2e8f0" stroke-width="1"${k === 0 ? '' : ' stroke-dasharray="3 3"'}/>`;
    grid += `<text x="${padL - 7}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" class="rep-svg-tick">${opts.tickFmt ? esc(opts.tickFmt(val)) : Math.round(val)}</text>`;
  }
  let xlab = '';
  labels.forEach((lb, i) => { xlab += `<text x="${xOf(i).toFixed(1)}" y="${H - 16}" text-anchor="middle" class="rep-svg-xlab">${esc(lb)}</text>`; });
  const xEnd = xOf(n - 1);
  const valOf = (s, v) => s.fmt ? s.fmt(v) : (opts.valueFmt ? opts.valueFmt(v) : String(Math.round(v * 10) / 10));
  /* 끝점 라벨: 마지막 점의 값 — Y 충돌 방지(최소 간격 minGap) 후 오른쪽 여백에 배치 */
  const endLabels = [];
  series.forEach(s => {
    const v = s.values[n - 1];
    if (v === null || v === undefined || Number.isNaN(v)) return;
    const py = yOf(v);
    endLabels.push({ key: s.key, color: s.color, text: valOf(s, v), pointY: py, cy: py });
  });
  const minGap = compact ? 19 : 19;
  const topLim = padT - 8, botLim = H - padB + 1;
  endLabels.sort((a, b) => a.cy - b.cy);
  for (let i = 1; i < endLabels.length; i++) {
    if (endLabels[i].cy - endLabels[i - 1].cy < minGap) endLabels[i].cy = endLabels[i - 1].cy + minGap;
  }
  if (endLabels.length) {
    const li = endLabels.length - 1;
    if (endLabels[li].cy > botLim) {
      endLabels[li].cy = botLim;
      for (let i = li - 1; i >= 0; i--) {
        if (endLabels[i + 1].cy - endLabels[i].cy < minGap) endLabels[i].cy = endLabels[i + 1].cy - minGap;
      }
    }
    if (endLabels[0].cy < topLim) {
      endLabels[0].cy = topLim;
      for (let i = 1; i < endLabels.length; i++) {
        if (endLabels[i].cy - endLabels[i - 1].cy < minGap) endLabels[i].cy = endLabels[i - 1].cy + minGap;
      }
    }
  }
  let lines = '';
  let dots = '';
  let defs = '';
  let areas = '';
  const baseY = padT + innerH;
  series.forEach(s => {
    const segs = [];
    const runs = [];
    let run = [];
    let open = false;
    s.values.forEach((v, i) => {
      if (v === null || v === undefined || Number.isNaN(v)) { open = false; if (run.length) { runs.push(run); run = []; } return; }
      const x = xOf(i), y = yOf(v);
      segs.push(`${open ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`);
      run.push({ x, y });
      open = true;
    });
    if (run.length) runs.push(run);
    if (s.area && runs.length) {
      const gid = `repArea-${String(opts.testid || 'line').replace(/[^a-zA-Z0-9_-]/g, '')}-${String(s.key || 's').replace(/[^a-zA-Z0-9_-]/g, '')}`;
      defs += `<linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${s.color}" stop-opacity="0.24"/><stop offset="100%" stop-color="${s.color}" stop-opacity="0.02"/></linearGradient>`;
      runs.forEach(r => {
        if (r.length < 2) return;
        const d = r.map((p, k) => `${k ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
        areas += `<path class="rep-line-area" d="${d} L${r[r.length - 1].x.toFixed(1)} ${baseY.toFixed(1)} L${r[0].x.toFixed(1)} ${baseY.toFixed(1)} Z" fill="url(#${gid})" stroke="none" data-testid="rep-line-area-${escAttr(s.key)}"/>`;
      });
    }
    if (segs.length) lines += `<path d="${segs.join(' ')}" fill="none" stroke="${s.color}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"${s.dash ? ' stroke-dasharray="5 4"' : ''} data-testid="rep-line-path-${escAttr(s.key)}"/>`;
    s.values.forEach((v, i) => {
      if (v === null || v === undefined) return;
      const x = xOf(i), y = yOf(v);
      const valTxt = valOf(s, v);
      dots += `<g class="rep-svg-pt" data-series="${escAttr(s.key)}" data-index="${i}" data-value="${escAttr(String(v))}"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="#fff" stroke="${s.color}" stroke-width="2.4"><title>${esc(`${s.name} · ${labels[i] || ''} · ${valTxt}`)}</title></circle></g>`;
    });
  });
  /* v9s1: 주일·수요 목표선 (opts.targets { show, sunday, wednesday, grade }) — show=false면 목표선·라벨 없음 */
  let repTargetLines = '', repTargetLabels = '';
  const rtRaw = opts.targets && typeof opts.targets === 'object' ? opts.targets : null;
  const rtSun = rtRaw && rtRaw.show !== false ? attTargetNum(rtRaw.sunday) : null;
  const rtWed = rtRaw && rtRaw.show !== false ? attTargetNum(rtRaw.wednesday) : null;
  if (rtSun !== null && rtWed !== null) {
    const rtGrade = String(rtRaw.grade || '').trim();
    const rtMerged = rtSun === rtWed;
    const rtPrefix = rtGrade ? rtGrade + ' ' : '';
    const mkTarget = (val, color, testid, cls) => {
      const y = yOf(val).toFixed(1);
      return `<line class="rep-target-line${cls ? ' ' + cls : ''}" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${color}" stroke-width="1.5" stroke-dasharray="6 5" stroke-opacity="0.9" data-testid="${testid}" data-target="${val}"/>`;
    };
    repTargetLines = rtMerged ? mkTarget(rtSun, '#3b82f6', 'rep-target-sun', 'is-merged')
      : mkTarget(rtSun, '#60a5fa', 'rep-target-sun', 'is-sun') + mkTarget(rtWed, '#2dd4bf', 'rep-target-wed', 'is-wed');
    const rtFs = compact ? 9.4 : 10.2;
    const entries = rtMerged
      ? [{ val: rtSun, color: '#1d4ed8', testid: 'rep-target-sun-label', text: `${rtPrefix}목표 ${fmtGoalPct(rtSun)}` }]
      : [
          { val: rtSun, color: '#1d4ed8', testid: 'rep-target-sun-label', text: `${rtPrefix}주일 목표 ${fmtGoalPct(rtSun)}` },
          { val: rtWed, color: '#0f766e', testid: 'rep-target-wed-label', text: `${rtPrefix}수요 목표 ${fmtGoalPct(rtWed)}` }
        ];
    const rtClose = !rtMerged && Math.abs(rtSun - rtWed) < 5;
    const placed = [];
    const hit = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
    const rtRightEdge = W - padR - 8; /* 끝점 데이터 점·말풍선과 겹치지 않게 plot 안쪽 오른쪽 정렬 */
    entries.forEach((e, idx) => {
      const y = yOf(e.val);
      const tw = attEstTextW(e.text, rtFs);
      const th = 11;
      const yRows = rtClose && idx === 1 ? [y + 3, y - th - 3] : [y - th - 3, y + 3];
      let ly = null, useLeft = false;
      const rightX = Math.max(padL + 3, rtRightEdge - tw);
      for (const yy of yRows) {
        if (yy < 9 || yy + th > baseY - 1) continue;
        const box = { x: rightX, y: yy, w: tw, h: th };
        if (placed.some(p => hit(box, p))) continue;
        ly = yy; placed.push(box); break;
      }
      if (ly === null) {
        for (const yy of yRows) {
          if (yy < 9 || yy + th > baseY - 1) continue;
          const box = { x: padL + 4, y: yy, w: tw, h: th };
          if (placed.some(p => hit(box, p))) continue;
          ly = yy; useLeft = true; placed.push(box); break;
        }
      }
      if (ly === null) { ly = Math.max(9, Math.min(baseY - th - 1, yRows[0])); placed.push({ x: rightX, y: ly, w: tw, h: th }); }
      repTargetLabels += `<text x="${(useLeft ? padL + 4 : rtRightEdge).toFixed(1)}" y="${(ly + th - 2.2).toFixed(1)}" text-anchor="${useLeft ? 'start' : 'end'}" class="rep-target-label" fill="${e.color}" data-testid="${e.testid}" style="paint-order:stroke;stroke:#fff;stroke-width:3px;stroke-linejoin:round">${esc(e.text)}</text>`;
    });
  }
  let endLayer = '';
  endLabels.forEach(e => {
    const cy = Math.max(8, e.cy);
    const pw = repEndPillWidth(e.text);
    const ph = 17;
    let px;
    if (n > 1) px = Math.min(W - 2 - pw, xEnd + 6);
    else px = Math.max(2, Math.min(W - 2 - pw, xEnd - pw / 2));
    if (px < 2) px = 2;
    const cx = n > 1 ? px + pw / 2 : px + pw / 2;
    if (n > 1 && Math.abs(cy - e.pointY) > 2.5) {
      endLayer += `<line x1="${(xEnd + 4.2).toFixed(1)}" y1="${e.pointY.toFixed(1)}" x2="${(xEnd + 5.8).toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${e.color}" stroke-width="1.1" stroke-opacity="0.5" stroke-linecap="round" data-testid="rep-end-leader-${escAttr(e.key)}"/>`;
    }
    endLayer += `<rect class="rep-svg-pill" x="${px.toFixed(1)}" y="${(cy - ph / 2).toFixed(1)}" width="${pw}" height="${ph}" rx="${(ph / 2).toFixed(1)}" fill="${e.color}" data-series="${escAttr(e.key)}"/>`;
    endLayer += `<text x="${cx.toFixed(1)}" y="${(cy + 3.6).toFixed(1)}" text-anchor="middle" class="rep-svg-last" fill="#ffffff" data-series="${escAttr(e.key)}" data-cy="${cy.toFixed(1)}">${esc(e.text)}</text>`;
  });
  return `<svg class="rep-svg${compact ? ' is-compact' : ''}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escAttr(opts.label || '기간 추이 꺾은선 그래프')}" data-testid="${escAttr(opts.testid || 'rep-line-svg')}" preserveAspectRatio="xMidYMid meet">${defs ? `<defs>${defs}</defs>` : ''}${grid}${repTargetLines}${xlab}${areas}${lines}${dots}${repTargetLabels}${endLayer}</svg>`;
}
/* 그룹 세로 막대그래프 (건수·항목 비교용, SVG 직접 구현 · 외부 CDN 없음)
   - 값 라벨은 세로 회전(겹침 방지) · 그룹이 많으면 가로 스크롤 컨테이너(.rep-chart-scroll)로 감싼다 */
function buildRepBarSvg(opts) {
  const compact = typeof window !== 'undefined' && (window.innerWidth || 1280) <= 640;
  const labels = opts.labels || [];
  const series = opts.series || [];
  const n = Math.max(1, labels.length);
  const minSlot = opts.minSlot || 46;
  const padL = opts.padL || (compact ? 36 : 44), padR = opts.padR || (compact ? 12 : 16), padT = opts.padT || (compact ? 42 : 44), padB = opts.padB || (compact ? 32 : 36);
  const baseW = compact ? 360 : 560;
  const W = Math.max(baseW, Math.ceil(padL + padR + n * minSlot));
  const wide = W > baseW;
  const H = opts.height || (compact ? 218 : 236);
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const yMax = opts.yMax || 100, yMin = 0;
  const slot = innerW / n;
  const gap = 2;
  const maxBarW = opts.maxBarW || 22;
  const groupMax = Math.min(slot * 0.8, series.length * (maxBarW + gap) - gap);
  const barW = Math.max(3.5, Math.min(maxBarW, (groupMax - gap * (series.length - 1)) / Math.max(1, series.length)));
  const gW = barW * series.length + gap * (series.length - 1);
  const yOf = v => padT + innerH - innerH * ((Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin));
  const ticks = opts.ticks || 4;
  let grid = '';
  for (let k = 0; k <= ticks; k++) {
    const val = yMin + ((yMax - yMin) * k) / ticks;
    const y = yOf(val).toFixed(1);
    grid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#e2e8f0" stroke-width="1"${k === 0 ? '' : ' stroke-dasharray="3 3"'}/>`;
    grid += `<text x="${padL - 7}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" class="rep-svg-tick">${opts.tickFmt ? esc(opts.tickFmt(val)) : Math.round(val)}</text>`;
  }
  let xlab = '';
  labels.forEach((lb, i) => {
    const x = padL + slot * (i + 0.5);
    xlab += `<text x="${x.toFixed(1)}" y="${H - 12}" text-anchor="middle" class="rep-svg-xlab">${esc(lb)}</text>`;
  });
  const rotate = opts.rotateLabels !== undefined ? opts.rotateLabels : series.length > 1;
  let bars = '';
  let vals = '';
  series.forEach((s, si) => {
    (s.values || []).forEach((v, i) => {
      if (v === null || v === undefined || Number.isNaN(v)) return;
      const x = padL + slot * i + (slot - gW) / 2 + si * (barW + gap);
      const y = yOf(v);
      const h = Math.max(0.8, padT + innerH - y);
      const txt = s.fmt ? s.fmt(v) : (opts.valueFmt ? opts.valueFmt(v) : String(Math.round(v * 10) / 10));
      bars += `<rect class="rep-bar-rect" data-testid="rep-bar-${escAttr(opts.testid || 'bar')}-${escAttr(s.key)}-${i}" data-series="${escAttr(s.key)}" data-index="${i}" data-value="${escAttr(String(v))}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(3, barW / 3).toFixed(1)}" fill="${s.color}"><title>${esc(`${s.name} · ${labels[i] || ''} · ${txt}`)}</title></rect>`;
      if (opts.valueLabels === false) return;
      const cx = x + barW / 2;
      const ly = y - 4;
      if (rotate) {
        vals += `<text x="${(cx + 3).toFixed(1)}" y="${ly.toFixed(1)}" class="rep-bar-val" data-testid="rep-bar-val-${escAttr(opts.testid || 'bar')}-${escAttr(s.key)}-${i}" transform="rotate(-90 ${cx.toFixed(1)} ${ly.toFixed(1)})" text-anchor="start">${esc(txt)}</text>`;
      } else {
        vals += `<text x="${cx.toFixed(1)}" y="${ly.toFixed(1)}" class="rep-bar-val" data-testid="rep-bar-val-${escAttr(opts.testid || 'bar')}-${escAttr(s.key)}-${i}" text-anchor="middle">${esc(txt)}</text>`;
      }
    });
  });
  let avg = '';
  (opts.avgLines || []).forEach((a, ai) => {
    if (a.value === null || a.value === undefined || Number.isNaN(a.value)) return;
    const y = yOf(a.value).toFixed(1);
    avg += `<line class="rep-avg-line" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${a.color || '#334155'}" stroke-width="1.6" stroke-dasharray="6 5" data-testid="${escAttr(a.testid || ('rep-avg-line-' + ai))}" data-value="${escAttr(String(a.value))}"/>`;
  });
  return `<div class="rep-chart-scroll" data-testid="${escAttr((opts.testid || 'rep-bar') + '-scroll')}"><svg class="rep-svg rep-bar-svg${compact ? ' is-compact' : ''}${wide ? ' is-wide' : ''}"${wide ? ` style="min-width:${W}px"` : ''} viewBox="0 0 ${W} ${H}" role="img" aria-label="${escAttr(opts.label || '기간 비교 막대그래프')}" data-testid="${escAttr(opts.testid || 'rep-bar-svg')}" preserveAspectRatio="xMidYMid meet">${grid}${xlab}${avg}${bars}${vals}</svg></div>${wide ? `<p class="rep-scroll-hint" data-testid="${escAttr((opts.testid || 'rep-bar') + '-hint')}">← 좌우로 밀어서 전체 보기 →</p>` : ''}`;
}
function repDataTableHtml(labels, columns) {
  return `<div class="rep-table-wrap"><table class="rep-mini-table" data-testid="rep-mini-table"><thead><tr><th>기간</th>${columns.map(c => `<th>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${labels.map((lb, i) => `<tr><th>${esc(lb)}</th>${columns.map(c => `<td>${c.values[i] === null || c.values[i] === undefined ? '–' : esc(String(c.fmt ? c.fmt(c.values[i]) : c.values[i]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function repStackedBarHtml(title, stats, key, missing) {
  const total = stats.total + (missing || 0);
  if (!total) return `<div class="rep-stack-row" data-testid="rep-stack-${key}"><div class="rep-stack-head"><span class="rep-stack-title">${esc(title)}</span></div><p class="att-empty">기간 내 출결 기록이 없습니다.</p></div>`;
  const segs = ATT_STATUSES.map(st => ({ name: st, count: stats.counts[st], pct: (stats.counts[st] / total) * 100, color: ATT_STATUS_COLORS[st], ink: ATT_STATUS_INKS[st], border: ATT_STATUS_BORDERS[st], cls: ATT_STATUS_CLASS[st] }));
  if (missing > 0) segs.push({ name: '미기록', count: missing, pct: (missing / total) * 100, color: ATT_MISSING_COLOR, ink: ATT_MISSING_INK, border: '#cbd5e1', cls: 'missing' });
  const shortName = s => s.name === '당일 회관 교사대체' ? '회관대체' : s.name === '이외 교사 대체' ? '이외대체' : s.name;
  const segHtml = segs.filter(s => s.count > 0).map(s => `<button type="button" class="rep-stack-seg" style="width:${s.pct.toFixed(2)}%;background:${s.color};color:${s.ink}" data-action="rep-stack-detail" data-key="${escAttr(key)}" data-status="${escAttr(s.name)}" data-count="${s.count}" data-pct="${s.pct.toFixed(1)}" data-total="${total}" data-title="${escAttr(title)}" data-testid="rep-stack-seg-${key}-${escAttr(s.cls)}" aria-label="${escAttr(`${s.name} ${s.count}건 ${s.pct.toFixed(1)}%`)}" title="${escAttr(`${s.name} · ${s.count}건 · ${s.pct.toFixed(1)}%`)}">${s.pct >= 6 ? `<span>${esc(shortName(s))} ${s.pct.toFixed(1)}%</span>` : ''}</button>`).join('');
  const legendHtml = segs.map(s => `<button type="button" class="rep-stack-legend-item ${s.count ? '' : 'is-zero'}" data-action="rep-stack-detail" data-key="${escAttr(key)}" data-status="${escAttr(s.name)}" data-count="${s.count}" data-pct="${s.pct.toFixed(1)}" data-total="${total}" data-title="${escAttr(title)}" data-testid="rep-stack-legend-${key}-${escAttr(s.cls)}"><i style="background:${s.color};border-color:${s.border}"></i><span>${esc(s.name)}</span><b>${s.count}</b><small>${s.pct.toFixed(1)}%</small></button>`).join('');
  return `<div class="rep-stack-row" data-testid="rep-stack-${key}">
    <div class="rep-stack-head"><span class="rep-stack-title">${esc(title)}</span><small class="rep-stack-total">총 ${total}건</small></div>
    <div class="rep-stack-bar" role="img" aria-label="${escAttr(`${title} 출결 상태 100% 누적 막대`)}" data-testid="rep-stack-bar-${key}">${segHtml}</div>
    <div class="rep-stack-legend" data-testid="rep-stack-legend-box-${key}">${legendHtml}</div>
  </div>`;
}
/* 100% 누적 막대: 조각 안 라벨은 실제로 글자가 다 들어가는 조각에만 표시(안 들어가면 깨끗이 숨김 — 말줄임표·잘림 없음) */
function applyRepStackFits() {
  const segs = Array.from(document.querySelectorAll('.rep-stack-seg'));
  if (!segs.length) return;
  const items = [];
  segs.forEach(seg => { const sp = seg.querySelector('span'); if (sp) items.push({ seg, sp }); });
  if (!items.length) return;
  /* 먼저 전부 보여서 자연 폭을 측정한 뒤, 조각 폭(좌우 여유 5px씩 제외)보다 넓으면 숨긴다 */
  items.forEach(x => x.sp.classList.remove('is-fit-hidden'));
  items.forEach(x => {
    const avail = x.seg.clientWidth - 10;
    const need = Math.ceil(x.sp.getBoundingClientRect().width);
    if (x.seg.clientWidth > 0 && need > avail) x.sp.classList.add('is-fit-hidden');
  });
}
function openRepStackDetailModal(d) {
  const status = d.status;
  if (!status) return;
  const count = Number(d.count) || 0;
  const pct = d.pct || '0.0';
  const total = d.total || '';
  const title = d.title || '출결 상태';
  const isMissing = status === '미기록';
  const color = isMissing ? ATT_MISSING_COLOR : (ATT_STATUS_COLORS[status] || '#e5e7eb');
  const ink = isMissing ? ATT_MISSING_INK : (ATT_STATUS_INKS[status] || '#334155');
  const desc = isMissing ? '해당 예배 칸에 출결 기록이 없는 학생 수입니다.' : `${status} 상태로 기록된 예배 출석입니다.`;
  modalOpen(`
    <div class="modal-head"><h2>출결 상태 상세</h2><button type="button" class="icon-btn" data-action="modal-close" aria-label="닫기">${icon('x', 18)}</button></div>
    <div class="rep-stack-modal" data-testid="rep-stack-detail-modal">
      <span class="rep-stack-swatch" style="background:${color};color:${ink}">${esc(status)}</span>
      <b data-testid="rep-stack-detail-count">${count}건 · ${esc(String(pct))}%</b>
      <small>${esc(title)} · 전체 ${esc(String(total))}건 기준</small>
      <p class="modal-message">${esc(desc)}</p>
    </div>
    <div class="modal-actions"><button type="button" class="btn btn-ghost" data-action="modal-close" data-testid="rep-stack-detail-close">닫기</button></div>`);
}
function repExpectedMissing(cache, stats) {
  /* 기간 안의 예배 칸 수 × 학생 수 − 기록된 건수 = 미기록 */
  const keys = new Set();
  cache.recs.forEach(r => { if (r.date >= stats.start && r.date <= stats.end) keys.add(`${r.date}|${r.service_type}`); });
  const expected = keys.size * cache.count;
  return Math.max(0, expected - stats.all.total);
}
function repStackedSectionHtml(cache, cur, periodLabel) {
  const allMissing = repExpectedMissing(cache, cur);
  const sunKeys = new Set(); const wedKeys = new Set();
  cache.recs.forEach(r => { if (r.date >= cur.start && r.date <= cur.end) { if (r.service_type === '주일') sunKeys.add(r.date); else if (r.service_type === '수요') wedKeys.add(r.date); } });
  const sunMissing = Math.max(0, sunKeys.size * cache.count - cur.sun.total);
  const wedMissing = Math.max(0, wedKeys.size * cache.count - cur.wed.total);
  return `<section class="rep-card rep-stack-card" data-testid="rep-stacked-section">
    <header class="rep-block-head"><h3>${icon('listCheck', 16)} 출결 상태 100% 누적 막대 <small>(${esc(periodLabel)})</small></h3><span class="rep-block-note">막대 조각을 누르면 상세 · 색상은 5종 상태 공통 색</span></header>
    ${repStackedBarHtml(`전체 (${periodLabel})`, cur.all, 'all', allMissing)}
    ${repStackedBarHtml('주일예배', cur.sun, 'sun', sunMissing)}
    ${repStackedBarHtml('수요예배', cur.wed, 'wed', wedMissing)}
  </section>`;
}
/* 회비 납부율 추이 블록 (월간 · 분기 · 연간 보고서 공통) */
function repDuesTrendBlockHtml(period, tr, cur, prev, rangeLabel) {
  const pdef = repPeriodDef(period);
  const pts = tr.points || [];
  const labels = pts.map(p => p.label);
  const rates = pts.map(p => repDuesRateOf(p.stats.dues));
  const duesSeries = [{ key: 'dues', name: '회비 납부율', color: '#0284c7', values: rates, fmt: v => `${Math.round(v)}%` }];
  const rateSvg = buildRepBarSvg({ testid: 'rep-bar-dues', label: `${rangeLabel || ''} 회비 납부율 추이`, labels, series: duesSeries, yMax: 100, ticks: 4, tickFmt: v => `${Math.round(v)}%`, rotateLabels: false, minSlot: 42, maxBarW: 24 });
  const table = repDataTableHtml(labels, [
    { label: '납부율', values: rates, fmt: v => fmtRate(v) },
    { label: '완납', values: pts.map(p => p.stats.dues.done), fmt: v => `${v}건` },
    { label: '미납', values: pts.map(p => p.stats.dues.unpaid), fmt: v => `${v}건` },
    { label: '면제(제외)', values: pts.map(p => p.stats.dues.exempt), fmt: v => `${v}건` }
  ]);
  const curDues = cur.dues || { rate: null, done: 0, target: 0, unpaid: 0, exempt: 0 };
  const prevHas = repPrevHasData(prev) && prev.dues && prev.dues.rate !== null;
  return `<div class="rep-chart-block" data-testid="rep-chart-dues">
    <header class="rep-block-head"><h3>${icon('wallet', 16)} 회비 납부율 추이 <small>(완납 ÷ 면제 제외 대상)</small></h3><span class="rep-block-note">막대 = 기간별 회비 납부율(%)</span></header>
    <div class="rep-dues-summary" data-testid="rep-dues-summary">
      <div class="rep-dues-big"><small>이번 기간 납부율</small><b data-testid="rep-dues-rate">${curDues.rate === null ? '–' : fmtRate(curDues.rate)}</b></div>
      <div class="rep-dues-facts">
        <span>완납 <b>${curDues.done}</b>건</span>
        <span>대상 <b>${curDues.target}</b>건</span>
        <span>미납 <b>${curDues.unpaid}</b>건</span>
        <span>면제(제외) <b>${curDues.exempt}</b>건</span>
      </div>
      <div class="rep-dues-delta-wrap"><small>${esc(pdef.prevLabel)} ${prevHas ? fmtRate(prev.dues.rate) : '기록 없음'}</small><span data-testid="rep-dues-delta">${repDeltaHtml(curDues.rate, prevHas ? prev.dues.rate : null, '%p')}</span></div>
    </div>
    ${repLegendHtml([{ label: '회비 납부율 (%)', color: '#0284c7' }])}
    ${rateSvg}
    ${table}
  </div>`;
}
/* 주간 보고서용: 해당 기준월 회비 납부율 참고 카드 */
function repDuesRefCardHtml(cache, anchorYmd) {
  const m = String(anchorYmd || todayYmd()).slice(0, 7);
  const pm = shiftMonth(m, -1);
  const cur = repDuesStats(cache, [m]);
  const prev = repDuesStats(cache, [pm]);
  const prevHas = prev.target > 0;
  return `<section class="rep-card rep-dues-ref" data-testid="rep-dues-ref" data-month="${escAttr(m)}">
    <header class="rep-block-head"><h3>${icon('wallet', 16)} 회비 납부율 <small>(${esc(monthLabel(m))} 기준 · 완납 ÷ 면제 제외 대상)</small></h3><span class="rep-block-note">주간 보고서는 기준월 회비 기준입니다.</span></header>
    <div class="rep-dues-summary" data-testid="rep-dues-summary">
      <div class="rep-dues-big"><small>기준월 납부율</small><b data-testid="rep-dues-rate">${cur.rate === null ? '–' : fmtRate(cur.rate)}</b></div>
      <div class="rep-dues-facts">
        <span>완납 <b>${cur.done}</b>건</span>
        <span>대상 <b>${cur.target}</b>건</span>
        <span>미납 <b>${cur.unpaid}</b>건</span>
        <span>면제(제외) <b>${cur.exempt}</b>건</span>
      </div>
      <div class="rep-dues-delta-wrap"><small>지난달 ${prevHas && prev.rate !== null ? fmtRate(prev.rate) : '기록 없음'}</small><span data-testid="rep-dues-delta">${repDeltaHtml(cur.rate, prevHas ? prev.rate : null, '%p')}</span></div>
    </div>
    ${buildRepBarSvg({ testid: 'rep-bar-dues-ref', label: `${monthLabel(m)} 회비 납부율`, labels: [monthLabel(m)], series: [{ key: 'dues', name: '회비 납부율', color: '#0284c7', values: [cur.rate], fmt: v => `${Math.round(v)}%` }], yMax: 100, ticks: 4, tickFmt: v => `${Math.round(v)}%`, rotateLabels: false, minSlot: 100, maxBarW: 46, height: compactH(150) })}
  </section>`;
}
function compactH(h) { return (typeof window !== 'undefined' && (window.innerWidth || 1280) <= 640) ? 150 : h; }
function repChartsSectionHtml(period, anchor, cache, cur, prev, prevRange, targetGrade) {
  const tg = getAttTarget(targetGrade);
  const tr = repTrendSeries(period, anchor, cache);
  const pts = tr.points;
  const labels = pts.map(p => p.label);
  const sunVals = pts.map(p => repRateOf(p.stats.sun));
  const wedVals = pts.map(p => repRateOf(p.stats.wed));
  const wdVals = pts.map(p => p.stats.counts['말씀데이트']);
  const viVals = pts.map(p => p.stats.counts['심방']);
  const coVals = pts.map(p => p.stats.counts['상담']);
  const isYear = period === 'year';
  const yr = String(anchor).slice(0, 4);
  const attSeries = [
    { key: 'sun', name: '주일 출석률', color: '#2563eb', values: sunVals, fmt: v => `${v.toFixed(1)}%`, area: true },
    { key: 'wed', name: '수요 출석률', color: '#0d9488', values: wedVals, fmt: v => `${v.toFixed(1)}%` }
  ];
  const actColors = { '말씀데이트': '#7c3aed', '심방': '#ea580c', '상담': '#0891b2' };
  const actSeries = [
    { key: 'worddate', name: '말씀데이트', color: actColors['말씀데이트'], values: wdVals, fmt: v => `${v}건` },
    { key: 'visit', name: '심방', color: actColors['심방'], values: viVals, fmt: v => `${v}건` },
    { key: 'counsel', name: '상담', color: actColors['상담'], values: coVals, fmt: v => `${v}건` }
  ];
  const maxAct = Math.max(1, ...wdVals, ...viVals, ...coVals);
  const titleByPeriod = {
    week: ['최근 8주 예배 출석률 추이', '최근 8주 사역 활동 건수'],
    month: ['최근 12개월 예배 출석률 추이', '최근 12개월 사역 활동 건수'],
    quarter: ['분기별 예배 출석률 추이', '분기별 사역 활동 건수'],
    year: [`${yr}년 월별 예배 출석률 추이 (${pts.length ? pts[0].label + '~' + pts[pts.length - 1].label : ''})`, `${yr}년 월별 사역 활동 건수`]
  };
  if (!pts.length) {
    return `<section class="rep-card rep-chart-card" data-testid="rep-charts-section"><p class="att-empty">이 기간에 표시할 추이 데이터가 없습니다.</p></section>`;
  }
  const attSvg = buildRepLineSvg({
    testid: 'rep-line-attendance', label: titleByPeriod[period][0], labels,
    series: attSeries, yMax: 100, ticks: 4, tickFmt: v => `${Math.round(v)}%`, valueFmt: v => `${v.toFixed(1)}%`,
    targets: { show: tg.show, sunday: tg.sunday, wednesday: tg.wednesday, grade: tg.grade }
  });
  const attLegendItems = attSeries.map(s => ({ label: s.name, color: s.color }));
  if (tg.show) {
    const tPre = tg.grade ? `${tg.grade} ` : '';
    if (tg.sunday === tg.wednesday) {
      attLegendItems.push({ label: `${tPre}목표 ${fmtGoalPct(tg.sunday)} (점선)`, color: '#60a5fa', dash: true, target: true, testid: 'rep-target-legend-sun' });
    } else {
      attLegendItems.push({ label: `${tPre}주일 목표 ${fmtGoalPct(tg.sunday)} (점선)`, color: '#60a5fa', dash: true, target: true, testid: 'rep-target-legend-sun' });
      attLegendItems.push({ label: `${tPre}수요 목표 ${fmtGoalPct(tg.wednesday)} (점선)`, color: '#2dd4bf', dash: true, target: true, testid: 'rep-target-legend-wed' });
    }
  }
  const actBar = buildRepBarSvg({
    testid: 'rep-bar-activity', label: titleByPeriod[period][1], labels,
    series: actSeries, yMax: repNiceMax(maxAct), ticks: 4, tickFmt: v => `${Math.round(v)}`
  });
  let cumBlock = '';
  if (isYear) {
    const cum = arr => { let s = 0; return arr.map(v => (s += v)); };
    const cumSeries = actSeries.map(s => ({ ...s, key: s.key + '-cum', name: s.name + ' 누적', values: cum(s.values), fmt: v => `${v}건` }));
    const maxCum = Math.max(1, ...cumSeries.map(cs => cs.values[cs.values.length - 1] || 0));
    const cumSvg = buildRepLineSvg({
      testid: 'rep-line-activity-cum', label: `${yr}년 월별 누적 사역 활동 추이`, labels,
      series: cumSeries, yMax: repNiceMax(maxCum), ticks: 4, tickFmt: v => `${Math.round(v)}`, valueFmt: v => `${v}건`
    });
    cumBlock = `<div class="rep-chart-subblock" data-testid="rep-chart-activity-cum">
      <header class="rep-block-head"><h4>${icon('trendUp', 14)} ${esc(`${yr}년 월별 누적 사역 활동 추이`)}</h4><span class="rep-block-note">1월부터 누적한 성장 흐름 (꺾은선)</span></header>
      ${repLegendHtml(cumSeries.map(s => ({ label: s.name, color: s.color })))}
      ${cumSvg}
    </div>`;
  }
  const attTable = repDataTableHtml(labels, [
    { label: '주일 출석률', values: sunVals, fmt: v => `${v.toFixed(1)}%` },
    { label: '수요 출석률', values: wedVals, fmt: v => `${v.toFixed(1)}%` }
  ]);
  const actTable = repDataTableHtml(labels, actSeries.map(s => ({ label: s.name, values: s.values, fmt: v => `${v}건` })));
  const duesBlock = period === 'week' ? '' : repDuesTrendBlockHtml(period, tr, cur, prev, repRangeLabel(period, { start: pts[0].start, end: pts[pts.length - 1].end }));
  return `<section class="rep-card rep-chart-card" data-testid="rep-charts-section" data-period="${escAttr(period)}">
    <div class="rep-chart-block" data-testid="rep-chart-attendance">
      <header class="rep-block-head"><h3>${icon('trendUp', 16)} ${esc(titleByPeriod[period][0])}</h3><span class="rep-block-note">꺾은선 = 흐름·비율</span></header>
      ${repLegendHtml(attLegendItems)}
      ${attSvg}
      ${attTable}
    </div>
    <div class="rep-chart-block" data-testid="rep-chart-activity">
      <header class="rep-block-head"><h3>${icon('trendUp', 16)} ${esc(titleByPeriod[period][1])}</h3><span class="rep-block-note">그룹 막대 = 건수 비교</span></header>
      ${repLegendHtml(actSeries.map(s => ({ label: s.name, color: s.color })))}
      ${actBar}
      ${actTable}
      ${cumBlock}
    </div>
    ${duesBlock}
  </section>`;
}
/* 기간별 요약 타일 (월간·분기·연간 공통) */
function repPeriodTilesHtml(cur, prev) {
  /* 직전 기간 데이터가 없으면(예: 연간 2025년) 5개 타일 모두 '비교 없음' — 0건 대비 ▲ 계산 금지 */
  const prevHasData = repPrevHasData(prev);
  const pv = (v) => prevHasData ? v : null;
  const tile = (key, label, val, sub, deltaHtml) => `<div class="rep-tile-card" data-testid="rep-tile-${key}">
      <small>${esc(label)}</small><b>${esc(val)}</b><span class="rep-tile-sub">${esc(sub)}</span>${deltaHtml || ''}
    </div>`;
  return `<div class="rep-tiles-grid" data-testid="rep-period-tiles" data-prev-has-data="${prevHasData ? '1' : '0'}">
    ${tile('worddate', '말씀데이트 완료', `${cur.counts['말씀데이트']}건`, '진행 완료 일정', `<span class="rep-tile-delta" data-testid="rep-tile-worddate-delta">${repDeltaHtml(cur.counts['말씀데이트'], pv(prev.counts['말씀데이트']), '건')}</span>`)}
    ${tile('visit', '심방 완료', `${cur.counts['심방']}건`, '진행 완료 일정', `<span class="rep-tile-delta" data-testid="rep-tile-visit-delta">${repDeltaHtml(cur.counts['심방'], pv(prev.counts['심방']), '건')}</span>`)}
    ${tile('counsel', '상담 완료', `${cur.counts['상담']}건`, '진행 완료 일정', `<span class="rep-tile-delta" data-testid="rep-tile-counsel-delta">${repDeltaHtml(cur.counts['상담'], pv(prev.counts['상담']), '건')}</span>`)}
    ${tile('sun', '주일 출석률', cur.sun.total ? fmtRate(cur.sun.mainRate) : '–', cur.sun.total ? `본예배 ${cur.sun.counts[ATT_MAIN_STATUS]}/${cur.sun.total}` : '기록 없음', `<span class="rep-tile-delta" data-testid="rep-tile-sun-delta">${repDeltaHtml(repRateOf(cur.sun), pv(repRateOf(prev.sun)), '%p')}</span>`)}
    ${tile('wed', '수요 출석률', cur.wed.total ? fmtRate(cur.wed.mainRate) : '–', cur.wed.total ? `본예배 ${cur.wed.counts[ATT_MAIN_STATUS]}/${cur.wed.total}` : '기록 없음', `<span class="rep-tile-delta" data-testid="rep-tile-wed-delta">${repDeltaHtml(repRateOf(cur.wed), pv(repRateOf(prev.wed)), '%p')}</span>`)}
  </div>`;
}
function repPeriodReportText(period, rangeLabel, prevLabel, cur, prev, cache) {
  const pdef = repPeriodDef(period);
  const lines = [];
  lines.push(`■ ${rangeLabel} ${pdef.label} 보고서`);
  const prevOk = repPrevHasData(prev);
  const cntDelta = (k) => { const d = cur.counts[k] - prev.counts[k]; return `${d >= 0 ? '+' : ''}${d}건`; };
  lines.push(prevOk
    ? `- 말씀데이트 ${cur.counts['말씀데이트']}건 · 심방 ${cur.counts['심방']}건 · 상담 ${cur.counts['상담']}건 (${pdef.prevLabel} 대비: 말씀데이트 ${cntDelta('말씀데이트')} · 심방 ${cntDelta('심방')} · 상담 ${cntDelta('상담')})`
    : `- 말씀데이트 ${cur.counts['말씀데이트']}건 · 심방 ${cur.counts['심방']}건 · 상담 ${cur.counts['상담']}건 (${pdef.prevLabel} 기록 없음 — 비교 없음)`);
  lines.push(`- 주일 출석률 ${cur.sun.total ? fmtRate(cur.sun.mainRate) : '–'} (본예배 ${cur.sun.counts[ATT_MAIN_STATUS]}/${cur.sun.total}, ${pdef.prevLabel} ${prevOk && prev.sun.total ? fmtRate(prev.sun.mainRate) : '기록 없음'})`);
  lines.push(`- 수요 출석률 ${cur.wed.total ? fmtRate(cur.wed.mainRate) : '–'} (본예배 ${cur.wed.counts[ATT_MAIN_STATUS]}/${cur.wed.total}, ${pdef.prevLabel} ${prevOk && prev.wed.total ? fmtRate(prev.wed.mainRate) : '기록 없음'})`);
  const dCur = cur.dues || { rate: null, done: 0, target: 0, unpaid: 0, exempt: 0 };
  const dPrev = prev.dues || { rate: null };
  const dPrevTxt = (prevOk && dPrev.rate !== null && dPrev.rate !== undefined) ? fmtRate(dPrev.rate) : '기록 없음';
  lines.push(`- 회비 납부율 ${dCur.rate === null ? '–' : fmtRate(dCur.rate)} (완납 ${dCur.done}/${dCur.target} · 면제 제외, ${pdef.prevLabel} ${dPrevTxt})`);
  lines.push(`- 출결 상태 분포: ${ATT_STATUSES.map(s => `${s} ${cur.all.counts[s]}건(${cur.all.total ? (cur.all.counts[s] / cur.all.total * 100).toFixed(1) : '0.0'}%)`).join(' · ')}`);
  const reasons7 = ATT_REASONS.map(r => `${r} ${cur.all.reasons[r]}`).join(' · ');
  lines.push(`- 사유 7종: ${reasons7} (합계 ${cur.all.reasonTotal}건)`);
  const tr = repTrendSeries(period, state.calReportAnchor || todayYmd(), cache);
  if (tr.points.length) {
    lines.push(`- 추이 (${tr.points.map(p => p.label).join(', ')}):`);
    tr.points.forEach(p => {
      const dr = repDuesRateOf(p.stats.dues);
      lines.push(`  · ${p.label}: 주일 ${repRateOf(p.stats.sun) === null ? '–' : fmtRate(p.stats.sun.mainRate)} · 수요 ${repRateOf(p.stats.wed) === null ? '–' : fmtRate(p.stats.wed.mainRate)} · 회비 ${dr === null ? '–' : fmtRate(dr)} · 말씀데이트 ${p.stats.counts['말씀데이트']}건 · 심방 ${p.stats.counts['심방']}건 · 상담 ${p.stats.counts['상담']}건`);
    });
  }
  return lines.join('\n');
}

/* ---------- 전체 학년 비교 (과장 이상 전용 · v8) ---------- */
function repMissedMonths(period, range, anchor) {
  const anchorMonth = String(anchor || todayYmd()).slice(0, 7);
  let endM;
  if (period === 'week' || period === 'month') endM = anchorMonth;
  else if (period === 'quarter') endM = String(range.end).slice(0, 7);
  else endM = `${String(range.start).slice(0, 4)}-12`;
  return [shiftMonth(endM, -1), endM];
}
/* 두 달 연속 미만남 = 그 두 달에 말씀데이트·심방 완료가 한 번도 없는 학생 */
function repMissedCount(cache, months) {
  const set = new Set();
  cache.events.forEach(ev => {
    if (ev.type !== '말씀데이트' && ev.type !== '심방') return;
    const m = String(ev.date || '').slice(0, 7);
    if (!months.includes(m)) return;
    (ev.student_ids || []).forEach(id => { if (cache.ids.has(id)) set.add(id); });
  });
  let cnt = 0;
  cache.ids.forEach(id => { if (!set.has(id)) cnt += 1; });
  return cnt;
}
function repAllKpiHtml(cur, prev, period, prevRange, missedCur, missedPrev, missedMonths) {
  const pdef = repPeriodDef(period);
  const prevHas = repPrevHasData(prev);
  const pv = v => prevHas ? v : null;
  const duesCur = cur.dues || { rate: null, done: 0, target: 0 };
  const duesPrev = prev.dues || { rate: null };
  const mTxt = `${Number(missedMonths[0].slice(5, 7))}·${Number(missedMonths[1].slice(5, 7))}월`;
  const items = [
    { key: 'sun', label: '주일 출석률', cur: repRateOf(cur.sun), prev: pv(repRateOf(prev.sun)), unit: '%p', fmt: v => fmtRate(v), sub: cur.sun.total ? `본예배 ${cur.sun.counts[ATT_MAIN_STATUS]}/${cur.sun.total}` : '기록 없음', prevTxt: prevHas && prev.sun.total ? fmtRate(prev.sun.mainRate) : '기록 없음' },
    { key: 'wed', label: '수요 출석률', cur: repRateOf(cur.wed), prev: pv(repRateOf(prev.wed)), unit: '%p', fmt: v => fmtRate(v), sub: cur.wed.total ? `본예배 ${cur.wed.counts[ATT_MAIN_STATUS]}/${cur.wed.total}` : '기록 없음', prevTxt: prevHas && prev.wed.total ? fmtRate(prev.wed.mainRate) : '기록 없음' },
    { key: 'dues', label: '회비 납부율', cur: repDuesRateOf(duesCur), prev: pv(repDuesRateOf(duesPrev)), unit: '%p', fmt: v => fmtRate(v), sub: duesCur.target ? `완납 ${duesCur.done}/${duesCur.target} · 면제 제외` : '기록 없음', prevTxt: (prevHas && duesPrev.rate !== null && duesPrev.rate !== undefined) ? fmtRate(duesPrev.rate) : '기록 없음', prevPrefix: period === 'week' ? '지난달' : pdef.prevLabel },
    { key: 'worddate', label: '말씀데이트 완료', cur: cur.counts['말씀데이트'], prev: pv(prev.counts['말씀데이트']), unit: '건', fmt: v => `${v}건`, sub: '진행 완료 일정', prevTxt: prevHas ? `${prev.counts['말씀데이트']}건` : '기록 없음' },
    { key: 'visit', label: '심방 완료', cur: cur.counts['심방'], prev: pv(prev.counts['심방']), unit: '건', fmt: v => `${v}건`, sub: '진행 완료 일정', prevTxt: prevHas ? `${prev.counts['심방']}건` : '기록 없음' },
    { key: 'counsel', label: '상담 완료', cur: cur.counts['상담'], prev: pv(prev.counts['상담']), unit: '건', fmt: v => `${v}건`, sub: '진행 완료 일정', prevTxt: prevHas ? `${prev.counts['상담']}건` : '기록 없음' },
    { key: 'missed', label: '두 달 연속 미만남', cur: missedCur, prev: prevHas ? missedPrev : null, unit: '명', fmt: v => `${v}명`, sub: `${mTxt} 말씀데이트·심방 0회`, prevTxt: prevHas ? `${missedPrev}명` : '기록 없음', tone: missedCur ? 'warn' : '' }
  ];
  const cards = items.map(it => {
    const isNull = it.cur === null || it.cur === undefined;
    return `<div class="rep-kpi-card${it.tone ? ' tone-' + it.tone : ''}" data-testid="rep-all-kpi-${it.key}" data-key="${escAttr(it.key)}" data-cur="${isNull ? '' : escAttr(String(it.cur))}" data-prev="${it.prev === null || it.prev === undefined ? '' : escAttr(String(it.prev))}">
      <small>${esc(it.label)}</small>
      <b>${isNull ? '–' : esc(it.fmt(it.cur))}</b>
      <span class="rep-kpi-sub">${esc(it.sub || '')}</span>
      <div class="rep-kpi-foot"><span class="rep-kpi-prev">${esc((it.prevPrefix || pdef.prevLabel) + ' ' + it.prevTxt)}</span><span data-testid="rep-all-kpi-${it.key}-delta">${repDeltaHtml(it.cur, it.prev, it.unit)}</span></div>
    </div>`;
  }).join('');
  const prevLb = repRangeLabel(period, prevRange);
  return `<section class="rep-card rep-kpi-card-wrap" data-testid="rep-all-kpis" data-prev-has-data="${prevHas ? '1' : '0'}">
    <header class="rep-block-head"><h3>${icon('trendUp', 16)} 전체 학생회 요약 <small>(KPI 6종 + 두 달 연속 미만남)</small></h3><span class="rep-block-note">${esc(prevHas ? `${pdef.prevLabel}(${prevLb}) 대비` : `${prevLb} 기록 없음 — 비교 없음`)}</span></header>
    <div class="rep-kpi-grid" data-testid="rep-kpi-grid">${cards}</div>
  </section>`;
}
function repAllGradeAttHtml(gradeCtx, curAll) {
  const labels = gradeCtx.map(x => x.g);
  const sunVals = gradeCtx.map(x => repRateOf(x.cur.sun));
  const wedVals = gradeCtx.map(x => repRateOf(x.cur.wed));
  const avgSun = repRateOf(curAll.sun), avgWed = repRateOf(curAll.wed);
  const svg = buildRepBarSvg({
    testid: 'rep-all-grade-att', label: '학년별 주일·수요 예배 출석률 비교', labels, minSlot: 54, maxBarW: 20,
    series: [
      { key: 'sun', name: '주일 출석률', color: '#2563eb', values: sunVals, fmt: v => `${v.toFixed(1)}%` },
      { key: 'wed', name: '수요 출석률', color: '#0d9488', values: wedVals, fmt: v => `${v.toFixed(1)}%` }
    ],
    yMax: 100, ticks: 4, tickFmt: v => `${Math.round(v)}%`,
    avgLines: [
      { value: avgSun, color: '#1d4ed8', testid: 'rep-all-avg-sun' },
      { value: avgWed, color: '#0f766e', testid: 'rep-all-avg-wed' }
    ]
  });
  return `<section class="rep-card rep-chart-card" data-testid="rep-all-grade-att-section">
    <header class="rep-block-head"><h3>${icon('trendUp', 16)} 학년별 주일 · 수요 예배 출석률 비교 <small>(본예배 ÷ 전체 기록)</small></h3><span class="rep-block-note" data-testid="rep-all-avg-note">점선 = 전체 평균 · 주일 ${avgSun === null ? '–' : fmtRate(avgSun)} · 수요 ${avgWed === null ? '–' : fmtRate(avgWed)}</span></header>
    ${repLegendHtml([{ label: '주일 출석률', color: '#2563eb' }, { label: '수요 출석률', color: '#0d9488' }, { label: '전체 평균 (점선)', color: '#334155' }])}
    ${attTargetCustomChipsHtml(gradeCtx)}
    ${svg}
  </section>`;
}
/* 전체 학년 비교에서 학년별로 개별 설정된 목표가 있을 때만 보여 주는 칩 (show=false면 숨김) */
function attTargetCustomChipsHtml(gradeCtx) {
  const tAll = getAttTarget('');
  if (!tAll.show) return '';
  const custom = (gradeCtx || []).map(x => ({ g: x.g, t: getAttTarget(x.g) })).filter(x => x.t.custom);
  if (!custom.length) return '';
  return `<div class="rep-target-chips" data-testid="rep-all-grade-targets">${icon('target', 14)}<b>학년별 개별 목표</b>${custom.map(x => `<span class="rep-target-chip" data-testid="rep-all-grade-target-${escAttr(x.g)}"><b>${esc(x.g)}</b> 주일 ${fmtGoalPct(x.t.sunday)} · 수요 ${fmtGoalPct(x.t.wednesday)}</span>`).join('')}</div>`;
}
function repAllGradeDuesHtml(gradeCtx, period, prevRange, anchorMonth) {
  const labels = gradeCtx.map(x => x.g);
  const rates = gradeCtx.map(x => repDuesRateOf(x.cur.dues));
  const svg = buildRepBarSvg({
    testid: 'rep-all-grade-dues', label: '학년별 회비 납부율 비교', labels, minSlot: 46, rotateLabels: false, maxBarW: 24,
    series: [{ key: 'dues', name: '회비 납부율', color: '#0284c7', values: rates, fmt: v => `${Math.round(v)}%` }],
    yMax: 100, ticks: 4, tickFmt: v => `${Math.round(v)}%`
  });
  const rows = gradeCtx.map(x => {
    const d = x.cur.dues;
    const pd = x.prev.dues || { rate: null };
    const pHas = repPrevHasData(x.prev) && pd.rate !== null && pd.rate !== undefined;
    return `<tr data-testid="rep-all-grade-dues-row-${x.gi}"><th>${esc(x.g)}</th><td>${d.done}</td><td>${d.target}</td><td>${d.unpaid}</td><td>${d.exempt}</td><td><b>${d.rate === null ? '–' : fmtRate(d.rate)}</b></td><td>${repDeltaHtml(d.rate, pHas ? pd.rate : null, '%p')}</td></tr>`;
  }).join('');
  const note = period === 'week'
    ? `주간 탭은 기준월(${monthLabel(anchorMonth)}) 회비 기준입니다.`
    : `직전 기간(${repRangeLabel(period, prevRange)}) 대비 증감 포함 · 면제는 대상에서 제외`;
  return `<section class="rep-card rep-chart-card" data-testid="rep-all-grade-dues-section">
    <header class="rep-block-head"><h3>${icon('wallet', 16)} 학년별 회비 납부율 비교 <small>(완납 ÷ 면제 제외 대상)</small></h3><span class="rep-block-note" data-testid="rep-all-grade-dues-note">${esc(note)}</span></header>
    ${repLegendHtml([{ label: '회비 납부율 (%)', color: '#0284c7' }])}
    ${svg}
    <div class="rep-table-wrap"><table class="rep-mini-table rep-summary-table" data-testid="rep-all-grade-dues-table">
      <thead><tr><th>학년</th><th>완납</th><th>대상</th><th>미납</th><th>면제(제외)</th><th>납부율</th><th>직전 대비</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </section>`;
}
function repAllGradeActHtml(gradeCtx) {
  const labels = gradeCtx.map(x => x.g);
  const wdVals = gradeCtx.map(x => x.cur.counts['말씀데이트']);
  const viVals = gradeCtx.map(x => x.cur.counts['심방']);
  const coVals = gradeCtx.map(x => x.cur.counts['상담']);
  const maxAct = Math.max(1, ...wdVals, ...viVals, ...coVals);
  const svg = buildRepBarSvg({
    testid: 'rep-all-grade-act', label: '학년별 사역 활동 건수 비교', labels, minSlot: 62, maxBarW: 16,
    series: [
      { key: 'worddate', name: '말씀데이트', color: '#7c3aed', values: wdVals, fmt: v => `${v}건` },
      { key: 'visit', name: '심방', color: '#ea580c', values: viVals, fmt: v => `${v}건` },
      { key: 'counsel', name: '상담', color: '#0891b2', values: coVals, fmt: v => `${v}건` }
    ],
    yMax: repNiceMax(maxAct), ticks: 4, tickFmt: v => `${Math.round(v)}`
  });
  return `<section class="rep-card rep-chart-card" data-testid="rep-all-grade-act-section">
    <header class="rep-block-head"><h3>${icon('trendUp', 16)} 학년별 사역 활동 건수 비교 <small>(진행 완료 일정)</small></h3><span class="rep-block-note">말씀데이트 · 심방 · 상담</span></header>
    ${repLegendHtml([{ label: '말씀데이트', color: '#7c3aed' }, { label: '심방', color: '#ea580c' }, { label: '상담', color: '#0891b2' }])}
    ${svg}
  </section>`;
}
function repAllSummaryHtml(gradeCtx, curAll, missedCur, missedAll) {
  const rateCell = st => repRateOf(st) === null ? '–' : fmtRate(repRateOf(st));
  const duesCell = d => repDuesRateOf(d) === null ? '–' : fmtRate(d.rate);
  const tAll = getAttTarget('');
  const showTarget = tAll.show;
  const targetCell = g => {
    const t = getAttTarget(g);
    if (!t.custom) return '–';
    return `<b>${fmtGoalPct(t.sunday)} / ${fmtGoalPct(t.wednesday)}</b>`;
  };
  const rows = gradeCtx.map(x => `<tr data-testid="rep-all-summary-row-${x.gi}">
      <th><button type="button" class="rep-grade-link" data-action="cal-rep-grade-jump" data-grade="${escAttr(x.g)}" data-testid="rep-all-grade-link-${x.gi}" title="${escAttr(x.g)} 학년 취합 보기로 이동">${esc(x.g)} <span aria-hidden="true">→</span></button></th>
      <td>${x.cur.count}명</td>
      <td>${rateCell(x.cur.sun)}</td>
      <td>${rateCell(x.cur.wed)}</td>
      ${showTarget ? `<td data-testid="rep-all-summary-target-${x.gi}">${targetCell(x.g)}</td>` : ''}
      <td>${duesCell(x.cur.dues)}</td>
      <td>${x.cur.counts['말씀데이트']}건</td>
      <td>${x.cur.counts['심방']}건</td>
      <td>${x.cur.counts['상담']}건</td>
      <td>${x.missed}명</td>
    </tr>`).join('');
  return `<section class="rep-card" data-testid="rep-all-summary">
    <header class="rep-block-head"><h3>${icon('students', 16)} 학년별 비교 요약표 <small>(학년을 누르면 학년 취합 보기로 이동)</small></h3><span class="rep-block-note">두 달 미만남 = 최근 두 달 말씀데이트·심방 0회</span></header>
    <div class="rep-table-wrap"><table class="rep-mini-table rep-summary-table" data-testid="rep-all-summary-table">
      <thead><tr><th>학년</th><th>인원</th><th>주일</th><th>수요</th>${showTarget ? '<th>목표 (주일/수요)</th>' : ''}<th>회비 납부율</th><th>말씀데이트</th><th>심방</th><th>상담</th><th>두 달 미만남</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr class="rep-summary-total" data-testid="rep-all-summary-total">
        <th>전체</th><td>${curAll.count}명</td><td>${rateCell(curAll.sun)}</td><td>${rateCell(curAll.wed)}</td>${showTarget ? `<td data-testid="rep-all-summary-target-total">${fmtGoalPct(tAll.overall.sunday)} / ${fmtGoalPct(tAll.overall.wednesday)}</td>` : ''}<td>${duesCell(curAll.dues)}</td>
        <td>${curAll.counts['말씀데이트']}건</td><td>${curAll.counts['심방']}건</td><td>${curAll.counts['상담']}건</td><td>${missedCur}명</td>
      </tr></tfoot>
    </table></div>
    <p class="rep-scroll-hint" data-testid="rep-all-summary-hint">← 표를 좌우로 밀어 전체 열 보기 →</p>
  </section>`;
}
function repAllGradesBodyHtml(period, anchor, range, rangeLabel, prevRange, allCtx) {
  const { gradeCtx, allCache, cur, prev, missedCur, missedPrev, missedMonthsCur, anchorMonth } = allCtx;
  const prevHas = repPrevHasData(prev);
  const pv = v => prevHas ? v : null;
  const stackRows = [];
  const allMissing = repExpectedMissing(allCache, cur);
  stackRows.push(`<div class="rep-stack-row-wrap" data-testid="rep-all-stack-row-all">${repStackedBarHtml(`전체 (${cur.count}명)`, cur.all, 'all', allMissing)}</div>`);
  gradeCtx.forEach(x => {
    stackRows.push(`<div class="rep-stack-row-wrap" data-testid="rep-all-stack-row-${x.gi}">${repStackedBarHtml(`${x.g} (${x.cur.count}명)`, x.cur.all, `g-${x.gi}`, repExpectedMissing(x.cache, x.cur))}</div>`);
  });
  const stackHtml = `<section class="rep-card rep-stack-card" data-testid="rep-all-grade-stack">
    <header class="rep-block-head"><h3>${icon('listCheck', 16)} 학년별 출결 상태 100% 누적 막대 <small>(${esc(rangeLabel)})</small></h3><span class="rep-block-note">전체 1줄 + 중1~고3 6줄 · 막대 조각을 누르면 상세</span></header>
    ${stackRows.join('')}
  </section>`;
  const kpiHtml = repAllKpiHtml(cur, prev, period, prevRange, missedCur, missedPrev, missedMonthsCur);
  return `${kpiHtml}
    ${repAllGradeAttHtml(gradeCtx, cur)}
    ${stackHtml}
    ${repAllGradeDuesHtml(gradeCtx, period, prevRange, anchorMonth)}
    ${repAllGradeActHtml(gradeCtx)}
    ${repAllSummaryHtml(gradeCtx, cur, missedCur, missedPrev)}
    ${repChartsSectionHtml(period, anchor, allCache, cur, prev, prevRange)}`;
}
function repAllGradesReportText(period, rangeLabel, prevRange, prevLabel, cur, prev, allCtx, anchor) {
  const pdef = repPeriodDef(period);
  const prevOk = repPrevHasData(prev);
  const lines = [];
  const { gradeCtx, allCache, missedCur, missedPrev, missedMonthsCur } = allCtx;
  const rateTxt = st => (st && st.total) ? fmtRate(st.mainRate) : '–';
  const duesTxt = d => (d && d.target > 0) ? fmtRate(d.rate) : '–';
  lines.push(`■ ${rangeLabel} ${pdef.label} 보고서 — 전체 학년 비교 (전체 ${cur.count}명 · ${gradeCtx.length}개 학년)`);
  lines.push(`- 주일 출석률 ${rateTxt(cur.sun)} (본예배 ${cur.sun.counts[ATT_MAIN_STATUS]}/${cur.sun.total}, ${pdef.prevLabel} ${prevOk && prev.sun.total ? fmtRate(prev.sun.mainRate) : '기록 없음'})`);
  lines.push(`- 수요 출석률 ${rateTxt(cur.wed)} (본예배 ${cur.wed.counts[ATT_MAIN_STATUS]}/${cur.wed.total}, ${pdef.prevLabel} ${prevOk && prev.wed.total ? fmtRate(prev.wed.mainRate) : '기록 없음'})`);
  lines.push(`- 회비 납부율 ${duesTxt(cur.dues)} (완납 ${cur.dues.done}/${cur.dues.target} · 면제 ${cur.dues.exempt}건 제외, ${pdef.prevLabel} ${prevOk && prev.dues.target > 0 ? fmtRate(prev.dues.rate) : '기록 없음'})`);
  if (prevOk) {
    const cntDelta = k => { const d = cur.counts[k] - prev.counts[k]; return `${d >= 0 ? '+' : ''}${d}건`; };
    lines.push(`- 말씀데이트 ${cur.counts['말씀데이트']}건 · 심방 ${cur.counts['심방']}건 · 상담 ${cur.counts['상담']}건 (${pdef.prevLabel} 대비: 말씀데이트 ${cntDelta('말씀데이트')} · 심방 ${cntDelta('심방')} · 상담 ${cntDelta('상담')})`);
  } else {
    lines.push(`- 말씀데이트 ${cur.counts['말씀데이트']}건 · 심방 ${cur.counts['심방']}건 · 상담 ${cur.counts['상담']}건 (${pdef.prevLabel} 기록 없음 — 비교 없음)`);
  }
  const mm = `${Number(missedMonthsCur[0].slice(5, 7))}·${Number(missedMonthsCur[1].slice(5, 7))}월`;
  lines.push(`- 두 달 연속 미만남 ${missedCur}명 (${mm} 말씀데이트·심방 0회${prevOk ? `, ${pdef.prevLabel} ${missedPrev}명` : ''})`);
  lines.push('');
  lines.push('【학년별 비교】');
  lines.push('- 학년 | 인원 | 주일 | 수요 | 회비 납부율 | 말씀데이트 | 심방 | 상담 | 두 달 미만남');
  gradeCtx.forEach(x => {
    lines.push(`  · ${x.g} | ${x.cur.count}명 | ${rateTxt(x.cur.sun)} | ${rateTxt(x.cur.wed)} | ${duesTxt(x.cur.dues)} (완납 ${x.cur.dues.done}/${x.cur.dues.target}) | ${x.cur.counts['말씀데이트']}건 | ${x.cur.counts['심방']}건 | ${x.cur.counts['상담']}건 | ${x.missed}명`);
  });
  lines.push(`  · 전체 | ${cur.count}명 | ${rateTxt(cur.sun)} | ${rateTxt(cur.wed)} | ${duesTxt(cur.dues)} (완납 ${cur.dues.done}/${cur.dues.target}) | ${cur.counts['말씀데이트']}건 | ${cur.counts['심방']}건 | ${cur.counts['상담']}건 | ${missedCur}명`);
  lines.push('');
  lines.push('【출결 상태 분포 (전체)】');
  lines.push(`- ${ATT_STATUSES.map(s => `${s} ${cur.all.counts[s]}건(${cur.all.total ? (cur.all.counts[s] / cur.all.total * 100).toFixed(1) : '0.0'}%)`).join(' · ')}`);
  lines.push('');
  const tr = repTrendSeries(period, anchor, allCache);
  if (tr.points.length) {
    lines.push(`【기간별 추이 (전체 학년)】`);
    tr.points.forEach(p => {
      const dr = repDuesRateOf(p.stats.dues);
      lines.push(`  · ${p.label}: 주일 ${repRateOf(p.stats.sun) === null ? '–' : fmtRate(p.stats.sun.mainRate)} · 수요 ${repRateOf(p.stats.wed) === null ? '–' : fmtRate(p.stats.wed.mainRate)} · 회비 ${dr === null ? '–' : fmtRate(dr)} · 말씀데이트 ${p.stats.counts['말씀데이트']}건 · 심방 ${p.stats.counts['심방']}건 · 상담 ${p.stats.counts['상담']}건`);
    });
  }
  return lines.join('\n');
}

function renderCalendarReportPanel() {
  const me = state.me;
  const period = repPeriod();
  const pdef = repPeriodDef(period);
  const anchor = state.calReportAnchor || todayYmd();
  const anchorMonth = String(anchor).slice(0, 7);
  const range = repRange(period, anchor);
  const prevRange = repPrevRangeOf(period, range);
  const prevAnchor = addDaysYmd(range.start, -1);
  const rangeLabel = repRangeLabel(period, range);
  const ctx = calRepWeekCtx(range.start, range.end);
  const viewerStudents = calRepViewerStudents(me);
  const kind = calRepViewerKind(me);
  const isManager = kind === 'manager';
  const isTeacherOnly = kind === 'teacher';
  const grades = (state.org && state.org.grades) || [];
  const duesMCur = period === 'week' ? [anchorMonth] : null;
  const duesMPrev = period === 'week' ? [shiftMonth(anchorMonth, -1)] : null;
  let mode = 'grade', gradeSel = '', staffSel = null, teacherOpts = [];
  if (isTeacherOnly) {
    mode = 'teacher'; staffSel = me;
  } else if (isManager || kind === 'lead') {
    gradeSel = isManager ? (grades.includes(state.calRepGrade) ? state.calRepGrade : (grades[0] || '')) : (me.grade || grades[0] || '');
    teacherOpts = calRepGradeTeacherOptions(gradeSel, isManager);
    if (isManager) {
      /* 과장 이상(부장·총무·서무·과장) 기본값 = 전체 학년 비교. 주교사는 전체 학년 비교에 접근할 수 없다. */
      mode = ['all', 'grade', 'teacher'].includes(state.calRepMode) ? state.calRepMode : 'all';
    } else {
      mode = state.calRepMode === 'teacher' ? 'teacher' : 'grade';
    }
    if (mode === 'teacher') {
      const pick = teacherOpts.find(o => o.id === state.calRepTeacherId) || teacherOpts[0];
      if (pick) staffSel = pick.staff; else mode = isManager ? 'all' : 'grade';
    }
  }
  const viewMode = isTeacherOnly || (mode === 'teacher' && staffSel) ? 'individual' : ((mode === 'all' && isManager) ? 'all' : 'grade');
  let heroTitle = '', heroSub = '', bodyHtml = '', controlsHtml = '';
  let reportStudents = [];
  let scopeTitle = '';
  const scopeNoteOf = staff => staff.department ? [staff.grade, staff.department].filter(Boolean).join(' ') : (staff.club || staff.name || '');
  const data = buildWeeklyReportData(state.calendar, range.start, range.end, me);
  let allCtx = null;
  let text = '';
  let cache = null, cur = null, prev = null;
  if (viewMode === 'all') {
    const allCache = repBuildCache(viewerStudents);
    const curAll = repStatsFrom(allCache, range.start, range.end, duesMCur);
    const prevAll = repStatsFrom(allCache, prevRange.start, prevRange.end, duesMPrev);
    const missedMonthsCur = repMissedMonths(period, range, anchor);
    const missedMonthsPrev = repMissedMonths(period, prevRange, prevAnchor);
    const gradeCtx = grades.filter(g => (state.students || []).some(s => s.grade === g)).map((g, gi) => {
      const gcache = repBuildCache(calRepGradeStudents(g));
      return {
        g, gi, cache: gcache,
        cur: repStatsFrom(gcache, range.start, range.end, duesMCur),
        prev: repStatsFrom(gcache, prevRange.start, prevRange.end, duesMPrev),
        missed: repMissedCount(gcache, missedMonthsCur)
      };
    });
    allCtx = {
      gradeCtx, allCache, cur: curAll, prev: prevAll,
      missedCur: repMissedCount(allCache, missedMonthsCur), missedPrev: repMissedCount(allCache, missedMonthsPrev),
      missedMonthsCur, missedMonthsPrev, anchorMonth
    };
    reportStudents = viewerStudents;
    cache = allCache; cur = curAll; prev = prevAll;
    scopeTitle = '전체 학년';
    if (period === 'year') {
      heroTitle = `${anchor.slice(0, 4)}년 전체 학년 비교 (연간 결산)`;
    } else {
      heroTitle = `전체 학년 비교 — ${pdef.label} 보고서`;
    }
    heroSub = `대상 기간: ${rangeLabel} · 전체 ${viewerStudents.length}명 · ${gradeCtx.length}개 학년`;
    if (period === 'year') {
      const yb = repDataBounds(allCache);
      heroSub += ` · 데이터 기간 ${yb.min} ~ ${yb.max} (1~12월 결산)`;
    }
    bodyHtml = repAllGradesBodyHtml(period, anchor, range, rangeLabel, prevRange, allCtx);
    text = repAllGradesReportText(period, rangeLabel, prevRange, pdef.prevLabel, curAll, prevAll, allCtx, anchor);
  } else if (viewMode === 'individual' && staffSel) {
    const students = calRepTeacherStudents(staffSel);
    reportStudents = students;
    const scopeNote = staffSel.department ? [staffSel.grade, staffSel.department].filter(Boolean).join(' ') : (staffSel.club || '');
    scopeTitle = scopeNote || staffSel.name;
    if (period === 'week') {
      heroTitle = calRepIndividualTitle(staffSel);
      heroSub = `대상 기간: ${rangeLabel} · 담당 교사: ${staffSel.name}${scopeNote ? ` (${scopeNote})` : ''} · 담당 학생: ${students.length}명`;
      bodyHtml = calRepIndividualViewHtml(staffSel, students, ctx);
    } else {
      const axis = period === 'month' ? '월간 보고서' : period === 'quarter' ? '분기 보고서' : '연간 총결산';
      heroTitle = `${scopeTitle} ${axis}`;
      heroSub = `대상 기간: ${rangeLabel} · 담당 교사: ${staffSel.name}${scopeNote ? ` (${scopeNote})` : ''} · 담당 학생: ${students.length}명`;
    }
  } else if (viewMode === 'grade') {
    const students = calRepGradeStudents(gradeSel);
    reportStudents = students;
    const lead = calRepLeadTeacherOf(gradeSel);
    const depts = gradeDepts(gradeSel).filter(d => students.some(s => s.department === d));
    const deptRange = depts.length > 1 ? `${depts[0]}~${depts[depts.length - 1]}` : (depts[0] || '');
    scopeTitle = `${gradeSel} 학년`;
    if (period === 'week') {
      heroTitle = `${gradeSel} 주교사 주간보고서`;
      heroSub = `대상 기간: ${rangeLabel} · 학년 담당: ${lead ? `${lead.name} 주교사` : '미배정'} · ${gradeSel} 전체 ${students.length}명${deptRange ? ` (${deptRange})` : ''}`;
      bodyHtml = calRepGradeViewHtml(gradeSel, students, depts, ctx);
    } else {
      const axis = period === 'month' ? '월간 보고서' : period === 'quarter' ? '분기 보고서' : '연간 총결산';
      heroTitle = `${gradeSel} 학년 ${axis}`;
      heroSub = `대상 기간: ${rangeLabel} · 학년 담당: ${lead ? `${lead.name} 주교사` : '미배정'} · ${gradeSel} 전체 ${students.length}명${deptRange ? ` (${deptRange})` : ''}`;
    }
  } else {
    bodyHtml = '<p class="att-empty">보고서를 볼 수 있는 권한이 없습니다.</p>';
  }
  /* --- 기간 분석(비교·그래프·100% 누적 막대) --- */
  if (viewMode !== 'all') {
    cache = repBuildCache(reportStudents);
    cur = repStatsFrom(cache, range.start, range.end, duesMCur);
    prev = repStatsFrom(cache, prevRange.start, prevRange.end, duesMPrev);
  }
  if (period === 'year' && reportStudents.length) {
    const yb = repDataBounds(cache);
    heroSub += ` · 데이터 기간 ${yb.min} ~ ${yb.max} (${Number(yb.min.slice(5, 7))}~${Number(yb.max.slice(5, 7))}월 누적)`;
  }
  const compareLabel = viewMode === 'individual' && staffSel ? `${staffSel.name} 담당 ${reportStudents.length}명` : (viewMode === 'all' ? `전체 ${reportStudents.length}명` : `${gradeSel} ${reportStudents.length}명`);
  /* v9s1: 보고서 목표선의 기준 학년 — 전체 학년 비교는 전체 기본값, 학년 취합·개별 교사는 그 학년 목표 */
  const reportTargetGrade = viewMode === 'individual' && staffSel ? (staffSel.grade || '') : (viewMode === 'grade' ? gradeSel : '');
  if (period !== 'week' && viewMode !== 'none' && viewMode !== 'all' && reportStudents.length) {
    bodyHtml = `${repPeriodTilesHtml(cur, prev)}
      ${repCompareHtml(period, cur, prev, prevRange, compareLabel)}
      ${repChartsSectionHtml(period, anchor, cache, cur, prev, prevRange, reportTargetGrade)}
      ${repStackedSectionHtml(cache, cur, pdef.label)}`;
  } else if (period !== 'week' && viewMode !== 'all' && !reportStudents.length) {
    bodyHtml = `${bodyHtml}<p class="att-empty" data-testid="rep-empty-scope">담당 학생이 없어 기간 분석을 표시할 수 없습니다.</p>`;
  }
  let nextHtml = '';
  let nextPlan = null;
  if (period === 'week' && viewMode !== 'all') {
    /* 차주 계획 (다음 주 월~일) — 학생 활동 예정 + 예정 행사(이벤트) */
    const nextRange = calRepNextWeekRange(range);
    nextPlan = viewMode === 'individual' && staffSel
      ? calRepNextWeekPlan(reportStudents, staffSel, '', nextRange.start, nextRange.end)
      : (viewMode === 'grade' ? calRepNextWeekPlan(reportStudents, null, gradeSel, nextRange.start, nextRange.end) : null);
    if (nextPlan) nextHtml = calRepNextWeekHtml(nextPlan);
    if (!text) text = buildWeeklyReportText(data) + '\n' + buildWeeklyReportAttText(viewerStudents, range.start, range.end) + (nextPlan ? '\n\n' + buildNextWeekPlanText(nextPlan) : '');
  } else if (period !== 'week' && viewMode !== 'all') {
    text = repPeriodReportText(period, rangeLabel, pdef.prevLabel, cur, prev, cache);
  }
  const weeklyExtra = period === 'week' && viewMode !== 'all' && reportStudents.length ? `${repCompareHtml('week', cur, prev, prevRange, compareLabel)}
      ${repChartsSectionHtml('week', anchor, cache, cur, prev, prevRange, reportTargetGrade)}
      ${repStackedSectionHtml(cache, cur, '주간')}
      ${repDuesRefCardHtml(cache, anchor)}` : '';
  if (!isTeacherOnly && (isManager || kind === 'lead')) controlsHtml = calRepControlsHtml(kind, gradeSel, viewMode === 'all' ? 'all' : (viewMode === 'individual' ? 'teacher' : 'grade'), teacherOpts, staffSel ? staffSel.id : '');
  const heroCls = viewMode === 'individual' ? 'cal-rep-hero is-individual' : (viewMode === 'all' ? 'cal-rep-hero is-all' : 'cal-rep-hero is-grade');
  const kicker = viewMode === 'all'
    ? `${pdef.label} 보고서 · 전체 학년 비교`
    : (period === 'week'
      ? (viewMode === 'individual' ? '교사용 개별 주간보고서' : '주교사 학년 취합 주간보고서')
      : `${pdef.label} 보고서 · ${viewMode === 'individual' ? '개별 교사 보기' : '학년 취합 보기'}`);
  const legacyBlock = viewMode === 'all' ? `
    <details class="cal-rep-legacy" data-testid="cal-rep-legacy">
      <summary>전체 학년 비교 보고서 전체 텍스트 <small>(복사용 · 회비 납부율 포함)</small></summary>
      <div class="cal-rep-legacy-body">
        <div class="cal-report-output">
          <div class="cal-report-output-head">
            <h3>보고서 전체 텍스트</h3>
            <button type="button" class="btn btn-primary btn-sm" data-action="cal-report-copy" data-testid="cal-report-copy">${icon('copy', 14)} 전체 텍스트 복사</button>
          </div>
          <pre class="cal-report-text" data-testid="cal-report-text">${esc(text)}</pre>
        </div>
      </div>
    </details>` : (period === 'week' ? `
    <details class="cal-rep-legacy" data-testid="cal-rep-legacy">
      <summary>기존 주간보고서 요약 · 전체 텍스트 <small>(유형별 건수 · 학생별 · 교사별 · 복사용 텍스트)</small></summary>
      <div class="cal-rep-legacy-body">
        <div class="cal-report-tiles" data-testid="cal-report-tiles">
          ${CAL_REPORT_TYPES.map(t => `<div class="cal-report-tile cal-tile-${CAL_TYPE_CLASS[t]}" data-testid="cal-report-count-${escAttr(t)}"><small>${esc(t)}</small><b>${data.byType[t] || 0}<span>건</span></b></div>`).join('')}
          <div class="cal-report-tile total" data-testid="cal-report-total"><small>합계</small><b>${data.total}<span>건</span></b></div>
        </div>
        <div class="cal-report-grids">
          <div class="cal-report-box" data-testid="cal-report-students">
            <h3>학생별 취합 <span class="count-badge">${data.studentList.length}</span></h3>
            ${data.studentList.length ? `<ul class="cal-report-people">${data.studentList.map(s => `<li data-testid="cal-report-student-${escAttr(s.name)}"><b>${esc(s.name)}</b> <span>${s.total}건</span> <small>${esc(calTypeSummaryText(s.byType))}</small></li>`).join('')}</ul>` : '<p class="att-empty">이 주에 진행 완료된 학생 활동이 없습니다.</p>'}
          </div>
          <div class="cal-report-box" data-testid="cal-report-teachers">
            <h3>교사별 취합 <span class="count-badge">${data.teacherList.length}</span></h3>
            ${data.teacherList.length ? `<ul class="cal-report-people">${data.teacherList.map(t => `<li data-testid="cal-report-teacher-${escAttr(t.name)}"><b>${esc(t.name)}</b> <span>${t.total}건</span> <small>${esc(calTypeSummaryText(t.byType))}</small></li>`).join('')}</ul>` : '<p class="att-empty">이 주에 진행 완료된 활동이 없습니다.</p>'}
          </div>
        </div>
        ${data.wordDates.length ? `<section class="cal-report-box cal-report-worddates" data-testid="cal-report-worddates">
          <h3>말씀데이트 기록 <span class="count-badge">${data.wordDates.length}</span></h3>
          <ul class="cal-report-wd-list">${data.wordDates.map(x => {
            const ev = x.event, rep = x.report;
            return `<li data-testid="cal-report-worddate-${escAttr(ev.id)}" data-round="${escAttr(String(rep.round || ''))}">
              <b>${esc((ev.student_names || []).join(', ') || rep.name || '')}</b> <small>${esc(ev.date)} · ${esc(calAuthorLabel(ev))}</small>
              <span class="cal-report-wd-brief">${esc(x.summary || '')}</span>
              ${rep.understanding ? `<span class="wd-und-badge und-${escAttr(rep.understanding)}">이해도 ${esc(rep.understanding)}</span>` : ''}
            </li>`;
          }).join('')}</ul>
        </section>` : ''}
        <div class="cal-report-output">
          <div class="cal-report-output-head">
            <h3>보고서 전체 텍스트</h3>
            <button type="button" class="btn btn-primary btn-sm" data-action="cal-report-copy" data-testid="cal-report-copy">${icon('copy', 14)} 전체 텍스트 복사</button>
          </div>
          <pre class="cal-report-text" data-testid="cal-report-text">${esc(text)}</pre>
        </div>
      </div>
    </details>` : `
    <details class="cal-rep-legacy" data-testid="cal-rep-legacy">
      <summary>${pdef.label} 보고서 전체 텍스트 <small>(복사용)</small></summary>
      <div class="cal-rep-legacy-body">
        <div class="cal-report-output">
          <div class="cal-report-output-head">
            <h3>보고서 전체 텍스트</h3>
            <button type="button" class="btn btn-primary btn-sm" data-action="cal-report-copy" data-testid="cal-report-copy">${icon('copy', 14)} 전체 텍스트 복사</button>
          </div>
          <pre class="cal-report-text" data-testid="cal-report-text">${esc(text)}</pre>
        </div>
      </div>
    </details>`);
  return `
  <section class="cal-report cal-rep" data-testid="cal-report-panel" data-view="${viewMode}" data-period="${escAttr(period)}" data-kicker="${escAttr(kicker)}">
    <div class="rep-quick-tabs" role="tablist" aria-label="보고서 기간 전환" data-testid="rep-quick-tabs">
      ${REP_PERIODS.map(p => `<button type="button" class="rep-quick-tab ${period === p.id ? 'active' : ''}" data-action="cal-rep-period" data-period="${p.id}" role="tab" aria-selected="${period === p.id}" data-testid="cal-rep-tab-${p.id}">${p.label}</button>`).join('')}
    </div>
    <header class="${heroCls}">
      <div class="cal-rep-hero-text">
        <div class="cal-rep-kicker">조직 인사·출결 시스템 | ${esc(kicker)}</div>
        <h2 data-testid="cal-rep-title">${esc(heroTitle)}</h2>
        <p data-testid="cal-rep-subtitle">${esc(heroSub)}</p>
      </div>
      <div class="cal-rep-actions">
        ${canEditAttTarget(me) ? `<button type="button" class="cal-rep-act-btn att-target-open-btn" data-action="att-target-open" data-testid="att-target-open" aria-label="출석 목표 설정">${icon('target', 14)} 목표 설정</button>` : ''}
        <button type="button" class="cal-rep-act-btn is-primary" data-action="cal-rep-print" data-testid="cal-rep-print">${icon('calendar', 14)} 인쇄 / PDF</button>
        <button type="button" class="cal-rep-act-btn" data-action="cal-report-copy" data-testid="cal-rep-copy">${icon('copy', 14)} 텍스트 복사</button>
      </div>
    </header>
    <div class="cal-rep-navrow">
      <div class="cal-report-period" data-testid="cal-report-period">${icon('calendar', 14)} ${esc(rangeLabel)}</div>
      <div class="cal-report-nav">
        <button type="button" class="icon-btn" data-action="cal-report-prev" data-testid="cal-report-prev" aria-label="${esc(pdef.prevLabel)}">${icon('back', 18)}</button>
        <input type="date" id="cal-report-date" class="text-input cal-report-date" value="${escAttr(anchor)}" aria-label="보고서 기준일" data-testid="cal-report-date">
        <button type="button" class="icon-btn" data-action="cal-report-next" data-testid="cal-report-next" aria-label="다음 기간">${icon('chevron', 18)}</button>
        <button type="button" class="btn btn-ghost btn-sm" data-action="cal-report-this" data-testid="cal-report-this">${esc(pdef.thisLabel)}</button>
        <button type="button" class="btn btn-ghost btn-sm" data-action="cal-report-last" data-testid="cal-report-last">${esc(pdef.lastLabel)}</button>
      </div>
    </div>
    ${controlsHtml}
    ${bodyHtml}
    ${weeklyExtra}
    ${nextHtml}
    ${legacyBlock}
  </section>`;
}

/* 주간보고서 텍스트에 붙는 주일·수요예배 출결 요약 (건수 + 사유 7종 계수) */
function buildWeeklyReportAttText(students, weekStart, weekEnd) {
  const ctx = calRepWeekCtx(weekStart, weekEnd);
  const lines = [];
  [CAL_REP_METRICS[3], CAL_REP_METRICS[4]].forEach(m => {
    const sm = calRepSummarize(ctx, students, m);
    const g = sm.groups || {};
    lines.push(`■ 예배출결 · ${m.svc}예배`);
    lines.push(`- 본예배 ${sm.main}명 · 사유출석 ${sm.reason}명 (${CAL_REP_REASON_STATUSES.map(st => `${CAL_REP_REASON_GROUP_LABEL[st]} ${g[st] || 0}`).join(' · ')}) · 결석 ${sm.absent}명 · 미기록 ${sm.norecord}명 (전체 ${sm.total}명)`);
    lines.push(`- 사유 7종: ${ATT_REASONS.map(r => `${r} ${sm.reasons7[r]}`).join(' · ')} (합계 ${sm.reasonTotal}건)`);
    if (students.length > 0 && students.length <= 40) {
      const names = [];
      students.slice().sort((a, b) => calRepStageRank(a.external_stage) - calRepStageRank(b.external_stage) || String(a.name).localeCompare(String(b.name), 'ko')).forEach(s => {
        const st = calRepMetricState(ctx, s, m);
        if (st.state === 'reason') names.push(`${s.name}(${st.record.status}${st.record.reason ? '·' + st.record.reason : ''})`);
        else if (st.state === 'absent') names.push(`${s.name}(결석${st.record.reason ? '·' + st.record.reason : ''})`);
      });
      lines.push(`- 사유출석·결석 명단: ${names.length ? names.join(', ') : '없음'}`);
    }
    lines.push('');
  });
  return lines.join('\n');
}

/* ---------- 캘린더 검색·필터 (v7) ----------
   · 일반 교사: 본인 일정 + 담당 학년·부서 학생 일정/생일 + 전체 공지
   · 학년 주교사: 본인 일정 + 담당 학년 교사들 일정/생일 + 전체 공지
   · 과장·총무·서무·부장: 열람/검색 권한은 전 학년 그대로이되,
     기본 화면에서는 내 일정 + 전체 공지 위주로만 보여 주고
     학년/부서/교사/학생 필터·검색을 하면 전 학년 일정과 생일을 모두 보여 준다. */
function calFilterActive() {
  const f = state.calFilter || {};
  return !!(f.grade || f.dept || f.teacher || String(f.q || '').trim());
}
function calFilterGradeOptions(me) {
  if (isManagerUp(me)) return (state.org.grades || []).slice();
  return Array.from(new Set((state.students || []).map(s => s.grade).filter(Boolean)));
}
function calFilterDeptOptions(me) {
  const f = state.calFilter || {};
  if (f.grade) return deptOptionsForGrade(f.grade, f.dept || '');
  if (isManagerUp(me)) return (state.org.departments || []).slice();
  return Array.from(new Set((state.students || []).map(s => s.department).filter(Boolean)));
}
function calFilterTeacherOptions(me) {
  return (state.staff || []).filter(m => m && m.id !== me.id && (isTeacherRole(m.role) || isLeadTeacherRole(m.role)) && isStaffInViewerScope(me, m))
    .sort((a, b) => sortStaff(a, b))
    .map(m => ({ id: m.id, label: `${m.grade ? m.grade + ' ' : ''}${m.department || m.club || ''} · ${m.name} (${m.role})`.replace(/\s+/g, ' ') }));
}
/* 필터에 맞는 학생 목록 (생일 표시 대상) — 이미 조회 권한으로 걸러진 state.students 기준 */
function calViewStudents(me) {
  const base = (state.students || []).filter(s => canViewStudent(me, s));
  const f = state.calFilter || {};
  if (!calFilterActive()) return base;
  let list = base;
  if (f.grade) list = list.filter(s => s.grade === f.grade);
  if (f.dept) list = list.filter(s => s.department === f.dept);
  if (f.teacher) {
    const t = (state.staff || []).find(x => x.id === f.teacher);
    if (!t) list = [];
    else list = list.filter(s => (t.club && s.club === t.club) || teacherScopeMatches(t, s.grade, s.department));
  }
  const q = String(f.q || '').trim().toLowerCase();
  if (q) list = list.filter(s => `${s.name} ${s.grade} ${s.department} ${s.club || ''}`.toLowerCase().includes(q));
  return list;
}
function calEventMatchesFilter(ev, f) {
  if (!ev) return false;
  const author = calAuthorStaff(ev);
  const studs = (Array.isArray(ev.student_ids) ? ev.student_ids : []).map(id => studentById(id)).filter(Boolean);
  if (f.teacher) {
    const t = (state.staff || []).find(x => x.id === f.teacher);
    const isAuthor = ev.teacher_id === f.teacher || (t && !ev.teacher_id && ev.teacher_name === t.name);
    const linked = !!t && studs.some(s => (t.club && s.club === t.club) || teacherScopeMatches(t, s.grade, s.department));
    if (!isAuthor && !linked) return false;
  }
  if (f.grade) {
    const okStu = studs.some(s => s.grade === f.grade);
    const okAuthor = !!author && author.grade === f.grade;
    if (!okStu && !okAuthor) return false;
  }
  if (f.dept) {
    const okStu = studs.some(s => s.department === f.dept);
    const okAuthor = !!author && author.department === f.dept;
    if (!okStu && !okAuthor) return false;
  }
  const q = String(f.q || '').trim().toLowerCase();
  if (q) {
    const hay = [
      ev.title, ev.memo, ev.activity, ev.type, ev.teacher_name, author ? author.role : '',
      (ev.student_names || []).join(' '),
      ...studs.map(s => `${s.name} ${s.grade} ${s.department} ${s.club || ''}`)
    ].join(' ').toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}
/* 이번 달력 화면에 실제로 그릴 일정 */
function calViewEvents(me) {
  const all = state.calendar || [];
  const active = calFilterActive();
  if (isManagerUp(me) && !active) {
    /* 기본 보기: 내 일정 + 전체 공지 (전 학년 학생 일정은 숨김) */
    return all.filter(ev => ev && (ev.teacher_id === me.id || ev.is_shared === true));
  }
  if (!active) return all.filter(Boolean);
  return all.filter(ev => calEventMatchesFilter(ev, state.calFilter || {}));
}
/* 생일 표시 대상 학생 — 과장 이상 기본 보기에서는 숨김 */
function calBirthdayViewStudents(me) {
  if (isManagerUp(me) && !calFilterActive()) return [];
  return calViewStudents(me);
}
function calViewContext(me) {
  const mode = state.calMode === 'week' ? 'week' : 'month';
  const anchor = state.calAnchor || todayYmd();
  const week = calWeekRange(anchor);
  const month = calMonthInfo(anchor);
  const events = calViewEvents(me);
  const bdayStudents = calBirthdayViewStudents(me);
  let bdayItems = [];
  if (mode === 'week') {
    for (let i = 0; i < 7; i++) {
      const date = addDaysYmd(week.start, i);
      calBirthdayStudentsOn(date, bdayStudents, me).forEach(s => bdayItems.push({ student: s, date }));
    }
  } else {
    bdayItems = calBirthdaysInYearMonth(me, month.year, month.month, bdayStudents);
  }
  const periodEvents = mode === 'week'
    ? events.filter(ev => ev.date >= week.start && ev.date <= week.end)
    : events.filter(ev => { const d = parseYmd(ev.date); return d && d.getFullYear() === month.year && d.getMonth() + 1 === month.month; });
  return { mode, anchor, week, month, events, bdayStudents, bdayItems, periodEvents };
}
function calHeaderChipsHtml(me) {
  const c = calViewContext(me);
  const planned = c.periodEvents.filter(ev => ev.status !== CAL_STATUS_DONE).length;
  const done = c.periodEvents.length - planned;
  return `<span class="stat-chip">${icon('calendar', 15)} ${c.mode === 'week' ? '이번 주' : '이번 달'} 완료 <b>${done}</b>건</span>
    <span class="stat-chip">${icon('clock', 15)} 미진행 <b>${planned}</b>건</span>
    <span class="stat-chip" data-testid="cal-bday-chip-count">${icon('cake', 14)} 생일 <b>${c.bdayItems.length}</b>명</span>`;
}
function calFilterBarHtml(me) {
  const f = state.calFilter || { grade: '', dept: '', teacher: '', q: '' };
  const active = calFilterActive();
  const manager = isManagerUp(me);
  const grades = calFilterGradeOptions(me);
  const depts = calFilterDeptOptions(me);
  const teachers = calFilterTeacherOptions(me);
  const vc = calViewContext(me);
  const shown = vc.periodEvents.length;
  const bdayShown = vc.bdayItems.length;
  let note;
  if (manager && !active) note = '기본 보기 — 내 일정과 전체 공지입니다. 학년·부서·교사·학생을 고르거나 검색하면 전 학년 일정과 생일을 조회할 수 있습니다.';
  else if (active) note = `필터 적용 중 — 조건에 맞는 일정 ${shown}건 · 생일 ${bdayShown}명`;
  else note = '담당 범위의 일정과 생일입니다. 학년·부서·교사·학생으로 좁혀 볼 수 있습니다.';
  return `<section class="cal-filterbar ${active ? 'is-active' : ''}" data-testid="cal-filter-bar">
    <div class="cal-filter-row">
      <label class="cal-filter-field"><span>학년</span><select id="cal-filter-grade" class="text-input select" data-testid="cal-filter-grade" aria-label="캘린더 학년 필터"><option value="">전체 학년</option>${grades.map(g => `<option value="${escAttr(g)}" ${f.grade === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></label>
      <label class="cal-filter-field"><span>부서</span><select id="cal-filter-dept" class="text-input select" data-testid="cal-filter-dept" aria-label="캘린더 부서 필터"><option value="">전체 부서</option>${depts.map(d => `<option value="${escAttr(d)}" ${f.dept === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select></label>
      <label class="cal-filter-field"><span>교사</span><select id="cal-filter-teacher" class="text-input select" data-testid="cal-filter-teacher" aria-label="캘린더 교사 필터"><option value="">전체 교사</option>${teachers.map(t => `<option value="${escAttr(t.id)}" ${f.teacher === t.id ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</select></label>
      <label class="cal-filter-field cal-filter-q"><span>학생 검색</span><input id="cal-filter-q" type="search" class="text-input" placeholder="학생·교사·일정 검색" value="${escAttr(f.q || '')}" data-testid="cal-filter-q" autocomplete="off"></label>
      ${active ? `<button type="button" class="btn btn-ghost btn-sm cal-filter-reset" data-action="cal-filter-reset" data-testid="cal-filter-reset">${icon('refresh', 13)} 초기화</button>` : ''}
    </div>
    <p class="cal-filter-note ${active ? 'is-active' : ''}" data-testid="cal-filter-note">${icon(active ? 'search' : 'info', 13)} <span>${esc(note)}</span></p>
    ${(manager && !active) ? `<p class="cal-filter-hint" data-testid="cal-filter-hint">${icon('search', 12)} <span>검색/필터 시 전 학년 조회 가능</span></p>` : ''}
  </section>`;
}
function renderCalendarMainInner(me) {
  const mode = state.calMode === 'week' ? 'week' : 'month';
  const anchor = state.calAnchor || todayYmd();
  const today = todayYmd();
  const week = calWeekRange(anchor);
  const month = calMonthInfo(anchor);
  const ctx = calViewContext(me);
  const viewEvents = ctx.events;
  const bdayStudents = ctx.bdayStudents;
  const eventsOn = date => viewEvents.filter(ev => ev.date === date).sort((a, b) => String(a.start_time || '').localeCompare(String(b.start_time || '')));
  const birthdaysOn = date => calBirthdayStudentsOn(date, bdayStudents, me);
  const bdayChipsOn = date => birthdaysOn(date).map(s => calBirthdayChipHTML(s, date)).join('');
  const startD = parseYmd(week.start), endD = parseYmd(week.end);
  const labelText = mode === 'week'
    ? `${startD.getFullYear()}.${pad2(startD.getMonth() + 1)}.${pad2(startD.getDate())} ~ ${pad2(endD.getMonth() + 1)}.${pad2(endD.getDate())}`
    : `${month.year}년 ${month.month}월`;
  const bdaySummaryItems = ctx.bdayItems;
  let gridHtml = '';
  if (mode === 'week') {
    const days = [];
    for (let i = 0; i < 7; i++) days.push(addDaysYmd(week.start, i));
    gridHtml = `<div class="cal-week-wrap"><div class="cal-week-grid" data-testid="cal-week-grid">${days.map(date => {
      const d = parseYmd(date);
      const isToday = date === today;
      return `<div class="cal-week-col ${isToday ? 'today' : ''}" data-testid="cal-cell-${date}">
        <div class="cal-week-head"><button type="button" class="cal-week-date" data-action="calendar-new" data-date="${date}" title="이 날짜에 일정 등록"><b>${d.getDate()}</b><small>${CAL_DOW_KO[d.getDay()]}${isToday ? ' · 오늘' : ''}</small></button></div>
        ${bdayChipsOn(date) ? `<div class="cal-cell-bdays">${bdayChipsOn(date)}</div>` : ''}
        <div class="cal-cell-events">${eventsOn(date).map(ev => calEventChipHTML(ev, false)).join('') || '<span class="cal-week-empty">일정 없음</span>'}</div>
      </div>`;
    }).join('')}</div></div>`;
  } else {
    gridHtml = `<div class="cal-month-wrap"><div class="cal-month-grid" data-testid="cal-month-grid">
      ${['월', '화', '수', '목', '금', '토', '일'].map(w => `<div class="cal-dow">${w}</div>`).join('')}
      ${month.grid.flat().map(date => {
        const d = parseYmd(date);
        const inMonth = d.getMonth() + 1 === month.month;
        const isToday = date === today;
        return `<div class="cal-cell ${inMonth ? '' : 'out-month'} ${isToday ? 'today' : ''}" data-testid="cal-cell-${date}">
          <div class="cal-cell-head">
            <button type="button" class="cal-daynum" data-action="calendar-new" data-date="${date}" title="이 날짜에 일정 등록">${d.getDate()}</button>
            ${isToday ? '<span class="cal-today-tag">오늘</span>' : ''}
          </div>
          ${inMonth && bdayChipsOn(date) ? `<div class="cal-cell-bdays">${bdayChipsOn(date)}</div>` : ''}
          <div class="cal-cell-events">${eventsOn(date).map(ev => calEventChipHTML(ev, true)).join('')}</div>
        </div>`;
      }).join('')}
    </div></div>`;
  }
  return `${calFilterBarHtml(me)}
    <section class="cal-main" data-testid="cal-main">
      <div class="cal-mode-row">
        <div class="att-period-tabs cal-mode-tabs" role="tablist" aria-label="달력 보기">
          <button type="button" class="att-period-tab ${mode === 'month' ? 'active' : ''}" data-action="cal-mode" data-mode="month" role="tab" aria-selected="${mode === 'month'}" data-testid="cal-subtab-month">${icon('calendar', 14)} 월간 달력</button>
          <button type="button" class="att-period-tab ${mode === 'week' ? 'active' : ''}" data-action="cal-mode" data-mode="week" role="tab" aria-selected="${mode === 'week'}" data-testid="cal-subtab-week">${icon('calendar', 14)} 주간 달력</button>
        </div>
      </div>
      ${renderCalendarWeekNav(mode, anchor, labelText)}
      <div class="cal-legend" data-testid="cal-legend">
        ${CAL_TYPES.map(t => `<span class="cal-legend-item lg-${CAL_TYPE_CLASS[t] || 'etc'}" data-type="${escAttr(t)}" data-testid="cal-legend-${escAttr(t)}"><i class="cal-legend-badge">${esc(calTypeShort(t))}</i>${esc(t)}</span>`).join('')}
        <span class="cal-legend-rule"><span class="cal-legend-swatch cal-hatched">예정</span> ${icon('chevron', 11)} <span class="cal-legend-swatch done">완료</span></span>
      </div>
      ${gridHtml}
      ${bdaySummaryItems.length ? `<section class="cal-bday-section" data-testid="cal-bday-summary">
        <h2>${icon('cake', 16)} ${mode === 'week' ? '이번 주' : '이번 달'} 생일 <span class="count-badge">${bdaySummaryItems.length}</span></h2>
        <div class="cal-bday-list">${bdaySummaryItems.map(it => {
          const d = parseYmd(it.date);
          const s = it.student;
          return `<span class="cal-bday-item" data-testid="cal-bday-item-${escAttr(s.id)}" data-date="${escAttr(it.date)}" title="${escAttr(s.name)} 생일 · ${escAttr(s.grade)} ${escAttr(s.department)}">${icon('cake', 12)} <b>${esc(s.name)}</b> 생일 <small>(${esc(s.grade)} · ${esc(s.department)}) · ${d ? `${d.getMonth() + 1}/${d.getDate()}(${CAL_DOW_KO[d.getDay()]})` : esc(it.date)}</small></span>`;
        }).join('')}</div>
      </section>` : ''}
      <section class="cal-list-section" data-testid="cal-list-section">
        <h2>${mode === 'week' ? '이번 주' : '이번 달'} 일정 목록 <span class="count-badge">${ctx.periodEvents.length}</span></h2>
        ${renderCalendarEventList(ctx.periodEvents.slice(0, 40), mode === 'week' ? '이번 주' : '이번 달')}
        ${ctx.periodEvents.length > 40 ? `<p class="cal-list-more" data-testid="cal-list-more">${icon('info', 13)} 일정이 ${ctx.periodEvents.length}건으로 많아 목록에는 앞의 40건만 표시합니다. 달력 칸에서 확인하거나 위 학년·부서·교사·학생 필터로 좁혀 보세요.</p>` : ''}
      </section>
    </section>`;
}
function updateCalendarMain(focusQ) {
  const host = document.querySelector('[data-testid="cal-main-host"]');
  if (!host || state.view !== 'calendar' || state.calMode === 'report') { render(); return; }
  host.innerHTML = renderCalendarMainInner(state.me);
  const chips = document.querySelector('[data-testid="cal-head-chips-host"]');
  if (chips) chips.innerHTML = calHeaderChipsHtml(state.me);
  if (focusQ === false) return;
  const inp = document.getElementById('cal-filter-q');
  if (inp) { try { inp.focus(); const v = inp.value; inp.setSelectionRange(v.length, v.length); } catch (e) {} }
}
function renderCalendarView() {
  const me = state.me;
  const mode = state.calMode || 'month';
  const isReport = mode === 'report';
  return `
  <div class="page cal-page" data-testid="calendar-view">
    <div class="page-head cal-page-head">
      <div>
        <h1>교사 캘린더</h1>
        ${isReport ? '' : `<div class="cal-summary-line" data-testid="cal-summary-line"><span class="cal-summary-text">일정·보고서 관리 · 예정 일정은 빗금 표시</span><details class="cal-help" data-testid="cal-help"><summary title="달력 사용 안내" aria-label="달력 사용 안내">?</summary><div class="cal-help-body">등록한 일정은 기본 <b>예정(미진행)</b>으로 빗금 표시되며, 진행 후 활동 내용을 입력해 완료하면 선명하게 활성화됩니다. 학생이 연결된 완료 일정은 학생 프로필 <b>활동 이력</b>에 자동 저장되고, 말씀데이트·심방 완료는 성장 추이의 만남 횟수에 반영됩니다. 학생 대상 일정은 말씀데이트·심방·상담, 공지성 일정은 행사·기타를 고르세요.</div></details></div>`}
      </div>
      ${isReport ? '' : `<div class="stat-chips" data-testid="cal-head-chips-host">${calHeaderChipsHtml(me)}</div>`}
    </div>
    <nav class="subtabs section-subtabs" role="tablist" aria-label="일정·보고 보기 전환" data-testid="calendar-subtabs">
      <a class="subtab ${!isReport ? 'active' : ''}" href="#/calendar" role="tab" aria-selected="${!isReport}" data-testid="calendar-subtab-calendar">${icon('calendar', 15)} 캘린더</a>
      <a class="subtab ${isReport ? 'active' : ''}" href="#/report" role="tab" aria-selected="${isReport}" data-testid="calendar-subtab-report">${icon('listCheck', 15)} 보고서</a>
    </nav>
    ${isReport ? renderCalendarReportPanel() : `<div data-testid="cal-main-host">${renderCalendarMainInner(me)}</div>`}
  </div>`;
}

function openCalendarModal(eventId, opts) {
  const me = state.me;
  const ev = eventId ? (state.calendar || []).find(x => x.id === eventId) : null;
  if (eventId && !ev) { toast('일정을 찾을 수 없거나 조회 범위 밖입니다.', 'error'); return; }
  const own = !ev || ev.teacher_id === me.id || isAdmin(me);
  const date = ev ? ev.date : ((opts && opts.date) || state.calAnchor || todayYmd());
  const data = ev || { id: '', type: (opts && opts.type) || '말씀데이트', title: '', date, start_time: '', end_time: '', student_ids: [], memo: '', status: CAL_STATUS_PLANNED, activity: '', is_shared: false };
  const visibleStudents = state.students.filter(s => canViewStudent(me, s));
  const hasStudents = CAL_STUDENT_TYPES.includes(data.type) && !data.is_shared;
  const canShare = canShareCalendar(me);
  /* 신규 일정의 전체 교사 공유 기본값은 항상 꺼짐(false) — 체크한 경우에만 전체 공지 */
  const sharedDefault = ev ? ev.is_shared === true : false;
  if (!own) {
    const d = parseYmd(ev.date);
    const wdCard = (ev.type === '말씀데이트' && wordDateReportOf(ev)) ? wordDateCardHTML(ev) : '';
    modalOpen(`
      <div class="modal-head"><h2>${icon('calendar', 18)} 일정 상세</h2><button type="button" class="icon-btn" data-action="modal-close" aria-label="닫기">${icon('x', 18)}</button></div>
      <div class="cal-detail" data-testid="cal-modal-view">
        <div class="cal-detail-top">${calTypeBadge(ev.type)} ${calStatusBadge(ev)} ${calSharedBadgeHTML(ev, 'cal-modal-shared-badge')} ${ev.teacher_id !== me.id ? `<span class="cal-author-badge" data-testid="cal-modal-author">${esc(calAuthorLabel(ev))}</span>` : ''}</div>
        <h3>${esc(ev.title)}</h3>
        <dl class="cal-detail-meta">
          <div><dt>일시</dt><dd>${esc(ev.date)}${d ? ` (${CAL_DOW_KO[d.getDay()]})` : ''}${calTimeText(ev) ? ` ${esc(calTimeText(ev))}` : ''}</dd></div>
          <div><dt>작성 · 담당</dt><dd data-testid="cal-modal-author-info">${esc(calAuthorLabel(ev))}${calAuthorDept(ev) ? ` · ${esc(calAuthorDept(ev))}` : ''}</dd></div>
          ${calAuthorDept(ev) ? `<div><dt>부서</dt><dd data-testid="cal-modal-author-dept">${esc(calAuthorDept(ev))}</dd></div>` : ''}
          <div><dt>대상 학생</dt><dd>${(ev.student_names || []).length ? esc((ev.student_names || []).join(', ')) : '없음'}</dd></div>
          ${ev.memo ? `<div><dt>메모</dt><dd>${esc(ev.memo)}</dd></div>` : ''}
        </dl>
        ${wdCard}
        ${!wdCard && ev.activity ? `<div class="cal-detail-activity"><h4>진행 내용</h4><p>${esc(ev.activity)}</p></div>` : ''}
        ${!wdCard && !ev.activity ? '<p class="modal-message">아직 진행 기록이 없습니다.</p>' : ''}
        <p class="admin-note">${icon('info', 14)} ${ev.is_shared === true ? '전체 교사 공유 일정입니다. 수정·삭제는 작성자(총무) 또는 서무만 할 수 있습니다.' : '수정·삭제는 작성자 본인 또는 서무만 할 수 있습니다.'}</p>
      </div>
      <div class="modal-actions"><button type="button" class="btn btn-ghost" data-action="modal-close" data-testid="cal-cancel">닫기</button></div>`);
    return;
  }
  /* 대상 학생 선택 상태 초기화 (필터를 바꿔도 선택 유지) */
  state.calSelectedIds = (!data.is_shared && Array.isArray(data.student_ids)) ? data.student_ids.slice() : [];
  state.calStudentFilter = { grade: '', dept: '', q: '' };
  state.calWordDraft = buildWordDateDraft(ev, state.calSelectedIds[0] || '', date);
  const wdVisible = data.type === '말씀데이트' && !sharedDefault;
  const evHasWordDate = ev && ev.type === '말씀데이트' && wordDateReportOf(ev);
  modalOpen(`
    <div class="modal-head"><h2>${ev ? '일정 수정 · 진행 기록' : '일정 등록'}</h2><button type="button" class="icon-btn" data-action="modal-close" aria-label="닫기">${icon('x', 18)}</button></div>
    <form class="modal-form" data-form="calendar-save" data-id="${ev ? escAttr(ev.id) : ''}" data-testid="cal-form" novalidate>
      ${ev && ev.is_shared === true ? `<div class="cal-shared-owner">${calSharedBadgeHTML(ev, 'cal-form-shared-badge')} <small>작성자 ${esc(calAuthorLabel(ev))}${calAuthorDept(ev) ? ` · ${esc(calAuthorDept(ev))}` : ''} · 전체 교사 공유 일정</small></div>` : ''}
      ${ev && ev.teacher_id !== me.id ? `<div class="cal-shared-owner" data-testid="cal-edit-author"><span class="cal-author-badge">${esc(calAuthorLabel(ev))}</span> <small>작성자 ${esc(ev.teacher_name || '')}의 일정을 서무가 수정 중입니다. 저장해도 작성자는 유지됩니다.${calAuthorDept(ev) ? ` (${esc(calAuthorDept(ev))})` : ''}</small></div>` : ''}
      ${ev && ev.teacher_id === me.id && ev.is_shared !== true ? `<div class="cal-form-author" data-testid="cal-form-author"><span class="cal-author-badge">${esc(calAuthorLabel(ev))}</span> <small>작성 · 담당${calAuthorDept(ev) ? ` · ${esc(calAuthorDept(ev))}` : ''}</small></div>` : ''}
      <div class="field-row">
        <div class="field"><label for="cal-type">일정 유형 <span class="req">*</span></label>
          <select id="cal-type" name="type" data-testid="cal-input-type">${CAL_TYPES.map(t => `<option value="${escAttr(t)}" ${data.type === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        </div>
        <div class="field"><label for="cal-date">날짜 <span class="req">*</span></label><input id="cal-date" name="date" type="date" value="${escAttr(data.date)}" data-testid="cal-input-date"></div>
      </div>
      <div class="field"><label for="cal-title">제목 <small>(비우면 유형 이름으로 저장)</small></label><input id="cal-title" name="title" type="text" value="${escAttr(data.title)}" maxlength="60" placeholder="예: 말씀데이트 — 김하은" data-testid="cal-input-title"></div>
      <div class="field-row">
        <div class="field"><label for="cal-start">시작 시간 <small>(선택)</small></label><input id="cal-start" name="start_time" type="time" value="${escAttr(data.start_time || '')}" data-testid="cal-input-start"></div>
        <div class="field"><label for="cal-end">종료 시간 <small>(선택)</small></label><input id="cal-end" name="end_time" type="time" value="${escAttr(data.end_time || '')}" data-testid="cal-input-end"></div>
      </div>
      <div class="field" id="cal-students-field" data-testid="cal-students-field" ${hasStudents ? '' : 'hidden'}>
        <label>대상 학생 <small>(말씀데이트 · 심방 · 상담 — 1명 또는 복수 선택)</small></label>
        ${renderCalStudentToolsHTML(visibleStudents)}
        <div class="cal-student-picks" id="cal-students-list" data-testid="cal-student-picks">${renderCalStudentPicksHTML()}</div>
        <small class="field-hint">진행 완료로 저장하면 선택한 학생의 프로필 <b>활동 이력</b>과 <b>성장 추이</b>(만남 횟수·최근 만남일)에 자동으로 반영됩니다. 말씀데이트·심방은 만남 기록으로 집계됩니다. 담당 교사와 주교사도 이 일정을 조회할 수 있습니다.</small>
      </div>
      <div class="field cal-wd-field" id="cal-worddate-field" data-testid="cal-worddate-field" ${wdVisible ? '' : 'hidden'}>
        <div class="cal-wd-head">
          <h3>🪴 말씀데이트 작성 양식</h3>
          ${evHasWordDate ? `<button type="button" class="btn btn-outline btn-sm" data-action="worddate-copy" data-id="${escAttr(ev.id)}" data-testid="cal-worddate-copy">📋 양식 복사</button>` : ''}
        </div>
        <div id="cal-worddate-box" data-testid="cal-worddate-box">${wordDateBoxInnerHTML()}</div>
      </div>
      <div class="cal-status-row">
        <div class="field"><label for="cal-status">진행 상태</label>
          <select id="cal-status" name="status" data-testid="cal-input-status">
            <option value="${CAL_STATUS_PLANNED}" ${data.status !== CAL_STATUS_DONE ? 'selected' : ''}>예정 (미진행 · 빗금)</option>
            <option value="${CAL_STATUS_DONE}" ${data.status === CAL_STATUS_DONE ? 'selected' : ''}>진행 완료 (활성화)</option>
          </select>
        </div>
      </div>
      ${canShare ? `<div class="field cal-share-field" data-testid="cal-share-field">
        <label class="cal-share-check" for="cal-shared">
          <input type="checkbox" id="cal-shared" name="is_shared" data-testid="cal-input-shared" ${sharedDefault ? 'checked' : ''}>
          <span><b>📢 전체 교사에게 공유</b> <small>체크하면 모든 교사의 교사 캘린더에 <b>[전체 · 총무]</b> 배지로 표시되는 전체 일정 공지가 됩니다. 체크를 끄면 아래 <b>대상 학생</b>에게 내용이 귀속되고 담당 교사·주교사가 확인할 수 있습니다. 공유 일정은 학생 만남 횟수(성장 추이)와 주간보고서에 집계되지 않습니다.</small></span>
        </label>
      </div>` : ''}
      <div class="field"><label for="cal-activity">진행한 활동 내용 <small>(진행 완료 저장 시 필수 · 1000자 이하 · 말씀데이트는 비우면 ‘3. 내용’으로 자동 저장)</small></label><textarea id="cal-activity" name="activity" class="text-input" rows="3" maxlength="1000" placeholder="실제로 진행한 내용을 기록하세요. 저장하면 빗금이 사라지고 활성화됩니다." data-testid="cal-input-activity">${esc(data.activity || '')}</textarea></div>
      <div class="field"><label for="cal-memo">계획 메모 <small>(선택 · 300자 이하)</small></label><textarea id="cal-memo" name="memo" class="text-input" rows="2" maxlength="300" placeholder="약속 장소, 준비물 등" data-testid="cal-input-memo">${esc(data.memo || '')}</textarea></div>
      <div class="login-error" id="cal-error" role="alert" hidden data-testid="cal-error"></div>
      <div class="modal-actions">
        ${ev ? `<button type="button" class="btn btn-danger-ghost cal-delete-btn" data-action="cal-delete" data-id="${escAttr(ev.id)}" data-testid="cal-delete">${icon('trash', 15)} 삭제</button>` : ''}
        <button type="button" class="btn btn-ghost" data-action="modal-close" data-testid="cal-cancel">취소</button>
        <button type="submit" class="btn btn-primary" data-testid="cal-save">${icon('check', 15)} 저장</button>
      </div>
    </form>`);
}

/* ---------- 일정 모달: 학생 선택 필터(학년·부서·검색) — 600명 대응 ---------- */
function renderCalStudentToolsHTML(visibleStudents) {
  const list = visibleStudents || state.students.filter(s => canViewStudent(state.me, s));
  if (list.length <= 12) return '';
  const f = state.calStudentFilter || { grade: '', dept: '', q: '' };
  const grades = Array.from(new Set(list.map(s => s.grade))).filter(Boolean);
  const deptSource = f.grade ? Array.from(new Set(list.filter(s => s.grade === f.grade).map(s => s.department))) : Array.from(new Set(list.map(s => s.department)));
  const depts = selectOptions(deptSource, f.dept).filter(d => !f.dept || d === f.dept || deptSource.includes(d));
  return `<div class="cal-stu-tools" data-testid="cal-student-tools">
    <select id="cal-stu-grade" class="filter-select" data-testid="cal-student-grade" aria-label="학생 학년 필터"><option value="">전체 학년</option>${grades.map(g => `<option value="${escAttr(g)}" ${f.grade === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>
    <select id="cal-stu-dept" class="filter-select" data-testid="cal-student-dept" aria-label="학생 부서 필터"><option value="">전체 부서</option>${depts.map(d => `<option value="${escAttr(d)}" ${f.dept === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select>
    <input id="cal-stu-q" type="search" class="text-input cal-stu-search" data-testid="cal-student-search" placeholder="학생 이름 검색" value="${escAttr(f.q || '')}" autocomplete="off" aria-label="학생 이름 검색">
    <span class="cal-stu-sel-count" data-testid="cal-student-selected-count">선택 <b>${(state.calSelectedIds || []).length}</b>명</span>
  </div>`;
}
function calPickerVisibleStudents() {
  const me = state.me;
  const f = state.calStudentFilter || { grade: '', dept: '', q: '' };
  const q = String(f.q || '').trim().toLowerCase();
  return (state.students || []).filter(s => canViewStudent(me, s)
    && (!f.grade || s.grade === f.grade)
    && (!f.dept || s.department === f.dept)
    && (!q || String(s.name || '').toLowerCase().includes(q) || `${s.grade} ${s.department}`.toLowerCase().includes(q)));
}
function renderCalStudentPicksHTML() {
  const list = calPickerVisibleStudents();
  if (!list.length) return '<span class="att-empty">조건에 맞는 학생이 없습니다. 학년·부서·검색을 바꿔 보세요.</span>';
  const sel = state.calSelectedIds || [];
  const ordered = list.filter(s => sel.includes(s.id)).concat(list.filter(s => !sel.includes(s.id)));
  const shown = ordered.slice(0, CAL_PICKER_LIMIT);
  const moreNote = list.length > shown.length ? `<p class="cal-stu-more" data-testid="cal-student-more">${icon('info', 12)} ${list.length}명 중 ${shown.length}명 표시 — 학년·부서·이름 검색으로 좁혀 주세요.</p>` : '';
  return shown.map(s => {
    const ck = sel.includes(s.id);
    return `<label class="cal-stu-check ${ck ? 'selected' : ''}"><input type="checkbox" name="student_ids" value="${escAttr(s.id)}" ${ck ? 'checked' : ''} data-testid="cal-student-${escAttr(s.id)}"><span>${esc(s.name)}</span><small>${esc(s.grade)} · ${esc(s.department)}</small></label>`;
  }).join('') + moreNote;
}
function refreshCalStudentList() {
  const host = document.getElementById('cal-students-list');
  if (host) host.innerHTML = renderCalStudentPicksHTML();
  const cnt = document.querySelector('[data-testid="cal-student-selected-count"] b');
  if (cnt) cnt.textContent = String((state.calSelectedIds || []).length);
  const deptSel = document.getElementById('cal-stu-dept');
  if (deptSel) {
    const all = state.students.filter(s => canViewStudent(state.me, s));
    const f = state.calStudentFilter;
    const src = f.grade ? Array.from(new Set(all.filter(s => s.grade === f.grade).map(s => s.department))) : Array.from(new Set(all.map(s => s.department)));
    deptSel.innerHTML = '<option value="">전체 부서</option>' + src.map(d => `<option value="${escAttr(d)}" ${f.dept === d ? 'selected' : ''}>${esc(d)}</option>`).join('');
  }
}

/* ---------- 말씀데이트 작성 양식 박스 (모달 내부) ---------- */
function wordDateBoxInnerHTML() {
  const d = state.calWordDraft;
  if (!d) return '';
  const s = d.studentId ? studentById(d.studentId) : null;
  const stageItems = d.stage_items || [];
  const goals = d.goals || [];
  return `
    <div class="wd-auto-grid">
      <div class="wd-auto"><small>🔸이름</small><b data-testid="cal-worddate-name">${esc(d.name || (s ? s.name : '학생 미선택'))}</b></div>
      <div class="wd-auto"><small>🔸만남일</small><b data-testid="cal-worddate-date">${esc(wordDateFmtDate(d.date))}</b></div>
      <div class="wd-auto wd-round-field"><label for="cal-wd-round">회차</label><input id="cal-wd-round" type="number" min="1" max="999" value="${Number(d.round) || 1}" data-testid="cal-worddate-round"><span>회차</span></div>
    </div>
    ${!d.studentId ? `<p class="wd-empty" data-testid="cal-worddate-nostudent">대상 학생을 선택하면 이름 · 회차 · 현단계 · 이전 제목이 자동으로 채워집니다.</p>` : ''}
    <div class="field"><label for="cal-wd-place">🔸장소</label><input id="cal-wd-place" type="text" class="text-input" maxlength="120" value="${escAttr(d.place || '')}" placeholder="예: 카페, 회관" data-testid="cal-worddate-place"></div>
    <div class="field"><label for="cal-wd-situation">🔸현상황</label><textarea id="cal-wd-situation" class="text-input" rows="2" maxlength="1000" placeholder="신앙 · 개인생활 등 현재 상황" data-testid="cal-worddate-situation">${esc(d.situation || '')}</textarea></div>
    <div class="wd-stage" data-testid="cal-worddate-stage">
      <b class="wd-block-title" data-testid="cal-worddate-stage-title">🔸현단계 : ${normalizeExternalStage(d.external_stage) ? `<span class="ext-badge" data-stage="${escAttr(normalizeExternalStage(d.external_stage))}" data-testid="cal-worddate-ext">외적단계 ${esc(normalizeExternalStage(d.external_stage))}</span> · ` : ''}${esc(Number(d.stage) || 0)}단계(${esc(d.stage_title || '')})</b>
      <div class="wd-stage-items">${stageItems.length ? stageItems.map((it, i) => `<button type="button" class="wd-stage-item ${it.checked ? 'on' : 'off'}" data-action="wd-stage-toggle" data-index="${i}" data-testid="cal-worddate-stage-${escAttr(it.id)}" aria-pressed="${it.checked ? 'true' : 'false'}"><span class="wd-stage-no">${i + 1})</span><span class="wd-stage-text">${esc(it.text)}</span><span class="wd-mark">${it.checked ? WORD_DATE_MARK_OK : WORD_DATE_MARK_NO}</span></button>`).join('') : '<span class="wd-empty">표시할 단계 항목이 없습니다.</span>'}</div>
      <small class="field-hint">학생의 이번 달 0~8단계 성장 체크리스트에서 자동으로 불러옵니다. 항목을 누르면 ⭕️/❌가 바뀌고 학생 체크리스트에도 바로 저장됩니다.</small>
    </div>
    <div class="wd-titles" data-testid="cal-worddate-titles">
      <b class="wd-block-title">1. 제목(누적하여 기록)</b>
      <ul class="wd-plain-list" id="cal-worddate-title-list" data-testid="cal-worddate-title-list">${wordDateTitleListInnerHTML()}</ul>
      <div class="wd-inline-input"><span>${Number(d.round) || 1}회차</span><input id="cal-wd-title" type="text" class="text-input" maxlength="160" value="${escAttr(d.titleInput || '')}" placeholder="이번 회차 제목 (예: 하나님의 존재성)" data-testid="cal-worddate-title"></div>
    </div>
    <div class="wd-goals" data-testid="cal-worddate-goals">
      <b class="wd-block-title">2. 학습목표 <small>(교사가 직접 작성 · 항목 추가/삭제)</small></b>
      ${goals.length ? goals.map((g, i) => `<div class="wd-goal-row">
        <span class="wd-goal-no">${i + 1}</span>
        <input type="text" class="text-input" data-wd-goal-input="${i}" data-testid="cal-worddate-goal-input-${i}" value="${escAttr(g.text || '')}" maxlength="300" placeholder="학습목표를 직접 입력하세요" aria-label="학습목표 ${i + 1}">
        <button type="button" class="icon-btn sm wd-goal-remove" data-action="wd-goal-remove" data-index="${i}" data-testid="cal-worddate-goal-remove-${i}" aria-label="학습목표 ${i + 1} 삭제" title="학습목표 삭제">−</button>
      </div>`).join('') : '<p class="wd-empty" data-testid="cal-worddate-goal-empty">학습목표가 없습니다. ‘＋ 학습목표 추가’로 직접 작성하세요.</p>'}
      <button type="button" class="btn btn-outline btn-sm wd-add-btn" data-action="wd-goal-add" data-testid="cal-worddate-goal-add">${icon('plus', 14)} 학습목표 추가</button>
    </div>
    <div class="field"><label for="cal-wd-content">3. 내용(간단히)</label><textarea id="cal-wd-content" class="text-input" rows="3" maxlength="2000" placeholder="나눈 내용을 간단히 정리해 주세요." data-testid="cal-worddate-content">${esc(d.content || '')}</textarea></div>
    <div class="wd-achievements" data-testid="cal-worddate-achievements">
      <b class="wd-block-title">4. 학습목표 달성여부 <small>(2번 학습목표 그대로 연동 · ⭕️/❌ 토글)</small></b>
      <div id="cal-worddate-achievements-list">${wordDateAchievementsInnerHTML()}</div>
    </div>
    <div class="field wd-understanding-field"><label>5. 이해도</label>
      <div class="wd-understanding" role="group" aria-label="이해도 선택">${WORD_DATE_UNDERSTANDING.map(v => `<button type="button" class="wd-und-btn ${d.understanding === v ? 'active' : ''}" data-action="wd-understanding" data-value="${v}" data-testid="cal-worddate-understanding-${v}" aria-pressed="${d.understanding === v ? 'true' : 'false'}">${v}</button>`).join('')}</div>
    </div>
    <div class="field"><label for="cal-wd-reaction">6. 반응(달성여부와 이해도의 근거 포함)</label><textarea id="cal-wd-reaction" class="text-input" rows="3" maxlength="2000" placeholder="학생의 반응과 달성·이해도의 근거를 적어 주세요." data-testid="cal-worddate-reaction">${esc(d.reaction || '')}</textarea></div>
    <div class="field"><label for="cal-wd-next">7. 다음 만남일</label><input id="cal-wd-next" type="date" value="${escAttr(d.next_date || '')}" data-testid="cal-worddate-next"></div>
    <div class="field"><label for="cal-wd-notes">8. 특이사항</label><textarea id="cal-wd-notes" class="text-input" rows="2" maxlength="1000" placeholder="그 밖의 특이사항" data-testid="cal-worddate-notes">${esc(d.notes || '')}</textarea></div>`;
}
function wordDateTitleListInnerHTML() {
  const d = state.calWordDraft;
  if (!d) return '';
  const prev = (d.prevTitles || []).slice().sort((a, b) => a.round - b.round);
  const curTitle = String(d.titleInput || '').trim();
  const titleLines = prev.map(t => `<li data-round="${escAttr(String(t.round))}">- ${esc(String(t.round))}회차: ${esc(t.title)}</li>`);
  if (curTitle && Number(d.round) >= 1) {
    const idx = prev.findIndex(t => Number(t.round) === Number(d.round));
    if (idx >= 0) titleLines[idx] = `<li data-round="${escAttr(String(d.round))}" class="is-current">- ${esc(String(d.round))}회차: ${esc(curTitle)}</li>`;
    else titleLines.push(`<li data-round="${escAttr(String(d.round))}" class="is-current">- ${esc(String(d.round))}회차: ${esc(curTitle)}</li>`);
  }
  return titleLines.length ? titleLines.join('') : '<li class="wd-empty">이전 회차 제목이 없습니다.</li>';
}
function wordDateAchievementsInnerHTML() {
  const d = state.calWordDraft;
  if (!d) return '';
  const goalsWithText = (d.goals || []).map((g, i) => ({ g, i })).filter(x => String(x.g.text || '').trim());
  if (!goalsWithText.length) return '<p class="wd-empty" data-testid="cal-worddate-achieve-empty">2번 학습목표를 입력하면 여기에 자동으로 표시됩니다.</p>';
  return goalsWithText.map(x => `<button type="button" class="wd-achv-item ${x.g.done ? 'on' : 'off'}" data-action="wd-goal-toggle" data-index="${x.i}" data-testid="cal-worddate-achieve-${x.i}" aria-pressed="${x.g.done ? 'true' : 'false'}"><span class="wd-mark">${x.g.done ? WORD_DATE_MARK_OK : WORD_DATE_MARK_NO}</span><span class="wd-achv-text">${esc(x.g.text)}</span></button>`).join('');
}
function refreshWordDateBox() {
  const box = document.getElementById('cal-worddate-box');
  if (!box || !state.calWordDraft) return;
  box.innerHTML = wordDateBoxInnerHTML();
}
function syncWordDateDraftFromDom() {
  const d = state.calWordDraft;
  if (!d) return;
  const val = id => { const el = document.getElementById(id); return el ? el.value : null; };
  const place = val('cal-wd-place'); if (place !== null) d.place = place;
  const sit = val('cal-wd-situation'); if (sit !== null) d.situation = sit;
  const content = val('cal-wd-content'); if (content !== null) d.content = content;
  const reaction = val('cal-wd-reaction'); if (reaction !== null) d.reaction = reaction;
  const next = val('cal-wd-next'); if (next !== null) d.next_date = next;
  const notes = val('cal-wd-notes'); if (notes !== null) d.notes = notes;
  const title = val('cal-wd-title'); if (title !== null) d.titleInput = title;
  const roundRaw = val('cal-wd-round'); if (roundRaw !== null) { const r = Number(roundRaw); if (Number.isFinite(r) && r >= 1) d.round = Math.min(999, Math.floor(r)); }
  const dateEl = val('cal-date'); if (dateEl) d.date = dateEl;
  document.querySelectorAll('[data-wd-goal-input]').forEach(inp => {
    const i = Number(inp.getAttribute('data-wd-goal-input'));
    if (d.goals[i]) d.goals[i].text = inp.value;
  });
}
function syncWordDateForStudentChange() {
  const d = state.calWordDraft;
  if (!d) return;
  const first = (state.calSelectedIds && state.calSelectedIds[0]) || '';
  if (first === d.studentId) return;
  const keepReport = d.hasReport === true && !!d.eventId;
  d.studentId = first;
  const s = first ? studentById(first) : null;
  d.name = s ? s.name : '';
  d.external_stage = externalStageOf(s);
  const stg = wordDateFrontierStage(first);
  if (!keepReport) {
    const auto = wordDateAutoFields(first, d.eventId || '');
    d.round = first ? auto.round : 1;
    d.prevTitles = first ? auto.prevTitles : [];
    d.stage = stg.stage; d.stage_title = stg.title; d.stage_items = stg.items;
  } else {
    d.stage = stg.stage; d.stage_title = stg.title; d.stage_items = stg.items;
  }
  refreshWordDateBox();
}
function syncWordDateField() {
  const typeEl = document.getElementById('cal-type');
  const wrap = document.getElementById('cal-worddate-field');
  if (!typeEl || !wrap) return;
  const sharedEl = document.getElementById('cal-shared');
  const isShared = !!(sharedEl && sharedEl.checked);
  const show = typeEl.value === '말씀데이트' && !isShared;
  wrap.hidden = !show;
  if (show) {
    if (!state.calWordDraft) state.calWordDraft = buildWordDateDraft(null, (state.calSelectedIds || [])[0] || '', (document.getElementById('cal-date') || {}).value || '');
    syncWordDateDraftFromDom();
    refreshWordDateBox();
  }
}

/* 일정 모달: 유형·전체 공유 체크 상태에 따라 '대상 학생' 입력 영역 표시를 동기화한다 */
function syncCalStudentsField() {
  const typeEl = document.getElementById('cal-type');
  const field = document.getElementById('cal-students-field');
  if (!typeEl || !field) return;
  const sharedEl = document.getElementById('cal-shared');
  const isShared = !!(sharedEl && sharedEl.checked);
  field.hidden = !(CAL_STUDENT_TYPES.includes(typeEl.value) && !isShared);
  syncWordDateField();
}

async function handleCalendarSave(form) {
  const err = document.getElementById('cal-error');
  if (err) err.hidden = true;
  const fd = new FormData(form);
  const type = String(fd.get('type') || '').trim();
  const status = String(fd.get('status') || CAL_STATUS_PLANNED).trim();
  const isShared = !!(document.getElementById('cal-shared') && document.getElementById('cal-shared').checked);
  let activity = String(fd.get('activity') || '').trim();
  const student_ids = CAL_STUDENT_TYPES.includes(type) && !isShared ? (state.calSelectedIds || []).slice() : [];
  let word_date_report = '';
  let wdReport = null;
  if (type === '말씀데이트' && !isShared) {
    syncWordDateDraftFromDom();
    wdReport = wordDateDraftToReport(state.calWordDraft);
    if (wdReport && !wordDateReportIsEmpty(wdReport)) {
      if (wdReport.name) wdReport.name = wdReport.name;
      else if (student_ids[0]) { const s0 = studentById(student_ids[0]); if (s0) wdReport.name = s0.name; }
      word_date_report = JSON.stringify(wdReport);
      if (!activity && wdReport.content) activity = wdReport.content.slice(0, 1000);
    }
  }
  let title = String(fd.get('title') || '').trim();
  if (!title && type === '말씀데이트') {
    const nm = (wdReport && wdReport.name) || (student_ids[0] ? (studentById(student_ids[0]) || {}).name : '');
    if (nm) title = `말씀데이트 — ${nm}`;
  }
  if (status === CAL_STATUS_DONE && !activity) {
    const msg = type === '말씀데이트' ? '진행 완료로 저장하려면 말씀데이트 ‘3. 내용’ 또는 진행한 활동 내용을 입력해 주세요.' : '진행 완료로 저장하려면 진행한 활동 내용을 입력해 주세요.';
    if (err) { err.hidden = false; err.textContent = msg; }
    toast(msg, 'error');
    return;
  }
  const payload = {
    id: form.dataset.id || undefined,
    type, title, date: String(fd.get('date') || '').trim(),
    start_time: String(fd.get('start_time') || '').trim(), end_time: String(fd.get('end_time') || '').trim(),
    student_ids, memo: String(fd.get('memo') || '').trim(), status, activity,
    word_date_report,
    is_shared: isShared
  };
  const btn = form.querySelector('button[type="submit"]');
  if (btn && btn.disabled) return;
  if (btn) { btn.disabled = true; btn.innerHTML = `${icon('refresh', 15)} 저장 중…`; }
  try {
    const data = await Api.saveCalendarEvent(state.token, payload);
    applyDataPayload(data);
    if (state.view === 'profile' && state.currentStudentId) state.profileOpen[state.currentStudentId] = { ...(state.profileOpen[state.currentStudentId] || {}), activity: true };
    closeModal();
    toast(status === CAL_STATUS_DONE ? `일정을 진행 완료로 저장했습니다. 완료 표시가 활성화됩니다.${STAGE_MEETING_TYPES.includes(type) && student_ids.length ? ' 학생 성장 추이의 만남 횟수에 자동 반영됩니다.' : ''}` : '일정을 저장했습니다.', 'success');
    render();
  } catch (errApi) {
    if (btn) { btn.disabled = false; btn.innerHTML = `${icon('check', 15)} 저장`; }
    if (err) { err.hidden = false; err.textContent = (errApi && errApi.message) || '일정을 저장하지 못했습니다.'; }
    handleApiError(errApi, '일정을 저장하지 못했습니다.');
  }
}

function handleCalendarDelete(id) {
  const ev = (state.calendar || []).find(x => x.id === id);
  if (!ev) return;
  closeModal();
  confirmAction('일정 삭제', `'${ev.title}' 일정을 삭제할까요? 학생 활동 이력에서도 함께 사라집니다.`, async () => {
    try {
      const data = await Api.deleteCalendarEvent(state.token, id);
      applyDataPayload(data);
      toast('일정을 삭제했습니다.', 'success');
      render();
    } catch (err) {
      handleApiError(err, '일정을 삭제하지 못했습니다.');
    }
  }, '삭제');
}

async function copyTextToClipboard(text, okMsg) {
  if (!text) return false;
  const okText = okMsg || '복사했습니다.';
  try {
    if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('no clipboard');
    await navigator.clipboard.writeText(text);
    toast(okText, 'success');
    return true;
  } catch (e) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.focus(); ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      toast(ok ? okText : '복사하지 못했습니다. 텍스트를 길게 눌러 복사해 주세요.', ok ? 'success' : 'error');
      return ok;
    } catch (e2) {
      toast('복사하지 못했습니다. 텍스트를 길게 눌러 복사해 주세요.', 'error');
      return false;
    }
  }
}

async function handleCalReportCopy() {
  const el = document.querySelector('[data-testid="cal-report-text"]');
  const text = el ? el.textContent : '';
  if (!text) return;
  await copyTextToClipboard(text, '주간보고서 전체 텍스트를 복사했습니다.');
}

async function handleWordDateCopy(eventId) {
  const ev = (state.calendar || []).find(x => x.id === eventId);
  if (!ev) return;
  const rep = wordDateReportOf(ev);
  if (!rep) { toast('저장된 말씀데이트 양식이 없습니다.', 'info'); return; }
  await copyTextToClipboard(buildWordDateTemplate(ev, rep), '🪴말씀데이트🪴 양식을 복사했습니다.');
}

async function handleWordDateStageToggle(item) {
  const d = state.calWordDraft;
  if (!d || !d.studentId || !item) return;
  const month = todayMonth();
  const map = stageCheckedMap(d.studentId, month);
  map[item.id] = item.checked === true;
  const trueMap = stageTrueMap(map);
  const snapshot = applyLocalStageRecord(d.studentId, month, trueMap);
  try {
    const data = await Api.saveStageCheck(state.token, { student_id: d.studentId, month, checked_items: trueMap });
    applyDataPayload(data);
  } catch (err) {
    item.checked = !item.checked;
    const list = state.stageChecks || [];
    if (snapshot.before) Object.assign(snapshot.rec, snapshot.before);
    else { const idx = list.indexOf(snapshot.rec); if (idx >= 0) list.splice(idx, 1); }
    refreshWordDateBox();
    handleApiError(err, '성장 체크리스트를 저장하지 못했습니다.');
  }
}

/* 학생 프로필 — 활동 이력 (말씀데이트 · 심방 · 상담 진행 완료 일정 자동 표시) */
function renderStudentActivitySection(student) {
  const me = state.me;
  const list = studentActivityHistory(student.id);
  return profileAccSectionHtml(student.id, 'activity', {
    sectionClass: 'activity-section',
    sectionTestid: 'student-activity',
    titleHtml: `${icon('calendar', 17)} 활동 이력`,
    badge: `${list.length}건`,
    bodyHtml: `<p class="profile-acc-desc">말씀데이트 · 심방 · 상담을 진행 완료로 저장하면 작성자 직책과 무관하게 해당 학생에게 귀속되어 자동으로 기록됩니다. · ${esc(student.name)}</p>
    ${list.length ? `<ul class="activity-list">${list.map(ev => {
      const wdCard = (ev.type === '말씀데이트' && wordDateReportOf(ev)) ? wordDateCardHTML(ev, { compact: true }) : '';
      return `
      <li class="activity-item activity-${CAL_TYPE_CLASS[ev.type] || 'etc'} ${me && ev.teacher_id !== me.id ? 'is-other-author' : ''}" data-testid="activity-item-${escAttr(ev.id)}" data-type="${escAttr(ev.type)}" data-author="${escAttr(ev.teacher_name || '')}">
        <div class="activity-item-head">${calTypeBadge(ev.type)} <b>${esc(ev.title)}</b> <span class="activity-date">${esc(ev.date)}${ev.start_time ? ` ${esc(ev.start_time)}` : ''}</span></div>
        <div class="activity-item-meta">담당 <span class="cal-author-badge" data-testid="activity-author-${escAttr(ev.id)}">${esc(calAuthorLabel(ev))}</span>${wdCard ? ` · <span class="wd-mini-summary" data-testid="activity-worddate-summary-${escAttr(ev.id)}">${esc(wordDateSummaryLine(ev))}</span>` : ''}</div>
        ${wdCard || (ev.activity ? `<p class="activity-item-body">${esc(ev.activity)}</p>` : '')}
      </li>`;
    }).join('')}</ul>` : `<p class="att-empty" data-testid="activity-empty">아직 진행 완료된 활동 기록이 없습니다.</p>`}`
  });
}

/* =========================================================
   15-3-1. 0~8단계 성장 체크리스트 (학생 프로필 섹션 + 전용 취합 메뉴 #/stages)
   ========================================================= */
function stageMonthValue() { return isValidMonth(state.stageMonth) ? state.stageMonth : todayMonth(); }
function stageAnchorValue() { return isValidMonth(state.stageAnchor) ? state.stageAnchor : todayMonth(); }
function rerenderKeepScroll() {
  const y = window.scrollY || 0;
  render();
  if (typeof window.scrollTo === 'function') window.scrollTo(0, y);
}

function stageGroupCollapsed(studentId, stage, curStage) {
  const key = `${studentId}:${stage}`;
  if (Object.prototype.hasOwnProperty.call(state.stageCollapsed, key)) return !!state.stageCollapsed[key];
  return curStage !== null ? stage > curStage + 1 : stage > 0;
}

function studentStagesInnerHTML(student) {
  const month = stageMonthValue();
  const st = stageMonthStatus(student.id, month);
  const change = stageChangeOf(student.id, month);
  const meet = stageMeetingSummary(student.id, month);
  const checked = stageCheckedMap(student.id, month);
  const curStage = st.stage;
  const changeHtml = change
    ? `<span class="stage-change stage-change-${stageChangeClass(change)}" data-testid="profile-stage-change">${stageChangeLabel(change)}</span>`
    : `<span class="stage-change stage-change-none" data-testid="profile-stage-change">비교 없음</span>`;
  const groupsHtml = STAGE_DEFS.map(def => {
    const total = def.items.length;
    const done = def.items.filter(it => checked[it.id]).length;
    const complete = done === total;
    const collapsed = stageGroupCollapsed(student.id, def.stage, curStage);
    return `<div class="stage-group ${complete ? 'is-complete' : ''} ${collapsed ? 'is-collapsed' : ''}" data-testid="stage-group-${def.stage}" data-complete="${complete ? '1' : '0'}">
      <button type="button" class="stage-group-head" data-action="stage-toggle" data-stage="${def.stage}" aria-expanded="${!collapsed}" data-testid="stage-toggle-${def.stage}">
        <span class="stage-tw">${collapsed ? '+' : '−'}</span>
        <span class="stage-no">${def.stage}단계</span>
        <span class="stage-title">${esc(def.title)}</span>
        <span class="stage-progress">${done}/${total}</span>
        <span class="stage-done-chip ${complete ? 'on' : ''}" data-testid="stage-done-${def.stage}">${complete ? '✔ 완료' : ''}</span>
      </button>
      <div class="stage-items" data-testid="stage-items-${def.stage}" ${collapsed ? 'hidden' : ''}>
        ${def.items.map(it => `<label class="stage-item ${checked[it.id] ? 'is-checked' : ''}" data-testid="stage-item-${escAttr(it.id)}">
          <input type="checkbox" data-stage-item="${escAttr(it.id)}" data-testid="stage-check-${escAttr(it.id)}" ${checked[it.id] ? 'checked' : ''}>
          <span class="stage-item-code">${esc(it.id)}</span>
          <span class="stage-item-text">${esc(it.text)}</span>
        </label>`).join('')}
      </div>
    </div>`;
  }).join('');
  const series = stageTrendSeries(student.id, month, 6);
  const rec = st.rec;
  return `<div class="profile-acc-subhead"><p class="profile-acc-desc">한 단계의 항목을 모두 체크하면 이 단계를 달성합니다. 현재 단계는 달성한 단계 중 가장 높은 단계이며, 체크는 자동 저장됩니다.</p><span class="att-scope-chip">${esc(student.name)} · ${esc(monthLabel(month))}</span></div>
    <div class="stage-summary" data-testid="stage-summary">
      <span class="stage-summary-item"><small>현재 단계</small><b class="stage-badge" data-testid="profile-stage-badge" data-stage="${curStage === null ? '' : curStage}">${curStage === null ? '미측정' : curStage + '단계'}</b></span>
      <span class="stage-summary-item"><small>전월 대비</small>${changeHtml}</span>
      <span class="stage-summary-item"><small>이번 달 만남</small><b class="${meet.thisCount === 0 ? 'stage-meet-zero' : ''}" data-testid="profile-meet-this-month">${meet.thisCount}회</b></span>
      <span class="stage-summary-item"><small>최근 만남일</small><b data-testid="profile-meet-last">${meet.lastDate ? `${esc(meet.lastDate)}${meet.elapsed !== null ? ` (${meet.elapsed}일 전)` : ''}` : '없음'}</b></span>
    </div>
    <div class="stage-toolbar">
      <div class="stage-month-nav">
        <button type="button" class="icon-btn" data-action="stage-month-prev" data-testid="stage-month-prev" aria-label="이전 달">${icon('back', 16)}</button>
        <input type="month" id="stage-month-input" class="text-input stage-month-input" value="${escAttr(month)}" data-testid="stage-month-input" aria-label="체크리스트 월">
        <button type="button" class="icon-btn" data-action="stage-month-next" data-testid="stage-month-next" aria-label="다음 달">${icon('chevron', 16)}</button>
        <button type="button" class="btn btn-ghost btn-sm" data-action="stage-month-now" data-testid="stage-month-now">이번 달</button>
      </div>
      <div class="stage-toolbar-right">
        <span class="stage-saved" data-testid="stage-saved-at">${rec && rec.updated_at ? `${esc(rec.updated_by || '')} · ${esc(formatDateTime(rec.updated_at))} 저장` : '아직 체크 기록 없음'}</span>
        <button type="button" class="btn btn-outline btn-sm" data-action="stage-copy-prev" data-testid="stage-copy-prev">${icon('copy', 14)} 지난달 체크 불러오기</button>
      </div>
    </div>
    <div class="stage-groups">${groupsHtml}</div>
    <div class="stage-trend-box">
      <h3>${icon('trendUp', 15)} ${esc(student.name)} 단계향상 추이</h3>
      ${buildStageTrendSvg(series, { testid: 'stage-trend-svg', studentId: student.id, label: `${student.name} 단계향상 추이` })}
    </div>
    <p class="stage-foot-note">${icon('info', 13)} 교사 캘린더에서 <b>말씀데이트</b>·<b>심방</b> 일정을 <b>진행 완료</b>로 저장하면 이번 달 만남·최근 만남일에 자동 반영됩니다.</p>`;
}
function renderStudentStagesSection(student) {
  const month = stageMonthValue();
  const curStage = stageMonthStatus(student.id, month).stage;
  return profileAccSectionHtml(student.id, 'stages', {
    sectionClass: 'stage-section',
    sectionTestid: 'student-stages',
    sectionAttrs: ` data-student-id="${escAttr(student.id)}" data-month="${escAttr(month)}"`,
    titleHtml: `${icon('listCheck', 17)} 0~8단계 성장 체크리스트`,
    badge: curStage === null ? '미측정' : `현재 ${curStage}단계`,
    bodyHtml: studentStagesInnerHTML(student)
  });
}
/* ---------- 프로필 수정: 외적 단계(A~G) 선택 + 기준표 · 내적 0~8단계 체크리스트 ---------- */
function renderExtStageDetailHTML(code) {
  const ext = normalizeExternalStage(code);
  const def = externalStageDef(ext);
  if (!def) return `<p class="wd-empty ext-stage-detail-empty" data-testid="ext-stage-detail-empty">단계를 선택하면 해당 외적 단계의 기준표를 보여 줍니다.</p>`;
  const list = arr => (arr || []).map(x => `<li>${esc(x)}</li>`).join('');
  return `<table class="ext-stage-table" data-testid="ext-stage-table">
    <tbody>
      <tr><th>대상</th><td data-testid="ext-detail-label"><span class="ext-badge" data-stage="${escAttr(def.code)}">${esc(def.code)}</span> ${esc(def.label)}</td></tr>
      <tr><th>1. 활동기준</th><td data-testid="ext-detail-activity"><ul>${list(def.activity)}</ul></td></tr>
      <tr><th>2. 만남/말씀데이트 기준</th><td data-testid="ext-detail-meet"><ul>${list(def.meet)}</ul></td></tr>
      <tr><th>분기 평가 기준</th><td data-testid="ext-detail-quarter">${esc(def.quarter)}</td></tr>
      <tr><th>목표</th><td data-testid="ext-detail-goal">${esc(def.goal)}</td></tr>
    </tbody>
  </table>`;
}
function renderExternalStageEditSection(draft) {
  const ext = externalStageOf(draft);
  const btn = def => {
    const on = def.code === ext;
    return `<button type="button" class="ext-stage-btn ${on ? 'selected' : ''}" data-action="ext-stage-pick" data-stage="${escAttr(def.code)}" data-testid="ext-stage-btn-${escAttr(def.code)}" aria-pressed="${on ? 'true' : 'false'}"><b>${esc(def.code)}</b><span>${esc(def.label)}</span></button>`;
  };
  return `<section class="ext-stage-edit-section" data-testid="ext-stage-edit-section">
    <header class="ext-stage-edit-head">
      <h2>🌱 외적 부분 — 외적 단계 (A~G) <span class="count-badge" data-testid="ext-stage-selected">${esc(ext || '미설정')}</span></h2>
      <p class="field-hint">학생의 현재 외적 단계를 선택하세요. 선택한 단계의 활동기준 · 만남/말씀데이트 기준 · 분기 평가 · 목표를 함께 보여 줍니다. (D는 D-1 주일 / D-2 월,화 · 사명을 부여하면 A 사명자로 자동 선택)</p>
    </header>
    <div class="ext-stage-picker" data-testid="ext-stage-picker">
      ${EXTERNAL_STAGE_DEFS.map(btn).join('')}
      <button type="button" class="ext-stage-btn ext-stage-none ${ext ? '' : 'selected'}" data-action="ext-stage-pick" data-stage="" data-testid="ext-stage-btn-none" aria-pressed="${ext ? 'false' : 'true'}"><b>–</b><span>미설정</span></button>
    </div>
    <div class="ext-stage-detail" data-testid="ext-stage-detail" data-stage="${escAttr(ext)}">${renderExtStageDetailHTML(ext)}</div>
  </section>`;
}
function refreshExtStageEditDom() {
  if (!state.draft) return;
  const ext = externalStageOf(state.draft);
  document.querySelectorAll('.ext-stage-btn').forEach(b => {
    const bs = normalizeExternalStage(b.dataset.stage || '');
    const on = bs && bs === ext;
    b.classList.toggle('selected', !!on || (!bs && !ext));
    b.setAttribute('aria-pressed', on || (!bs && !ext) ? 'true' : 'false');
  });
  const sel = document.querySelector('[data-testid="ext-stage-selected"]');
  if (sel) sel.textContent = ext || '미설정';
  const det = document.querySelector('[data-testid="ext-stage-detail"]');
  if (det) { det.dataset.stage = ext; det.innerHTML = renderExtStageDetailHTML(ext); }
}
function renderInternalStageEditSection(draft) {
  if (!draft || !draft.id) {
    return `<section class="int-stage-edit-section" data-testid="int-stage-edit-section">
      <header class="int-stage-edit-head">
        <h2>🔸 내적 부분 — 0~8단계 성장 체크리스트</h2>
        <p class="field-hint" data-testid="int-stage-edit-new-hint">학생을 먼저 저장하면 이 화면에서 0~8단계 성장 체크리스트(월별 체크 · 지난달 불러오기)를 입력할 수 있습니다.</p>
      </header>
    </section>`;
  }
  const month = stageMonthValue();
  const curStage = stageMonthStatus(draft.id, month).stage;
  const student = state.students.find(x => x.id === draft.id) || draft;
  return `<section class="int-stage-edit-section" data-testid="int-stage-edit-section">
    <header class="int-stage-edit-head">
      <h2>🔸 내적 부분 — 0~8단계 성장 체크리스트 <span class="count-badge" data-testid="int-stage-edit-badge">${curStage === null ? '미측정' : `현재 ${curStage}단계`}</span></h2>
      <p class="field-hint">한 단계의 항목을 모두 체크하면 이 단계를 달성합니다. 체크 · 월 이동은 자동 저장됩니다.</p>
    </header>
    <div class="student-stages-editor" data-testid="student-stages-editor" data-student-id="${escAttr(draft.id)}" data-month="${escAttr(month)}">${studentStagesInnerHTML(student)}</div>
  </section>`;
}

function refreshStudentStagesDom(studentId) {
  const s = state.students.find(x => x.id === studentId);
  if (!s) return;
  const y = window.scrollY || 0;
  const ed = document.querySelector('[data-testid="student-stages-editor"]');
  if (ed) {
    ed.innerHTML = studentStagesInnerHTML(s);
    ed.setAttribute('data-month', stageMonthValue());
    const badge = document.querySelector('[data-testid="int-stage-edit-badge"]');
    if (badge) { const cur = stageMonthStatus(studentId, stageMonthValue()).stage; badge.textContent = cur === null ? '미측정' : `현재 ${cur}단계`; }
    if (typeof window.scrollTo === 'function') window.scrollTo(0, y);
    return;
  }
  const host = document.querySelector('[data-testid="student-stages"]');
  if (!host) return;
  host.outerHTML = renderStudentStagesSection(s);
  if (typeof window.scrollTo === 'function') window.scrollTo(0, y);
}

function applyLocalStageRecord(studentId, month, trueMap) {
  invalidateStageIndex();
  const list = state.stageChecks || (state.stageChecks = []);
  const now = nowISO();
  const meName = state.me ? state.me.name : '';
  let rec = list.find(r => r.student_id === studentId && r.month === month);
  const before = rec ? { checked_items: stageTrueMap(normalizeStageChecked(rec.checked_items)), updated_by: rec.updated_by, updated_at: rec.updated_at } : null;
  if (rec) Object.assign(rec, { checked_items: trueMap, updated_by: meName, updated_at: now });
  else { rec = { student_id: studentId, month, checked_items: trueMap, updated_by: meName, updated_at: now }; list.push(rec); }
  return { before, rec };
}

async function handleStageItemToggle(itemId, checked) {
  const studentId = state.currentStudentId;
  const month = stageMonthValue();
  if (!studentId || !STAGE_ITEM_IDS.includes(itemId)) return;
  const map = stageCheckedMap(studentId, month);
  map[itemId] = checked === true;
  const trueMap = stageTrueMap(map);
  const snapshot = applyLocalStageRecord(studentId, month, trueMap);
  refreshStudentStagesDom(studentId);
  try {
    const data = await Api.saveStageCheck(state.token, { student_id: studentId, month, checked_items: trueMap });
    applyDataPayload(data);
    refreshStudentStagesDom(studentId);
  } catch (err) {
    const list = state.stageChecks || [];
    if (snapshot.before) Object.assign(snapshot.rec, snapshot.before);
    else { const idx = list.indexOf(snapshot.rec); if (idx >= 0) list.splice(idx, 1); }
    refreshStudentStagesDom(studentId);
    handleApiError(err, '성장 체크리스트를 저장하지 못했습니다.');
  }
}

async function handleStageCopyPrev() {
  const studentId = state.currentStudentId;
  const month = stageMonthValue();
  const prev = prevMonthOf(month);
  const prevRec = stageCheckRecordFor(studentId, prev);
  const prevMap = normalizeStageChecked(prevRec ? prevRec.checked_items : null);
  const trueMap = stageTrueMap(prevMap);
  const count = Object.keys(trueMap).length;
  if (!count) { toast(`${monthLabel(prev)}에는 불러올 체크 기록이 없습니다.`, 'info'); return; }
  try {
    const data = await Api.saveStageCheck(state.token, { student_id: studentId, month, checked_items: trueMap });
    applyDataPayload(data);
    refreshStudentStagesDom(studentId);
    toast(`${monthLabel(prev)} 체크 ${count}개 항목을 불러왔습니다.`, 'success');
  } catch (err) {
    handleApiError(err, '지난달 체크를 불러오지 못했습니다.');
  }
}

function stageFilteredStudents() {
  const q = String(state.stageQ || '').trim().toLowerCase();
  return (state.students || []).filter(s => {
    if (state.stageGrade && s.grade !== state.stageGrade) return false;
    if (state.stageDept && s.department !== state.stageDept) return false;
    if (q) {
      const hay = `${s.name} ${s.grade} ${s.department}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function stageKpiCard(testid, label, value, unit, tone) {
  return `<div class="stage-kpi ${tone || ''}" data-testid="${testid}"><small>${esc(label)}</small><b>${esc(String(value))}${unit ? `<span>${esc(unit)}</span>` : ''}</b></div>`;
}

function renderStagesDynamic() {
  const anchor = stageAnchorValue();
  const months = [shiftMonth(anchor, -2), shiftMonth(anchor, -1), anchor];
  const filtered = stageFilteredStudents();
  let trendId = state.stageTrendStudentId;
  if (!trendId || !filtered.some(s => s.id === trendId)) {
    trendId = filtered[0] ? filtered[0].id : '';
    state.stageTrendStudentId = trendId;
  }
  const stagePageSize = PAGE_SIZE_STAGE;
  state.stagePage = clampPage(state.stagePage, filtered.length, stagePageSize);
  const pageRows = filtered.slice((state.stagePage - 1) * stagePageSize, state.stagePage * stagePageSize);
  const rowsHtml = filtered.length ? pageRows.map(s => {
    const cells = months.map(m => {
      const st = stageMonthStatus(s.id, m);
      const ch = stageChangeOf(s.id, m);
      return `<td class="stage-cell ${st.meetings === 0 ? 'meet-zero-cell' : ''}" data-testid="stage-cell-${escAttr(s.id)}-${escAttr(m)}" data-stage="${st.stage === null ? '' : st.stage}" data-meetings="${st.meetings}">
        <span class="stage-cell-main">${st.stage === null ? '<span class="stage-blank">–</span>' : `<b>${st.stage}단계</b>`}</span>
        ${ch ? `<span class="stage-change stage-change-${stageChangeClass(ch)}">${stageChangeLabel(ch)}</span>` : ''}
        <span class="stage-cell-meet ${st.meetings === 0 ? 'is-zero' : ''}">만남 ${st.meetings}회</span>
      </td>`;
    }).join('');
    const change = stageChangeOf(s.id, anchor);
    const meet = stageMeetingSummary(s.id, anchor);
    const extCode = externalStageOf(s);
    return `<tr class="stage-table-row ${trendId === s.id ? 'is-selected' : ''}" data-action="stage-pick-student" data-id="${escAttr(s.id)}" data-testid="stage-table-row-${escAttr(s.id)}">
      <td class="stage-name-cell"><b>${esc(s.name)}</b></td>
      <td class="stage-scope-cell"><span class="mini-chip">${esc(s.grade)}</span> <span class="mini-chip">${esc(s.department)}</span></td>
      <td class="stage-ext-cell" data-testid="stage-row-ext-${escAttr(s.id)}" data-stage="${escAttr(extCode)}">${extCode ? `<span class="ext-badge" data-stage="${escAttr(extCode)}" title="${escAttr(externalStageTitle(extCode))}">${esc(extCode)}</span>` : '<span class="stage-blank">–</span>'}</td>
      ${cells}
      <td data-testid="stage-row-change-${escAttr(s.id)}"><span class="stage-change stage-change-${stageChangeClass(change)}">${change ? stageChangeLabel(change) : '–'}</span></td>
      <td data-testid="stage-row-last-${escAttr(s.id)}">${meet.lastDate ? `${esc(meet.lastDate)} <small>(${meet.elapsed}일 전)</small>` : '<span class="stage-blank">–</span>'}</td>
    </tr>`;
  }).join('') : `<tr><td colspan="${months.length + 5}" class="att-empty">조건에 맞는 학생이 없습니다.</td></tr>`;
  const trendStudent = state.students.find(s => s.id === trendId) || null;
  const trendSeries = trendId ? stageTrendSeries(trendId, anchor, 6) : [];
  const trendOptions = filtered.map(s => `<option value="${escAttr(s.id)}" ${s.id === trendId ? 'selected' : ''}>${esc(s.name)} (${esc(s.grade)} · ${esc(s.department)})</option>`).join('');
  const trendHtml = trendStudent
    ? `<div class="stage-trend-box" data-testid="stage-trend-box">
        <div class="stage-trend-head">
          <h3>${icon('trendUp', 15)} ${esc(trendStudent.name)} 단계향상 추이</h3>
          <select id="stage-trend-select" class="select stage-trend-select" data-testid="stage-trend-select" aria-label="추이 학생 선택">${trendOptions}</select>
        </div>
        ${buildStageTrendSvg(trendSeries, { testid: 'stage-trend-svg', studentId: trendId, label: `${trendStudent.name} 단계향상 추이` })}
      </div>`
    : '<p class="att-empty" data-testid="stage-trend-empty">표시할 학생이 없습니다.</p>';
  return `<div class="stage-table-wrap" data-testid="stage-table-wrap">
    <table class="stage-table" data-testid="stage-table">
      <thead><tr>
        <th rowspan="2">학생</th><th rowspan="2">학년·부서</th><th rowspan="2">외적 단계</th>
        ${months.map(m => `<th class="stage-month-th" data-testid="stage-month-th-${escAttr(m)}">${esc(monthLabel(m))}</th>`).join('')}
        <th rowspan="2">전월 대비</th><th rowspan="2">최근 만남일</th>
      </tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>
  ${pagerHTML({ scope: 'stage', total: filtered.length, page: state.stagePage, size: stagePageSize, testid: 'stage-pager', label: '성장 추이 표 페이지' })}
  ${trendHtml}`;
}

/* 상단 단계 분포 카드 — 내적 0~8단계 + 외적 A~G (필터 반영) */
function renderStageDistributionsHtml() {
  const anchor = stageAnchorValue();
  const filtered = stageFilteredStudents();
  const dist = [];
  for (let n = 0; n <= STAGE_MAX; n++) dist.push(filtered.filter(s => stageMonthStatus(s.id, anchor).stage === n).length);
  const unmeasured = filtered.filter(s => stageMonthStatus(s.id, anchor).stage === null).length;
  const maxDist = Math.max(1, ...dist);
  const distHtml = dist.map((c, n) => `<div class="stage-dist-card ${c ? '' : 'is-empty'}" data-testid="stage-dist-${n}" data-count="${c}">
      <span class="stage-dist-no">${n}단계</span>
      <b class="stage-dist-count">${c}<small>명</small></b>
      <span class="stage-dist-bar"><i style="width:${Math.round((c / maxDist) * 100)}%"></i></span>
    </div>`).join('');
  const extDist = EXTERNAL_STAGE_CODES.map(code => ({ code, count: filtered.filter(s => externalStageOf(s) === code).length }));
  const extUnset = filtered.filter(s => !externalStageOf(s)).length;
  const maxExtDist = Math.max(1, ...extDist.map(x => x.count));
  const extDistHtml = extDist.map(x => `<div class="stage-dist-card ext-dist-card ${x.count ? '' : 'is-empty'}" data-testid="stage-ext-dist-${escAttr(x.code)}" data-count="${x.count}">
      <span class="stage-dist-no"><span class="ext-badge" data-stage="${escAttr(x.code)}">${esc(x.code)}</span> ${esc((externalStageDef(x.code) || {}).label || '')}</span>
      <b class="stage-dist-count">${x.count}<small>명</small></b>
      <span class="stage-dist-bar"><i style="width:${Math.round((x.count / maxExtDist) * 100)}%"></i></span>
    </div>`).join('');
  return `<section class="stage-dist-section" data-testid="stage-dist-section">
    <h3>${icon('students', 15)} ${esc(monthLabel(anchor))} 현재 단계별 학생 수 <small class="stage-dist-sub">내적 0~8단계</small></h3>
    <div class="stage-dist-grid">${distHtml}</div>
    ${unmeasured ? `<p class="stage-foot-note" data-testid="stage-dist-unmeasured">미측정 ${unmeasured}명 (체크·만남 기록 없음)</p>` : ''}
  </section>
  <section class="stage-dist-section stage-ext-dist-section" data-testid="stage-ext-dist-section">
    <h3>🌱 외적 단계(A~G)별 학생 수 <small>내적 단계와 함께 표시 · 외적 단계는 프로필 수정에서 입력</small></h3>
    <div class="stage-dist-grid stage-ext-dist-grid">${extDistHtml}</div>
    ${extUnset ? `<p class="stage-foot-note" data-testid="stage-ext-dist-unset">외적 단계 미설정 ${extUnset}명</p>` : ''}
  </section>`;
}

function updateStagesDynamic() {
  const host = document.querySelector('[data-testid="stage-dynamic"]');
  if (!host) return;
  host.innerHTML = renderStagesDynamic();
  const distHost = document.querySelector('[data-testid="stage-dist-host"]');
  if (distHost) distHost.innerHTML = renderStageDistributionsHtml();
  const cnt = document.querySelector('[data-testid="stage-filter-count"]');
  if (cnt) cnt.innerHTML = `표시 <b>${stageFilteredStudents().length}</b>명`;
}

function renderStagesView() {
  const anchor = stageAnchorValue();
  const sum = stageSummarize(anchor);
  const filtered = stageFilteredStudents();
  const gradeOpts = state.org.grades.filter(g => (state.students || []).some(s => s.grade === g));
  const deptOpts = state.stageGrade ? gradeDepts(state.stageGrade) : state.org.departments;
  const missedPageSize = PAGE_SIZE_MISSED;
  state.stageMissedPage = clampPage(state.stageMissedPage, sum.missed.length, missedPageSize);
  const missedPage = sum.missed.slice((state.stageMissedPage - 1) * missedPageSize, state.stageMissedPage * missedPageSize);
  const missedHtml = sum.missed.length ? `<div class="stage-table-wrap"><table class="stage-table stage-missed-table" data-testid="stage-missed-table">
    <thead><tr><th>학생</th><th>학년·부서</th><th>최근 만남일</th><th>경과일</th><th>이번 달 만남</th></tr></thead>
    <tbody>${missedPage.map(x => `<tr data-testid="stage-missed-row-${escAttr(x.student.id)}" data-elapsed="${x.meet.elapsed === null ? '' : x.meet.elapsed}">
      <td><b>${esc(x.student.name)}</b></td>
      <td>${esc(x.student.grade)} · ${esc(x.student.department)}</td>
      <td data-testid="stage-missed-last-${escAttr(x.student.id)}">${x.meet.lastDate ? esc(x.meet.lastDate) : '–'}</td>
      <td data-testid="stage-missed-days-${escAttr(x.student.id)}">${x.meet.elapsed !== null ? `${x.meet.elapsed}일` : '–'}</td>
      <td><span class="stage-meet-zero">0회</span></td>
    </tr>`).join('')}</tbody></table></div>${pagerHTML({ scope: 'stage-missed', total: sum.missed.length, page: state.stageMissedPage, size: missedPageSize, testid: 'stage-missed-pager', label: '두 달 연속 미만남 페이지' })}`
    : `<p class="att-empty" data-testid="stage-missed-empty">${icon('check', 14)} 두 달 연속 미만남 학생이 없습니다.</p>`;
  return `<div class="page stages-page" data-testid="stages-view">
    <div class="page-head">
      <div>
        <h1>${icon('trendUp', 22)} 성장 추이</h1>
        <p>학생별 <b>내적 0~8단계</b> 달성 단계·<b>외적 단계(A~G)</b> 분포와 <b>말씀데이트·심방 완료 일정</b>을 함께 집계합니다. 내 권한 범위 학생 ${sum.list.length}명 기준입니다.</p>
      </div>
      <div class="stage-anchor-nav" data-testid="stage-anchor-nav">
        <button type="button" class="icon-btn" data-action="stage-anchor-prev" data-testid="stage-anchor-prev" aria-label="이전 달">${icon('back', 18)}</button>
        <b class="stage-anchor-label" data-testid="stage-anchor-label">${esc(monthLabel(anchor))}</b>
        <button type="button" class="icon-btn" data-action="stage-anchor-next" data-testid="stage-anchor-next" aria-label="다음 달">${icon('chevron', 18)}</button>
        <button type="button" class="btn btn-ghost btn-sm" data-action="stage-anchor-now" data-testid="stage-anchor-now">이번 달</button>
      </div>
    </div>
    ${renderSectionSubtabs('orgstudents')}
    <div class="stage-kpi-grid" data-testid="stage-kpi-grid">
      ${stageKpiCard('stage-kpi-avg', `${monthLabel(anchor)} 평균 단계`, sum.avg === null ? '–' : sum.avg.toFixed(1), sum.avg === null ? '' : '단계', 'avg')}
      ${stageKpiCard('stage-kpi-up', '전월 대비 ▲ 상향', sum.up, '명', 'up')}
      ${stageKpiCard('stage-kpi-down', '전월 대비 ▼ 하향', sum.down, '명', 'down')}
      ${stageKpiCard('stage-kpi-missed', '두 달 연속 미만남', sum.missed.length, '명', sum.missed.length ? 'warn' : '')}
    </div>
    <div class="stage-dist-host" data-testid="stage-dist-host">${renderStageDistributionsHtml()}</div>
    <section class="stage-filter-bar" data-testid="stage-filter-bar">
      <div class="att-filter-field"><label for="stage-filter-grade">학년</label>
        <select id="stage-filter-grade" class="select" data-testid="stage-filter-grade">
          <option value="">전체 학년</option>
          ${gradeOpts.map(g => `<option value="${escAttr(g)}" ${state.stageGrade === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}
        </select>
      </div>
      <div class="att-filter-field"><label for="stage-filter-dept">부서</label>
        <select id="stage-filter-dept" class="select" data-testid="stage-filter-dept">
          <option value="">전체 부서</option>
          ${deptOpts.map(d => `<option value="${escAttr(d)}" ${state.stageDept === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}
        </select>
      </div>
      <div class="att-filter-field stage-search-field"><label for="stage-search">검색</label>
        <input id="stage-search" class="text-input" type="search" placeholder="이름·학년·부서" value="${escAttr(state.stageQ || '')}" data-testid="stage-search" autocomplete="off">
      </div>
      <button type="button" class="btn btn-ghost btn-sm" data-action="stage-filter-reset" data-testid="stage-filter-reset">${icon('refresh', 13)} 초기화</button>
      <span class="att-filter-count" data-testid="stage-filter-count">표시 <b>${filtered.length}</b>명</span>
    </section>
    <section class="stage-main-section" data-testid="stage-main-section">
      <h2>${icon('listCheck', 16)} 학생별 월별 단계 · 전월 대비 변화 · 만남 횟수</h2>
      <p class="stage-main-desc">월별 칸에는 그 달의 <b>현재 단계</b>, <b>전월 대비 변화</b>, <b>만남 횟수(말씀데이트·심방 완료)</b>가 표시됩니다. 행을 누르면 아래 추이 그래프가 바뀝니다.</p>
      <div data-testid="stage-dynamic">${renderStagesDynamic()}</div>
    </section>
    <details class="stage-warn-section stage-missed-details" data-testid="stage-warn-section" ${state.stageMissedOpen ? 'open' : ''}>
      <summary class="stage-warn-summary" data-testid="stage-missed-summary">
        <span class="stage-warn-title">${icon('info', 16)} 두 달 연속 미만남 주의 학생 <span class="count-badge">${sum.missed.length}</span></span>
        <small class="stage-warn-toggle">${state.stageMissedOpen ? '접기' : '펼쳐 보기'}</small>
      </summary>
      <p class="stage-warn-desc">${esc(monthLabel(prevMonthOf(anchor)))}·${esc(monthLabel(anchor))} 모두 말씀데이트·심방 완료 기록이 0회인 학생입니다. 경과일은 최근 만남일로부터 오늘까지의 날짜입니다.</p>
      ${missedHtml}
    </details>
  </div>`;
}

/* =========================================================
   15-4. 룸 신청 (#/rooms) — 룸 CRUD · 대여 신청 · 승인/반려 · 권한 위임
   ========================================================= */
function renderRoomBookingRow(b, canManage, testidPrefix) {
  const prefix = testidPrefix || 'room-booking';
  const cls = ROOM_STATUS_CLASS[b.status] || 'pending';
  const me = state.me;
  const reviewLabel = roomReviewLabel(b);
  /* 승인·반려 버튼은 전용 승인 관리 탭에서만 — 룸 신청 탭은 신청·현황·본인 신청 수정/취소에 집중 */
  const canEditOwn = b.status === '대기' && (b.applicant_id === me.id || canManage);
  return `
  <div class="room-booking-row status-${cls}" data-testid="${prefix}-${escAttr(b.id)}" data-status="${escAttr(b.status)}">
    <div class="rb-main">
      <b class="rb-time">${icon('clock', 12)} ${esc(b.start_time)}~${esc(b.end_time)}</b>
      <div class="rb-text"><b>${esc(b.purpose)}</b><small>${esc(b.applicant_name)}${b.department ? ` · ${esc(b.department)}` : ''}${b.memo ? ` · ${esc(b.memo)}` : ''}</small></div>
      ${roomBookingBadge(b.status)}
    </div>
    ${b.status === '반려' && b.reject_reason ? `<p class="rb-reason">${icon('info', 12)} 반려 사유: ${esc(b.reject_reason)}</p>` : ''}
    ${reviewLabel ? `<small class="rb-review" data-testid="${prefix}-review-${escAttr(b.id)}">${icon('shield', 11)} ${esc(reviewLabel)}</small>` : ''}
    ${canEditOwn ? `<div class="rb-actions">
      <button type="button" class="btn btn-outline btn-sm" data-action="room-booking-edit" data-id="${escAttr(b.id)}" data-testid="room-booking-edit-${escAttr(b.id)}">${icon('edit', 13)} 수정</button>
      <button type="button" class="btn btn-danger-ghost btn-sm" data-action="room-booking-cancel" data-id="${escAttr(b.id)}" data-testid="room-booking-cancel-${escAttr(b.id)}">${icon('x', 13)} 신청 취소</button>
    </div>` : ''}
  </div>`;
}

function roomTimeOptionsHTML(current) {
  const cur = String(current || '');
  return ['<option value="">--:--</option>']
    .concat(ROOM_TIME_OPTIONS.map(t => `<option value="${t}" ${cur === t ? 'selected' : ''}>${t}</option>`))
    .join('');
}

function renderRoomsView() {
  const me = state.me;
  const canManage = canManageRooms(me);
  const date = state.roomDate || todayYmd();
  const roomsAll = roomsSorted(state.rooms);
  const roomsShown = canManage ? roomsAll : roomsAll.filter(r => r.active !== false);
  const activeRooms = roomsAll.filter(r => r.active !== false);
  const bookings = state.roomBookings || [];
  const pending = bookings.filter(b => b.status === '대기');
  const bookingsOnDate = bookings.filter(b => b.date === date && (roomsShown.some(r => r.id === b.room_id)));
  const dObj = parseYmd(date);
  const dateLabel = dObj ? `${dObj.getFullYear()}.${pad2(dObj.getMonth() + 1)}.${pad2(dObj.getDate())} (${CAL_DOW_KO[dObj.getDay()]})` : date;
  const editBk = state.roomBookingEditId ? bookings.find(b => b.id === state.roomBookingEditId && b.status === '대기') : null;
  const formDate = editBk ? editBk.date : date;
  const deptOptions = ['<option value="">선택 없음</option>'].concat(state.org.departments.map(d => `<option value="${escAttr(d)}" ${editBk && editBk.department === d ? 'selected' : ''}>${esc(d)}</option>`)).join('');
  const roomOptions = activeRooms.length ? activeRooms.map(r => `<option value="${escAttr(r.id)}" ${editBk && editBk.room_id === r.id ? 'selected' : ''}>${esc(r.name)} · ${r.capacity}명 · ${esc(r.location || '')}</option>`).join('') : '<option value="">이용 가능한 룸이 없습니다</option>';
  return `
  <div class="page rooms-page" data-testid="rooms-view">
    <div class="page-head">
      <div>
        <h1>룸 신청</h1>
        <p>등록된 룸의 예약 현황을 확인하고 대여를 신청합니다. <b>서무 또는 룸 관리 권한자</b>는 룸 추가·수정·삭제를, 승인·반려는 <b>승인 관리</b> 탭에서 처리합니다.</p>
      </div>
      <div class="stat-chips">
        <span class="stat-chip">${icon('door', 15)} 등록 룸 <b>${roomsAll.length}</b>개</span>
        <span class="stat-chip">${icon('clock', 15)} 승인 대기 <b data-testid="room-pending-count">${pending.length}</b>건</span>
        ${canManage ? `<span class="stat-chip manage">${icon('shield', 14)} 룸 관리 권한 보유</span>` : ''}
      </div>
    </div>
    ${renderSectionSubtabs('collab')}
    ${canManage ? `<div class="room-admin-bar" data-testid="room-admin-bar">
      <span class="admin-only-badge">${icon('shield', 13)} 룸 관리 권한자</span>
      <button type="button" class="btn btn-primary btn-sm" data-action="room-new" data-testid="room-new">${icon('plus', 15)} 룸 추가</button>
      <a class="btn btn-outline btn-sm" href="#/approvals" data-testid="rooms-approvals-link">${icon('checkSquare', 14)} 승인 관리에서 승인·반려 처리</a>
    </div>` : ''}

    <section class="room-booking-card" data-testid="room-booking-section">
      <h2>${icon('door', 17)} ${editBk ? '룸 대여 신청 수정' : '룸 대여 신청'}</h2>
      <form class="room-booking-form" data-form="room-booking" data-testid="room-booking-form" novalidate>
        <div class="field"><label for="room-input-room">룸 선택 <span class="req">*</span></label>
          <select id="room-input-room" name="room_id" data-testid="room-booking-room">${roomOptions}</select>
        </div>
        <div class="field"><label for="room-input-date">날짜 <span class="req">*</span></label><input id="room-input-date" name="date" type="date" value="${escAttr(formDate)}" data-testid="room-booking-date"></div>
        <div class="field"><label for="room-input-start">시작 시간 <small>(10분 단위)</small> <span class="req">*</span></label><select id="room-input-start" name="start_time" data-testid="room-booking-start" data-step="10">${roomTimeOptionsHTML(editBk ? editBk.start_time : '')}</select></div>
        <div class="field"><label for="room-input-end">종료 시간 <small>(10분 단위)</small> <span class="req">*</span></label><select id="room-input-end" name="end_time" data-testid="room-booking-end" data-step="10">${roomTimeOptionsHTML(editBk ? editBk.end_time : '')}</select></div>
        <div class="field"><label for="room-input-purpose">사용 목적 <span class="req">*</span></label><input id="room-input-purpose" name="purpose" type="text" maxlength="80" value="${escAttr(editBk ? editBk.purpose : '')}" placeholder="예: 학생부 연합 찬양 연습" data-testid="room-booking-purpose"></div>
        <div class="field"><label for="room-input-dept">부서</label><select id="room-input-dept" name="department" data-testid="room-booking-dept">${deptOptions}</select></div>
        <div class="field room-memo-field"><label for="room-input-memo">메모</label><input id="room-input-memo" name="memo" type="text" maxlength="200" value="${escAttr(editBk ? editBk.memo : '')}" placeholder="준비물 · 요청사항" data-testid="room-booking-memo"></div>
        <div class="room-booking-submit-row">
          <button type="submit" class="btn btn-primary" data-testid="room-booking-submit">${icon('check', 16)} ${editBk ? '수정 저장' : '룸 대여 신청'}</button>
          ${editBk ? `<button type="button" class="btn btn-ghost" data-action="room-booking-edit-cancel" data-testid="room-booking-edit-cancel">수정 취소</button>` : ''}
        </div>
      </form>
      <p class="room-time-hint">${icon('clock', 12)} 시작·종료 시간은 08:00~22:50 사이 10분 단위로 선택합니다.</p>
    </section>

    <section class="room-schedule" data-testid="room-schedule">
      <header class="room-schedule-head">
        <h2>${icon('calendar', 17)} 룸 예약 현황 <span class="room-date-label" data-testid="room-date-label">${esc(dateLabel)}</span></h2>
        <div class="room-date-nav">
          <button type="button" class="icon-btn sm" data-action="room-date-prev" data-testid="room-date-prev" aria-label="이전 날짜">${icon('back', 16)}</button>
          <input type="date" id="room-date-input" class="text-input" value="${escAttr(date)}" aria-label="예약 현황 날짜" data-testid="room-date-input">
          <button type="button" class="icon-btn sm" data-action="room-date-next" data-testid="room-date-next" aria-label="다음 날짜">${icon('chevron', 16)}</button>
        </div>
      </header>
      <div class="room-cards">
        ${roomsShown.map(r => {
          const list = bookingsOnDate.filter(b => b.room_id === r.id).sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)));
          return `<article class="room-card ${r.active === false ? 'inactive' : ''}" data-testid="room-card-${escAttr(r.id)}">
            <header class="room-card-head">
              <div class="room-card-title"><b>${esc(r.name)}</b> ${r.active === false ? '<span class="room-inactive-badge">사용 중지</span>' : ''}<small>${Number(r.capacity) || 0}명 · ${esc(r.location || '위치 미지정')}</small></div>
              ${canManage ? `<div class="room-card-actions">
                <button type="button" class="icon-btn sm" data-action="room-edit" data-id="${escAttr(r.id)}" title="룸 수정" aria-label="${escAttr(r.name)} 수정" data-testid="room-edit-${escAttr(r.id)}">${icon('edit', 15)}</button>
                <button type="button" class="icon-btn sm danger" data-action="room-delete" data-id="${escAttr(r.id)}" title="룸 삭제" aria-label="${escAttr(r.name)} 삭제" data-testid="room-delete-${escAttr(r.id)}">${icon('trash', 15)}</button>
              </div>` : ''}
            </header>
            ${r.memo ? `<p class="room-memo">${esc(r.memo)}</p>` : ''}
            <div class="room-day-bookings">${list.length ? list.map(b => renderRoomBookingRow(b, canManage)).join('') : '<p class="room-empty-day">이 날짜 예약 없음</p>'}</div>
          </article>`;
        }).join('') || '<p class="att-empty">등록된 룸이 없습니다.</p>'}
      </div>
    </section>
  </div>`;
}

function openRoomModal(roomId) {
  const r = roomId ? (state.rooms || []).find(x => x.id === roomId) : null;
  modalOpen(`
    <div class="modal-head"><h2>${r ? '룸 수정' : '룸 추가'}</h2><button type="button" class="icon-btn" data-action="modal-close" aria-label="닫기">${icon('x', 18)}</button></div>
    <form class="modal-form" data-form="room-save" data-id="${r ? escAttr(r.id) : ''}" data-testid="room-form" novalidate>
      <div class="field"><label for="room-f-name">룸 이름 <span class="req">*</span></label><input id="room-f-name" name="name" type="text" value="${escAttr(r ? r.name : '')}" maxlength="40" placeholder="예: 3층 세미나실 B" data-testid="room-field-name"></div>
      <div class="field-row">
        <div class="field"><label for="room-f-capacity">수용인원</label><input id="room-f-capacity" name="capacity" type="number" min="0" max="10000" value="${r ? (Number(r.capacity) || 0) : 20}" data-testid="room-field-capacity"></div>
        <div class="field"><label for="room-f-location">위치</label><input id="room-f-location" name="location" type="text" value="${escAttr(r ? r.location : '')}" maxlength="60" placeholder="예: 본관 3층" data-testid="room-field-location"></div>
      </div>
      <div class="field"><label for="room-f-memo">비고</label><input id="room-f-memo" name="memo" type="text" value="${escAttr(r ? r.memo : '')}" maxlength="200" placeholder="시설 · 준비물 안내" data-testid="room-field-memo"></div>
      <label class="perm-check room-active-check"><input id="room-f-active" name="active" type="checkbox" ${!r || r.active !== false ? 'checked' : ''} data-testid="room-field-active"> <span>사용 (활성) — 체크를 끄면 신청 목록에서 숨김</span></label>
      <div class="login-error" id="room-error" role="alert" hidden data-testid="room-error"></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-action="modal-close" data-testid="room-cancel">취소</button>
        <button type="submit" class="btn btn-primary" data-testid="room-save">${icon('check', 15)} ${r ? '저장' : '추가'}</button>
      </div>
    </form>`);
}

function openRoomRejectModal(bookingId) {
  const b = (state.roomBookings || []).find(x => x.id === bookingId);
  if (!b) return;
  modalOpen(`
    <div class="modal-head"><h2>룸 대여 신청 반려</h2><button type="button" class="icon-btn" data-action="modal-close" aria-label="닫기">${icon('x', 18)}</button></div>
    <p class="modal-message"><b>${esc(b.room_name)}</b> · ${esc(b.date)} ${esc(b.start_time)}~${esc(b.end_time)} · ${esc(b.purpose)} (${esc(b.applicant_name)})</p>
    <form class="modal-form" data-form="room-reject" data-id="${escAttr(b.id)}" data-testid="room-reject-form" novalidate>
      <div class="field"><label for="room-reject-reason">반려 사유 <span class="req">*</span></label><textarea id="room-reject-reason" name="reason" class="text-input" rows="3" maxlength="200" placeholder="예: 같은 시간 다른 행사가 있어 사용이 어렵습니다." data-testid="room-reject-reason"></textarea></div>
      <div class="login-error" id="room-reject-error" role="alert" hidden></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-action="modal-close" data-testid="room-reject-cancel">취소</button>
        <button type="submit" class="btn btn-danger" data-testid="room-reject-submit">${icon('x', 15)} 반려 처리</button>
      </div>
    </form>`);
}

async function handleRoomBookingSubmit(form) {
  const fd = new FormData(form);
  const editId = state.roomBookingEditId || '';
  const payload = {
    id: editId || undefined,
    room_id: String(fd.get('room_id') || ''),
    date: String(fd.get('date') || ''), start_time: String(fd.get('start_time') || ''), end_time: String(fd.get('end_time') || ''),
    purpose: String(fd.get('purpose') || '').trim(), department: String(fd.get('department') || ''), memo: String(fd.get('memo') || '').trim()
  };
  if (!payload.room_id) { toast('룸을 선택해 주세요.', 'error'); return; }
  if (!parseYmd(payload.date)) { toast('날짜를 선택해 주세요.', 'error'); return; }
  if (!payload.start_time || !payload.end_time) { toast('시작·종료 시간을 선택해 주세요. (10분 단위)', 'error'); return; }
  if (!isValidRoomTime(payload.start_time) || !isValidRoomTime(payload.end_time)) { toast('시작·종료 시간은 08:00~22:50 사이 10분 단위로 선택해 주세요.', 'error'); return; }
  if (payload.end_time <= payload.start_time) { toast('종료 시간은 시작 시간보다 늦어야 합니다.', 'error'); return; }
  if (!payload.purpose) { toast('사용 목적을 입력해 주세요.', 'error'); return; }
  const btn = form.querySelector('button[type="submit"]');
  if (btn && btn.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = editId ? '저장 중…' : '신청 중…'; }
  try {
    const data = await Api.saveRoomBooking(state.token, payload);
    applyDataPayload(data);
    state.roomDate = payload.date;
    state.roomBookingEditId = null;
    toast(editId ? '룸 대여 신청을 수정했습니다.' : '룸 대여를 신청했습니다. 승인 결과는 예약 현황에 표시됩니다.', 'success');
    render();
  } catch (err) {
    if (btn) { btn.disabled = false; btn.innerHTML = `${icon('check', 16)} ${editId ? '수정 저장' : '룸 대여 신청'}`; }
    handleApiError(err, editId ? '룸 대여 신청을 수정하지 못했습니다.' : '룸 대여를 신청하지 못했습니다.');
  }
}

function handleRoomBookingEdit(id) {
  const b = (state.roomBookings || []).find(x => x.id === id);
  if (!b) return;
  if (b.status !== '대기') { toast('승인 대기 중인 신청만 수정할 수 있습니다.', 'error'); return; }
  const me = state.me;
  if (b.applicant_id !== me.id && !canManageRooms(me)) { toast('본인이 신청한 룸 대여만 수정할 수 있습니다.', 'error'); return; }
  state.roomBookingEditId = b.id;
  state.roomDate = b.date;
  render();
  const sec = document.querySelector('[data-testid="room-booking-section"]');
  if (sec && sec.scrollIntoView) { try { sec.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) {} }
}

function handleRoomBookingCancel(id) {
  const b = (state.roomBookings || []).find(x => x.id === id);
  if (!b) return;
  confirmAction('룸 대여 신청 취소', `'${b.room_name}' ${b.date} ${b.start_time}~${b.end_time} 신청을 취소할까요?`, async () => {
    try {
      const data = await Api.deleteRoomBooking(state.token, id);
      applyDataPayload(data);
      if (state.roomBookingEditId === id) state.roomBookingEditId = null;
      toast('룸 대여 신청을 취소했습니다.', 'success');
      render();
    } catch (err) {
      handleApiError(err, '룸 대여 신청을 취소하지 못했습니다.');
    }
  }, '신청 취소');
}

async function handleRoomApprove(id) {
  try {
    const data = await Api.reviewRoomBooking(state.token, id, 'approve', '');
    applyDataPayload(data);
    toast('룸 대여 신청을 승인했습니다.', 'success');
    render();
  } catch (err) {
    handleApiError(err, '승인하지 못했습니다.');
  }
}

async function handleRoomRejectSubmit(form) {
  const id = form.dataset.id;
  const reason = String((form.querySelector('#room-reject-reason') || {}).value || '').trim();
  const errEl = document.getElementById('room-reject-error');
  if (errEl) errEl.hidden = true;
  if (!reason) { if (errEl) { errEl.hidden = false; errEl.textContent = '반려 사유를 입력해 주세요.'; } return; }
  const btn = form.querySelector('button[type="submit"]');
  if (btn && btn.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = '처리 중…'; }
  try {
    const data = await Api.reviewRoomBooking(state.token, id, 'reject', reason);
    applyDataPayload(data);
    closeModal();
    toast('룸 대여 신청을 반려했습니다.', 'success');
    render();
  } catch (err) {
    if (btn) { btn.disabled = false; btn.innerHTML = `${icon('x', 15)} 반려 처리`; }
    if (errEl) { errEl.hidden = false; errEl.textContent = (err && err.message) || '반려하지 못했습니다.'; }
    handleApiError(err, '반려하지 못했습니다.');
  }
}

async function handleRoomSave(form) {
  const fd = new FormData(form);
  const payload = {
    id: form.dataset.id || undefined,
    name: String(fd.get('name') || '').trim(),
    capacity: String(fd.get('capacity') || '0'),
    location: String(fd.get('location') || '').trim(),
    memo: String(fd.get('memo') || '').trim(),
    active: form.querySelector('#room-f-active') ? form.querySelector('#room-f-active').checked : true
  };
  const errEl = document.getElementById('room-error');
  if (errEl) errEl.hidden = true;
  if (!payload.name) { if (errEl) { errEl.hidden = false; errEl.textContent = '룸 이름을 입력해 주세요.'; } return; }
  const btn = form.querySelector('button[type="submit"]');
  if (btn && btn.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = '저장 중…'; }
  try {
    const data = await Api.saveRoom(state.token, payload);
    applyDataPayload(data);
    closeModal();
    toast(payload.id ? '룸 정보를 수정했습니다.' : `'${payload.name}' 룸을 추가했습니다.`, 'success');
    render();
  } catch (err) {
    if (btn) { btn.disabled = false; btn.innerHTML = `${icon('check', 15)} 저장`; }
    if (errEl) { errEl.hidden = false; errEl.textContent = (err && err.message) || '룸을 저장하지 못했습니다.'; }
    handleApiError(err, '룸을 저장하지 못했습니다.');
  }
}

function handleRoomDelete(id) {
  const r = (state.rooms || []).find(x => x.id === id);
  if (!r) return;
  confirmAction('룸 삭제', `'${r.name}' 룸을 삭제할까요? 기존 대여 신청 기록은 이름만 남습니다.`, async () => {
    try {
      const data = await Api.deleteRoom(state.token, id);
      applyDataPayload(data);
      toast(`'${r.name}' 룸을 삭제했습니다.`, 'success');
      render();
    } catch (err) {
      handleApiError(err, '룸을 삭제하지 못했습니다.');
    }
  }, '삭제');
}

/* =========================================================
   15-5. 문화부 협조 요청 (#/culture)
   ========================================================= */
function renderCultureView() {
  const me = state.me;
  const canManage = canManageCulture(me);
  const filter = state.cultureFilter || '';
  const all = state.cultureRequests || [];
  const counts = {}; CULTURE_STATUSES.forEach(st => { counts[st] = all.filter(c => c.status === st).length; });
  const shown = filter ? all.filter(c => c.status === filter) : all;
  return `
  <div class="page culture-page" data-testid="culture-view">
    <div class="page-head">
      <div>
        <h1>문화부 협조 요청</h1>
        <p>행사 · 영상 · 인쇄 등 문화부의 협조가 필요한 내용을 등록합니다. <b>서무 또는 문화부 협조 관리 권한자</b>는 상태를 바꾸고 추가 수정 지시사항을 남길 수 있습니다.</p>
      </div>
      <div class="stat-chips">
        <span class="stat-chip">${icon('megaphone', 15)} 전체 <b>${all.length}</b>건</span>
        ${CULTURE_STATUSES.map(st => `<span class="stat-chip">${esc(st)} <b data-testid="culture-count-${escAttr(st)}">${counts[st]}</b>건</span>`).join('')}
      </div>
    </div>
    ${renderSectionSubtabs('collab')}
    <div class="culture-toolbar">
      <div class="subtabs" role="tablist" aria-label="상태 필터">
        <button type="button" class="subtab ${!filter ? 'active' : ''}" data-action="culture-filter" data-status="" data-testid="culture-filter-all">전체</button>
        ${CULTURE_STATUSES.map(st => `<button type="button" class="subtab ${filter === st ? 'active' : ''}" data-action="culture-filter" data-status="${escAttr(st)}" data-testid="culture-filter-${escAttr(st)}">${esc(st)}</button>`).join('')}
      </div>
      <button type="button" class="btn btn-primary btn-sm" data-action="culture-new" data-testid="culture-new">${icon('plus', 15)} 협조 요청</button>
    </div>
    ${canManage ? `<div class="room-admin-bar" data-testid="culture-admin-bar"><span class="admin-only-badge">${icon('shield', 13)} 문화부 협조 관리 권한자</span><a class="btn btn-outline btn-sm" href="#/approvals" data-testid="culture-approvals-link">${icon('checkSquare', 14)} 승인 관리에서 상태·수정 지시</a><small>상태 변경·수정 지시는 <b>승인 관리</b> 탭에서 처리합니다.</small></div>` : ''}
    <div class="culture-list" data-testid="culture-list">
      ${shown.length ? shown.map(c => {
        const hist = Array.isArray(c.history) ? c.history : [];
        const editable = canManage || c.requester_id === me.id;
        return `<article class="culture-card culture-${CULTURE_STATUS_CLASS[c.status] || 'requested'}" data-testid="culture-card-${escAttr(c.id)}" data-status="${escAttr(c.status)}">
          <header class="culture-card-head">
            <div class="culture-title-row">${cultureStatusBadge(c.status)}<h3>${esc(c.title)}</h3></div>
            <div class="culture-card-actions">
              ${editable ? `<button type="button" class="icon-btn sm" data-action="culture-edit" data-id="${escAttr(c.id)}" title="요청 수정" aria-label="${escAttr(c.title)} 수정" data-testid="culture-edit-${escAttr(c.id)}">${icon('edit', 15)}</button>
              <button type="button" class="icon-btn sm danger" data-action="culture-delete" data-id="${escAttr(c.id)}" title="삭제" aria-label="${escAttr(c.title)} 삭제" data-testid="culture-delete-${escAttr(c.id)}">${icon('trash', 15)}</button>` : ''}
            </div>
          </header>
          <dl class="culture-meta">
            <div><dt>희망 일시</dt><dd>${esc(c.desired_datetime)}</dd></div>
            <div><dt>장소/행사</dt><dd>${esc(c.place || '-')}</dd></div>
            <div><dt>요청자</dt><dd>${esc(c.requester_name)}</dd></div>
          </dl>
          <p class="culture-content">${esc(c.content)}</p>
          ${cultureReviewerLabel(c) ? `<p class="culture-reviewer-label" data-testid="culture-reviewer-${escAttr(c.id)}">${icon('shield', 12)} ${esc(cultureReviewerLabel(c))}</p>` : ''}
          ${hist.length ? `<div class="culture-history" data-testid="culture-history-${escAttr(c.id)}"><h4>${icon('megaphone', 13)} 수정 지시 · 처리 이력 <span class="count-badge">${hist.length}</span></h4><ul>${hist.map(h => `<li><span class="culture-history-meta">${esc(historyByLabel(h))}</span><p>${esc(h.note)}</p></li>`).join('')}</ul></div>` : ''}
        </article>`;
      }).join('') : '<p class="att-empty" data-testid="culture-empty">해당 상태의 협조 요청이 없습니다.</p>'}
    </div>
  </div>`;
}

/* =========================================================
   15-6. 승인 관리 (#/approvals) — 서무·권한 위임 담당 관리자 전용
   - 룸 대여 승인/반려 + 문화부 협조 상태 변경·수정 지시를 한 곳에서 처리
   ========================================================= */
function renderApprovalRoomRow(b) {
  const d = parseYmd(b.date);
  return `
  <div class="approval-row room-approval-row" data-testid="approval-room-${escAttr(b.id)}" data-status="${escAttr(b.status)}">
    <div class="ap-row-main">
      <div class="rb-text"><b>${esc(b.room_name)} · ${esc(b.date)}${d ? `(${CAL_DOW_KO[d.getDay()]})` : ''} ${esc(b.start_time)}~${esc(b.end_time)}</b>
        <small>${esc(b.purpose)} · 신청자 ${esc(b.applicant_name)}${b.department ? ` · ${esc(b.department)}` : ''}${b.memo ? ` · ${esc(b.memo)}` : ''}</small></div>
      ${roomBookingBadge(b.status)}
    </div>
    <div class="rb-actions">
      <button type="button" class="btn btn-primary btn-sm" data-action="room-approve" data-id="${escAttr(b.id)}" data-testid="approval-room-approve-${escAttr(b.id)}">${icon('check', 14)} 승인</button>
      <button type="button" class="btn btn-danger-ghost btn-sm" data-action="room-reject" data-id="${escAttr(b.id)}" data-testid="approval-room-reject-${escAttr(b.id)}">${icon('x', 14)} 반려</button>
    </div>
  </div>`;
}

function renderApprovalRoomHistoryRow(b) {
  const cls = ROOM_STATUS_CLASS[b.status] || 'pending';
  const label = roomReviewLabel(b);
  return `
  <div class="approval-row approval-history-row status-${cls}" data-testid="approval-room-history-${escAttr(b.id)}" data-status="${escAttr(b.status)}">
    <div class="ap-row-main">
      <div class="rb-text"><b>${esc(b.room_name)} · ${esc(b.date)} ${esc(b.start_time)}~${esc(b.end_time)}</b>
        <small>${esc(b.purpose)} · 신청자 ${esc(b.applicant_name)}${b.department ? ` · ${esc(b.department)}` : ''}</small></div>
      ${roomBookingBadge(b.status)}
    </div>
    ${label ? `<p class="ap-reviewer-label" data-testid="approval-room-reviewer-${escAttr(b.id)}">${icon('shield', 12)} ${esc(label)}</p>` : ''}
    ${b.status === '반려' && b.reject_reason ? `<p class="rb-reason">${icon('info', 12)} 반려 사유: ${esc(b.reject_reason)}</p>` : ''}
  </div>`;
}

function renderApprovalCultureRow(c) {
  const hist = Array.isArray(c.history) ? c.history : [];
  const label = cultureReviewerLabel(c);
  return `
  <article class="approval-row culture-approval-row culture-${CULTURE_STATUS_CLASS[c.status] || 'requested'}" data-testid="approval-culture-${escAttr(c.id)}" data-status="${escAttr(c.status)}">
    <div class="ap-row-main">
      <div class="culture-title-row">${cultureStatusBadge(c.status)}<b>${esc(c.title)}</b></div>
      <small class="ap-meta">${esc(c.desired_datetime)} · ${esc(c.place || '-')} · 요청자 ${esc(c.requester_name)}</small>
      <p class="culture-content">${esc(c.content)}</p>
    </div>
    <div class="ap-row-actions">
      <button type="button" class="btn btn-outline btn-sm" data-action="culture-review" data-id="${escAttr(c.id)}" data-testid="approval-culture-review-${escAttr(c.id)}">${icon('edit', 14)} 상태 · 수정 지시</button>
    </div>
    ${label ? `<p class="ap-reviewer-label" data-testid="approval-culture-reviewer-${escAttr(c.id)}">${icon('shield', 12)} ${esc(label)}</p>` : ''}
    ${hist.length ? `<div class="culture-history compact" data-testid="approval-culture-history-${escAttr(c.id)}"><ul>${hist.map(h => `<li><span class="culture-history-meta">${esc(historyByLabel(h))}</span><p>${esc(h.note)}</p></li>`).join('')}</ul></div>` : ''}
  </article>`;
}

function renderApprovalsView() {
  const me = state.me;
  const canRooms = canManageRooms(me);
  const canCulture = canManageCulture(me);
  const counts = approvalPendingCounts();
  const bookings = state.roomBookings || [];
  const pendingRooms = bookings.filter(b => b.status === '대기')
    .sort((a, b) => String(a.date + a.start_time).localeCompare(String(b.date + b.start_time)));
  const histFilter = state.roomHistoryFilter || '';
  const processed = bookings.filter(b => (b.status === '승인' || b.status === '반려') && (!histFilter || b.status === histFilter))
    .sort((a, b) => String(b.reviewed_at || b.updated_at || '').localeCompare(String(a.reviewed_at || a.updated_at || '')));
  const culture = state.cultureRequests || [];
  const cFilter = state.cultureApprovalFilter || '';
  const cultureShown = culture.filter(c => !cFilter || c.status === cFilter)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const culturePending = culture.filter(c => c.status === '요청' || c.status === '수정요청').length;
  const roomSection = canRooms ? `
    <section class="approval-section" data-testid="approval-room-section">
      <div class="approval-section-head">
        <h2>${icon('door', 17)} 룸 대여 승인 <span class="count-badge" data-testid="approval-room-pending-count">${pendingRooms.length}</span></h2>
        <p>승인 대기 중인 룸 대여 신청을 승인하거나 사유를 남겨 반려합니다.</p>
      </div>
      ${pendingRooms.length ? `<div class="approval-list" data-testid="approval-room-pending-list">${pendingRooms.map(renderApprovalRoomRow).join('')}</div>` : '<p class="att-empty" data-testid="approval-room-empty">승인 대기 중인 룸 대여 신청이 없습니다.</p>'}
      <div class="approval-history-head">
        <h3>${icon('clock', 14)} 최근 처리 내역 <span class="count-badge" data-testid="approval-room-history-count">${processed.length}</span></h3>
        <select class="approval-filter-select" data-testid="approval-room-history-filter" aria-label="처리 결과 필터">
          <option value="" ${!histFilter ? 'selected' : ''}>전체</option>
          <option value="승인" ${histFilter === '승인' ? 'selected' : ''}>승인</option>
          <option value="반려" ${histFilter === '반려' ? 'selected' : ''}>반려</option>
        </select>
      </div>
      ${processed.length ? `<div class="approval-list" data-testid="approval-room-history-list">${processed.map(renderApprovalRoomHistoryRow).join('')}</div>` : '<p class="att-empty" data-testid="approval-room-history-empty">해당하는 처리 내역이 없습니다.</p>'}
    </section>` : '';
  const cultureSection = canCulture ? `
    <section class="approval-section" data-testid="approval-culture-section">
      <div class="approval-section-head">
        <h2>${icon('megaphone', 17)} 문화부 협조 승인/지시 <span class="count-badge" data-testid="approval-culture-pending-count">${culturePending}</span></h2>
        <p>문화부 협조 요청의 상태를 바꾸고 추가 수정 지시사항을 남깁니다.</p>
      </div>
      <div class="culture-toolbar">
        <div class="subtabs" role="tablist" aria-label="승인 관리 상태 필터">
          <button type="button" class="subtab ${!cFilter ? 'active' : ''}" data-action="approval-culture-filter" data-status="" data-testid="approval-culture-filter-all">전체</button>
          ${CULTURE_STATUSES.map(st => `<button type="button" class="subtab ${cFilter === st ? 'active' : ''}" data-action="approval-culture-filter" data-status="${escAttr(st)}" data-testid="approval-culture-filter-${escAttr(st)}">${esc(st)}</button>`).join('')}
        </div>
      </div>
      ${cultureShown.length ? `<div class="approval-list" data-testid="approval-culture-list">${cultureShown.map(renderApprovalCultureRow).join('')}</div>` : '<p class="att-empty" data-testid="approval-culture-empty">해당 상태의 협조 요청이 없습니다.</p>'}
    </section>` : '';
  return `
  <div class="page approvals-page" data-testid="approvals-view">
    <div class="page-head">
      <div>
        <h1>승인 관리</h1>
        <p>룸 대여 승인·반려와 문화부 협조 상태 변경·수정 지시를 한 곳에서 처리합니다. 처리한 인원의 이름과 직책이 함께 기록됩니다.</p>
      </div>
      <div class="stat-chips">
        ${canRooms ? `<span class="stat-chip">${icon('door', 15)} 룸 승인 대기 <b>${counts.rooms}</b>건</span>` : ''}
        ${canCulture ? `<span class="stat-chip">${icon('megaphone', 15)} 문화부 처리 대기 <b>${counts.culture}</b>건</span>` : ''}
      </div>
    </div>
    ${renderSectionSubtabs('collab')}
    ${roomSection}${cultureSection}
  </div>`;
}

function openCultureModal(id) {
  const me = state.me;
  const c = id ? (state.cultureRequests || []).find(x => x.id === id) : null;
  if (id && !c) { toast('협조 요청을 찾을 수 없습니다.', 'error'); return; }
  const canEdit = !c || c.requester_id === me.id || canManageCulture(me);
  if (c && !canEdit) { toast('수정 권한이 없습니다.', 'error'); return; }
  modalOpen(`
    <div class="modal-head"><h2>${c ? '문화부 협조 요청 수정' : '문화부 협조 요청 등록'}</h2><button type="button" class="icon-btn" data-action="modal-close" aria-label="닫기">${icon('x', 18)}</button></div>
    <form class="modal-form" data-form="culture-save" data-id="${c ? escAttr(c.id) : ''}" data-testid="culture-form" novalidate>
      <div class="field"><label for="cul-title">제목 <span class="req">*</span></label><input id="cul-title" name="title" type="text" value="${escAttr(c ? c.title : '')}" maxlength="80" placeholder="예: 송년 감사영상 제작 협조" data-testid="culture-input-title"></div>
      <div class="field-row">
        <div class="field"><label for="cul-when">희망 일시 <span class="req">*</span></label><input id="cul-when" name="desired_datetime" type="datetime-local" value="${escAttr(c ? datetimeLocalValue(c.desired_datetime) : '')}" data-testid="culture-input-when"></div>
        <div class="field"><label for="cul-place">장소 / 행사</label><input id="cul-place" name="place" type="text" value="${escAttr(c ? c.place : '')}" maxlength="80" placeholder="예: 본당 1층 · 송년감사주일" data-testid="culture-input-place"></div>
      </div>
      <div class="field"><label for="cul-content">협조 요청 내용 <span class="req">*</span></label><textarea id="cul-content" name="content" class="text-input" rows="4" maxlength="1000" placeholder="필요한 협조 내용을 구체적으로 적어 주세요." data-testid="culture-input-content">${esc(c ? c.content : '')}</textarea></div>
      ${c && c.requester_id === me.id && c.status === '수정요청' ? '<p class="admin-note">' + icon('info', 14) + ' 수정 후 저장하면 상태가 다시 \'요청\'으로 돌아갑니다.</p>' : ''}
      <div class="login-error" id="culture-error" role="alert" hidden data-testid="culture-error"></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-action="modal-close" data-testid="culture-cancel">취소</button>
        <button type="submit" class="btn btn-primary" data-testid="culture-save">${icon('check', 15)} ${c ? '저장' : '요청 등록'}</button>
      </div>
    </form>`);
}

function openCultureReviewModal(id) {
  const c = (state.cultureRequests || []).find(x => x.id === id);
  if (!c) return;
  const hist = Array.isArray(c.history) ? c.history : [];
  modalOpen(`
    <div class="modal-head"><h2>문화부 협조 상태 · 수정 지시</h2><button type="button" class="icon-btn" data-action="modal-close" aria-label="닫기">${icon('x', 18)}</button></div>
    <p class="modal-message"><b>${esc(c.title)}</b> · 요청자 ${esc(c.requester_name)} · 현재 상태 ${cultureStatusBadge(c.status)}</p>
    ${hist.length ? `<div class="culture-history compact" data-testid="culture-review-history"><ul>${hist.map(h => `<li><span class="culture-history-meta">${esc(historyByLabel(h))}</span><p>${esc(h.note)}</p></li>`).join('')}</ul></div>` : ''}
    <form class="modal-form" data-form="culture-review" data-id="${escAttr(c.id)}" data-testid="culture-review-form" novalidate>
      <div class="field"><label for="cul-review-status">상태 변경</label>
        <select id="cul-review-status" name="status" data-testid="culture-review-status">${CULTURE_STATUSES.map(st => `<option value="${escAttr(st)}" ${c.status === st ? 'selected' : ''}>${esc(st)}</option>`).join('')}</select>
      </div>
      <div class="field"><label for="cul-review-note">추가로 수정할 내용 지시 <small>(선택 · 입력하면 이력에 남습니다 · 500자 이하)</small></label><textarea id="cul-review-note" name="note" class="text-input" rows="3" maxlength="500" placeholder="예: 카드 문구를 교회 표준 인사로 통일해 주세요." data-testid="culture-review-note"></textarea></div>
      <p class="field-hint">${icon('info', 12)} 수정 지시를 입력하고 상태가 '요청'이면 자동으로 '수정요청'으로 바뀝니다.</p>
      <div class="login-error" id="culture-review-error" role="alert" hidden></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-action="modal-close" data-testid="culture-review-cancel">취소</button>
        <button type="submit" class="btn btn-primary" data-testid="culture-review-save">${icon('check', 15)} 처리 저장</button>
      </div>
    </form>`);
}

async function handleCultureSave(form) {
  const fd = new FormData(form);
  const payload = {
    id: form.dataset.id || undefined,
    title: String(fd.get('title') || '').trim(),
    desired_datetime: normalizeDateTimeText(fd.get('desired_datetime')),
    place: String(fd.get('place') || '').trim(),
    content: String(fd.get('content') || '').trim()
  };
  const errEl = document.getElementById('culture-error');
  if (errEl) errEl.hidden = true;
  if (!payload.title) { if (errEl) { errEl.hidden = false; errEl.textContent = '제목을 입력해 주세요.'; } return; }
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(payload.desired_datetime)) { if (errEl) { errEl.hidden = false; errEl.textContent = '희망 일시를 입력해 주세요.'; } return; }
  if (!payload.content) { if (errEl) { errEl.hidden = false; errEl.textContent = '협조 요청 내용을 입력해 주세요.'; } return; }
  const btn = form.querySelector('button[type="submit"]');
  if (btn && btn.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = '저장 중…'; }
  try {
    const data = await Api.saveCultureRequest(state.token, payload);
    applyDataPayload(data);
    closeModal();
    toast(payload.id ? '협조 요청을 수정했습니다.' : '문화부 협조 요청을 등록했습니다.', 'success');
    render();
  } catch (err) {
    if (btn) { btn.disabled = false; btn.innerHTML = `${icon('check', 15)} 저장`; }
    if (errEl) { errEl.hidden = false; errEl.textContent = (err && err.message) || '저장하지 못했습니다.'; }
    handleApiError(err, '협조 요청을 저장하지 못했습니다.');
  }
}

async function handleCultureReviewSave(form) {
  const fd = new FormData(form);
  const id = form.dataset.id;
  const status = String(fd.get('status') || '').trim();
  const note = String(fd.get('note') || '').trim();
  const btn = form.querySelector('button[type="submit"]');
  if (btn && btn.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = '저장 중…'; }
  try {
    const data = await Api.reviewCultureRequest(state.token, id, status, note);
    applyDataPayload(data);
    closeModal();
    toast(note ? '상태 변경과 수정 지시를 저장했습니다.' : '상태를 저장했습니다.', 'success');
    render();
  } catch (err) {
    if (btn) { btn.disabled = false; btn.innerHTML = `${icon('check', 15)} 처리 저장`; }
    handleApiError(err, '처리 내용을 저장하지 못했습니다.');
  }
}

function handleCultureDelete(id) {
  const c = (state.cultureRequests || []).find(x => x.id === id);
  if (!c) return;
  confirmAction('협조 요청 삭제', `'${c.title}' 협조 요청을 삭제할까요? 수정 지시 이력도 함께 삭제됩니다.`, async () => {
    try {
      const data = await Api.deleteCultureRequest(state.token, id);
      applyDataPayload(data);
      toast('협조 요청을 삭제했습니다.', 'success');
      render();
    } catch (err) {
      handleApiError(err, '협조 요청을 삭제하지 못했습니다.');
    }
  }, '삭제');
}

/* ---------- 서무 관리 → 인원 · 권한 : 메뉴별 관리 권한 위임 ---------- */
async function handleStaffPermToggle(staffId, perm, checked) {
  const target = state.staff.find(s => s.id === staffId);
  if (!target) return;
  if (isAdmin(target)) { render(); return; }
  if (!['can_manage_rooms', 'can_manage_culture'].includes(perm)) return;
  const perms = { can_manage_rooms: target.can_manage_rooms === true, can_manage_culture: target.can_manage_culture === true };
  perms[perm] = !!checked;
  try {
    const data = await Api.saveStaffPermissions(state.token, staffId, perms);
    applyDataPayload(data);
    toast(`${target.name} 님 '${perm === 'can_manage_rooms' ? '룸 관리' : '문화부 협조 관리'}' 권한을 ${checked ? '부여' : '회수'}했습니다.`, 'success');
    render();
  } catch (err) {
    handleApiError(err, '권한을 변경하지 못했습니다.');
    render();
  }
}

/* =========================================================
   16. 이벤트 위임
   ========================================================= */
document.addEventListener('click', (e) => {
  /* 상단 글로벌 검색: 검색 영역 바깥을 누르면 드롭다운을 닫는다 */
  if (!(e.target && e.target.closest && e.target.closest('.global-search'))) hideGlobalSearchDrop();
  const el = e.target.closest ? e.target.closest('[data-action]') : null;
  if (el) {
    const action = el.dataset.action;
    switch (action) {
      case 'quick-login': handleQuickLogin(el.dataset.id); break;
      case 'logout': handleLogout(); break;
      case 'lock-gate': handleLockGate(); break;
      /* v9: ☰ 드로어 · 상단 알림 · 글로벌 검색 · 홈 대시보드 */
      case 'drawer-open': openDrawer(); break;
      case 'drawer-close': closeDrawer(); break;
      case 'drawer-nav': closeDrawer(); break;
      case 'topbar-bell': {
        const info = topbarBellInfo();
        if (info.kind === 'approvals' && !canAccessApprovals(state.me)) break;
        navigate(info.target);
        break;
      }
      case 'global-search-pick': globalSearchPick(el.dataset.id); break;
      case 'home-quick-add': openHomeQuickAddModal(); break;
      case 'home-quick-type': openCalendarModal(null, { date: todayYmd(), type: el.dataset.type || '말씀데이트' }); break;
      case 'home-week-prev': state.homeWeekAnchor = addDaysYmd(homeWeekAnchorYmd(), -7); rerenderKeepScroll(); break;
      case 'home-week-next': state.homeWeekAnchor = addDaysYmd(homeWeekAnchorYmd(), 7); rerenderKeepScroll(); break;
      case 'home-week-now': state.homeWeekAnchor = ''; rerenderKeepScroll(); break;
      case 'open-sheet-modal':
        /* 로그인 후에는 시트 연동 설정을 서무만 변경할 수 있음 (로그인 화면에서는 모드 설정을 위해 열어 줌) */
        if (state.token && state.me && !isAdmin(state.me)) { toast('시트 연동 설정은 서무만 변경할 수 있습니다.', 'info'); break; }
        openSheetModal();
        break;
      case 'modal-close': closeModal(); break;
      case 'confirm-yes': {
        const fn = modalState.onConfirm;
        closeModal();
        if (typeof fn === 'function') fn();
        break;
      }
      case 'open-staff': handleOpenStaff(el.dataset.id); break;
      case 'open-club-staff': handleOpenClubStaff(el.dataset.id, el.dataset.club); break;
      case 'duty-toggle': handleDutyToggle(el.dataset.duty); break;
      case 'duty-custom-add': handleDutyCustomAdd(); break;
      case 'org-zoom': state.orgZoom = el.dataset.mode === 'zoom' ? 'zoom' : 'fit'; render(); break;
      case 'go-students': handleGoAllStudents(); break;
      case 'list-grade': openListCtx({ type: 'grade', value: el.dataset.value, title: `${el.dataset.value} 학생`, subtitle: '학년별 탐색' }); break;
      case 'list-dept': openListCtx({ type: 'dept', value: el.dataset.value, title: `${el.dataset.value} 학생`, subtitle: '부서별 탐색' }); break;
      case 'open-student': openStudent(el.dataset.id); break;
      case 'add-student': startNewStudent(); break;
      case 'edit-student': startEdit(); break;
      case 'cancel-edit': e.preventDefault(); cancelEdit(); break;
      case 'ask-delete-student': askDeleteStudent(); break;
      case 'filter-reset': resetListFilters(); render(); break;
      case 'admin-tab': location.hash = `#/admin/${el.dataset.tab}`; break;
      case 'att-target-reset': handleAttTargetsReset(); break;
      case 'att-target-open': openAttTargetModal(); break;
      case 'org-rename-start': state.orgEditing = { type: el.dataset.type, name: el.dataset.name, grade: el.dataset.grade || '' }; render(); { const inp = document.getElementById('org-rename-input'); if (inp) { try { inp.focus(); inp.select(); } catch (err) {} } } break;
      case 'org-rename-cancel': state.orgEditing = null; render(); break;
      case 'org-rename-save': handleOrgRename(el.dataset.type, el.dataset.old, el.dataset.grade || ''); break;
      case 'org-delete': handleOrgDelete(el.dataset.type, el.dataset.name, el.dataset.grade || ''); break;
      case 'org-sort': handleOrgSort(el.dataset.type, el.dataset.grade || ''); break;
      case 'role-rename-start': state.orgEditing = { type: 'role', name: el.dataset.name, grade: '' }; render(); { const inp = document.getElementById('org-rename-input'); if (inp) { try { inp.focus(); inp.select(); } catch (err) {} } } break;
      case 'role-rename-save': handleRoleRename(el.dataset.old); break;
      case 'role-delete': handleRoleDelete(el.dataset.name); break;
      /* 출결·회비 필터 초기화 */
      case 'att-filter-reset': state.attGrade = ''; state.attDept = ''; state.attPage = 1; render(); break;
      case 'dues-filter-reset': state.duesGrade = ''; state.duesDept = ''; state.duesPage = 1; render(); break;
      case 'org-dept-grade': state.orgDeptGrade = el.dataset.grade || ''; state.orgEditing = null; render(); break;
      case 'org-add-next-dept': handleOrgAddNextDept(el.dataset.grade || ''); break;
      case 'staff-new': openStaffModal(null); break;
      case 'staff-edit': openStaffModal(el.dataset.id); break;
      case 'staff-delete': handleStaffDelete(el.dataset.id); break;
      case 'sheet-test': handleSheetTest(false); break;
      case 'sheet-save': handleSheetSave(false); break;
      case 'sheet-demo': handleSheetDemo(); break;
      case 'sheet-test-modal': handleSheetTest(true); break;
      case 'sheet-save-modal': handleSheetSave(true); break;
      case 'sheet-demo-modal': handleSheetDemo(); break;
      case 'demo-reset': handleDemoReset(); break;
      /* 출결 */
      case 'att-chip': state.attDate = el.dataset.date; state.attService = el.dataset.service; state.attPage = 1; render(); break;
      case 'att-service': state.attService = el.dataset.service; state.attPage = 1; render(); break;
      case 'att-period': state.attPeriod = el.dataset.period; render(); break;
      case 'att-status': handleAttStatusClick(el.dataset.studentId, el.dataset.status); break;
      case 'att-reason-pick': pickAttReason(el.dataset.reason); break;
      case 'att-profile-period': state.attProfilePeriod = { ...state.attProfilePeriod, [el.dataset.key]: el.dataset.period }; render(); break;
      case 'staff-to-students': handleOpenStaff(el.dataset.id); break;
      case 'staff-weekly-report': goWeeklyReportForStaff(el.dataset.id, el.dataset.mode || 'teacher'); break;
      case 'org-grade-filter': state.orgGradeFilter = el.dataset.grade || ''; render(); break;
      /* 조직 배치 · 이전 학년 기록 */
      case 'placement-apply': handlePlacementApply(); break;
      case 'placement-schedule': handlePlacementSchedule(); break;
      case 'placement-cancel-schedule': handleScheduleCancel(el.dataset.id); break;
      case 'placement-run-schedule': handleScheduleRunNow(el.dataset.id); break;
      case 'toggle-archive': handleToggleArchive(el.dataset.id); break;
      case 'toggle-profile-section': handleToggleProfileSection(el.dataset.id, el.dataset.key); break;
      /* 회비 관리 */
      case 'dues-month-prev': {
        const m = shiftMonth(state.duesMonth || duesDefaultMonth(), -1);
        if (m >= DUES_START_MONTH) { state.duesMonth = m; state.duesPage = 1; render(); }
        break;
      }
      case 'dues-month-next': state.duesMonth = shiftMonth(state.duesMonth || duesDefaultMonth(), 1); state.duesPage = 1; render(); break;
      case 'dues-status': handleDuesStatusClick(el.dataset.studentId, el.dataset.status); break;
      case 'dues-detail': openDuesModal(el.dataset.studentId); break;
      /* 교사 캘린더 */
      case 'cal-mode': state.calMode = ['month', 'week', 'report'].includes(el.dataset.mode) ? el.dataset.mode : 'month'; render(); break;
      case 'cal-prev': shiftCalAnchor(-1); break;
      case 'cal-next': shiftCalAnchor(1); break;
      case 'cal-today': state.calAnchor = todayYmd(); render(); break;
      case 'calendar-new': openCalendarModal(null, { date: el.dataset.date || state.calAnchor }); break;
      case 'quick-cal-new': openCalendarModal(null, { date: todayYmd(), type: el.dataset.type || '말씀데이트' }); break;
      case 'calendar-open': openCalendarModal(el.dataset.id); break;
      case 'cal-delete': handleCalendarDelete(el.dataset.id); break;
      case 'cal-filter-reset': state.calFilter = { grade: '', dept: '', teacher: '', q: '' }; render(); break;
      case 'open-week-report': state.calRepPeriod = 'week'; state.calReportAnchor = attDefaultSelection().date; state.calRepMode = ''; break;
      case 'cal-rep-period': state.calRepPeriod = ['week', 'month', 'quarter', 'year'].includes(el.dataset.period) ? el.dataset.period : 'week'; render(); break;
      case 'rep-stack-detail': openRepStackDetailModal(el.dataset); break;
      case 'cal-report-prev': repShiftReportAnchor(-1); break;
      case 'cal-report-next': repShiftReportAnchor(1); break;
      case 'cal-report-this': state.calReportAnchor = todayYmd(); render(); break;
      case 'cal-report-last': repJumpReportPrev(); break;
      case 'cal-report-copy': handleCalReportCopy(); break;
      case 'cal-rep-mode': {
        const want = el.dataset.mode;
        /* 전체 학년 비교는 과장 이상 전용 — 그 외 직책은 상태값을 바꿔도 무시된다 */
        const nextMode = want === 'all' ? (isManagerUp(state.me) ? 'all' : 'grade') : (want === 'teacher' ? 'teacher' : 'grade');
        state.calRepMode = nextMode;
        render();
        break;
      }
      case 'cal-rep-grade-jump': {
        const g = el.dataset.grade || '';
        state.calRepMode = 'grade';
        if (g && ((state.org && state.org.grades) || []).includes(g)) state.calRepGrade = g;
        state.calRepTeacherId = '';
        render();
        break;
      }
      case 'cal-rep-cell': openCalRepCellModal(el.dataset.student, el.dataset.metric); break;
      case 'cal-rep-print': try { window.print(); } catch (err) { toast('인쇄 창을 열지 못했습니다.', 'error'); } break;
      /* 말씀데이트 작성 양식 */
      case 'worddate-copy': handleWordDateCopy(el.dataset.id); break;
      case 'wd-goal-add': {
        syncWordDateDraftFromDom();
        const d = state.calWordDraft;
        if (d) {
          d.goals.push({ text: '', done: false });
          refreshWordDateBox();
          const inp = document.querySelector(`[data-wd-goal-input="${d.goals.length - 1}"]`);
          if (inp) { try { inp.focus(); } catch (err) {} }
        }
        break;
      }
      case 'wd-goal-remove': {
        syncWordDateDraftFromDom();
        const d = state.calWordDraft;
        const i = Number(el.dataset.index);
        if (d && i >= 0 && i < d.goals.length) { d.goals.splice(i, 1); refreshWordDateBox(); }
        break;
      }
      case 'wd-goal-toggle': {
        syncWordDateDraftFromDom();
        const d = state.calWordDraft;
        const i = Number(el.dataset.index);
        if (d && d.goals[i]) { d.goals[i].done = !d.goals[i].done; refreshWordDateBox(); }
        break;
      }
      case 'wd-understanding': {
        syncWordDateDraftFromDom();
        const d = state.calWordDraft;
        if (d) { d.understanding = el.dataset.value || ''; refreshWordDateBox(); }
        break;
      }
      case 'wd-stage-toggle': {
        syncWordDateDraftFromDom();
        const d = state.calWordDraft;
        const i = Number(el.dataset.index);
        const it = d && d.stage_items ? d.stage_items[i] : null;
        if (it) { it.checked = !it.checked; refreshWordDateBox(); handleWordDateStageToggle(it); }
        break;
      }
      /* 페이지네이션 */
      case 'pager-prev': {
        const key = PAGER_SCOPE_STATE[el.dataset.scope];
        if (key) handlePagerClick(el.dataset.scope, (Number(state[key]) || 1) - 1);
        break;
      }
      case 'pager-next': {
        const key = PAGER_SCOPE_STATE[el.dataset.scope];
        if (key) handlePagerClick(el.dataset.scope, (Number(state[key]) || 1) + 1);
        break;
      }
      case 'pager-go': handlePagerClick(el.dataset.scope, Number(el.dataset.page) || 1); break;
      /* 외적 단계 (프로필 수정) */
      case 'ext-stage-pick': {
        if (!state.draft) break;
        if (state.editing) collectDraftFromForm();
        state.draft.external_stage = normalizeExternalStage(el.dataset.stage || '');
        refreshExtStageEditDom();
        break;
      }
      /* 0~8단계 성장 체크리스트 · 성장 추이 */
      case 'stage-toggle': {
        if (state.editing) collectDraftFromForm();
        const stg = Number(el.dataset.stage);
        const sid = state.currentStudentId || '';
        if (!Number.isNaN(stg)) {
          const cur = stageMonthStatus(sid, stageMonthValue()).stage;
          state.stageCollapsed[`${sid}:${stg}`] = !stageGroupCollapsed(sid, stg, cur);
          rerenderKeepScroll();
        }
        break;
      }
      case 'stage-month-prev': if (state.editing) collectDraftFromForm(); state.stageMonth = shiftMonth(stageMonthValue(), -1); rerenderKeepScroll(); break;
      case 'stage-month-next': if (state.editing) collectDraftFromForm(); state.stageMonth = shiftMonth(stageMonthValue(), 1); rerenderKeepScroll(); break;
      case 'stage-month-now': if (state.editing) collectDraftFromForm(); state.stageMonth = todayMonth(); rerenderKeepScroll(); break;
      case 'stage-copy-prev': handleStageCopyPrev(); break;
      case 'stage-anchor-prev': state.stageAnchor = shiftMonth(stageAnchorValue(), -1); state.stagePage = 1; state.stageMissedPage = 1; rerenderKeepScroll(); break;
      case 'stage-anchor-next': state.stageAnchor = shiftMonth(stageAnchorValue(), 1); state.stagePage = 1; state.stageMissedPage = 1; rerenderKeepScroll(); break;
      case 'stage-anchor-now': state.stageAnchor = todayMonth(); state.stagePage = 1; state.stageMissedPage = 1; rerenderKeepScroll(); break;
      case 'stage-pick-student': state.stageTrendStudentId = el.dataset.id || ''; rerenderKeepScroll(); break;
      case 'stage-filter-reset': state.stageGrade = ''; state.stageDept = ''; state.stageQ = ''; state.stagePage = 1; rerenderKeepScroll(); break;
      /* 룸 신청 */
      case 'room-date-prev': state.roomDate = addDaysYmd(state.roomDate || todayYmd(), -1); render(); break;
      case 'room-date-next': state.roomDate = addDaysYmd(state.roomDate || todayYmd(), 1); render(); break;
      case 'room-new': openRoomModal(null); break;
      case 'room-edit': openRoomModal(el.dataset.id); break;
      case 'room-delete': handleRoomDelete(el.dataset.id); break;
      case 'room-approve': handleRoomApprove(el.dataset.id); break;
      case 'room-reject': openRoomRejectModal(el.dataset.id); break;
      case 'room-booking-edit': handleRoomBookingEdit(el.dataset.id); break;
      case 'room-booking-cancel': handleRoomBookingCancel(el.dataset.id); break;
      case 'room-booking-edit-cancel': state.roomBookingEditId = null; render(); break;
      /* 문화부 협조 */
      case 'culture-new': openCultureModal(null); break;
      case 'culture-edit': openCultureModal(el.dataset.id); break;
      case 'culture-delete': handleCultureDelete(el.dataset.id); break;
      case 'culture-review': openCultureReviewModal(el.dataset.id); break;
      case 'culture-filter': state.cultureFilter = el.dataset.status || ''; render(); break;
      case 'approval-culture-filter': state.cultureApprovalFilter = el.dataset.status || ''; render(); break;
      default: break;
    }
    return;
  }
  if (e.target && e.target.classList && e.target.classList.contains('modal-backdrop')) closeModal();
});

document.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  if (form.id === 'gate-form') handleGateSubmit();
  else if (form.id === 'login-form') handleLogin();
  else if (form.id === 'student-form') handleSaveStudent(e);
  else if (form.dataset.form === 'org-add') handleOrgAdd(form);
  else if (form.dataset.form === 'role-add') handleRoleAdd(form);
  else if (form.dataset.form === 'staff-save') handleStaffSave(form);
  else if (form.dataset.form === 'att-reason') handleAttReasonSave(form);
  else if (form.dataset.form === 'dues-detail') handleDuesDetailSave(form);
  else if (form.dataset.form === 'calendar-save') handleCalendarSave(form);
  else if (form.dataset.form === 'room-booking') handleRoomBookingSubmit(form);
  else if (form.dataset.form === 'room-save') handleRoomSave(form);
  else if (form.dataset.form === 'room-reject') handleRoomRejectSubmit(form);
  else if (form.dataset.form === 'culture-save') handleCultureSave(form);
  else if (form.dataset.form === 'culture-review') handleCultureReviewSave(form);
  else if (form.dataset.form === 'gate-password') handleGatePasswordChange(form);
  else if (form.dataset.form === 'att-targets') handleAttTargetsSave(form);
});

document.addEventListener('input', (e) => {
  if (e.target && e.target.id === 'global-search-input') {
    updateGlobalSearchDrop();
  } else if (e.target && e.target.id === 'search-input') {
    state.filters.q = e.target.value;
    updateListGrid();
  }
  if (e.target && e.target.id === 'placement-search') {
    state.placement.q = e.target.value;
    state.placementPage = 1;
    updatePlacementList();
  }
  if (e.target && e.target.id === 'placement-effective-date') {
    state.placement.effectiveDate = e.target.value;
    refreshPlacementButtons();
  }
  if (e.target && e.target.id === 'stage-search') {
    state.stageQ = e.target.value;
    state.stagePage = 1;
    updateStagesDynamic();
  }
  if (e.target && e.target.id === 'cal-stu-q') {
    state.calStudentFilter.q = e.target.value;
    refreshCalStudentList();
  }
  if (e.target && e.target.id === 'cal-filter-q') {
    state.calFilter = state.calFilter || { grade: '', dept: '', teacher: '', q: '' };
    state.calFilter.q = e.target.value;
    updateCalendarMain();
  }
  if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-wd-goal-input')) {
    const d = state.calWordDraft;
    if (d) {
      const i = Number(e.target.getAttribute('data-wd-goal-input'));
      if (d.goals[i]) d.goals[i].text = e.target.value;
      const host = document.getElementById('cal-worddate-achievements-list');
      if (host) host.innerHTML = wordDateAchievementsInnerHTML();
    }
  }
  if (e.target && e.target.id === 'cal-wd-title') {
    const d = state.calWordDraft;
    if (d) {
      d.titleInput = e.target.value;
      const host = document.getElementById('cal-worddate-title-list');
      if (host) host.innerHTML = wordDateTitleListInnerHTML();
    }
  }
});

/* 학년 선택에 따라 부서 드롭다운을 그 학년 grade_departments로 동적 갱신 */
function syncStudentDeptOptions() {
  const gEl = document.getElementById('f-grade');
  const dEl = document.getElementById('f-dept');
  if (!gEl || !dEl) return;
  const grade = gEl.value;
  const list = grade ? gradeDepts(grade) : ((state.org && state.org.departments) || []);
  const prev = dEl.value || ((state.draft && state.draft.department) || '');
  const next = list.includes(prev) ? prev : (list[0] || '');
  dEl.innerHTML = list.map(d => `<option value="${escAttr(d)}" ${d === next ? 'selected' : ''}>${esc(d)}</option>`).join('');
  dEl.value = next;
  if (state.draft) { state.draft.grade = grade; state.draft.department = next; }
}

function syncStaffDeptOptions() {
  const tg = document.getElementById('m-teacher-grade');
  const dEl = document.getElementById('m-dept');
  if (!dEl) return;
  const grade = tg ? tg.value : '';
  const list = grade ? gradeDepts(grade) : ((state.org && state.org.departments) || []);
  const prev = dEl.value;
  const next = prev && list.includes(prev) ? prev : (list[0] || '');
  dEl.innerHTML = '<option value="">선택</option>' + list.map(d => `<option value="${escAttr(d)}" ${d === next ? 'selected' : ''}>${esc(d)}</option>`).join('');
  dEl.value = next;
}

function refreshPlacementDeptSelects() {
  const p = state.placement;
  if (!p) return;
  const filterSel = document.getElementById('placement-filter-dept');
  if (filterSel) {
    const list = deptOptionsForGrade(p.grade || '', p.dept);
    filterSel.innerHTML = '<option value="">전체 부서</option>' + list.map(d => `<option value="${escAttr(d)}" ${p.dept === d ? 'selected' : ''}>${esc(d)}</option>`).join('');
  }
  const targetSel = document.getElementById('placement-target-dept');
  if (targetSel) {
    const list = deptOptionsForGrade(p.targetGrade || '', p.targetDepartment);
    targetSel.innerHTML = '<option value="">변경 안 함</option>' + list.map(d => `<option value="${escAttr(d)}" ${p.targetDepartment === d ? 'selected' : ''}>${esc(d)}</option>`).join('');
  }
}

document.addEventListener('change', (e) => {
  const t = e.target;
  if (!t) return;
  if (t.id === 'home-dept-filter') {
    const v = t.value || '';
    if (v.indexOf('grade:') === 0) { state.homeGrade = v.slice(6); state.homeDept = ''; }
    else { state.homeGrade = ''; state.homeDept = v; }
    rerenderKeepScroll();
  }
  else if (t.id === 'home-trend-select') { state.homeTrendPeriod = ['8w', '12m', 'quarter'].includes(t.value) ? t.value : '8w'; rerenderKeepScroll(); }
  else if (t.id === 'filter-grade') {
    state.filters.grade = t.value;
    if (!gradeHasDept(state.filters.grade, state.filters.dept)) state.filters.dept = '';
    state.listPage = 1;
    render();
  }
  else if (t.id === 'filter-dept') { state.filters.dept = t.value; updateListGrid(); }
  else if (t.id === 'filter-ext') { state.filters.ext = t.value || ''; state.listPage = 1; updateListGrid(); }
  else if (t.id === 'filter-int') { state.filters.int = t.value === '' ? '' : t.value; state.listPage = 1; updateListGrid(); }
  else if (t.id === 'filter-duty') { state.filters.duty = !!t.checked; state.listPage = 1; render(); }
  else if (t.id === 'f-grade') { syncStudentDeptOptions(); }
  else if (t.id === 'm-teacher-grade') { syncStaffDeptOptions(); }
  /* 출결·회비 학년/부서 필터 */
  else if (t.id === 'att-filter-grade') {
    state.attGrade = t.value;
    if (!gradeHasDept(state.attGrade, state.attDept)) state.attDept = '';
    state.attPage = 1;
    render();
  }
  else if (t.id === 'att-filter-dept') { state.attDept = t.value; state.attPage = 1; render(); }
  else if (t.id === 'dues-filter-grade') {
    state.duesGrade = t.value;
    if (!gradeHasDept(state.duesGrade, state.duesDept)) state.duesDept = '';
    state.duesPage = 1;
    render();
  }
  else if (t.id === 'dues-filter-dept') { state.duesDept = t.value; state.duesPage = 1; render(); }
  /* 조직 배치 */
  else if (t.id === 'placement-filter-grade') {
    state.placement.grade = t.value;
    if (!gradeHasDept(state.placement.grade, state.placement.dept)) state.placement.dept = '';
    state.placementPage = 1;
    refreshPlacementDeptSelects();
    updatePlacementList();
  }
  else if (t.id === 'placement-filter-dept') { state.placement.dept = t.value; state.placementPage = 1; updatePlacementList(); }
  else if (t.id === 'placement-target-grade') {
    state.placement.targetGrade = t.value;
    if (!gradeHasDept(state.placement.targetGrade, state.placement.targetDepartment)) state.placement.targetDepartment = '';
    refreshPlacementDeptSelects();
    updatePlacementList();
  }
  else if (t.id === 'placement-target-dept') { state.placement.targetDepartment = t.value; updatePlacementList(); }
  else if (t.id === 'placement-archive-records') { state.placement.archiveMode = t.checked; syncPlacementOptionsUI(); }
  else if (t.id === 'placement-reset-scores') { state.placement.resetScores = t.checked; }
  else if (t.id === 'placement-sync-attendance') { state.placement.syncAttendance = t.checked; }
  else if (t.id === 'placement-keep-duties') { state.placement.keepDuties = t.checked; render(); }
  else if (t.id === 'placement-select-all') { handlePlacementSelectAll(t.checked); }
  else if (t.id === 'placement-effective-date') { state.placement.effectiveDate = t.value; refreshPlacementButtons(); }
  else if (t.hasAttribute && t.hasAttribute('data-placement-check')) { handlePlacementCheck(t.getAttribute('data-placement-check'), t.checked); }
  else if (t.name === 'placement-mode') { state.placement.mode = t.value === 'transfer' ? 'transfer' : 'promote'; syncPlacementOptionsUI(); render(); }
  else if (t.id === 'photo-input') handlePhotoSelected(e);
  else if (t.id === 'att-date-input') {
    const v = t.value;
    if (!parseYmd(v)) return;
    if (v < ATT_START_DATE) { toast('출결 관리는 2026년 1월 1일부터 기록할 수 있습니다.', 'error'); render(); return; }
    state.attDate = v;
    state.attPage = 1;
    const d = parseYmd(v);
    if (d && d.getDay() === 0) state.attService = '주일';
    else if (d && d.getDay() === 3) state.attService = '수요';
    render();
  }
  else if (t.id === 'm-role') {
    const v = t.value;
    const isTeach = isTeacherRole(v);
    const isClubT = isClubTeacherRole(v);
    const gf = document.getElementById('staff-grade-field');
    const df = document.getElementById('staff-dept-field');
    const tgf = document.getElementById('staff-teacher-grade-field');
    const cf = document.getElementById('staff-club-field');
    if (gf) gf.hidden = !isLeadTeacherRole(v);
    if (df) df.hidden = !isTeach || isClubT;
    if (tgf) tgf.hidden = !isTeach || isClubT;
    if (cf) cf.hidden = !isTeach;
    const ch = document.getElementById('staff-club-hint');
    if (ch) ch.textContent = isClubT ? '(필수 · 동아리 학생은 학년·부서와 무관하게 관리)' : '(선택 · 담당 동아리 학생도 함께 관리)';
  }
  else if (t.id === 'dues-month-input') {
    const v = t.value;
    if (!isValidMonth(v)) return;
    if (v < DUES_START_MONTH) { toast('회비 관리는 2026년 1월부터 기록할 수 있습니다.', 'error'); render(); return; }
    state.duesMonth = v; state.duesPage = 1; render();
  }
  else if (t.id === 'cal-type' || t.id === 'cal-shared') {
    syncCalStudentsField();
  }
  else if (t.id === 'cal-date') {
    if (state.calWordDraft) { syncWordDateDraftFromDom(); state.calWordDraft.date = t.value; refreshWordDateBox(); }
  }
  else if (t.id === 'cal-wd-round') {
    syncWordDateDraftFromDom();
    const d = state.calWordDraft;
    if (d) {
      const r = Number(t.value);
      if (Number.isFinite(r) && r >= 1) {
        d.round = Math.min(999, Math.floor(r));
        if (d.studentId) d.prevTitles = wordDatePrevTitles(d.studentId, '', d.round);
        refreshWordDateBox();
      }
    }
  }
  else if (t.id === 'cal-stu-grade') {
    state.calStudentFilter.grade = t.value || '';
    if (!state.calStudentFilter.grade || !state.students.some(s => s.grade === state.calStudentFilter.grade && s.department === state.calStudentFilter.dept)) state.calStudentFilter.dept = '';
    refreshCalStudentList();
  }
  else if (t.id === 'cal-stu-dept') {
    state.calStudentFilter.dept = t.value || '';
    refreshCalStudentList();
  }
  else if (t.name === 'student_ids' && t.closest && t.closest('.cal-stu-check')) {
    const sid = String(t.value || '');
    const list = state.calSelectedIds || (state.calSelectedIds = []);
    if (t.checked) { if (!list.includes(sid)) list.push(sid); }
    else { const i = list.indexOf(sid); if (i >= 0) list.splice(i, 1); }
    t.closest('.cal-stu-check').classList.toggle('selected', t.checked);
    const cnt = document.querySelector('[data-testid="cal-student-selected-count"] b');
    if (cnt) cnt.textContent = String(list.length);
    if (state.calWordDraft) { syncWordDateDraftFromDom(); syncWordDateForStudentChange(); }
  }
  else if (t.id === 'cal-report-date') {
    if (parseYmd(t.value)) { state.calReportAnchor = t.value; render(); }
  }
  else if (t.id === 'cal-rep-grade') {
    state.calRepGrade = t.value || '';
    state.calRepTeacherId = '';
    render();
  }
  else if (t.id === 'cal-rep-teacher') {
    state.calRepTeacherId = t.value || '';
    state.calRepMode = 'teacher';
    render();
  }
  else if (t.id === 'cal-filter-grade') {
    state.calFilter = state.calFilter || { grade: '', dept: '', teacher: '', q: '' };
    state.calFilter.grade = t.value || '';
    if (state.calFilter.dept && !gradeHasDept(state.calFilter.grade, state.calFilter.dept)) state.calFilter.dept = '';
    render();
  }
  else if (t.id === 'cal-filter-dept') { state.calFilter.dept = t.value || ''; updateCalendarMain(false); }
  else if (t.id === 'cal-filter-teacher') { state.calFilter.teacher = t.value || ''; updateCalendarMain(false); }
  else if (t.id === 'stage-month-input') {
    if (isValidMonth(t.value)) { if (state.editing) collectDraftFromForm(); state.stageMonth = t.value; rerenderKeepScroll(); }
  }
  else if (t.id === 'stage-filter-grade') {
    state.stageGrade = t.value;
    if (!gradeHasDept(state.stageGrade, state.stageDept)) state.stageDept = '';
    state.stagePage = 1;
    rerenderKeepScroll();
  }
  else if (t.id === 'stage-filter-dept') { state.stageDept = t.value; state.stagePage = 1; rerenderKeepScroll(); }
  else if (t.id === 'stage-trend-select') { state.stageTrendStudentId = t.value; updateStagesDynamic(); }
  else if (t.hasAttribute && t.hasAttribute('data-stage-item')) { handleStageItemToggle(t.getAttribute('data-stage-item'), t.checked); }
  else if (t.id === 'room-date-input') {
    if (parseYmd(t.value)) { state.roomDate = t.value; render(); }
  }
  else if (t.getAttribute && t.getAttribute('data-testid') === 'approval-room-history-filter') {
    state.roomHistoryFilter = t.value || ''; render();
  }
  else if (t.hasAttribute && t.hasAttribute('data-perm-staff')) {
    handleStaffPermToggle(t.getAttribute('data-perm-staff'), t.getAttribute('data-perm'), t.checked);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (modalState.open) closeModal();
    else if (state.drawerOpen) closeDrawer();
    else hideGlobalSearchDrop();
  }
  if (e.key === 'Enter' && e.target && e.target.id === 'global-search-input') {
    const results = globalSearchResults(e.target.value || '');
    if (results.length) { e.preventDefault(); globalSearchPick(results[0].id); }
  }
  if (e.key === 'Enter' && state.orgEditing && e.target && e.target.id === 'org-rename-input') {
    e.preventDefault();
    if (state.orgEditing.type === 'role') handleRoleRename(state.orgEditing.name);
    else handleOrgRename(state.orgEditing.type, state.orgEditing.name, state.orgEditing.grade || '');
  }
});

document.addEventListener('toggle', (e) => {
  const t = e.target;
  if (t && t.matches && t.matches('details[data-testid="stage-warn-section"]')) {
    state.stageMissedOpen = !!t.open;
    const tg = t.querySelector('.stage-warn-toggle');
    if (tg) tg.textContent = t.open ? '접기' : '펼쳐 보기';
  }
}, true);

window.addEventListener('hashchange', () => {
  if (state.drawerOpen) closeDrawer();
  hideGlobalSearchDrop();
  if (!isGatePassed()) { showGate(); return; }
  if (state.token) routeFromHash();
  else showLogin();
});

window.addEventListener('resize', () => {
  if (state.view === 'org') applyOrgChartScale();
  applyRepStackFits();
});

/* =========================================================
   17. 부트
   ========================================================= */
async function bootCore() {
  const app = document.getElementById('app');
  if (app) app.innerHTML = `<div class="boot-splash"><div class="boot-spinner"></div><span>조직 인사데이터를 불러오는 중…</span></div>`;
  state.mode = appMode();
  /* 1) 입구 잠금: 통과 전에는 해시(#/admin 등)나 저장된 로그인 세션이 있어도 게이트 화면만 렌더링 */
  const gate = loadGateSession();
  if (gate) {
    state.gatePassed = true;
    state.gateToken = gate.gateToken || '';
  }
  if (!state.gatePassed) {
    showGate();
    return;
  }
  /* 2) 게이트 통과 후: 저장된 로그인 세션 복원 또는 로그인 화면 */
  const sess = loadSession();
  if (sess && sess.token) {
    try {
      const data = await Api.getData(sess.token);
      applyAuth(data);
      const h = location.hash;
      if (!h || h === '#' || h === '#/login') history.replaceState(null, '', location.pathname + location.search + '#/home');
      routeFromHash();
      return;
    } catch (e) {
      clearSession();
    }
  }
  showLogin();
}

async function boot() {
  await bootCore();
  await openSheetFromQueryLink(); /* ?sheet= 원탭 연결 링크 처리 (게이트·로그인·앱 화면 어디서든) */
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

/* 디버깅/검증용 (읽기 전용 노출) */
window.__orgHr = { state, DemoStore, Api, compareGradeNames, compareDeptNames, sortGradesNatural, sortDeptsNatural,
  getAttTarget, loadAttTargets, normalizeAttTargets, applyAttTargetsForStaff, canEditAttTarget, canEditAttTargetGlobal, openAttTargetModal, persistAttTargets };

})();
