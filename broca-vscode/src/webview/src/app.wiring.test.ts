/**
 * VS Code webview 宿主能力接线守卫（I04 / I15 / I16）。
 *
 * 回归背景：`App.vue` 重构时只把 `messages/busy/...` 传给了 `ChatWorkspace`，
 * 忘了 `asr` / `attachmentAdapter` / `draftStorage` 三个端口 —— 共享 `ChatInput`
 * 于是永远拿不到宿主桥，麦克风与 📎 在 VS Code 里是死按钮（Web 端当时是接了线的，
 * 所以两端行为不一致，也没有任何用例发现）。
 *
 * `broca-vscode` 的 vitest project 没有 Vue 插件（无法挂载 SFC），所以这里做源码级
 * 契约断言：只要模板里少传一个端口、或退回 `@send`（会与 `@send-with-files` 重复发送），
 * 用例就红。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import { BrocaExtensionsKey, ExtensionOutlet, createExtensionRegistry } from '@broca/features'

function read(relative: string): string {
  const root = process.cwd().endsWith('broca-vscode') ? process.cwd() : resolve(process.cwd(), 'broca-vscode')
  return readFileSync(resolve(root, relative), 'utf8')
}

/**
 * 源码契约断言必须对格式化免疫：`prettier` 会把一行函数体展开成多行、
 * 也会重排属性换行。先压掉所有空白再匹配，断言的语义只剩「这段代码在」。
 */
const flat = (source: string) => source.replace(/\s+/g, ' ')

/**
 * 聊天屏的接线已收口到共享绑定层 `useChatShell`（对齐 crew 的 `useCrewWorkspace`）。
 * 两端 App.vue / Chat.vue 只负责 `v-bind="shell.props"` + `v-on="shell.handlers"`
 * 以及两三个宿主回调，所以「端口有没有接上」的守卫落在绑定层上。
 *
 * 这份共享绑定层位于 `packages/features`，由 features project 的
 * `useChatShell.test.ts`（真实 store + 内存 platform）做行为覆盖；这里做源码级
 * 契约守卫，确保两端外壳不会绕过它各自再写一份。
 */
