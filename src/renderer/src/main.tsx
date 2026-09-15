import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { QuickInboxWindow } from './pages/QuickInboxWindow'
import './styles/index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {new URLSearchParams(window.location.search).get('mode') === 'quick-inbox' ? <QuickInboxWindow /> : <App />}
  </StrictMode>
)
