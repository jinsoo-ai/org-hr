/**
 * =========================================================
 *  org-hr — 텔레그램 단체방 '말씀데이트' 자동 기록 (TelegramBot.gs)
 * =========================================================
 *  · Code.gs 와 같은 Apps Script 프로젝트에 함께 붙여넣어 사용합니다.
 *    (Code.gs 는 그대로 두고, 새 파일 TelegramBot.gs 를 추가합니다.)
 *  · 단체방에서 `/말씀데이트`·`/wd` 로 시작하는 메시지, 또는 명령어 없이
 *    `🪴말씀데이트🪴` 헤더로 시작하는 긴 양식(8개 항목 전체)을 골라
 *    students / staff 시트와 대조한 뒤 teacher_calendar 시트에
 *    `type=말씀데이트 · status=완료` 일정 + word_date_report(JSON) 로 기록합니다.
 *  · `🔸소속: 중1-1` · `고2B-3부` 같은 줄임 표기도 학년/부서로 자동 분리합니다.
 *  · 토큰은 코드에 쓰지 않습니다. [프로젝트 설정 → 스크립트 속성]에만 저장하세요.
 *
 *  스크립트 속성 (Script Properties)
 *    TELEGRAM_BOT_TOKEN        (필수) @BotFather 가 발급한 봇 토큰
 *    TELEGRAM_ALLOWED_CHAT_IDS (필수) 허용 방 ID 목록, 쉼표 구분. 비어 있으면 아무것도 수집하지 않음
 *    TELEGRAM_LAST_UPDATE_ID   (자동) 마지막으로 처리한 update_id — 중복 기록 방지
 *    TELEGRAM_BOT_USERNAME     (선택) 기본 worddatework_bot — 멘션(@worddatework_bot) 제거용
 *
 *  처음 설정은 같은 폴더의 TELEGRAM_SETUP.md 를 그대로 따라 하세요.
 *
 *  메뉴에서 실행하는 함수 (초보자용 원클릭)
 *    findTelegramChatIds()  — 최근 봇이 받은 메시지의 방 ID·방 제목·보낸 사람을 실행 로그에 출력
 *    testTelegramBot()      — 토큰·getMe·권한·시트 연결·트리거 상태 점검 + 허용 방에 테스트 메시지
 *    setupTelegramTrigger() — pollTelegramUpdates 를 1분마다 실행하는 트리거 등록 (중복 정리)
 *    removeTelegramTrigger()— 트리거 해제
 *    registerBotCommands()  — 텔레그램 입력창 / 자동완성 메뉴 등록 (setMyCommands)
 *    runParserSelfTest()    — 에디터 드롭다운에서 실행하는 파서 미리보기 테스트 (testParseWordDateMessage_ 호출)
 *    testParseWordDateMessage_() — 시트 없이 파서·매칭 로직 미리보기 테스트 (dryRun)
 * =========================================================
 */

/* ---------- 설정 상수 ---------- */
var TG_PROP_TOKEN = 'TELEGRAM_BOT_TOKEN';
var TG_PROP_ALLOWED = 'TELEGRAM_ALLOWED_CHAT_IDS';
var TG_PROP_LAST_UPDATE = 'TELEGRAM_LAST_UPDATE_ID';
var TG_PROP_USERNAME = 'TELEGRAM_BOT_USERNAME';
var TG_DEFAULT_USERNAME = 'worddatework_bot';
var TG_API_BASE = 'https://api.telegram.org/bot';
var TG_TRIGGER_HANDLER = 'pollTelegramUpdates';
var TG_SHEET_CALENDAR = 'teacher_calendar';
/* Code.gs CALENDAR_HEADERS 와 같은 18개 컬럼 (Code.gs 스키마와 100% 호환) */
var TG_CALENDAR_HEADERS = [
  'id', 'teacher_id', 'teacher_name', 'date', 'start_time', 'end_time', 'type', 'title',
  'student_ids', 'student_names', 'memo', 'status', 'activity', 'completed_at', 'updated_by', 'updated_at', 'is_shared',
  'word_date_report'
];
var TG_TYPE_WORDDATE = '말씀데이트';
var TG_STATUS_DONE = '완료';
var TG_CMD_WORDDATE_ = ['말씀데이트', 'wd', '말씀', 'worddate'];
var TG_CMD_FORM_ = ['양식', 'form', 'template'];
var TG_CMD_HELP_ = ['도움말', 'help', 'h', 'start'];
var TG_CMD_PING_ = ['ping'];
var TG_MAX_ACTIVITY = 1000;   /* Code.gs activity 최대 길이 */
var TG_MAX_MEMO = 300;        /* Code.gs memo 최대 길이 */
var TG_MSG_LIMIT = 4000;      /* 텔레그램 메시지 최대 길이(4096) 안전값 */
var TG_KST_OFFSET_SEC = 9 * 3600;

/* 긴 양식(🪴말씀데이트🪴) 헤더 줄 — 허용 수정어 */
var TG_WD_HEADER_RE_ = /^말씀\s*데이트(?:\s*(보고서|기록서|기록지|기록|리포트|작성|양식))?$/;
/* app.js STAGE_DEFS 와 같은 0~8단계 정의 — 긴 양식 '현단계' 항목을 체크리스트 id(0-1 …)와 매칭한다 */
var TG_STAGE_DEFS_ = [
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

/* =========================================================
 *  1. 스크립트 속성 · 공통 헬퍼
 * ========================================================= */
function tgProps_() {
  return PropertiesService.getScriptProperties();
}

function tgToken_() {
  try {
    var t = tgProps_().getProperty(TG_PROP_TOKEN);
    return t ? String(t).trim() : '';
  } catch (e) { return ''; }
}

function tgBotUsername_() {
  var u = '';
  try { u = tgProps_().getProperty(TG_PROP_USERNAME) || ''; } catch (e) {}
  u = String(u || '').trim();
  if (!u) u = TG_DEFAULT_USERNAME;
  return u.replace(/^@+/, '').toLowerCase();
}

function tgAllowedChatIds_() {
  var raw = '';
  try { raw = tgProps_().getProperty(TG_PROP_ALLOWED) || ''; } catch (e) {}
  return String(raw).split(',').map(function (x) { return String(x).trim(); }).filter(function (x) { return x !== ''; });
}

/* 로그·답장에 토큰이 절대 섞이지 않도록 가림 */
function tgScrub_(text, token) {
  var s = String(text === null || text === undefined ? '' : text);
  if (token) s = s.split(String(token)).join('•••');
  return s.replace(/bot\d{4,}:[A-Za-z0-9_-]{10,}/g, 'bot•••');
}

function tgPad2_(n) {
  n = Number(n);
  return (n < 10 ? '0' : '') + n;
}

/* unix(초) → 한국 시간 기준 연/월/일/시/분 (브라우저·스크립트 시간대와 무관하게 +9시간 고정) */
function tgKstParts_(unixSec) {
  var ms = (Number(unixSec) || 0) * 1000 + TG_KST_OFFSET_SEC * 1000;
  var d = new Date(ms);
  return {
    y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(),
    hh: d.getUTCHours(), mm: d.getUTCMinutes()
  };
}
function tgYmdKst_(unixSec) {
  var p = tgKstParts_(unixSec);
  return p.y + '-' + tgPad2_(p.m) + '-' + tgPad2_(p.d);
}
function tgHmKst_(unixSec) {
  var p = tgKstParts_(unixSec);
  return tgPad2_(p.hh) + ':' + tgPad2_(p.mm);
}
function tgNowKstYmd_() {
  return tgYmdKst_(Math.floor(Date.now() / 1000));
}
function tgNowKstLabel_() {
  var now = Math.floor(Date.now() / 1000);
  return tgYmdKst_(now) + ' ' + tgHmKst_(now) + ' KST';
}

function tgNorm_(v) {
  return String(v === null || v === undefined ? '' : v).replace(/\s+/g, '').toUpperCase();
}

/** 텔레그램 보낸 사람 → { display: 표시 이름, candidates: staff 이름 매칭에 차례로 써 볼 후보들 } */
function tgSenderInfo_(from) {
  var f = from || {};
  var first = String(f.first_name || '').trim();
  var last = String(f.last_name || '').trim();
  var display = '';
  var candidates = [];
  if (first && last) {
    if (/^[가-힣]+$/.test(first) && /^[가-힣]+$/.test(last)) {
      display = last + first;          /* 한국어 이름: 성(last_name) + 이름(first_name) */
      candidates = [last + first, first, last];
    } else {
      display = first + ' ' + last;
      candidates = [display, first];
    }
  } else if (first) {
    display = first;
    candidates = [first];
  } else if (last) {
    display = last;
    candidates = [last];
  }
  if (f.username) candidates.push(String(f.username));
  if (!display) display = String(f.username || '');
  return { display: display, candidates: candidates };
}

/* =========================================================
 *  2. 텔레그램 Bot API (UrlFetchApp · muteHttpExceptions)
 * ========================================================= */
function tgBuildQuery_(params) {
  var parts = [];
  var keys = Object.keys(params || {});
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var v = params[k];
    if (v === null || v === undefined) continue;
    var s = (typeof v === 'object') ? JSON.stringify(v) : String(v);
    parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(s));
  }
  return parts.join('&');
}

/**
 * 텔레그램 Bot API 호출.
 * 절대 throw 하지 않고 { ok, status, result | error, description } 를 돌려준다.
 * 로그·description 에는 토큰을 가려서 담는다.
 */
function tgApi_(method, params, isGet) {
  var token = tgToken_();
  if (!token) {
    return { ok: false, status: 0, error: 'no_token', description: 'TELEGRAM_BOT_TOKEN 스크립트 속성이 없습니다.' };
  }
  var url = TG_API_BASE + token + '/' + method;
  var options = { method: isGet ? 'get' : 'post', muteHttpExceptions: true };
  if (isGet) {
    var qs = tgBuildQuery_(params || {});
    if (qs) url += '?' + qs;
  } else {
    options.contentType = 'application/json; charset=utf-8';
    options.payload = JSON.stringify(params || {});
  }
  var res = null;
  try {
    res = UrlFetchApp.fetch(url, options);
  } catch (e) {
    return { ok: false, status: 0, error: 'fetch_failed', description: tgScrub_(e && e.message ? e.message : e, token) };
  }
  var code = 0, bodyText = '';
  try { code = res && typeof res.getResponseCode === 'function' ? res.getResponseCode() : 0; } catch (e1) { code = 0; }
  try { bodyText = res && typeof res.getContentText === 'function' ? res.getContentText() : ''; } catch (e2) { bodyText = ''; }
  var parsed = null;
  try { parsed = JSON.parse(bodyText); } catch (e3) { parsed = null; }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, status: code, error: 'bad_response', description: '텔레그램 응답을 해석하지 못했어요 (HTTP ' + code + ').' };
  }
  if (parsed.ok === true) {
    return { ok: true, status: code, result: parsed.result };
  }
  return {
    ok: false,
    status: code,
    error: parsed.error_code || code,
    description: tgScrub_(parsed.description || ('HTTP ' + code), token)
  };
}

function tgGetUpdates_(offset, timeoutSec) {
  var params = {
    timeout: (timeoutSec === undefined || timeoutSec === null) ? 0 : timeoutSec,
    limit: 100,
    allowed_updates: ['message', 'edited_message']
  };
  if (offset !== null && offset !== undefined && Number(offset) > 0) params.offset = Number(offset);
  return tgApi_('getUpdates', params, true);
}

function tgSendMessage_(chatId, text, replyToMessageId) {
  var t = String(text === null || text === undefined ? '' : text);
  if (t.length > TG_MSG_LIMIT) t = t.slice(0, TG_MSG_LIMIT - 16) + '\n…(길어서 줄임)';
  var payload = { chat_id: String(chatId), text: t, disable_web_page_preview: true };
  if (replyToMessageId) {
    payload.reply_to_message_id = replyToMessageId;
    payload.allow_sending_without_reply = true;
  }
  var r = tgApi_('sendMessage', payload, false);
  if (!r.ok) Logger.log('⚠️ 텔레그램 답장 발송 실패: ' + (r.description || r.error));
  return r;
}

function tgListTriggers_() {
  try {
    return (ScriptApp.getProjectTriggers() || []).filter(function (t) {
      try { return t.getHandlerFunction() === TG_TRIGGER_HANDLER; } catch (e) { return false; }
    });
  } catch (e) { return []; }
}

function tgRemoveTriggersInternal_() {
  var list = tgListTriggers_();
  var n = 0;
  for (var i = 0; i < list.length; i++) {
    try { ScriptApp.deleteTrigger(list[i]); n++; } catch (e) {}
  }
  return n;
}

/* =========================================================
 *  3. 초보자용 원클릭 도우미 (Apps Script 편집기에서 실행)
 * ========================================================= */

/**
 * 최근 봇이 받은 메시지의 방 ID·방 제목·보낸 사람을 실행 로그(Logger)로 출력합니다.
 * 사용법: 테스트 방에서 /ping 을 보낸 뒤 이 함수를 실행 → 로그에서 `방 ID: -100…` 복사
 *        → 스크립트 속성 TELEGRAM_ALLOWED_CHAT_IDS 에 붙여넣기.
 * (offset 을 보내지 않으므로 수집 대기 중인 메시지를 "확인 처리"하지 않습니다.)
 */
function findTelegramChatIds() {
  var token = tgToken_();
  if (!token) {
    var m0 = '❌ TELEGRAM_BOT_TOKEN 스크립트 속성이 없습니다.\n[프로젝트 설정 → 스크립트 속성]에 먼저 추가해 주세요.';
    Logger.log(m0);
    return m0;
  }
  var res = tgGetUpdates_(0, 0);
  if (!res.ok) {
    var m1 = '❌ 텔레그램에서 메시지를 받아오지 못했어요: ' + res.description
      + '\n• 토큰이 맞는지, 같은 토큰으로 다른 곳(웹훅 등)이 getUpdates 를 쓰고 있지 않은지 확인해 주세요.';
    Logger.log(m1);
    return m1;
  }
  var updates = Array.isArray(res.result) ? res.result : [];
  var map = {}, order = [];
  for (var i = 0; i < updates.length; i++) {
    var up = updates[i] || {};
    var msg = up.message || up.edited_message || {};
    var chat = msg.chat || {};
    if (chat.id === undefined || chat.id === null) continue;
    var cid = String(chat.id);
    if (!map[cid]) { map[cid] = { id: cid, chat: chat, msg: msg, date: 0 }; order.push(cid); }
    var dt = Number(msg.date || 0);
    if (dt >= map[cid].date) { map[cid].date = dt; map[cid].chat = chat; map[cid].msg = msg; }
  }
  var lines = ['=== 텔레그램 방 ID 찾기 (최근 봇이 받은 메시지) ==='];
  if (!order.length) {
    lines.push('아직 봇이 받은 메시지가 없어요.');
    lines.push('1) 봇을 초대한 테스트 방(또는 봇과의 1:1 대화)에서 /ping 을 보내 주세요.');
    lines.push('2) 몇 초 뒤 이 findTelegramChatIds 를 다시 실행하면 방 ID가 아래에 나옵니다.');
  } else {
    order.sort(function (a, b) { return (map[a].date || 0) - (map[b].date || 0); });
    for (var k = 0; k < order.length; k++) {
      var c = map[order[k]];
      var ch = c.chat;
      var title = tgChatTitle_(ch);
      lines.push((k + 1) + ') 방 ID: ' + c.id + '  [' + tgChatTypeLabel_(ch.type) + ']' + (title ? ' · ' + title : ''));
      var frm = c.msg.from || {};
      var who = tgSenderInfo_(frm).display || '알 수 없음';
      if (frm.username) who += ' (@' + frm.username + ')';
      lines.push('   보낸 사람: ' + who);
      var prev = String(c.msg.text || '').replace(/\s+/g, ' ');
      if (prev.length > 40) prev = prev.slice(0, 40) + '…';
      lines.push('   최근 메시지: ' + (prev || '(텍스트 없음)') + ' · ' + tgYmdKst_(c.date) + ' ' + tgHmKst_(c.date) + ' KST');
    }
    lines.push('');
    lines.push('▶ 허용할 방의 방 ID를 복사해 [프로젝트 설정 → 스크립트 속성]의 TELEGRAM_ALLOWED_CHAT_IDS 에 넣으세요.');
    lines.push('   (여러 방이면 쉼표로 구분. 위 목록의 ID 나열: ' + order.map(function (x) { return map[x].id; }).join(',') + ')');
    lines.push('   ⚠️ 허용할 방의 ID만 넣으세요. 다른 방 ID까지 넣으면 그 방 메시지도 처리됩니다.');
  }
  var cur = tgAllowedChatIds_();
  lines.push('');
  lines.push('현재 TELEGRAM_ALLOWED_CHAT_IDS = ' + (cur.length ? cur.join(', ') : '(비어 있음)'));
  lines.push('※ 이미 1분 트리거가 켜져 있으면 /ping 이 다음 수집 때 이미 확인 처리돼 목록에 안 보일 수 있어요. 그럴 땐 removeTelegramTrigger 로 잠시 끄고 다시 실행하세요.');
  var out = lines.join('\n');
  Logger.log(out);
  return out;
}

