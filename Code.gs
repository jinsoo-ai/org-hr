/**
 * =========================================================
 *  조직 인사데이터 — Google Apps Script 백엔드 (Code.gs)
 * =========================================================
 *  · 구글 스프레드시트 탭 5개를 사용합니다.
 *      - config_org : 학년·부서 목록        [type, name, sort, grade]
 *          · type=grade       : name=학년 이름, sort=학년 순서
 *          · type=department  : name=부서 이름 (레거시 전체 공통 부서 — 학년별 부서가 없는 학년의 기본 목록)
 *          · type=grade_dept  : grade=소속 학년, name=그 학년에만 붙는 부서 이름, sort=학년 안 부서 순서
 *            (학년별 부서 행이 한 개도 없는 학년은 기존 type=department 목록을 기본으로 복사해 사용)
 *      - staff      : 조직 구성원(직책·PIN) [id, name, role, grade, department, pin, sort]
 *      - students   : 학생 프로필·내외적 점수
 *      - attendance : 주일·수요예배 출결 (2026-12부터)
 *          [id, date, service_type, student_id, student_name, grade, department, status, reason, memo, recorded_by, updated_at, (archived)]
 *      - archives   : 이전 학년 아카이브(promotion) · 학기 중 이동(transfer) 스냅샷
 *  · 빈 스프레드시트에서 setupDemoSheets()를 한 번 실행하면
 *    시트 탭·헤더·테스트용 샘플 데이터가 자동 생성됩니다.
 *  · 웹 앱으로 배포한 뒤 웹앱(projects/org-hr/index.html)의
 *    '시트 연동 설정'에 웹 앱 URL(…/exec)을 입력하면 연동됩니다.
 *
 *  통신 규칙 (CORS preflight 방지):
 *    POST, Content-Type: text/plain;charset=utf-8
 *    body: JSON.stringify({ action: 'login' | 'getData' | 'saveStudent' | ... })
 *
 *  보안:
 *    - 웹 입구 잠금(Gate Lock): 조직 공통 입장 비밀번호를 먼저 확인(verifyGatePassword)해야
 *      짧은 유효시간의 HMAC 서명 gateToken이 발급되며, login 요청 시 gateToken을 함께 검증합니다.
 *      입장 비밀번호는 스크립트 속성 ORG_GATE_PASSWORD(기본값 1234)에 저장됩니다.
 *    - 로그인(이름 + PIN) 후 HMAC 서명 토큰(12시간)을 발급합니다.
 *    - 모든 데이터 요청에서 서버가 staff 시트의 최신 직책·담당 범위를 확인합니다.
 *    - 권한 밖의 학생 row는 응답 JSON에서 완전히 제외합니다.
 *    - 수정·추가·삭제 요청도 서버에서 권한을 재검증합니다.
 * =========================================================
 */

var SHEET_CONFIG = 'config_org';
var SHEET_STAFF = 'staff';
var SHEET_STUDENTS = 'students';
var SHEET_ATTENDANCE = 'attendance';
var SHEET_ARCHIVES = 'archives';
var SHEET_SCHEDULED = 'scheduled_placements';
var SHEET_DUES = 'dues';
var SHEET_CALENDAR = 'teacher_calendar';
var SHEET_ROOMS = 'rooms';
var SHEET_ROOM_BOOKINGS = 'room_bookings';
var SHEET_CULTURE = 'culture_requests';

var CONFIG_HEADERS = ['type', 'name', 'sort', 'grade'];
var STAFF_HEADERS = ['id', 'name', 'role', 'grade', 'department', 'pin', 'sort', 'can_manage_rooms', 'can_manage_culture'];
var STUDENT_HEADERS = [
  'id', 'name', 'grade', 'department', 'birthdate', 'club', 'photo_url',
  'in_teacher', 'in_faith', 'in_bible', 'in_hope', 'in_discern', 'in_worddate', 'in_shepherd',
  'ex_teacher', 'ex_worship', 'ex_club', 'ex_event', 'ex_friend', 'ex_hobby', 'ex_time',
  'updated_at'
];
var ATTENDANCE_HEADERS = [
  'id', 'date', 'service_type', 'student_id', 'student_name', 'grade', 'department',
  'status', 'reason', 'memo', 'recorded_by', 'updated_at'
];
/* archives: 이전 학년 아카이브(promotion) · 학기 중 이동(transfer) 스냅샷 */
var ARCHIVE_HEADERS = [
  'id', 'type', 'kind', 'student_id', 'student_name', 'grade', 'department', 'next_grade', 'next_department',
  'effective_date', 'archived_at', 'archived_by', 'scores', 'internal_avg', 'external_avg', 'total_avg',
  'attendance_total', 'attendance_main', 'attendance_alt', 'attendance_video', 'attendance_absent', 'attendance_rate',
  'attendance_reasons', 'attendance_recent', 'attendance_from', 'attendance_to'
];
var SCORE_RESET_DEFAULT = 3;   /* 새 학년 점수 초기값 (기본 3점) */
/* scheduled_placements: 조직 배치 예약 (예정일 도래 시 자동 실행) */
var SCHEDULE_HEADERS = [
  'id', 'status', 'mode', 'effective_date', 'student_ids', 'student_names',
  'target_grade', 'target_department', 'archive_records', 'reset_scores', 'sync_attendance',
  'created_at', 'created_by', 'executed_at', 'executed_by', 'result_summary'
];
/* dues: 학생별 월 회비 (2026-12부터 월 10,000원) */
var DUES_HEADERS = ['id', 'student_id', 'month', 'amount', 'status', 'paid_date', 'memo', 'updated_by', 'updated_at'];
/* teacher_calendar: 교사 일정 · 진행 활동 기록 (예정/완료) */
var CALENDAR_HEADERS = [
  'id', 'teacher_id', 'teacher_name', 'date', 'start_time', 'end_time', 'type', 'title',
  'student_ids', 'student_names', 'memo', 'status', 'activity', 'completed_at', 'updated_by', 'updated_at'
];
/* rooms: 룸 목록 */
var ROOM_HEADERS = ['id', 'name', 'capacity', 'location', 'memo', 'active', 'sort', 'updated_at'];
/* room_bookings: 룸 대여 신청 · 승인/반려 */
var ROOM_BOOKING_HEADERS = [
  'id', 'room_id', 'room_name', 'date', 'start_time', 'end_time', 'purpose', 'department',
  'applicant_id', 'applicant_name', 'memo', 'status', 'reject_reason', 'reviewed_by', 'reviewed_at', 'created_at', 'updated_at',
  'reviewed_by_role'
];
/* culture_requests: 문화부 협조 요청 · 상태 · 수정 지시 이력 (처리자 이름·직책·일시 라벨) */
var CULTURE_HEADERS = ['id', 'title', 'desired_datetime', 'place', 'content', 'status', 'requester_id', 'requester_name', 'history', 'created_at', 'updated_by', 'updated_at',
  'reviewed_by', 'reviewed_by_role', 'reviewed_status', 'reviewed_at'];
var DUES_START_MONTH = '2026-12';
var DUES_DEFAULT_AMOUNT = 10000;
var DUES_STATUSES = ['완납', '미납', '면제'];
var CAL_TYPES = ['말씀데이트', '심방', '상담', '자기개발', '개인업무', '기타'];
var CAL_STUDENT_TYPES = ['말씀데이트', '심방', '상담'];
var CAL_REPORT_TYPES = ['말씀데이트', '심방', '상담'];
var CAL_STATUS_PLANNED = '예정';
var CAL_STATUS_DONE = '완료';
var CAL_STATUSES = [CAL_STATUS_PLANNED, CAL_STATUS_DONE];
var ROOM_BOOKING_STATUSES = ['대기', '승인', '반려'];
var CULTURE_STATUSES = ['요청', '수정요청', '진행중', '완료'];
var ATT_START_DATE = '2026-12-01';
var ATT_SERVICE_TYPES = ['주일', '수요'];
var ATT_STATUSES = ['본예배', '당일 회관 교사대체', '이외 교사 대체', '영상', '결석'];
var ATT_MAIN_STATUS = '본예배';
var ATT_REASONS = ['병가', '타지', '가정행사', '유약', '학업', '장결', '선입교'];
var SCORE_KEYS = [
  'in_teacher', 'in_faith', 'in_bible', 'in_hope', 'in_discern', 'in_worddate', 'in_shepherd',
  'ex_teacher', 'ex_worship', 'ex_club', 'ex_event', 'ex_friend', 'ex_hobby', 'ex_time'
];
var TEXT_COLUMNS = ['birthdate', 'pin', 'updated_at', 'date', 'effective_date', 'archived_at', 'attendance_from', 'attendance_to', 'created_at', 'executed_at', 'month', 'paid_date', 'start_time', 'end_time', 'completed_at', 'reviewed_at', 'desired_datetime'];
var ROLES = ['부장', '총무', '서무', '과장', '교육과장', '심방과장', '문화과장', '주교사', '교사'];
var MANAGER_ROLES = ['부장', '총무', '서무', '과장', '교육과장', '심방과장', '문화과장'];
var ROLE_ORDER = { '부장': 1, '총무': 2, '서무': 2, '과장': 3, '교육과장': 3, '심방과장': 3, '문화과장': 3, '주교사': 4, '교사': 5 };
var TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
var GATE_PASSWORD_PROP = 'ORG_GATE_PASSWORD';
var GATE_DEFAULT_PASSWORD = '1234';
var GATE_TOKEN_TTL_MS = 30 * 60 * 1000; /* 입장 통과 gateToken 유효시간: 30분 */

/* ---------- 테스트용 샘플 데이터 (index.html 데모 모드와 동일) ---------- */
var DEMO_GRADES = ["중1", "중2", "중3", "고1", "고2", "고3"];
var DEMO_DEPARTMENTS = ["1부", "2부", "3부", "4부", "5부", "6부", "7부", "8부", "9부", "10부"];
var DEMO_STAFF = [
  ['M01', '박정민', '부장', '', '', 1000, 1, 0, 0],
  ['M02', '이수진', '총무', '', '', 1001, 2, 0, 0],
  ['M03', '김은혜', '서무', '', '', 1002, 3, 1, 1],
  ['M04', '최민수', '교육과장', '', '', 1003, 4, 0, 0],
  ['M09', '박지훈', '심방과장', '', '', 1008, 5, 0, 0],
  ['M10', '서지영', '문화과장', '', '', 1009, 6, 0, 0],
  ['M05', '정하늘', '주교사', '중1', '', 1004, 7, 0, 0],
  ['M06', '윤서연', '주교사', '중2', '', 1005, 8, 0, 0],
  ['M11', '김도현', '주교사', '중3', '', 1010, 9, 0, 0],
  ['M12', '이하은', '주교사', '고1', '', 1011, 10, 0, 0],
  ['M13', '박서준', '주교사', '고2', '', 1012, 11, 0, 0],
  ['M14', '최유진', '주교사', '고3', '', 1013, 12, 0, 0],
  ['M07', '한지민', '교사', '중1', '1부', 1006, 13, 0, 0],
  ['M15', '이준호', '교사', '중1', '2부', 1014, 14, 0, 0],
  ['M16', '정예린', '교사', '중2', '1부', 1015, 15, 0, 0],
  ['M17', '강수빈', '교사', '중2', '2부', 1016, 16, 0, 0],
  ['M18', '조성민', '교사', '중3', '1부', 1017, 17, 0, 0],
  ['M08', '오세훈', '교사', '중3', '2부', 1007, 18, 0, 0],
  ['M19', '한유진', '교사', '고1', '1부', 1018, 19, 0, 0],
  ['M20', '김민석', '교사', '고1', '2부', 1019, 20, 0, 0],
  ['M21', '김하늘', '교사', '고2', '1부', 1020, 21, 0, 0],
  ['M22', '박서영', '교사', '고2', '2부', 1021, 22, 0, 0],
  ['M23', '이서연', '교사', '고3', '1부', 1022, 23, 0, 0],
  ['M24', '최준혁', '교사', '고3', '2부', 1023, 24, 0, 0]
];
var DEMO_STUDENTS = [
  ['S01', '김하은', '중1', '1부', '2013-04-12', '찬양동아리', '', 4, 4, 5, 4, 3, 4, 4, 4, 5, 4, 4, 4, 3, 3, '2026-12-19T06:10:00.000Z'],
  ['S02', '박준서', '중1', '2부', '2013-08-03', '또래상담동아리', '', 3, 4, 4, 3, 3, 3, 4, 4, 4, 3, 3, 2, 3, 3, '2026-12-19T05:40:00.000Z'],
  ['S03', '이채원', '중2', '1부', '2012-11-21', '밴드동아리', '', 4, 4, 4, 5, 3, 5, 4, 5, 4, 4, 5, 4, 4, 3, '2026-12-18T13:05:00.000Z'],
  ['S04', '최시우', '중2', '2부', '2012-02-17', '축구동아리', '', 3, 3, 4, 3, 2, 3, 3, 4, 3, 5, 4, 4, 2, 2, '2026-12-18T10:20:00.000Z'],
  ['S05', '한예린', '중3', '1부', '2011-09-09', '봉사동아리', '', 5, 5, 4, 5, 4, 4, 5, 5, 5, 3, 4, 5, 4, 4, '2026-12-19T01:15:00.000Z'],
  ['S06', '강도윤', '중3', '2부', '2011-06-30', '코딩동아리', '', 3, 3, 3, 3, 2, 2, 3, 3, 4, 4, 3, 3, 2, 2, '2026-12-17T14:30:00.000Z'],
  ['S07', '윤지아', '고1', '1부', '2010-03-15', '미술동아리', '', 4, 4, 4, 4, 3, 4, 4, 4, 4, 4, 4, 4, 3, 4, '2026-12-18T08:20:00.000Z'],
  ['S08', '서준호', '고1', '2부', '2010-07-22', '농구동아리', '', 3, 3, 4, 3, 3, 3, 3, 4, 3, 5, 4, 3, 3, 3, '2026-12-18T09:10:00.000Z'],
  ['S09', '임하윤', '고2', '1부', '2009-05-09', '오케스트라', '', 4, 4, 4, 4, 4, 4, 4, 4, 5, 4, 4, 4, 4, 4, '2026-12-18T11:30:00.000Z'],
  ['S10', '한시윤', '고2', '2부', '2009-10-30', '문학동아리', '', 4, 3, 4, 4, 3, 4, 4, 4, 3, 4, 3, 4, 4, 3, '2026-12-17T10:05:00.000Z'],
  ['S11', '정민재', '고3', '1부', '2008-02-11', '봉사동아리', '', 4, 4, 5, 4, 4, 4, 4, 5, 5, 4, 4, 5, 4, 4, '2026-12-19T03:20:00.000Z'],
  ['S12', '오하린', '고3', '2부', '2008-08-19', '댄스동아리', '', 3, 4, 4, 3, 3, 4, 4, 4, 4, 4, 4, 3, 4, 3, '2026-12-16T12:45:00.000Z']
];
/* 2026년 12월 주일·수요예배 샘플 출결 — app.js DEMO_SEED.attendance와 동일 (중1~고3 · 1~2부 12명) */
var DEMO_ATTENDANCE = [
  ['A01', '2026-12-02', '수요', 'S01', '김하은', '중1', '1부', '본예배', '', '', '한지민', '2026-12-02T11:31:00.000Z'],
  ['A02', '2026-12-06', '주일', 'S01', '김하은', '중1', '1부', '본예배', '', '', '한지민', '2026-12-06T11:32:00.000Z'],
  ['A03', '2026-12-09', '수요', 'S01', '김하은', '중1', '1부', '본예배', '', '', '한지민', '2026-12-09T11:33:00.000Z'],
  ['A04', '2026-12-13', '주일', 'S01', '김하은', '중1', '1부', '본예배', '', '', '한지민', '2026-12-13T11:34:00.000Z'],
  ['A05', '2026-12-16', '수요', 'S01', '김하은', '중1', '1부', '이외 교사 대체', '학업', '시험 기간', '한지민', '2026-12-16T11:35:00.000Z'],
  ['A06', '2026-12-02', '수요', 'S02', '박준서', '중1', '2부', '영상', '학업', '', '이준호', '2026-12-02T11:36:00.000Z'],
  ['A07', '2026-12-06', '주일', 'S02', '박준서', '중1', '2부', '본예배', '', '', '이준호', '2026-12-06T11:37:00.000Z'],
  ['A08', '2026-12-09', '수요', 'S02', '박준서', '중1', '2부', '이외 교사 대체', '타지', '타 지역 방문', '이준호', '2026-12-09T11:38:00.000Z'],
  ['A09', '2026-12-13', '주일', 'S02', '박준서', '중1', '2부', '본예배', '', '', '이준호', '2026-12-13T11:39:00.000Z'],
  ['A10', '2026-12-16', '수요', 'S02', '박준서', '중1', '2부', '본예배', '', '', '이준호', '2026-12-16T11:40:00.000Z'],
  ['A11', '2026-12-02', '수요', 'S03', '이채원', '중2', '1부', '본예배', '', '', '정예린', '2026-12-02T11:41:00.000Z'],
  ['A12', '2026-12-06', '주일', 'S03', '이채원', '중2', '1부', '당일 회관 교사대체', '가정행사', '가족 행사 참석', '정예린', '2026-12-06T11:42:00.000Z'],
  ['A13', '2026-12-09', '수요', 'S03', '이채원', '중2', '1부', '본예배', '', '', '정예린', '2026-12-09T11:43:00.000Z'],
  ['A14', '2026-12-13', '주일', 'S03', '이채원', '중2', '1부', '본예배', '', '', '정예린', '2026-12-13T11:44:00.000Z'],
  ['A15', '2026-12-16', '수요', 'S03', '이채원', '중2', '1부', '본예배', '', '', '정예린', '2026-12-16T11:45:00.000Z'],
  ['A16', '2026-12-02', '수요', 'S04', '최시우', '중2', '2부', '결석', '병가', '감기 몸살', '강수빈', '2026-12-02T11:46:00.000Z'],
  ['A17', '2026-12-06', '주일', 'S04', '최시우', '중2', '2부', '본예배', '', '', '강수빈', '2026-12-06T11:47:00.000Z'],
  ['A18', '2026-12-09', '수요', 'S04', '최시우', '중2', '2부', '본예배', '', '', '강수빈', '2026-12-09T11:48:00.000Z'],
  ['A19', '2026-12-13', '주일', 'S04', '최시우', '중2', '2부', '당일 회관 교사대체', '선입교', '선행 입교 프로그램', '강수빈', '2026-12-13T11:49:00.000Z'],
  ['A20', '2026-12-16', '수요', 'S04', '최시우', '중2', '2부', '결석', '병가', '감기 몸살', '강수빈', '2026-12-16T11:50:00.000Z'],
  ['A21', '2026-12-02', '수요', 'S05', '한예린', '중3', '1부', '본예배', '', '', '조성민', '2026-12-02T11:51:00.000Z'],
  ['A22', '2026-12-06', '주일', 'S05', '한예린', '중3', '1부', '영상', '유약', '몸이 좋지 않음', '조성민', '2026-12-06T11:52:00.000Z'],
  ['A23', '2026-12-09', '수요', 'S05', '한예린', '중3', '1부', '결석', '장결', '장기 결석', '조성민', '2026-12-09T11:53:00.000Z'],
  ['A24', '2026-12-13', '주일', 'S05', '한예린', '중3', '1부', '본예배', '', '', '조성민', '2026-12-13T11:54:00.000Z'],
  ['A25', '2026-12-16', '수요', 'S05', '한예린', '중3', '1부', '본예배', '', '', '조성민', '2026-12-16T11:30:00.000Z'],
  ['A26', '2026-12-02', '수요', 'S06', '강도윤', '중3', '2부', '결석', '타지', '본가 방문', '오세훈', '2026-12-02T11:31:00.000Z'],
  ['A27', '2026-12-06', '주일', 'S06', '강도윤', '중3', '2부', '본예배', '', '', '오세훈', '2026-12-06T11:32:00.000Z'],
  ['A28', '2026-12-09', '수요', 'S06', '강도윤', '중3', '2부', '본예배', '', '', '오세훈', '2026-12-09T11:33:00.000Z'],
  ['A29', '2026-12-13', '주일', 'S06', '강도윤', '중3', '2부', '결석', '가정행사', '가족 행사', '오세훈', '2026-12-13T11:34:00.000Z'],
  ['A30', '2026-12-16', '수요', 'S06', '강도윤', '중3', '2부', '본예배', '', '', '오세훈', '2026-12-16T11:35:00.000Z'],
  ['A31', '2026-12-02', '수요', 'S07', '윤지아', '고1', '1부', '본예배', '', '', '한유진', '2026-12-02T11:36:00.000Z'],
  ['A32', '2026-12-06', '주일', 'S07', '윤지아', '고1', '1부', '본예배', '', '', '한유진', '2026-12-06T11:37:00.000Z'],
  ['A33', '2026-12-09', '수요', 'S07', '윤지아', '고1', '1부', '본예배', '', '', '한유진', '2026-12-09T11:38:00.000Z'],
  ['A34', '2026-12-13', '주일', 'S07', '윤지아', '고1', '1부', '본예배', '', '', '한유진', '2026-12-13T11:39:00.000Z'],
  ['A35', '2026-12-16', '수요', 'S07', '윤지아', '고1', '1부', '본예배', '', '', '한유진', '2026-12-16T11:40:00.000Z'],
  ['A36', '2026-12-02', '수요', 'S08', '서준호', '고1', '2부', '본예배', '', '', '김민석', '2026-12-02T11:41:00.000Z'],
  ['A37', '2026-12-06', '주일', 'S08', '서준호', '고1', '2부', '영상', '유약', '감기 기운', '김민석', '2026-12-06T11:42:00.000Z'],
  ['A38', '2026-12-09', '수요', 'S08', '서준호', '고1', '2부', '본예배', '', '', '김민석', '2026-12-09T11:43:00.000Z'],
  ['A39', '2026-12-13', '주일', 'S08', '서준호', '고1', '2부', '본예배', '', '', '김민석', '2026-12-13T11:44:00.000Z'],
  ['A40', '2026-12-16', '수요', 'S08', '서준호', '고1', '2부', '본예배', '', '', '김민석', '2026-12-16T11:45:00.000Z'],
  ['A41', '2026-12-02', '수요', 'S09', '임하윤', '고2', '1부', '본예배', '', '', '김하늘', '2026-12-02T11:46:00.000Z'],
  ['A42', '2026-12-06', '주일', 'S09', '임하윤', '고2', '1부', '본예배', '', '', '김하늘', '2026-12-06T11:47:00.000Z'],
  ['A43', '2026-12-09', '수요', 'S09', '임하윤', '고2', '1부', '이외 교사 대체', '학업', '모의고사', '김하늘', '2026-12-09T11:48:00.000Z'],
  ['A44', '2026-12-13', '주일', 'S09', '임하윤', '고2', '1부', '본예배', '', '', '김하늘', '2026-12-13T11:49:00.000Z'],
  ['A45', '2026-12-16', '수요', 'S09', '임하윤', '고2', '1부', '본예배', '', '', '김하늘', '2026-12-16T11:50:00.000Z'],
  ['A46', '2026-12-02', '수요', 'S10', '한시윤', '고2', '2부', '영상', '가정행사', '가족 행사', '박서영', '2026-12-02T11:51:00.000Z'],
  ['A47', '2026-12-06', '주일', 'S10', '한시윤', '고2', '2부', '본예배', '', '', '박서영', '2026-12-06T11:52:00.000Z'],
  ['A48', '2026-12-09', '수요', 'S10', '한시윤', '고2', '2부', '본예배', '', '', '박서영', '2026-12-09T11:53:00.000Z'],
  ['A49', '2026-12-13', '주일', 'S10', '한시윤', '고2', '2부', '결석', '병가', '몸살', '박서영', '2026-12-13T11:54:00.000Z'],
  ['A50', '2026-12-16', '수요', 'S10', '한시윤', '고2', '2부', '본예배', '', '', '박서영', '2026-12-16T11:30:00.000Z'],
  ['A51', '2026-12-02', '수요', 'S11', '정민재', '고3', '1부', '본예배', '', '', '이서연', '2026-12-02T11:31:00.000Z'],
  ['A52', '2026-12-06', '주일', 'S11', '정민재', '고3', '1부', '본예배', '', '', '이서연', '2026-12-06T11:32:00.000Z'],
  ['A53', '2026-12-09', '수요', 'S11', '정민재', '고3', '1부', '본예배', '', '', '이서연', '2026-12-09T11:33:00.000Z'],
  ['A54', '2026-12-13', '주일', 'S11', '정민재', '고3', '1부', '당일 회관 교사대체', '선입교', '선입교 프로그램', '이서연', '2026-12-13T11:34:00.000Z'],
  ['A55', '2026-12-16', '수요', 'S11', '정민재', '고3', '1부', '본예배', '', '', '이서연', '2026-12-16T11:35:00.000Z'],
  ['A56', '2026-12-02', '수요', 'S12', '오하린', '고3', '2부', '결석', '타지', '본가 방문', '최준혁', '2026-12-02T11:36:00.000Z'],
  ['A57', '2026-12-06', '주일', 'S12', '오하린', '고3', '2부', '본예배', '', '', '최준혁', '2026-12-06T11:37:00.000Z'],
  ['A58', '2026-12-09', '수요', 'S12', '오하린', '고3', '2부', '본예배', '', '', '최준혁', '2026-12-09T11:38:00.000Z'],
  ['A59', '2026-12-13', '주일', 'S12', '오하린', '고3', '2부', '본예배', '', '', '최준혁', '2026-12-13T11:39:00.000Z'],
  ['A60', '2026-12-16', '수요', 'S12', '오하린', '고3', '2부', '영상', '유약', '몸이 좋지 않음', '최준혁', '2026-12-16T11:40:00.000Z']
];

