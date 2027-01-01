import { Component, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { LegalWelcome } from './pages/LegalWelcome'
import { QuickInboxWindow } from './pages/QuickInboxWindow'
import { localize } from './contexts/LanguageContext'
import './styles/index.css'

interface ErrorBoundaryProps {
  children: ReactNode
}
interface ErrorBoundaryState {
  error: Error | null
}

// Catch any render-time exception so the page does not silently blank. The
// original bug surfaced as a fully white window with no console hook, making
// root cause hard to find from the renderer.
class RootErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }
  static getDerivedStateFromError(error: Error): ErrorBoundaryState { return { error } }
  componentDidCatch(error: Error, info: { componentStack?: string }): void {
    console.error('[renderer] uncaught render error', error, info)
  }
  render(): ReactNode {
    if (this.state.error) {
      const message = this.state.error.message || String(this.state.error)
      return (
        <div style={{
          minHeight: '100vh', display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', gap: 16,
          padding: '32px', color: '#253c38', background: '#f3f3f2',
          fontFamily: 'system-ui, -apple-system, sans-serif'
        }}>
          <div style={{ fontSize: 20, fontWeight: 600 }}>{localize('移山看板渲染时出现错误', 'Yishan Kanban hit a render error')}</div>
          <pre style={{
            maxWidth: 720, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            padding: 16, borderRadius: 8, background: '#fff', border: '1px solid #d8dad8',
            fontSize: 13, lineHeight: 1.5
          }}>{message}</pre>
          <button
            type="button"
            style={{ padding: '6px 14px', border: '1px solid #168f83', background: '#168f83', color: '#fff', borderRadius: 6, cursor: 'pointer' }}
            onClick={() => { window.location.href = window.location.href }}
          >
            {localize('重新加载', 'Reload')}
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

const rootNode = document.getElementById('root')!
const root = createRoot(rootNode)
const mode = new URLSearchParams(window.location.search).get('mode')
root.render(
  <StrictMode>
    <RootErrorBoundary>
      {mode === 'legal' ? <LegalWelcome /> : mode === 'quick-inbox' ? <QuickInboxWindow /> : <App />}
    </RootErrorBoundary>
  </StrictMode>
)
