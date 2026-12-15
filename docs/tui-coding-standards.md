# Broca TUI 编码规范与模块边界

> 适用范围：`broca-tui/`（包名 `broca_tui`）。
> 状态：**Phase 1 已落地并有守卫测试**；标注 `Phase 2` / `Phase 3` 的条目是计划中尚未实现、
> 但新增代码**从今天起就要按此写**的约定。
> 相关文档：`plans/tui-modular-plugin-refactor-plan-20261212.md`（G6 / G7）、
> `docs/architecture.md`、`docs/clients.md`（与 Web 共享的对外语义）。

本文档的存在理由：评审结论 G6 说得很直白——「模块化」很容易退化成"搬文件"，
所以每条规范都必须**有会变红的判据**。凡本文声明的规则，要么由
`broca-tui/tests/test_architecture.py` 守卫，要么由 `ruff check broca-tui` 守卫，
要么在下面的表格里明确写了「靠 review 守」。

---

## 1. 目录分层与依赖方向（G6）

### 1.1 单向依赖

```
screens/  ──┐
widgets/  ──┼──▶  stores/  ──▶  api/  ──▶  core/
            │        │           │          ▲
            └────────┴───────────┴──────────┘
                     （只允许向左/向下）
theme/  config.py  app.py  ← 组装根，可依赖以上任意一层
```

| 层 | 职责 | 允许依赖 | 硬禁止 |
|---|---|---|---|
| `core/` | 纯数据与纯函数：`TurnSummary` 等模型、`clean_error_message` 等清洗 | 标准库 | **`textual`**；任何上层（`stores` / `widgets` / `screens` / `plugins` / `app`） |
| `api/` | REST / Socket.IO 传输，只管"取数"，不碰 widget | `core`、标准库、`aiohttp` | **`textual`**；任何上层 |
| `stores/` | 会话状态 + 变更通知（`_notify_change()`），不做渲染 | `api`、`core` | **`textual`**；`widgets` / `screens` / `plugins` / `app` |
| `widgets/` | 可复用 UI 原语与组合块（`.py` + 同目录 CSS 常量） | `stores`、`core`、更底层的 `widgets/common` | `screens`（widget 不得 import 具体 screen） |
| `screens/` | 页面级编排：把 widgets 组装成屏、订阅 store | 全部下层 | `app.py` |
| `plugins/`（Phase 2） | 扩展宿主与贡献点注册 | 全部下层 | 具体 `screens` 内部实现 |

**判据**（`tests/test_architecture.py`，新增文件违规会立刻变红）：

- `test_core_and_api_import_no_ui_framework` — `core/`、`api/` 里出现 `import textual` 即失败；
- `test_core_and_api_import_no_upward_modules` — `core/`、`api/` 反向引用上层即失败；
- `test_stores_do_not_import_upward` — `stores/` 引用 `textual` 或上层即失败；
- `test_no_module_mixes_fetch_state_and_render` — 同一文件不得既取数又渲染
  （`api`/`stores` 里不准出现 widget 类型）。

> 常见违规写法：在 `core/models.py` 里为了"方便"继承 `textual.message.Message`。
> 事件类消息统一放 `widgets/common/events.py`（Phase 1 用户裁决），`core/` 保持零 UI 框架。

### 1.2 目录职责

| 目录 | 只放 | 不放 |
|---|---|---|
| `core/` | 模型、错误、纯函数 | 任何 I/O、任何 widget |
| `api/` | HTTP/Socket 客户端与 DTO 映射 | 状态、渲染 |
| `stores/` | 状态机 + 通知 | widget、CSS |
| `stores/chat/` | `ChatStore` 的**单一职责切片**（`base` / `socket` / `ingest` / `turns` / `history` / `runner`） | 跨切片重复实现同一职责 |
| `widgets/common/` | ≥2 个上层模块会用的原语 | 只有一个消费者的"顺手抽出来的工具" |
| `widgets/<域>/` | 该域的 widget（`message` / `layout` / `input` / `dialogs`） | 页面级编排 |
| `screens/` | Screen 与其私有组合块 | 可复用原语 |
| `patches/` | 对第三方私有实现的最小 monkeypatch（带版本/签名守卫与降级） | 业务逻辑、任何 `broca_tui` 其它层的依赖 |
| `theme/` | 主题变量、探测、跟随 | 业务逻辑 |

`stores/chat/` 的切片规则额外有守卫：`test_store_slices_have_single_responsibility`
（socket 处理只在 `socket.py`、消息摄入只在 `ingest.py`、turn 状态只在 `turns.py`、
runner 状态只在 `runner.py`）。

### 1.3 唯一实现原则

同一职责只允许一处实现，**抽公共函数而不是复制粘贴**：

- 错误消息清洗：只允许定义在 `core/errors.py`（守卫：`test_error_cleaning_single_definition`；
  重构前有 4 份副本）。
- 时间/时长/字数格式化：`widgets/common/formatting.py`。
- widget id 生成与安全化：`widgets/common/ids.py`。
- 折叠面板/分区壳：`widgets/common/panels.py`。
- Select 取值归一化：`widgets/common/select_utils.py`。

