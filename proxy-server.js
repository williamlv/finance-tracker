#!/usr/bin/env node
/*
 * 行情代理服务（零依赖，仅用 Node 内置模块）
 * 作用：浏览器因 CORS 无法直接请求天天基金 / 新浪股票接口，
 *       本代理在本地转发请求并加上 CORS 头，供前端 app.js 调用。
 *
 * 启动：  node proxy-server.js
 * 默认端口 8787，可用环境变量覆盖：  PORT=9000 node proxy-server.js
 *
 * 前端默认请求 http://localhost:8787 。若改了端口，在浏览器控制台执行：
 *   localStorage.setItem('finance-proxy-base', 'http://localhost:9000')
 *
 * 同时托管本目录的静态文件，因此可直接访问：
 *   http://localhost:8787/            -> index.html
 *   http://localhost:8787/index.html
 *
 * 接口：
 *   GET /fund?code=007339      -> { code, name, dwjz, gsz, gszzl, gztime, jzrq }
 *   GET /stock?code=sh600519   -> { code, name, price, time }
 *   GET /rate?from=USD         -> { from, to:'CNY', rate }   1 外币 = ? 人民币
 *
 * 数据存储：SQLite（Node 内置 node:sqlite，需 Node ≥ 22.5）。
 *   数据库文件 data.sqlite 自动创建在本脚本同目录。
 *   持仓 REST：
 *     GET    /api/products             列表
 *     POST   /api/products             新增
 *     PUT    /api/products/:id         编辑
 *     DELETE /api/products/:id         删除
 *     POST   /api/products/:id/nav     更新净值（写入历史）
 *     POST   /api/products/:id/fx      更新汇率
 *     GET    /api/products/:id/history 净值历史
 *     POST   /api/products/reorder     保存排序，body { ids: [...] }
 *     POST   /api/institutions/rename  机构改名（批量更新该机构所有产品）
 *     POST   /api/import               批量替换（备份恢复 / 首次迁移）
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 8787;
const ROOT = __dirname; // 静态文件根目录 = 本脚本所在目录
// 数据库路径：可用环境变量 DB_PATH 覆盖，默认放在脚本同目录
const DB_FILE = process.env.DB_PATH
    ? path.resolve(process.env.DB_PATH)
    : path.join(ROOT, 'data.sqlite');

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.ico': 'image/x-icon'
};

// ===================== SQLite 数据层 =====================
// 打开数据库并做“可写自检”，失败时给出明确诊断
function openWritableDb(file) {
    const dbx = new DatabaseSync(file);
    // 用单文件回滚日志(DELETE)，避免遗留 -wal/-shm 附属文件造成困惑；
    // 若该库此前是 WAL 模式，这一步会回收并删除其 -wal/-shm。
    try { dbx.exec('PRAGMA journal_mode=DELETE;'); } catch (e) { /* 忽略 */ }
    // 自检：尝试写入一张临时表，验证文件与目录确实可写
    dbx.exec('CREATE TABLE IF NOT EXISTS _writetest (x INTEGER); DROP TABLE _writetest;');
    return dbx;
}

