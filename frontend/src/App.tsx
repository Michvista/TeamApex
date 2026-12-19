import { lazy, Suspense } from 'react'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { Loading } from './components/ui'
import Home from './pages/Home'
import Reporter from './pages/Reporter'
import Buddy from './pages/Buddy'
import Staff from './pages/Staff'
import UnitPage from './pages/UnitPage'
import WardPage from './pages/WardPage'
import Guide from './pages/Guide'
import Listen from './pages/Listen'

// Leaflet is the heaviest dependency: load it only on the map
const GapMap = lazy(() => import('./pages/GapMap'))

export default function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/map" element={<GapMap />} />
          <Route path="/ward/:code" element={<WardPage />} />
          <Route path="/unit/:code" element={<UnitPage />} />
          <Route path="/buddy" element={<Buddy />} />
          <Route path="/reporter" element={<Reporter />} />
          <Route path="/staff" element={<Staff />} />
          <Route path="/guide" element={<Guide />} />
          <Route path="/listen" element={<Listen />} />
          <Route path="*" element={<Home />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  )
}
