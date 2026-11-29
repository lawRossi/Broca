// Deterministic UI harness for Playwright visual/axe baselines.
// Fixed seed data, no backend/auth/network; Ui* components are the shared ones from @broca/ui.
import { createApp, h, ref } from 'vue'
import {
  applyTheme,
  BROCA_UI_ROOT_ATTRIBUTE,
  currentTheme,
  UiButton,
  UiCheckbox,
  UiCollapse,
  UiCollapseItem,
  UiDialog,
  UiDrawer,
  UiForm,
  UiFormItem,
  UiIcon,
  UiInput,
  UiInputNumber,
  UiOption,
  UiPagination,
  UiProgress,
  UiSelect,
  UiSwitch,
  UiTable,
  UiTableColumn,
  UiTabPane,
  UiTabs,
  UiTag,
} from '../../../../packages/ui/src/index.ts'
import '../../../../packages/ui/src/tokens/tokens.css'

const params = new URLSearchParams(window.location.search)
const pageName = params.get('page') ?? 'chat'
const state = params.get('state') ?? 'messages'
// Activate the shared style base exactly like createUIPlugin does in the real app.
document.documentElement.setAttribute(BROCA_UI_ROOT_ATTRIBUTE, '')
applyTheme(state === 'vscode' ? 'vscode-follow' : state === 'dark' ? 'dark' : 'light')

const activeTab = ref('general')
const activePane = ref('one')
const dialogOpen = ref(state === 'permission')

const messages = [
  { role: 'user', text: 'Summarize the runner status' },
  { role: 'assistant', text: 'Runner is healthy; 12 sessions are active.' },
]

const header = () =>
  h('header', { class: 'harness-header' }, [
    h(UiIcon, { name: 'Setting', size: 16 }),
    h('strong', 'Broca / ' + pageName),
    h('span', { class: 'harness-spacer' }),
    h(UiButton, { size: 'small', variant: 'secondary' }, { default: () => 'Refresh' }),
    h(UiButton, { size: 'small' }, { default: () => 'New session' }),
  ])

// Each state must be visually distinguishable on every page: review M-1 found
// that empty/loading/permission used to produce byte-identical screenshots.
const stateBanner = () => {
  if (state === 'loading') {
    return h('div', { role: 'status', class: 'harness-banner harness-banner--loading' }, [
      h('span', 'Loading seeded data…'),
      h('div', { class: 'harness-skeleton', 'aria-hidden': 'true' }),
    ])
  }
  if (state === 'empty') {
    return h('div', { class: 'harness-banner harness-banner--empty' }, 'No data in this view')
  }
  if (state === 'permission') {
    return h('div', { class: 'harness-banner harness-banner--permission' }, 'Permission required to continue')
  }
  return null
}

const permissionDialog = () =>
  h(
    UiDialog,
    {
      modelValue: state === 'permission',
      title: 'Permission required',
      width: '420px',
      'onUpdate:modelValue': (value: boolean) => (dialogOpen.value = value),
    },
    {
      default: () => h('p', 'Allow tool execution for this turn?'),
      footer: () => h(UiButton, {}, { default: () => 'Approve' }),
    },
  )

const chatPage = () =>
  h('main', { class: 'harness-main' }, [
    header(),
    stateBanner(),
    h(
      'div',
      { class: 'harness-list' },
      state === 'empty'
        ? h('p', { class: 'harness-empty' }, 'No messages yet')
        : messages.map((message) =>
            h('article', { class: `harness-card harness-card--${message.role}` }, [
              h(UiTag, { type: message.role === 'user' ? 'info' : 'success', size: 'small' }, { default: () => message.role }),
              h('p', message.text),
            ]),
          ),
    ),
    h('div', { class: 'harness-input-row' }, [
      h(UiInput, { modelValue: '', placeholder: 'Type a message' }),
      h(UiButton, {}, { default: () => 'Send' }),
    ]),
  ])

