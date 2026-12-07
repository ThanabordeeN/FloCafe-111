import {
  claimFromUrl, cleanMemberUrl, validClaim, validPoints, memberRequest,
  MemberError, parseMember, parseClaim, parseRedeem,
} from './contract.mjs';

const el = (id) => document.getElementById(id);
const formControls = [...document.querySelectorAll('button, input')];
const claimKey = '111.members.pending-claim';
const formatPoints = new Intl.NumberFormat('th-TH');
const formatDate = new Intl.DateTimeFormat('th-TH', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok',
});
const errors = Object.freeze({
  invalid_line_token: 'เซสชัน LINE หมดอายุ กรุณาปิดหน้านี้แล้วเปิดใหม่ หรือเข้าสู่ระบบอีกครั้ง',
  membership_disabled: 'ร้านยังไม่เปิดระบบสมาชิก กรุณาติดต่อพนักงาน',
  offline: 'ยังเชื่อมต่อร้านไม่ได้ กรุณาลองใหม่เมื่อออนไลน์ ระบบยังไม่ได้ยืนยันการรับหรือแลกแต้ม',
  not_enrolled: 'สมัครหรือเชื่อมบัญชีสมาชิกก่อนทำรายการ',
  claim_unavailable: 'ใบเสร็จนี้ใช้รับแต้มไม่ได้ รหัสอาจหมดอายุหรือถูกใช้แล้ว',
  invalid_link_code: 'รหัสเชื่อมบัญชีไม่ถูกต้องหรือหมดอายุ กรุณาขอรหัสใหม่จากพนักงาน',
  insufficient_points: 'แต้มไม่พอสำหรับรายการนี้ กรุณาตรวจยอดแต้มและลองอีกครั้ง',
  invalid_input: 'กรุณาตรวจข้อมูลที่กรอกแล้วลองอีกครั้ง',
  rate_limited: 'ทำรายการหลายครั้งเกินไป กรุณารอสักครู่ก่อนลองใหม่',
  internal_error: 'ทำรายการไม่สำเร็จ กรุณาลองอีกครั้ง',
});

let liff;
let member = null;
let pending = claimFromUrl(location.href) || readPending();
let authenticated = false;
let busy = false;
let refreshAllowed = false;
let profileReady = false;

function readPending() {
  try { return validClaim(sessionStorage.getItem(claimKey)); } catch { return null; }
}
function keepPending(value) {
  pending = value;
  try {
    if (value) sessionStorage.setItem(claimKey, value);
    else sessionStorage.removeItem(claimKey);
  } catch {
    // Some embedded browsers block storage. The current page can still handle a claim.
  }
}

function showStatus(message, tone = '') {
  const status = el('status');
  status.hidden = !message;
  status.textContent = message;
  status.dataset.tone = tone;
}

function render() {
  const authVisible = Boolean(liff && !authenticated && refreshAllowed && !liff.isInClient());
  el('auth').hidden = !authVisible;
  el('enrollment').hidden = !authenticated || !profileReady || Boolean(member);
  el('member').hidden = !authenticated || !member;
  el('claim').hidden = !authenticated || !member || !pending;
  el('redeem').hidden = !authenticated || !member;
  el('retry').hidden = !refreshAllowed || authVisible;
  el('retry').textContent = profileReady && el('status').dataset.tone !== 'error' ? 'รีเฟรชยอดแต้ม' : 'ลองอีกครั้ง';
  document.querySelector('main').setAttribute('aria-busy', String(busy));
  for (const control of formControls) control.disabled = busy;

  if (!member) return;
  el('member-name').textContent = member.name;
  el('points').textContent = formatPoints.format(member.points);
  el('redeem-points').max = String(Math.floor(member.points));
  el('redeem-points').disabled = busy || member.points < 1;
  el('redeem-form').querySelector('button').disabled = busy || member.points < 1;
}

async function guard(action) {
  if (busy) return;
  busy = true;
  render();
  try {
    await action();
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'internal_error';
    refreshAllowed = true;
    if (code === 'invalid_line_token' || error?.status === 401) {
      authenticated = false;
      profileReady = false;
      member = null;
      el('redeem-success').hidden = true;
    }
    if (code === 'claim_unavailable') keepPending(null);
    showStatus(Object.hasOwn(errors, code) ? errors[code] : errors.internal_error, 'error');
  } finally {
    busy = false;
    render();
  }
}

