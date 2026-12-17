import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// Cuando se publica una versión nueva, una pestaña que quedó abierta con la vieja busca partes del
// sistema que ya no existen (por ejemplo al iniciar sesión) y quedaba en blanco. En ese caso se
// recarga sola y trae la versión nueva (una vez cada 30 segundos como mucho, para no quedar en bucle).
window.addEventListener('vite:preloadError', (event) => {
  const key = 'ferregrup_reload_at'
  const last = Number(sessionStorage.getItem(key) || 0)
  if (Date.now() - last < 30_000) return
  sessionStorage.setItem(key, String(Date.now()))
  event.preventDefault()
  window.location.reload()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
