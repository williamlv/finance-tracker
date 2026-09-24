# 理财资产持仓追踪 Portfolio Tracker

一个用于追踪 **理财 / 基金 / 股票** 实时持仓的本地小工具。前端纯静态页面，后端是一个零依赖的 Node 服务，既托管页面、又代理实时行情与汇率、还用 SQLite 持久化数据。

- 多类型持仓：理财、基金、股票
- 按 **银行 / 机构** 分组，带小计，可点击折叠
- **多币种**：默认人民币，其他币种按当时汇率折算，统计统一以人民币汇总
- **自动拉取**基金估值 / 股票报价 / 外币汇率（一键刷新）
- **净值历史**留痕（每次净值变化记录一行）
- 数据存本地 **SQLite**，支持 JSON 备份导出 / 恢复
- 涨红跌绿，明暗主题切换

---

## 一、环境要求

- **Node.js ≥ 22.5**（使用了内置的 `node:sqlite`，无需 `npm install` 任何依赖）
- 校验版本：

  ```bash
  node -v   # 需 v22.5 或更高
  ```

> 拉取实时行情 / 汇率需要联网访问公开数据源（天天基金、新浪财经、open.er-api.com）。

---

## 二、快速开始

在项目目录执行：

```bash
node proxy-server.js
```

启动后控制台会打印类似信息：

```
  [DB] 使用数据库: /path/to/finance-tracker/data.sqlite (可写 ✓)

  服务已启动 → 在浏览器打开 http://localhost:8787/
    页面:     http://localhost:8787/index.html
    基金接口: http://localhost:8787/fund?code=007339
    股票接口: http://localhost:8787/stock?code=sh600519
    数据库:   /path/to/finance-tracker/data.sqlite
```

然后浏览器打开 **http://localhost:8787/** 即可使用。保持该终端窗口运行不要关闭。

> 建议始终通过 `http://localhost:8787/` 访问（前后端同源）。直接双击 `index.html`（`file://`）也能用，但更推荐前者。

### 自定义端口 / 数据库位置

```bash
PORT=9000 node proxy-server.js                 # 换端口
DB_PATH=/data/finance.sqlite node proxy-server.js   # 把数据库放到别处
```

若改了端口，在浏览器控制台执行一次（让前端指向新端口）：

```js
localStorage.setItem('finance-proxy-base', 'http://localhost:9000')
```

---

## 三、目录结构

```
finance-tracker/
├── index.html        页面结构
├── app.css           样式（含主题、涨红跌绿配色）
├── app.js            前端逻辑（渲染、表单、调用后端 API）
├── proxy-server.js   Node 服务：静态托管 + 行情/汇率代理 + SQLite + REST API
├── data.sqlite       本地数据库（自动生成，不纳入 git）
└── README.md         本文档
```

---

## 四、使用说明

### 1. 新增 / 编辑产品

点击右上角 **“新增产品”**，或某行的铅笔图标编辑。字段：

| 字段 | 说明 |
|------|------|
| 产品类型 | 理财 / 基金 / 股票。选基金或股票时，“产品代码”会提示格式，并可自动拉取行情 |
| 银行 / 机构 | 下拉选择已有机构，或选 “+ 新增机构…” 手动输入新机构 |
| 产品名称 | 必填 |
| 货币 | 默认人民币 CNY；选其他币种会出现“汇率”输入并自动获取 |
| 汇率 | 仅非人民币时显示，1 外币 = ? 人民币，可点按钮重取或手改 |
| 产品代码 | 理财随意；**基金填 6 位代码**（如 007339）；**股票填带市场前缀**（如 sh600519 / sz000001） |
| 持仓份额 | 必填 |
| 持仓总成本 / 成本价 | 二者联动，填一个自动推算另一个 |
| 当前净值 / 持仓收益 | 二者联动 |

> 新增 / 编辑面板**点击面板外不会关闭**，只有“取消 / 保存”可关闭，避免误触丢失填写内容。

### 2. 更新净值的三种方式

- **手动**：点某行“当前净值”旁的铅笔图标，输入最新净值。
- **自动（单条）**：基金 / 股票行的 🔄 图标，从数据源拉取最新估值 / 报价。
- **自动（全部）**：右上角 **“刷新行情/汇率”**，一次性刷新所有基金、股票行情**和**外币汇率。

每次净值变化都会写入 `nav_history` 历史表，并更新“上次更新”时间（精确到秒）。

### 3. 机构分组与折叠

持仓按机构分组显示，每组表头给出该机构的 **成本 / 市值 / 收益小计**。点击机构表头可**折叠 / 展开**该组，折叠状态会记住（存浏览器本地）。机构表头的 ✏️ 可**重命名机构**（该机构下所有产品同步更新）。

**拖拽排序**：按住产品行左侧的 ⋮⋮ 拖动，可在**同一机构内**调整顺序，松手自动保存到数据库（不能拖到其他机构）。

### 4. 多币种与人民币换算

- 人民币持仓汇率固定为 1。
- 外币持仓：行内金额按**原币**显示并标注币种（如 `USD`），同时给出 `≈¥折算值`。
- **所有统计**（总资产 / 成本 / 收益、各机构小计）一律按 `份额 × 净值 × 汇率` 折算成**人民币**汇总。
- 汇率是“**获取当时**”的快照，不会自动随时间变；要更新点“刷新行情/汇率”。

### 5. 配色

遵循中国习惯：**盈利 / 上涨为红色，亏损 / 下跌为绿色**。

