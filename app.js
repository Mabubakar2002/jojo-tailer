let lang = 'en';
let mode = 'landing'; // 'landing' | 'admin' | 'worker'
let adminPage = 'dashboard';
let workerTab = 'desk'; // 'desk' | 'orders'
let selectedCustomerId = null;
let selectedCustomerObj = null;
let soundEnabled = true;
let audioCtx = null;
let livePollTimer = null;
let knownPendingIds = new Set();
let knownStageMap = new Map();
let trackerInitialized = false;
let isOffline = !navigator.onLine;
let isSyncing = false;

const CACHE_KEY = 'tailorpro_cache_v1';
const QUEUE_KEY = 'tailorpro_sync_queue_v1';
const OFFLINE_AUTH_KEY = 'tailorpro_offline_auth_v1';

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

function generateLocalOrderNo() {
  const d = new Date();
  const yy = String(d.getFullYear()).slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const rnd = Math.random().toString(36).slice(2, 7).toUpperCase().padEnd(5, 'X');
  return `TP-${yy}${mm}${dd}-${rnd}`;
}

function generateOpId() {
  return 'op_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

function getSyncQueue() {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

function saveSyncQueue(q) {
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); } catch (_) {}
}

function saveStateCache() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      shop: state.shop,
      customers: state.customers,
      orders: state.orders,
      payments: state.payments,
      expenses: state.expenses,
      savedAt: Date.now()
    }));
  } catch (_) {}
}

function loadStateCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return false;
    const c = JSON.parse(raw);
    if (c.shop) state.shop = c.shop;
    if (Array.isArray(c.customers)) state.customers = c.customers;
    if (Array.isArray(c.orders)) state.orders = c.orders;
    if (Array.isArray(c.payments)) state.payments = c.payments;
    if (Array.isArray(c.expenses)) state.expenses = c.expenses;
    return true;
  } catch (_) {
    return false;
  }
}

function getConnectionBadgeText() {
  const qLen = getSyncQueue().length;
  if (isSyncing) return `Syncing ${qLen} item(s) to MySQL...`;
  if (isOffline) return `● Offline Mode${qLen ? ` (${qLen} queued)` : ''}`;
  if (qLen > 0) return `● Online · ${qLen} pending sync`;
  return '● Online · MySQL Synced';
}

function applyOfflineOperationLocally(action, payload, opId) {
  const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const todayStr = today();

  if (action === 'worker_book_order') {
    const orderNo = payload.orderNo || generateLocalOrderNo();
    payload.orderNo = orderNo;
    payload.createdTime = nowStr;

    let custId = Number(payload.customerId || 0);
    let existingCust = custId > 0
      ? state.customers.find(c => Number(c.id) === custId)
      : state.customers.find(c => payload.phone && c.phone === payload.phone);

    if (existingCust) {
      custId = Number(existingCust.id);
      existingCust.measurements = payload.measurements || existingCust.measurements || {};
      if (payload.notes) existingCust.notes = payload.notes;
    } else {
      custId = -Date.now();
      existingCust = {
        id: custId,
        name: payload.customerName || 'Customer',
        phone: payload.phone || '',
        address: '',
        measurements: payload.measurements || {},
        notes: payload.notes || '',
        createdByWorker: payload.workerName || 'Worker',
        created: todayStr
      };
      state.customers.unshift(existingCust);
    }

    const total = Number(payload.total || 0);
    const advance = Number(payload.advance || 0);
    const isPendingAdmin = total <= 0;
    const localOrderId = -(Date.now() + Math.floor(Math.random() * 1000));
    const newOrder = {
      id: localOrderId,
      orderNo,
      customerId: custId,
      item: payload.item || 'Shalwar Kameez',
      qty: Number(payload.qty || 1),
      rate: total,
      total,
      paid: advance,
      delivery: payload.delivery || '',
      status: isPendingAdmin ? 'Pending Admin' : 'Booked',
      measurements: payload.measurements || {},
      designImages: Array.isArray(payload.designImages) ? payload.designImages : [],
      notes: payload.notes || '',
      bookedByWorker: payload.workerName || 'Worker',
      assignedWorker: null,
      stageHistory: [{ stage: isPendingAdmin ? 'Pending Admin (Offline)' : 'Booked (Offline)', worker: payload.workerName || 'Worker', time: nowStr }],
      publicComment: '',
      internalNote: '',
      created: todayStr,
      _offline: true
    };
    state.orders.unshift(newOrder);

    if (advance > 0 && !isPendingAdmin) {
      state.payments.unshift({
        id: -(Date.now() + 2),
        orderId: localOrderId,
        orderNo,
        customerId: custId,
        amount: advance,
        method: 'Cash',
        note: 'Advance payment (Offline)',
        date: todayStr
      });
    }
    saveStateCache();
    return { ok: true, id: localOrderId, orderNo, customerId: custId, pendingAdmin: isPendingAdmin, offlineQueued: true };
  }

  if (action === 'worker_update_stage') {
    const ord = state.orders.find(o => Number(o.id) === Number(payload.id) || (payload.orderNo && o.orderNo === payload.orderNo));
    if (ord) {
      payload.orderNo = ord.orderNo;
      payload.time = nowStr;
      ord.status = payload.stage;
      ord.assignedWorker = payload.workerName;
      if (payload.publicComment !== undefined) ord.publicComment = payload.publicComment;
      if (!Array.isArray(ord.stageHistory)) ord.stageHistory = [];
      ord.stageHistory.push({ stage: payload.stage, worker: payload.workerName, time: nowStr });
      saveStateCache();
    }
    return { ok: true, offlineQueued: true };
  }

  if (action === 'admin_approve_order') {
    const ord = state.orders.find(o => Number(o.id) === Number(payload.id) || (payload.orderNo && o.orderNo === payload.orderNo));
    if (ord) {
      payload.orderNo = ord.orderNo;
      ord.item = payload.item || ord.item;
      ord.qty = Number(payload.qty || 1);
      ord.total = Number(payload.total || 0);
      ord.paid = Number(payload.advance || 0);
      ord.delivery = payload.delivery || ord.delivery;
      ord.notes = payload.notes || '';
      if (payload.measurements) ord.measurements = payload.measurements;
      if (Array.isArray(payload.designImages)) ord.designImages = payload.designImages;
      ord.status = 'Booked';
      if (!Array.isArray(ord.stageHistory)) ord.stageHistory = [];
      ord.stageHistory.push({ stage: 'Booked (Admin Approved Offline)', worker: 'Admin', time: nowStr });
      if (ord.paid > 0) {
        state.payments.unshift({
          id: -(Date.now() + 3),
          orderId: ord.id,
          orderNo: ord.orderNo,
          customerId: ord.customerId,
          amount: ord.paid,
          method: 'Cash',
          note: 'Advance payment (Offline Approved)',
          date: todayStr
        });
      }
      saveStateCache();
      return { ok: true, orderNo: ord.orderNo, offlineQueued: true };
    }
    return { ok: true, orderNo: payload.orderNo || '', offlineQueued: true };
  }

  if (action === 'save_payment') {
    const cust = customerById(payload.customerId);
    const ord = state.orders.find(o => Number(o.id) === Number(payload.orderId));
    payload.clientUid = opId;
    if (ord) payload.orderNo = ord.orderNo;
    if (cust) payload.customerPhone = cust.phone;
    const amt = Number(payload.amount || 0);
    state.payments.unshift({
      id: -(Date.now() + 4),
      orderId: ord ? ord.id : null,
      orderNo: ord ? ord.orderNo : null,
      customerId: Number(payload.customerId),
      amount: amt,
      method: 'Cash',
      note: (payload.note || 'Payment') + ' (Offline)',
      date: payload.date || todayStr
    });
    if (ord) ord.paid = Number(ord.paid || 0) + amt;
    saveStateCache();
    return { ok: true, offlineQueued: true };
  }

  if (action === 'save_expense') {
    payload.clientUid = opId;
    state.expenses.unshift({
      id: -(Date.now() + 5),
      description: payload.description,
      amount: Number(payload.amount || 0),
      category: 'General',
      date: payload.date || todayStr
    });
    saveStateCache();
    return { ok: true, offlineQueued: true };
  }

  if (action === 'update_order') {
    const ord = state.orders.find(o => Number(o.id) === Number(payload.id));
    if (ord) {
      payload.orderNo = ord.orderNo;
      if (payload.status) ord.status = payload.status;
      saveStateCache();
    }
    return { ok: true, offlineQueued: true };
  }

  return { ok: true, offlineQueued: true };
}

async function offlineSafePost(action, payload = {}) {
  const opId = generateOpId();
  if (action === 'worker_book_order' && !payload.orderNo) {
    payload.orderNo = generateLocalOrderNo();
  }
  if ((action === 'worker_update_stage' || action === 'admin_approve_order' || action === 'update_order') && !payload.orderNo && payload.id) {
    const ord = state.orders.find(o => Number(o.id) === Number(payload.id));
    if (ord) payload.orderNo = ord.orderNo;
  }

  if (navigator.onLine) {
    try {
      const res = await apiPost(action, payload);
      isOffline = false;
      return res;
    } catch (err) {
      // Only fall back to offline queue on network/connection errors (not validation 4xx errors)
      if (err.isHttpError) throw err;
    }
  }

  isOffline = true;
  const localRes = applyOfflineOperationLocally(action, payload, opId);
  const q = getSyncQueue();
  q.push({ opId, action, payload, queuedAt: Date.now() });
  saveSyncQueue(q);
  showToast('Saved Offline', 'Record saved locally. It will auto-sync to MySQL when internet returns.', false);
  return localRes;
}

async function syncOfflineQueue(showManualFeedback = false) {
  const q = getSyncQueue();
  if (!q.length || isSyncing || !navigator.onLine) {
    if (showManualFeedback && !q.length) {
      showToast('Already Synced', 'All records are synced with MySQL database.', false);
    }
    return false;
  }

  isSyncing = true;
  try {
    const res = await apiPost('sync_batch', { operations: q });
    isOffline = false;
    const syncedSet = new Set(res.syncedIds || []);
    const remaining = q.filter(item => !syncedSet.has(item.opId));
    saveSyncQueue(remaining);
    if (syncedSet.size > 0) {
      await refreshData();
      syncTrackersFromState();
      showToast('MySQL Sync Complete', `${syncedSet.size} offline record(s) synced to MySQL database!`, false);
      renderApp();
    }
    return true;
  } catch (_) {
    isOffline = true;
    if (showManualFeedback) {
      showToast('Still Offline', 'Cannot reach server yet. Records remain safely queued.', true);
    }
    return false;
  } finally {
    isSyncing = false;
  }
}

window.addEventListener('online', () => {
  isOffline = false;
  syncOfflineQueue(false);
});

window.addEventListener('offline', () => {
  isOffline = true;
  showToast('Offline Mode Active', 'You can keep adding orders & updates. Data will sync automatically when online.', true);
  if (mode !== 'landing') renderApp();
});

// Cross-tab offline live sync: when Worker adds an order offline in another tab, Admin sees it immediately!
window.addEventListener('storage', ev => {
  if (ev.key === CACHE_KEY || ev.key === QUEUE_KEY) {
    const prevPending = new Set(knownPendingIds);
    loadStateCache();
    const newPending = state.orders.filter(o => o.status === 'Pending Admin' && !prevPending.has(Number(o.id)));
    syncTrackersFromState();
    if (mode === 'admin' && newPending.length) {
      playAlertSound('alert');
      newPending.forEach(o => {
        const c = customerById(o.customerId) || {};
        showToast('🔔 New Offline Payment Alert!', `${c.name || 'Customer'} (${o.orderNo}) — Click to review`, true, () => openAdminApproveModal(o.id));
      });
    }
    if (!document.querySelector('.modal') && mode !== 'landing') {
      if (mode === 'admin' && adminPage !== 'settings') renderAdminShell();
      else if (mode === 'worker' && workerTab === 'orders') renderWorkerOrdersList();
    }
  }
});

let state = {
  shop: {
    shop_name: 'TailorPro PK',
    tagline: 'Master Tailors & Bespoke Stitching',
    phone: '0300-1234567',
    address: 'Shop #12, Main Market, Gulberg',
    location: 'Lahore, Pakistan',
    logo_text: '✂'
  },
  auth: { loggedIn: false, role: null, username: null, fullName: null },
  customers: [],
  orders: [],
  payments: [],
  expenses: []
};

const WORK_STAGES = [
  { key: 'Start', en: 'Start', ur: 'کام شروع', icon: '▶' },
  { key: 'Cutting', en: 'Cutting', ur: 'کٹنگ', icon: '✂' },
  { key: 'Stitching', en: 'Stitching', ur: 'سلائی', icon: '🧵' },
  { key: 'Press', en: 'Press', ur: 'استری', icon: '♨' },
  { key: 'Ready for Collect', en: 'Ready for Collect', ur: 'تیار برائے وصولی', icon: '✓' }
];

const MEASUREMENT_FIELDS = [
  { key: 'lambai', en: 'Lambai (Length)', ur: 'لمبائی' },
  { key: 'teera', en: 'Teera', ur: 'تیرا' },
  { key: 'chest', en: 'Chest', ur: 'چھاتی' },
  { key: 'waist', en: 'Waist', ur: 'کمر' },
  { key: 'hip', en: 'Hip', ur: 'ہپ' },
  { key: 'shoulder', en: 'Shoulder', ur: 'کندھا' },
  { key: 'sleeve', en: 'Sleeve', ur: 'آستین' },
  { key: 'collar', en: 'Collar', ur: 'کالر' },
  { key: 'shalwar_length', en: 'Shalwar Length', ur: 'شلوار لمبائی' },
  { key: 'shalwar_paincha', en: 'Shalwar Paincha / Bottom', ur: 'شلوار پانچہ' }
];

function silaiSelectOptions(selected = 'Single Silai') {
  const val = selected || 'Single Silai';
  const opts = [
    { value: 'Single Silai', en: 'Single Silai', ur: 'سنگل سلائی (Single Silai)' },
    { value: 'Double Silai', en: 'Double Silai', ur: 'ڈبل سلائی (Double Silai)' }
  ];
  return opts.map(o => `<option value="${o.value}" ${o.value === val ? 'selected' : ''}>${lang === 'ur' ? o.ur : o.en}</option>`).join('');
}

const GARMENT_OPTIONS = [
  { value: 'Shalwar Kameez', en: 'Shalwar Kameez', ur: 'شلوار قمیض' },
  { value: 'Pant Shirt', en: 'Pant Shirt', ur: 'پینٹ شرٹ' },
  { value: 'Pent Coat (2-Piece)', en: 'Pent Coat (2-Piece)', ur: 'پینٹ کوٹ (ٹو پیس)' },
  { value: '3-Piece Suit', en: '3-Piece Suit', ur: 'تھری پیس سوٹ' },
  { value: 'Coat / Blazer', en: 'Coat / Blazer', ur: 'کوٹ / بلیزر' },
  { value: 'Waistcoat', en: 'Waistcoat', ur: 'واسکٹ' },
  { value: 'Prince Coat', en: 'Prince Coat', ur: 'پرنس کوٹ' },
  { value: 'Sherwani', en: 'Sherwani', ur: 'شیروانی' },
  { value: 'Kurta', en: 'Kurta', ur: 'کرتہ' },
  { value: 'Kurta Pajama', en: 'Kurta Pajama', ur: 'کرتہ پاجامہ' },
  { value: 'Safari Suit', en: 'Safari Suit', ur: 'سفاری سوٹ' },
  { value: 'Shirt Only', en: 'Shirt Only', ur: 'صرف شرٹ' },
  { value: 'Pant / Trouser Only', en: 'Pant / Trouser Only', ur: 'صرف پینٹ / ٹراؤزر' },
  { value: 'Ladies Suit', en: 'Ladies Suit', ur: 'لیڈیز سوٹ' },
  { value: 'Abaya', en: 'Abaya', ur: 'عبایا' },
  { value: 'Other', en: 'Other (Custom)', ur: 'دیگر (خود لکھیں)' }
];

function garmentSelectOptions(selected = 'Shalwar Kameez') {
  const known = GARMENT_OPTIONS.some(g => g.value === selected);
  const selVal = known ? selected : 'Other';
  return GARMENT_OPTIONS.map(g =>
    `<option value="${esc(g.value)}" ${g.value === selVal ? 'selected' : ''}>${esc(lang === 'ur' ? `${g.ur} (${g.en})` : g.en)}</option>`
  ).join('');
}

