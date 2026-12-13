/** SF Stock Desktop – ล็อกอิน, สิทธิ์แอดมิน, ประวัติการแก้ไข, สำรองข้อมูล */
const API_URL = "/api";
let state = { groups: [] };
let isHistoryMode = false;
let currentHistoryId = null;
let currentCalcTarget = null;
let historyRequest = 0;
let auth = null;
const categorySelection = { current: '', history: '' };
let categoryOptionsMarkup;

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const $id = (x) => document.getElementById(x);
const can = (permission) => auth?.permissions?.[permission] === true;
const roleLabel = (role) => role === 'admin' ? 'ADMIN · แอดมิน' : 'USER · ผู้ใช้งาน';

class ApiError extends Error { constructor(msg, status) { super(msg); this.status = status; } }
async function request(action, body, extraQuery) {
    const session = auth;
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (session && action !== 'login' && action !== 'me') {
        headers['X-SF-Queue-Owner'] = session.queueOwner;
    }
    let res;
    try {
        res = await fetch(`${API_URL}?action=${action}${extraQuery}`, {
            method: body ? 'POST' : 'GET',
            headers,
            body: body ? JSON.stringify(body) : undefined,
            credentials: 'same-origin',
            cache: 'no-store',
        });
    } catch (e) { throw new ApiError('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้', 0); }

    if (session !== auth) throw new ApiError('สถานะการเข้าสู่ระบบเปลี่ยนแล้ว', 401);
    if (res.status === 401 && session && action !== 'login') {
        showLogin('กรุณาเข้าสู่ระบบอีกครั้ง');
    }
    return res;
}

async function api(action, body = null, extraQuery = '') {
    const res = await request(action, body, extraQuery);
    let data = null; try { data = await res.json(); } catch(e) {}
    if (!res.ok || !data || data.status !== 'success') throw new ApiError(data?.msg || `เซิร์ฟเวอร์ผิดพลาด (${res.status})`, res.status);
    return data;
}

let toastTimer = null;
function toast(msg, isErr = false) {
    const t = $id('toast'); t.textContent = msg; t.className = 'show' + (isErr ? ' err' : '');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.className = '', isErr ? 4000 : 2000);
}

function showLogin(message = '') {
    auth = null;
    state = { groups: [] };
    categorySelection.current = '';
    categorySelection.history = '';
    currentHistoryId = null;
    currentCalcTarget = null;
    isHistoryMode = false;
    historyRequest++;
    auditRows = [];
    $id('inventory-body').replaceChildren();
    $id('th-compare')?.remove();
    filterStockGroups();
    $id('login-pin').value = '';
    $id('login-nickname').value = '';
    $id('user-nick').textContent = '';
    $id('user-nick').title = '';
    $id('user-role').textContent = '';
    delete $id('user-role').dataset.role;
    $id('user-chip').hidden = true;
    $id('topbar').inert = true;
    $id('stock-page').hidden = true;
    $id('permissions-dialog').close();
    if ($id('sf-dashboard').open) $id('sf-dashboard').close();
    for (const id of ['history-banner', 'history-modal', 'calc-modal', 'admin-modal']) {
        $id(id).classList.add('hidden');
    }
    $id('login-overlay').hidden = false;
    $id('session-status').hidden = true;
    $id('btn-session-retry').hidden = true;
    $id('login-form').hidden = false;
    $id('login-err').textContent = message;
    $id('login-err').hidden = !message;
    $id('login-nickname').focus();
}

function useSession(data) {
    auth = data;
    $id('user-nick').textContent = auth.nickname;
    $id('user-nick').title = auth.nickname;
    $id('user-role').textContent = roleLabel(auth.role);
    $id('user-role').dataset.role = auth.role;
    $id('permissions-identity').textContent = `${auth.nickname} · ${roleLabel(auth.role)}`;
    document.querySelectorAll('[data-permission]').forEach(button => {
        button.hidden = !button.dataset.permission.split(' ').some(can);
    });
    document.querySelectorAll('[data-capability]').forEach(label => {
        label.textContent = can(label.dataset.capability) ? '· ใช้ได้' : '· เฉพาะแอดมิน';
    });
    $id('manage-products-column').hidden = !can('manageProducts');
    $id('btn-save-daily').disabled = false;
    $id('btn-add').disabled = false;
    $id('login-overlay').hidden = true;
    $id('user-chip').hidden = false;
    $id('topbar').inert = false;
    $id('stock-page').hidden = false;
    renderTable();
    loadData();
}

async function checkSession() {
    const status = $id('session-status');
    status.hidden = false;
    status.textContent = 'กำลังตรวจสอบการเข้าสู่ระบบ…';
    $id('btn-session-retry').hidden = true;
    try {
        useSession(await api('me'));
    } catch (e) {
        if (e.status === 401) {
            showLogin();
        } else {
            status.textContent = e.message;
            $id('btn-session-retry').hidden = false;
        }
    }
}

async function handleLogin(event) {
    event.preventDefault();
    const error = $id('login-err');
    const button = $id('btn-login');
    error.hidden = true;
    button.disabled = true;
    try {
        const nickname = $id('login-nickname').value.trim();
        const pin = $id('login-pin').value;
        useSession(await api('login', { nickname, pin }));
    } catch (e) {
        error.textContent = e.message;
        error.hidden = false;
    } finally {
        $id('login-pin').value = '';
        button.disabled = false;
    }
}

