/**
 * Agent 配置弹窗中「工具 / 技能」多选输入的纯逻辑。
 *
 * 目标：与 Web 版 Element Plus 的
 *   <el-select multiple filterable default-first-option :reserve-keyword="false">
 * 行为对齐：输入即过滤、回车选中第一条匹配项、只能从候选项中选择（不允许自定义新建）。
 *
 * 这里把逻辑抽成无 DOM 依赖的纯函数，便于用 node:test 做回归测试
 * （vscode 包没有 vitest，现有 webview 测试均使用 node --test）。
 */

export interface SelectOption {
  value: string
  label: string
  selected: boolean
}

/** 按关键字过滤候选项（大小写不敏感的子串匹配）；关键字为空时返回全部候选。 */
export function filterOptions(options: readonly string[], keyword: string): string[] {
  const q = keyword.trim().toLowerCase()
  if (!q) return [...options]
  return options.filter((o) => o.toLowerCase().includes(q))
}

/**
 * 回车时选中的目标（default-first-option）：仅当关键字非空且有匹配项时取第一项。
 * 不允许新建，因此无匹配项时返回 null。
 */
export function resolveEnterTarget(keyword: string, options: readonly string[]): string | null {
  if (!keyword.trim()) return null
  const filtered = filterOptions(options, keyword)
  return filtered.length > 0 ? (filtered[0] ?? null) : null
}

/** 构造下拉展示项：只列候选项，不生成「新增」条目。 */
export function buildDropdownItems(
  options: readonly string[],
  keyword: string,
  selectedValues: readonly string[],
): SelectOption[] {
  return filterOptions(options, keyword).map((value) => ({
    value,
    label: value,
    selected: selectedValues.includes(value),
  }))
}

/** 新增一个候选值（已存在则不变）；返回新数组，不修改入参。 */
export function addValue(values: readonly string[], value: string): string[] {
  if (!value || values.includes(value)) return [...values]
  return [...values, value]
}

/** 移除一个值；返回新数组，不修改入参。 */
export function removeValue(values: readonly string[], value: string): string[] {
  return values.filter((v) => v !== value)
}

/** 切换一个值的选中状态；返回新数组，不修改入参。 */
export function toggleValue(values: readonly string[], value: string): string[] {
  return values.includes(value) ? removeValue(values, value) : addValue(values, value)
}
