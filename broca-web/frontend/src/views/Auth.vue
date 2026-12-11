<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { UiButton, UiInput } from '@broca/ui'
import { useUserStore } from '@broca/features'
import type { LoginForm } from '@broca/protocol'

const router = useRouter()
const userStore = useUserStore()
const loginForm = ref<LoginForm>({ username: '', password: '' })
const loading = ref(false)
const error = ref('')

async function handleLogin(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const success = await userStore.login(loginForm.value)
    if (success) router.push('/chat')
    else error.value = 'Login failed.'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  await userStore.init()
  if (userStore.isLoggedIn) router.push('/chat')
})
</script>

<template>
  <div class="broca-auth" data-testid="auth-view">
    <div class="broca-auth__card">
      <h2 class="broca-auth__title">Broca</h2>
      <p class="broca-auth__hint">使用 broca create-user 命令创建账户</p>
      <p v-if="error" role="alert" class="broca-auth__error">{{ error }}</p>
      <label class="broca-auth__field"
        >用户名
        <UiInput v-model="loginForm.username" data-testid="auth-username" @keyup.enter="handleLogin" />
      </label>
      <label class="broca-auth__field"
        >密码
        <UiInput v-model="loginForm.password" type="password" data-testid="auth-password" @keyup.enter="handleLogin" />
      </label>
      <UiButton type="primary" data-testid="auth-submit" :disabled="loading" @click="handleLogin">
        {{ loading ? '登录中…' : '登录' }}
      </UiButton>
    </div>
  </div>
</template>

<style scoped>
.broca-auth {
  display: flex;
  min-height: 100dvh;
  align-items: center;
  justify-content: center;
  padding: var(--broca-space-3);
}
.broca-auth__card {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
  width: 100%;
  max-width: 28rem;
  padding: var(--broca-space-4);
  border: 1px solid var(--broca-color-border);
}
/* 只有标题和提示居中，表单保持原来的左对齐观感 */
.broca-auth__title,
.broca-auth__hint {
  text-align: center;
}
.broca-auth__field {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  font-size: var(--broca-text-base);
}
.broca-auth__error {
  color: var(--broca-color-danger);
}
</style>