/* 샘플 아카이브 — 중2 최시우(S04)의 중1 시절 기록 1건 (app.js DEMO_SEED.archives와 동일) */
var DEMO_ARCHIVES = [
  ['AR_DEMO_S04_1', 'promotion', '진급', 'S04', '최시우', '중1', '2부', '중2', '2부', '', '2026-11-30T14:00:00.000Z', '김은혜', '{"in_teacher": 3, "in_faith": 3, "in_bible": 3, "in_hope": 3, "in_discern": 2, "in_worddate": 3, "in_shepherd": 3, "ex_teacher": 4, "ex_worship": 3, "ex_club": 4, "ex_event": 3, "ex_friend": 4, "ex_hobby": 2, "ex_time": 2}', 2.86, 3.14, 3.0, 24, 18, 2, 2, 2, 75, '{"병가": 1, "타지": 1, "가정행사": 0, "유약": 0, "학업": 0, "장결": 0, "선입교": 0}', '[{"date": "2026-11-29", "service_type": "주일", "status": "본예배", "reason": ""}, {"date": "2026-11-25", "service_type": "수요", "status": "영상", "reason": "유약"}, {"date": "2026-11-22", "service_type": "주일", "status": "본예배", "reason": ""}, {"date": "2026-11-18", "service_type": "수요", "status": "결석", "reason": "병가"}, {"date": "2026-11-15", "service_type": "주일", "status": "본예배", "reason": ""}]', '2026-03-01', '2026-11-29']
];

/* 샘플 예약 — 기본은 비어 있음 (데모에서도 같은 구조) */
var DEMO_SCHEDULED = [];

/* 2026년 12월 학생 회비 샘플 — app.js DEMO_SEED.dues와 동일 */
var DEMO_DUES = [
  ['D01', 'S01', '2026-12', 10000, '완납', '2026-12-06', '', '한지민', '2026-12-06T12:00:00.000Z'],
  ['D02', 'S02', '2026-12', 10000, '미납', '', '다음 주 납부 예정', '이준호', '2026-12-06T12:01:00.000Z'],
  ['D03', 'S03', '2026-12', 0, '면제', '', '형편상 면제', '정예린', '2026-12-06T12:02:00.000Z'],
  ['D04', 'S04', '2026-12', 10000, '완납', '2026-12-13', '', '강수빈', '2026-12-13T12:00:00.000Z'],
  ['D05', 'S05', '2026-12', 10000, '완납', '2026-12-06', '', '조성민', '2026-12-06T12:04:00.000Z'],
  ['D06', 'S06', '2026-12', 10000, '미납', '', '', '오세훈', '2026-12-06T12:05:00.000Z'],
  ['D07', 'S07', '2026-12', 10000, '완납', '2026-12-06', '', '한유진', '2026-12-06T12:06:00.000Z'],
  ['D08', 'S08', '2026-12', 10000, '완납', '2026-12-13', '', '김민석', '2026-12-13T12:07:00.000Z'],
  ['D09', 'S09', '2026-12', 10000, '미납', '', '', '김하늘', '2026-12-06T12:08:00.000Z'],
  ['D10', 'S10', '2026-12', 0, '면제', '', '교회 장학생', '박서영', '2026-12-06T12:09:00.000Z'],
  ['D11', 'S11', '2026-12', 10000, '완납', '2026-12-13', '', '이서연', '2026-12-13T12:10:00.000Z'],
  ['D12', 'S12', '2026-12', 10000, '미납', '', '', '최준혁', '2026-12-06T12:11:00.000Z']
];

/* 교사 캘린더 샘플 — app.js DEMO_SEED.teacherCalendar와 동일 (예정 빗금 + 완료 활성화) */
var DEMO_CALENDAR = [
  ['T01', 'M07', '한지민', '2026-12-12', '10:00', '11:00', '상담', '진로 고민 상담', 'S01', '김하은', '', '완료', '진로 고민 상담 — 간호·보건 계열 희망, 신앙 진로 기도제목 나눔', '2026-12-12T11:10:00.000Z', '한지민', '2026-12-12T11:10:00.000Z'],
  ['T02', 'M07', '한지민', '2026-12-16', '17:00', '18:00', '말씀데이트', '말씀데이트 — 김하은', 'S01', '김하은', '주일 설교 본문 나눔 예정', '완료', '주일 설교(눅 2:8-20) 말씀 나눔 · QT 노트 확인, 기도제목 나눔', '2026-12-16T18:05:00.000Z', '한지민', '2026-12-16T18:05:00.000Z'],
  ['T03', 'M07', '한지민', '2026-12-17', '19:00', '21:00', '자기개발', '성경 읽기 지도법 특강 수강', '', '', '온라인 특강', '예정', '', '', '한지민', '2026-12-15T09:00:00.000Z'],
  ['T04', 'M15', '이준호', '2026-12-18', '16:30', '17:30', '상담', '학업 스트레스 상담', 'S02', '박준서', '', '완료', '시험 기간 학업 스트레스 상담 · 공부 계획 함께 세움, 기도제목 나눔', '2026-12-18T17:40:00.000Z', '이준호', '2026-12-18T17:40:00.000Z'],
  ['T05', 'M15', '이준호', '2026-12-19', '14:00', '15:30', '심방', '박준서 가정 심방', 'S02', '박준서', '', '완료', '가정 심방 — 부모님과 신앙 대화, 가정 예배 회복 나눔', '2026-12-19T15:50:00.000Z', '이준호', '2026-12-19T15:50:00.000Z'],
  ['T06', 'M07', '한지민', '2026-12-20', '13:00', '14:00', '말씀데이트', '말씀데이트 — 김하은', 'S01', '김하은', '주일 점심 후 만나기로 함', '예정', '', '', '한지민', '2026-12-19T20:00:00.000Z'],
  ['T07', 'M07', '한지민', '2026-12-22', '17:00', '18:00', '상담', '진로 상담 — 김하은', 'S01', '김하은', '', '예정', '', '', '한지민', '2026-12-19T20:10:00.000Z'],
  ['T08', 'M06', '윤서연', '2026-12-11', '15:00', '16:00', '심방', '최시우 가정 심방', 'S04', '최시우', '', '완료', '가정 심방 — 가족과 친밀한 대화, 주일 출석 격려', '2026-12-11T16:20:00.000Z', '윤서연', '2026-12-11T16:20:00.000Z'],
  ['T09', 'M06', '윤서연', '2026-12-17', '16:00', '16:50', '상담', '리더십 고민 상담', 'S03', '이채원', '', '완료', '반장 리더십 고민 상담 · 경청과 격려, 기도제목 나눔', '2026-12-17T17:00:00.000Z', '윤서연', '2026-12-17T17:00:00.000Z'],
  ['T10', 'M08', '오세훈', '2026-12-15', '19:30', '20:30', '심방', '강도윤 가정 심방', 'S06', '강도윤', '', '완료', '가정 심방 — 부모님과 출석 격려, 코딩 동아리 이야기 나눔', '2026-12-15T20:50:00.000Z', '오세훈', '2026-12-15T20:50:00.000Z']
];

/* 룸 목록 샘플 — 마지막 1개는 비활성 */
var DEMO_ROOMS = [
  ['R01', '1층 대예배실', 250, '본관 1층', '음향 · 빔프로젝터 완비', true, 1, '2026-12-01T00:00:00.000Z'],
  ['R02', '2층 소예배실', 60, '본관 2층', '피아노 · 마이크 있음', true, 2, '2026-12-01T00:00:00.000Z'],
  ['R03', '3층 세미나실 A', 24, '본관 3층', '화이트보드 · TV', true, 3, '2026-12-01T00:00:00.000Z'],
  ['R04', '지하 미디어실', 12, '지하 1층', '녹음 장비 — 승인 후 사용', true, 4, '2026-12-01T00:00:00.000Z'],
  ['R05', '구관 유년부실', 20, '구관 2층', '리모델링으로 사용 중지', false, 5, '2026-12-01T00:00:00.000Z']
];

/* 룸 대여 신청 샘플 */
var DEMO_ROOM_BOOKINGS = [
  ['B01', 'R02', '2층 소예배실', '2026-12-20', '13:00', '15:00', '학생부 연합 찬양 연습', '1부', 'M07', '한지민', '마이크 2개 필요', '승인', '', '김은혜', '2026-12-17T10:00:00.000Z', '2026-12-16T09:00:00.000Z', '2026-12-17T10:00:00.000Z', '서무'],
  ['B02', 'R03', '3층 세미나실 A', '2026-12-21', '18:00', '20:00', '주교사 회의', '', 'M05', '정하늘', '', '대기', '', '', '', '2026-12-18T09:00:00.000Z', '2026-12-18T09:00:00.000Z', ''],
  ['B03', 'R02', '2층 소예배실', '2026-12-22', '10:00', '12:00', '학부모 간담회', '2부', 'M08', '오세훈', '', '반려', '같은 시간 소예배실 정기 행사가 있어 사용이 어렵습니다.', '김은혜', '2026-12-18T14:00:00.000Z', '2026-12-18T11:00:00.000Z', '2026-12-18T14:00:00.000Z', '서무'],
  ['B04', 'R01', '1층 대예배실', '2026-12-27', '09:00', '12:00', '송년 감사주일 예배', '', 'M03', '김은혜', '음향팀 08:30 사전 점검', '승인', '', '김은혜', '2026-12-19T09:00:00.000Z', '2026-12-18T16:00:00.000Z', '2026-12-19T09:00:00.000Z', '서무']
];

/* 문화부 협조 요청 샘플 */
var DEMO_CULTURE = [
  ['C01', '송년 감사영상 제작 협조', '2026-12-27 10:00', '본당 1층 대예배실 · 송년감사주일', '학생부 송년 감사영상(3분 분량) 편집과 예배 중 영상 송출 협조를 요청드립니다.', '요청', 'M07', '한지민', '[]', '2026-12-18T09:30:00.000Z', '한지민', '2026-12-18T09:30:00.000Z', '', '', '', ''],
  ['C02', '성탄 축하 카드 디자인 · 인쇄', '2026-12-22 12:00', '각 부서 · 성탄주일', '학생 이름이 들어간 성탄 축하 카드 120장 인쇄와 디자인을 협조 요청드립니다.', '수정요청', 'M06', '윤서연', '[{"at": "2026-12-18T13:20:00.000Z", "by": "김은혜", "by_role": "서무", "status": "수정요청", "note": "카드 문구를 교회 표준 인사 문구로 통일해 주세요."}]', '2026-12-17T10:00:00.000Z', '김은혜', '2026-12-18T13:20:00.000Z', '김은혜', '서무', '수정요청', '2026-12-18T13:20:00.000Z'],
  ['C03', '주일 찬양팀 악보 복사', '2026-12-20 08:00', '본당 1층 · 주일예배', '학생 찬양팀 3곡 악보 15부 복사와 정리를 요청드립니다.', '진행중', 'M07', '한지민', '[{"at": "2026-12-18T15:00:00.000Z", "by": "김은혜", "by_role": "서무", "status": "진행중", "note": "악보 복사 진행 중입니다."}]', '2026-12-17T14:00:00.000Z', '김은혜', '2026-12-18T15:00:00.000Z', '김은혜', '서무', '진행중', '2026-12-18T15:00:00.000Z'],
  ['C04', '수요예배 PPT 제작', '2026-12-16 19:00', '본당 1층 · 수요예배', '수요예배 찬양 가사와 말씀 제목 슬라이드 제작을 요청드립니다.', '완료', 'M08', '오세훈', '[{"at": "2026-12-15T18:00:00.000Z", "by": "김은혜", "by_role": "서무", "status": "완료", "note": "PPT 제작 완료하여 공유드렸습니다."}]', '2026-12-14T09:00:00.000Z', '김은혜', '2026-12-16T09:00:00.000Z', '김은혜', '서무', '완료', '2026-12-16T09:00:00.000Z']
];

/* =========================================================
 *  1. 스프레드시트 메뉴 · 초기 설정
 * ========================================================= */
function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('조직 인사데이터')
      .addItem('1) 데모 시트 만들기 (setupDemoSheets)', 'setupDemoSheets')
      .addItem('2) 웹 앱 URL 표시', 'showWebAppUrl')
      .addToUi();
  } catch (e) { /* 웹 앱 실행 중에는 메뉴를 만들지 않음 */ }
}

/**
 * 빈 구글 스프레드시트에서 한 번만 실행하세요.
 * config_org / staff / students / attendance 시트와 헤더, 테스트용 샘플 데이터를 생성합니다.
 * (이미 데이터가 있으면 확인 후 덮어씁니다.)
 */
function setupDemoSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var existing = ss.getSheetByName(SHEET_STUDENTS);
  if (existing && existing.getLastRow() > 1) {
    var proceed = true;
    try {
      var ui = SpreadsheetApp.getUi();
      proceed = ui.alert(
        '조직 인사데이터',
        '이미 데이터가 있습니다. 다시 실행하면 config_org / staff / students / attendance 시트를 테스트용 샘플 데이터로 덮어씁니다. 계속할까요?',
        ui.ButtonSet.YES_NO
      ) === ui.Button.YES;
    } catch (e) { proceed = true; }
    if (!proceed) return;
  }
  writeSheet_(ss, SHEET_CONFIG, CONFIG_HEADERS, buildConfigRows_());
  writeSheet_(ss, SHEET_STAFF, STAFF_HEADERS, DEMO_STAFF);
  writeSheet_(ss, SHEET_STUDENTS, STUDENT_HEADERS, DEMO_STUDENTS);
  writeSheet_(ss, SHEET_ATTENDANCE, ATTENDANCE_HEADERS, DEMO_ATTENDANCE);
  writeSheet_(ss, SHEET_ARCHIVES, ARCHIVE_HEADERS, DEMO_ARCHIVES);
  writeSheet_(ss, SHEET_SCHEDULED, SCHEDULE_HEADERS, DEMO_SCHEDULED);
  writeSheet_(ss, SHEET_DUES, DUES_HEADERS, DEMO_DUES);
  writeSheet_(ss, SHEET_CALENDAR, CALENDAR_HEADERS, DEMO_CALENDAR);
  writeSheet_(ss, SHEET_ROOMS, ROOM_HEADERS, DEMO_ROOMS);
  writeSheet_(ss, SHEET_ROOM_BOOKINGS, ROOM_BOOKING_HEADERS, DEMO_ROOM_BOOKINGS);
  writeSheet_(ss, SHEET_CULTURE, CULTURE_HEADERS, DEMO_CULTURE);
  /* 매일 00:05 자동 실행 트리거 등록 (중복 방지) — 실패해도 setup은 계속 */
  try { ensurePlacementTrigger_(); } catch (e) {}
  /* 생년월일·전화번호·PIN·수정시각·출결 날짜 열은 텍스트 서식으로 유지 */
  try {
    formatTextColumns_(ss.getSheetByName(SHEET_STAFF), STAFF_HEADERS, 200);
    formatTextColumns_(ss.getSheetByName(SHEET_STUDENTS), STUDENT_HEADERS, 500);
    formatTextColumns_(ss.getSheetByName(SHEET_ATTENDANCE), ATTENDANCE_HEADERS, 2000);
    formatTextColumns_(ss.getSheetByName(SHEET_ARCHIVES), ARCHIVE_HEADERS, 500);
    formatTextColumns_(ss.getSheetByName(SHEET_SCHEDULED), SCHEDULE_HEADERS, 500);
    formatTextColumns_(ss.getSheetByName(SHEET_DUES), DUES_HEADERS, 2000);
    formatTextColumns_(ss.getSheetByName(SHEET_CALENDAR), CALENDAR_HEADERS, 1000);
    formatTextColumns_(ss.getSheetByName(SHEET_ROOMS), ROOM_HEADERS, 200);
    formatTextColumns_(ss.getSheetByName(SHEET_ROOM_BOOKINGS), ROOM_BOOKING_HEADERS, 1000);
    formatTextColumns_(ss.getSheetByName(SHEET_CULTURE), CULTURE_HEADERS, 1000);
  } catch (e) {}
  /* 웹 입구 잠금 비밀번호: 아직 없으면 기본값 1234를 스크립트 속성에 등록 (기존 값은 유지) */
  try {
    var gp = PropertiesService.getScriptProperties();
    if (!gp.getProperty(GATE_PASSWORD_PROP)) gp.setProperty(GATE_PASSWORD_PROP, GATE_DEFAULT_PASSWORD);
  } catch (e) {}
  var msg = '시트 11개(config_org, staff, students, attendance, archives, scheduled_placements, dues, teacher_calendar, rooms, room_bookings, culture_requests)와 테스트 데이터를 준비했습니다.\n'
    + '- 서무 테스트 계정: 김은혜 / PIN 1002\n'
    + '- 교사 테스트 계정: 한지민(중1 1부) / PIN 1006, 오세훈(중3 2부) / PIN 1007\n'
    + '- 주일·수요예배 출결: 2026-12-02 ~ 2026-12-16 샘플 데이터\n'
    + '- 이전 학년 아카이브: 최시우(S04) 중1 시절 샘플 1건\n'
    + '- 회비(2026-12)·교사 캘린더·룸/룸 대여 신청·문화부 협조 요청 샘플 포함\n'
    + '- 조직 배치 예약 자동 실행 트리거(매일 00:05, runScheduledPlacements) 등록\n'
    + '- 웹 입장 비밀번호: ' + getGatePassword_() + ' (스크립트 속성 ' + GATE_PASSWORD_PROP + ', 서무가 관리 → 보안 설정에서 변경 가능)\n'
    + '이제 [배포 → 새 배포 → 웹 앱]으로 배포하고 URL을 웹앱의 시트 연동 설정에 입력하세요.';
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { Logger.log(msg); }
}

