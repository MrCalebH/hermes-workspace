export const NOTES_SEEN_KEY = 'hermes-update-v2-release-notes-seen'

type NotesSeenStorage = {
  getItem: (key: string) => string | null
}

export function shouldOpenReleaseNotes(
  notes: { id?: string | null } | null,
  storage?: NotesSeenStorage,
): boolean {
  if (!notes?.id) return false
  try {
    const store =
      storage ?? (typeof localStorage === 'undefined' ? null : localStorage)
    if (!store) return false
    return store.getItem(NOTES_SEEN_KEY) !== notes.id
  } catch {
    return false
  }
}

export function nextVisibleReleaseNotesAfterStatusPoll<
  T extends { id?: string | null },
>(current: T | null, _stored: T | null): T | null {
  // `/api/update/status` keeps returning server-persisted pending release
  // notes until a backend cleanup happens. Treat that payload as update-center
  // data only; never use it as a modal trigger on page load/refresh.
  return current
}
