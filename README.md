# 字形工作台 Glyph Workbench

浏览器端的招牌字形设计工作台：把手绘风格的几何字形做成**可反复改笔画、排成词组、交给印刷方的矢量稿**。
纯前端应用（React + TypeScript + Canvas + SVG + IndexedDB），不生成系统字体、无后端、无登录账号。

- 设计空间 **y 轴向上为正**；每个轮廓 = 显式起点 + 首尾相接的**二次贝塞尔段**，直线用“控制点=两端中点”表示。
- 允许多轮廓重叠/嵌套，填充统一按 **非零绕数（non-zero winding）**；反向内轮廓形成孔洞。
- 相邻段**共用同一个端点 id**，移动端点不会留细缝；拆分/删除保持闭合与**稳定段身份**；零面积轮廓不能发布。
- 两种光栅化策略共用同一轮廓与 non-zero 规则：**直接法**（逐行对二次曲线求根）与**折线法**（受误差约束的自适应细分）。
- 导出保留**真实二次曲线（SVG `Q` 指令）**，不是放大的截图；工程可存 IndexedDB、可导出/导入 JSON。

## 技术栈

| 关注点 | 选型 |
| --- | --- |
| 框架/语言 | React 18 + TypeScript 5（strict） |
| 构建/开发 | Vite 5 |
| 画布 | Canvas 2D（`quadraticCurveTo` + ImageData 扫描线掩码） |
| 矢量 | 内联 SVG 与 `.svg` 文件导出（真实 Q 曲线 + `fill-rule="nonzero"`） |
| 持久化 | IndexedDB（库 `glyph-workbench`，对象库 `projects`） |
| 测试 | Vitest（几何/光栅化/模型 23 例 + 交换包 15 例 + React SSR 4 例，共 42 例） |

## 本地启动

需要 Node 22（容器内固定 `/opt/node-22/bin/node`）。依赖走 npmmirror 镜像。

```bash
# 1. 安装依赖（若默认 npm 缓存目录无写权限，可指定临时缓存，见下）
npm install
#   备用：npm_config_cache=/tmp/npm-cache npm install

# 2. 开发服务器（默认 http://localhost:8000 ，监听 0.0.0.0）
npm run dev

# 3. 生产构建（先 tsc 类型检查，再 vite 打包到 dist/）
npm run build

# 4. 本地预览生产产物
npm run preview          # http://localhost:8000

# 5. 单元测试
npm test
```

### Docker / Compose 一键启动

交付物包含可一键启动的 `Dockerfile`（多阶段：Node 构建 → nginx 托管静态文件）与 `docker-compose.yml`。

```bash
docker compose up --build
# 打开 http://localhost:8000
```

> 当前隔离容器内没有 Docker 守护进程，无法在此执行 `docker build`；
> 但容器内等价的构建步骤 `npm run build` 已实际通过（见“验证记录”）。Dockerfile 仅用标准 `node:22-alpine` 与 `nginx:alpine` 镜像。

## 测试账号

本应用是**纯本地前端工具，没有账号/鉴权系统**，打开即用，数据保存在浏览器自身的 IndexedDB 中，不涉及服务端账号。

## 功能与需求对照

