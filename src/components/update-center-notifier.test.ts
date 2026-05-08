import { describe, expect, it } from 'vitest'

import { shouldOpenReleaseNotes } from './update-center-notifier-state'

const notes = {
  id: 'workspace:old:new',
  sections: [],
  updatedAt: 0,
}

describe('shouldOpenReleaseNotes', () => {
  it('does not reopen release notes when the current notes id is already marked seen', () => {
    expect(
      shouldOpenReleaseNotes(notes, {
        getItem: () => notes.id,
      }),
    ).toBe(false)
  })

  it('opens release notes when the current notes id has not been seen', () => {
    expect(
      shouldOpenReleaseNotes(notes, {
        getItem: () => null,
      }),
    ).toBe(true)
  })
})