function buildConfigRows_() {
  var rows = [];
  DEMO_GRADES.forEach(function (g, i) { rows.push(['grade', g, i + 1, '']); });
  DEMO_DEPARTMENTS.forEach(function (d, i) { rows.push(['department', d, i + 1, '']); });
  /* 학년별 소속 부서 — 데모 기본값은 중1~고3 각각 1부~10부 */
  DEMO_GRADES.forEach(function (g) {
    DEMO_DEPARTMENTS.forEach(function (d, i) { rows.push(['grade_dept', d, i + 1, g]); });
  });
  return rows;
}

/* config_org 시트에 'grade' 열(학년별 부서 소속 학년)이 없으면 헤더를 추가한다 (기존 3열 시트 호환) */
function ensureConfigGradeHeader_() {
  try {
    var sh = getSpreadsheet_().getSheetByName(SHEET_CONFIG);
    if (!sh) return;
    var head = headerMap_(sh);
    if (head.indexOf('grade') >= 0) return;
    var col = head.length + 1;
    var rg = sh.getRange(1, col);
    rg.setValue('grade');
    try {
      rg.setFontWeight('bold');
      rg.setBackground('#1e3a8a');
      rg.setFontColor('#ffffff');
    } catch (e) {}
  } catch (e) {}
}

function writeSheet_(ss, name, headers, rows) {
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  sh.clear();
  var headRange = sh.getRange(1, 1, 1, headers.length);
  headRange.setValues([headers]);
  try {
    headRange.setFontWeight('bold');
    headRange.setBackground('#1e3a8a');
    headRange.setFontColor('#ffffff');
  } catch (e) {}
  if (rows.length) sh.getRange(2, 1, rows.length, headers.length).setValues(rows);
  try { sh.setFrozenRows(1); } catch (e) {}
  return sh;
}

function formatTextColumns_(sh, headers, maxRows) {
  if (!sh) return;
  for (var c = 0; c < headers.length; c++) {
    if (TEXT_COLUMNS.indexOf(headers[c]) >= 0) {
      sh.getRange(2, c + 1, maxRows, 1).setNumberFormat('@');
    }
  }
}

function showWebAppUrl() {
  var url = '';
  try { url = ScriptApp.getService().getUrl() || ''; } catch (e) {}
  var msg = url
    ? ('웹 앱 URL:\n' + url)
    : '아직 웹 앱이 배포되지 않았습니다. [배포 → 새 배포 → 웹 앱]에서 배포한 뒤 다시 확인해 주세요.\n(실행 계정: 나, 접근 권한: 모든 사용자)';
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { Logger.log(msg); }
}

/* =========================================================
 *  2. 웹 앱 진입점 (doGet / doPost)
 * ========================================================= */
function doGet(e) {
  return json_({
    ok: true,
    service: 'org-hr-api',
    version: '1.0.0',
    message: '조직 인사데이터 API가 실행 중입니다. 웹앱에서 POST로 요청을 보내 주세요.'
  });
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) || '{}';
    var body = JSON.parse(raw);
    var action = String(body.action || '');
    var result;
    switch (action) {
      case 'ping': result = { ok: true, service: 'org-hr-api', version: '1.0.0' }; break;
      case 'verifyGatePassword': result = apiVerifyGatePassword_(body); break;
      case 'updateGatePassword': result = apiUpdateGatePassword_(body); break;
      case 'login': result = apiLogin_(body); break;
      case 'getData': result = apiGetData_(body); break;
      case 'saveStudent': result = apiSaveStudent_(body); break;
      case 'deleteStudent': result = apiDeleteStudent_(body); break;
      case 'uploadPhoto': result = apiUploadPhoto_(body); break;
      case 'orgConfig': result = apiOrgConfig_(body); break;
      case 'saveStaff': result = apiSaveStaff_(body); break;
      case 'deleteStaff': result = apiDeleteStaff_(body); break;
      case 'getAttendance': result = apiGetAttendance_(body); break;
      case 'saveAttendance': result = apiSaveAttendance_(body); break;
      case 'batchAssignStudents': result = apiBatchAssignStudents_(body); break;
      case 'schedulePlacement': result = apiSchedulePlacement_(body); break;
      case 'cancelScheduledPlacement': result = apiCancelScheduledPlacement_(body); break;
      case 'runScheduledPlacement': result = apiRunScheduledPlacement_(body); break;
      case 'saveDues': result = apiSaveDues_(body); break;
      case 'saveCalendarEvent': result = apiSaveCalendarEvent_(body); break;
      case 'deleteCalendarEvent': result = apiDeleteCalendarEvent_(body); break;
      case 'saveRoom': result = apiSaveRoom_(body); break;
      case 'deleteRoom': result = apiDeleteRoom_(body); break;
      case 'saveRoomBooking': result = apiSaveRoomBooking_(body); break;
      case 'deleteRoomBooking': result = apiDeleteRoomBooking_(body); break;
      case 'reviewRoomBooking': result = apiReviewRoomBooking_(body); break;
      case 'saveCultureRequest': result = apiSaveCultureRequest_(body); break;
      case 'deleteCultureRequest': result = apiDeleteCultureRequest_(body); break;
      case 'reviewCultureRequest': result = apiReviewCultureRequest_(body); break;
      case 'saveStaffPermissions': result = apiSaveStaffPermissions_(body); break;
      default: return json_({ ok: false, error: 'unknown_action', message: '지원하지 않는 요청입니다: ' + action });
    }
    return json_(result);
  } catch (err) {
    return json_({
      ok: false,
      error: (err && err.code) || 'server_error',
      message: (err && err.message) || String(err)
    });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function fail_(code, message) {
  var err = new Error(message || '요청을 처리하지 못했습니다.');
  err.code = code || 'error';
  throw err;
}

/* =========================================================
 *  3. 토큰 (HMAC 서명, 12시간 유효)
 * ========================================================= */
function secret_() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty('ORGHR_SECRET');
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty('ORGHR_SECRET', s);
  }
  return s;
}

function signToken_(staff) {
  var payload = JSON.stringify({ sid: staff.id, exp: Date.now() + TOKEN_TTL_MS });
  var b64 = Utilities.base64EncodeWebSafe(payload);
  var sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(b64, secret_()));
  return b64 + '.' + sig;
}

function verifyToken_(token) {
  if (!token) fail_('unauthorized', '로그인이 필요합니다.');
  var parts = String(token).split('.');
  if (parts.length !== 2) fail_('unauthorized', '로그인 정보가 올바르지 않습니다. 다시 로그인해 주세요.');
  var expect = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(parts[0], secret_()));
  if (expect !== parts[1]) fail_('unauthorized', '로그인 정보가 올바르지 않습니다. 다시 로그인해 주세요.');
  var payload;
  try {
    payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
  } catch (e) {
    fail_('unauthorized', '로그인 정보를 해석할 수 없습니다. 다시 로그인해 주세요.');
  }
  if (!payload || !payload.exp || Date.now() > payload.exp) {
    fail_('unauthorized', '로그인 시간이 만료되었습니다. 다시 로그인해 주세요.');
  }
  var all = readStaff_();
  var me = null;
  for (var i = 0; i < all.length; i++) { if (all[i].id === payload.sid) { me = all[i]; break; } }
  if (!me) fail_('unauthorized', '등록된 구성원 정보를 찾을 수 없습니다. 다시 로그인해 주세요.');
  return me; /* 항상 최신 직책·담당 범위로 권한을 판단 */
}

/* =========================================================
 *  3-1. 웹 입구 잠금 (Gate Lock)
 *      - 입장 비밀번호는 스크립트 속성 ORG_GATE_PASSWORD (기본값 1234)
 *      - 공개 저장소의 app.js 에는 실제 비밀번호를 넣지 않습니다.
 *      - 통과 시 짧은 유효시간(30분)의 HMAC 서명 gateToken을 발급합니다.
 * ========================================================= */
function getGatePassword_() {
  var props = PropertiesService.getScriptProperties();
  var saved = props.getProperty(GATE_PASSWORD_PROP);
  if (saved === null || saved === undefined || String(saved) === '') return GATE_DEFAULT_PASSWORD;
  return String(saved);
}

function gateFingerprint_() {
  /* 입장 비밀번호가 바뀌면 이전에 발급한 gateToken이 자동으로 무효화되도록 지문을 서명에 포함 */
  return Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature('gate-pw:' + getGatePassword_(), secret_())
  ).slice(0, 16);
}

function signGateToken_() {
  var payload = JSON.stringify({ typ: 'gate', exp: Date.now() + GATE_TOKEN_TTL_MS, pv: gateFingerprint_() });
  var b64 = Utilities.base64EncodeWebSafe(payload);
  var sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(b64, secret_()));
  return b64 + '.' + sig;
}

function verifyGateToken_(token) {
  if (!token) fail_('gate_locked', '입장 비밀번호를 먼저 확인해 주세요.');
  var parts = String(token).split('.');
  if (parts.length !== 2) fail_('gate_locked', '입장 정보가 올바르지 않습니다. 입장 비밀번호를 다시 입력해 주세요.');
  var expect = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(parts[0], secret_()));
  if (expect !== parts[1]) fail_('gate_locked', '입장 정보가 올바르지 않습니다. 입장 비밀번호를 다시 입력해 주세요.');
  var payload;
  try {
    payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
  } catch (e) {
    fail_('gate_locked', '입장 정보를 해석할 수 없습니다. 입장 비밀번호를 다시 입력해 주세요.');
  }
  if (!payload || payload.typ !== 'gate' || !payload.exp || Date.now() > payload.exp) {
    fail_('gate_locked', '입장 시간이 만료되었습니다. 입장 비밀번호를 다시 입력해 주세요.');
  }
  if (payload.pv !== gateFingerprint_()) {
    fail_('gate_locked', '입장 비밀번호가 변경되었습니다. 새 입장 비밀번호를 입력해 주세요.');
  }
  return true;
}

function validateGatePassword_(pw) {
  var s = String(pw === null || pw === undefined ? '' : pw).trim();
  if (s.length < 4 || s.length > 20) fail_('bad_request', '입장 비밀번호는 4~20자로 입력해 주세요.');
  return s;
}

function apiVerifyGatePassword_(body) {
  var cache = CacheService.getScriptCache();
  var failKey = 'org_hr_gate_fail';
  var failCount = Number(cache.get(failKey) || 0);
  if (failCount >= 5) fail_('too_many_attempts', '입장 비밀번호를 여러 번 틀렸습니다. 5분 후 다시 시도해 주세요.');
  var input = String(body.password === null || body.password === undefined ? '' : body.password).trim();
  if (!input) fail_('bad_request', '입장 비밀번호를 입력해 주세요.');
  if (input !== getGatePassword_()) {
    cache.put(failKey, String(failCount + 1), 300);
    fail_('bad_gate', '입장 비밀번호가 올바르지 않습니다.');
  }
  cache.remove(failKey);
  return { ok: true, gateToken: signGateToken_() };
}

function apiUpdateGatePassword_(body) {
  var me = verifyToken_(body.token);
  if (!isAdmin_(me)) fail_('forbidden', '웹 입장 비밀번호는 서무만 변경할 수 있습니다.');
  var newPassword = validateGatePassword_(body.newPassword);
  if (newPassword === getGatePassword_()) fail_('same_password', '현재 입장 비밀번호와 다른 새 비밀번호를 입력해 주세요.');
  PropertiesService.getScriptProperties().setProperty(GATE_PASSWORD_PROP, newPassword);
  /* 비밀번호가 바뀌면 gateFingerprint_가 달라져 기존 gateToken은 자동으로 무효화됨 */
  return { ok: true, message: '입장 비밀번호를 변경했습니다. 다음 접속부터 새 비밀번호를 사용합니다.' };
}

/* =========================================================
 *  4. 시트 읽기/쓰기 헬퍼
 * ========================================================= */
function getSpreadsheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) fail_('no_spreadsheet', '스프레드시트에 연결할 수 없습니다. Apps Script가 스프레드시트에 바인딩되어 있는지 확인해 주세요.');
  return ss;
}

function readObjects_(sheetName, headers) {
  var sh = getSpreadsheet_().getSheetByName(sheetName);
  if (!sh) fail_('sheet_missing', "'" + sheetName + "' 시트가 없습니다. 스프레드시트에서 setupDemoSheets()를 먼저 실행해 주세요.");
  var values = sh.getDataRange().getValues();
  var head = values.length ? values[0].map(function (h) { return String(h).trim(); }) : [];
  var idx = {};
  headers.forEach(function (h) { idx[h] = head.indexOf(h); });
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    var blank = true;
    for (var c = 0; c < r.length; c++) { if (String(r[c]).trim() !== '') { blank = false; break; } }
    if (blank) continue;
    var o = { _row: i + 1 };
    headers.forEach(function (h) {
      var j = idx[h];
      o[h] = (j >= 0 && j < r.length) ? r[j] : '';
    });
    rows.push(o);
  }
  return { sheet: sh, rows: rows, headers: head };
}

function headerMap_(sh) {
  var values = sh.getDataRange().getValues();
  var head = values.length ? values[0].map(function (h) { return String(h).trim(); }) : [];
  return head;
}

function objectToRow_(head, headers, obj) {
  var width = Math.max(head.length, headers.length);
  var arr = [];
  for (var i = 0; i < width; i++) {
    var h = head[i];
    arr.push((h && obj.hasOwnProperty(h)) ? obj[h] : '');
  }
  return arr;
}

function appendRowObject_(sheetName, headers, obj) {
  var sh = getSpreadsheet_().getSheetByName(sheetName);
  if (!sh) fail_('sheet_missing', "'" + sheetName + "' 시트가 없습니다. setupDemoSheets()를 먼저 실행해 주세요.");
  var head = headerMap_(sh);
  var arr = objectToRow_(head, headers, obj);
  sh.appendRow(arr);
  var newRow = sh.getLastRow();
  finalizeTextCells_(sh, head, newRow, obj);
  return newRow;
}

function updateRowObject_(sheetName, headers, rowNumber, obj) {
  var sh = getSpreadsheet_().getSheetByName(sheetName);
  if (!sh) fail_('sheet_missing', "'" + sheetName + "' 시트가 없습니다. setupDemoSheets()를 먼저 실행해 주세요.");
  var head = headerMap_(sh);
  var arr = objectToRow_(head, headers, obj);
  /* 텍스트 열 서식을 먼저 지정한 뒤 값 기록 (날짜/숫자 자동 변환 방지) */
  for (var c = 0; c < head.length; c++) {
    if (TEXT_COLUMNS.indexOf(head[c]) >= 0) {
      try { sh.getRange(rowNumber, c + 1).setNumberFormat('@'); } catch (e) {}
    }
  }
  sh.getRange(rowNumber, 1, 1, arr.length).setValues([arr]);
}

function finalizeTextCells_(sh, head, rowNumber, obj) {
  for (var c = 0; c < head.length; c++) {
    if (TEXT_COLUMNS.indexOf(head[c]) >= 0 && obj.hasOwnProperty(head[c])) {
      try {
        var rg = sh.getRange(rowNumber, c + 1);
        rg.setNumberFormat('@');
        rg.setValue(String(obj[head[c]] === null || obj[head[c]] === undefined ? '' : obj[head[c]]));
      } catch (e) {}
    }
  }
}

function setCellValueByHeader_(sheetName, rowNumber, headerName, value) {
  var sh = getSpreadsheet_().getSheetByName(sheetName);
  if (!sh) fail_('sheet_missing', "'" + sheetName + "' 시트가 없습니다.");
  var head = headerMap_(sh);
  var col = head.indexOf(headerName) + 1;
  if (col <= 0) fail_('sheet_missing', "'" + sheetName + "' 시트에 '" + headerName + "' 열이 없습니다.");
  var rg = sh.getRange(rowNumber, col);
  if (TEXT_COLUMNS.indexOf(headerName) >= 0) { try { rg.setNumberFormat('@'); } catch (e) {} }
  rg.setValue(value);
}

function cellText_(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return String(v).trim();
}

function dateTimeText_(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ss");
  return String(v).trim();
}

function toScore_(v) {
  var n = Number(v);
  if (!isFinite(n)) return 1;
  if (n < 1) return 1;
  if (n > 5) return 5;
  return Math.round(n);
}

/* ---------- 도메인 읽기 ---------- */
function readConfig_() {
  var t = readObjects_(SHEET_CONFIG, CONFIG_HEADERS);
  var items = t.rows.slice().sort(function (a, b) { return (Number(a.sort) || 0) - (Number(b.sort) || 0); });
  var grades = [], legacyDepartments = [], explicit = {};
  items.forEach(function (r) {
    var type = String(r.type || '').trim().toLowerCase();
    var name = String(r.name || '').trim();
    if (!name) return;
    if (type === 'grade' || type === '학년') { if (grades.indexOf(name) < 0) grades.push(name); }
    else if (type === 'department' || type === '부서') { if (legacyDepartments.indexOf(name) < 0) legacyDepartments.push(name); }
    else if (type === 'grade_dept' || type === '학년부서') {
      var g = String(r.grade || '').trim();
      if (!g) return;
      if (!explicit[g]) explicit[g] = [];
      if (explicit[g].indexOf(name) < 0) explicit[g].push(name);
    }
  });
  /* 학년별 부서: 학년별 행(grade_dept)이 있으면 그것을, 없으면 기존 전체 부서 목록을 기본 복사해 폴백 */
  var gradeDepartments = {};
  grades.forEach(function (g) {
    gradeDepartments[g] = explicit[g] ? explicit[g].slice() : legacyDepartments.slice();
  });
  /* departments(전체 고유 부서명 합집합)는 grade_departments에서 파생 — 기존 필터·프로필 호환용 */
  var departments = [];
  grades.forEach(function (g) {
    gradeDepartments[g].forEach(function (d) { if (departments.indexOf(d) < 0) departments.push(d); });
  });
  if (!grades.length) departments = legacyDepartments.slice();
  return { grades: grades, departments: departments, grade_departments: gradeDepartments };
}

/* 학년별 부서 목록 조회 (fallback: 전체 부서 목록) */
function gradeDeptList_(config, grade) {
  if (config && config.grade_departments && Array.isArray(config.grade_departments[grade])) return config.grade_departments[grade];
  return (config && config.departments) || [];
}

/* 학년에 속한 부서인지 검사 — 기존 레코드가 이미 갖고 있던 레거시 값은 보존 허용 */
function deptAllowedForGrade_(config, grade, department, existing) {
  if (!department) return false;
  if (grade) {
    if (gradeDeptList_(config, grade).indexOf(department) >= 0) return true;
    if (existing && existing.grade === grade && existing.department === department) return true;
    return false;
  }
  return ((config && config.departments) || []).indexOf(department) >= 0;
}

/* 학년별 부서 목록을 config_org 시트의 grade_dept 행으로 다시 기록 (없던 학년은 이 시점에 명시 rows 생성) */
function writeGradeDeptRows_(grade, list) {
  var sh = getSpreadsheet_().getSheetByName(SHEET_CONFIG);
  if (!sh) fail_('sheet_missing', "'" + SHEET_CONFIG + "' 시트가 없습니다. 스프레드시트에서 setupDemoSheets()를 먼저 실행해 주세요.");
  ensureConfigGradeHeader_();
  var t = readObjects_(SHEET_CONFIG, CONFIG_HEADERS);
  var old = t.rows.filter(function (r) {
    return String(r.type || '').trim().toLowerCase() === 'grade_dept' && String(r.grade || '').trim() === grade;
  });
  for (var i = old.length - 1; i >= 0; i--) sh.deleteRow(old[i]._row);
  list.forEach(function (d, i) {
    appendRowObject_(SHEET_CONFIG, CONFIG_HEADERS, { type: 'grade_dept', name: d, sort: i + 1, grade: grade });
  });
}