function tgChatTitle_(chat) {
  chat = chat || {};
  if (chat.title) return String(chat.title);
  var f = chat.first_name || '', l = chat.last_name || '';
  var nm = [f, l].filter(Boolean).join(' ').trim();
  if (nm) return nm;
  if (chat.username) return '@' + chat.username;
  return '';
}

function tgChatTypeLabel_(type) {
  if (type === 'private') return '1:1 대화';
  if (type === 'group') return '그룹';
  if (type === 'supergroup') return '단체방(슈퍼그룹)';
  if (type === 'channel') return '채널';
  return '알 수 없음';
}

/**
 * 봇 자가 점검: 토큰·getMe·허용 방 ID·시트 연결·1분 트리거 상태를 확인하고,
 * 허용 방이 있으면 짧은 테스트 메시지를 보냅니다. (토큰 값은 로그에 출력하지 않음)
 */
function testTelegramBot() {
  var lines = ['=== 텔레그램 봇 자가 점검 ==='];
  var problems = 0;
  var token = tgToken_();
  if (!token) {
    lines.push('❌ TELEGRAM_BOT_TOKEN: 없음 — [프로젝트 설정 → 스크립트 속성]에 추가해 주세요.');
    problems++;
  } else {
    lines.push('✅ TELEGRAM_BOT_TOKEN: 설정됨 (' + token.length + '자, 값은 표시하지 않아요)');
    var me = tgApi_('getMe', {}, false);
    if (me.ok && me.result) {
      lines.push('✅ getMe: @' + (me.result.username || '?') + ' (봇 id ' + (me.result.id || '?') + ')');
      var wantUser = tgBotUsername_();
      if (me.result.username && String(me.result.username).toLowerCase() !== wantUser) {
        lines.push('⚠️ 기본 봇 사용자 이름(' + TG_DEFAULT_USERNAME + ')과 실제 봇(@' + me.result.username + ')이 달라요. TELEGRAM_BOT_USERNAME 속성에 ' + me.result.username + ' 을 넣어 주세요.');
      }
    } else {
      lines.push('❌ getMe 실패: ' + (me.description || me.error) + ' — 토큰을 다시 복사해 넣어 보세요.');
      problems++;
    }
  }
  var allowed = tgAllowedChatIds_();
  if (allowed.length) lines.push('✅ TELEGRAM_ALLOWED_CHAT_IDS: ' + allowed.join(', '));
  else lines.push('⚠️ TELEGRAM_ALLOWED_CHAT_IDS: 비어 있음 — 방 ID를 넣기 전에는 아무것도 수집하지 않아요. (findTelegramChatIds 로 확인)');

  try {
    var students = readStudents_();
    var staff = readStaff_();
    var cal = readCalendar_();
    lines.push('✅ 시트 연결: students ' + students.length + '명 · staff ' + staff.length + '명 · teacher_calendar ' + cal.length + '건');
  } catch (e) {
    lines.push('❌ 시트 읽기 실패: ' + tgScrub_(e && e.message ? e.message : e, token));
    problems++;
  }

  var trigs = tgListTriggers_();
  if (trigs.length) lines.push('✅ 1분 트리거: 등록됨 (' + trigs.length + '개)');
  else lines.push('⚠️ 1분 트리거: 아직 없음 — setupTelegramTrigger 를 실행하세요.');

  if (token && allowed.length) {
    var txt = '✅ org-hr 텔레그램 봇 테스트 메시지 (' + tgNowKstLabel_() + ')';
    var sent = [];
    for (var i = 0; i < allowed.length; i++) {
      var r = tgSendMessage_(allowed[i], txt);
      sent.push(allowed[i] + (r.ok ? ' 성공' : ' 실패(' + (r.description || r.error) + ')'));
    }
    lines.push('📨 테스트 메시지: ' + sent.join(' / '));
  }
  lines.push(problems ? ('결과: ⚠️ 문제 ' + problems + '건 — 위 안내를 확인하세요.') : '결과: ✅ 정상');
  var out = lines.join('\n');
  Logger.log(out);
  return out;
}

/**
 * pollTelegramUpdates 를 1분마다 실행하는 시간 기반 트리거를 등록합니다.
 * (기존에 같은 트리거가 있으면 모두 정리한 뒤 1개만 남깁니다.)
 */
function setupTelegramTrigger() {
  var removed = tgRemoveTriggersInternal_();
  ScriptApp.newTrigger(TG_TRIGGER_HANDLER).timeBased().everyMinutes(1).create();
  var lines = ['✅ 1분마다 pollTelegramUpdates 가 실행되도록 트리거를 등록했어요.'];
  if (removed) lines.push('(기존에 있던 같은 트리거 ' + removed + '개는 정리했어요.)');
  if (!tgToken_()) lines.push('⚠️ TELEGRAM_BOT_TOKEN 속성이 아직 없어요 — 추가한 뒤 testTelegramBot 으로 확인하세요.');
  if (!tgAllowedChatIds_().length) lines.push('⚠️ TELEGRAM_ALLOWED_CHAT_IDS 속성이 비어 있어요 — findTelegramChatIds 로 방 ID를 찾아 넣기 전까지는 수집하지 않아요.');
  var out = lines.join('\n');
  Logger.log(out);
  return out;
}

/** 1분 트리거를 모두 해제합니다. (테스트 중단·방 ID 다시 찾기용) */
function removeTelegramTrigger() {
  var removed = tgRemoveTriggersInternal_();
  var out = removed
    ? ('🔕 텔레그램 1분 트리거 ' + removed + '개를 해제했어요. 자동 수집이 멈춥니다.')
    : '해제할 텔레그램 1분 트리거가 없어요.';
  Logger.log(out);
  return out;
}

/**
 * 텔레그램 입력창 `/` 자동완성 메뉴를 등록합니다 (setMyCommands).
 * 텔레그램 규칙상 메뉴 명령어 이름은 영문 소문자·숫자·밑줄만 넣을 수 있어
 * `/wd`, `/form`, `/ping`, `/help`, `/start` 로 등록합니다.
 * (봇은 한글 명령어 `/말씀데이트`, `/양식`, `/도움말` 도 그대로 처리합니다.)
 */
function registerBotCommands() {
  var cmds = [
    { command: 'wd', description: '말씀데이트 기록하기 (🪴말씀데이트🪴 양식 붙여넣기 · /wd 중1-1 홍길동 | 내용)' },
    { command: 'form', description: '말씀데이트 기록 양식 보기' },
    { command: 'ping', description: '연결 확인 · 이 방 ID 보기' },
    { command: 'help', description: '도움말' },
    { command: 'start', description: '봇 소개 · 도움말' }
  ];
  var r = tgApi_('setMyCommands', { commands: cmds }, false);
  var out;
  if (r.ok) {
    out = '✅ 텔레그램 / 메뉴에 /wd · /form · /ping · /help · /start 를 등록했어요.\n'
      + '(텔레그램 규칙상 자동완성 메뉴에는 영문 소문자·숫자·밑줄만 넣을 수 있어요. 봇은 /말씀데이트 · /양식 · /도움말 도 그대로 알아듣습니다.)';
  } else {
    out = '❌ 명령어 메뉴 등록 실패: ' + (r.description || r.error);
  }
  Logger.log(out);
  return out;
}

/* =========================================================
 *  4. 핵심 수집 — pollTelegramUpdates (1분 트리거)
 * ========================================================= */
function pollTelegramUpdates() {
  var token = tgToken_();
  if (!token) {
    Logger.log('⚠️ TELEGRAM_BOT_TOKEN 스크립트 속성이 없어 수집을 멈췄어요. [프로젝트 설정 → 스크립트 속성]에 추가해 주세요.');
    return { ok: false, error: 'no_token' };
  }
  var allowed = tgAllowedChatIds_();
  if (!allowed.length) {
    Logger.log('⚠️ TELEGRAM_ALLOWED_CHAT_IDS 가 비어 있어 수집을 멈췄어요. findTelegramChatIds 로 방 ID를 찾아 스크립트 속성에 넣어 주세요.');
    return { ok: false, error: 'no_allowed_chats' };
  }

  var lock = null, locked = true;
  try {
    lock = LockService.getScriptLock();
    if (lock && typeof lock.tryLock === 'function') locked = lock.tryLock(25000);
  } catch (e) { locked = true; }
  if (!locked) {
    Logger.log('⏳ 이전 수집이 아직 끝나지 않아 이번 실행은 건너뜁니다.');
    return { ok: true, skipped: 'locked' };
  }

  try {
    var props = tgProps_();
    var last = Number(props.getProperty(TG_PROP_LAST_UPDATE) || '0') || 0;
    var res = tgGetUpdates_(last > 0 ? last + 1 : 0, 0);
    if (!res.ok) {
      Logger.log('⚠️ getUpdates 실패: ' + (res.description || res.error));
      return { ok: false, error: res.error, description: res.description };
    }
    var updates = Array.isArray(res.result) ? res.result : [];
    var botUsername = tgBotUsername_();
    var envCache = null;
    var getEnv = function () { if (!envCache) envCache = tgLoadEnv_(); return envCache; };

    var maxId = last, recorded = 0, duplicates = 0, replies = 0, blocked = 0, ignored = 0, errors = 0;
    for (var i = 0; i < updates.length; i++) {
      var up = updates[i] || {};
      var uid = (up.update_id !== undefined && up.update_id !== null) ? Number(up.update_id) : NaN;
      try {
        var r = tgHandleUpdate_(up, allowed, botUsername, getEnv);
        if (r && r.kind === 'worddate' && r.code === 'recorded') recorded++;
        else if (r && r.kind === 'worddate' && r.code === 'duplicate') duplicates++;
        else if (r && (r.kind === 'ping' || r.kind === 'form' || r.kind === 'help')) replies++;
        else if (r && r.kind === 'blocked') blocked++;
        else ignored++;
      } catch (e) {
        errors++;
        Logger.log('⚠️ 업데이트 처리 오류: ' + tgScrub_(e && e.message ? e.message : e, token));
      }
      if (isFinite(uid) && uid > maxId) maxId = uid;
    }
    /* 허용되지 않은 방·무시한 메시지까지 포함해 오프셋을 전진시켜 같은 메시지를 다시 보지 않는다 */
    if (maxId > last) props.setProperty(TG_PROP_LAST_UPDATE, String(maxId));
    if (updates.length) {
      Logger.log('📥 텔레그램 수집: 받은 업데이트 ' + updates.length + '건 · 기록 ' + recorded + '건 · 중복 건너뜀 ' + duplicates
        + '건 · 답장 ' + replies + '건 · 무시 ' + ignored + '건 · 차단 방 ' + blocked + '건 · 오류 ' + errors
        + '건 (last update_id ' + maxId + ')');
    }
    return {
      ok: true, fetched: updates.length, recorded: recorded, duplicates: duplicates, replies: replies,
      ignored: ignored, blocked: blocked, errors: errors, lastUpdateId: maxId
    };
  } finally {
    try { if (lock && typeof lock.releaseLock === 'function') lock.releaseLock(); } catch (e2) {}
  }
}

/* 시트 데이터(학생·교직원·학년 목록)는 말씀데이트 메시지가 실제로 들어올 때만 한 번 읽는다 */
function tgLoadEnv_() {
  var token = tgToken_();
  var students = [], staff = [], grades = [];
  try { students = readStudents_(); } catch (e) { Logger.log('⚠️ students 시트를 읽지 못했어요: ' + tgScrub_(e && e.message ? e.message : e, token)); }
  try { staff = readStaff_(); } catch (e2) { Logger.log('⚠️ staff 시트를 읽지 못했어요: ' + tgScrub_(e2 && e2.message ? e2.message : e2, token)); }
  try { var cfg = readConfig_(); if (cfg && cfg.grades) grades = cfg.grades; } catch (e3) {}
  return { students: students, staff: staff, grades: grades };
}