| 需求 | 实现位置 |
| --- | --- |
| y 向上设计空间、显式起点、首尾相接二次段、直线中点控制 | `src/core/geometry.ts` |
| 多轮廓重叠/嵌套、non-zero 填充、反向内轮廓成孔 | `src/core/rasterize.ts` |
| 共用端点、移动无细缝、拆分/删除保持闭合与段身份 | `src/core/model.ts` |
| 零面积/未闭合轮廓不能发布 | `model.validateForPublish` |
| 直接法逐采样位置求根；折线法自适应细分 | `rasterizeDirect` / `flattenGlyph` |
| 细分偏差 ≤ 当前显示坐标 0.25px、多点采样（非只查两端） | `src/core/flatten.ts` |
| 放大后重新细分；保持孔洞/相交，窄孔消失则继续细分，否则标未完成 | `flattenGlyph` + `checkTopology`（`CheckPanel` 自适应收紧 0.25→0.03） |
| 两策略同一 non-zero 规则；半开区间；切触不额外改绕数 | `halfOpenHit` / `splitAtYExtrema` + 切触专项测试 |
| Canvas 与 SVG 轴向变换一致 | `src/core/transform.ts`（`matrix(s 0 0 -s ox oy)`） |
| 外 CCW 内 CW 环形字样；反转内框孔填实 | `samples.makeRing` + `CheckPanel`③ |
| 控制点拉出端点包围盒，真实曲线极值定边界 | `geometry.segBounds/glyphBounds` + `samples.makeCurvedDiamond` + `CheckPanel`④ |
| 样句按字宽推进、非包围盒紧拼；负边距笔画伸出推进框 | `SampleLine.tsx`、`svg.exportLineSvg` |
| 左边距=minX（改则整体平移、字宽不变）；右边距=advance−maxX（仅改字宽） | `model.setLeftSideBearing/setRightSideBearing` |
| 编辑/缩放/样句/导出共用已确认版本；撤销恢复段身份与边距 | `src/core/project.ts`、`useWorkbench.ts` |
| 小字号与放大预览的孔/边缘/求值工作量可检查 | `SamplePanel` + `CheckPanel`①② |
| 保存再开不改变填充或曲线 | IndexedDB 结构化克隆（真实曲线原样落盘） |
| 导出 SVG 真实曲线 + 工程文件 | `src/core/svg.ts`、`src/core/storage.ts` |
| **轮廓交换包**：只收设计坐标有向闭合折线/字宽/轮廓身份、不输出设备指令 | `src/core/exchange.ts` + `ExchangePanel`⑤ |
| 每字最大顶点数与设计单位误差上限；端点弦起、参数中点递归拆分 | `ExchangeParams` + `runSubdivision` |
| 控制点到弦距离作保守上界；退化弦用控制点到端点距离 | `segmentConservativeBound` |
| 最大误差候选两路（rescan / priority），输出一致仅工作量不同 | `runSubdivision` + `ExchangePanel`② 工作量对比 |
| 顶点预算按闭环计（首点不重复、公共端点只算一次） | `analyzeGlyph`（`glyphVertices`） |
| 保持绕向/无自交/孔嵌套；窄孔闭合拒绝并标出错段、不删孔 | `validateTopology` + `ExchangePanel`④ |
| 导出固定轮廓与参数、重读交换包叠源字形校验；改动即过期 | `buildPackage`/`parsePackage`/`verifyPackage`/`exchangeSignature` |

### 内置几何字样

启动即载入 4 个字样（`src/core/samples.ts`，1000 单位字身、基线 y=0）：

- `O` 圆环：外框逆时针 CCW + 内框顺时针 CW，默认带孔；
- `■` 实心方框：单 CCW 直线环（直线段控制点为中点）；
- `◇` 曲线菱形：控制点外推到端点包围盒之外，用于验证真实极值决定边界；
- `8` 双环相叠：两个部分重叠的 CCW 圆，验证重叠区 non-zero 仍填充。

圆弧用 4 段二次贝塞尔近似，控制系数 q = √2 − 0.5 ≈ 0.9142，使每段中点精确落在圆弧上。

### 交换包演示字样（在「交换包」标签页一键载入）

`exchangeDemoGlyphs()` 另提供 3 个专为交换包演示构造的字样（不默认进启动工程，避免干扰原工作台）：

- **长平边夹小急弯 `⌐`**：底边是近直长平边（控制点仅离弦 0.8），顶边中部夹半径 14 的小急弯。
  平边一条弦即达标、几乎零损失；急弯消耗绝大多数顶点，直观体现“最大上界优先”的工作量集中。
- **几乎接触的内外轮廓 `◎`**：外框顶边是一条浅弧（真实凸起 bulge=3），弧下 gap=1 处放一个小孔。
  当误差上限 ≥ bulge 时顶边一条弦即达标，但弦下沉 3 > gap 把细孔闭合 → 标记 `holeCollapse` 拒绝并标出错段；
  收紧上限让顶边被细分贴合真实弧后，孔得以保留。
- **恰好用满预算 `◔`**：一个圆，载入时把预算设为该字形所需顶点数（4·2^k）。
  此时状态为 complete 且 `实际顶点 = 所需顶点`；预算减 1 即 `budget_exceeded`（保持未完成，绝不放宽误差）。

## 两种光栅化策略

