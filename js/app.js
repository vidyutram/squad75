import { createClient } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

/* ============================================================
   Setup
   ============================================================ */
const $app = document.getElementById('app');
const $toast = document.getElementById('toast');
const $modal = document.getElementById('modal-root');

const configured = !!SUPABASE_URL && !SUPABASE_URL.startsWith('YOUR_') && !SUPABASE_ANON_KEY.startsWith('YOUR_');
const sb = configured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } })
  : null;

const EMOJIS = ['🔥', '💪', '👏', '😂', '😮'];
const MAX_VIDEO_MB = 50;
const MAX_VIDEO_SEC = 60;
const isVideo = (path) => /\.(mp4|mov|webm|m4v)$/i.test(path || '');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const S = {
  meId: null,
  config: null,
  members: [],
  rules: [],
  checkins: new Set(),          // "memberId|YYYY-MM-DD|ruleId"
  posts: [],
  reactions: [],
  comments: [],
  weights: [],                  // { member_id, day, kg } (others only if they share)
  commentPost: null,            // post whose comments sheet is open
  commentDraft: '',
  settingsOpen: false,
  push: 'unknown',              // unsupported | ios-install | denied | off | on
  postsShown: 20,
  tab: 'home',
  homeMember: null,             // member detail opened from Home
  viewDay: null,
  signed: {},                   // photo path -> { url, exp }
  draft: { file: null, preview: null, caption: '', isVideo: false },
  busy: false,
  pop: null,                    // checkbox key that just got ticked (for the pop animation)
  lock: { mode: 'pick', member: null, pin: '', err: '', busy: false, lobby: null },
  channel: null,
  pendingRender: false,
  installEvt: null,
};

/* ============================================================
   Utilities
   ============================================================ */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const tz = () => S.config?.timezone || 'Asia/Kolkata';
const dateInTz = (d) => new Intl.DateTimeFormat('en-CA', {
  timeZone: tz(), year: 'numeric', month: '2-digit', day: '2-digit',
}).format(d);
const today = () => dateInTz(new Date());
const addDays = (iso, n) => {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const diffDays = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000);
const dayNum = (iso) => diffDays(iso, S.config.start_date) + 1;
const lastDay = () => addDays(S.config.start_date, S.config.length_days - 1);
const minDay = () => [S.config.start_date, addDays(today(), -1)].sort()[0];
const fmtDate = (iso, opts = { weekday: 'short', day: 'numeric', month: 'short' }) =>
  new Date(iso + 'T12:00:00Z').toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' });
const firstName = (m) => m?.display_name || m?.username || '';

function relDay(iso) {
  const t = today();
  if (iso === t) return 'Today';
  if (iso === addDays(t, -1)) return 'Yesterday';
  return fmtDate(iso);
}
function dayLabel(iso) {
  const n = dayNum(iso), L = S.config.length_days;
  if (n < 1) return 'Before the start';
  if (n > L) return 'After the finish';
  return `Day ${n} of ${L}`;
}
function ago(ts) {
  const s = Math.max(1, Math.round((Date.now() - new Date(ts).getTime()) / 1000));
  if (s < 60) return 'now';
  const m = Math.round(s / 60); if (m < 60) return `${m}m`;
  const h = Math.round(m / 60); if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

const member = (id) => S.members.find((m) => m.id === id);
const columns = () => [member(S.meId), ...S.members.filter((m) => m.id !== S.meId)].filter(Boolean);
const key = (m, d, r) => `${m}|${d}|${r}`;
const hasC = (m, d, r) => S.checkins.has(key(m, d, r));
const canEdit = (memberId, day) => memberId === S.meId && (day === today() || day === addDays(today(), -1));

function toast(msg, kind = '') {
  $toast.textContent = msg;
  $toast.className = 'show ' + kind;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => ($toast.className = ''), 2600);
}
function haptic(p) { try { navigator.vibrate?.(p); } catch { /* not supported */ } }

function closeModal() {
  $modal.innerHTML = ''; $modal.onclick = null; S.commentPost = null;
  if (S.pendingRender && S.meId) { S.pendingRender = false; render(); }
}

function confirmSheet(title, body, okLabel = 'Confirm', danger = false) {
  return new Promise((resolve) => {
    $modal.innerHTML = `
      <div class="backdrop" data-close>
        <div class="sheet" role="dialog" aria-modal="true">
          <div class="grabber"></div>
          <h3>${esc(title)}</h3>
          ${body ? `<p>${esc(body)}</p>` : ''}
          <div class="sheet-actions">
            <button class="btn ${danger ? 'destructive' : 'filled'} block" data-v="1">${esc(okLabel)}</button>
            <button class="btn plain block" data-v="0">Cancel</button>
          </div>
        </div>
      </div>`;
    $modal.onclick = (e) => {
      const b = e.target.closest('[data-v]');
      if (b || e.target.hasAttribute('data-close')) {
        const keep = S.commentPost; closeModal(); S.commentPost = keep;
        resolve(b ? b.dataset.v === '1' : false);
      }
    };
  });
}

function viewPost(p) {
  const m = member(p.member_id), img = p.image_path && S.signed[p.image_path]?.url;
  $modal.innerHTML = `
    <div class="viewer" data-close>
      ${img ? (isVideo(p.image_path)
        ? `<video src="${esc(img)}" controls autoplay playsinline></video>`
        : `<img src="${esc(img)}" alt="">`) : ''}
      <div class="viewer-cap">${avatar(m, 'xs')}<div><b>${esc(m?.display_name)}</b><span>${dayLabel(p.day)} · ${fmtDate(p.day)}</span>
      ${p.caption ? `<p>${esc(p.caption)}</p>` : ''}
      <button class="viewer-btn" data-action="open-comments" data-id="${p.id}">${ICON.comment}${commentLabel(p.id)}</button></div></div>
    </div>`;
  $modal.onclick = (e) => { if (!e.target.closest('[data-action], video')) closeModal(); };
}

function avatarUrl(m) {
  if (!m?.avatar_path || !sb) return null;
  return sb.storage.from('avatars').getPublicUrl(m.avatar_path).data.publicUrl;
}
function avatar(m, size = 'md') {
  const url = avatarUrl(m);
  const name = m?.display_name || '?';
  return url
    ? `<span class="av ${size}"><img src="${esc(url)}" alt="${esc(name)}"></span>`
    : `<span class="av ${size}">${esc(name.trim().slice(0, 1).toUpperCase())}</span>`;
}

const ICON = {
  home: '<svg viewBox="0 0 24 24"><path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z"/></svg>',
  today: '<svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="17" height="17" rx="4.5"/><path d="m8 12.2 2.8 2.8L16.2 9.5"/></svg>',
  video: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="13" height="12" rx="3"/><path d="m16 10.5 5-3v9l-5-3z"/></svg>',
  posts: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="3.5"/><circle cx="9" cy="10" r="1.7"/><path d="m4 17 5-4.3 4 3.3 2.8-2.3L20 17"/></svg>',
  profile: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20c.9-4 3.8-6 7.5-6s6.6 2 7.5 6"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="m5.5 12.5 4.2 4.2L18.5 8"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><path d="M4 8h3.5L9 5.5h6L16.5 8H20v11H4z"/><circle cx="12" cy="13.2" r="3.4"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  comment: '<svg viewBox="0 0 24 24"><path d="M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.2A7.5 7.5 0 1 1 20 11.5z"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg>',
  scale: '<svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="17" height="17" rx="4.5"/><path d="M8 9.5a5.5 5.5 0 0 1 8 0l-2.2 2.2a2.5 2.5 0 0 0-3.6 0z"/></svg>',
  bell: '<svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  chevL: '<svg viewBox="0 0 24 24"><path d="m14.5 5-7 7 7 7"/></svg>',
  chevR: '<svg viewBox="0 0 24 24"><path d="m9.5 5 7 7-7 7"/></svg>',
  cal: '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
  lock: '<svg viewBox="0 0 24 24"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>',
  flame: '<svg viewBox="0 0 24 24" class="fill"><path d="M12 2.5c.6 3.2 4.6 5.3 4.6 10.1A4.6 4.6 0 0 1 12 17.2a4.6 4.6 0 0 1-4.6-4.6c0-1.6.6-2.9 1.4-3.9.2 1.3.9 2.3 1.9 2.7C10.3 8.5 11 5.2 12 2.5z" transform="translate(0 2.3)"/></svg>',
};

function ring(done, total, size = 'md') {
  const r = size === 'lg' ? 44 : 17, sw = size === 'lg' ? 10 : 4.5;
  const dim = (r + sw) * 2, c = 2 * Math.PI * r;
  const pct = total ? done / total : 0;
  return `
    <svg class="ring ${size} ${pct === 1 ? 'full' : ''}" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" aria-label="${done} of ${total} done">
      <circle cx="${dim / 2}" cy="${dim / 2}" r="${r}" stroke-width="${sw}" class="ring-bg"/>
      <circle cx="${dim / 2}" cy="${dim / 2}" r="${r}" stroke-width="${sw}" class="ring-fg"
        stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct)}" transform="rotate(-90 ${dim / 2} ${dim / 2})"/>
      ${pct === 1
        ? `<path class="ring-check" d="M${dim / 2 - r * .36} ${dim / 2 + r * .02} l${r * .26} ${r * .26} l${r * .48} -${r * .5}" stroke-width="${sw * .8}"/>`
        : `<text x="50%" y="50%" dominant-baseline="central" text-anchor="middle">${done}/${total}</text>`}
    </svg>`;
}

/* ============================================================
   Challenge logic
   ============================================================ */
const activeOn = (r, day) => dateInTz(new Date(r.created_at)) <= day
  && (!r.archived_at || dateInTz(new Date(r.archived_at)) > day);
const byPos = (a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at);

