/**
 * 解析可用工具 / 技能 API 应使用的 workspace。
 *
 * 背景：Web 版从「当前 session 的 workspace」取，能包含 workspace 下
 * `.agents/skills`、`skills`、`.broca/tools.py` 等会话级资源；VSCode 版此前
 * 用 `workspaceFolders[0]`（用户当前打开的文件夹），两者不一致时会出现
 * 「Web 能搜到 workspace 级 skill，VSCode 搜不到」。
 *
 * 这里优先用 session 的 workspace，缺失时回退到 VSCode 打开的文件夹。
 */
export function resolveWorkspacePath(
  sessionWorkspace: string | undefined | null,
  fallbackWorkspace: string | undefined | null,
): string | undefined {
  const fromSession = sessionWorkspace?.trim()
  if (fromSession) return fromSession

  const fromFallback = fallbackWorkspace?.trim()
  return fromFallback || undefined
}