/** 텔레그램 update 한 건 처리. 결과 요약 객체를 돌려준다. */
function tgHandleUpdate_(update, allowed, botUsername, getEnv) {
  var msg = update && (update.message || update.edited_message);
  if (!msg) return { kind: 'skip' };
  var chat = msg.chat || {};
  var chatId = (chat.id !== undefined && chat.id !== null) ? String(chat.id) : '';
  if (!chatId || allowed.indexOf(chatId) < 0) return { kind: 'blocked' };
  if (msg.from && msg.from.is_bot) return { kind: 'bot' };
  var text = typeof msg.text === 'string' ? msg.text : '';
  if (!text) return { kind: 'nontext' };

  var isEdited = !!(update.edited_message && !update.message);
  var det = tgDetectCommand_(text, botUsername);
  var fromBotReply = false;
  /* 봇의 확인 메시지에 답장한 경우 — 명령어 없이도 말씀데이트 본문으로 처리 (학생이 없으면 조용히 무시) */
  if (!det.kind && msg.reply_to_message && msg.reply_to_message.from && msg.reply_to_message.from.is_bot
      && String(msg.reply_to_message.from.username || '').toLowerCase() === botUsername) {
    det = { kind: 'worddate', body: String(text).replace(/\r\n?/g, '\n').trim(), command: '' };
    fromBotReply = true;
  }
  if (!det.kind) return { kind: 'ignored' };
  if (isEdited && det.kind !== 'worddate') return { kind: 'ignored' };
  /* 봇 메시지에 답장한 일반 대화("고마워·확인했어" 등)는 조용히 무시 — 학년·부서·|·'학생:' 같은 단서가 있을 때만 기록으로 본다 */
  if (fromBotReply && det.kind === 'worddate') {
    var rf = tgParseWordDateFields_(det.body, []);
    if (!rf.grade && !rf.department && !det.header && det.body.indexOf('|') < 0 && !/(?:^|\n)\s*(?:[^\n:：]{0,4})?학생\s*[:：]/.test(det.body)) return { kind: 'ignored' };
  }

  var replyTo = msg.message_id;
  if (det.kind === 'ping') { tgSendMessage_(chatId, tgPingText_(chatId), replyTo); return { kind: 'ping' }; }
  if (det.kind === 'form') { tgSendMessage_(chatId, tgFormText_(), replyTo); return { kind: 'form' }; }
  if (det.kind === 'help') { tgSendMessage_(chatId, tgHelpText_(), replyTo); return { kind: 'help' }; }
  if (det.kind !== 'worddate') return { kind: 'ignored' };
  /* 🪴말씀데이트🪴 헤더만 덩그러니 보냈으면 양식을 답장해 준다 */
  if (det.headerOnly) { tgSendMessage_(chatId, tgFormText_(), replyTo); return { kind: 'form' }; }

  var env = getEnv();
  var sender = tgSenderInfo_(msg.from);
  var out = tgProcessWordDate_(det.body, {
    students: env.students, staff: env.staff, grades: env.grades,
    chatId: chatId, messageId: msg.message_id,
    messageUnix: (typeof msg.date === 'number' ? msg.date : Math.floor(Date.now() / 1000)),
    senderName: sender.display, senderNames: sender.candidates
  });
  if (!out.ok) {
    if (fromBotReply && out.code === 'missing_student') return { kind: 'ignored' };
    if (out.reply) tgSendMessage_(chatId, out.reply, replyTo);
    return { kind: 'worddate', ok: false, code: out.code };
  }
  var saved = tgSaveWordDate_(out.record);
  if (!saved.ok) {
    tgSendMessage_(chatId, '⚠️ 확인은 됐는데 시트에 기록하지 못했어요: ' + (saved.error || '알 수 없는 오류') + '\n잠시 후 다시 보내 주세요.', replyTo);
    return { kind: 'worddate', ok: false, code: 'save_failed' };
  }
  if (saved.duplicate) return { kind: 'worddate', ok: true, code: 'duplicate' };
  tgSendMessage_(chatId, tgBuildSuccessReply_(out.record, saved.round), replyTo);
  return { kind: 'worddate', ok: true, code: 'recorded', id: saved.id, round: saved.round };
}

/* =========================================================
 *  5. 메시지 해석 — 명령어 · 날짜 · 학생 · 교사
 * ========================================================= */

/** 메시지가 명령어인지 판별. → { kind: 'worddate'|'form'|'help'|'ping'|'', body, mentioned, command } */
function tgDetectCommand_(text, botUsername) {
  var raw = String(text === null || text === undefined ? '' : text).replace(/\r\n?/g, '\n').trim();
  var res = { kind: '', body: '', mentioned: false, command: '' };
  if (!raw) return res;
  var bu = String(botUsername || TG_DEFAULT_USERNAME).toLowerCase();

  /* 1) 맨 앞이 @봇멘션 : "@worddatework_bot" 또는 "@worddatework_bot /wd ..." */
  var mm = /^@([A-Za-z0-9_]+)(?:\s+([\s\S]*))?$/.exec(raw);
  if (mm) {
    if (String(mm[1]).toLowerCase() !== bu) return res;   /* 다른 봇 멘션은 무시 */
    var after = String(mm[2] || '').trim();
    if (!after) { res.kind = 'help'; res.mentioned = true; return res; }
    var inner = tgDetectCommand_(after, botUsername);
    if (inner.kind) { inner.mentioned = true; return inner; }
    res.kind = 'worddate';
    res.body = after;
    res.mentioned = true;
    return res;
  }

  /* 2) /명령어[@봇] [본문] */
  var m = /^\/([^\s@]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/.exec(raw);
  if (!m) {
    /* 3) 명령어 없이 🪴말씀데이트🪴 헤더 줄로 시작하는 긴 양식 ('말씀데이트 양식' 은 양식 보내기) */
    var firstLine = '';
    var rawLines = raw.split('\n');
    for (var li = 0; li < rawLines.length; li++) { if (String(rawLines[li]).trim()) { firstLine = String(rawLines[li]).trim(); break; } }
    var hdr = firstLine ? tgWordDateHeaderMatch_(firstLine) : null;
    if (hdr === '양식') { res.kind = 'form'; res.command = '양식'; return res; }
    if (hdr !== null) {
      res.kind = 'worddate';
      res.body = raw;
      res.header = true;
      res.headerOnly = tgWordDateHeaderOnly_(raw);
      return res;
    }
    return res;
  }
  if (m[2] && String(m[2]).toLowerCase() !== bu) return res;   /* 다른 봇을 향한 명령은 무시 */
  if (m[2]) res.mentioned = true;
  var cmd = String(m[1] || '').toLowerCase();
  res.command = cmd;
  res.body = String(m[3] || '').trim();
  if (TG_CMD_PING_.indexOf(cmd) >= 0) res.kind = 'ping';
  else if (TG_CMD_FORM_.indexOf(cmd) >= 0) res.kind = 'form';
  else if (TG_CMD_HELP_.indexOf(cmd) >= 0) res.kind = 'help';
  else if (TG_CMD_WORDDATE_.indexOf(cmd) >= 0) res.kind = 'worddate';
  return res;
}

/* =========================================================
 *  5-1. 긴 양식(🪴말씀데이트🪴) · 🔸소속 줄임 표기 파서
 * ========================================================= */

/* 장식 이모지·기호를 벗겨 헤더 문구만 남긴다 (헤더 줄 인식용) */
function tgStripDecorLine_(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/[\uFE0E\uFE0F]/g, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{2190}-\u{21FF}]/gu, ' ')
    .replace(/[\[\]\(\)\{\}<>〈〉《》「」『』【】"'`~^*_|•·\-–—+=#:：]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* 헤더 줄이면 수정어('' = 단독, '보고서' … '양식')를 돌려주고, 아니면 null */
function tgWordDateHeaderMatch_(line) {
  var core = tgStripDecorLine_(line);
  if (!core) return null;
  var m = TG_WD_HEADER_RE_.exec(core);
  if (!m) return null;
  return m[1] ? String(m[1]) : '';
}

/* 메시지 전체가 헤더 한 줄뿐인지 */
function tgWordDateHeaderOnly_(raw) {
  var lines = String(raw === null || raw === undefined ? '' : raw).replace(/\r\n?/g, '\n').split('\n');
  var seen = false;
  for (var i = 0; i < lines.length; i++) {
    var t = String(lines[i]).trim();
    if (!t) continue;
    if (!seen) { seen = true; continue; }
    return false;
  }
  return seen;
}

/* '2026.12.29(1회차)' · '2026-12-29 1회' → { datePart:'2026.12.29', round:1 } */
function tgExtractRound_(raw) {
  var s = String(raw === null || raw === undefined ? '' : raw).trim();
  var m = /[\(\（]?\s*(\d{1,3})\s*회\s*차?\s*[\)\）]?\s*$/.exec(s);
  if (m) return { datePart: s.slice(0, m.index).trim(), round: Number(m[1]) || 0 };
  return { datePart: s, round: 0 };
}

/**
 * 🔸소속 줄임 표기 → { grade, department }
 *  중1-1 · 중1-1부 · 중1/1 · 중1 1부 · 중1-1반 · 중1 1반 · 중1 1 · 중1/1부 → 중1 / 1부
 *  고2B-3 · 고2b-3부 · 고2B 3부 · 고3A-10 · 고3a-10부 → 고2B / 3부 · 고3A / 10부
 *  grades 목록이 있으면 대소문자·표기를 목록 원문에 맞춘다.
 */
function tgSplitAffiliation_(raw, grades) {
  var s = String(raw === null || raw === undefined ? '' : raw).replace(/\u00A0/g, ' ').replace(/／/g, '/').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  var grade = '', rest = '';
  var m = /^((?:유|초|중|고)\s*\d+\s?[A-Za-z]?|\d+\s*학년)/.exec(s);
  if (m) {
    grade = m[1].replace(/\s+/g, '');
    rest = s.slice(m[0].length).trim();
  } else {
    var list = (grades || []).map(String).sort(function (a, b) { return b.length - a.length; });
    for (var i = 0; i < list.length; i++) {
      var g = list[i].replace(/\s+/g, '');
      if (g && s.toUpperCase().indexOf(g.toUpperCase()) === 0) { grade = list[i]; rest = s.slice(g.length).trim(); break; }
    }
  }
  if (!grade) {
    var dm = /^(\d{1,2})\s*(?:부|반)?$/.exec(s);
    if (dm) return { grade: '', department: Number(dm[1]) + '부' };
    return null;
  }
  var gFinal = grade;
  var gu = grade.replace(/\s+/g, '').toUpperCase();
  var gl = grades || [];
  for (var j = 0; j < gl.length; j++) {
    if (String(gl[j]).replace(/\s+/g, '').toUpperCase() === gu) { gFinal = String(gl[j]); break; }
  }
  rest = rest.replace(/^[\-\/·,.:_]+/, '').trim();
  var dept = '';
  if (rest) {
    var r = rest.replace(/\s+/g, '');
    var dm2 = /^(\d{1,2})(?:부|반)?$/.exec(r);
    if (dm2) dept = Number(dm2[1]) + '부';
    else if (/^\d{1,2}부$/.test(r)) dept = r;
    else if (/(부|반)$/.test(r) && r.length <= 12) dept = r.replace(/반$/, '부');
  }
  return { grade: gFinal, department: dept };
}

/* '1' · '1반' · '1부' → '1부' (그 밖의 부서 이름은 그대로) */
function tgNormalizeDepartment_(raw) {
  var s = String(raw === null || raw === undefined ? '' : raw).replace(/\s+/g, '').trim();
  if (!s) return '';
  var m = /^(\d{1,2})(?:부|반)?$/.exec(s);
  if (m) return Number(m[1]) + '부';
  return s;
}

/* 이해도 → '상' | '중' | '하' (app.js WORD_DATE_UNDERSTANDING) */
function tgNormalizeUnderstanding_(raw) {
  var s = String(raw === null || raw === undefined ? '' : raw).replace(/[\uFE0F\s]/g, '').replace(/^[:：]+/, '').trim();
  if (!s) return '';
  if (/^상/.test(s)) return '상';
  if (/^중/.test(s)) return '중';
  if (/^하/.test(s)) return '하';
  if (/(높음|높다|좋음|우수)/.test(s)) return '상';
  if (/(보통|중간)/.test(s)) return '중';
  if (/(낮음|낮다|부족|어려움)/.test(s)) return '하';
  return '';
}

function tgStripBullet_(raw) {
  return String(raw === null || raw === undefined ? '' : raw)
    .replace(/^\s*(?:[-–—•·▪◦*●○◆◇▶▷]|🔸|🔹)\s*/, '').trim();
}
function tgStripNumberPrefix_(raw) {
  return String(raw === null || raw === undefined ? '' : raw).replace(/^\s*\d{1,2}\s*[.)．]\s*/, '').trim();
}

/* ⭕️/⭕/O/✔/✅ → true · ❌/✖/X → false · 표시가 없으면 null */
function tgParseMark_(raw) {
  var s = String(raw === null || raw === undefined ? '' : raw).replace(/[\s\uFE0F]/g, '');
  if (!s) return null;
  if (/[❌✖✗✘×❎]/.test(s)) return false;
  if (/[⭕○◯✔✅✓☑]/.test(s)) return true;
  if (s === 'O' || s === 'o') return true;
  if (s === 'X' || s === 'x') return false;
  return null;
}

/* 줄 끝의 (⭕️) · (❌) · 맨 끝 ⭕ 같은 달성 표시를 떼어낸다 */
function tgSplitTrailingMark_(raw) {
  var s = String(raw === null || raw === undefined ? '' : raw).replace(/\uFE0F/g, '').trim();
  var m = /[\s]*[\(\（]\s*([⭕○◯Oo✔✅✓☑❌✖✗✘Xx×❎\s]+)\s*[\)\）]\s*$/.exec(s);
  if (m) {
    var d1 = tgParseMark_(m[1]);
    if (d1 !== null) return { text: s.slice(0, m.index).trim(), done: d1, hasMark: true };
  }
  var m2 = /(?:^|\s)([⭕○◯✔✅✓☑❌✖✗✘×❎])\s*$/.exec(s);
  if (m2) {
    var d2 = tgParseMark_(m2[1]);
    if (d2 !== null) return { text: s.slice(0, m2.index).trim(), done: d2, hasMark: true };
  }
  return { text: s, done: false, hasMark: false };
}

/* '- 1회차: 하나님의 존재성' → { round:1, title:'하나님의 존재성' } (회차 없으면 round 0 → 저장 시 현재 회차로 채움) */
function tgParseTitleLine_(line) {
  var s = tgStripBullet_(line).replace(/^[-–—·•▪◦*]\s*/, '').trim();
  if (!s || /^없음$/.test(s) || /^[-–—]$/.test(s)) return null;
  var m = /^(?:(\d{1,3})\s*회\s*차?)\s*[:：.\-)]?\s*(.*)$/.exec(s);
  if (m) {
    var title = String(m[2] || '').trim();
    if (!title) return null;
    return { round: Number(m[1]) || 0, title: title };
  }
  return { round: 0, title: s };
}

function tgClampStr_(v, max) {
  var s = String(v === null || v === undefined ? '' : v).trim();
  return s.length > max ? s.slice(0, max) : s;
}

