import { useCallback, useEffect, useRef, useState } from 'react'
import { toDisplayText } from '../utils'
import type { ChatAttachment, ChatMessage, MessageContent } from '../types'
import { readResolvedSessionHeaders } from '@/lib/send-stream-session-headers'
import { useChatStore } from '@/stores/chat-store'
import { pushActivity } from '@/components/inspector/activity-store'

/**
 * Determine whether a stream-resolved session key change should trigger
 * onSessionResolved (which navigates the route). Only bootstrap keys
 * ("new", "main") should promote a backend-returned session ID to the
 * Workspace route identity. Concrete sessions must never be overridden
 * by a backend-derived api-* ID — that causes session splits (#297).
 */
export function shouldResolveStreamSession({
  requestedSessionKey,
  currentSessionKey,
  resolvedSessionKey,
}: {
  requestedSessionKey: string
  currentSessionKey: string
  resolvedSessionKey: string
}): boolean {
  // No change → nothing to resolve
  if (resolvedSessionKey === currentSessionKey) return false
  // Bootstrap keys (new, main) should resolve once to a concrete session
  if (requestedSessionKey === 'new' || requestedSessionKey === 'main')
    return true
  // Concrete session → never promote a different backend ID
  return false
}

export type StreamingState = {
  isStreaming: boolean
  streamingMessageId: string | null
  streamingText: string
  error: string | null
}

type TerminalStreamStateInput =
  | { reason: 'complete'; finalText?: string }
  | { reason: 'error'; error: string }
  | { reason: 'abort' }

export function terminalStreamingState(
  input: TerminalStreamStateInput,
): StreamingState {
  return {
    isStreaming: false,
    streamingMessageId: null,
    streamingText: input.reason === 'complete' ? (input.finalText ?? '') : '',
    error: input.reason === 'error' ? input.error : null,
  }
}

type TerminalSessionCleanupStore = {
  clearStreamingSession: (sessionKey: string) => void
  clearSessionWaiting: (sessionKey: string) => void
}

export function clearTerminalSessionVisualState(
  sessionKey: string,
  store: TerminalSessionCleanupStore = useChatStore.getState(),
): void {
  if (!sessionKey) return
  store.clearStreamingSession(sessionKey)
  store.clearSessionWaiting(sessionKey)
}

export function isDoneSseData(data: string): boolean {
  return data.trim() === '[DONE]'
}

export function isCurrentStreamGeneration(
  currentGeneration: number,
  streamGeneration: number,
): boolean {
  return currentGeneration === streamGeneration
}

type TerminalStreamClosureOutcome =
  | { type: 'complete' }
  | { type: 'error'; error: string }

export function terminalStreamClosureOutcome(
  streamText: string,
): TerminalStreamClosureOutcome {
  return streamText.length > 0
    ? { type: 'complete' }
    : { type: 'error', error: 'Hermes Agent connection closed' }
}

export function doneStreamErrorMessage(payload: unknown): string | null {
  if (!isRecord(payload)) return null
  const doneState = toDisplayText(payload.state).trim()
  if (doneState !== 'error') return null
  return (
    toDisplayText(
      payload.errorMessage ?? payload.error ?? payload.message,
    ).trim() || 'Stream error'
  )
}

type StreamLifecyclePhase =
  | 'idle'
  | 'requesting'
  | 'accepted'
  | 'active'
  | 'handoff'
  | 'complete'
  | 'error'

type StreamChunk = {
  text?: string
  delta?: string
  content?: string
  chunk?: string
}

