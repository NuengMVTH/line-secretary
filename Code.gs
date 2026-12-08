const LINE_TOKEN = 'ใส่ LINE token ของนาย';
const CALENDAR_ID = 'primary';
const OPENAI_KEY = 'ใส่ OpenAI key ของนาย';
const WEATHER_KEY = 'ใส่ OpenWeather key ของนาย'; // ไม่ได้ใช้ — getWeather() อ่านจาก Script Properties
const FINANCE_SPREADSHEET_ID = '1gmlWyRWMA1qFS7FC11-bLEV_RgjVgKqJnQ3fyJrK6S8';

const NEWS_SOURCES = [
  { label: '📰 ทั่วไป', url: 'https://www.matichon.co.th/feed', count: 5 },
  { label: '💻 IT', url: 'https://www.techtalkthai.com/feed/', count: 4 },
  { label: '⚽ กีฬา', url: 'https://www.smmsport.com/feed/', count: 3 },
];

// ─────────────────────────────────────────────
// ผู้ใช้หลายคน
// • เจ้าของ (USER_ID)      ใช้ได้ทุกอย่าง ข้อมูลเดิมทั้งหมดเป็นของเจ้าของ
// • สมาชิก (MEMBERS)       ใช้ได้เฉพาะนัดหมาย/เตือนความจำ/อากาศ/คุย
//                          แต่ละคนมีปฏิทินของตัวเองในบัญชี Google ของเจ้าของ
// • คนแปลกหน้า            บอทไม่ทำอะไรให้ แค่ส่งคำขอไปให้เจ้าของกด "อนุญาต"
// ─────────────────────────────────────────────
let CURRENT = null; // { userId, role: 'owner'|'member', name, calendarId } — null = รันจาก trigger ในนามเจ้าของ

function getOwnerId() { return PropertiesService.getScriptProperties().getProperty('USER_ID'); }
function getMembers() { return JSON.parse(PropertiesService.getScriptProperties().getProperty('MEMBERS') || '{}'); }
function saveMembers(m) { PropertiesService.getScriptProperties().setProperty('MEMBERS', JSON.stringify(m)); }
function getPending() { return JSON.parse(PropertiesService.getScriptProperties().getProperty('PENDING_MEMBERS') || '{}'); }
function savePending(p) { PropertiesService.getScriptProperties().setProperty('PENDING_MEMBERS', JSON.stringify(p)); }

function contextFor(userId) {
  if (!userId) return null;
  if (userId === getOwnerId()) return { userId: userId, role: 'owner', name: 'เจ้าของ', calendarId: CALENDAR_ID };
  const m = getMembers()[userId];
  if (m) return { userId: userId, role: 'member', name: m.name, calendarId: m.calendarId };
  return null;
}

function allContexts() {
  const list = [];
  const owner = getOwnerId();
  if (owner) list.push(contextFor(owner));
  Object.keys(getMembers()).forEach(id => list.push(contextFor(id)));
  return list;
}

function isOwner() { return !CURRENT || CURRENT.role === 'owner'; }

function getCalendar() {
  const id = CURRENT ? CURRENT.calendarId : CALENDAR_ID;
  const cal = CalendarApp.getCalendarById(id);
  if (!cal) throw new Error('ไม่พบปฏิทิน ' + id);
  return cal;
}

// ค่าที่แยกรายคน — เจ้าของใช้ชื่อ key เดิม (ข้อมูลเก่ายังอยู่ครบ) สมาชิกต่อท้ายด้วย userId
function userKey(base) {
  return isOwner() ? base : base + '_' + CURRENT.userId;
}

// รันงานของ trigger ให้ทีละคน คนหนึ่งพังไม่ลากคนอื่น
function forEachUser(task, label) {
  allContexts().forEach(ctx => {
    CURRENT = ctx;
    try { task(); } catch (err) { Logger.log('❌ ' + label + ' (' + ctx.name + '): ' + err.message); }
  });
  CURRENT = null;
}

function ownerOnly(replyToken, fn) {
  if (isOwner()) { fn(); return; }
  reply(replyToken, '🔒 เรื่องนี้เป็นข้อมูลส่วนตัวของเจ้าของบอทค่ะ\n\nที่ใช้ได้:\n📌 บันทึกนัด เช่น "หาหมอฟัน พรุ่งนี้ 10 โมง"\n📅 "ดูนัด" / "ดูนัดสัปดาห์นี้"\n✏️ "แก้นัด ..." / 🗑 "ยกเลิกนัด ..."\n🌤 "อากาศ" (แชร์ตำแหน่งก่อน)\n💬 คุยเล่นได้เลย');
}

// ─────────────────────────────────────────────
function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const evt = body.events && body.events[0];
    if (!evt || evt.type !== 'message') return ok();
    // กลุ่ม/ห้องแชทยังไม่รองรับ — เงียบไว้ ไม่ให้ใครในกลุ่มเห็นข้อมูลของเจ้าของ
    if (!evt.source || evt.source.type !== 'user') return ok();
    const userId = evt.source.userId;
    const props = PropertiesService.getScriptProperties();
    if (!props.getProperty('USER_ID')) props.setProperty('USER_ID', userId);
    CURRENT = contextFor(userId);
    if (!CURRENT) { handleStranger(userId, evt.replyToken); return ok(); }

    if (evt.message.type === 'location') { handleSetLocation(evt.message, evt.replyToken); return ok(); }
    if (evt.message.type !== 'text') return ok();
    const text = evt.message.text.trim();
    if (isOwner() && handleMemberAdmin(text, evt.replyToken)) return ok();
    if (/^ตั้งชื่อ\s/.test(text)) {
      const name = text.replace(/^ตั้งชื่อ\s+/, '').trim();
      const profile2 = JSON.parse(props.getProperty(userKey('USER_PROFILE')) || '{}');
      profile2['ชื่อบอท'] = name;
      props.setProperty(userKey('USER_PROFILE'), JSON.stringify(profile2));
      reply(evt.replyToken, '✅ ตั้งชื่อเป็น "' + name + '" แล้วค่ะ');
      return ok();
    }
    // ต้องเช็คก่อนคำสั่ง "ยกเลิก/ลบ" ด้านล่าง เพราะขึ้นต้นด้วย "ลบ" เหมือนกัน
    // (เดิมอยู่หลังกัน ทำให้ "ลบ" / "ลบบัตร" ไปตกที่ยกเลิกนัดและไม่เคยทำงาน)
    if (/^ลบบัตร\s/.test(text)) { ownerOnly(evt.replyToken, () => handleDeleteCard(text, evt.replyToken)); return ok(); }
    if (/^(ลบ|ลบล่าสุด|undo)$/.test(text)) { ownerOnly(evt.replyToken, () => handleFinanceDeleteLast(evt.replyToken)); return ok(); }
    if (/^(ยกเลิก|ลบนัด|ลบ)/.test(text)) { handleCancel(text, evt.replyToken); return ok(); }
    if (/^(ดูนัด|เช็คนัด|นัดวัน|ตารางนัด|วีคนี้|สัปดาห์นี้|สัปดาห์หน้า|เดือนนี้)|นัด.*(สัปดาห์|วีค|เดือน)/.test(text)) { handleViewEvents(text, evt.replyToken); return ok(); }
    if (/^(แก้นัด|เปลี่ยนนัด|ย้ายนัด|แก้ไขนัด)/.test(text)) { handleEditEvent(text, evt.replyToken); return ok(); }
    if (/วันหยุด/.test(text)) { handleHoliday(text, evt.replyToken); return ok(); }
    if (/^(ข่าว|ข่าววันนี้|ดูข่าว|อัพเดทข่าว)$/.test(text)) { fetchDailyNews(evt.replyToken); return ok(); }
    if (/^(อากาศ|ดูอากาศ|อากาศวันนี้|ฝนมั้ย|ฝนไหม)$/.test(text)) {
      const w = getWeather();
      reply(evt.replyToken, w || '❌ ยังไม่ได้บันทึกตำแหน่งค่ะ\nกด Share Location ใน LINE แล้วส่งมาได้เลยนะคะ 📍');
      return ok();
    }

    // Credit card commands — เจ้าของเท่านั้น
    const rt = evt.replyToken;
    if (/^(จ่ายแล้ว|ยังไม่จ่าย)(\s|$)/.test(text)) { ownerOnly(rt, () => handleCardPaid(text, rt)); return ok(); }
    if (/^(ดูบัตร|บัตรของฉัน|บัตรทั้งหมด|มีบัตรอะไรบ้าง)$/.test(text)) { ownerOnly(rt, () => handleListCards(rt)); return ok(); }
    if (/บัตร.*(ครบ|ชำระ|จ่าย|วันที่\s*\d)|เพิ่มบัตร/.test(text)) { ownerOnly(rt, () => handleAddCard(text, rt)); return ok(); }

    // Finance commands — เจ้าของเท่านั้น
    if (/^(ยอด|สรุปการเงิน|ดูยอด|ดูเงิน|เงินเดือนนี้)$/.test(text)) { ownerOnly(rt, () => handleFinanceSummary(rt)); return ok(); }
    if (/^(วันนี้|รายการวันนี้|วันนี้ใช้อะไร)$/.test(text)) { ownerOnly(rt, () => handleFinanceToday(rt)); return ok(); }
    if (/^(งบ|ดูงบ|งบประมาณ)$/.test(text)) { ownerOnly(rt, () => handleFinanceBudget(rt)); return ok(); }
    if (/^(สุขภาพ|สุขภาพการเงิน|health)$/.test(text)) { ownerOnly(rt, () => handleFinanceHealth(rt)); return ok(); }
    if (/^(ยอดหมวด|แยกหมวด|รายจ่ายหมวด)$/.test(text)) { ownerOnly(rt, () => handleFinanceCategorySummary(rt)); return ok(); }
    // บันทึกรายจ่ายจับจากรูปแบบข้อความ — สมาชิกข้ามไปเป็นนัด/คุยแทน ไม่บันทึกลงบัญชีของเจ้าของ
    if (isOwner()) {
      if (/^(ออม|รายรับ|รายจ่าย)\s/.test(text) || /^(รับ|จ่าย)\s/.test(text) || /^ค่า/.test(text)) { handleFinanceRecord(text, rt); return ok(); }
      if (mightBeFinance(text)) { handleFinanceRecord(text, rt); return ok(); }
    }

    const parsed = parseAppointmentWithAI(text);
    if (parsed) {
      getCalendar().createEvent(parsed.title, parsed.start, parsed.end);
      const ds = Utilities.formatDate(parsed.start, 'Asia/Bangkok', 'dd/MM/yyyy HH:mm');
      reply(rt, '✅ บันทึกนัดแล้ว!\n📌 ' + parsed.title + '\n🗓 ' + ds + ' น.');
    } else {
      const aiReply = callOpenAI(text);
      reply(rt, aiReply);
    }
    return ok();
  } catch(err) {
    Logger.log('❌ doPost ล้มเหลว: ' + err.message + '\n' + err.stack);
    return ok();
  }
}

// ─────────────────────────────────────────────
// สมาชิก: ขออนุญาต / อนุญาต / ปฏิเสธ / ดู / ลบ
// ─────────────────────────────────────────────
function getLineDisplayName(userId) {
  try {
    const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/profile/' + userId, {
      headers: { 'Authorization': 'Bearer ' + LINE_TOKEN },
      muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) {
      Logger.log('⚠️ อ่านชื่อ LINE ไม่ได้ HTTP ' + res.getResponseCode() + ' ' + res.getContentText());
      return null;
    }
    return JSON.parse(res.getContentText()).displayName || null;
  } catch (err) {
    Logger.log('⚠️ อ่านชื่อ LINE ไม่ได้: ' + err.message);
    return null;
  }
}

