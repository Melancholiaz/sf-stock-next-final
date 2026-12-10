/* Shared by the stock table and the mobile area menu. */
window.SFStockDashboard = (() => {
    const dialog = document.getElementById('sf-dashboard');
    let requestVersion = 0;
    let request;
    let scope;
    let groups;
    let history;
    let status;

    function draw() {
        const selectedName = scope.startsWith('group:') ? scope.slice(6) : null;
        const model = window.SFStockDashboardData.buildModel(groups, history, selectedName);
        const focused = dialog.contains(document.activeElement) ? document.activeElement : null;
        const attribute = ['data-dashboard-category', 'data-dashboard-retry', 'data-dashboard-close']
            .find(name => focused?.hasAttribute(name));
        window.SFStockDashboardView.render(dialog, { model, scope, ...status });
        if (attribute && dialog.open) {
            const control = dialog.querySelector('[' + attribute + ']') || dialog.querySelector('[data-dashboard-close]');
            control?.focus({ preventScroll: true });
        }
    }

    async function fetchPart(action, field, loadingKey, errorKey, version) {
        try {
            const result = await request(action);
            if (version !== requestVersion || !dialog.open) return;
            if (!Array.isArray(result[field])) throw new Error('รูปแบบข้อมูลไม่ถูกต้อง');
            if (field === 'groups') groups = result.groups;
            else history = result.history;
        } catch (error) {
            if (version !== requestVersion || !dialog.open) return;
            status[errorKey] = error.message || 'โหลดข้อมูลไม่สำเร็จ';
        }
        if (version !== requestVersion || !dialog.open) return;
        status[loadingKey] = false;
        draw();
    }

    function load(retry = false) {
        const version = ++requestVersion;
        const live = !retry || status.loading || Boolean(status.error);
        const past = !retry || status.historyLoading || Boolean(status.historyError);
        if (live) { status.loading = true; status.error = ''; }
        if (past) { status.historyLoading = true; status.historyError = ''; }
        draw();
        if (!dialog.open) dialog.showModal();
        if (live) fetchPart('read', 'groups', 'loading', 'error', version);
        if (past) fetchPart('get_dashboard_data', 'history', 'historyLoading', 'historyError', version);
    }

    dialog.addEventListener('change', event => {
        if (!event.target.matches('[data-dashboard-category]')) return;
        scope = event.target.value;
        draw();
    });
    dialog.addEventListener('click', event => {
        const categoryButton = event.target.closest('[data-dashboard-scope]');
        if (categoryButton) {
            scope = categoryButton.dataset.dashboardScope;
            draw();
            dialog.scrollTop = 0;
            dialog.querySelector('[data-dashboard-category]').focus();
        } else if (event.target.closest('[data-dashboard-retry]')) {
            load(true);
        }
    });
    dialog.addEventListener('close', () => {
        if (dialog.open) return;
        ++requestVersion;
        groups = [];
        history = [];
        request = null;
        dialog.replaceChildren();
    });

    function open(api) {
        if (dialog.open) return;
        request = api;
        scope = '';
        groups = [];
        history = [];
        status = { loading: true, historyLoading: true, error: '', historyError: '' };
        load();
    }

    return { open };
})();
