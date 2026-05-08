import { beforeEach, describe, expect, it } from 'vitest'
import { useChatStore } from '../../../stores/chat-store'
import {
  buildCompletedStreamMessage,
  clearTerminalSessionVisualState,
  completedStreamText,
  doneStreamErrorMessage,
  isCurrentStreamGeneration,
  isDoneSseData,
  shouldResolveStreamSession,
  terminalStreamClosureOutcome,
  terminalStreamingState,
} from './use-streaming-message'

describe('shouldResolveStreamSession', () => {
  it('does not promote backend api session ids over concrete Workspace sessions', () => {
    expect(
      shouldResolveStreamSession({
        requestedSessionKey: 'workspace-session-1',
        currentSessionKey: 'workspace-session-1',
        resolvedSessionKey: 'api-workspace-session-1',
      }),
    ).toBe(false)
  })

  it('allows bootstrap new chats to resolve once to a concrete session', () => {
    expect(
      shouldResolveStreamSession({
        requestedSessionKey: 'new',
        currentSessionKey: 'new',
        resolvedSessionKey: 'session-123',
      }),
    ).toBe(true)
  })

  it('allows bootstrap main chats to resolve to an existing concrete session', () => {
    expect(
      shouldResolveStreamSession({
        requestedSessionKey: 'main',
        currentSessionKey: 'main',
        resolvedSessionKey: 'session-456',
      }),
    ).toBe(true)
  })
})

describe('terminal stream cleanup helpers', () => {
  beforeEach(() => {
    useChatStore.setState({
      connectionState: 'disconnected',
      lastError: null,
      realtimeMessages: new Map(),
      streamingState: new Map(),
      lastEventAt: 0,
      sendStreamRunIds: new Set(),
      waitingSessionKeys: new Set(),
      waitingSessionMeta: {},
    })
  })

  it('clears local streaming flags on completion and keeps final text', () => {
    expect(
      terminalStreamingState({ reason: 'complete', finalText: 'Finished' }),
    ).toEqual({
      isStreaming: false,
      streamingMessageId: null,
      streamingText: 'Finished',
      error: null,
    })
  })

  it('clears local streaming flags on stream errors', () => {
    expect(terminalStreamingState({ reason: 'error', error: 'boom' })).toEqual({
      isStreaming: false,
      streamingMessageId: null,
      streamingText: '',
      error: 'boom',
    })
  })

  it('clears shared thinking and waiting state for terminal stream cleanup', () => {
    const sessionKey = 'session-cleanup'
    useChatStore.getState().setSessionWaiting(sessionKey, 'run-1')
    useChatStore.setState({
      streamingState: new Map([
        [
          sessionKey,
          {
            runId: 'run-1',
            text: '',
            thinking: 'Still thinking',
            lifecycleEvents: [],
            toolCalls: [],
          },
        ],
      ]),
    })

    clearTerminalSessionVisualState(sessionKey)

    expect(useChatStore.getState().getStreamingState(sessionKey)).toBeNull()
    expect(useChatStore.getState().isSessionWaiting(sessionKey)).toBe(false)
  })

  it('recognizes final SSE done markers', () => {
    expect(isDoneSseData('[DONE]')).toBe(true)
    expect(isDoneSseData('  [DONE]  ')).toBe(true)
    expect(isDoneSseData('{"done":true}')).toBe(false)
  })

  it('guards stale stream generations from terminal cleanup', () => {
    expect(isCurrentStreamGeneration(2, 2)).toBe(true)
    expect(isCurrentStreamGeneration(3, 2)).toBe(false)
  })

  it('classifies terminal stream closure by whether any assistant text exists', () => {
    expect(terminalStreamClosureOutcome('Partial response')).toEqual({
      type: 'complete',
    })
    expect(terminalStreamClosureOutcome('')).toEqual({
      type: 'error',
      error: 'Hermes Agent connection closed',
    })
  })

  it('treats done error payloads without messages as stream errors', () => {
    expect(doneStreamErrorMessage({ state: 'final' })).toBeNull()
    expect(
      doneStreamErrorMessage({ state: 'error', error: { text: 'Boom' } }),
    ).toBe('Boom')
    expect(doneStreamErrorMessage({ state: 'error' })).toBe('Stream error')
  })

  it('uses authoritative done payload text when no chunks arrived before completion', () => {
    const payload = {
      state: 'final',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: { content: 'Final payload text' } }],
      },
    }

    expect(completedStreamText({ payload })).toBe('Final payload text')

    const message = buildCompletedStreamMessage({
      payload,
      timestamp: 123,
    })

    expect(message.role).toBe('assistant')
    expect(message.timestamp).toBe(123)
    expect(message.content).toEqual([
      { type: 'text', text: 'Final payload text' },
    ])
    expect(JSON.stringify(message)).not.toContain('[object Object]')
  })

  it('prefers streamed text while preserving done-payload thinking and usage metadata', () => {
    const message = buildCompletedStreamMessage({
      payload: {
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: { text: 'Reasoning' } },
            { type: 'text', text: 'Payload text' },
          ],
        },
      },
      fallbackText: 'Streamed text',
      usage: { inputTokens: 10, outputTokens: 20 },
      timestamp: 456,
    })

    expect(message.content).toEqual([
      { type: 'thinking', thinking: 'Reasoning' },
      { type: 'text', text: 'Streamed text' },
    ])
    expect(
      completedStreamText({
        payload: {
          message: { content: [{ type: 'text', text: 'Payload text' }] },
        },
        fallbackText: 'Streamed text',
      }),
    ).toBe('Streamed text')
    expect(message.inputTokens).toBe(10)
    expect(message.outputTokens).toBe(20)
  })
})
