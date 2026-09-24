// App State Manager
class PortfolioApp {
    constructor() {
        this.products = [];
        this.theme = 'dark';

        // Collapsed institution groups (persisted)
        try {
            this.collapsedGroups = new Set(JSON.parse(localStorage.getItem('finance-portfolio-collapsed') || '[]'));
        } catch (e) {
            this.collapsedGroups = new Set();
        }

        // Quote proxy base URL (override via localStorage if your proxy runs elsewhere)
        this.proxyBase = localStorage.getItem('finance-proxy-base') || 'http://localhost:8787';

        // 类型筛选：all / 理财 / 基金 / 股票（记住上次选择）
        this.typeFilter = localStorage.getItem('finance-type-filter') || 'all';

        // 首次启动不预置任何持仓（保持空，自行录入）。
        // 如需示例数据可在此处自行添加，注意不要把真实持仓写进源码。
        this.defaultProducts = [];

        this.init();
    }

    async init() {
        this.loadSettings();
        this.setupDOMReferences();
        this.setupEventListeners();
        this.render();              // 先渲染骨架
        await this.loadProducts();  // 再从 SQLite 拉取
    }

    loadSettings() {
        const savedTheme = localStorage.getItem('finance-portfolio-theme');
        if (savedTheme) {
            this.theme = savedTheme;
        } else {
            // Check system preference
            const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
            this.theme = prefersDark ? 'dark' : 'light';
        }
        document.documentElement.setAttribute('data-theme', this.theme);
    }

    // 统一的 API 调用
    async api(path, options = {}) {
        const res = await fetch(`${this.proxyBase}/api${path}`, {
            headers: { 'Content-Type': 'application/json' },
            ...options
        });
        let data = null;
        try { data = await res.json(); } catch (e) { /* 可能无 body */ }
        if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
        return data;
    }

    // 首次加载：拉取列表；若为空则从旧 localStorage / 内置种子迁移到 SQLite
    async loadProducts() {
        try {
            let list = await this.api('/products');
            if (Array.isArray(list) && list.length === 0) {
                let seed = [];
                const old = localStorage.getItem('finance-portfolio-data');
                if (old) {
                    try { const a = JSON.parse(old); if (Array.isArray(a)) seed = a; } catch (e) { /* ignore */ }
                }
                if (seed.length === 0) seed = this.defaultProducts;
                if (seed.length > 0) {
                    list = await this.api('/import', { method: 'POST', body: JSON.stringify(seed) });
                    this.showToast('已将持仓数据导入 SQLite', 'success');
                }
            }
            this.products = list || [];
            this.serverOnline = true;
        } catch (e) {
            this.serverOnline = false;
            this.products = [];
            this.showToast(`无法连接数据服务：${e.message}。请先运行 node proxy-server.js`, 'error');
        }
        this.render();
    }

    // 拉取最新列表并重渲染（增删改后调用）
    async refreshProducts() {
        this.products = await this.api('/products');
        this.render();
    }

    setupDOMReferences() {
        // Theme toggle
        this.themeToggleBtn = document.getElementById('theme-toggle');
        
        // Modal elements
        this.productModal = document.getElementById('product-modal');
        this.netValueModal = document.getElementById('netvalue-modal');
        this.productForm = document.getElementById('product-form');
        this.netValueForm = document.getElementById('netvalue-form');
        
        // Form inputs
        this.productIdInput = document.getElementById('product-id');
        this.productNameInput = document.getElementById('product-name');
        this.productTypeSelect = document.getElementById('product-type-select');
        this.codeHint = document.getElementById('code-hint');
        this.currencySelect = document.getElementById('product-currency-select');
        this.fxRateGroup = document.getElementById('fx-rate-group');
        this.fxRateInput = document.getElementById('product-fx-rate');
        this.fxRateHint = document.getElementById('fx-rate-hint');
        this.fetchFxBtn = document.getElementById('fetch-fx-btn');
        this.institutionSelect = document.getElementById('product-institution-select');
        this.institutionNewInput = document.getElementById('product-institution-new');
        this.productCodeInput = document.getElementById('product-code');
        this.holdingSharesInput = document.getElementById('holding-shares');
        this.totalCostInput = document.getElementById('total-cost-input');
        this.costPriceInput = document.getElementById('cost-price');
        this.currentNetValueInput = document.getElementById('current-net-value');
        this.profitInput = document.getElementById('profit-input');
        
        this.netValueProductIdInput = document.getElementById('netvalue-product-id');
        this.quickNetValueInput = document.getElementById('quick-net-value');
        this.netValueProductLabel = document.getElementById('netvalue-product-label');
        
        // Trigger buttons
        this.openAddModalBtn = document.getElementById('open-add-modal');
        this.refreshAllBtn = document.getElementById('refresh-quotes');
        this.typeFilterTabs = document.getElementById('type-filter-tabs');
        this.closeModalBtn = document.getElementById('close-modal');
        this.cancelModalBtn = document.getElementById('cancel-btn');
        this.closeNetValueModalBtn = document.getElementById('close-netvalue-modal');
        this.cancelNetValueBtn = document.getElementById('cancel-netvalue-btn');
        
        // Backup buttons
        this.exportDataBtn = document.getElementById('export-data');
        this.importDataBtn = document.getElementById('import-data-btn');
        this.importFileInput = document.getElementById('import-file');
        
        // Data Displays
        this.totalAssetsEl = document.getElementById('total-assets');
        this.totalCostEl = document.getElementById('total-cost');
        this.totalProfitEl = document.getElementById('total-profit');
        this.totalYieldEl = document.getElementById('total-yield');
        
        this.holdingsTbody = document.getElementById('holdings-tbody');
        this.mobileHoldingsList = document.getElementById('mobile-holdings-list');
        this.emptyStateEl = document.getElementById('empty-state');
        
        this.toastEl = document.getElementById('toast');
    }

