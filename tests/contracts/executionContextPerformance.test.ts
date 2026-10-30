import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import type { BoardState, CardExecutionContext } from '../../src/shared/types'
import * as cardModel from '../../src/shared/utils/cardModel'
import * as executionPresentation from '../../src/shared/utils/executionPresentation'
import { cardFixture } from './cardFixture'

test('exact execution evaluation never traverses unrelated resident cards', () => {
  // Load the actual renderer domain function without a React/DOM runtime.
  const code = ts.transpileModule(readFileSync('src/renderer/src/domain/cardLifecycle.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const exports: Record<string, (...args: any[]) => any> = {}
  new Function('require', 'exports', code)((name: string) => {
    if (name.endsWith('/cardModel')) return cardModel
    if (name.endsWith('/executionPresentation')) return executionPresentation
    if (name.endsWith('/LanguageContext')) return {
      localize: (zh: string) => zh,
      localizeGeneratedName: (name: string) => name,
      formatLocalized: (zh: string, _en: string, values: Record<string, string>) => zh.replace(/\{(\w+)\}/g, (_match, key) => values[key])
    }
    throw new Error(`Unexpected import: ${name}`)
  }, exports)
  const card = cardFixture()
  const context = {
    board: { id: card.boardId, executionMode: 'parallel', cards: [card] },
    unfinishedDependencies: [{ id: 'dependency', title: 'Dependency' }]
  } as unknown as CardExecutionContext
  const state = { boards: [{ id: 'unrelated', get cards() { throw new Error('Whole-workspace scan') } }] } as unknown as BoardState
  const first = exports.cardStartBlockersFromExecutionContext(state, context, card.id, 1)
  const second = exports.cardStartBlockersFromExecutionContext(state, context, card.id, 1)
  assert.equal(first.length, 1)
  assert.equal(second.length, 1)
  assert.equal(first[0].cardId, 'dependency')
})
