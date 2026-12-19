/**
 * =========================================================
 *  조직 인사데이터 — Google Apps Script 백엔드 (Code.gs)
 * =========================================================
 *  · 구글 스프레드시트 탭 4개를 사용합니다.
 *      - config_org : 학년·부서 목록        [type, name, sort]
 *      - staff      : 조직 구성원(직책·PIN) [id, name, role, grade, department, pin, sort]
 *      - students   : 학생 프로필·내외적 점수
 *      - attendance : 주일·수요예배 출결 (2026-12부터)
 *          [id, date, service_type, student_id, student_name, grade, department, status, reason, memo, recorded_by, updated_at]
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

var CONFIG_HEADERS = ['type', 'name', 'sort'];
var STAFF_HEADERS = ['id', 'name', 'role', 'grade', 'department', 'pin', 'sort'];
var STUDENT_HEADERS = [
  'id', 'name', 'grade', 'department', 'school', 'birthdate', 'phone', 'club', 'photo_url',
  'in_teacher', 'in_faith', 'in_bible', 'in_hope', 'in_discern', 'in_worddate', 'in_shepherd',
  'ex_teacher', 'ex_worship', 'ex_club', 'ex_event', 'ex_friend', 'ex_hobby', 'ex_time',
  'updated_at'
];
var ATTENDANCE_HEADERS = [
  'id', 'date', 'service_type', 'student_id', 'student_name', 'grade', 'department',
  'status', 'reason', 'memo', 'recorded_by', 'updated_at'
];
var ATT_START_DATE = '2026-12-01';
var ATT_SERVICE_TYPES = ['주일', '수요'];
var ATT_STATUSES = ['본예배', '당일 회관 교사대체', '이외 교사 대체', '영상', '결석'];
var ATT_MAIN_STATUS = '본예배';
var ATT_REASONS = ['병가', '타지', '가정행사', '유약', '학업', '장결', '선입교'];
var SCORE_KEYS = [
  'in_teacher', 'in_faith', 'in_bible', 'in_hope', 'in_discern', 'in_worddate', 'in_shepherd',
  'ex_teacher', 'ex_worship', 'ex_club', 'ex_event', 'ex_friend', 'ex_hobby', 'ex_time'
];
var TEXT_COLUMNS = ['birthdate', 'phone', 'pin', 'updated_at', 'date'];
var ROLES = ['부장', '총무', '서무', '과장', '주교사', '교사'];
var MANAGER_ROLES = ['부장', '총무', '서무', '과장'];
var ROLE_ORDER = { '부장': 1, '총무': 2, '서무': 2, '과장': 3, '주교사': 4, '교사': 5 };
var TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
var GATE_PASSWORD_PROP = 'ORG_GATE_PASSWORD';
var GATE_DEFAULT_PASSWORD = '1234';
var GATE_TOKEN_TTL_MS = 30 * 60 * 1000; /* 입장 통과 gateToken 유효시간: 30분 */

