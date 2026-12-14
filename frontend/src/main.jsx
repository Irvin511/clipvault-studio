import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'

if (typeof window !== 'undefined' && window.screen?.orientation?.unlock) {
  try {
    window.screen.orientation.unlock()
  } catch {
    // ignore if browser disallows unlocking outside fullscreen
  }
}

if ('serviceWorker' in navigator) {
  let swReloading = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (swReloading) return
    swReloading = true
    window.location.reload()
  })
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        reg.update().catch(() => {})
      })
      .catch(() => {
        // Service worker registration failure should not block app usage
      })
  })
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>
)
