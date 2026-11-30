<script setup lang="ts">
import { ExtensionOutlet } from '@broca/features'
import { UiConfirmHost, UiToastHost } from '@broca/ui'
</script>

<template>
  <router-view />
  <!-- Root extension mounts (e.g. the screenshot overlay): above the page, below the
       toast / confirm hosts so feedback stays on top. Renders nothing when no extension
       contributes a root component. -->
  <ExtensionOutlet />
  <!-- Shared overlay hosts: toast notifications (incl. HTTP errors) and confirm dialogs. -->
  <UiToastHost />
  <UiConfirmHost />
</template>