describe('VS Code App.vue 通过共享绑定层接线聊天屏', () => {
  const app = read('src/webview/src/App.vue')
  const shell = readRepo('packages/features/src/screens/useChatShell.ts')
  const webChat = readRepo('broca-web/frontend/src/views/Chat.vue')

  it('binds every prop/handler from useChatShell instead of hard-coding them', () => {
    // 顺序断言（对格式化免疫）：`:no-session` 必须排在 `v-bind="shell.props"` 之后，
    // 否则会被 `shell.props` 的同名键静默覆盖（语义见下面的「空状态页」用例组）。
    expect(flat(app)).toMatch(
      /<ChatWorkspace v-if="chatMounted" v-bind="shell\.props" v-on="shell\.handlers" :no-session="noSession"\s*>/,
    )
    // 外壳里不应再出现手写的 props/handlers（两侧会各自漂移）。
    expect(app).not.toMatch(/@send-with-files=/)
    expect(app).not.toMatch(/:asr="asrAdapter"/)
    expect(app).not.toMatch(/:attachment-adapter="attachmentAdapter"/)
    expect(app).toMatch(/const shell = useChatShell\(\{/)
  })

  it('Web 外壳用同一份绑定层（唯一事实源）', () => {
    expect(webChat).toMatch(/<ChatWorkspace v-bind="shell\.props" v-on="shell\.handlers">/)
    expect(webChat).toMatch(/const shell = useChatShell\(\{/)
    expect(webChat).not.toMatch(/@send-with-files=/)
  })

  it('derives the attachment / draft ports from the platform host bridge', () => {
    // Phase 3：语音输入不再经绑定层透传 —— 麦克风由 `extensions/voice-input` 注册
    // `AudioInput` token 提供，宿主桥的 `asr` 只给该扩展自己用（`HostBridge.asr` 已可选）。
    expect(shell).not.toMatch(/asrAdapter/)
    expect(shell).toMatch(/const draftStorage = platform\.storage/)
    expect(shell).toMatch(/const attachmentAdapter: AttachmentAdapter \| undefined = platform\.hostBridge/)
    expect(shell).toMatch(/await platform\.hostBridge!\.uploadFile\(\{ content: file, name: file\.name \}\)/)
    expect(shell).toMatch(/const completionSources = useChatCompletionSources\(/)
  })

  it('sends through sendWithFiles only (binding @send too would double-send)', () => {
    expect(shell).toMatch(/sendWithFiles: \(payload\) =>/)
    // handlers 契约里故意没有 `send`：ChatInput 会同时 emit 两者。
    expect(shell).not.toMatch(/^  send:/m)
    // files-only 消息必须也被放行（store 侧允许空文本 + 附件）。
    expect(shell).toMatch(/void chat\.sendUserMessage\(text, undefined, files\)/)
  })

  it('routes /redo as a client-side command and previews attachments via the host', () => {
    expect(shell).toMatch(/if \(text === '\/redo'\)/)
    expect(shell).toMatch(/platform\.realtime\.emit\('redo'/)
    // 平台差异只经回调注入：VS Code 用 HostBridge.openFile，Web 用 window.open。
    expect(shell).toMatch(/options\.onPreviewFile\?\.\(file\)/)
    expect(app).toMatch(/onPreviewFile: \(file\) => \{/)
    expect(app).toMatch(/platform\.hostBridge\?\.openFile\(file\.path\)/)
  })

  it('busy 直接来自连接状态（漏桥接就会永久显示「停止」）', () => {
    // 源码守卫要对格式化免疫：prettier 会把 `get busy() { return x }` 展开成多行。
    expect(flat(shell)).toContain('get busy() { return chat.connecting }')
    expect(flat(shell)).toContain('get connected() { return chat.connected }')
  })
})

describe('空状态面板（无会话也能开 chat 页）的 webview 接线', () => {
  const app = read('src/webview/src/App.vue')
  const chatWorkspace = readRepo('packages/features/src/screens/ChatWorkspace.vue')

  it('passes :no-session after v-bind="shell.props" (otherwise it would be overwritten)', () => {
    const src = flat(app)
    const bindAt = src.indexOf('v-bind="shell.props"')
    const noSessionAt = src.indexOf(':no-session="noSession"')
    expect(bindAt).toBeGreaterThan(-1)
    expect(noSessionAt).toBeGreaterThan(bindAt)
    // 判定只看 `init-data` 来的 `activeSessionId`：空串 = 这个面板还没有会话。
    expect(src).toContain('const noSession = computed(() => !activeSessionId.value)')
  })

  it('renders the centred prompt + create CTA only when noSession is true', () => {
    const src = flat(app)
    expect(src).toContain('<template v-if="noSession" #no-session>')
    expect(src).toContain('data-testid="no-session-prompt"')
    expect(src).toContain('data-testid="no-session-create"')
    expect(src).toContain('@click="openCreateFromEmptyState"')
    // 文案：有项目时点名项目，否则说「还没有任何会话」。
    expect(src).toContain('当前工作区（${workspaceName.value}）还没有会话')
  })

  it('create CTA reuses the drawer auto-create path instead of a new creation flow', () => {
    const src = flat(app)
    const start = src.indexOf('function openCreateFromEmptyState(): void {')
    expect(start).toBeGreaterThan(-1)
    // 只检查这个函数体（到下一个 `}` 为止），避免命中别处的同名片段。
    const body = src.slice(start, src.indexOf('}', start))
    expect(body).toContain('drawerAutoCreate.value = true')
    expect(body).toContain("goToShellScreen(navigation, 'sessionDrawer'")
    // 复用既有的「提交 → selectSession → sessionChanged → 宿主换面板」链路。
    expect(src).toContain(':auto-create="drawerAutoCreate"')
  })

  it('keeps the empty-state hint inside the page (no bottom-right toast)', () => {
    // G1：右下角通知已由宿主的 `openEmptyChat()` 取代，webview 侧不得再弹提示。
    expect(app).not.toContain('showInformationMessage')
  })

  it('shared ChatWorkspace actually owns the noSession prop + no-session slot', () => {
    // 跨包契约：宿主传的 `:no-session` 与 `#no-session` 槽必须被共享屏真实消费，
    // 否则两端各自「以为」接好了（webview project 无 Vue 插件，只能做源码级断言；
    // 组件行为断言在 features project 的 `screens.test.ts`）。
    const src = flat(chatWorkspace)
    expect(src).toContain('noSession?: boolean')
    expect(src).toContain("'broca-chat-workspace--no-session': noSession")
    expect(src).toContain('<slot v-if="noSession && $slots[\'no-session\']" name="no-session" />')
  })
})

describe('删除当前会话后两端共用同一份落点流程', () => {
  const app = read('src/webview/src/App.vue')
  const webChat = readRepo('broca-web/frontend/src/views/Chat.vue')
  const shared = readRepo('packages/features/src/screens/useSessionDeletion.ts')

  it('Web 与 VS Code 都把抽屉的 remove 事件接到 useSessionDeletion', () => {
    expect(flat(app)).toContain('@remove="removeSession"')
    expect(flat(webChat)).toContain('@remove="removeSession"')
    expect(app).toMatch(/const \{ removeSession \} = useSessionDeletion\(\{/)
    expect(webChat).toMatch(/const \{ removeSession \} = useSessionDeletion\(\{/)
    // 之前 VS Code 直接把事件接到 slice，删当前会话后面板不动。
    expect(app).not.toMatch(/@remove="sessions\.deleteSession"/)
  })

  it('共享流程覆盖：离开旧位置 → 重拉列表 → 探测落点 → 清旧会话状态', () => {
    expect(flat(shared)).toContain('await options.leaveCurrent?.()')
    expect(flat(shared)).toContain('const sessionsLoaded = await options.sessions.fetchSessions()')
    expect(flat(shared)).toContain('await resolveSessionLanding({')
    expect(flat(shared)).toContain('await options.onNoLanding({ sessionsLoaded })')
  })

  it('VS Code 删掉当前工作区最后一个会话 → 落点收窄到工作区并换成空状态面板', () => {
    const src = flat(app)
    // 落点只在当前工作区：保留「只看当前项目」筛选（没打开文件夹才回退全库）。
    // 以前关掉它会挑到别的项目的会话，删空本工作区后看起来像「面板自己换了个陌生会话」。
    expect(src).toContain('sessions.setFilterByWorkspace(Boolean(defaultWorkspace))')
    expect(src).not.toContain('sessions.setFilterByWorkspace(false)')

    // 没有落点 → 上行空会话 id，由宿主换成真正的空状态面板（同列 openEmptyChat + 关旧面板）。
    const start = src.indexOf('onNoLanding: async ({ sessionsLoaded }) => {')
    expect(start).toBeGreaterThan(-1)
    const body = src.slice(start, src.indexOf('},', src.indexOf("call('sessionChanged'", start)))
    expect(body).toContain("getMessenger().call('sessionChanged', { sessionId: '' })")
    // 拉列表失败（空快照）时不许断言「当前工作区没有会话」。
    expect(body).toContain('if (!sessionsLoaded) return')

    // 面板会被替换掉，不再「删空即弹创建框」：创建入口交给空状态页上的 CTA。
    expect(src).not.toContain('if (sessionsLoaded) drawerAutoCreate.value = true')
  })
})

describe('Agent 配置保存统一走共享绑定层', () => {
  const app = read('src/webview/src/App.vue')
  const webChat = readRepo('broca-web/frontend/src/views/Chat.vue')
  const shell = readRepo('packages/features/src/screens/useChatShell.ts')
  const agentSlice = readRepo('packages/features/src/stores/agentSlice.ts')

  it('Web 与 VS Code 的弹窗都把保存交给同一个 shell.saveAgentConfig', () => {
    // 用可 await 的 prop 而不是 emit：VS Code 的 v-if 会在 emit 后立刻卸载弹窗。
    expect(flat(app)).toContain(':save-handler="shell.saveAgentConfig"')
    expect(flat(webChat)).toContain(':save-handler="shell.saveAgentConfig"')
    expect(app).not.toMatch(/@save="shell\.saveAgentConfig"/)
    expect(webChat).not.toMatch(/@save="shell\.saveAgentConfig"/)
    expect(app).not.toMatch(/updateAgentConfig/)
    expect(webChat).not.toMatch(/updateAgentConfig/)
  })

  /**
   * 回归：弹窗查 tools/skills 必须带 workspace，否则 workspace 级自定义工具与 skill
   * 在列表里根本不存在（后端只有带 workspace 才扫 `.broca/tools.py` / `skills`）。
   * 收口到共享弹窗时漏过一次，两端同时丢能力。
   */
  it('两端都把 workspace 传给弹窗（否则自定义工具/skill 找不到）', () => {
    expect(flat(app)).toContain(':workspace="shell.agentConfigWorkspace"')
    expect(flat(webChat)).toContain(':workspace="shell.agentConfigWorkspace"')
    expect(shell).toMatch(/const agentConfigWorkspace = computed\(/)
    // VS Code 用「打开的文件夹」兜住没记 workspace 的老会话
    expect(flat(app)).toContain('fallbackWorkspace: defaultWorkspace')
  })

  it('请求与成功反馈只有共享 store 一份实现（无平台分支）', () => {
    expect(shell).toMatch(/async function saveAgentConfig\(/)
    expect(shell).toMatch(/await agentStore\.saveAgentConfig\(/)
    expect(agentSlice).toMatch(/await ctx\.apiClient\.call\('updateAgentConfig'/)
    expect(agentSlice).toContain("ctx.feedback.success('配置已保存')")
    expect(agentSlice).not.toMatch(/platform ===/)
    expect(agentSlice).not.toMatch(/vscode|isWeb|browser/)
  })
})

describe('VS Code entry wiring for attachment display URLs', () => {
  const main = read('src/webview/src/main.ts')

  it('resolves backend-relative attachment URLs against the injected backend origin', () => {
    // webview 的 origin 是 `vscode-webview://`：没有 mediaBaseUrl 时
    // `/api/files/raw?path=…` 会被当成 webview 内部资源，缩略图必然破图。
    expect(main).toMatch(/mediaBaseUrl: serverUrl \? `\$\{serverUrl\}\/api` : '\/api'/)
    expect(main).toMatch(/getInitialData\(\)\?\.serverUrl/)
  })
})

describe('VS Code extension upload fallback (no cloud storage)', () => {
  const chatWebView = read('src/extension/chatWebView.ts')

  it('falls back to the backend local-disk channel instead of failing the upload', () => {
    expect(chatWebView).toMatch(/private async uploadFileToBackend\(/)
    expect(chatWebView).toMatch(/client\.post<ApiUploadedFile>\('\/files\/upload'/)
  })

  it('reports localPath / sha256 so the backend can build a local media ref', () => {
    expect(chatWebView).toMatch(/localPath: data\.local_path/)
    expect(chatWebView).toMatch(/sha256: data\.sha256/)
  })
})

describe('VS Code webview host bridge upload path', () => {
  const hostBridge = read('src/webview/src/platform/hostBridge.ts')

  it('uploads through the base64 legacy uplink (File cannot cross postMessage)', () => {
    expect(hostBridge).toMatch(/import \{ uploadFileViaHost \} from '\.\/upload'/)
    expect(hostBridge).toMatch(/return await uploadFileViaHost\(messenger, request\)/)
  })

  it('forwards host voice lifecycle messages through the ASR port', () => {
    expect(hostBridge).toMatch(/voiceInputStopped/)
    expect(hostBridge).toMatch(/voiceInputSupported/)
    expect(hostBridge).toMatch(/error: payload\.error \?\? payload\.message/)
  })
})

describe('VS Code theme persistence (survives Reload Window)', () => {
  const chatWebView = read('src/extension/chatWebView.ts')
  const config = read('src/extension/config.ts')
  const hostBridge = read('src/webview/src/platform/hostBridge.ts')

  it('persists the preference in the host config and broadcasts it to every panel', () => {
    // 主题此前只写进 webview 的 `setState` 快照（per-panel、无 serializer 恢复），
    // Reload Window 后快照消失 → 首帧回落到 `vscode-follow`，看着像"改回原来的"。
    expect(config).toMatch(/async setTheme\(theme: unknown\)/)
    expect(config).toMatch(/await this\.set\('theme', value\)/)
    expect(hostBridge).toMatch(/webViewToExtensionChannels\.setTheme\.name/)
    expect(chatWebView).toMatch(/onDidChangeConfiguration\(/)
    expect(chatWebView).toMatch(/affectsConfiguration\('broca\.theme'\)/)
    expect(chatWebView).toMatch(/postThemeChanged\(targets, this\.configManager\.theme\)/)
    expect(chatWebView).toMatch(/setTheme: async \(params\) => await this\.handleSetTheme\(params\)/)
  })

  it('declares broca.theme so the setting is visible/validated in the IDE', () => {
    const pkg = read('package.json')
    expect(pkg).toMatch(/"broca\.theme"/)
    expect(pkg).toMatch(/"vscode-follow",\s*"light",\s*"dark"/)
  })

  it('keeps the broadcast listener disposable (no leak after deactivate)', () => {
    expect(chatWebView).toMatch(/this\._configDisposable = vscode\.workspace\.onDidChangeConfiguration/)
    expect(chatWebView).toMatch(/_configDisposable\.dispose\(\)/)
  })
})

/** 读取仓库内任意文件（跨包对齐断言用，例如比对 Web 与 VS Code 的外壳）。 */
function readRepo(relative: string): string {
  const root = process.cwd().endsWith('broca-vscode') ? resolve(process.cwd(), '..') : process.cwd()
  return readFileSync(resolve(root, relative), 'utf8')
}

describe('VS Code / Web 聊天外壳对齐（右栏不得有宿主私有入口）', () => {
  const app = read('src/webview/src/App.vue')
  const webChat = readRepo('broca-web/frontend/src/views/Chat.vue')

  it('does not inject host-private content into the shared ChatInfoSidebar', () => {
    // 回归背景：VS Code 曾在 `#right` 里给共享 `ChatInfoSidebar` 传一个 `#actions`
    // slot（「Open crew」按钮），Web 端没有 → 同一个共享组件在两个宿主长得不一样。
    // 编排入口走的是 banner（与 Web 的「返回编排管理」同语义），不塞进右栏。
    expect(app).not.toMatch(/<template #actions>/)
    expect(app).not.toMatch(/data-testid="info-open-crew"/)
    expect(webChat).not.toMatch(/<template #actions>/)
  })

  it('keeps the orchestration banner as the crew entry (same intent as Web)', () => {
    expect(app).toMatch(/v-if="chat\.isAgentOrchestration"/)
    expect(app).toMatch(/@click="openCrewPanel"/)
    expect(webChat).toMatch(/返回编排管理/)
  })
})

describe('VS Code 连接状态上报（busy 派生自 connected，漏发即无法发送）', () => {
  const chatWebView = read('src/extension/chatWebView.ts')
  const realtime = read('src/webview/src/platform/realtime.ts')

  it('reports the current socket state even when the socket is reused', () => {
    // 复用已有 socket 时 `onConnect` 早已触发过，必须补发一次当前状态。
    expect(chatWebView).toMatch(/this\.postConnectionState\(panel, existingClient\.connected\)/)
    expect(chatWebView).toMatch(/this\.postConnectionState\(panel, socketClient\.connected\)/)
  })

  it('routes every connection notification through the shared helper', () => {
    expect(chatWebView).toMatch(/private postConnectionState\(panel: vscode\.WebviewPanel, connected: boolean\)/)
    expect(chatWebView).toMatch(/onConnect: \(\) => this\.postConnectionState\(panel, true\)/)
    expect(chatWebView).toMatch(/onDisconnect: \(\) => this\.postConnectionState\(panel, false\)/)
  })

  it('bridges the host `connected` downlink into the shared lifecycle events', () => {
    expect(realtime).toMatch(/extensionToWebViewChannels\.connected\.name/)
    expect(realtime).toMatch(/socketLifecycleEvents\.connect\.name/)
    expect(realtime).toMatch(/socketLifecycleEvents\.disconnect\.name/)
  })
})

/**
 * 「双击会话卡片 → 在新面板打开」（Web 端对应浏览器新标签页）。
 *
 * 回归背景：抽屉里单击会话是「同列换面板」（`sessionChanged` → `planSessionSwitch`），
 * 双击若也走这条路，第一击就会把当前 webview 换掉，第二击的 `dblclick` 落在已销毁的
 * 视图上 —— 双击永远等于单击，功能看起来"没实现"。所以两端各有一处必须成立：
 *   - 共享卡片 `SessionCard` 延迟单击并撤销它（`packages/features` 的
 *     `session.test.ts` 行为覆盖）；
 *   - webview 双击上行 `openChat.newPanel`，宿主在本列新开一个 tab（`panel.viewColumn`，不分屏）。
 */
describe('双击会话卡片在新面板打开（VS Code）', () => {
  const app = read('src/webview/src/App.vue')
  const chatWebView = read('src/extension/chatWebView.ts')
  const card = readRepo('packages/features/src/components/session/SessionCard.vue')

  it('webview 把双击转成 openChat.newPanel 上行（不改本地会话，但收起抽屉）', () => {
    expect(app).toMatch(/@open-in-new="openSessionInNewPanel"/)
    expect(app).toMatch(/call\('openChat', \{ sessionId: next, newPanel: true \}\)/)
    // 双击不是「切会话」：不更新 activeSessionId（否则当前面板会被换走）
    const handler = /function openSessionInNewPanel[\s\S]*?\n}/.exec(app)?.[0] ?? ''
    expect(handler).not.toMatch(/setActiveSession|goBack/)
    // 回归：新 tab 抢走焦点后本面板抽屉还开着，切回本 tab 像「双击没生效」。
    // 宿主动作之后必须收起抽屉（走 `closeDrawer()` → `navigation.back()`，
    // 不能本地置 `drawerVisible=false`，那会留下空白中间态）。
    expect(handler).toMatch(/closeDrawer\(\)/)
    expect(handler.indexOf('closeDrawer()')).toBeGreaterThan(handler.indexOf("call('openChat'"))
    expect(handler).not.toMatch(/drawerVisible\.value\s*=\s*false/)
  })

  it('宿主据 newPanel 在本列新开 tab（不分屏），不传时行为不变', () => {
    // 双击开的是 `panel.viewColumn`（同列新 tab）。写成 `ViewColumn.Beside` 会变成分屏，
    // 分屏是明确不要的行为，这里一起守住。
    // 正则对换行/括号不敏感：表达式被 prettier 折行或补括号都不该让守卫变红。
    expect(chatWebView).toMatch(
      /planOpenInNewPanel\(payload\)\s*\?\s*\(?panel\.viewColumn\s*\?\?\s*vscode\.ViewColumn\.One\)?\s*:\s*undefined/,
    )
    expect(chatWebView).not.toMatch(/ViewColumn\.Beside/)
  })

  it('共享卡片区分单击/双击（双击撤销挂起的单击，移动端关掉双击语义）', () => {
    expect(card).toMatch(/@dblclick="openInNew"/)
    expect(card).toMatch(/cancelPendingOpen\(\)\n  emit\('openInNew'/)
    expect(card).toMatch(/if \(!props\.doubleClickOpen\)/)
  })
})

/**
 * 顶栏右上角「刷新页面」（🔄）。
 *
 * 回归背景：页面卡住 / 实时通道掉线时用户没有任何刷新入口，只能关掉面板再开。
 * 这里钉住刷新的**两端契约**：
 *   - 按钮由宿主投进共享顶栏的 `header-tools` 槽（Web 端没有这个入口）；
 *   - 刷新 = 宿主重建面板（`refreshChat`），因此草稿必须随消息上行、由宿主注入
 *     `init-data.draft` 再由 webview 回填 —— 少任一半，点一下 🔄 就丢掉没发出去的话。
 */
describe('聊天页右上角「刷新页面」按钮（VS Code）', () => {
  const app = read('src/webview/src/App.vue')
  const chatWebView = read('src/extension/chatWebView.ts')
  const vscodeApi = read('src/webview/src/platform/vscodeApi.ts')

  it('按钮投在共享顶栏右上角的宿主槽里', () => {
    expect(flat(app)).toContain('<template #header-tools>')
    expect(flat(app)).toContain('data-testid="reload-page"')
    expect(flat(app)).toContain('aria-label="刷新页面"')
    expect(flat(app)).toContain('@click="refreshPage"')
  })

  it('点击后请宿主重建面板，并把输入框草稿一起带上去', () => {
    expect(flat(app)).toContain("call('refreshChat', { draft: chat.input, displayMode: chat.displayMode })")
    // 新面板首屏把草稿回填进输入框（setup 里写，挂载前就生效）
    expect(flat(app)).toContain('if (initial?.draft) chat.input = initial.draft')
    expect(flat(vscodeApi)).toContain('draft?: string')
  })

  /**
   * 回归：详细模式下点 🔄 变成「简洁」。
   *
   * 显示模式只存在 webview 的 `getState()` 快照里，而快照 per-panel ⇒ 面板重建后
   * `readDisplayMode()` 只能退回默认的 'concise'。修法与草稿同构：随上行消息交给
   * 宿主 → 注入新面板 `init-data.displayMode` → webview 存储层用它兜底读取。
   */
  it('显示模式也随消息上行，并由宿主注入 init-data', () => {
    expect(flat(app)).toContain('displayMode: chat.displayMode')
    expect(flat(vscodeApi)).toContain("displayMode?: 'detail' | 'concise'")
    expect(flat(chatWebView)).toContain('private pendingDisplayModes = new Map<string, ChatDisplayMode>()')
    expect(flat(chatWebView)).toContain('this.pendingDisplayModes.delete(sessionId)')
    expect(flat(chatWebView)).toContain('initData.displayMode = displayMode')
  })

  it('宿主：草稿一次性注入 init-data，刷新后仍留在同一列与同一 execution', () => {
    expect(flat(chatWebView)).toContain('private pendingDrafts = new Map<string, string>()')
    // 取出即删：否则下次正常打开该会话会把旧草稿塞回输入框
    expect(flat(chatWebView)).toContain('this.pendingDrafts.delete(sessionId)')
    // dispose 会清掉 sessionExecutionIds，所以 executionId 必须提前取出；
    // 顺带守住「同一列重开」（刷新不能把用户甩到别的分屏/tab）
    expect(chatWebView).toMatch(
      /const executionId = this\.sessionExecutionIds\.get\(sessionId\)[\s\S]{0,400}?await this\.openChat\(sessionId, executionId, viewColumn\)/,
    )
  })
})

/**
 * 回归：会话管理页没有 runner 状态轮询 → 状态经常不对、点「启动」后一直显示启动中。
 *
 * 逻辑只有一份，全在共享层：
 *   - 节奏：`SessionDrawerScreen`（`packages/features`），过渡态 1.5s / 稳定 5s，抽屉关闭即停；
 *   - 拉取：共享 store 的 `pollRunnerStatuses()`，静默 + 吞异常（轮询失败不弹提示）。
 * 宿主只做一行声明式接线 —— 两端各写一份 `fetchSessions(undefined, true).catch()` 会再次漂移。
 */
describe('会话抽屉的 runner 状态轮询接线（VS Code）', () => {
  const app = read('src/webview/src/App.vue')

  it('poll / refresh 都接到共享 store 动作，宿主不再自己写拉取逻辑', () => {
    expect(app).toMatch(/@poll="\(\) => void sessions\.pollRunnerStatuses\(\)"/)
    expect(app).toMatch(/@refresh="\(\) => void sessions\.refresh\(\)"/)
    // 宿主侧不能有自己的一份「静默重拉」实现
    expect(app).not.toMatch(/function pollSessions/)
    expect(app).not.toMatch(/fetchSessions\(undefined, true\)/)
  })
})

/**
 * 多面板并存 = **每会话一条独立 socket**（双击卡片能同时开出多个聊天面板之后的隔离契约）。
 *
 * 隔离点全在 `ChatWebViewManager` 里按 `sessionId` 分键的几份 Map 上：串一个键，
 * 两个会话就会互相收到对方的消息 / 一起停轮询 / 关一个面板连带断另一条 socket。
 * 这里把它们钉住（`vscode` 项目没有 Vue/Webview 运行时，做源码级契约断言）。
 */
describe('多面板并存时的会话隔离', () => {
  const chatWebView = read('src/extension/chatWebView.ts')

  it('socket / 订阅 / 轮询 / executionId 全部按 sessionId 分键', () => {
    expect(chatWebView).toMatch(/private panels = new Map<string, vscode\.WebviewPanel>\(\)/)
    expect(chatWebView).toMatch(/private socketClients = new Map<string, SocketClient>\(\)/)
    expect(chatWebView).toMatch(/private socketUnsubs = new Map<string, \(\) => Promise<void>>\(\)/)
    expect(chatWebView).toMatch(/private runnerPollTimers = new Map<string, \{ clear: \(\) => void \}>\(\)/)
    expect(chatWebView).toMatch(/private sessionExecutionIds = new Map<string, string>\(\)/)
  })

  it('同一会话只开一个面板（不会给同一会话建第二条 socket）', () => {
    expect(chatWebView).toMatch(
      /const existingPanel = this\.panels\.get\(sessionId\)\s*\n\s*if \(existingPanel\) \{[\s\S]{0,200}?existingPanel\.reveal\(\)/,
    )
  })

  it('关一个面板只清理它自己的会话（订阅引用计数 / socket / 轮询按 sessionId 取）', () => {
    const body = /private disposeSession\(sessionId: string\) \{[\s\S]*?\n  \}/.exec(chatWebView)?.[0] ?? ''
    expect(body).toMatch(/this\.stopRunnerPolling\(sessionId\)/)
    expect(body).toMatch(/this\.socketUnsubs\.get\(sessionId\)/)
    expect(body).toMatch(/this\.socketClients\.get\(sessionId\)/)
    // 不允许出现「按别的会话推理」的写法（比如遍历 panels 一起 dispose）
    expect(body).not.toMatch(/for \(const|\.forEach\(/)
  })

  it('每条 socket 只订阅自己的 sessionId（+ 同会话的 crew 频道）', () => {
    const socket = read('src/extension/socket.ts')
    expect(socket).toMatch(/const channels = \[sessionId, `crew:\$\{sessionId\}`\]/)
  })
})

describe('会话管理抽屉的「只看当前项目」筛选（VS Code 默认筛，服务端过滤）', () => {
  const app = read('src/webview/src/App.vue')
  const webChat = readRepo('broca-web/frontend/src/views/Chat.vue')

  it('把宿主注入的项目路径交给 store（默认开启）与抽屉（开关可见）', () => {
    // 过滤在服务端做（`getSessions` 的 workspace 参数），范围与开关状态都归 store；
    // 宿主不接这几行，VS Code 端就没有筛选。
    expect(flat(app)).toContain("const defaultWorkspace = (initial?.workspacePath ?? '').trim()")
    expect(flat(app)).toContain('sessions.setWorkspaceScope(defaultWorkspace)')
    expect(flat(app)).toContain(':default-workspace="defaultWorkspace"')
    expect(flat(app)).toContain(':filter-by-workspace="sessions.filterByWorkspace"')
    expect(flat(app)).toContain('@update:filter-by-workspace="setWorkspaceFilter"')
  })

  it('切换开关后按新范围重拉（服务端筛选，不重拉就还是旧列表）', () => {
    expect(flat(app)).toContain('sessions.setFilterByWorkspace(value)')
    expect(flat(app)).toContain('void sessions.refresh()')
  })

  it('当前会话元数据不再只依赖列表（列表可能被筛掉 / 只是第 1 页）', () => {
    expect(app).toMatch(/import \{ useCurrentSession \} from '\.\/shell\/activeSession'/)
    expect(flat(app)).toContain('const currentSession = useCurrentSession({')
    expect(flat(app)).toContain("platform.apiClient.call('getSession', { session_id: sessionId })")
  })

  it('Web 端不传 defaultWorkspace（筛选开关只在 VS Code 出现）', () => {
    expect(webChat).not.toMatch(/default-workspace/)
    expect(webChat).not.toMatch(/filter-by-workspace/)
    expect(webChat).not.toMatch(/setWorkspaceScope/)
  })
})

/**
 * Task 1.3 — `<ExtensionOutlet />` 是 `root` 贡献在 VS Code webview 的唯一渲染入口。
 *
 * **为什么这里不整棵挂载 `App.vue`（方案 A，已与用户对齐）**：`broca-vscode` 的 vitest
 * project 没有 `@vue/test-utils`（webview 侧 0 处 SFC 挂载），而 webview 的 `App.vue`
 * 依赖 `usePlatform()` 注入、vscode messenger、三个 store、`WebviewScreen` 导航状态与
 * `useCurrentSession` 的宿主桥——整棵挂载会变成「平台桩集成测试」，反而看不出
 * 「outlet 到底挂没挂」。因此拆成两条互补证据：
 *   ① 源码契约：`App.vue` 里有 `<ExtensionOutlet />`，位置在 `<UiToastHost />` 之前
 *      （overlay 盖住页面、但在 toast/confirm 之下），且 `main.ts` 绑定了共享运行时；
 *   ② 行为契约：用真实注册表挂载 `<ExtensionOutlet />` 本身 —— 注册 `root` 贡献后出现
 *      节点、移除后消失、无贡献时完全不产生 `[data-testid="extension-outlet"]`。
 * 两端根组件用的是同一个组件、同一份注册表，Web 侧的整棵 `App.vue` 挂载由
 * `broca-web/frontend/src/views/__tests__/app.wiring.test.ts` 覆盖。
 */
describe('root 贡献通过宿主 outlet 渲染（VS Code webview）', () => {
  const appSource = read('src/webview/src/App.vue')
  const mainSource = read('src/webview/src/main.ts')

  it('挂载 outlet 并把共享运行时绑定在入口', () => {
    expect(appSource).toMatch(/import \{[^}]*\bExtensionOutlet\b[^}]*\} from '@broca\/features'/)
    expect(appSource).toContain('<ExtensionOutlet />')
    // 顺序契约：在聊天 UI 之后、toast/confirm 之前。
    expect(appSource.indexOf('<ExtensionOutlet />')).toBeGreaterThan(appSource.indexOf('<ChatWorkspace'))
    expect(appSource.indexOf('<ExtensionOutlet />')).toBeLessThan(appSource.indexOf('<UiToastHost />'))
    expect(mainSource).toContain('bindSharedGlobals(')
    expect(mainSource).toContain('sharedGlobals: () => window.__brocaExtensionGlobals')
    // 没有页面路由，screen() 在此宿主是 no-op。
    expect(mainSource).toContain('screenHost: false')
  })

  it('root_contribution_renders_through_host_outlet', async () => {
    const RootProbe = defineComponent({
      name: 'RootProbe',
      setup: () => () => h('div', { 'data-testid': 'root-probe' }, 'root'),
    })
    const registry = createExtensionRegistry()
    const host = document.createElement('div')
    const app = createApp({ render: () => h(ExtensionOutlet) })
    app.provide(BrocaExtensionsKey, registry)
    app.mount(host)

    // 无贡献：不产生包裹元素（只剩 Vue 的空注释占位），宿主 DOM 与未插桩时一致。
    expect(host.querySelector('[data-testid="extension-outlet"]')).toBeNull()
    expect(host.children).toHaveLength(0)

    registry.addRoot('overlay-probe', RootProbe)
    await nextTick()
    expect(host.querySelector('[data-testid="extension-outlet"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-testid="root-probe"]')).toHaveLength(1)

    registry.removeExtension('overlay-probe')
    await nextTick()
    expect(host.querySelectorAll('[data-testid="root-probe"]')).toHaveLength(0)
    expect(host.querySelector('[data-testid="extension-outlet"]')).toBeNull()

    app.unmount()
  })
})

/**
 * Task 3.5 — 三项功能迁出宿主后，webview 的「功能不回退」按两条互补证据锁定（同上一节
 * 的理由：本 project 没有 Vue 插件，不能整棵挂载 `App.vue`）：
 *   ① 入口契约：`main.ts` 静态装配五个内置扩展（含 Phase 3 的 voice-input 与消息统计），且在
 *      `mount()` 之前 `await` 激活 ——
 *      webview 没有运行时加载器，漏装配就等于该功能在 VS Code 里彻底消失；
 *   ② 外壳契约：`App.vue` 里不再有搜索弹窗、📂 入口与文件页 —— 它们由扩展贡献，
 *      宿主只保留 `#dialogs` 槽给共享弹窗（权限 / 追问 / diff）。
 * 「点击 🔍 真的打开弹窗」的行为链路由 features project 的 `useChatShell.test.ts`
 * （`extension_chat_action_is_the_only_owner_of_a_message_action`）覆盖：webview 与 Web
 * 用的是同一份绑定层，这一点由本文件上一节「两端外壳共用 useChatShell」守住。
 */
describe('内置功能由扩展提供（VS Code webview，Task 3.5 / Phase 3）', () => {
  const appSource = read('src/webview/src/App.vue')
  const mainSource = read('src/webview/src/main.ts')

  it('main.ts 装配五个内置扩展，并在挂载前 await 激活', () => {
    for (const pkg of [
      '@broca/ext-screenshot',
      '@broca/ext-message-search',
      '@broca/ext-file-preview',
      '@broca/ext-voice-input',
      // 右侧栏「消息统计」卡片（`right` 槽），原来内建在共享 `ChatInfoSidebar` 里。
      '@broca/ext-message-stats',
    ]) {
      expect(mainSource).toContain(pkg)
    }
    // 顺序：截图 overlay → 搜索弹窗 → 文件页 → 语音输入 → 消息统计（与 Web 入口一致）。
    const order = [
      'ext-screenshot',
      'ext-message-search',
      'ext-file-preview',
      'ext-voice-input',
      'ext-message-stats',
    ].map((pkg) => mainSource.indexOf(pkg))
    expect(order).toEqual([...order].sort((a, b) => a - b))

    expect(mainSource).toMatch(/await extensions\.activate\(\s*\w+,\s*\w+Manifest,?\s*\)/)
    // 首帧就要有贡献：激活早于 mount（激活只让出微任务，不影响首屏）。
    expect(mainSource.indexOf('activateBuiltins()')).toBeLessThan(mainSource.indexOf("app.mount('#app')"))
  })

  it('聊天页不再内建搜索弹窗与「文件预览」入口', () => {
    // 按扩展侧真实的 testid / 状态名断言（不写组件名：宿主里出现组件名本身就要红灯，
    // 那条规则由 `scripts/frontend/__tests__/no-feature-residue.test.mjs` 守）。
    expect(appSource).not.toContain('chat-search-dialog')
    expect(appSource).not.toContain('searchVisible')
    expect(appSource).not.toContain('open-files')
    expect(appSource).not.toContain('showFilesEntry')
    // 槽位仍在：扩展要靠它把搜索弹窗挂进聊天页。
    expect(appSource).toMatch(/<template #dialogs>/)
    expect(appSource).toMatch(/<PermissionDialog\b/)
    expect(appSource).toMatch(/<DiffDialog\b/)
  })

  it('webview 没有文件页（无页面路由 → screen 贡献是 no-op）', () => {
    expect(appSource).not.toContain('files-screen')
    expect(appSource).not.toContain('ExtensionScreen')
    expect(mainSource).toContain('screenHost: false')
  })

  /**
   * 回归守卫：**禁用扩展在 VS Code 端曾经完全不生效**。
   *
   * 旧入口无条件激活五个内置扩展，且只有「切进设置屏」才会 `syncFromBackend()`
   * （`App.vue` 的 `watch(screen)`）—— 于是打开 chat 的整个生命周期里，后端说
   * `enabled:false` 的消息统计照样贡献 `right` 槽，统计卡片一直在；面板是
   * 「一会话一 webview + retainContextWhenHidden」，每次切会话重跑一遍
   * `activateBuiltins()`，还会把内存里已经撤销的结果再抹掉一次。
   *
   * 修法是把「后端开关」变成**激活的输入**而不是激活后的修正：先取一次列表，作为
   * `createExtensionHost` 的 `enabled` 策略。所以入口必须满足三条顺序约束 ——
   * 这三条任意一条丢了，症状都会原样回来，而其它测试全绿。
   */
  it('入口先取后端开关再建宿主（否则禁用扩展会重新渲染）', () => {
    expect(mainSource).toContain('resolveBootEnablement(')
    // ① 门控在建宿主之前：策略只有在 `createExtensionHost` 之前拿到才有意义。
    expect(mainSource.indexOf('resolveBootEnablement(')).toBeLessThan(mainSource.indexOf('createExtensionHost('))
    // ② 策略真的传给了宿主（漏掉这行 = 白取一次列表，行为退回旧版）。
    expect(mainSource).toContain('enabled: enablement.enabled')
    // ③ 激活仍在 mount 之前，且门控在最前 —— 顺序：门控 → 宿主 → 激活 → mount。
    expect(mainSource.indexOf('createExtensionHost(')).toBeLessThan(mainSource.indexOf('await activateBuiltins()'))
    // 设置屏的 sync 仍然保留（它负责把「在别处改过的开关」降级下来），但不能是唯一入口。
    expect(appSource).toContain('syncFromBackend()')
  })
})
