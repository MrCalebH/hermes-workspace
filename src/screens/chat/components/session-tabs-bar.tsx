'use client'

import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { Cancel01Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { toDisplayText } from '../utils'
import type { SessionMeta } from '../types'
import { cn } from '@/lib/utils'
import { useChatStore } from '@/stores/chat-store'

export const ORDER_STORAGE_KEY = 'hermes.workspace.chatTabs.order.v1'
export const LAST_SEEN_STORAGE_KEY = 'hermes.workspace.chatTabs.lastSeen.v1'
export const MAX_BOOTSTRAP_TABS = 6

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i

type LastSeenMap = Record<string, number>

export type SessionTabStatus = 'idle' | 'working' | 'ready' | 'naming' | 'error'

function isUuidLike(value: string): boolean {
  return UUID_PATTERN.test(value.trim())
}

function readableTitle(value: unknown): string | null {
  const text = toDisplayText(value).trim()
  if (text.length === 0) return null
  if (isUuidLike(text)) return null
  return text
}

function getSessionShortId(session: SessionMeta): string {
  for (const candidate of [session.friendlyId, session.key]) {
    const text = toDisplayText(candidate).trim()
    if (text.length > 0) return text.slice(0, 8)
  }
  return ''
}

function getTabKey(session: SessionMeta): string {
  return session.friendlyId || session.key
}

function uniqueKeys(keys: Array<string>): Array<string> {
  const seen = new Set<string>()
  const result: Array<string> = []
  for (const key of keys) {
    const trimmed = key.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

function buildSessionLookup(
  sessions: Array<SessionMeta>,
): Map<string, SessionMeta> {
  const lookup = new Map<string, SessionMeta>()
  for (const session of sessions) {
    if (session.friendlyId) lookup.set(session.friendlyId, session)
    if (session.key) lookup.set(session.key, session)
  }
  return lookup
}

function canonicalTabKey(
  key: string,
  lookup: Map<string, SessionMeta>,
  activeKey: string,
): string | null {
  const trimmed = key.trim()
  if (!trimmed) return null
  if (trimmed === 'new') return trimmed
  const session = lookup.get(trimmed)
  if (session) return getTabKey(session)
  if (trimmed === activeKey) return trimmed
  return null
}

export function getSessionTabTitle(session: SessionMeta): string {
  const label = readableTitle(session.label)
  if (label) return label

  const derivedTitle = readableTitle(session.derivedTitle)
  if (derivedTitle) return derivedTitle

  const title = readableTitle(session.title)
  if (title) return title

  if (session.titleStatus === 'generating') return 'Naming…'

  const shortId = getSessionShortId(session)
  return shortId ? `Session ${shortId}` : 'Session'
}

export function buildOpenSessionTabKeys({
  sessions,
  storedKeys,
  activeKey,
}: {
  sessions: Array<SessionMeta>
  storedKeys: Array<string>
  activeKey: string
}): Array<string> {
  const lookup = buildSessionLookup(sessions)
  const active = activeKey.trim()

  if (sessions.length === 0) {
    let pending = uniqueKeys(storedKeys)
    if (active) {
      if (active === 'new') {
        pending = uniqueKeys(['new', ...pending])
      } else if (pending.includes('new')) {
        pending = uniqueKeys(
          pending.map((key) => (key === 'new' ? active : key)),
        )
      } else if (!pending.includes(active)) {
        pending = uniqueKeys([active, ...pending])
      }
    }
    return pending
  }

  const bootstrapKeys = sessions.slice(0, MAX_BOOTSTRAP_TABS).map(getTabKey)
  const storedRealKeys = storedKeys.filter((key) => key.trim() !== 'new')
  const sourceKeys =
    storedKeys.length > 0 && storedRealKeys.length > 0
      ? storedKeys
      : [...storedKeys, ...bootstrapKeys]

  let next = uniqueKeys(
    sourceKeys
      .map((key) => canonicalTabKey(key, lookup, active))
      .filter((key): key is string => Boolean(key)),
  )

  if (active) {
    const activeCanonical =
      active === 'new' ? 'new' : canonicalTabKey(active, lookup, active)

    if (activeCanonical) {
      if (activeCanonical === 'new') {
        next = uniqueKeys(['new', ...next])
      } else if (next.includes('new')) {
        next = uniqueKeys(
          next.map((key) => (key === 'new' ? activeCanonical : key)),
        )
      } else if (!next.includes(activeCanonical)) {
        next = uniqueKeys([activeCanonical, ...next])
      }
    }
  }

  return next
}

export function closeSessionTabKey(
  openKeys: Array<string>,
  targetKey: string,
  activeKey: string,
): { openKeys: Array<string>; nextActiveKey: string | null } {
  const index = openKeys.indexOf(targetKey)
  const nextOpenKeys = openKeys.filter((key) => key !== targetKey)

  if (targetKey !== activeKey) {
    return { openKeys: nextOpenKeys, nextActiveKey: null }
  }

  const previous = index > 0 ? nextOpenKeys[index - 1] : null
  const next =
    nextOpenKeys.length > 0
      ? nextOpenKeys[Math.min(index, nextOpenKeys.length - 1)]
      : null
  return { openKeys: nextOpenKeys, nextActiveKey: previous || next || 'new' }
}

export function reorderSessionTabKeys(
  openKeys: Array<string>,
  draggedKey: string,
  targetKey: string,
): Array<string> {
  if (draggedKey === targetKey) return openKeys
  const from = openKeys.indexOf(draggedKey)
  const to = openKeys.indexOf(targetKey)
  if (from < 0 || to < 0) return openKeys

  const next = [...openKeys]
  const [dragged] = next.splice(from, 1)
  next.splice(to, 0, dragged)
  return next
}

function sessionKeyMatches(keys: Set<string>, session: SessionMeta): boolean {
  return keys.has(session.friendlyId) || keys.has(session.key)
}

function isActiveSession(session: SessionMeta, activeKey: string): boolean {
  if (!activeKey) return false
  return (
    session.friendlyId === activeKey ||
    session.key === activeKey ||
    session.key.endsWith(`:${activeKey}`)
  )
}

export function getSessionTabStatus({
  session,
  activeKey,
  waitingKeys,
  streamingKeys,
  lastSeen,
}: {
  session: SessionMeta
  activeKey: string
  waitingKeys: Set<string>
  streamingKeys: Set<string>
  lastSeen: LastSeenMap
}): SessionTabStatus {
  if (sessionKeyMatches(waitingKeys, session)) return 'working'
  if (sessionKeyMatches(streamingKeys, session)) return 'working'
  if (session.titleStatus === 'error') return 'error'
  if (session.titleStatus === 'generating') return 'naming'

  const updatedAt = session.updatedAt ?? 0
  const seenAt = lastSeen[session.friendlyId]
  if (
    !isActiveSession(session, activeKey) &&
    typeof seenAt === 'number' &&
    updatedAt > seenAt
  ) {
    return 'ready'
  }

  return 'idle'
}

function readStoredKeys(): Array<string> {
  if (typeof window === 'undefined') return []
  try {
    const value = window.localStorage.getItem(ORDER_STORAGE_KEY)
    const parsed: unknown = value ? JSON.parse(value) : []
    if (!Array.isArray(parsed)) return []
    return parsed.filter((key): key is string => typeof key === 'string')
  } catch {
    return []
  }
}

function writeStoredKeys(keys: Array<string>): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(keys))
  } catch {}
}