async function refresh() {
  member = parseMember(await memberRequest('me', liff.getIDToken()));
  profileReady = true;
  refreshAllowed = true;
  showStatus(pending && !member ? 'พบใบเสร็จของคุณ สมัครหรือเชื่อมบัญชีก่อนรับแต้ม' : '');
}

async function initialize() {
  const id = window.FLOCAFE_MEMBER_CONFIG?.liffId;
  if (typeof id !== 'string' || !/^[0-9]+-[A-Za-z0-9]+$/.test(id) || !window.liff) {
    refreshAllowed = false;
    showStatus('หน้าสมาชิกยังไม่พร้อมใช้งาน กรุณาติดต่อร้าน', 'error');
    return;
  }
  showStatus('กำลังเชื่อมต่อ LINE…');
  liff = window.liff;
  keepPending(pending);
  await liff.init({ liffId: id });
  pending = claimFromUrl(location.href) || pending;
  keepPending(pending);
  // Never rewrite the LIFF primary redirect URL before liff.init() has completed.
  if (location.search || location.hash) history.replaceState(null, '', cleanMemberUrl(location.href));
  authenticated = liff.isLoggedIn() && Boolean(liff.getIDToken());
  refreshAllowed = false;
  if (!authenticated) {
    refreshAllowed = true;
    showStatus(pending ? 'ใบเสร็จพร้อมรับแต้ม กรุณาเข้าสู่ระบบด้วย LINE' : '');
    if (liff.isInClient()) throw new MemberError('invalid_line_token', 401);
    return;
  }
  await refresh();
}

el('login').addEventListener('click', () => {
  if (busy || !liff || liff.isInClient()) return;
  void guard(async () => {
    keepPending(pending);
    if (liff.isLoggedIn()) liff.logout();
    // Use a fixed same-origin destination. The receipt code stays in this tab’s session storage.
    liff.login({ redirectUri: cleanMemberUrl(location.href) });
  });
});

function submitEnrollment(formId, fieldId, key) {
  el(formId).addEventListener('submit', (event) => {
    event.preventDefault();
    void guard(async () => {
      const value = el(fieldId).value.trim();
      if (!value) throw new MemberError('invalid_input');
      const enrolled = parseMember(await memberRequest('enroll', liff.getIDToken(), { [key]: value }));
      if (!enrolled) throw new MemberError('internal_error');
      member = enrolled;
      el(fieldId).value = '';
      showStatus(pending ? 'บัญชีพร้อมแล้ว กดรับแต้มจากใบเสร็จได้เลย' : 'บัญชีสมาชิกพร้อมใช้งาน', 'success');
    });
  });
}
submitEnrollment('register', 'name', 'name');
submitEnrollment('link-account', 'link-code', 'linkCode');

el('claim-button').addEventListener('click', () => {
  if (!pending || !member) return;
  void guard(async () => {
    const data = parseClaim(await memberRequest('claim', liff.getIDToken(), { token: pending }));
    member.points = data.points;
    keepPending(null);
    showStatus(data.status === 'already_claimed'
      ? 'ใบเสร็จนี้รับแต้มแล้ว ไม่ได้เพิ่มแต้มซ้ำ'
      : 'ได้รับ ' + formatPoints.format(data.pointsEarned) + ' แต้มแล้ว', 'success');
  });
});

el('redeem-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!member) return;
  void guard(async () => {
    const points = Number(el('redeem-points').value);
    if (!validPoints(points) || points < 1 || points > member.points) throw new MemberError('invalid_input');
    el('redeem-success').hidden = true;
    const data = parseRedeem(await memberRequest('redeem', liff.getIDToken(), { points }));
    el('redeem-code').textContent = data.code;
    el('redeem-expiry').textContent = 'ใช้ภายใน ' + formatDate.format(new Date(data.expiresAt)) + ' (เวลาไทย)';
    el('redeem-success').hidden = false;
    showStatus('สร้างรหัสแล้ว ให้พนักงานยืนยันก่อนตัดแต้ม', 'success');
  });
});

el('retry').addEventListener('click', () => {
  if (!authenticated) {
    location.reload();
    return;
  }
  void guard(refresh);
});
window.addEventListener('DOMContentLoaded', () => { void guard(initialize); }, { once: true });