async function handleLogout() {
    const button = $id('btn-logout');
    button.disabled = true;
    try {
        await api('logout', {});
        showLogin();
    } catch (e) {
        if (e.status !== 401) toast(e.message, true);
    } finally {
        button.disabled = false;
    }
}

document.addEventListener('DOMContentLoaded', () => {
    $id('login-form').onsubmit = handleLogin;
    $id('btn-logout').onclick = handleLogout;
    $id('btn-permissions').onclick = () => $id('permissions-dialog').showModal();
    $id('btn-session-retry').onclick = checkSession;
    $id('inventory-category').onchange = (event) => {
        categorySelection[isHistoryMode ? 'history' : 'current'] = event.target.value;
        renderTable();
        $id('inventory-scroll').scrollTop = 0;
    };
    checkSession();
    setInterval(() => { if(!isHistoryMode && auth) loadData(); }, 3000);
    window.addEventListener('focus', async () => {
        const session = auth;
        if (!session) return;
        try {
            const current = await api('me');
            if (session === auth && current.queueOwner !== session.queueOwner) showLogin('บัญชีที่ใช้บนเบราว์เซอร์นี้เปลี่ยนแล้ว กรุณาเข้าสู่ระบบอีกครั้ง');
        } catch (e) { /* คำขอ 401 จะเปิดหน้าเข้าสู่ระบบ */ }
    });

    const btnAdd = $id('btn-add'); if(btnAdd) btnAdd.onclick = addRow;
    const btnSaveDaily = $id('btn-save-daily'); if(btnSaveDaily) btnSaveDaily.onclick = saveDailyStock;
    const btnHistory = $id('btn-history'); if(btnHistory) btnHistory.onclick = openHistoryModal;
    $id('btn-dashboard').onclick = () => {
        if (auth) window.SFStockDashboard.open(api);
    };

    const dateEl = $id('current-date-display');
    if(dateEl) dateEl.textContent = new Date().toLocaleDateString('th-TH');
});

/** กำลังพิมพ์ในตารางหรือเปิดหน้าต่างอยู่ → ยังไม่วาดตารางใหม่ (กันค่าที่พิมพ์หาย) */
function isBusy() {
    const a = document.activeElement;
    if (a?.closest?.('#inventory-body')) return true;
    return !$id('calc-modal').classList.contains('hidden');
}

async function loadData() {
    if(isHistoryMode || !auth) return;
    const session = auth;
    const version = historyRequest;
    try {
        const data = await api('read');
        if (session !== auth || version !== historyRequest || isHistoryMode) return;
        state.groups = data.groups;
        state.loaded = true;
        if (!isBusy()) renderTable();
    } catch (e) {
        if (session !== auth || version !== historyRequest || isHistoryMode || state.loaded) return;
        state.loadError = true;
        renderTable();
    }
}

async function updateDB(id, field, value) {
    if (!auth || (isHistoryMode && !can('manageHistory')) || (field === 'unit_per_box' && !can('manageProducts'))) return;
    let val = parseFloat(value) || 0;
    if(val < 0) val = 0;
    if (field === 'unit_per_box' && val <= 0) {
        toast('จำนวนชิ้นต่อลังต้องมากกว่า 0', true);
        renderTable();
        return;
    }

    state.groups.forEach(g => g.items.forEach(i => {
        if(i.id === id) {
            if(field === 'unit_per_box') i.unitPerBox = val;
            else if(field === 'back_box') i.zones.back.boxQty = val;
            else if(field === 'back_piece') i.zones.back.pieceQty = val;
            else if(field === 'front_show') { if(!i.zones.front) i.zones.front={}; i.zones.front.show = val; }
            else if(field === 'front_1') { if(!i.zones.front) i.zones.front={}; i.zones.front.m1 = val; }
            else if(field === 'front_2') { if(!i.zones.front) i.zones.front={}; i.zones.front.m2 = val; }
            else if(field === 'front_3') { if(!i.zones.front) i.zones.front={}; i.zones.front.m3 = val; }
            else if(field === 'c3') i.c3 = val;
            else if(field === 'daily') i.daily = val;
            else if(field === 'office') i.office = val;
            else if(field === 'booth') i.booth = val;
            else if(field === 'main') i.main = val;
            else if(field === 'damage') i.damage = val;
        }
    }));

    renderTable();
    if(!isHistoryMode) {
        try { await api('update', { id, field, value: val }); }
        catch (e) { toast('บันทึกไม่สำเร็จ: ' + e.message, true); loadData(); }
    }
}

function updateFront3Total(id, value) {
    if (!auth || (isHistoryMode && !can('manageHistory'))) return;
    const total = Math.max(0, Math.round((parseFloat(value) || 0) * 10000) / 10000);
    const item = state.groups.flatMap(group => group.items).find(product => product.id === id);
    if (!item) return;
    if (!item.zones.front) item.zones.front = {};
    item.zones.front.m3 = total;
    item.c3 = 0;
    renderTable();
    if (!isHistoryMode) {
        api('update_front_c3_total', { id, value: total })
            .catch(error => { toast('บันทึกไม่สำเร็จ: ' + error.message, true); loadData(); });
    }
}