const configPage = () =>
  h('main', { class: 'harness-main' }, [
    header(),
    stateBanner(),
  state === 'empty'
    ? h('p', { class: 'harness-empty' }, 'No configuration entries yet')
    : h(
        UiTabs,
        { modelValue: activeTab.value, 'onUpdate:modelValue': (value: string) => (activeTab.value = value) },
        {
          default: () => [
            h(UiTabPane, { name: 'general', label: 'General' }, {
              default: () =>
                h(UiForm, {}, {
                  default: () => [
                    h(UiFormItem, { label: 'Display name', required: true }, { default: () => h(UiInput, { modelValue: 'Seeded agent' }) }),
                    h(UiFormItem, { label: 'Provider' }, {
                      default: () => h(UiSelect, { modelValue: 'openai' }, {
                        default: () => [h(UiOption, { label: 'OpenAI', value: 'openai' }), h(UiOption, { label: 'Local', value: 'local' })],
                      }),
                    }),
                    h(UiFormItem, { label: 'Streaming' }, { default: () => h(UiSwitch, { modelValue: true }) }),
                  ],
                }),
            }),
            h(UiTabPane, { name: 'limits', label: 'Limits' }, {
              default: () => h(UiInputNumber, { modelValue: 2048 }),
            }),
          ],
        },
      ),
])

const crewPage = () =>
  h('main', { class: 'harness-main' }, [
    header(),
    stateBanner(),
    h(UiProgress, { percentage: state === 'empty' ? 0 : 72 }),
    h(UiTable, { data: state === 'empty' ? [] : [{ name: 'analyze', status: 'done' }, { name: 'summarize', status: 'running' }], stripe: true, loading: state === 'loading' }, {
      default: () => [h(UiTableColumn, { prop: 'name', label: 'Step' }), h(UiTableColumn, { prop: 'status', label: 'Status' })],
    }),
    h(UiTag, { type: 'success' }, { default: () => 'Crew ready' }),
  ])

const settingsPage = () =>
  h('main', { class: 'harness-main' }, [
    header(),
    stateBanner(),
    state === 'empty'
      ? h('p', { class: 'harness-empty' }, 'No settings sections available')
      : h(UiCollapse, { modelValue: [activePane.value] }, {
          default: () => [
            h(UiCollapseItem, { name: 'one', title: 'Execution' }, {
              default: () => h(UiFormItem, { label: 'Max steps' }, { default: () => h(UiInputNumber, { modelValue: 20 }) }),
            }),
            h(UiCollapseItem, { name: 'two', title: 'Safety' }, {
              default: () => h(UiCheckbox, { modelValue: true }, { default: () => 'Confirm destructive tools' }),
            }),
          ],
        }),
  ])

const drawerPage = () =>
  h('main', { class: 'harness-main' }, [
    header(),
    stateBanner(),
    h(UiDrawer, { modelValue: true, title: 'Sessions', size: '480px' }, {
      default: () => [
        // The drawer covers the page banner on narrow viewports, so loading needs
        // its own in-drawer indicator to stay visually distinct from messages.
        state === 'loading' ? h('div', { role: 'status', class: 'harness-banner' }, 'Loading sessions…') : null,
        h(
          'div',
          { class: 'harness-list' },
          state === 'empty'
            ? [h('p', { class: 'harness-empty' }, 'No sessions yet')]
            : ['seed-a1', 'seed-b2', 'seed-c3'].map((id) =>
                h(UiTag, { type: 'info', size: 'small' }, { default: () => id }),
              ),
        ),
        state === 'empty' ? null : h(UiPagination, { currentPage: 1, pageSize: 10, total: 23 }),
      ],
    }),
  ])

const pages: Record<string, () => ReturnType<typeof h>> = {
  chat: chatPage,
  config: configPage,
  crew: crewPage,
  settings: settingsPage,
  'session-drawer': drawerPage,
}

const render = pages[pageName] ?? chatPage
createApp({
  render: () =>
    h('div', { class: 'harness', 'data-harness-ready': 'true' }, [
      state === 'dark' ? h('div', { class: 'harness-dark-note' }, 'Dark theme') : null,
      render(),
      permissionDialog(),
    ]),
}).mount('#app')

// Test hook: switch themes through the same production API the two clients use.
// Only present in the offline harness; not shipped in either client bundle.
declare global {
  interface Window {
    __brocaHarness?: { applyTheme: typeof applyTheme; currentTheme: typeof currentTheme }
  }
}
window.__brocaHarness = { applyTheme, currentTheme }
