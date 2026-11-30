/**
 * `hello-external` —— Task 5.3 的**外部**扩展 fixture：手写 ES5、零构建、零 import。
 *
 * 它存在的唯一目的，是证明「第三方扩展不需要重编宿主」（G3）：把这一对文件
 * （`extension.json` + `index.js`）放进 `public/extensions/hello-external/`，在
 * `index.json` 里加一行目录名，刷新页面就出现一个按钮。宿主 `vite build` 从未见过它。
 *
 * 三条硬约束，全部来自 `broca-web/frontend/src/extensions/loader.ts`：
 *
 * 1. **不许 `import`。** 注入的是一个普通 `<script>`，没有 import 图；`vue` 只能从
 *    `window.__brocaExtensionGlobals.vue` 拿。这同时是「双 Vue 守卫」能通过的原因：
 *    拿到的是宿主那一份 Vue 实例，`host.activate()` 的 `vue instance mismatch` 不会触发。
 * 2. **必须经 `window.__brocaExtensionHost.register(id, module)` 交回模块**，且 `id`
 *    必须与 `extension.json` 的 `id` 完全相同 —— 不符时 loader 判 `id mismatch` 并整条丢弃
 *    （不激活、不重试），这是「目录 A 注册成 B」不会误激活的唯一保障。
 * 3. **`activate` 可以抛**。`ExtensionHost.activate()` 会把它变成该扩展的 `failed` 状态，
 *    宿主页面照常渲染 —— `external.spec.ts` 的 `activate_throw_is_isolated` 就靠这一条。
 *
 * 故意写成 IIFE + 函数组件（而不是 SFC/TS）：fixture 要能被「丢进目录即可」地观察，
 * 任何一步构建都会让「不重编宿主」这个卖点变得可疑。
 */
(function () {
  'use strict'

  // 直接打开页面（不是由 loader 注入）时 `__brocaExtensionHost` 不存在，
  // 此时静默退出，而不是往控制台里打错误 —— 页面不该被一个扩展拽下水。
  var host = window.__brocaExtensionHost
  if (host === undefined) return

  host.register('hello-external', {
    activate: function (ctx) {
      var h = ctx.vue.h
      ctx.contributions.slot(
        'header-actions',
        // 函数组件：直接在渲染期返回 vnode，不需要编译期模板。
        function () {
          return h(
            'button',
            {
              type: 'button',
              'data-testid': 'hello-ext',
              // 与宿主图标按钮同款，避免「外部扩展一定长得不一样」的视觉错觉。
              class: 'ui-button ui-button--small ui-button--text broca-chat-workspace__icon-button',
              title: 'hello from extension',
              onClick: function () {
                ctx.notify('info', 'hello from extension')
              },
            },
            'Hello',
          )
        },
        { id: 'hello-entry', order: 10 },
      )
    },
  })
})()