function stockRowTotals(item) {
    const front = item.zones.front || {};
    const front3 = (parseFloat(front.m3) || 0) + (parseFloat(item.c3) || 0);
    const quantities = {
        show: parseFloat(front.show) || 0,
        c1: parseFloat(front.m1) || 0,
        c2: parseFloat(front.m2) || 0,
        c3: front3,
        daily: parseFloat(item.daily) || 0,
        office: parseFloat(item.office) || 0,
        booth: parseFloat(item.booth) || 0,
        main: parseFloat(item.main) || 0,
        damage: parseFloat(item.damage) || 0,
    };
    quantities.total = parseFloat(Object.values(quantities).reduce((sum, value) => sum + value, 0).toFixed(4));
    return quantities;
}

function updateZoneTotal(gid, pid, zone, value) { 
    const group = state.groups.find(g => g.id === gid); 
    const item = group?.items.find(i => i.id === pid); 
    if(!item) return;
    
    let newTotal = parseFloat(value) || 0;
    if(zone === 'back') {
        const unit = item.unitPerBox || 1;
        const box = Math.floor(newTotal / unit);
        const piece = parseFloat((newTotal % unit).toFixed(4));
        updateDB(pid, 'back_box', box); 
        updateDB(pid, 'back_piece', piece);
    } 
}

function detectProductType(name) {
    const n = name.toLowerCase();
    if (n.includes('corn') || n.includes('popcorn')) return 'corn';
    if (n.includes('co2')) return 'co2';
    if (n.includes('syrup') || n.includes('fanta') || n.includes('coke') || n.includes('sprite')) {
        if (n.includes('20l') || n.includes('20 l')) return 'syrup20';
        return 'syrup10';
    }
    return null;
}

const ZONE_LABEL = { back_syrup: 'Syrup', back_component: 'Component', back_daily: 'Daily', front_1: 'เครื่อง 1', front_2: 'เครื่อง 2', front_3: 'เครื่อง 3', front_show: 'ตัวโชว์', booth: 'Booth', main: 'MAIN' };
function confBadge(item) {
    const z = item.confirmedZones && !Array.isArray(item.confirmedZones) ? Object.entries(item.confirmedZones) : [];
    if (!z.length || isHistoryMode) return '';
    const tip = z.map(([k, v]) => `${ZONE_LABEL[k] || k}: ${v.by || ''} ${v.at ? v.at.slice(11, 16) : ''}`).join('\n');
    return `<span class="conf-badge" title="${esc(tip)}">✓ ${z.length}</span>`;
}

const categoryKey = (group) => 'group:' + (group.name ?? '');