let db;
try {
    db = openWritableDb(DB_FILE);
    console.log(`  [DB] 使用数据库: ${DB_FILE} (可写 ✓)`);
} catch (e) {
    // 多半是文件/目录只读（例如曾用 sudo 运行导致 root 所有）
    console.error(`\n  [DB] 无法写入数据库: ${DB_FILE}`);
    console.error(`       原因: ${e.message}`);
    try {
        const st = fs.statSync(DB_FILE);
        console.error(`       文件权限: ${(st.mode & 0o777).toString(8)}  大小: ${st.size} 字节`);
        console.error('       很可能此前用过 sudo，文件归属 root。修复方法（在项目目录执行其一）：');
        console.error(`         sudo chown "$(whoami)" "${DB_FILE}"        # 改回当前用户`);
        console.error(`         或  rm -f "${DB_FILE}"  然后重新运行（会清空，需重新录入）`);
    } catch (e2) {
        console.error('       （目录可能不可写，请检查该目录的写权限）');
    }
    // 尝试回退到当前工作目录，保证服务仍可用
    const fallback = path.join(process.cwd(), 'data.sqlite');
    if (fallback !== DB_FILE) {
        try {
            db = openWritableDb(fallback);
            console.error(`  [DB] 已回退到可写位置: ${fallback}`);
            console.error('       注意：这是一个新数据库，之前的数据仍在原文件中，修复权限后可恢复。\n');
        } catch (e3) {
            console.error('  [DB] 回退位置同样不可写，服务无法保存数据，进程退出。\n');
            process.exit(1);
        }
    } else {
        process.exit(1);
    }
}
db.exec(`
    CREATE TABLE IF NOT EXISTS products (
        id           TEXT PRIMARY KEY,
        name         TEXT NOT NULL,
        type         TEXT NOT NULL DEFAULT '理财',
        institution  TEXT NOT NULL DEFAULT '未分类',
        code         TEXT,
        shares       REAL NOT NULL,
        cost_price   REAL NOT NULL,
        current_nav  REAL NOT NULL,
        currency     TEXT NOT NULL DEFAULT 'CNY',
        fx_rate      REAL NOT NULL DEFAULT 1,
        last_updated TEXT,
        sort_order   INTEGER
    );
    CREATE TABLE IF NOT EXISTS nav_history (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        product_id TEXT NOT NULL,
        ts         TEXT NOT NULL,
        nav        REAL NOT NULL,
        source     TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_hist_pid ON nav_history(product_id);
`);

// 对老库做列迁移（新增 currency / fx_rate）
{
    const cols = db.prepare('PRAGMA table_info(products)').all().map(c => c.name);
    if (!cols.includes('currency')) {
        db.exec("ALTER TABLE products ADD COLUMN currency TEXT NOT NULL DEFAULT 'CNY'");
    }
    if (!cols.includes('fx_rate')) {
        db.exec('ALTER TABLE products ADD COLUMN fx_rate REAL NOT NULL DEFAULT 1');
    }
}

function nowStamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// DB 行 -> 前端对象（保持原有 camelCase 字段名，前端无需大改）
function rowToProduct(r) {
    return {
        id: r.id,
        name: r.name,
        type: r.type,
        institution: r.institution,
        code: r.code || '',
        shares: r.shares,
        costPrice: r.cost_price,
        currentNetValue: r.current_nav,
        currency: r.currency || 'CNY',
        fxRate: r.fx_rate != null ? r.fx_rate : 1,
        lastUpdated: r.last_updated
    };
}

// 规范化币种与汇率：CNY 强制汇率为 1
function normCurrency(p) {
    const cur = (p.currency || 'CNY').toUpperCase();
    let fx = Number(p.fxRate);
    if (cur === 'CNY' || !(fx > 0)) fx = 1;
    if (cur === 'CNY') fx = 1;
    return { currency: cur, fxRate: fx };
}

function listProducts() {
    const rows = db.prepare('SELECT * FROM products ORDER BY sort_order ASC, rowid ASC').all();
    return rows.map(rowToProduct);
}

function getProduct(id) {
    const r = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
    return r ? rowToProduct(r) : null;
}

function nextSortOrder() {
    const r = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM products').get();
    return (r.m || 0) + 1;
}

function recordHistory(productId, nav, source) {
    db.prepare('INSERT INTO nav_history (product_id, ts, nav, source) VALUES (?, ?, ?, ?)')
        .run(productId, nowStamp(), nav, source || 'manual');
}