    setupEventListeners() {
        // Theme toggler
        this.themeToggleBtn.addEventListener('click', () => this.toggleTheme());

        // Add Product triggers
        this.openAddModalBtn.addEventListener('click', () => this.openAddModal());

        // Refresh all fund/stock quotes
        if (this.refreshAllBtn) {
            this.refreshAllBtn.addEventListener('click', () => this.refreshAllQuotes());
        }

        // 拖拽排序（桌面表格 + 移动卡片），仅限同一机构内
        this.setupDragSort(this.holdingsTbody);
        this.setupDragSort(this.mobileHoldingsList);

        // 类型筛选标签
        if (this.typeFilterTabs) {
            this.typeFilterTabs.addEventListener('click', (e) => {
                const btn = e.target.closest('.filter-tab');
                if (!btn) return;
                this.setTypeFilter(btn.getAttribute('data-filter'));
            });
        }
        this.closeModalBtn.addEventListener('click', () => this.closeProductModal());
        this.cancelModalBtn.addEventListener('click', () => this.closeProductModal());
        
        // Net Value Update triggers
        this.closeNetValueModalBtn.addEventListener('click', () => this.closeNetValueModal());
        this.cancelNetValueBtn.addEventListener('click', () => this.closeNetValueModal());
        
        // Forms submissions
        this.productForm.addEventListener('submit', (e) => this.handleProductSubmit(e));
        this.netValueForm.addEventListener('submit', (e) => this.handleNetValueSubmit(e));
        
        // Backup
        this.exportDataBtn.addEventListener('click', () => this.exportData());
        this.importDataBtn.addEventListener('click', () => this.importFileInput.click());
        this.importFileInput.addEventListener('change', (e) => this.importData(e));
        
        // Listeners for backward-calculating cost price / total cost / net value / return
        const updateCostAndProfit = () => {
            const shares = parseFloat(this.holdingSharesInput.value);
            const price = parseFloat(this.costPriceInput.value);
            const netVal = parseFloat(this.currentNetValueInput.value);
            
            if (!isNaN(shares) && !isNaN(price)) {
                this.totalCostInput.value = (shares * price).toFixed(2);
            }
            if (!isNaN(shares) && !isNaN(price) && !isNaN(netVal)) {
                this.profitInput.value = ((netVal - price) * shares).toFixed(2);
            }
        };

        const updatePriceFromCost = () => {
            const shares = parseFloat(this.holdingSharesInput.value);
            const totalCost = parseFloat(this.totalCostInput.value);
            const netVal = parseFloat(this.currentNetValueInput.value);
            
            if (!isNaN(shares) && shares > 0 && !isNaN(totalCost)) {
                const calculatedPrice = totalCost / shares;
                this.costPriceInput.value = calculatedPrice.toFixed(6);
                
                if (!isNaN(netVal)) {
                    this.profitInput.value = ((netVal - calculatedPrice) * shares).toFixed(2);
                }
            }
        };

        const updateProfitFromNetValue = () => {
            const shares = parseFloat(this.holdingSharesInput.value);
            const price = parseFloat(this.costPriceInput.value);
            const netVal = parseFloat(this.currentNetValueInput.value);
            if (!isNaN(shares) && !isNaN(price) && !isNaN(netVal)) {
                this.profitInput.value = ((netVal - price) * shares).toFixed(2);
            }
        };

        const updateNetValueFromProfit = () => {
            const shares = parseFloat(this.holdingSharesInput.value);
            const price = parseFloat(this.costPriceInput.value);
            const profit = parseFloat(this.profitInput.value);
            if (!isNaN(shares) && shares > 0 && !isNaN(price) && !isNaN(profit)) {
                this.currentNetValueInput.value = (price + (profit / shares)).toFixed(6);
            }
        };

        this.holdingSharesInput.addEventListener('input', updateCostAndProfit);
        this.costPriceInput.addEventListener('input', updateCostAndProfit);
        this.totalCostInput.addEventListener('input', updatePriceFromCost);
        this.currentNetValueInput.addEventListener('input', updateProfitFromNetValue);
        this.profitInput.addEventListener('input', updateNetValueFromProfit);
        
        // Update the code-field hint based on product type
        this.productTypeSelect.addEventListener('change', () => this.updateCodeHint());

        // Currency change: show/hide FX rate field, auto-fetch rate
        this.currencySelect.addEventListener('change', () => this.onCurrencyChange());
        this.fetchFxBtn.addEventListener('click', () => this.fetchFxIntoForm(true));

        // Toggle the "new institution" text box when选 "+ 新增机构"
        this.institutionSelect.addEventListener('change', () => {
            if (this.institutionSelect.value === '__new__') {
                this.institutionNewInput.style.display = 'block';
                this.institutionNewInput.value = '';
                setTimeout(() => this.institutionNewInput.focus(), 50);
            } else {
                this.institutionNewInput.style.display = 'none';
            }
        });

        // 不再点击面板外关闭新增/编辑面板，避免误操作（仅“取消/保存”可关闭）
        // 快速更新净值的小窗保留点外部关闭
        window.addEventListener('click', (e) => {
            if (e.target === this.netValueModal) this.closeNetValueModal();
        });
    }

    // Toggle theme state
    toggleTheme() {
        this.theme = this.theme === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', this.theme);
        localStorage.setItem('finance-portfolio-theme', this.theme);
        
        // Update toggle icon
        const icon = this.themeToggleBtn.querySelector('i');
        if (this.theme === 'dark') {
            icon.className = 'fa-solid fa-moon';
        } else {
            icon.className = 'fa-solid fa-sun';
        }
        this.showToast('主题已切换', 'success');
    }

    // 折算系数：把某产品的本币金额换成人民币
    fxOf(p) {
        const fx = Number(p.fxRate);
        return (p.currency && p.currency !== 'CNY' && fx > 0) ? fx : 1;
    }

