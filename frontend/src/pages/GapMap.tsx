import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { GeoJSON, MapContainer, Polygon, TileLayer, useMap } from 'react-leaflet'
import type { Feature, FeatureCollection, Geometry } from 'geojson'
import { latLngBounds, type LatLngBounds, type LatLngTuple, type Layer, type PathOptions } from 'leaflet'
import type { Band, Ward } from '../lib/api'
import { useApi } from '../lib/hooks'
import { nf } from '../lib/format'
import { BandChip, DemoNote, ErrorBox, Loading, Shell, Stat } from '../components/ui'

export const BAND_COLOR: Record<Band, string> = { red: '#D63A2C', amber: '#EC8B0F', green: '#138A56' }
/** Fallback view (Nnewi) if the wards have no shapes. */
const NNEWI = latLngBounds([5.9, 6.83], [6.06, 7.05])

/**
 * Fits the map to the pilot wards once (not on every 60 s refresh, so a user's pan is kept),
 * then keeps it there: it can't be dragged away or zoomed out past the pilot area.
 */
function FitPilot({ bounds }: { bounds: LatLngBounds }) {
  const map = useMap()
  const done = useRef(false)
  useEffect(() => {
    if (done.current) return
    done.current = true
    map.fitBounds(bounds, { padding: [12, 12] })
    map.setMaxBounds(bounds.pad(0.25))
    map.setMinZoom(Math.max(map.getZoom() - 1, 9))
  }, [map, bounds])
  return null
}

/** Everything outside the pilot area is faded, with a dashed edge around it. */
function PilotMask({ bounds }: { bounds: LatLngBounds }) {
  const b = bounds.pad(0.04)
  const world: LatLngTuple[] = [[-85, -180], [-85, 180], [85, 180], [85, -180]]
  const hole: LatLngTuple[] = [[b.getSouth(), b.getWest()], [b.getNorth(), b.getWest()], [b.getNorth(), b.getEast()], [b.getSouth(), b.getEast()]]
  return <Polygon positions={[world, hole]} interactive={false}
    pathOptions={{ fillColor: '#F5F1E8', fillOpacity: 0.72, color: '#2E22A3', weight: 1.5, opacity: 0.7, dashArray: '6 6' }} />
}

interface Summary { state: string; lga: string; wards: number; red: number; amber: number; green: number; registered: number; pvc: number; pvcCoveragePct: number }