- **直接法 `direct`**：帧首把每条二次段在 y 极值处切成 y 单调片（切触一分为二），每个像素行对命中的单调片解 `B(t).y = y` 的二次方程。求根每行重复进行，不缓存跨字号几何。工作量指标 = 求根调用次数。
- **折线法 `flat`**：de Casteljau 递归细分，二次曲线到弦的最大偏差有解析值 `0.5·|C−M|`（恰在 t=0.5），并额外采样 t=0.25/0.5/0.75 复核；偏差 ≤0.25px 才停止。折线几何只在当前字号有效，**放大后以新缩放重新细分**。工作量指标 = 边区间判定次数。

两者都用同一套半开区间扫描线：有向边仅在 `min(y) ≤ 扫描y < max(y)` 命中，端点/极值行不重复计数；切触点两片贡献一正一负互相抵消。`CheckPanel` 并排放出两套掩码与工作量，并断言差异（若有）只出现在轮廓边缘像素。

### 拓扑保持与“未完成”标记

`checkTopology` 用**对原始曲线直接求根**作为真值，校验折线的：① 每轮廓面积符号与面积比（窄孔塌缩会被抓住）；② 轮廓间嵌套关系。
`CheckPanel` 在 0.25px 不满足时自动收紧到 0.125/0.0625/0.03 继续细分；深度上限（24）耗尽仍不达标则明确显示“未完成”，不会静默通过。

## 轮廓交换包（刻绘接收端协议，`src/core/exchange.ts`）

刻绘/雕刻接收端只接受**直线闭环**。直接把真实二次曲线当折线导出时，设计者无法知道字形被折线化后损失了多少。
交换包把“折线化”做成一个**可显式验收**的过程，让损失量、点数与拒绝原因都可观察，而不是导出一个“看起来差不多”的文件。

**协议内容**（`ExchangePackage`）：只含按**设计坐标**（y 向上）书写的**有向闭合折线**、字宽 `advance`、**轮廓身份**（id 与顺序）。
`deviceCommands` 恒为 `null`——**不输出任何真实设备指令**；`parsePackage` 会拒绝任何携带设备命令的包。

**作者参数**（`ExchangeParams`）：每字最大顶点数、设计单位误差上限。

**细分判据**（严格按题面）：
1. 每条原二次曲线从**端点弦**开始，递归按**参数中点** t=0.5 拆分（de Casteljau）；
2. 以**控制点到弦（中点）的距离**作为整段曲线到弦的**保守上界**，只有该界 ≤ 上限才接受（真实最大偏差恰为上界的一半，见 `trueDeviationFromBound`，故判据保守 2×）；
3. **退化弦**（两端点几乎重合）单独用**控制点到两端点的最大距离**判断。

**两种候选选取策略**（结果必须一致，仅工作量不同）：
- `rescan`：反复扫描所有现存弦段取上界最大者。易重跑，但会反复评估已经平直的段（工作量 = 累计扫描叶子数）。
- `priority`：最大堆只取出并细分误差最大的段；被拆父段已出堆、其旧误差不复存在（工作量 = 堆比较次数，并集中）。
- 两路都“**最大上界优先、同值按轮廓索引→原段索引→深度→左右路径**”选取，因此**输出逐点一致**，已在单测中对环形/长平边/预算字样逐一比对。

**顶点预算按闭环计**：首点不在末尾重复、相邻段公共端点只算一次（闭环折线顶点数 = 边数 = 边界数），`glyphVertices` 即预算消耗。

**拓扑保持**（设计坐标，折线 vs 原始曲线真值）：轮廓绕向、无自交、孔嵌套（旋转换帧的射线法，规避水平对齐简并）。
即使每段距离界都达标，只要折线化造成**窄孔闭合**（轮廓间折线互相穿过，或轮廓面积比 < 0.75）仍**拒绝**（`holeCollapse`），
并**标出出错段**（`TopoIssue.segId`），**绝不自动删孔**。

**状态**：`complete` / `budget_exceeded`（预算不足，保持未完成候选）/ `topology_rejected` / `depth_capped`。
只有 `complete` 允许作为交付冻结导出；预算不足时保持未完成，**不私放宽误差**。

**冻结与过期**：`buildPackage` 固定轮廓与参数、写入 `exchangeSignature`（字形几何 + 参数 + 字宽的确定性签名）；
`verifyPackage` 重读交换包并**叠到源字形**核对绕向/面积比/字宽/预算，**签名不一致即过期**（误差或预算改动、移动端点等都会使旧包过期）。

