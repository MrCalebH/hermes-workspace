export type WorkspaceScope = {
  path?: string
  folderName?: string
  isValid?: boolean
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

export function buildWorkspaceDirective(workspace: WorkspaceScope): string {
  const path = workspace.path?.trim() ?? ''
  if (!path || workspace.isValid === false) return ''
  const name = workspace.folderName?.trim() || path.split('/').filter(Boolean).at(-1) || 'workspace'
  return `<workspace_context active="true" name="${escapeAttribute(name)}" path="${escapeAttribute(path)}" />`
}

const COMPLETE_LEADING_WORKSPACE_DIRECTIVE_RE = /^<workspace_context\b[^>]*\/>\s*\n?/i
const COMPLETE_TRAILING_WORKSPACE_DIRECTIVE_RE = /\s*\n?\s*<workspace_context\b[^>]*\/>\s*$/i
const TRUNCATED_LEADING_WORKSPACE_DIRECTIVE_RE = /^<workspace_context\b[^\n]*$/i
const TRUNCATED_TRAILING_WORKSPACE_DIRECTIVE_RE = /\s*<workspace_context\b[^\n]*$/i

export function stripWorkspaceDirective(message: string): string {
  return message
    .replace(COMPLETE_LEADING_WORKSPACE_DIRECTIVE_RE, '')
    .replace(COMPLETE_TRAILING_WORKSPACE_DIRECTIVE_RE, '')
    .replace(TRUNCATED_LEADING_WORKSPACE_DIRECTIVE_RE, '')
    .replace(TRUNCATED_TRAILING_WORKSPACE_DIRECTIVE_RE, '')
    .replace(/^\n/, '')
    .trimEnd()
}

export function buildWorkspaceScopedTextMessage(
  message: string,
  workspace: WorkspaceScope | null | undefined,
): string {
  if (message.includes('<workspace_context active="true"')) return message
  const directive = workspace ? buildWorkspaceDirective(workspace) : ''
  if (!directive) return message
  return `${message}\n\n${directive}`
}
