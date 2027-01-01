import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { getImage } from './lib/assets'
import { subjectCorners } from './lib/geometry'
import { estimateHorizon } from './lib/perspective'
import { Renderer } from './lib/render'
import { useEditor } from './store'

if (import.meta.env.DEV) {
  // handy for debugging / profiling from the browser console
  Object.assign(window, { __studio: { Renderer, useEditor, estimateHorizon, getImage, subjectCorners } })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