/* grade_dept 행 참조용 — 특정 학년·부서의 행 번호 */
function findGradeDeptRows_(grade) {
  var t = readObjects_(SHEET_CONFIG, CONFIG_HEADERS);
  return t.rows.filter(function (r) {
    return String(r.type || '').trim().toLowerCase() === 'grade_dept' && String(r.grade || '').trim() === grade;
  });
}

function readStaff_() {
  var t = readObjects_(SHEET_STAFF, STAFF_HEADERS);
  var out = [];
  t.rows.forEach(function (o) {
    var s = {
      _row: o._row,
      id: String(o.id || '').trim(),
      name: String(o.name || '').trim(),
      role: String(o.role || '').trim(),
      grade: String(o.grade || '').trim(),
      department: String(o.department || '').trim(),
      pin: (o.pin instanceof Date) ? '' : String(o.pin === null || o.pin === undefined ? '' : o.pin).trim(),
      sort: Number(o.sort) || 0,
      can_manage_rooms: toBool_(o.can_manage_rooms),
      can_manage_culture: toBool_(o.can_manage_culture)
    };
    if (s.id || s.name) out.push(s);
  });
  return out;
}

function normalizeStudentRow_(o) {
  var s = {
    _row: o._row,
    id: String(o.id || '').trim(),
    name: String(o.name || '').trim(),
    grade: String(o.grade || '').trim(),
    department: String(o.department || '').trim(),
    birthdate: cellText_(o.birthdate),
    club: String(o.club || '').trim(),
    photo_url: String(o.photo_url || '').trim(),
    updated_at: dateTimeText_(o.updated_at)
  };
  SCORE_KEYS.forEach(function (k) { s[k] = toScore_(o[k]); });
  return s;
}

function readStudents_() {
  var t = readObjects_(SHEET_STUDENTS, STUDENT_HEADERS);
  var out = [];
  t.rows.forEach(function (o) {
    var s = normalizeStudentRow_(o);
    if (s.id || s.name) out.push(s);
  });
  return out;
}

/* ---------- 출결 읽기 ---------- */
function toBool_(v) {
  if (v === true) return true;
  var s = String(v === null || v === undefined ? '' : v).trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}

function readAttendanceRaw_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(SHEET_ATTENDANCE);
  if (!sh) return [];   /* 출결 시트가 아직 없는 기존 스프레드시트와도 호환 */
  /* archived 열은 필요할 때만 추가되는 선택 열 — 없으면 빈 값으로 읽힌다 */
  var t = readObjects_(SHEET_ATTENDANCE, ATTENDANCE_HEADERS.concat(['archived']));
  var out = [];
  t.rows.forEach(function (o) {
    var r = {
      _row: o._row,
      id: String(o.id || '').trim(),
      date: cellText_(o.date),
      service_type: String(o.service_type || '').trim(),
      student_id: String(o.student_id || '').trim(),
      student_name: String(o.student_name || '').trim(),
      grade: String(o.grade || '').trim(),
      department: String(o.department || '').trim(),
      status: String(o.status || '').trim(),
      reason: String(o.reason || '').trim(),
      memo: String(o.memo || '').trim(),
      recorded_by: String(o.recorded_by || '').trim(),
      updated_at: dateTimeText_(o.updated_at),
      archived: toBool_(o.archived)
    };
    if (r.id || r.student_id || r.date) out.push(r);
  });
  return out;
}

function publicAttendance_(r) {
  return {
    id: r.id, date: r.date, service_type: r.service_type,
    student_id: r.student_id, student_name: r.student_name, grade: r.grade, department: r.department,
    status: r.status, reason: r.reason, memo: r.memo,
    recorded_by: r.recorded_by, updated_at: r.updated_at, archived: !!r.archived
  };
}

/* 출결 기록을 그 기록의 학년·부서 스냅샷으로 조회 범위에 포함시킬지 (중간 이동 후 이전 부서 과거 통계 보존) */
/* 교사 권한 범위 — grade+department가 모두 있으면 두 조건 모두 충족해야 하고,
 * grade가 비어 있는 레거시 교사만 department 기준을 유지한다. */
function teacherScopeMatches_(staff, grade, department) {
  if (!staff || !staff.department || department !== staff.department) return false;
  if (staff.grade) return grade === staff.grade;
  return true;
}
function recordInScope_(staff, r) {
  if (!staff) return false;
  if (isManagerRole_(staff.role)) return true;
  if (staff.role === '주교사') return !!staff.grade && r.grade === staff.grade;
  if (staff.role === '교사') return teacherScopeMatches_(staff, r.grade, r.department);
  return false;
}

/* 권한 밖 학생의 출결 기록은 응답에서 완전히 제외.
 * 학년·부서는 기록 스냅샷(r.grade / r.department) 기준 — 학기 중 이동 후에도 이전 부서·학년의
 * 과거 출결 통계가 그대로 보존된다. archived = true 행(이전 학년 아카이브)은 현재 출결에서 제외. */
function visibleAttendance_(me) {
  var students = readStudents_();
  var byId = {};
  students.forEach(function (s) { byId[s.id] = s; });
  var out = [];
  readAttendanceRaw_().forEach(function (r) {
    if (r.archived) return;
    var s = byId[r.student_id];
    var allowed = (!!s && canView_(me, s)) || recordInScope_(me, r);
    if (!allowed) return;
    var c = publicAttendance_(r);
    c.student_name = s ? s.name : (r.student_name || '');
    c.grade = r.grade || (s ? s.grade : '');
    c.department = r.department || (s ? s.department : '');
    out.push(c);
  });
  return out;
}

/* ---------- 아카이브 읽기 (이전 학년 기록 · 학기 중 이동 이력) ---------- */
function parseJson_(v, fallback) {
  if (v === null || v === undefined || v === '') return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(String(v)); } catch (e) { return fallback; }
}

function normalizeArchiveRow_(o) {
  var rawScores = parseJson_(o.scores, {});
  var scores = {};
  SCORE_KEYS.forEach(function (k) { scores[k] = toScore_(rawScores && rawScores[k]); });
  var reasons = parseJson_(o.attendance_reasons, {});
  var recentRaw = parseJson_(o.attendance_recent, []);
  var recent = [];
  if (Array.isArray(recentRaw)) {
    recentRaw.forEach(function (x) {
      if (!x || typeof x !== 'object') return;
      recent.push({ date: cellText_(x.date), service_type: String(x.service_type || ''), status: String(x.status || ''), reason: String(x.reason || '') });
    });
  }
  return {
    id: String(o.id || '').trim(),
    type: String(o.type || 'promotion').trim(),
    kind: String(o.kind || '').trim(),
    student_id: String(o.student_id || '').trim(),
    student_name: String(o.student_name || '').trim(),
    grade: String(o.grade || '').trim(),
    department: String(o.department || '').trim(),
    next_grade: String(o.next_grade || '').trim(),
    next_department: String(o.next_department || '').trim(),
    effective_date: cellText_(o.effective_date),
    archived_at: dateTimeText_(o.archived_at),
    archived_by: String(o.archived_by || '').trim(),
    scores: scores,
    internal_avg: Number(o.internal_avg) || 0,
    external_avg: Number(o.external_avg) || 0,
    total_avg: Number(o.total_avg) || 0,
    attendance: {
      total: Number(o.attendance_total) || 0,
      main: Number(o.attendance_main) || 0,
      alt: Number(o.attendance_alt) || 0,
      video: Number(o.attendance_video) || 0,
      absent: Number(o.attendance_absent) || 0,
      rate: Number(o.attendance_rate) || 0,
      reasons: reasons && typeof reasons === 'object' ? reasons : {},
      recent: recent,
      from: cellText_(o.attendance_from),
      to: cellText_(o.attendance_to)
    }
  };
}

function readArchives_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(SHEET_ARCHIVES);
  if (!sh) return [];   /* 아카이브 시트가 아직 없는 기존 스프레드시트와도 호환 */
  var t = readObjects_(SHEET_ARCHIVES, ARCHIVE_HEADERS);
  var out = [];
  t.rows.forEach(function (o) {
    var a = normalizeArchiveRow_(o);
    if (a.id || a.student_id) out.push(a);
  });
  out.sort(function (a, b) { return String(b.archived_at).localeCompare(String(a.archived_at)); });
  return out;
}

function deleteArchivesForStudent_(studentId) {
  var sh = getSpreadsheet_().getSheetByName(SHEET_ARCHIVES);
  if (!sh) return;
  var t = readObjects_(SHEET_ARCHIVES, ARCHIVE_HEADERS);
  for (var i = t.rows.length - 1; i >= 0; i--) {
    if (String(t.rows[i].student_id || '').trim() === studentId) sh.deleteRow(t.rows[i]._row);
  }
}

/* 시트에 없는 헤더는 끝에 새 열로 추가 (기존 스프레드시트 호환) */
function ensureColumn_(sheetName, headerName) {
  var sh = getSpreadsheet_().getSheetByName(sheetName);
  if (!sh) fail_('sheet_missing', "'" + sheetName + "' 시트가 없습니다. setupDemoSheets()를 먼저 실행해 주세요.");
  var head = headerMap_(sh);
  var idx = head.indexOf(headerName);
  if (idx >= 0) return idx + 1;
  var col = head.length + 1;
  sh.getRange(1, col).setValue(headerName);
  try { sh.getRange(1, col).setFontWeight('bold'); } catch (e) {}
  return col;
}

/* 시트가 없으면 헤더와 함께 새로 만든다 (기존 스프레드시트 호환) */
function ensureSheet_(sheetName, headers) {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(sheetName);
  if (!sh) {
    sh = ss.insertSheet(sheetName);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    try { sh.getRange(1, 1, 1, headers.length).setFontWeight('bold'); } catch (e) {}
    try { sh.getRange(1, 1, 1, headers.length).setBackground('#1e3a8a'); } catch (e) {}
    try { sh.getRange(1, 1, 1, headers.length).setFontColor('#ffffff'); } catch (e) {}
    try { sh.setFrozenRows(1); } catch (e) {}
  }
  return sh;
}

function deleteAttendanceForStudent_(studentId) {
  var sh = getSpreadsheet_().getSheetByName(SHEET_ATTENDANCE);
  if (!sh) return;
  var rows = readAttendanceRaw_();
  for (var i = rows.length - 1; i >= 0; i--) {
    if (rows[i].student_id === studentId) sh.deleteRow(rows[i]._row);
  }
}

function deleteDuesForStudent_(studentId) {
  var sh = getSpreadsheet_().getSheetByName(SHEET_DUES);
  if (!sh) return;
  var rows = readDues_();
  for (var i = rows.length - 1; i >= 0; i--) {
    if (rows[i].student_id === studentId) sh.deleteRow(rows[i]._row);
  }
}

/* ---------- 공개 형태(권한 통과 후) ---------- */
function publicStaff_(s) {
  return {
    id: s.id, name: s.name, role: s.role, grade: s.grade || '', department: s.department || '', sort: s.sort || 0,
    can_manage_rooms: s.role === '서무' || s.can_manage_rooms === true,
    can_manage_culture: s.role === '서무' || s.can_manage_culture === true
  };
}

function publicStudent_(s) {
  var out = {
    id: s.id, name: s.name, grade: s.grade, department: s.department,
    birthdate: s.birthdate || '', club: s.club || '',
    photo_url: s.photo_url || '', updated_at: s.updated_at || ''
  };
  SCORE_KEYS.forEach(function (k) { out[k] = toScore_(s[k]); });
  return out;
}

/* =========================================================
 *  5. 권한 규칙 (서버 재검증)
 * ========================================================= */
function isManagerRole_(role) { return MANAGER_ROLES.indexOf(role) >= 0; }

function canView_(staff, s) {
  if (!staff || !s) return false;
  if (isManagerRole_(staff.role)) return true;              /* 부장·총무·서무·과장(교육/심방/문화포함): 전체 */
  if (staff.role === '주교사') return !!staff.grade && s.grade === staff.grade;          /* 자기 학년만 */
  if (staff.role === '교사') return teacherScopeMatches_(staff, s.grade, s.department); /* 자기 학년+부서(학년 미배정 레거시는 부서만) */
  return false;
}

function canEdit_(staff, s) { return canView_(staff, s); }
function canDelete_(staff) { return !!staff && isManagerRole_(staff.role); } /* 삭제는 과장 이상·서무 */
function isAdmin_(staff) { return !!staff && staff.role === '서무'; }
function canManageRooms_(staff) { return !!staff && (staff.role === '서무' || staff.can_manage_rooms === true); }
function canManageCulture_(staff) { return !!staff && (staff.role === '서무' || staff.can_manage_culture === true); }

function sortStaffPublic_(a, b) {
  return (ROLE_ORDER[a.role] || 9) - (ROLE_ORDER[b.role] || 9) || (Number(a.sort) || 0) - (Number(b.sort) || 0) || String(a.name).localeCompare(String(b.name), 'ko');
}

/* =========================================================
 *  5-1. 회비 · 교사 캘린더 · 룸 · 문화부 협조 읽기/공개 형태
 * ========================================================= */
function readDues_() {
  ensureSheet_(SHEET_DUES, DUES_HEADERS);
  var t = readObjects_(SHEET_DUES, DUES_HEADERS);
  var out = [];
  t.rows.forEach(function (o) {
    var r = {
      _row: o._row,
      id: String(o.id || '').trim(),
      student_id: String(o.student_id || '').trim(),
      month: cellText_(o.month),
      amount: Number(o.amount) || 0,
      status: String(o.status || '').trim(),
      paid_date: cellText_(o.paid_date),
      memo: String(o.memo || '').trim(),
      updated_by: String(o.updated_by || '').trim(),
      updated_at: dateTimeText_(o.updated_at)
    };
    if (r.id || r.student_id || r.month) out.push(r);
  });
  return out;
}
function publicDues_(r) {
  return { id: r.id, student_id: r.student_id, month: r.month, amount: Number(r.amount) || 0, status: r.status, paid_date: r.paid_date || '', memo: r.memo || '', updated_by: r.updated_by || '', updated_at: r.updated_at || '' };
}

function splitCsv_(v) {
  return String(v === null || v === undefined ? '' : v).split(',').map(function (x) { return x.trim(); }).filter(function (x) { return x !== ''; });
}
function readCalendar_() {
  ensureSheet_(SHEET_CALENDAR, CALENDAR_HEADERS);
  var t = readObjects_(SHEET_CALENDAR, CALENDAR_HEADERS);
  var out = [];
  t.rows.forEach(function (o) {
    var ev = {
      _row: o._row,
      id: String(o.id || '').trim(),
      teacher_id: String(o.teacher_id || '').trim(),
      teacher_name: String(o.teacher_name || '').trim(),
      date: cellText_(o.date),
      start_time: cellText_(o.start_time),
      end_time: cellText_(o.end_time),
      type: String(o.type || '').trim(),
      title: String(o.title || '').trim(),
      student_ids: splitCsv_(o.student_ids),
      student_names: splitCsv_(o.student_names),
      memo: String(o.memo || '').trim(),
      status: String(o.status || CAL_STATUS_PLANNED).trim(),
      activity: String(o.activity || '').trim(),
      completed_at: dateTimeText_(o.completed_at),
      updated_by: String(o.updated_by || '').trim(),
      updated_at: dateTimeText_(o.updated_at)
    };
    if (ev.id || ev.teacher_id || ev.date) out.push(ev);
  });
  return out;
}
function publicCalendar_(ev) {
  return {
    id: ev.id, teacher_id: ev.teacher_id, teacher_name: ev.teacher_name,
    date: ev.date, start_time: ev.start_time || '', end_time: ev.end_time || '',
    type: ev.type, title: ev.title,
    student_ids: ev.student_ids || [], student_names: ev.student_names || [],
    memo: ev.memo || '', status: ev.status, activity: ev.activity || '',
    completed_at: ev.completed_at || '', updated_by: ev.updated_by || '', updated_at: ev.updated_at || ''
  };
}
function calendarEventVisibleFor_(me, ev, students, staffList) {
  if (!me || !ev) return false;
  if (isManagerRole_(me.role)) return true;
  if (ev.teacher_id === me.id) return true;
  var ids = Array.isArray(ev.student_ids) ? ev.student_ids : [];
  var byId = {};
  (students || []).forEach(function (s) { byId[s.id] = s; });
  if (me.role === '주교사') {
    if (me.grade && ids.some(function (id) { return byId[id] && byId[id].grade === me.grade; })) return true;
    var teacher = null;
    (staffList || []).forEach(function (x) { if (x.id === ev.teacher_id) teacher = x; });
    if (teacher && teacher.role === '주교사' && teacher.grade === me.grade) return true;
    if (teacher && teacher.role === '교사' && teacher.department) {
      if (teacher.grade && teacher.grade !== me.grade) return false;
      return (students || []).some(function (s) { return s.grade === me.grade && s.department === teacher.department; });
    }
    return false;
  }
  if (me.role === '교사') {
    return !!me.department && ids.some(function (id) { return byId[id] && teacherScopeMatches_(me, byId[id].grade, byId[id].department); });
  }
  return false;
}
function visibleCalendar_(me) {
  var students = readStudents_();
  var staffList = readStaff_();
  return readCalendar_()
    .filter(function (ev) { return calendarEventVisibleFor_(me, ev, students, staffList); })
    .map(publicCalendar_)
    .sort(function (a, b) { return String(a.date + ' ' + (a.start_time || '')).localeCompare(String(b.date + ' ' + (b.start_time || ''))); });
}

function readRooms_() {
  ensureSheet_(SHEET_ROOMS, ROOM_HEADERS);
  var t = readObjects_(SHEET_ROOMS, ROOM_HEADERS);
  var out = [];
  t.rows.forEach(function (o) {
    var r = {
      _row: o._row,
      id: String(o.id || '').trim(),
      name: String(o.name || '').trim(),
      capacity: Number(o.capacity) || 0,
      location: String(o.location || '').trim(),
      memo: String(o.memo || '').trim(),
      active: toBool_(o.active),
      sort: Number(o.sort) || 0,
      updated_at: dateTimeText_(o.updated_at)
    };
    if (r.id || r.name) out.push(r);
  });
  out.sort(function (a, b) { return (Number(a.sort) || 0) - (Number(b.sort) || 0) || String(a.name).localeCompare(String(b.name), 'ko'); });
  return out;
}
function publicRoom_(r) {
  return { id: r.id, name: r.name, capacity: Number(r.capacity) || 0, location: r.location || '', memo: r.memo || '', active: !!r.active, sort: Number(r.sort) || 0, updated_at: r.updated_at || '' };
}

function readRoomBookings_() {
  ensureSheet_(SHEET_ROOM_BOOKINGS, ROOM_BOOKING_HEADERS);
  var t = readObjects_(SHEET_ROOM_BOOKINGS, ROOM_BOOKING_HEADERS);
  var out = [];
  t.rows.forEach(function (o) {
    var b = {
      _row: o._row,
      id: String(o.id || '').trim(),
      room_id: String(o.room_id || '').trim(),
      room_name: String(o.room_name || '').trim(),
      date: cellText_(o.date),
      start_time: cellText_(o.start_time),
      end_time: cellText_(o.end_time),
      purpose: String(o.purpose || '').trim(),
      department: String(o.department || '').trim(),
      applicant_id: String(o.applicant_id || '').trim(),
      applicant_name: String(o.applicant_name || '').trim(),
      memo: String(o.memo || '').trim(),
      status: String(o.status || '대기').trim(),
      reject_reason: String(o.reject_reason || '').trim(),
      reviewed_by: String(o.reviewed_by || '').trim(),
      reviewed_by_role: String(o.reviewed_by_role || '').trim(),
      reviewed_at: dateTimeText_(o.reviewed_at),
      created_at: dateTimeText_(o.created_at),
      updated_at: dateTimeText_(o.updated_at)
    };
    if (b.id || b.room_id || b.purpose) out.push(b);
  });
  out.sort(function (a, b) { return String(a.date + ' ' + a.start_time).localeCompare(String(b.date + ' ' + b.start_time)); });
  return out;
}
function publicRoomBooking_(b) {
  return { id: b.id, room_id: b.room_id, room_name: b.room_name, date: b.date, start_time: b.start_time, end_time: b.end_time, purpose: b.purpose, department: b.department || '', applicant_id: b.applicant_id || '', applicant_name: b.applicant_name || '', memo: b.memo || '', status: b.status, reject_reason: b.reject_reason || '', reviewed_by: b.reviewed_by || '', reviewed_by_role: b.reviewed_by_role || '', reviewed_at: b.reviewed_at || '', created_at: b.created_at || '', updated_at: b.updated_at || '' };
}

