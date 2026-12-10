/** SF Stock Mobile – ล็อกอินด้วย PIN, ส่งข้อมูลแบบมีคิว (ใช้ได้ตอนเน็ตหลุด), ยืนยันแยกตามโซน */
const API_URL = "/api";
const $ = (s) => document.querySelector(s);
let state = { groups: [] };

let zone = "menu"; 
let query = "";
let currentEdit = null;
let currentMachine = 1; 
let isEditingField = false; 
let collapsedGroups = new Set(); 
let statusFilter = 'all';            // 'all' | 'todo' | 'done' (ใช้แค่กรองการแสดงผล)
let lastCounts = { total: 0, done: 0 };

const showLoading = () => { try { $("#loadingOverlay").style.display = "flex"; } catch(e){} };
const hideLoading = () => { try { $("#loadingOverlay").style.display = "none"; } catch(e){} };

try { $("#todayLabel").textContent = new Date().toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long' }); } catch(e){}

const LS = {
    get(key, fallback) {
        try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
    },
    set(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
    },
    del(key) {
        try { localStorage.removeItem(key); } catch {}
    },
};

let auth = null;
let queue = [];
let netOk = true;
let flushTask = null;
let sessionBusy = false;

const queueKey = (owner) => `sf_queue:${owner}`;
const cacheKey = (owner) => `sf_cache:${owner}`;
const canManageProducts = () => auth?.permissions.manageProducts === true;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const findItem = (id) => { for (const g of state.groups) for (const i of g.items) if (i.id === id) return i; return null; };

class ApiError extends Error {
    constructor(msg, status) {
        super(msg);
        this.status = status;
    }
}

async function api(action, body = null) {
    const session = action === 'login' || action === 'me' ? null : auth;
    const headers = { 'Content-Type': 'application/json' };
    if (session) headers['X-SF-Queue-Owner'] = session.queueOwner;

    let res;
    try {
        res = await fetch(`${API_URL}?action=${action}`, {
            method: body ? 'POST' : 'GET',
            headers,
            body: body ? JSON.stringify(body) : undefined,
            credentials: 'same-origin',
            cache: 'no-store',
        });
    } catch {
        netOk = false;
        updateSyncPill();
        throw new ApiError('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้', 0);
    }

    netOk = true;
    const data = await res.json().catch(() => null);
    if (res.status === 401 && session && auth === session) requireLogin(data?.msg);
    if (!res.ok || data?.status !== 'success') throw new ApiError(data?.msg || `เซิร์ฟเวอร์ผิดพลาด (${res.status})`, res.status);
    return data;
}

function enqueue(item) {
    if (!auth) return;
    const i = queue.findIndex(q => q.key === item.key);
    if (i >= 0) queue.splice(i, 1);
    queue.push(item);
    LS.set(queueKey(auth.queueOwner), queue);
    updateSyncPill();
    flushQueue();
}

async function flushQueue() {
    if (flushTask) return flushTask;
    if (!auth || !queue.length) return;

    const session = auth;
    const pending = queue;
    flushTask = (async () => {
        while (pending.length && auth === session) {
            const item = pending[0];
            try {
                await api(item.action, item.body);
            } catch (e) {
                if (e.status === 0 || e.status === 401 || e.status === 429 || e.status >= 500) break;
                showToast('ส่งไม่สำเร็จ: ' + e.message);
            }
            const idx = pending.indexOf(item);
            if (idx >= 0) pending.splice(idx, 1);
            LS.set(queueKey(session.queueOwner), pending);
        }
    })();
    updateSyncPill();
    try {
        await flushTask;
    } finally {
        flushTask = null;
        updateSyncPill();
    }
}

function updateSyncPill() {
    const pill = $('#syncPill');
    pill.className = '';
    if (!auth) return;
    const n = queue.length;
    if (!netOk || navigator.onLine === false) {
        pill.className = 'offline';
        $('#syncText').textContent = n ? `ออฟไลน์ · รอส่ง ${n} รายการ` : 'ออฟไลน์';
    } else if (n) {
        pill.className = 'sending';
        $('#syncText').textContent = flushTask ? `กำลังส่ง ${n} รายการ…` : `รอส่ง ${n} รายการ`;
    }
}

function applyQueueToState() {
    queue.forEach(q => {
        if (q.action === 'update') applyLocal(q.body.id, q.body.field, q.body.value);
        else if (q.action === 'confirm') applyConfirm(q.body.id, q.body.zone, q.body.value);
    });
}

function showScreen(id) {
    if (id !== 'loginScreen' && !auth) return;
    ['loginScreen', 'menuScreen', 'backSubMenuScreen', 'frontSubMenuScreen', 'appScreen'].forEach(screen => {
        document.getElementById(screen).style.display = screen === id ? (id === 'appScreen' ? 'block' : 'flex') : 'none';
    });
}

function showUser() {
    document.querySelectorAll('[data-account-name]').forEach(el => { el.textContent = auth?.nickname || ''; });
    document.querySelectorAll('[data-role-label]').forEach(el => {
        el.dataset.role = auth?.role || '';
        el.textContent = auth ? (auth.role === 'admin' ? 'ADMIN · แอดมิน' : 'USER · ผู้ใช้งาน') : '';
    });
    document.querySelectorAll('[data-permission]').forEach(el => { el.hidden = !auth?.permissions[el.dataset.permission]; });
    $('#staffLimits').hidden = auth?.role !== 'staff';
    $('[data-add-product]').hidden = !canManageProducts();
}

function requireLogin(message = '', canRetry = false) {
    if ($('#sf-dashboard').open) $('#sf-dashboard').close();
    if (auth && queue.length) {
        message = `${message || 'กรุณาเข้าสู่ระบบอีกครั้ง'} · มี ${queue.length} รายการที่ยังส่งไม่สำเร็จจากรอบก่อน`;
    }
    auth = null;
    queue = [];
    state.groups = [];
    zone = 'menu';
    currentEdit = null;
    query = '';
    $('#q').value = '';
    statusFilter = 'all';
    selectedGroupZone = '';
    selectedGroupId = '';
    refreshGroupFilter([]);
    collapsedGroups.clear();
    renderedGroups = '';
    $('#groups').textContent = '';
    closeSmartModal();
    closeAddProductModal();
    closeScan();
    for (const selector of ['#accountDialog', '#voiceDialog']) {
        const dialog = $(selector);
        if (dialog.open) dialog.close();
    }
    showUser();
    updateSyncPill();
    $('#loginMessage').textContent = message;
    $('#retryMobileSession').hidden = !canRetry;
    showScreen('loginScreen');
}

function startSession(data) {
    if (!['admin', 'staff'].includes(data.role) || !data.queueOwner || !data.permissions) {
        throw new ApiError('ตรวจสอบสิทธิ์ไม่สำเร็จ กรุณาลองใหม่', 502);
    }
    auth = data;
    const saved = LS.get(queueKey(auth.queueOwner), []);
    queue = Array.isArray(saved) ? saved : [];
    const cache = LS.get(cacheKey(auth.queueOwner), null);
    state.groups = Array.isArray(cache?.groups) ? cache.groups : [];
    applyQueueToState();
    showUser();
    showScreen('menuScreen');
    updateSyncPill();
    loadData();
    flushQueue();
}

async function authenticate(action, body) {
    if (sessionBusy) return;
    sessionBusy = true;
    const submit = $('#mobileLoginForm button[type="submit"]');
    submit.disabled = true;
    showLoading();
    try {
        startSession(await api(action, body));
    } catch (e) {
        requireLogin(action === 'me' && e.status === 401 ? '' : e.message, e.status === 0 || e.status >= 500);
    } finally {
        $('#loginPin').value = '';
        submit.disabled = false;
        sessionBusy = false;
        hideLoading();
    }
}

async function logout() {
    const session = auth;
    if (!session) return;
    const button = $('#mobileLogout');
    if (button.disabled) return;
    button.disabled = true;
    $('#accountMessage').textContent = '';
    try {
        await flushQueue();
        if (auth !== session) return;
        if (queue.length && !confirm(`ยังมี ${queue.length} รายการที่ไม่ได้ส่ง ต้องการทิ้งรายการเหล่านี้และออกจากระบบหรือไม่?`)) {
            $('#accountMessage').textContent = 'เชื่อมต่ออินเทอร์เน็ตเพื่อส่งรายการก่อนออกจากระบบ';
            return;
        }
        await api('logout', {});
        LS.del(queueKey(session.queueOwner));
        LS.del(cacheKey(session.queueOwner));
        queue = [];
        requireLogin('ออกจากระบบแล้ว');
    } catch (error) {
        if (auth === session) $('#accountMessage').textContent = error.message;
    } finally {
        button.disabled = false;
    }
}

function initMobileSession() {
    $('#mobileLoginForm').addEventListener('submit', (event) => {
        event.preventDefault();
        const nickname = $('#loginNickname').value.trim();
        const pin = $('#loginPin').value.trim();
        if (!nickname || !pin) {
            $('#loginMessage').textContent = 'กรุณาระบุชื่อผู้ใช้งานและรหัส PIN';
            return;
        }
        authenticate('login', { nickname, pin });
    });
    $('#retryMobileSession').onclick = () => authenticate('me');
    $('#mobileLogout').onclick = logout;
    document.querySelectorAll('[data-account]').forEach(button => {
        button.onclick = () => {
            if (!auth) return;
            $('#accountMessage').textContent = '';
            $('#accountDialog').showModal();
        };
    });

    window.addEventListener('online', () => {
        netOk = true;
        if (auth) { loadData(); flushQueue(); }
        else if (!$('#retryMobileSession').hidden) authenticate('me');
    });
    window.addEventListener('offline', () => { netOk = false; updateSyncPill(); });
    setInterval(loadData, 3000);
    setInterval(flushQueue, 5000);
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/mobile/sw.js', { scope: '/mobile' }).catch(() => {});
    authenticate('me');
}

window.toggleGroup = (groupId) => {
    if (collapsedGroups.has(groupId)) collapsedGroups.delete(groupId);
    else collapsedGroups.add(groupId);
    render(); 
};

window.openZone = (selectedZone) => {
    if (!auth) return;
    document.querySelectorAll('[data-area]').forEach(row => {
        row.classList.toggle('is-recent', row.dataset.area === selectedZone);
    });
    if (selectedZone === 'back') {
        showScreen('backSubMenuScreen');
        zone = "menu_back";
        return;
    }
    if (selectedZone === 'front') {
        showScreen('frontSubMenuScreen');
        zone = "menu_front";
        return;
    }
    zone = selectedZone;
    showScreen('appScreen');
    const titles = {booth: "Booth", main: "MAIN"};
    $("#zoneTitle").innerText = titles[zone];
    render();
};

window.openBackSubZone = (subZone) => {
    if (!auth) return;
    zone = subZone;
    showScreen('appScreen');
    const titles = {back_syrup: "Syrup & CO2", back_component: "Component", back_daily: "Daily"};
    $("#zoneTitle").innerText = titles[zone];
    render();
};

window.openFrontSubZone = (val) => {
    if (!auth) return;
    if (val === 'show') {
        zone = 'front_show';
        $("#zoneTitle").innerText = "ตัวโชว์ (หน้าร้าน)";
    } else {
        zone = 'front';
        currentMachine = val;
        $("#zoneTitle").innerText = `หน้าร้าน - C${val}`;
    }
    showScreen('appScreen');
    render();
};

window.goBackMenu = () => {
    if (zone.startsWith('back_')) {
        showScreen('backSubMenuScreen');
        zone = "menu_back";
    } else if (zone === 'front' || zone === 'front_show') {
        showScreen('frontSubMenuScreen');
        zone = "menu_front";
    } else {
        showScreen('menuScreen');
        zone = "menu";
    }
};

window.goBackToMainMenu = () => {
    showScreen('menuScreen');
    zone = "menu";
};

$('#btn-mobile-dashboard').onclick = () => {
    if (auth) window.SFStockDashboard.open(api);
};

async function loadData() {
    const session = auth;
    if (!session) return;
    try {
        const data = await api('read');
        if (auth !== session) return;
        state.groups = data.groups;
        LS.set(cacheKey(session.queueOwner), { groups: data.groups });
        applyQueueToState();
        if (!isEditingField && !zone.startsWith('menu')) render();
    } catch { /* ใช้ข้อมูลล่าสุดของเซสชันที่ยืนยันแล้วเมื่อออฟไลน์ */ }
}

/** โซนปัจจุบันสำหรับสถานะยืนยัน (หน้าร้านแยกตามเครื่อง) */
const zoneKey = () => zone === 'front' ? 'front_' + currentMachine : zone;
const isConfirmed = (p) => !!(p.confirmedZones && p.confirmedZones[zoneKey()]);

function applyLocal(id, field, val) {
    const i = findItem(id); if (!i) return;
    if(field === 'back_box') i.zones.back.boxQty = val;
    else if(field === 'back_piece') i.zones.back.pieceQty = val;
    else if(field === 'fg_open') i.fg_open = val;
    else if(field === 'fg_add') i.fg_add = val;
    else if(field === 'front_1') i.zones.front.m1 = val;
    else if(field === 'front_2') i.zones.front.m2 = val;
    else if(field === 'front_3') i.zones.front.m3 = val;
    else if(field === 'front_show') { if(!i.zones.front) i.zones.front={}; i.zones.front.show = val; }
    else if(field === 'booth') i.booth = val;
    else if(field === 'main') i.main = val;
}
function applyConfirm(id, zk, on) {
    const i = findItem(id); if (!i) return;
    if (!i.confirmedZones || Array.isArray(i.confirmedZones)) i.confirmedZones = {};
    if (on) i.confirmedZones[zk] = { by: auth?.nickname || '', at: '' }; else delete i.confirmedZones[zk];
}

function updateDB(id, field, value) {
    if (!auth) return;
    let val = parseFloat(value) || 0;
    if(val < 0) val = 0;
    val = Math.round(val * 10000) / 10000;
    applyLocal(id, field, val);
    enqueue({ key: `u:${id}:${field}`, action: 'update', body: { id, field, value: val } });
}

const ICON_CHECK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>`;

function stepperRow(p, field, label, qty) {
    const description = esc(`${label} ${p.name}`);
    return `<div class="step-row">
        <span class="lbl">${label}</span>
        <div class="stepper">
            <button class="minus" data-control="${p.id}-${field}-minus" onclick="adj('${p.id}', '${field}', -1)" aria-label="ลด ${description}">−</button>
            <button class="val" data-control="${p.id}-${field}-value" onclick="openSmartEdit('${p.id}', '${field}', ${qty})" aria-label="แก้จำนวน ${description} (${qty})" title="${qty}">${qty}</button>
            <button class="plus" data-control="${p.id}-${field}-plus" onclick="adj('${p.id}', '${field}', 1)" aria-label="เพิ่ม ${description}">+</button>
        </div>
    </div>`;
}

function countRow(p, total, controls, totalLabel = 'รวม') {
    const confirmed = isConfirmed(p);
    return `<div class="count-row${confirmed ? ' confirmed' : ''}" role="listitem">
        <div class="product-name">${esc(p.name)}${p.sku && p.sku !== '-' ? `<span class="product-sku">${esc(p.sku)}</span>` : ''}</div>
        <div class="row-total">${totalLabel}<strong>${total}</strong></div>
        <div class="row-controls">${controls}</div>
        <button class="confirm-btn${confirmed ? ' done' : ''}" data-control="${p.id}-confirm" onclick="confirmItem('${p.id}')" aria-pressed="${confirmed}" aria-label="ยืนยันการนับ ${esc(p.name)}">${confirmed ? `${ICON_CHECK}นับแล้ว` : 'ยืนยัน'}</button>
    </div>`;
}

function clearZeroOnFocus(input) {
    if (input.value !== '' && Number(input.value) === 0) input.value = '';
}

function beginCountEntry(input) {
    isEditingField = true;
    input.dataset.startQuantity = input.value;
    clearZeroOnFocus(input);
}

function commitCountEntry(input, id, field) {
    const current = Number(input.value);
    if (current === Number(input.dataset.startQuantity)) return;
    updateDB(id, field, input.value);
    input.dataset.startQuantity = String(current);
}

function endCountEntry(input) {
    if (input.value === '') input.value = '0';
    isEditingField = false;
}

function countInput(p, label, field, value, variant = '') {
    return `<label class="count-input ${variant}"><span>${label}</span>
        <input type="number" inputmode="decimal" step="any" aria-label="${esc(`${label} ${p.name}`)}" value="${value}" onfocus="beginCountEntry(this)" onchange="commitCountEntry(this, '${p.id}', '${field}')" onblur="endCountEntry(this)">
    </label>`;
}

function stockGroup(g, total, done, rows) {
    const collapsed = collapsedGroups.has(g.id);
    return `<section class="stock-group">
        <button class="grp-head" data-control="group-${g.id}" aria-expanded="${!collapsed}" aria-controls="group-${g.id}" onclick="toggleGroup('${g.id}')">
            <span class="name">${esc(g.name)}</span><span class="meta">${done}/${total}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></span>
        </button>
        <div id="group-${g.id}" class="count-list" role="list"${collapsed ? ' hidden' : ''}>${rows}</div>
    </section>`;
}

// ---------- ความคืบหน้า + ตัวกรองสถานะ (แสดงผลเท่านั้น) ----------
function updateProgress(total, done) {
    lastCounts = { total, done };
    const pct = total ? Math.round(done / total * 100) : 0;
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('cnt-all', total); set('cnt-done', done); set('cnt-todo', total - done);
    const fill = document.getElementById('progressFill'); if (fill) fill.style.width = pct + '%';
    set('progressText', total ? (done === total ? 'ครบแล้ว' : `${pct}%`) : '–');
    const box = document.getElementById('progressBox'); if (box) box.classList.toggle('complete', total > 0 && done === total);
    document.querySelectorAll('.chip').forEach(c => { const on = c.dataset.f === statusFilter; c.classList.toggle('on', on); c.setAttribute('aria-pressed', on); });
}
window.setStatusFilter = (f) => { statusFilter = f; render(); window.scrollTo({ top: 0 }); };

let selectedGroupZone = '';
let selectedGroupId = '';
let renderedGroupOptions = '';
let renderedGroups = '';

function eligibleGroups() {
    const groups = [];
    state.groups.forEach(g => {
        const groupName = g.name.toUpperCase();
        let items = g.items;

        const isFrontGroup = groupName.includes('FG') || groupName.includes('COMBO') || groupName.includes('KIOS') || groupName.includes('PROMOTION');

        if (zone === 'front' || zone === 'front_show') {
            if (!isFrontGroup && !groupName.includes('CON-STD')) return; 
        } 
        else if (zone.startsWith('back_')) {
            if (isFrontGroup) return; 
            items = items.filter(p => {
                const n = p.name.toUpperCase();
                if (zone === 'back_syrup') {
                    return n.includes('SYRUP') || n.includes('CO2') || n.includes('FUZE') || n.includes('10L') || n.includes('20L') || n.includes('BIB') || n.includes('TANK');
                }
                if (zone === 'back_component') {
                    return n.includes('CORN') || n.includes('OIL') || n.includes('SALT') || n.includes('CHEESE') || n.includes('PAPRIKA') || n.includes('CARAMEL') || n.includes('BUTTER') || n.includes('KAPRAO') || n.includes('CHICKEN') || n.includes('KANGSOM') || groupName.includes('COMPONENT') || groupName.includes('INGREDIENT');
                }
                if (zone === 'back_daily') {
                    return n.includes('CUP') || n.includes('LID') || n.includes('BOX') || n.includes('BAG') || n.includes('ZIPLOCK') || n.includes('BUCKET') || n.includes('BOWL') || n.includes('CARD') || n.includes('MINT') || n.includes('JELLY') || groupName.includes('DAILY') || groupName.includes('PACKAGING');
                }
                return true;
            });
        }

        if (items.length) groups.push({ group: g, items, done: items.filter(isConfirmed).length });
    });
    return groups;
}

function refreshGroupFilter(groups) {
    const select = $('#groupFilter');
    const options = '<option value="">ทุกหมวด</option>' + groups.map(({ group }) =>
        `<option value="${esc(group.id)}">${esc(group.name)}</option>`).join('');
    if (options !== renderedGroupOptions) {
        select.innerHTML = options;
        renderedGroupOptions = options;
    }
    if (select.value !== selectedGroupId) select.value = selectedGroupId;
    select.disabled = groups.length === 0;
    select.dataset.filtered = String(selectedGroupId !== '');
}

$('#groupFilter').onchange = (event) => {
    selectedGroupId = event.target.value;
    if (selectedGroupId) collapsedGroups.delete(selectedGroupId);
    render();
    window.scrollTo({ top: 0 });
};

function render() {
    if (!auth || zone.startsWith('menu')) return;

    const root = $('#groups');
    const q = query.trim().toLowerCase();
    const activeZone = zoneKey();
    const groups = eligibleGroups();
    if (activeZone !== selectedGroupZone) {
        selectedGroupZone = activeZone;
        selectedGroupId = '';
    }
    const selectedGroup = groups.find(({ group }) => group.id === selectedGroupId);
    if (!selectedGroup) selectedGroupId = '';
    refreshGroupFilter(groups);

    let groupsHtml = '';
    let zoneTotal = 0;
    let zoneDone = 0;

    groups.forEach(({ group, items, done }) => {
        zoneTotal += items.length;
        zoneDone += done;
        if (selectedGroup && group.id !== selectedGroupId) return;

        let visibleItems = items.filter(p => !q || p.name.toLowerCase().includes(q) || (p.sku && p.sku.toLowerCase().includes(q)));
        if (statusFilter === 'todo') visibleItems = visibleItems.filter(p => !isConfirmed(p));
        else if (statusFilter === 'done') visibleItems = visibleItems.filter(isConfirmed);
        if (!visibleItems.length) return;

        const html = visibleItems.map(p => {
            let contentHtml = '';
            let totalDisplay = 0;
            let totalLabel = 'รวม';

            if (zone.startsWith('back_')) {
                const totalBack = (p.zones.back.boxQty * p.unitPerBox) + p.zones.back.pieceQty;
                totalDisplay = parseFloat(totalBack.toFixed(4));
                const component = zone === 'back_component';
                contentHtml = `<div class="count-controls">${stepperRow(p, 'back_box', component ? 'Store Daily' : 'ลัง', p.zones.back.boxQty)}${stepperRow(p, 'back_piece', component ? 'ชั่งกิโล (เศษ)' : 'เศษ', p.zones.back.pieceQty)}</div>`;
            } 
            else if (zone === 'front') {
                const fgOpen = p.fg_open || 0; const fgAdd = p.fg_add || 0;
                const m1 = p.zones.front?.m1 || 0; const m2 = p.zones.front?.m2 || 0; const m3 = p.zones.front?.m3 || 0; const mShow = p.zones.front?.show || 0;
                totalDisplay = parseFloat((m1 + m2 + m3 + mShow).toFixed(4)); 
                const currentMachineQty = p.zones.front?.['m' + currentMachine] || 0;
                totalLabel = 'CLOSE รวม';
                contentHtml = `<div class="fg-grid">
                    ${countInput(p, 'OPEN', 'fg_open', fgOpen)}
                    ${countInput(p, 'ADD', 'fg_add', fgAdd)}
                    ${countInput(p, `C${currentMachine}`, `front_${currentMachine}`, currentMachineQty, 'machine')}
                </div>`;
            } 
            else if (zone === 'front_show') {
                totalDisplay = p.zones.front?.show || 0;
                contentHtml = countInput(p, 'จำนวนตัวโชว์', 'front_show', totalDisplay, 'solo');
            }
            else if (zone === 'booth') {
                totalDisplay = p.booth || 0;
                contentHtml = countInput(p, 'จำนวนใน Booth', 'booth', totalDisplay, 'solo');
            } 
            else if (zone === 'main') {
                totalDisplay = p.main || 0;
                contentHtml = countInput(p, 'จำนวนใน MAIN', 'main', totalDisplay, 'solo');
            }

            return countRow(p, totalDisplay, contentHtml, totalLabel);
        }).join('');

        groupsHtml += stockGroup(group, items.length, done, html);
    });

    updateProgress(zoneTotal, zoneDone);

    if (!groupsHtml) {
        if (q) groupsHtml = `<div class="empty">ไม่พบสินค้าที่ค้นหา</div>`;
        else if (zoneTotal === 0) groupsHtml = `<div class="empty">ยังไม่มีสินค้าในพื้นที่นี้${canManageProducts() ? ' แตะ “เพิ่มสินค้า” เพื่อเพิ่มรายการ' : ''}</div>`;
        else if (statusFilter === 'todo') {
            const title = selectedGroup ? 'นับครบหมวดที่เลือกแล้ว' : 'นับครบทุกรายการแล้ว';
            const done = selectedGroup?.done ?? zoneDone;
            const total = selectedGroup?.items.length ?? zoneTotal;
            groupsHtml = `<div class="all-done">${ICON_CHECK}<h4>${title}</h4><p>ยืนยันแล้ว ${done} จาก ${total} รายการ</p><button class="utility-btn" onclick="setStatusFilter('all')">ดูทุกสถานะ</button></div>`;
        } else if (statusFilter === 'done') groupsHtml = `<div class="empty">${selectedGroup ? 'หมวดนี้ยังไม่มีรายการที่ยืนยัน' : 'ยังไม่มีรายการที่ยืนยัน'}</div>`;
    }

    if (groupsHtml !== renderedGroups) {
        const focused = document.activeElement.dataset.control;
        root.innerHTML = groupsHtml;
        renderedGroups = groupsHtml;
        if (focused) root.querySelector(`[data-control="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
}

window.adj = (id, field, d) => { let current = 0; state.groups.forEach(g => g.items.forEach(i => { if(i.id===id) { if(field === 'back_box') current = i.zones.back.boxQty; else if(field === 'back_piece') current = i.zones.back.pieceQty; }})); updateDB(id, field, current + d); render(); };
window.confirmItem = (id) => {
    if (!auth) return;
    const p = findItem(id); if (!p) return;
    const zk = zoneKey(); const nowConfirmed = !isConfirmed(p);
    applyConfirm(id, zk, nowConfirmed);
    enqueue({ key: `c:${id}:${zk}`, action: 'confirm', body: { id, zone: zk, value: nowConfirmed ? 1 : 0 } });
    render();
    const left = lastCounts.total - lastCounts.done;
    showToast(!nowConfirmed ? "ยกเลิกการยืนยันแล้ว" : (left === 0 ? "นับครบทุกรายการแล้ว" : `ยืนยันแล้ว · เหลืออีก ${left} รายการ`));
};
function showToast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("is-show"); setTimeout(() => t.classList.remove("is-show"), 1500); }

