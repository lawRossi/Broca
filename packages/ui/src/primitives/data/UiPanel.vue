<script setup lang="ts">
/**
 * 唯一实现：**带标题栏的面板容器**（D6）。
 *
 * 背景：`ChatInfoSidebar` 的两个面板与 `@broca/ext-message-stats` 的统计卡片原本
 * 各写一份「同值面板 CSS」，改一侧必须记得改另一侧。这里把那一套形态收进核心，
 * 消费处（核心页面与扩展一视同仁）只写自己的差异化内容。
 *
 * 契约（G1，14 个计算样式字段）见 `plans/frontend-style-contract-convergence-plan.md`
 * Task 3.1 契约表；字段来源全部落在 `--broca-panel-*` 这一层组件级 token 上（D5）：
 *   - 视觉值 → `var(--broca-panel-*)`，扩展可在自己的作用域覆盖（G5）；
 *   - 结构值（`display` / `justify-content` / `align-items` / `overflow` / `1px` 分隔线
 *     宽度）→ 直接写，不做 token（D5/D8）。
 *
 * 本文件是**消费处**：`<style>` 里不允许出现颜色 / 尺寸字面量（Phase 2 的
 * `verify-style-contract.mjs` R1/R2 会拦）。`1px` 是结构量，R2 的属性白名单不含
 * `border`，因此合法。
 *
 * 属性透传：
 *   - `<UiPanel data-testid="...">` → 落到根 `section`（原始属性透传）；
 *   - `titleAttrs` → 落到**标题栏**元素。面板的身份 testId 通常在标题栏上
 *     （`data-testid="panel-title-*"`，既有 I04 与样式契约探针的锚点），而 D6 明确
 *     不提供 `testId` prop，所以这里给的是一个通用属性袋子，不是专用 prop。
 */
import { Comment, Fragment, Text, computed, useSlots } from 'vue'
import type { VNode } from 'vue'

const props = withDefaults(
  defineProps<{
    /** 标题文字（提供 `#title` 插槽时以插槽为准）。 */
    title?: string
    /** 标题栏使用的标签，默认 `div` —— 与迁移前的 DOM 等价。 */
    titleTag?: 'div' | 'h2' | 'h3' | 'h4'
    /** 紧凑变体：只压缩标题栏 padding（不引入新的字号 token，见计划未解决问题）。 */
    compact?: boolean
    /** 透传到标题栏元素的通用属性（主要是 `data-testid`）。 */
    titleAttrs?: Record<string, unknown>
  }>(),
  { title: '', titleTag: 'div', compact: false, titleAttrs: () => ({}) },
)

const slots = useSlots()

/** 空白文本 / 注释 / 空 Fragment 都算「没有内容」。 */
function isEmptyNode(node: VNode | null | undefined): boolean {
  if (!node) return true
  if (node.type === Comment) return true
  if (node.type === Text) return String(node.children ?? '').trim() === ''
  if (node.type === Fragment) return (node.children as VNode[] | null)?.every(isEmptyNode) ?? true
  return false
}

/**
 * 空 `#actions` 不渲染包裹节点：否则标题栏多出一个 0 宽空盒，高度/对齐都会变。
 * `<template #actions></template>` 与 `v-if` 落空都会走到这里，因此判定的是
 * **渲染结果**是不是空，而不是「插槽有没有被提供」。
 * 该 computed 只在渲染期被读取（模板里），不会触发 Vue 的
 * “slot invoked outside of the render function” 警告。
 */
const hasActions = computed(() => {
  const render = slots.actions
  return render ? !render().every(isEmptyNode) : false
})
</script>

<template>
  <section class="ui-panel" :class="{ 'ui-panel--compact': props.compact }">
    <component :is="props.titleTag" class="ui-panel__title" v-bind="props.titleAttrs">
      <slot name="title">{{ props.title }}</slot>
      <div v-if="hasActions" class="ui-panel__actions"><slot name="actions" /></div>
    </component>
    <div class="ui-panel__body"><slot /></div>
  </section>
</template>

<style scoped>
@import '../../tokens/tokens.css';

.ui-panel {
  overflow: hidden;
  background: var(--broca-panel-bg);
  border: 1px solid var(--broca-panel-border-color);
  border-radius: var(--broca-panel-radius);
}

/* 结构（flex / space-between / center / gap）直接写；视觉值全部走 token。 */
.ui-panel__title {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--broca-panel-title-gap);
  margin: 0;
  padding: var(--broca-panel-title-padding);
  font-size: var(--broca-panel-title-font-size);
  font-weight: var(--broca-panel-title-font-weight);
  color: var(--broca-panel-title-color);
  background: var(--broca-panel-title-bg);
  border-bottom: 1px solid var(--broca-panel-title-border-color);
}

.ui-panel__actions {
  display: flex;
  align-items: center;
}

/* Web 端 `web-base.css` 的 `:where([data-broca-ui]) button` 会给每个 button 兜底
 * `min-height: var(--broca-touch-min)`（Web 主题 44px → 标题栏被撑到 49px，I04 红），
 * 面板标题里的图标按钮本来就该小。`min-height` 归 `--broca-panel-actions-height`（18px）。
 * webview 不加载 `web-base.css`、没有这条兜底，两侧取值一致但成因不同（Task 3.4 有镜像用例）。
 *
 * 必须用 `:deep()`：`#actions` 里的 button 来自**使用方**的插槽，它带的是使用方的
 * `data-v-*`，Vue 的 scoped 样式不会给插槽内容加本组件的 scope id。写成
 * `.ui-panel__actions button` 会编译成 `[data-v-本组件]` 前缀/后缀而永不命中，
 * 于是 Web 的 44px 兜底继续生效（实测标题栏 49px vs 35px）。 */
.ui-panel__actions :deep(button) {
  min-height: var(--broca-panel-actions-height);
}

.ui-panel__body {
  padding: var(--broca-panel-body-padding);
}

/* 紧凑变体：只用既有刻度（`--broca-text-2xs` 不存在，按计划「不为此新增 token」）。 */
.ui-panel--compact {
  --broca-panel-title-padding: var(--broca-space-1) var(--broca-space-3);
}
</style>