function tgTextNorm_(s) {
  return String(s === null || s === undefined ? '' : s).replace(/[\s\.\,\(\)\[\]\{\}~·\-–—"'`?!:;…]/g, '').toLowerCase();
}
function tgBigrams_(s) {
  var out = [], str = String(s || '');
  for (var i = 0; i < str.length - 1; i++) out.push(str.slice(i, i + 2));
  return out;
}
/* 두 문구가 같은 말인지 점수(0~1) — 정확 일치 1 · 포함 0.9 · 두 글자 묶음 겹침 비율 */
function tgTextScore_(a, b) {
  var x = tgTextNorm_(a), y = tgTextNorm_(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length >= 4 && y.length >= 4 && (x.indexOf(y) >= 0 || y.indexOf(x) >= 0)) return 0.9;
  var ax = tgBigrams_(x), by = tgBigrams_(y);
  if (!ax.length || !by.length) return 0;
  var map = {}, i, hit = 0;
  for (i = 0; i < ax.length; i++) map[ax[i]] = (map[ax[i]] || 0) + 1;
  for (i = 0; i < by.length; i++) { if (map[by[i]]) { hit++; map[by[i]]--; } }
  var uni = ax.length + by.length - hit;
  return uni ? hit / uni : 0;
}

function tgStageDef_(stage) {
  var n = Number(stage);
  for (var i = 0; i < TG_STAGE_DEFS_.length; i++) if (TG_STAGE_DEFS_[i].stage === n) return TG_STAGE_DEFS_[i];
  return null;
}

/* 현단계 체크 줄 → app.js STAGE_DEFS 항목 id (예 '0-1') */
function tgMatchStageItemId_(def, text, index, used) {
  if (!def || !def.items || !def.items.length) return String(def ? def.stage : 0) + '-' + (index + 1);
  var best = -1, bs = 0;
  for (var i = 0; i < def.items.length; i++) {
    if (used && used[def.items[i].id]) continue;
    var sc = tgTextScore_(text, def.items[i].text);
    if (sc > bs) { bs = sc; best = i; }
  }
  if (best >= 0 && bs >= 0.3) return def.items[best].id;
  if (index < def.items.length && !(used && used[def.items[index].id])) return def.items[index].id;
  return String(def.stage) + '-' + (index + 1);
}

function tgResolveStageItems_(stage, items) {
  var def = tgStageDef_(stage);
  var out = [], used = {};
  var list = items || [];
  for (var i = 0; i < list.length && out.length < 20; i++) {
    var it = list[i] || {};
    var text = tgClampStr_(it.text, 300);
    if (!text) continue;
    var id = tgMatchStageItemId_(def, text, i, used);
    used[id] = true;
    out.push({ id: String(id).slice(0, 12), text: text, checked: it.checked === true });
  }
  return out;
}

/* 2. 학습목표(텍스트)와 4. 학습목표 달성여부(⭕️/❌) → app.js goals:[{text,done}]
 *  4번만 있고 2번이 비었으면 4번 문구에서 목표를 채운다. */
function tgMergeGoals_(goalTexts, achItems) {
  var goals = [], used = [];
  var gt = goalTexts || [], at = achItems || [];
  for (var g = 0; g < gt.length; g++) {
    var t0 = tgClampStr_(gt[g], 300);
    if (t0) { goals.push({ text: t0, done: false }); used.push(false); }
  }
  for (var k = 0; k < at.length; k++) {
    var a = at[k] || {};
    var text = tgClampStr_(a.text, 300);
    if (!text) continue;
    var done = a.checked === true;
    var best = -1, bs = 0;
    for (var i = 0; i < goals.length; i++) {
      if (used[i]) continue;
      var sc = tgTextScore_(text, goals[i].text);
      if (sc > bs) { bs = sc; best = i; }
    }
    if (best >= 0 && bs >= 0.3) { used[best] = true; goals[best].done = done; }
    else if (goals.length === at.length && k < goals.length && !used[k]) { used[k] = true; goals[k].done = done; }
    else { goals.push({ text: text, done: done }); used.push(true); }
  }
  return goals.slice(0, 30);
}

/* 번호 섹션 제목 → 내부 상태 이름 */
function tgSectionFromHeader_(rest) {
  var s = String(rest || '');
  if (/반응/.test(s)) return 'reaction';            /* 6. 반응(달성여부와 이해도의 근거 포함) → 달성여부보다 먼저 */
  if (/달성\s*여부|달성여부/.test(s)) return 'achievements';
  if (/학습\s*목표/.test(s)) return 'goals';
  if (/제목/.test(s)) return 'titles';
  if (/이해도/.test(s)) return 'understanding';
  if (/다음\s*만남/.test(s)) return 'next';
  if (/특이\s*사항/.test(s)) return 'notes';
  if (/내용/.test(s)) return 'content';
  if (/현\s*단\s*계/.test(s)) return 'stage';
  return '';
}

/* 긴 양식(🪴말씀데이트🪴 헤더 · 현단계 · 번호 섹션)인지 판별 */
function tgLooksLikeLongWordDate_(raw) {
  var lines = String(raw === null || raw === undefined ? '' : raw).replace(/\r\n?/g, '\n').split('\n');
  var seen = 0;
  for (var i = 0; i < lines.length && seen < 40; i++) {
    var t = String(lines[i]).trim();
    if (!t) continue;
    seen++;
    if (tgWordDateHeaderMatch_(t) !== null) return true;
    if (/^(?:🔸|🔹|▪|📍|•|\*|-)?\s*(?:현\s*단\s*계|현\s*상\s*황)\s*[:：]/.test(t)) return true;
    if (/^\d{1,2}\s*[.)．]\s*(?:제목|학습\s*목표|내용|이해도|반응|다음\s*만남|특이\s*사항|달성\s*여부)/.test(t)) return true;
  }
  return false;
}

var TG_WD_LONG_FIELDS_ = {
  '이름': 'name', '성명': 'name', '학생': 'name', '학생이름': 'name', '대상': 'name', '대상자': 'name', 'name': 'name',
  '소속': 'affil', '소속학년': 'affil',
  '학년': 'grade', 'grade': 'grade',
  '부서': 'department', '반': 'department', '학급': 'department', 'department': 'department', 'dept': 'department',
  '교사': 'teacher', '작성교사': 'teacher', '작성자': 'teacher', '선생님': 'teacher', '담당교사': 'teacher', '담당': 'teacher', 'teacher': 'teacher',
  '만남일': 'dateRaw', '만남일자': 'dateRaw', '날짜': 'dateRaw', '일자': 'dateRaw', '만난날': 'dateRaw', 'date': 'dateRaw',
  '장소': 'place', '만난곳': 'place', 'place': 'place',
  '현상황': 'situation', '상황': 'situation', 'situation': 'situation',
  '현단계': 'stageRaw', '단계': 'stageRaw',
  '이해도': 'understanding', 'understanding': 'understanding',
  '반응': 'reaction', 'reaction': 'reaction',
  '다음만남일': 'nextDateRaw', '다음만남': 'nextDateRaw', '다음만남일자': 'nextDateRaw',
  '특이사항': 'notes', '특이': 'notes', '비고': 'notes', 'notes': 'notes',
  '내용': 'content', '나눔': 'content', '나눔내용': 'content', '메모': 'content', 'content': 'content',
  '시간': 'timeRaw', '만난시간': 'timeRaw', 'time': 'timeRaw'
};

/* '🔸현단계: 0단계(교사에게 마음열기)' → stage · stage_title */
function tgApplyStageHeader_(L, value) {
  var v = String(value === null || value === undefined ? '' : value).trim();
  var sm = /(\d{1,2})\s*단\s*계/.exec(v);
  var st = sm ? Number(sm[1]) : Number((/^\s*(\d{1,2})/.exec(v) || [])[1]);
  if (isFinite(st)) L.stage = Math.max(0, Math.min(8, Math.floor(st)));
  var tm = /[\(\（]([^()（）]+)[\)\）]/.exec(v);
  if (tm && !/^\s*(?:외적|상|중|하|⭕|❌)/.test(tm[1])) L.stageTitle = String(tm[1]).trim();
  if (!L.stageTitle) { var def = tgStageDef_(L.stage); if (def) L.stageTitle = def.title; }
}

/* 🪴말씀데이트🪴 긴 양식(8개 항목 전체) 파서 → 필드 객체 L */
function tgParseWordDateLong_(raw, grades) {
  var lines = String(raw === null || raw === undefined ? '' : raw).replace(/\r\n?/g, '\n').split('\n');
  var L = {
    name: '', affil: '', grade: '', department: '', teacher: '', dateRaw: '', round: 0,
    place: '', situation: '', stage: 0, stageTitle: '', stageItems: [],
    titles: [], goalTexts: [], achievementItems: [],
    content: '', understanding: '', reaction: '', nextDateRaw: '', notes: '',
    startTime: '', endTime: '', headerSeen: false
  };
  var state = '';
  var sLines = [], cLines = [], rLines = [], nLines = [], nextLines = [];
  for (var i = 0; i < lines.length; i++) {
    var t = String(lines[i] || '').trim();
    if (!t) continue;
    /* 안내 문구(※ …)나 구분선을 만나면 지금 블록을 끝낸다 */
    if (/^(?:※|▶\s*안내|안\s*내\s*[:：]|—{2,}|-{3,}|={3,}|_{3,})/.test(t)) { state = ''; continue; }
    /* 🪴말씀데이트🪴 헤더 줄은 건너뛴다 */
    if (tgWordDateHeaderMatch_(t) !== null) { L.headerSeen = true; continue; }

    /* 1) '🔸이름: 값' 필드 줄 */
    var fm = /^([^:：]{1,24})\s*[:：]\s*(.*)$/.exec(t);
    if (fm) {
      var fk = TG_WD_LONG_FIELDS_[tgKeyToken_(fm[1])] || '';
      if (fk) {
        var fv = String(fm[2] || '').trim();
        if (fk === 'situation') { state = 'situation'; if (fv) sLines.push(fv); }
        else if (fk === 'content') { state = 'content'; if (fv) cLines.push(fv); }
        else if (fk === 'stageRaw') { state = 'stage'; tgApplyStageHeader_(L, fv); }
        else if (fk === 'timeRaw') { var tr = tgParseTimeRange_(fv); if (tr) { L.startTime = tr.start; L.endTime = tr.end; } state = ''; }
        else if (fk === 'understanding') { state = ''; L.understanding = tgNormalizeUnderstanding_(fv); }
        else if (fk === 'reaction') { state = 'reaction'; if (fv) rLines.push(tgStripBullet_(fv)); }
        else if (fk === 'notes') { state = 'notes'; if (fv) nLines.push(tgStripBullet_(fv)); }
        else if (fk === 'dateRaw') { state = ''; var rr = tgExtractRound_(fv); L.dateRaw = rr.datePart; if (rr.round) L.round = rr.round; }
        else { state = ''; if (!L[fk]) L[fk] = fv; }
        continue;
      }
    }

    /* 2) '1. 제목' · '5. 이해도: 중' 번호 섹션 / '1) 항목(⭕️)' 현단계 체크 줄 */
    var nm = /^(\d{1,2})\s*([.)．])\s*(.*)$/.exec(t);
    if (nm) {
      var sep = nm[2], rest = String(nm[3] || '').trim();
      var markInfo = tgSplitTrailingMark_(rest);
      if (sep === ')' && (state === 'stage' || (!state && markInfo.hasMark)) && markInfo.hasMark) {
        if (markInfo.text) L.stageItems.push({ text: markInfo.text, checked: markInfo.done === true });
        continue;
      }
      var sec = tgSectionFromHeader_(rest);
      if (sec && (sep !== ')' || /^(?:제목|학습\s*목표|내용|이해도|반응|다음\s*만남|특이\s*사항|달성\s*여부)/.test(rest))) {
        state = sec;
        if (sec === 'understanding') L.understanding = tgNormalizeUnderstanding_(String(rest).replace(/^.*?이해도\s*[:：]?\s*/, ''));
        continue;
      }
    }

    /* 3) 지금 블록에 이어 붙이기 */
    if (state === 'situation') { sLines.push(t); }
    else if (state === 'stage') {
      var stm = tgSplitTrailingMark_(tgStripNumberPrefix_(tgStripBullet_(t)));
      if (stm.text) L.stageItems.push({ text: stm.text, checked: stm.done === true });
    }
    else if (state === 'titles') {
      var ti = tgParseTitleLine_(t);
      if (ti) L.titles.push(ti);
    }
    else if (state === 'goals') {
      var gv = tgStripBullet_(t);
      if (gv && !/^없음$/.test(gv) && !/^[-–—]$/.test(gv)) L.goalTexts.push(gv);
    }
    else if (state === 'content') { cLines.push(t); }
    else if (state === 'achievements') {
      var am = tgSplitTrailingMark_(tgStripBullet_(t));
      if (am.text && !/^없음$/.test(am.text) && !/^[-–—]$/.test(am.text)) L.achievementItems.push({ text: am.text, checked: am.done === true });
    }
    else if (state === 'reaction') { rLines.push(tgStripBullet_(t)); }
    else if (state === 'next') { nextLines.push(tgStripBullet_(t)); }
    else if (state === 'notes') { nLines.push(tgStripBullet_(t)); }
  }
  L.situation = sLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  L.content = cLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  L.reaction = rLines.filter(function (x) { return x !== ''; }).join('\n').trim();
  L.notes = nLines.filter(function (x) { return x !== ''; }).join('\n').trim();
  L.nextDateRaw = nextLines.length ? String(nextLines[0] || '').trim() : '';
  return L;
}

/* 파싱 필드 → word_date_report 자료 구조 (app.js normalizeWordDateReport 와 같은 키) */
function tgBuildWordDateReportData_(fields, st, contentText, messageUnix) {
  fields = fields || {};
  var rep = {
    name: String((st && st.name) || fields.student || '').slice(0, 40),
    place: tgClampStr_(fields.place, 120),
    situation: tgClampStr_(fields.situation, 1000),
    round: Number(fields.round) || 0,
    stage: 0, stage_title: '',
    stage_items: [], titles: [], goals: [],
    content: tgClampStr_(contentText || fields.content, 2000),
    understanding: '', reaction: '', next_date: '', notes: ''
  };
  var hasStageField = fields.stage !== undefined && fields.stage !== null && fields.stage !== '';
  var stg = Number(fields.stage);
  if (hasStageField && isFinite(stg) && stg >= 0 && stg <= 8) {
    rep.stage = Math.floor(stg);
    rep.stage_title = tgClampStr_(fields.stageTitle, 120);
    rep.stage_items = tgResolveStageItems_(rep.stage, fields.stageItems || []);
  }
  if (fields.titles && fields.titles.length) {
    rep.titles = fields.titles.map(function (t) {
      return { round: Number(t.round) || 0, title: tgClampStr_(t.title, 160) };
    }).filter(function (t) { return !!t.title; }).slice(0, 80);
  }
  if ((fields.goalTexts && fields.goalTexts.length) || (fields.achievementItems && fields.achievementItems.length)) {
    rep.goals = tgMergeGoals_(fields.goalTexts || [], fields.achievementItems || []);
  }
  rep.understanding = tgNormalizeUnderstanding_(fields.understanding);
  rep.reaction = tgClampStr_(fields.reaction, 2000);
  rep.notes = tgClampStr_(fields.notes, 1000);
  var ndRaw = String(fields.nextDateRaw || '').trim();
  if (ndRaw) {
    var nd = tgParseDate_(ndRaw, messageUnix);
    if (/^\d{4}-\d{2}-\d{2}$/.test(nd)) rep.next_date = nd;
  }
  return rep;
}

/* 이번 회차 제목 (titles 의 round === 회차, 없으면 마지막 제목) */
function tgCurrentRoundTitle_(rep, round) {
  if (!rep || !rep.titles || !rep.titles.length) return '';
  var list = rep.titles;
  var r = Number(round) || 0;
  for (var i = 0; i < list.length; i++) {
    if (!list[i] || !list[i].title) continue;
    var tr = Number(list[i].round) || 0;
    if (tr === r || tr === 0) return String(list[i].title);
  }
  for (var j = list.length - 1; j >= 0; j--) if (list[j] && list[j].title) return String(list[j].title);
  return '';
}

/* 캘린더 title 컬럼(60자 제한): '말씀데이트 — 학생' + 이번 회차 제목이 있으면 ' · 제목' */
function tgCalendarTitle_(record, round) {
  var base = '말씀데이트 — ' + String((record && record.studentName) || '');
  var rt = tgCurrentRoundTitle_(record && record.report, round);
  if (rt) base += ' · ' + rt;
  return base.slice(0, 60);
}

/* Code.gs wordDateSerialize_ 는 16,000자 제한 → 넘치면 긴 본문부터 줄여 15,000자 이하로 */
function tgShrinkWordDateReport_(rep) {
  var s = JSON.stringify(rep);
  if (s.length <= 15000) return rep;
  var keys = ['reaction', 'notes', 'situation', 'content'];
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (rep[k] && rep[k].length > 400) { rep[k] = rep[k].slice(0, 400) + '…'; s = JSON.stringify(rep); if (s.length <= 15000) return rep; }
  }
  rep.goals = (rep.goals || []).slice(0, 10);
  rep.stage_items = (rep.stage_items || []).slice(0, 10);
  rep.titles = (rep.titles || []).slice(0, 20);
  return rep;
}