export default function GapMap() {
  const geo = useApi<FeatureCollection<Geometry, Ward>>('/v1/gapmap/wards.geojson', { pollMs: 60000 })
  const summary = useApi<Summary[]>('/v1/gapmap/summary')
  const [showRisk, setShowRisk] = useState(true)
  const [sel, setSel] = useState<Ward | null>(null)
  const nav = useNavigate()

  const wards = useMemo(() => (geo.data?.features ?? []).map((f) => f.properties).sort((a, b) => a.readinessScore - b.readinessScore), [geo.data])
  // the pilot area: the box around every ward shape (GeoJSON is [lng, lat])
  const bounds = useMemo(() => {
    const pts = (geo.data?.features ?? []).flatMap((f) => (f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : []))
    return pts.length ? latLngBounds(pts.map(([lng, lat]) => [lat, lng] as LatLngTuple)) : NNEWI
  }, [geo.data])

  const style = (f?: Feature<Geometry, Ward>): PathOptions => {
    const w = f!.properties
    return {
      fillColor: BAND_COLOR[w.readinessBand], fillOpacity: sel?.code === w.code ? 0.75 : 0.5,
      color: showRisk ? BAND_COLOR[w.riskBand] : '#17142E', weight: showRisk ? (w.riskBand === 'red' ? 4 : w.riskBand === 'amber' ? 2.5 : 1) : 1,
      dashArray: showRisk && w.riskBand !== 'green' ? '6 4' : undefined,
    }
  }
  const onEach = (f: Feature<Geometry, Ward>, layer: Layer) => {
    const w = f.properties
    layer.bindTooltip(`<strong>${w.name}</strong><br/>Readiness ${w.readinessScore} · PVC ${w.pvcCoveragePct}%<br/>Risk ${w.riskScore}`, { sticky: true })
    layer.on('click', () => setSel(w))
  }

  const tot = summary.data?.reduce((a, s) => ({ wards: a.wards + s.wards, red: a.red + s.red, registered: a.registered + s.registered, pvc: a.pvc + s.pvc }), { wards: 0, red: 0, registered: 0, pvc: 0 })

  return (
    <Shell title="Gap Map">
      <h1 className="h2">Where voters are not ready yet</h1>
      <p className="muted">Fill colour is <strong>readiness</strong> (PVC coverage, relocated units, past turnout). The border is the <strong>election-day risk</strong> forecast.</p>
      {tot ? (
        <div className="stats">
          <Stat label="Wards" value={tot.wards} />
          <Stat label="Red wards" value={tot.red} />
          <Stat label="PVC coverage" value={`${Math.round((tot.pvc / tot.registered) * 100)}%`} hint={`${nf(tot.pvc)} of ${nf(tot.registered)}`} />
        </div>
      ) : null}

      <div className="map-wrap">
        {geo.loading && !geo.data ? <Loading what="Loading map" /> : geo.error && !geo.data ? <ErrorBox error={geo.error} retry={() => geo.reload()} /> : (
          <MapContainer bounds={bounds} maxBoundsViscosity={1} scrollWheelZoom={false} className="map">
            <TileLayer attribution='&copy; OpenStreetMap contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
            <FitPilot bounds={bounds} />
            <PilotMask bounds={bounds} />
            <GeoJSON key={`${showRisk}-${sel?.code}-${geo.data?.features.length}`} data={geo.data!} style={style} onEachFeature={onEach} />
          </MapContainer>
        )}
        <div className="legend">
          <span><i style={{ background: BAND_COLOR.red }} /> Not ready</span>
          <span><i style={{ background: BAND_COLOR.amber }} /> Getting there</span>
          <span><i style={{ background: BAND_COLOR.green }} /> Ready</span>
          <label className="check small"><input type="checkbox" checked={showRisk} onChange={(e) => setShowRisk(e.target.checked)} /> Risk border</label>
        </div>
      </div>

      {sel ? (
        <section className="card selected">
          <div className="row-between">
            <div><div className="eyebrow">{sel.lga} · {sel.code}</div><h2 className="h3">{sel.name}</h2></div>
            <BandChip band={sel.readinessBand} />
          </div>
          <div className="stats">
            <Stat label="Readiness" value={sel.readinessScore} />
            <Stat label="PVC coverage" value={`${sel.pvcCoveragePct}%`} />
            <Stat label="Polling units" value={sel.unitCount} hint={sel.relocatedUnitCount ? `${sel.relocatedUnitCount} moved` : undefined} />
          </div>
          <div className="row-gap"><BandChip band={sel.riskBand} kind="risk" /> <button className="btn btn-primary btn-sm" onClick={() => nav(`/ward/${sel.code}`)}>Open ward</button></div>
        </section>
      ) : null}

      <section className="card">
        <h3 className="h3">Least ready first</h3>
        <ul className="list ward-list">
          {wards.slice(0, 12).map((w) => (
            <li key={w.code}>
              <Link to={`/ward/${w.code}`}>{w.name} <span className="muted small">{w.lga}</span></Link>
              <span className="row-gap"><span className="muted small">PVC {w.pvcCoveragePct}%</span><BandChip band={w.readinessBand} label={String(w.readinessScore)} /></span>
            </li>
          ))}
        </ul>
      </section>
      <DemoNote>Pilot area: Nnewi South and Nnewi North, Anambra. Ward and unit names and codes are real INEC data. Ward figures (registered voters, PVC, turnout) are illustrative demo numbers, not official statistics. Ward shapes are approximate.</DemoNote>
    </Shell>
  )
}
