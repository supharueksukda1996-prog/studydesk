/* ============================================================
   StudyDesk ⇄ Google Calendar — สะพานเชื่อม 2 ทาง (Google Apps Script)

   วิธีติดตั้ง (ทำครั้งเดียว ~3 นาที):
   1. เปิด https://script.google.com → New project → ลบโค้ดเดิม แล้ววางไฟล์นี้ทั้งไฟล์
   2. แก้ SECRET ด้านล่างเป็นรหัสลับของคุณเอง (ยาวๆ เดายาก) → กด 💾 Save
   3. เลือกฟังก์ชัน `setup` ในแถบด้านบน → Run → Review permissions → เลือกบัญชี
      → Advanced → Go to (unsafe) → Allow   (เป็นสคริปต์ของคุณเอง ไม่มีใครเห็นนอกจากคุณ)
   4. Deploy → New deployment → ⚙ Select type: Web app
        Execute as: Me            Who has access: Anyone
      → Deploy → คัดลอก Web app URL (ลงท้ายด้วย /exec)
   5. ในแอป StudyDesk: 👤 → 📅 Google Calendar → วาง URL + รหัสลับ → เปิด sync

   ถ้าแก้โค้ดนี้ภายหลัง: Deploy → Manage deployments → ✏️ → Version: New version → Deploy
   (URL เดิมใช้ต่อได้)
   ============================================================ */

const SECRET = 'CHANGE-ME-เปลี่ยนเป็นรหัสลับของคุณ';
const CAL_ID = 'primary'; // หรือใส่ Calendar ID ของปฏิทินแยก เช่น xxxx@group.calendar.google.com

const API = 'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(CAL_ID) + '/events';

/** รันครั้งแรกจาก editor เพื่อให้สิทธิ์เข้าปฏิทิน */
function setup() {
  // การอ้าง CalendarApp ทำให้ Apps Script ขอสิทธิ์ปฏิทิน (token เดียวกันใช้เรียก Calendar API ได้)
  Logger.log('ปฏิทินหลัก: ' + CalendarApp.getDefaultCalendar().getName());
  const r = call_('get', API + '?maxResults=1');
  Logger.log(r.code === 200 ? 'พร้อมใช้งาน ✓' : 'เข้าปฏิทินไม่ได้: ' + r.code + ' ' + JSON.stringify(r.data));
}

function doGet() {
  return json_({ ok: true, app: 'studydesk-gcal' });
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (x) { return json_({ ok: false, err: 'bad-json' }); }
  if (!SECRET || SECRET.indexOf('CHANGE-ME') === 0) return json_({ ok: false, err: 'ยังไม่ได้ตั้ง SECRET ในสคริปต์' });
  if (req.key !== SECRET) return json_({ ok: false, err: 'รหัสลับไม่ตรงกับในสคริปต์' });

  const lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (x) { return json_({ ok: false, err: 'busy' }); }
  try {
    const done = {}, failed = {};
    (req.upserts || []).forEach(function (ev) {
      try { done[ev.id] = upsert_(ev).updated; } catch (x) { failed[ev.id] = String(x.message || x); }
    });
    (req.deletes || []).forEach(function (id) {
      try { remove_(id); done[id] = 'deleted'; } catch (x) { failed[id] = String(x.message || x); }
    });
    const events = req.pull === false ? null : list_();
    return json_({ ok: true, done: done, failed: failed, events: events });
  } catch (x) {
    return json_({ ok: false, err: String(x.message || x) });
  } finally {
    lock.releaseLock();
  }
}

/* ---------- helpers ---------- */
function call_(method, url, body) {
  const opt = {
    method: method,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  };
  if (body) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(body); }
  const r = UrlFetchApp.fetch(url, opt);
  const txt = r.getContentText();
  let data = null;
  try { data = txt ? JSON.parse(txt) : null; } catch (x) { data = txt; }
  return { code: r.getResponseCode(), data: data };
}

function fail_(r) {
  const m = r.data && r.data.error && r.data.error.message;
  throw new Error(r.code + ' ' + (m || ''));
}

/** สร้างหรืออัปเดตอีเวนต์ตาม id ที่แอปกำหนด
    ใช้ PATCH เพื่อไม่ทับสิ่งที่ตั้งในปฏิทินเอง (เช่นการแจ้งเตือน) · patch อีเวนต์ที่ถูกลบไปแล้วจะกู้มันกลับ */
function upsert_(ev) {
  ev.status = 'confirmed';
  // patch รวม object ซ้อนกัน → ล้างคีย์เวลาอีกแบบทิ้ง (สลับ ทั้งวัน ↔ มีเวลา ได้)
  const blank = { date: null, dateTime: null, timeZone: null };
  const patch = Object.assign({}, ev, {
    start: Object.assign({}, blank, ev.start),
    end: Object.assign({}, blank, ev.end)
  });
  let r = call_('patch', API + '/' + encodeURIComponent(ev.id), patch);
  if (r.code === 404 || r.code === 410) r = call_('post', API, ev);
  if (r.code >= 300) fail_(r);
  return r.data;
}

function remove_(id) {
  const r = call_('delete', API + '/' + encodeURIComponent(id));
  if (r.code >= 300 && r.code !== 404 && r.code !== 410) fail_(r);
}

/** ทุกอีเวนต์ที่แอปสร้าง (รวมที่ถูกลบในปฏิทิน → status: cancelled) */
function list_() {
  const out = [];
  let page = '';
  do {
    const q = '?privateExtendedProperty=' + encodeURIComponent('sd=1') +
      '&showDeleted=true&maxResults=2500' +
      '&fields=' + encodeURIComponent('nextPageToken,items(id,status,summary,location,start,end,updated)') +
      (page ? '&pageToken=' + encodeURIComponent(page) : '');
    const r = call_('get', API + q);
    if (r.code !== 200) fail_(r);
    (r.data.items || []).forEach(function (it) { out.push(it); });
    page = r.data.nextPageToken || '';
  } while (page);
  return out;
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
