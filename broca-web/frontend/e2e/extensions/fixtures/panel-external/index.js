/**
 * `panel-external` —— **G5** 的外部扩展 fixture：手写 ES5、零构建、零 import。
 *
 * 与 `hello-external` 同一套约束（见那份文件的注释），但证明的是另外两件事：
 *
 * 1. **扩展侧确实通过核心原语拿到形态**：面板不是自己写 `<section>` + 一堆 CSS，
 *    而是 `ctx.ui.UiPanel`（宿主经 `window.__brocaExtensionGlobals.ui` 交出来的
 *    `@broca/ui` 模块）。宿主 `vite build` 从未见过这个扩展。
 * 2. **扩展仍能写差异化**：同目录的 `style.css` 由 loader 以 `<link>` 注入
 *    （`extension.json` 的 `style` 字段），里面只在**自己的容器**上覆盖
 *    `--broca-panel-bg` / `--broca-panel-radius`，不 fork 核心、不改核心一行。
 *
 * 两个细节都是"能悄悄失效"的那种，所以必须由真实浏览器量出来：
 * - 覆盖要**真的**生效 → 面板底色变 `rgb(255, 0, 0)`、圆角变 `2px`；
 * - 覆盖要**只在自己作用域内** → 内置侧栏面板仍是 `rgb(255, 255, 255)` / `8px`。
 */
(function () {
  'use strict'

  var host = window.__brocaExtensionHost
  if (host === undefined) return

  host.register('panel-external', {
    activate: function (ctx) {
      var h = ctx.vue.h
      // 宿主交出来的原语：与内置扩展用的是同一个组件实例。
      var UiPanel = ctx.ui.UiPanel

      ctx.contributions.slot(
        'right',
        function () {
          return h(
            'div',
            { class: 'panel-ext-root' },
            h(
              UiPanel,
              { title: 'External Panel', 'data-testid': 'panel-ext' },
              {
                default: function () {
                  return h('div', { 'data-testid': 'panel-ext-body' }, 'rendered by an external extension')
                },
              },
            ),
          )
        },
        { id: 'panel-ext-card', order: 20 },
      )
    },
  })
})()