// 新增 / 写入一条产品（带历史）
function insertProduct(p, source) {
    const id = p.id || (Date.now().toString() + Math.floor(Math.random() * 1000));
    const { currency, fxRate } = normCurrency(p);
    db.prepare(`INSERT INTO products
        (id, name, type, institution, code, shares, cost_price, current_nav, currency, fx_rate, last_updated, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, p.name, p.type || '理财', p.institution || '未分类', p.code || '',
            p.shares, p.costPrice, p.currentNetValue, currency, fxRate, p.lastUpdated || nowStamp(),
            p.sortOrder != null ? p.sortOrder : nextSortOrder());
    recordHistory(id, p.currentNetValue, source || 'create');
    return getProduct(id);
}

// 编辑：净值变化时记历史
function updateProduct(id, p, source) {
    const cur = db.prepare('SELECT current_nav FROM products WHERE id = ?').get(id);
    if (!cur) return null;
    const { currency, fxRate } = normCurrency(p);
    db.prepare(`UPDATE products SET
        name = ?, type = ?, institution = ?, code = ?, shares = ?,
        cost_price = ?, current_nav = ?, currency = ?, fx_rate = ?, last_updated = ?
        WHERE id = ?`)
        .run(p.name, p.type || '理财', p.institution || '未分类', p.code || '',
            p.shares, p.costPrice, p.currentNetValue, currency, fxRate, p.lastUpdated || nowStamp(), id);
    if (Number(cur.current_nav) !== Number(p.currentNetValue)) {
        recordHistory(id, p.currentNetValue, source || 'edit');
    }
    return getProduct(id);
}

// 仅更新净值（快速更新 / 自动拉取）
function updateNav(id, nav, source) {
    const exist = db.prepare('SELECT id FROM products WHERE id = ?').get(id);
    if (!exist) return null;
    const ts = nowStamp();
    db.prepare('UPDATE products SET current_nav = ?, last_updated = ? WHERE id = ?').run(nav, ts, id);
    recordHistory(id, nav, source || 'manual');
    return getProduct(id);
}

// 仅更新汇率（刷新汇率用）
function updateFx(id, rate) {
    const exist = db.prepare('SELECT id, currency FROM products WHERE id = ?').get(id);
    if (!exist) return null;
    const fx = exist.currency === 'CNY' ? 1 : Number(rate);
    if (!(fx > 0)) return null;
    db.prepare('UPDATE products SET fx_rate = ? WHERE id = ?').run(fx, id);
    return getProduct(id);
}

function deleteProduct(id) {
    db.prepare('DELETE FROM nav_history WHERE product_id = ?').run(id);
    const info = db.prepare('DELETE FROM products WHERE id = ?').run(id);
    return info.changes > 0;
}

function getHistory(id) {
    return db.prepare('SELECT ts, nav, source FROM nav_history WHERE product_id = ? ORDER BY id ASC').all(id);
}

// 批量替换（备份恢复 / 首次从 localStorage 迁移）
function replaceAll(products) {
    const tx = db.prepare('DELETE FROM products');
    const txh = db.prepare('DELETE FROM nav_history');
    txh.run();
    tx.run();
    let order = 1;
    for (const p of products) {
        insertProduct({ ...p, sortOrder: order++ }, 'import');
    }
    return listProducts();
}
// ===================== /SQLite 数据层 =====================

function httpsGet(url, headers = {}) {
    return new Promise((resolve, reject) => {
        const req = https.get(url, { headers }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, buf: Buffer.concat(chunks) }));
        });
        req.on('error', reject);
        req.setTimeout(10000, () => req.destroy(new Error('请求超时')));
    });
}

// 新浪/腾讯返回 GBK 编码，名称需要解码（Node 自带完整 ICU 时可用 gbk）
function decodeGBK(buf) {
    try { return new TextDecoder('gbk').decode(buf); }
    catch (e) { return buf.toString('latin1'); }
}

function sendJSON(res, status, obj) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end(JSON.stringify(obj));
}

// 读取并解析请求体 JSON
function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8').trim();
            if (!raw) return resolve({});
            try { resolve(JSON.parse(raw)); }
            catch (e) { reject(new Error('请求体不是合法 JSON')); }
        });
        req.on('error', reject);
    });
}

// 校验产品必填字段
function validateProduct(p) {
    if (!p || typeof p !== 'object') return '缺少产品数据';
    if (!p.name || !String(p.name).trim()) return '产品名称必填';
    if (!(Number(p.shares) > 0)) return '持仓份额无效';
    if (!(Number(p.costPrice) > 0)) return '成本价无效';
    if (!(Number(p.currentNetValue) > 0)) return '当前净值无效';
    return null;
}

// 处理 /api/* 路由，返回 true 表示已处理
async function handleApi(req, res, u) {
    const parts = u.pathname.split('/').filter(Boolean); // ['api','products', id, 'nav']
    const sub = parts[1];

    if (sub === 'products') {
        const id = parts[2];
        const action = parts[3];

        if (!id && req.method === 'GET') {
            return sendJSON(res, 200, listProducts());
        }
        // 批量保存排序：body { ids: [按新顺序排列的全部产品 id] }
        if (id === 'reorder' && !action && req.method === 'POST') {
            const body = await readBody(req);
            if (!Array.isArray(body.ids)) return sendJSON(res, 400, { error: 'ids 必须是数组' });
            const stmt = db.prepare('UPDATE products SET sort_order = ? WHERE id = ?');
            db.exec('BEGIN');
            try {
                body.ids.forEach((pid, i) => stmt.run(i + 1, String(pid)));
                db.exec('COMMIT');
            } catch (e) {
                db.exec('ROLLBACK');
                throw e;
            }
            return sendJSON(res, 200, listProducts());
        }
        if (!id && req.method === 'POST') {
            const body = await readBody(req);
            const err = validateProduct(body);
            if (err) return sendJSON(res, 400, { error: err });
            return sendJSON(res, 201, insertProduct(body, 'create'));
        }
        if (id && !action && req.method === 'GET') {
            const p = getProduct(id);
            return p ? sendJSON(res, 200, p) : sendJSON(res, 404, { error: '未找到产品' });
        }
        if (id && !action && req.method === 'PUT') {
            const body = await readBody(req);
            const err = validateProduct(body);
            if (err) return sendJSON(res, 400, { error: err });
            const p = updateProduct(id, body, 'edit');
            return p ? sendJSON(res, 200, p) : sendJSON(res, 404, { error: '未找到产品' });
        }
        if (id && !action && req.method === 'DELETE') {
            return deleteProduct(id)
                ? sendJSON(res, 200, { ok: true })
                : sendJSON(res, 404, { error: '未找到产品' });
        }
        if (id && action === 'nav' && req.method === 'POST') {
            const body = await readBody(req);
            const nav = Number(body.nav);
            if (!(nav > 0)) return sendJSON(res, 400, { error: '净值无效' });
            const p = updateNav(id, nav, body.source || 'manual');
            return p ? sendJSON(res, 200, p) : sendJSON(res, 404, { error: '未找到产品' });
        }
        if (id && action === 'fx' && req.method === 'POST') {
            const body = await readBody(req);
            const rate = Number(body.rate);
            if (!(rate > 0)) return sendJSON(res, 400, { error: '汇率无效' });
            const p = updateFx(id, rate);
            return p ? sendJSON(res, 200, p) : sendJSON(res, 404, { error: '未找到产品' });
        }
        if (id && action === 'history' && req.method === 'GET') {
            if (!getProduct(id)) return sendJSON(res, 404, { error: '未找到产品' });
            return sendJSON(res, 200, getHistory(id));
        }
        return sendJSON(res, 405, { error: '方法不允许' });
    }

    if (sub === 'institutions') {
        if (parts[2] === 'rename' && req.method === 'POST') {
            const body = await readBody(req);
            const from = (body.from || '').trim();
            const to = (body.to || '').trim();
            if (!from || !to) return sendJSON(res, 400, { error: '机构名称不能为空' });
            const info = db.prepare('UPDATE products SET institution = ? WHERE institution = ?').run(to, from);
            return sendJSON(res, 200, { changed: info.changes, products: listProducts() });
        }
        return sendJSON(res, 404, { error: 'API not found' });
    }

    if (sub === 'import' && req.method === 'POST') {
        const body = await readBody(req);
        if (!Array.isArray(body)) return sendJSON(res, 400, { error: '导入数据必须是数组' });
        for (const p of body) {
            const err = validateProduct(p);
            if (err) return sendJSON(res, 400, { error: '某条记录无效：' + err });
        }
        return sendJSON(res, 200, replaceAll(body));
    }

    return sendJSON(res, 404, { error: 'API not found' });
}

// 解析天天基金 jsonpgz(...) 文本
function parseFund(text) {
    const m = text.match(/jsonpgz\((.*)\)/s);
    if (!m || !m[1].trim()) return null;
    try {
        const d = JSON.parse(m[1]);
        return {
            code: d.fundcode,
            name: d.name,
            jzrq: d.jzrq,     // 单位净值日期
            dwjz: d.dwjz,     // 单位净值（官方公布）
            gsz: d.gsz,       // 估算净值（盘中）
            gszzl: d.gszzl,   // 估算涨跌幅
            gztime: d.gztime  // 估值时间
        };
    } catch (e) {
        return null;
    }
}

// 解析新浪股票文本: var hq_str_sh600519="名称,开,昨收,现价,高,低,...,日期,时间,..."
function parseSinaStock(text, sym) {
    const m = text.match(/="([^"]*)"/);
    if (!m || !m[1]) return null;
    const f = m[1].split(',');
    if (f.length < 4) return null;
    const cur = parseFloat(f[3]);
    const prevClose = parseFloat(f[2]);
    const price = (!isNaN(cur) && cur > 0) ? cur : prevClose; // 开盘前现价为0，用昨收
    if (isNaN(price)) return null;
    const date = f[30] || '';
    const time = f[31] || '';
    return { code: sym, name: f[0], price, time: (date + ' ' + time).trim() };
}

// 解析东方财富 pingzhongdata/{code}.js：取基金名称 + 单位净值走势最后一条（最新官方净值）
function parsePingzhong(text, code) {
    const nameM = text.match(/var\s+fS_name\s*=\s*"([^"]*)"/);
    const m = text.match(/Data_netWorthTrend\s*=\s*(\[[\s\S]*?\]);/);
    if (!m) return null;
    let arr;
    try { arr = JSON.parse(m[1]); } catch (e) { return null; }
    if (!Array.isArray(arr) || arr.length === 0) return null;
    const last = arr[arr.length - 1];
    const nav = Number(last.y);
    if (!(nav > 0)) return null;
    // x 为北京时间当日 0 点的毫秒时间戳，+8h 后取 UTC 日期即为净值日
    const jzrq = new Date(Number(last.x) + 8 * 3600 * 1000).toISOString().slice(0, 10);
    return {
        code,
        name: nameM ? nameM[1] : '',
        jzrq,
        dwjz: String(nav),
        gsz: null,
        gszzl: null,
        gztime: null,
        source: 'official'
    };
}

async function handleFund(code, res) {
    if (!/^\d{6}$/.test(code)) return sendJSON(res, 400, { error: '基金代码应为6位数字' });
    const errs = [];
    let d = null;

    // 1) 优先：天天基金盘中估值（该接口目前可能已失效，失败则回退）
    try {
        const { status, buf } = await httpsGet(`https://fundgz.1234567.com.cn/js/${code}.js?rt=${Date.now()}`, {
            'Referer': 'https://fund.eastmoney.com/',
            'User-Agent': 'Mozilla/5.0'
        });
        if (status === 200) d = parseFund(buf.toString('utf8'));
        if (d) d.source = 'estimate';
        else errs.push(`估值接口不可用(HTTP ${status})`);
    } catch (e) {
        errs.push(`估值接口 ${e.message}`);
    }

    // 2) 回退：东方财富官方单位净值
    if (!d || !(Number(d.gsz) > 0 || Number(d.dwjz) > 0)) {
        try {
            const { status, buf } = await httpsGet(`https://fund.eastmoney.com/pingzhongdata/${code}.js?v=${Date.now()}`, {
                'Referer': 'https://fund.eastmoney.com/',
                'User-Agent': 'Mozilla/5.0'
            });
            const o = status === 200 ? parsePingzhong(buf.toString('utf8'), code) : null;
            if (o) d = o;
            else errs.push(`净值接口无数据(HTTP ${status})`);
        } catch (e) {
            errs.push(`净值接口 ${e.message}`);
        }
    }

    if (!d) {
        return sendJSON(res, 502, { error: `基金 ${code} 数据获取失败：${errs.join('；')}。请确认代码正确` });
    }
    sendJSON(res, 200, d);
}

