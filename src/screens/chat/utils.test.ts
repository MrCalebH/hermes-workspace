import { describe, expect, it } from 'vitest'

import {
  normalizeSessions,
  readError,
  textFromMessage,
  toDisplayText,
} from './utils'
import type { ChatMessage, SessionSummary } from './types'

describe('toDisplayText', () => {
  it('normalizes primitive, array, and structured object values without implicit object coercion', () => {
    expect(toDisplayText('hello')).toBe('hello')
    expect(toDisplayText(42)).toBe('42')
    expect(toDisplayText(true)).toBe('true')
    expect(toDisplayText([{ content: 'Hello' }, { text: ' world' }])).toBe(
      'Hello world',
    )
    expect(toDisplayText({ title: 'Session title' })).toBe('Session title')
    expect(toDisplayText({ unknown: 'value' })).toBe('{"unknown":"value"}')
  })
})

describe('readError', () => {
  it('normalizes structured error payloads without implicit object coercion', async () => {
    const error = await readError(
      new Response(
        JSON.stringify({ error: { message: [{ text: 'Bad request' }] } }),
        { status: 400 },
      ),
    )

    expect(error).toBe('Bad request')
    expect(error).not.toContain('[object Object]')
  })
})

describe('textFromMessage', () => {
  it('normalizes object and array message content without rendering [object Object]', () => {
    const message = {
      role: 'assistant',
      content: [
        { type: 'text', text: { content: 'Hello' } },
        { type: 'text', text: [' ', { text: 'world' }] },
      ],
    } as unknown as ChatMessage

    const text = textFromMessage(message)

    expect(text).toBe('Hello world')
    expect(text).not.toContain('[object Object]')
  })

  it('does not treat structured tool-only content as display text', () => {
    const message = {
      role: 'assistant',
      content: [{ type: 'toolCall', name: 'terminal', arguments: {} }],
    } as unknown as ChatMessage

    expect(textFromMessage(message)).toBe('')
  })

  it('normalizes legacy top-level message arrays', () => {
    const message = {
      role: 'assistant',
      message: [{ text: 'Part A' }, { content: ' and Part B' }],
    } as unknown as ChatMessage

    expect(textFromMessage(message)).toBe('Part A and Part B')
  })
})

describe('normalizeSessions', () => {
  it('normalizes object and array title fields before sidebar/tab rendering', () => {
    const sessions = normalizeSessions([
      {
        key: 'session-1',
        friendlyId: 'session-1',
        title: { title: 'Real title' },
        preview: [{ text: 'Preview text' }],
        lastMessage: {
          role: 'user',
          content: [{ type: 'text', text: { text: 'User prompt' } }],
        },
      } as unknown as SessionSummary,
    ])

    expect(sessions[0].title).toBe('Real title')
    expect(sessions[0].preview).toBe('Preview text')
    expect(textFromMessage(sessions[0].lastMessage as ChatMessage)).toBe(
      'User prompt',
    )
    expect(JSON.stringify(sessions[0])).not.toContain('[object Object]')
  })
})
