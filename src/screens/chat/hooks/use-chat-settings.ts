import { useCallback, useState } from 'react'

import { readError, toDisplayText } from '../utils'
import type { PathsPayload } from '../types'
import { writeTextToClipboard } from '@/lib/clipboard'

export function useChatSettings() {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsSection, setSettingsSection] = useState<
    'claude' | 'appearance'
  >('claude')
  const [pathsLoading, setPathsLoading] = useState(false)
  const [pathsError, setPathsError] = useState<string | null>(null)
  const [paths, setPaths] = useState<PathsPayload | null>(null)

  const openSettings = useCallback(async () => {
    setSettingsOpen(true)
    setPathsError(null)

    if (pathsLoading || paths) return

    setPathsLoading(true)
    try {
      const res = await fetch('/api/paths')
      if (!res.ok) throw new Error(await readError(res))
      const data = (await res.json()) as {
        agentId?: string
        stateDir?: string
        sessionsDir?: string
        storePath?: string
      }
      setPaths({
        agentId: toDisplayText(data.agentId).trim() || 'main',
        stateDir: toDisplayText(data.stateDir).trim(),
        sessionsDir: toDisplayText(data.sessionsDir).trim(),
        storePath: toDisplayText(data.storePath).trim(),
      })
    } catch (err) {
      setPathsError(
        err instanceof Error
          ? err.message
          : toDisplayText(err).trim() || 'Failed to load settings paths',
      )
    } finally {
      setPathsLoading(false)
    }
  }, [paths, pathsLoading])

  const handleOpenSettings = useCallback(
    (section: 'claude' | 'appearance' = 'claude') => {
      setSettingsSection(section)
      void openSettings()
    },
    [openSettings],
  )

  const closeSettings = useCallback(() => {
    setSettingsOpen(false)
  }, [])

  const copySessionsDir = useCallback(() => {
    if (!paths?.sessionsDir) return
    try {
      void writeTextToClipboard(paths.sessionsDir)
    } catch {
      // ignore
    }
  }, [paths])

  const copyStorePath = useCallback(() => {
    if (!paths?.storePath) return
    try {
      void writeTextToClipboard(paths.storePath)
    } catch {
      // ignore
    }
  }, [paths])

  return {
    settingsOpen,
    settingsSection,
    setSettingsOpen,
    setSettingsSection,
    pathsLoading,
    pathsError,
    paths,
    handleOpenSettings,
    closeSettings,
    copySessionsDir,
    copyStorePath,
  }
}
