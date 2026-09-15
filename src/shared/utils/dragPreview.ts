import type React from 'react'

/**
 * 给 HTML5 拖拽设置一个缩放后的自定义预览图。
 * （这是合并 App.tsx（完整版）与 BoardComponents.tsx（简化版）后的权威实现。
 *  BoardComponents 版缺少了 drag-preview class 赋值，此处以 App.tsx 版本逻辑为准。）
 */
export function setScaledDragPreview(
  event: React.DragEvent<HTMLElement>,
  source: HTMLElement
): void {
  const rect = source.getBoundingClientRect()
  const preview = source.cloneNode(true) as HTMLElement
  const scale = 2 / 3
  const container = document.createElement('div')
  preview.classList.remove('dragging', 'drag-target')
  preview.classList.add('drag-preview')
  Object.assign(container.style, {
    position: 'fixed',
    left: '-10000px',
    top: '-10000px',
    width: `${rect.width * scale}px`,
    height: `${rect.height * scale}px`,
    margin: '0',
    overflow: 'hidden',
    pointerEvents: 'none'
  })
  Object.assign(preview.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    margin: '0',
    opacity: '1',
    transform: `scale(${scale})`,
    transformOrigin: 'top left',
    pointerEvents: 'none'
  })
  container.appendChild(preview)
  document.body.appendChild(container)
  event.dataTransfer.setDragImage(
    container,
    Math.max(0, Math.min(rect.width * scale, (event.clientX - rect.left) * scale)),
    Math.max(0, Math.min(rect.height * scale, (event.clientY - rect.top) * scale))
  )
  window.setTimeout(() => container.remove(), 0)
}