`widgets/common/` 不得只有定义没有消费者：`test_common_primitives_are_reused`
要求至少 3 个原语各有 ≥2 个上层模块引用（重构前的原语全是"复制粘贴 4 份"）。

### 1.4 上游缺陷补丁（`patches/`）

有些 Textual / Rich 的缺陷会直接毁掉成品观感，修复发布前只能 monkeypatch 顶住。
这类补丁统一收在 `broca_tui/patches/`，并且必须满足四条：

1. **一个入口**：`apply() -> bool`，幂等；重复调用不叠加；
2. **失败降级**：版本或私有 API 签名不认识就记一条日志后跳过——补丁失效的后果
   只能是"原来的毛病回来"，绝不能让 TUI 起不来；
3. **绑回归用例**：既断言"打补丁后正确"，也断言"撤掉补丁后确实坏"，
   上游修好时后者先红，提醒删补丁（补丁不许悄悄过期）；
4. **可删除**：注释里写清上游 issue 编号与删除条件。

现有补丁：

| 模块 | 治什么 | 上游 | 判据 |
|---|---|---|---|
| `patches/textual_cjk.py` | toast 中文中间缺字：合成器按 widget 边界切行，把跨切点的双宽字符换成两个空格 | [textual#6357](https://github.com/Textualize/textual/issues/6357)、[#6818](https://github.com/Textualize/textual/issues/6818) | `test_textual_cjk_compositor.py` |

---

## 2. 文件规模与拆分（500 行）

**任何源文件不得超过 500 行**（`wc -l` 口径，含注释与空行；守卫：
`test_no_source_file_exceeds_500_lines`）。重构前最大单文件 1387 行。

超过时按以下优先级拆，**不要**靠删注释或压空行糊过去：

1. **按职责切模块**：一个文件一件事（`turn_card` → `turn_card_css` / `turn_card_state` /
   `turn_card_sections` / `turn_card_update`）。
2. **大的 Widget 类切成 mixin 片段**：`class TurnCard(TurnCardStateMixin, TurnCardSectionsMixin, Widget)`，
   片段放同目录 `<name>_<aspect>.py`，公共同名。
3. **CSS 常量单独成文件**：`DEFAULT_CSS` 动辄几百行，抽到 `<name>_css.py`
   （示例：`widgets/message/turn_card_css.py`）。
4. **纯数据/纯函数下沉**：能脱离 Textual 的部分放 `core/` 或 `widgets/common/`，顺带获得可单测性。

拆分后的兼容性要求（重构期硬约束，G1/F4）：
**既有 widget id / class 名必须保留**，或在同一任务内等价替换并说明等价性
（`#chat-input` `#message-list` `#info-sidebar` `#agent-sidebar` `#chat-header`
`.chat-content` `.chat-screen` 被测试与样式共同依赖）。

---

## 3. CSS / 主题变量规范（G7）

### 3.1 只在 tokens 里定义，只在 CSS 里引用

- **TCSS 只允许引用变量，不允许声明变量**。`app.tcss` 与任何 `DEFAULT_CSS` / `CSS` 中
  **禁止**出现 `$name: value;`（重构前 `app.tcss` 顶层有 66 个，其中 13 个遮蔽了
  Textual 主题同名变量 → 切主题时这 13 个颜色不动）。
  守卫：`test_theme_gates.py::test_no_css_variable_declarations`。
- **颜色/尺寸的唯一来源是 `theme/tokens.py`**：`LIGHT_TOKENS` / `DARK_TOKENS` 两个
  `TokenSet`，由 `build_theme()` 装配成 `broca-light` / `broca-dark` 两个 `Theme`
  （原生语义走 `Theme(...)` 构造参数，TUI 私有走 `Theme(variables=...)`）。
- **CSS 里不允许出现 hex / `rgb()` 颜色字面量**：`Textual` 不支持条件声明，写死色值
  就必然在另一个主题下错色。守卫：`test_color_literals_only_in_tokens`。
  需要新的颜色 → 先在 `tokens.py` 加 token，再加引用。
- 半透明用 Textual 的 `$var N%` 语法（`background: $warning 10%;`），不要写
  `rgba(201, 168, 76, 0.1)`。

### 3.2 命名：私有一律 `broca-` 前缀，与 Textual 零交集

- **私有变量名一律 `broca-` 前缀**（`$broca-gray-800`、`$broca-msg-user-bg`、
  `$broca-fs-sm`、`$broca-header-height` …），且与 Textual 生成的 ~170 个变量名集合
  **交集为空**。守卫：`test_private_variable_names_disjoint_from_textual`（直接对
  `Theme.to_color_system().generate()` 求交集）——「撞名导致切主题失效」在命名层面
  就不可能性发生，而不是靠人工比对。
- 状态色、滚动条色这类 Textual 已有语义的变量，**直接引用 `$error` / `$success` /
  `$warning` / `$scrollbar*`**（值由主题给），不要自定义同义私有变量（否则又是两套真源）。
- CSS 里引用的每个 `$broca-*` 都必须在 tokens 里定义（守卫：
  `test_every_private_variable_used_in_css_is_defined`）；未定义变量 Textual 只会静默忽略，
  表现为「样式莫名不生效」。

### 3.3 灰阶反相技巧（light/dark 共用一份样式）

`broca-dark` 的 `broca-gray-50..900` 是 light 的**整体反相**（50↔900、100↔800…）。
因此 `.tcss` 里「浅底深字」的写法（`background: $broca-gray-50` + `color: $broca-gray-800`）
在 dark 主题下自动变成「深底浅字」，不需要为每条规则写第二份样式——TCSS 没有 `@media`，
也没有条件声明。主色阶（`broca-primary-*`）两套主题一致：sky 在深底上依然可读。
尺寸类 token（`space` / `fs-` / `radius` / `height` / `width`）两套主题**必须相同**，
守卫：`test_two_themes_registered_with_identical_key_sets`。

### 3.4 其他硬约束

- Textual **不支持 `@import`、不支持跨文件 CSS 变量**，也不支持 `@media`：
  主题只能走 `app.theme` + `Theme`，响应式只能靠 `on_resize` 驱动（Phase 2 的断点重排）。
- `theme/theme.tcss` 是重构前的死文件（无任何 `CSS_PATH` 引用、内容与 `app.tcss` 重复），
  Task 1.2.2 已删除；不要再建「第二份样式表」。

### 3.5 交互态：`hover` 与 `focus` 必须可区分

Textual 只有 `:hover` 和 `:focus` 两个交互伪类，**没有 `:focus-visible`**。而鼠标点击
也会给按钮焦点（`Screen` 收到 `MouseDown` 就 `set_focus`），所以：

- **禁止把 `:focus` 写成 `:hover` 的同款填充**。`:.nav-button` 曾经 hover / focus 都是
  `background: $broca-primary-700`，点一下 ☰ / ⚙️ / 🔄 那块高亮就永久留在按钮上，
  鼠标移开也不消失（用户报的「hover 沾粘」）。
- 「看起来像 hover 的焦点高亮」一律挂在键盘门禁下：`App.-kbd-nav <selector>:focus`。
  门禁类由 `BrocaTUIApp.on_event` 维护（`widgets/common/focus_origin.py`：
  键盘输入挂上、指针按下摘掉，等价 CSS 的 `:focus-visible`），样式侧不要自己判断来源。
- 全局 `Button:focus` 的边框环同理（`App.-kbd-nav Button:focus`）：否则点任何按钮都会
  多一圈边框，而且边框占尺寸，会把布局挤动一格。
- Textual 内置的 `Button.-style-default:focus` 还有两样残留（`text-style` 取
  `$button-focus-text-style` = `reverse`，以及 5% `background-tint`），`app.tcss` 里按静止态
  显式写回；新增按钮类时若静止态不是 `bold`，要一并写回（现有：`.refresh-btn-header`、`.crew-tab`）。
- 输入类控件（`Input` / `Select`）**不受此限**：点进输入框本来就该看得见焦点。
- 守卫：`tests/test_focus_visible.py`（真终端路径点击 → 断言全部可见样式回到静止态；
  键盘焦点仍在；门禁随输入来源开合）。

### 3.6 重绘红线：未变的卡片一律不重绘

明细模式（`MessageCard` 一条消息一张卡）的列表每次 store 变更都会把**整份消息数组**
重新推下来。渲染层必须做到「只有真的变了的卡才重绘」：

- `MessageCard.update_message` 用**源字典身份**（`message is self._source_message`）
  做变更检测，未变直接返回；调用方（`message_list_modes` / `message_list_concise`）
  必须把 store 里那份 dict **原样**传进来，不要 `dict(message)` 再包一层 ——
  包一层身份就变了，刚挂上来的卡会被判成「变了」白画一遍。
- **禁止在每次渲染时无条件改 class**。`set_class` → `update_node_styles` →
  `stylesheet.update_nodes` 会重算**本节点及其所有后代**的样式匹配，是 O(子树) 的
  操作。曾经的写法是每张卡每次都「移除旧变体 + 加回新变体」= 每卡 2 次样式重算，
  N 张卡一帧 O(N²)：**实测 120 张卡一次重绘 1433ms**，而 store 的节流窗口只有
  150ms —— 流式输出时一帧都画不完，用户看到的就是「消息来得快，页面底部一片空白」。
- 变体 class 在 `MessageCard.__init__` 里用 `add_class(..., update=False)` **挂载前**
  写好（初始样式本来就要随 mount 算一次），挂载后只有变体真的变化才 `set_class`。
- 一次 store 变更只允许**当前显示模式**那一侧触发渲染（`set_messages(render=...)` /
  `set_turn_summaries(render=...)`），别让两侧各画一遍。

守卫：`tests/test_detail_render_incremental.py`（未变的卡 `_update_body` / `set_class`
调用次数必须为 0；120 张卡的 20 次流式重绘必须在毫秒级）。

#### 简洁模式（`TurnCard`）的同一红线

简洁模式更容易踩：一次 store 变更 `_reconcile_children` 会对**所有** `TurnCard` 调
`update_turn`，而它内部有 20+ 次 `Label.update` / `Static.update`（Textual 里都带
`refresh(layout=True)`，等于把整屏布局标脏）。**实测 120 张卡「内容一个字没变」的一次
推送要 125ms**，而 store 节流窗口只有 150ms —— 一帧就吃掉整个窗口。

- `TurnSummary` 在 store 里是**就地 mutate** 的 dataclass（`turn.final_response += ...`），
  对象身份永远不变，所以身份比对在这里无效。改用**渲染指纹**：
  `turn_card_signature.turn_render_signature()` 只收「会影响显示」的字段，
  `update_turn` 开头算一次、和上次画完的指纹比，**相等且没有待补画的分区就直接返回**
  （不 deepcopy、不 query、不 update）。同一份数据再推一遍：**125ms → 0.7ms**。
- 新增任何「画在卡上」的字段，**必须同步加进指纹**，否则那张卡会永远停在旧内容；
  反过来，与显示无关的字段（内部 id、时间戳）不要加，否则等于没修。
- 活跃 turn 的耗时是**时钟**驱动的：指纹里要带一个「秒桶」（`format_duration` 是按整
  秒显示的），否则没新内容时 `12s → 13s` 的走字会停。这类「不算内容但会变」的显示量
  一律按显示精度取桶，不要把 `time.time()` 原样塞进指纹。
- 卡片内部自己节流的分区（回复正文 20ms / 推理 0.4~2s / 工具摘要 0.2s）被跳过时，
  必须置 `_pending_flush`：下一次推送即使数据没变也要补画，否则最后一段增量永远不显示。
- 只在需要时才造控件：`#todo-item-*` / `#cf-file-*` 由
  `_ensure_todo_labels()` / `_ensure_cf_labels()` **按当前条数懒创建**（上限 50）。
  曾经 `compose()` 一次性预创建 250 个，200 轮会话 = 5 万常驻 widget，建卡/内存都翻
  几倍。注意隐藏（`display: none`）节点不参与布局，所以这条省的是挂载与内存，
  **不能**指望它降低每帧 re-arrange 成本。
- 列表头部 `_sync_list_header()` 同理：文案没变就不要 `Label.update`（它每次都会带走
  一次全屏 reflow，而每次 store 变更至少走到它 2 次）。
- 列表头部这个 `Label`（`#list-header`）必须挂在 `#turn-scroll` **内部的第一行**，
  与 Web 的 `list-header` 同构。「只有滚到顶部才看得见」由滚动本身负责；一旦把它挂到
  滚动区外面，`has_more` 为真时它就变成常驻提示 —— 用户看到的是
  「chat 页始终显示加载更多（上滑）」。守卫：`tests/test_list_header_visibility.py`。

守卫：`tests/test_turn_card_signature.py`（每个可见字段变化都必须改指纹）、
`tests/test_concise_render_incremental.py`（未变的卡 `Label.update` / `_update_all_sections`
次数为 0；120 卡 20 次流式重绘 < 0.4s；正文必须真的落到卡上）、
`tests/test_turn_card_sections.py`（每卡 widget 数 ≤ 60）。

**量性能要用对方法**：`pilot.pause()` 里 `_wait_for_screen` 对**每个 widget** 各发一次
`call_later`，开销 O(widget 数)，用它量「渲染耗时」会把成本夸大一个数量级
（120 卡 × 250 widget 时能被它撑到 1.7s）。要么量 `screen._on_chat_change()` 的同步耗时，
要么同步耗时 + 一次 `screen._on_timer_update()`，要么直接数调用次数（最稳）。

贴底逻辑（`message_list_scroll.py`）同一红线：轮询判定「用户上滑」只有一个依据 ——
`scroll_y` 相对上次观察**真的变小了**；内容变高、变短引起的夹取、整体重建引起的
归零都不是用户操作。任何把它们混为一谈的改动都会让贴底永久失效（最新内容跑到
视口下方，看起来同样像「底部空白」）。

---

## 4. 命名与代码风格

- 模块名小写下划线、**名词优先**（`turn_card` 而不是 `handle_turn_card` 或 `tc`）；
  一个模块一件事，避免 `utils.py` / `helpers.py` 这种无处不放的桶。
- Widget 类名大驼峰且以语义结尾：`TurnCard` / `AgentSidebar` / `ChatInput`；
  Textual `Message` 子类以动词短语结尾：`NavigateToCrew` / `SubmitMessage`。
- **消息类搬出 widget 时必须显式 `namespace=`**：Textual 的 `handler_name` 由
  `__qualname__` 推导，搬到模块级后若不写 `namespace=`，`on_xxx_yyy` 处理器会**静默失效**
  （不报错、不生效，只表现为"点了没反应"）。widget 内可保留同名类属性别名以兼容
  `hasattr(Widget, 'NavigateToCrew')` 形式的既有断言。
- 私有状态用 `_` 前缀；跨模块访问要给出公开方法，不要在多处直接改 `store._xxx`。
- 中文注释可以（本项目既有风格），但**注释解释"为什么"而不是"是什么"**；
  尤其要把失效模式写清楚（"若不设 `strict=True` 则会静默截断"）。

### 静态检查

`broca-tui/pyproject.toml` 的 `[tool.ruff]` 是 TUI 唯一静态检查配置：

```bash
ruff check broca-tui     # 必须 All checks passed!
```

选中规则：`E4` `E7` `E9` `F`（pyflakes：未定义名/未用导入）+ `I`（import 排序，
分层方向一眼可见）+ `B`（bugbear：可变默认参数、裸 `except`、`zip` 不严格）。
`E501`（行宽）刻意不选——中文注释硬折行反而难读，行宽靠 review 管。

重构前基线是 8 处 `F401`（`tests/conftest.py` 2 / `tests/test_config.py` 4 /
`tests/test_tui_smoke.py` 2），Phase 1 已归零。**新增代码不得引入任何新命中。**

### 4.1 终端独占：日志一律落文件，绝不写 stderr

Textual 用 raw mode + 备用屏幕**独占整个终端**：任何直接写到 stderr 的字节都会被
终端就地打印，表现为「日志糊在界面中间」并打乱后续重绘——真实故障就是聊天页上
压着两行 `08:29:07 | ERROR | ... Unclosed client session`。

装配在 `core/terminal_logs.terminal_output_guard()`，由 `BrocaTUIApp.run()` 包住
`App.run()`：

- 关掉 loguru 的 stderr sink（`broca.logging_config.set_console_output(False)`），
  这条管道也接住了 stdlib `logging`（含 asyncio 的错误日志）；
- 把 `sys.stderr` 重定向到 `<log_dir>/tui-stderr.log`，兜住绕过 loguru 的写入
  （`print(..., file=sys.stderr)`、`logging.lastResort`、`warnings`）；
- 退出（含异常）后全部还原，命令行后续输出照旧。

由此推出三条**硬约束**：

1. TUI 代码里不要 `print()` 调试、不要 `logging.basicConfig()`、不要自建写 stderr
   的 handler。要看日志就读 `~/.broca/logs/agent.log` 与 `tui-stderr.log`。
2. 自建的 `APIClient`（`self._api = api or XxxAPI()`）必须在 `on_unmount` 里用
   `core.lifecycle.close_api_soon()` 关掉；注入进来的归调用方管，不要关。
   不关会漏 aiohttp session，GC 时 asyncio 会打 `Unclosed client session`。
3. `run_test()` 不经过 `App.run()`，所以 headless 测试不会改日志去向——需要断言
   时用 `capfd`（fd 级捕获），**不要** monkeypatch `sys.stderr`（pytest 的 fd 捕获
   会在 fixture 之后把它重新绑回去）。

判据：`tests/test_terminal_logs.py`、`tests/test_api_lifecycle.py`。

---

## 5. 测试规范

### 5.1 必须走 FakeBackend，绝不碰真实环境

`broca-tui/tests/conftest.py` 提供三层隔离，**新测试必须使用**：

| fixture | 作用 |
|---|---|
| `_isolate_tui_home`（`autouse`） | 把 `HOME` 重定向到 `tmp_path/fake_home`，重置 `TUIConfig` 单例 → 不读不写真实 `~/.broca/` |
| `fake_backend` | 替换 `APIClient._request`，按路径分发假响应 → **不发真实 HTTP** |
| `offline_socket` | 短路 `ChatStore.connect()`，但仍把 `connected` 置真 → 输入框可用 |
| `offline_backend` | 上面两个的合并开关，**涉及 REST + Socket 的用例一律用它** |

规则：

- 任何会触发 `APIClient` / `ChatStore.connect()` 的用例都必须带 `offline_backend`，
  否则会去连 `127.0.0.1:9000` / `6868`——测试机上变慢、偶发失败，
  开发者机器上甚至可能误连生产服务。
- 不得硬编码真实 `~/.broca/` 路径，需要配置目录时用 `tmp_path`。
- 断言要**能防住历史 bug**：不写 `assert x is not None` 这种恒真的话；
  对"高度塌陷""列表空白""loading 卡死"这类回归，断到具体数值/数量/状态。
- 调试用的 `print` 探针不允许留在仓库里：临时文件命名 `*debug*.py` 的用途是
  "定位问题时随手写"，问题定位完必须把**有效断言**迁进正式测试文件、删掉探针
  （Phase 1 已把 6 个 `*debug*.py` 归并进 `test_turn_rendering.py` / `test_layout_height.py`）。
- 新测试文件按被测对象命名（`test_turn_rendering.py` / `test_layout_height.py`），
  不按"当时我在调什么"命名。

### 5.2 headless 测试的写法

- `pytestmark = pytest.mark.asyncio` + `app.run_test(size=(120, 40))`；
- 等待条件用"泵事件循环"的 `_wait_for(pilot, predicate)` 重试模式，不要 `sleep`；
- `CSS_PATH` 是 `App` 的 **Classvar**，只能在类定义里声明，传给 `App.__init__` 会 `TypeError`；
- 布局类断言要等一次 `pilot.pause()` 让 Textual 完成布局再读 `size` / `region`；
- **host App 一律继承 `tests/_themed_app.py` 的 `ThemedApp`，不要直接继承 `textual.app.App`**：
  `app.tcss` 与各 widget 的 `DEFAULT_CSS` 只引用 `$broca-*`（由主题注入），
  裸 `App` 会抛 `UnresolvedVariableError: $broca-gray-50`；
- 点击类断言要「先 `pilot.pause()` 等布局，再 `assert await pilot.click(selector)`」：
  widget 的 `region` 还没算出来时 `pilot.click` 会落在 (0,0) 并**静默丢失**
  （Pilot.click 的返回值就是「是否真的落在目标上」，不要丢掉它）。

### 5.3 基线

- 全量：`python -m pytest broca-tui/tests -q` —— Phase 1 收尾时 **372 passed**（重构前 260）；
- 架构守卫：`python -m pytest broca-tui/tests/test_architecture.py -q`；
- 主题门禁：`python -m pytest broca-tui/tests/test_theme_gates.py -q`；
- 设置屏 / 跟随 / 降级：`python -m pytest broca-tui/tests/test_settings_theme.py broca-tui/tests/test_theme_follow.py -q`；
- 静态：`ruff check broca-tui`；
- 基线数字下降必须能解释（删掉的是 `*debug*` 探针里的弱断言），不允许静默减少覆盖。

---

## 6. 新增能力时的检查清单

新增一个 widget / screen / store 之前，按顺序自查：

1. 它属于哪一层？依赖方向对不对（`core`/`api` 有没有被污染）？
2. 会不会超过 500 行？超了按 §2 的四种拆法先拆再写。
3. 有没有和 `widgets/common/` 现有原语重复？（格式化 / id / 面板壳 / Select 归一化）
4. CSS 里有没有写 `$name: value;` 声明？私有变量是不是 `$broca-` 前缀且有 `theme/tokens.py` 来源？
5. 搬移了 Textual `Message` 类？`namespace=` 写了没有？
6. 测试用了 `offline_backend` 没有？断言能防住哪个历史 bug？有没有留下 `print` 或 `*debug*` 文件？
   - 涉及主题/跟随的用例必须注入 `ThemeRuntime(probe=…)`（见 §9），
     **不要**真的去写终端：`run_test()` 不经过 `App.run()`，探测与字节流包装都不会自动发生；
7. 会不会直接写终端？日志只能走文件（见 §4.1）：不放 `print`、不自建 stderr handler，
   自建的 `APIClient` 在 `on_unmount` 里 `close_api_soon()`。
8. `ruff check broca-tui` 有没有新增命中？

---

## 7. 规范条目 → 判据对照表

| 规范 | 判据 | 自动化 |
|---|---|---|
| `core/` / `api/` 零 `textual` | `test_core_and_api_import_no_ui_framework` | ✅ |
| 依赖方向不反向 | `test_core_and_api_import_no_upward_modules`、`test_stores_do_not_import_upward` | ✅ |
| 取数/渲染不混装 | `test_no_module_mixes_fetch_state_and_render` | ✅ |
| 同一职责一处实现 | `test_error_cleaning_single_definition` | ✅ |
| 日志不上屏（终端独占） | `test_terminal_logs.py`（guard + `App.run` 接线） | ✅ |
| 自建的 aiohttp session 必须关闭 | `test_api_lifecycle.py` | ✅ |
| store 切片单一职责 | `test_store_slices_have_single_responsibility` | ✅ |
| ≤500 行 | `test_no_source_file_exceeds_500_lines` | ✅ |
| common 原语真被复用 | `test_common_primitives_are_reused` | ✅ |
| 上游补丁有守卫 + 回归用例 | `test_textual_cjk_compositor.py`（含"撤掉补丁必须坏"的对照组） | ✅ |
| 静态检查零命中 | `ruff check broca-tui`（`[tool.ruff]` in `broca-tui/pyproject.toml`） | ✅ |
| 测试离线（FakeBackend / fake HOME） | `conftest._isolate_tui_home`、`fake_backend`、`offline_backend` | ⚠️ 约定 + review |
| host App 走 `ThemedApp`（否则 `$broca-*` 未定义） | 未定义变量会直接抛 `UnresolvedVariableError` | ✅ 间接 |
| `:focus` 不复刻 `:hover`（点击不留残影） | `test_focus_visible.py::test_*_leave_no_focus_residue` | ✅ |
| 键盘焦点仍然可见 | `::test_keyboard_focus_keeps_highlight` | ✅ |
| 无 `$name:` 变量声明 | `test_theme_gates.py::test_no_css_variable_declarations` | ✅ |
| `$broca-` 前缀且与 Textual 零交集 | `::test_private_variable_names_disjoint_from_textual` | ✅ |
| 颜色字面量只在 tokens | `::test_color_literals_only_in_tokens` | ✅ |
| 两套主题键集合一致 | `::test_two_themes_registered_with_identical_key_sets` | ✅ |
| 切主题全区域重绘 | `test_settings_theme.py::test_theme_switch_repaints_all_regions`（变量解析值 + SVG fill 双层） | ✅ |
| 弹窗随主题重绘 | `::test_open_modal_recolors_on_theme_switch`、`::test_agent_query_dialog_recolors_too` | ✅ |
| `ctrl+,` 可达（含模态下） | `::test_ctrl_comma_opens_settings`、`::test_settings_screen_is_reachable_while_modal_open` | ✅ |
| 跟随双路触发 | `::test_follow_mode_applies_terminal_scheme_within_2s`、`::test_focus_reprobe_path_covers_terminals_without_2031` | ✅ |
| 探测失败安静降级 | `::test_unresponsive_terminal_starts_without_delay`、`::test_probe_never_raises_when_terminal_missing` | ✅ |
| 报告字节不吞键 | `test_theme_follow.py::test_wrapper_failure_keeps_keys_working`、`::test_real_app_input_untouched_by_terminal_reports` | ✅ |
| widget id/class 契约稳定 | 既有测试直接引用 `#chat-input` 等选择器 | ✅ 间接 |
| 无 `*debug*` 探针留仓 | `ls broca-tui/tests/*debug*.py` 无匹配 | ⚠️ review |

---

## 附录 A：`*debug*.py` 分诊映射表（Phase 1 Task 1.1.5）

重构前 `broca-tui/tests/` 有 6 个 `*debug*.py` 探针（共 10 个 `test_` 函数、497 行）。
逐个判定「保留断言 → 迁入正式文件 / 真·调试垃圾 → 删除」，**没有整批删除**：

| 原文件 | 原用例 | 处置 | 去向 |
|---|---|---|---|
| `test_blank_turns_debug.py` | `test_message_list_render_direct` | 保留断言（去 `print`） | `test_turn_rendering.py::test_message_list_renders_injected_turns` |
| `test_blank_turns_debug.py` | `test_chat_screen_turn_rendering` | **删除**：断言只有 `len(children) >= 1`（空态占位也满足），且未接 FakeBackend 会打真实端口 | 被 `::test_chat_screen_renders_turns_from_backend`（`== 2` + 类型 + 尺寸 + 接口命中）完全覆盖 |
| `test_blank_turns_debug.py` | `test_turn_card_compose` | 保留断言 | `test_turn_rendering.py::test_turn_card_composes_standalone` |
| `test_blank_turns_debug2.py` | `test_chat_screen_renders_turns_from_backend` | 整条迁入（已用 `offline_backend`） | `test_turn_rendering.py` 同名 |
| `test_blank_turns_debug2.py` | `test_chat_screen_lifecycle` | 整条迁入 | `test_turn_rendering.py` 同名 |
| `test_blank_turns_debug3.py` | `test_store_change_rerenders_turn_list` | 整条迁入 | `test_turn_rendering.py` 同名 |
| `test_chatinput_debug.py` | `test_chatinput_height` | 整条迁入 | `test_layout_height.py::test_chatinput_height` |
| `test_css_debug.py` | `test_message_list_css` | **删除**：全是 `print`，零断言；「CSS 是否加载」已由两处 `size.height > 0` 断言覆盖 | — |
| `test_layout_debug.py` | `test_minimal_layout` | 保留断言（用真实 `app.tcss` 类名） | `test_layout_height.py::test_main_content_height_distribution` |
| `test_layout_debug.py` | `test_specific_css_layout` | **删除**：内联 CSS 只测 Textual 自身的高度算法，不测本项目代码 | — |

结果：10 个测试函数 → 7 个（`test_turn_rendering.py` 5 条 + `test_layout_height.py` 2 条）。
全量通过数：重构前基线 260 → 分诊前 314（含这 10 条 debug）→ 分诊后 **311 passed**
（少掉的 3 条全是弱断言 `>= 1` 或零断言的探针，覆盖没有下降；
`test_no_source_file_exceeds_500_lines` 等 8 条架构守卫与 46 条主题测试同时变绿）。

---

## 8. 偏好持久化与回滚策略（Task 1.4）

### 8.1 文件与职责

| 文件 | 谁写 | 内容 | 删掉它的后果 |
|---|---|---|---|
| `~/.broca/configs/tui.json` | TUI（`core/preferences.py`） | `theme_mode`（`follow`/`light`/`dark`）、`display_mode`（`concise`/`detail`）、`detected_theme`、`last_session_id` | 主题/显示模式/上次会话回落默认（`follow` + `concise`），其余功能照常 |
| `~/.broca/configs/extensions.json` | 后端 / Web（Phase 3 起 TUI 也读） | 各扩展的启用状态 | 扩展状态回落默认，**不影响**主题与显示模式 |
| `~/.broca/configs/configs.json` | 部署 | 后端地址、client id | 连接配置回落 localhost，与偏好无关 |

三条铁律：

1. **唯一真源**：主题相关状态只写 `tui.json`，不写 legacy 别名（TUI 没有历史键，
   伪造兼容层只会制造第二真源）。
2. **互不双写**：`tui.json` 与 `extensions.json` 各自独立读写。这既是回滚落点，
   也防止「TUI 与后端抢着写同一个文件」。
3. **容错方向**：缺失 / 非法 JSON / 字段类型错 / 未知取值 → **回落默认，不抛异常、不阻断启动**；
   单个字段坏掉不影响其它字段（`Preferences.from_dict` 逐字段归一化）。

### 8.2 三态主题语义

- `theme_mode = follow`（默认）：渲染源是 `detected_theme`（上次探测结果），
  终端配色变化时**只有在 follow 模式**才接受更新；探测失败时用 `detected_theme` 兜底。
- `theme_mode = light` / `dark`：手动模式，**进入即 detach**，终端事件一律不改写。
- 切回 `follow` 即重新 attach，并立刻按 `detected_theme` 渲染一次（避免闪默认色）。

判据入口：`Preferences.is_following`（是否订阅）与 `Preferences.effective_theme`（渲染什么）。
**不要在别处再写一遍 `theme_mode == "follow"` 的判断**——两个判据一旦分叉就会出现
「订阅着但渲染手动主题」这种半状态。

### 8.3 回滚

| 出问题的部位 | 回滚动作 | 影响面 |
|---|---|---|
| 主题机制（变量/探测/跟随） | 删 `tui.json`（或只删 `theme_mode` 字段）→ 回落 `follow`+`dark`；`BROCA_TUI_THEME=light\|dark` 可在不改文件的情况下强制明暗 | 仅主题 |
| 显示模式 | 删 `tui.json` 的 `display_mode` 字段 | 仅显示模式 |
| 扩展宿主 | 删 `extensions.json` → 扩展状态回默认；`tui.json` 不受影响 | 仅扩展 |
| 整个偏好子系统 | 删 `tui.json`：TUI 回到「首次启动」状态，不报错 | 无（其余功能不受影响） |

写盘本身是**原子**的（同目录临时文件 + `os.replace`）：进程在写一半被杀，
最坏结果是旧值仍有效，而不是文件损坏导致设置丢失。

## 9. 主题跟随终端：三态、双路触发与降级（Task 1.2.3）

三态语义只在 `core/preferences.py`（判据）与 `theme/runtime.py`（接线）里实现，
屏幕上永远只读 `ThemeRuntime.state()` 的一次性快照，不再自己判断。

### 9.1 谁负责什么

| 模块 | 职责 | 绝不做什么 |
|---|---|---|
| `theme/protocol.py` | 终端报告的纯解析（OSC 10/11、CSI 996/997） | 不做 I/O |
| `theme/detect.py` | 启动时主动查询 + 硬超时（默认 100ms） | 不抛异常、不 sleep 等第二次 |
| `theme/follow.py` | 运行期从按键字节流里剥离报告 | 不复制 Textual 输入循环、不吞键 |
| `theme/manager.py` | 注册/切换 Theme，列出可选项 | 不读偏好、不探测 |
| `theme/runtime.py` | 读写偏好 + 三态决策 + 应用主题 | 不解析协议、不做终端 I/O |
| `screens/settings.py` | 展示三态与能力提示、把用户选择转发给 runtime | 不判断「是不是 follow」 |

### 9.2 两条触发路径（缺一条功能就是半截）

| 路径 | 触发条件 | 实现 | 覆盖的终端 |
|---|---|---|---|
| 实时跟随 | 终端主动发 `CSI ? 997` / `OSC 11` | `XTermParser.feed` 包装 → `runtime.on_reports` | iTerm2 / kitty / VS Code ≥ 1.8x（支持 2031） |
| 焦点重探 | `AppFocus`（切走再切回） | `BrocaTUIApp._on_app_focus` → `runtime.reprobe()` | 不支持 2031、但用户会切窗口的老终端 |

两条路径都只在 `Preferences.is_following` 为真时生效；手动模式下**连探测都不打**
（`reprobe` 在冷却与模式判断之后才发查询）。

### 9.3 降级矩阵

| 失效情况 | 表现 | 代码落点 |
|---|---|---|
| 终端不回应查询 | 100ms 内返回，回落 `detected_theme`（无记录则 `dark`），启动不卡 | `detect.probe_background_color` + `runtime._probe_once` |
| 非 TTY / 无 `termios` / Windows | 直接 `ok=False` + 原因，走 `COLORFGBG` 或兜底 | `detect._posix_modules` |
| 终端回了一堆看不见的字节 | 报告被剥离，按键一个不丢 | `follow.ThemeReportFilter` |
| Textual 升级导致 `XTermParser.feed` 变形 | 包装返回 `False`，降级为「仅启动时探测」，按键照常 | `follow.install_feed_wrapper` + `test_wrapper_failure_keeps_keys_working` |
| 偏好文件损坏 | 回落默认三态，不阻断启动 | `core/preferences.read_preferences` |

设置屏必须把「当前终端不支持实时跟随」写成可见提示（`SettingsScreen.follow_hint`），
而不是静默失灵——否则用户会以为主题坏了。

### 9.4 手动排查

```bash
BROCA_TUI_NO_PROBE=1 broca tui     # 完全跳过探测（判断「是不是探测慢」）
BROCA_TUI_THEME=light broca tui    # 强制明暗，不改任何文件
```

`ThemeRuntime.state()` 里的 `probe_source` / `probe_reason` / `live_follow_status`
就是排查所需的三元组，设置屏把它们直接渲染出来。