function tgKeyToken_(k) {
  return String(k === null || k === undefined ? '' : k).toLowerCase().replace(/[^가-힣a-z0-9]/g, '');
}

/** "19:00~20:00" · "19시 30분" 같은 시간 표기 → { start:'HH:MM', end:'HH:MM'|'' } 또는 null */
function tgParseTimeRange_(raw) {
  var s = String(raw || '').trim();
  if (!s) return null;
  var re = /(\d{1,2})\s*(?:[:시])\s*(\d{1,2})?\s*분?/g;
  var found = [];
  var m;
  while ((m = re.exec(s))) {
    var hh = Number(m[1]);
    var mm = (m[2] === undefined || m[2] === '') ? 0 : Number(m[2]);
    if (!(hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59)) continue;
    found.push(tgPad2_(hh) + ':' + tgPad2_(mm));
    if (found.length >= 2) break;
  }
  if (!found.length) return null;
  if (found.length === 1) return { start: found[0], end: '' };
  if (found[1] <= found[0]) return { start: found[0], end: '' };
  return { start: found[0], end: found[1] };
}

function tgValidYmd_(y, m, d) {
  if (!(y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
  var dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * 날짜 문자열 해석 → 'YYYY-MM-DD' 또는 ''(잘못된 값).
 * 비어 있으면 메시지 전송일(한국 시간 yyyy-MM-dd).
 * 지원: 2026-12-29 · 2026.12.29 · 2026/12/29 · 2026년 12월 29일 · 12/29 · 12월 29일 · 오늘 · 어제
 */
function tgParseDate_(raw, messageUnix) {
  var s = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!s) return tgYmdKst_(messageUnix);
  s = s.replace(/\s+/g, '');
  if (s === '오늘') return tgYmdKst_(messageUnix);
  if (s === '어제') return tgYmdKst_(Number(messageUnix) - 86400);
  var m = /^(\d{4})[-.\/년](\d{1,2})[-.\/월](\d{1,2})일?$/.exec(s);
  if (m) {
    var y1 = Number(m[1]), m1 = Number(m[2]), d1 = Number(m[3]);
    return tgValidYmd_(y1, m1, d1) ? (y1 + '-' + tgPad2_(m1) + '-' + tgPad2_(d1)) : '';
  }
  m = /^(\d{1,2})[-.\/월](\d{1,2})일?$/.exec(s);
  if (m) {
    var base = tgKstParts_(messageUnix);
    var y2 = base.y, m2 = Number(m[1]), d2 = Number(m[2]);
    return tgValidYmd_(y2, m2, d2) ? (y2 + '-' + tgPad2_(m2) + '-' + tgPad2_(d2)) : '';
  }
  return '';
}

function tgNormalizeGrade_(raw, grades) {
  var s = String(raw === null || raw === undefined ? '' : raw).replace(/\s+/g, '').toUpperCase();
  if (!s) return '';
  var list = grades || [];
  for (var i = 0; i < list.length; i++) {
    if (String(list[i]).replace(/\s+/g, '').toUpperCase() === s) return String(list[i]);
  }
  return s;
}

function tgLooksLikeGrade_(tok, grades) {
  var t = String(tok || '').replace(/\s+/g, '').toUpperCase();
  if (!t) return false;
  var list = grades || [];
  for (var i = 0; i < list.length; i++) {
    if (String(list[i]).replace(/\s+/g, '').toUpperCase() === t) return true;
  }
  return /^(유|초|중|고)\d+[A-Z가-힣]?$/.test(t) || /^\d+학년$/.test(t);
}
function tgLooksLikeDept_(tok) {
  return /(부|팀|반)$/.test(String(tok || '').trim());
}

function tgTrailingParenRegex_() {
  return /\s*[\(（]\s*(?:작성\s*)?(?:교사|담당교사|담당|선생님|작성자)?\s*[:：]?\s*([가-힣]{2,6}|[A-Za-z]{2,20})\s*[\)）]\s*$/;
}
function tgStripTrailingParen_(s) {
  return String(s || '').replace(tgTrailingParenRegex_(), '').trim();
}

/**
 * /말씀데이트 본문 → 필드.
 *  · 여러 줄 양식: `날짜: … / 학년: … / 부서: … / 학생: … / 교사: … / 내용: …` (내용은 다음 줄 이어 쓰기 가능)
 *  · 한 줄 형식 : `[날짜] 학년 부서 학생 | 내용 (교사)` · `학년 부서 학생 내용` · `학생 | 내용`
 */
function tgParseWordDateFields_(body, grades) {
  var raw = String(body === null || body === undefined ? '' : body).replace(/\r\n?/g, '\n').trim();
  var out = {
    dateRaw: '', grade: '', department: '', student: '', teacher: '', content: '',
    startTime: '', endTime: '', teacherCandidate: '', source: 'line', affil: ''
  };
  if (!raw) return out;

  /* 🪴말씀데이트🪴 긴 양식(헤더 · 현단계 · 번호 섹션)은 전용 파서로 */
  if (tgLooksLikeLongWordDate_(raw)) {
    var L = tgParseWordDateLong_(raw, grades);
    var lgrade = String(L.grade || '').trim();
    var ldept = String(L.department || '').trim();
    if (L.affil) {
      var laff = tgSplitAffiliation_(L.affil, grades);
      if (laff) {
        if (laff.grade && !lgrade) lgrade = laff.grade;
        if (laff.department && !ldept) ldept = laff.department;
      }
    }
    out.source = 'long';
    out.student = String(L.name || '').trim();
    out.grade = lgrade;
    out.department = ldept;
    out.teacher = String(L.teacher || '').trim();
    out.dateRaw = String(L.dateRaw || '').trim();
    out.round = Number(L.round) || 0;
    out.content = L.content;
    out.startTime = L.startTime;
    out.endTime = L.endTime;
    out.place = L.place;
    out.situation = L.situation;
    out.stage = L.stage;
    out.stageTitle = L.stageTitle;
    out.stageItems = L.stageItems;
    out.titles = L.titles;
    out.goalTexts = L.goalTexts;
    out.achievementItems = L.achievementItems;
    out.understanding = L.understanding;
    out.reaction = L.reaction;
    out.nextDateRaw = L.nextDateRaw;
    out.notes = L.notes;
    return out;
  }

  var keyMap = {
    '날짜': 'dateRaw', '일자': 'dateRaw', '만난날': 'dateRaw', '만남일': 'dateRaw', '만남일자': 'dateRaw', 'date': 'dateRaw',
    '학년': 'grade', 'grade': 'grade',
    '부서': 'department', '반': 'department', 'department': 'department', 'dept': 'department',
    '소속': 'affil', '소속학년': 'affil',
    '학생': 'student', '학생이름': 'student', '이름': 'student', '대상': 'student', '대상자': 'student', 'student': 'student', 'name': 'student',
    '교사': 'teacher', '작성교사': 'teacher', '작성자': 'teacher', '선생님': 'teacher', '담당교사': 'teacher', '담당': 'teacher', 'teacher': 'teacher',
    '내용': 'content', '나눔': 'content', '나눔내용': 'content', '메모': 'content', '활동': 'content', '활동내용': 'content', 'activity': 'content', 'memo': 'content', 'content': 'content',
    '시간': 'timeRaw', '만난시간': 'timeRaw', 'time': 'timeRaw',
    '장소': 'place', 'place': 'place',
    '현상황': 'situation', '상황': 'situation', 'situation': 'situation',
    '이해도': 'understanding', 'understanding': 'understanding',
    '반응': 'reaction', 'reaction': 'reaction',
    '다음만남일': 'nextDateRaw', '다음만남': 'nextDateRaw',
    '특이사항': 'notes', '특이': 'notes', '비고': 'notes', 'notes': 'notes'
  };

  function resolveAffil() {
    if (!out.affil) return;
    var aff = tgSplitAffiliation_(out.affil, grades);
    if (aff) {
      if (aff.grade && !out.grade) out.grade = aff.grade;
      if (aff.department && !out.department) out.department = aff.department;
    }
  }

  var lines = raw.split('\n');
  var kvCount = 0, cur = '', contentParts = [], loose = [];
  for (var i = 0; i < lines.length; i++) {
    var t = String(lines[i]).trim();
    if (!t) { if (cur === 'content' && contentParts.length) contentParts.push(''); continue; }
    var m = /^([^:：]{1,16})\s*[:：]\s*(.*)$/.exec(t);
    var field = m ? (keyMap[tgKeyToken_(m[1])] || '') : '';
    if (field) {
      kvCount++;
      var val = String(m[2] || '').trim();
      if (field === 'content') { cur = 'content'; contentParts.push(val); }
      else if (field === 'timeRaw') {
        var tr = tgParseTimeRange_(val);
        if (tr) { out.startTime = tr.start; out.endTime = tr.end; }
        cur = 'timeRaw';
      } else if (!out[field]) { out[field] = val; cur = field; }
      else { cur = field; }
      continue;
    }
    if (cur === 'content') contentParts.push(t);
    else loose.push(t);
  }
  if (kvCount > 0) {
    out.source = 'form';
    out.content = contentParts.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!out.content && loose.length) out.content = loose.join('\n').trim();
    resolveAffil();
    return out;
  }

  /* 한 줄·자유 형식 */
  var first = lines[0].trim();
  var restText = lines.slice(1).join('\n').trim();
  var head = first;
  var content = '';
  var pipe = head.indexOf('|');
  if (pipe < 0) pipe = head.indexOf('｜');
  if (pipe >= 0) { content = head.slice(pipe + 1).trim(); head = head.slice(0, pipe).trim(); }

  var dm = /^(\d{4}[-.\/]\d{1,2}[-.\/]\d{1,2}|\d{1,2}[-.\/]\d{1,2}|\d{1,2}월\s?\d{1,2}일)\s+/.exec(head);
  if (dm) { out.dateRaw = dm[1]; head = head.slice(dm[0].length).trim(); }

  head = head.replace(/[,，·]/g, ' ');
  var parts = head.split(/\s+/).filter(function (x) { return !!x; });
  var toks = [];
  for (var p = 0; p < parts.length; p++) {
    var segs = parts[p].split('/');
    for (var q = 0; q < segs.length; q++) { if (segs[q]) toks.push(segs[q]); }
  }
  if (!toks.length) {
    out.content = [content, restText].filter(Boolean).join('\n').trim();
    return out;
  }
  /* '중1-1'·'고2B-3부' 처럼 학년+부서를 한 토큰으로 줄여 쓴 경우 */
  var affTok = tgSplitAffiliation_(toks[0], grades);
  if (affTok && affTok.grade && affTok.department) {
    out.grade = affTok.grade;
    out.department = affTok.department;
    if (toks.length >= 2) {
      out.student = toks[1];
      var extraTok = toks.slice(2).join(' ');
      if (extraTok) content = [content, extraTok].filter(Boolean).join(' ');
    }
  } else if (toks.length === 1) {
    out.student = toks[0];
  } else if (toks.length === 2) {
    if (tgLooksLikeGrade_(toks[0], grades)) { out.grade = toks[0]; out.student = toks[1]; }
    else if (tgLooksLikeDept_(toks[0])) { out.department = toks[0]; out.student = toks[1]; }
    else { out.student = toks[0]; content = [content, toks[1]].filter(Boolean).join(' '); }
  } else {
    if (tgLooksLikeGrade_(toks[0], grades) || tgLooksLikeDept_(toks[1])) {
      out.grade = toks[0];
      out.department = toks[1];
      out.student = toks[2];
      var extra = toks.slice(3).join(' ');
      if (extra) content = [content, extra].filter(Boolean).join(' ');
    } else {
      out.student = toks[0];
      content = [content, toks.slice(1).join(' ')].filter(Boolean).join(' ');
    }
  }
  if (restText) content = [content, restText].filter(Boolean).join('\n');
  out.content = content.trim();
  var pm = tgTrailingParenRegex_().exec(out.content);
  if (pm) out.teacherCandidate = pm[1];
  return out;
}

function tgFindStudents_(students, grade, department, name) {
  var n = tgNorm_(name);
  if (!n) return [];
  var g = tgNorm_(grade);
  var d = tgNorm_(department);
  return (students || []).filter(function (s) {
    if (!s) return false;
    if (tgNorm_(s.name) !== n) return false;
    if (g && tgNorm_(s.grade) !== g) return false;
    if (d && tgNorm_(s.department) !== d) return false;
    return true;
  });
}

function tgStaffByName_(staff, name) {
  var n = tgNorm_(name);
  if (!n) return [];
  return (staff || []).filter(function (s) { return s && tgNorm_(s.name) === n; });
}

function tgPickStaff_(hits, student) {
  if (hits.length === 1) return hits[0];
  for (var i = 0; i < hits.length; i++) {
    if (tgNorm_(hits[i].grade) === tgNorm_(student.grade) && tgNorm_(hits[i].department) === tgNorm_(student.department)) return hits[i];
  }
  return hits[0];
}

function tgIsHomeroomTeacher_(s) {
  if (!s) return false;
  try {
    if (typeof isTeacherRole_ === 'function' && !isTeacherRole_(s.role)) return false;
    if (typeof isClubTeacherRole_ === 'function' && isClubTeacherRole_(s.role)) return false;
  } catch (e) {}
  return !!String(s.grade || '').trim() && !!String(s.department || '').trim();
}

/**
 * 교사 매칭 순서
 *  1) `교사:` 칸 이름 → staff 이름 매칭 (없으면 (텔레그램: 이름)으로 기록)
 *  2) 보낸 사람(first_name/last_name/username) → staff 이름 매칭
 *  3) 학생의 학년·부서 담당 교사가 staff 에 정확히 1명 → 자동 연결
 *  4) 그래도 없으면 teacher_id 비우고 teacher_name = "(텔레그램: 보낸사람)"
 */
function tgResolveTeacher_(staff, student, explicitName, senderNames) {
  var ex = String(explicitName || '').trim();
  if (ex) {
    var hits = tgStaffByName_(staff, ex);
    if (hits.length) {
      var pick = tgPickStaff_(hits, student);
      return { id: pick.id, name: pick.name, source: 'explicit' };
    }
    return { id: '', name: '(텔레그램: ' + ex + ')', source: 'unknown' };
  }
  var list = senderNames || [];
  for (var i = 0; i < list.length; i++) {
    var h = tgStaffByName_(staff, list[i]);
    if (h.length) {
      var p = tgPickStaff_(h, student);
      return { id: p.id, name: p.name, source: 'sender' };
    }
  }
  var homeroom = (staff || []).filter(function (s) {
    return tgIsHomeroomTeacher_(s)
      && tgNorm_(s.grade) === tgNorm_(student.grade)
      && tgNorm_(s.department) === tgNorm_(student.department);
  });
  if (homeroom.length === 1) return { id: homeroom[0].id, name: homeroom[0].name, source: 'inferred' };
  var sn = (list.length ? list[0] : '') || '알 수 없음';
  return { id: '', name: '(텔레그램: ' + sn + ')', source: 'unknown' };
}

function tgAmbiguousNameReply_(scopeText, name, matches) {
  return '❓ ' + (scopeText ? scopeText + ' ' : '') + "'" + name + "' 학생을 찾지 못했어요.\n"
    + '같은 이름이 ' + matches.length + '명 있어요:\n'
    + matches.map(function (s) { return '  • ' + s.grade + ' ' + s.department; }).join('\n') + '\n'
    + '학년·부서를 함께 적어 주세요.\n'
    + '예) /wd ' + matches[0].grade + ' ' + matches[0].department + ' ' + name + ' | 나눈 내용';
}

/**
 * 파싱된 본문 + 시트 데이터로 기록할 내용을 만든다. (시트에 쓰지는 않음 — dryRun 테스트용)
 * 반환: { ok:false, code, reply } 또는 { ok:true, code:'ready', record }
 */
function tgProcessWordDate_(body, env) {
  env = env || {};
  var students = env.students || [];
  var staff = env.staff || [];
  var grades = env.grades || [];
  var fields = tgParseWordDateFields_(body, grades);

  var studentName = String(fields.student || '').trim();
  if (!studentName) {
    return {
      ok: false, code: 'missing_student',
      reply: '❓ 누구와의 말씀데이트인지 알 수 없어요. 학년·부서·학생 이름을 함께 적어 주세요.\n'
        + '예) /wd 중1 1부 김하은 | 요한복음 3장 나눔\n양식은 /양식 으로 볼 수 있어요.'
    };
  }

  var dateParts = tgExtractRound_(fields.dateRaw);
  var dateInput = dateParts.datePart || fields.dateRaw;
  var dateStr = tgParseDate_(dateInput, env.messageUnix);
  if (!dateStr) {
    return { ok: false, code: 'bad_date', reply: "❓ 날짜 '" + String(fields.dateRaw) + "'를 읽을 수 없어요. 2026-12-29 형식으로 적어 주세요." };
  }
  var explicitRound = Number(fields.round || dateParts.round || 0) || 0;

  var g = tgNormalizeGrade_(fields.grade, grades);
  var d = tgNormalizeDepartment_(fields.department);
  var matches = tgFindStudents_(students, g, d, studentName);
  var scopeText = [g, d].filter(Boolean).join(' ');

  if (matches.length > 1) {
    if (g && d) {
      return {
        ok: false, code: 'ambiguous_exact',
        reply: "❗ " + g + ' ' + d + " '" + studentName + "' 학생이 " + matches.length + '명(동명이인)이라 자동 기록을 멈췄어요.\n'
          + '서무에게 students 시트의 중복 학생 정보를 확인해 달라고 알려 주세요.'
      };
    }
    return { ok: false, code: 'ambiguous_name', reply: tgAmbiguousNameReply_(scopeText, studentName, matches) };
  }
  if (!matches.length) {
    var byName = (students || []).filter(function (s) { return s && String(s.name || '').trim() === studentName; });
    if (byName.length >= 2) {
      return { ok: false, code: 'ambiguous_name', reply: tgAmbiguousNameReply_(scopeText, studentName, byName) };
    }
    if (byName.length === 1) {
      return {
        ok: false, code: 'not_found',
        reply: "❓ " + (scopeText || '해당 범위') + "에서 '" + studentName + "' 학생을 찾지 못했어요.\n"
          + '같은 이름은 ' + byName[0].grade + ' ' + byName[0].department + '에 있어요. 학년·부서를 확인해 주세요.'
      };
    }
    return {
      ok: false, code: 'not_found',
      reply: "❓ " + (scopeText || '해당 범위') + "에서 '" + studentName + "' 학생을 찾지 못했어요.\n"
        + '학생 이름·학년·부서를 students 시트와 똑같이 적었는지 확인해 주세요.'
    };
  }

  var st = matches[0];
  var content = String(fields.content || '').trim();
  var teacherRaw = String(fields.teacher || '').trim();
  /* 한 줄형 끝의 (교사이름) — staff 이름과 일치할 때만 교사로 보고 본문에서 뺀다 */
  if (!teacherRaw && fields.teacherCandidate && tgStaffByName_(staff, fields.teacherCandidate).length) {
    teacherRaw = fields.teacherCandidate;
    content = tgStripTrailingParen_(content);
  }
  if (!content || /^[.…·\s]+$/.test(content)) {
    return {
      ok: false, code: 'missing_content',
      reply: "❓ 나눈 내용이 비어 있어요. '3. 내용(간단히)' 또는 '내용: ...' / '|' 뒤에 나눈 말씀·이야기를 적어 주세요.\n"
        + '예) /wd ' + st.grade + '-' + String(st.department || '').replace(/부$/, '') + ' ' + st.name + ' | 요한복음 3장 나눔'
    };
  }
  var reportContent = content.length > 2000 ? content.slice(0, 2000) : content;
  var truncated = content.length > TG_MAX_ACTIVITY;
  var activity = truncated ? content.slice(0, TG_MAX_ACTIVITY) : content;

  var senderNames = env.senderNames || (env.senderName ? [env.senderName] : []);
  var senderName = env.senderName || (senderNames.length ? senderNames[0] : '');
  var teacher = tgResolveTeacher_(staff, st, teacherRaw, senderNames);
  var report = tgBuildWordDateReportData_(fields, st, reportContent, env.messageUnix);

  return {
    ok: true, code: 'ready',
    record: {
      date: dateStr,
      studentId: st.id, studentName: st.name, studentGrade: st.grade, studentDepartment: st.department,
      teacherId: teacher.id, teacherName: teacher.name, teacherSource: teacher.source,
      content: activity, truncatedContent: truncated,
      startTime: fields.startTime || '', endTime: fields.endTime || '',
      marker: '[tg:' + String(env.chatId) + ':' + String(env.messageId) + ']',
      senderName: senderName,
      round: explicitRound, source: fields.source || '', report: report
    }
  };
}

/* =========================================================
 *  6. 시트 기록 — teacher_calendar (Code.gs 스키마 100% 호환)
 * ========================================================= */
function tgNewId_(prefix) {
  try { if (typeof genId_ === 'function') return genId_(prefix); } catch (e) {}
  return String(prefix || 'T') + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 46656).toString(36).toUpperCase();
}

