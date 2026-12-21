import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/index.css'
import '@fontsource-variable/manrope/index.css'
import 'maplibre-gl/dist/maplibre-gl.css'
import './gl'
import './style.css'
import App from './App'

createRoot(document.getElementById('root')!).render(<App />)