// คนที่ยังไม่ได้รับอนุญาต — แจ้งเจ้าของครั้งเดียว ทักซ้ำไม่แจ้งซ้ำ (reply ไม่กินโควต้า)
function handleStranger(userId, replyToken) {
  const pending = getPending();
  if (pending[userId] && pending[userId].rejected) return; // ปฏิเสธไปแล้ว เงียบไว้
  if (!pending[userId]) {
    const name = getLineDisplayName(userId) || ('ผู้ใช้ ' + userId.substring(0, 6));
    pending[userId] = { name: name, requestedAt: new Date().toISOString() };
    savePending(pending);
    CURRENT = null; // push ไปหาเจ้าของ
    push('👤 มีคนขอใช้บอท: ' + name + '\n\nพิมพ์ "อนุญาต ' + name + '"\nเพื่อให้ใช้นัดหมาย/เตือนความจำได้ (ไม่เห็นข้อมูลการเงิน)\n\nหรือ "ปฏิเสธ ' + name + '"');
  }
  reply(replyToken, '🙏 สวัสดีค่ะ ส่งคำขอใช้งานไปให้เจ้าของบอทแล้วนะคะ\nพอได้รับอนุญาตจะทักกลับไปเลยค่ะ');
}

function findByName(map, query) {
  const ids = Object.keys(map);
  if (!query) return ids;
  const q = query.toLowerCase();
  const exact = ids.filter(id => String(map[id].name).toLowerCase() === q);
  return exact.length ? exact : ids.filter(id => String(map[id].name).toLowerCase().indexOf(q) >= 0);
}

// คืน true ถ้าเป็นคำสั่งจัดการสมาชิก (เจ้าของเท่านั้น)
function handleMemberAdmin(text, replyToken) {
  let m;
  if (/^(ดูสมาชิก|สมาชิก|ผู้ใช้)$/.test(text)) { handleListMembers(replyToken); return true; }
  if ((m = text.match(/^อนุญาต(?:\s+(.+))?$/))) { handleApprove(m[1], replyToken, false); return true; }
  if ((m = text.match(/^ปฏิเสธ(?:\s+(.+))?$/))) { handleApprove(m[1], replyToken, true); return true; }
  if ((m = text.match(/^ลบสมาชิก\s+(.+)$/))) { handleRemoveMember(m[1].trim(), replyToken); return true; }
  return false;
}

function handleApprove(query, replyToken, reject) {
  const pending = getPending();
  const open = {};
  Object.keys(pending).forEach(id => { if (!pending[id].rejected) open[id] = pending[id]; });
  const ids = findByName(open, query && query.trim());
  if (ids.length === 0) { reply(replyToken, '📭 ไม่มีคำขอที่รออยู่' + (query ? 'ชื่อ "' + query.trim() + '"' : '') + 'ค่ะ'); return; }
  if (ids.length > 1) {
    reply(replyToken, '❓ มีคำขอหลายคน ระบุชื่อด้วยนะคะ\n' + ids.map(id => '• "' + (reject ? 'ปฏิเสธ ' : 'อนุญาต ') + open[id].name + '"').join('\n'));
    return;
  }
  const id = ids[0];
  const req = pending[id];

  if (reject) {
    req.rejected = true;
    savePending(pending);
    reply(replyToken, '🚫 ปฏิเสธ ' + req.name + ' แล้วค่ะ บอทจะไม่ตอบคนนี้อีก');
    return;
  }

  // ปฏิทินของสมาชิกสร้างในบัญชีของเจ้าของ แล้วเจ้าของแชร์ให้เองทาง Google Calendar
  const cal = CalendarApp.createCalendar('นัดของ ' + req.name, { timeZone: 'Asia/Bangkok' });
  const members = getMembers();
  members[id] = { name: req.name, calendarId: cal.getId(), approvedAt: new Date().toISOString() };
  saveMembers(members);
  delete pending[id];
  savePending(pending);

  reply(replyToken,
    '✅ อนุญาต ' + req.name + ' แล้วค่ะ\n' +
    '📅 สร้างปฏิทิน "นัดของ ' + req.name + '" ให้แล้ว\n\n' +
    'ถ้าอยากให้ ' + req.name + ' เห็นนัดในแอป Google Calendar ด้วย:\n' +
    '1. เปิด calendar.google.com บนคอม\n' +
    '2. ที่ "นัดของ ' + req.name + '" กด ⋮ → การตั้งค่าและการแชร์\n' +
    '3. แชร์กับบุคคลที่เจาะจง → ใส่ Gmail ของ ' + req.name + '\n' +
    '4. สิทธิ์ "ทำการเปลี่ยนแปลงกิจกรรม"');

  CURRENT = contextFor(id); // ทักกลับไปหาสมาชิก
  push('🎉 ได้รับอนุญาตแล้วค่ะ! ยินดีที่ได้ช่วยนะคะ\n\n' +
    'ลองพิมพ์:\n📌 "หาหมอฟัน พรุ่งนี้ 10 โมง"\n📅 "ดูนัด" / "ดูนัดสัปดาห์นี้"\n✏️ "แก้นัดหมอฟัน เป็นบ่ายโมง"\n🗑 "ยกเลิกนัดหมอฟัน พรุ่งนี้"\n🌤 แชร์ตำแหน่ง แล้วพิมพ์ "อากาศ"\n\n' +
    '⏰ จะเตือนก่อนนัด 1 ชม. / 30 นาที / 5 นาที\n🌅 สรุปนัดทุกเช้า 6 โมง\n🌙 เตือนนัดพรุ่งนี้ตอน 2 ทุ่ม');
  CURRENT = contextFor(getOwnerId());
}

function handleListMembers(replyToken) {
  const members = getMembers();
  const pending = getPending();
  const memberIds = Object.keys(members);
  const waiting = Object.keys(pending).filter(id => !pending[id].rejected);
  let msg = '👥 สมาชิก ' + memberIds.length + ' คน\n────────────────\n';
  msg += memberIds.length ? memberIds.map(id => '• ' + members[id].name).join('\n') : '(ยังไม่มี)';
  if (waiting.length) msg += '\n\n⏳ รออนุญาต:\n' + waiting.map(id => '• ' + pending[id].name).join('\n');
  msg += '\n────────────────\nลบ: "ลบสมาชิก <ชื่อ>"';
  reply(replyToken, msg);
}

// ลบแค่สิทธิ์ — ปฏิทินของคนนั้นยังเก็บไว้ ไม่ลบนัดทิ้ง
function handleRemoveMember(query, replyToken) {
  const members = getMembers();
  const ids = findByName(members, query);
  if (ids.length !== 1) {
    reply(replyToken, ids.length === 0 ? '❌ ไม่พบสมาชิกชื่อ "' + query + '" ค่ะ' : '❓ ชื่อซ้ำกันหลายคน พิมพ์ชื่อให้ครบนะคะ');
    return;
  }
  const removed = members[ids[0]];
  delete members[ids[0]];
  saveMembers(members);
  reply(replyToken, '🗑 ลบ ' + removed.name + ' ออกจากสมาชิกแล้วค่ะ\nปฏิทิน "นัดของ ' + removed.name + '" ยังเก็บไว้ใน Google Calendar ไม่ได้ลบ');
}

// ─────────────────────────────────────────────
function parseAppointmentWithAI(text) {
  const today = new Date();
  const dateStr = Utilities.formatDate(today, 'Asia/Bangkok', 'yyyy-MM-dd');
  const days = ['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัส','ศุกร์','เสาร์'];
  const prompt = 'วันนี้คือ ' + dateStr + ' วัน' + days[today.getDay()] + ' ผู้ใช้ส่งข้อความ: "' + text + '"\nวิเคราะห์ว่าเป็นการบันทึกนัดหมายมั้ย ตอบ JSON อย่างเดียว:\nถ้าเป็นนัด: {"isAppt":true,"date":"YYYY-MM-DD","hour":13,"minute":30,"duration":60,"title":"ชื่อนัด"}\nถ้าไม่ใช่: {"isAppt":false}\nกฎ: "เสาร์หน้า"=วันเสาร์ถัดไปนับจากวันนี้ / "ครึ่ง"=30นาที / "บ่ายโมงครึ่ง"={"hour":13,"minute":30} / duration คือนาที เช่น 2 ชั่วโมง=120, 30 นาที=30, ถ้าไม่ระบุ=60 / คำนวณวันที่ให้แม่นยำ';
  const res = UrlFetchApp.fetch('https://api.openai.com/v1/chat/completions', {
    method: 'post',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + OPENAI_KEY },
    payload: JSON.stringify({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], max_tokens: 100, temperature: 0 }),
    muteHttpExceptions: true
  });
  try {
    let content = JSON.parse(res.getContentText()).choices[0].message.content.trim();
    content = content.replace(/```json\n?/g,'').replace(/```\n?/g,'').trim();
    const parsed = JSON.parse(content);
    if (!parsed.isAppt || !parsed.date || parsed.hour === undefined || !parsed.title) return null;
    const [y, mo, d] = parsed.date.split('-').map(Number);
    const start = new Date(y, mo - 1, d, parsed.hour, parsed.minute || 0, 0);
    const durationMs = (parsed.duration || 60) * 60000;
    const end = new Date(start.getTime() + durationMs);
    return { title: parsed.title, start, end };
  } catch(e) { return null; }
}

// ─────────────────────────────────────────────
function handleCancel(text, replyToken) {
  const today = new Date();
  const dateStr = Utilities.formatDate(today, 'Asia/Bangkok', 'yyyy-MM-dd');
  const days = ['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัส','ศุกร์','เสาร์'];
  const prompt = 'วันนี้คือ ' + dateStr + ' วัน' + days[today.getDay()] + '\nข้อความ: "' + text + '"\nวิเคราะห์คำสั่งยกเลิกนัด ตอบ JSON อย่างเดียว:\n{"date":"YYYY-MM-DD","keyword":"ชื่อนัด หรือ empty string ถ้าไม่ระบุ"}\nกฎ: "พรุ่งนี้"=วันถัดไป / "วันเสาร์"=เสาร์ถัดไป / "วันนี้"=วันนี้ / ถ้าไม่บอกวันให้ใช้วันนี้';
  try {
    const res = UrlFetchApp.fetch('https://api.openai.com/v1/chat/completions', {
      method: 'post',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + OPENAI_KEY },
      payload: JSON.stringify({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], max_tokens: 80, temperature: 0 }),
      muteHttpExceptions: true
    });
    let content = JSON.parse(res.getContentText()).choices[0].message.content.trim();
    content = content.replace(/```json\n?/g,'').replace(/```\n?/g,'').trim();
    const parsed = JSON.parse(content);
    if (!parsed.date) { reply(replyToken, '❓ ระบุวันที่ด้วยนะ เช่น "ยกเลิกนัดพรุ่งนี้"'); return; }
    const [y, mo, d] = parsed.date.split('-').map(Number);
    const start = new Date(y, mo - 1, d, 0, 0, 0);
    const end   = new Date(y, mo - 1, d, 23, 59, 59);
    const events = getCalendar().getEvents(start, end);
    const keyword = (parsed.keyword || '').trim().toLowerCase();
    const matched = keyword ? events.filter(e => e.getTitle().toLowerCase().includes(keyword)) : events;
    if (matched.length === 0) { reply(replyToken, '❌ ไม่พบนัดในวันที่ระบุ'); return; }
    matched.forEach(e => e.deleteEvent());
    reply(replyToken, '🗑 ยกเลิกนัดแล้ว!\n' + matched.map(e => '📌 ' + e.getTitle()).join('\n'));
  } catch(e) { reply(replyToken, '❌ เกิดข้อผิดพลาด ลองใหม่อีกครั้ง'); }
}