function readLastSeen(): LastSeenMap {
  if (typeof window === 'undefined') return {}
  try {
    const value = window.localStorage.getItem(LAST_SEEN_STORAGE_KEY)
    const parsed: unknown = value ? JSON.parse(value) : {}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return {}
    const result: LastSeenMap = {}
    for (const [key, rawValue] of Object.entries(parsed)) {
      if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
        result[key] = rawValue
      }
    }
    return result
  } catch {
    return {}
  }
}

function writeLastSeen(lastSeen: LastSeenMap): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(LAST_SEEN_STORAGE_KEY, JSON.stringify(lastSeen))
  } catch {}
}

function statusClassName(status: SessionTabStatus): string {
  switch (status) {
    case 'working':
      return 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.65)]'
    case 'ready':
      return 'bg-red-400 shadow-[0_0_8px_rgba(248,113,113,0.65)]'
    case 'naming':
      return 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.55)]'
    case 'error':
      return 'bg-red-700 shadow-[0_0_8px_rgba(185,28,28,0.45)]'
    case 'idle':
      return 'bg-[var(--theme-border)]'
    default:
      return 'bg-[var(--theme-border)]'
  }
}

type SessionTabsBarProps = {
  sessions: Array<SessionMeta>
  activeFriendlyId: string
  onSelectSession: (friendlyId: string) => void
  onNewSession: () => void
  className?: string
}

