<script setup lang="ts">
import UiToast from './UiToast.vue'
import { dismissToast, toastItems } from './toast.ts'
</script>

<template>
  <div class="ui-toast-host" aria-label="Notifications">
    <UiToast
      v-for="item in toastItems"
      :key="item.id"
      :message="item.message"
      :type="item.type"
      @close="dismissToast(item.id)"
    />
  </div>
</template>

<style scoped>
.ui-toast-host {
  position: fixed;
  z-index: 1200;
  top: var(--broca-space-4);
  right: var(--broca-space-4);
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
  max-width: min(420px, 90vw);
}
</style>