function readCultureRequests_() {
  ensureSheet_(SHEET_CULTURE, CULTURE_HEADERS);
  var t = readObjects_(SHEET_CULTURE, CULTURE_HEADERS);
  var out = [];
  t.rows.forEach(function (o) {
    var hist = parseJson_(o.history, []);
    if (!Array.isArray(hist)) hist = [];
    var c = {
      _row: o._row,
      id: String(o.id || '').trim(),
      title: String(o.title || '').trim(),
      desired_datetime: cellText_(o.desired_datetime),
      place: String(o.place || '').trim(),
      content: String(o.content || '').trim(),
      status: String(o.status || '요청').trim(),
      requester_id: String(o.requester_id || '').trim(),
      requester_name: String(o.requester_name || '').trim(),
      history: hist,
      created_at: dateTimeText_(o.created_at),
      updated_by: String(o.updated_by || '').trim(),
      updated_at: dateTimeText_(o.updated_at),
      reviewed_by: String(o.reviewed_by || '').trim(),
      reviewed_by_role: String(o.reviewed_by_role || '').trim(),
      reviewed_status: String(o.reviewed_status || '').trim(),
      reviewed_at: dateTimeText_(o.reviewed_at)
    };
    if (c.id || c.title) out.push(c);
  });
  out.sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); });
  return out;
}
function publicCulture_(c) {
  return { id: c.id, title: c.title, desired_datetime: c.desired_datetime, place: c.place || '', content: c.content, status: c.status, requester_id: c.requester_id, requester_name: c.requester_name, history: c.history || [], created_at: c.created_at || '', updated_by: c.updated_by || '', updated_at: c.updated_at || '', reviewed_by: c.reviewed_by || '', reviewed_by_role: c.reviewed_by_role || '', reviewed_status: c.reviewed_status || '', reviewed_at: c.reviewed_at || '' };
}

function buildData_(me, token) {
  var config = readConfig_();
  var staff = readStaff_().map(publicStaff_).sort(sortStaffPublic_);
  var students = readStudents_()
    .filter(function (s) { return canView_(me, s); })   /* 권한 밖 학생 row는 응답에서 완전히 제외 */
    .map(publicStudent_);
  var visibleStudentIds = {};
  students.forEach(function (s) { visibleStudentIds[s.id] = true; });
  /* 이전 학년 기록 아카이브 — 현재 조회 권한이 있는 학생의 것만 */
  var archives = readArchives_().filter(function (a) { return !!visibleStudentIds[a.student_id]; });
  var out = {
    ok: true,
    token: token,
    me: publicStaff_(me),
    org: config,
    staff: staff,
    students: students,
    attendance: visibleAttendance_(me),
    archives: archives,
    dues: readDues_().filter(function (d) { return !!visibleStudentIds[d.student_id]; }).map(publicDues_),
    teacherCalendar: visibleCalendar_(me),
    rooms: readRooms_().map(publicRoom_),
    roomBookings: readRoomBookings_().map(publicRoomBooking_),
    cultureRequests: readCultureRequests_().map(publicCulture_)
  };
  /* 예약된 조직 배치 목록은 서무에게만 포함 */
  if (isAdmin_(me)) out.scheduledPlacements = readScheduledPlacements_();
  return out;
}

/* =========================================================
 *  6. API 핸들러
 * ========================================================= */
function apiLogin_(body) {
  /* 웹 입구 잠금: 입장 비밀번호를 통과해 발급된 gateToken이 있어야 로그인할 수 있음 */
  verifyGateToken_(body.gateToken);
  var name = String(body.name || '').trim();
  var pin = String(body.pin === null || body.pin === undefined ? '' : body.pin).trim();
  if (!name || !pin) fail_('bad_request', '이름과 PIN을 모두 입력해 주세요.');

  var cache = CacheService.getScriptCache();
  var failKey = 'org_hr_fail_' + Utilities.base64EncodeWebSafe(name).slice(0, 40);
  var failCount = Number(cache.get(failKey) || 0);
  if (failCount >= 5) fail_('too_many_attempts', '로그인 시도가 너무 많습니다. 5분 후 다시 시도해 주세요.');

  var staff = readStaff_();
  var me = null;
  for (var i = 0; i < staff.length; i++) {
    if (staff[i].name === name) { me = staff[i]; break; }
  }
  if (!me || String(me.pin) !== pin) {
    cache.put(failKey, String(failCount + 1), 300);
    fail_('bad_credentials', '이름 또는 PIN이 올바르지 않습니다.');
  }
  cache.remove(failKey);
  /* 예정일이 도래한 조직 배치 예약 자동 실행 (접속 시 안전장치 ①) */
  try { processDuePlacements_(); } catch (e) {}
  var token = signToken_(me);
  return buildData_(me, token);
}

function apiGetData_(body) {
  var me = verifyToken_(body.token);
  /* 예정일이 도래한 조직 배치 예약 자동 실행 (접속 시 안전장치 ①) */
  try { processDuePlacements_(); } catch (e) {}
  return buildData_(me, body.token);
}

function apiSaveStudent_(body) {
  var me = verifyToken_(body.token);
  var input = body.student || {};
  var id = String(input.id || '').trim();

  var existing = null;
  if (id) {
    var all = readStudents_();
    for (var i = 0; i < all.length; i++) { if (all[i].id === id) { existing = all[i]; break; } }
    if (!existing) fail_('not_found', '학생 정보를 찾을 수 없습니다.');
    if (!canEdit_(me, existing)) fail_('forbidden', '이 학생에 대한 접근 권한이 없습니다.');
  }

  var config = readConfig_();
  var data = {
    name: String(input.name || '').trim(),
    grade: String(input.grade || '').trim(),
    department: String(input.department || '').trim(),
    birthdate: String(input.birthdate || '').trim(),
    club: String(input.club || '').trim()
  };
  /* 주교사는 자기 학년, 교사는 자기 학년+부서(학년 미배정 레거시는 부서) 학생만 저장 가능 */
  if (me.role === '주교사') {
    if (!data.grade) data.grade = me.grade;
    if (data.grade !== me.grade) fail_('forbidden', '주교사는 자기 학년 학생만 저장할 수 있습니다.');
  }
  if (me.role === '교사') {
    if (!data.department) data.department = me.department;
    if (data.department !== me.department) fail_('forbidden', '교사는 자기 담당 부서 학생만 저장할 수 있습니다.');
    if (me.grade) {
      if (!data.grade) data.grade = me.grade;
      if (data.grade !== me.grade) fail_('forbidden', '교사는 자기 담당 학년·부서 학생만 저장할 수 있습니다.');
    }
  }
  if (!canEdit_(me, data)) fail_('forbidden', '담당 범위 밖의 학생은 저장할 수 없습니다.');

  if (!data.name) fail_('bad_request', '이름을 입력해 주세요.');
  if (data.name.length > 40) fail_('bad_request', '이름은 40자 이하로 입력해 주세요.');
  if (!data.grade) fail_('bad_request', '학년을 선택해 주세요.');
  if (!data.department) fail_('bad_request', '부서를 선택해 주세요.');
  if (config.grades.indexOf(data.grade) < 0) fail_('bad_request', '등록되지 않은 학년입니다: ' + data.grade);
  /* 학년별 부서: 선택한 학년의 grade_departments에 속한 부서만 허용 (기존 레코드의 레거시 값은 수정 시 보존) */
  if (!deptAllowedForGrade_(config, data.grade, data.department, existing)) fail_('bad_request', '등록되지 않은 부서입니다: ' + data.department);
  if (data.birthdate && !/^\d{4}-\d{2}-\d{2}$/.test(data.birthdate)) fail_('bad_request', '생년월일은 YYYY-MM-DD 형식으로 입력해 주세요.');

  for (var k = 0; k < SCORE_KEYS.length; k++) {
    var key = SCORE_KEYS[k];
    var v = Number(input[key]);
    if (!isFinite(v) || Math.floor(v) !== v || v < 1 || v > 5) fail_('bad_request', '내적·외적 점수는 1~5 사이의 정수여야 합니다.');
    data[key] = v;
  }

  var now = new Date().toISOString();
  if (existing) {
    data.id = existing.id;
    data.photo_url = existing.photo_url;
    data.updated_at = now;
    updateRowObject_(SHEET_STUDENTS, STUDENT_HEADERS, existing._row, data);
    return { ok: true, student: publicStudent_(data) };
  }
  data.id = genId_('S');
  data.photo_url = '';
  data.updated_at = now;
  appendRowObject_(SHEET_STUDENTS, STUDENT_HEADERS, data);
  return { ok: true, student: publicStudent_(data) };
}

function apiDeleteStudent_(body) {
  var me = verifyToken_(body.token);
  if (!canDelete_(me)) fail_('forbidden', '삭제는 과장 이상과 서무만 할 수 있습니다.');
  var id = String(body.id || '').trim();
  var t = readObjects_(SHEET_STUDENTS, STUDENT_HEADERS);
  for (var i = 0; i < t.rows.length; i++) {
    var s = normalizeStudentRow_(t.rows[i]);
    if (s.id === id) {
      if (!canView_(me, s)) fail_('forbidden', '이 학생에 대한 접근 권한이 없습니다.');
      t.sheet.deleteRow(s._row);
      deleteAttendanceForStudent_(s.id);   /* 삭제한 학생의 출결 기록 정리 */
      deleteArchivesForStudent_(s.id);     /* 삭제한 학생의 아카이브 기록 정리 */
      deleteDuesForStudent_(s.id);         /* 삭제한 학생의 회비 기록 정리 */
      return { ok: true, id: id };
    }
  }
  fail_('not_found', '학생 정보를 찾을 수 없습니다.');
}

function apiUploadPhoto_(body) {
  var me = verifyToken_(body.token);
  var id = String(body.id || '').trim();
  var dataUrl = String(body.dataUrl || '');
  var t = readObjects_(SHEET_STUDENTS, STUDENT_HEADERS);
  var target = null;
  for (var i = 0; i < t.rows.length; i++) {
    var s = normalizeStudentRow_(t.rows[i]);
    if (s.id === id) { target = s; break; }
  }
  if (!target) fail_('not_found', '학생 정보를 찾을 수 없습니다.');
  if (!canEdit_(me, target)) fail_('forbidden', '이 학생에 대한 접근 권한이 없습니다.');

  var m = dataUrl.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9\+\/\=]+)$/);
  if (!m) fail_('bad_request', '이미지 데이터가 올바르지 않습니다. (JPEG DataURL 필요)');
  var bytes = Utilities.base64Decode(m[2]);
  if (bytes.length > 3 * 1024 * 1024) fail_('bad_request', '이미지 용량이 너무 큽니다. (최대 3MB)');

  var folder = getPhotoFolder_();
  var mime = m[1] === 'png' ? 'image/png' : (m[1] === 'webp' ? 'image/webp' : 'image/jpeg');
  var ext = m[1] === 'png' ? '.png' : (m[1] === 'webp' ? '.webp' : '.jpg');
  var file = folder.createFile(Utilities.newBlob(bytes, mime, 'student_' + id + '_' + Date.now() + ext));
  try {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (e) { /* 워크스페이스 정책으로 공개 공유가 막힌 경우에도 URL은 반환 */ }
  var url = 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w400';
  setCellValueByHeader_(SHEET_STUDENTS, target._row, 'photo_url', url);
  return { ok: true, id: id, photo_url: url };
}

function getPhotoFolder_() {
  var props = PropertiesService.getScriptProperties();
  var fid = props.getProperty('ORGHR_PHOTO_FOLDER_ID');
  if (fid) {
    try { return DriveApp.getFolderById(fid); } catch (e) {}
  }
  var it = DriveApp.getFoldersByName('org-hr-photos');
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder('org-hr-photos');
  props.setProperty('ORGHR_PHOTO_FOLDER_ID', folder.getId());
  return folder;
}

function apiOrgConfig_(body) {
  var me = verifyToken_(body.token);
  if (!isAdmin_(me)) fail_('forbidden', '학년·부서 관리와 시트 설정은 서무만 할 수 있습니다.');
  var op = String(body.op || '');
  var type = String(body.type || '');
  if (type !== 'grade' && type !== 'department') fail_('bad_request', 'type은 grade 또는 department여야 합니다.');
  var name = String(body.name || '').trim();
  var newName = String(body.newName || '').trim();
  var grade = String(body.grade || '').trim();   /* 부서 요청 시 대상 학년 — 있으면 그 학년에만 적용, 없으면 전체 공통(레거시) */
  if (name.length > 30 || newName.length > 30) fail_('bad_request', '이름은 30자 이하로 입력해 주세요.');
  var config = readConfig_();
  if (type === 'grade') apiOrgConfigGrade_(op, name, newName, config);
  else apiOrgConfigDepartment_(op, name, newName, grade, config);
  return buildData_(me, body.token);
}

/* 학년 추가·이름변경·삭제 — 새 학년에는 기존 학년의 부서 목록을 기본 복사해 붙인다 */
function apiOrgConfigGrade_(op, name, newName, config) {
  var list = config.grades;
  var label = '학년';
  if (op === 'add') {
    if (!name) fail_('bad_request', label + ' 이름을 입력해 주세요.');
    if (list.indexOf(name) >= 0) fail_('duplicate', "'" + name + "' " + label + '은(는) 이미 있습니다.');
    var base = list.length ? gradeDeptList_(config, list[0]).slice() : (config.departments || []).slice();
    var tc = readObjects_(SHEET_CONFIG, CONFIG_HEADERS);
    var maxSort = 0;
    tc.rows.forEach(function (r) {
      if (String(r.type || '').trim().toLowerCase() === 'grade') maxSort = Math.max(maxSort, Number(r.sort) || 0);
    });
    appendRowObject_(SHEET_CONFIG, CONFIG_HEADERS, { type: 'grade', name: name, sort: maxSort + 1, grade: '' });
    if (base.length) writeGradeDeptRows_(name, base);
  } else if (op === 'rename') {
    if (list.indexOf(name) < 0) fail_('not_found', "'" + name + "' " + label + '을(를) 찾을 수 없습니다.');
    if (!newName) fail_('bad_request', '새 이름을 입력해 주세요.');
    if (newName === name) return;
    if (list.indexOf(newName) >= 0) fail_('duplicate', "'" + newName + "' " + label + '은(는) 이미 있습니다.');
    var tr = readObjects_(SHEET_CONFIG, CONFIG_HEADERS);
    for (var i = 0; i < tr.rows.length; i++) {
      var r = tr.rows[i];
      var ty = String(r.type || '').trim().toLowerCase();
      if (ty === 'grade' && String(r.name || '').trim() === name) {
        updateRowObject_(SHEET_CONFIG, CONFIG_HEADERS, r._row, { type: 'grade', name: newName, sort: Number(r.sort) || 0, grade: '' });
      } else if (ty === 'grade_dept' && String(r.grade || '').trim() === name) {
        updateRowObject_(SHEET_CONFIG, CONFIG_HEADERS, r._row, { type: 'grade_dept', name: String(r.name || '').trim(), sort: Number(r.sort) || 0, grade: newName });
      }
    }
    cascadeRename_('grade', name, newName);
  } else if (op === 'delete') {
    if (list.indexOf(name) < 0) fail_('not_found', "'" + name + "' " + label + '을(를) 찾을 수 없습니다.');
    var stCount = 0, sfCount = 0;
    readStudents_().forEach(function (s) { if (s.grade === name) stCount++; });
    readStaff_().forEach(function (staff) { if (staff.grade === name) sfCount++; });
    if (stCount + sfCount > 0) {
      fail_('in_use', "'" + name + "' " + label + '에는 학생 ' + stCount + '명 · 담당 구성원 ' + sfCount + '명이 소속되어 있어 삭제할 수 없습니다. 먼저 소속을 다른 ' + label + '(으)로 옮겨 주세요.');
    }
    var td = readObjects_(SHEET_CONFIG, CONFIG_HEADERS);
    var delRows = [];
    td.rows.forEach(function (rr) {
      var ty = String(rr.type || '').trim().toLowerCase();
      if (ty === 'grade' && String(rr.name || '').trim() === name) delRows.push(rr._row);
      else if (ty === 'grade_dept' && String(rr.grade || '').trim() === name) delRows.push(rr._row);
    });
    delRows.sort(function (a, b) { return b - a; }).forEach(function (rowNum) { td.sheet.deleteRow(rowNum); });
  } else {
    fail_('bad_request', '지원하지 않는 op입니다: ' + op);
  }
}

/* 부서 추가·이름변경·삭제 — grade가 있으면 그 학년의 grade_departments[grade]만 바꾼다.
 * grade가 비어 있으면 기존 호환(전체 공통 부서)으로 모든 학년에 적용한다. */
function apiOrgConfigDepartment_(op, name, newName, grade, config) {
  var label = '부서';
  var scoped = !!grade;
  if (scoped && config.grades.indexOf(grade) < 0) fail_('bad_request', '등록되지 않은 학년입니다: ' + grade);
  var targetGrades = scoped ? [grade] : config.grades.slice();
  var present = targetGrades.filter(function (g) { return gradeDeptList_(config, g).indexOf(name) >= 0; });
  var scopePrefix = scoped ? "'" + grade + "'에 " : '';

  if (op === 'add') {
    if (!name) fail_('bad_request', label + ' 이름을 입력해 주세요.');
    targetGrades.forEach(function (g) {
      if (gradeDeptList_(config, g).indexOf(name) >= 0) fail_('duplicate', scopePrefix + "'" + name + "' " + label + '은(는) 이미 있습니다.');
    });
    targetGrades.forEach(function (g) {
      var list = gradeDeptList_(config, g).slice();
      list.push(name);
      writeGradeDeptRows_(g, list);
    });
  } else if (op === 'rename') {
    if (!present.length) fail_('not_found', scopePrefix + "'" + name + "' " + label + '을(를) 찾을 수 없습니다.');
    if (!newName) fail_('bad_request', '새 이름을 입력해 주세요.');
    if (newName === name) return;
    present.forEach(function (g) {
      if (gradeDeptList_(config, g).indexOf(newName) >= 0) fail_('duplicate', scopePrefix + "'" + newName + "' " + label + '은(는) 이미 있습니다.');
    });
    present.forEach(function (g) {
      var list = gradeDeptList_(config, g).slice().map(function (d) { return d === name ? newName : d; });
      writeGradeDeptRows_(g, list);
    });
    cascadeRename_('department', name, newName, scoped ? grade : '');
  } else if (op === 'delete') {
    if (!present.length) fail_('not_found', scopePrefix + "'" + name + "' " + label + '을(를) 찾을 수 없습니다.');
    var stCount = 0, sfCount = 0;
    readStudents_().forEach(function (s) { if (s.department === name && (!scoped || s.grade === grade)) stCount++; });
    readStaff_().forEach(function (staff) { if (staff.department === name && (!scoped || staff.grade === grade)) sfCount++; });
    if (stCount + sfCount > 0) {
      fail_('in_use', scopePrefix + "'" + name + "' " + label + '에는 학생 ' + stCount + '명 · 담당 구성원 ' + sfCount + '명이 소속되어 있어 삭제할 수 없습니다. 먼저 소속을 다른 ' + label + '(으)로 옮겨 주세요.');
    }
    targetGrades.forEach(function (g) {
      var list = gradeDeptList_(config, g).slice().filter(function (d) { return d !== name; });
      writeGradeDeptRows_(g, list);
    });
  } else {
    fail_('bad_request', '지원하지 않는 op입니다: ' + op);
  }
}

/* 학년·부서 이름 변경 연쇄 반영. gradeScope가 있으면(학년별 부서 이름변경) 그 학년 소속 행만 바꾼다. */
function cascadeRename_(type, oldName, newName, gradeScope) {
  var field = type === 'grade' ? 'grade' : 'department';
  var scope = (type === 'department' && gradeScope) ? String(gradeScope).trim() : '';
  var match = function (row) {
    if (String(row[field] || '').trim() !== oldName) return false;
    if (scope && String(row.grade || '').trim() !== scope) return false;
    return true;
  };
  var ts = readObjects_(SHEET_STUDENTS, STUDENT_HEADERS);
  var colS = ts.headers.indexOf(field) + 1;
  if (colS > 0) {
    for (var i = 0; i < ts.rows.length; i++) {
      if (match(ts.rows[i])) ts.sheet.getRange(ts.rows[i]._row, colS).setValue(newName);
    }
  }
  var tm = readObjects_(SHEET_STAFF, STAFF_HEADERS);
  var colM = tm.headers.indexOf(field) + 1;
  if (colM > 0) {
    for (var j = 0; j < tm.rows.length; j++) {
      if (match(tm.rows[j])) tm.sheet.getRange(tm.rows[j]._row, colM).setValue(newName);
    }
  }
  /* 출결 시트의 학년·부서 스냅샷도 함께 반영 (시트가 없으면 건너뜀) */
  try {
    var shA = getSpreadsheet_().getSheetByName(SHEET_ATTENDANCE);
    if (shA) {
      var ta = readObjects_(SHEET_ATTENDANCE, ATTENDANCE_HEADERS);
      var colA = ta.headers.indexOf(field) + 1;
      if (colA > 0) {
        for (var k = 0; k < ta.rows.length; k++) {
          if (match(ta.rows[k])) ta.sheet.getRange(ta.rows[k]._row, colA).setValue(newName);
        }
      }
    }
  } catch (e) {}
}

