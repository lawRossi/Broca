/**
 * Task 2.2 — 插件配置文件的纯文本工具（无 Vue、无 IO、无依赖）。
 *
 * 这里只做两件「用户在弹窗里能感知到」的事：告诉他 JSON 哪里写错了（`validateConfigText`），
 * 以及把一行流式写出来的 JSON 排成可读的样子（`formatConfigText`）。
 *
 * 为什么校验放在前端：「保存」点下去之前就能报错，请求根本不会发出；服务端仍有一层
 * `json.loads` + 顶层必须对象的兜底（Task 1.3），两层都失败才算真失败。
 */
export interface ExtensionConfigEditorState {
  readonly id: string
  readonly name: string
  readonly path: string
  readonly content: string
  readonly saving: boolean
  readonly error: string | null
}

/** 返回 `null` 表示合法；否则是给用户看的中文短句（直接显示在弹窗里）。 */
export function validateConfigText(text: string): string | null {
  if (text.trim() === '') return '内容不能为空'
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    // 原生报错（例如 `Unexpected token } in JSON at position 6`）最精确，别翻译掉它。
    return `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`
  }
  // 顶层必须是对象：数组/字符串/数字虽然也是合法 JSON，但配置文件按 key 读取，没法用。
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return '格式非法：顶层必须是 JSON 对象'
  }
  return null
}

/** 成功返回美化后的文本（2 空格缩进）；非法 JSON 返回 `null`（由调用方决定怎么提示）。 */
export function formatConfigText(text: string): string | null {
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return null
  }
}