export type StepUsagePayload = {
  inputTokens?: number
  outputTokens?: number
  cacheRead?: number
  cacheWrite?: number
  contextPercent?: number
  model?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function extractTextFromMessageLike(value: unknown): string {
  if (!isRecord(value)) return ''

  if (Array.isArray(value.content)) {
    const text = value.content
      .map((part) => {
        if (!isRecord(part)) return ''
        return toDisplayText(part.type).trim() === 'text'
          ? toDisplayText(part.text)
          : ''
      })
      .join('')
    if (text.trim().length > 0) return text
  }

  for (const key of ['text', 'body', 'message', 'content', 'parts']) {
    const text = toDisplayText(value[key])
    if (text.trim().length > 0) return text
  }

  return ''
}

function extractThinkingFromMessageLike(value: unknown): string {
  if (!isRecord(value)) return ''

  if (Array.isArray(value.content)) {
    const thinking = value.content
      .map((part) => {
        if (!isRecord(part)) return ''
        return toDisplayText(part.type).trim() === 'thinking'
          ? toDisplayText(part.thinking)
          : ''
      })
      .join('')
    if (thinking.trim().length > 0) return thinking
  }

  return toDisplayText(value.thinking)
}

export function completedStreamText(input: {
  payload?: unknown
  fallbackText?: string
}): string {
  if (input.fallbackText && input.fallbackText.length > 0) {
    return input.fallbackText
  }

  const payload = isRecord(input.payload) ? input.payload : null
  if (!payload) return ''

  const messageText = extractTextFromMessageLike(payload.message)
  if (messageText.trim().length > 0) return messageText

  const payloadText = extractTextFromMessageLike(payload)
  return payloadText.trim().length > 0 ? payloadText : ''
}

function normalizeCompletionContent(
  sourceMessage: unknown,
  fallbackText: string,
  fallbackThinking: string,
): Array<MessageContent> {
  const normalized: Array<MessageContent> = []
  let hasText = false
  let hasThinking = false

  if (isRecord(sourceMessage) && Array.isArray(sourceMessage.content)) {
    for (const part of sourceMessage.content) {
      if (!isRecord(part)) continue
      const type = toDisplayText(part.type).trim()
      if (type === 'text') {
        if (fallbackText.trim().length > 0) continue
        const text = toDisplayText(part.text)
        if (text.trim().length > 0) hasText = true
        normalized.push({ ...part, type: 'text', text } as MessageContent)
        continue
      }
      if (type === 'thinking') {
        const thinking = toDisplayText(part.thinking)
        if (thinking.trim().length > 0) hasThinking = true
        normalized.push({
          ...part,
          type: 'thinking',
          thinking,
        } as MessageContent)
        continue
      }
      if (type === 'toolCall') {
        normalized.push({ ...part, type: 'toolCall' } as MessageContent)
      }
    }
  }

  if (!hasThinking && fallbackThinking.trim().length > 0) {
    normalized.unshift({ type: 'thinking', thinking: fallbackThinking })
  }

  if (!hasText && fallbackText.trim().length > 0) {
    normalized.push({ type: 'text', text: fallbackText })
  }

  return normalized
}

export function buildCompletedStreamMessage(input: {
  payload?: unknown
  fallbackText?: string
  thinking?: string
  usage?: StepUsagePayload
  timestamp?: number
}): ChatMessage {
  const payload = isRecord(input.payload) ? input.payload : {}
  const sourceMessage = isRecord(payload.message) ? payload.message : payload
  const finalText = completedStreamText({
    payload,
    fallbackText: input.fallbackText,
  })
  const thinking =
    input.thinking && input.thinking.trim().length > 0
      ? input.thinking
      : extractThinkingFromMessageLike(sourceMessage)
  const baseFields = isRecord(sourceMessage) ? { ...sourceMessage } : {}
  delete baseFields.message
  delete baseFields.state
  delete baseFields.errorMessage

  const rawTimestamp = baseFields.timestamp
  const timestamp =
    typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp)
      ? rawTimestamp
      : (input.timestamp ?? Date.now())

  return {
    ...baseFields,
    role: toDisplayText(baseFields.role).trim() || 'assistant',
    content: normalizeCompletionContent(sourceMessage, finalText, thinking),
    timestamp,
    __streamingStatus: 'complete',
    ...(input.usage ?? {}),
  }
}

type PortableHistoryMessage = {
  role: string
  content: string
}

type UseStreamingMessageOptions = {
  onStarted?: (payload: { runId: string | null }) => void
  onChunk?: (text: string, fullText: string) => void
  onComplete?: (message: ChatMessage) => void
  onError?: (error: string) => void
  onThinking?: (thinking: string) => void
  onTool?: (tool: unknown) => void
  onMessageAccepted?: (
    sessionKey: string,
    friendlyId: string,
    clientId: string,
  ) => void
  onAbort?: () => void
  onSessionResolved?: (payload: {
    sessionKey: string
    friendlyId: string
  }) => void
  acceptedTimeoutMs?: number
  handoffTimeoutMs?: number
}