/* Code.gs wordDateNormalize_/app.js normalizeWordDateReport 와 같은 모양의 JSON */
function tgWordDateReportJson_(rec, round) {
  var r = (rec && rec.report) || null;
  var finalRound = (round >= 1 ? Math.min(999, Math.floor(round)) : 0);
  var rep = {
    v: 1,
    name: tgClampStr_((rec && rec.studentName) || (r && r.name) || '', 40),
    place: r ? tgClampStr_(r.place, 120) : '',
    situation: r ? tgClampStr_(r.situation, 1000) : '',
    round: finalRound,
    stage: (r && isFinite(Number(r.stage)) && Number(r.stage) >= 0 && Number(r.stage) <= 8) ? Math.floor(Number(r.stage)) : 0,
    stage_title: r ? tgClampStr_(r.stage_title, 120) : '',
    stage_items: [],
    titles: [],
    goals: [],
    content: tgClampStr_((r && r.content) || (rec && rec.content) || '', 2000),
    understanding: (r && ['상', '중', '하'].indexOf(String(r.understanding || '')) >= 0) ? String(r.understanding) : '',
    reaction: r ? tgClampStr_(r.reaction, 2000) : '',
    next_date: (r && /^\d{4}-\d{2}-\d{2}$/.test(String(r.next_date || ''))) ? String(r.next_date) : '',
    notes: r ? tgClampStr_(r.notes, 1000) : ''
  };
  if (r && r.stage_items && r.stage_items.length) {
    rep.stage_items = r.stage_items.slice(0, 20).map(function (x) {
      return { id: tgClampStr_(x.id, 12), text: tgClampStr_(x.text, 300), checked: x.checked === true };
    }).filter(function (x) { return !!x.text; });
  }
  if (r && r.titles && r.titles.length) {
    rep.titles = r.titles.slice(0, 80).map(function (t) {
      var nr = Number(t.round);
      return { round: (nr >= 1 ? Math.min(999, Math.floor(nr)) : (finalRound || 0)), title: tgClampStr_(t.title, 160) };
    }).filter(function (t) { return !!t.title; });
  }
  if (r && r.goals && r.goals.length) {
    rep.goals = r.goals.slice(0, 30).map(function (g) {
      return { text: tgClampStr_(g.text, 300), done: g.done === true };
    }).filter(function (g) { return !!g.text; });
  }
  return JSON.stringify(tgShrinkWordDateReport_(rep));
}

/**
 * teacher_calendar 시트에 `말씀데이트 · 완료` 한 줄을 추가한다.
 *  · 중복 2중 방어: (1) update_id 오프셋은 pollTelegramUpdates 가 저장,
 *                   (2) 여기서 memo 의 `[tg:chat:message]` 표식을 시트 전체에서 확인.
 *  · Code.gs 완료 규칙(진행 완료 → activity 필수)에 맞춰 activity 를 채운다.
 */
function tgSaveWordDate_(record) {
  try {
    var rows = readCalendar_();   /* Code.gs — 시트가 없으면 헤더와 함께 만들고, 18개 컬럼으로 읽는다 */
    try { if (typeof ensureColumn_ === 'function') ensureColumn_(TG_SHEET_CALENDAR, 'is_shared'); } catch (e0) {}
    try { if (typeof ensureColumn_ === 'function') ensureColumn_(TG_SHEET_CALENDAR, 'word_date_report'); } catch (e1) {}

    /* (2) 시트 내 중복 메모 체크 */
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i].memo || '').indexOf(record.marker) >= 0) return { ok: true, duplicate: true };
    }
    /* 회차 = 긴 양식의 '(N회차)' 가 있으면 그 값, 없으면 이 학생의 완료된 말씀데이트 건수 + 1 (app.js wordDateNextRound 와 같은 규칙) */
    var autoRound = 1;
    for (var j = 0; j < rows.length; j++) {
      var ev = rows[j];
      if (ev.type === TG_TYPE_WORDDATE && ev.status === TG_STATUS_DONE && !ev.is_shared
          && (ev.student_ids || []).indexOf(record.studentId) >= 0) autoRound++;
    }
    var wr = Number(record.round);
    var round = (isFinite(wr) && wr >= 1) ? Math.min(999, Math.floor(wr)) : autoRound;
    var now = new Date().toISOString();
    var activity = String(record.content || '').slice(0, TG_MAX_ACTIVITY);
    var memo = String('텔레그램 자동 기록 · 보낸사람: ' + (record.senderName || '') + ' ' + record.marker);
    if (memo.length > TG_MAX_MEMO) memo = memo.slice(0, TG_MAX_MEMO);
    var data = {
      id: tgNewId_('T'),
      teacher_id: record.teacherId || '',
      teacher_name: record.teacherName || '',
      date: record.date,
      start_time: record.startTime || '',
      end_time: record.endTime || '',
      type: TG_TYPE_WORDDATE,
      title: tgCalendarTitle_(record, round),
      student_ids: record.studentId,
      student_names: record.studentName,
      memo: memo,
      status: TG_STATUS_DONE,
      activity: activity,
      completed_at: now,
      updated_by: record.teacherId ? record.teacherName : ('텔레그램: ' + (record.senderName || '')),
      updated_at: now,
      is_shared: '',
      word_date_report: tgWordDateReportJson_(record, round)
    };
    appendRowObject_(TG_SHEET_CALENDAR, TG_CALENDAR_HEADERS, data);
    return { ok: true, duplicate: false, id: data.id, round: round };
  } catch (e) {
    return { ok: false, error: tgScrub_(e && e.message ? e.message : e, tgToken_()) };
  }
}

function tgBuildSuccessReply_(rec, round) {
  var lines = [];
  var rtag = round ? ' (' + round + '회차)' : '';
  lines.push('✅ 기록됐어요! ' + rec.studentGrade + ' ' + rec.studentDepartment + ' ' + rec.studentName + ' · ' + rec.date + rtag);
  var rep = rec.report || null;
  if (rep && rec.source === 'long') {
    var rt = tgCurrentRoundTitle_(rep, round);
    if (rt) lines.push('📖 제목: ' + rt);
    if (rep.place) lines.push('📍 장소: ' + rep.place);
    if (rep.stage_items && rep.stage_items.length) {
      var okN = 0;
      for (var i = 0; i < rep.stage_items.length; i++) if (rep.stage_items[i].checked === true) okN++;
      var ng = rep.stage_items.length - okN;
      lines.push('🪜 현단계: ' + (Number(rep.stage) || 0) + '단계' + (rep.stage_title ? '(' + rep.stage_title + ')' : '')
        + ' · ⭕️ ' + okN + (ng ? ' / ❌ ' + ng : '') + ' (항목 ' + rep.stage_items.length + '개)');
    }
    if (rep.goals && rep.goals.length) {
      var doneN = 0;
      for (var g = 0; g < rep.goals.length; g++) if (rep.goals[g].done === true) doneN++;
      var noN = rep.goals.length - doneN;
      lines.push('🎯 학습목표: ⭕️ ' + doneN + ' / ❌ ' + noN + ' (총 ' + rep.goals.length + '개)');
    }
    if (rep.understanding) lines.push('📊 이해도: ' + rep.understanding);
    if (rep.next_date) lines.push('📅 다음 만남일: ' + String(rep.next_date).replace(/-/g, '.'));
  }
  var one = String(rec.content || '').replace(/\s*\n\s*/g, ' ');
  if (one.length > 300) one = one.slice(0, 300) + '…';
  lines.push('내용: ' + one);
  lines.push('🏷 말씀데이트 · 완료' + (round ? ' · ' + round + '회차' : ''));
  if (rec.teacherId) {
    if (rec.teacherSource === 'inferred') lines.push('🧑‍🏫 담당 교사: ' + rec.teacherName + ' (담당 교사로 자동 연결)');
    else if (rec.teacherSource === 'sender') lines.push('🧑‍🏫 교사: ' + rec.teacherName + ' (보낸 분 이름으로 연결)');
    else lines.push('🧑‍🏫 교사: ' + rec.teacherName);
  } else {
    lines.push('⚠️ 교사: ' + rec.teacherName + ' — staff 시트에서 찾지 못했어요. 담당 교사 이름을 적어 보내면 자동 연결돼요.');
  }
  if (rec.truncatedContent) lines.push('ℹ️ 내용이 길어 활동 내용은 1,000자까지만 저장했어요.');
  return lines.join('\n');
}

/* =========================================================
 *  7. 안내 문구
 * ========================================================= */
function tgPingText_(chatId) {
  return '🤖 연결 정상! (방 ID: ' + String(chatId) + ')';
}

function tgFormText_() {
  var ymd = tgNowKstYmd_().replace(/-/g, '.');
  return [
    '🪴말씀데이트🪴',
    '',
    '🔸이름: 김하은',
    '🔸소속: 중1-1',
    '🔸교사: 한지민',
    '🔸만남일: ' + ymd + '(1회차)',
    '🔸장소: 카페',
    '🔸현상황: ',
    '',
    '🔸현단계: 0단계(교사에게 마음열기)',
    '1) 교사와 연락이 된다.(⭕️)',
    '2) 자신의 이야기를 솔직하게 이야기 한다.(❌)',
    '3) 교사의 말씀데이트 제안에 응해준다.(⭕️)',
    '',
    '1. 제목(누적하여 기록)',
    '- 1회차: ',
    '',
    '2. 학습목표',
    '- ',
    '',
    '3. 내용(간단히)',
    '',
    '4. 학습목표 달성여부(2번 그대로 적고 ⭕️,❌로 표시)',
    '- ',
    '',
    '5. 이해도: 중',
    '',
    '6. 반응(달성여부와 이해도의 근거 포함)',
    '- ',
    '',
    '7. 다음 만남일',
    '',
    '8. 특이사항',
    '- ',
    '',
    '※ 위 양식을 복사해 이름·소속·교사·날짜·내용만 바꿔 이 방에 그대로 보내세요. 🪴말씀데이트🪴 헤더만으로 자동 인식돼요.',
    '※ 짧게: /wd 중1-1 김하은 | 요한복음 3장 나눔 (한지민)'
  ].join('\n');
}

