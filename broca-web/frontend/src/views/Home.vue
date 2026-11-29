<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { UiButton, UiInput } from '@broca/ui'
import { usePlatform, useUserStore } from '@broca/features'

const router = useRouter()
const userStore = useUserStore()
const platform = usePlatform()

const loading = ref(false)
const addingInfo = ref(false)
const addName = ref('')
const avatarPreview = ref('')
const avatarFile = ref<File | null>(null)
const avatarInputRef = ref<HTMLInputElement>()

/** Same destinations as the pre-refactor Home; Chat now opens the drawer via /chat. */
const featureCards = [
  { key: 'chat', to: '/chat', icon: '💬', title: 'Chat Sessions', desc: 'Manage your chat sessions' },
  { key: 'tasks', to: '/tasks', icon: '📋', title: 'Task Management', desc: 'Manage agent tasks' },
  { key: 'crews', to: '/crews', icon: '🤖', title: 'Crew Orchestration', desc: 'Multi-agent collaboration workflows' },
  { key: 'jobs', to: '/jobs', icon: '⏰', title: 'Scheduled Jobs', desc: 'Manage scheduled tasks' },
  { key: 'files', to: '/files', icon: '📁', title: 'File Browser', desc: 'Browse and manage files' },
  { key: 'settings', to: '/settings', icon: '⚙️', title: 'LLM 配置', desc: '管理 LLM 提供商与模型' },
] as const

async function loadUserInfo(): Promise<void> {
  if (!userStore.isLoggedIn) {
    router.push('/auth')
    return
  }
  loading.value = true
  try {
    await userStore.fetchUserInfo()
  } finally {
    loading.value = false
  }
}

function onFileSelect(event: Event): void {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  if (!file.type.startsWith('image/')) {
    platform.feedback.warn('请选择图片文件')
    target.value = ''
    return
  }
  if (file.size > 5 * 1024 * 1024) {
    platform.feedback.warn('图片大小不能超过 5MB')
    target.value = ''
    return
  }
  avatarFile.value = file
  const reader = new FileReader()
  reader.onload = (e) => {
    avatarPreview.value = (e.target?.result as string) ?? ''
  }
  reader.readAsDataURL(file)
}

function removeAvatar(): void {
  avatarFile.value = null
  avatarPreview.value = ''
  if (avatarInputRef.value) avatarInputRef.value.value = ''
}

async function saveInfo(): Promise<void> {
  if (!addName.value.trim()) {
    platform.feedback.warn('请输入姓名')
    return
  }
  addingInfo.value = true
  try {
    let avatarUrl = ''
    if (avatarFile.value) {
      try {
        const result = await platform.hostBridge.uploadFile({ content: avatarFile.value, name: avatarFile.value.name })
        avatarUrl = result.url ?? ''
      } catch {
        platform.feedback.warn('头像上传失败')
      }
    }
    await platform.apiClient.call('addUserInfo', {
      id: userStore.userId ?? '',
      name: addName.value.trim(),
      avatar: avatarUrl,
    })
    await userStore.fetchUserInfo()
    platform.feedback.info('用户信息添加成功')
  } catch {
    platform.feedback.error('添加用户信息失败')
  } finally {
    addingInfo.value = false
  }
}

async function logout(): Promise<void> {
  await userStore.logout()
  router.push('/auth')
}

onMounted(loadUserInfo)
</script>