const T = {
  en: {
    dashboard: 'Dashboard',
    alerts: 'Payment Alerts',
    customers: 'Customers',
    orders: 'Orders',
    payments: 'Payments & Khata',
    expenses: 'Expenses',
    reports: 'Reports',
    settings: 'Tailor Shop Details',
    workerDesk: 'New Order & Measurements',
    workerOrders: 'Customer Orders List',
    subtitle: 'Complete shop overview & live worker updates',
    totalorders: 'Total Orders',
    pending: 'In Progress',
    ready: 'Ready for Collect',
    balance: 'Outstanding Balance',
    customer: 'Customer',
    phone: 'Mobile Number',
    item: 'Garment / Suit',
    qty: 'Quantity',
    total: 'Total Payment (Rs.)',
    advance: 'Advance (Rs.)',
    delivery: 'Delivery Date',
    status: 'Status',
    notes: 'Notes / Style',
    save: 'Save',
    cancel: 'Cancel',
    search: 'Search customer name or mobile number...',
    workerName: 'Worker Name (Who filled this)',
    customerName: 'Customer Full Name',
    measurementsTitle: 'Measurement System (Naap)',
    paymentTitle: 'Order & Payment Details',
    submitOrderQR: 'Save Order & Generate QR Code',
    noData: 'No records yet',
    delete: 'Delete',
    open: 'Open',
    qr: 'QR Code',
    logout: 'Logout',
    backPortal: 'Portal Home'
  },
  ur: {
    dashboard: 'ڈیش بورڈ',
    alerts: 'پیمنٹ الرٹس',
    customers: 'کسٹمرز',
    orders: 'آرڈرز',
    payments: 'ادائیگی / کھاتہ',
    expenses: 'اخراجات',
    reports: 'رپورٹس',
    settings: 'دکان کی تفصیلات',
    workerDesk: 'نیا آرڈر اور ناپ فارم',
    workerOrders: 'کسٹمر آرڈرز لسٹ',
    subtitle: 'دکان کا مکمل خلاصہ اور لائیو ورکر اپڈیٹس',
    totalorders: 'کل آرڈرز',
    pending: 'جاری کام',
    ready: 'تیار برائے وصولی',
    balance: 'بقایا رقم',
    customer: 'کسٹمر',
    phone: 'موبائل نمبر',
    item: 'لباس / سوٹ',
    qty: 'تعداد',
    total: 'کل رقم (روپے)',
    advance: 'ایڈوانس (روپے)',
    delivery: 'ڈیلیوری تاریخ',
    status: 'اسٹیٹس',
    notes: 'نوٹس / ڈیزائن',
    save: 'محفوظ کریں',
    cancel: 'بند کریں',
    search: 'پرانے کسٹمر کا نام یا موبائل نمبر تلاش کریں...',
    workerName: 'ورکر کا نام (فارم بھرنے والا)',
    customerName: 'کسٹمر کا پورا نام',
    measurementsTitle: 'ناپ کا نظام (Measurement System)',
    paymentTitle: 'آرڈر اور ادائیگی کی تفصیلات',
    submitOrderQR: 'آرڈر محفوظ کریں اور QR کوڈ بنائیں',
    noData: 'ابھی کوئی ریکارڈ موجود نہیں',
    delete: 'حذف',
    open: 'تفصیل',
    qr: 'QR کوڈ',
    logout: 'لاگ آؤٹ',
    backPortal: 'مین پورٹل'
  }
};

function t(k) { return (T[lang] || T.en)[k] || k; }
function L(en, ur) { return lang === 'ur' ? ur : en; }
function trStatus(st) {
  if (lang !== 'ur') return st || '';
  const map = {
    'Booked': 'بک ہوا',
    'Start': 'کام شروع',
    'Cutting': 'کٹنگ',
    'Stitching': 'سلائی',
    'Press': 'استری',
    'Ready for Collect': 'تیار برائے وصولی',
    'Ready': 'تیار برائے وصولی',
    'Delivered': 'ڈیلیور ہو چکا',
    'Pending Admin': 'ایڈمن منظوری زیر التواء'
  };
  return map[st] || st || '';
}
function trGarment(item) {
  if (lang !== 'ur') return item || '';
  const found = GARMENT_OPTIONS.find(g => g.value === item);
  return found ? found.ur : (item || '');
}
function trSilai(val) {
  if (lang !== 'ur') return val || '—';
  if (val === 'Single Silai') return 'سنگل سلائی';
  if (val === 'Double Silai') return 'ڈبل سلائی';
  return val || '—';
}
function money(n) { return (lang === 'ur' ? 'روپے ' : 'Rs. ') + Number(n || 0).toLocaleString(); }
function today() { return new Date().toISOString().slice(0, 10); }
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, x => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[x]));
}

const IS_LOCAL_PHP = ['localhost', '127.0.0.1'].includes(window.location.hostname);
const API_URL = IS_LOCAL_PHP ? 'api.php' : '/api';
const TRACK_PAGE = IS_LOCAL_PHP ? 'track.php' : 'api/track';

function getTrackUrl(orderNo) {
  const base = window.location.origin + window.location.pathname.replace(/[^/]*$/, '');
  return `${base}${TRACK_PAGE}?order=${encodeURIComponent(orderNo)}`;
}

function qrImageUrl(text) {
  return `https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=10&data=${encodeURIComponent(text)}`;
}