function rulesFor(memberId, day) {
  return S.rules
    .filter((r) => (r.owner_id === null || r.owner_id === memberId) && activeOn(r, day))
    .sort((a, b) => (a.owner_id ? 1 : 0) - (b.owner_id ? 1 : 0) || byPos(a, b));
}
function progress(memberId, day) {
  const rs = rulesFor(memberId, day);
  return { done: rs.filter((r) => hasC(memberId, day, r.id)).length, total: rs.length };
}
const isDone = (memberId, day) => { const p = progress(memberId, day); return p.total > 0 && p.done === p.total; };
function dayStatus(memberId, day) {
  const t = today();
  if (day > t) return 'future';
  if (day < S.config.start_date) return 'pre';
  if (isDone(memberId, day)) return 'done';
  if (day === t) return progress(memberId, day).done ? 'partial' : 'todo';
  return 'missed';
}
function streak(memberId) {
  let d = today();
  if (!isDone(memberId, d)) d = addDays(d, -1);
  let n = 0;
  while (d >= S.config.start_date && isDone(memberId, d)) { n++; d = addDays(d, -1); }
  return n;
}
function stats(memberId) {
  const t = today(), end = [t, lastDay()].sort()[0];
  let best = 0, run = 0, done = 0, counted = 0;
  for (let d = S.config.start_date; d <= end; d = addDays(d, 1)) {
    const ok = isDone(memberId, d);
    if (d < t || ok) counted++;
    if (ok) { done++; run++; best = Math.max(best, run); } else if (d < t) run = 0;
  }
  return { streak: streak(memberId), best, done, pct: counted ? Math.round((done / counted) * 100) : 0 };
}

/* ============================================================
   Data
   ============================================================ */
async function fetchAll(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}

async function loadAll() {
  const [cfg, mem, rules] = await Promise.all([
    sb.from('app_config').select('*').eq('id', 1).single(),
    sb.from('members').select('id,username,display_name,avatar_path,created_at,share_weight').order('created_at'),
    sb.from('rules').select('*').order('position'),
  ]);
  for (const r of [cfg, mem, rules]) if (r.error) throw r.error;
  S.config = cfg.data; S.members = mem.data; S.rules = rules.data;

  const rows = await fetchAll(() => sb.from('checkins').select('member_id,day,rule_id').gte('day', minDay()).order('day'));
  S.checkins = new Set(rows.map((c) => key(c.member_id, c.day, c.rule_id)));
  S.weights = (await fetchAll(() => sb.from('weights').select('member_id,day,kg').order('day')))
    .map((w) => ({ ...w, kg: Number(w.kg) }));
  await loadPosts();
}

async function loadPosts() {
  S.posts = await fetchAll(() => sb.from('posts').select('*').order('created_at', { ascending: false }));
  S.reactions = await fetchAll(() => sb.from('reactions').select('*').order('post_id'));
  S.comments = await fetchAll(() => sb.from('comments').select('*').order('created_at'));
  await signPaths(S.posts.map((p) => p.image_path).filter(Boolean));
}

async function signPaths(paths) {
  const need = paths.filter((p) => !(S.signed[p] && S.signed[p].exp > Date.now() + 5 * 60_000));
  for (let i = 0; i < need.length; i += 100) {
    const { data } = await sb.storage.from('photos').createSignedUrls(need.slice(i, i + 100), 60 * 60 * 24);
    (data || []).forEach((x) => { if (x.signedUrl) S.signed[x.path] = { url: x.signedUrl, exp: Date.now() + 86_400_000 }; });
  }
}

let reloadTimer;
function scheduleReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(async () => {
    const t = today();
    const before = new Set(S.members.filter((m) => isDone(m.id, t)).map((m) => m.id));
    try { await loadAll(); } catch (e) { console.warn(e); return; }
    S.members.filter((m) => m.id !== S.meId && !before.has(m.id) && isDone(m.id, t))
      .forEach((m) => toast(`${firstName(m)} finished ${dayLabel(t).split(' of')[0]} 🔥`));
    refreshCommentList();
    scheduleRender();
  }, 350);
}

function subscribe() {
  if (S.channel) return;
  S.channel = sb.channel('squad75')
    .on('postgres_changes', { event: '*', schema: 'public' }, scheduleReload)
    .subscribe();
}

async function compress(file, max = 1440, quality = 0.82) {
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch {
    src = await new Promise((res, rej) => {
      const img = new Image(); img.onload = () => res(img); img.onerror = rej;
      img.src = URL.createObjectURL(file);
    });
  }
  const s = Math.min(1, max / Math.max(src.width, src.height));
  const c = document.createElement('canvas');
  c.width = Math.round(src.width * s); c.height = Math.round(src.height * s);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', quality));
}

/* ============================================================
   Celebration
   ============================================================ */
function confetti(host = document.body) {
  if (reduceMotion) return;
  const c = document.createElement('canvas');
  c.className = 'confetti';
  host.prepend(c);
  const dpr = Math.min(2, devicePixelRatio || 1), W = innerWidth, H = innerHeight;
  c.width = W * dpr; c.height = H * dpr;
  const ctx = c.getContext('2d'); ctx.scale(dpr, dpr);
  const colors = ['#2448E0', '#2448E0', '#15171C', '#F5EFE3', '#8EA2F2', '#FFFFFF'];
  const parts = Array.from({ length: 170 }, (_, i) => {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2, v = 7 + Math.random() * 11;
    return {
      x: W / 2, y: H * 0.42, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
      w: 6 + Math.random() * 6, h: 8 + Math.random() * 8, rot: Math.random() * 6.3, vr: (Math.random() - 0.5) * 0.35,
      c: colors[i % colors.length], round: i % 4 === 0, wob: Math.random() * 6.3,
    };
  });
  const t0 = performance.now();
  (function frame(now) {
    const el = now - t0;
    ctx.clearRect(0, 0, W, H);
    for (const p of parts) {
      p.vy += 0.32; p.vx *= 0.985; p.vy *= 0.985; p.x += p.vx + Math.sin(p.wob += 0.1) * 0.6; p.y += p.vy; p.rot += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.globalAlpha = Math.max(0, 1 - Math.max(0, el - 2200) / 900);
      ctx.fillStyle = p.c;
      if (p.round) { ctx.beginPath(); ctx.arc(0, 0, p.w / 2, 0, 6.3); ctx.fill(); }
      else ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.rot)));
      ctx.restore();
    }
    if (el < 3100 && c.isConnected) requestAnimationFrame(frame); else c.remove();
  })(t0);
}

function celebrate(day) {
  const n = dayNum(day), st = streak(S.meId);
  const others = S.members.filter((m) => isDone(m.id, day));
  haptic([18, 60, 28, 60, 40]);
  $modal.innerHTML = `
    <div class="celebrate" data-close>
      <div class="cel-card">
        <svg class="cel-check" viewBox="0 0 120 120">
          <circle cx="60" cy="60" r="52" class="cel-circle"/>
          <path d="M38 62 l15 15 l30 -32" class="cel-tick"/>
        </svg>
        <div class="cel-kicker">${n >= 1 && n <= S.config.length_days ? `Day ${n} of ${S.config.length_days}` : 'All done'}</div>
        <div class="cel-title">Day complete</div>
        <div class="cel-streak">${ICON.flame}<b>${st}</b> day streak</div>
        <div class="cel-squad">${others.map((m) => avatar(m, 'xs')).join('')}<span>${others.length} of ${S.members.length} done ${day === today() ? 'today' : 'that day'}</span></div>
        <button class="btn filled block" data-close>Keep going</button>
      </div>
    </div>`;
  $modal.onclick = (e) => { if (e.target.hasAttribute('data-close')) closeModal(); };
  setTimeout(() => { const host = $modal.querySelector('.celebrate'); if (host) confetti(host); }, 180);
}

/* ============================================================
   Push notifications
   ============================================================ */
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const b64uToBytes = (str) => {
  const b = atob((str + '='.repeat((4 - (str.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const pushKey = () => { const k = S.config?.vapid_public_key; return k && !k.startsWith('PASTE') ? k : null; };
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } };

async function refreshPushState() {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      S.push = isIOS && !isStandalone() ? 'ios-install' : 'unsupported';
    } else if (Notification.permission === 'denied') {
      S.push = 'denied';
    } else {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg && (await reg.pushManager.getSubscription());
      S.push = sub && Notification.permission === 'granted' ? 'on' : 'off';
    }
  } catch { S.push = 'unsupported'; }
}

async function saveSub(sub) {
  const j = sub.toJSON();
  const { error } = await sb.rpc('save_push_subscription', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth });
  if (error) throw error;
}

// Re-register this phone on every launch (keeps it linked to whoever is signed in)
async function syncPush() {
  await refreshPushState();
  if (S.push !== 'on') return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg.pushManager.getSubscription();
    if (sub) await saveSub(sub);
  } catch (e) { console.warn('push sync failed', e); }
}

// Must run straight from a tap (iPhone requirement)
async function enablePush() {
  const key = pushKey();
  if (!key) return toast("Notifications aren't set up on the server yet.", 'err');
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      await refreshPushState(); render();
      return toast(perm === 'denied' ? 'Blocked. Allow notifications for this app in your phone settings.' : 'Notifications not turned on.');
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription())
      || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key) }));
    await saveSub(sub);
    S.push = 'on'; render();
    toast('Notifications on 🔔');
  } catch (e) {
    toast(e.message || 'Could not turn on notifications', 'err');
  }
}

async function disablePush(silent = false) {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && (await reg.pushManager.getSubscription());
    if (sub) {
      await sb.rpc('remove_push_subscription', { p_endpoint: sub.endpoint });
      await sub.unsubscribe();
    }
  } catch (e) { console.warn(e); }
  await refreshPushState();
  if (!silent) { render(); toast('Notifications off on this device'); }
}

function pushPrompt() {
  if (S.push !== 'off' || !pushKey() || lsGet('sq75-push-dismissed')) return '';
  return `
    <div class="prompt-card">
      <span class="prompt-ico">${ICON.bell}</span>
      <div class="prompt-text"><b>Turn on notifications</b><span>Know when the squad posts, and get yelled at before midnight.</span></div>
      <button class="btn filled small" data-action="push-on">Turn on</button>
      <button class="icon-btn prompt-x" data-action="push-dismiss" aria-label="Dismiss">✕</button>
    </div>`;
}