function tgHelpText_() {
  return [
    '🤖 말씀데이트 자동 기록 봇 (org-hr)',
    '',
    '• 🪴말씀데이트🪴 양식을 /wd 없이 그대로 붙여넣어 보내도 자동으로 기록돼요.',
    '• 소속은 중1-1 · 고2B-3부 · 중1/1부 · 중1 1부 처럼 줄여 써도 돼요.',
    '',
    '/말씀데이트 ... — 말씀데이트를 기록해요 (긴 양식·여러 줄 양식·한 줄 모두 가능)',
    '/양식 — 복사해서 바로 쓰는 🪴말씀데이트🪴 양식 보기',
    '/ping — 연결 확인 · 이 방 ID 보기',
    '/도움말 — 이 안내',
    '',
    '짧은 명령어: /wd (말씀데이트) · /form (양식) · /help (도움말)',
    '예) /wd 중1-1 김하은 | 요한복음 3장 나눔 (한지민)',
    '',
    '• 기록되면 org-hr 교사 캘린더 · 주간보고서 · 학생 활동 이력 · 성장 추이에 바로 반영돼요.',
    '• 잡담은 읽지 않아요. 명령어(@worddatework_bot)나 🪴말씀데이트🪴 헤더로 시작하는 메시지만 처리해요.',
    '• 단체방에서 헤더만 보낸 메시지가 봇에 안 닿으면(Privacy Mode) @worddatework_bot 을 앞에 붙이거나 봇 메시지에 답장으로 보내 주세요.'
  ].join('\n');
}

/* =========================================================
 *  8. 미리보기 파싱 테스트 (시트 없이 실행 — dryRun)
 * ========================================================= */
/** 이름 끝이 _ 인 함수는 Apps Script 편집기 실행 목록에 안 뜨므로, 드롭다운에서 바로 실행할 공개 이름을 함께 둔다 */
function runParserSelfTest() {
  return testParseWordDateMessage_();
}

