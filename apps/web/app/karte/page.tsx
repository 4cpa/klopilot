'use client';

import dynamic from 'next/dynamic';
import { useState, useEffect, useCallback, useRef, useMemo, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'next/navigation';
import {
  toilets as toiletsApi,
  heatmap as heatmapApi,
  type Toilet,
  type HeatmapPoint,
  type ToiletCluster,
} from '@/lib/api';
import { useGeoLocation, useAuth } from '@/lib/hooks';
import { coarseLocationKm } from '@/lib/coarse-location';
import { CoarseLocationHint } from '@/components/ui/CoarseLocationHint';
import { AppBar } from '@/components/ui/AppBar';
import { FilterBar, DEFAULT_FILTERS, type MapFilters } from '@/components/map/FilterBar';
import { ProfileSidebar } from '@/components/ui/ProfileSidebar';
import { ToiletSheet } from '@/components/sheets/ToiletSheet';
import { RatingSheet } from '@/components/sheets/RatingSheet';
import { AddToiletSheet } from '@/components/sheets/AddToiletSheet';
import { LoginModal } from '@/components/auth/LoginModal';
import { ToiletListPanel } from '@/components/map/ToiletListPanel';
import type { MapStyleId, MapBounds } from '@/components/map/MapView';

const MapView = dynamic(() => import('@/components/map/MapView'), {
  ssr: false,
  loading: () => (
    <div
      className="absolute inset-0 flex items-center justify-center"
      style={{ background: 'var(--cream)' }}
    >
      <div className="animate-spin w-10 h-10 rounded-full border-2 border-[var(--brand-primary)] border-t-transparent" />
    </div>
  ),
});

const DEFAULT_LNG = parseFloat(process.env.NEXT_PUBLIC_DEFAULT_LNG ?? '8.539');
const DEFAULT_LAT = parseFloat(process.env.NEXT_PUBLIC_DEFAULT_LAT ?? '47.378');
const DEFAULT_ZOOM = parseFloat(process.env.NEXT_PUBLIC_DEFAULT_ZOOM ?? '13');

type Sheet = 'none' | 'detail' | 'rate' | 'add' | 'login';

// ── Inner Component (braucht useSearchParams → muss in Suspense) ───────────
function KarteInner() {
  const { t } = useTranslation();
  const searchParams = useSearchParams();
  const { pos, accuracy: geoAccuracy } = useGeoLocation();
  // Genauigkeit der letzten Ortung über den Standort-Button (hat Vorrang vor der Start-Ortung)
  const [buttonAccuracy, setButtonAccuracy] = useState<number | null>(null);
  const [coarseHintDismissed, setCoarseHintDismissed] = useState(false);
  const coarseKm = coarseLocationKm(buttonAccuracy ?? geoAccuracy);
  const { user } = useAuth();
  const [toiletList, setToiletList] = useState<Toilet[]>([]);
  // Serverseitig aggregierte Cluster (aktiv wenn Viewport zu dicht für Details)
  const [serverClusters, setServerClusters] = useState<ToiletCluster[]>([]);
  const [filters, setFilters] = useState<MapFilters>(DEFAULT_FILTERS);
  // Aktuelle Filter als Ref (für handleMoveEnd ohne stale closure)
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const [profileOpen, setProfileOpen] = useState(false);
  const [listViewOpen, setListViewOpen] = useState(false);
  // Deep-Link: ?t=<toiletId> direkt beim Init auflösen
  const deepLinkId = searchParams.get('t');
  const [activeSheet, setActiveSheet] = useState<Sheet>(deepLinkId ? 'detail' : 'none');
  const [selectedId, setSelectedId] = useState<string | null>(deepLinkId);
  const [flyTarget, setFlyTarget] = useState<[number, number] | null>(null);
  const [showHeatmap, setShowHeatmap] = useState(false);
  const [heatmapPoints, setHeatmapPoints] = useState<HeatmapPoint[]>([]);
  const [heatmapLoading, setHeatmapLoading] = useState(false);
  const [mapStyle, setMapStyle] = useState<MapStyleId>('satellite');
  const [mapBounds, setMapBounds] = useState<MapBounds | null>(null);
  // Kompass
  const [compassEnabled, setCompassEnabled] = useState(false);
  const [mapBearing, setMapBearing] = useState(0);
  // Marker-Drop-Modus: Koordinaten für neue Toilette per Karten-Klick
  const [pendingLocation, setPendingLocation] = useState<{ lng: number; lat: number } | null>(null);

  const mapCenter = useMemo<[number, number]>(() => pos ?? [DEFAULT_LNG, DEFAULT_LAT], [pos]);
  const initialized = useRef(false);
  const backgroundRef = useRef<HTMLDivElement>(null);

  // Karte + Chrome für Tastatur/Screenreader inert schalten, solange ein
  // modales Sheet offen ist (verhindert Tab-Durchwandern durch Hunderte
  // Marker im Hintergrund, siehe MapView-Marker-Fokusbarkeit).
  const anySheetOpen = activeSheet !== 'none' || profileOpen || listViewOpen;
  useEffect(() => {
    const el = backgroundRef.current as (HTMLDivElement & { inert?: boolean }) | null;
    if (el) el.inert = anySheetOpen;
  }, [anySheetOpen]);

  // ── Erstes Laden beim Init ────────────────────────────────────────────────
  useEffect(() => {
    const [lng, lat] = mapCenter;
    if (initialized.current) return;
    initialized.current = true;
    toiletsApi
      .nearby(lng, lat, 3000)
      .then(setToiletList)
      .catch(() => {});
  }, [mapCenter]);

  // ── Nachladen bei Karten-Bewegung (MoveEnd, debounced in MapView) ─────────
  // Bbox-Aggregation: dünn → Einzel-Toiletten (Client clustert), dicht →
  // serverseitige Cluster mit exakter Anzahl. Immer nur einer der beiden aktiv.
  // Der Kategorie-Filter wird serverseitig angewandt (damit auch Cluster-Counts
  // ihn berücksichtigen); die Boolean-Filter (gratis/barrierefrei/Dusche) wirken
  // nur im Detail-Modus über `visibleToilets`.
  const loadViewport = useCallback((bounds: MapBounds, categories: string[]) => {
    toiletsApi
      .viewport(bounds, categories.length ? categories : undefined)
      .then((res) => {
        if (res.mode === 'clusters') {
          setServerClusters(res.clusters);
          setToiletList([]);
        } else {
          setToiletList(res.toilets);
          setServerClusters([]);
        }
      })
      .catch(() => {});
  }, []);

  const handleMoveEnd = useCallback(
    (_center: [number, number], _radiusM: number, bounds: MapBounds) => {
      setMapBounds(bounds);
      loadViewport(bounds, [...filtersRef.current.categories]);
    },
    [loadViewport],
  );

  // Kategorie-Filter geändert → mit aktuellem Viewport neu laden (Counts/Cluster
  // serverseitig konsistent). Boolean-Filter brauchen keinen Refetch (Client).
  const categoryKey = [...filters.categories].sort().join(',');
  useEffect(() => {
    if (mapBounds) loadViewport(mapBounds, categoryKey ? categoryKey.split(',') : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoryKey]);

  // ── Karten-Klick: Standort für neue Toilette setzen / direkt hinzufügen ──
  const handleMapClick = useCallback(
    (lng: number, lat: number) => {
      // Im Detail/Rate/Login-Modus Klicks ignorieren
      if (activeSheet === 'detail' || activeSheet === 'rate' || activeSheet === 'login') return;
      // Nicht eingeloggt → Login-Modal öffnen statt AddSheet
      if (!user) {
        setActiveSheet('login');
        return;
      }
      setPendingLocation({ lng, lat });
      if (activeSheet !== 'add') setActiveSheet('add');
    },
    [activeSheet, user],
  );

  // Heatmap laden beim ersten Einschalten (mit aktuellem Viewport-Bbox)
  const handleHeatmapToggle = useCallback(async () => {
    const next = !showHeatmap;
    setShowHeatmap(next);
    if (next && heatmapPoints.length === 0) {
      setHeatmapLoading(true);
      try {
        // Fallback: ganzes sichtbares Gebiet oder Schweiz-Default
        const bbox = mapBounds ?? {
          minLng: 5.9,
          minLat: 45.8,
          maxLng: 10.5,
          maxLat: 47.9,
        };
        const { points } = await heatmapApi.get(bbox);
        setHeatmapPoints(points);
      } catch {
        /* silent */
      }
      setHeatmapLoading(false);
    }
  }, [showHeatmap, heatmapPoints.length, mapBounds]);

  // Filter
  const visibleToilets = useMemo(() => {
    return toiletList.filter((t) => {
      if (filters.free && (t.feeChf ?? 0) > 0) return false;
      // Barrierefrei: wheelchair ODER step_free ODER euro_key (Eurokey ist Behindertenausweis-System)
      if (
        filters.accessible &&
        !t.accessibility?.wheelchair &&
        !t.accessibility?.step_free &&
        !t.accessibility?.euro_key
      )
        return false;
      // Dusche vorhanden
      if (filters.shower && !t.accessibility?.shower) return false;
      if (filters.categories.size > 0 && !filters.categories.has(t.category)) return false;
      return true;
    });
  }, [toiletList, filters]);

  // Sheet-Handler
  const handleSelect = useCallback((id: string) => {
    setSelectedId(id);
    setActiveSheet('detail');
  }, []);

  const handleListSelect = useCallback(
    (id: string) => {
      setListViewOpen(false);
      handleSelect(id);
    },
    [handleSelect],
  );

  const handleClose = useCallback(() => {
    setActiveSheet('none');
    setSelectedId(null);
    setPendingLocation(null);
  }, []);

  const handleRate = useCallback((id: string) => {
    setSelectedId(id);
    setActiveSheet('rate');
  }, []);

  const reload = useCallback(() => {
    const [lng, lat] = mapCenter;
    toiletsApi
      .nearby(lng, lat, 3000)
      .then(setToiletList)
      .catch(() => {});
  }, [mapCenter]);

  const handleRatingSaved = useCallback(() => {
    reload();
    setActiveSheet('detail');
  }, [reload]);

  const handleCreated = useCallback(
    (id: string) => {
      reload();
      setPendingLocation(null);
      setSelectedId(id);
      setActiveSheet('detail');
    },
    [reload],
  );

  const handleSearchSelect = useCallback((toilet: Toilet) => {
    setFlyTarget([toilet.longitude, toilet.latitude]);
    setSelectedId(toilet.id);
    setActiveSheet('detail');
  }, []);

  const handleAddClick = useCallback(() => {
    if (!user) {
      setActiveSheet('login');
      return;
    }
    setPendingLocation(null); // zurücksetzen, damit alter Klick-Punkt weg ist
    setActiveSheet('add');
  }, [user]);

  const handleToiletDeleted = useCallback(() => {
    reload();
  }, [reload]);

  const handleBearingChange = useCallback((bearing: number) => {
    setMapBearing(bearing);
  }, []);

  const handleCompassToggle = useCallback(() => {
    if (compassEnabled) {
      setCompassEnabled(false);
      setMapBearing(0);
      return;
    }

    // iOS 13+: DeviceOrientationEvent.requestPermission() muss synchron
    // im User-Gesture-Handler aufgerufen werden (nicht in useEffect).
    type DOET = typeof DeviceOrientationEvent & {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    const DOE = DeviceOrientationEvent as DOET;
    if (typeof DOE.requestPermission === 'function') {
      DOE.requestPermission()
        .then((res) => {
          if (res === 'granted') setCompassEnabled(true);
        })
        .catch(() => {});
    } else {
      // Android / Desktop: kein explizites Permission-Request nötig
      setCompassEnabled(true);
    }
  }, [compassEnabled]);

  return (
    <main
      className="relative w-screen overflow-hidden"
      // füllt den KarteLayout-Wrapper, der bereits um --mvp-banner-h reduziert ist
      style={{ height: '100%' }}
    >
      <div ref={backgroundRef}>
        {/* Cursor-Hinweis im Marker-Drop-Modus */}
        {activeSheet === 'add' && !pendingLocation && (
          <div
            style={{
              position: 'absolute',
              top: 'max(72px, calc(env(safe-area-inset-top, 0px) + 72px))',
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 30,
              background: 'var(--brand-secondary)',
              color: 'var(--brand-deep)',
              padding: '8px 16px',
              borderRadius: 999,
              fontSize: 13,
              fontWeight: 700,
              boxShadow: '0 4px 16px rgba(0,0,0,0.15)',
              pointerEvents: 'none',
              whiteSpace: 'nowrap',
            }}
          >
            📍 {t('contribute.pick_on_map')}
          </div>
        )}

        <MapView
          toilets={visibleToilets}
          serverClusters={serverClusters}
          center={pos ?? undefined}
          flyTarget={flyTarget}
          zoom={DEFAULT_ZOOM}
          onSelect={handleSelect}
          onMoveEnd={handleMoveEnd}
          onMapClick={handleMapClick}
          showHeatmap={showHeatmap}
          heatmapPoints={heatmapPoints}
          mapStyle={mapStyle}
          compassEnabled={compassEnabled}
          onBearingChange={handleBearingChange}
          onUserLocation={setButtonAccuracy}
        />

        {/* Nur bei grober Ortung (Radius >= 5 km); bei genauer Ortung kein Hinweis */}
        {coarseKm !== null && !coarseHintDismissed && activeSheet !== 'add' && (
          <CoarseLocationHint km={coarseKm} onClose={() => setCoarseHintDismissed(true)} />
        )}

        <AppBar
          onLoginClick={() => setActiveSheet('login')}
          onAddClick={handleAddClick}
          onProfileClick={() => setProfileOpen(true)}
          onSearchSelect={handleSearchSelect}
          userLocation={pos ?? undefined}
        />

        <FilterBar
          filters={filters}
          onChange={setFilters}
          totalCount={toiletList.length}
          visibleCount={visibleToilets.length}
        />

        {/* Kartenstil-Wechsler + Heatmap + Kompass — gemeinsamer Container unten-links.
          zIndex 10: unter AppBar (20) damit HelpOverlay davor liegt. */}
        <div
          style={{
            position: 'absolute',
            bottom: 'max(56px, calc(env(safe-area-inset-bottom, 0px) + 48px))',
            insetInlineStart: 12,
            zIndex: 10,
            display: 'flex',
            gap: 8,
            alignItems: 'center',
          }}
        >
          {/* Listenansicht — Alternative zur Karte für Screenreader-/Tastatur-Nutzer:innen:
            Kartenmarker sind räumlich, nicht linear navigierbar; die Liste macht dieselben
            Toiletten als gewöhnliche Tab-Reihenfolge durchsuchbar. */}
          <button
            type="button"
            onClick={() => setListViewOpen(true)}
            aria-label="Toiletten als Liste anzeigen (Alternative zur Karte)"
            title="Listenansicht"
            style={{
              width: 42,
              height: 42,
              borderRadius: 12,
              border: '1.5px solid var(--line)',
              background: 'var(--paper)',
              color: 'var(--muted)',
              cursor: 'pointer',
              fontSize: 18,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 2px 12px rgba(15,23,42,0.12)',
              flexShrink: 0,
            }}
          >
            <span aria-hidden>📋</span>
          </button>

          {/* Kartenstil-Wechsler */}
          <div
            style={{
              display: 'flex',
              borderRadius: 12,
              overflow: 'hidden',
              border: '1.5px solid var(--line)',
              boxShadow: '0 2px 12px rgba(15,23,42,0.12)',
            }}
          >
            {(
              [
                { id: 'satellite', label: 'Satellit', icon: '🛰️' },
                { id: 'streets', label: 'Strassen', icon: '🗺️' },
                { id: 'outdoor', label: 'Outdoor', icon: '🌿' },
              ] as { id: MapStyleId; label: string; icon: string }[]
            ).map(({ id, label, icon }) => (
              <button
                key={id}
                type="button"
                title={label}
                aria-pressed={mapStyle === id}
                onClick={() => setMapStyle(id)}
                style={{
                  padding: '7px 10px',
                  background: mapStyle === id ? 'var(--btn-primary-bg)' : 'var(--paper)',
                  color: mapStyle === id ? '#fff' : 'var(--muted)',
                  border: 'none',
                  cursor: 'pointer',
                  fontSize: 13,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  transition: 'all 0.15s',
                  borderRight: id !== 'outdoor' ? '1px solid var(--line)' : 'none',
                }}
              >
                <span style={{ fontSize: 15 }}>{icon}</span>
                <span className="hidden sm:inline" style={{ fontSize: 12 }}>
                  {label}
                </span>
              </button>
            ))}
          </div>

          {/* Heatmap toggle */}
          <button
            type="button"
            onClick={handleHeatmapToggle}
            title={showHeatmap ? 'Heatmap ausblenden' : 'Heatmap einblenden'}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              padding: '8px 12px',
              borderRadius: 12,
              border: showHeatmap ? '1.5px solid var(--btn-primary-bg)' : '1.5px solid var(--line)',
              background: showHeatmap ? 'var(--btn-primary-bg)' : 'var(--paper)',
              color: showHeatmap ? '#fff' : 'var(--ink)',
              fontSize: 13,
              fontWeight: 700,
              cursor: 'pointer',
              boxShadow: '0 2px 12px rgba(15,23,42,0.12)',
              transition: 'all 0.18s',
              opacity: heatmapLoading ? 0.7 : 1,
              whiteSpace: 'nowrap',
            }}
          >
            {heatmapLoading ? (
              <span
                style={{
                  display: 'inline-block',
                  width: 16,
                  height: 16,
                  borderRadius: '50%',
                  border: '2px solid currentColor',
                  borderTopColor: 'transparent',
                  animation: 'spin 0.7s linear infinite',
                }}
              />
            ) : (
              '🔥'
            )}
            Heatmap
            <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
          </button>

          {/* Kompass-Toggle */}
          <button
            type="button"
            onClick={handleCompassToggle}
            title={
              compassEnabled
                ? `Kompass deaktivieren (Bearing: ${Math.round(mapBearing)}°)`
                : 'Kompass aktivieren — Karte rotieren'
            }
            aria-pressed={compassEnabled}
            style={{
              width: 42,
              height: 42,
              borderRadius: 12,
              border: compassEnabled
                ? '1.5px solid var(--brand-primary)'
                : '1.5px solid var(--line)',
              background: compassEnabled ? 'var(--paper)' : 'var(--paper)',
              color: compassEnabled ? 'var(--score-primary-text)' : 'var(--muted)',
              cursor: 'pointer',
              boxShadow: compassEnabled
                ? '0 2px 12px rgba(255,107,53,0.22)'
                : '0 2px 12px rgba(15,23,42,0.12)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 1,
              transition: 'all 0.18s',
              padding: 0,
              flexShrink: 0,
            }}
          >
            {/* SVG-Kompassnadel — dreht sich mit dem Bearing */}
            <svg
              width="22"
              height="22"
              viewBox="0 0 22 22"
              style={{
                transform: `rotate(${-mapBearing}deg)`,
                transition: 'transform 0.1s linear',
                display: 'block',
              }}
              aria-hidden
            >
              {/* Nord-Pfeilspitze (rot wenn aktiv, grau wenn inaktiv) */}
              <polygon
                points="11,2 13.5,11 11,9 8.5,11"
                fill={compassEnabled ? '#EF476F' : '#9AA4B2'}
              />
              {/* Süd-Pfeilspitze */}
              <polygon
                points="11,20 13.5,11 11,13 8.5,11"
                fill={compassEnabled ? '#9AA4B2' : '#C8CDD5'}
              />
              {/* Mittelpunkt */}
              <circle cx="11" cy="11" r="2" fill={compassEnabled ? 'var(--ink)' : '#9AA4B2'} />
            </svg>
            {/* N-Label */}
            <span
              style={{
                fontSize: 9,
                fontWeight: 800,
                lineHeight: 1,
                letterSpacing: '0.03em',
                color: compassEnabled ? '#EF476F' : '#9AA4B2',
                fontFamily: 'Inter, sans-serif',
              }}
            >
              N
            </span>
          </button>
        </div>
      </div>

      {listViewOpen && (
        <ToiletListPanel
          toilets={visibleToilets}
          onSelect={handleListSelect}
          onClose={() => setListViewOpen(false)}
        />
      )}

      {/* Sheets */}
      {activeSheet === 'detail' && (
        <ToiletSheet
          toiletId={selectedId}
          onClose={handleClose}
          onRate={handleRate}
          onDeleted={handleToiletDeleted}
        />
      )}
      {activeSheet === 'rate' && selectedId && (
        <RatingSheet
          toiletId={selectedId}
          onClose={() => setActiveSheet('detail')}
          onSaved={handleRatingSaved}
        />
      )}
      {activeSheet === 'add' && (
        <AddToiletSheet
          defaultLng={pendingLocation?.lng ?? mapCenter[0]}
          defaultLat={pendingLocation?.lat ?? mapCenter[1]}
          pickedFromMap={pendingLocation !== null}
          onClose={handleClose}
          onCreated={handleCreated}
        />
      )}
      {activeSheet === 'login' && <LoginModal onClose={handleClose} />}

      <ProfileSidebar
        open={profileOpen}
        onClose={() => setProfileOpen(false)}
        onToiletSelect={(id) => {
          handleSelect(id);
        }}
        onLoginClick={() => {
          setProfileOpen(false);
          setActiveSheet('login');
        }}
      />
    </main>
  );
}

// Suspense-Wrapper wegen useSearchParams
export default function KartePage() {
  return (
    <Suspense
      fallback={
        <div
          className="absolute inset-0 flex items-center justify-center"
          style={{ background: 'var(--cream)', height: '100dvh' }}
        >
          <div className="animate-spin w-10 h-10 rounded-full border-2 border-[var(--brand-primary)] border-t-transparent" />
        </div>
      }
    >
      <KarteInner />
    </Suspense>
  );
}