## 验证记录（实际执行过的验证）

以下命令均在本容器内实际执行：

1. **类型检查**：`./node_modules/.bin/tsc -b` 通过，无错误（`strict` + `noUncheckedIndexedAccess`）。
2. **单元测试**：`npm test` → **3 个测试文件、42 个用例全部通过**。原有 26 例之外新增交换包 15 例 + 面板 SSR 1 例，覆盖：
   - 保守上界口径（非退化=控制点到弦中点；退化=控制点到端点最大距离）；
   - 顶点预算按闭环计（首点不重复、顶点数=边数），**恰好用满预算=complete、减 1=budget_exceeded**；
   - `rescan` 与 `priority` 两路在环形/长平边/预算字样上**折线逐点一致**、工作量非零且不同；
   - 长平边仅 1 点、急弯消耗多数点数；
   - 几乎接触内外轮廓在 tol≥bulge 时 `holeCollapse` 拒绝并标出错段、轮廓数不变（不删孔），收紧公差后恢复；
   - 交换包只含设计坐标折线/字宽/轮廓身份、`deviceCommands=null`；拒绝携带设备命令的包；
   - 重读叠源字形校验通过；**参数变更 / 移动端点使旧包过期**（签名不一致、`verifyPackage` 标记过期）。
   - 原 26 例（环形/双策略掩码/切触/细分/编辑/度量/极值/发布/SVG）继续通过。
3. **生产构建**：`npm run build` 成功，53 模块，产出 `dist/`（JS 210KB / gzip 71KB）。
4. **开发服务器冒烟**：`vite --host 0.0.0.0 --port 8000` 启动后，`/`、`/src/main.tsx`、`/src/core/exchange.ts`、`/src/core/samples.ts`、`/src/components/ExchangePanel.tsx` 经 Vite 按需编译均返回 HTTP 200（面板模块可正确转译）。
5. **React 渲染冒烟**：用 `react-dom/server` 服务端渲染 `GlyphSvg`/`SampleLine`，断言真实 `Q` 路径、`fill-rule="nonzero"`、双子路径与按字宽 `translate` 推进，并服务端渲染 `ExchangePanel` 验证交换包协议文案与状态（4 例）。
6. **交换包实测数值**（vitest 内打印核对）：长平边夹小急弯在 tol=1 时 `rescan` 评估 70 次、`priority` 仅 9 次，二者均 13 顶点；预算字样所需 64 点，预算=64 → complete；几乎接触内外轮廓 tol=4 → `topology_rejected`。
7. **导出物人工核对**：实际打印导出 SVG，确认 `matrix(1 0 0 -1 …)` 与 Canvas 同向翻转、路径为真实 Q 曲线；曲线菱形真实包围盒（maxX≈866.23）超出端点包围盒（860）。

> 未执行：容器内无浏览器/Docker 守护进程，因此未做真实浏览器像素截图与 `docker build`；Canvas/IDB 与交换包面板的可视化由核心模块单测 + Vite 转译冒烟覆盖，Dockerfile 的构建步骤与已验证的 `npm run build` 完全一致。

## 目录结构

```
src/
  core/            纯逻辑层（无 React，可单测）
    geometry.ts    二次贝塞尔、包围盒、Green 面积、绕向、闭合、拆分/合并
    transform.ts   y 向上设计空间 → 屏幕/SVG 的统一轴向变换
    flatten.ts     0.25px 误差自适应折线细分
    rasterize.ts   non-zero 扫描线（直接法/折线法）、半开区间、拓扑校验
    model.ts       稳定 id 的编辑操作、度量、发布校验
    samples.ts     内置几何字样 + 交换包演示字样
    project.ts     工程、草稿/已确认版本、撤销重做
    storage.ts     IndexedDB 与工程 JSON 导入导出
    svg.ts         真实曲线 SVG 导出
    exchange.ts    轮廓交换包：保守界细分、预算会计、拓扑校验、包构建/重读/过期
    canvasRender.ts Canvas 矢量/折线/掩码/控制柄绘制
  components/       React UI（编辑画布、字形列表、度量、样句、自检、交换包、导出）
  hooks/useWorkbench.ts  全局状态与动作
```