function notifSection() {
  let body;
  if (!pushKey()) {
    body = '<div class="cell"><span class="muted small">Not set up on the server yet (update-3.sql).</span></div>';
  } else if (S.push === 'on') {
    body = `
      <div class="cell"><span class="grow">Notifications</span><span class="pill-on">On</span></div>
      <button class="cell link" data-action="push-test"><span class="grow accent-text">Send me a test notification</span></button>
      <button class="cell link" data-action="push-off"><span class="grow danger-text">Turn off on this device</span></button>`;
  } else if (S.push === 'off') {
    body = '<div class="cell"><span class="grow">Notifications are off</span><button class="btn filled small" data-action="push-on">Turn on</button></div>';
  } else if (S.push === 'denied') {
    body = `<div class="cell"><span class="muted small">Blocked for this app. ${isIOS ? 'iPhone: Settings → Notifications → Squad 75 → Allow.' : 'Android: long-press the app icon → App info → Notifications → Allow.'} Then reopen the app.</span></div>`;
  } else if (S.push === 'ios-install') {
    body = '<div class="cell"><span class="muted small">On iPhone, notifications only work in the Home Screen app: Safari → Share → Add to Home Screen, then open it from the icon.</span></div>';
  } else {
    body = '<div class="cell"><span class="muted small">This browser doesn\'t support notifications.</span></div>';
  }
  return `
    <section class="sgroup">
      <div class="group-label">Notifications</div>
      <div class="group">${body}</div>
      <p class="group-foot">You'll get one when someone posts, plus reminders at 9 PM and 11 PM if your rules aren't done.</p>
    </section>`;
}

function applyTabFromUrl(url) {
  try {
    const t = new URL(url, location.href).searchParams.get('tab');
    if (TABS.some(([id]) => id === t)) {
      S.tab = t; S.homeMember = null; S.settingsOpen = false;
      if (t === 'today') S.viewDay = today();
    }
  } catch { /* ignore */ }
}

/* ============================================================
   Boot + lock screen
   ============================================================ */
async function boot() {
  if (!configured) return renderNotConfigured();
  try {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) {
      const { error } = await sb.auth.signInAnonymously();
      if (error) return renderFatal('Could not start a session.',
        /anonymous/i.test(error.message)
          ? 'Turn on “Allow anonymous sign-ins” in Supabase → Authentication → Sign In / Providers.'
          : error.message);
    }
    const { data: lobby, error } = await sb.rpc('lobby');
    if (error) return renderFatal('Could not reach the database.',
      /function|schema cache/i.test(error.message) ? 'Run supabase/schema.sql in the Supabase SQL Editor first.' : error.message);
    S.lock.lobby = lobby;
    if (lobby.me) { S.meId = lobby.me; await enterApp(); }
    else renderLock();
  } catch (e) {
    renderFatal('Something went wrong while loading.', e.message || String(e));
  }
}

async function enterApp() {
  await loadAll();
  S.viewDay = today();
  applyTabFromUrl(location.href);
  if (location.search) history.replaceState(null, '', location.pathname);
  subscribe();
  render();
  syncPush().then(() => scheduleRender());
}

function renderNotConfigured() {
  $app.innerHTML = `<div class="center-screen"><div class="mark">75</div>
    <h2>Almost there</h2><p class="muted">Add your Supabase URL and anon key to <code>js/config.js</code>, then redeploy.</p></div>`;
}
function renderFatal(title, detail) {
  $app.innerHTML = `<div class="center-screen"><div class="mark">75</div>
    <h2>${esc(title)}</h2><p class="muted">${esc(detail)}</p>
    <button class="btn filled" onclick="location.reload()">Try again</button></div>`;
}