function SessionTabsBarComponent({
  sessions,
  activeFriendlyId,
  onSelectSession,
  onNewSession,
  className,
}: SessionTabsBarProps) {
  const waitingKeys = useChatStore((state) => state.waitingSessionKeys)
  const streamingState = useChatStore((state) => state.streamingState)
  const [openKeys, setOpenKeys] = useState<Array<string>>(() =>
    readStoredKeys(),
  )
  const [lastSeen, setLastSeen] = useState<LastSeenMap>(() => readLastSeen())
  const [draggedKey, setDraggedKey] = useState<string | null>(null)

  const sessionByKey = useMemo(() => buildSessionLookup(sessions), [sessions])

  const streamingKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const [key, state] of streamingState) {
      if (
        state.text.trim().length > 0 ||
        state.thinking.trim().length > 0 ||
        state.toolCalls.length > 0 ||
        state.lifecycleEvents.length > 0
      ) {
        keys.add(key)
      }
    }
    return keys
  }, [streamingState])

  useEffect(() => {
    setOpenKeys((previous) => {
      const next = buildOpenSessionTabKeys({
        sessions,
        storedKeys: previous,
        activeKey: activeFriendlyId,
      })
      if (next.join('\u0000') === previous.join('\u0000')) return previous
      writeStoredKeys(next)
      return next
    })
  }, [activeFriendlyId, sessions])

  const markSeen = useCallback(
    (key: string) => {
      if (!key || key === 'new') return
      const session = sessionByKey.get(key)
      const seenAt = session?.updatedAt ?? Date.now()
      setLastSeen((previous) => {
        if (previous[key] === seenAt) return previous
        const next = { ...previous, [key]: seenAt }
        writeLastSeen(next)
        return next
      })
    },
    [sessionByKey],
  )

  useEffect(() => {
    markSeen(activeFriendlyId)
  }, [activeFriendlyId, markSeen])

  const tabs = useMemo(() => {
    return openKeys.map((key) => {
      const session = sessionByKey.get(key)
      const active = key === activeFriendlyId
      if (!session) {
        return {
          key,
          active,
          label: key === 'new' ? 'New Chat' : key,
          status: 'idle' as SessionTabStatus,
          session: null,
        }
      }

      return {
        key,
        active: active || isActiveSession(session, activeFriendlyId),
        label: getSessionTabTitle(session),
        status: getSessionTabStatus({
          session,
          activeKey: activeFriendlyId,
          waitingKeys,
          streamingKeys,
          lastSeen,
        }),
        session,
      }
    })
  }, [
    activeFriendlyId,
    lastSeen,
    openKeys,
    sessionByKey,
    streamingKeys,
    waitingKeys,
  ])

  const persistOpenKeys = useCallback((next: Array<string>) => {
    setOpenKeys(next)
    writeStoredKeys(next)
  }, [])

  const handleNewSession = useCallback(() => {
    const next = buildOpenSessionTabKeys({
      sessions,
      storedKeys: ['new', ...openKeys],
      activeKey: 'new',
    })
    persistOpenKeys(next)
    onNewSession()
  }, [onNewSession, openKeys, persistOpenKeys, sessions])

  const handleSelect = useCallback(
    (key: string) => {
      markSeen(key)
      onSelectSession(key)
    },
    [markSeen, onSelectSession],
  )

  const handleClose = useCallback(
    (key: string) => {
      const { openKeys: nextOpenKeys, nextActiveKey } = closeSessionTabKey(
        openKeys,
        key,
        activeFriendlyId,
      )
      persistOpenKeys(nextOpenKeys)
      if (nextActiveKey) {
        markSeen(nextActiveKey)
        onSelectSession(nextActiveKey)
      }
    },
    [activeFriendlyId, markSeen, onSelectSession, openKeys, persistOpenKeys],
  )

  const handleDrop = useCallback(
    (targetKey: string) => {
      if (!draggedKey) return
      const next = reorderSessionTabKeys(openKeys, draggedKey, targetKey)
      persistOpenKeys(next)
      setDraggedKey(null)
    },
    [draggedKey, openKeys, persistOpenKeys],
  )

  if (tabs.length === 0) return null

  return (
    <div
      className={cn(
        'shrink-0 border-b border-[var(--theme-border)] bg-[var(--theme-bg)]/95 px-2 pt-1',
        className,
      )}
      aria-label="Open chat sessions"
    >
      <div
        className="flex h-9 min-w-0 items-end gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        role="tablist"
        aria-label="Chat session tabs"
      >
        <button
          type="button"
          onClick={handleNewSession}
          className={cn(
            'mb-1 inline-flex size-7 shrink-0 items-center justify-center rounded-lg border text-[11px] transition-colors',
            'border-[var(--theme-border)] bg-[var(--theme-card)] text-[var(--theme-muted)] hover:bg-[var(--theme-card2)] hover:text-[var(--theme-text)]',
          )}
          title="New chat"
          aria-label="New chat"
        >
          <HugeiconsIcon icon={PlusSignIcon} size={14} strokeWidth={1.8} />
        </button>

        {tabs.map(({ key, active, label, status }) => (
          <div
            key={key}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', key)
              setDraggedKey(key)
            }}
            onDragOver={(event) => {
              event.preventDefault()
              event.dataTransfer.dropEffect = 'move'
            }}
            onDragEnd={() => setDraggedKey(null)}
            onDrop={(event) => {
              event.preventDefault()
              handleDrop(key)
            }}
            className={cn(
              'group relative inline-flex h-8 max-w-[236px] shrink-0 items-center overflow-hidden rounded-t-xl border transition-colors',
              active
                ? 'h-9 border-[var(--theme-border)] border-b-[var(--theme-bg)] bg-[var(--theme-bg)] text-[var(--theme-text)] shadow-[0_-1px_8px_rgba(0,0,0,0.12)]'
                : 'mb-1 border-[var(--theme-border)] bg-[var(--theme-card)]/72 text-[var(--theme-muted)] hover:bg-[var(--theme-card2)] hover:text-[var(--theme-text)]',
              draggedKey === key ? 'opacity-55' : undefined,
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => handleSelect(key)}
              className="flex h-full min-w-0 flex-1 items-center gap-2 px-3 pr-2 text-left text-xs"
              title={label}
            >
              <span
                className={cn(
                  'size-1.5 shrink-0 rounded-full transition-colors',
                  statusClassName(status),
                  status === 'working' ? 'animate-pulse' : undefined,
                )}
              />
              <span className="min-w-0 truncate">{label}</span>
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                handleClose(key)
              }}
              className={cn(
                'mr-1 inline-flex size-5 shrink-0 items-center justify-center rounded-md text-[var(--theme-muted)] opacity-0 transition-opacity hover:bg-[var(--theme-card2)] hover:text-[var(--theme-text)] group-hover:opacity-100',
                active ? 'opacity-70' : undefined,
              )}
              title={`Close ${label}`}
              aria-label={`Close ${label}`}
            >
              <HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={1.8} />
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}

export const SessionTabsBar = memo(SessionTabsBarComponent)