function filterStockGroups() {
    const { groups } = state;
    const mode = isHistoryMode ? 'history' : 'current';
    const picker = $id('inventory-category');
    const options = new Map(groups.map(group => [categoryKey(group), group.name || 'ไม่ระบุหมวดสินค้า']));
    const optionsMarkup = '<option value="">ทุกหมวดสินค้า</option>' +
        Array.from(options, ([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join('');
    if (optionsMarkup !== categoryOptionsMarkup) {
        picker.innerHTML = optionsMarkup;
        categoryOptionsMarkup = optionsMarkup;
    }

    if (state.loaded && categorySelection[mode] && !options.has(categorySelection[mode])) {
        categorySelection[mode] = '';
        $id('inventory-scroll').scrollTop = 0;
    }
    const selected = categorySelection[mode];
    const selectedValue = options.has(selected) ? selected : '';
    if (picker.value !== selectedValue) picker.value = selectedValue;
    picker.disabled = !options.size;

    const shown = selectedValue ? groups.filter(group => categoryKey(group) === selectedValue) : groups;
    const count = shown.reduce((total, group) => total + group.items.length, 0);
    const all = selectedValue ? groups.reduce((total, group) => total + group.items.length, 0) : count;
    const message = !state.loaded ? '' : selectedValue ? `แสดง ${count} จาก ${all} รายการ` : `แสดง ${count} รายการ`;
    const status = $id('inventory-category-status');
    if (status.textContent !== message) status.textContent = message;
    return shown;
}

function renderTable() {
    const tbody = document.getElementById('inventory-body'); if (!tbody) return; tbody.innerHTML = "";
    const comparison = state.comparisonTotals;
    const compareHeader = document.getElementById('th-compare');
    if (compareHeader && !comparison) compareHeader.remove();
    else if (!compareHeader && comparison) {
        document.querySelector("#inventory-table thead .group-band").insertAdjacentHTML('beforeend', '<th scope="col" rowspan="2" id="th-compare" class="h-compare">COMPARE<small>เทียบไฟล์เก่า</small></th>');
    }
    const editable = auth && (!isHistoryMode || can('manageHistory'));
    const manageProducts = can('manageProducts');
    $id('manage-products-column').hidden = !manageProducts;
    const colSpan = 12 + Number(Boolean(comparison)) + Number(manageProducts);
    const shownGroups = filterStockGroups();
    if (!shownGroups.length) {
        let message = 'ยังไม่มีรายการสินค้า';
        if (!state.loaded) message = state.loadError ? 'โหลดรายการสินค้าไม่สำเร็จ กำลังลองใหม่' : 'กำลังโหลดรายการสินค้า…';
        tbody.innerHTML = `<tr><td class="inventory-empty" colspan="${colSpan}">${message}</td></tr>`;
        return;
    }

    shownGroups.forEach(group => {
        tbody.innerHTML += `<tr class="group-row"><td colspan="${colSpan}">${esc(group.name)}<span class="count">${group.items.length} รายการ</span></td></tr>`;
        
        group.items.forEach((item, index) => {
            const unit = item.unitPerBox || 1;
            const id = esc(JSON.stringify(item.id));
            const groupId = esc(JSON.stringify(group.id));
            const quantityInput = (label, field, value, css = '') => {
                const attrs = editable ? `onchange="updateDB(${id}, '${field}', this.value)"` : 'readonly';
                return `<input type="number" step="any" class="cell-input ${css}" value="${esc(value)}" aria-label="${label} ${esc(item.name)}" ${attrs}>`;
            };
            
            const totals = stockRowTotals(item);
            const { show: mShow, c1, c2, c3, daily, office, booth, main, damage, total } = totals;

            const calcType = detectProductType(item.name);
            const calcBtn = (calcType && editable && !isHistoryMode) ? `<button type="button" class="btn-calc-tiny" onclick="openAutoCalc(${id}, '${calcType}', 'main')" title="คำนวณ ${esc(item.name)}" aria-label="คำนวณ ${esc(item.name)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 8h8m-8 5h2m4 0h2m-8 4h2m4 0h2"/></svg></button>` : '';
            const unitValue = manageProducts && editable
                ? `<input type="number" step="any" class="unit-input" value="${esc(unit)}" aria-label="จำนวนชิ้นต่อลัง ${esc(item.name)}" onchange="updateDB(${id}, 'unit_per_box', this.value)">`
                : `<span class="unit-text">${esc(unit)}</span>`;
            const deleteBtn = isHistoryMode ? '' : `<button onclick="deleteItem(${groupId}, ${id})" class="btn-del" title="ลบสินค้า" aria-label="ลบ ${esc(item.name)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg></button>`;

            let compareHtml = '';
            const excelVal = comparison?.get(compareName(item.name));
            if (excelVal !== undefined) {
                const diff = parseFloat((total - excelVal).toFixed(4));
                if (diff === 0) compareHtml = `<td><div class="cmp cmp-eq">ตรงกัน (${excelVal})</div></td>`;
                else if (diff > 0) compareHtml = `<td><div class="cmp cmp-up">+${diff} (เก่า: ${excelVal})</div></td>`;
                else compareHtml = `<td><div class="cmp cmp-down">${diff} (เก่า: ${excelVal})</div></td>`;
            } else if (comparison) { compareHtml = `<td style="text-align:center; color:#B6C0CD;">–</td>`; }

            const tr = document.createElement('tr');
            tr.className = isHistoryMode ? "item-row is-history" : "item-row";
            
            tr.innerHTML = `
                <td class="col-idx">${index+1}</td>
                <td class="col-name">
                    <div class="p-name">${esc(item.name)}${confBadge(item)}</div>
                    <div class="p-meta">1 ลัง = ${unitValue} ชิ้น</div>
                </td>
                <td class="z-show">${quantityInput('SHOW ตัวโชว์', 'front_show', mShow, 'show')}</td>
                <td class="z-c1">${quantityInput('C1 หน้าร้าน', 'front_1', c1, 'strong')}</td>
                <td class="z-c2">${quantityInput('C2 หน้าร้าน', 'front_2', c2, 'strong')}</td>
                <td class="z-c3">${editable ? `<input type="number" step="any" class="cell-input strong" value="${esc(c3)}" aria-label="C3 หน้าร้าน ${esc(item.name)}" onchange="updateFront3Total(${id}, this.value)">` : `<span class="cell-value" aria-label="C3 หน้าร้าน ${esc(item.name)}">${c3}</span>`}</td>
                <td class="z-daily">${quantityInput('DAILY ขาย', 'daily', daily)}</td>
                <td class="z-office">${quantityInput('OFFICE', 'office', office)}</td>
                <td class="z-booth">${quantityInput('BOOTH', 'booth', booth)}</td>
                <td class="z-main"><div class="main-wrap">${quantityInput('MAIN สต็อก', 'main', main)}${calcBtn}</div></td>
                <td class="z-damage">${quantityInput('ชำรุด Damage', 'damage', damage)}</td>
                <td class="z-total">${total}</td>
                ${manageProducts ? `<td style="text-align:center">${deleteBtn}</td>` : ''}
                ${compareHtml}
            `;
            tbody.appendChild(tr);
        });
    });
}

const CALC_CONFIG = {
    'syrup10': { title: "Syrup 10 ลิตร", tare: 0.45, net: 12.55, unit: "กล่อง" },
    'syrup20': { title: "Syrup 20 ลิตร", tare: 0.82, net: 25.2, unit: "กล่อง" },
    'co2':     { title: "CO2 (ถัง 9กก.)", tare: 11.5, net: 9.5, unit: "ถัง" },
    'corn':    { title: "Corn Chip", unit: "หน่วย (Each)" }
};

function openAutoCalc(id, type, field) {
    if (!auth || isHistoryMode) return;
    currentCalcTarget = { id, field, type };
    const config = CALC_CONFIG[type];
    document.getElementById('calc-title').innerText = config.title;
    document.getElementById('calc-unit-display').innerText = config.unit;
    document.getElementById('calc-modal').classList.remove('hidden');
    const container = document.getElementById('calc-inputs');
    container.innerHTML = (type === 'corn') ? 
        `<div class="calc-field"><label>จำนวนถาด (× 0.4)</label><input id="inp-tray" type="number" step="any" placeholder="0" oninput="liveCalc()"></div>
         <div class="calc-field"><label>จำนวนถุง</label><input id="inp-bag" type="number" step="any" placeholder="0" oninput="liveCalc()"></div>` :
        `<div class="calc-field"><label>น้ำหนักที่ชั่งได้ (กก.)</label><input id="inp-weight" type="number" step="any" placeholder="0.00" oninput="liveCalc()" autofocus></div>`;
    document.getElementById('calc-result').innerText = "0";
}

function liveCalc() {
    if (!currentCalcTarget) return;
    const type = currentCalcTarget.type;
    let result = 0;
    if (type === 'corn') {
        result = (parseFloat(document.getElementById('inp-tray').value) || 0) * 0.4 + (parseFloat(document.getElementById('inp-bag').value) || 0); 
    } else {
        const weight = parseFloat(document.getElementById('inp-weight').value) || 0;
        const cfg = CALC_CONFIG[type];
        if (weight > cfg.tare) result = (weight - cfg.tare) / cfg.net;
    }
    document.getElementById('calc-result').innerText = result > 0 ? result.toFixed(4) : "0";
}

function applyCalcResult() {
    if (!currentCalcTarget) return;
    updateDB(currentCalcTarget.id, currentCalcTarget.field, document.getElementById('calc-result').innerText);
    renderTable(); closeCalcModal();
}

function closeCalcModal() { document.getElementById('calc-modal').classList.add('hidden'); }

async function saveDailyStock(){
    if(!can('manageHistory') || isHistoryMode) return;
    if(!confirm("บันทึกยอดวันนี้?\n\nระบบจะเก็บยอดปัจจุบันเป็นประวัติ และล้างสถานะ \"ยืนยันแล้ว\" ทุกโซน เพื่อเริ่มนับรอบใหม่")) return;
    try { const d = await api('save_history', {}); toast(`✅ บันทึกวันที่ ${d.date} แล้ว · ล้างสถานะยืนยัน ${d.reset} รายการ`); loadData(); }
    catch (e) { toast('บันทึกไม่สำเร็จ: ' + e.message, true); }
}

async function openHistoryModal(){
    if (!auth) return;
    const historyList = $id('history-list');
    historyList.textContent = 'กำลังโหลด…';
    $id('history-modal').classList.remove('hidden');
    try {
        const { list } = await api('get_history_list');
        historyList.innerHTML = list.map(entry => {
            const displayDate = new Date(entry.record_date).toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
            return `<button class="hist-item" onclick="loadHistoryItem(${esc(JSON.stringify(entry.id))})"><span class="dot"></span>${esc(displayDate)}</button>`;
        }).join('') || 'ยังไม่มีประวัติที่บันทึกไว้';
    } catch (e) {
        historyList.textContent = e.message;
    }
}

async function loadHistoryItem(id){
    if (!auth) return;
    const version = ++historyRequest;
    try {
        const data = await api('get_history_detail', null, `&id=${encodeURIComponent(id)}`);
        if (version !== historyRequest || !auth) return;
        if (!isHistoryMode) categorySelection.history = categorySelection.current;
        state = { groups: data.data, loaded: true };
        isHistoryMode = true;
        currentHistoryId = id;
        $id('history-modal').classList.add('hidden');
        const banner = $id('history-banner');
        const editable = can('manageHistory');
        banner.innerHTML = `<span>ประวัติวันที่ <b>${esc(data.date)}</b> · ${editable ? 'แก้ยอดย้อนหลังได้' : 'ดูอย่างเดียว'}</span>
            <div class="actions">
                ${editable ? '<button id="btn-save-history" type="button">บันทึกยอดย้อนหลัง</button>' : ''}
                <button type="button" onclick="exitHistoryMode()">กลับหน้าปัจจุบัน</button>
            </div>`;
        if (editable) $id('btn-save-history').onclick = saveHistoryChanges;
        banner.classList.remove('hidden');
        $id('btn-save-daily').disabled = true;
        $id('btn-add').disabled = true;
        renderTable();
        $id('inventory-scroll').scrollTop = 0;
    } catch (e) {
        if (version === historyRequest) toast(e.message, true);
    }
}

async function saveHistoryChanges() {
    if (!isHistoryMode || !currentHistoryId || !can('manageHistory')) return;
    const button = $id('btn-save-history');
    if (button.disabled || !confirm('บันทึกการแก้ไขยอดย้อนหลังใช่ไหม?')) return;
    button.disabled = true;
    try {
        await api('update_history_record', { id: currentHistoryId, groups: state.groups });
        toast('บันทึกยอดย้อนหลังแล้ว');
    } catch (e) {
        toast(e.message, true);
    } finally {
        button.disabled = false;
    }
}

function exitHistoryMode(){
    historyRequest++;
    isHistoryMode = false;
    currentHistoryId = null;
    state = { groups: [] };
    $id('history-banner').classList.add('hidden');
    $id('btn-save-daily').disabled = false;
    $id('btn-add').disabled = false;
    renderTable();
    $id('inventory-scroll').scrollTop = 0;
    loadData();
}
async function addRow(){
    if (!can('manageProducts') || isHistoryMode) return;
    const n = prompt("ชื่อสินค้า:"); if(!n || !n.trim()) return;
    const g = prompt("หมวดหมู่:", "สินค้าทั่วไป"); if(g === null) return;
    const u = prompt("บรรจุต่อลัง (ชิ้น):", "1"); if(u === null) return;
    try { await api('create', { id: 'p_' + Date.now(), group_name: g.trim() || 'สินค้าทั่วไป', name: n.trim(), sku: '-', unit_per_box: parseFloat(u) || 1 }); toast('เพิ่มสินค้าแล้ว'); loadData(); }
    catch (e) { toast(e.message, true); }
}
async function deleteItem(gid,pid){
    if (!can('manageProducts') || isHistoryMode) return;
    const item = state.groups.find(g => g.id === gid)?.items.find(i => i.id === pid);
    if(!confirm(`ลบ "${item?.name || 'สินค้านี้'}"?\n(ข้อมูลเดิมจะถูกเก็บไว้ในประวัติการแก้ไข)`)) return;
    try { await api('delete', { id: pid }); toast('ลบแล้ว'); loadData(); }
    catch (e) { toast(e.message, true); }
}

function exportExactExcel() {
    if(!state.groups || state.groups.length === 0) return alert("ไม่มีข้อมูล");
    const ws_data = [
        ["#", "รายการสินค้า", "หน้าร้าน", "", "", "", "คลัง", "", "", "", "ชำรุด", "รวมทุกจุดเก็บ"],
        ["", "", "SHOW", "C1", "C2", "C3", "DAILY", "OFFICE", "BOOTH", "MAIN", "DAMAGE", "ตามสูตรด้านล่าง"]
    ];
    let rowCount = 1;
    state.groups.forEach(group => {
        ws_data.push([group.name, "", "", "", "", "", "", "", "", "", "", ""]);
        group.items.forEach((item) => {
            const amounts = stockRowTotals(item);
            ws_data.push([rowCount++, item.name, amounts.show, amounts.c1, amounts.c2, amounts.c3,
                amounts.daily, amounts.office, amounts.booth, amounts.main, amounts.damage, amounts.total]);
        });
    });

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(ws_data);
    const range = XLSX.utils.decode_range(ws['!ref']);
    ws['!merges'] = [
        { s: { r: 0, c: 0 }, e: { r: 1, c: 0 } },
        { s: { r: 0, c: 1 }, e: { r: 1, c: 1 } },
        { s: { r: 0, c: 2 }, e: { r: 0, c: 5 } },
        { s: { r: 0, c: 6 }, e: { r: 0, c: 9 } },
        { s: { r: 0, c: 10 }, e: { r: 1, c: 10 } },
        { s: { r: 0, c: 11 }, e: { r: 1, c: 11 } },
    ];
    const colors = { header: "0F3987", group: "E5EEF9", front: "DFF4FA", stock: "E8EFFB", damage: "F9E9E8", total: "D8F1F7" };

    for (let R = range.s.r; R <= range.e.r; ++R) {
        for (let C = range.s.c; C <= range.e.c; ++C) {
            const addr = XLSX.utils.encode_cell({r: R, c: C});
            if (!ws[addr]) continue;
            let style = { font: { name: "Sarabun", sz: 11 }, border: { top: {style:"thin",color:{rgb:"E5E7EB"}}, bottom: {style:"thin",color:{rgb:"E5E7EB"}}, left: {style:"thin",color:{rgb:"E5E7EB"}}, right: {style:"thin",color:{rgb:"E5E7EB"}} }, alignment: { vertical: "center", horizontal: "center" } };
            if (C === 1) style.alignment.horizontal = "left";
            if (R <= 1) {
                const isFront = (R === 0 && C === 2) || (R === 1 && C >= 2 && C <= 5);
                const isStock = (R === 0 && C === 6) || (R === 1 && C >= 6 && C <= 9);
                const isDamage = C === 10;
                const isTotal = C === 11;
                style.fill = { fgColor: { rgb: isTotal ? colors.total : isDamage ? colors.damage : isFront ? colors.front : isStock ? colors.stock : colors.header } };
                style.font = { bold: true, color: { rgb: R === 0 ? "FFFFFF" : "17385F" } };
            }
            else if (ws[XLSX.utils.encode_cell({r: R, c: 0})]?.v && !ws[XLSX.utils.encode_cell({r: R, c: 1})]?.v) { style.fill = { fgColor: { rgb: colors.group } }; style.font = { bold: true }; style.alignment.horizontal = "left"; }
            else {
                if (C >= 2 && C <= 5) style.fill = { fgColor: { rgb: colors.front } };
                else if (C >= 6 && C <= 9) style.fill = { fgColor: { rgb: colors.stock } };
                else if (C === 10) style.fill = { fgColor: { rgb: colors.damage } };
                else if (C === 11) { style.fill = { fgColor: { rgb: colors.total } }; style.font = { bold: true, color: { rgb: "1E40AF" } }; }
            }
            ws[addr].s = style;
        }
    }
    ws['!cols'] = [{wch:5}, {wch:40}, ...Array.from({ length: 10 }, () => ({ wch: 12 }))];
    XLSX.utils.book_append_sheet(wb, ws, "StockData");
    XLSX.writeFile(wb, `SF_Stock_Report_${new Date().toISOString().slice(0,10)}.xlsx`);
}

async function importAndCompareExcel(input) { const file = input.files[0]; if (!file) return; const reader = new FileReader(); reader.onload = function(e) { const data = new Uint8Array(e.target.result); const workbook = XLSX.read(data, {type: 'array'}); const firstSheet = workbook.Sheets[workbook.SheetNames[0]]; const rows = XLSX.utils.sheet_to_json(firstSheet, {header: 1}); let headerRowIndex = -1; for(let i = 0; i < Math.min(rows.length, 20); i++) { const row = rows[i]; if (row && row.some(cell => cell && (cell.toString().toUpperCase().includes("PRODUCT") || cell.toString().includes("รายการสินค้า")))) { headerRowIndex = i; break; } } if (headerRowIndex === -1) { alert("❌ ไม่พบตารางสินค้า"); input.value = ""; return; } const jsonData = XLSX.utils.sheet_to_json(firstSheet, { range: headerRowIndex, defval: "" }); if(jsonData.length > 0) compareDataWithSystem(jsonData); else alert("❌ ไม่พบข้อมูล"); input.value = ""; }; reader.readAsArrayBuffer(file); }
const compareName = (name) => String(name ?? '').trim().replace(/\s+/g, ' ');
function compareDataWithSystem(excelData) {
    const totals = new Map();
    for (const row of excelData) {
        const keys = Object.keys(row);
        const nameKey = keys.find(key => key.toUpperCase().includes('PRODUCT') || key.includes('รายการสินค้า'));
        const totalKey = keys.find(key => key.toUpperCase().includes('TOTAL') || key.includes('นับได้'));
        if (nameKey && row[nameKey]) totals.set(compareName(row[nameKey]), parseFloat(row[totalKey]) || 0);
    }

    state.comparisonTotals = totals;
    const matchCount = state.groups.reduce((count, group) => {
        return count + group.items.filter(item => totals.has(compareName(item.name))).length;
    }, 0);
    renderTable();
    alert(`✅ เปรียบเทียบเรียบร้อย! เจอ: ${matchCount} รายการ`);
}

// ===================================================================
// 🛡️ เครื่องมือแอดมิน: ประวัติการแก้ไข / สำรองข้อมูล / เปลี่ยนรหัส
// ===================================================================
const ACTION_LABEL = { update: 'แก้ตัวเลข', confirm: 'ยืนยัน', unconfirm: 'ยกเลิกยืนยัน', create: 'เพิ่มสินค้า', delete: 'ลบสินค้า',
    save_history: 'บันทึกวันนี้', login: 'เข้าสู่ระบบ', backup: 'สำรองข้อมูล', change_pin: 'เปลี่ยน PIN', change_admin_password: 'เปลี่ยนรหัสแอดมิน', install: 'ติดตั้งระบบ', edit_history: 'แก้ประวัติ' };
const FIELD_LABEL = { ...ZONE_LABEL, back_box: 'หลังร้าน (ลัง)', back_piece: 'หลังร้าน (เศษ)', front_1: 'C1 หน้าร้าน', front_2: 'C2 หน้าร้าน', front_3: 'C3 หน้าร้าน', 'front_3+c3': 'C3 หน้าร้าน', front_show: 'SHOW หน้าร้าน',
    fg_open: 'OPEN', fg_add: 'ADD', c3: 'C3 เดิม', daily: 'DAILY', office: 'OFFICE', booth: 'BOOTH', main: 'MAIN', damage: 'ชำรุด', unit_per_box: 'ต่อลัง' };
let auditRows = [];
const ADMIN_TABS = { audit: 'viewAudit', backup: 'exportBackup', pin: 'changePin' };

function openAdmin(tab = Object.keys(ADMIN_TABS).find(name => can(ADMIN_TABS[name]))) {
    if (!can(ADMIN_TABS[tab])) return;
    $id('admin-modal').classList.remove('hidden');
    document.querySelectorAll('#admin-modal .tab').forEach(t => t.classList.toggle('on', t.dataset.tab === tab));
    const body = $id('admin-body');
    if (tab === 'audit') {
        body.innerHTML = `<div class="audit-tools"><input id="audit-q" placeholder="ค้นหาชื่อสินค้า หรือชื่อเล่นคนแก้" onkeydown="if(event.key==='Enter')loadAudit(true)"><button class="btn" onclick="loadAudit(true)">ค้นหา</button></div>
            <table class="audit"><thead><tr><th>เวลา</th><th>ใคร</th><th>ทำอะไร</th><th>สินค้า</th><th>ช่อง</th><th>ค่าเดิม</th><th>ค่าใหม่</th></tr></thead><tbody id="audit-body"></tbody></table>
            <div style="text-align:center; margin-top:12px;"><button class="btn" id="audit-more" onclick="loadAudit(false)">โหลดเพิ่ม</button></div>`;
        loadAudit(true);
    } else if (tab === 'backup') {
        body.innerHTML = `<p class="muted" style="margin-top:0">ข้อมูลเก็บอยู่ในฐานข้อมูลบนคลาวด์ · กดดาวน์โหลดไฟล์สำรอง (JSON) เก็บไว้ในเครื่องได้ก่อนทำอะไรสำคัญ</p>
            <button class="btn btn-primary" onclick="downloadBackup(this)">ดาวน์โหลดไฟล์สำรอง</button>`;
    } else {
        body.innerHTML = `<form id="pin-change-form">
            <p class="muted" style="margin-top:0">กรอกรหัสใหม่ 8–64 ตัวอักษรสำหรับบทบาทที่จะเปลี่ยน เซสชันอื่นของบทบาทนั้นจะต้องเข้าสู่ระบบใหม่</p>
            <div class="form-row">
                <label for="new-staff-pin">PIN สำหรับผู้ใช้งาน</label>
                <input id="new-staff-pin" type="password" autocomplete="new-password" minlength="8" maxlength="64">
            </div>
            <div class="form-row">
                <label for="new-admin-pin">PIN สำหรับแอดมิน</label>
                <input id="new-admin-pin" type="password" autocomplete="new-password" minlength="8" maxlength="64">
            </div>
            <button id="btn-change-pin" class="btn btn-primary" type="submit">บันทึก PIN ใหม่</button>
        </form>`;
        $id('pin-change-form').onsubmit = changePin;
    }
}

async function loadAudit(reset) {
    if (!can('viewAudit')) return;
    const tableBody = $id('audit-body');
    const more = $id('audit-more');
    if (!tableBody || !more) return;
    if (reset) auditRows = [];
    const q = $id('audit-q')?.value.trim() || '';
    const before = auditRows.length ? auditRows[auditRows.length - 1].id : 0;
    try {
        const d = await api('audit_log', null, `&limit=200&before=${before}&q=${encodeURIComponent(q)}`);
        if (!tableBody.isConnected) return;
        auditRows = auditRows.concat(d.rows);
        tableBody.innerHTML = auditRows.map(r => `<tr>
            <td class="muted" style="white-space:nowrap">${esc(r.at)}</td><td>${esc(r.nickname)}${r.role === 'staff+adm' ? ' <span class="muted">(ใช้รหัสแอดมิน)</span>' : (['admin', 'staff'].includes(r.role) ? ` <span class="muted">(${roleLabel(r.role)})</span>` : '')}</td>
            <td>${esc(ACTION_LABEL[r.action] || r.action)}</td><td>${esc(r.product_name || '')}</td>
            <td>${esc(FIELD_LABEL[r.field] || r.field || '')}</td>
            <td class="old">${r.action === 'delete' ? '<span class="muted">(เก็บข้อมูลเดิมไว้)</span>' : (/confirm/.test(r.action) ? '' : esc(r.old_value ?? ''))}</td>
            <td class="new">${/confirm/.test(r.action) ? '' : esc(r.new_value ?? '')}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">ไม่มีรายการ</td></tr>';
        more.style.display = d.rows.length < 200 ? 'none' : '';
    } catch (e) { toast(e.message, true); }
}

async function downloadBackup(btn) {
    if (!can('exportBackup')) return;
    if (btn) btn.disabled = true;
    try {
        const res = await request('backup_export', null, '');
        if (!res.ok) throw new Error('ดาวน์โหลดไม่สำเร็จ');
        const cd = res.headers.get('Content-Disposition') || '';
        const name = (cd.match(/filename="([^"]+)"/) || [])[1] || 'sf-stock-backup.json';
        const url = URL.createObjectURL(await res.blob());
        const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
        toast('ดาวน์โหลดไฟล์สำรองแล้ว');
    } catch (e) { toast(e.message, true); } finally { if (btn) btn.disabled = false; }
}

async function changePin(event) {
    event.preventDefault();
    if (!can('changePin')) return;
    const form = event.currentTarget;
    const button = $id('btn-change-pin');
    const staffPin = $id('new-staff-pin').value.trim();
    const adminPin = $id('new-admin-pin').value.trim();
    if (!staffPin && !adminPin) {
        toast('กรอก PIN ใหม่อย่างน้อยหนึ่งบทบาท', true);
        return;
    }
    button.disabled = true;
    try {
        await api('change_pin', { staff_pin: staffPin, admin_pin: adminPin });
        form.reset();
        toast('เปลี่ยน PIN แล้ว');
    } catch (e) {
        toast(e.message, true);
    } finally {
        button.disabled = false;
    }
}