function testParseWordDateMessage_() {
  var students = [
    { id: 'S01', name: '김하은', grade: '중1', department: '1부' },
    { id: 'S02', name: '박준서', grade: '중1', department: '2부' },
    { id: 'S03', name: '이채원', grade: '중2', department: '1부' },
    { id: 'S09', name: '임하윤', grade: '고2A', department: '1부' },
    { id: 'S93', name: '홍길동', grade: '중1', department: '1부' },
    { id: 'S90', name: '김민수', grade: '중1', department: '1부' },
    { id: 'S91', name: '김민수', grade: '중1', department: '1부' },
    { id: 'S92', name: '김민수', grade: '고2B', department: '3부' }
  ];
  var staff = [
    { id: 'M07', name: '한지민', role: '교사', grade: '중1', department: '1부' },
    { id: 'M15', name: '이준호', role: '교사', grade: '중1', department: '2부' },
    { id: 'M21', name: '김하늘', role: '교사', grade: '고2A', department: '1부' }
  ];
  var grades = ['중1', '중2', '중3', '고1', '고2A', '고2B', '고3A', '고3B'];
  var unixA = Math.floor(Date.UTC(2026, 11, 29, 9, 10, 0) / 1000);   /* 2026-12-29 18:10 KST */
  var unixB = Math.floor(Date.UTC(2026, 11, 30, 0, 30, 0) / 1000);   /* 2026-12-30 09:30 KST */

  var results = [];
  function check(name, cond, detail) {
    results.push({ name: name, ok: !!cond, detail: detail === undefined ? '' : String(detail).slice(0, 300) });
  }
  function processText(text, unix, senderName) {
    var det = tgDetectCommand_(text, 'worddatework_bot');
    if (det.kind !== 'worddate') return { det: det, out: null };
    var sn = senderName || '테스터';
    return {
      det: det,
      out: tgProcessWordDate_(det.body, {
        students: students, staff: staff, grades: grades, chatId: '-1001234567890', messageId: 101,
        messageUnix: unix || unixA, senderName: sn, senderNames: [sn]
      })
    };
  }

  /* 1. 여러 줄 양식 (모든 필드 명시) */
  var r1 = processText('/말씀데이트\n날짜: 2026-12-29\n학년: 중1\n부서: 1부\n학생: 김하은\n교사: 한지민\n내용: 요한복음 3장 나눔, 요즘 학교 고민 기도');
  check('form: ready', r1.out && r1.out.ok && r1.out.code === 'ready', r1.out && r1.out.code);
  check('form: student/teacher/date/content',
    r1.out.ok && r1.out.record.studentId === 'S01' && r1.out.record.teacherId === 'M07'
    && r1.out.record.teacherSource === 'explicit' && r1.out.record.date === '2026-12-29'
    && r1.out.record.content === '요한복음 3장 나눔, 요즘 학교 고민 기도',
    r1.out.ok ? JSON.stringify(r1.out.record) : r1.out.reply);
  check('form: marker has chat+message id', r1.out.ok && r1.out.record.marker === '[tg:-1001234567890:101]', r1.out.ok && r1.out.record.marker);

  /* 2. 날짜 생략 → 메시지 전송일(KST) */
  var r2 = processText('/말씀데이트\n학년: 중1\n부서: 1부\n학생: 김하은\n교사: 한지민\n내용: 날짜 없는 기록', unixB);
  check('form: default date = message date (KST)', r2.out.ok && r2.out.record.date === '2026-12-30', r2.out.ok ? r2.out.record.date : r2.out.reply);

  /* 3. 한 줄형 + | + (교사이름) */
  var r3 = processText('/말씀데이트 중1 1부 홍길동 | 요한복음 3장 나눔 (한지민)');
  check('line: pipe + trailing (teacher)',
    r3.out.ok && r3.out.record.studentId === 'S93' && r3.out.record.teacherId === 'M07'
    && r3.out.record.content === '요한복음 3장 나눔', r3.out.ok ? JSON.stringify(r3.out.record) : r3.out.reply);

  /* 4. 한 줄형 | 없이 + 교사 생략 → 담당 교사 자동 연결 */
  var r4 = processText('/말씀데이트 중1 1부 김하은 요한복음 3장 나눔');
  check('line: no pipe, content from rest tokens', r4.out.ok && r4.out.record.content === '요한복음 3장 나눔', r4.out.ok ? r4.out.record.content : r4.out.reply);
  check('teacher: inferred homeroom teacher (한지민)', r4.out.ok && r4.out.record.teacherId === 'M07' && r4.out.record.teacherSource === 'inferred', r4.out.ok ? r4.out.record.teacherSource : r4.out.reply);

  /* 5. 학년 자연 표기 소문자 고2b → 고2B */
  var r5 = processText('/wd 고2b 3부 김민수 | 고2B 모임 나눔');
  check('grade: 고2b → 고2B, unique student in scope', r5.out.ok && r5.out.record.studentId === 'S92', r5.out.ok ? r5.out.record.studentId : r5.out.reply);

  /* 6. 동명이인 (이름만) → 되묻기 */
  var r6 = processText('/wd 김민수 | 오늘 나눔');
  check('ambiguous name → asks for grade/dept', !r6.out.ok && r6.out.code === 'ambiguous_name' && r6.out.reply.indexOf('3명') >= 0, r6.out.code + ' / ' + r6.out.reply);

  /* 7. 동명이인 (같은 학년·부서에 2명) → 중단 */
  var r7 = processText('/wd 중1 1부 김민수 | 오늘 나눔');
  check('ambiguous exact → stops', !r7.out.ok && r7.out.code === 'ambiguous_exact' && r7.out.reply.indexOf('2명') >= 0, r7.out.code + ' / ' + r7.out.reply);

  /* 8. 미존재 학생 */
  var r8 = processText('/wd 중1 1부 없는학생 | 내용');
  check('not found student', !r8.out.ok && r8.out.code === 'not_found', r8.out.code);

  /* 9. 이름만 유일 → 학년·부서 없이도 기록 */
  var r9 = processText('/wd 이채원 | 창세기 1장 나눔');
  check('unique name only → ok', r9.out.ok && r9.out.record.studentId === 'S03' && r9.out.record.studentGrade === '중2', r9.out.ok ? r9.out.record.studentId : r9.out.reply);

  /* 10. 잘못된 날짜 */
  var r10 = processText('/말씀데이트\n날짜: 2026-13-40\n학년: 중1\n부서: 1부\n학생: 김하은\n내용: x');
  check('bad date → error reply', !r10.out.ok && r10.out.code === 'bad_date', r10.out.code);

  /* 11. 내용 없음 */
  var r11 = processText('/wd 중1 1부 김하은');
  check('missing content → asks', !r11.out.ok && r11.out.code === 'missing_content', r11.out.code);

  /* 12. @봇 명령 / 다른 봇 명령 */
  var d12a = tgDetectCommand_('/말씀데이트@worddatework_bot 중1 1부 김하은 | 좋은 나눔', 'worddatework_bot');
  check('mention command recognized', d12a.kind === 'worddate' && d12a.mentioned === true, JSON.stringify(d12a));
  var d12b = tgDetectCommand_('/wd@other_bot 중1 1부 김하은 | x', 'worddatework_bot');
  check('other bot command ignored', d12b.kind === '', JSON.stringify(d12b));
  var d12c = tgDetectCommand_('@worddatework_bot /wd 중1 1부 김하은 | 내용', 'worddatework_bot');
  check('@bot prefix + /wd', d12c.kind === 'worddate' && d12c.body.indexOf('중1 1부 김하은') === 0, JSON.stringify(d12c));

  /* 13. 보낸 사람 이름이 staff 와 일치 → 교사로 연결 */
  var r13 = processText('/wd 중2 1부 이채원 | 성경 읽기 나눔', unixA, '한지민');
  check('sender name matches staff → teacher', r13.out.ok && r13.out.record.teacherId === 'M07' && r13.out.record.teacherSource === 'sender', r13.out.ok ? r13.out.record.teacherSource : r13.out.reply);

  /* 14. 교사 이름이 staff 에 없음 → (텔레그램: 이름)으로 기록 */
  var r14 = processText('/말씀데이트\n학년: 중1\n부서: 1부\n학생: 김하은\n교사: 없는선생\n내용: 기록은 되야 함');
  check('unknown teacher → (텔레그램: 이름)', r14.out.ok && r14.out.record.teacherId === '' && r14.out.record.teacherName === '(텔레그램: 없는선생)', r14.out.ok ? r14.out.record.teacherName : r14.out.reply);

  /* 15. M/D 날짜 */
  var r15 = processText('/말씀데이트\n날짜: 12/25\n학년: 중1\n부서: 1부\n학생: 김하은\n내용: 성탄 나눔');
  check('date M/D → same year', r15.out.ok && r15.out.record.date === '2026-12-25', r15.out.ok ? r15.out.record.date : r15.out.reply);

  /* 16. 시간 범위 */
  var r16 = processText('/말씀데이트\n시간: 19:00~20:00\n학년: 중1\n부서: 1부\n학생: 김하은\n내용: 저녁 나눔');
  check('time range parsed', r16.out.ok && r16.out.record.startTime === '19:00' && r16.out.record.endTime === '20:00', r16.out.ok ? r16.out.record.startTime + '~' + r16.out.record.endTime : r16.out.reply);

  /* 17. 내용 이어 쓰기 (여러 줄) */
  var r17 = processText('/말씀데이트\n학년: 중1\n부서: 1부\n학생: 김하은\n내용: 요한복음 3장 나눔\n요즘 학교 고민 기도');
  check('content continuation lines', r17.out.ok && r17.out.record.content === '요한복음 3장 나눔\n요즘 학교 고민 기도', r17.out.ok ? JSON.stringify(r17.out.record.content) : r17.out.reply);

  /* 18. ping / form / help / 빈 명령 */
  check('/ping → ping', tgDetectCommand_('/ping', 'worddatework_bot').kind === 'ping');
  check('/양식 → form', tgDetectCommand_('/양식', 'worddatework_bot').kind === 'form');
  check('/도움말 → help', tgDetectCommand_('/도움말', 'worddatework_bot').kind === 'help');
  check('plain chat ignored', tgDetectCommand_('오늘 점심 뭐 먹지', 'worddatework_bot').kind === '');
  var r18 = processText('/wd');
  check('/wd with no body → missing_student', !r18.out.ok && r18.out.code === 'missing_student', r18.out.code);

  /* 19. 긴 내용 → 1,000자로 잘라 기록 */
  var longContent = new Array(1201).join('가');
  var r19 = processText('/wd 중1 1부 김하은 | ' + longContent);
  check('long content truncated to 1000', r19.out.ok && r19.out.record.content.length === 1000 && r19.out.record.truncatedContent === true, r19.out.ok ? r19.out.record.content.length : r19.out.reply);

  /* 20. 12월 29일 날짜 접두 한 줄형 */
  var r20 = processText('/wd 12월 29일 중1 1부 김하은 | 날짜 접두 나눔');
  check('one-line leading date', r20.out.ok && r20.out.record.date === '2026-12-29' && r20.out.record.studentId === 'S01', r20.out.ok ? r20.out.record.date : r20.out.reply);

  /* ===== 21~ 긴 양식(🪴말씀데이트🪴) · 🔸소속 줄임 표기 ===== */
  var LONG_EX = [
    '🪴말씀데이트🪴',
    '',
    '🔸이름: 김하은',
    '🔸소속: 중1-1',
    '🔸교사: 한지민',
    '🔸만남일: 2026.12.29(1회차)',
    '🔸장소: 카페',
    '🔸현상황: 신앙, 종교보다는 개인 생활이 중요하며 삼일예배는 학업으로 빠지고 있음.',
    '',
    '🔸현단계: 0단계(교사에게 마음열기)',
    '1) 교사와 연락이 된다.(⭕️)',
    '2) 자신의 이야기를 솔직하게 이야기 한다.(❌)',
    '3) 교사의 말씀데이트 제안에 응해준다.(⭕️)',
    '',
    '1. 제목(누적하여 기록)',
    '- 1회차: 하나님의 존재성',
    '',
    '2. 학습목표',
    '- 죄로 인해 사람이 죽게 됨을 깨닫고, 예수님께서 죄의 해결책임을 이해한다.',
    '- 하나님께서 모든 사람을 구원하기 위해 6천년이 걸릴 수 밖에 없음을 이해한다.',
    '',
    '3. 내용(간단히)',
    '아담의 범죄로 죄를 가진 사람에게서 하나님이 떠나심으로 죽음을 맞게된 인생과 6천년 역사.',
    '',
    '4. 학습목표 달성여부',
    '- 죄로 인해 사람이 죽게 됨을 깨닫고, 예수님께서 죄의 해결책임을 이해한다.(⭕️)',
    '- 하나님께서 모든 사람을 구원하기 위해 6천년이 걸릴 수 밖에 없음을 이해한다.(❌)',
    '',
    '5. 이해도: 중',
    '',
    '6. 반응(달성여부와 이해도의 근거 포함)',
    '- 창조주 하나님이 떠나가셨으니 죽음이 왔다는 것이 이해가 되었다고 함.',
    '- 처음에는 어색했는데 알아가는 재미가 늘어났다고 함.',
    '',
    '7. 다음 만남일',
    '2027.01.05',
    '',
    '8. 특이사항',
    '- 외부 카페라 주변 눈치를 보며 집중이 흐트러지는 모습이 간혹 보였음.'
  ].join('\n');

  /* 21. 명령어 없이 🪴말씀데이트🪴 헤더만으로 인식 + 8개 항목 전체 파싱 */
  var d21 = tgDetectCommand_(LONG_EX, 'worddatework_bot');
  check('long: 🪴말씀데이트🪴 header alone detected as worddate (no /wd)', d21.kind === 'worddate' && d21.header === true && d21.headerOnly === false, JSON.stringify({ kind: d21.kind, header: d21.header }));
  var r21 = processText(LONG_EX);
  check('long: ready + 김하은(S01) 중1 1부 + 교사 한지민(M07) + 2026-12-29 + 1회차',
    r21.out && r21.out.ok && r21.out.record.studentId === 'S01' && r21.out.record.studentGrade === '중1' && r21.out.record.studentDepartment === '1부'
    && r21.out.record.teacherId === 'M07' && r21.out.record.teacherSource === 'explicit' && r21.out.record.date === '2026-12-29' && r21.out.record.round === 1,
    r21.out && r21.out.ok ? JSON.stringify([r21.out.record.studentId, r21.out.record.teacherId, r21.out.record.date, r21.out.record.round]) : (r21.out && r21.out.reply));
  var L21 = (r21.out && r21.out.ok) ? r21.out.record.report : {};
  check('long: place=카페 + situation 이어쓰기', L21.place === '카페' && String(L21.situation || '').indexOf('삼일예배') >= 0, JSON.stringify([L21.place, L21.situation]));
  check('long: 현단계 0단계(교사에게 마음열기) + 체크 3개 ⭕️❌⭕️',
    L21.stage === 0 && L21.stage_title === '교사에게 마음열기' && (L21.stage_items || []).length === 3
    && L21.stage_items[0].checked === true && L21.stage_items[1].checked === false && L21.stage_items[2].checked === true,
    JSON.stringify(L21.stage_items));
  check('long: stage item ids = app.js STAGE_DEFS (0-1, 0-2, 0-3)',
    !!L21.stage_items && L21.stage_items[0].id === '0-1' && L21.stage_items[1].id === '0-2' && L21.stage_items[2].id === '0-3',
    JSON.stringify((L21.stage_items || []).map(function (x) { return x.id; })));
  check('long: titles [{round:1, title:하나님의 존재성}]',
    (L21.titles || []).length === 1 && L21.titles[0].round === 1 && L21.titles[0].title === '하나님의 존재성', JSON.stringify(L21.titles));
  check('long: goals 2개 (2번 문구 그대로) + done ⭕️❌',
    (L21.goals || []).length === 2 && L21.goals[0].text.indexOf('죄로 인해') === 0 && L21.goals[0].done === true
    && L21.goals[1].text.indexOf('6천년') >= 0 && L21.goals[1].done === false, JSON.stringify(L21.goals));
  check('long: content/understanding/reaction/next_date/notes',
    String(L21.content || '').indexOf('아담의 범죄') === 0 && L21.understanding === '중'
    && String(L21.reaction || '').split('\n').length === 2 && L21.next_date === '2027-01-05'
    && String(L21.notes || '').indexOf('외부 카페') >= 0,
    JSON.stringify([L21.content, L21.understanding, L21.reaction, L21.next_date, L21.notes]));
  var json21 = (r21.out && r21.out.ok) ? JSON.parse(tgWordDateReportJson_(r21.out.record, 1)) : {};
  check('long: word_date_report JSON (app.js 키 · round 1 · stage_items · titles · goals · understanding · next_date)',
    json21.v === 1 && json21.name === '김하은' && json21.round === 1 && json21.place === '카페' && json21.stage === 0
    && json21.stage_title === '교사에게 마음열기' && json21.stage_items.length === 3 && json21.titles.length === 1
    && json21.titles[0].round === 1 && json21.goals.length === 2 && json21.goals[0].done === true && json21.goals[1].done === false
    && json21.understanding === '중' && json21.next_date === '2027-01-05' && !!json21.reaction && !!json21.notes
    && json21.situation === L21.situation && json21.content === L21.content,
    JSON.stringify(json21).slice(0, 300));
  if (typeof wordDateSerialize_ === 'function' && json21.v === 1) {
    var rt21 = wordDateSerialize_(json21);
    var rtObj = rt21 ? JSON.parse(rt21) : null;
    check('long: Code.gs wordDateSerialize_ 왕복에도 필드 0개 손실',
      !!rtObj && rtObj.place === '카페' && rtObj.situation === json21.situation && rtObj.stage_items.length === 3
      && rtObj.titles.length === 1 && rtObj.goals.length === 2 && rtObj.goals[0].done === true && rtObj.goals[1].done === false
      && rtObj.understanding === '중' && rtObj.next_date === '2027-01-05' && rtObj.reaction === json21.reaction
      && rtObj.notes === json21.notes && rtObj.content === json21.content && rtObj.round === 1 && rtObj.stage === 0,
      rt21 ? rt21.slice(0, 200) : 'empty');
  }

  /* 22. 헤더 변형 · 잡담 무시 · 헤더만 있는 메시지 */
  var longBody = LONG_EX.split('\n').slice(1).join('\n');
  ['말씀데이트', '🪴 말씀데이트 🪴', '[말씀데이트]', '말씀데이트 보고서', '🌿말씀데이트🌿 보고서'].forEach(function (hdr) {
    var hd = tgDetectCommand_(hdr + '\n' + longBody, 'worddatework_bot');
    check('header variant → worddate: ' + hdr, hd.kind === 'worddate' && hd.header === true, JSON.stringify({ kind: hd.kind, header: hd.header }));
  });
  ['오늘 수고하셨어요', '말씀데이트 언제 해요?', '이번 주 말씀데이트 일정 알려줘', '말씀데이트 1회차 잘 마쳤어요'].forEach(function (chat) {
    check('chat NOT misread as worddate: ' + chat, tgDetectCommand_(chat, 'worddatework_bot').kind === '', tgDetectCommand_(chat, 'worddatework_bot').kind);
  });
  var dMentionHdr = tgDetectCommand_('@worddatework_bot 🪴말씀데이트🪴\n' + longBody, 'worddatework_bot');
  check('@worddatework_bot + 🪴말씀데이트🪴 멘션 헤더 → worddate', dMentionHdr.kind === 'worddate' && dMentionHdr.mentioned === true && dMentionHdr.header === true, JSON.stringify({ kind: dMentionHdr.kind, mentioned: dMentionHdr.mentioned }));
  var dCmdHdr = tgDetectCommand_('/wd 🪴말씀데이트🪴\n' + longBody, 'worddatework_bot');
  check('/wd + 🪴말씀데이트🪴 헤더(명령어+긴 양식) → worddate', dCmdHdr.kind === 'worddate' && tgLooksLikeLongWordDate_(dCmdHdr.body) === true, JSON.stringify({ kind: dCmdHdr.kind }));
  var dOnly = tgDetectCommand_('🪴말씀데이트🪴', 'worddatework_bot');
  check('header alone → worddate + headerOnly true', dOnly.kind === 'worddate' && dOnly.headerOnly === true, JSON.stringify({ kind: dOnly.kind, headerOnly: dOnly.headerOnly }));
  check('말씀데이트 양식 (no slash) → form', tgDetectCommand_('말씀데이트 양식', 'worddatework_bot').kind === 'form');

  /* 23. 🔸소속 줄임 표기 → grade/department */
  var affCases = [
    ['중1-1', '중1', '1부'], ['중1-1부', '중1', '1부'], ['중1/1', '중1', '1부'], ['중1 1부', '중1', '1부'],
    ['중1-1반', '중1', '1부'], ['중1 1반', '중1', '1부'], ['중1 1', '중1', '1부'], ['중1/1부', '중1', '1부'],
    ['고2B-3', '고2B', '3부'], ['고2b-3부', '고2B', '3부'], ['고2B 3부', '고2B', '3부'],
    ['고3A-10', '고3A', '10부'], ['고3a-10부', '고3A', '10부']
  ];
  affCases.forEach(function (c) {
    var a = tgSplitAffiliation_(c[0], grades);
    check('소속 "' + c[0] + '" → ' + c[1] + ' / ' + c[2], !!a && a.grade === c[1] && a.department === c[2], JSON.stringify(a));
  });
  var longB = LONG_EX.replace('🔸이름: 김하은', '🔸이름: 김민수').replace('🔸소속: 중1-1', '🔸소속: 고2B-3')
    .replace('🔸교사: 한지민\n', '').replace('🔸만남일: 2026.12.29(1회차)', '🔸만남일: 2026.12.30')
    .replace('- 1회차: 하나님의 존재성', '- 2회차: 고2B 말씀');
  var r23 = processText(longB);
  check('long + 🔸소속: 고2B-3 → 김민수 S92 (고2B 3부), 회차 없음 → round 0(자동 회차)',
    r23.out && r23.out.ok && r23.out.record.studentId === 'S92' && r23.out.record.studentGrade === '고2B' && r23.out.record.studentDepartment === '3부'
    && r23.out.record.round === 0 && r23.out.record.date === '2026-12-30',
    r23.out && r23.out.ok ? JSON.stringify([r23.out.record.studentId, r23.out.record.round]) : (r23.out && r23.out.reply));
  var r23b = processText('/wd 중1-1 김하은 | 한 줄 소속 줄임 나눔');
  check('/wd 중1-1 김하은 | … → S01', r23b.out && r23b.out.ok && r23b.out.record.studentId === 'S01' && r23b.out.record.content === '한 줄 소속 줄임 나눔', r23b.out && r23b.out.ok ? r23b.out.record.studentId : (r23b.out && r23b.out.reply));
  var r23c = processText('/wd 중1 1부 김하은 | 기존 한 줄 유지');
  check('/wd 중1 1부 김하은 | … 기존 방식 유지', r23c.out && r23c.out.ok && r23c.out.record.studentId === 'S01', r23c.out && r23c.out.ok ? r23c.out.record.studentId : (r23c.out && r23c.out.reply));
  var r23d = processText('/말씀데이트\n🔸이름: 김하은\n🔸소속: 중1-1\n🔸교사: 한지민\n🔸내용: 소속 줄임 표기 짧은 양식');
  check('짧은 🔸 양식(소속: 중1-1) → S01 · 교사 한지민', r23d.out && r23d.out.ok && r23d.out.record.studentId === 'S01' && r23d.out.record.teacherId === 'M07', r23d.out && r23d.out.ok ? r23d.out.record.studentId : (r23d.out && r23d.out.reply));

  /* 24. 4번 달성여부만 있고 2번이 비었을 때 · 표시 변형 · 현단계 이름 생략 */
  var onlyAch = LONG_EX.replace('2. 학습목표\n- 죄로 인해 사람이 죽게 됨을 깨닫고, 예수님께서 죄의 해결책임을 이해한다.\n- 하나님께서 모든 사람을 구원하기 위해 6천년이 걸릴 수 밖에 없음을 이해한다.\n', '2. 학습목표\n');
  var r24 = processText(onlyAch);
  check('long: 2번 비고 4번만 → 4번 문구에서 goals 추출 (⭕️/❌)',
    r24.out && r24.out.ok && r24.out.record.report.goals.length === 2 && r24.out.record.report.goals[0].done === true
    && r24.out.record.report.goals[1].done === false && r24.out.record.report.goals[0].text.indexOf('죄로 인해') === 0,
    r24.out && r24.out.ok ? JSON.stringify(r24.out.record.report.goals) : (r24.out && r24.out.reply));
  var markForm = ['🪴말씀데이트🪴', '🔸이름: 김하은', '🔸소속: 중1-1', '🔸만남일: 2026.12.29', '🔸현단계: 0단계',
    '1) 교사와 연락이 된다.(O)', '2) 자신의 이야기를 솔직하게 이야기 한다.(X)', '3) 교사의 말씀데이트 제안에 응해준다.(✅)',
    '3. 내용(간단히)', '표시 변형 테스트'].join('\n');
  var r25 = processText(markForm);
  check('marks: (O)/(X)/(✅) · 현단계 이름 없으면 STAGE_DEFS 제목 자동',
    r25.out && r25.out.ok && r25.out.record.report.stage_items.length === 3 && r25.out.record.report.stage_items[0].checked === true
    && r25.out.record.report.stage_items[1].checked === false && r25.out.record.report.stage_items[2].checked === true
    && r25.out.record.report.stage_title === '교사에게 마음열기',
    r25.out && r25.out.ok ? JSON.stringify([r25.out.record.report.stage_items, r25.out.record.report.stage_title]) : (r25.out && r25.out.reply));

  /* 25. /양식 텍스트 — 🪴말씀데이트🪴 양식이 그대로 파싱되고, 그대로 보내면 내용 없음으로 안전하게 막힘 */
  var formTxt = tgFormText_();
  var dForm = tgDetectCommand_(formTxt, 'worddatework_bot');
  check('/양식 template: 🪴말씀데이트🪴 시작 · 🔸소속: 중1-1 · 🔸교사 · /wd 중1-1 안내 1줄',
    formTxt.indexOf('🪴말씀데이트🪴') === 0 && dForm.kind === 'worddate' && formTxt.indexOf('🔸소속: 중1-1') >= 0
    && formTxt.indexOf('🔸교사:') >= 0 && formTxt.indexOf('/wd 중1-1') >= 0, formTxt.slice(0, 80));
  var rf = tgParseWordDateFields_(formTxt, grades);
  check('/양식 template 자체가 긴 양식으로 파싱됨 (김하은 · 중1 · 1부 · 한지민 · 단계 3 · 이해도 중 · 내용 빈칸)',
    rf.source === 'long' && rf.student === '김하은' && rf.grade === '중1' && rf.department === '1부' && rf.teacher === '한지민'
    && (rf.stageItems || []).length === 3 && rf.understanding === '중' && rf.content === '',
    JSON.stringify({ student: rf.student, grade: rf.grade, dept: rf.department, items: (rf.stageItems || []).length, content: rf.content }));
  var rForm = processText(formTxt);
  check('/양식 template 그대로 보내면 missing_content (엉뚱한 기록 방지)', !rForm.out.ok && rForm.out.code === 'missing_content', rForm.out && rForm.out.code);

  var passed = results.filter(function (x) { return x.ok; }).length;
  var failed = results.filter(function (x) { return !x.ok; });
  var lines = ['=== 말씀데이트 파싱 미리보기 테스트 (dryRun, 시트 미사용) ==='];
  results.forEach(function (x) { lines.push((x.ok ? '  [PASS] ' : '  [FAIL] ') + x.name + (x.ok ? '' : ' :: ' + x.detail)); });
  lines.push('');
  lines.push('결과: ' + passed + '/' + results.length + ' 통과' + (failed.length ? ' · 실패 ' + failed.length + '건' : ' · 모두 통과 ✅'));
  Logger.log(lines.join('\n'));
  return { passed: passed, total: results.length, failed: failed.map(function (x) { return x.name; }) };
}
