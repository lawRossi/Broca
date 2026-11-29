/**
 * 回归测试：Agent 配置弹窗的工具/技能多选交互对齐 Web 版 el-select。
 *
 * 运行：
 * 由根 vitest 工作区执行：pnpm test:packages（用例名/断言体与迁移前一致）。
 */
import { expect, test } from 'vitest'

const assert = {
  equal: (actual: unknown, expected: unknown, _message?: string) => expect(actual).toBe(expected),
  deepEqual: (actual: unknown, expected: unknown, _message?: string) => expect(actual).toEqual(expected),
}

import {
  addValue,
  buildDropdownItems,
  filterOptions,
  removeValue,
  resolveEnterTarget,
  toggleValue,
} from './multiSelect.ts'

const TOOLS = ['bash', 'read_file', 'write_file', 'communicate']

test('filterOptions: 关键字为空时返回全部候选', () => {
  assert.deepEqual(filterOptions(TOOLS, ''), TOOLS)
  assert.deepEqual(filterOptions(TOOLS, '   '), TOOLS)
})

test('filterOptions: 大小写不敏感的子串匹配', () => {
  assert.deepEqual(filterOptions(TOOLS, 'FILE'), ['read_file', 'write_file'])
  assert.deepEqual(filterOptions(TOOLS, 'comm'), ['communicate'])
})

test('resolveEnterTarget: 有匹配项时优先选第一项（default-first-option）', () => {
  assert.equal(resolveEnterTarget('file', TOOLS), 'read_file')
})

test('回归：无匹配项时回车不得创建新值', () => {
  assert.equal(resolveEnterTarget('my_tool', TOOLS), null)
  assert.equal(resolveEnterTarget('', TOOLS), null)
})

test('buildDropdownItems: 下拉只列候选项，不生成「新增」条目', () => {
  assert.deepEqual(buildDropdownItems(TOOLS, 'my_tool', []), [])
  assert.deepEqual(buildDropdownItems(TOOLS, 'file', ['read_file']), [
    { value: 'read_file', label: 'read_file', selected: true },
    { value: 'write_file', label: 'write_file', selected: false },
  ])
})

test('addValue: 新增且不重复、不修改原数组', () => {
  const original = ['bash']
  assert.deepEqual(addValue(original, 'communicate'), ['bash', 'communicate'])
  assert.deepEqual(addValue(original, 'bash'), ['bash'])
  assert.deepEqual(original, ['bash'], '原数组不应被修改')
})

test('removeValue: 移除指定值且不修改原数组', () => {
  const original = ['bash', 'communicate']
  assert.deepEqual(removeValue(original, 'bash'), ['communicate'])
  assert.deepEqual(original, ['bash', 'communicate'], '原数组不应被修改')
})

test('toggleValue: 反复切换同一值的选中状态', () => {
  const selected = toggleValue(['bash'], 'read_file')
  assert.deepEqual(selected, ['bash', 'read_file'])
  assert.deepEqual(toggleValue(selected, 'read_file'), ['bash'])
})