$("#q").oninput = (e) => { query = e.target.value; render(); };
$("#q").onfocus = () => { isEditingField = true; };
$("#q").onblur = () => { isEditingField = false; };

const CALC_CONFIG = { 'syrup10': { title: "Syrup 10 ลิตร", tare: 0.6, net: 12.0, unit: "กล่อง" }, 'syrup20': { title: "Syrup 20 ลิตร", tare: 0.82, net: 25.0, unit: "กล่อง" }, 'co2': { title: "CO2 (ถัง 9กก.)", tare: 11.5, net: 9.5, unit: "ถัง" }, 'fuze': { title: "Fuze Tea (10Kg)", tare: 0.6, net: 10.0, unit: "กล่อง" }, 'corn': { title: "Corn Chip", unit: "หน่วย (Each)" } };
function detectType(name) { const n = name.toLowerCase(); if ((n.includes('corn') || n.includes('popcorn')) && !n.includes('oil')) return 'corn'; if (n.includes('co2')) return 'co2'; if (n.includes('fuze')) return 'fuze'; if (n.includes('syrup') || n.includes('fanta') || n.includes('coke') || n.includes('sprite') || n.includes('10l') || n.includes('20l')) return (n.includes('20l') || n.includes('20 l')) ? 'syrup20' : 'syrup10'; return null; }