/* ---------- 테스트용 샘플 데이터 (index.html 데모 모드와 동일) ---------- */
var DEMO_GRADES = ['1학년', '2학년', '3학년'];
var DEMO_DEPARTMENTS = ['사랑부', '소망부'];
var DEMO_STAFF = [
  ['M01', '박정민', '부장',   '',      '',       1000, 1],
  ['M02', '이수진', '총무',   '',      '',       1001, 2],
  ['M03', '김은혜', '서무',   '',      '',       1002, 3],
  ['M04', '최민수', '과장',   '',      '',       1003, 4],
  ['M05', '정하늘', '주교사', '1학년', '',       1004, 5],
  ['M06', '윤서연', '주교사', '2학년', '',       1005, 6],
  ['M07', '한지민', '교사',   '',      '사랑부', 1006, 7],
  ['M08', '오세훈', '교사',   '',      '소망부', 1007, 8]
];
var DEMO_STUDENTS = [
  ['S01', '김하은', '1학년', '사랑부', '천안중학교',     '2013-04-12', '010-2345-1101', '찬양동아리',     '',
    4, 4, 5, 4, 3, 4, 4,  4, 5, 4, 4, 4, 3, 3, '2026-12-19T06:10:00.000Z'],
  ['S02', '박준서', '1학년', '사랑부', '천안중학교',     '2013-08-03', '010-4821-2203', '또래상담동아리', '',
    3, 4, 4, 3, 3, 3, 4,  4, 4, 3, 3, 2, 3, 3, '2026-12-19T05:40:00.000Z'],
  ['S03', '이채원', '1학년', '사랑부', '북중학교',       '2013-11-21', '010-7765-3310', '밴드동아리',     '',
    4, 4, 4, 5, 3, 5, 4,  5, 4, 4, 5, 4, 4, 3, '2026-12-18T13:05:00.000Z'],
  ['S04', '최시우', '2학년', '사랑부', '천안중학교',     '2012-02-17', '010-3140-5521', '축구동아리',     '',
    3, 3, 4, 3, 2, 3, 3,  4, 3, 5, 4, 4, 2, 2, '2026-12-18T10:20:00.000Z'],
  ['S05', '한예린', '2학년', '사랑부', '천안여자중학교', '2012-09-09', '010-9032-7741', '봉사동아리',     '',
    5, 5, 4, 5, 4, 4, 5,  5, 5, 3, 4, 5, 4, 4, '2026-12-19T01:15:00.000Z'],
  ['S06', '강도윤', '2학년', '소망부', '목천중학교',     '2012-06-30', '010-2277-8814', '코딩동아리',     '',
    3, 3, 3, 3, 2, 2, 3,  3, 4, 4, 3, 3, 2, 2, '2026-12-17T14:30:00.000Z']
];
/* 2026년 12월 주일·수요예배 샘플 출결 — app.js DEMO_SEED.attendance와 동일 (사랑부 5명 + 격리 확인용 소망부 강도윤 1명) */
var DEMO_ATTENDANCE = [
  ['A01', '2026-12-02', '수요', 'S01', '김하은', '1학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-02T11:30:00.000Z'],
  ['A02', '2026-12-02', '수요', 'S02', '박준서', '1학년', '사랑부', '영상',              '학업',   '',                 '한지민', '2026-12-02T11:31:00.000Z'],
  ['A03', '2026-12-02', '수요', 'S03', '이채원', '1학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-02T11:32:00.000Z'],
  ['A04', '2026-12-02', '수요', 'S04', '최시우', '2학년', '사랑부', '결석',              '병가',   '감기 몸살',        '한지민', '2026-12-02T11:33:00.000Z'],
  ['A05', '2026-12-02', '수요', 'S05', '한예린', '2학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-02T11:34:00.000Z'],
  ['A06', '2026-12-02', '수요', 'S06', '강도윤', '2학년', '소망부', '결석',              '타지',   '본가 방문',        '오세훈', '2026-12-02T11:35:00.000Z'],
  ['A07', '2026-12-06', '주일', 'S01', '김하은', '1학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-06T11:30:00.000Z'],
  ['A08', '2026-12-06', '주일', 'S02', '박준서', '1학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-06T11:31:00.000Z'],
  ['A09', '2026-12-06', '주일', 'S03', '이채원', '1학년', '사랑부', '당일 회관 교사대체', '가정행사', '가족 행사 참석',     '한지민', '2026-12-06T11:32:00.000Z'],
  ['A10', '2026-12-06', '주일', 'S04', '최시우', '2학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-06T11:33:00.000Z'],
  ['A11', '2026-12-06', '주일', 'S05', '한예린', '2학년', '사랑부', '영상',              '유약',   '몸이 좋지 않음',   '한지민', '2026-12-06T11:34:00.000Z'],
  ['A12', '2026-12-06', '주일', 'S06', '강도윤', '2학년', '소망부', '본예배',            '',       '',                 '오세훈', '2026-12-06T11:35:00.000Z'],
  ['A13', '2026-12-09', '수요', 'S01', '김하은', '1학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-09T11:30:00.000Z'],
  ['A14', '2026-12-09', '수요', 'S02', '박준서', '1학년', '사랑부', '이외 교사 대체',    '타지',   '타 지역 방문',     '한지민', '2026-12-09T11:31:00.000Z'],
  ['A15', '2026-12-09', '수요', 'S03', '이채원', '1학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-09T11:32:00.000Z'],
  ['A16', '2026-12-09', '수요', 'S04', '최시우', '2학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-09T11:33:00.000Z'],
  ['A17', '2026-12-09', '수요', 'S05', '한예린', '2학년', '사랑부', '결석',              '장결',   '장기 결석',        '한지민', '2026-12-09T11:34:00.000Z'],
  ['A18', '2026-12-09', '수요', 'S06', '강도윤', '2학년', '소망부', '본예배',            '',       '',                 '오세훈', '2026-12-09T11:35:00.000Z'],
  ['A19', '2026-12-13', '주일', 'S01', '김하은', '1학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-13T11:30:00.000Z'],
  ['A20', '2026-12-13', '주일', 'S02', '박준서', '1학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-13T11:31:00.000Z'],
  ['A21', '2026-12-13', '주일', 'S03', '이채원', '1학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-13T11:32:00.000Z'],
  ['A22', '2026-12-13', '주일', 'S04', '최시우', '2학년', '사랑부', '당일 회관 교사대체', '선입교', '선행 입교 프로그램', '한지민', '2026-12-13T11:33:00.000Z'],
  ['A23', '2026-12-13', '주일', 'S05', '한예린', '2학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-13T11:34:00.000Z'],
  ['A24', '2026-12-13', '주일', 'S06', '강도윤', '2학년', '소망부', '결석',              '가정행사', '가족 행사',        '오세훈', '2026-12-13T11:35:00.000Z'],
  ['A25', '2026-12-16', '수요', 'S01', '김하은', '1학년', '사랑부', '이외 교사 대체',    '학업',   '시험 기간',        '한지민', '2026-12-16T11:30:00.000Z'],
  ['A26', '2026-12-16', '수요', 'S02', '박준서', '1학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-16T11:31:00.000Z'],
  ['A27', '2026-12-16', '수요', 'S03', '이채원', '1학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-16T11:32:00.000Z'],
  ['A28', '2026-12-16', '수요', 'S04', '최시우', '2학년', '사랑부', '결석',              '병가',   '감기 몸살',        '한지민', '2026-12-16T11:33:00.000Z'],
  ['A29', '2026-12-16', '수요', 'S05', '한예린', '2학년', '사랑부', '본예배',            '',       '',                 '한지민', '2026-12-16T11:34:00.000Z'],
  ['A30', '2026-12-16', '수요', 'S06', '강도윤', '2학년', '소망부', '본예배',            '',       '',                 '오세훈', '2026-12-16T11:35:00.000Z']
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
  /* 생년월일·전화번호·PIN·수정시각·출결 날짜 열은 텍스트 서식으로 유지 */
  try {
    formatTextColumns_(ss.getSheetByName(SHEET_STAFF), STAFF_HEADERS, 200);
    formatTextColumns_(ss.getSheetByName(SHEET_STUDENTS), STUDENT_HEADERS, 500);
    formatTextColumns_(ss.getSheetByName(SHEET_ATTENDANCE), ATTENDANCE_HEADERS, 2000);
  } catch (e) {}
  /* 웹 입구 잠금 비밀번호: 아직 없으면 기본값 1234를 스크립트 속성에 등록 (기존 값은 유지) */
  try {
    var gp = PropertiesService.getScriptProperties();
    if (!gp.getProperty(GATE_PASSWORD_PROP)) gp.setProperty(GATE_PASSWORD_PROP, GATE_DEFAULT_PASSWORD);
  } catch (e) {}
  var msg = '시트 4개(config_org, staff, students, attendance)와 테스트 데이터를 준비했습니다.\n'
    + '- 서무 테스트 계정: 김은혜 / PIN 1002\n'
    + '- 교사 테스트 계정: 한지민(사랑부) / PIN 1006, 오세훈(소망부) / PIN 1007\n'
    + '- 주일·수요예배 출결: 2026-12-02 ~ 2026-12-16 샘플 데이터\n'
    + '- 웹 입장 비밀번호: ' + getGatePassword_() + ' (스크립트 속성 ' + GATE_PASSWORD_PROP + ', 서무가 관리 → 보안 설정에서 변경 가능)\n'
    + '이제 [배포 → 새 배포 → 웹 앱]으로 배포하고 URL을 웹앱의 시트 연동 설정에 입력하세요.';
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { Logger.log(msg); }
}