### 6. 备份与恢复

- **导出备份**：右上角“导出备份”，下载当前全部持仓为 JSON 文件。
- **导入备份**：右上角“导入备份”，选择 JSON 文件，会**整体替换**数据库中现有持仓（操作前有确认）。
- 也可以直接复制 `data.sqlite` 文件做物理备份。

---

## 五、数据存储

数据保存在本地 **SQLite** 文件 `data.sqlite`（与 `proxy-server.js` 同目录，可用 `DB_PATH` 覆盖）。使用单文件回滚日志模式（DELETE），**不会**产生 `-wal` / `-shm` 附属文件，备份只需拷这一个文件。

### 表结构

**products（当前持仓）**

| 列 | 类型 | 说明 |
|----|------|------|
| id | TEXT | 主键 |
| name | TEXT | 产品名称 |
| type | TEXT | 理财 / 基金 / 股票 |
| institution | TEXT | 银行 / 机构 |
| code | TEXT | 产品 / 基金 / 股票代码 |
| shares | REAL | 持仓份额 |
| cost_price | REAL | 成本价（均价） |
| current_nav | REAL | 当前净值 / 价格（原币） |
| currency | TEXT | 货币代码，默认 CNY |
| fx_rate | REAL | 1 外币 = ? 人民币，CNY 恒为 1 |
| last_updated | TEXT | 上次更新时间 `YYYY-MM-DD HH:mm:ss` |
| sort_order | INTEGER | 排序 |

**nav_history（净值历史）**

| 列 | 类型 | 说明 |
|----|------|------|
| id | INTEGER | 自增主键 |
| product_id | TEXT | 关联产品 |
| ts | TEXT | 时间戳 |
| nav | REAL | 当时净值 |
| source | TEXT | 来源：create / edit / manual / fund / stock / import |

---

## 六、REST API

后端在同一端口提供以下接口（前端即调用这些）。

### 持仓 CRUD

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/products` | 列出全部持仓 |
| POST | `/api/products` | 新增持仓 |
| GET | `/api/products/:id` | 取单条 |
| PUT | `/api/products/:id` | 更新持仓 |
| DELETE | `/api/products/:id` | 删除持仓（含其历史） |
| POST | `/api/products/:id/nav` | 更新净值并写历史，body `{ nav, source }` |
| POST | `/api/products/:id/fx` | 更新汇率，body `{ rate }` |
| GET | `/api/products/:id/history` | 该产品净值历史 |
| POST | `/api/products/reorder` | 保存排序，body `{ ids: [...] }` |
| POST | `/api/institutions/rename` | 机构改名，body `{ from, to }` |
| POST | `/api/import` | 批量替换全部持仓（备份恢复 / 迁移），body 为产品数组 |

### 行情 / 汇率代理

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/fund?code=007339` | 基金估值/净值（天天基金） |
| GET | `/stock?code=sh600519` | 股票实时报价（新浪财经） |
| GET | `/rate?from=USD` | 1 外币 = ? 人民币（open.er-api.com，30 分钟缓存） |
| GET | `/health` | 健康检查 |

示例：

```bash
curl http://localhost:8787/api/products
curl "http://localhost:8787/fund?code=007339"
curl "http://localhost:8787/rate?from=USD"
```

---

## 七、数据源与免责

| 用途 | 数据源 | 说明 |
|------|--------|------|
| 基金 | 天天基金 `fundgz.1234567.com.cn`（估值）→ 东方财富 `fund.eastmoney.com/pingzhongdata`（净值） | 优先取**盘中估值**；估值接口不可用时（目前已基本失效）自动回退为**最新官方单位净值**（通常为上一交易日） |
| 股票 | 新浪财经 `hq.sinajs.cn` | A 股实时报价；开盘前用昨收价 |
| 汇率 | `open.er-api.com` | 免费、无需 key |

以上均为**第三方公开接口**，非官方、可能随时变动或不可用。**银行理财产品**没有公开接口，只能手动维护净值。

> 理财有风险，投资需谨慎。本工具仅用于个人记录，数据仅供参考，不构成任何投资建议。

---

## 八、常见问题

**Q：提示“不能写入只读数据库 / readonly database”，且重启后数据丢失？**
多为之前用过 `sudo node proxy-server.js`，导致 `data.sqlite` 归 root 所有，普通用户无法写入。修复（项目目录执行其一）：

```bash
sudo chown "$(whoami)" data.sqlite   # 保留数据，改回当前用户
# 或
rm -f data.sqlite                    # 清空重来（会丢数据）
```

然后**不要加 sudo** 重新 `node proxy-server.js`。

**Q：点“刷新行情”报拉取失败？**
确认 `node proxy-server.js` 正在运行、能联网；基金代码须 6 位、股票须带 `sh/sz` 前缀。

**Q：换了端口后页面调不到接口？**
浏览器控制台执行 `localStorage.setItem('finance-proxy-base','http://localhost:你的端口')` 后刷新。

---

## 九、备份建议

数据库是单文件，建议定期备份：

```bash
cp data.sqlite "backup-$(date +%F).sqlite"
```

或在页面用“导出备份”留一份带日期的 JSON。

---

## 十、开源协议 License

本项目基于 **MIT 协议**开源，详见 [LICENSE](./LICENSE)。简言之：可自由使用、复制、修改、分发（含商用），但需保留版权与许可声明，且作者不承担任何担保责任。
