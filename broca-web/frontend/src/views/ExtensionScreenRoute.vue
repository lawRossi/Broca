<script setup lang="ts">
/**
 * Route shell for whole-page extension screens (Task 3.5).
 *
 * The route is owned by the host; the page behind it is owned by an extension. This file
 * is the only place that knows both, so it stays tiny and route-agnostic in spirit: today
 * it backs `/files`, and the two inputs that screen takes are `?path=` and `?session_id=`.
 *
 * `?path=` is the **single source of truth** for which file is open (the pre-migration
 * host view documented the same invariant): the extension receives it as a prop
 * through `<ExtensionScreen :scope>`, so a reload / shared link / back button all land on
 * the same view without any extra state.
 *
 * `?session_id=` 只决定**默认目录**：后端 `/api/files?path=.&session_id=…` 用该会话的
 * workspace 作为起始目录，没有它就只能落到后端进程 cwd（📂 从聊天页进来看到的是服务器
 * 目录而不是项目目录）。它同样必须经 `:scope` 下发 —— 换一个 key 扩展就收到 `undefined`，
 * 而这个失败**在扩展自己的测试里看不出来**（那边只会看到 prop 缺省值）。
 *
 * When `@broca/ext-file-preview` is disabled, `<ExtensionScreen>` renders its
 * "该页面由扩展提供，当前未启用" placeholder instead of a blank page.
 */
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { ExtensionScreen } from '@broca/features'

const route = useRoute()

/** `?path=` may repeat; vue-router gives an array — the first value wins. */
const path = computed(() => {
  const value = route.query.path
  return Array.isArray(value) ? value[0] : value
})

/** `?session_id=` 同上：数组取第一个，缺省时给空串（扩展侧按「没有会话」处理）。 */
const sessionId = computed(() => {
  const value = route.query.session_id
  const first = Array.isArray(value) ? value[0] : value
  return typeof first === 'string' && first.length > 0 ? first : ''
})
</script>

<template>
  <ExtensionScreen name="files" :scope="{ path, sessionId }" />
</template>