function buildConfigRows_() {
  var rows = [];
  DEMO_GRADES.forEach(function (g, i) { rows.push(['grade', g, i + 1]); });
  DEMO_DEPARTMENTS.forEach(function (d, i) { rows.push(['department', d, i + 1]); });
  return rows;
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
  var grades = [], departments = [];
  items.forEach(function (r) {
    var type = String(r.type || '').trim().toLowerCase();
    var name = String(r.name || '').trim();
    if (!name) return;
    if (type === 'grade' || type === '학년') { if (grades.indexOf(name) < 0) grades.push(name); }
    else if (type === 'department' || type === '부서') { if (departments.indexOf(name) < 0) departments.push(name); }
  });
  return { grades: grades, departments: departments };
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
      sort: Number(o.sort) || 0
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
    school: String(o.school || '').trim(),
    birthdate: cellText_(o.birthdate),
    phone: cellText_(o.phone),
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
function readAttendanceRaw_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(SHEET_ATTENDANCE);
  if (!sh) return [];   /* 출결 시트가 아직 없는 기존 스프레드시트와도 호환 */
  var t = readObjects_(SHEET_ATTENDANCE, ATTENDANCE_HEADERS);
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
      updated_at: dateTimeText_(o.updated_at)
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
    recorded_by: r.recorded_by, updated_at: r.updated_at
  };
}

