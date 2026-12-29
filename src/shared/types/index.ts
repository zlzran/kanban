export * from './card'
export * from './board'
export * from './project'
export * from './tag'
export * from './theme'
export * from './shortcut'
export * from './display'
export * from './app'
export * from './search'
export * from './sync'
export * from './note'
export * from './noteBlock'
export * from './habit'
export * from './reminder'

import type { CardTag } from './tag'
/**
 * 通用类型别名：各个 feature 组件文件统一使用 `Tag` 作为标签类型名称，
 * 与共享类型 `CardTag` 等价，仅为命名便利提供的兼容性别名。
 */
export type Tag = CardTag
