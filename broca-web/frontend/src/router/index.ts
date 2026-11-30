import { createRouter, createWebHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'
import { useUserStore } from '@broca/features'

const routes: RouteRecordRaw[] = [
  // I02/I03: no standalone /sessions page. `/` 和旧书签 `/sessions` 都落到 /chat，
  // 由 Chat 视图按「上次会话 → 第一个会话 → 提示创建」决定落点（不再默认打开抽屉）。
  { path: '/', redirect: '/chat' },
  { path: '/sessions', redirect: '/chat' },
  { path: '/chat', name: 'Chat', component: () => import('@/views/Chat.vue'), meta: { requiresAuth: true } },
  {
    path: '/chat/:session_id?',
    name: 'ChatWithSession',
    component: () => import('@/views/Chat.vue'),
    props: (route) => ({ sessionId: route.params.session_id }),
    meta: { requiresAuth: true },
  },
  { path: '/home', name: 'Home', component: () => import('@/views/Home.vue'), meta: { requiresAuth: true } },
  { path: '/crews', name: 'Crews', component: () => import('@/views/Crews.vue'), meta: { requiresAuth: true } },
  { path: '/jobs', name: 'Jobs', component: () => import('@/views/Jobs.vue'), meta: { requiresAuth: true } },
  { path: '/tasks', name: 'Tasks', component: () => import('@/views/Tasks.vue'), meta: { requiresAuth: true } },
  {
    path: '/files',
    name: 'Files',
    component: () => import('@/views/ExtensionScreenRoute.vue'),
    meta: { requiresAuth: true },
  },
  {
    path: '/settings',
    name: 'Settings',
    component: () => import('@/views/Settings.vue'),
    meta: { requiresAuth: true },
  },
  { path: '/auth', name: 'Auth', component: () => import('@/views/Auth.vue'), meta: { requiresAuth: false } },
]

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL || '/'),
  routes,
})

router.beforeEach(async (to, _from, next) => {
  const userStore = useUserStore()
  await userStore.init()
  if (to.meta.requiresAuth && !userStore.isLoggedIn) next('/auth')
  else next()
})

export default router