async function handleStock(code, res) {
    const sym = code.toLowerCase();
    if (!/^(sh|sz|bj)\d{6}$/.test(sym)) {
        return sendJSON(res, 400, { error: '股票代码格式应为 sh600519 / sz000001' });
    }
    const url = `https://hq.sinajs.cn/list=${sym}`;
    const { buf } = await httpsGet(url, {
        'Referer': 'https://finance.sina.com.cn/',  // 新浪要求 Referer，否则 403
        'User-Agent': 'Mozilla/5.0'
    });
    const d = parseSinaStock(decodeGBK(buf), sym);
    if (!d) return sendJSON(res, 502, { error: '股票数据为空（代码可能有误）' });
    sendJSON(res, 200, d);
}

// 汇率缓存：{ "USD": { rate, ts } }，30 分钟有效
const RATE_CACHE = {};
const RATE_TTL = 30 * 60 * 1000;

// 取 1 单位 from 币种 = 多少人民币(CNY)
async function handleRate(from, res) {
    const cur = String(from || '').toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur)) return sendJSON(res, 400, { error: '币种应为3位字母代码，如 USD' });
    if (cur === 'CNY') return sendJSON(res, 200, { from: 'CNY', to: 'CNY', rate: 1, cached: false });

    const hit = RATE_CACHE[cur];
    if (hit && (Date.now() - hit.ts) < RATE_TTL) {
        return sendJSON(res, 200, { from: cur, to: 'CNY', rate: hit.rate, cached: true });
    }
    // 数据源：open.er-api.com（免费、无需 key）
    const url = `https://open.er-api.com/v6/latest/${cur}`;
    const { buf } = await httpsGet(url, { 'User-Agent': 'Mozilla/5.0' });
    let data;
    try { data = JSON.parse(buf.toString('utf8')); }
    catch (e) { return sendJSON(res, 502, { error: '汇率数据解析失败' }); }
    const rate = data && data.rates && Number(data.rates.CNY);
    if (!(rate > 0)) return sendJSON(res, 502, { error: `未获取到 ${cur}->CNY 汇率` });
    RATE_CACHE[cur] = { rate, ts: Date.now() };
    sendJSON(res, 200, { from: cur, to: 'CNY', rate, cached: false });
}

