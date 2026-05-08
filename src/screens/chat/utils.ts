import type {
  ChatMessage,
  SessionMeta,
  SessionSummary,
  SessionTitleSource,
  SessionTitleStatus,
  ToolCallContent,
} from './types'
import { stripWorkspaceDirective } from '@/lib/workspace-message-scope'

export function deriveFriendlyIdFromKey(key: string | undefined): string {
  if (!key) return 'main'
  const trimmed = key.trim()
  if (trimmed.length === 0) return 'main'
  const parts = trimmed.split(':')
  const tail = parts[parts.length - 1] ?? ''
  const tailTrimmed = tail.trim()
  return tailTrimmed.length > 0 ? tailTrimmed : trimmed
}

/**
 * Strip channel prefixes like "[2026-02-11 14:00 Telegram]" from messages.
 * These are added by the server for multi-channel routing.
 */
const CHANNEL_PREFIX_REGEX = /^\[([^\]]+)\]\s*/
const KNOWN_CHANNELS = [
  'WebChat',
  'WhatsApp',
  'Telegram',
  'Signal',
  'Slack',
  'Discord',
  'iMessage',
  'Teams',
  'GoogleChat',
]

function stripChannelPrefix(text: string): string {
  const match = text.match(CHANNEL_PREFIX_REGEX)
  if (!match) return text
  const bracket = match[1]
  // Strip if it contains a timestamp or known channel name
  const hasTimestamp =
    /\d{4}-\d{2}-\d{2}/.test(bracket) || /\d{2}:\d{2}/.test(bracket)
  const hasChannel = KNOWN_CHANNELS.some((ch) => bracket.includes(ch))
  if (hasTimestamp || hasChannel) return text.slice(match[0].length)
  return text
}

const DISPLAY_TEXT_FIELD_PRIORITY = [
  'content',
  'text',
  'title',
  'name',
  'message',
  'parts',
] as const

export function toDisplayText(value: unknown): string {
  if (value === null || value === undefined) return ''

  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  if (typeof value === 'bigint') return value.toString()

  if (Array.isArray(value)) {
    return value.map((item) => toDisplayText(item)).join('')
  }

  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of DISPLAY_TEXT_FIELD_PRIORITY) {
      if (!(key in record)) continue
      const text = toDisplayText(record[key])
      if (text.trim().length > 0) return text
    }

    try {
      return JSON.stringify(value)
    } catch {
      return '[Unserializable object]'
    }
  }

  return ''
}

function normalizedDisplayText(value: unknown): string | undefined {
  const text = toDisplayText(value).trim()
  return text.length > 0 ? text : undefined
}

/**
 * Strip Hermes system metadata from user messages.
 * Removes [media attached: ...] blocks, image-send instructions,
 * and [Telegram/Signal/etc ...] headers, leaving just the user's text.
 */
function cleanUserText(raw: string): string {
  let text = stripWorkspaceDirective(raw)

  // Remove "Conversation info (untrusted metadata):" headers + JSON block
  // Format: "Conversation info (untrusted metadata):\n```json\n{...}\n```\n\n"
  text = text.replace(
    /Conversation info \(untrusted metadata\):\s*```json[\s\S]*?```\s*/gi,
    '',
  )

  // Remove timestamp prefixes like "[Fri 2026-02-13 10:45 EST]"
  text = text.replace(
    /^\[[A-Z][a-z]{2}\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+[A-Z]{3}\]\s*/gm,
    '',
  )

  // Remove [media attached: ...] blocks (may span multiple lines)
  text = text.replace(/\[media attached:[^\]]*\]\s*/gi, '')

  // Remove "To send an image back..." instruction block
  text = text.replace(
    /To send an image back.*?Keep caption in the text body\.\s*/gs,
    '',
  )

  // Extract user message after channel header like [Telegram ... EST]
  const channelHeaderMatch = text.match(
    /\[(?:Telegram|Signal|Discord|WhatsApp|iMessage|Slack|GoogleChat)\s[^\]]*\]\s*([\s\S]*)/i,
  )
  if (channelHeaderMatch) {
    text = channelHeaderMatch[1]
  }

  // Remove <media:audio> / <media:image> / <media:video> tags
  text = text.replace(/<media:\w+>/gi, '')

  // Remove System: [...] prefix messages (exec completions, heartbeat prompts)
  text = text.replace(/^System:\s*\[[^\]]*\]\s*/i, '')

  // Remove heartbeat prompt text
  text = text.replace(
    /Read HEARTBEAT\.md if it exists.*?reply HEARTBEAT_OK\.\s*/gs,
    '',
  )

  return text.trim()
}

