/* SF Stock dashboard markup. Data and interaction live in separate modules. */
(function () {
    'use strict';

    const number = new Intl.NumberFormat('th-TH', { maximumFractionDigits: 4 });
    const shortDate = new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    const fullDate = new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[char]);

    function formatDate(value, formatter) {
        const date = new Date(value + 'T00:00:00Z');
        return Number.isNaN(date.getTime()) ? value : formatter.format(date);
    }

    function message(text, level = '') {
        return `<p class="sf-dash-message${level ? ' ' + level : ''}">${escape(text)}</p>`;
    }

    function itemIdentity(item) {
        const category = item.categoryName || 'ไม่ระบุหมวดสินค้า';
        const sku = item.sku && item.sku !== '-' ? ` · ${item.sku}` : '';
        return `<div class="sf-dash-product">
            <strong>${escape(item.name)}</strong>
            <small>${escape(category + sku)}</small>
        </div>`;
    }

    function stockStatus(live, pending, error) {
        let content;
        if (pending || error) {
            content = message(error || 'กำลังโหลดสต็อกปัจจุบัน…', error ? 'is-error' : '');
        } else if (!live.itemCount) {
            content = message('ยังไม่มีสินค้าในหมวดที่เลือก');
        } else {
            const out = 100 * live.outCount / live.itemCount;
            const low = 100 * (live.outCount + live.lowCount) / live.itemCount;
            content = `<div class="sf-dash-breakdown">
                <div class="sf-dash-donut" aria-hidden="true" style="--out-stop:${out.toFixed(3)}%;--low-stop:${low.toFixed(3)}%">
                    <div><strong>${number.format(live.itemCount)}</strong><span>รายการ</span></div>
                </div>
                <div class="sf-dash-legend">
                    <dl>
                        <div><dt><i class="is-out"></i>หมด</dt><dd>${number.format(live.outCount)} รายการ</dd></div>
                        <div><dt><i class="is-low"></i>ใกล้หมด</dt><dd>${number.format(live.lowCount)} รายการ</dd></div>
                        <div><dt><i class="is-healthy"></i>ปกติ</dt><dd>${number.format(live.healthyCount)} รายการ</dd></div>
                    </dl>
                    <p>ยอดคงเหลือรวม <strong>${number.format(live.totalStock)}</strong></p>
                </div>
            </div>`;
        }
        return `<section class="sf-dash-card" aria-labelledby="sf-dash-status">
            <h3 id="sf-dash-status">สถานะสต็อกปัจจุบัน</h3>
            <p class="sf-dash-meta">ยอดจากคอลัมน์ TOTAL แยกตามสินค้า</p>
            ${content}
        </section>`;
    }

    function lowStockList(items, pending, error) {
        let content;
        if (pending || error) {
            content = message(error ? 'แสดงรายการไม่ได้จนกว่าจะโหลดสต็อกปัจจุบัน' : 'กำลังตรวจสินค้าใกล้หมด…');
        } else if (items.length) {
            content = `<div class="sf-dash-alerts-scroll"${items.length > 5 ? ' tabindex="0" role="region" aria-label="รายการสินค้าหมดหรือใกล้หมด"' : ''}>
                <ul class="sf-dash-alerts">
                    ${items.map(item => `<li>
                        <span class="sf-dash-tag is-${item.status === 'out' ? 'out' : 'low'}">${item.status === 'out' ? 'หมด' : 'ใกล้หมด'}</span>
                        ${itemIdentity(item)}
                        <div class="sf-dash-remaining">
                            <strong>เหลือ ${number.format(item.totalStock)}</strong>
                            <small>1 ลัง = ${number.format(item.unitPerBox)} หน่วย</small>
                        </div>
                    </li>`).join('')}
                </ul>
            </div>`;
        } else {
            content = message('ไม่มีสินค้าหมดหรือใกล้หมดในหมวดที่เลือก');
        }
        const listDetail = pending || error ? '' : ` · ${number.format(items.length)} รายการ${items.length > 5 ? ' · เลื่อนดูทั้งหมด' : ''}`;
        return `<section class="sf-dash-card sf-dash-low" aria-labelledby="sf-dash-low">
            <h3 id="sf-dash-low">รายการที่ควรเติม</h3>
            <p class="sf-dash-meta">ยอดเหลือไม่เกิน 1 ลัง${listDetail}</p>
            ${content}
        </section>`;
    }

    function ranking({ id, title, detail, items, pending, error, empty, metric, score }) {
        let content = message(empty);
        if (pending || error) {
            content = message(error ? 'โหลดรายการจัดอันดับไม่สำเร็จ' : 'กำลังโหลดรายการจัดอันดับ…');
        } else if (items.length) {
            const ranked = items.slice(0, 5);
            const max = Math.max(1, ...ranked.map(metric));
            content = `<ol class="sf-dash-ranking">
                ${ranked.map(item => `<li>
                    ${itemIdentity(item)}
                    <div class="sf-dash-score">${score(item)}</div>
                    <span class="sf-dash-rank-bar" aria-hidden="true"><i style="--rank-size:${(100 * metric(item) / max).toFixed(2)}%"></i></span>
                </li>`).join('')}
            </ol>`;
        }
        return `<section class="sf-dash-card" aria-labelledby="${id}">
            <h3 id="${id}">${title}</h3>
            <p class="sf-dash-meta">${detail}</p>
            ${content}
        </section>`;
    }

    function categorySummary(items) {
        if (items.length < 2) return '';
        return `<section class="sf-dash-card sf-dash-wide" aria-labelledby="sf-dash-summary">
            <h3 id="sf-dash-summary">สรุปตามหมวดสินค้า</h3>
            <p class="sf-dash-meta">สต็อกปัจจุบัน · เลือกชื่อหมวดเพื่อดูรายละเอียด</p>
            <table class="sf-dash-summary">
                <thead><tr>
                    <th scope="col">หมวดสินค้า</th>
                    <th scope="col">รายการ</th>
                    <th scope="col">หมด</th>
                    <th scope="col">ใกล้หมด</th>
                    <th scope="col">DAILY</th>
                </tr></thead>
                <tbody>
                    ${items.map(item => `<tr>
                        <th scope="row"><button type="button" data-dashboard-scope="group:${escape(item.name)}">${escape(item.label)}</button></th>
                        <td>${number.format(item.itemCount)}</td>
                        <td${item.outCount ? ' class="is-out"' : ''}>${number.format(item.outCount)}</td>
                        <td${item.lowCount ? ' class="is-low"' : ''}>${number.format(item.lowCount)}</td>
                        <td>${number.format(item.dailyTotal)}</td>
                    </tr>`).join('')}
                </tbody>
            </table>
        </section>`;
    }

    function stockTrend(trend, pending, error) {
        const first = trend[0];
        const last = trend[trend.length - 1];
        const hasData = trend.some(point => point.totalStock !== null);
        let content;
        if (pending || error) {
            content = message(error || 'กำลังโหลดประวัติยอดสต็อก…', error ? 'is-error' : '');
        } else if (!trend.length) {
            content = message('ยังไม่มีวันที่บันทึกยอดสต็อก');
        } else if (!hasData) {
            content = message('ยังไม่พบหมวดที่เลือกในวันที่บันทึกยอด');
        } else {
            const max = Math.max(1, ...trend.map(point => point.totalStock ?? 0));
            content = `<figure class="sf-dash-chart">
                <ol aria-label="ยอดสต็อกรวมแยกตามวันที่บันทึก" style="--days:${trend.length}">
                    ${trend.map(point => {
                        const label = formatDate(point.date, fullDate);
                        const value = point.totalStock === null ? 'ไม่มีข้อมูล' : number.format(point.totalStock);
                        const bar = point.totalStock === null ? '' : `<i style="--stock-height:${(point.totalStock * 100 / max).toFixed(3)}%"></i>`;
                        return `<li>
                            <span class="sf-dash-chart-bar" aria-hidden="true">${bar}</span>
                            <time title="${escape(label)}" datetime="${escape(point.date)}">${escape(formatDate(point.date, shortDate))}</time>
                            <strong${point.totalStock === null ? ' class="is-missing"' : ''}>${value}</strong>
                        </li>`;
                    }).join('')}
                </ol>
                <figcaption>ยอด TOTAL รวมในแต่ละวันที่บันทึก${trend.some(point => point.totalStock === null) ? ' · ช่องว่างคือวันที่ไม่มีหมวดนี้' : ''}</figcaption>
            </figure>`;
        }
        const coverage = first && !pending && !error
            ? first === last
                ? `บันทึกล่าสุด ${escape(formatDate(first.date, fullDate))}`
                : `${escape(formatDate(first.date, fullDate))} ถึง ${escape(formatDate(last.date, fullDate))}`
            : 'ประวัติสูงสุด 7 วันบันทึกล่าสุด';
        return `<section class="sf-dash-card sf-dash-wide" aria-labelledby="sf-dash-trend">
            <h3 id="sf-dash-trend">แนวโน้มยอดสต็อก</h3>
            <p class="sf-dash-meta">${coverage}</p>
            ${content}
        </section>`;
    }

    function render(dialog, { model, scope = '', loading = false, error = '', historyLoading = false, historyError = '' }) {
        const liveDetail = error ? 'โหลดสต็อกปัจจุบันไม่สำเร็จ' : loading ? 'กำลังโหลดสต็อกปัจจุบัน…' : 'สต็อกปัจจุบัน';
        const historyDetail = historyError
            ? 'โหลดประวัติไม่สำเร็จ'
            : historyLoading ? 'กำลังโหลดประวัติ…' : `ประวัติ ${number.format(model.historyDayCount)} วันบันทึก`;
        const scopes = [{ value: '', label: 'ทุกหมวดสินค้า' }].concat(
            model.categories.map(category => ({ value: 'group:' + category.name, label: category.label })),
        );
        const options = scopes.map(option => `<option value="${escape(option.value)}"${option.value === scope ? ' selected' : ''}>${escape(option.label)}</option>`).join('');
        const retry = error || historyError ? '<button class="sf-dash-retry" type="button" data-dashboard-retry>ลองโหลดอีกครั้ง</button>' : '';
        dialog.innerHTML = `<header class="sf-dash-header">
            <div class="sf-dash-title">
                <h2 id="sf-dashboard-title">แดชบอร์ดสต็อก</h2>
                <form method="dialog"><button class="sf-dash-close" type="submit" data-dashboard-close aria-label="ปิดแดชบอร์ด">×</button></form>
            </div>
            <div class="sf-dash-toolbar">
                <div>
                    <label for="sf-dash-category">หมวดสินค้า</label>
                    <select id="sf-dash-category" data-dashboard-category${scopes.length === 1 ? ' disabled' : ''}>${options}</select>
                </div>
                <p role="status">${liveDetail} · ${historyDetail}</p>
                ${retry}
            </div>
        </header>
        <div class="sf-dash-grid">
            ${stockStatus(model.live, loading, error)}
            ${lowStockList(model.lowStock, loading, error)}
            ${ranking({
                id: 'sf-dash-daily', title: 'สินค้าขายดี', detail: 'สูงสุด 5 รายการตามยอด DAILY ปัจจุบัน',
                items: model.dailyLeaders, pending: loading, error, empty: 'ยังไม่มีสินค้าในหมวดนี้ที่มียอด DAILY',
                metric: item => item.daily,
                score: item => `<strong>${number.format(item.daily)}</strong><small>ยอด DAILY</small>`,
            })}
            ${ranking({
                id: 'sf-dash-popularity', title: 'สินค้ายอดนิยม', detail: 'สูงสุด 5 รายการตามจำนวนวันที่มียอดขายใน 7 วันบันทึกล่าสุด',
                items: model.popularity, pending: historyLoading, error: historyError,
                empty: model.historyDayCount ? 'ยังไม่มียอดขายย้อนหลังในหมวดที่เลือก' : 'ยังไม่มีวันที่บันทึกยอดสำหรับจัดอันดับ',
                metric: item => item.soldDays,
                score: item => `<strong>${number.format(item.soldDays)} จาก ${number.format(model.historyDayCount)} วัน</strong><small>รวม DAILY ${number.format(item.totalDaily)}</small>`,
            })}
            ${loading || error ? '' : categorySummary(model.categorySummary)}
            ${stockTrend(model.trend, historyLoading, historyError)}
        </div>`;
        return {
            category: dialog.querySelector('[data-dashboard-category]'),
            retry: dialog.querySelector('[data-dashboard-retry]'),
        };
    }

    window.SFStockDashboardView = { render };
}());