// ─────────────────────────────────────────────
function handleViewEvents(text, replyToken) {
  const today = new Date();
  const dateStr = Utilities.formatDate(today, 'Asia/Bangkok', 'yyyy-MM-dd');
  const days = ['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัส','ศุกร์','เสาร์'];
  const prompt = 'วันนี้คือ ' + dateStr + ' วัน' + days[today.getDay()] + '\nข้อความ: "' + text + '"\nระบุช่วงวันที่ที่ต้องการดูนัด ตอบ JSON อย่างเดียว:\n{"startDate":"YYYY-MM-DD","endDate":"YYYY-MM-DD"}\nกฎ: "พรุ่งนี้"=วันถัดไป / "สัปดาห์นี้"=จันทร์ถึงอาทิตย์ของสัปดาห์นี้ / "สัปดาห์หน้า"=สัปดาห์ถัดไป / "เดือนนี้"=ต้นเดือนถึงสิ้นเดือน / ถ้าไม่ระบุ=วันนี้';
  try {
    const res = UrlFetchApp.fetch('https://api.openai.com/v1/chat/completions', {
      method: 'post',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + OPENAI_KEY },
      payload: JSON.stringify({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], max_tokens: 80, temperature: 0 }),
      muteHttpExceptions: true
    });
    let content = JSON.parse(res.getContentText()).choices[0].message.content.trim();
    content = content.replace(/```json\n?/g,'').replace(/```\n?/g,'').trim();
    const parsed = JSON.parse(content);
    const [sy, sm, sd] = parsed.startDate.split('-').map(Number);
    const [ey, em, ed] = parsed.endDate.split('-').map(Number);
    const start = new Date(sy, sm - 1, sd, 0, 0, 0);
    const end   = new Date(ey, em - 1, ed, 23, 59, 59);
    const events = getCalendar().getEvents(start, end);
    if (events.length === 0) { reply(replyToken, '📭 ไม่มีนัดในช่วงที่ระบุ'); return; }
    const label = parsed.startDate === parsed.endDate
      ? Utilities.formatDate(start, 'Asia/Bangkok', 'dd/MM/yyyy')
      : Utilities.formatDate(start, 'Asia/Bangkok', 'dd/MM') + ' — ' + Utilities.formatDate(end, 'Asia/Bangkok', 'dd/MM/yyyy');
    const list = events.map(e =>
      '📌 ' + Utilities.formatDate(e.getStartTime(), 'Asia/Bangkok', 'dd/MM HH:mm') + ' — ' + e.getTitle()
    ).join('\n');
    reply(replyToken, '📅 นัด ' + label + '\n\n' + list);
  } catch(e) { reply(replyToken, '❌ เกิดข้อผิดพลาด ลองใหม่อีกครั้ง'); }
}

// ─────────────────────────────────────────────
function handleEditEvent(text, replyToken) {
  const today = new Date();
  const dateStr = Utilities.formatDate(today, 'Asia/Bangkok', 'yyyy-MM-dd');
  const days = ['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัส','ศุกร์','เสาร์'];
  const prompt = 'วันนี้คือ ' + dateStr + ' วัน' + days[today.getDay()] + '\nข้อความ: "' + text + '"\nวิเคราะห์คำสั่งแก้ไขนัด ตอบ JSON อย่างเดียว:\n{"searchDate":"YYYY-MM-DD","keyword":"ชื่อนัดเดิม หรือ empty string","newDate":"YYYY-MM-DD หรือ null","newHour":null,"newMinute":null,"newTitle":null}\nnewHour/newMinute/newTitle ให้เป็น null ถ้าไม่เปลี่ยน';
  try {
    const res = UrlFetchApp.fetch('https://api.openai.com/v1/chat/completions', {
      method: 'post',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + OPENAI_KEY },
      payload: JSON.stringify({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], max_tokens: 150, temperature: 0 }),
      muteHttpExceptions: true
    });
    let content = JSON.parse(res.getContentText()).choices[0].message.content.trim();
    content = content.replace(/```json\n?/g,'').replace(/```\n?/g,'').trim();
    const p = JSON.parse(content);
    const [sy, sm, sd] = p.searchDate.split('-').map(Number);
    const searchStart = new Date(sy, sm - 1, sd, 0, 0, 0);
    const searchEnd   = new Date(sy, sm - 1, sd, 23, 59, 59);
    const events = getCalendar().getEvents(searchStart, searchEnd);
    const keyword = (p.keyword || '').trim().toLowerCase();
    const matched = keyword ? events.filter(e => e.getTitle().toLowerCase().includes(keyword)) : events;
    if (matched.length === 0) { reply(replyToken, '❌ ไม่พบนัดที่ระบุ'); return; }
    const evt = matched[0];
    const oldStart = evt.getStartTime();
    const newTitle = p.newTitle || evt.getTitle();
    let newStart, newEnd;
    if (p.newDate) {
      const [ny, nm, nd] = p.newDate.split('-').map(Number);
      const h = p.newHour !== null ? p.newHour : oldStart.getHours();
      const m = p.newMinute !== null ? p.newMinute : oldStart.getMinutes();
      newStart = new Date(ny, nm - 1, nd, h, m, 0);
      newEnd   = new Date(ny, nm - 1, nd, h + 1, m, 0);
    } else if (p.newHour !== null) {
      newStart = new Date(oldStart.getFullYear(), oldStart.getMonth(), oldStart.getDate(), p.newHour, p.newMinute || 0, 0);
      newEnd   = new Date(oldStart.getFullYear(), oldStart.getMonth(), oldStart.getDate(), p.newHour + 1, p.newMinute || 0, 0);
    } else {
      newStart = oldStart;
      newEnd   = evt.getEndTime();
    }
    evt.deleteEvent();
    getCalendar().createEvent(newTitle, newStart, newEnd);
    const ds = Utilities.formatDate(newStart, 'Asia/Bangkok', 'dd/MM/yyyy HH:mm');
    reply(replyToken, '✏️ แก้ไขนัดแล้ว!\n📌 ' + newTitle + '\n🗓 ' + ds + ' น.');
  } catch(e) { reply(replyToken, '❌ เกิดข้อผิดพลาด ลองใหม่อีกครั้ง'); }
}

// ─────────────────────────────────────────────
function handleHoliday(text, replyToken) {
  const today = new Date();
  const dateStr = Utilities.formatDate(today, 'Asia/Bangkok', 'yyyy-MM-dd');
  const days = ['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัส','ศุกร์','เสาร์'];
  const prompt = 'วันนี้คือ ' + dateStr + ' วัน' + days[today.getDay()] + '\nข้อความ: "' + text + '"\nวิเคราะห์ว่าเป็นการบันทึกวันหยุดมั้ย ตอบ JSON อย่างเดียว:\nถ้าเป็นวันหยุด: {"isHoliday":true,"date":"YYYY-MM-DD"}\nถ้าไม่ใช่: {"isHoliday":false}\nกฎ: "วันนี้"=วันนี้ / "พรุ่งนี้"=วันถัดไป / "1/06/26" หรือ "01/06/2026"=2026-06-01 / คำนวณวันที่ให้แม่นยำ';
  try {
    const res = UrlFetchApp.fetch('https://api.openai.com/v1/chat/completions', {
      method: 'post',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + OPENAI_KEY },
      payload: JSON.stringify({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], max_tokens: 60, temperature: 0 }),
      muteHttpExceptions: true
    });
    let content = JSON.parse(res.getContentText()).choices[0].message.content.trim();
    content = content.replace(/```json\n?/g,'').replace(/```\n?/g,'').trim();
    const parsed = JSON.parse(content);
    if (!parsed.isHoliday || !parsed.date) {
      reply(replyToken, callOpenAI(text));
      return;
    }
    const [y, mo, d] = parsed.date.split('-').map(Number);
    const date = new Date(y, mo - 1, d);
    getCalendar().createAllDayEvent('วันหยุด', date);
    const ds = Utilities.formatDate(date, 'Asia/Bangkok', 'dd/MM/yyyy');
    reply(replyToken, '✅ บันทึกวันหยุดแล้วค่ะ!\n🎉 ' + ds);
  } catch(e) { reply(replyToken, '❌ เกิดข้อผิดพลาด ลองใหม่อีกครั้ง'); }
}

// ─────────────────────────────────────────────
// คำนวณวันครบกำหนดจริงของเดือนนั้น ๆ
// ถ้าเดือนสั้นกว่า dueDay (เช่น ตั้งวันที่ 31 แต่ ก.ย. มี 30 วัน) ให้เลื่อนมาวันสุดท้ายของเดือน
// คำนวณวันครบกำหนดจริงของเดือนนั้น ๆ
// ถ้าเดือนสั้นกว่าวันที่ตั้งไว้ (เช่น ตั้ง 31 แต่ ก.ย. มี 30 วัน) ให้เลื่อนมาวันสุดท้ายของเดือน
function creditCardDueDate(dueDay, year, month) {
  const lastDay = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(dueDay, lastDay));
}

// คีย์เดือนปัจจุบัน ใช้รีเซ็ตสถานะ "จ่ายแล้ว" อัตโนมัติทุกเดือน
function currentMonthKey() {
  return Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM');
}

function getPaidMap() {
  return JSON.parse(PropertiesService.getScriptProperties().getProperty('CARD_PAID') || '{}');
}

function setPaidMap(map) {
  PropertiesService.getScriptProperties().setProperty('CARD_PAID', JSON.stringify(map));
}

// เตือนทุกวันเวลา 10:00 ตลอดช่วงครบกำหนด จนกว่าจะพิมพ์ "จ่ายแล้ว <ชื่อบัตร>"
// บัตรที่ช่วงชำระตรงกันจะรวมเป็นข้อความเดียว
function checkCreditCards() {
  try {
    const cards = getCreditCards();
    if (cards.length === 0) return;

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const monthKey = currentMonthKey();
    const paid = getPaidMap();
    const groups = {};

    cards.forEach(c => {
      const from = creditCardDueDate(c.dueFrom, today.getFullYear(), today.getMonth());
      const to   = creditCardDueDate(c.dueTo,   today.getFullYear(), today.getMonth());
      if (today.getTime() < from.getTime() || today.getTime() > to.getTime()) return; // ยังไม่ถึง/เลยช่วงแล้ว
      if (paid[c.name.toLowerCase()] === monthKey) return;                            // กดว่าจ่ายแล้วเดือนนี้
      const key = c.dueFrom + '-' + c.dueTo;
      if (!groups[key]) groups[key] = { to: to, left: Math.round((to.getTime() - today.getTime()) / 86400000), names: [] };
      groups[key].names.push(c.name);
    });

    Object.keys(groups).forEach(k => {
      const g = groups[k];
      const ds = Utilities.formatDate(g.to, 'Asia/Bangkok', 'dd/MM');
      let msg = g.left === 0 ? '🔴 วันสุดท้ายของรอบชำระแล้วค่ะ!\n' : '💳 อยู่ในช่วงครบกำหนดชำระค่ะ\n';
      msg += '────────────────\n';
      g.names.forEach(n => { msg += '• ' + n + '\n'; });
      msg += g.left === 0
        ? '\n⚠️ ต้องจ่ายวันนี้ (' + ds + ') นะคะ'
        : '\n⏳ เหลืออีก ' + g.left + ' วัน (ถึง ' + ds + ')';
      msg += '\n\nจ่ายแล้วพิมพ์:\n' + g.names.map(n => '  "จ่ายแล้ว ' + n + '"').join('\n');
      if (g.names.length > 1) msg += '\n(จ่ายครบทุกใบพิมพ์ "จ่ายแล้ว ทั้งหมด")';
      push(msg);
    });
  } catch(err) {
    Logger.log('❌ checkCreditCards ล้มเหลว: ' + err.message);
  }
}