function renderLock() {
  const L = S.lock, lobby = L.lobby, members = lobby?.members || [];
  const spots = (lobby?.max_members || 3) - members.length;
  let body = '';

  if (L.mode === 'pick') {
    body = `
      <div class="mark sm">75</div>
      <h1 class="large-title">Who's this?</h1>
      <p class="muted lead">Tap your profile. You'll enter your PIN once on this device.</p>
      <div class="group">
        ${members.map((m) => `
          <button class="cell link" data-action="pick-member" data-id="${m.id}">
            ${avatar(m, 'md')}<div class="cell-main"><b>${esc(m.display_name)}</b></div>
            <span class="chev">${ICON.chevR}</span>
          </button>`).join('') || '<div class="cell"><span class="muted">No one has joined yet. Be the first.</span></div>'}
      </div>
      ${spots > 0 ? `<button class="btn ${members.length ? 'tinted' : 'filled'} block" data-action="show-join">Join the squad · ${spots} spot${spots > 1 ? 's' : ''} left</button>` : ''}`;
  } else if (L.mode === 'pin') {
    const m = L.member;
    body = `
      <button class="back" data-action="lock-back">${ICON.chevL}Back</button>
      <div class="pin-head">${avatar(m, 'xl')}<h2>${esc(m.display_name)}</h2><p class="muted">Enter your 4-digit PIN</p></div>
      <div class="pin-dots ${L.err ? 'shake' : ''}">${[0, 1, 2, 3].map((i) => `<i class="${i < L.pin.length ? 'on' : ''}"></i>`).join('')}</div>
      <p class="pin-err">${esc(L.err)}</p>
      <div class="keypad">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-action="pin-key" data-k="${n}">${n}</button>`).join('')}
        <span></span><button data-action="pin-key" data-k="0">0</button><button class="kp-del" data-action="pin-del" aria-label="Delete">⌫</button>
      </div>`;
  } else {
    body = `
      <button class="back" data-action="lock-back">${ICON.chevL}Back</button>
      <h1 class="large-title">Join the squad</h1>
      <form data-submit="join">
        <div class="group-label">Invite</div>
        <div class="group">
          <label class="cell field"><span>Code</span><input name="invite" required autocomplete="off" autocapitalize="off" placeholder="Ask whoever set up the app"></label>
        </div>
        <div class="group-label">You</div>
        <div class="group">
          <label class="cell field"><span>Username</span><input name="username" required maxlength="30" autocomplete="off" placeholder="Enter your username"></label>
          <label class="cell field"><span>PIN</span><input name="pin" required inputmode="numeric" pattern="[0-9]{4}" maxlength="4" type="password" placeholder="4 digits"></label>
          <label class="cell field"><span>Repeat PIN</span><input name="pin2" required inputmode="numeric" pattern="[0-9]{4}" maxlength="4" type="password" placeholder="4 digits"></label>
        </div>
        <div class="group-label">Your personal rule</div>
        <div class="group">
          <label class="cell field"><span>Rule</span><input name="rule" maxlength="80" placeholder="e.g. No sugar"></label>
        </div>
        <p class="group-foot">Your one exception. Optional, and you can change it later.</p>
        <p class="pin-err">${esc(L.err)}</p>
        <button class="btn filled block" ${L.busy ? 'disabled' : ''}>${L.busy ? 'Joining…' : 'Join'}</button>
      </form>`;
  }
  $app.innerHTML = `<div class="lock">${body}</div>`;
}

async function submitPin() {
  const L = S.lock;
  L.busy = true;
  const { data, error } = await sb.rpc('link_device', { p_member: L.member.id, p_pin: L.pin });
  L.busy = false;
  if (error || data !== 'ok') {
    L.err = error ? error.message
      : data === 'locked' ? 'Too many wrong tries. Locked for 15 minutes.'
        : data === 'wrong_pin' ? 'Wrong PIN' : 'Could not sign in';
    L.pin = '';
    haptic([30, 40, 30]);
    renderLock();
    return;
  }
  S.meId = L.member.id;
  await enterApp();
  toast(`Welcome back, ${firstName(member(S.meId))}`);
}

async function submitJoin(form) {
  const f = Object.fromEntries(new FormData(form));
  const L = S.lock;
  if (f.pin !== f.pin2) { L.err = "PINs don't match"; return renderLock(); }
  L.busy = true; L.err = ''; renderLock();
  const { data, error } = await sb.rpc('join_squad', {
    p_invite: f.invite, p_username: f.username.trim(), p_display_name: f.username.trim(),
    p_pin: f.pin, p_personal_rule: f.rule || null,
  });
  L.busy = false;
  if (error) { L.err = error.message; return renderLock(); }
  S.meId = data;
  await enterApp();
  toast("You're in. Add a photo in Profile.");
}

/* ============================================================
   Rendering
   ============================================================ */
function scheduleRender() {
  const a = document.activeElement;
  if ((a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && $app.contains(a)) || $modal.firstElementChild) {
    S.pendingRender = true; return;
  }
  render();
}
document.addEventListener('focusout', () => setTimeout(() => {
  if (S.pendingRender && !$modal.firstElementChild && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) {
    S.pendingRender = false; render();
  }
}, 50));

const TABS = [['home', 'Home'], ['today', 'Today'], ['posts', 'Posts'], ['profile', 'Profile']];

function render() {
  if (!S.meId || !S.config) return;
  const t = today();
  if (!S.viewDay || S.viewDay > t || S.viewDay < minDay()) S.viewDay = t;
  const views = { home: viewHome, today: viewToday, posts: viewPosts, profile: S.settingsOpen ? viewSettings : viewProfile };
  $app.innerHTML = `
    <div class="statusbar-blur"></div>
    <main class="view view-${S.tab}">${views[S.tab]()}</main>
    <nav class="tabbar">
      ${TABS.map(([id, label]) => `
        <button class="${S.tab === id ? 'on' : ''}" data-action="tab" data-tab="${id}" aria-label="${label}">
          ${ICON[id]}<span>${label}</span>
        </button>`).join('')}
    </nav>`;
}

function titleBar(title, right = '') {
  const n = dayNum(today()), L = S.config.length_days;
  const kicker = n < 1 ? `${esc(S.config.challenge_name)} · starts in ${1 - n} day${n === 0 ? '' : 's'}`
    : n > L ? `${esc(S.config.challenge_name)} · finished`
      : `${esc(S.config.challenge_name)} · Day ${n} of ${L}`;
  return `<header class="titlebar"><div><div class="kicker">${kicker}</div><h1 class="large-title">${title}</h1></div>${right}</header>`;
}

/* ---------- HOME ---------- */
function viewHome() {
  if (S.homeMember && member(S.homeMember)) return viewMemberPage(S.homeMember);
  const t = today(), n = dayNum(t), L = S.config.length_days;
  const elapsed = Math.min(L, Math.max(0, n));
  const doneToday = S.members.filter((m) => isDone(m.id, t));
  const ranked = S.members.map((m) => ({ m, p: progress(m.id, t), s: stats(m.id) }))
    .sort((a, b) => (b.p.total ? b.p.done / b.p.total : 0) - (a.p.total ? a.p.done / a.p.total : 0)
      || b.s.streak - a.s.streak || b.s.best - a.s.best || a.m.display_name.localeCompare(b.m.display_name));

  const heroBig = n < 1 ? `${1 - n}` : n > L ? `${L}` : `${n}`;
  const heroLabel = n < 1 ? `day${n === 0 ? '' : 's'} to go` : n > L ? 'days. Done.' : `of ${L} days`;

  return `
    ${titleBar('Home')}
    <section class="hero">
      <div class="hero-top">
        <div>
          <div class="hero-kicker">${n < 1 ? 'Starts' : 'Day'}</div>
          <div class="hero-num">${heroBig}</div>
          <div class="hero-label">${heroLabel}</div>
        </div>
        <div class="hero-side">
          <div class="stack">${S.members.map((m) => `<span class="${isDone(m.id, t) ? 'done' : ''}">${avatar(m, 'sm')}</span>`).join('')}</div>
          <div class="hero-today"><b>${doneToday.length}/${S.members.length}</b> done today</div>
        </div>
      </div>
      <div class="hero-bar"><i style="width:${(elapsed / L) * 100}%"></i></div>
      <div class="hero-foot"><span>${fmtDate(S.config.start_date, { day: 'numeric', month: 'short' })}</span><span>${Math.max(0, L - elapsed)} days left</span><span>${fmtDate(lastDay(), { day: 'numeric', month: 'short' })}</span></div>
      ${doneToday.length === S.members.length && S.members.length > 1 ? '<div class="hero-sweep">Clean sweep today. Everyone finished.</div>' : ''}
    </section>
    ${pushPrompt()}

    <div class="group-label">Standings · today</div>
    <div class="group">
      ${ranked.map(({ m, p, s }, i) => `
        <button class="cell link stand" data-action="open-member" data-id="${m.id}">
          <span class="rank r${i + 1}">${i + 1}</span>
          ${avatar(m, 'md')}
          <div class="cell-main">
            <b>${esc(m.display_name)}${m.id === S.meId ? ' <em class="you">You</em>' : ''}</b>
            <span class="streak">${ICON.flame}${s.streak} day streak · best ${s.best}</span>
            <div class="mini-bar"><i style="width:${p.total ? (p.done / p.total) * 100 : 0}%"></i></div>
          </div>
          ${ring(p.done, p.total)}
          <span class="chev">${ICON.chevR}</span>
        </button>`).join('')}
    </div>
    <p class="group-foot">Ranked by today's progress, then streak. Tap someone to see their history.</p>

    ${S.posts.length ? `
      <div class="group-label row-label">Latest posts<button class="link-btn" data-action="tab" data-tab="posts">See all</button></div>
      <div class="hscroll">
        ${S.posts.slice(0, 8).map((p) => postThumb(p, true)).join('')}
      </div>` : ''}`;
}

function postThumb(p, withName = false) {
  const img = p.image_path && S.signed[p.image_path]?.url, m = member(p.member_id);
  const media = !img ? `<span>${esc((p.caption || '').slice(0, 70))}</span>`
    : isVideo(p.image_path)
      ? `<video src="${esc(img)}#t=0.1" muted playsinline preload="metadata"></video><i class="play-badge">${ICON.video}</i>`
      : `<img src="${esc(img)}" alt="" loading="lazy">`;
  return `<button class="thumb ${img ? '' : 'text'}" data-action="view-post" data-id="${p.id}">
    ${media}
    ${withName ? `<i class="thumb-name">${avatar(m, 'xs')}${esc(firstName(m))}</i>` : ''}
  </button>`;
}

/* ---------- MEMBER PAGE (from Home) + shared stats ---------- */
function viewMemberPage(id) {
  const m = member(id);
  return `
    <button class="back in-app" data-action="close-member">${ICON.chevL}Home</button>
    <div class="prof-head">${avatar(m, 'xl')}<h1>${esc(m.display_name)}</h1></div>
    ${statsBlock(id)}`;
}

function statsBlock(id) {
  const s = stats(id), L = S.config.length_days;
  const days = Array.from({ length: L }, (_, i) => addDays(S.config.start_date, i));
  const photos = S.posts.filter((p) => p.member_id === id);
  return `
    <div class="tiles">
      <div class="tile accent"><b>${s.streak}</b><span>Current streak</span></div>
      <div class="tile"><b>${s.best}</b><span>Best streak</span></div>
      <div class="tile"><b>${s.done}</b><span>Days completed</span></div>
      <div class="tile"><b>${s.pct}%</b><span>Completion</span></div>
    </div>

    <div class="group-label">Progress</div>
    <div class="group pad">
      <div class="cal">
        ${days.map((d, i) => {
          const st = dayStatus(id, d);
          return `<button class="cal-d ${st} ${d === today() ? 'is-today' : ''}" ${d > today() ? 'disabled' : ''}
            data-action="goto-day" data-day="${d}" aria-label="Day ${i + 1}: ${st}">${i + 1}</button>`;
        }).join('')}
      </div>
      <div class="legend"><span><i class="cal-d done"></i>Done</span><span><i class="cal-d missed"></i>Missed</span><span><i class="cal-d todo"></i>Today</span><span><i class="cal-d future"></i>Ahead</span></div>
    </div>
    <p class="group-foot">Tap a day to open its checklist.</p>

    ${weightBlock(id)}

    <div class="group-label">Posts · ${photos.length}</div>
    ${photos.length
      ? `<div class="photo-grid">${photos.map((p) => postThumb(p)).join('')}</div>`
      : '<div class="group"><div class="cell"><span class="muted">No posts yet.</span></div></div>'}`;
}

/* ---------- WEIGHT ---------- */
const weightsOf = (id) => S.weights.filter((w) => w.member_id === id).sort((a, b) => a.day.localeCompare(b.day));
const fmtKg = (n) => `${Number(n).toFixed(1)}`;
const fmtDelta = (n) => (Math.abs(n) < 0.05 ? '±0.0' : `${n > 0 ? '+' : '−'}${Math.abs(n).toFixed(1)}`);

// Today tab: weigh-in card for the day being viewed
function weightCard(d) {
  const mine = weightsOf(S.meId);
  const entry = mine.find((w) => w.day === d);
  const before = mine.filter((w) => w.day < d);
  const prev = before[before.length - 1];
  const first = mine[0];
  const editable = canEdit(S.meId, d);
  if (!editable && !entry) return '';
  const notes = [];
  if (entry && prev) notes.push(`${fmtDelta(entry.kg - prev.kg)} kg since ${relDay(prev.day).toLowerCase() === 'yesterday' ? 'yesterday' : fmtDate(prev.day, { day: 'numeric', month: 'short' })}`);
  if (entry && first && first.day < d) notes.push(`${fmtDelta(entry.kg - first.kg)} kg since you started`);
  const note = notes.join(' · ') || (entry ? 'First weigh-in logged. Keep going daily to see your trend.' : 'Weigh yourself at the same time each morning for a clean trend.');
  return `
    <div class="group-label row-label">Weight<button class="link-btn" data-action="tab" data-tab="profile">See graph</button></div>
    ${editable ? `
    <form class="group" data-submit="weight">
      <div class="cell weigh">
        <span class="prompt-ico">${ICON.scale}</span>
        <input name="kg" type="number" inputmode="decimal" step="0.1" min="20" max="400" required
          value="${entry ? fmtKg(entry.kg) : ''}" placeholder="${prev ? fmtKg(prev.kg) : '0.0'}" aria-label="Weight in kg">
        <span class="unit">kg</span>
        <button class="btn ${entry ? 'tinted' : 'filled'} small">${entry ? 'Update' : 'Save'}</button>
      </div>
    </form>` : `
    <div class="group"><div class="cell weigh"><span class="prompt-ico">${ICON.scale}</span><b class="grow">${fmtKg(entry.kg)} kg</b></div></div>`}
    <p class="group-foot">${esc(note)}</p>`;
}

// Profile / member page: line chart of every weigh-in
function weightBlock(id) {
  const ws = weightsOf(id);
  const isMe = id === S.meId;
  const m = member(id);
  if (!isMe && (!m?.share_weight || !ws.length)) return '';
  const vis = isMe ? `<p class="group-foot">${m?.share_weight ? 'Your squad can see this.' : 'Only you can see this.'} Change it in ⚙️ Settings.</p>` : '';
  if (!ws.length) {
    return `<div class="group-label">Weight</div>
      <div class="group"><div class="cell"><span class="muted small">No weigh-ins yet. Log one on the Today tab.</span></div></div>${vis}`;
  }
  const first = ws[0], last = ws[ws.length - 1];
  const lo = Math.min(...ws.map((w) => w.kg)), hi = Math.max(...ws.map((w) => w.kg));
  return `
    <div class="group-label">Weight</div>
    <div class="tiles three">
      <div class="tile"><b>${fmtKg(first.kg)}</b><span>Start · kg</span></div>
      <div class="tile"><b>${fmtKg(last.kg)}</b><span>Now · kg</span></div>
      <div class="tile accent"><b>${fmtDelta(last.kg - first.kg)}</b><span>Change · kg</span></div>
    </div>
    <div class="group pad wchart-wrap">
      ${weightChart(ws)}
      <details class="wtable">
        <summary>All weigh-ins (${ws.length}) · low ${fmtKg(lo)} · high ${fmtKg(hi)}</summary>
        <table><thead><tr><th>Day</th><th>kg</th><th>Change</th></tr></thead><tbody>
          ${ws.slice().reverse().map((w, i, arr) => {
            const prev = arr[i + 1];
            return `<tr><td>${fmtDate(w.day, { day: 'numeric', month: 'short' })}</td><td>${fmtKg(w.kg)}</td><td>${prev ? fmtDelta(w.kg - prev.kg) : '—'}</td></tr>`;
          }).join('')}
        </tbody></table>
      </details>
    </div>
    ${vis}`;
}

function weightChart(ws) {
  const W = 340, H = 190, L = 38, R = 14, T = 16, B = 28;
  const first = ws[0].day, last = ws[ws.length - 1].day;
  const span = Math.max(1, diffDays(last, first));
  let lo = Math.min(...ws.map((w) => w.kg)), hi = Math.max(...ws.map((w) => w.kg));
  const pad = Math.max(0.3, (hi - lo) * 0.12);
  lo -= pad; hi += pad;
  const step = [0.2, 0.5, 1, 2, 5, 10].find((v) => v >= (hi - lo) / 4) || 10;
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  const x = (d) => (ws.length === 1 ? L + (W - L - R) / 2 : L + (diffDays(d, first) / span) * (W - L - R));
  const y = (kg) => T + (1 - (kg - lo) / (hi - lo)) * (H - T - B);
  const ticks = [];
  for (let t = lo; t <= hi + 1e-9; t += step) ticks.push(Math.round(t * 10) / 10);
  const pts = ws.map((w) => [x(w.day), y(w.kg)]);
  const line = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`).join(' ');
  const area = `${line} L${pts[pts.length - 1][0].toFixed(1)} ${H - B} L${pts[0][0].toFixed(1)} ${H - B} Z`;
  const lastW = ws[ws.length - 1];
  const xLabels = ws.length === 1 ? [first] : [first, ...(span >= 4 ? [addDays(first, Math.round(span / 2))] : []), last];
  const data = esc(JSON.stringify(ws.map((w) => [w.day, w.kg])));
  return `
    <div class="wreadout"><b data-wr-val>${fmtKg(lastW.kg)} kg</b><span data-wr-day>${relDay(lastW.day)}</span></div>
    <svg class="wchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Weight from ${fmtKg(ws[0].kg)} to ${fmtKg(lastW.kg)} kg"
      data-points="${data}" data-geo="${[L, R, T, B, W, H, lo, hi, span].join(',')}" data-first="${first}">
      <defs><linearGradient id="wfill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#2448E0" stop-opacity=".18"/><stop offset="1" stop-color="#2448E0" stop-opacity="0"/>
      </linearGradient></defs>
      ${ticks.map((t) => `<line class="wgrid" x1="${L}" x2="${W - R}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"/>
        <text class="wtick" x="${L - 8}" y="${y(t).toFixed(1)}" text-anchor="end" dominant-baseline="central">${t.toFixed(step < 1 ? 1 : 0)}</text>`).join('')}
      ${xLabels.map((d, i) => `<text class="wtick" x="${x(d).toFixed(1)}" y="${H - 8}" text-anchor="${ws.length === 1 ? 'middle' : i === 0 ? 'start' : i === xLabels.length - 1 ? 'end' : 'middle'}">${fmtDate(d, { day: 'numeric', month: 'short' })}</text>`).join('')}
      ${ws.length > 1 ? `<path d="${area}" fill="url(#wfill)" stroke="none"/><path class="wline" d="${line}"/>` : ''}
      ${pts.map(([px, py], i) => `<circle class="wdot ${i === pts.length - 1 ? 'last' : ''}" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${i === pts.length - 1 ? 5 : 3.5}"/>`).join('')}
      <line class="wcross" x1="0" x2="0" y1="${T}" y2="${H - B}" style="display:none"/>
      <circle class="wfocus" r="6" cx="0" cy="0" style="display:none"/>
      <rect class="whit" x="${L - 10}" y="0" width="${W - L - R + 20}" height="${H}" fill="transparent"/>
    </svg>`;
}

// Crosshair + readout: snaps to the nearest weigh-in under the finger / pointer
function wchartMove(e) {
  const svg = e.target.closest?.('.wchart');
  if (!svg) return;
  const ws = JSON.parse(svg.dataset.points);
  const [L, R, T, B, W, H, lo, hi, span] = svg.dataset.geo.split(',').map(Number);
  const first = svg.dataset.first;
  const box = svg.getBoundingClientRect();
  const px = ((e.clientX - box.left) / box.width) * W;
  const xs = ws.map(([d]) => (ws.length === 1 ? L + (W - L - R) / 2 : L + (diffDays(d, first) / span) * (W - L - R)));
  let i = 0; xs.forEach((v, k) => { if (Math.abs(v - px) < Math.abs(xs[i] - px)) i = k; });
  const [day, kg] = ws[i];
  const cy = T + (1 - (kg - lo) / (hi - lo)) * (H - T - B);
  const cross = svg.querySelector('.wcross'), focus = svg.querySelector('.wfocus');
  cross.setAttribute('x1', xs[i]); cross.setAttribute('x2', xs[i]); cross.style.display = '';
  focus.setAttribute('cx', xs[i]); focus.setAttribute('cy', cy); focus.style.display = '';
  const wrap = svg.parentElement;
  const prev = ws[i - 1];
  wrap.querySelector('[data-wr-val]').textContent = `${fmtKg(kg)} kg`;
  wrap.querySelector('[data-wr-day]').textContent = `${relDay(day)}${prev ? ` · ${fmtDelta(kg - prev[1])} vs previous` : ''}`;
}
function wchartLeave(e) {
  const svg = e.target.closest?.('.wchart');
  if (!svg) return;
  svg.querySelector('.wcross').style.display = 'none';
  svg.querySelector('.wfocus').style.display = 'none';
  const ws = JSON.parse(svg.dataset.points), [day, kg] = ws[ws.length - 1];
  svg.parentElement.querySelector('[data-wr-val]').textContent = `${fmtKg(kg)} kg`;
  svg.parentElement.querySelector('[data-wr-day]').textContent = relDay(day);
}
document.addEventListener('pointermove', wchartMove);
document.addEventListener('pointerdown', wchartMove);
document.addEventListener('pointerleave', wchartLeave, true);
document.addEventListener('pointercancel', wchartLeave, true);

/* ---------- TODAY ---------- */
function viewToday() {
  const t = today(), y = addDays(t, -1), d = S.viewDay;
  const C = columns();
  const shared = S.rules.filter((r) => !r.owner_id && activeOn(r, d)).sort(byPos);
  const personal = C.flatMap((m) => S.rules.filter((r) => r.owner_id === m.id && activeOn(r, d)).sort(byPos).map((r) => ({ r, m })));
  const myEditable = canEdit(S.meId, d);

  const cell = (m, r) => {
    const on = hasC(m.id, d, r.id), mine = m.id === S.meId;
    const cls = `chk ${mine ? 'mine' : 'other'} ${on ? 'on' : ''} ${S.pop === key(m.id, d, r.id) ? 'pop' : ''}`;
    if (mine && myEditable) {
      return `<button class="${cls}" data-action="toggle" data-rule="${r.id}" aria-pressed="${on}" aria-label="${esc(r.title)}">${ICON.check}</button>`;
    }
    return `<span class="${cls} ro" role="img" aria-label="${esc(m.display_name)}: ${on ? 'done' : 'not done'}">${ICON.check}</span>`;
  };
  const row = (r, owner) => `
    <div class="trow">
      <div class="tname">${owner ? `<small>${esc(owner.id === S.meId ? 'You' : firstName(owner))}</small>` : ''}${esc(r.title)}</div>
      <div class="tcells">${C.map((m) => (!owner || owner.id === m.id ? cell(m, r) : '<span class="chk-gap"></span>')).join('')}</div>
    </div>`;

  const dayPosts = S.posts.filter((p) => p.day === d);

  return `
    ${titleBar('Today', d === t ? `<button class="round-btn" data-action="compose" aria-label="New post">${ICON.camera}</button>` : '')}

    <div class="datebar">
      <button class="round-btn sm" data-action="day-step" data-step="-1" ${d <= minDay() ? 'disabled' : ''} aria-label="Previous day">${ICON.chevL}</button>
      <label class="date-pill">
        <span class="dp-main">${relDay(d)}</span>
        <span class="dp-sub">${dayLabel(d)} · ${fmtDate(d, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
        <span class="dp-ico">${ICON.cal}</span>
        <input type="date" data-change="pick-date" data-action="date-click" min="${minDay()}" max="${t}" value="${d}" aria-label="Pick a date">
      </label>
      <button class="round-btn sm" data-action="day-step" data-step="1" ${d >= t ? 'disabled' : ''} aria-label="Next day">${ICON.chevR}</button>
    </div>
    ${d !== t ? `<div class="segmented mini"><button data-action="goto-day" data-day="${t}">Jump to today</button></div>` : ''}

    ${!myEditable ? `<div class="notice">${ICON.lock}<span>View only. You can tick boxes for today and yesterday.</span></div>` : ''}

    <div class="board">
      <div class="thead">
        <div class="tname">Rules</div>
        <div class="tcells">${C.map((m) => `<span class="col ${m.id === S.meId ? 'me' : ''}">${avatar(m, 'xs')}<i>${m.id === S.meId ? 'You' : esc(firstName(m))}</i></span>`).join('')}</div>
      </div>
      <div class="tsection">Shared</div>
      ${shared.map((r) => row(r)).join('') || '<div class="trow"><div class="tname muted">No shared rules. Add them in Profile.</div></div>'}
      ${personal.length ? '<div class="tsection">Personal</div>' : ''}
      ${personal.map(({ r, m }) => row(r, m)).join('')}
      <div class="trow totals">
        <div class="tname">Progress</div>
        <div class="tcells">${C.map((m) => {
          const p = progress(m.id, d), full = p.total && p.done === p.total;
          return `<span class="tot ${full ? 'full' : ''}">${full ? ICON.check : `${p.done}/${p.total}`}</span>`;
        }).join('')}</div>
      </div>
    </div>

    ${weightCard(d)}

    <div class="group-label row-label">Posts from ${d === t ? 'today' : d === y ? 'yesterday' : 'this day'}${d === t ? '<button class="link-btn" data-action="compose">Add</button>' : ''}</div>
    ${dayPosts.length
      ? `<div class="hscroll">${dayPosts.map((p) => postThumb(p, true)).join('')}</div>`
      : '<div class="group"><div class="cell"><span class="muted">Nothing posted.</span></div></div>'}`;
}

/* ---------- POSTS ---------- */
function viewPosts() {
  const head = titleBar('Posts', `<button class="round-btn filled" data-action="compose" aria-label="New post">${ICON.plus}</button>`);
  if (!S.posts.length) {
    return `${head}<div class="empty"><div class="mark sm">75</div><h3>No posts yet</h3>
      <p class="muted">Share a progress pic, your workout, or a page you read.</p>
      <button class="btn filled" data-action="compose">New post</button></div>`;
  }
  const shown = S.posts.slice(0, S.postsShown);
  let lastDay = null, html = '';
  for (const p of shown) {
    if (p.day !== lastDay) {
      lastDay = p.day;
      html += `<div class="day-head"><b>${relDay(p.day)}</b><span>${dayLabel(p.day)}</span></div>`;
    }
    const m = member(p.member_id);
    const img = p.image_path && S.signed[p.image_path]?.url;
    html += `
      <article class="post">
        <header>
          ${avatar(m, 'sm')}
          <div class="cell-main"><b>${esc(m?.display_name || 'Someone')}</b><span>${ago(p.created_at)} ago</span></div>
          ${p.member_id === S.meId ? `<button class="icon-btn" data-action="del-post" data-id="${p.id}" aria-label="Delete post">${ICON.trash}</button>` : ''}
        </header>
        ${img ? (isVideo(p.image_path)
          ? `<div class="post-img video"><video src="${esc(img)}#t=0.1" controls playsinline preload="metadata"></video></div>`
          : `<button class="post-img" data-action="view-post" data-id="${p.id}"><img loading="lazy" src="${esc(img)}" alt=""></button>`) : ''}
        ${p.caption ? `<p class="caption ${img ? '' : 'big'}">${esc(p.caption)}</p>` : ''}
        <div class="reacts">
          ${EMOJIS.map((e) => {
            const rs = S.reactions.filter((r) => r.post_id === p.id && r.emoji === e);
            const mine = rs.some((r) => r.member_id === S.meId);
            const who = rs.map((r) => firstName(member(r.member_id))).filter(Boolean).join(', ');
            return `<button class="react ${mine ? 'on' : ''}" data-action="react" data-id="${p.id}" data-emoji="${e}" title="${esc(who)}">${e}${rs.length ? `<span>${rs.length}</span>` : ''}</button>`;
          }).join('')}
          <button class="react comment-btn" data-action="open-comments" data-id="${p.id}" aria-label="Comments">${ICON.comment}${commentsFor(p.id).length ? `<span>${commentsFor(p.id).length}</span>` : ''}</button>
        </div>
        ${commentPreview(p.id)}
      </article>`;
  }
  if (S.posts.length > S.postsShown) html += '<button class="btn tinted block" data-action="more-posts">Show older posts</button>';
  return head + html;
}

function renderComposer() {
  const D = S.draft;
  const preview = !D.preview ? `
      <div class="media-empty">${ICON.camera}<span>Add a photo or video</span><small>Optional · videos up to ${MAX_VIDEO_SEC}s</small></div>`
    : D.isVideo
      ? `<video src="${D.preview}" controls playsinline muted></video><button class="media-clear" data-action="clear-media" aria-label="Remove">✕</button>`
      : `<img src="${D.preview}" alt=""><button class="media-clear" data-action="clear-media" aria-label="Remove">✕</button>`;
  $modal.innerHTML = `
    <div class="backdrop" data-action="close-modal" data-self>
      <div class="sheet tall" role="dialog" aria-modal="true">
        <div class="grabber"></div>
        <div class="sheet-head">
          <button class="link-btn" data-action="close-modal">Cancel</button>
          <b>New post</b>
          <button class="link-btn strong" data-action="post" ${S.busy ? 'disabled' : ''}>${S.busy ? (D.isVideo ? 'Uploading…' : 'Posting…') : 'Post'}</button>
        </div>
        <div class="media-pick ${D.preview ? 'has' : ''}">${preview}</div>
        <div class="media-btns">
          <label class="btn tinted small">${ICON.camera}<span>Photo</span>
            <input type="file" accept="image/*" capture="environment" data-change="pick-media" hidden></label>
          <label class="btn tinted small">${ICON.video}<span>Video</span>
            <input type="file" accept="video/*" capture="environment" data-change="pick-media" hidden></label>
          <label class="btn tinted small">${ICON.posts}<span>Library</span>
            <input type="file" accept="image/*,video/*" data-change="pick-media" hidden></label>
        </div>
        <textarea data-input="caption" maxlength="500" rows="3" placeholder="What did you do today?">${esc(D.caption)}</textarea>
      </div>
    </div>`;
  $modal.onclick = null;
}

function videoDuration(file) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.onloadedmetadata = () => { resolve(v.duration); URL.revokeObjectURL(v.src); };
    v.onerror = () => resolve(0);
    v.src = URL.createObjectURL(file);
  });
}

/* ---------- PROFILE ---------- */
function viewProfile() {
  const me = member(S.meId);
  return `
    ${titleBar('Profile', `<button class="round-btn" data-action="open-settings" aria-label="Settings">${ICON.gear}</button>`)}
    <div class="prof-head">
      <label class="av-edit">${avatar(me, 'xl')}<span class="av-badge">${ICON.camera}</span>
        <input type="file" accept="image/*" data-change="avatar" hidden></label>
      <h1>${esc(me.display_name)}</h1>
    </div>
    ${statsBlock(S.meId)}`;
}

/* ---------- SETTINGS (opened from the gear on Profile) ---------- */
function viewSettings() {
  const me = member(S.meId);
  const active = S.rules.filter((r) => !r.archived_at);
  const shared = active.filter((r) => !r.owner_id).sort(byPos);
  const mine = active.filter((r) => r.owner_id === S.meId).sort(byPos);
  const ruleRow = (r) => `
    <div class="cell edit">
      <input value="${esc(r.title)}" maxlength="80" data-change="rule-title" data-id="${r.id}" aria-label="Rule">
      <button class="icon-btn danger" data-action="rule-archive" data-id="${r.id}" aria-label="Remove rule">${ICON.trash}</button>
    </div>`;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;

  return `
    <button class="back in-app" data-action="close-settings">${ICON.chevL}Profile</button>
    <h1 class="large-title settings-title">Settings</h1>

    <section class="sgroup">
      <div class="group-label">Profile picture</div>
      <div class="group">
        <label class="cell link">
          ${avatar(me, 'md')}<span class="grow accent-text">Change photo</span><span class="chev">${ICON.chevR}</span>
          <input type="file" accept="image/*" data-change="avatar" hidden>
        </label>
      </div>
    </section>

    ${notifSection()}

    <section class="sgroup">
      <div class="group-label">Weight</div>
      <div class="group">
        <label class="cell"><span class="grow">Share my weight with the squad</span>
          <input type="checkbox" class="switch" data-change="share-weight" ${me.share_weight ? 'checked' : ''}></label>
      </div>
      <p class="group-foot">Off: only you see your weigh-ins and graph. On: everyone can see them on your profile.</p>
    </section>

    <form class="sgroup" data-submit="profile">
      <div class="group-label">Username</div>
      <div class="group">
        <div class="cell edit"><input name="username" value="${esc(me.username)}" maxlength="30" required placeholder="Enter your username" aria-label="Username"></div>
        <div class="cell actions"><button class="btn tinted small">Save</button></div>
      </div>
    </form>

    <section class="sgroup">
      <div class="group-label">Your personal rule</div>
      <div class="group">
        ${mine.map(ruleRow).join('')}
        <div class="cell edit"><input id="add-mine" maxlength="80" placeholder="Add a personal rule"><button class="btn tinted small" data-action="rule-add" data-scope="mine">Add</button></div>
      </div>
      <p class="group-foot">Only you can edit these.</p>
    </section>

    <section class="sgroup">
      <div class="group-label">Shared rules</div>
      <div class="group">
        ${shared.map(ruleRow).join('')}
        <div class="cell edit"><input id="add-shared" maxlength="80" placeholder="Add a shared rule"><button class="btn tinted small" data-action="rule-add" data-scope="shared">Add</button></div>
      </div>
      <p class="group-foot">Everyone follows these. Changes count from today, and past days keep their old rules.</p>
    </section>

    <form class="sgroup" data-submit="challenge">
      <div class="group-label">Challenge</div>
      <div class="group">
        <label class="cell field"><span>Name</span><input name="challenge_name" value="${esc(S.config.challenge_name)}" maxlength="40" required></label>
        <label class="cell field"><span>Start date</span><input type="date" name="start_date" value="${S.config.start_date}" required></label>
        <label class="cell field"><span>Length (days)</span><input type="number" inputmode="numeric" name="length_days" min="1" max="365" value="${S.config.length_days}" required></label>
        <div class="cell actions"><span class="muted small grow">Ends ${fmtDate(lastDay(), { day: 'numeric', month: 'short', year: 'numeric' })}</span><button class="btn tinted small">Save</button></div>
      </div>
    </form>

    <section class="sgroup">
      <div class="group-label">Squad</div>
      <div class="group">
        <div class="cell"><span class="grow">Invite code</span><code>${esc(S.config.invite_code)}</code></div>
        <div class="cell"><span class="grow">Members</span><span class="muted">${S.members.length} of ${S.config.max_members}</span></div>
      </div>
    </section>

    ${standalone ? '' : `
    <section class="sgroup">
      <div class="group-label">App</div>
      <div class="group">
        ${S.installEvt ? '<button class="cell link" data-action="install"><span class="grow accent-text">Install app</span></button>'
          : `<div class="cell"><span class="muted small">${ios ? 'In Safari tap <b>Share</b> → <b>Add to Home Screen</b>.' : 'Browser menu (⋮) → <b>Add to Home screen</b> / <b>Install app</b>.'}</span></div>`}
      </div>
    </section>`}

    <form class="sgroup" data-submit="pin">
      <div class="group-label">Security</div>
      <div class="group">
        <label class="cell field"><span>Current PIN</span><input name="old" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" type="password" required placeholder="••••"></label>
        <label class="cell field"><span>New PIN</span><input name="new" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" type="password" required placeholder="••••"></label>
        <div class="cell actions"><button class="btn tinted small">Change PIN</button></div>
      </div>
    </form>

    <section class="sgroup">
      <div class="group">
        <button class="cell link" data-action="signout"><span class="grow danger-text">Sign out on this device</span></button>
      </div>
    </section>`;
}

/* ---------- COMMENTS ---------- */
const commentsFor = (postId) => S.comments.filter((c) => c.post_id === postId);
function commentLabel(postId) {
  const n = commentsFor(postId).length;
  return n ? `${n} comment${n > 1 ? 's' : ''}` : 'Add a comment';
}
function commentPreview(postId) {
  const cs = commentsFor(postId);
  if (!cs.length) return '';
  return `
    <div class="c-preview">
      ${cs.length > 2 ? `<button class="c-more" data-action="open-comments" data-id="${postId}">View all ${cs.length} comments</button>` : ''}
      ${cs.slice(-2).map((c) => `<p><b>${esc(firstName(member(c.member_id)))}</b> ${esc(c.body)}</p>`).join('')}
    </div>`;
}
function commentListHtml(postId) {
  const cs = commentsFor(postId);
  if (!cs.length) return '<p class="c-empty">No comments yet. Say something nice.</p>';
  return cs.map((c) => {
    const m = member(c.member_id);
    return `
      <div class="c-row">
        ${avatar(m, 'sm')}
        <div class="c-body"><div><b>${esc(firstName(m))}</b><span>${ago(c.created_at)}</span></div><p>${esc(c.body)}</p></div>
        ${c.member_id === S.meId ? `<button class="icon-btn" data-action="del-comment" data-id="${c.id}" aria-label="Delete comment">${ICON.trash}</button>` : ''}
      </div>`;
  }).join('');
}
function renderComments() {
  const p = S.posts.find((x) => x.id === S.commentPost);
  if (!p) { closeModal(); return; }
  const m = member(p.member_id), img = p.image_path && S.signed[p.image_path]?.url;
  $modal.innerHTML = `
    <div class="backdrop" data-action="close-modal" data-self>
      <div class="sheet tall comments-sheet" role="dialog" aria-modal="true">
        <div class="grabber"></div>
        <div class="sheet-head"><span class="sheet-spacer"></span><b>Comments</b><button class="link-btn strong" data-action="close-modal">Done</button></div>
        <div class="c-post">
          ${img ? (isVideo(p.image_path) ? `<video src="${esc(img)}#t=0.1" muted playsinline preload="metadata"></video>` : `<img src="${esc(img)}" alt="">`) : ''}
          <div><b>${esc(firstName(m))}</b><span>${dayLabel(p.day)}</span>${p.caption ? `<p>${esc(p.caption)}</p>` : ''}</div>
        </div>
        <div class="c-list">${commentListHtml(p.id)}</div>
        <form class="c-compose" data-submit="comment">
          ${avatar(member(S.meId), 'sm')}
          <input data-input="comment" maxlength="500" placeholder="Add a comment…" enterkeyhint="send" autocomplete="off" value="${esc(S.commentDraft)}">
          <button class="send-btn" aria-label="Send" ${S.busy ? 'disabled' : ''}>${ICON.send}</button>
        </form>
      </div>
    </div>`;
  $modal.onclick = null;
  const list = $modal.querySelector('.c-list');
  if (list) list.scrollTop = list.scrollHeight;
}
function refreshCommentList() {
  const list = $modal.querySelector('.comments-sheet .c-list');
  if (!list || !S.commentPost) return;
  list.innerHTML = commentListHtml(S.commentPost);
  list.scrollTop = list.scrollHeight;
}

/* ============================================================
   Actions
   ============================================================ */
const actions = {
  tab: (el) => {
    S.tab = el.dataset.tab; S.homeMember = null; S.settingsOpen = false;
    if (S.tab === 'today') S.viewDay = S.viewDay || today();
    render(); window.scrollTo(0, 0);
  },
  'push-on': () => enablePush(),
  'push-off': () => disablePush(),
  'push-dismiss': () => { lsSet('sq75-push-dismissed', '1'); render(); },
  async 'push-test'() {
    const { error } = await sb.rpc('send_test_push');
    toast(error ? error.message : 'Test sent. It should arrive in a few seconds.', error ? 'err' : '');
  },
  'open-settings': () => { S.settingsOpen = true; render(); window.scrollTo(0, 0); },
  'close-settings': () => { S.settingsOpen = false; render(); window.scrollTo(0, 0); },
  'open-comments': (el) => {
    if (S.commentPost !== el.dataset.id) S.commentDraft = '';
    S.commentPost = el.dataset.id; renderComments();
    setTimeout(() => $modal.querySelector('[data-input=comment]')?.focus(), 350);
  },
  async 'del-comment'(el) {
    const id = el.dataset.id;
    if (!(await confirmSheet('Delete this comment?', '', 'Delete', true))) { renderComments(); return; }
    const { error } = await sb.from('comments').delete().eq('id', id);
    if (error) toast(error.message, 'err');
    else S.comments = S.comments.filter((c) => c.id !== id);
    renderComments();
    if (S.tab === 'posts') S.pendingRender = true;
  },
  'open-member': (el) => { S.homeMember = el.dataset.id; render(); window.scrollTo(0, 0); },
  'close-member': () => { S.homeMember = null; render(); window.scrollTo(0, 0); },
  'goto-day': (el) => { S.viewDay = el.dataset.day; S.tab = 'today'; S.homeMember = null; render(); window.scrollTo(0, 0); },
  'day-step': (el) => {
    const d = addDays(S.viewDay, +el.dataset.step);
    if (d > today() || d < minDay()) return;
    S.viewDay = d; render();
  },
  'date-click': (el) => { try { el.showPicker?.(); } catch { /* native picker opens on its own */ } },

  async toggle(el) {
    const d = S.viewDay, r = el.dataset.rule, k = key(S.meId, d, r);
    if (!canEdit(S.meId, d)) return;
    const was = S.checkins.has(k);
    const wasDone = isDone(S.meId, d);
    was ? S.checkins.delete(k) : S.checkins.add(k);
    S.pop = was ? null : k;
    render();
    setTimeout(() => { if (S.pop === k) S.pop = null; }, 600);
    haptic(was ? 6 : 12);
    const { error } = was
      ? await sb.from('checkins').delete().match({ member_id: S.meId, day: d, rule_id: r })
      : await sb.from('checkins').insert({ member_id: S.meId, day: d, rule_id: r });
    if (error) {
      was ? S.checkins.add(k) : S.checkins.delete(k);
      render();
      toast(error.message.includes('row-level') ? 'Only today and yesterday can be changed.' : error.message, 'err');
    } else if (!was && !wasDone && isDone(S.meId, d)) {
      render();
      celebrate(d);
    }
  },

  compose: () => renderComposer(),
  'clear-media': () => {
    if (S.draft.preview) URL.revokeObjectURL(S.draft.preview);
    S.draft.file = null; S.draft.preview = null; S.draft.isVideo = false;
    renderComposer();
  },
  'close-modal': () => closeModal(),

  async post() {
    const { file, caption, isVideo: vid } = S.draft;
    const day = today();
    if (!file && !caption.trim()) return toast('Add a photo or write something first.');
    S.busy = true; renderComposer();
    try {
      let image_path = null;
      if (file && vid) {
        const type = file.type || 'video/mp4';
        const ext = { 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/mp4': 'mp4' }[type] || 'mp4';
        image_path = `${S.meId}/${crypto.randomUUID()}.${ext}`;
        const up = await sb.storage.from('photos').upload(image_path, file, { contentType: type });
        if (up.error) throw up.error;
      } else if (file) {
        const blob = await compress(file);
        image_path = `${S.meId}/${crypto.randomUUID()}.jpg`;
        const up = await sb.storage.from('photos').upload(image_path, blob, { contentType: 'image/jpeg' });
        if (up.error) throw up.error;
      }
      const { error } = await sb.from('posts').insert({ member_id: S.meId, day, caption: caption.trim() || null, image_path });
      if (error) throw error;
      if (S.draft.preview) URL.revokeObjectURL(S.draft.preview);
      S.draft = { file: null, preview: null, caption: '', isVideo: false };
      S.busy = false;
      closeModal();
      await loadPosts();
      render();
      toast('Posted');
    } catch (e) {
      S.busy = false; renderComposer();
      toast(e.message || 'Upload failed', 'err');
    }
  },

  async react(el) {
    const post_id = el.dataset.id, emoji = el.dataset.emoji;
    const idx = S.reactions.findIndex((r) => r.post_id === post_id && r.emoji === emoji && r.member_id === S.meId);
    const row = { post_id, emoji, member_id: S.meId };
    if (idx >= 0) S.reactions.splice(idx, 1); else { S.reactions.push(row); haptic(8); }
    render();
    const { error } = idx >= 0
      ? await sb.from('reactions').delete().match(row)
      : await sb.from('reactions').insert(row);
    if (error) { toast(error.message, 'err'); scheduleReload(); }
  },

  async 'del-post'(el) {
    const p = S.posts.find((x) => x.id === el.dataset.id);
    if (!p || !(await confirmSheet('Delete this post?', "This can't be undone.", 'Delete', true))) return;
    const { error } = await sb.from('posts').delete().eq('id', p.id);
    if (error) return toast(error.message, 'err');
    if (p.image_path) sb.storage.from('photos').remove([p.image_path]);
    S.posts = S.posts.filter((x) => x.id !== p.id);
    render();
  },

  'view-post': (el) => { const p = S.posts.find((x) => x.id === el.dataset.id); if (p) viewPost(p); },
  'more-posts': () => { S.postsShown += 20; render(); },

  async 'rule-add'(el) {
    const scope = el.dataset.scope;
    const input = document.getElementById(scope === 'mine' ? 'add-mine' : 'add-shared');
    const title = input.value.trim();
    if (!title) return input.focus();
    const pos = Math.max(0, ...S.rules.map((r) => r.position)) + 1;
    const { error } = await sb.from('rules').insert({ title, owner_id: scope === 'mine' ? S.meId : null, position: pos });
    if (error) return toast(error.message, 'err');
    input.value = '';
    await loadAll(); render(); toast('Rule added');
  },

  async 'rule-archive'(el) {
    const r = S.rules.find((x) => x.id === el.dataset.id);
    if (!(await confirmSheet(`Remove “${r.title}”?`, r.owner_id ? 'It stops counting from today.' : 'It stops counting for everyone from today.', 'Remove', true))) return;
    const { error } = await sb.from('rules').update({ archived_at: new Date().toISOString() }).eq('id', r.id);
    if (error) return toast(error.message, 'err');
    await loadAll(); render();
  },

  async install() {
    if (!S.installEvt) return;
    S.installEvt.prompt();
    await S.installEvt.userChoice;
    S.installEvt = null; render();
  },

  async signout() {
    if (!(await confirmSheet('Sign out on this device?', "You'll need your PIN to get back in.", 'Sign out', true))) return;
    await disablePush(true);
    await sb.rpc('unlink_device');
    if (S.channel) { sb.removeChannel(S.channel); S.channel = null; }
    S.meId = null; S.tab = 'home'; S.lock = { ...S.lock, mode: 'pick', member: null, pin: '', err: '' };
    const { data } = await sb.rpc('lobby');
    S.lock.lobby = data; renderLock();
  },

  // lock screen
  'pick-member': (el) => {
    S.lock.member = S.lock.lobby.members.find((m) => m.id === el.dataset.id);
    S.lock.mode = 'pin'; S.lock.pin = ''; S.lock.err = ''; renderLock();
  },
  'show-join': () => { S.lock.mode = 'join'; S.lock.err = ''; renderLock(); },
  'lock-back': () => { S.lock.mode = 'pick'; S.lock.err = ''; S.lock.pin = ''; renderLock(); },
  'pin-key': (el) => {
    const L = S.lock;
    if (L.busy || L.pin.length >= 4) return;
    L.pin += el.dataset.k; L.err = '';
    haptic(5);
    renderLock();
    if (L.pin.length === 4) submitPin();
  },
  'pin-del': () => { S.lock.pin = S.lock.pin.slice(0, -1); renderLock(); },
};

const submits = {
  join: submitJoin,
  async weight(form) {
    const kg = Math.round(parseFloat(String(new FormData(form).get('kg')).replace(',', '.')) * 10) / 10;
    if (!(kg >= 20 && kg <= 400)) return toast('Enter your weight in kg (20–400).', 'err');
    const day = S.viewDay;
    if (!canEdit(S.meId, day)) return toast('Only today and yesterday can be changed.', 'err');
    const { error } = await sb.from('weights').upsert({ member_id: S.meId, day, kg }, { onConflict: 'member_id,day' });
    if (error) return toast(error.message, 'err');
    S.weights = S.weights.filter((w) => !(w.member_id === S.meId && w.day === day)).concat([{ member_id: S.meId, day, kg }]);
    document.activeElement?.blur?.();
    haptic(10); render(); toast(`${fmtKg(kg)} kg saved`);
  },
  async comment(form) {
    const body = S.commentDraft.trim();
    if (!body || S.busy || !S.commentPost) return;
    S.busy = true;
    const { error } = await sb.from('comments').insert({ post_id: S.commentPost, member_id: S.meId, body });
    S.busy = false;
    if (error) return toast(error.message, 'err');
    S.commentDraft = '';
    form.querySelector('input').value = '';
    S.comments = await fetchAll(() => sb.from('comments').select('*').order('created_at'));
    refreshCommentList();
    haptic(8);
    if (S.tab === 'posts' || S.tab === 'home') S.pendingRender = true;
  },
  async profile(form) {
    const f = Object.fromEntries(new FormData(form));
    const name = f.username.trim();
    if (!name) return toast('Username can’t be empty', 'err');
    const { error } = await sb.from('members')
      .update({ display_name: name.slice(0, 40), username: name }).eq('id', S.meId);
    if (error) return toast(/unique|duplicate/.test(error.message) ? 'That username is taken' : error.message, 'err');
    await loadAll(); render(); toast('Profile saved');
  },
  async challenge(form) {
    const f = Object.fromEntries(new FormData(form));
    const { error } = await sb.from('app_config')
      .update({ challenge_name: f.challenge_name.trim(), start_date: f.start_date, length_days: +f.length_days }).eq('id', 1);
    if (error) return toast(error.message, 'err');
    await loadAll(); render(); toast('Challenge updated');
  },
  async pin(form) {
    const f = Object.fromEntries(new FormData(form));
    const { data, error } = await sb.rpc('change_pin', { p_old: f.old, p_new: f.new });
    if (error) return toast(error.message, 'err');
    if (data !== 'ok') return toast(data === 'wrong_pin' ? 'Current PIN is wrong' : 'PIN must be 4 digits', 'err');
    form.reset(); toast('PIN changed');
  },
};

const changes = {
  'pick-date'(el) {
    if (!el.value) return;
    const v = el.value > today() ? today() : el.value < minDay() ? minDay() : el.value;
    S.viewDay = v; render();
  },
  async 'pick-media'(el) {
    const file = el.files?.[0];
    el.value = '';
    if (!file) return;
    const vid = file.type.startsWith('video/') || /\.(mov|mp4|webm|m4v)$/i.test(file.name);
    if (vid) {
      if (file.size > MAX_VIDEO_MB * 1024 * 1024) return toast(`Video is too big (max ${MAX_VIDEO_MB} MB). Try a shorter clip.`, 'err');
      const secs = await videoDuration(file);
      if (secs > MAX_VIDEO_SEC + 0.5) return toast(`Keep videos under ${MAX_VIDEO_SEC} seconds.`, 'err');
    }
    if (S.draft.preview) URL.revokeObjectURL(S.draft.preview);
    S.draft.file = file; S.draft.isVideo = vid; S.draft.preview = URL.createObjectURL(file);
    renderComposer();
  },
  async 'share-weight'(el) {
    const on = el.checked;
    const { error } = await sb.from('members').update({ share_weight: on }).eq('id', S.meId);
    if (error) { el.checked = !on; return toast(error.message, 'err'); }
    member(S.meId).share_weight = on;
    toast(on ? 'Your squad can now see your weight' : 'Your weight is private');
  },
  async avatar(el) {
    const file = el.files?.[0];
    if (!file) return;
    toast('Uploading…');
    try {
      const blob = await compress(file, 512, 0.85);
      const path = `${S.meId}/${crypto.randomUUID()}.jpg`;
      const up = await sb.storage.from('avatars').upload(path, blob, { contentType: 'image/jpeg' });
      if (up.error) throw up.error;
      const old = member(S.meId).avatar_path;
      const { error } = await sb.from('members').update({ avatar_path: path }).eq('id', S.meId);
      if (error) throw error;
      if (old) sb.storage.from('avatars').remove([old]);
      await loadAll(); render(); toast('Photo updated');
    } catch (e) { toast(e.message, 'err'); }
  },
  async 'rule-title'(el) {
    const title = el.value.trim();
    const r = S.rules.find((x) => x.id === el.dataset.id);
    if (!title || title === r.title) { el.value = r.title; return; }
    const { error } = await sb.from('rules').update({ title }).eq('id', r.id);
    if (error) return toast(error.message, 'err');
    r.title = title; toast('Rule updated');
  },
};

// Event delegation (covers the app and the modal sheets)
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || !actions[el.dataset.action]) return;
  if (el.hasAttribute('data-self') && e.target !== el) return;   // clicks inside a sheet
  if (el.tagName !== 'INPUT') e.preventDefault();
  actions[el.dataset.action](el, e);
});
document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-change]');
  if (el && changes[el.dataset.change]) changes[el.dataset.change](el);
});
document.addEventListener('input', (e) => {
  if (e.target.dataset.input === 'caption') S.draft.caption = e.target.value;
  if (e.target.dataset.input === 'comment') S.commentDraft = e.target.value;
});
document.addEventListener('submit', (e) => {
  const form = e.target.closest('[data-submit]');
  if (!form) return;
  e.preventDefault();
  submits[form.dataset.submit](form);
});

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installEvt = e; if (S.tab === 'profile') scheduleRender(); });

let lastDayKey = null;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.meId) {
    if (lastDayKey && lastDayKey !== today()) S.viewDay = today();
    scheduleReload();
    refreshPushState().then(() => scheduleRender());
  }
  lastDayKey = S.config ? today() : null;
});
setInterval(() => {
  if (!S.meId || !S.config) return;
  const t = today();
  if (lastDayKey && lastDayKey !== t) { if (S.viewDay === addDays(t, -2)) S.viewDay = t; scheduleRender(); }
  lastDayKey = t;
}, 60_000);

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type !== 'open' || !S.meId) return;
    applyTabFromUrl(e.data.url);
    closeModal(); scheduleReload(); render(); window.scrollTo(0, 0);
  });
}

boot();
