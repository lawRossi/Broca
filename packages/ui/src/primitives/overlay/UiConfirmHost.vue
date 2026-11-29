<script setup lang="ts">
import UiConfirm from './UiConfirm.vue'
import { confirmRequests, resolveConfirm } from './confirm.ts'
</script>

<template>
  <UiConfirm
    v-if="confirmRequests[0]"
    :key="confirmRequests[0].id"
    :request="confirmRequests[0]"
    @resolve="(result) => resolveConfirm(confirmRequests[0]!.id, result)"
  />
</template>