/* =========================================================
 *  5-1. 서무 전용 — 학생 일괄 학년 진급 · 조직 배치 · 학기 중 이동
 *      batchAssignStudents(token, {
 *        studentIds, targetGrade, targetDepartment,
 *        mode: 'promote' | 'transfer',     // 기본 promote (새 학년 진급)
 *        archiveRecords,                   // promote: 이전 학년 기록 아카이브 후 새 학년으로 시작
 *        resetScores,                      // promote+archive: 새 학년 내·외적 14개 점수 초기화 (기본 ON · 3점)
 *        syncAttendance,                   // promote+archive OFF일 때만: 기존 출결 학년·부서도 함께 변경
 *        effectiveDate                     // transfer: 적용 기준일 YYYY-MM-DD
 *      })
 *      - 서무(isAdmin_)만 호출 가능 (교사·주교사·과장 등은 forbidden)
 *      - promote  : archiveRecords=true이면 이전 학년 스냅샷을 archives에 남기고 기존 출결 행을
 *                   archived=true로 분리해 새 학년 출석률을 0부터 시작
 *      - transfer : 적용 기준일 이전 출결은 원래 학년·부서 스냅샷 그대로 보존,
 *                   기준일 이후 출결만 새 학년·부서로 갱신, 점수는 유지, archives에 type='transfer' 1건 기록
 * ========================================================= */
function round2_(n) { return Math.round(Number(n) * 100) / 100; }

function scoreSummaryOf_(s) {
  var scores = {};
  var inSum = 0, exSum = 0, inN = 0, exN = 0;
  SCORE_KEYS.forEach(function (k) {
    var v = toScore_(s[k]);
    scores[k] = v;
    if (k.indexOf('in_') === 0) { inSum += v; inN++; } else { exSum += v; exN++; }
  });
  var inAvg = inN ? inSum / inN : 0;
  var exAvg = exN ? exSum / exN : 0;
  return { scores: scores, internal_avg: round2_(inAvg), external_avg: round2_(exAvg), total_avg: round2_((inAvg + exAvg) / 2) };
}

function attSummaryOf_(records) {
  var counts = {}; ATT_STATUSES.forEach(function (st) { counts[st] = 0; });
  var reasons = {}; ATT_REASONS.forEach(function (r) { reasons[r] = 0; });
  var total = 0;
  var dates = [];
  records.forEach(function (r) {
    if (ATT_STATUSES.indexOf(r.status) < 0) return;
    total++;
    counts[r.status]++;
    if (r.status !== ATT_MAIN_STATUS && ATT_REASONS.indexOf(r.reason) >= 0) reasons[r.reason]++;
    if (r.date) dates.push(r.date);
  });
  var sorted = records.slice().sort(function (a, b) { return String(b.date + b.service_type).localeCompare(String(a.date + a.service_type)); });
  var recent = sorted.slice(0, 5).map(function (r) { return { date: r.date, service_type: r.service_type, status: r.status, reason: r.reason || '' }; });
  dates.sort();
  var mainRate = total ? (counts[ATT_MAIN_STATUS] / total) * 100 : 0;
  return {
    total: total,
    main: counts[ATT_MAIN_STATUS],
    alt: counts['당일 회관 교사대체'] + counts['이외 교사 대체'],
    video: counts['영상'],
    absent: counts['결석'],
    rate: Math.round(mainRate * 10) / 10,
    reasons: reasons,
    recent: recent,
    from: dates.length ? dates[0] : '',
    to: dates.length ? dates[dates.length - 1] : ''
  };
}

function ensureArchivesSheet_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(SHEET_ARCHIVES);
  if (!sh) {
    sh = ss.insertSheet(SHEET_ARCHIVES);
    sh.getRange(1, 1, 1, ARCHIVE_HEADERS.length).setValues([ARCHIVE_HEADERS]);
    try { sh.getRange(1, 1, 1, ARCHIVE_HEADERS.length).setFontWeight('bold'); } catch (e) {}
    try { sh.setFrozenRows(1); } catch (e) {}
  }
  return sh;
}

function archiveRowObject_(a) {
  return {
    id: a.id, type: a.type, kind: a.kind,
    student_id: a.student_id, student_name: a.student_name,
    grade: a.grade, department: a.department,
    next_grade: a.next_grade, next_department: a.next_department,
    effective_date: a.effective_date || '',
    archived_at: a.archived_at, archived_by: a.archived_by,
    scores: JSON.stringify(a.scores),
    internal_avg: a.internal_avg, external_avg: a.external_avg, total_avg: a.total_avg,
    attendance_total: a.attendance.total, attendance_main: a.attendance.main, attendance_alt: a.attendance.alt,
    attendance_video: a.attendance.video, attendance_absent: a.attendance.absent, attendance_rate: a.attendance.rate,
    attendance_reasons: JSON.stringify(a.attendance.reasons),
    attendance_recent: JSON.stringify(a.attendance.recent),
    attendance_from: a.attendance.from, attendance_to: a.attendance.to
  };
}

/* 조직 배치 payload 검증·정규화 (서무 호출 전 공통) */
function placementDeptAllowed_(config, targetGrade, targetDepartment) {
  if (!targetDepartment) return true;
  if (targetGrade) return gradeDeptList_(config, targetGrade).indexOf(targetDepartment) >= 0;
  return ((config && config.departments) || []).indexOf(targetDepartment) >= 0;
}

function normalizePlacementPayload_(p, config) {
  var rawIds = Array.isArray(p.studentIds) ? p.studentIds : [];
  var studentIds = [];
  rawIds.forEach(function (v) {
    var id = String(v === null || v === undefined ? '' : v).trim();
    if (id && studentIds.indexOf(id) < 0) studentIds.push(id);
  });
  if (!studentIds.length) fail_('bad_request', '배치할 학생을 한 명 이상 선택해 주세요.');
  var targetGrade = String(p.targetGrade || '').trim();
  var targetDepartment = String(p.targetDepartment || '').trim();
  if (!targetGrade && !targetDepartment) fail_('bad_request', '변경할 학년 또는 부서를 하나 이상 선택해 주세요.');
  if (targetGrade && config.grades.indexOf(targetGrade) < 0) fail_('bad_request', '등록되지 않은 학년입니다: ' + targetGrade);
  if (targetDepartment && !placementDeptAllowed_(config, targetGrade, targetDepartment)) fail_('bad_request', '등록되지 않은 부서입니다: ' + targetDepartment);
  var mode = String(p.mode || 'promote').trim();
  if (mode !== 'promote' && mode !== 'transfer') fail_('bad_request', '배치 모드는 promote(새 학년 진급) 또는 transfer(학기 중 이동)만 가능합니다.');
  var effectiveDate = '';
  if (mode === 'transfer') {
    effectiveDate = String(p.effectiveDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) fail_('bad_request', '적용 기준일(effectiveDate)은 YYYY-MM-DD 형식으로 입력해 주세요.');
    var dt = new Date(effectiveDate + 'T00:00:00.000Z');
    if (isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== effectiveDate) fail_('bad_request', '적용 기준일이 올바른 날짜가 아닙니다: ' + effectiveDate);
  }
  return {
    studentIds: studentIds,
    targetGrade: targetGrade,
    targetDepartment: targetDepartment,
    mode: mode,
    effectiveDate: effectiveDate,
    archiveRecords: mode === 'promote' ? (p.archiveRecords === true) : false,
    syncAttendance: p.syncAttendance === true,
    resetScores: p.resetScores !== false   /* 기본 ON (3점 초기화) */
  };
}

/* 배치 실행 코어 — 아카이브 스냅샷 · students 갱신 · attendance 처리 (검증은 호출자가 완료한 상태)
 * me 는 archived_by 표기용 (예약 자동 실행 시 created_by 이름 사용) */
function applyPlacementCore_(me, opt) {
  var studentIds = opt.studentIds;
  var targetGrade = opt.targetGrade;
  var targetDepartment = opt.targetDepartment;
  var mode = opt.mode;
  var effectiveDate = opt.effectiveDate || '';
  var archiveRecords = opt.archiveRecords === true;
  var syncAttendance = opt.syncAttendance === true;
  var resetScores = opt.resetScores !== false;
  var ts = readObjects_(SHEET_STUDENTS, STUDENT_HEADERS);
  var byId = {};
  ts.rows.forEach(function (o) { byId[String(o.id || '').trim()] = o; });
  var missing = [];
  studentIds.forEach(function (id) { if (!byId[id]) missing.push(id); });
  if (missing.length) fail_('not_found', '학생 정보를 찾을 수 없습니다: ' + missing.join(', '));

  var colGrade = ts.headers.indexOf('grade') + 1;
  var colDept = ts.headers.indexOf('department') + 1;
  var colUpd = ts.headers.indexOf('updated_at') + 1;
  if (colGrade <= 0 || colDept <= 0) fail_('sheet_missing', "'students' 시트에 grade/department 열이 없습니다.");

  var now = new Date().toISOString();
  var archivedCount = 0, attendanceArchived = 0, attendanceUpdated = 0, scoresReset = 0;
  var colArch = 0;
  if (mode === 'transfer') ensureArchivesSheet_();
  if (mode === 'promote' && archiveRecords) {
    ensureArchivesSheet_();
    colArch = ensureColumn_(SHEET_ATTENDANCE, 'archived');   /* 기존 스프레드시트에는 archived 열을 자동 추가 */
  }

  /* 1) 아카이브 스냅샷 생성 (변경 전 직전 소속·점수·출결 기준) */
  var preAttendance = readAttendanceRaw_();
  studentIds.forEach(function (id) {
    var s = normalizeStudentRow_(byId[id]);
    var nextGrade = targetGrade || s.grade;
    var nextDept = targetDepartment || s.department;
    var activeRecs = preAttendance.filter(function (r) { return r.student_id === id && !r.archived; });
    var sum, att, kind, efd;
    if (mode === 'transfer') {
      sum = scoreSummaryOf_(s);
      att = attSummaryOf_(activeRecs);
      kind = '중간이동'; efd = effectiveDate;
    } else if (archiveRecords) {
      sum = scoreSummaryOf_(s);
      att = attSummaryOf_(activeRecs);
      kind = '진급'; efd = '';
    } else {
      return;
    }
    appendRowObject_(SHEET_ARCHIVES, ARCHIVE_HEADERS, archiveRowObject_({
      id: genId_('AR'), type: mode === 'transfer' ? 'transfer' : 'promotion', kind: kind,
      student_id: s.id, student_name: s.name,
      grade: s.grade, department: s.department,
      next_grade: nextGrade, next_department: nextDept,
      effective_date: efd,
      archived_at: now, archived_by: (me && me.name) || '예약 자동 실행',
      scores: sum.scores, internal_avg: sum.internal_avg, external_avg: sum.external_avg, total_avg: sum.total_avg,
      attendance: att
    }));
    archivedCount++;
  });

  /* 2) students 시트 — 학년·부서·수정시각 (진급 아카이브 시 점수 초기화) */
  studentIds.forEach(function (id) {
    var rowNo = byId[id]._row;
    if (targetGrade) ts.sheet.getRange(rowNo, colGrade).setValue(targetGrade);
    if (targetDepartment) ts.sheet.getRange(rowNo, colDept).setValue(targetDepartment);
    if (mode === 'promote' && archiveRecords && resetScores) {
      SCORE_KEYS.forEach(function (k) {
        var c = ts.headers.indexOf(k) + 1;
        if (c > 0) ts.sheet.getRange(rowNo, c).setValue(SCORE_RESET_DEFAULT);
      });
      scoresReset++;
    }
    if (colUpd > 0) {
      var rg = ts.sheet.getRange(rowNo, colUpd);
      try { rg.setNumberFormat('@'); } catch (e) {}
      rg.setValue(now);
    }
  });

  /* 3) attendance 시트 — 모드별 처리 */
  var shA = getSpreadsheet_().getSheetByName(SHEET_ATTENDANCE);
  if (shA) {
    var ta = readObjects_(SHEET_ATTENDANCE, ATTENDANCE_HEADERS.concat(['archived']));
    var colAG = ta.headers.indexOf('grade') + 1;
    var colAD = ta.headers.indexOf('department') + 1;
    ta.rows.forEach(function (r) {
      if (studentIds.indexOf(String(r.student_id || '').trim()) < 0) return;
      if (toBool_(r.archived)) return;   /* 이미 아카이브된 이전 학년 행은 건드리지 않음 */
      var recDate = cellText_(r.date);
      if (mode === 'transfer') {
        if (recDate < effectiveDate) return;   /* 기준일 이전 출결은 원래 학년·부서 스냅샷 그대로 보존 */
        var ch = false;
        if (targetGrade && colAG > 0) { ta.sheet.getRange(r._row, colAG).setValue(targetGrade); ch = true; }
        if (targetDepartment && colAD > 0) { ta.sheet.getRange(r._row, colAD).setValue(targetDepartment); ch = true; }
        if (ch) attendanceUpdated++;
      } else if (archiveRecords) {
        /* 이전 학년 아카이브 후 새 학년 시작 — 기존 출결은 archived=true로 분리해 현재 출석률에서 제외 */
        if (colArch > 0) { ta.sheet.getRange(r._row, colArch).setValue(true); attendanceArchived++; }
      } else if (syncAttendance) {
        var ch2 = false;
        if (targetGrade && colAG > 0) { ta.sheet.getRange(r._row, colAG).setValue(targetGrade); ch2 = true; }
        if (targetDepartment && colAD > 0) { ta.sheet.getRange(r._row, colAD).setValue(targetDepartment); ch2 = true; }
        if (ch2) attendanceUpdated++;
      }
    });
  }

  return {
    updatedCount: studentIds.length, attendanceUpdated: attendanceUpdated, attendanceArchived: attendanceArchived,
    archivedCount: archivedCount, scoresReset: scoresReset, mode: mode, effectiveDate: effectiveDate,
    archiveRecords: archiveRecords, syncAttendance: syncAttendance,
    targetGrade: targetGrade, targetDepartment: targetDepartment
  };
}

function apiBatchAssignStudents_(body) {
  var me = verifyToken_(body.token);
  if (!isAdmin_(me)) fail_('forbidden', '학생 일괄 학년·부서 배치는 서무만 할 수 있습니다.');
  var p = (body && body.payload && typeof body.payload === 'object') ? body.payload : (body || {});
  var opt = normalizePlacementPayload_(p, readConfig_());
  /* 대상 학생 존재 확인 */
  var all = readStudents_();
  var have = {};
  all.forEach(function (s) { have[s.id] = true; });
  var missing = opt.studentIds.filter(function (id) { return !have[id]; });
  if (missing.length) fail_('not_found', '학생 정보를 찾을 수 없습니다: ' + missing.join(', '));

  var counts = applyPlacementCore_(me, opt);
  var result = buildData_(me, body.token);
  Object.keys(counts).forEach(function (k) { result[k] = counts[k]; });
  return result;
}

/* =========================================================
 *  5-2. 조직 배치 예약 (scheduled_placements) — 서무 전용
 *      - schedulePlacement / cancelScheduledPlacement
 *      - 예정일(effective_date) <= 오늘(KST) 이 되면 login / getData 시 자동 실행
 *      - runScheduledPlacements() : 매일 00:05 자동 트리거용 전역 함수
 * ========================================================= */
function todayKst_() {
  return Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
}

function ensureScheduledSheet_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(SHEET_SCHEDULED);
  if (!sh) {
    sh = ss.insertSheet(SHEET_SCHEDULED);
    sh.getRange(1, 1, 1, SCHEDULE_HEADERS.length).setValues([SCHEDULE_HEADERS]);
    try { sh.getRange(1, 1, 1, SCHEDULE_HEADERS.length).setFontWeight('bold'); } catch (e) {}
    try { sh.setFrozenRows(1); } catch (e) {}
  }
  return sh;
}

function readScheduledPlacements_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(SHEET_SCHEDULED);
  if (!sh) return [];   /* 예약 시트가 아직 없는 기존 스프레드시트와도 호환 */
  var t = readObjects_(SHEET_SCHEDULED, SCHEDULE_HEADERS);
  var out = [];
  t.rows.forEach(function (o) {
    var ids = parseJson_(o.student_ids, []);
    var names = parseJson_(o.student_names, []);
    var item = {
      id: String(o.id || '').trim(),
      status: String(o.status || 'pending').trim(),
      mode: String(o.mode || 'promote').trim(),
      effective_date: cellText_(o.effective_date),
      student_ids: Array.isArray(ids) ? ids.map(function (x) { return String(x); }) : [],
      student_names: Array.isArray(names) ? names.map(function (x) { return String(x); }) : [],
      target_grade: String(o.target_grade || '').trim(),
      target_department: String(o.target_department || '').trim(),
      archive_records: toBool_(o.archive_records),
      reset_scores: toBool_(o.reset_scores),
      sync_attendance: toBool_(o.sync_attendance),
      created_at: dateTimeText_(o.created_at),
      created_by: String(o.created_by || '').trim(),
      executed_at: dateTimeText_(o.executed_at),
      executed_by: String(o.executed_by || '').trim(),
      result_summary: String(o.result_summary || '').trim()
    };
    if (item.id) out.push(item);
  });
  out.sort(function (a, b) { return String(a.effective_date).localeCompare(String(b.effective_date)) || String(a.created_at).localeCompare(String(b.created_at)); });
  return out;
}

function updateScheduledRow_(id, patch) {
  var t = readObjects_(SHEET_SCHEDULED, SCHEDULE_HEADERS);
  for (var i = 0; i < t.rows.length; i++) {
    if (String(t.rows[i].id || '').trim() !== id) continue;
    var rowNo = t.rows[i]._row;
    Object.keys(patch).forEach(function (k) {
      var c = t.headers.indexOf(k) + 1;
      if (c > 0) t.sheet.getRange(rowNo, c).setValue(patch[k]);
    });
    return true;
  }
  return false;
}

function apiSchedulePlacement_(body) {
  var me = verifyToken_(body.token);
  if (!isAdmin_(me)) fail_('forbidden', '조직 배치 예약은 서무만 할 수 있습니다.');
  var p = (body && body.payload && typeof body.payload === 'object') ? body.payload : (body || {});
  var opt = normalizePlacementPayload_(p, readConfig_());
  if (opt.mode === 'transfer') {
    /* transfer는 기준일이 필수 (normalizePlacementPayload_에서 검사) */
  } else if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.effectiveDate || '').trim())) {
    fail_('bad_request', '예약일(effectiveDate)은 YYYY-MM-DD 형식으로 입력해 주세요.');
  } else {
    var dt = new Date(String(p.effectiveDate).trim() + 'T00:00:00.000Z');
    if (isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== String(p.effectiveDate).trim()) fail_('bad_request', '예약일이 올바른 날짜가 아닙니다: ' + p.effectiveDate);
    opt.effectiveDate = String(p.effectiveDate).trim();
  }
  var all = readStudents_();
  var byId = {};
  all.forEach(function (s) { byId[s.id] = s; });
  var missing = opt.studentIds.filter(function (id) { return !byId[id]; });
  if (missing.length) fail_('not_found', '학생 정보를 찾을 수 없습니다: ' + missing.join(', '));

  ensureScheduledSheet_();
  var now = new Date().toISOString();
  var sid = genId_('SP');
  appendRowObject_(SHEET_SCHEDULED, SCHEDULE_HEADERS, {
    id: sid,
    status: 'pending',
    mode: opt.mode,
    effective_date: opt.effectiveDate,
    student_ids: JSON.stringify(opt.studentIds),
    student_names: JSON.stringify(opt.studentIds.map(function (id) { return byId[id].name; })),
    target_grade: opt.targetGrade,
    target_department: opt.targetDepartment,
    archive_records: opt.archiveRecords ? 'true' : 'false',
    reset_scores: opt.resetScores ? 'true' : 'false',
    sync_attendance: opt.syncAttendance ? 'true' : 'false',
    created_at: now, created_by: me.name,
    executed_at: '', executed_by: '', result_summary: ''
  });
  var result = buildData_(me, body.token);
  result.scheduledPlacementId = sid;
  return result;
}

function apiCancelScheduledPlacement_(body) {
  var me = verifyToken_(body.token);
  if (!isAdmin_(me)) fail_('forbidden', '조직 배치 예약 취소는 서무만 할 수 있습니다.');
  var id = String(body.id || '').trim();
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(SHEET_SCHEDULED);
  if (!sh) fail_('not_found', '예약을 찾을 수 없습니다.');
  var t = readObjects_(SHEET_SCHEDULED, SCHEDULE_HEADERS);
  for (var i = 0; i < t.rows.length; i++) {
    if (String(t.rows[i].id || '').trim() !== id) continue;
    if (String(t.rows[i].status || '').trim() !== 'pending') fail_('bad_request', '대기 중인 예약만 취소할 수 있습니다.');
    t.sheet.deleteRow(t.rows[i]._row);
    return buildData_(me, body.token);
  }
  fail_('not_found', '예약을 찾을 수 없습니다.');
}

