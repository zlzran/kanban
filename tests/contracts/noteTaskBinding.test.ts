import assert from 'node:assert/strict'
import test from 'node:test'
import { isNoteGeneratedTaskOwnedByBlock } from '../../src/shared/utils/noteTaskBinding'
import { cardFixture } from './cardFixture'

test('only the exact task generated from a removed note block can be deleted with it', () => {
  const generatedTask = cardFixture({
    id: 'task-1',
    kind: 'task',
    cardType: 'task',
    sourceNoteId: 'note-1',
    sourceNoteBlockId: 'block-1',
    sourceNoteMissing: false
  })

  assert.equal(isNoteGeneratedTaskOwnedByBlock(generatedTask, 'note-1', 'block-1', 'task-1'), true)
  assert.equal(isNoteGeneratedTaskOwnedByBlock(generatedTask, 'note-2', 'block-1', 'task-1'), false)
  assert.equal(isNoteGeneratedTaskOwnedByBlock(generatedTask, 'note-1', 'block-2', 'task-1'), false)
})

test('a note self-reference or a manually bound task is never a deletion target', () => {
  const note = cardFixture({
    id: 'note-1',
    kind: 'note',
    cardType: 'note',
    contentMode: 'note',
    sourceNoteId: 'note-1',
    sourceNoteBlockId: 'block-1'
  })
  const manuallyBoundTask = cardFixture({
    id: 'task-1',
    kind: 'task',
    cardType: 'task',
    sourceNoteId: null,
    sourceNoteBlockId: null
  })

  assert.equal(isNoteGeneratedTaskOwnedByBlock(note, 'note-1', 'block-1', 'note-1'), false)
  assert.equal(isNoteGeneratedTaskOwnedByBlock(manuallyBoundTask, 'note-1', 'block-1', 'task-1'), false)
})
