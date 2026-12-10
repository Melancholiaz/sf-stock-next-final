(function (global) {
    const MAX_HISTORY_DAYS = 7;
    const compareNames = new Intl.Collator('th', { numeric: true });

    function amount(value) {
        if (typeof value !== 'number' && typeof value !== 'string') return 0;
        const number = Number(value);
        return Number.isFinite(number) ? number : 0;
    }

    const round = (value) => Number(value.toFixed(4));
    const categoryLabel = (name) => name || 'ไม่ระบุหมวด';

    function readItem(item, categoryName) {
        const id = String(item.id ?? '');
        const name = String(item.name || id || 'สินค้าไม่ระบุชื่อ');
        const sku = String(item.sku ?? '-');
        const cartonSize = amount(item.unitPerBox);
        const unitPerBox = cartonSize > 0 ? cartonSize : 1;
        const back = item.zones?.back;
        const front = item.zones?.front;
        // TOTAL ตามตารางสต็อก ไม่รวม DAILY, OFFICE, BOOTH หรือ MAIN
        const c1 = round(amount(back?.boxQty) * unitPerBox + amount(back?.pieceQty));
        const c2 = round(amount(front?.m1) + amount(front?.m2) + amount(front?.m3));
        const totalStock = round(c1 + c2 + amount(front?.show) + amount(item.c3));
        return { id, name, categoryName, sku, unitPerBox, totalStock, daily: amount(item.daily) };
    }

    function readGroups(groups, categoryName, categoryNames) {
        const items = [];
        let categoryFound = categoryName === null;
        for (const group of Array.isArray(groups) ? groups : []) {
            if (typeof group?.name !== 'string' || !Array.isArray(group.items)) continue;
            if (group.items.length) categoryNames.add(group.name);
            if (categoryName !== null && group.name !== categoryName) continue;
            categoryFound = true;
            for (const item of group.items) {
                if (item && typeof item === 'object') items.push(readItem(item, group.name));
            }
        }
        return { items, categoryFound };
    }

    function recentSnapshots(history) {
        const byDate = new Map();
        for (const snapshot of Array.isArray(history) ? history : []) {
            const date = snapshot?.date;
            if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Array.isArray(snapshot.data)) continue;
            if (!byDate.has(date)) byDate.set(date, snapshot.data);
        }
        return [...byDate.entries()].sort(([a], [b]) => b.localeCompare(a)).slice(0, MAX_HISTORY_DAYS);
    }

    function productKey({ id, name, categoryName, sku }) {
        return id ? `id:${id}` : `legacy:${JSON.stringify([categoryName, name, sku])}`;
    }

    function compareItems(a, b) {
        return compareNames.compare(a.name, b.name) || a.id.localeCompare(b.id) ||
            compareNames.compare(a.categoryName, b.categoryName) || a.sku.localeCompare(b.sku);
    }

    function buildModel(currentGroups, history, categoryName = null) {
        const categoryNames = new Set();
        const { items: currentItems } = readGroups(currentGroups, categoryName, categoryNames);
        const currentByKey = new Map();
        const currentCategories = new Map();
        const dailyLeaders = [];
        const lowStock = [];
        const live = { itemCount: currentItems.length, totalStock: 0, outCount: 0, lowCount: 0, healthyCount: 0, dailyTotal: 0 };

        for (const item of currentItems) {
            const { id, name, sku, unitPerBox, totalStock, daily } = item;
            const identity = { id, name, categoryName: item.categoryName, sku };
            currentByKey.set(productKey(item), identity);
            live.totalStock += totalStock;
            const status = totalStock <= 0 ? 'out' : totalStock <= unitPerBox ? 'low' : 'healthy';
            const countKey = `${status}Count`;
            live[countKey]++;
            if (status !== 'healthy') lowStock.push({ ...identity, totalStock, unitPerBox, status });
            if (daily > 0) {
                live.dailyTotal += daily;
                dailyLeaders.push({ ...identity, daily });
            }

            if (categoryName !== null) continue;
            const groupName = item.categoryName;
            if (!currentCategories.has(groupName)) {
                currentCategories.set(groupName, {
                    name: groupName, label: categoryLabel(groupName), itemCount: 0, outCount: 0, lowCount: 0, dailyTotal: 0,
                });
            }
            const summary = currentCategories.get(groupName);
            summary.itemCount++;
            if (status !== 'healthy') summary[countKey]++;
            if (daily > 0) summary.dailyTotal += daily;
        }
        live.totalStock = round(live.totalStock);
        live.dailyTotal = round(live.dailyTotal);

        const trend = [];
        const periodSales = new Map();
        for (const [date, groups] of recentSnapshots(history)) {
            const { items, categoryFound } = readGroups(groups, categoryName, categoryNames);
            let totalStock = 0;
            for (const item of items) {
                totalStock += item.totalStock;
                if (item.daily <= 0) continue;
                const key = productKey(item);
                let sales = periodSales.get(key);
                if (!sales) {
                    const { id, name, sku, categoryName: groupName } = item;
                    const identity = currentByKey.get(key) || { id, name, categoryName: groupName, sku };
                    sales = { ...identity, soldDays: 0, totalDaily: 0, lastDate: null };
                    periodSales.set(key, sales);
                }
                if (sales.lastDate !== date) {
                    sales.soldDays++;
                    sales.lastDate = date;
                }
                sales.totalDaily += item.daily;
            }
            trend.push({ date, totalStock: categoryFound ? round(totalStock) : null, itemCount: items.length });
        }

        const popularity = [...periodSales.values()].map(({ id, name, sku, categoryName, soldDays, totalDaily }) =>
            ({ id, name, categoryName, sku, soldDays, totalDaily: round(totalDaily) }));

        return {
            categories: [...categoryNames].sort(compareNames.compare).map(name => ({ name, label: categoryLabel(name) })),
            categorySummary: [...currentCategories.values()].sort((a, b) => compareNames.compare(a.name, b.name))
                .map(summary => ({ ...summary, dailyTotal: round(summary.dailyTotal) })),
            categoryName,
            live,
            lowStock: lowStock.sort((a, b) => a.totalStock - b.totalStock || compareItems(a, b)),
            dailyLeaders: dailyLeaders.sort((a, b) => b.daily - a.daily || compareItems(a, b)),
            popularity: popularity.sort((a, b) => b.soldDays - a.soldDays || b.totalDaily - a.totalDaily || compareItems(a, b)),
            trend: trend.reverse(),
            historyDayCount: trend.length,
        };
    }

    global.SFStockDashboardData = { buildModel };
})(window);