async function apiGet(action) {
  const res = await fetch(`${API_URL}?action=${encodeURIComponent(action)}&_t=${Date.now()}`, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    credentials: 'same-origin'
  });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function apiPost(action, payload = {}) {
  const res = await fetch(`${API_URL}?action=${encodeURIComponent(action)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.isHttpError = true;
    throw err;
  }
  return data;
}

function unlockAudio() {
  try {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
  } catch (_) {}
}
window.addEventListener('click', unlockAudio, { passive: true });
window.addEventListener('keydown', unlockAudio, { passive: true });

function playAlertSound(type = 'alert') {
  if (!soundEnabled) return;
  try {
    unlockAudio();
    if (!audioCtx) return;
    const now = audioCtx.currentTime;
    const notes = type === 'alert' ? [880, 1174.66, 1318.5] : [659.25, 880];
    notes.forEach((freq, idx) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type === 'alert' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.28, now + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.22);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.24);
    });
  } catch (_) {}
}

function showToast(title, body, isAlert = false, onClick = null) {
  let stack = document.querySelector('.toast-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.className = 'toast-stack';
    document.body.append(stack);
  }
  const el = document.createElement('div');
  el.className = `toast ${isAlert ? 'alert' : ''}`;
  el.innerHTML = `<strong>${esc(title)}</strong><span>${esc(body)}</span>`;
  el.onclick = () => {
    el.remove();
    if (typeof onClick === 'function') onClick();
  };
  stack.prepend(el);
  setTimeout(() => { if (el.isConnected) el.remove(); }, 7000);
}

function syncTrackersFromState() {
  knownPendingIds = new Set(state.orders.filter(o => o.status === 'Pending Admin').map(o => Number(o.id)));
  knownStageMap = new Map(state.orders.map(o => [Number(o.id), o.status]));
  trackerInitialized = true;
}

function startLivePolling() {
  if (livePollTimer) clearInterval(livePollTimer);
  livePollTimer = setInterval(async () => {
    if (navigator.onLine && getSyncQueue().length > 0 && !isSyncing) {
      await syncOfflineQueue(false);
    }
    if (mode === 'landing') return;
    if (document.querySelector('.modal')) return; // don't interrupt open modal/form
    if (mode === 'admin' && adminPage === 'settings') return; // don't overwrite settings form
    if (mode === 'worker' && workerTab === 'desk') return; // don't overwrite worker measurement form
    if (!navigator.onLine) return;

    try {
      const prevPending = new Set(knownPendingIds);
      const prevStages = new Map(knownStageMap);
      const prevCount = state.orders.length;
      await refreshData();

      let changed = state.orders.length !== prevCount;
      const newPendingOrders = [];
      const stageUpdates = [];

      if (trackerInitialized) {
        state.orders.forEach(o => {
          const oid = Number(o.id);
          if (o.status === 'Pending Admin' && !prevPending.has(oid)) {
            newPendingOrders.push(o);
            changed = true;
          } else if (prevStages.has(oid) && prevStages.get(oid) !== o.status) {
            stageUpdates.push(o);
            changed = true;
          }
        });
      }

      syncTrackersFromState();

      if (mode === 'admin') {
        if (newPendingOrders.length) {
          playAlertSound('alert');
          newPendingOrders.forEach(o => {
            const c = customerById(o.customerId) || {};
            showToast(
              '🔔 New Payment Alert!',
              `${c.name || 'Customer'} (${o.orderNo}) · Naap by ${o.bookedByWorker || 'Worker'} — Click to review`,
              true,
              () => openAdminApproveModal(o.id)
            );
          });
        } else if (stageUpdates.length) {
          playAlertSound('status');
          stageUpdates.forEach(o => {
            showToast(
              `⚒ Status Updated: ${o.status}`,
              `${o.orderNo} updated by ${o.assignedWorker || 'Worker'}`,
              false,
              () => viewOrderDetail(o.id)
            );
          });
        }
        if (changed) {
          renderAdminShell();
        }
      } else if (mode === 'worker' && workerTab === 'orders') {
        if (changed) {
          renderWorkerOrdersList();
        }
      }
    } catch (_) {}
  }, 4000);
}

async function refreshData() {
  try {
    const data = await apiGet('bootstrap');
    isOffline = false;
    state.shop = data.shop || state.shop;
    state.auth = data.auth || state.auth;
    state.customers = data.customers || [];
    state.orders = data.orders || [];
    state.payments = data.payments || [];
    state.expenses = data.expenses || [];
    saveStateCache();
  } catch (err) {
    isOffline = true;
    loadStateCache();
  }
}

function customerById(id) {
  return state.customers.find(c => Number(c.id) === Number(id)) || null;
}

function statusPillClass(status) {
  if (status === 'Ready for Collect' || status === 'Ready' || status === 'Delivered') return 'pill ready';
  if (['Start', 'Cutting', 'Stitching', 'Press'].includes(status)) return 'pill progress';
  return 'pill';
}

function modal(html) {
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `<div class="dialog">${html}</div>`;
  m.onclick = e => { if (e.target === m) m.remove(); };
  document.body.append(m);
  return m;
}

function compressDesignImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file'));
    reader.onload = ev => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const maxDim = 900;
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; }
          else { w = Math.round((w * maxDim) / h); h = maxDim; }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.75));
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

function openImagePreview(src) {
  const lb = document.createElement('div');
  lb.className = 'img-lightbox';
  lb.innerHTML = `<img src="${esc(src)}" alt="Design Preview">`;
  lb.onclick = () => lb.remove();
  document.body.append(lb);
}
window.openImagePreview = openImagePreview;

function renderDesignGallery(images) {
  const list = Array.isArray(images) ? images.filter(Boolean) : [];
  if (!list.length) return '<p class="muted" style="font-size:13px">No design images uploaded.</p>';
  return `<div class="design-grid">${list.map(src => `
    <div class="design-thumb" onclick="openImagePreview(this.querySelector('img').src)">
      <img src="${esc(src)}" alt="Design">
    </div>
  `).join('')}</div>`;
}

function createDesignUploader(boxEl, initialImages = []) {
  let images = Array.isArray(initialImages) ? [...initialImages] : [];

  function draw() {
    boxEl.innerHTML = `
      <div class="design-upload-box">
        <label style="display:grid;gap:6px;font-size:13px;font-weight:700;color:#0f2f2f;cursor:pointer">
          ${lang === 'ur' ? 'ڈیزائن کی تصاویر اپ لوڈ کریں (زیادہ سے زیادہ 4 تصاویر)' : 'Upload Design Images (Max 4 photos — Gallery / Camera)'}
          <input type="file" accept="image/*" multiple class="input" data-design-input style="padding:8px">
        </label>
        ${images.length ? `
          <div class="design-grid">
            ${images.map((src, idx) => `
              <div class="design-thumb">
                <img src="${esc(src)}" alt="Design ${idx + 1}" onclick="openImagePreview(this.src)">
                <button type="button" class="design-remove" data-rm="${idx}" title="Remove">✕</button>
              </div>
            `).join('')}
          </div>
        ` : `<div class="muted" style="font-size:12px;margin-top:6px">${lang === 'ur' ? 'کوئی تصویر منتخب نہیں کی گئی' : 'No design photos selected yet (optional)'}</div>`}
      </div>
    `;

    const fileInput = boxEl.querySelector('[data-design-input]');
    fileInput.onchange = async ev => {
      const files = Array.from(ev.target.files || []);
      for (const f of files) {
        if (images.length >= 4) {
          alert('Maximum 4 design images allowed per order.');
          break;
        }
        try {
          const dataUrl = await compressDesignImage(f);
          images.push(dataUrl);
        } catch (err) {
          alert(err.message);
        }
      }
      draw();
    };

    boxEl.querySelectorAll('[data-rm]').forEach(btn => {
      btn.onclick = () => {
        images.splice(Number(btn.dataset.rm), 1);
        draw();
      };
    });
  }

  draw();
  return { getImages: () => [...images] };
}

function renderMeasurementsChips(m) {
  const obj = m || {};
  const silaiVal = obj.silai || '';
  return `<div class="measure-grid">
    ${MEASUREMENT_FIELDS.map(f => {
      const val = obj[f.key];
      return `<div class="measure-chip"><span>${esc(lang === 'ur' ? f.ur : f.en)}</span><strong style="${val ? '' : 'color:#94a3b8;font-weight:500'}">${esc(val || '—')}</strong></div>`;
    }).join('')}
    <div class="measure-chip" style="background:#f0fdfa;border-color:#99f6e4"><span>${L('Silai Type', 'سلائی کی قسم')}</span><strong style="color:#0f766e">${esc(trSilai(silaiVal))}</strong></div>
  </div>`;
}

const DEV_FOOTER_HTML = `
  <strong style="color:#a8781f">Developed by AUMIF Developer</strong>
  <div style="display:inline-flex;align-items:center;gap:8px;margin-top:5px;flex-wrap:wrap;justify-content:center">
    <a href="tel:+923076996384" style="display:inline-flex;align-items:center;gap:5px;color:#0f172a;text-decoration:none;font-weight:700;background:#f1f5f9;padding:4px 10px;border-radius:999px;font-size:12px">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#0f172a" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
      +923076996384
    </a>
    <a href="https://wa.me/923076996384" target="_blank" style="display:inline-flex;align-items:center;gap:5px;color:#15803d;text-decoration:none;font-weight:700;background:#dcfce7;padding:4px 10px;border-radius:999px;font-size:12px">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="#16a34a"><path d="M20.52 3.48A11.86 11.86 0 0 0 12.05 0C5.5 0 .16 5.33.16 11.89c0 2.1.55 4.14 1.59 5.95L0 24l6.33-1.66a11.84 11.84 0 0 0 5.71 1.46h.01c6.55 0 11.89-5.34 11.89-11.89 0-3.18-1.24-6.16-3.42-8.43zM12.05 21.8h-.01a9.86 9.86 0 0 1-5.03-1.38l-.36-.21-3.76.99 1-3.66-.24-.38a9.85 9.85 0 0 1-1.51-5.27c0-5.45 4.44-9.89 9.9-9.89 2.64 0 5.13 1.03 7 2.9a9.84 9.84 0 0 1 2.89 7c0 5.45-4.44 9.9-9.88 9.9zm5.42-7.41c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.64.07-.3-.15-1.26-.46-2.39-1.48-.88-.79-1.48-1.76-1.65-2.06-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.07-.15-.67-1.61-.92-2.2-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.07 2.88 1.22 3.08.15.2 2.1 3.21 5.09 4.5.71.31 1.27.49 1.7.63.72.23 1.37.2 1.88.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.41-.07-.12-.27-.2-.57-.35z"/></svg>
      WhatsApp
    </a>
  </div>`;

// ==================== QR MODAL ====================
function showQrModal(orderNo) {
  const order = state.orders.find(o => o.orderNo === orderNo);
  const cust = order ? customerById(order.customerId) : null;
  const trackUrl = getTrackUrl(orderNo);
  const shop = state.shop;
  const total = Number(order?.total || 0);
  const paid = Number(order?.paid || 0);
  const remaining = Math.max(0, total - paid);

  const m = modal(`
    <div id="printSlip">
      <div style="text-align:center;margin-bottom:10px">
        <div style="font-size:32px">${esc(shop.logo_text || '✂')}</div>
        <h2 style="margin:4px 0">${esc(shop.shop_name)}</h2>
        <div class="muted" style="font-size:13px">${esc(shop.address)} · ${esc(shop.phone)} · ${esc(shop.location)}</div>
      </div>
      <div class="qr-box">
        <img src="${qrImageUrl(trackUrl)}" alt="Order QR Code" width="200" height="200">
        <div style="margin-top:10px;font-weight:800;font-size:17px;color:#0f2f2f">${esc(orderNo)}</div>
        <div class="muted" style="font-size:12px;margin-top:4px">Scan QR code to track live suit stitching status from home</div>
      </div>
      ${order ? `
        <div class="formgrid" style="font-size:13px;background:#f8fafc;padding:12px;border-radius:12px;border:1px solid #e2e8f0">
          <div><strong>Customer:</strong> ${esc(cust?.name || '-')}</div>
          <div><strong>Mobile:</strong> ${esc(cust?.phone || '-')}</div>
          <div><strong>Garment:</strong> ${esc(order.item)} × ${Number(order.qty || 1)}</div>
          <div><strong>Delivery:</strong> ${esc(order.delivery || 'TBD')}</div>
          <div><strong>Booked By:</strong> ${esc(order.bookedByWorker || 'Admin')}</div>
          <div><strong>Status:</strong> ${esc(order.status)}</div>
          <div><strong>Total / Paid:</strong> ${money(total)} / ${money(paid)}</div>
          <div><strong>Remaining:</strong> ${money(remaining)}</div>
        </div>
      ` : ''}
      <div style="text-align:center;font-size:12px;color:#475569;margin-top:14px;padding-top:10px;border-top:1px solid #e4e8f0;display:grid;justify-items:center">
        ${DEV_FOOTER_HTML}
      </div>
    </div>
    <div class="toolbar">
      <a class="primary" href="${esc(trackUrl)}" target="_blank" style="text-decoration:none">Open Live Tracking Page</a>
      <button class="secondary" id="printQrBtn">Print Slip</button>
      ${cust?.phone ? `<button class="secondary" id="waQrBtn">Send on WhatsApp</button>` : ''}
      <button class="input" style="width:auto" onclick="this.closest('.modal').remove()">Close</button>
    </div>
  `);

  m.querySelector('#printQrBtn').onclick = () => {
    const w = window.open('', '_blank', 'width=460,height=700');
    w.document.write(`<html><head><title>${esc(orderNo)}</title><style>body{font-family:Segoe UI,Arial,sans-serif;padding:16px}.qr-box{text-align:center;margin:12px 0}.formgrid{display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:13px}</style></head><body>${m.querySelector('#printSlip').innerHTML}<script>window.onload=()=>window.print()</script></body></html>`);
    w.document.close();
  };

  const waBtn = m.querySelector('#waQrBtn');
  if (waBtn && cust) {
    waBtn.onclick = () => {
      let phone = String(cust.phone || '').replace(/[^0-9]/g, '');
      if (phone.startsWith('0')) phone = '92' + phone.slice(1);
      const msg = `Assalam-o-Alaikum ${cust.name}, your order ${orderNo} at ${shop.shop_name} has been booked! Track live status here: ${trackUrl}`;
      window.open('https://wa.me/' + phone + '?text=' + encodeURIComponent(msg), '_blank');
    };
  }
}

// ==================== LANDING PORTAL ====================
function renderLanding() {
  document.body.classList.remove('rtl');
  const s = state.shop;
  document.querySelector('#root').innerHTML = `
    <div class="portal-wrap">
      <div class="portal-inner">
        <div class="hero-shop">
          <div class="hero-brand">
            <div class="hero-logo">${esc(s.logo_text || '✂')}</div>
            <div>
              <h1>${esc(s.shop_name)}</h1>
              <p>${esc(s.tagline || 'Bespoke Tailoring & Live Order Tracking')}</p>
            </div>
          </div>
          <div class="hero-details">
            <div>📞 <strong>Mobile:</strong> ${esc(s.phone)}</div>
            <div>📍 <strong>Address:</strong> ${esc(s.address)}</div>
            <div>🗺 <strong>Location:</strong> ${esc(s.location)}</div>
          </div>
        </div>

        <div class="portal-grid">
          <div class="portal-card">
            <div>
              <h2>🔐 Admin Portal Access</h2>
              <p class="muted">Complete control over customers, orders, worker tracking, khata payments, expenses, and tailor shop details.</p>
              <form id="adminLoginForm" class="portal-form">
                <label>Username
                  <input class="input" name="username" value="admin" required placeholder="Enter admin username">
                </label>
                <label>Password
                  <input class="input" name="password" type="password" required placeholder="Enter password">
                </label>
                <div id="loginErr" class="portal-error hidden"></div>
                <button class="primary" type="submit">Login to Admin Portal</button>
              </form>
            </div>
            <p class="muted" style="margin:14px 0 0;font-size:12px">Default login: <strong>admin</strong> / <strong>admin123</strong></p>
          </div>

          <div class="portal-card">
            <div>
              <h2>⚒ Worker Portal Access</h2>
              <p class="muted">Fast order booking, old customer measurement lookup, English/Urdu measurement form, QR slip generation, and step-by-step work progress.</p>
              <ul class="feature-list">
                <li>✔ Search old customer & auto-load measurements</li>
                <li>✔ English / Urdu Measurement Form (Lambai, Teera, Chest, Waist, Hip, Shoulder, Sleeve, Collar, Shalwar)</li>
                <li>✔ Instant Customer QR Tracking Slip</li>
                <li>✔ Step-by-step buttons: Start → Cutting → Stitching → Press → Ready for Collect</li>
              </ul>
            </div>
            <button class="primary" id="enterWorkerBtn" style="width:100%;padding:14px">Open Worker Panel →</button>
          </div>
        </div>
      </div>

      <footer class="watermark-bar" style="display:grid;justify-items:center">
        ${DEV_FOOTER_HTML}
      </footer>
    </div>
  `;

  document.querySelector('#adminLoginForm').onsubmit = async e => {
    e.preventDefault();
    const errBox = document.querySelector('#loginErr');
    errBox.classList.add('hidden');
    const fd = Object.fromEntries(new FormData(e.target));
    try {
      await apiPost('admin_login', fd);
      try { localStorage.setItem(OFFLINE_AUTH_KEY, JSON.stringify({ username: fd.username, loggedIn: true })); } catch (_) {}
      await syncOfflineQueue(false);
      await refreshData();
      syncTrackersFromState();
      mode = 'admin';
      adminPage = 'dashboard';
      renderApp();
    } catch (err) {
      if (!err.isHttpError && fd.username === 'admin' && fd.password === 'admin123') {
        isOffline = true;
        loadStateCache();
        state.auth = { loggedIn: true, role: 'admin', username: 'admin', fullName: 'Shop Admin (Offline)' };
        syncTrackersFromState();
        mode = 'admin';
        adminPage = 'dashboard';
        renderApp();
        showToast('Offline Admin Mode', 'Logged in offline. All changes will auto-sync to MySQL when online.', true);
        return;
      }
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  };

  document.querySelector('#enterWorkerBtn').onclick = async () => {
    await refreshData();
    syncTrackersFromState();
    mode = 'worker';
    workerTab = 'desk';
    renderApp();
  };
}

function bindMobileDrawer() {
  const aside = document.querySelector('aside');
  const backdrop = document.querySelector('#drawerBackdrop');
  const openBtn = document.querySelector('#mobileMenuBtn');
  const closeBtn = document.querySelector('#drawerCloseBtn');
  const close = () => {
    if (aside) aside.classList.remove('open');
    if (backdrop) backdrop.classList.remove('open');
  };
  const open = () => {
    if (aside) aside.classList.add('open');
    if (backdrop) backdrop.classList.add('open');
  };
  if (openBtn) openBtn.onclick = open;
  if (closeBtn) closeBtn.onclick = close;
  if (backdrop) backdrop.onclick = close;
  document.querySelectorAll('aside .nav').forEach(b => b.addEventListener('click', close));
}

// ==================== WORKER PORTAL ====================
function renderWorkerShell() {
  document.body.classList.remove('rtl');
  document.documentElement.lang = lang;
  const s = state.shop;

  document.querySelector('#root').innerHTML = `
    <div class="mobile-topbar">
      <button class="mobile-menu-btn" id="mobileMenuBtn" aria-label="Menu">☰</button>
      <div class="mobile-title">${esc(s.shop_name)} · ${L('Worker', 'ورکر')}</div>
      <button class="mobile-menu-btn" id="mobileLangQuick" style="font-size:13px">${lang === 'en' ? 'اردو' : 'EN'}</button>
    </div>
    <div class="drawer-backdrop" id="drawerBackdrop"></div>
    <div class="app">
      <aside>
        <div class="brand-row">
          <div class="brand">${esc(s.logo_text || '✂')} <span>${esc(s.shop_name)}</span></div>
          <button class="drawer-close" id="drawerCloseBtn">✕</button>
        </div>
        <div class="role-tag">${L('Worker Portal', 'ورکر پورٹل')}</div>
        <nav>
          <button class="nav ${workerTab === 'desk' ? 'active' : ''}" data-wtab="desk"><span>${t('workerDesk')}</span></button>
          <button class="nav ${workerTab === 'orders' ? 'active' : ''}" data-wtab="orders"><span>${t('workerOrders')} (${state.orders.filter(o => o.status !== 'Pending Admin').length})</span></button>
        </nav>
        <div class="sidefoot">
          <span>${getConnectionBadgeText()}</span>
          <div class="sidefoot-row">
            ${getSyncQueue().length ? `<button id="workerSyncBtn">Sync Now</button>` : ''}
            <button id="toggleLangBtn">${lang === 'en' ? 'اردو' : 'English'}</button>
            <button id="backPortalBtn">${t('backPortal')}</button>
          </div>
        </div>
      </aside>
      <main>
        <header>
          <div>
            <h1>${workerTab === 'desk' ? t('workerDesk') : t('workerOrders')}</h1>
            <p>${esc(s.shop_name)} · ${esc(s.phone)}</p>
          </div>
          <div class="lang-switch">
            <button class="${lang === 'en' ? 'active' : ''}" id="topEn">English</button>
            <button class="${lang === 'ur' ? 'active' : ''}" id="topUr">اردو</button>
          </div>
        </header>
        <div id="workerContent"></div>
        <footer class="app-footer" style="display:grid;justify-items:center">${DEV_FOOTER_HTML}</footer>
      </main>
    </div>
  `;

  document.querySelectorAll('[data-wtab]').forEach(btn => {
    btn.onclick = async () => {
      workerTab = btn.dataset.wtab;
      await refreshData();
      renderWorkerShell();
    };
  });

  const wSyncBtn = document.querySelector('#workerSyncBtn');
  if (wSyncBtn) wSyncBtn.onclick = () => syncOfflineQueue(true);
  document.querySelector('#toggleLangBtn').onclick = () => { lang = lang === 'en' ? 'ur' : 'en'; renderWorkerShell(); };
  const mobLang = document.querySelector('#mobileLangQuick');
  if (mobLang) mobLang.onclick = () => { lang = lang === 'en' ? 'ur' : 'en'; renderWorkerShell(); };
  document.querySelector('#topEn').onclick = () => { lang = 'en'; renderWorkerShell(); };
  document.querySelector('#topUr').onclick = () => { lang = 'ur'; renderWorkerShell(); };
  document.querySelector('#backPortalBtn').onclick = () => { mode = 'landing'; renderLanding(); };
  bindMobileDrawer();

  if (workerTab === 'desk') renderWorkerDesk();
  else renderWorkerOrdersList();
}

function renderWorkerDesk() {
  const container = document.querySelector('#workerContent');
  const mData = selectedCustomerObj?.measurements || {};

  container.innerHTML = `
    <div class="panel" style="margin-top:0">
      <h2>${lang === 'ur' ? 'پرانا کسٹمر تلاش کریں' : 'Fetch Old Customer Data'}</h2>
      <div class="toolbar">
        <input class="input" id="oldCustSearch" placeholder="${t('search')}">
        <button class="secondary" id="newCustResetBtn">+ ${lang === 'ur' ? 'نیا کسٹمر فارم' : 'Add New Customer'}</button>
      </div>
      <div id="oldCustHits" class="search-results"></div>
    </div>

    <div class="panel">
      <div class="form-header">
        <div>
          <h2 style="margin:0">${selectedCustomerObj ? (lang === 'ur' ? 'پرانے کسٹمر کا نیا آرڈر' : 'New Order for Existing Customer') : (lang === 'ur' ? 'نیا کسٹمر اور ناپ فارم' : 'New Customer & Measurement Form')}</h2>
          <p class="muted" style="margin:4px 0 0;font-size:13px">${lang === 'ur' ? 'فارم بھرنے کے بعد خودکار QR کوڈ بن جائے گا' : 'Submitting saves to Admin & generates a live tracking QR code'}</p>
        </div>
        <div class="lang-switch">
          <button type="button" class="${lang === 'en' ? 'active' : ''}" id="formEn">English</button>
          <button type="button" class="${lang === 'ur' ? 'active' : ''}" id="formUr">اردو</button>
        </div>
      </div>

      ${selectedCustomerObj ? `
        <div class="selected-banner">
          <span>✔ Loaded Old Customer: ${esc(selectedCustomerObj.name)} (${esc(selectedCustomerObj.phone)})</span>
          <button type="button" class="secondary" id="clearSelectedBtn">Switch to New Customer</button>
        </div>
      ` : ''}

      <form id="workerOrderForm">
        <h3>${lang === 'ur' ? 'ورکر اور کسٹمر کی تفصیل' : 'Worker & Customer Details'}</h3>
        <div class="formgrid3">
          <label>${t('workerName')} *
            <input class="input" name="workerName" required placeholder="${lang === 'ur' ? 'مثلاً علی، احمد' : 'e.g. Ali, Bilal'}">
          </label>
          <label>${t('customerName')} *
            <input class="input" name="customerName" required value="${esc(selectedCustomerObj?.name || '')}" placeholder="${lang === 'ur' ? 'کسٹمر کا نام' : 'Full name'}">
          </label>
          <label>${t('phone')} *
            <input class="input" name="phone" required value="${esc(selectedCustomerObj?.phone || '')}" placeholder="03XXXXXXXXX">
          </label>
        </div>

        <h3>${t('measurementsTitle')}</h3>
        <div class="formgrid3">
          ${MEASUREMENT_FIELDS.map(f => `
            <label>${esc(lang === 'ur' ? f.ur : f.en)}
              <input class="input" name="m_${f.key}" value="${esc(mData[f.key] || '')}" placeholder="${esc(lang === 'ur' ? f.en : f.ur)}">
            </label>
          `).join('')}
          <label>${lang === 'ur' ? 'سلائی کی قسم (Single / Double)' : 'Silai Type (Single / Double)'}
            <select class="input" name="m_silai">${silaiSelectOptions(mData.silai || 'Single Silai')}</select>
          </label>
        </div>

        <h3>${t('paymentTitle')} <small class="muted" style="font-weight:500">(${lang === 'ur' ? 'اگر پیمنٹ خالی چھوڑیں تو ایڈمن کو الرٹ چلا جائے گا' : 'Optional — leave empty to send Payment Alert to Admin'})</small></h3>
        <div class="formgrid3">
          <label>${t('item')} *
            <select class="input" name="item" id="workerGarmentSelect" required>
              ${garmentSelectOptions('Shalwar Kameez')}
            </select>
            <input class="input hidden" name="itemCustom" id="workerGarmentCustom" placeholder="${lang === 'ur' ? 'لباس کا نام لکھیں' : 'Enter custom garment name'}" style="margin-top:6px">
          </label>
          <label>${t('qty')}
            <input class="input" type="number" name="qty" min="1" value="1">
          </label>
          <label>${t('delivery')}
            <input class="input" type="date" name="delivery">
          </label>
          <label>${t('total')}
            <input class="input" type="number" name="total" min="0" placeholder="${lang === 'ur' ? 'خالی چھوڑیں = ایڈمن کو الرٹ' : 'Leave blank to alert Admin'}">
          </label>
          <label>${t('advance')}
            <input class="input" type="number" name="advance" min="0" value="0">
          </label>
          <label>${t('notes')}
            <input class="input" name="notes" value="${esc(selectedCustomerObj?.notes || '')}" placeholder="${lang === 'ur' ? 'کف، بین، پاکٹ وغیرہ' : 'Cuff, Ban, Pocket style...'}">
          </label>
        </div>

        <h3>${lang === 'ur' ? 'ڈیزائن کی تصاویر (اختیاری)' : 'Design Images (Optional)'}</h3>
        <div id="workerDesignUploader"></div>

        <div class="toolbar" style="margin-top:20px;justify-content:flex-end">
          <button type="submit" class="primary" style="padding:14px 24px;font-size:15px">${t('submitOrderQR')}</button>
        </div>
      </form>
    </div>
  `;

  document.querySelector('#formEn').onclick = () => { lang = 'en'; renderWorkerShell(); };
  document.querySelector('#formUr').onclick = () => { lang = 'ur'; renderWorkerShell(); };

  const searchInput = document.querySelector('#oldCustSearch');
  const hitsBox = document.querySelector('#oldCustHits');

  function renderHits(q) {
    const query = (q || '').trim().toLowerCase();
    if (!query) {
      hitsBox.innerHTML = state.customers.length
        ? `<div class="muted" style="font-size:13px">${lang === 'ur' ? 'اوپر نام یا موبائل نمبر لکھ کر پرانے کسٹمر کا ناپ نکالیں۔' : `Type a name or phone to search ${state.customers.length} saved customer(s), or fill the new customer form below.`}</div>`
        : '';
      return;
    }
    const matches = state.customers.filter(c => (`${c.name} ${c.phone}`).toLowerCase().includes(query)).slice(0, 6);
    if (!matches.length) {
      hitsBox.innerHTML = `<div class="muted" style="font-size:13px">No old customer found for "<strong>${esc(q)}</strong>" — fill the New Customer form below to add them!</div>`;
      return;
    }
    hitsBox.innerHTML = matches.map(c => `
      <div class="customer-hit" data-cid="${Number(c.id)}">
        <div>
          <strong>${esc(c.name)}</strong> · ${esc(c.phone)}
          <div class="muted" style="font-size:12px">Saved measurements available — click to auto-fill</div>
        </div>
        <button type="button" class="primary" style="padding:7px 12px;font-size:12px">Fetch Data</button>
      </div>
    `).join('');

    hitsBox.querySelectorAll('.customer-hit').forEach(el => {
      el.onclick = () => {
        const cid = Number(el.dataset.cid);
        selectedCustomerId = cid;
        selectedCustomerObj = customerById(cid);
        renderWorkerDesk();
      };
    });
  }

  searchInput.oninput = e => renderHits(e.target.value);
  renderHits('');

  document.querySelector('#newCustResetBtn').onclick = () => {
    selectedCustomerId = null;
    selectedCustomerObj = null;
    renderWorkerDesk();
  };

  const clearBtn = document.querySelector('#clearSelectedBtn');
  if (clearBtn) {
    clearBtn.onclick = () => {
      selectedCustomerId = null;
      selectedCustomerObj = null;
      renderWorkerDesk();
    };
  }

  const workerUploader = createDesignUploader(document.querySelector('#workerDesignUploader'), []);

  const garmentSel = document.querySelector('#workerGarmentSelect');
  const garmentCustom = document.querySelector('#workerGarmentCustom');
  garmentSel.onchange = () => {
    const isOther = garmentSel.value === 'Other';
    garmentCustom.classList.toggle('hidden', !isOther);
    garmentCustom.required = isOther;
  };

  document.querySelector('#workerOrderForm').onsubmit = async e => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    const finalItem = fd.item === 'Other' ? (fd.itemCustom || 'Custom Garment').trim() : fd.item;
    const measurements = { silai: fd.m_silai || 'Single Silai' };
    MEASUREMENT_FIELDS.forEach(f => { measurements[f.key] = fd['m_' + f.key] || ''; });

    try {
      const res = await offlineSafePost('worker_book_order', {
        workerName: fd.workerName,
        customerId: selectedCustomerId || 0,
        customerName: fd.customerName,
        phone: fd.phone,
        item: finalItem,
        qty: Number(fd.qty || 1),
        total: Number(fd.total || 0),
        advance: Number(fd.advance || 0),
        delivery: fd.delivery,
        notes: fd.notes,
        measurements,
        designImages: workerUploader.getImages()
      });
      selectedCustomerId = null;
      selectedCustomerObj = null;
      if (!res.offlineQueued) await refreshData();
      syncTrackersFromState();
      renderWorkerShell();
      if (res.pendingAdmin) {
        modal(`
          <h2>🔔 Sent to Admin for Payment Approval</h2>
          <p>Order <strong>${esc(res.orderNo)}</strong> measurements and customer details have been saved and sent as an <strong>Alert to Admin</strong>.</p>
          <p class="muted">Admin will review the complete form, enter Total Payment, Advance & Delivery Date, and approve the order.</p>
          <div class="toolbar">
            <button class="primary" onclick="this.closest('.modal').remove()">OK</button>
          </div>
        `);
      } else {
        showQrModal(res.orderNo);
      }
    } catch (err) {
      alert('Error: ' + err.message);
    }
  };
}

let workerOrdersFilter = 'pending'; // 'pending' | 'started' | 'ready' | 'all'

function renderWorkerOrdersList() {
  const container = document.querySelector('#workerContent');
  const activeOrders = state.orders.filter(o => o.status !== 'Pending Admin');
  const pendingCount = activeOrders.filter(o => o.status === 'Booked').length;
  const startedCount = activeOrders.filter(o => ['Start', 'Cutting', 'Stitching', 'Press'].includes(o.status)).length;
  const readyCount = activeOrders.filter(o => ['Ready for Collect', 'Ready'].includes(o.status)).length;

  container.innerHTML = `
    <div class="panel" style="margin-top:0">
      <div class="toolbar" style="justify-content:space-between;align-items:center">
        <div class="lang-switch" style="flex-wrap:wrap">
          <button type="button" class="${workerOrdersFilter === 'pending' ? 'active' : ''}" data-wof="pending">
            ${lang === 'ur' ? `پینڈنگ / شروع نہیں ہوئے (${pendingCount})` : `Pending / Not Started (${pendingCount})`}
          </button>
          <button type="button" class="${workerOrdersFilter === 'started' ? 'active' : ''}" data-wof="started">
            ${lang === 'ur' ? `شروع ہو چکے / جاری (${startedCount})` : `Started / In Progress (${startedCount})`}
          </button>
          <button type="button" class="${workerOrdersFilter === 'ready' ? 'active' : ''}" data-wof="ready">
            ${lang === 'ur' ? `تیار برائے وصولی (${readyCount})` : `Ready for Collect (${readyCount})`}
          </button>
          <button type="button" class="${workerOrdersFilter === 'all' ? 'active' : ''}" data-wof="all">
            ${lang === 'ur' ? `تمام آرڈرز (${activeOrders.length})` : `All Orders (${activeOrders.length})`}
          </button>
        </div>
        <input class="input" id="orderCardSearch" placeholder="Search customer name, mobile, order no...">
      </div>
      <div id="orderCardsGrid" class="order-cards"></div>
    </div>
  `;

  container.querySelectorAll('[data-wof]').forEach(btn => {
    btn.onclick = () => {
      workerOrdersFilter = btn.dataset.wof;
      renderWorkerOrdersList();
    };
  });

  function drawCards(q = '') {
    const query = (q || '').trim().toLowerCase();
    const list = activeOrders.filter(o => {
      if (workerOrdersFilter === 'pending' && o.status !== 'Booked') return false;
      if (workerOrdersFilter === 'started' && !['Start', 'Cutting', 'Stitching', 'Press'].includes(o.status)) return false;
      if (workerOrdersFilter === 'ready' && !['Ready for Collect', 'Ready'].includes(o.status)) return false;
      const c = customerById(o.customerId) || {};
      return (`${o.orderNo} ${c.name || ''} ${c.phone || ''} ${o.item || ''} ${o.status || ''}`).toLowerCase().includes(query);
    });
    const grid = document.querySelector('#orderCardsGrid');
    if (!list.length) {
      grid.innerHTML = `<div class="empty">${t('noData')}</div>`;
      return;
    }
    grid.innerHTML = list.map(o => {
      const c = customerById(o.customerId) || {};
      return `
        <div class="order-card" data-oid="${Number(o.id)}">
          <div class="order-card-top">
            <div>
              <h3>${esc(c.name || L('Customer', 'کسٹمر'))}</h3>
              <div class="muted" style="font-size:12px">${esc(c.phone || '-')} · <strong>${esc(o.orderNo)}</strong></div>
            </div>
            <span class="${statusPillClass(o.status)}">${esc(trStatus(o.status))}</span>
          </div>
          <div class="order-card-meta">
            <div>${L('Garment', 'لباس')}: <strong>${esc(trGarment(o.item))}</strong> × ${Number(o.qty || 1)}</div>
            <div>${L('Delivery', 'ڈیلیوری')}: <strong>${esc(o.delivery || L('TBD', 'طے ہونا باقی'))}</strong></div>
            <div>${L('Naap Taken By', 'ناپ لینے والا')}: <strong>${esc(o.bookedByWorker || L('Admin', 'ایڈمن'))}</strong></div>
            <div>${L('Work Started By', 'کام شروع کرنے والا')}: <strong>${esc(o.assignedWorker || L('Not started yet', 'ابھی شروع نہیں ہوا'))}</strong></div>
            ${Array.isArray(o.designImages) && o.designImages.length ? `<div style="color:#0f766e;font-weight:700">${L('Design Photos', 'ڈیزائن تصاویر')}: ${o.designImages.length}</div>` : ''}
          </div>
          <div style="font-size:12px;color:#0f766e;font-weight:700;padding-top:6px;border-top:1px solid #edf1f4">
            ${L('Click card to start / update steps →', 'کام شروع / اپڈیٹ کرنے کے لیے کلک کریں →')}
          </div>
        </div>
      `;
    }).join('');

    grid.querySelectorAll('.order-card').forEach(card => {
      card.onclick = () => openWorkerOrderModal(Number(card.dataset.oid));
    });
  }

  document.querySelector('#orderCardSearch').oninput = e => drawCards(e.target.value);
  drawCards('');
}

function openWorkerOrderModal(orderId, savedMessage = '') {
  const order = state.orders.find(o => Number(o.id) === Number(orderId));
  if (!order) return;
  const cust = customerById(order.customerId) || {};
  const stageIdxMap = { Booked: -1, Start: 0, Cutting: 1, Stitching: 2, Press: 3, 'Ready for Collect': 4, Ready: 4, Delivered: 5 };
  const currentIdx = stageIdxMap[order.status] ?? -1;

  const m = modal(`
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap">
      <div>
        <h2 style="margin:0">${esc(cust.name || L('Customer', 'کسٹمر'))} · ${esc(order.orderNo)}</h2>
        <div class="muted" style="font-size:13px">${esc(cust.phone || '-')} · ${esc(trGarment(order.item))} × ${Number(order.qty || 1)} · ${L('Delivery', 'ڈیلیوری')}: ${esc(order.delivery || L('TBD', 'طے ہونا باقی'))}</div>
      </div>
      <span class="${statusPillClass(order.status)}">${esc(trStatus(order.status))}</span>
    </div>

    ${savedMessage ? `<div class="selected-banner" style="margin-top:12px"><span>${esc(savedMessage)}</span></div>` : ''}

    <h3>${L('Measurements', 'ناپ کی تفصیل')}</h3>
    ${renderMeasurementsChips(order.measurements)}
    ${Array.isArray(order.designImages) && order.designImages.length ? `<h3>${L('Design Reference Images (Tap to Zoom)', 'ڈیزائن تصاویر (بڑی دیکھنے کے لیے کلک کریں)')}</h3>${renderDesignGallery(order.designImages)}` : ''}
    ${order.notes ? `<p style="font-size:13px"><strong>${L('Notes', 'نوٹس')}:</strong> ${esc(order.notes)}</p>` : ''}

    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:10px 14px;margin-top:12px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;font-size:13px">
      <div><strong>${L('Naap Taken By', 'ناپ لینے والا')}:</strong> <span style="color:#0f766e;font-weight:700">${esc(order.bookedByWorker || L('Admin', 'ایڈمن'))}</span> <small class="muted">(${L('Read-only', 'تبدیل نہیں ہو سکتا')})</small></div>
      <div><strong>${L('Work Started By', 'کام شروع کرنے والا')}:</strong> <span style="color:#0f2f2f;font-weight:700">${esc(order.assignedWorker || L('Not started yet', 'ابھی شروع نہیں ہوا'))}</span></div>
    </div>

    <div style="background:#f0fdfa;border:1px solid #99f6e4;border-radius:14px;padding:14px;margin-top:14px">
      <label style="display:grid;gap:6px;font-size:13px;font-weight:700;color:#0f2f2f">
        ${L('Worker Name (Enter your name to Start / Update)', 'کام شروع کرنے والے ورکر کا نام (اپنا نام لکھ کر شروع کریں)')} *
        <input class="input" id="stepWorkerName" value="${esc(order.assignedWorker || '')}" placeholder="${L('Enter your name (e.g. Bilal, Usman)', 'اپنا نام لکھیں (مثلاً بلال، عثمان)')}">
      </label>

      <h3 style="margin:14px 0 6px">${L('Step-by-Step Progress (Click step button)', 'مرحلہ وار کام (بٹن پر کلک کریں)')}</h3>
      <div class="stage-bar">
        ${WORK_STAGES.map((st, idx) => {
          const cls = currentIdx === idx ? 'active' : (currentIdx > idx ? 'done' : '');
          return `<button type="button" class="stage-btn ${cls}" data-stage="${st.key}">
            <span>${lang === 'ur' ? st.ur : st.en}</span>
            <small style="opacity:.85">${lang === 'ur' ? st.en : st.ur}</small>
          </button>`;
        }).join('')}
      </div>

      <label style="display:grid;gap:5px;font-size:12px;font-weight:600;color:#334155;margin-top:8px">
        ${L('Optional Customer-Visible Note (Shown on QR Tracking)', 'کسٹمر کے لیے پیغام (اختیاری — QR ٹریکنگ پر نظر آئے گا)')}
        <input class="input" id="stepPublicComment" value="${esc(order.publicComment || '')}" placeholder="${L('e.g. Stitching almost complete, ready by evening', 'مثلاً سلائی تقریباً مکمل ہے، شام تک تیار ہو جائے گا')}">
      </label>
    </div>

    ${Array.isArray(order.stageHistory) && order.stageHistory.length ? `
      <h3>${L('Activity Log', 'کام کی ہسٹری')}</h3>
      <div style="font-size:12px;color:#475569;display:grid;gap:4px">
        ${order.stageHistory.map(h => `<div>• <strong>${esc(trStatus(h.stage))}</strong> — <strong>${esc(h.worker)}</strong> (${esc(h.time)})</div>`).join('')}
      </div>
    ` : ''}

    <div class="toolbar">
      <button class="secondary" id="modalQrBtn">${L('Show QR Code', 'QR کوڈ دیکھیں')}</button>
      <a class="secondary" href="${esc(getTrackUrl(order.orderNo))}" target="_blank" style="text-decoration:none">${L('Open Live Tracking', 'لائیو ٹریکنگ کھولیں')}</a>
      <button class="input" style="width:auto" onclick="this.closest('.modal').remove()">${L('Close', 'بند کریں')}</button>
    </div>
  `);

  m.querySelector('#modalQrBtn').onclick = () => showQrModal(order.orderNo);

  const stageBtns = m.querySelectorAll('.stage-btn');
  stageBtns.forEach(btn => {
    btn.onclick = async () => {
      const workerName = m.querySelector('#stepWorkerName').value.trim();
      const publicComment = m.querySelector('#stepPublicComment').value.trim();
      const targetStage = btn.dataset.stage;
      if (!workerName) {
        alert('Please enter your Worker Name first!');
        m.querySelector('#stepWorkerName').focus();
        return;
      }
      stageBtns.forEach(b => { b.disabled = true; });
      try {
        const res = await offlineSafePost('worker_update_stage', {
          id: Number(order.id),
          orderNo: order.orderNo,
          workerName,
          stage: targetStage,
          publicComment
        });
        if (!res.offlineQueued) await refreshData();
        syncTrackersFromState();
        m.remove();
        renderWorkerOrdersList();
        openWorkerOrderModal(order.id, `Status updated to "${targetStage}" by ${workerName}${res.offlineQueued ? ' (Saved Offline — will auto-sync)' : ' — Live on Admin & QR Tracking!'}`);
      } catch (err) {
        stageBtns.forEach(b => { b.disabled = false; });
        alert('Error: ' + err.message);
      }
    };
  });
}

// ==================== ADMIN PORTAL ====================
function renderAdminShell() {
  document.body.classList.remove('rtl');
  document.documentElement.lang = lang;
  const s = state.shop;
  const pendingCount = state.orders.filter(o => o.status === 'Pending Admin').length;

  document.querySelector('#root').innerHTML = `
    <div class="mobile-topbar">
      <button class="mobile-menu-btn" id="mobileMenuBtn" aria-label="Menu">☰</button>
      <div class="mobile-title">${esc(s.shop_name)} · ${L('Admin', 'ایڈمن')} ${pendingCount ? `🔔${pendingCount}` : ''}</div>
      <button class="mobile-menu-btn" id="mobileNewOrderQuick" style="font-size:13px">${L('+ Order', '+ نیا آرڈر')}</button>
    </div>
    <div class="drawer-backdrop" id="drawerBackdrop"></div>
    <div class="app">
      <aside>
        <div class="brand-row">
          <div class="brand">${esc(s.logo_text || '✂')} <span>${esc(s.shop_name)}</span></div>
          <button class="drawer-close" id="drawerCloseBtn">✕</button>
        </div>
        <div class="role-tag">${L('Admin', 'ایڈمن')}: ${esc(state.auth.fullName || 'Admin')}</div>
        <nav>
          <button class="nav ${adminPage === 'dashboard' ? 'active' : ''}" data-apage="dashboard"><span>${t('dashboard')}</span></button>
          <button class="nav ${adminPage === 'alerts' ? 'active' : ''}" data-apage="alerts">🔔 <span>${t('alerts')} ${pendingCount ? `(${pendingCount})` : ''}</span></button>
          <button class="nav ${adminPage === 'customers' ? 'active' : ''}" data-apage="customers"><span>${t('customers')}</span></button>
          <button class="nav ${adminPage === 'orders' ? 'active' : ''}" data-apage="orders"><span>${t('orders')}</span></button>
          <button class="nav ${adminPage === 'payments' ? 'active' : ''}" data-apage="payments"><span>${t('payments')}</span></button>
          <button class="nav ${adminPage === 'expenses' ? 'active' : ''}" data-apage="expenses"><span>${t('expenses')}</span></button>
          <button class="nav ${adminPage === 'reports' ? 'active' : ''}" data-apage="reports"><span>${t('reports')}</span></button>
          <button class="nav ${adminPage === 'settings' ? 'active' : ''}" data-apage="settings"><span>${t('settings')}</span></button>
          <button class="nav" id="adminToWorkerBtn"><span>${L('Worker View', 'ورکر پینل')}</span></button>
        </nav>
        <div class="sidefoot">
          <span>${getConnectionBadgeText()}</span>
          <div class="sidefoot-row">
            ${getSyncQueue().length ? `<button id="adminSyncBtn">${L('Sync Now', 'ابھی سنک کریں')}</button>` : ''}
            <button id="adminSoundBtn">${soundEnabled ? L('Sound On', 'آواز آن') : L('Muted', 'آواز بند')}</button>
            <button id="adminLangBtn">${lang === 'en' ? 'اردو' : 'English'}</button>
            <button id="adminLogoutBtn">${t('logout')}</button>
          </div>
        </div>
      </aside>
      <main>
        <header>
          <div>
            <h1>${t(adminPage)}</h1>
            <p>${t('subtitle')}</p>
          </div>
          <button class="primary" id="adminNewOrderBtn">${L('+ New Order', '+ نیا آرڈر')}</button>
        </header>
        <div id="adminContent"></div>
        <footer class="app-footer" style="display:grid;justify-items:center">${DEV_FOOTER_HTML}</footer>
      </main>
    </div>
  `;

  document.querySelectorAll('[data-apage]').forEach(btn => {
    btn.onclick = async () => {
      adminPage = btn.dataset.apage;
      await refreshData();
      renderAdminShell();
    };
  });

  const aSyncBtn = document.querySelector('#adminSyncBtn');
  if (aSyncBtn) aSyncBtn.onclick = () => syncOfflineQueue(true);
  document.querySelector('#adminSoundBtn').onclick = () => {
    soundEnabled = !soundEnabled;
    if (soundEnabled) playAlertSound('alert');
    renderAdminShell();
  };
  document.querySelector('#adminLangBtn').onclick = () => { lang = lang === 'en' ? 'ur' : 'en'; renderAdminShell(); };
  document.querySelector('#adminToWorkerBtn').onclick = () => { mode = 'worker'; workerTab = 'desk'; renderWorkerShell(); };
  document.querySelector('#adminLogoutBtn').onclick = async () => {
    await apiPost('logout');
    state.auth = { loggedIn: false };
    mode = 'landing';
    renderLanding();
  };
  document.querySelector('#adminNewOrderBtn').onclick = () => openAdminNewOrderModal();
  const mobOrderBtn = document.querySelector('#mobileNewOrderQuick');
  if (mobOrderBtn) mobOrderBtn.onclick = () => openAdminNewOrderModal();
  bindMobileDrawer();

  renderAdminPage();
}

function sendWhatsAppReminder(orderId) {
  const o = state.orders.find(x => Number(x.id) === Number(orderId));
  if (!o) return;
  const c = customerById(o.customerId);
  if (!c || !c.phone) {
    alert('Customer mobile number is missing.');
    return;
  }
  let phone = String(c.phone).replace(/[^0-9]/g, '');
  if (phone.startsWith('0')) phone = '92' + phone.slice(1);
  const s = state.shop;
  const total = Number(o.total || 0);
  const paid = Number(o.paid || 0);
  const rem = Math.max(0, total - paid);
  const trackUrl = getTrackUrl(o.orderNo);

  const msg =
    `Assalam-o-Alaikum ${c.name},\n` +
    `Khushkhabri! Aap ka suit (${o.item} × ${Number(o.qty || 1)}) — Order #${o.orderNo} bilkul *Ready for Collect* hai.\n` +
    (rem > 0 ? `Baaqiya Raqam (Remaining): Rs. ${rem.toLocaleString()}\n` : `Payment: Complete Paid\n`) +
    `Bara-e-karam apna suit collect kar lein.\n\n` +
    `Shop: ${s.shop_name}\n` +
    `Address: ${s.address}, ${s.location}\n` +
    `Phone: ${s.phone}\n` +
    `Live Status: ${trackUrl}`;

  window.open('https://wa.me/' + phone + '?text=' + encodeURIComponent(msg), '_blank');
}

async function markOrderDelivered(orderId) {
  if (!confirm('Mark this order as Delivered?')) return;
  try {
    const res = await offlineSafePost('update_order', { id: Number(orderId), status: 'Delivered' });
    if (!res.offlineQueued) await refreshData();
    syncTrackersFromState();
    renderAdminShell();
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

function adminOrdersTable(orders, q = '') {
  const query = (q || '').toLowerCase();
  const list = orders.filter(o => {
    const c = customerById(o.customerId) || {};
    return (`${o.orderNo} ${c.name || ''} ${c.phone || ''} ${o.item || ''} ${o.bookedByWorker || ''} ${o.assignedWorker || ''}`).toLowerCase().includes(query);
  });

  return `<div class="tablewrap"><table>
    <thead>
      <tr>
        <th>${L('Order', 'آرڈر')}</th><th>${L('Customer', 'کسٹمر')}</th><th>${L('Garment', 'لباس')}</th><th>${L('Naap Taken By', 'ناپ لینے والا')}</th><th>${L('Work Started By', 'کام کرنے والا')}</th>
        <th>${L('Payment', 'رقم')}</th><th>${L('Delivery', 'ڈیلیوری')}</th><th>${L('Status', 'اسٹیٹس')}</th><th>${L('Actions', 'عمل')}</th>
      </tr>
    </thead>
    <tbody>${
      list.map(o => {
        const c = customerById(o.customerId) || {};
        const bal = Math.max(0, Number(o.total || 0) - Number(o.paid || 0));
        return `<tr>
          <td><strong>${esc(o.orderNo)}</strong></td>
          <td>${esc(c.name || L('Unknown', 'نامعلوم'))}<br><small class="muted">${esc(c.phone || '')}</small></td>
          <td>${esc(trGarment(o.item))} × ${Number(o.qty || 1)}${Array.isArray(o.designImages) && o.designImages.length ? `<br><small style="color:#0f766e;font-weight:700">${o.designImages.length} ${L('design photo(s)', 'ڈیزائن تصویر')}</small>` : ''}</td>
          <td>${esc(o.bookedByWorker || L('Admin', 'ایڈمن'))}</td>
          <td>${esc(o.assignedWorker || '—')}</td>
          <td>${money(o.total)}<br><small class="muted">${L('Paid', 'ادا شدہ')}: ${money(o.paid)} · ${L('Bal', 'بقایا')}: ${money(bal)}</small></td>
          <td>${esc(o.delivery || '-')}</td>
          <td><span class="${statusPillClass(o.status)}">${esc(trStatus(o.status))}</span></td>
          <td class="actions">
            ${['Ready for Collect', 'Ready'].includes(o.status) ? `
              <button style="background:#16a34a;color:#fff" onclick="sendWhatsAppReminder(${Number(o.id)})">${L('WhatsApp Reminder', 'واٹس ایپ یاددہانی')}</button>
              <button style="background:#0f766e;color:#fff" onclick="markOrderDelivered(${Number(o.id)})">${L('Delivered', 'ڈیلیور')}</button>
            ` : ''}
            <button onclick="viewOrderDetail(${Number(o.id)})">${L('Details', 'تفصیل')}</button>
            <button onclick="showQrModal('${esc(o.orderNo)}')">${L('QR', 'کیو آر')}</button>
            <button class="danger" onclick="adminDeleteOrder(${Number(o.id)})">${L('Del', 'حذف')}</button>
          </td>
        </tr>`;
      }).join('') || `<tr><td colspan="9" class="empty">${t('noData')}</td></tr>`
    }</tbody>
  </table></div>`;
}

function renderGarmentDemandSection(orders, title = 'Top Garment / Work Demand') {
  const map = {};
  let totalSuits = 0;
  orders.forEach(o => {
    const key = (o.item || 'Other').trim();
    const qty = Math.max(1, Number(o.qty || 1));
    totalSuits += qty;
    if (!map[key]) {
      map[key] = { name: key, orders: 0, suits: 0, revenue: 0, ready: 0, inProgress: 0 };
    }
    map[key].orders += 1;
    map[key].suits += qty;
    map[key].revenue += Number(o.total || 0);
    if (['Ready for Collect', 'Ready', 'Delivered'].includes(o.status)) map[key].ready += 1;
    else map[key].inProgress += 1;
  });

  const sorted = Object.values(map).sort((a, b) => b.suits - a.suits || b.orders - a.orders);
  if (!sorted.length) {
    return `<div class="panel"><h2>${esc(title)}</h2><div class="empty">${t('noData')}</div></div>`;
  }

  const top = sorted[0];
  const maxSuits = Math.max(1, top.suits);

  return `
    <div class="panel">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px">
        <div>
          <h2 style="margin:0">${esc(title)}</h2>
          <div class="muted" style="font-size:13px;margin-top:3px">${L('Most demanded work', 'سب سے زیادہ ڈیمانڈ')}: <strong style="color:#0f766e">${esc(trGarment(top.name))}</strong> (${top.orders} ${L('orders', 'آرڈرز')} · ${top.suits} ${L('suits', 'سوٹ')} · ${Math.round((top.suits / Math.max(1, totalSuits)) * 100)}%)</div>
        </div>
        <div class="pill ready">${L('Top Work', 'ٹاپ کام')}: ${esc(trGarment(top.name))}</div>
      </div>

      <div style="display:grid;gap:10px;margin-bottom:16px">
        ${sorted.map((g, idx) => {
          const pct = Math.round((g.suits / Math.max(1, totalSuits)) * 100);
          const barW = Math.max(6, Math.round((g.suits / maxSuits) * 100));
          return `
            <div style="border:1px solid #e7edf1;border-radius:12px;padding:10px 14px;background:${idx === 0 ? '#f0fdfa' : '#fff'}">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;margin-bottom:6px">
                <div><strong>#${idx + 1} ${esc(trGarment(g.name))}</strong></div>
                <div class="muted">${g.orders} ${L('order(s)', 'آرڈر')} · <strong>${g.suits} ${L('suit(s)', 'سوٹ')}</strong> (${pct}%) · <strong>${money(g.revenue)}</strong></div>
              </div>
              <div style="height:8px;background:#e2e8f0;border-radius:999px;overflow:hidden">
                <div style="height:100%;width:${barW}%;background:${idx === 0 ? '#0f766e' : '#0284c7'};border-radius:999px"></div>
              </div>
            </div>
          `;
        }).join('')}
      </div>

      <div class="tablewrap"><table>
        <thead>
          <tr><th>${L('Rank', 'درجہ')}</th><th>${L('Garment / Work Type', 'لباس / کام کی قسم')}</th><th>${L('Orders', 'آرڈرز')}</th><th>${L('Total Qty / Suits', 'کل تعداد / سوٹ')}</th><th>${L('Share %', 'حصہ %')}</th><th>${L('In Progress', 'جاری کام')}</th><th>${L('Ready / Done', 'تیار / مکمل')}</th><th>${L('Total Revenue', 'کل آمدن')}</th></tr>
        </thead>
        <tbody>${sorted.map((g, idx) => `<tr>
          <td><strong>#${idx + 1}</strong></td>
          <td><strong>${esc(trGarment(g.name))}</strong></td>
          <td>${g.orders}</td>
          <td>${g.suits}</td>
          <td>${Math.round((g.suits / Math.max(1, totalSuits)) * 100)}%</td>
          <td>${g.inProgress}</td>
          <td>${g.ready}</td>
          <td><strong>${money(g.revenue)}</strong></td>
        </tr>`).join('')}</tbody>
      </table></div>
    </div>
  `;
}

let paymentKhataFilter = 'pending'; // 'pending' | 'paid' | 'all'

function renderAdminPayments(el, o, p) {
  const activeOrders = o.filter(x => x.status !== 'Pending Admin');
  const pendingOrders = activeOrders.filter(x => Math.max(0, Number(x.total || 0) - Number(x.paid || 0)) > 0);
  const paidOrders = activeOrders.filter(x => Math.max(0, Number(x.total || 0) - Number(x.paid || 0)) === 0);

  const totalBilled = activeOrders.reduce((a, x) => a + Number(x.total || 0), 0);
  const totalPaidAll = p.reduce((a, x) => a + Number(x.amount || 0), 0);
  const totalRemainingAll = Math.max(0, totalBilled - totalPaidAll);

  const shownOrders = paymentKhataFilter === 'pending'
    ? pendingOrders
    : (paymentKhataFilter === 'paid' ? paidOrders : activeOrders);

  el.innerHTML = `
    <div class="cards" style="grid-template-columns:repeat(3,minmax(160px,1fr))">
      <div class="card"><div class="label">${L('Total Order Amount', 'آرڈرز کی کل رقم')}</div><div class="value">${money(totalBilled)}</div></div>
      <div class="card"><div class="label">${L('Total Advance / Paid', 'کل ایڈوانس / ادا شدہ')}</div><div class="value" style="color:#0f766e">${money(totalPaidAll)}</div></div>
      <div class="card"><div class="label">${L('Total Remaining Balance', 'کل بقایا رقم')}</div><div class="value" style="color:${totalRemainingAll > 0 ? '#b91c1c' : '#166534'}">${money(totalRemainingAll)}</div></div>
    </div>

    <div class="panel">
      <div class="toolbar" style="justify-content:space-between;align-items:center">
        <h2 style="margin:0">${L('Order-wise Advance & Remaining Khata', 'آرڈر کے حساب سے ایڈوانس اور بقایا کھاتہ')}</h2>
        <button class="primary" id="addPayBtn">${L('+ Add Payment', '+ ادائیگی شامل کریں')}</button>
      </div>
      <div class="toolbar" style="justify-content:space-between;align-items:center">
        <div class="lang-switch">
          <button type="button" class="${paymentKhataFilter === 'pending' ? 'active' : ''}" data-pkf="pending">${L('Pending', 'بقایا')} (${pendingOrders.length})</button>
          <button type="button" class="${paymentKhataFilter === 'paid' ? 'active' : ''}" data-pkf="paid">${L('Paid / Cleared', 'مکمل ادا')} (${paidOrders.length})</button>
          <button type="button" class="${paymentKhataFilter === 'all' ? 'active' : ''}" data-pkf="all">${L('All', 'تمام')} (${activeOrders.length})</button>
        </div>
        <input class="input" id="khataSearchInput" placeholder="${L('Search customer, mobile, order no...', 'کسٹمر، موبائل یا آرڈر نمبر تلاش کریں...')}">
      </div>
      <div class="tablewrap" id="khataTableWrap"></div>
    </div>

    <div class="panel">
      <h2>${L('Payment Transactions History', 'ادائیگیوں کا ریکارڈ')}</h2>
      <div class="tablewrap"><table>
        <thead>
          <tr>
            <th>${L('Customer', 'کسٹمر')}</th><th>${L('Mobile Number', 'موبائل نمبر')}</th><th>${L('Order', 'آرڈر')}</th><th>${L('Total', 'کل رقم')}</th><th>${L('Paid / Advance', 'ادا شدہ / ایڈوانس')}</th><th>${L('Remaining', 'بقایا')}</th><th>${L('Notes', 'تفصیل')}</th><th>${L('Date', 'تاریخ')}</th><th></th>
          </tr>
        </thead>
        <tbody>${p.map(x => {
          const cust = customerById(x.customerId) || {};
          const ord = o.find(z => Number(z.id) === Number(x.orderId));
          const ordTotal = ord ? Number(ord.total || 0) : 0;
          const ordRem = ord ? Math.max(0, ordTotal - Number(ord.paid || 0)) : 0;
          return `<tr>
            <td><strong>${esc(cust.name || L('Unknown', 'نامعلوم'))}</strong></td>
            <td>${esc(cust.phone || '-')}</td>
            <td>${esc(x.orderNo || L('General', 'عمومی'))}</td>
            <td>${ord ? money(ordTotal) : '—'}</td>
            <td style="color:#0f766e;font-weight:700">${money(x.amount)}</td>
            <td>${ord ? (ordRem > 0 ? `<strong style="color:#b91c1c">${money(ordRem)}</strong>` : `<span class="pill ready">${L('Paid', 'ادا شدہ')}</span>`) : '—'}</td>
            <td>${esc(x.note || '-')}</td>
            <td>${esc(x.date)}</td>
            <td class="actions"><button class="danger" onclick="adminDeletePayment(${Number(x.id)})">${L('Delete', 'حذف')}</button></td>
          </tr>`;
        }).join('') || `<tr><td colspan="9" class="empty">${t('noData')}</td></tr>`}</tbody>
      </table></div>
    </div>
  `;

  function drawKhataRows(q = '') {
    const query = (q || '').trim().toLowerCase();
    const filtered = shownOrders.filter(ord => {
      const cust = customerById(ord.customerId) || {};
      return (`${cust.name || ''} ${cust.phone || ''} ${ord.orderNo || ''} ${ord.item || ''}`).toLowerCase().includes(query);
    });
    el.querySelector('#khataTableWrap').innerHTML = `<table>
      <thead>
        <tr>
          <th>${L('Customer', 'کسٹمر')}</th><th>${L('Mobile Number', 'موبائل نمبر')}</th><th>${L('Order', 'آرڈر')}</th><th>${L('Total', 'کل رقم')}</th><th>${L('Advance / Paid', 'ایڈوانس / ادا شدہ')}</th><th>${L('Remaining', 'بقایا')}</th><th>${L('Action', 'عمل')}</th>
        </tr>
      </thead>
      <tbody>${filtered.map(ord => {
        const cust = customerById(ord.customerId) || {};
        const total = Number(ord.total || 0);
        const paid = Number(ord.paid || 0);
        const rem = Math.max(0, total - paid);
        return `<tr>
          <td><strong>${esc(cust.name || L('Unknown', 'نامعلوم'))}</strong></td>
          <td>${esc(cust.phone || '-')}</td>
          <td><strong>${esc(ord.orderNo)}</strong><br><small class="muted">${esc(trGarment(ord.item))}</small></td>
          <td><strong>${money(total)}</strong></td>
          <td style="color:#0f766e;font-weight:700">${money(paid)}</td>
          <td>${rem > 0 ? `<strong style="color:#b91c1c">${money(rem)}</strong>` : `<span class="pill ready">${L('Paid', 'ادا شدہ')}</span>`}</td>
          <td class="actions">
            ${rem > 0 ? `<button onclick="openPaymentModal(${Number(ord.customerId)}, ${Number(ord.id)}, ${rem})">${L('Receive', 'وصول کریں')} ${money(rem)}</button>` : `<span class="muted">${L('Cleared', 'مکمل')}</span>`}
          </td>
        </tr>`;
      }).join('') || `<tr><td colspan="7" class="empty">${t('noData')}</td></tr>`}</tbody>
    </table>`;
  }

  el.querySelectorAll('[data-pkf]').forEach(btn => {
    btn.onclick = () => {
      paymentKhataFilter = btn.dataset.pkf;
      renderAdminPayments(el, o, p);
    };
  });
  el.querySelector('#khataSearchInput').oninput = ev => drawKhataRows(ev.target.value);
  el.querySelector('#addPayBtn').onclick = () => openPaymentModal();
  drawKhataRows('');
}

let dashboardStageFilter = 'ALL';

function renderAdminPage() {
  const el = document.querySelector('#adminContent');
  const { customers: c, orders: o, payments: p, expenses: e, shop: s } = state;

  if (adminPage === 'dashboard') {
    const pendingAlerts = o.filter(x => x.status === 'Pending Admin');
    const activeOrders = o.filter(x => x.status !== 'Pending Admin');
    const countStage = st => activeOrders.filter(x => x.status === st).length;
    const bookedCount = countStage('Booked');
    const startCount = countStage('Start');
    const cuttingCount = countStage('Cutting');
    const stitchingCount = countStage('Stitching');
    const pressCount = countStage('Press');
    const readyCount = activeOrders.filter(x => ['Ready for Collect', 'Ready'].includes(x.status)).length;
    const deliveredCount = countStage('Delivered');

    const totalBilled = activeOrders.reduce((a, x) => a + Number(x.total || 0), 0);
    const totalPaid = p.reduce((a, x) => a + Number(x.amount || 0), 0);
    const balance = Math.max(0, totalBilled - totalPaid);

    const stageStats = [
      { key: 'ALL', label: 'All Orders', ur: 'کل آرڈرز', count: activeOrders.length, color: '#0f2f2f' },
      { key: 'Booked', label: 'Booked / New', ur: 'نئے آرڈر', count: bookedCount, color: '#0369a1' },
      { key: 'Start', label: 'Started', ur: 'شروع', count: startCount, color: '#0f766e' },
      { key: 'Cutting', label: 'Cutting', ur: 'کٹنگ', count: cuttingCount, color: '#b45309' },
      { key: 'Stitching', label: 'Stitching', ur: 'سلائی', count: stitchingCount, color: '#7c3aed' },
      { key: 'Press', label: 'Press', ur: 'استری', count: pressCount, color: '#c2410c' },
      { key: 'Ready for Collect', label: 'Ready for Collect', ur: 'ڈیلیوری کے لیے تیار', count: readyCount, color: '#15803d' },
      { key: 'Delivered', label: 'Delivered', ur: 'ڈیلیور ہو چکے', count: deliveredCount, color: '#475569' }
    ];

    const filteredOrders = dashboardStageFilter === 'ALL'
      ? activeOrders
      : (dashboardStageFilter === 'Ready for Collect'
          ? activeOrders.filter(x => ['Ready for Collect', 'Ready'].includes(x.status))
          : activeOrders.filter(x => x.status === dashboardStageFilter));

    el.innerHTML = `
      ${pendingAlerts.length ? `
        <div class="panel" style="margin-top:0;margin-bottom:18px;background:#fffbeb;border:2px solid #f59e0b">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:10px">
            <h2 style="margin:0;color:#92400e">🔔 ${pendingAlerts.length} New Worker Form(s) Waiting for Payment & Approval!</h2>
          </div>
          <div class="order-cards">
            ${pendingAlerts.map(a => {
              const cust = customerById(a.customerId) || {};
              return `
                <div class="order-card" style="border-color:#f59e0b" onclick="openAdminApproveModal(${Number(a.id)})">
                  <div class="order-card-top">
                    <div>
                      <h3>${esc(cust.name || 'Customer')}</h3>
                      <div class="muted" style="font-size:12px">📞 ${esc(cust.phone || '-')} · ${esc(a.orderNo)}</div>
                    </div>
                    <span class="pill progress">Pending Payment</span>
                  </div>
                  <div class="order-card-meta">
                    <div>📏 Naap Taken By: <strong>${esc(a.bookedByWorker || 'Worker')}</strong></div>
                    <div>🧥 ${esc(a.item)} × ${Number(a.qty || 1)}</div>
                  </div>
                  <button class="primary" type="button" style="width:100%">Review Form & Add Payment →</button>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}

      <div class="cards">
        <div class="card"><div class="label">${L('Total Customers', 'کل کسٹمرز')}</div><div class="value">${c.length}</div></div>
        <div class="card"><div class="label">${L('Total Orders', 'کل آرڈرز')}</div><div class="value">${activeOrders.length}</div></div>
        <div class="card"><div class="label">${L('Ready for Collect', 'تیار برائے وصولی')}</div><div class="value" style="color:#15803d">${readyCount}</div></div>
        <div class="card"><div class="label">${t('balance')}</div><div class="value" style="color:${balance > 0 ? '#b91c1c' : '#15803d'}">${money(balance)}</div></div>
      </div>

      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px">
          <h2 style="margin:0">${L('Complete Order Status Breakdown', 'تمام آرڈرز کی مکمل صورتحال')}</h2>
          ${dashboardStageFilter !== 'ALL' ? `<button class="secondary" id="resetStageFilterBtn">${L('Show All', 'سب دکھائیں')} (${activeOrders.length})</button>` : ''}
        </div>
        <div class="cards" style="grid-template-columns:repeat(auto-fill,minmax(155px,1fr));gap:12px">
          ${stageStats.map(st => `
            <div class="card stage-stat-card" data-filter="${esc(st.key)}" style="cursor:pointer;padding:14px 16px;border-width:2px;border-color:${dashboardStageFilter === st.key ? st.color : '#e7edf1'};background:${dashboardStageFilter === st.key ? '#f0fdfa' : '#fff'}">
              <div class="label">${esc(lang === 'ur' ? st.ur : st.label)}</div>
              <div class="value" style="font-size:26px;color:${st.color};margin-top:6px">${st.count}</div>
              <div class="muted" style="font-size:11px;margin-top:2px">${esc(lang === 'ur' ? st.label : st.ur)}</div>
            </div>
          `).join('')}
        </div>
      </div>

      ${renderGarmentDemandSection(activeOrders, L('Work Demand Analytics (Most Ordered Work)', 'سب سے زیادہ آنے والا کام (تجزیہ)'))}

      <div class="panel">
        <h2>${dashboardStageFilter === 'ALL' ? L('All Orders & Live Worker Progress', 'تمام آرڈرز اور ورکر اسٹیٹس') : `${L('Orders in', 'آرڈرز اسٹیج')} "${esc(trStatus(dashboardStageFilter))}" (${filteredOrders.length})`}</h2>
        ${adminOrdersTable(filteredOrders)}
      </div>
    `;

    el.querySelectorAll('.stage-stat-card').forEach(card => {
      card.onclick = () => {
        dashboardStageFilter = card.dataset.filter;
        renderAdminPage();
      };
    });
    const resetBtn = el.querySelector('#resetStageFilterBtn');
    if (resetBtn) {
      resetBtn.onclick = () => {
        dashboardStageFilter = 'ALL';
        renderAdminPage();
      };
    }
  } else if (adminPage === 'alerts') {
    const pendingAlerts = o.filter(x => x.status === 'Pending Admin');
    el.innerHTML = `
      <div class="panel" style="margin-top:0">
        <h2>🔔 Worker Forms Pending Payment & Admin Approval</h2>
        <p class="muted">Jab worker payment add na kare to yahan complete form alert aata hai. Click karke payment, advance aur delivery date add karein aur approve karein.</p>
        ${pendingAlerts.length ? `
          <div class="order-cards">
            ${pendingAlerts.map(a => {
              const cust = customerById(a.customerId) || {};
              return `
                <div class="order-card" style="border-color:#f59e0b" onclick="openAdminApproveModal(${Number(a.id)})">
                  <div class="order-card-top">
                    <div>
                      <h3>${esc(cust.name || 'Customer')}</h3>
                      <div class="muted" style="font-size:12px">📞 ${esc(cust.phone || '-')} · ${esc(a.orderNo)}</div>
                    </div>
                    <span class="pill progress">Pending Admin</span>
                  </div>
                  <div class="order-card-meta">
                    <div>📏 Naap Taken By: <strong>${esc(a.bookedByWorker || 'Worker')}</strong></div>
                    <div>🧥 ${esc(a.item)} × ${Number(a.qty || 1)}</div>
                    <div>📝 Notes: ${esc(a.notes || '—')}</div>
                  </div>
                  <button class="primary" type="button" style="width:100%">Open Form & Approve Payment →</button>
                </div>
              `;
            }).join('')}
          </div>
        ` : `<div class="empty">No pending payment alerts right now.</div>`}
      </div>
    `;
  } else if (adminPage === 'customers') {
    el.innerHTML = `
      <div class="panel" style="margin-top:0">
        <div class="toolbar"><input class="input" id="aCustSearch" placeholder="${L('Search customer name or phone...', 'کسٹمر کا نام یا موبائل تلاش کریں...')}"></div>
        <div id="aCustList"></div>
      </div>
    `;
    const draw = (q = '') => {
      const f = c.filter(x => (`${x.name} ${x.phone}`).toLowerCase().includes(q.toLowerCase()));
      document.querySelector('#aCustList').innerHTML = `<div class="tablewrap"><table>
        <thead><tr><th>${L('Customer', 'کسٹمر')}</th><th>${L('Phone', 'موبائل نمبر')}</th><th>${L('Added By', 'شامل کرنے والا')}</th><th>${L('Orders', 'آرڈرز')}</th><th>${L('Actions', 'عمل')}</th></tr></thead>
        <tbody>${f.map(x => `<tr>
          <td><strong>${esc(x.name)}</strong></td>
          <td>${esc(x.phone)}</td>
          <td>${esc(x.createdByWorker || L('Admin', 'ایڈمن'))}</td>
          <td>${o.filter(z => Number(z.customerId) === Number(x.id)).length}</td>
          <td class="actions">
            <button onclick="viewCustomerDetail(${Number(x.id)})">${L('Measurements', 'ناپ دیکھیں')}</button>
            <button class="danger" onclick="adminDeleteCustomer(${Number(x.id)})">${L('Delete', 'حذف')}</button>
          </td>
        </tr>`).join('') || `<tr><td colspan="5" class="empty">${t('noData')}</td></tr>`}</tbody>
      </table></div>`;
    };
    document.querySelector('#aCustSearch').oninput = ev => draw(ev.target.value);
    draw('');
  } else if (adminPage === 'orders') {
    const activeOrders = o.filter(x => x.status !== 'Pending Admin');
    el.innerHTML = `
      <div class="panel" style="margin-top:0">
        <div class="toolbar"><input class="input" id="aOrderSearch" placeholder="Search order, customer, worker..."></div>
        <div id="aOrderList">${adminOrdersTable(activeOrders)}</div>
      </div>
    `;
    document.querySelector('#aOrderSearch').oninput = ev => {
      document.querySelector('#aOrderList').innerHTML = adminOrdersTable(activeOrders, ev.target.value);
    };
  } else if (adminPage === 'payments') {
    renderAdminPayments(el, o, p);
  } else if (adminPage === 'expenses') {
    el.innerHTML = `
      <div class="panel" style="margin-top:0">
        <div class="toolbar"><button class="primary" id="addExpBtn">＋ Add Expense</button></div>
        <div class="tablewrap"><table>
          <thead><tr><th>Description</th><th>Amount</th><th>Date</th><th></th></tr></thead>
          <tbody>${e.map(x => `<tr>
            <td>${esc(x.description)}</td>
            <td><strong>${money(x.amount)}</strong></td>
            <td>${esc(x.date)}</td>
            <td class="actions"><button class="danger" onclick="adminDeleteExpense(${Number(x.id)})">Delete</button></td>
          </tr>`).join('') || `<tr><td colspan="4" class="empty">${t('noData')}</td></tr>`}</tbody>
        </table></div>
      </div>
    `;
    document.querySelector('#addExpBtn').onclick = () => openExpenseModal();
  } else if (adminPage === 'reports') {
    renderAdminReports(el);
  } else if (adminPage === 'settings') {
    el.innerHTML = `
      <div class="panel" style="margin-top:0">
        <h2>Tailor Shop Branding & Details</h2>
        <p class="muted">These details appear on the Landing Portal, QR Receipt Slips, and Customer QR Tracking Page.</p>
        <form id="shopSettingsForm" class="formgrid">
          <label>Logo Symbol / Emoji
            <input class="input" name="logo_text" value="${esc(s.logo_text || '✂')}">
          </label>
          <label>Tailor Shop Name *
            <input class="input" name="shop_name" required value="${esc(s.shop_name || '')}">
          </label>
          <label>Tagline
            <input class="input" name="tagline" value="${esc(s.tagline || '')}">
          </label>
          <label>Mobile Number *
            <input class="input" name="phone" required value="${esc(s.phone || '')}">
          </label>
          <label class="wide">Shop Address
            <input class="input" name="address" value="${esc(s.address || '')}">
          </label>
          <label class="wide">Location (City / Landmark)
            <input class="input" name="location" value="${esc(s.location || '')}">
          </label>
          <div class="wide toolbar" style="justify-content:flex-end;margin-top:8px">
            <button type="submit" class="primary">Save Shop Details</button>
          </div>
        </form>
      </div>
    `;
    document.querySelector('#shopSettingsForm').onsubmit = async ev => {
      ev.preventDefault();
      const fd = Object.fromEntries(new FormData(ev.target));
      try {
        await apiPost('save_shop_settings', fd);
        await refreshData();
        alert('Tailor shop details updated!');
        renderAdminShell();
      } catch (err) {
        alert('Error: ' + err.message);
      }
    };
  }
}

let reportType = 'daily'; // 'daily' | 'weekly' | 'custom'
let reportFrom = today();
let reportTo = today();

function shiftDate(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function renderAdminReports(el) {
  const s = state.shop;
  if (reportType === 'daily') {
    reportTo = reportFrom;
  } else if (reportType === 'weekly') {
    reportTo = today();
    reportFrom = shiftDate(reportTo, -6);
  }

  const inRange = d => {
    const val = String(d || '').slice(0, 10);
    return val >= reportFrom && val <= reportTo;
  };

  const rOrders = state.orders.filter(o => o.status !== 'Pending Admin' && inRange(o.created));
  const rPayments = state.payments.filter(p => inRange(p.date));
  const rExpenses = state.expenses.filter(e => inRange(e.date));

  const totalOrderValue = rOrders.reduce((a, x) => a + Number(x.total || 0), 0);
  const totalPayments = rPayments.reduce((a, x) => a + Number(x.amount || 0), 0);
  const totalExpenses = rExpenses.reduce((a, x) => a + Number(x.amount || 0), 0);
  const totalRemaining = rOrders.reduce((a, x) => a + Math.max(0, Number(x.total || 0) - Number(x.paid || 0)), 0);
  const netCash = totalPayments - totalExpenses;

  const stages = ['Booked', 'Start', 'Cutting', 'Stitching', 'Press', 'Ready for Collect', 'Delivered'];
  const stageCounts = stages.map(st => ({
    stage: st,
    count: rOrders.filter(o => o.status === st || (st === 'Ready for Collect' && o.status === 'Ready')).length
  }));

  const workerMap = {};
  rOrders.forEach(o => {
    const naapW = (o.bookedByWorker || 'Admin').trim();
    if (!workerMap[naapW]) workerMap[naapW] = { naap: 0, worked: 0, ready: 0 };
    workerMap[naapW].naap += 1;
    if (o.assignedWorker) {
      const workW = o.assignedWorker.trim();
      if (!workerMap[workW]) workerMap[workW] = { naap: 0, worked: 0, ready: 0 };
      workerMap[workW].worked += 1;
      if (['Ready for Collect', 'Ready', 'Delivered'].includes(o.status)) {
        workerMap[workW].ready += 1;
      }
    }
  });
  const workerRows = Object.entries(workerMap);

  const rangeLabel = reportType === 'daily'
    ? `Daily Report (${reportFrom})`
    : (reportType === 'weekly' ? `Weekly Report (${reportFrom} to ${reportTo})` : `Custom Report (${reportFrom} to ${reportTo})`);

  el.innerHTML = `
    <div class="panel" style="margin-top:0">
      <div class="toolbar" style="justify-content:space-between;align-items:center">
        <div class="lang-switch">
          <button type="button" class="${reportType === 'daily' ? 'active' : ''}" id="repDailyBtn">Daily Report</button>
          <button type="button" class="${reportType === 'weekly' ? 'active' : ''}" id="repWeeklyBtn">Weekly Report (7 Days)</button>
          <button type="button" class="${reportType === 'custom' ? 'active' : ''}" id="repCustomBtn">Custom Range</button>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          ${reportType === 'daily' ? `
            <input class="input" type="date" id="repSingleDate" value="${esc(reportFrom)}" style="width:auto">
          ` : `
            <input class="input" type="date" id="repFromDate" value="${esc(reportFrom)}" style="width:auto">
            <span class="muted">to</span>
            <input class="input" type="date" id="repToDate" value="${esc(reportTo)}" style="width:auto">
          `}
          <button class="primary" id="printReportBtn">Print / Save PDF</button>
          <button class="secondary" id="exportCsvBtn">Download CSV</button>
        </div>
      </div>
    </div>

    <div id="printableReport">
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;border-bottom:1px solid #edf1f4;padding-bottom:12px;margin-bottom:16px">
          <div>
            <h2 style="margin:0">${esc(s.shop_name)} — ${esc(rangeLabel)}</h2>
            <div class="muted" style="font-size:13px">${esc(s.address)} · ${esc(s.phone)} · ${esc(s.location)}</div>
          </div>
          <div class="muted" style="font-size:12px">Generated: ${today()}</div>
        </div>

        <div class="cards" style="grid-template-columns:repeat(auto-fill,minmax(180px,1fr))">
          <div class="card"><div class="label">Orders Booked</div><div class="value">${rOrders.length}</div><div class="muted" style="font-size:12px">Value: ${money(totalOrderValue)}</div></div>
          <div class="card"><div class="label">Payments Received</div><div class="value" style="color:#0f766e">${money(totalPayments)}</div><div class="muted" style="font-size:12px">${rPayments.length} transaction(s)</div></div>
          <div class="card"><div class="label">Remaining Balance</div><div class="value" style="color:${totalRemaining > 0 ? '#b91c1c' : '#15803d'}">${money(totalRemaining)}</div><div class="muted" style="font-size:12px">On period orders</div></div>
          <div class="card"><div class="label">Total Expenses</div><div class="value" style="color:#b45309">${money(totalExpenses)}</div><div class="muted" style="font-size:12px">${rExpenses.length} item(s)</div></div>
          <div class="card"><div class="label">Net Cash Flow</div><div class="value" style="color:${netCash >= 0 ? '#15803d' : '#b91c1c'}">${money(netCash)}</div><div class="muted" style="font-size:12px">Received − Expenses</div></div>
        </div>

        <h3>Order Status Summary</h3>
        <div class="measure-grid" style="grid-template-columns:repeat(auto-fill,minmax(130px,1fr))">
          ${stageCounts.map(x => `<div class="measure-chip"><span>${esc(x.stage)}</span><strong>${x.count}</strong></div>`).join('')}
        </div>

        <h3>Worker Performance Summary</h3>
        <div class="tablewrap"><table>
          <thead><tr><th>Worker Name</th><th>Naap Taken</th><th>Orders Worked On</th><th>Completed / Ready</th></tr></thead>
          <tbody>${workerRows.map(([name, st]) => `<tr>
            <td><strong>${esc(name)}</strong></td>
            <td>${st.naap}</td>
            <td>${st.worked}</td>
            <td>${st.ready}</td>
          </tr>`).join('') || `<tr><td colspan="4" class="empty">No worker activity in this period</td></tr>`}</tbody>
        </table></div>

        ${renderGarmentDemandSection(rOrders, 'Garment / Work Breakdown (Period)')}

        <h3>Orders (${rOrders.length})</h3>
        <div class="tablewrap"><table>
          <thead><tr><th>Order No</th><th>Customer</th><th>Mobile</th><th>Garment</th><th>Naap By</th><th>Worked By</th><th>Total</th><th>Paid</th><th>Remaining</th><th>Status</th></tr></thead>
          <tbody>${rOrders.map(o => {
            const c = customerById(o.customerId) || {};
            const rem = Math.max(0, Number(o.total || 0) - Number(o.paid || 0));
            return `<tr>
              <td><strong>${esc(o.orderNo)}</strong></td>
              <td>${esc(c.name || '-')}</td>
              <td>${esc(c.phone || '-')}</td>
              <td>${esc(o.item)} × ${Number(o.qty || 1)}${Array.isArray(o.designImages) && o.designImages.length ? `<br><small style="color:#0f766e;font-weight:700">${o.designImages.length} design photo(s)</small>` : ''}</td>
              <td>${esc(o.bookedByWorker || 'Admin')}</td>
              <td>${esc(o.assignedWorker || '—')}</td>
              <td>${money(o.total)}</td>
              <td>${money(o.paid)}</td>
              <td>${money(rem)}</td>
              <td><span class="${statusPillClass(o.status)}">${esc(o.status)}</span></td>
            </tr>`;
          }).join('') || `<tr><td colspan="10" class="empty">No orders in this period</td></tr>`}</tbody>
        </table></div>

        <h3>Payments Received (${rPayments.length})</h3>
        <div class="tablewrap"><table>
          <thead><tr><th>Date</th><th>Customer</th><th>Mobile</th><th>Order</th><th>Amount</th><th>Notes</th></tr></thead>
          <tbody>${rPayments.map(p => {
            const c = customerById(p.customerId) || {};
            return `<tr>
              <td>${esc(p.date)}</td>
              <td>${esc(c.name || '-')}</td>
              <td>${esc(c.phone || '-')}</td>
              <td>${esc(p.orderNo || 'General')}</td>
              <td><strong>${money(p.amount)}</strong></td>
              <td>${esc(p.note || '-')}</td>
            </tr>`;
          }).join('') || `<tr><td colspan="6" class="empty">No payments in this period</td></tr>`}</tbody>
        </table></div>

        <h3>Expenses (${rExpenses.length})</h3>
        <div class="tablewrap"><table>
          <thead><tr><th>Date</th><th>Description</th><th>Amount</th></tr></thead>
          <tbody>${rExpenses.map(e => `<tr>
            <td>${esc(e.date)}</td>
            <td>${esc(e.description)}</td>
            <td><strong>${money(e.amount)}</strong></td>
          </tr>`).join('') || `<tr><td colspan="3" class="empty">No expenses in this period</td></tr>`}</tbody>
        </table></div>

        <div style="text-align:center;font-size:12px;color:#475569;margin-top:20px;padding-top:12px;border-top:1px solid #edf1f4;display:grid;justify-items:center">
          ${DEV_FOOTER_HTML}
        </div>
      </div>
    </div>
  `;

  el.querySelector('#repDailyBtn').onclick = () => { reportType = 'daily'; reportFrom = today(); reportTo = today(); renderAdminReports(el); };
  el.querySelector('#repWeeklyBtn').onclick = () => { reportType = 'weekly'; renderAdminReports(el); };
  el.querySelector('#repCustomBtn').onclick = () => { reportType = 'custom'; renderAdminReports(el); };

  const singleD = el.querySelector('#repSingleDate');
  if (singleD) singleD.onchange = ev => { reportFrom = ev.target.value; reportTo = ev.target.value; renderAdminReports(el); };
  const fromD = el.querySelector('#repFromDate');
  const toD = el.querySelector('#repToDate');
  if (fromD) fromD.onchange = ev => { reportType = 'custom'; reportFrom = ev.target.value; renderAdminReports(el); };
  if (toD) toD.onchange = ev => { reportType = 'custom'; reportTo = ev.target.value; renderAdminReports(el); };

  el.querySelector('#printReportBtn').onclick = () => {
    const html = el.querySelector('#printableReport').innerHTML;
    const w = window.open('', '_blank', 'width=980,height=760');
    w.document.write(`<html><head><title>${esc(rangeLabel)}</title><style>
      body{font-family:Segoe UI,Arial,sans-serif;padding:20px;color:#17212b}
      .cards{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin-bottom:16px}
      .card,.measure-chip{border:1px solid #cbd5e1;border-radius:10px;padding:10px}
      .label{font-size:12px;color:#64748b}.value{font-size:20px;font-weight:800;margin-top:4px}
      .measure-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:8px;margin-bottom:14px}
      table{width:100%;border-collapse:collapse;margin-bottom:16px;font-size:12px}
      th,td{border:1px solid #e2e8f0;padding:7px;text-align:left}th{background:#f8fafc}
      .pill{padding:2px 8px;border-radius:12px;background:#e0f2fe;font-weight:700;font-size:11px}
    </style></head><body>${html}<script>window.onload=()=>window.print()</script></body></html>`);
    w.document.close();
  };

  el.querySelector('#exportCsvBtn').onclick = () => {
    const csvRows = [
      ['TailorPro PK Report', rangeLabel],
      ['Total Orders', rOrders.length, 'Order Value', totalOrderValue],
      ['Payments Received', totalPayments, 'Expenses', totalExpenses, 'Net Cash Flow', netCash],
      [],
      ['Order No', 'Date', 'Customer', 'Mobile', 'Garment', 'Qty', 'Naap By', 'Worked By', 'Total', 'Paid', 'Remaining', 'Status'],
      ...rOrders.map(o => {
        const c = customerById(o.customerId) || {};
        const rem = Math.max(0, Number(o.total || 0) - Number(o.paid || 0));
        return [o.orderNo, o.created, c.name || '', c.phone || '', o.item, o.qty, o.bookedByWorker || 'Admin', o.assignedWorker || '', o.total, o.paid, rem, o.status];
      })
    ];
    const csv = csvRows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `TailorPro_${reportType}_${reportFrom}_to_${reportTo}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
}

function viewCustomerDetail(cid) {
  const cust = customerById(cid);
  if (!cust) return;
  modal(`
    <h2>${esc(cust.name)} · ${esc(cust.phone)}</h2>
    <p class="muted">${L('Added by', 'شامل کرنے والا')}: <strong>${esc(cust.createdByWorker || L('Admin', 'ایڈمن'))}</strong></p>
    <h3>${L('Saved Measurements', 'محفوظ شدہ ناپ')}</h3>
    ${renderMeasurementsChips(cust.measurements)}
    ${cust.notes ? `<p><strong>${L('Notes', 'نوٹس')}:</strong> ${esc(cust.notes)}</p>` : ''}
    <div class="toolbar"><button class="input" style="width:auto" onclick="this.closest('.modal').remove()">${L('Close', 'بند کریں')}</button></div>
  `);
}

function viewOrderDetail(oid) {
  const o = state.orders.find(x => Number(x.id) === Number(oid));
  if (!o) return;
  const cust = customerById(o.customerId) || {};
  modal(`
    <h2>${L('Order', 'آرڈر')} ${esc(o.orderNo)} · ${esc(cust.name || '')}</h2>
    <p class="muted">${esc(cust.phone || '-')} · ${L('Naap Taken By', 'ناپ لینے والا')}: <strong>${esc(o.bookedByWorker || L('Admin', 'ایڈمن'))}</strong> · ${L('Work Started By', 'کام کرنے والا')}: <strong>${esc(o.assignedWorker || L('Not started', 'شروع نہیں ہوا'))}</strong></p>
    <h3>${L('Measurements', 'ناپ کی تفصیل')}</h3>
    ${renderMeasurementsChips(o.measurements)}
    <h3>${L('Design Images', 'ڈیزائن تصاویر')}</h3>
    ${renderDesignGallery(o.designImages)}
    <h3>${L('Stage History', 'کام کی ہسٹری')}</h3>
    <div style="font-size:13px;display:grid;gap:5px">
      ${(o.stageHistory || []).map(h => `<div>• <strong>${esc(trStatus(h.stage))}</strong> — <strong>${esc(h.worker)}</strong> (${esc(h.time)})</div>`).join('') || `<div class="muted">${L('No updates yet', 'ابھی کوئی اپڈیٹ نہیں')}</div>`}
    </div>
    <div class="toolbar">
      <button class="primary" onclick="showQrModal('${esc(o.orderNo)}')">${L('Show QR Code', 'QR کوڈ دیکھیں')}</button>
      <button class="input" style="width:auto" onclick="this.closest('.modal').remove()">${L('Close', 'بند کریں')}</button>
    </div>
  `);
}

function openPaymentModal(preCustomerId = null, preOrderId = null, preAmount = '') {
  if (!state.customers.length) { alert('No customers yet.'); return; }
  const defaultCustId = preCustomerId ? Number(preCustomerId) : Number(state.customers[0].id);

  const m = modal(`
    <h2>Add Payment</h2>
    <div style="margin-bottom:12px">
      <input class="input" id="payCustSearch" placeholder="Search customer name, mobile number, or order no...">
      <div id="payCustHits" class="search-results" style="margin-top:8px;margin-bottom:0"></div>
    </div>
    <form id="pf" class="formgrid">
      <label>Customer
        <select name="customerId" id="payCustSel">
          ${state.customers.map(x => `<option value="${Number(x.id)}" ${Number(x.id) === defaultCustId ? 'selected' : ''}>${esc(x.name)} · ${esc(x.phone)}</option>`).join('')}
        </select>
      </label>
      <label>Order (Auto-filled for selected customer)
        <select name="orderId" id="payOrderSel"></select>
      </label>
      <div id="payOrderSummary" class="wide" style="background:#f0fdfa;border:1px solid #99f6e4;border-radius:10px;padding:10px 12px;font-size:13px"></div>
      <label>Amount (Rs.) *
        <input class="input" type="number" min="1" name="amount" id="payAmountInput" value="${esc(preAmount)}" required>
      </label>
      <label>Date
        <input class="input" type="date" name="date" value="${today()}">
      </label>
      <label class="wide">Note
        <input class="input" name="note" id="payNoteInput" value="${preAmount ? 'Remaining balance received' : ''}" placeholder="Cash / JazzCash / EasyPaisa">
      </label>
    </form>
    <div class="toolbar">
      <button class="primary" id="saveP">Save Payment</button>
      <button class="input" style="width:auto" onclick="this.closest('.modal').remove()">Cancel</button>
    </div>
  `);

  const custSel = m.querySelector('#payCustSel');
  const orderSel = m.querySelector('#payOrderSel');
  const summaryBox = m.querySelector('#payOrderSummary');
  const amountInput = m.querySelector('#payAmountInput');
  const searchInput = m.querySelector('#payCustSearch');
  const hitsBox = m.querySelector('#payCustHits');

  function updateOrderSummary(autoFillAmount = true) {
    const oid = Number(orderSel.value || 0);
    const ord = state.orders.find(o => Number(o.id) === oid);
    if (!ord) {
      summaryBox.innerHTML = '<span class="muted">General customer payment (not linked to a specific order).</span>';
      return;
    }
    const total = Number(ord.total || 0);
    const paid = Number(ord.paid || 0);
    const rem = Math.max(0, total - paid);
    summaryBox.innerHTML = `<strong>${esc(ord.orderNo)}</strong> (${esc(ord.item)}) &nbsp;|&nbsp; Total: <strong>${money(total)}</strong> &nbsp;|&nbsp; Paid: <strong style="color:#0f766e">${money(paid)}</strong> &nbsp;|&nbsp; Remaining: <strong style="color:${rem > 0 ? '#b91c1c' : '#15803d'}">${money(rem)}</strong>`;
    if (autoFillAmount && rem > 0) {
      amountInput.value = rem;
    }
  }

  function populateOrdersForCustomer(cid, preferOrderId = null, autoFillAmount = true) {
    const custOrders = state.orders.filter(o => Number(o.customerId) === Number(cid) && o.status !== 'Pending Admin');
    const unpaidFirst = [...custOrders].sort((a, b) => {
      const ra = Math.max(0, Number(a.total || 0) - Number(a.paid || 0));
      const rb = Math.max(0, Number(b.total || 0) - Number(b.paid || 0));
      return rb - ra;
    });

    let opts = unpaidFirst.map(o => {
      const rem = Math.max(0, Number(o.total || 0) - Number(o.paid || 0));
      return `<option value="${Number(o.id)}">${esc(o.orderNo)} · ${esc(o.item)} (Rem: ${money(rem)})</option>`;
    }).join('');
    opts += '<option value="">General (No specific order)</option>';
    orderSel.innerHTML = opts;

    if (preferOrderId && unpaidFirst.some(o => Number(o.id) === Number(preferOrderId))) {
      orderSel.value = String(preferOrderId);
    } else if (unpaidFirst.length) {
      orderSel.value = String(unpaidFirst[0].id);
    } else {
      orderSel.value = '';
    }
    updateOrderSummary(autoFillAmount);
  }

  custSel.onchange = () => populateOrdersForCustomer(Number(custSel.value), null, true);
  orderSel.onchange = () => updateOrderSummary(true);

  searchInput.oninput = ev => {
    const q = ev.target.value.trim().toLowerCase();
    if (!q) { hitsBox.innerHTML = ''; return; }
    const matchedCusts = state.customers.filter(c => {
      const hasOrderMatch = state.orders.some(o => Number(o.customerId) === Number(c.id) && (o.orderNo || '').toLowerCase().includes(q));
      return (`${c.name} ${c.phone}`).toLowerCase().includes(q) || hasOrderMatch;
    }).slice(0, 5);

    if (!matchedCusts.length) {
      hitsBox.innerHTML = '<div class="muted" style="font-size:12px">No matching customer found.</div>';
      return;
    }

    hitsBox.innerHTML = matchedCusts.map(c => {
      const cOrders = state.orders.filter(o => Number(o.customerId) === Number(c.id) && o.status !== 'Pending Admin');
      const totalRem = cOrders.reduce((sum, o) => sum + Math.max(0, Number(o.total || 0) - Number(o.paid || 0)), 0);
      return `
        <div class="customer-hit" data-cid="${Number(c.id)}">
          <div>
            <strong>${esc(c.name)}</strong> · ${esc(c.phone)}
            <div class="muted" style="font-size:12px">${cOrders.length} order(s) · Total Remaining: ${money(totalRem)}</div>
          </div>
          <button type="button" class="primary" style="padding:6px 10px;font-size:12px">Select</button>
        </div>
      `;
    }).join('');

    hitsBox.querySelectorAll('.customer-hit').forEach(el => {
      el.onclick = () => {
        const cid = Number(el.dataset.cid);
        custSel.value = String(cid);
        populateOrdersForCustomer(cid, null, true);
        hitsBox.innerHTML = '';
        searchInput.value = '';
      };
    });
  };

  populateOrdersForCustomer(defaultCustId, preOrderId, !preAmount);

  m.querySelector('#saveP').onclick = async () => {
    const f = m.querySelector('#pf');
    if (!f.reportValidity()) return;
    try {
      const res = await offlineSafePost('save_payment', Object.fromEntries(new FormData(f)));
      m.remove();
      if (!res.offlineQueued) await refreshData();
      syncTrackersFromState();
      renderAdminShell();
    } catch (err) { alert('Error: ' + err.message); }
  };
}
window.openPaymentModal = openPaymentModal;

function openExpenseModal() {
  const m = modal(`
    <h2>Add Expense</h2>
    <form id="ef" class="formgrid">
      <label>Description<input class="input" name="description" required></label>
      <label>Amount (Rs.)<input class="input" type="number" min="1" name="amount" required></label>
      <label>Date<input class="input" type="date" name="date" value="${today()}"></label>
    </form>
    <div class="toolbar"><button class="primary" id="saveE">Save</button><button class="input" style="width:auto" onclick="this.closest('.modal').remove()">Cancel</button></div>
  `);
  m.querySelector('#saveE').onclick = async () => {
    const f = m.querySelector('#ef');
    if (!f.reportValidity()) return;
    try {
      const res = await offlineSafePost('save_expense', Object.fromEntries(new FormData(f)));
      m.remove();
      if (!res.offlineQueued) await refreshData();
      syncTrackersFromState();
      renderAdminShell();
    } catch (err) { alert('Error: ' + err.message); }
  };
}

async function adminDeleteCustomer(id) {
  if (!confirm('Delete this customer and all their orders?')) return;
  await apiPost('delete_customer', { id });
  await refreshData();
  renderAdminShell();
}

async function adminDeleteOrder(id) {
  if (!confirm('Delete this order?')) return;
  await apiPost('delete_order', { id });
  await refreshData();
  renderAdminShell();
}

async function adminDeletePayment(id) {
  if (!confirm('Delete this payment?')) return;
  await apiPost('delete_payment', { id });
  await refreshData();
  renderAdminShell();
}

async function adminDeleteExpense(id) {
  if (!confirm('Delete this expense?')) return;
  await apiPost('delete_expense', { id });
  await refreshData();
  renderAdminShell();
}

function renderApp() {
  if (mode === 'admin' && state.auth.loggedIn) renderAdminShell();
  else if (mode === 'worker') renderWorkerShell();
  else renderLanding();
}

function openAdminApproveModal(oid) {
  const o = state.orders.find(x => Number(x.id) === Number(oid));
  if (!o) return;
  const cust = customerById(o.customerId) || {};
  const mObj = o.measurements || {};
  const m = modal(`
    <h2>🔔 Review & Approve Order · ${esc(o.orderNo)}</h2>
    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:12px;margin-bottom:12px;font-size:13px;display:grid;grid-template-columns:1fr 1fr;gap:8px">
      <div><strong>Customer:</strong> ${esc(cust.name || '-')}</div>
      <div><strong>Mobile:</strong> ${esc(cust.phone || '-')}</div>
      <div><strong>Naap Taken By:</strong> <span style="color:#0f766e;font-weight:700">${esc(o.bookedByWorker || 'Worker')}</span> <small class="muted">(Read-only)</small></div>
      <div><strong>Submitted:</strong> ${esc(o.created || '-')}</div>
    </div>

    <form id="approveForm">
      <h3>📏 Complete Measurement Form (All Fields — Filled or Empty)</h3>
      <div class="formgrid3">
        ${MEASUREMENT_FIELDS.map(f => `
          <label>${esc(lang === 'ur' ? f.ur : f.en)}
            <input class="input" name="m_${f.key}" value="${esc(mObj[f.key] || '')}" placeholder="—">
          </label>
        `).join('')}
        <label>${lang === 'ur' ? 'سلائی کی قسم' : 'Silai Type (Single / Double)'}
          <select class="input" name="m_silai">${silaiSelectOptions(mObj.silai || 'Single Silai')}</select>
        </label>
      </div>

      <h3>Design Images (Uploaded by Worker / Add More)</h3>
      <div id="approveDesignUploader"></div>

      <h3>💰 Enter Payment, Advance & Delivery Date to Approve</h3>
      <div class="formgrid">
        <label>Garment / Suit *
          <select class="input" name="item" required>
            ${garmentSelectOptions(o.item || 'Shalwar Kameez')}
          </select>
        </label>
        <label>Quantity
          <input class="input" type="number" name="qty" min="1" value="${Number(o.qty || 1)}">
        </label>
        <label>Total Payment (Rs.) *
          <input class="input" type="number" name="total" min="1" required placeholder="e.g. 3500" value="${Number(o.total || 0) > 0 ? Number(o.total) : ''}">
        </label>
        <label>Advance Received (Rs.)
          <input class="input" type="number" name="advance" min="0" value="${Number(o.paid || 0)}">
        </label>
        <label>Delivery Date *
          <input class="input" type="date" name="delivery" required value="${esc(o.delivery || '')}">
        </label>
        <label>Notes
          <input class="input" name="notes" value="${esc(o.notes || '')}">
        </label>
      </div>
      <div class="toolbar" style="justify-content:flex-end;margin-top:16px">
        <button type="submit" class="primary">✔ Approve & Add Order + Generate QR</button>
        <button type="button" class="danger" id="rejectPendingBtn">Delete</button>
        <button type="button" class="input" style="width:auto" onclick="this.closest('.modal').remove()">Cancel</button>
      </div>
    </form>
  `);

  const approveUploader = createDesignUploader(m.querySelector('#approveDesignUploader'), o.designImages || []);

  m.querySelector('#rejectPendingBtn').onclick = async () => {
    if (!confirm('Delete this pending order?')) return;
    await apiPost('delete_order', { id: Number(oid) });
    m.remove();
    await refreshData();
    syncTrackersFromState();
    renderAdminShell();
  };

  m.querySelector('#approveForm').onsubmit = async ev => {
    ev.preventDefault();
    const fd = Object.fromEntries(new FormData(ev.target));
    const measurements = { silai: fd.m_silai || 'Single Silai' };
    MEASUREMENT_FIELDS.forEach(f => { measurements[f.key] = fd['m_' + f.key] || ''; });
    try {
      const res = await offlineSafePost('admin_approve_order', {
        id: Number(oid),
        orderNo: o.orderNo,
        item: fd.item,
        qty: Number(fd.qty || 1),
        total: Number(fd.total || 0),
        advance: Number(fd.advance || 0),
        delivery: fd.delivery,
        notes: fd.notes,
        measurements,
        designImages: approveUploader.getImages()
      });
      m.remove();
      if (!res.offlineQueued) await refreshData();
      syncTrackersFromState();
      renderAdminShell();
      showQrModal(res.orderNo || o.orderNo);
    } catch (err) {
      alert('Error: ' + err.message);
    }
  };
}

function openAdminNewOrderModal(preCustId = null) {
  let pickedCust = preCustId ? customerById(preCustId) : null;

  const m = modal('');
  const dlg = m.querySelector('.dialog');
  dlg.style.width = 'min(860px, 100%)';

  function drawModal() {
    const mData = pickedCust?.measurements || {};
    dlg.innerHTML = `
      <div class="form-header" style="margin-bottom:10px">
        <div>
          <h2 style="margin:0">＋ ${lang === 'ur' ? 'نیا آرڈر شامل کریں (ایڈمن)' : 'New Order (Admin Direct Booking)'}</h2>
          <p class="muted" style="margin:4px 0 0;font-size:12px">${lang === 'ur' ? 'یہ آرڈر براہِ راست کنفرم ہو کر QR کوڈ بنائے گا (کوئی پینڈنگ الرٹ نہیں)' : 'Saves directly as a confirmed order with payment & generates QR code (no pending alert)'}</p>
        </div>
        <div class="lang-switch">
          <button type="button" class="${lang === 'en' ? 'active' : ''}" id="amEn">English</button>
          <button type="button" class="${lang === 'ur' ? 'active' : ''}" id="amUr">اردو</button>
        </div>
      </div>

      <div class="toolbar" style="margin-bottom:10px">
        <input class="input" id="amCustSearch" placeholder="${t('search')}">
        <button type="button" class="secondary" id="amResetCust">＋ ${lang === 'ur' ? 'نیا کسٹمر' : 'New Customer'}</button>
      </div>
      <div id="amCustHits" class="search-results"></div>

      ${pickedCust ? `
        <div class="selected-banner">
          <span>✔ Loaded Old Customer: ${esc(pickedCust.name)} (${esc(pickedCust.phone)})</span>
          <button type="button" class="secondary" id="amClearCust">Switch to New</button>
        </div>
      ` : ''}

      <form id="adminNewOrderForm">
        <h3>👤 ${lang === 'ur' ? 'ناپ لینے والا اور کسٹمر کی تفصیل' : 'Naap Taken By & Customer Details'}</h3>
        <div class="formgrid3">
          <label>${lang === 'ur' ? 'ناپ لینے والا *' : 'Naap Taken By *'}
            <input class="input" name="workerName" required value="${esc(state.auth.fullName || 'Admin')}">
          </label>
          <label>${t('customerName')} *
            <input class="input" name="customerName" required value="${esc(pickedCust?.name || '')}" placeholder="${lang === 'ur' ? 'کسٹمر کا نام' : 'Full name'}">
          </label>
          <label>${t('phone')} *
            <input class="input" name="phone" required value="${esc(pickedCust?.phone || '')}" placeholder="03XXXXXXXXX">
          </label>
        </div>

        <h3>${t('measurementsTitle')}</h3>
        <div class="formgrid3">
          ${MEASUREMENT_FIELDS.map(f => `
            <label>${esc(lang === 'ur' ? f.ur : f.en)}
              <input class="input" name="m_${f.key}" value="${esc(mData[f.key] || '')}" placeholder="${esc(lang === 'ur' ? f.en : f.ur)}">
            </label>
          `).join('')}
          <label>${lang === 'ur' ? 'سلائی کی قسم (Single / Double)' : 'Silai Type (Single / Double)'}
            <select class="input" name="m_silai">${silaiSelectOptions(mData.silai || 'Single Silai')}</select>
          </label>
        </div>

        <h3>💰 ${t('paymentTitle')}</h3>
        <div class="formgrid3">
          <label>${t('item')} *
            <select class="input" name="item" id="amGarmentSel" required>
              ${garmentSelectOptions('Shalwar Kameez')}
            </select>
            <input class="input hidden" name="itemCustom" id="amGarmentCustom" placeholder="${lang === 'ur' ? 'لباس کا نام لکھیں' : 'Enter custom garment'}" style="margin-top:6px">
          </label>
          <label>${t('qty')} *
            <input class="input" type="number" name="qty" min="1" value="1" required>
          </label>
          <label>${t('delivery')} *
            <input class="input" type="date" name="delivery" required>
          </label>
          <label>${t('total')} *
            <input class="input" type="number" name="total" min="1" required placeholder="e.g. 3500">
          </label>
          <label>${t('advance')}
            <input class="input" type="number" name="advance" min="0" value="0">
          </label>
          <label>${t('notes')}
            <input class="input" name="notes" value="${esc(pickedCust?.notes || '')}" placeholder="${lang === 'ur' ? 'کف، بین، پاکٹ وغیرہ' : 'Cuff, Ban, Pocket...'}">
          </label>
        </div>

        <h3>${lang === 'ur' ? 'ڈیزائن کی تصاویر (اختیاری)' : 'Design Images (Optional)'}</h3>
        <div id="amDesignUploader"></div>

        <div class="toolbar" style="justify-content:flex-end;margin-top:16px">
          <button type="submit" class="primary">✔ ${lang === 'ur' ? 'آرڈر محفوظ کریں اور QR بنائیں' : 'Save Order & Generate QR'}</button>
          <button type="button" class="input" style="width:auto" id="amCancelBtn">${t('cancel')}</button>
        </div>
      </form>
    `;

    dlg.querySelector('#amEn').onclick = () => { lang = 'en'; drawModal(); };
    dlg.querySelector('#amUr').onclick = () => { lang = 'ur'; drawModal(); };
    dlg.querySelector('#amCancelBtn').onclick = () => m.remove();
    dlg.querySelector('#amResetCust').onclick = () => { pickedCust = null; drawModal(); };
    const clr = dlg.querySelector('#amClearCust');
    if (clr) clr.onclick = () => { pickedCust = null; drawModal(); };

    const amUploader = createDesignUploader(dlg.querySelector('#amDesignUploader'), []);

    const gSel = dlg.querySelector('#amGarmentSel');
    const gCust = dlg.querySelector('#amGarmentCustom');
    gSel.onchange = () => {
      const isOther = gSel.value === 'Other';
      gCust.classList.toggle('hidden', !isOther);
      gCust.required = isOther;
    };

    const sInput = dlg.querySelector('#amCustSearch');
    const hits = dlg.querySelector('#amCustHits');
    sInput.oninput = ev => {
      const q = ev.target.value.trim().toLowerCase();
      if (!q) { hits.innerHTML = ''; return; }
      const matches = state.customers.filter(c => (`${c.name} ${c.phone}`).toLowerCase().includes(q)).slice(0, 5);
      if (!matches.length) {
        hits.innerHTML = `<div class="muted" style="font-size:12px">No old customer found — fill new customer details below.</div>`;
        return;
      }
      hits.innerHTML = matches.map(c => `
        <div class="customer-hit" data-cid="${Number(c.id)}">
          <div><strong>${esc(c.name)}</strong> · ${esc(c.phone)}</div>
          <button type="button" class="primary" style="padding:6px 10px;font-size:12px">Load Data</button>
        </div>
      `).join('');
      hits.querySelectorAll('.customer-hit').forEach(el => {
        el.onclick = () => {
          pickedCust = customerById(Number(el.dataset.cid));
          drawModal();
        };
      });
    };

    dlg.querySelector('#adminNewOrderForm').onsubmit = async ev => {
      ev.preventDefault();
      const fd = Object.fromEntries(new FormData(ev.target));
      const finalItem = fd.item === 'Other' ? (fd.itemCustom || 'Custom Garment').trim() : fd.item;
      const measurements = { silai: fd.m_silai || 'Single Silai' };
      MEASUREMENT_FIELDS.forEach(f => { measurements[f.key] = fd['m_' + f.key] || ''; });
      try {
        const res = await offlineSafePost('worker_book_order', {
          workerName: fd.workerName || 'Admin',
          customerId: pickedCust ? Number(pickedCust.id) : 0,
          customerName: fd.customerName,
          phone: fd.phone,
          item: finalItem,
          qty: Number(fd.qty || 1),
          total: Number(fd.total || 0),
          advance: Number(fd.advance || 0),
          delivery: fd.delivery,
          notes: fd.notes,
          measurements,
          designImages: amUploader.getImages()
        });
        m.remove();
        if (!res.offlineQueued) await refreshData();
        syncTrackersFromState();
        renderAdminShell();
        showQrModal(res.orderNo);
      } catch (err) {
        alert('Error: ' + err.message);
      }
    };
  }

  drawModal();
}

window.openAdminNewOrderModal = openAdminNewOrderModal;
window.sendWhatsAppReminder = sendWhatsAppReminder;
window.markOrderDelivered = markOrderDelivered;
window.openAdminApproveModal = openAdminApproveModal;
window.showQrModal = showQrModal;
window.viewCustomerDetail = viewCustomerDetail;
window.viewOrderDetail = viewOrderDetail;
window.adminDeleteCustomer = adminDeleteCustomer;
window.adminDeleteOrder = adminDeleteOrder;
window.adminDeletePayment = adminDeletePayment;
window.adminDeleteExpense = adminDeleteExpense;

(async function init() {
  loadStateCache();
  try {
    const info = await apiGet('public_info');
    isOffline = false;
    state.shop = info.shop || state.shop;
    state.auth = info.auth || state.auth;
    if (getSyncQueue().length > 0) {
      await syncOfflineQueue(false);
    }
    if (state.auth.loggedIn) {
      await refreshData();
      syncTrackersFromState();
      mode = 'admin';
    } else {
      mode = 'landing';
    }
    renderApp();
    startLivePolling();
  } catch (err) {
    isOffline = true;
    loadStateCache();
    syncTrackersFromState();
    mode = 'landing';
    renderApp();
    startLivePolling();
    showToast('Offline Mode', 'Running from local offline database. Data will auto-sync to MySQL when online.', true);
  }
})();