// "จ่ายแล้ว UOB Preferred" → หยุดเตือนถึงสิ้นเดือน (พิมพ์ชื่อบางส่วนก็ได้ เช่น "จ่ายแล้ว uob")
// "จ่ายแล้ว ทั้งหมด"       → เฉพาะบัตรที่อยู่ในช่วงชำระตอนนี้
// "ยังไม่จ่าย <ชื่อ>"       → ยกเลิก
function handleCardPaid(text, replyToken) {
  const undo = /^ยังไม่จ่าย/.test(text);
  const cards = getCreditCards();
  const m = text.match(/^(?:จ่ายแล้ว|ยังไม่จ่าย)\s+(.+)$/);
  if (!m) {
    reply(replyToken, '❓ ระบุชื่อบัตรด้วยนะคะ เช่น\n' + cards.map(c => '  "จ่ายแล้ว ' + c.name + '"').join('\n'));
    return;
  }
  const q = m[1].trim().toLowerCase();
  const paid = getPaidMap();
  const monthKey = currentMonthKey();

  if (['ทั้งหมด','หมด','ครบ','all'].indexOf(q) >= 0) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const inWindow = cards.filter(c => {
      const from = creditCardDueDate(c.dueFrom, today.getFullYear(), today.getMonth());
      const to   = creditCardDueDate(c.dueTo,   today.getFullYear(), today.getMonth());
      return today.getTime() >= from.getTime() && today.getTime() <= to.getTime();
    });
    if (inWindow.length === 0) { reply(replyToken, '📭 ตอนนี้ไม่มีบัตรใบไหนอยู่ในช่วงชำระค่ะ'); return; }
    inWindow.forEach(c => { if (undo) { delete paid[c.name.toLowerCase()]; } else { paid[c.name.toLowerCase()] = monthKey; } });
    setPaidMap(paid);
    reply(replyToken, (undo ? '↩️ ยกเลิกแล้วค่ะ — กลับมาเตือน:\n' : '✅ รับทราบค่ะ! จ่ายครบแล้วเดือนนี้:\n')
      + inWindow.map(c => '• ' + c.name).join('\n'));
    return;
  }

  const card = cards.filter(c => c.name.toLowerCase() === q)[0] ||
               cards.filter(c => c.name.toLowerCase().indexOf(q) >= 0)[0];
  if (!card) {
    reply(replyToken, '❌ ไม่พบบัตร "' + m[1].trim() + '" ค่ะ\nบัตรที่มีอยู่:\n' + cards.map(c => '• ' + c.name).join('\n'));
    return;
  }
  if (undo) {
    delete paid[card.name.toLowerCase()];
    setPaidMap(paid);
    reply(replyToken, '↩️ ยกเลิกแล้วค่ะ — ' + card.name + ' กลับมาเตือนตามปกติ');
  } else {
    paid[card.name.toLowerCase()] = monthKey;
    setPaidMap(paid);
    reply(replyToken, '✅ รับทราบค่ะ! ' + card.name + ' จ่ายแล้วเดือนนี้\n🔕 หยุดเตือนจนถึงสิ้นเดือน แล้วกลับมาเตือนใหม่รอบหน้าอัตโนมัติ\n\n(กดผิดพิมพ์ "ยังไม่จ่าย ' + card.name + '" ได้ค่ะ)');
  }
}

// รันครั้งเดียวใน GAS เพื่อบันทึกบัตรทั้ง 5 ใบของนาย
function seedMyCards() {
  const cards = [
    { name: 'The1',          dueFrom: 25, dueTo: 30 },
    { name: 'First Choice',  dueFrom: 25, dueTo: 30 },
    { name: 'Line',          dueFrom: 5,  dueTo: 10 },
    { name: 'Shopee',        dueFrom: 5,  dueTo: 10 },
    { name: 'UOB Preferred', dueFrom: 20, dueTo: 25 }
  ];
  saveCreditCards(cards);
  cards.forEach(c => Logger.log('💳 ' + c.name + ' — วันที่ ' + c.dueFrom + '-' + c.dueTo));
  return '✅ บันทึกบัตร ' + cards.length + ' ใบแล้ว';
}

// ─────────────────────────────────────────────
// WEATHER
// ─────────────────────────────────────────────

function getWeather() {
  const props = PropertiesService.getScriptProperties();
  const lat = props.getProperty(userKey('WEATHER_LAT'));
  const lon = props.getProperty(userKey('WEATHER_LON'));
  const weatherKey = props.getProperty('WEATHER_KEY');
  if (!lat || !lon || !weatherKey) return null;
  try {
    const url = 'https://api.openweathermap.org/data/2.5/weather?lat=' + lat + '&lon=' + lon + '&appid=' + weatherKey + '&units=metric&lang=th';
    const data = JSON.parse(UrlFetchApp.fetch(url, { muteHttpExceptions: true }).getContentText());
    if (data.cod !== 200) return null;
    const id = data.weather[0].id;
    const icon = id >= 200 && id < 300 ? '⛈' : id < 400 ? '🌦' : id < 600 ? '🌧' : id < 700 ? '❄️' : id < 800 ? '🌫' : id === 800 ? '☀️' : '⛅';
    const locationName = props.getProperty(userKey('WEATHER_LOCATION')) || '';
    let msg = icon + ' อากาศวันนี้' + (locationName ? ' — ' + locationName : '') + '\n';
    msg += '🌡 ' + Math.round(data.main.temp) + '°C (รู้สึกเหมือน ' + Math.round(data.main.feels_like) + '°C)\n';
    msg += '💧 ความชื้น ' + data.main.humidity + '%  💨 ลม ' + Math.round(data.wind.speed * 3.6) + ' กม./ชม.\n';
    msg += '☁️ ' + data.weather[0].description;
    return msg;
  } catch(e) { return null; }
}

function handleSetLocation(message, replyToken) {
  const props = PropertiesService.getScriptProperties();
  props.setProperty(userKey('WEATHER_LAT'), String(message.latitude));
  props.setProperty(userKey('WEATHER_LON'), String(message.longitude));
  const name = message.address || 'ตำแหน่งที่แชร์';
  props.setProperty(userKey('WEATHER_LOCATION'), name);
  reply(replyToken, '📍 บันทึกตำแหน่งแล้วค่ะ!\n' + name + '\n\nจะแจ้งสภาพอากาศที่นี่ทุกเช้า 6 โมงเลยนะคะ 🌤');
}

// ─────────────────────────────────────────────
function morningBriefing() { forEachUser(morningBriefingFor, 'morningBriefing'); }

function morningBriefingFor() {
  try {
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0);
    const end   = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59);
    const events = getCalendar().getEvents(start, end);
    const days = ['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัส','ศุกร์','เสาร์'];
    const ds = Utilities.formatDate(today, 'Asia/Bangkok', 'dd/MM/yyyy');
    let msg;
    if (events.length === 0) {
      msg = '🌅 อรุณสวัสดิ์! วัน' + days[today.getDay()] + 'ที่ ' + ds + '\n\n📭 วันนี้ไม่มีนัดหมาย';
    } else {
      const list = events.map(e => '  🕐 ' + Utilities.formatDate(e.getStartTime(), 'Asia/Bangkok', 'HH:mm') + ' — ' + e.getTitle()).join('\n');
      msg = '🌅 อรุณสวัสดิ์! วัน' + days[today.getDay()] + 'ที่ ' + ds + '\n\n📅 นัดวันนี้ ' + events.length + ' รายการ:\n' + list;
    }
    push(msg);
  } catch(err) {
    Logger.log('❌ morningBriefing (ปฏิทิน) ล้มเหลว: ' + err.message);
  }
  try {
    const weather = getWeather();
    if (weather) push(weather);
  } catch(err) {
    Logger.log('❌ morningBriefing (อากาศ) ล้มเหลว: ' + err.message);
  }
  // เตือนบัตรเครดิตย้ายไป checkCreditCards() trigger 10:00 แล้ว
}

// ─────────────────────────────────────────────
function nightBriefing() { forEachUser(nightBriefingFor, 'nightBriefing'); }

function nightBriefingFor() {
  try {
    const now = new Date();
    const props = PropertiesService.getScriptProperties();
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const ds = Utilities.formatDate(t, 'Asia/Bangkok', 'dd/MM/yyyy');

    // กัน trigger ยิงซ้ำในวันเดียวกัน
    if (props.getProperty(userKey('NIGHT_BRIEFED')) === ds) return;

    const start = new Date(t.getFullYear(), t.getMonth(), t.getDate(), 0, 0, 0);
    const end   = new Date(t.getFullYear(), t.getMonth(), t.getDate(), 23, 59, 59);
    const events = getCalendar().getEvents(start, end);

    props.setProperty(userKey('NIGHT_BRIEFED'), ds);
    if (events.length === 0) return; // พรุ่งนี้ว่าง — ไม่ต้องกวนตอนกลางคืน

    const days = ['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัส','ศุกร์','เสาร์'];
    const list = events.map(e => e.isAllDayEvent()
      ? '  📌 ทั้งวัน — ' + e.getTitle()
      : '  🕐 ' + Utilities.formatDate(e.getStartTime(), 'Asia/Bangkok', 'HH:mm') + ' น. — ' + e.getTitle()
    ).join('\n');

    let msg = '🌙 เตือนล่วงหน้า — พรุ่งนี้วัน' + days[t.getDay()] + 'ที่ ' + ds;
    msg += '\n\n📅 มีนัด ' + events.length + ' รายการ:\n' + list;

    const first = events.filter(e => !e.isAllDayEvent())[0];
    if (first) {
      msg += '\n\n⏰ นัดแรก ' + Utilities.formatDate(first.getStartTime(), 'Asia/Bangkok', 'HH:mm') + ' น. เตรียมตัวไว้นะคะ';
    }
    push(msg);
  } catch(err) {
    Logger.log('❌ nightBriefing ล้มเหลว: ' + err.message);
  }
}

// ─────────────────────────────────────────────
function checkReminders() { forEachUser(checkRemindersFor, 'checkReminders'); }

