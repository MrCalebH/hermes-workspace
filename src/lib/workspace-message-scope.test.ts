import { describe, expect, it } from 'vitest'

import { buildWorkspaceScopedTextMessage, stripWorkspaceDirective } from './workspace-message-scope'

describe('buildWorkspaceScopedTextMessage', () => {
  it('appends an explicit active workspace directive after plain text chat messages so session previews start with the user text', () => {
    expect(
      buildWorkspaceScopedTextMessage('Run the tests', {
        path: '/Users/eric/projects/hermes-workspace',
        folderName: 'hermes-workspace',
        isValid: true,
      }),
    ).toBe(
      'Run the tests\n\n<workspace_context active="true" name="hermes-workspace" path="/Users/eric/projects/hermes-workspace" />',
    )
  })

  it('does not duplicate the directive if the message is retried', () => {
    const scoped = buildWorkspaceScopedTextMessage('Run the tests', {
      path: '/Users/eric/work',
      folderName: 'work',
      isValid: true,
    })
    expect(
      buildWorkspaceScopedTextMessage(scoped, {
        path: '/Users/eric/other',
        folderName: 'other',
        isValid: true,
      }),
    ).toBe(scoped)
  })

  it('leaves messages unchanged when no valid workspace exists', () => {
    expect(
      buildWorkspaceScopedTextMessage('hello', {
        path: '',
        folderName: '',
        isValid: false,
      }),
    ).toBe('hello')
  })

  it('strips the internal directive before messages are rendered back to users', () => {
    expect(
      stripWorkspaceDirective(
        '<workspace_context active="true" name="Home" path="/Users/calebhodges/workspace" />\n\nOk testing',
      ),
    ).toBe('Ok testing')
  })

  it('strips a trailing internal directive before messages are rendered back to users', () => {
    expect(
      stripWorkspaceDirective(
        'Ok testing\n\n<workspace_context active="true" name="Home" path="/Users/calebhodges/workspace" />',
      ),
    ).toBe('Ok testing')
  })

  it('strips a truncated trailing directive from compact backend previews', () => {
    expect(
      stripWorkspaceDirective(
        'What is Cara? <workspace_context active="true" name="Home" ...',
      ),
    ).toBe('What is Cara?')
  })

  it('strips truncated workspace directives from backend session previews', () => {
    expect(
      stripWorkspaceDirective(
        '<workspace_context active="true" name="Home" path="/Users/ca...',
      ),
    ).toBe('')
  })
})
