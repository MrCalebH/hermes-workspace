import { describe, expect, it } from 'vitest'

import { nextVisibleReleaseNotesAfterStatusPoll } from './update-center-notifier-state'

const notes = {
  id: 'agent:old:new',
  sections: [],
  updatedAt: 0,
}

describe('nextVisibleReleaseNotesAfterStatusPoll', () => {
  it('does not auto-open stale pending release notes returned by the status poll on refresh', () => {
    expect(nextVisibleReleaseNotesAfterStatusPoll(null, notes)).toBeNull()
  })

  it('preserves a modal that is already open', () => {
    expect(nextVisibleReleaseNotesAfterStatusPoll(notes, notes)).toBe(notes)
  })
})