    // Portfolio Math Calculations（全部以人民币汇总）
    calculateMetrics() {
        let totalAssets = 0;
        let totalCost = 0;

        this.products.forEach(p => {
            const fx = this.fxOf(p);
            totalCost += p.shares * p.costPrice * fx;
            totalAssets += p.shares * p.currentNetValue * fx;
        });

        const totalProfit = totalAssets - totalCost;
        const totalYield = totalCost > 0 ? (totalProfit / totalCost) * 100 : 0;

        return {
            totalAssets,
            totalCost,
            totalProfit,
            totalYield
        };
    }

    // Local date-time stamp: "YYYY-MM-DD HH:mm:ss"
    nowStamp() {
        const d = new Date();
        const p = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    }

    // Hint + placeholder for the code field depending on product type
    updateCodeHint() {
        if (!this.codeHint) return;
        const type = this.productTypeSelect.value;
        if (type === '基金') {
            this.codeHint.textContent = '（6位基金代码，可自动拉取估值）';
            this.productCodeInput.placeholder = '如：007339';
        } else if (type === '股票') {
            this.codeHint.textContent = '（如 sh600519 / sz000001，可自动拉取报价）';
            this.productCodeInput.placeholder = '如：sh600519';
        } else {
            this.codeHint.textContent = '';
            this.productCodeInput.placeholder = '选填，如理财产品编号';
        }
    }

    // 1 单位外币 = ? 人民币
    async fetchRate(from) {
        const r = await fetch(`${this.proxyBase}/rate?from=${encodeURIComponent(from)}`);
        let d = null;
        try { d = await r.json(); } catch (e) { /* ignore */ }
        if (!r.ok) throw new Error((d && d.error) || ('HTTP ' + r.status));
        return Number(d.rate);
    }

    // 币种切换：CNY 隐藏汇率，其余显示并按需自动取汇率
    onCurrencyChange(autoFetch = true) {
        const cur = this.currencySelect.value;
        if (cur === 'CNY') {
            this.fxRateGroup.style.display = 'none';
            this.fxRateInput.value = '1';
            return;
        }
        this.fxRateGroup.style.display = '';
        this.fxRateHint.textContent = `(1 ${cur} = ? 元)`;
        if (autoFetch && !(parseFloat(this.fxRateInput.value) > 0)) {
            this.fetchFxIntoForm(false);
        }
    }

    // 把当前汇率填进表单
    async fetchFxIntoForm(announce) {
        const cur = this.currencySelect.value;
        if (cur === 'CNY') { this.fxRateInput.value = '1'; return; }
        this.fetchFxBtn.classList.add('spinning');
        try {
            const rate = await this.fetchRate(cur);
            if (rate > 0) {
                this.fxRateInput.value = rate;
                if (announce) this.showToast(`当前汇率 1 ${cur} = ${rate} 元`, 'success');
            } else if (announce) {
                this.showToast('未获取到有效汇率，可手动输入', 'error');
            }
        } catch (e) {
            if (announce) this.showToast(`获取汇率失败：${e.message}，可手动输入`, 'error');
        } finally {
            this.fetchFxBtn.classList.remove('spinning');
        }
    }

    // Unique institution names, sorted, for the datalist
    getInstitutions() {
        const set = new Set();
        this.products.forEach(p => {
            const inst = (p.institution || '').trim();
            if (inst) set.add(inst);
        });
        return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    }

    // Populate the institution <select>; optionally pre-select a value
    // 在容器上启用拖拽排序（事件委托，渲染后无需重新绑定）
    setupDragSort(container) {
        if (!container) return;
        const SEL = '.draggable-item';
        let dragEl = null;
        let startOrder = '';

        const groupIds = (group) => [...container.querySelectorAll(SEL)]
            .filter(el => el.dataset.group === group)
            .map(el => el.dataset.id);

        container.addEventListener('dragstart', (e) => {
            const el = e.target.closest(SEL);
            if (!el) return;
            dragEl = el;
            startOrder = groupIds(el.dataset.group).join(',');
            el.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', el.dataset.id); // Firefox 需要
        });

        container.addEventListener('dragover', (e) => {
            if (!dragEl) return;
            const over = e.target.closest(SEL);
            // 只允许在同一机构内移动
            if (!over || over === dragEl || over.dataset.group !== dragEl.dataset.group) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const rect = over.getBoundingClientRect();
            if (e.clientY - rect.top > rect.height / 2) over.after(dragEl);
            else over.before(dragEl);
        });

        container.addEventListener('drop', (e) => {
            if (dragEl) e.preventDefault();
        });

        container.addEventListener('dragend', () => {
            if (!dragEl) return;
            const group = dragEl.dataset.group;
            dragEl.classList.remove('dragging');
            dragEl = null;
            const newIds = groupIds(group);
            if (newIds.join(',') !== startOrder) this.saveGroupOrder(newIds);
        });
    }

    // 保存某机构内的新顺序：只在该组原有的位置槽里重排，不影响其他机构/被筛选隐藏的产品
    async saveGroupOrder(newIds) {
        const all = this.products.map(p => p.id);
        const moved = new Set(newIds);
        const slots = [];
        all.forEach((id, i) => { if (moved.has(id)) slots.push(i); });
        const next = all.slice();
        slots.forEach((slot, k) => { next[slot] = newIds[k]; });
        try {
            await this.api('/products/reorder', { method: 'POST', body: JSON.stringify({ ids: next }) });
            await this.refreshProducts();
        } catch (e) {
            this.showToast(`保存排序失败：${e.message}`, 'error');
            await this.refreshProducts(); // 回滚到服务器顺序
        }
    }

    // 切换类型筛选
    setTypeFilter(filter) {
        this.typeFilter = filter || 'all';
        localStorage.setItem('finance-type-filter', this.typeFilter);
        this.syncFilterTabs();
        this.render();
    }

