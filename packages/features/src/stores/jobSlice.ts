// Scheduled-job list/detail slice.
import { computed, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import type { Job, JobDetail, JobQueryParams, JobStatus, JobType } from '@broca/protocol'
import { useCtx } from './context.ts'

export interface JobSlice {
  jobs: Ref<Job[]>
  loading: Ref<boolean>
  total: Ref<number>
  currentPage: Ref<number>
  pageSize: Ref<number>
  searchKeyword: Ref<string>
  statusFilter: Ref<JobStatus | ''>
  jobTypeFilter: Ref<JobType | ''>
  sessionFilter: Ref<string>
  selectedJobs: Ref<string[]>
  detailDrawerVisible: Ref<boolean>
  selectedJobId: Ref<string | undefined>
  jobDetail: Ref<JobDetail | null>
  detailLoading: Ref<boolean>
  executingJobs: Ref<Set<string>>
  isAllSelected: ComputedRef<boolean>
  isIndeterminate: ComputedRef<boolean>
  filteredJobs: ComputedRef<Job[]>
  fetchJobs(params?: JobQueryParams): Promise<void>
  fetchJobDetail(id: string, executionLimit?: number): Promise<JobDetail | undefined>
  executeJob(id: string): Promise<void>
  pauseJob(id: string): Promise<void>
  resumeJob(id: string): Promise<void>
  deleteJob(id: string): Promise<void>
  openDetail(id: string): Promise<void>
  closeDetail(): void
  selectJob(id: string): void
  deselectJob(id: string): void
  toggleSelectJob(id: string): void
  selectAll(): void
  deselectAll(): void
  clearSelection(): void
  setSearchKeyword(value: string): void
  setStatusFilter(value: JobStatus | ''): void
  setJobTypeFilter(value: JobType | ''): void
  setSessionFilter(value: string): void
  setPage(page: number): void
  setPageSize(size: number): void
  refresh(): Promise<void>
  isExecuting(id: string): boolean
}

export function createJobSlice(): JobSlice {
  const ctx = useCtx()
  const jobs = ref<Job[]>([])
  const loading = ref(false)
  const total = ref(0)
  const currentPage = ref(1)
  const pageSize = ref(20)
  const searchKeyword = ref('')
  const statusFilter = ref<JobStatus | ''>('')
  const jobTypeFilter = ref<JobType | ''>('')
  const sessionFilter = ref('')
  const selectedJobs = ref<string[]>([])
  const detailDrawerVisible = ref(false)
  const selectedJobId = ref<string | undefined>()
  const jobDetail = ref<JobDetail | null>(null)
  const detailLoading = ref(false)
  const executingJobs = ref(new Set<string>())

  const isAllSelected = computed(() => jobs.value.length > 0 && selectedJobs.value.length === jobs.value.length)
  const isIndeterminate = computed(() => selectedJobs.value.length > 0 && selectedJobs.value.length < jobs.value.length)
  const filteredJobs = computed(() => {
    const keyword = searchKeyword.value.toLowerCase()
    if (!keyword) return jobs.value
    return jobs.value.filter(
      (job) =>
        job.name.toLowerCase().includes(keyword) ||
        job.job_id.toLowerCase().includes(keyword) ||
        job.content.toLowerCase().includes(keyword),
    )
  })

  async function fetchJobs(params?: JobQueryParams): Promise<void> {
    loading.value = true
    try {
      const response = await ctx.apiClient.call('getJobs', {
        skip: params?.skip ?? (currentPage.value - 1) * pageSize.value,
        limit: params?.limit ?? pageSize.value,
        status: params?.status ?? (statusFilter.value || undefined),
        job_type: params?.job_type ?? (jobTypeFilter.value || undefined),
        session_id: params?.session_id ?? (sessionFilter.value || undefined),
        keyword: params?.keyword ?? (searchKeyword.value || undefined),
        order_by: params?.order_by ?? 'created_at desc',
      })
      jobs.value = response.jobs
      total.value = response.total
      if (params?.skip) currentPage.value = Math.floor(params.skip / (params.limit || pageSize.value)) + 1
    } catch (error) {
      ctx.feedback.error('加载任务列表失败')
      throw error
    } finally {
      loading.value = false
    }
  }

  async function fetchJobDetail(id: string, executionLimit = 50): Promise<JobDetail | undefined> {
    detailLoading.value = true
    try {
      const detailParams = { job_id: id, limit: executionLimit }
      jobDetail.value = await ctx.apiClient.call('getJobDetail', detailParams as { job_id: string })
      return jobDetail.value
    } catch (error) {
      ctx.feedback.error('加载任务详情失败')
      jobDetail.value = null
      throw error
    } finally {
      detailLoading.value = false
    }
  }

  async function withRefresh(id: string, message: string, op: () => Promise<unknown>): Promise<void> {
    try {
      await op()
      ctx.feedback.info(message)
      await fetchJobs()
      if (selectedJobId.value === id && jobDetail.value) await fetchJobDetail(id)
    } catch (error) {
      ctx.feedback.error(`${message}失败`)
      throw error
    }
  }

  function closeDetail(): void {
    detailDrawerVisible.value = false
    selectedJobId.value = undefined
    setTimeout(() => {
      if (!detailDrawerVisible.value) jobDetail.value = null
    }, 300)
  }

  async function executeJob(id: string): Promise<void> {
    executingJobs.value.add(id)
    try {
      await withRefresh(id, '任务已触发执行', () => ctx.apiClient.call('executeJobNow', { job_id: id }))
    } finally {
      executingJobs.value.delete(id)
    }
  }

  async function deleteJob(id: string): Promise<void> {
    if (!(await ctx.feedback.confirm('确定要删除这个定时任务吗？此操作不可恢复。'))) return
    await withRefresh(id, '任务已删除', () => ctx.apiClient.call('deleteJob', { job_id: id }))
    selectedJobs.value = selectedJobs.value.filter((jid) => jid !== id)
    if (selectedJobId.value === id) closeDetail()
  }

  async function openDetail(id: string): Promise<void> {
    selectedJobId.value = id
    detailDrawerVisible.value = true
    if (jobDetail.value?.job.job_id !== id) await fetchJobDetail(id)
  }

  function selectJob(id: string): void {
    if (!selectedJobs.value.includes(id)) selectedJobs.value.push(id)
  }
  function deselectJob(id: string): void {
    selectedJobs.value = selectedJobs.value.filter((jid) => jid !== id)
  }

  return {
    jobs,
    loading,
    total,
    currentPage,
    pageSize,
    searchKeyword,
    statusFilter,
    jobTypeFilter,
    sessionFilter,
    selectedJobs,
    detailDrawerVisible,
    selectedJobId,
    jobDetail,
    detailLoading,
    executingJobs,
    isAllSelected,
    isIndeterminate,
    filteredJobs,
    fetchJobs,
    fetchJobDetail,
    executeJob,
    pauseJob: (id) => withRefresh(id, '任务已暂停', () => ctx.apiClient.call('pauseJob', { job_id: id })),
    resumeJob: (id) => withRefresh(id, '任务已恢复', () => ctx.apiClient.call('resumeJob', { job_id: id })),
    deleteJob,
    openDetail,
    closeDetail,
    selectJob,
    deselectJob,
    toggleSelectJob(id) {
      if (selectedJobs.value.includes(id)) deselectJob(id)
      else selectJob(id)
    },
    selectAll() {
      for (const job of jobs.value) if (!selectedJobs.value.includes(job.job_id)) selectedJobs.value.push(job.job_id)
    },
    deselectAll() {
      selectedJobs.value = []
    },
    clearSelection() {
      selectedJobs.value = []
    },
    setSearchKeyword(value) {
      searchKeyword.value = value
      currentPage.value = 1
    },
    setStatusFilter(value) {
      statusFilter.value = value
      currentPage.value = 1
    },
    setJobTypeFilter(value) {
      jobTypeFilter.value = value
      currentPage.value = 1
    },
    setSessionFilter(value) {
      sessionFilter.value = value
      currentPage.value = 1
    },
    setPage(page) {
      currentPage.value = page
    },
    setPageSize(size) {
      pageSize.value = size
      currentPage.value = 1
    },
    refresh: async () => {
      await fetchJobs()
      if (selectedJobId.value && jobDetail.value) await fetchJobDetail(selectedJobId.value)
    },
    isExecuting: (id) => executingJobs.value.has(id),
  }
}