/* 권한 밖 학생의 출결 기록은 응답에서 완전히 제외. 학생 이름·학년·부서는 최신 students 시트 기준 */
function visibleAttendance_(me) {
  var students = readStudents_();
  var byId = {};
  students.forEach(function (s) { byId[s.id] = s; });
  var out = [];
  readAttendanceRaw_().forEach(function (r) {
    var s = byId[r.student_id];
    if (!s || !canView_(me, s)) return;
    var c = publicAttendance_(r);
    c.student_name = s.name; c.grade = s.grade; c.department = s.department;
    out.push(c);
  });
  return out;
}

function deleteAttendanceForStudent_(studentId) {
  var sh = getSpreadsheet_().getSheetByName(SHEET_ATTENDANCE);
  if (!sh) return;
  var rows = readAttendanceRaw_();
  for (var i = rows.length - 1; i >= 0; i--) {
    if (rows[i].student_id === studentId) sh.deleteRow(rows[i]._row);
  }
}

/* ---------- 공개 형태(권한 통과 후) ---------- */
function publicStaff_(s) {
  return { id: s.id, name: s.name, role: s.role, grade: s.grade || '', department: s.department || '', sort: s.sort || 0 };
}

function publicStudent_(s) {
  var out = {
    id: s.id, name: s.name, grade: s.grade, department: s.department,
    school: s.school || '', birthdate: s.birthdate || '', phone: s.phone || '', club: s.club || '',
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
  if (isManagerRole_(staff.role)) return true;              /* 부장·총무·서무·과장: 전체 */
  if (staff.role === '주교사') return !!staff.grade && s.grade === staff.grade;          /* 자기 학년만 */
  if (staff.role === '교사') return !!staff.department && s.department === staff.department; /* 자기 부서만 */
  return false;
}

function canEdit_(staff, s) { return canView_(staff, s); }
function canDelete_(staff) { return !!staff && isManagerRole_(staff.role); } /* 삭제는 과장 이상·서무 */
function isAdmin_(staff) { return !!staff && staff.role === '서무'; }

function sortStaffPublic_(a, b) {
  return (ROLE_ORDER[a.role] || 9) - (ROLE_ORDER[b.role] || 9) || (Number(a.sort) || 0) - (Number(b.sort) || 0) || String(a.name).localeCompare(String(b.name), 'ko');
}

function buildData_(me, token) {
  var config = readConfig_();
  var staff = readStaff_().map(publicStaff_).sort(sortStaffPublic_);
  var students = readStudents_()
    .filter(function (s) { return canView_(me, s); })   /* 권한 밖 학생 row는 응답에서 완전히 제외 */
    .map(publicStudent_);
  return {
    ok: true,
    token: token,
    me: publicStaff_(me),
    org: config,
    staff: staff,
    students: students,
    attendance: visibleAttendance_(me)
  };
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
  var token = signToken_(me);
  return buildData_(me, token);
}

function apiGetData_(body) {
  var me = verifyToken_(body.token);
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
    school: String(input.school || '').trim(),
    birthdate: String(input.birthdate || '').trim(),
    phone: String(input.phone || '').trim(),
    club: String(input.club || '').trim()
  };
  /* 주교사는 자기 학년, 교사는 자기 부서 학생만 저장 가능 */
  if (me.role === '주교사') {
    if (!data.grade) data.grade = me.grade;
    if (data.grade !== me.grade) fail_('forbidden', '주교사는 자기 학년 학생만 저장할 수 있습니다.');
  }
  if (me.role === '교사') {
    if (!data.department) data.department = me.department;
    if (data.department !== me.department) fail_('forbidden', '교사는 자기 부서 학생만 저장할 수 있습니다.');
  }
  if (!canEdit_(me, data)) fail_('forbidden', '담당 범위 밖의 학생은 저장할 수 없습니다.');

  if (!data.name) fail_('bad_request', '이름을 입력해 주세요.');
  if (data.name.length > 40) fail_('bad_request', '이름은 40자 이하로 입력해 주세요.');
  if (!data.grade) fail_('bad_request', '학년을 선택해 주세요.');
  if (!data.department) fail_('bad_request', '부서를 선택해 주세요.');
  if (config.grades.indexOf(data.grade) < 0) fail_('bad_request', '등록되지 않은 학년입니다: ' + data.grade);
  if (config.departments.indexOf(data.department) < 0) fail_('bad_request', '등록되지 않은 부서입니다: ' + data.department);
  if (data.birthdate && !/^\d{4}-\d{2}-\d{2}$/.test(data.birthdate)) fail_('bad_request', '생년월일은 YYYY-MM-DD 형식으로 입력해 주세요.');
  if (data.phone && data.phone.length > 30) fail_('bad_request', '핸드폰번호가 너무 깁니다.');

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
  if (name.length > 30 || newName.length > 30) fail_('bad_request', '이름은 30자 이하로 입력해 주세요.');
  var config = readConfig_();
  var list = type === 'grade' ? config.grades : config.departments;
  var label = type === 'grade' ? '학년' : '부서';

  if (op === 'add') {
    if (!name) fail_('bad_request', label + ' 이름을 입력해 주세요.');
    if (list.indexOf(name) >= 0) fail_('duplicate', "'" + name + "' " + label + '은(는) 이미 있습니다.');
    var tc = readObjects_(SHEET_CONFIG, CONFIG_HEADERS);
    var maxSort = 0;
    tc.rows.forEach(function (r) {
      if (String(r.type || '').trim().toLowerCase() === type) maxSort = Math.max(maxSort, Number(r.sort) || 0);
    });
    appendRowObject_(SHEET_CONFIG, CONFIG_HEADERS, { type: type, name: name, sort: maxSort + 1 });
  } else if (op === 'rename') {
    if (list.indexOf(name) < 0) fail_('not_found', "'" + name + "' " + label + '을(를) 찾을 수 없습니다.');
    if (!newName) fail_('bad_request', '새 이름을 입력해 주세요.');
    if (newName === name) return buildData_(me, body.token);
    if (list.indexOf(newName) >= 0) fail_('duplicate', "'" + newName + "' " + label + '은(는) 이미 있습니다.');
    var tr = readObjects_(SHEET_CONFIG, CONFIG_HEADERS);
    for (var i = 0; i < tr.rows.length; i++) {
      var r = tr.rows[i];
      if (String(r.type || '').trim().toLowerCase() === type && String(r.name || '').trim() === name) {
        updateRowObject_(SHEET_CONFIG, CONFIG_HEADERS, r._row, { type: type, name: newName, sort: Number(r.sort) || 0 });
        break;
      }
    }
    cascadeRename_(type, name, newName);
  } else if (op === 'delete') {
    if (list.indexOf(name) < 0) fail_('not_found', "'" + name + "' " + label + '을(를) 찾을 수 없습니다.');
    var stCount = 0, sfCount = 0;
    readStudents_().forEach(function (s) { if ((type === 'grade' ? s.grade : s.department) === name) stCount++; });
    readStaff_().forEach(function (staff) { if ((type === 'grade' ? staff.grade : staff.department) === name) sfCount++; });
    if (stCount + sfCount > 0) {
      fail_('in_use', "'" + name + "' " + label + '에는 학생 ' + stCount + '명 · 담당 구성원 ' + sfCount + '명이 소속되어 있어 삭제할 수 없습니다. 먼저 소속을 다른 ' + label + '(으)로 옮겨 주세요.');
    }
    var td = readObjects_(SHEET_CONFIG, CONFIG_HEADERS);
    for (var j = 0; j < td.rows.length; j++) {
      var rr = td.rows[j];
      if (String(rr.type || '').trim().toLowerCase() === type && String(rr.name || '').trim() === name) {
        td.sheet.deleteRow(rr._row);
        break;
      }
    }
  } else {
    fail_('bad_request', '지원하지 않는 op입니다: ' + op);
  }
  return buildData_(me, body.token);
}

