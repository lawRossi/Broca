/**
 * LLM 配置「工作集 ↔ wire 格式」的组装与脏检测基线（纯函数，便于单测）。
 *
 * 回归背景（VSCode 设置页 bug）：
 * 「LLM 配置保存成功后顶部仍显示有未同步修改」。
 * 根因：脏检测比较的是含 `__default__` 保留键的 wire 序列化，
 * 而保存成功后的基线写成了 `JSON.stringify(config)`（不含 `__default__`）——
 * 只要设置了全局默认 provider/model，两者永远不相等，状态永远是脏的。
 *
 * 约定：**基线与脏检测必须走同一序列化口径**（本模块的 `llmBaselineJson`），
 * 且保存基线应取「发起保存时」的快照（而非保存完成时的当前状态），
 * 否则保存期间的新编辑会被误判为已落盘。
 */
import { LLM_DEFAULT_KEY } from '../types/index.ts'
import type { LLMConfig, LLMDefaultConfig, LLMWireConfig } from '../types/index.ts'

/** 工作集（提供商 + 可选全局默认 provider/model）→ 后端 wire 格式 */
export function buildLLMWireConfig(config: LLMConfig, llmDefault: LLMDefaultConfig | undefined): LLMWireConfig {
  const full: LLMWireConfig = { ...config }
  // 后端要求 `__default__` 的 provider 与 model **必须成对出现**（只设其一会让
  // `PUT /api/config/llm` 以 400 拒绝：`'provider' and 'model' must be set together`）。
  // 因此只在两者都非空时才注入 —— 避免「删掉默认模型后 model 被置空」「选了没有模型的
  // 提供商」这类半截状态被发到后端。
  if (llmDefault?.provider && llmDefault.model) full[LLM_DEFAULT_KEY] = { ...llmDefault }
  return full
}

/** 保存基线：与脏检测完全同口径的 JSON 字符串（含 `__default__`） */
export function llmBaselineJson(config: LLMConfig, llmDefault: LLMDefaultConfig | undefined): string {
  return JSON.stringify(buildLLMWireConfig(config, llmDefault))
}

/** 当前工作集是否与基线不一致（即“有未保存修改”） */
export function isLLMConfigDirty(
  config: LLMConfig,
  llmDefault: LLMDefaultConfig | undefined,
  baselineJson: string,
): boolean {
  return llmBaselineJson(config, llmDefault) !== baselineJson
}