// 托管静态文件（防目录穿越）
function serveStatic(pathname, res) {
    let rel = decodeURIComponent(pathname);
    if (rel === '/') rel = '/index.html';
    const filePath = path.join(ROOT, rel);
    // 确保最终路径仍在 ROOT 内
    if (!filePath.startsWith(ROOT)) {
        return sendJSON(res, 403, { error: 'forbidden' });
    }
    fs.readFile(filePath, (err, data) => {
        if (err) return sendJSON(res, 404, { error: 'not found' });
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
            'Content-Type': MIME[ext] || 'application/octet-stream',
            'Access-Control-Allow-Origin': '*'
        });
        res.end(data);
    });
}

const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return sendJSON(res, 204, {});
    const u = new URL(req.url, `http://localhost:${PORT}`);
    try {
        if (u.pathname.startsWith('/api/')) {
            return await handleApi(req, res, u);
        }
        if (u.pathname === '/fund') {
            return await handleFund((u.searchParams.get('code') || '').trim(), res);
        }
        if (u.pathname === '/stock') {
            return await handleStock((u.searchParams.get('code') || '').trim(), res);
        }
        if (u.pathname === '/rate') {
            return await handleRate((u.searchParams.get('from') || '').trim(), res);
        }
        if (u.pathname === '/health') {
            return sendJSON(res, 200, { ok: true, endpoints: ['/fund?code=007339', '/stock?code=sh600519'] });
        }
        // 其余路径作为静态文件（含 / 与 /index.html）
        return serveStatic(u.pathname, res);
    } catch (e) {
        // 只读数据库给出可操作的提示
        if (/readonly/i.test(e.message)) {
            return sendJSON(res, 500, {
                error: `数据库不可写：${DB_FILE}。可能此前用过 sudo 导致文件归 root。请执行 sudo chown "$(whoami)" 该文件，或删除后重启。`
            });
        }
        sendJSON(res, 500, { error: e.message });
    }
});

// 仅当直接运行时才启动服务；被 require 时不启动（便于单测）
if (require.main === module) {
    server.listen(PORT, () => {
        console.log(`\n  服务已启动 → 在浏览器打开 http://localhost:${PORT}/`);
        console.log(`    页面:     http://localhost:${PORT}/index.html`);
        console.log(`    基金接口: http://localhost:${PORT}/fund?code=007339`);
        console.log(`    股票接口: http://localhost:${PORT}/stock?code=sh600519`);
        console.log(`    数据库:   ${DB_FILE}\n`);
        console.log('  保持本窗口运行即可，页面里点“刷新行情”会自动拉取。\n');
    });
}

// 导出解析函数便于单测
module.exports = { parseFund, parseSinaStock, parsePingzhong };