window.openSmartEdit = (id, field, currentVal, name) => {
    if (!auth) return;
    name = name ?? (findItem(id)?.name || '');
    isEditingField = true;
    currentEdit = { id, field };
    const type = detectType(name);
    $("#modalTitle").innerText = name;
    $("#smartModal").style.display = 'flex';

    let calculator = '';
    if (type === 'corn') {
        calculator = `<div class="calc-panel two">
            <div><label for="inp-tray">ถาด (× 0.4)</label><input id="inp-tray" type="number" inputmode="decimal" step="any" onfocus="clearZeroOnFocus(this)" oninput="runMobileCalc('corn')"></div>
            <div><label for="inp-bag">ถุง (× 1)</label><input id="inp-bag" type="number" inputmode="decimal" step="any" onfocus="clearZeroOnFocus(this)" oninput="runMobileCalc('corn')"></div>
        </div>`;
    } else if (type) {
        calculator = `<div class="calc-panel">
            <label for="inp-weight">น้ำหนักที่ชั่งได้ (กก.) → แปลงเป็น${CALC_CONFIG[type].unit}</label>
            <input id="inp-weight" type="number" inputmode="decimal" step="any" onfocus="clearZeroOnFocus(this)" oninput="runMobileCalc('${type}')">
        </div>`;
    }

    const quantity = Number(currentVal) || '';
    $("#modalContent").innerHTML = `${calculator}<div class="calc-result-box" onclick="focusHugeInput()">
        <label for="inp-final" class="calc-result-unit">จำนวนที่นับได้ (แตะเพื่อแก้)</label>
        <input id="inp-final" type="number" step="any" class="calc-input-huge" value="${quantity}" inputmode="decimal" onfocus="clearZeroOnFocus(this)">
        <div class="calc-result-unit u">${type ? CALC_CONFIG[type].unit : 'ชิ้น'}</div>
    </div>`;
    focusHugeInput();
};
window.focusHugeInput = () => { document.getElementById('inp-final')?.focus(); };
window.runMobileCalc = (type) => { let res = 0; if(type === 'corn') { const t = parseFloat($("#inp-tray").value)||0; const b = parseFloat($("#inp-bag").value)||0; res = (t * 0.4) + b; } else { const w = parseFloat($("#inp-weight").value)||0; const cfg = CALC_CONFIG[type]; if(w > cfg.tare) res = (w - cfg.tare) / cfg.net; } $("#inp-final").value = res > 0 ? res.toFixed(4) : 0; };
window.clearAllInputs = () => { const inputs = ["inp-weight", "inp-tray", "inp-bag"]; inputs.forEach(id => { const el = document.getElementById(id); if(el) el.value = ""; }); const final = document.getElementById("inp-final"); if(final) { final.value = ""; final.focus(); } };
window.saveSmartValue = () => { if (!auth || !currentEdit) return; const finalVal = parseFloat($("#inp-final").value) || 0; if(!isNaN(finalVal)) { updateDB(currentEdit.id, currentEdit.field, finalVal); isEditingField = false; render(); closeSmartModal(); } };
window.closeSmartModal = () => { currentEdit = null; isEditingField = false; $("#smartModal").style.display = 'none'; };