function checkRemindersFor() {
  const now = new Date();
  const props = PropertiesService.getScriptProperties();
  const notified = JSON.parse(props.getProperty(userKey('NOTIFIED')) || '{}');
  const cal = getCalendar();

  cal.getEvents(new Date(now.getTime() + 55 * 60000), new Date(now.getTime() + 65 * 60000)).forEach(e => {
    const key = e.getId() + '_60';
    if (!notified[key]) {
      push('🗓 อีก 1 ชั่วโมง!\n📌 ' + e.getTitle() + '\n🕐 ' + Utilities.formatDate(e.getStartTime(), 'Asia/Bangkok', 'HH:mm') + ' น.');
      notified[key] = now.getTime();
    }
  });
  cal.getEvents(new Date(now.getTime() + 25 * 60000), new Date(now.getTime() + 35 * 60000)).forEach(e => {
    const key = e.getId() + '_30';
    if (!notified[key]) {
      push('⏳ อีก 30 นาที!\n📌 ' + e.getTitle() + '\n🕐 ' + Utilities.formatDate(e.getStartTime(), 'Asia/Bangkok', 'HH:mm') + ' น.');
      notified[key] = now.getTime();
    }
  });
  cal.getEvents(new Date(now.getTime() + 2 * 60000), new Date(now.getTime() + 8 * 60000)).forEach(e => {
    const key = e.getId() + '_5';
    if (!notified[key]) {
      push('⏰ อีก 5 นาที!\n📌 ' + e.getTitle() + '\n🕐 ' + Utilities.formatDate(e.getStartTime(), 'Asia/Bangkok', 'HH:mm') + ' น.');
      notified[key] = now.getTime();
    }
  });
  cal.getEvents(new Date(now.getTime() - 5 * 60000), new Date(now.getTime() + 5 * 60000)).forEach(e => {
    const key = e.getId() + '_now';
    if (!notified[key]) {
      push('🔔 ถึงเวลาแล้ว!\n📌 ' + e.getTitle() + '\n🕐 ' + Utilities.formatDate(e.getStartTime(), 'Asia/Bangkok', 'HH:mm') + ' น.');
      notified[key] = now.getTime();
    }
  });
  const cutoff = now.getTime() - 86400000;
  Object.keys(notified).forEach(k => { if (notified[k] < cutoff) delete notified[k]; });
  props.setProperty(userKey('NOTIFIED'), JSON.stringify(notified));
}

// ─────────────────────────────────────────────
function getTodayEvents() {
  try {
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0);
    const end   = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59);
    const events = getCalendar().getEvents(start, end);
    if (events.length === 0) return 'วันนี้ไม่มีนัดหมาย';
    return 'นัดวันนี้ ' + events.length + ' รายการ: ' + events.map(e =>
      Utilities.formatDate(e.getStartTime(), 'Asia/Bangkok', 'HH:mm') + ' — ' + e.getTitle()
    ).join(' | ');
  } catch(e) { return ''; }
}

// ─────────────────────────────────────────────
function callOpenAI(userMessage) {
  const props = PropertiesService.getScriptProperties();
  let history = JSON.parse(props.getProperty(userKey('CHAT_HISTORY')) || '[]');
  const profile = JSON.parse(props.getProperty(userKey('USER_PROFILE')) || '{}');

  const botName = profile['ชื่อบอท'] || 'เลขา';
  let profileNote = '';
  if (Object.keys(profile).length > 0) profileNote = '\n\nสิ่งที่จำเกี่ยวกับเจ้านาย: ' + JSON.stringify(profile);

  const now = new Date();
  const dateStr = Utilities.formatDate(now, 'Asia/Bangkok', 'dd/MM/yyyy');
  const timeStr = Utilities.formatDate(now, 'Asia/Bangkok', 'HH:mm');
  const days = ['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัส','ศุกร์','เสาร์'];
  const bangkokDow = parseInt(Utilities.formatDate(now, 'Asia/Bangkok', 'u')) % 7;

  const systemPrompt = `คุณชื่อ "${botName}" เป็นเลขาส่วนตัวที่ทำงานกับเจ้านายมานานหลายปี สนิทกันมากจนรู้ใจกันทุกเรื่อง ตอนนี้คือวัน${days[bangkokDow]}ที่ ${dateStr} เวลา ${timeStr} น.

คุณคุยกับเจ้านายแบบสนิทสนม ไม่เป็นทางการ เหมือนไลน์หากันในชีวิตจริง คุณรู้ว่าเจ้านายชอบอะไร ไม่ชอบอะไร และสังเกตอารมณ์ออกจากข้อความ

วิธีตอบ:
- ถ้าเจ้านายพูดสั้น ตอบสั้น อย่าอธิบายยืดยาว
- ถ้าเจ้านายเหนื่อยหรือบ่น รับฟังก่อน แล้วค่อยช่วย
- พูดตรง ๆ ไม่อ้อมค้อม ไม่ต้องสุภาพเกินจริง
- โต้ตอบได้ตามบริบท เช่น แซวเบา ๆ แสดงความห่วงใย หรือเตือนถ้าลืมอะไร
- ใช้ภาษาแชทไทยตามธรรมชาติ เช่น "อ้าว", "เฮ้ย", "โอ้โห", "ทำไมล่ะ", "แน่ใจนะ" ตามความเหมาะสม
- ห้ามพูดแบบ AI หรือใช้ bullet list เด็ดขาด
- ห้ามแกล้งทำเป็นว่าบันทึกหรือยกเลิกนัดได้เอง ระบบจัดการแยกไว้แล้ว
${profileNote}

${getTodayEvents()}`;

  const messages = [{ role: 'system', content: systemPrompt }, ...history, { role: 'user', content: userMessage }];
  const res = UrlFetchApp.fetch('https://api.openai.com/v1/chat/completions', {
    method: 'post',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + OPENAI_KEY },
    payload: JSON.stringify({ model: 'gpt-4o-mini', messages, max_tokens: 500 }),
    muteHttpExceptions: true
  });
  const aiReply = JSON.parse(res.getContentText()).choices[0].message.content;

  history.push({ role: 'user', content: userMessage });
  history.push({ role: 'assistant', content: aiReply });
  if (history.length > 20) history = history.slice(-20);
  props.setProperty(userKey('CHAT_HISTORY'), JSON.stringify(history));

  saveProfileIfMentioned(userMessage, aiReply, props);
  return aiReply;
}

// ─────────────────────────────────────────────
function saveProfileIfMentioned(userMessage, aiReply, props) {
  const profile = JSON.parse(props.getProperty(userKey('USER_PROFILE')) || '{}');
  const prompt = 'บทสนทนา:\nเจ้านาย: "' + userMessage + '"\nเลขา: "' + aiReply + '"\n\nมีข้อมูลสำคัญที่ควรจำมั้ย? ตอบ JSON อย่างเดียว:\nถ้ามี: {"hasInfo":true,"key":"ชื่อเจ้านาย","value":"เรยา"}\nถ้าไม่มี: {"hasInfo":false}\nkey ที่รองรับ: ชื่อเจ้านาย, ชื่อบอท, ส่วนสูง, น้ำหนัก, อาชีพ, วันเกิด';
  try {
    const res = UrlFetchApp.fetch('https://api.openai.com/v1/chat/completions', {
      method: 'post',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + OPENAI_KEY },
      payload: JSON.stringify({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], max_tokens: 80, temperature: 0 }),
      muteHttpExceptions: true
    });
    let content = JSON.parse(res.getContentText()).choices[0].message.content.trim();
    content = content.replace(/```json\n?/g,'').replace(/```\n?/g,'').trim();
    const result = JSON.parse(content);
    if (result.hasInfo && result.key && result.value) {
      profile[result.key] = result.value;
      props.setProperty(userKey('USER_PROFILE'), JSON.stringify(profile));
    }
  } catch(e) { Logger.log('⚠️ saveProfileIfMentioned: ' + e.message); }
}

// ─────────────────────────────────────────────
// ส่งหาคนที่กำลังทำงานให้อยู่ (CURRENT) — ถ้ารันจาก trigger ของเจ้าของ (CURRENT = null) ส่งหาเจ้าของ
function push(msg) {
  const userId = CURRENT ? CURRENT.userId : getOwnerId();
  if (!userId) return;
  UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
    method: 'post',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + LINE_TOKEN },
    payload: JSON.stringify({ to: userId, messages: [{ type: 'text', text: msg }] }),
    muteHttpExceptions: true
  });
}

function reply(replyToken, msg) {
  UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'post',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + LINE_TOKEN },
    payload: JSON.stringify({ replyToken, messages: [{ type: 'text', text: msg }] }),
    muteHttpExceptions: true
  });
}

function ok() {
  return ContentService.createTextOutput(JSON.stringify({ status: 'ok' }))
    .setMimeType(ContentService.MimeType.JSON);
}

// ─────────────────────────────────────────────
function setupTriggers() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('morningBriefing').timeBased().atHour(6).everyDays(1).inTimezone('Asia/Bangkok').create();
  ScriptApp.newTrigger('morningNews').timeBased().atHour(8).everyDays(1).inTimezone('Asia/Bangkok').create();
  ScriptApp.newTrigger('checkCreditCards').timeBased().atHour(10).everyDays(1).inTimezone('Asia/Bangkok').create();
  ScriptApp.newTrigger('nightBriefing').timeBased().atHour(20).everyDays(1).inTimezone('Asia/Bangkok').create();
  ScriptApp.newTrigger('checkReminders').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('monthEndAlert').timeBased().everyDays(1).atHour(20).inTimezone('Asia/Bangkok').create();
  return '✅ Triggers ready (6 ตัว)';
}

// ─────────────────────────────────────────────
// FINANCE TRACKER INTEGRATION
// ─────────────────────────────────────────────

function mightBeFinance(text) {
  // จับ "คำ + เลข" / "คำ + เลข + บาท" / "คำ + เลข + ช่องทาง" เช่น "ก๋วยเตี๋ยว 120 โอน"
  if (!/^.+\s+\d+(\.\d+)?(\s+\S+)?$/.test(text)) return false;
  if (text.length > 60) return false;
  const calWords = ['นัด','โมง','ทุ่ม','บ่าย','เช้า','เย็น','พรุ่งนี้','มะรืน','สัปดาห์','เดือน','อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัส','ศุกร์','เสาร์','วันที่','ปี'];
  return !calWords.some(w => text.includes(w));
}

function handleFinanceSummary(replyToken) {
  try {
    const sheet = SpreadsheetApp.openById(FINANCE_SPREADSHEET_ID).getSheetByName('Transactions');
    if (!sheet) { reply(replyToken, '❌ ไม่พบ Finance Tracker'); return; }

    const now = new Date();
    const currentMonth = Utilities.formatDate(now, 'Asia/Bangkok', 'yyyy-MM');
    const today = Utilities.formatDate(now, 'Asia/Bangkok', 'yyyy-MM-dd');
    const data = sheet.getDataRange().getValues();

    let income = 0, expense = 0, saving = 0, todayExpense = 0;
    data.slice(1).forEach(row => {
      if (!row[0]) return;
      const d = new Date(row[1]);
      if (isNaN(d)) return;
      const rowMonth = Utilities.formatDate(d, 'Asia/Bangkok', 'yyyy-MM');
      const rowDate  = Utilities.formatDate(d, 'Asia/Bangkok', 'yyyy-MM-dd');
      if (rowMonth !== currentMonth) return;
      const amt = Number(row[4]);
      if (row[2] === 'income')  income  += amt;
      if (row[2] === 'expense') expense += amt;
      if (row[2] === 'saving')  saving  += amt;
      if (row[2] === 'expense' && rowDate === today) todayExpense += amt;
    });

    const balance = income - expense - saving;
    const savingRate = income > 0 ? (saving / income * 100).toFixed(1) : 0;
    const months = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
    const label = months[now.getMonth()] + ' ' + (now.getFullYear() + 543);

    let msg = '💹 การเงิน ' + label + '\n';
    msg += '────────────────\n';
    msg += '💰 รายรับ: ' + income.toLocaleString('th-TH') + ' ฿\n';
    msg += '💸 รายจ่าย: ' + expense.toLocaleString('th-TH') + ' ฿\n';
    msg += '🏦 ออม: ' + saving.toLocaleString('th-TH') + ' ฿\n';
    msg += '💼 คงเหลือ: ' + balance.toLocaleString('th-TH') + ' ฿\n';
    msg += '📊 อัตราออม: ' + savingRate + '%';
    if (todayExpense > 0) msg += '\n────────────────\n🧾 วันนี้ใช้: ' + todayExpense.toLocaleString('th-TH') + ' ฿';

    reply(replyToken, msg);
  } catch(e) { reply(replyToken, '❌ ' + e.message); }
}