export function textFromMessage(msg: ChatMessage): string {
  const parts = Array.isArray(msg.content) ? msg.content : []
  const hasStructuredContent = parts.length > 0 || Array.isArray(msg.content)
  let raw = parts
    .map((part) => (part.type === 'text' ? toDisplayText(part.text) : ''))
    .join('')
    .trim()

  // Fallback: some server / channel adapters echo messages with a top-level
  // text/body/message field instead of the content array.  Without this
  // fallback, textFromMessage returns '' for those echoes which breaks dedup.
  if (raw.length === 0) {
    const rawMsg = msg as Record<string, unknown>
    const fallbackKeys = hasStructuredContent
      ? ['text', 'body', 'message', 'parts']
      : ['text', 'body', 'message', 'content', 'parts']
    for (const key of fallbackKeys) {
      const text = toDisplayText(rawMsg[key]).trim()
      if (text.length > 0) {
        raw = text
        break
      }
    }
  }

  // Clean user messages (strip system metadata)
  if (msg.role === 'user') {
    return stripChannelPrefix(cleanUserText(raw))
  }

  // Clean assistant messages (strip reply tags and channel prefixes)
  const cleaned = raw.replace(/\[\[reply_to(?:_current|:\d+)\]\]/g, '').trim()
  return stripChannelPrefix(cleaned)
}

export function getToolCallsFromMessage(
  msg: ChatMessage,
): Array<ToolCallContent> {
  const parts = Array.isArray(msg.content) ? msg.content : []
  return parts.filter(
    (part): part is ToolCallContent => part.type === 'toolCall',
  )
}

export function findToolResultForCall(
  toolCallId: string,
  messages: Array<ChatMessage>,
): ChatMessage | undefined {
  return messages.find(
    (msg) => msg.role === 'toolResult' && msg.toolCallId === toolCallId,
  )
}

function normalizeTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value < 1_000_000_000_000) return value * 1000
    return value
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed)) return parsed
  }
  return null
}

export function getMessageTimestamp(message: ChatMessage): number {
  // ChatMessage has `[key: string]: unknown`, so bracket access is safe and
  // avoids `as any`. `message.timestamp` is the canonical typed field;
  // the others are alternative shapes used by different backends.
  // Recovery messages always arrive with `timestamp` set to Date.now() (ms),
  // which normalizeTimestamp returns as-is, so sort order is always correct.
  const candidates: Array<unknown> = [
    message['createdAt'],
    message['created_at'],
    message.timestamp,
    message['time'],
    message['ts'],
  ]

  for (const candidate of candidates) {
    const normalized = normalizeTimestamp(candidate)
    if (normalized) return normalized
  }

  return Date.now()
}

function deriveTitleStatus(
  label?: string,
  explicitTitle?: string,
  derivedTitle?: string,
  providedStatus?: SessionTitleStatus,
): SessionTitleStatus {
  if (providedStatus) return providedStatus
  if (label || explicitTitle || derivedTitle) return 'ready'
  return 'idle'
}

function deriveTitleSource(
  label?: string,
  explicitTitle?: string,
  derivedTitle?: string,
  providedSource?: SessionTitleSource,
): SessionTitleSource | undefined {
  if (providedSource) return providedSource
  if (label || explicitTitle) return 'manual'
  if (derivedTitle) return 'auto'
  return undefined
}

export function normalizeSessions(
  rows: Array<SessionSummary> | undefined,
): Array<SessionMeta> {
  if (!Array.isArray(rows)) return []
  return rows.map((session) => {
    const key =
      typeof session.key === 'string' && session.key.trim().length > 0
        ? session.key.trim()
        : deriveFriendlyIdFromKey(session.friendlyId ?? session.key)
    const friendlyIdCandidate =
      typeof session.friendlyId === 'string' &&
      session.friendlyId.trim().length > 0
        ? session.friendlyId.trim()
        : deriveFriendlyIdFromKey(key)

    const rawSession = session as Record<string, unknown>
    const label = normalizedDisplayText(rawSession.label)
    const explicitTitle = normalizedDisplayText(rawSession.title)
    const preview = normalizedDisplayText(rawSession.preview) ?? null
    const derivedTitle =
      normalizedDisplayText(rawSession.derivedTitle) ?? preview ?? undefined
    const titleStatus = deriveTitleStatus(
      label,
      explicitTitle,
      derivedTitle,
      session.titleStatus,
    )
    const titleSource = deriveTitleSource(
      label,
      explicitTitle,
      derivedTitle,
      session.titleSource,
    )

    return {
      key,
      friendlyId: friendlyIdCandidate,
      title: explicitTitle,
      derivedTitle,
      label,
      updatedAt:
        typeof session.updatedAt === 'number' ? session.updatedAt : undefined,
      lastMessage: session.lastMessage ?? null,
      titleStatus,
      titleSource,
      titleError: session.titleError ?? null,
      preview,
    }
  })
}

export async function readError(res: Response): Promise<string> {
  try {
    const data = await res.json()
    const error = toDisplayText(data?.error).trim()
    if (error) return error
    const message = toDisplayText(data?.message).trim()
    if (message) return message
    return JSON.stringify(data)
  } catch {
    try {
      return await res.text()
    } catch {
      return res.statusText || 'Request failed'
    }
  }
}

export const missingAuthMessage =
  'Hermes Agent connection failed. Make sure Hermes Agent is running and HERMES_API_URL is set correctly.'

export function isMissingAuth(message: string): boolean {
  return message.includes(missingAuthMessage)
}