// ==========================================
// 🔥 ระบบเพิ่มสินค้าใหม่ + แสกนบาร์โค้ด
// ==========================================
let html5QrcodeScanner = null;
let scanTarget = 'search'; // เก็บสถานะว่าแสกนเพื่อค้นหา หรือ แสกนเพื่อผูกบาร์โค้ด

window.openAddProductModal = () => {
    if (!canManageProducts()) return;
    if (!netOk || navigator.onLine === false) return alert('เพิ่มสินค้าต้องต่ออินเทอร์เน็ตก่อนครับ');
    isEditingField = true;
    $("#addProductModal").style.display = 'flex';
    
    let defaultGroup = "General";
    if(zone.startsWith('back_syrup')) defaultGroup = "BK - Syrup";
    else if(zone.startsWith('back_component')) defaultGroup = "BK - Component";
    else if(zone.startsWith('back_daily')) defaultGroup = "BK - Daily";
    else if(zone === 'front' || zone === 'front_show') defaultGroup = "CON-STD FG ";
    
    $("#new_group").value = defaultGroup;
};

window.closeAddProductModal = () => {
    isEditingField = false;
    $("#addProductModal").style.display = 'none';
};

window.saveNewProduct = async () => {
    if (!canManageProducts()) return;
    const session = auth;
    const g = $("#new_group").value.trim() || "General";
    const n = $("#new_name").value.trim();
    const s = $("#new_sku").value.trim() || "-";
    const u = parseFloat($("#new_unit").value) || 1;

    if(!n) return alert("กรุณาระบุชื่อสินค้าครับ");

    showLoading();
    try {
        const body = { id: 'p_' + Date.now(), group_name: g, name: n, sku: s, unit_per_box: u };
        await api('create', body);
        if (auth !== session) return;
        showToast("เพิ่มสินค้าสำเร็จ ✅");
        closeAddProductModal();
        $("#new_name").value = ""; $("#new_sku").value = "";
        await loadData();
        render();
    } catch(e) {
        if (auth === session) alert(e.message);
    } finally {
        hideLoading();
    }
};