function handleFinanceToday(replyToken) {
  try {
    const sheet = SpreadsheetApp.openById(FINANCE_SPREADSHEET_ID).getSheetByName('Transactions');
    if (!sheet) { reply(replyToken, '❌ ไม่พบ Finance Tracker'); return; }
    const today = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd');
    const data = sheet.getDataRange().getValues();
    const rows = [];
    data.slice(1).forEach(row => {
      if (!row[0]) return;
      const d = new Date(row[1]);
      if (isNaN(d)) return;
      if (Utilities.formatDate(d, 'Asia/Bangkok', 'yyyy-MM-dd') !== today) return;
      rows.push({ type: row[2], category: row[3], amount: Number(row[4]), note: row[6] });
    });
    if (rows.length === 0) { reply(replyToken, '📭 วันนี้ยังไม่มีรายการค่ะ'); return; }
    const icon = { income: '💰', expense: '💸', saving: '🏦' };
    let expense = 0;
    const list = rows.map(r => {
      if (r.type === 'expense') expense += r.amount;
      return (icon[r.type] || '📝') + ' ' + (r.note || r.category) + ' ' + r.amount.toLocaleString('th-TH') + ' ฿';
    }).join('\n');
    let msg = '📋 วันนี้ ' + rows.length + ' รายการ\n────────────────\n' + list;
    msg += '\n────────────────\n💸 รวมจ่ายวันนี้: ' + expense.toLocaleString('th-TH') + ' ฿';
    reply(replyToken, msg);
  } catch(e) { reply(replyToken, '❌ ' + e.message); }
}

function handleFinanceDeleteLast(replyToken) {
  try {
    const sheet = SpreadsheetApp.openById(FINANCE_SPREADSHEET_ID).getSheetByName('Transactions');
    if (!sheet) { reply(replyToken, '❌ ไม่พบ Finance Tracker'); return; }
    const lastRow = sheet.getLastRow();
    if (lastRow <= 1) { reply(replyToken, '❌ ไม่มีรายการให้ลบค่ะ'); return; }
    const row = sheet.getRange(lastRow, 1, 1, 9).getValues()[0];
    const icon = { income: '💰', expense: '💸', saving: '🏦' }[row[2]] || '📝';
    const label = row[6] || row[3];
    const amount = Number(row[4]);
    sheet.deleteRow(lastRow);
    reply(replyToken, '🗑 ลบรายการล่าสุดแล้วค่ะ\n' + icon + ' ' + label + ' ' + amount.toLocaleString('th-TH') + ' ฿');
  } catch(e) { reply(replyToken, '❌ ' + e.message); }
}

function handleFinanceBudget(replyToken) {
  try {
    const ss = SpreadsheetApp.openById(FINANCE_SPREADSHEET_ID);
    const budgetSheet = ss.getSheetByName('Budgets');
    const txSheet = ss.getSheetByName('Transactions');
    if (!budgetSheet || !txSheet) { reply(replyToken, '❌ ไม่พบข้อมูล'); return; }
    const now = new Date();
    const currentMonth = Utilities.formatDate(now, 'Asia/Bangkok', 'yyyy-MM');
    const budgets = {};
    budgetSheet.getDataRange().getValues().slice(1).forEach(row => {
      if (!row[0]) return;
      if (row[3] === currentMonth || row[3] === '') budgets[row[1]] = Number(row[2]);
    });
    if (Object.keys(budgets).length === 0) {
      reply(replyToken, '📭 ยังไม่ได้ตั้งงบประมาณค่ะ\nตั้งได้ที่ Finance Tracker → งบประมาณ');
      return;
    }
    const spent = {};
    txSheet.getDataRange().getValues().slice(1).forEach(row => {
      if (!row[0] || row[2] !== 'expense') return;
      const d = new Date(row[1]);
      if (isNaN(d)) return;
      if (Utilities.formatDate(d, 'Asia/Bangkok', 'yyyy-MM') !== currentMonth) return;
      spent[row[3]] = (spent[row[3]] || 0) + Number(row[4]);
    });
    const months = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
    let msg = '💰 งบ ' + months[now.getMonth()] + ' ' + (now.getFullYear() + 543) + '\n────────────────\n';
    let hasAlert = false;
    Object.entries(budgets).forEach(([cat, limit]) => {
      const s = spent[cat] || 0;
      const pct = limit > 0 ? s / limit * 100 : 0;
      const dot = pct >= 100 ? '🔴' : pct >= 80 ? '🟡' : '🟢';
      msg += dot + ' ' + cat + ': ' + s.toLocaleString('th-TH') + '/' + limit.toLocaleString('th-TH') + ' ฿ (' + pct.toFixed(0) + '%)\n';
      if (pct >= 80) hasAlert = true;
    });
    if (hasAlert) msg += '\n⚠️ บางหมวดใกล้เกินงบแล้วนะคะ!';
    reply(replyToken, msg.trim());
  } catch(e) { reply(replyToken, '❌ ' + e.message); }
}

function handleFinanceHealth(replyToken) {
  try {
    const ss = SpreadsheetApp.openById(FINANCE_SPREADSHEET_ID);
    const txSheet = ss.getSheetByName('Transactions');
    if (!txSheet) { reply(replyToken, '❌ ไม่พบ Finance Tracker'); return; }
    const now = new Date();
    const months = [];
    for (let i = 2; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push(Utilities.formatDate(d, 'Asia/Bangkok', 'yyyy-MM'));
    }
    const data = txSheet.getDataRange().getValues();
    const monthly = {};
    months.forEach(m => { monthly[m] = { income: 0, expense: 0, saving: 0 }; });
    data.slice(1).forEach(row => {
      if (!row[0]) return;
      const d = new Date(row[1]);
      if (isNaN(d)) return;
      const m = Utilities.formatDate(d, 'Asia/Bangkok', 'yyyy-MM');
      if (!monthly[m]) return;
      monthly[m][row[2]] = (monthly[m][row[2]] || 0) + Number(row[4]);
    });
    const cur = monthly[months[2]];
    const savingRate = cur.income > 0 ? cur.saving / cur.income : 0;
    const expenseRatio = cur.income > 0 ? cur.expense / cur.income : 1;
    const monthsWithSaving = months.filter(m => monthly[m].saving > 0).length;
    let score = 0;
    if (savingRate >= 0.20) score += 30; else if (savingRate >= 0.10) score += 18; else if (savingRate >= 0.05) score += 10;
    if (expenseRatio <= 0.50) score += 25; else if (expenseRatio <= 0.70) score += 17; else if (expenseRatio <= 0.90) score += 5;
    score += [0, 6, 13, 20][monthsWithSaving];
    score += 15; // base budget score (no budget data here)
    const grade = score >= 90 ? 'A+' : score >= 80 ? 'A' : score >= 70 ? 'B' : score >= 60 ? 'C' : score >= 50 ? 'D' : 'F';
    const label = score >= 80 ? 'ดีมาก' : score >= 60 ? 'พอใช้' : 'ควรปรับปรุง';
    let msg = '🏥 สุขภาพการเงิน\n────────────────\n';
    msg += '🎯 คะแนน: ' + score + '/100 เกรด ' + grade + ' ' + label + '\n\n';
    msg += '💰 ออม ' + (savingRate * 100).toFixed(1) + '% ของรายรับ\n';
    msg += '💸 จ่าย ' + (expenseRatio * 100).toFixed(1) + '% ของรายรับ\n';
    msg += '📅 ออมสม่ำเสมอ ' + monthsWithSaving + '/3 เดือน';
    reply(replyToken, msg);
  } catch(e) { reply(replyToken, '❌ ' + e.message); }
}

function setupRichMenu() {
  const menu = {
    size: { width: 2500, height: 843 },
    selected: true,
    name: 'Finance Menu',
    chatBarText: '💹 Finance',
    areas: [
      { bounds: { x: 0,    y: 0, width: 625, height: 843 }, action: { type: 'message', text: 'ยอด' } },
      { bounds: { x: 625,  y: 0, width: 625, height: 843 }, action: { type: 'message', text: 'วันนี้' } },
      { bounds: { x: 1250, y: 0, width: 625, height: 843 }, action: { type: 'message', text: 'งบ' } },
      { bounds: { x: 1875, y: 0, width: 625, height: 843 }, action: { type: 'message', text: 'สุขภาพ' } }
    ]
  };
  const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/richmenu', {
    method: 'post',
    headers: { 'Authorization': 'Bearer ' + LINE_TOKEN, 'Content-Type': 'application/json' },
    payload: JSON.stringify(menu),
    muteHttpExceptions: true
  });
  const result = JSON.parse(res.getContentText());
  if (result.richMenuId) {
    PropertiesService.getScriptProperties().setProperty('RICH_MENU_ID', result.richMenuId);
    return 'สร้าง Rich Menu แล้ว ID: ' + result.richMenuId + '\nขั้นตอนต่อไป: อัปโหลดรูปภาพ';
  }
  return 'Error: ' + res.getContentText();
}

// ─────────────────────────────────────────────
// CREDIT CARD REMINDERS
// ─────────────────────────────────────────────

function getCreditCards() {
  const raw = JSON.parse(PropertiesService.getScriptProperties().getProperty('CREDIT_CARDS') || '[]');
  // รองรับข้อมูลเก่าที่เก็บเป็น dueDay วันเดียว → แปลงเป็นช่วงที่มีวันเดียว
  return raw.map(c => ({
    name: c.name,
    dueFrom: c.dueFrom || c.dueDay,
    dueTo: c.dueTo || c.dueDay || c.dueFrom
  }));
}

function saveCreditCards(cards) {
  PropertiesService.getScriptProperties().setProperty('CREDIT_CARDS', JSON.stringify(cards));
}