    // 同步标签高亮
    syncFilterTabs() {
        if (!this.typeFilterTabs) return;
        this.typeFilterTabs.querySelectorAll('.filter-tab').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-filter') === this.typeFilter);
        });
    }

    // 重命名机构（会更新该机构下所有产品）
    async renameInstitution(oldName) {
        const input = prompt(`将机构「${oldName}」重命名为：`, oldName);
        if (input == null) return; // 取消
        const to = input.trim();
        if (!to || to === oldName) return;
        try {
            const r = await this.api('/institutions/rename', {
                method: 'POST', body: JSON.stringify({ from: oldName, to })
            });
            // 迁移折叠状态
            if (this.collapsedGroups.has(oldName)) {
                this.collapsedGroups.delete(oldName);
                this.collapsedGroups.add(to);
                localStorage.setItem('finance-portfolio-collapsed', JSON.stringify([...this.collapsedGroups]));
            }
            this.showToast(`已重命名为「${to}」，更新 ${r.changed} 个产品`, 'success');
            await this.refreshProducts();
        } catch (e) {
            this.showToast(`重命名失败：${e.message}`, 'error');
        }
    }

    // Collapse / expand an institution group
    toggleGroup(name) {
        if (this.collapsedGroups.has(name)) {
            this.collapsedGroups.delete(name);
        } else {
            this.collapsedGroups.add(name);
        }
        localStorage.setItem('finance-portfolio-collapsed', JSON.stringify([...this.collapsedGroups]));
        this.render();
    }

    refreshInstitutionList(selected = '') {
        if (!this.institutionSelect) return;
        const institutions = this.getInstitutions();
        // Make sure the currently-selected value is always available as an option
        if (selected && !institutions.includes(selected)) {
            institutions.push(selected);
            institutions.sort((a, b) => a.localeCompare(b, 'zh-CN'));
        }
        const opts = institutions
            .map(inst => `<option value="${inst}"${inst === selected ? ' selected' : ''}>${inst}</option>`)
            .join('');
        this.institutionSelect.innerHTML = opts + `<option value="__new__">+ 新增机构…</option>`;
        // Reset the new-institution input
        this.institutionNewInput.style.display = 'none';
        this.institutionNewInput.value = '';
    }

    // Modal Operations
    openAddModal() {
        document.getElementById('modal-title').textContent = '新增理财持仓';
        this.productIdInput.value = '';
        this.productForm.reset();
        this.productTypeSelect.value = '理财';
        this.updateCodeHint();
        this.currencySelect.value = 'CNY';
        this.onCurrencyChange(false);
        this.refreshInstitutionList();
        this.costPriceInput.value = '1.0000';
        this.currentNetValueInput.value = '1.0000';
        this.totalCostInput.value = '';
        this.profitInput.value = '';
        this.productModal.classList.add('show');
    }

    openEditModal(id) {
        const product = this.products.find(p => p.id === id);
        if (!product) return;

        document.getElementById('modal-title').textContent = '编辑理财持仓';
        this.refreshInstitutionList(product.institution || '未分类');
        this.productTypeSelect.value = product.type || '理财';
        this.updateCodeHint();
        this.currencySelect.value = product.currency || 'CNY';
        this.fxRateInput.value = product.fxRate != null ? product.fxRate : 1;
        this.onCurrencyChange(false);
        this.productIdInput.value = product.id;
        this.productNameInput.value = product.name;
        this.productCodeInput.value = product.code || '';
        this.holdingSharesInput.value = product.shares;
        this.costPriceInput.value = product.costPrice;
        this.totalCostInput.value = (product.shares * product.costPrice).toFixed(2);
        this.currentNetValueInput.value = product.currentNetValue;
        this.profitInput.value = ((product.currentNetValue - product.costPrice) * product.shares).toFixed(2);

        this.productModal.classList.add('show');
    }

    closeProductModal() {
        this.productModal.classList.remove('show');
    }

    openQuickNetValueModal(id) {
        const product = this.products.find(p => p.id === id);
        if (!product) return;

        this.netValueProductIdInput.value = product.id;
        this.quickNetValueInput.value = product.currentNetValue;
        this.netValueProductLabel.innerHTML = `产品名称：<strong>${product.name}</strong>`;
        this.netValueModal.classList.add('show');
        
        // Auto-select text for easy overwrite
        setTimeout(() => this.quickNetValueInput.select(), 100);
    }

    closeNetValueModal() {
        this.netValueModal.classList.remove('show');
    }

    // Event handlers
    async handleProductSubmit(e) {
        e.preventDefault();

        const id = this.productIdInput.value;
        const name = this.productNameInput.value.trim();
        const type = this.productTypeSelect.value;
        let institution = this.institutionSelect.value;
        if (institution === '__new__') {
            institution = this.institutionNewInput.value.trim();
        }
        if (!institution) {
            this.showToast('请选择或输入银行/机构', 'error');
            return;
        }
        // 理财代码习惯大写；基金/股票代码保留原样(股票前缀需小写)
        const code = type === '理财'
            ? this.productCodeInput.value.trim().toUpperCase()
            : this.productCodeInput.value.trim();
        const shares = parseFloat(this.holdingSharesInput.value);
        const costPrice = parseFloat(this.costPriceInput.value);
        const currentNetValue = parseFloat(this.currentNetValueInput.value);

        if (isNaN(shares) || isNaN(costPrice) || isNaN(currentNetValue)) {
            this.showToast('请输入有效的数字数值', 'error');
            return;
        }

        const currency = this.currencySelect.value;
        let fxRate = currency === 'CNY' ? 1 : parseFloat(this.fxRateInput.value);
        if (currency !== 'CNY' && !(fxRate > 0)) {
            // 没填汇率则尝试自动取一次
            try { fxRate = await this.fetchRate(currency); } catch (e) { /* ignore */ }
        }
        if (currency !== 'CNY' && !(fxRate > 0)) {
            this.showToast('请填写有效汇率（或点按钮自动获取）', 'error');
            return;
        }

        const payload = {
            name, type, institution, code, shares, costPrice, currentNetValue,
            currency, fxRate,
            lastUpdated: this.nowStamp()
        };

        try {
            if (id) {
                await this.api(`/products/${encodeURIComponent(id)}`, {
                    method: 'PUT', body: JSON.stringify(payload)
                });
                this.showToast('产品持仓已成功更新', 'success');
            } else {
                await this.api('/products', {
                    method: 'POST', body: JSON.stringify(payload)
                });
                this.showToast('新产品已添加', 'success');
            }
            this.closeProductModal();
            await this.refreshProducts();
        } catch (err) {
            this.showToast(`保存失败：${err.message}`, 'error');
        }
    }

    async handleNetValueSubmit(e) {
        e.preventDefault();

        const id = this.netValueProductIdInput.value;
        const newNetValue = parseFloat(this.quickNetValueInput.value);

        if (isNaN(newNetValue)) {
            this.showToast('请输入有效的净值数值', 'error');
            return;
        }

        try {
            await this.api(`/products/${encodeURIComponent(id)}/nav`, {
                method: 'POST', body: JSON.stringify({ nav: newNetValue, source: 'manual' })
            });
            this.showToast('净值更新成功', 'success');
            this.closeNetValueModal();
            await this.refreshProducts();
        } catch (err) {
            this.showToast(`更新失败：${err.message}`, 'error');
        }
    }

    async deleteProduct(id) {
        const product = this.products.find(p => p.id === id);
        if (!product) return;

        if (!confirm(`确定要删除产品 "${product.name}" 的持仓记录吗？（含其净值历史）`)) return;
        try {
            await this.api(`/products/${encodeURIComponent(id)}`, { method: 'DELETE' });
            this.showToast('产品记录已删除', 'success');
            await this.refreshProducts();
        } catch (err) {
            this.showToast(`删除失败：${err.message}`, 'error');
        }
    }

    // ===== Quote auto-fetch (via local Node proxy) =====

    // Normalize an A-share symbol to sina/tencent format, e.g. "600519" -> "sh600519"
    normalizeStockSymbol(raw) {
        let s = String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
        if (/^(sh|sz|bj)\d{6}$/.test(s)) return s;
        if (/^\d{6}$/.test(s)) {
            if (/^(60|68|11|51|56|58)/.test(s)) return 'sh' + s;       // 沪市/科创/沪ETF
            if (/^(00|30|12|15|16|18|39)/.test(s)) return 'sz' + s;    // 深市/创业/深ETF
            if (/^(4|8|92)/.test(s)) return 'bj' + s;                   // 北交所
            return 'sh' + s;
        }
        return s; // pass through (e.g. hk/us symbols if proxy supports)
    }

    // Fund: estimate (gsz) priority, fall back to published NAV (dwjz)
    async fetchFundQuote(code) {
        const r = await fetch(`${this.proxyBase}/fund?code=${encodeURIComponent(String(code).trim())}`);
        if (!r.ok) throw new Error('代理返回 ' + r.status);
        const d = await r.json();
        if (d.error) throw new Error(d.error);
        const gsz = parseFloat(d.gsz);
        const dwjz = parseFloat(d.dwjz);
        const value = (!isNaN(gsz) && gsz > 0) ? gsz : dwjz;
        if (isNaN(value)) throw new Error('未获取到净值');
        return { value, name: d.name, time: d.gztime || d.jzrq, estimate: !isNaN(gsz) && gsz > 0 };
    }

    // Stock: current price
    async fetchStockQuote(code) {
        const symbol = this.normalizeStockSymbol(code);
        const r = await fetch(`${this.proxyBase}/stock?code=${encodeURIComponent(symbol)}`);
        if (!r.ok) throw new Error('代理返回 ' + r.status);
        const d = await r.json();
        if (d.error) throw new Error(d.error);
        const price = parseFloat(d.price);
        if (isNaN(price)) throw new Error('未获取到报价');
        return { value: price, name: d.name, time: d.time };
    }

    async fetchQuoteFor(product) {
        return product.type === '股票'
            ? this.fetchStockQuote(product.code)
            : this.fetchFundQuote(product.code);
    }

    // Refresh a single product from the proxy
    async updateQuoteForProduct(id, btn) {
        const p = this.products.find(x => x.id === id);
        if (!p) return;
        if (!(p.code || '').trim()) {
            this.showToast('该产品缺少代码，无法自动拉取', 'error');
            return;
        }
        if (btn) btn.classList.add('spinning');
        try {
            const q = await this.fetchQuoteFor(p);
            const src = p.type === '股票' ? 'stock' : 'fund';
            await this.api(`/products/${encodeURIComponent(p.id)}/nav`, {
                method: 'POST', body: JSON.stringify({ nav: q.value, source: src })
            });
            await this.refreshProducts();
            const tag = q.estimate ? '（盘中估值）' : (q.time ? `（净值日 ${q.time}）` : '');
            this.showToast(`「${p.name}」已更新：${q.value}${tag}`, 'success');
        } catch (err) {
            if (btn) btn.classList.remove('spinning');
            this.showToast(`拉取失败：${err.message}（请确认代理已启动）`, 'error');
        }
    }

    // Refresh all funds/stocks + 非人民币汇率
    async refreshAllQuotes() {
        const targets = this.products.filter(p =>
            (p.type === '基金' || p.type === '股票') && (p.code || '').trim());
        const fxTargets = this.products.filter(p => p.currency && p.currency !== 'CNY');
        if (targets.length === 0 && fxTargets.length === 0) {
            this.showToast('没有可自动拉取的基金/股票或外币持仓', 'error');
            return;
        }
        if (this.refreshAllBtn) this.refreshAllBtn.classList.add('spinning');
        this.showToast(`正在刷新 ${targets.length} 项行情、${fxTargets.length} 项汇率…`, 'success');
        let ok = 0, fail = 0;
        for (const p of targets) {
            try {
                const q = await this.fetchQuoteFor(p);
                const src = p.type === '股票' ? 'stock' : 'fund';
                await this.api(`/products/${encodeURIComponent(p.id)}/nav`, {
                    method: 'POST', body: JSON.stringify({ nav: q.value, source: src })
                });
                ok++;
            } catch (e) {
                fail++;
            }
        }
        // 刷新汇率（按币种取一次，避免重复请求）
        let fxOk = 0, fxFail = 0;
        const rateCache = {};
        for (const p of fxTargets) {
            try {
                if (rateCache[p.currency] == null) rateCache[p.currency] = await this.fetchRate(p.currency);
                const rate = rateCache[p.currency];
                if (!(rate > 0)) throw new Error('无效汇率');
                await this.api(`/products/${encodeURIComponent(p.id)}/fx`, {
                    method: 'POST', body: JSON.stringify({ rate })
                });
                fxOk++;
            } catch (e) {
                fxFail++;
            }
        }
        await this.refreshProducts();
        if (this.refreshAllBtn) this.refreshAllBtn.classList.remove('spinning');
        const fxMsg = fxTargets.length ? `；汇率 ${fxOk}${fxFail ? `/失败${fxFail}` : ''}` : '';
        this.showToast(`刷新完成：行情成功 ${ok} 项${fail ? `，失败 ${fail} 项` : ''}${fxMsg}`, (fail || fxFail) ? 'error' : 'success');
    }

    // Export/Import backup operations
    exportData() {
        const dataStr = JSON.stringify(this.products, null, 4);
        const dataUri = 'data:application/json;charset=utf-8,'+ encodeURIComponent(dataStr);
        
        const exportFileDefaultName = `finance_portfolio_backup_${new Date().toISOString().split('T')[0]}.json`;
        
        const linkElement = document.createElement('a');
        linkElement.setAttribute('href', dataUri);
        linkElement.setAttribute('download', exportFileDefaultName);
        linkElement.click();
        
        this.showToast('备份数据已成功导出', 'success');
    }

    importData(e) {
        const file = e.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = async (event) => {
            try {
                const importedProducts = JSON.parse(event.target.result);
                if (!Array.isArray(importedProducts)) {
                    this.showToast('导入文件必须为数组格式', 'error');
                    return;
                }
                const isValid = importedProducts.every(p => p.name && p.shares !== undefined && p.costPrice !== undefined);
                if (!isValid) {
                    this.showToast('文件数据格式有误', 'error');
                    return;
                }
                if (!confirm('导入将【替换】数据库中现有的全部持仓，确定继续吗？')) return;
                await this.api('/import', { method: 'POST', body: JSON.stringify(importedProducts) });
                await this.refreshProducts();
                this.showToast('备份数据恢复成功！', 'success');
            } catch (err) {
                this.showToast(`导入失败：${err.message}`, 'error');
            }
        };
        reader.readAsText(file);
        // Clear input to allow re-upload of same file
        this.importFileInput.value = '';
    }

    // Render Dashboard UI
    render() {
        const metrics = this.calculateMetrics();

        // Update top-level dashboard metrics
        this.totalAssetsEl.textContent = metrics.totalAssets.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        this.totalCostEl.textContent = metrics.totalCost.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        
        const profit = metrics.totalProfit;
        this.totalProfitEl.textContent = (profit >= 0 ? '+' : '') + profit.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        
        // Profit text styling
        if (profit > 0) {
            this.totalProfitEl.className = 'text-profit';
            this.totalYieldEl.className = 'text-profit';
        } else if (profit < 0) {
            this.totalProfitEl.className = 'text-loss';
            this.totalYieldEl.className = 'text-loss';
        } else {
            this.totalProfitEl.className = '';
            this.totalYieldEl.className = '';
        }

        this.totalYieldEl.textContent = (profit >= 0 ? '+' : '') + metrics.totalYield.toFixed(2) + '%';

        // 同步类型筛选标签高亮
        this.syncFilterTabs();

        // Clear dynamic elements
        this.holdingsTbody.innerHTML = '';
        this.mobileHoldingsList.innerHTML = '';

        // 应用类型筛选
        const visibleProducts = this.typeFilter === 'all'
            ? this.products
            : this.products.filter(p => (p.type || '理财') === this.typeFilter);

        const emptyP = this.emptyStateEl.querySelector('p');
        if (this.products.length === 0) {
            if (emptyP) emptyP.textContent = '暂无理财持仓数据，点击上方“新增产品”开始追踪吧！';
            this.emptyStateEl.classList.remove('hidden');
            return;
        }
        if (visibleProducts.length === 0) {
            if (emptyP) emptyP.textContent = `当前筛选「${this.typeFilter}」下暂无持仓。`;
            this.emptyStateEl.classList.remove('hidden');
            return;
        }

        this.emptyStateEl.classList.add('hidden');

        // Group holdings by institution (preserve first-seen order)
        const fmt2 = (n) => n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const groups = [];
        const groupMap = new Map();
        visibleProducts.forEach(p => {
            const inst = (p.institution || '').trim() || '未分类';
            if (!groupMap.has(inst)) {
                const g = { name: inst, items: [] };
                groupMap.set(inst, g);
                groups.push(g);
            }
            groupMap.get(inst).items.push(p);
        });

        groups.forEach(group => {
            // Per-institution subtotals（折算人民币）
            let gCost = 0, gValue = 0;
            group.items.forEach(p => {
                const fx = this.fxOf(p);
                gCost += p.shares * p.costPrice * fx;
                gValue += p.shares * p.currentNetValue * fx;
            });
            const gProfit = gValue - gCost;
            const gRate = gCost > 0 ? (gProfit / gCost) * 100 : 0;
            const gProfitClass = gProfit > 0 ? 'text-profit' : (gProfit < 0 ? 'text-loss' : '');
            const gBadgeClass = gProfit > 0 ? 'up' : (gProfit < 0 ? 'down' : '');
            const gSign = gProfit >= 0 ? '+' : '';
            const isCollapsed = this.collapsedGroups.has(group.name);
            const hiddenStyle = isCollapsed ? ' style="display:none;"' : '';

            // Desktop group header row (with subtotal) — click to collapse/expand
            const gtr = document.createElement('tr');
            gtr.className = 'group-header-row' + (isCollapsed ? ' collapsed' : '');
            gtr.setAttribute('data-group-toggle', group.name);
            gtr.innerHTML = `
                <td colspan="4">
                    <i class="fa-solid fa-chevron-down group-toggle-icon"></i>
                    <span class="group-name"><i class="fa-solid fa-building-columns"></i> ${group.name}</span>
                    <span class="group-count">${group.items.length} 项</span>
                    <button class="btn-rename-inst" data-rename-institution="${group.name}" title="重命名机构"><i class="fa-solid fa-pen"></i></button>
                </td>
                <td class="text-right monospace">${fmt2(gCost)}</td>
                <td class="text-right monospace">${fmt2(gValue)}</td>
                <td class="text-right">
                    <div class="monospace ${gProfitClass}" style="font-weight:600; margin-bottom:2px;">${gSign}${fmt2(gProfit)}</div>
                    <span class="yield-badge ${gBadgeClass}">${gSign}${gRate.toFixed(2)}%</span>
                </td>
                <td></td>
            `;
            this.holdingsTbody.appendChild(gtr);

            // Mobile group header (with subtotal) — click to collapse/expand
            const ghdr = document.createElement('div');
            ghdr.className = 'mobile-group-header' + (isCollapsed ? ' collapsed' : '');
            ghdr.setAttribute('data-group-toggle', group.name);
            ghdr.innerHTML = `
                <div class="group-name"><i class="fa-solid fa-chevron-down group-toggle-icon"></i> <i class="fa-solid fa-building-columns"></i> ${group.name} <span class="group-count">${group.items.length} 项</span> <button class="btn-rename-inst" data-rename-institution="${group.name}" title="重命名机构"><i class="fa-solid fa-pen"></i></button></div>
                <div class="mobile-group-subtotal ${gProfitClass}">市值 ${fmt2(gValue)} ｜ ${gSign}${fmt2(gProfit)} (${gSign}${gRate.toFixed(2)}%)</div>
            `;
            this.mobileHoldingsList.appendChild(ghdr);

            // Holdings within this institution
            group.items.forEach(p => {
            const cost = p.shares * p.costPrice;
            const value = p.shares * p.currentNetValue;
            const profitVal = value - cost;
            const rate = p.costPrice > 0 ? (profitVal / cost) * 100 : 0;

            const profitClass = profitVal > 0 ? 'text-profit' : (profitVal < 0 ? 'text-loss' : '');
            const badgeClass = profitVal > 0 ? 'up' : (profitVal < 0 ? 'down' : '');
            const profitSign = profitVal >= 0 ? '+' : '';

            const pType = p.type || '理财';
            const typeClass = pType === '基金' ? 'fund' : (pType === '股票' ? 'stock' : 'licai');
            const canFetch = (pType === '基金' || pType === '股票') && p.code && String(p.code).trim();
            const typeBadge = `<span class="type-badge type-${typeClass}">${pType}</span>`;
            const fetchBtn = canFetch
                ? `<button class="btn-fetch-quote" data-id="${p.id}" title="自动拉取最新${pType === '股票' ? '报价' : '估值'}"><i class="fa-solid fa-rotate"></i></button>`
                : '';
            const updatedHtml = `<div class="last-updated" title="上次更新净值时间">${p.lastUpdated || '—'}</div>`;

            const cur = p.currency || 'CNY';
            const fx = this.fxOf(p);
            const isForeign = cur !== 'CNY';
            const curBadge = isForeign
                ? `<span class="currency-badge" title="汇率 1 ${cur} = ${fx} 元">${cur}</span>`
                : '';
            // 外币行：当前市值下方显示折算人民币
            const cnyHint = isForeign
                ? `<div class="cny-hint" title="按汇率折算人民币">≈¥${(value * fx).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>`
                : '';

            // Desktop Table row
            const tr = document.createElement('tr');
            if (isCollapsed) tr.style.display = 'none';
            tr.draggable = true;
            tr.dataset.id = p.id;
            tr.dataset.group = group.name;
            tr.className = 'draggable-item';
            tr.innerHTML = `
                <td>
                    <div class="product-info-cell">
                        <span class="product-name"><i class="fa-solid fa-grip-vertical drag-handle" title="拖拽调整顺序（同机构内）"></i>${typeBadge}${curBadge}${p.name}</span>
                        ${p.code ? `<span class="product-code">${p.code}</span>` : ''}
                    </div>
                </td>
                <td class="text-right monospace">${p.shares.toLocaleString('zh-CN', { minimumFractionDigits: 4, maximumFractionDigits: 4 })}</td>
                <td class="text-right monospace">${p.costPrice.toFixed(6)}</td>
                <td class="text-right">
                    <div class="net-value-container">
                        <span>${p.currentNetValue.toFixed(6)}</span>
                        ${fetchBtn}
                        <button class="btn-edit-nv" data-id="${p.id}" title="手动更新净值">
                            <i class="fa-solid fa-pen-to-square"></i>
                        </button>
                    </div>
                    ${updatedHtml}
                </td>
                <td class="text-right monospace">${cost.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                <td class="text-right monospace">${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${cnyHint}</td>
                <td class="text-right">
                    <div class="monospace ${profitClass}" style="font-weight:600; margin-bottom: 2px;">
                        ${profitSign}${profitVal.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </div>
                    <span class="yield-badge ${badgeClass}">${profitSign}${rate.toFixed(2)}%</span>
                </td>
                <td class="text-center">
                    <div style="display:flex; gap:6px; justify-content:center;">
                        <button class="btn btn-secondary btn-sm edit-btn" data-id="${p.id}"><i class="fa-solid fa-pencil"></i></button>
                        <button class="btn btn-danger btn-sm delete-btn" data-id="${p.id}"><i class="fa-solid fa-trash-can"></i></button>
                    </div>
                </td>
            `;
            this.holdingsTbody.appendChild(tr);

            // Mobile Card
            const card = document.createElement('div');
            card.className = 'mobile-card draggable-item';
            if (isCollapsed) card.style.display = 'none';
            card.draggable = true;
            card.dataset.id = p.id;
            card.dataset.group = group.name;
            card.innerHTML = `
                <div class="mobile-card-header">
                    <div class="product-info-cell">
                        <span class="product-name" style="font-size:14px;"><i class="fa-solid fa-grip-vertical drag-handle"></i>${typeBadge}${curBadge}${p.name}</span>
                        ${p.code ? `<span class="product-code">${p.code}</span>` : ''}
                    </div>
                </div>
                <div class="mobile-card-row">
                    <span class="mobile-card-label">持仓份额</span>
                    <span class="mobile-card-value">${p.shares.toLocaleString('zh-CN', { minimumFractionDigits: 4, maximumFractionDigits: 4 })}</span>
                </div>
                <div class="mobile-card-row">
                    <span class="mobile-card-label">买入成本价</span>
                    <span class="mobile-card-value">${p.costPrice.toFixed(6)}</span>
                </div>
                <div class="mobile-card-row">
                    <span class="mobile-card-label">当前净值</span>
                    <span class="mobile-card-value" style="display:flex; align-items:center; gap:6px;">
                        ${p.currentNetValue.toFixed(6)}
                        ${canFetch ? `<i class="fa-solid fa-rotate btn-fetch-quote" data-id="${p.id}" style="color:var(--info);" title="自动拉取"></i>` : ''}
                        <i class="fa-solid fa-pen-to-square btn-edit-nv" data-id="${p.id}" style="color:var(--primary);"></i>
                    </span>
                </div>
                <div class="mobile-card-row">
                    <span class="mobile-card-label">上次更新</span>
                    <span class="mobile-card-value" style="font-size:12px; color:var(--text-muted);">${p.lastUpdated || '—'}</span>
                </div>
                <div class="mobile-card-row">
                    <span class="mobile-card-label">持仓成本</span>
                    <span class="mobile-card-value">${cost.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${isForeign ? cur : '元'}</span>
                </div>
                <div class="mobile-card-row">
                    <span class="mobile-card-label">当前市值</span>
                    <span class="mobile-card-value" style="font-weight:700;">${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${isForeign ? cur : '元'}${isForeign ? ` <small style="color:var(--text-muted);font-weight:400;">≈¥${(value * fx).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</small>` : ''}</span>
                </div>
                <div class="mobile-card-row">
                    <span class="mobile-card-label">持仓收益</span>
                    <span class="mobile-card-value ${profitClass}" style="font-weight:700;">
                        ${profitSign}${profitVal.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${isForeign ? cur : '元'} (${profitSign}${rate.toFixed(2)}%)
                    </span>
                </div>
                <div class="mobile-card-actions">
                    <button class="btn btn-secondary btn-sm edit-btn" data-id="${p.id}"><i class="fa-solid fa-pencil"></i> 编辑</button>
                    <button class="btn btn-danger btn-sm delete-btn" data-id="${p.id}"><i class="fa-solid fa-trash-can"></i> 删除</button>
                </div>
            `;
            this.mobileHoldingsList.appendChild(card);
            });
        });

        // Collapse / expand groups by clicking the institution header
        document.querySelectorAll('[data-group-toggle]').forEach(el => {
            el.addEventListener('click', (e) => {
                if (e.target.closest('button, a, input')) return;
                this.toggleGroup(el.getAttribute('data-group-toggle'));
            });
        });

        // 重命名机构
        document.querySelectorAll('.btn-rename-inst').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.renameInstitution(btn.getAttribute('data-rename-institution'));
            });
        });

        // Add inline action listeners
        document.querySelectorAll('.btn-edit-nv').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = btn.getAttribute('data-id');
                this.openQuickNetValueModal(id);
            });
        });

        document.querySelectorAll('.btn-fetch-quote').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = btn.getAttribute('data-id');
                this.updateQuoteForProduct(id, btn);
            });
        });

        document.querySelectorAll('.edit-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = btn.getAttribute('data-id');
                this.openEditModal(id);
            });
        });

        document.querySelectorAll('.delete-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = btn.getAttribute('data-id');
                this.deleteProduct(id);
            });
        });
    }

    // Toast alerts helper
    showToast(message, type = 'success') {
        this.toastEl.innerHTML = `
            <i class="fa-solid ${type === 'success' ? 'fa-circle-check text-profit' : 'fa-circle-exclamation text-loss'}"></i>
            <span>${message}</span>
        `;
        this.toastEl.className = `toast show ${type}`;
        
        clearTimeout(this.toastTimeout);
        this.toastTimeout = setTimeout(() => {
            this.toastEl.classList.remove('show');
        }, 3000);
    }
}

// Instantiate on load
document.addEventListener('DOMContentLoaded', () => {
    window.portfolioApp = new PortfolioApp();
});