// 🔥 ฟังก์ชันเปิดกล้องแสกน
window.startScan = (target = 'search') => {
    if (!auth || (target === 'sku' && !canManageProducts())) return;
    if (typeof Html5QrcodeScanner !== 'function') {
        showToast('สแกนบาร์โค้ดไม่ได้ ลองใหม่หรือพิมพ์บาร์โค้ด');
        return;
    }
    scanTarget = target;
    isEditingField = true;
    $("#scanModal").style.display = 'flex';
    
    // ตั้งค่าตัวแสกน
    html5QrcodeScanner = new Html5QrcodeScanner(
        "reader", { fps: 10, qrbox: {width: 250, height: 150} }, false
    );
    
    html5QrcodeScanner.render((decodedText) => {
        showToast("สแกนสำเร็จ!");
        if (scanTarget === 'sku') {
            $("#new_sku").value = decodedText; // ใส่ในช่องเพิ่มสินค้า
        } else {
            $("#q").value = decodedText; // ใส่ในช่องค้นหา
            query = decodedText;
            render();
        }
        closeScan();
    }, (error) => { /* ignore */ });
};

window.closeScan = () => {
    isEditingField = false;
    $("#scanModal").style.display = 'none';
    if (html5QrcodeScanner) {
        html5QrcodeScanner.clear().catch(() => {});
        html5QrcodeScanner = null;
    }
};