function handleAddCard(text, replyToken) {
  const prompt = 'ข้อความ: "' + text + '"\nวิเคราะห์ว่าเป็นการเพิ่มบัตรเครดิตหรือตั้งแจ้งเตือนชำระ ตอบ JSON อย่างเดียว:\nถ้าใช่: {"isCard":true,"name":"ชื่อบัตร","dueFrom":25,"dueTo":30}\nถ้าไม่ใช่: {"isCard":false}\n\nกฎ: ถ้าระบุวันเดียวให้ dueFrom = dueTo\n\nตัวอย่าง:\n"บัตร The1 ครบวันที่ 25-30" → {"isCard":true,"name":"The1","dueFrom":25,"dueTo":30}\n"บัตร KTC ครบทุกวันที่ 15" → {"isCard":true,"name":"KTC","dueFrom":15,"dueTo":15}\n"เพิ่มบัตร UOB Preferred ชำระ 20 ถึง 25" → {"isCard":true,"name":"UOB Preferred","dueFrom":20,"dueTo":25}';
  try {
    const res = UrlFetchApp.fetch('https://api.openai.com/v1/chat/completions', {
      method: 'post',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + OPENAI_KEY },
      payload: JSON.stringify({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], max_tokens: 80, temperature: 0 }),
      muteHttpExceptions: true
    });
    let content = JSON.parse(res.getContentText()).choices[0].message.content.trim();
    content = content.replace(/```json\n?/g,'').replace(/```\n?/g,'').trim();
    const p = JSON.parse(content);
    if (!p.isCard) { reply(replyToken, callOpenAI(text)); return; }

    const from = p.dueFrom, to = p.dueTo || p.dueFrom;
    const valid = v => v >= 1 && v <= 31;
    if (!valid(from) || !valid(to) || to < from) {
      reply(replyToken, '❌ วันครบกำหนดต้องเป็น 1-31 และวันเริ่มต้องไม่เกินวันสุดท้ายค่ะ (อ่านได้ว่า ' + from + '-' + to + ')');
      return;
    }
    const range = from === to ? 'ทุกวันที่ ' + from : 'วันที่ ' + from + '-' + to;

    const cards = getCreditCards();
    const idx = cards.map(c => c.name.toLowerCase()).indexOf(String(p.name).toLowerCase());
    if (idx >= 0) {
      cards[idx].dueFrom = from;
      cards[idx].dueTo = to;
      saveCreditCards(cards);
      reply(replyToken, '✏️ อัปเดตแล้วค่ะ!\n💳 ' + p.name + '\n📅 ครบชำระ ' + range + ' ของทุกเดือน');
    } else {
      cards.push({ name: p.name, dueFrom: from, dueTo: to });
      saveCreditCards(cards);
      reply(replyToken, '✅ บันทึกบัตรแล้วค่ะ!\n💳 ' + p.name + '\n📅 ครบชำระ ' + range + ' ของทุกเดือน\n\nจะเตือนทุกวัน 10:00 ตลอดช่วงนะคะ 😊');
    }
  } catch(e) { reply(replyToken, '❌ ' + e.message); }
}

function handleListCards(replyToken) {
  const cards = getCreditCards();
  if (cards.length === 0) {
    reply(replyToken, '📭 ยังไม่มีบัตรที่บันทึกไว้ค่ะ\n\nพิมพ์เช่น:\n"บัตร The1 ครบวันที่ 25-30"\nแล้วจะแจ้งเตือนให้ทุกเดือนเลยค่ะ');
    return;
  }
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const monthKey = currentMonthKey();
  const paid = getPaidMap();

  let msg = '💳 บัตรที่บันทึกไว้ ' + cards.length + ' ใบ\n────────────────\n';
  cards.forEach(c => {
    const range = c.dueFrom === c.dueTo ? 'วันที่ ' + c.dueFrom : 'วันที่ ' + c.dueFrom + '-' + c.dueTo;
    let from = creditCardDueDate(c.dueFrom, today.getFullYear(), today.getMonth());
    let to   = creditCardDueDate(c.dueTo,   today.getFullYear(), today.getMonth());
    if (today.getTime() > to.getTime()) { // เลยรอบเดือนนี้แล้ว ดูรอบหน้า
      from = creditCardDueDate(c.dueFrom, today.getFullYear(), today.getMonth() + 1);
      to   = creditCardDueDate(c.dueTo,   today.getFullYear(), today.getMonth() + 1);
    }
    let status;
    if (paid[c.name.toLowerCase()] === monthKey) {
      status = '✅ จ่ายแล้วเดือนนี้';
    } else if (today.getTime() >= from.getTime() && today.getTime() <= to.getTime()) {
      const left = Math.round((to.getTime() - today.getTime()) / 86400000);
      status = left === 0 ? '🔴 วันสุดท้ายวันนี้!' : '🟡 อยู่ในช่วงชำระ เหลือ ' + left + ' วัน';
    } else {
      status = '⏳ อีก ' + Math.round((from.getTime() - today.getTime()) / 86400000) + ' วันเริ่มรอบ';
    }
    msg += '💳 ' + c.name + ' (' + range + ')\n   ' + status + '\n';
  });
  msg += '────────────────\nจ่ายแล้วพิมพ์ "จ่ายแล้ว <ชื่อบัตร>"';
  reply(replyToken, msg.trim());
}

function handleDeleteCard(text, replyToken) {
  const match = text.match(/ลบบัตร\s+(.+)/);
  if (!match) { reply(replyToken, '❓ ระบุชื่อบัตรด้วยนะคะ เช่น "ลบบัตร The1"'); return; }
  const name = match[1].trim();
  const cards = getCreditCards();
  const idx = cards.findIndex(c => c.name.toLowerCase().includes(name.toLowerCase()));
  if (idx === -1) { reply(replyToken, '❌ ไม่พบบัตร "' + name + '" ค่ะ\nพิมพ์ "ดูบัตร" เพื่อดูรายชื่อ'); return; }
  const removed = cards.splice(idx, 1)[0];
  saveCreditCards(cards);
  reply(replyToken, '🗑 ลบบัตร ' + removed.name + ' แล้วค่ะ');
}

function checkBudgetAlert(category) {
  try {
    const ss = SpreadsheetApp.openById(FINANCE_SPREADSHEET_ID);
    const budgetSheet = ss.getSheetByName('Budgets');
    const txSheet = ss.getSheetByName('Transactions');
    if (!budgetSheet || !txSheet) return null;
    const currentMonth = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM');
    let limit = 0;
    budgetSheet.getDataRange().getValues().slice(1).forEach(row => {
      if (row[1] === category && (row[3] === currentMonth || row[3] === '')) limit = Number(row[2]);
    });
    if (limit === 0) return null;
    let spent = 0;
    txSheet.getDataRange().getValues().slice(1).forEach(row => {
      if (!row[0] || row[2] !== 'expense' || row[3] !== category) return;
      const d = new Date(row[1]);
      if (isNaN(d)) return;
      if (Utilities.formatDate(d, 'Asia/Bangkok', 'yyyy-MM') !== currentMonth) return;
      spent += Number(row[4]);
    });
    const pct = spent / limit * 100;
    if (pct >= 100) return '🔴 เกินงบ' + category + ' แล้วค่ะ!\n(' + spent.toLocaleString('th-TH') + '/' + limit.toLocaleString('th-TH') + ' ฿ = ' + pct.toFixed(0) + '%)';
    if (pct >= 80) return '🟡 ใกล้เต็มงบ ' + category + '!\n(' + spent.toLocaleString('th-TH') + '/' + limit.toLocaleString('th-TH') + ' ฿ = ' + pct.toFixed(0) + '%)';
    return null;
  } catch(e) { return null; }
}

function handleFinanceCategorySummary(replyToken) {
  try {
    const sheet = SpreadsheetApp.openById(FINANCE_SPREADSHEET_ID).getSheetByName('Transactions');
    if (!sheet) { reply(replyToken, '❌ ไม่พบ Finance Tracker'); return; }
    const now = new Date();
    const currentMonth = Utilities.formatDate(now, 'Asia/Bangkok', 'yyyy-MM');
    const byCategory = {};
    sheet.getDataRange().getValues().slice(1).forEach(row => {
      if (!row[0] || row[2] !== 'expense') return;
      const d = new Date(row[1]);
      if (isNaN(d) || Utilities.formatDate(d, 'Asia/Bangkok', 'yyyy-MM') !== currentMonth) return;
      byCategory[row[3]] = (byCategory[row[3]] || 0) + Number(row[4]);
    });
    if (Object.keys(byCategory).length === 0) { reply(replyToken, '📭 เดือนนี้ยังไม่มีรายจ่ายค่ะ'); return; }
    const months = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
    const sorted = Object.entries(byCategory).sort((a, b) => b[1] - a[1]);
    const total = sorted.reduce((s, [, v]) => s + v, 0);
    let msg = '📂 รายจ่ายแยกหมวด ' + months[now.getMonth()] + ' ' + (now.getFullYear() + 543) + '\n────────────────\n';
    sorted.forEach(([cat, amt]) => {
      const pct = (amt / total * 100).toFixed(0);
      msg += cat + ': ' + amt.toLocaleString('th-TH') + ' ฿ (' + pct + '%)\n';
    });
    msg += '────────────────\n💸 รวม: ' + total.toLocaleString('th-TH') + ' ฿';
    reply(replyToken, msg);
  } catch(e) { reply(replyToken, '❌ ' + e.message); }
}

function monthEndAlert() {
  try {
    const now = new Date();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    if (tomorrow.getDate() !== 1) return; // ไม่ใช่วันสุดท้ายของเดือน
    const ss = SpreadsheetApp.openById(FINANCE_SPREADSHEET_ID);
    const txSheet = ss.getSheetByName('Transactions');
    const goalSheet = ss.getSheetByName('SavingGoals');
    if (!txSheet) return;
    const currentMonth = Utilities.formatDate(now, 'Asia/Bangkok', 'yyyy-MM');
    let income = 0, expense = 0, saving = 0;
    txSheet.getDataRange().getValues().slice(1).forEach(row => {
      if (!row[0]) return;
      const d = new Date(row[1]);
      if (isNaN(d) || Utilities.formatDate(d, 'Asia/Bangkok', 'yyyy-MM') !== currentMonth) return;
      if (row[2] === 'income') income += Number(row[4]);
      if (row[2] === 'expense') expense += Number(row[4]);
      if (row[2] === 'saving') saving += Number(row[4]);
    });
    const savingRate = income > 0 ? (saving / income * 100).toFixed(1) : 0;
    const months = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
    let msg = '📅 สรุปสิ้นเดือน ' + months[now.getMonth()] + ' ' + (now.getFullYear() + 543) + '\n════════════════\n';
    msg += '💰 รายรับ: ' + income.toLocaleString('th-TH') + ' ฿\n';
    msg += '💸 รายจ่าย: ' + expense.toLocaleString('th-TH') + ' ฿\n';
    msg += '🏦 ออม: ' + saving.toLocaleString('th-TH') + ' ฿\n';
    msg += '📊 อัตราออม: ' + savingRate + '%';
    if (goalSheet) {
      const activeGoals = goalSheet.getDataRange().getValues().slice(1).filter(r => r[0] && r[6] === 'active');
      if (activeGoals.length > 0) {
        msg += '\n\n🎯 เป้าหมายการออม:\n';
        activeGoals.forEach(row => {
          const target = Number(row[2]);
          const needed = target > 0 ? Math.ceil(target / Math.max(1, (() => {
            const s = new Date(row[4]), e = new Date(row[5]);
            return (e.getFullYear() - s.getFullYear()) * 12 + (e.getMonth() - s.getMonth());
          })())) : 0;
          const pct = needed > 0 ? (saving / needed * 100).toFixed(0) : 0;
          const emoji = pct >= 100 ? '✅' : pct >= 50 ? '🟡' : '🔴';
          msg += emoji + ' ' + row[1] + ': ออมได้ ' + pct + '% ของเป้าเดือนนี้\n';
        });
      }
    }
    msg += Number(savingRate) >= 20 ? '\n🌟 ออมได้ดีมากค่ะ เดือนหน้าทำต่อไปนะ!' : Number(savingRate) < 10 ? '\n💡 เดือนหน้าลองตั้งเป้าออม 10% ดูนะคะ!' : '';
    push(msg);
  } catch(e) { Logger.log('❌ monthEndAlert ล้มเหลว: ' + e.message); }
}

// ─────────────────────────────────────────────
// DAILY NEWS
// ─────────────────────────────────────────────

