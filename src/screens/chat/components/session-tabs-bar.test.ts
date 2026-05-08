import { describe, expect, it } from 'vitest'
import {
  buildOpenSessionTabKeys,
  closeSessionTabKey,
  getSessionTabStatus,
  getSessionTabTitle,
  reorderSessionTabKeys,
} from './session-tabs-bar'
import type { SessionMeta } from '../types'

function session(overrides: Partial<SessionMeta>): SessionMeta {
  return {
    key: 'thread:default-session-id',
    friendlyId: 'default-session-id',
    updatedAt: 1_000,
    ...overrides,
  }
}

const sessions = [
  session({ key: 'thread:a', friendlyId: 'a', derivedTitle: 'Alpha' }),
  session({ key: 'thread:b', friendlyId: 'b', derivedTitle: 'Beta' }),
  session({ key: 'thread:c', friendlyId: 'c', derivedTitle: 'Gamma' }),
]

describe('getSessionTabTitle', () => {
  it('prefers readable label values over generated IDs', () => {
    expect(
      getSessionTabTitle(
        session({
          label: { title: 'Object Label' } as unknown as string,
          derivedTitle: 'Fallback Title',
        }),
      ),
    ).toBe('Object Label')
  })

  it('falls back to naming state while session title is generating', () => {
    expect(
      getSessionTabTitle(
        session({
          friendlyId: '2f3263d6-93ad-4a11-92d3-fb912241675b',
          key: 'thread:2f3263d6-93ad-4a11-92d3-fb912241675b',
          titleStatus: 'generating',
        }),
      ),
    ).toBe('Naming…')
  })

  it('uses a short id fallback for untitled sessions', () => {
    expect(getSessionTabTitle(session({ friendlyId: 'abc123456789' }))).toBe(
      'Session abc12345',
    )
  })
})

describe('buildOpenSessionTabKeys', () => {
  it('bootstraps a browser-sized tab set from recent sessions', () => {
    const manySessions = Array.from({ length: 8 }, (_, index) =>
      session({
        key: `thread:${index + 1}`,
        friendlyId: `session-${index + 1}`,
      }),
    )

    expect(
      buildOpenSessionTabKeys({
        sessions: manySessions,
        storedKeys: [],
        activeKey: 'session-3',
      }),
    ).toEqual([
      'session-1',
      'session-2',
      'session-3',
      'session-4',
      'session-5',
      'session-6',
    ])
  })

  it('promotes the new-chat placeholder in place when a real session is resolved', () => {
    expect(
      buildOpenSessionTabKeys({
        sessions,
        storedKeys: ['new', 'a', 'b'],
        activeKey: 'c',
      }),
    ).toEqual(['c', 'a', 'b'])
  })

  it('keeps a visible New Chat tab while /chat/new is active', () => {
    expect(
      buildOpenSessionTabKeys({
        sessions,
        storedKeys: ['a', 'b'],
        activeKey: 'new',
      }),
    ).toEqual(['new', 'a', 'b'])
  })

  it('rebootstraps recent sessions when storage only has the new-chat placeholder', () => {
    expect(
      buildOpenSessionTabKeys({
        sessions,
        storedKeys: ['new'],
        activeKey: 'new',
      }),
    ).toEqual(['new', 'a', 'b', 'c'])
  })

  it('preserves stored tabs while session data is still loading', () => {
    expect(
      buildOpenSessionTabKeys({
        sessions: [],
        storedKeys: ['a', 'b', 'c'],
        activeKey: 'a',
      }),
    ).toEqual(['a', 'b', 'c'])
  })

  it('promotes new-chat without dropping stored tabs before session data loads', () => {
    expect(
      buildOpenSessionTabKeys({
        sessions: [],
        storedKeys: ['new', 'a', 'b'],
        activeKey: 'resolved-session',
      }),
    ).toEqual(['resolved-session', 'a', 'b'])
  })

  it('drops stale stored keys that no longer exist in the session list', () => {
    expect(
      buildOpenSessionTabKeys({
        sessions,
        storedKeys: ['missing', 'a', 'thread:b'],
        activeKey: 'b',
      }),
    ).toEqual(['a', 'b'])
  })
})

describe('closeSessionTabKey', () => {
  it('selects the nearest neighbor when closing the active tab', () => {
    expect(closeSessionTabKey(['a', 'b', 'c'], 'b', 'b')).toEqual({
      openKeys: ['a', 'c'],
      nextActiveKey: 'a',
    })
  })

  it('keeps selection unchanged when closing an inactive tab', () => {
    expect(closeSessionTabKey(['new', 'a', 'b'], 'new', 'b')).toEqual({
      openKeys: ['a', 'b'],
      nextActiveKey: null,
    })
  })

  it('falls back to a new chat when the last active tab closes', () => {
    expect(closeSessionTabKey(['a'], 'a', 'a')).toEqual({
      openKeys: [],
      nextActiveKey: 'new',
    })
  })
})

describe('reorderSessionTabKeys', () => {
  it('moves a dragged tab before the drop target', () => {
    expect(reorderSessionTabKeys(['a', 'b', 'c'], 'c', 'a')).toEqual([
      'c',
      'a',
      'b',
    ])
  })

  it('does nothing for invalid drag/drop keys', () => {
    expect(reorderSessionTabKeys(['a', 'b'], 'missing', 'a')).toEqual([
      'a',
      'b',
    ])
  })
})

describe('getSessionTabStatus', () => {
  it('shows working when either the friendly id or backend key is waiting or streaming', () => {
    expect(
      getSessionTabStatus({
        session: sessions[0],
        activeKey: 'b',
        waitingKeys: new Set(['thread:a']),
        streamingKeys: new Set(),
        lastSeen: {},
      }),
    ).toBe('working')

    expect(
      getSessionTabStatus({
        session: sessions[1],
        activeKey: 'a',
        waitingKeys: new Set(),
        streamingKeys: new Set(['b']),
        lastSeen: {},
      }),
    ).toBe('working')
  })

  it('shows ready for inactive sessions updated after their last seen timestamp', () => {
    expect(
      getSessionTabStatus({
        session: session({
          friendlyId: 'a',
          key: 'thread:a',
          updatedAt: 2_000,
        }),
        activeKey: 'b',
        waitingKeys: new Set(),
        streamingKeys: new Set(),
        lastSeen: { a: 1_000 },
      }),
    ).toBe('ready')
  })

  it('does not mark the active session unread', () => {
    expect(
      getSessionTabStatus({
        session: session({
          friendlyId: 'a',
          key: 'thread:a',
          updatedAt: 2_000,
        }),
        activeKey: 'a',
        waitingKeys: new Set(),
        streamingKeys: new Set(),
        lastSeen: { a: 1_000 },
      }),
    ).toBe('idle')
  })
})
