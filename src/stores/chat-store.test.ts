import { afterEach, describe, expect, it, vi } from 'vitest'
import { useChatStore } from './chat-store'
import type { ChatMessage } from '../screens/chat/types'

function textMessage(
  id: string,
  role: string,
  text: string,
  historyIndex: number,
): ChatMessage {
  return {
    id,
    role,
    timestamp: 1_700_000_000_000,
    __historyIndex: historyIndex,
    content: [{ type: 'text', text }],
  }
}

const originalSessionStorageDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  'sessionStorage',
)
const touchedSessions = new Set<string>()

function installMemorySessionStorage(): Storage {
  const store = new Map<string, string>()
  const storage = {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.get(key) ?? null
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, value)
    },
  } satisfies Storage

  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: storage,
  })

  return storage
}

afterEach(() => {
  for (const sessionKey of Array.from(touchedSessions)) {
    useChatStore.getState().clearSession(sessionKey)
    useChatStore.getState().clearSessionWaiting(sessionKey)
  }
  touchedSessions.clear()
  vi.useRealTimers()

  if (originalSessionStorageDescriptor) {
    Object.defineProperty(
      globalThis,
      'sessionStorage',
      originalSessionStorageDescriptor,
    )
  } else {
    delete (globalThis as { sessionStorage?: Storage }).sessionStorage
  }
})

describe('chat-store history merge ordering', () => {
  it('preserves persisted history order when messages share a timestamp', () => {
    const messages: Array<ChatMessage> = [
      textMessage('m1', 'user', 'first question', 0),
      textMessage('m2', 'assistant', 'first answer', 1),
      textMessage('m3', 'user', 'follow-up', 2),
    ]

    const merged = useChatStore
      .getState()
      .mergeHistoryMessages('history-order-session', messages)

    expect(merged.map((message) => message.id)).toEqual(['m1', 'm2', 'm3'])
  })

  it('accepts local-store historyIndex as a persisted order hint', () => {
    const messages: Array<ChatMessage> = [
      {
        id: 'local-1',
        role: 'user',
        timestamp: 1_700_000_000_000,
        historyIndex: 0,
        content: [{ type: 'text', text: 'local question' }],
      },
      {
        id: 'local-2',
        role: 'assistant',
        timestamp: 1_700_000_000_000,
        historyIndex: 1,
        content: [{ type: 'text', text: 'local answer' }],
      },
      {
        id: 'local-3',
        role: 'user',
        timestamp: 1_700_000_000_000,
        historyIndex: 2,
        content: [{ type: 'text', text: 'local follow-up' }],
      },
    ]

    const merged = useChatStore
      .getState()
      .mergeHistoryMessages('local-history-order-session', messages)

    expect(merged.map((message) => message.id)).toEqual([
      'local-1',
      'local-2',
      'local-3',
    ])
  })
})

describe('chat-store streaming persistence', () => {
  it('does not revive terminal streaming state from a pending debounced write', () => {
    vi.useFakeTimers()
    const storage = installMemorySessionStorage()
    const sessionKey = 'stream-cleanup-session'
    touchedSessions.add(sessionKey)

    useChatStore.getState().processEvent({
      type: 'chunk',
      text: 'partial assistant text',
      sessionKey,
      runId: 'run-1',
    })

    expect(useChatStore.getState().getStreamingState(sessionKey)?.text).toBe(
      'partial assistant text',
    )
    expect(storage.getItem(`claude_streaming_${sessionKey}`)).toBeNull()

    useChatStore.getState().processEvent({
      type: 'done',
      state: 'complete',
      sessionKey,
      runId: 'run-1',
    })

    expect(useChatStore.getState().getStreamingState(sessionKey)).toBeNull()

    vi.advanceTimersByTime(501)

    expect(storage.getItem(`claude_streaming_${sessionKey}`)).toBeNull()
  })
})