// ===================================================================
// 🎤 ระบบสั่งเพิ่ม/ลดสต็อกด้วยเสียงและข้อความผ่าน AI (เชื่อมกับ updateDB โดยตรง)
// ===================================================================
(function initSfVoiceAI() {
    if (typeof window === 'undefined') return;

    // ดึงรายชื่อสินค้าตามโซนที่เปิดอยู่ (ถ้าอยู่หน้าเมนูจะดึงทั้งหมด)
    function getItemsForAI() {
        const list = [];
        const all = [];
        state.groups.forEach(g => {
            const groupName = g.name.toUpperCase();
            const isFrontGroup = groupName.includes('FG') || groupName.includes('COMBO') || groupName.includes('KIOS') || groupName.includes('PROMOTION');

            g.items.forEach(p => {
                const basic = { id: p.id, name: p.name, sku: p.sku !== '-' ? p.sku : undefined };
                all.push(basic);

                if (zone === 'front' || zone === 'front_show') {
                    if (isFrontGroup || groupName.includes('CON-STD')) list.push(basic);
                } else if (zone.startsWith('back_')) {
                    if (isFrontGroup) return;
                    const n = p.name.toUpperCase();
                    if (zone === 'back_syrup' && (n.includes('SYRUP') || n.includes('CO2') || n.includes('FUZE') || n.includes('10L') || n.includes('20L') || n.includes('BIB') || n.includes('TANK'))) list.push(basic);
                    else if (zone === 'back_component' && (n.includes('CORN') || n.includes('OIL') || n.includes('SALT') || n.includes('CHEESE') || n.includes('PAPRIKA') || n.includes('CARAMEL') || n.includes('BUTTER') || n.includes('KAPRAO') || n.includes('CHICKEN') || n.includes('KANGSOM') || groupName.includes('COMPONENT') || groupName.includes('INGREDIENT'))) list.push(basic);
                    else if (zone === 'back_daily' && (n.includes('CUP') || n.includes('LID') || n.includes('BOX') || n.includes('BAG') || n.includes('ZIPLOCK') || n.includes('BUCKET') || n.includes('BOWL') || n.includes('CARD') || n.includes('MINT') || n.includes('JELLY') || groupName.includes('DAILY') || groupName.includes('PACKAGING'))) list.push(basic);
                } else if (zone === 'booth' || zone === 'main') {
                    list.push(basic);
                }
            });
        });
        return list.length > 0 ? list : all;
    }

    // หาชื่อ Field และค่าปัจจุบันของสินค้าตามโซนที่เปิดอยู่
    function resolveFieldAndCurrentVal(item, unitType) {
        if (zone.startsWith('back_') || zone.startsWith('menu')) {
            if (unitType === 'box') {
                return { field: 'back_box', current: parseFloat(item.zones?.back?.boxQty) || 0 };
            }
            return { field: 'back_piece', current: parseFloat(item.zones?.back?.pieceQty) || 0 };
        }
        if (zone === 'front') {
            if (unitType === 'open') return { field: 'fg_open', current: parseFloat(item.fg_open) || 0 };
            if (unitType === 'fg_add') return { field: 'fg_add', current: parseFloat(item.fg_add) || 0 };
            const mKey = 'm' + currentMachine;
            return { field: 'front_' + currentMachine, current: parseFloat(item.zones?.front?.[mKey]) || 0 };
        }
        if (zone === 'front_show') {
            return { field: 'front_show', current: parseFloat(item.zones?.front?.show) || 0 };
        }
        if (zone === 'booth') {
            return { field: 'booth', current: parseFloat(item.booth) || 0 };
        }
        if (zone === 'main') {
            return { field: 'main', current: parseFloat(item.main) || 0 };
        }
        return { field: 'back_piece', current: parseFloat(item.zones?.back?.pieceQty) || 0 };
    }

    // ประมวลผลคำสั่งที่ได้จาก AI แล้วอัปเดตลงระบบทันที
    async function executeAiCommand(spokenText, uiStatus) {
        const session = auth;
        if (!session) return;
        const requestedZone = zoneKey();
        const products = getItemsForAI();
        if (!products.length) {
            showToast('ยังไม่มีข้อมูลสินค้าในระบบ');
            return;
        }

        uiStatus('กำลังประมวลผลคำสั่ง…');

        try {
            const res = await fetch('/api/ai-stock', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-SF-Queue-Owner': session.queueOwner },
                credentials: 'same-origin',
                body: JSON.stringify({
                    text: spokenText,
                    zone: zone,
                    productList: products
                })
            });

            if (auth !== session) return;
            const data = await res.json();
            if (auth !== session) return;
            if (res.status === 401) {
                requireLogin(data.msg || data.error);
                return;
            }
            if (zoneKey() !== requestedZone) {
                uiStatus('พื้นที่นับเปลี่ยนแล้ว กรุณาส่งคำสั่งใหม่ในพื้นที่ที่ต้องการ');
                return;
            }
            if (!res.ok || !data.items || data.items.length === 0) {
                uiStatus('ไม่พบสินค้าที่ตรงกับคำสั่ง');
                return;
            }

            let updatedCount = 0;
            data.items.forEach(cmd => {
                // ค้นหาสินค้าจาก ID หรือเทียบชื่อ
                let target = findItem(cmd.id);
                if (!target && cmd.name) {
                    const searchName = cmd.name.toLowerCase();
                    for (const g of state.groups) {
                        for (const i of g.items) {
                            if (i.name.toLowerCase().includes(searchName) || searchName.includes(i.name.toLowerCase())) {
                                target = i;
                                break;
                            }
                        }
                        if (target) break;
                    }
                }

                if (target) {
                    const { field, current } = resolveFieldAndCurrentVal(target, cmd.unitType);
                    const qty = parseFloat(cmd.quantity) || 0;
                    let newVal = current;

                    if (cmd.mode === 'add') newVal = current + qty;
                    else if (cmd.mode === 'remove') newVal = Math.max(0, current - qty);
                    else if (cmd.mode === 'set') newVal = Math.max(0, qty);

                    // อัปเดตค่าและส่งเข้าคิวเซิร์ฟเวอร์ทันที
                    updateDB(target.id, field, newVal);

                    // ยืนยันรายการในโซนปัจจุบันให้อัตโนมัติ
                    if (!zone.startsWith('menu')) {
                        const zk = zoneKey();
                        applyConfirm(target.id, zk, true);
                        enqueue({ key: `c:${target.id}:${zk}`, action: 'confirm', body: { id: target.id, zone: zk, value: 1 } });
                    }
                    updatedCount++;
                }
            });

            if (updatedCount > 0) {
                render();
                uiStatus(data.summary || `อัปเดตแล้ว ${updatedCount} รายการ`);
                showToast(data.summary || `อัปเดตแล้ว ${updatedCount} รายการ`);
            } else {
                uiStatus('ไม่พบสินค้าในหมวดนี้');
            }
        } catch (err) {
            uiStatus('ส่งคำสั่งไม่สำเร็จ ตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง');
        }
    }

    const dialog = $('#voiceDialog');
    const command = $('#voiceCommand');
    const status = $('#voiceStatus');
    const mic = $('#voiceMic');
    const submit = $('#voiceForm button[type="submit"]');
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    let recognition;

    const setStatus = (message) => { status.textContent = message; };

    document.querySelectorAll('.voice-toggle').forEach(button => {
        button.onclick = () => {
            if (!auth) return;
            command.value = '';
            setStatus('');
            dialog.showModal();
        };
    });

    $('#voiceForm').onsubmit = async (event) => {
        event.preventDefault();
        const text = command.value.trim();
        if (!text || submit.disabled) return;
        submit.disabled = true;
        try {
            await executeAiCommand(text, setStatus);
        } finally {
            submit.disabled = false;
        }
    };

    mic.hidden = !SpeechRecognition;
    mic.onclick = () => {
        if (recognition) return;
        recognition = new SpeechRecognition();
        recognition.lang = 'th-TH';
        recognition.interimResults = false;

        recognition.onstart = () => {
            mic.textContent = 'กำลังฟัง…';
            setStatus('พูดชื่อสินค้าและจำนวน');
        };
        recognition.onresult = (event) => {
            command.value = event.results[0][0].transcript;
            setStatus('ตรวจข้อความก่อนกดใช้คำสั่ง');
        };
        recognition.onerror = () => setStatus('ใช้ไมโครโฟนไม่ได้ พิมพ์คำสั่งได้ที่ช่องด้านบน');
        recognition.onend = () => {
            recognition = undefined;
            mic.textContent = 'พูดคำสั่ง';
        };

        try {
            recognition.start();
        } catch {
            recognition = undefined;
            setStatus('ใช้ไมโครโฟนไม่ได้ พิมพ์คำสั่งได้ที่ช่องด้านบน');
        }
    };

    dialog.addEventListener('close', () => recognition?.abort());
})();

initMobileSession();