/* 예약을 예정일을 기다리지 않고 지금 바로 실행 (서무 전용) → completed로 이동 */
function apiRunScheduledPlacement_(body) {
  var me = verifyToken_(body.token);
  if (!isAdmin_(me)) fail_('forbidden', '조직 배치 예약 실행은 서무만 할 수 있습니다.');
  var id = String(body.id || '').trim();
  var ss = getSpreadsheet_();
  if (!ss.getSheetByName(SHEET_SCHEDULED)) fail_('not_found', '예약을 찾을 수 없습니다.');
  var list = readScheduledPlacements_();
  var item = null;
  for (var i = 0; i < list.length; i++) { if (list[i].id === id) { item = list[i]; break; } }
  if (!item) fail_('not_found', '예약을 찾을 수 없습니다.');
  if (item.status !== 'pending') fail_('bad_request', '대기 중인 예약만 실행할 수 있습니다.');
  var all = readStudents_();
  var have = {};
  all.forEach(function (s) { have[s.id] = true; });
  var ids = item.student_ids.filter(function (x) { return !!have[x]; });
  if (!ids.length) fail_('not_found', '예약 대상 학생이 남아 있지 않습니다.');
  var config = readConfig_();
  if (item.target_grade && config.grades.indexOf(item.target_grade) < 0) fail_('bad_request', '등록되지 않은 학년입니다: ' + item.target_grade);
  if (item.target_department && !placementDeptAllowed_(config, item.target_grade || '', item.target_department)) fail_('bad_request', '등록되지 않은 부서입니다: ' + item.target_department);
  var counts = applyPlacementCore_(me, {
    studentIds: ids, targetGrade: item.target_grade, targetDepartment: item.target_department,
    mode: item.mode === 'transfer' ? 'transfer' : 'promote', effectiveDate: item.effective_date,
    archiveRecords: item.mode === 'promote' ? item.archive_records === true : false,
    syncAttendance: item.sync_attendance === true, resetScores: item.reset_scores !== false
  });
  var now = new Date().toISOString();
  var summary = '학생 ' + counts.updatedCount + '명 배치'
    + (counts.archivedCount ? ' · 아카이브 ' + counts.archivedCount + '건' : '')
    + (counts.attendanceArchived ? ' · 기존 출결 분리 ' + counts.attendanceArchived + '건' : '')
    + (counts.attendanceUpdated ? ' · 출결 갱신 ' + counts.attendanceUpdated + '건' : '')
    + (counts.scoresReset ? ' · 점수 초기화 ' + counts.scoresReset + '명' : '');
  updateScheduledRow_(id, { status: 'completed', executed_at: now, executed_by: me.name + ' (즉시 실행)', result_summary: summary });
  var result = buildData_(me, body.token);
  Object.keys(counts).forEach(function (k) { result[k] = counts[k]; });
  return result;
}

/* 예정일이 도래한 pending 예약을 자동 실행하고 completed로 갱신한다.
 * login / getData 등 데이터를 불러올 때마다 호출되며, runScheduledPlacements() 트리거에서도 호출된다. */
function processDuePlacements_() {
  var ss;
  try { ss = getSpreadsheet_(); } catch (e) { return 0; }
  if (!ss.getSheetByName(SHEET_SCHEDULED)) return 0;
  var list = readScheduledPlacements_();
  if (!list.length) return 0;
  var today = todayKst_();
  var config = readConfig_();
  var processed = 0;
  list.forEach(function (item) {
    if (item.status !== 'pending') return;
    if (String(item.effective_date) > today) return;
    var now = new Date().toISOString();
    try {
      var studentsNow = readStudents_();
      var byId = {};
      studentsNow.forEach(function (s) { byId[s.id] = s; });
      var ids = item.student_ids.filter(function (id) { return !!byId[id]; });
      if (!ids.length) {
        updateScheduledRow_(item.id, { status: 'completed', executed_at: now, executed_by: '자동 실행', result_summary: '대상 학생 없음 (건너뜀)' });
        processed++;
        return;
      }
      if (item.target_grade && config.grades.indexOf(item.target_grade) < 0) fail_('bad_request', '등록되지 않은 학년입니다: ' + item.target_grade);
      if (item.target_department && !placementDeptAllowed_(config, item.target_grade || '', item.target_department)) fail_('bad_request', '등록되지 않은 부서입니다: ' + item.target_department);
      var counts = applyPlacementCore_({ name: item.created_by || '예약 자동 실행' }, {
        studentIds: ids,
        targetGrade: item.target_grade,
        targetDepartment: item.target_department,
        mode: item.mode === 'transfer' ? 'transfer' : 'promote',
        effectiveDate: item.effective_date,
        archiveRecords: item.mode === 'promote' ? item.archive_records === true : false,
        syncAttendance: item.sync_attendance === true,
        resetScores: item.reset_scores !== false
      });
      var summary = '학생 ' + counts.updatedCount + '명 배치'
        + (counts.archivedCount ? ' · 아카이브 ' + counts.archivedCount + '건' : '')
        + (counts.attendanceArchived ? ' · 기존 출결 분리 ' + counts.attendanceArchived + '건' : '')
        + (counts.attendanceUpdated ? ' · 출결 갱신 ' + counts.attendanceUpdated + '건' : '')
        + (counts.scoresReset ? ' · 점수 초기화 ' + counts.scoresReset + '명' : '');
      updateScheduledRow_(item.id, { status: 'completed', executed_at: now, executed_by: '자동 실행', result_summary: summary });
      processed++;
    } catch (err) {
      updateScheduledRow_(item.id, { status: 'completed', executed_at: now, executed_by: '자동 실행', result_summary: '실패: ' + ((err && err.message) || String(err)) });
      processed++;
    }
  });
  return processed;
}

/* Google Apps Script 시간 기반 트리거(매일 00:05 KST) 등록 — 중복 트리거 방지 */
function ensurePlacementTrigger_() {
  try {
    var triggers = ScriptApp.getProjectTriggers();
    for (var i = 0; i < triggers.length; i++) {
      if (String(triggers[i].getHandlerFunction()) === 'runScheduledPlacements') return triggers[i];
    }
    return ScriptApp.newTrigger('runScheduledPlacements').timeBased().atHour(0).nearMinute(5).everyDays(1).inTimezone('Asia/Seoul').create();
  } catch (e) { return null; }
}

/* 매일 새벽 00:05 자동 트리거에서 호출되는 전역 함수 (접속 시 자동 실행의 2중 안전장치) */
function runScheduledPlacements() {
  return processDuePlacements_();
}

function apiSaveStaff_(body) {
  var me = verifyToken_(body.token);
  if (!isAdmin_(me)) fail_('forbidden', '조직 인원 관리는 서무만 할 수 있습니다.');
  var input = body.staff || {};
  var id = String(input.id || '').trim();
  var name = String(input.name || '').trim();
  var role = String(input.role || '').trim();
  var grade = String(input.grade || '').trim();
  var department = String(input.department || '').trim();
  var pinRaw = (input.pin === null || input.pin === undefined) ? '' : String(input.pin).trim();

  if (!name) fail_('bad_request', '이름을 입력해 주세요.');
  if (name.length > 20) fail_('bad_request', '이름은 20자 이하로 입력해 주세요.');
  if (ROLES.indexOf(role) < 0) fail_('bad_request', '직책이 올바르지 않습니다.');

  var staff = readStaff_();
  var existing = null;
  for (var i = 0; i < staff.length; i++) { if (id && staff[i].id === id) { existing = staff[i]; break; } }
  if (id && !existing) fail_('not_found', '구성원을 찾을 수 없습니다.');
  for (var k = 0; k < staff.length; k++) {
    if (staff[k].name === name && (!existing || staff[k].id !== existing.id)) fail_('duplicate', "'" + name + "' 이름은 이미 등록되어 있습니다.");
  }

  var config = readConfig_();
  if (role === '주교사') {
    if (!grade) fail_('bad_request', '주교사는 담당 학년을 선택해 주세요.');
    if (config.grades.indexOf(grade) < 0) fail_('bad_request', '등록되지 않은 학년입니다: ' + grade);
    department = '';
  } else if (role === '교사') {
    if (!department) fail_('bad_request', '교사는 담당 부서를 선택해 주세요.');
    /* 학년을 고른 교사는 그 학년의 grade_departments[grade]에 있는 부서만 선택 가능 (학년 미배정은 전체 합집합) */
    if (!deptAllowedForGrade_(config, grade, department, existing)) fail_('bad_request', '등록되지 않은 부서입니다: ' + department);
    /* 교사의 grade는 담당 학년(선택). 있으면 학년+부서 학생만, 없으면(레거시) 부서 기준으로 열람 */
    if (grade && config.grades.indexOf(grade) < 0) fail_('bad_request', '등록되지 않은 학년입니다: ' + grade);
    if (!grade) grade = '';
  } else {
    grade = '';
    department = '';
  }

  var pin = existing ? existing.pin : '';
  if (pinRaw) {
    if (!/^\d{4,8}$/.test(pinRaw)) fail_('bad_request', 'PIN은 숫자 4~8자리로 입력해 주세요.');
    pin = pinRaw;
  } else if (!existing) {
    fail_('bad_request', 'PIN은 숫자 4~8자리로 입력해 주세요.');
  }

  if (existing && existing.role === '서무' && role !== '서무') {
    var adminCount = 0;
    staff.forEach(function (s) { if (s.role === '서무') adminCount++; });
    if (adminCount <= 1) fail_('last_admin', '서무가 최소 1명은 있어야 합니다. 다른 서무를 먼저 지정해 주세요.');
  }

  var data = {
    name: name, role: role, grade: grade, department: department, pin: pin,
    can_manage_rooms: existing ? (existing.can_manage_rooms ? 1 : 0) : (role === '서무' ? 1 : 0),
    can_manage_culture: existing ? (existing.can_manage_culture ? 1 : 0) : (role === '서무' ? 1 : 0)
  };
  if (existing) {
    data.id = existing.id;
    data.sort = existing.sort;
    updateRowObject_(SHEET_STAFF, STAFF_HEADERS, existing._row, data);
  } else {
    data.id = genId_('M');
    var maxSort = 0;
    staff.forEach(function (s) { maxSort = Math.max(maxSort, Number(s.sort) || 0); });
    data.sort = maxSort + 1;
    appendRowObject_(SHEET_STAFF, STAFF_HEADERS, data);
  }

  /* 본인 계정의 직책을 바꾼 경우 최신 정보로 응답 */
  var fresh = readStaff_();
  var me2 = null;
  for (var m = 0; m < fresh.length; m++) { if (fresh[m].id === me.id) { me2 = fresh[m]; break; } }
  return buildData_(me2 || me, body.token);
}

function apiDeleteStaff_(body) {
  var me = verifyToken_(body.token);
  if (!isAdmin_(me)) fail_('forbidden', '조직 인원 관리는 서무만 할 수 있습니다.');
  var id = String(body.id || '').trim();
  var staff = readStaff_();
  var target = null;
  for (var i = 0; i < staff.length; i++) { if (staff[i].id === id) { target = staff[i]; break; } }
  if (!target) fail_('not_found', '구성원을 찾을 수 없습니다.');
  if (target.id === me.id) fail_('self_delete', '현재 로그인한 본인 계정은 삭제할 수 없습니다.');
  if (target.role === '서무') {
    var adminCount = 0;
    staff.forEach(function (s) { if (s.role === '서무') adminCount++; });
    if (adminCount <= 1) fail_('last_admin', '서무가 최소 1명은 있어야 합니다.');
  }
  var t = readObjects_(SHEET_STAFF, STAFF_HEADERS);
  for (var j = 0; j < t.rows.length; j++) {
    if (String(t.rows[j].id || '').trim() === id) { t.sheet.deleteRow(t.rows[j]._row); break; }
  }
  return buildData_(me, body.token);
}

/* =========================================================
 *  6-1. 출결 (주일·수요예배 · 2026-12부터)
 *      교사는 자기 부서 학생, 주교사는 자기 학년 학생의 출결만 조회·저장 가능
 * ========================================================= */
function apiGetAttendance_(body) {
  var me = verifyToken_(body.token);
  return { ok: true, attendance: visibleAttendance_(me) };
}