function cascadeRename_(type, oldName, newName) {
  var field = type === 'grade' ? 'grade' : 'department';
  var ts = readObjects_(SHEET_STUDENTS, STUDENT_HEADERS);
  var colS = ts.headers.indexOf(field) + 1;
  if (colS > 0) {
    for (var i = 0; i < ts.rows.length; i++) {
      if (String(ts.rows[i][field] || '').trim() === oldName) {
        ts.sheet.getRange(ts.rows[i]._row, colS).setValue(newName);
      }
    }
  }
  var tm = readObjects_(SHEET_STAFF, STAFF_HEADERS);
  var colM = tm.headers.indexOf(field) + 1;
  if (colM > 0) {
    for (var j = 0; j < tm.rows.length; j++) {
      if (String(tm.rows[j][field] || '').trim() === oldName) {
        tm.sheet.getRange(tm.rows[j]._row, colM).setValue(newName);
      }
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
          if (String(ta.rows[k][field] || '').trim() === oldName) {
            ta.sheet.getRange(ta.rows[k]._row, colA).setValue(newName);
          }
        }
      }
    }
  } catch (e) {}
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
    if (config.departments.indexOf(department) < 0) fail_('bad_request', '등록되지 않은 부서입니다: ' + department);
    grade = '';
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

  var data = { name: name, role: role, grade: grade, department: department, pin: pin };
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
 *  7. 기타
 * ========================================================= */
function genId_(prefix) {
  return prefix + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 46656).toString(36).toUpperCase().padStart(3, '0');
}