export function useStreamingMessage(options: UseStreamingMessageOptions = {}) {
  const {
    onStarted,
    onChunk,
    onComplete,
    onError,
    onThinking,
    onTool,
    onMessageAccepted,
    onAbort,
    onSessionResolved,
    acceptedTimeoutMs,
    handoffTimeoutMs,
  } = options

  const [state, setState] = useState<StreamingState>({
    isStreaming: false,
    streamingMessageId: null,
    streamingText: '',
    error: null,
  })

  const eventSourceRef = useRef<AbortController | null>(null)
  const fullTextRef = useRef<string>('')
  const renderedTextRef = useRef<string>('')
  const targetTextRef = useRef<string>('')
  const frameRef = useRef<number | null>(null)
  const finishedRef = useRef(false)
  const thinkingRef = useRef<string>('')
  const activeRunIdRef = useRef<string | null>(null)
  const delayedUnregisterTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null)
  const activeSessionKeyRef = useRef<string>('main')
  // Monotonically increasing token. Each call to startStreaming bumps this so
  // any in-flight processStream loop (or pending microtask processing chunks
  // it has already read into the SSE buffer) can detect that it's stale and
  // refuse to dispatch its events. Without this, chunks from an aborted stream
  // can still write into the new session's chat history during the brief
  // window between abort() and the underlying fetch reader actually stopping.
  // See #297 (cross-session response contamination).
  const streamGenerationRef = useRef<number>(0)
  const lifecyclePhaseRef = useRef<StreamLifecyclePhase>('idle')
  const acceptedAtRef = useRef<number | null>(null)
  const lastActivityAtRef = useRef<number | null>(null)
  const handoffTimerRef = useRef<number | null>(null)
  const stepUsageRef = useRef<StepUsagePayload>({})
  // Captures the sessionKey the caller requested at stream-start time so
  // SSE `started` events can decide whether a backend-returned session ID
  // should be promoted to the route identity. Prevents concrete sessions
  // from being overridden by api-* derivations (#297).
  const requestedSessionKeyRef = useRef<string>('')

  const registerSendStreamRun = useChatStore((s) => s.registerSendStreamRun)
  const unregisterSendStreamRun = useChatStore((s) => s.unregisterSendStreamRun)
  const processStoreEvent = useChatStore((s) => s.processEvent)
  const clearStreamingSession = useChatStore((s) => s.clearStreamingSession)
  const clearSessionWaiting = useChatStore((s) => s.clearSessionWaiting)

  const ACCEPTED_NO_ACTIVITY_TIMEOUT_MS = acceptedTimeoutMs ?? 120_000
  const HANDOFF_NO_ACTIVITY_TIMEOUT_MS = handoffTimeoutMs ?? 300_000

  const stopFrame = useCallback(() => {
    if (frameRef.current !== null) {
      window.cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    }
  }, [])

  const clearHandoffTimer = useCallback(() => {
    if (handoffTimerRef.current !== null) {
      window.clearTimeout(handoffTimerRef.current)
      handoffTimerRef.current = null
    }
  }, [])

  const clearSendStreamRun = useCallback(() => {
    if (activeRunIdRef.current) {
      unregisterSendStreamRun(activeRunIdRef.current)
      activeRunIdRef.current = null
    }
  }, [unregisterSendStreamRun])

  const clearTerminalVisualState = useCallback(
    (sessionKey = activeSessionKeyRef.current) => {
      stopFrame()
      clearHandoffTimer()
      clearTerminalSessionVisualState(sessionKey, {
        clearStreamingSession,
        clearSessionWaiting,
      })
    },
    [clearHandoffTimer, clearSessionWaiting, clearStreamingSession, stopFrame],
  )

  const resetActiveStreamState = useCallback(
    (nextSessionKey?: string) => {
      stopFrame()
      clearHandoffTimer()
      clearSendStreamRun()
      // Cancel any delayed unregister from a previous run
      if (delayedUnregisterTimerRef.current) {
        clearTimeout(delayedUnregisterTimerRef.current)
        delayedUnregisterTimerRef.current = null
      }
      clearTerminalSessionVisualState(activeSessionKeyRef.current, {
        clearStreamingSession,
        clearSessionWaiting,
      })
      if (nextSessionKey) {
        activeSessionKeyRef.current = nextSessionKey
      }
      fullTextRef.current = ''
      renderedTextRef.current = ''
      targetTextRef.current = ''
      thinkingRef.current = ''
      stepUsageRef.current = {}
      lifecyclePhaseRef.current = 'idle'
      acceptedAtRef.current = null
      lastActivityAtRef.current = null
      setState({
        isStreaming: false,
        streamingMessageId: null,
        streamingText: '',
        error: null,
      })
    },
    [
      clearHandoffTimer,
      clearSendStreamRun,
      clearSessionWaiting,
      clearStreamingSession,
      stopFrame,
    ],
  )

  const markActivity = useCallback(() => {
    lastActivityAtRef.current = Date.now()
    if (
      lifecyclePhaseRef.current === 'accepted' ||
      lifecyclePhaseRef.current === 'requesting' ||
      lifecyclePhaseRef.current === 'handoff'
    ) {
      lifecyclePhaseRef.current = 'active'
    }
  }, [])

  const markAccepted = useCallback(() => {
    const now = Date.now()
    acceptedAtRef.current = now
    lastActivityAtRef.current = now
    lifecyclePhaseRef.current = 'accepted'
  }, [])

  const markFailed = useCallback(
    (message: string) => {
      if (finishedRef.current) return
      finishedRef.current = true
      eventSourceRef.current = null
      lifecyclePhaseRef.current = 'error'
      clearTerminalVisualState()
      clearSendStreamRun()
      thinkingRef.current = ''
      stepUsageRef.current = {}
      setState((prev) => ({
        ...prev,
        ...terminalStreamingState({ reason: 'error', error: message }),
      }))
      onError?.(message)
    },
    [clearSendStreamRun, clearTerminalVisualState, onError],
  )

  const schedulePostAcceptanceTimeout = useCallback(
    (reason: 'accepted' | 'handoff') => {
      clearHandoffTimer()
      const timeoutMs =
        reason === 'handoff'
          ? HANDOFF_NO_ACTIVITY_TIMEOUT_MS
          : ACCEPTED_NO_ACTIVITY_TIMEOUT_MS
      handoffTimerRef.current = window.setTimeout(() => {
        if (finishedRef.current) return
        if (
          lifecyclePhaseRef.current !== 'accepted' &&
          lifecyclePhaseRef.current !== 'handoff'
        ) {
          return
        }
        if (reason === 'handoff') {
          const store = useChatStore.getState()
          const streamingState =
            store.streamingState.get(activeSessionKeyRef.current) ?? null
          const lastEventTimestamp = store.lastEventAt
          if (
            streamingState !== null ||
            (lastEventTimestamp > 0 &&
              Date.now() - lastEventTimestamp < timeoutMs)
          ) {
            schedulePostAcceptanceTimeout(reason)
            return
          }
        }
        const lastActivityAt =
          lastActivityAtRef.current ?? acceptedAtRef.current
        if (lastActivityAt && Date.now() - lastActivityAt < timeoutMs - 250) {
          schedulePostAcceptanceTimeout(reason)
          return
        }
        markFailed(
          reason === 'handoff'
            ? 'Run stalled after handoff'
            : 'No activity received after message was accepted',
        )
      }, timeoutMs)
    },
    [clearHandoffTimer, markFailed],
  )

  const transitionToHandoff = useCallback(() => {
    if (finishedRef.current) return
    lifecyclePhaseRef.current = 'handoff'
    clearSendStreamRun()
    clearHandoffTimer()
    stopFrame()
    setState((prev) => ({
      ...prev,
      isStreaming: false,
    }))
    schedulePostAcceptanceTimeout('handoff')
  }, [
    clearHandoffTimer,
    clearSendStreamRun,
    schedulePostAcceptanceTimeout,
    stopFrame,
  ])

  useEffect(
    function keepAcceptedRunAliveOnUnmount() {
      return function cleanup() {
        if (!eventSourceRef.current || finishedRef.current) return

        // Navigating away from Chat unmounts this hook. Previously this cleanup
        // aborted /api/send-stream and reset the local stream state, which made
        // the UI look like Hermes stopped thinking. Leave the accepted request
        // alive instead: the server-side route deliberately keeps the upstream
        // Hermes run alive after the browser reader is cancelled, and the
        // persisted waiting/session state lets the screen recover from history
        // or active-run polling when the user comes back.
        lifecyclePhaseRef.current = 'handoff'
        clearSendStreamRun()
        clearHandoffTimer()
        stopFrame()
      }
    },
    [clearHandoffTimer, clearSendStreamRun, stopFrame],
  )

  const pushTargetText = useCallback(
    (target: string) => {
      fullTextRef.current = target
      targetTextRef.current = target

      if (
        renderedTextRef.current.length > target.length ||
        !target.startsWith(renderedTextRef.current)
      ) {
        renderedTextRef.current = ''
      }

      if (frameRef.current !== null) return

      const tick = () => {
        const current = renderedTextRef.current
        const nextTarget = targetTextRef.current

        if (current === nextTarget) {
          frameRef.current = null
          return
        }

        const remaining = nextTarget.length - current.length
        const step = remaining > 48 ? Math.ceil(remaining / 6) : 1
        const nextLength = Math.min(nextTarget.length, current.length + step)
        const nextText = nextTarget.slice(0, nextLength)
        const delta = nextText.slice(current.length)

        renderedTextRef.current = nextText
        setState((prev) => ({
          ...prev,
          streamingText: nextText,
        }))

        if (delta) {
          onChunk?.(delta, nextText)
        }

        frameRef.current = window.requestAnimationFrame(tick)
      }

      frameRef.current = window.requestAnimationFrame(tick)
    },
    [onChunk],
  )

  const finishStream = useCallback(
    (payload?: unknown) => {
      if (finishedRef.current) return
      finishedRef.current = true
      eventSourceRef.current = null
      lifecyclePhaseRef.current = 'complete'
      stopFrame()
      clearHandoffTimer()
      // Delay runId unregistration so chat-events dedup continues filtering
      // for a few seconds after completion — prevents late duplicate messages
      if (delayedUnregisterTimerRef.current) {
        clearTimeout(delayedUnregisterTimerRef.current)
        delayedUnregisterTimerRef.current = null
      }
      const completedRunId = activeRunIdRef.current
      if (completedRunId) {
        activeRunIdRef.current = null
        delayedUnregisterTimerRef.current = setTimeout(() => {
          delayedUnregisterTimerRef.current = null
          unregisterSendStreamRun(completedRunId)
        }, 5000)
      }

      const finalText = completedStreamText({
        payload,
        fallbackText: fullTextRef.current,
      })
      const message = buildCompletedStreamMessage({
        payload,
        fallbackText: finalText,
        thinking: thinkingRef.current,
        usage: stepUsageRef.current,
        timestamp: Date.now(),
      })
      fullTextRef.current = finalText
      renderedTextRef.current = finalText
      targetTextRef.current = finalText

      processStoreEvent({
        type: 'done',
        state: 'final',
        message,
        runId: completedRunId ?? undefined,
        sessionKey: activeSessionKeyRef.current,
        transport: 'send-stream',
      })
      clearTerminalVisualState()
      thinkingRef.current = ''
      stepUsageRef.current = {}

      setState((prev) => ({
        ...prev,
        ...terminalStreamingState({ reason: 'complete', finalText }),
      }))

      onComplete?.(message)
    },
    [
      clearTerminalVisualState,
      clearHandoffTimer,
      onComplete,
      processStoreEvent,
      stopFrame,
      unregisterSendStreamRun,
    ],
  )

  const processEvent = useCallback(
    (event: string, data: unknown) => {
      const payload = isRecord(data) ? data : {}

      // [DEBUG TUI] Log every SSE event so we can see whether tool.* events arrive
      // from Hermes Agent through Workspace. Toggle off by setting
      // localStorage.removeItem('hermes:debug:sse')
      if (
        typeof window !== 'undefined' &&
        window.localStorage.getItem('hermes:debug:sse') === '1'
      ) {
        console.log(
          '[hermes-sse]',
          event,
          toDisplayText(payload.name).trim(),
          toDisplayText(payload.phase).trim(),
          payload,
        )
      }

      // hb_signal/keepalive events from server: just mark activity, never let them
      // surface as user-visible thinking or tool rows.
      if (
        event === 'hb_signal' ||
        event === 'heartbeat' ||
        event === 'keepalive' ||
        event === 'ping'
      ) {
        markActivity()
        return
      }

      switch (event) {
        case 'started': {
          const resolvedSessionKey =
            typeof payload.sessionKey === 'string' && payload.sessionKey.trim()
              ? payload.sessionKey.trim()
              : activeSessionKeyRef.current
          const resolvedFriendlyId =
            typeof payload.friendlyId === 'string' && payload.friendlyId.trim()
              ? payload.friendlyId.trim()
              : resolvedSessionKey
          if (resolvedSessionKey !== activeSessionKeyRef.current) {
            // Guard: only promote backend session IDs for bootstrap keys.
            // Concrete Workspace sessions must never be overridden (#297).
            if (
              shouldResolveStreamSession({
                requestedSessionKey: requestedSessionKeyRef.current,
                currentSessionKey: activeSessionKeyRef.current,
                resolvedSessionKey,
              })
            ) {
              activeSessionKeyRef.current = resolvedSessionKey
              onSessionResolved?.({
                sessionKey: resolvedSessionKey,
                friendlyId: resolvedFriendlyId,
              })
            }
          }
          // Register runId so chat-events skips duplicate chunks for this run
          const runId = toDisplayText(payload.runId).trim()
          if (runId) {
            activeRunIdRef.current = runId
            registerSendStreamRun(runId)
          }
          markActivity()
          pushActivity({
            type: 'assistant_start',
            time: new Date().toLocaleTimeString(),
            text: 'Assistant started',
          })
          processStoreEvent({
            type: 'chunk',
            text: '',
            runId: runId || undefined,
            sessionKey: activeSessionKeyRef.current,
            transport: 'send-stream',
          })
          onStarted?.({ runId: runId || null })
          break
        }
        case 'assistant': {
          const text = toDisplayText((payload as { text?: unknown }).text)
          if (text) {
            markActivity()
            processStoreEvent({
              type: 'chunk',
              text,
              runId: activeRunIdRef.current ?? undefined,
              sessionKey: activeSessionKeyRef.current,
              transport: 'send-stream',
            })
            pushTargetText(text)
          }
          break
        }
        case 'chunk': {
          const chunk = payload as StreamChunk
          const fullReplace =
            (chunk as Record<string, unknown>).fullReplace === true
          const newText = toDisplayText(
            chunk.delta ?? chunk.text ?? chunk.content ?? chunk.chunk,
          )
          if (newText) {
            markActivity()
            const accumulated = fullReplace
              ? newText
              : fullTextRef.current + newText
            pushTargetText(accumulated)
            processStoreEvent({
              type: 'chunk',
              text: accumulated,
              fullReplace: true,
              runId: activeRunIdRef.current ?? undefined,
              sessionKey: activeSessionKeyRef.current,
              transport: 'send-stream',
            })
          }
          break
        }
        case 'thinking': {
          const thinking = toDisplayText(
            (payload as { text?: unknown; thinking?: unknown }).text ??
              (payload as { thinking?: unknown }).thinking,
          )
          // Drop server-side keepalive placeholders that came in as 'thinking'
          // before the dedicated hb_signal event existed. These are not real
          // model thinking and would otherwise pollute the TUI activity card.
          const isKeepalivePlaceholder =
            typeof thinking === 'string' &&
            /^still\s+working[.\u2026]*\s*$/i.test(thinking.trim())
          if (isKeepalivePlaceholder) break
          if (thinking) {
            markActivity()
            thinkingRef.current = thinking
            processStoreEvent({
              type: 'thinking',
              text: thinking,
              runId: activeRunIdRef.current ?? undefined,
              sessionKey: activeSessionKeyRef.current,
              transport: 'send-stream',
            })
            onThinking?.(thinking)
          }
          break
        }
        case 'tool': {
          markActivity()
          {
            const toolName = toDisplayText(payload.name).trim() || 'tool'
            const phase = toDisplayText(payload.phase).trim() || 'calling'
            const isMemory = /memory|remember|recall|save_memory/i.test(
              toolName,
            )
            const isFileWrite = /^(write_file|write|edit|Edit|Write)$/i.test(
              toolName,
            )
            const isFileRead = /^(read_file|read|Read|search_files)$/i.test(
              toolName,
            )
            const eventType = isMemory
              ? 'memory_write'
              : isFileWrite
                ? 'file_write'
                : isFileRead
                  ? 'file_read'
                  : 'tool_call'
            pushActivity({
              type: eventType,
              time: new Date().toLocaleTimeString(),
              text: `${toolName} (${phase})`,
            })
          }
          processStoreEvent({
            type: 'tool',
            phase: toDisplayText(payload.phase).trim() || 'calling',
            name: toDisplayText(payload.name).trim() || 'tool',
            toolCallId:
              typeof payload.toolCallId === 'string'
                ? payload.toolCallId
                : undefined,
            args: payload.args,
            preview: toDisplayText(payload.preview).trim() || undefined,
            result: toDisplayText(payload.result).trim() || undefined,
            runId: activeRunIdRef.current ?? undefined,
            sessionKey: activeSessionKeyRef.current,
            transport: 'send-stream',
          })
          onTool?.(payload)
          break
        }
        case 'artifact': {
          markActivity()
          const title =
            toDisplayText(payload.title).trim() || 'Artifact created'
          const kind = toDisplayText(payload.kind).trim() || 'artifact'
          const path = toDisplayText(payload.path).trim()
          pushActivity({
            type: 'artifact',
            time: new Date().toLocaleTimeString(),
            text: path ? `${title} — ${path}` : title,
          })
          processStoreEvent({
            type: 'tool',
            phase: 'complete',
            name: `artifact:${kind}`,
            result: path ? `${title} — ${path}` : title,
            preview: toDisplayText(payload.preview).trim() || undefined,
            // Preserve the structured artifact metadata so the chat renderer
            // can show a first-class artifact card instead of degrading the
            // event to a generic tool row. See #295.
            args: {
              title,
              kind,
              path: path || undefined,
            },
            runId: activeRunIdRef.current ?? undefined,
            sessionKey: activeSessionKeyRef.current,
            transport: 'send-stream',
          })
          break
        }
        case 'step': {
          const nextUsage: StepUsagePayload = {
            inputTokens:
              typeof payload.inputTokens === 'number'
                ? payload.inputTokens
                : stepUsageRef.current.inputTokens,
            outputTokens:
              typeof payload.outputTokens === 'number'
                ? payload.outputTokens
                : stepUsageRef.current.outputTokens,
            cacheRead:
              typeof payload.cacheRead === 'number'
                ? payload.cacheRead
                : stepUsageRef.current.cacheRead,
            cacheWrite:
              typeof payload.cacheWrite === 'number'
                ? payload.cacheWrite
                : stepUsageRef.current.cacheWrite,
            contextPercent:
              typeof payload.contextPercent === 'number'
                ? payload.contextPercent
                : stepUsageRef.current.contextPercent,
            model:
              typeof payload.model === 'string'
                ? payload.model
                : stepUsageRef.current.model,
          }
          stepUsageRef.current = nextUsage
          break
        }
        case 'done': {
          const errorMessage = doneStreamErrorMessage(payload)
          pushActivity({
            type: 'assistant_complete',
            time: new Date().toLocaleTimeString(),
            text: errorMessage ? `Error: ${errorMessage}` : 'Complete',
          })
          if (errorMessage) {
            markFailed(errorMessage)
            break
          }
          finishStream(payload)
          break
        }
        case 'complete': {
          finishStream(payload)
          break
        }
        case 'error': {
          // Ignore late error events after stream already completed or finished
          if (
            finishedRef.current ||
            lifecyclePhaseRef.current === 'complete' ||
            lifecyclePhaseRef.current === 'idle' ||
            lifecyclePhaseRef.current === 'error'
          ) {
            break
          }
          const errorMessage =
            toDisplayText(payload.message ?? payload.error).trim() ||
            'Stream error'
          markFailed(errorMessage)
          break
        }
        case 'timeout': {
          if (
            lifecyclePhaseRef.current === 'accepted' ||
            lifecyclePhaseRef.current === 'active' ||
            lifecyclePhaseRef.current === 'handoff'
          ) {
            transitionToHandoff()
          } else {
            markFailed('Request timed out')
          }
          break
        }
        case 'heartbeat': {
          markActivity()
          break
        }
        case 'close': {
          const outcome = terminalStreamClosureOutcome(fullTextRef.current)
          if (outcome.type === 'complete') {
            finishStream()
          } else {
            markFailed(outcome.error)
          }
          break
        }
      }
    },
    [
      finishStream,
      markFailed,
      onStarted,
      onSessionResolved,
      onThinking,
      onTool,
      markActivity,
      processStoreEvent,
      pushTargetText,
      registerSendStreamRun,
      transitionToHandoff,
    ],
  )

  const startStreaming = useCallback(
    async (params: {
      sessionKey: string
      friendlyId: string
      message: string
      history?: Array<PortableHistoryMessage>
      thinking?: string
      fastMode?: boolean
      attachments?: Array<ChatAttachment>
      idempotencyKey?: string
      model?: string
    }) => {
      if (eventSourceRef.current) {
        // Preserve in-progress response as a partial message before aborting
        // so it doesn't vanish from the UI when the user interrupts
        if (fullTextRef.current && !finishedRef.current) {
          processStoreEvent({
            type: 'done',
            state: 'interrupted',
            sessionKey: activeSessionKeyRef.current,
            transport: 'send-stream',
            message: {
              role: 'assistant',
              content: [
                ...(thinkingRef.current
                  ? [
                      {
                        type: 'thinking' as const,
                        thinking: thinkingRef.current,
                      },
                    ]
                  : []),
                { type: 'text' as const, text: fullTextRef.current },
              ],
              __streamingStatus: 'interrupted',
            } as any,
          })
        }
        eventSourceRef.current.abort()
      }

      const abortController = new AbortController()
      eventSourceRef.current = abortController
      finishedRef.current = false
      resetActiveStreamState(params.sessionKey)
      lifecyclePhaseRef.current = 'requesting'
      requestedSessionKeyRef.current = params.sessionKey

      // Bump the generation token so any chunks the previous stream had
      // already buffered but not yet dispatched (after our abort() call)
      // get rejected when they reach processEvent. The local capture is
      // what this run will compare against. See #297.
      streamGenerationRef.current += 1
      const myGeneration = streamGenerationRef.current
      const mySessionKey = params.sessionKey

      const messageId = `streaming-${Date.now()}`

      setState({
        isStreaming: true,
        streamingMessageId: messageId,
        streamingText: '',
        error: null,
      })

      try {
        const response = await fetch('/api/send-stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionKey: params.sessionKey,
            friendlyId: params.friendlyId,
            message: params.message,
            history: params.history,
            thinking: params.thinking,
            fastMode: params.fastMode,
            attachments: params.attachments,
            idempotencyKey: params.idempotencyKey ?? crypto.randomUUID(),
            model: params.model || undefined,
            locale:
              typeof window !== 'undefined'
                ? localStorage.getItem('hermes-workspace-locale') || 'en'
                : 'en',
          }),
          signal: abortController.signal,
        })

        if (!response.ok) {
          const errorText = await response.text()
          throw new Error(errorText || 'Stream request failed')
        }

        const resolvedHeaders = readResolvedSessionHeaders(response.headers, {
          sessionKey: params.sessionKey,
          friendlyId: params.friendlyId || params.sessionKey,
        })
        const resolvedSessionKey = resolvedHeaders.sessionKey
        const resolvedFriendlyId = resolvedHeaders.friendlyId
        if (resolvedSessionKey !== activeSessionKeyRef.current) {
          // Only promote a backend-returned session ID when the original
          // request was a bootstrap key ("new"/"main"). Concrete Workspace
          // sessions must never be overridden — that causes splits (#297).
          if (
            shouldResolveStreamSession({
              requestedSessionKey: params.sessionKey,
              currentSessionKey: activeSessionKeyRef.current,
              resolvedSessionKey,
            })
          ) {
            activeSessionKeyRef.current = resolvedSessionKey
            onSessionResolved?.({
              sessionKey: resolvedSessionKey,
              friendlyId: resolvedFriendlyId,
            })
          }
        }

        markAccepted()
        schedulePostAcceptanceTimeout('accepted')

        // HTTP 200 — message accepted by Hermes Agent. Clear optimistic "sending"
        // status so the Retry timer never fires. Hermes Agent does NOT echo
        // user messages via SSE, so this is the only confirmation we get.
        if (params.idempotencyKey && onMessageAccepted) {
          onMessageAccepted(
            activeSessionKeyRef.current,
            resolvedFriendlyId,
            params.idempotencyKey,
          )
        }

        const reader = response.body?.getReader()
        if (!reader) {
          throw new Error('No response body')
        }

        const decoder = new TextDecoder()
        let buffer = ''
        let shouldStopReading = false

        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- runtime safety
        while (true) {
          const { done, value } = await reader.read()
          if (done) break

          // Guard against stale streams writing into a newer session.
          // If startStreaming was called again with a different sessionKey,
          // streamGenerationRef has been bumped; this loop's reads are now
          // for an aborted/superseded stream and must not dispatch events.
          // See #297.
          if (
            !isCurrentStreamGeneration(
              streamGenerationRef.current,
              myGeneration,
            )
          ) {
            try {
              await reader.cancel()
            } catch {
              // Reader may already be closed; safe to ignore.
            }
            break
          }

          buffer += decoder.decode(value, { stream: true })
          const events = buffer.split('\n\n')
          buffer = events.pop() ?? ''

          for (const eventBlock of events) {
            if (!eventBlock.trim()) continue

            // Re-check between events as well — a single read() can yield a
            // batch of buffered events; if a new stream started mid-batch,
            // the rest of this batch must be dropped.
            if (
              !isCurrentStreamGeneration(
                streamGenerationRef.current,
                myGeneration,
              )
            )
              break

            const lines = eventBlock.split('\n')
            let currentEvent = ''
            let currentData = ''

            for (const line of lines) {
              if (line.startsWith('event: ')) {
                currentEvent = line.slice(7).trim()
              } else if (line.startsWith('data: ')) {
                currentData += line.slice(6)
              } else if (line.startsWith('data:')) {
                currentData += line.slice(5)
              }
            }

            if (isDoneSseData(currentData)) {
              finishStream()
              shouldStopReading = true
              break
            }

            if (!currentEvent || !currentData) continue
            try {
              processEvent(currentEvent, JSON.parse(currentData))
            } catch {
              // Ignore invalid SSE data.
            }
          }

          if (shouldStopReading) {
            try {
              await reader.cancel()
            } catch {
              // Reader may already be closed; safe to ignore.
            }
            break
          }
        }

        if (
          !isCurrentStreamGeneration(streamGenerationRef.current, myGeneration)
        ) {
          return
        }

        const closureOutcome = terminalStreamClosureOutcome(fullTextRef.current)
        if (closureOutcome.type === 'complete') {
          finishStream()
        } else {
          markFailed(closureOutcome.error)
        }
      } catch (err) {
        if ((err as Error).name === 'AbortError') {
          if (
            !isCurrentStreamGeneration(
              streamGenerationRef.current,
              myGeneration,
            )
          ) {
            return
          }
          eventSourceRef.current = null
          lifecyclePhaseRef.current = 'idle'
          clearTerminalVisualState()
          clearSendStreamRun()
          thinkingRef.current = ''
          stepUsageRef.current = {}
          setState((prev) => ({
            ...prev,
            ...terminalStreamingState({ reason: 'abort' }),
          }))
          onAbort?.()
          return
        }
        const errorMessage =
          err instanceof Error
            ? err.message
            : toDisplayText(err).trim() || 'Stream request failed'
        markFailed(errorMessage)
      }
    },
    [
      clearSendStreamRun,
      clearTerminalVisualState,
      finishStream,
      markAccepted,
      markFailed,
      onAbort,
      onMessageAccepted,
      onSessionResolved,
      processEvent,
      resetActiveStreamState,
      schedulePostAcceptanceTimeout,
    ],
  )

  const cancelStreaming = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.abort()
      eventSourceRef.current = null
    }
    finishedRef.current = true
    resetActiveStreamState()
  }, [resetActiveStreamState])

  const resetStreaming = useCallback(() => {
    cancelStreaming()
    setState(terminalStreamingState({ reason: 'abort' }))
  }, [cancelStreaming])

  return {
    ...state,
    startStreaming,
    cancelStreaming,
    resetStreaming,
  }
}