function parseRssHeadlines(xmlText, count) {
  try {
    const doc = XmlService.parse(xmlText);
    const root = doc.getRootElement();
    const channel = root.getChild('channel');
    if (channel) {
      return channel.getChildren('item').slice(0, count)
        .map(item => item.getChildText('title'))
        .filter(Boolean);
    }
    // Atom fallback
    const ns = XmlService.getNamespace('http://www.w3.org/2005/Atom');
    return root.getChildren('entry', ns).slice(0, count)
      .map(entry => {
        const titleEl = entry.getChild('title', ns);
        return titleEl ? titleEl.getValue() : null;
      })
      .filter(Boolean);
  } catch(e) { return []; }
}

function fetchDailyNews(replyToken) {
  const newsBlocks = [];

  NEWS_SOURCES.forEach(src => {
    try {
      const res = UrlFetchApp.fetch(src.url, { muteHttpExceptions: true });
      const headlines = parseRssHeadlines(res.getContentText(), src.count);
      if (headlines.length > 0) {
        newsBlocks.push(src.label + ':\n' + headlines.map((h, i) => (i + 1) + '. ' + h).join('\n'));
      }
    } catch(e) {}
  });

  if (newsBlocks.length === 0) {
    const msg = '📰 ดึงข่าววันนี้ไม่ได้ค่ะ ลองใหม่ทีหลังนะคะ';
    if (replyToken) reply(replyToken, msg); else push(msg);
    return;
  }

  const today = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'dd/MM/yyyy');
  const prompt = 'วันนี้ ' + today + '\nเป็นเลขาส่วนตัวของเจ้านาย เล่าข่าวเหล่านี้ให้เจ้านายฟังตอนเช้าแบบสนิทสนม กระชับ ภาษาพูดธรรมชาติ จัดแยกเป็น 3 หมวด (ทั่วไป / IT / กีฬา) แต่ละหมวดสรุปรวม 1-2 ประโยคสั้น ๆ ห้ามใช้ bullet list:\n\n' + newsBlocks.join('\n\n');

  try {
    const res = UrlFetchApp.fetch('https://api.openai.com/v1/chat/completions', {
      method: 'post',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + OPENAI_KEY },
      payload: JSON.stringify({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], max_tokens: 600 }),
      muteHttpExceptions: true
    });
    const summary = JSON.parse(res.getContentText()).choices[0].message.content;
    const msg = '🗞 ข่าวเช้า ' + today + '\n════════════════\n' + summary;
    if (replyToken) reply(replyToken, msg); else push(msg);
  } catch(e) {
    const msg = '❌ สรุปข่าวไม่ได้ค่ะ';
    if (replyToken) reply(replyToken, msg); else push(msg);
  }
}

function morningNews() {
  fetchDailyNews(null);
}

// ─────────────────────────────────────────────
function handleFinanceRecord(text, replyToken) {
  const today = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd');
  const prompt = 'ข้อความ: "' + text + '"\nวิเคราะห์ว่าเป็นรายการการเงินมั้ย ตอบ JSON อย่างเดียว:\nถ้าใช่: {"isFinance":true,"type":"income|expense|saving","amount":60,"category":"หมวด","note":"รายละเอียด","paymentMethod":"เงินสด"}\nถ้าไม่ใช่: {"isFinance":false}\n\nหมวด expense: อาหาร, เดินทาง, ช้อปปิ้ง, ค่าน้ำค่าไฟ, ค่าเช่า, สุขภาพ, ท่องเที่ยว, บันเทิง, การศึกษา, อื่น ๆ\nหมวด income: เงินเดือน, รายได้เสริม, โบนัส, อื่น ๆ\nหมวด saving: ออมทรัพย์, กองทุน\n\nช่องทางจ่าย (paymentMethod):\n- "บัตร", "บัตรเครดิต", "credit" → "บัตรเครดิต"\n- "โอน", "transfer" → "โอน"\n- "พร้อมเพย์", "promptpay", "pp" → "PromptPay"\n- ไม่ระบุ → "เงินสด"\n\nกฎ note: ใส่ชื่อสิ่งที่ซื้อ/รายการเสมอ ห้ามเว้นว่าง\n\nตัวอย่าง:\n"กาแฟ 60" → expense 60 อาหาร เงินสด note:"กาแฟ"\n"ค่าก๋วยเตี๋ยว 120 โอน" → expense 120 อาหาร โอน note:"ก๋วยเตี๋ยว"\n"กาแฟ 60 บัตร" → expense 60 อาหาร บัตรเครดิต note:"กาแฟ"\n"BTS 44 โอน" → expense 44 เดินทาง โอน note:"BTS"\n"ค่าน้ำมัน 500" → expense 500 เดินทาง เงินสด note:"น้ำมัน"\n"ออม 5000" → saving 5000 ออมทรัพย์ โอน note:""\n"รับเงินเดือน 35000" → income 35000 เงินเดือน โอน note:"เงินเดือน"\n"นัดหมอ พรุ่งนี้" → isFinance:false';

  try {
    const res = UrlFetchApp.fetch('https://api.openai.com/v1/chat/completions', {
      method: 'post',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + OPENAI_KEY },
      payload: JSON.stringify({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], max_tokens: 100, temperature: 0 }),
      muteHttpExceptions: true
    });
    let content = JSON.parse(res.getContentText()).choices[0].message.content.trim();
    content = content.replace(/```json\n?/g,'').replace(/```\n?/g,'').trim();
    const p = JSON.parse(content);

    if (!p.isFinance) {
      reply(replyToken, callOpenAI(text));
      return;
    }

    const sheet = SpreadsheetApp.openById(FINANCE_SPREADSHEET_ID).getSheetByName('Transactions');
    if (!sheet) { reply(replyToken, '❌ ไม่พบ Finance Tracker'); return; }

    const id = Utilities.getUuid().replace(/-/g,'').substr(0, 12);
    const now = new Date().toISOString();
    const payMethod = p.paymentMethod || 'เงินสด';
    sheet.appendRow([id, today, p.type, p.category, p.amount, payMethod, p.note || '', now, now]);

    const icon = { income: '💰', expense: '💸', saving: '🏦' }[p.type];
    const label = { income: 'รายรับ', expense: 'รายจ่าย', saving: 'ออมเงิน' }[p.type];
    let msg = '✅ บันทึกแล้วค่ะ!\n' + icon + ' ' + label + ': ' + Number(p.amount).toLocaleString('th-TH') + ' ฿\n📂 ' + p.category + '  💳 ' + payMethod;
    if (p.note) msg += '\n📝 ' + p.note;
    if (p.type === 'expense') {
      const alert = checkBudgetAlert(p.category);
      if (alert) msg += '\n\n' + alert;
    }
    reply(replyToken, msg);

  } catch(e) { reply(replyToken, '❌ ' + e.message); }
}

// ─────────────────────────────────────────────
// ตัวตรวจสอบ nightBriefing — รันได้ทุกเมื่อ ไม่กระทบรอบจริง 20:00
// เปิดดูผลที่ Execution log ด้านล่าง
function checkNightBriefing() {
  const props = PropertiesService.getScriptProperties();
  const L = m => Logger.log(m);
  let pass = 0, fail = 0;
  const ok  = m => { L('✅ ' + m); pass++; };
  const bad = m => { L('❌ ' + m); fail++; };

  L('═══ ตรวจสอบ nightBriefing ═══');

  // 1) trigger ติดตั้งหรือยัง
  const handlers = ScriptApp.getProjectTriggers().map(t => t.getHandlerFunction());
  L('⏰ trigger ที่มีอยู่: ' + (handlers.join(', ') || '(ไม่มีเลย)'));
  handlers.indexOf('nightBriefing') >= 0
    ? ok('trigger nightBriefing ติดตั้งแล้ว')
    : bad('ไม่พบ trigger nightBriefing — ต้องรัน setupTriggers() ก่อน');

  // 2) มี USER_ID ไหม (push() จะเงียบสนิทถ้าไม่มี)
  const userId = props.getProperty('USER_ID');
  userId ? ok('มี USER_ID แล้ว (' + userId.substring(0, 8) + '…)')
         : bad('ไม่มี USER_ID — ต้องทักบอทใน LINE 1 ครั้งก่อน ไม่งั้นข้อความจะไม่ถูกส่งแบบเงียบ ๆ');

  // 3) ปฏิทินพรุ่งนี้มีอะไรบ้าง
  const t = new Date();
  t.setDate(t.getDate() + 1);
  const start = new Date(t.getFullYear(), t.getMonth(), t.getDate(), 0, 0, 0);
  const end   = new Date(t.getFullYear(), t.getMonth(), t.getDate(), 23, 59, 59);
  const ds = Utilities.formatDate(t, 'Asia/Bangkok', 'dd/MM/yyyy');
  let events = [];
  try {
    events = getCalendar().getEvents(start, end);
    ok('อ่านปฏิทินได้ — พรุ่งนี้ ' + ds + ' มี ' + events.length + ' รายการ');
    events.forEach(e => L('     • ' + (e.isAllDayEvent() ? 'ทั้งวัน' :
      Utilities.formatDate(e.getStartTime(), 'Asia/Bangkok', 'HH:mm')) + ' — ' + e.getTitle()));
  } catch(err) {
    bad('อ่านปฏิทินไม่ได้: ' + err.message);
  }

  // 4) ยิงของจริงเข้า LINE + อ่านคำตอบจาก LINE จริง ๆ (push ปกติกลืนคำตอบทิ้ง)
  if (userId) {
    const preview = events.length === 0
      ? '🔎 ทดสอบระบบเตือนล่วงหน้า\n\nพรุ่งนี้ ' + ds + ' ไม่มีนัดในปฏิทิน\nคืนนี้ตอน 20:00 ระบบจะเงียบ (ตั้งใจให้เป็นแบบนี้)\n\nลองสร้างนัดพรุ่งนี้แล้วรันซ้ำได้เลย'
      : '🔎 ทดสอบระบบเตือนล่วงหน้า — ข้างล่างคือหน้าตาข้อความที่จะมาคืนนี้ 20:00';
    const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
      method: 'post',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + LINE_TOKEN },
      payload: JSON.stringify({ to: userId, messages: [{ type: 'text', text: preview }] }),
      muteHttpExceptions: true
    });
    const code = res.getResponseCode();
    code === 200 ? ok('ส่ง LINE สำเร็จ (HTTP 200) — เช็คมือถือได้เลย')
                 : bad('LINE ตอบกลับ HTTP ' + code + ' → ' + res.getContentText());

    // ถ้ามีนัดจริง ส่งของจริงตามไปให้ดูหน้าตา
    if (events.length > 0 && code === 200) {
      props.deleteProperty('NIGHT_BRIEFED');
      nightBriefingFor(); // เฉพาะของเจ้าของ ไม่ส่งไปหาสมาชิกตอนทดสอบ
      ok('ส่งข้อความตัวจริงตามไปแล้ว');
    }
  }

  // 5) ล้าง flag เสมอ เพื่อไม่ให้การทดสอบไปบล็อกรอบจริงคืนนี้
  props.deleteProperty('NIGHT_BRIEFED');
  ok('ล้าง NIGHT_BRIEFED แล้ว — รอบจริง 20:00 คืนนี้ยังทำงานปกติ');

  const summary = '═══ สรุป: ผ่าน ' + pass + ' / ไม่ผ่าน ' + fail + ' ═══';
  L(summary);
  return summary;
}