function apiSaveAttendance_(body) {
  var me = verifyToken_(body.token);
  var input = body.attendance || {};
  var sid = String(input.student_id || '').trim();
  var students = readStudents_();
  var target = null;
  for (var i = 0; i < students.length; i++) { if (students[i].id === sid) { target = students[i]; break; } }
  if (!target) fail_('not_found', '학생 정보를 찾을 수 없습니다.');
  if (!canEdit_(me, target)) fail_('forbidden', '이 학생의 출결에 대한 접근 권한이 없습니다.');

  var date = String(input.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail_('bad_request', '날짜는 YYYY-MM-DD 형식으로 입력해 주세요.');
  if (date < ATT_START_DATE) fail_('bad_request', '출결 관리는 2026년 12월부터 기록할 수 있습니다.');
  var serviceType = String(input.service_type || '').trim();
  if (ATT_SERVICE_TYPES.indexOf(serviceType) < 0) fail_('bad_request', '예배 구분은 주일 또는 수요만 가능합니다.');
  var status = String(input.status || '').trim();
  if (ATT_STATUSES.indexOf(status) < 0) fail_('bad_request', '출결 상태가 올바르지 않습니다.');
  var reason = String(input.reason || '').trim();
  var memo = String(input.memo || '').trim();
  if (status === ATT_MAIN_STATUS) reason = '';   /* 본예배는 사유 없음 — 클릭 즉시 저장 */
  else if (ATT_REASONS.indexOf(reason) < 0) fail_('bad_request', '사유를 선택해 주세요. (병가·타지·가정행사·유약·학업·장결·선입교)');
  if (memo.length > 200) fail_('bad_request', '메모는 200자 이하로 입력해 주세요.');

  var data = {
    date: date,
    service_type: serviceType,
    student_id: target.id,
    student_name: target.name,
    grade: target.grade,
    department: target.department,
    status: status,
    reason: reason,
    memo: memo,
    recorded_by: me.name,
    updated_at: new Date().toISOString()
  };

  var rows = readAttendanceRaw_();
  var existing = null;
  for (var k = 0; k < rows.length; k++) {
    if (rows[k].archived) continue;   /* 이전 학년 아카이브 행과는 별개로 새 기록 */
    if (rows[k].student_id === target.id && rows[k].date === date && rows[k].service_type === serviceType) { existing = rows[k]; break; }
  }
  if (existing) {
    data.id = existing.id;
    updateRowObject_(SHEET_ATTENDANCE, ATTENDANCE_HEADERS, existing._row, data);
  } else {
    data.id = genId_('A');
    appendRowObject_(SHEET_ATTENDANCE, ATTENDANCE_HEADERS, data);
  }
  return { ok: true, record: publicAttendance_(data), attendance: visibleAttendance_(me) };
}

/* =========================================================
 *  6-2. 회비 관리 (2026-12부터 월 10,000원)
 * ========================================================= */
function isValidMonth_(m) {
  return /^\d{4}-\d{2}$/.test(String(m || '')) && Number(String(m).slice(5, 7)) >= 1 && Number(String(m).slice(5, 7)) <= 12;
}

function apiSaveDues_(body) {
  var me = verifyToken_(body.token);
  var input = body.dues || {};
  var sid = String(input.student_id || '').trim();
  var students = readStudents_();
  var target = null;
  for (var i = 0; i < students.length; i++) { if (students[i].id === sid) { target = students[i]; break; } }
  if (!target) fail_('not_found', '학생 정보를 찾을 수 없습니다.');
  if (!canEdit_(me, target)) fail_('forbidden', '이 학생의 회비에 대한 접근 권한이 없습니다.');
  var month = String(input.month || '').trim();
  if (!isValidMonth_(month)) fail_('bad_request', '월은 YYYY-MM 형식으로 입력해 주세요.');
  if (month < DUES_START_MONTH) fail_('bad_request', '회비 관리는 2026년 12월부터 기록할 수 있습니다.');
  var status = String(input.status || '').trim();
  if (DUES_STATUSES.indexOf(status) < 0) fail_('bad_request', '납부 상태는 완납·미납·면제 중 하나여야 합니다.');
  var hasAmount = input.amount !== undefined && input.amount !== null && input.amount !== '';
  var amount = hasAmount ? Number(input.amount) : DUES_DEFAULT_AMOUNT;
  if (!isFinite(amount) || Math.floor(amount) !== amount || amount < 0 || amount > 100000000) fail_('bad_request', '납부 금액은 0원 이상의 정수로 입력해 주세요.');
  if (status === '면제') amount = 0;
  var paid_date = cellText_(input.paid_date);
  if (paid_date && !/^\d{4}-\d{2}-\d{2}$/.test(paid_date)) fail_('bad_request', '납부일은 YYYY-MM-DD 형식으로 입력해 주세요.');
  var memo = String(input.memo || '').trim();
  if (memo.length > 200) fail_('bad_request', '메모는 200자 이하로 입력해 주세요.');
  var rows = readDues_();
  var existing = null;
  for (var k = 0; k < rows.length; k++) { if (rows[k].student_id === sid && rows[k].month === month) { existing = rows[k]; break; } }
  var now = new Date().toISOString();
  var data = {
    id: existing ? existing.id : genId_('D'), student_id: sid, month: month, amount: amount, status: status,
    paid_date: paid_date, memo: memo, updated_by: me.name, updated_at: now
  };
  if (existing) updateRowObject_(SHEET_DUES, DUES_HEADERS, existing._row, data);
  else appendRowObject_(SHEET_DUES, DUES_HEADERS, data);
  var out = buildData_(me, body.token);
  out.savedDuesId = data.id;
  return out;
}

/* =========================================================
 *  6-3. 교사 캘린더 · 활동 기록 (학생 프로필 활동 이력 자동 저장)
 * ========================================================= */
function apiSaveCalendarEvent_(body) {
  var me = verifyToken_(body.token);
  var input = body.event || {};
  var students = readStudents_();
  var id = String(input.id || '').trim();
  var rows = readCalendar_();
  var existing = null;
  for (var i = 0; i < rows.length; i++) { if (id && rows[i].id === id) { existing = rows[i]; break; } }
  if (id && !existing) fail_('not_found', '일정을 찾을 수 없습니다.');
  if (existing && existing.teacher_id !== me.id) fail_('forbidden', '본인이 등록한 일정만 진행 처리·수정할 수 있습니다.');
  var date = String(input.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail_('bad_request', '날짜는 YYYY-MM-DD 형식으로 입력해 주세요.');
  var type = String(input.type || '').trim();
  if (CAL_TYPES.indexOf(type) < 0) fail_('bad_request', '일정 유형이 올바르지 않습니다.');
  var title = String(input.title || '').trim() || type;
  if (title.length > 60) fail_('bad_request', '제목은 60자 이하로 입력해 주세요.');
  var hhmm = /^([01]\d|2[0-3]):([0-5]\d)$/;
  var start_time = String(input.start_time || '').trim();
  var end_time = String(input.end_time || '').trim();
  if (start_time && !hhmm.test(start_time)) fail_('bad_request', '시작 시간은 HH:MM 형식으로 입력해 주세요.');
  if (end_time && !hhmm.test(end_time)) fail_('bad_request', '종료 시간은 HH:MM 형식으로 입력해 주세요.');
  if (start_time && end_time && end_time <= start_time) fail_('bad_request', '종료 시간은 시작 시간보다 늦어야 합니다.');
  var status = String(input.status || CAL_STATUS_PLANNED).trim();
  if (CAL_STATUSES.indexOf(status) < 0) fail_('bad_request', '진행 상태가 올바르지 않습니다.');
  var activity = String(input.activity || '').trim();
  if (status === CAL_STATUS_DONE && !activity) fail_('bad_request', '진행 완료로 저장하려면 진행한 활동 내용을 입력해 주세요.');
  if (activity.length > 1000) fail_('bad_request', '활동 내용은 1000자 이하로 입력해 주세요.');
  var memo = String(input.memo || '').trim();
  if (memo.length > 300) fail_('bad_request', '메모는 300자 이하로 입력해 주세요.');
  var studentIds = [];
  var studentNames = [];
  if (CAL_STUDENT_TYPES.indexOf(type) >= 0 && Array.isArray(input.student_ids)) {
    input.student_ids.forEach(function (v) {
      var sid = String(v || '').trim();
      if (!sid || studentIds.indexOf(sid) >= 0) return;
      var st = null;
      for (var j = 0; j < students.length; j++) { if (students[j].id === sid) { st = students[j]; break; } }
      if (!st) fail_('not_found', '대상 학생 정보를 찾을 수 없습니다.');
      if (!canView_(me, st)) fail_('forbidden', '담당 범위 밖 학생은 일정에 연결할 수 없습니다.');
      studentIds.push(sid); studentNames.push(st.name);
    });
  }
  var now = new Date().toISOString();
  var completedAt = existing ? (existing.completed_at || '') : '';
  if (status === CAL_STATUS_DONE) { if (!completedAt) completedAt = now; } else completedAt = '';
  var data = {
    id: existing ? existing.id : genId_('T'),
    teacher_id: existing ? existing.teacher_id : me.id,
    teacher_name: existing ? existing.teacher_name : me.name,
    date: date, start_time: start_time, end_time: end_time, type: type, title: title,
    student_ids: studentIds.join(','), student_names: studentNames.join(','),
    memo: memo, status: status, activity: activity, completed_at: completedAt,
    updated_by: me.name, updated_at: now
  };
  if (existing) updateRowObject_(SHEET_CALENDAR, CALENDAR_HEADERS, existing._row, data);
  else appendRowObject_(SHEET_CALENDAR, CALENDAR_HEADERS, data);
  var out = buildData_(me, body.token);
  out.savedEventId = data.id;
  return out;
}

function apiDeleteCalendarEvent_(body) {
  var me = verifyToken_(body.token);
  var id = String(body.id || '').trim();
  var rows = readCalendar_();
  var target = null;
  for (var i = 0; i < rows.length; i++) { if (rows[i].id === id) { target = rows[i]; break; } }
  if (!target) fail_('not_found', '일정을 찾을 수 없습니다.');
  if (target.teacher_id !== me.id) fail_('forbidden', '본인이 등록한 일정만 삭제할 수 있습니다.');
  getSpreadsheet_().getSheetByName(SHEET_CALENDAR).deleteRow(target._row);
  return buildData_(me, body.token);
}

/* =========================================================
 *  6-4. 룸 관리 · 룸 대여 신청 (승인/반려)
 * ========================================================= */
function timeToMin_(t) {
  var m = /^(\d{2}):(\d{2})$/.exec(String(t || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}
/* 룸 대여 시간: 08:00~22:50, 10분 단위만 허용 */
function isValidRoomTime_(v) {
  var s = String(v || '').trim();
  if (!/^([01]\d|2[0-3]):[0-5]0$/.test(s)) return false;
  if (s < '08:00' || s > '22:50') return false;
  return true;
}
function roomBookingConflict_(bookings, roomId, date, start, end, ignoreId) {
  var s = timeToMin_(start), e = timeToMin_(end);
  for (var i = 0; i < bookings.length; i++) {
    var b = bookings[i];
    if (ignoreId && b.id === ignoreId) continue;
    if (b.room_id !== roomId || b.date !== date || b.status === '반려') continue;
    if (timeToMin_(b.start_time) < e && s < timeToMin_(b.end_time)) return b;
  }
  return null;
}

function apiSaveRoom_(body) {
  var me = verifyToken_(body.token);
  if (!canManageRooms_(me)) fail_('forbidden', '룸 관리 권한이 없습니다. 서무 또는 룸 관리 권한자만 룸을 관리할 수 있습니다.');
  var input = body.room || {};
  var id = String(input.id || '').trim();
  var rows = readRooms_();
  var existing = null;
  for (var i = 0; i < rows.length; i++) { if (id && rows[i].id === id) { existing = rows[i]; break; } }
  if (id && !existing) fail_('not_found', '룸 정보를 찾을 수 없습니다.');
  var name = String(input.name || '').trim();
  if (!name) fail_('bad_request', '룸 이름을 입력해 주세요.');
  if (name.length > 40) fail_('bad_request', '룸 이름은 40자 이하로 입력해 주세요.');
  for (var k = 0; k < rows.length; k++) {
    if (rows[k].name === name && (!existing || rows[k].id !== existing.id)) fail_('duplicate', "'" + name + "' 룸은 이미 등록되어 있습니다.");
  }
  var capRaw = input.capacity;
  var cap = Number(capRaw === '' || capRaw === undefined || capRaw === null ? 0 : capRaw);
  if (!isFinite(cap) || Math.floor(cap) !== cap || cap < 0 || cap > 10000) fail_('bad_request', '수용인원은 0 이상의 정수로 입력해 주세요.');
  var location = String(input.location || '').trim();
  var memo = String(input.memo || '').trim();
  if (location.length > 60) fail_('bad_request', '위치/비고는 60자 이하로 입력해 주세요.');
  if (memo.length > 200) fail_('bad_request', '메모는 200자 이하로 입력해 주세요.');
  var active = !(input.active === false || input.active === 'false' || input.active === 0 || input.active === '0');
  var now = new Date().toISOString();
  var sort = existing ? existing.sort : 0;
  if (!existing) { rows.forEach(function (r) { sort = Math.max(sort, Number(r.sort) || 0); }); sort = sort + 1; }
  var data = { id: existing ? existing.id : genId_('R'), name: name, capacity: cap, location: location, memo: memo, active: active, sort: sort, updated_at: now };
  if (existing) updateRowObject_(SHEET_ROOMS, ROOM_HEADERS, existing._row, data);
  else appendRowObject_(SHEET_ROOMS, ROOM_HEADERS, data);
  var out = buildData_(me, body.token);
  out.savedRoomId = data.id;
  return out;
}

function apiDeleteRoom_(body) {
  var me = verifyToken_(body.token);
  if (!canManageRooms_(me)) fail_('forbidden', '룸 관리 권한이 없습니다. 서무 또는 룸 관리 권한자만 룸을 관리할 수 있습니다.');
  var id = String(body.id || '').trim();
  var rows = readRooms_();
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].id === id) {
      getSpreadsheet_().getSheetByName(SHEET_ROOMS).deleteRow(rows[i]._row);
      return buildData_(me, body.token);
    }
  }
  fail_('not_found', '룸 정보를 찾을 수 없습니다.');
}

function apiSaveRoomBooking_(body) {
  var me = verifyToken_(body.token);
  var input = body.booking || {};
  var roomId = String(input.room_id || '').trim();
  var rooms = readRooms_();
  var room = null;
  for (var i = 0; i < rooms.length; i++) { if (rooms[i].id === roomId) { room = rooms[i]; break; } }
  if (!room) fail_('not_found', '선택한 룸을 찾을 수 없습니다.');
  if (room.active === false) fail_('bad_request', '현재 사용 중지된 룸입니다. 다른 룸을 선택해 주세요.');
  var date = String(input.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail_('bad_request', '대여 날짜는 YYYY-MM-DD 형식으로 입력해 주세요.');
  var hhmm = /^([01]\d|2[0-3]):([0-5]\d)$/;
  var start_time = String(input.start_time || '').trim();
  var end_time = String(input.end_time || '').trim();
  if (!hhmm.test(start_time) || !hhmm.test(end_time)) fail_('bad_request', '시작·종료 시간을 HH:MM 형식으로 입력해 주세요.');
  /* 룸 대여는 08:00~22:50 사이 10분 단위만 허용 */
  if (!isValidRoomTime_(start_time) || !isValidRoomTime_(end_time)) fail_('bad_request', '룸 대여 시간은 08:00~22:50 사이 10분 단위로 선택해 주세요.');
  if (end_time <= start_time) fail_('bad_request', '종료 시간은 시작 시간보다 늦어야 합니다.');
  var purpose = String(input.purpose || '').trim();
  if (!purpose) fail_('bad_request', '사용 목적을 입력해 주세요.');
  if (purpose.length > 80) fail_('bad_request', '사용 목적은 80자 이하로 입력해 주세요.');
  var department = String(input.department || '').trim();
  if (department.length > 30) fail_('bad_request', '부서명은 30자 이하로 입력해 주세요.');
  var memo = String(input.memo || '').trim();
  if (memo.length > 200) fail_('bad_request', '메모는 200자 이하로 입력해 주세요.');
  var bookings = readRoomBookings_();
  var editId = String(input.id || '').trim();
  var existing = null;
  if (editId) {
    for (var j = 0; j < bookings.length; j++) { if (bookings[j].id === editId) { existing = bookings[j]; break; } }
    if (!existing) fail_('not_found', '룸 대여 신청을 찾을 수 없습니다.');
    if (existing.status !== '대기') fail_('bad_request', '승인·반려된 신청은 수정할 수 없습니다.');
    if (existing.applicant_id !== me.id && !canManageRooms_(me)) fail_('forbidden', '본인이 신청한 룸 대여만 수정할 수 있습니다.');
  }
  var conflict = roomBookingConflict_(bookings, roomId, date, start_time, end_time, existing ? existing.id : '');
  if (conflict) fail_('conflict', '같은 시간에 이미 예약(신청)이 있습니다: ' + conflict.start_time + '~' + conflict.end_time + ' ' + conflict.purpose + '(' + conflict.status + ')');
  var now = new Date().toISOString();
  ensureColumn_(SHEET_ROOM_BOOKINGS, 'reviewed_by_role');
  if (existing) {
    var upd = {
      id: existing.id, room_id: roomId, room_name: room.name, date: date, start_time: start_time, end_time: end_time,
      purpose: purpose, department: department, applicant_id: existing.applicant_id, applicant_name: existing.applicant_name, memo: memo,
      status: existing.status, reject_reason: existing.reject_reason || '', reviewed_by: existing.reviewed_by || '', reviewed_by_role: existing.reviewed_by_role || '',
      reviewed_at: existing.reviewed_at || '', created_at: existing.created_at, updated_at: now
    };
    updateRowObject_(SHEET_ROOM_BOOKINGS, ROOM_BOOKING_HEADERS, existing._row, upd);
    var outU = buildData_(me, body.token);
    outU.savedBookingId = existing.id;
    return outU;
  }
  var data = {
    id: genId_('B'), room_id: roomId, room_name: room.name, date: date, start_time: start_time, end_time: end_time,
    purpose: purpose, department: department, applicant_id: me.id, applicant_name: me.name, memo: memo,
    status: '대기', reject_reason: '', reviewed_by: '', reviewed_by_role: '', reviewed_at: '', created_at: now, updated_at: now
  };
  appendRowObject_(SHEET_ROOM_BOOKINGS, ROOM_BOOKING_HEADERS, data);
  var out = buildData_(me, body.token);
  out.savedBookingId = data.id;
  return out;
}

function apiDeleteRoomBooking_(body) {
  var me = verifyToken_(body.token);
  var id = String(body.id || '').trim();
  var bookings = readRoomBookings_();
  var target = null;
  for (var i = 0; i < bookings.length; i++) { if (bookings[i].id === id) { target = bookings[i]; break; } }
  if (!target) fail_('not_found', '룸 대여 신청을 찾을 수 없습니다.');
  if (target.status !== '대기') fail_('bad_request', '승인 대기 중인 신청만 취소할 수 있습니다.');
  if (target.applicant_id !== me.id && !canManageRooms_(me)) fail_('forbidden', '본인이 신청한 룸 대여만 취소할 수 있습니다.');
  getSpreadsheet_().getSheetByName(SHEET_ROOM_BOOKINGS).deleteRow(target._row);
  return buildData_(me, body.token);
}

function apiReviewRoomBooking_(body) {
  var me = verifyToken_(body.token);
  if (!canManageRooms_(me)) fail_('forbidden', '룸 예약 승인·반려 권한이 없습니다. 서무 또는 룸 관리 권한자만 처리할 수 있습니다.');
  var id = String(body.id || '').trim();
  var bookings = readRoomBookings_();
  var target = null;
  for (var i = 0; i < bookings.length; i++) { if (bookings[i].id === id) { target = bookings[i]; break; } }
  if (!target) fail_('not_found', '룸 대여 신청을 찾을 수 없습니다.');
  if (target.status !== '대기') fail_('bad_request', '승인 대기 중인 신청만 처리할 수 있습니다.');
  var decision = String(body.decision || '').trim();
  var now = new Date().toISOString();
  var nextStatus = '', rejectReason = '';
  if (decision === 'approve') { nextStatus = '승인'; rejectReason = ''; }
  else if (decision === 'reject') {
    rejectReason = String(body.reason || '').trim();
    if (!rejectReason) fail_('bad_request', '반려 사유를 입력해 주세요.');
    if (rejectReason.length > 200) fail_('bad_request', '반려 사유는 200자 이하로 입력해 주세요.');
    nextStatus = '반려';
  } else fail_('bad_request', '지원하지 않는 처리입니다.');
  target.status = nextStatus; target.reject_reason = rejectReason; target.reviewed_by = me.name; target.reviewed_by_role = me.role; target.reviewed_at = now; target.updated_at = now;
  ensureColumn_(SHEET_ROOM_BOOKINGS, 'reviewed_by_role');
  updateRowObject_(SHEET_ROOM_BOOKINGS, ROOM_BOOKING_HEADERS, target._row, target);
  return buildData_(me, body.token);
}

/* =========================================================
 *  6-5. 문화부 협조 요청 (상태 · 수정 지시 이력)
 * ========================================================= */
function normalizeDateTimeText_(v) { return String(v || '').trim().replace('T', ' ').slice(0, 16); }
function validateCultureInput_(input) {
  var title = String(input.title || '').trim();
  if (!title) fail_('bad_request', '제목을 입력해 주세요.');
  if (title.length > 80) fail_('bad_request', '제목은 80자 이하로 입력해 주세요.');
  var desired_datetime = normalizeDateTimeText_(input.desired_datetime);
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(desired_datetime)) fail_('bad_request', '희망 일시를 날짜와 시간으로 입력해 주세요.');
  var place = String(input.place || '').trim();
  if (place.length > 80) fail_('bad_request', '장소/행사는 80자 이하로 입력해 주세요.');
  var content = String(input.content || '').trim();
  if (!content) fail_('bad_request', '협조 요청 내용을 입력해 주세요.');
  if (content.length > 1000) fail_('bad_request', '협조 요청 내용은 1000자 이하로 입력해 주세요.');
  return { title: title, desired_datetime: desired_datetime, place: place, content: content };
}

function ensureCultureReviewColumns_() {
  ensureColumn_(SHEET_CULTURE, 'reviewed_by');
  ensureColumn_(SHEET_CULTURE, 'reviewed_by_role');
  ensureColumn_(SHEET_CULTURE, 'reviewed_status');
  ensureColumn_(SHEET_CULTURE, 'reviewed_at');
}

function apiSaveCultureRequest_(body) {
  var me = verifyToken_(body.token);
  var input = body.request || {};
  var id = String(input.id || '').trim();
  var rows = readCultureRequests_();
  var existing = null;
  for (var i = 0; i < rows.length; i++) { if (id && rows[i].id === id) { existing = rows[i]; break; } }
  if (id && !existing) fail_('not_found', '협조 요청을 찾을 수 없습니다.');
  if (existing && existing.requester_id !== me.id && !canManageCulture_(me)) fail_('forbidden', '본인이 등록한 요청 또는 문화부 협조 관리 권한자만 수정할 수 있습니다.');
  var data = validateCultureInput_(input);
  var now = new Date().toISOString();
  if (existing) {
    var status = existing.status;
    if (existing.requester_id === me.id && status === '수정요청') status = '요청';
    existing.title = data.title; existing.desired_datetime = data.desired_datetime; existing.place = data.place; existing.content = data.content;
    existing.status = status; existing.updated_by = me.name; existing.updated_at = now;
    ensureCultureReviewColumns_();
    updateRowObject_(SHEET_CULTURE, CULTURE_HEADERS, existing._row, {
      id: existing.id, title: existing.title, desired_datetime: existing.desired_datetime, place: existing.place, content: existing.content,
      status: existing.status, requester_id: existing.requester_id, requester_name: existing.requester_name,
      history: JSON.stringify(existing.history || []), created_at: existing.created_at, updated_by: existing.updated_by, updated_at: existing.updated_at,
      reviewed_by: existing.reviewed_by || '', reviewed_by_role: existing.reviewed_by_role || '', reviewed_status: existing.reviewed_status || '', reviewed_at: existing.reviewed_at || ''
    });
    var out1 = buildData_(me, body.token); out1.savedCultureId = existing.id; return out1;
  }
  var req = {
    id: genId_('C'), title: data.title, desired_datetime: data.desired_datetime, place: data.place, content: data.content,
    status: '요청', requester_id: me.id, requester_name: me.name, history: [], created_at: now, updated_by: me.name, updated_at: now,
    reviewed_by: '', reviewed_by_role: '', reviewed_status: '', reviewed_at: ''
  };
  ensureCultureReviewColumns_();
  appendRowObject_(SHEET_CULTURE, CULTURE_HEADERS, {
    id: req.id, title: req.title, desired_datetime: req.desired_datetime, place: req.place, content: req.content,
    status: req.status, requester_id: req.requester_id, requester_name: req.requester_name, history: '[]', created_at: req.created_at, updated_by: req.updated_by, updated_at: req.updated_at,
    reviewed_by: '', reviewed_by_role: '', reviewed_status: '', reviewed_at: ''
  });
  var out2 = buildData_(me, body.token); out2.savedCultureId = req.id; return out2;
}

function apiDeleteCultureRequest_(body) {
  var me = verifyToken_(body.token);
  var id = String(body.id || '').trim();
  var rows = readCultureRequests_();
  var target = null;
  for (var i = 0; i < rows.length; i++) { if (rows[i].id === id) { target = rows[i]; break; } }
  if (!target) fail_('not_found', '협조 요청을 찾을 수 없습니다.');
  if (target.requester_id !== me.id && !canManageCulture_(me)) fail_('forbidden', '본인이 등록한 요청 또는 문화부 협조 관리 권한자만 삭제할 수 있습니다.');
  getSpreadsheet_().getSheetByName(SHEET_CULTURE).deleteRow(target._row);
  return buildData_(me, body.token);
}

function apiReviewCultureRequest_(body) {
  var me = verifyToken_(body.token);
  if (!canManageCulture_(me)) fail_('forbidden', '문화부 협조 관리 권한이 없습니다. 서무 또는 문화부 협조 관리 권한자만 처리할 수 있습니다.');
  var id = String(body.id || '').trim();
  var rows = readCultureRequests_();
  var target = null;
  for (var i = 0; i < rows.length; i++) { if (rows[i].id === id) { target = rows[i]; break; } }
  if (!target) fail_('not_found', '협조 요청을 찾을 수 없습니다.');
  var nextStatus = String(body.status || target.status || '').trim();
  if (CULTURE_STATUSES.indexOf(nextStatus) < 0) fail_('bad_request', '상태가 올바르지 않습니다.');
  var note = String(body.note || '').trim();
  if (note.length > 500) fail_('bad_request', '수정 지시사항은 500자 이하로 입력해 주세요.');
  var now = new Date().toISOString();
  var hist = Array.isArray(target.history) ? target.history.slice() : [];
  if (note) {
    if (nextStatus === '요청') nextStatus = '수정요청';
    hist.push({ at: now, by: me.name, by_role: me.role, status: nextStatus, note: note });
  }
  ensureCultureReviewColumns_();
  updateRowObject_(SHEET_CULTURE, CULTURE_HEADERS, target._row, {
    id: target.id, title: target.title, desired_datetime: target.desired_datetime, place: target.place, content: target.content,
    status: nextStatus, requester_id: target.requester_id, requester_name: target.requester_name,
    history: JSON.stringify(hist), created_at: target.created_at, updated_by: me.name, updated_at: now,
    reviewed_by: me.name, reviewed_by_role: me.role, reviewed_status: nextStatus, reviewed_at: now
  });
  return buildData_(me, body.token);
}

/* =========================================================
 *  6-6. 메뉴별 관리 권한 위임 (서무 전용)
 * ========================================================= */
function apiSaveStaffPermissions_(body) {
  var me = verifyToken_(body.token);
  if (!isAdmin_(me)) fail_('forbidden', '메뉴별 관리 권한 위임은 서무만 할 수 있습니다.');
  var id = String(body.id || '').trim();
  var staff = readStaff_();
  var target = null;
  for (var i = 0; i < staff.length; i++) { if (staff[i].id === id) { target = staff[i]; break; } }
  if (!target) fail_('not_found', '구성원을 찾을 수 없습니다.');
  if (target.role === '서무') fail_('bad_request', '서무는 룸 관리·문화부 협조 관리 권한을 기본적으로 모두 가집니다.');
  ensureColumn_(SHEET_STAFF, 'can_manage_rooms');
  ensureColumn_(SHEET_STAFF, 'can_manage_culture');
  var sh = getSpreadsheet_().getSheetByName(SHEET_STAFF);
  var head = headerMap_(sh);
  var colR = head.indexOf('can_manage_rooms') + 1;
  var colC = head.indexOf('can_manage_culture') + 1;
  sh.getRange(target._row, colR).setValue(body.can_manage_rooms === true ? 1 : 0);
  sh.getRange(target._row, colC).setValue(body.can_manage_culture === true ? 1 : 0);
  return buildData_(me, body.token);
}

/* =========================================================
 *  7. 기타
 * ========================================================= */
function genId_(prefix) {
  return prefix + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 46656).toString(36).toUpperCase().padStart(3, '0');
}
