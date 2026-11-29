<script setup lang="ts">
import { UiConfirmHost, UiToastHost } from '@broca/ui'
</script>

<template>
  <router-view />
  <!-- Shared overlay hosts: toast notifications (incl. HTTP errors) and confirm dialogs. -->
  <UiToastHost />
  <UiConfirmHost />
</template>