<template>
  <div class="home">
    <div class="home__container">
      <div v-if="loading && !userStore.userInfo" class="home__loading">
        <span class="home__spinner" />
        <p>加载中...</p>
      </div>

      <!-- 已登录但没有用户信息 - 完善信息表单 -->
      <div v-else-if="userStore.isLoggedIn && !userStore.userInfo" class="home__card">
        <div class="home__card-header">
          <h2>完善个人信息</h2>
          <p>请添加您的基本信息以完成设置</p>
        </div>
        <div class="home__card-body">
          <form class="home__form" @submit.prevent="saveInfo">
            <label class="home__label">姓名 *</label>
            <UiInput v-model="addName" placeholder="请输入您的姓名" :disabled="addingInfo" />

            <label class="home__label">头像（可选）</label>
            <div v-if="avatarPreview" class="home__avatar-preview">
              <img :src="avatarPreview" alt="头像预览" class="home__avatar-img" />
              <button type="button" class="home__remove" :disabled="addingInfo" @click="removeAvatar">移除</button>
            </div>
            <div class="home__upload-row">
              <input
                ref="avatarInputRef"
                type="file"
                accept="image/*"
                class="home__file-input"
                :disabled="addingInfo"
                @change="onFileSelect"
              />
              <UiButton :disabled="addingInfo" @click="avatarInputRef?.click()">
                {{ avatarPreview ? '更换头像' : '选择头像' }}
              </UiButton>
              <span class="home__hint">支持 JPG、PNG、GIF，大小不超过 5MB</span>
            </div>

            <div>
              <UiButton type="primary" :disabled="addingInfo" @click="saveInfo">
                {{ addingInfo ? '保存中...' : '保存信息' }}
              </UiButton>
            </div>
          </form>
        </div>
      </div>

      <!-- 已登录且有用户信息 - 欢迎卡片 -->
      <div v-else-if="userStore.isLoggedIn && userStore.userInfo" class="home__card">
        <div class="home__card-header">
          <h2>欢迎回来，{{ userStore.userInfo.name }}！</h2>
        </div>
        <div class="home__card-body">
          <div class="home__user">
            <img
              v-if="userStore.userInfo.avatar"
              :src="userStore.userInfo.avatar"
              alt="用户头像"
              class="home__avatar-img"
            />
            <div v-else class="home__avatar-fallback">👤</div>
            <div class="home__user-meta">
              <h3>{{ userStore.userInfo.name }}</h3>
              <p>用户 ID: {{ userStore.userInfo.id }}</p>
            </div>
          </div>

          <div class="home__features">
            <button
              v-for="card in featureCards"
              :key="card.key"
              type="button"
              class="home__feature"
              :data-testid="`home-nav-${card.key}`"
              @click="router.push(card.to)"
            >
              <div class="home__feature-icon">{{ card.icon }}</div>
              <h4>{{ card.title }}</h4>
              <p>{{ card.desc }}</p>
            </button>
          </div>

          <div class="home__footer">
            <UiButton data-testid="home-logout" @click="logout">退出登录</UiButton>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.home {
  min-height: 100vh;
  padding: var(--broca-space-8) var(--broca-space-4);
  background: var(--broca-color-bg);
}
.home__container {
  max-width: 42rem;
  margin-inline: auto;
}
.home__loading {
  text-align: center;
  padding: var(--broca-space-8) 0;
  color: var(--broca-color-fg-muted);
}
.home__spinner {
  display: inline-block;
  width: 2rem;
  height: 2rem;
  border: 2px solid var(--broca-color-border);
  border-top-color: var(--broca-color-primary, #409eff);
  border-radius: 50%;
  animation: home-spin 0.8s linear infinite;
}
@keyframes home-spin {
  to {
    transform: rotate(360deg);
  }
}

.home__card {
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg, 12px);
  box-shadow: var(--broca-shadow-sm, 0 1px 3px rgba(0, 0, 0, 0.08));
  overflow: hidden;
}
.home__card-header {
  padding: var(--broca-space-4) var(--broca-space-5);
  border-bottom: 1px solid var(--broca-color-border);
}
.home__card-header h2 {
  margin: 0;
  font-size: var(--broca-text-2xl, 1.5rem);
  font-weight: 700;
  color: var(--broca-color-fg);
}
.home__card-header p {
  margin: var(--broca-space-2) 0 0;
  color: var(--broca-color-fg-muted);
}
.home__card-body {
  padding: var(--broca-space-5);
}

.home__user {
  display: flex;
  align-items: center;
  gap: var(--broca-space-5);
}
.home__avatar-img {
  width: 5rem;
  height: 5rem;
  border-radius: 50%;
  object-fit: cover;
  border: 2px solid var(--broca-color-border);
}
.home__avatar-fallback {
  width: 5rem;
  height: 5rem;
  border-radius: 50%;
  background: var(--broca-color-surface-raised, #e5e7eb);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 2rem;
}
.home__user-meta h3 {
  margin: 0 0 var(--broca-space-1);
  font-size: var(--broca-text-xl, 1.25rem);
  font-weight: 600;
  color: var(--broca-color-fg);
}
.home__user-meta p {
  margin: 0;
  color: var(--broca-color-fg-muted);
}

.home__features {
  margin-top: var(--broca-space-6);
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: var(--broca-space-3);
}
@media (max-width: 900px) {
  .home__features {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 640px) {
  .home__features {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.home__feature {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: var(--broca-space-4) var(--broca-space-2);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg, 8px);
  background: var(--broca-color-surface);
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease,
    transform 0.15s ease;
  min-height: 13rem;
}
.home__feature:hover {
  border-color: var(--broca-color-primary, #409eff);
  box-shadow: var(--broca-shadow-md, 0 4px 12px rgba(0, 0, 0, 0.1));
  transform: translateY(-2px);
}
.home__feature-icon {
  font-size: 1.5rem;
  margin-bottom: var(--broca-space-2);
}
.home__feature h4 {
  margin: 0;
  font-size: var(--broca-text-sm, 0.875rem);
  font-weight: 600;
  color: var(--broca-color-fg);
}
.home__feature p {
  margin: var(--broca-space-1) 0 0;
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
}

.home__footer {
  margin-top: var(--broca-space-6);
  display: flex;
  justify-content: flex-end;
}

.home__form {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}
.home__label {
  font-weight: 500;
  color: var(--broca-color-fg);
}
.home__avatar-preview {
  display: flex;
  align-items: center;
  gap: var(--broca-space-3);
}
.home__remove {
  border: none;
  background: none;
  color: var(--broca-color-danger, #f56c6c);
  cursor: pointer;
  text-decoration: underline;
}
.home__upload-row {
  display: flex;
  align-items: center;
  gap: var(--broca-space-3);
  flex-wrap: wrap;
}
.home__file-input {
  display: none;
}
.home__hint {
  font-size: var(--broca-text-sm, 0.875rem);
  color: var(--broca-color-fg-muted);
}
</style>
