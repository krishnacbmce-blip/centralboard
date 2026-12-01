import { useEffect, useState } from 'react';
import { APIProvider, AdvancedMarker, Map as GoogleMap, Pin } from '@vis.gl/react-google-maps';
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  MapPin,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import {
  captureCurrentBrowserGps,
  fetchMapsApiKey,
  verifyGeofenceWithServer,
} from '../lib/geofence';

interface GpsVerificationPanelProps {
  mode: 'director_initial' | 'director_geofence' | 'admin_review';
  centreName: string;
  centreCode: string;
  gpsStatus: string;
  approvedGps: { lat: number; lng: number; accuracy: number; capturedAt: string } | null;
  pendingGps: { lat: number; lng: number; accuracy: number; capturedAt: string; adminNote?: string } | null;
  radiusMeters: number;
  maxAccuracyMeters: number;
  accentColor: string;
  onInitialGpsSubmit?: (coords: {
    lat: number;
    lng: number;
    accuracy: number;
    suspiciousFlags: string[];
  }) => Promise<void>;
  onGeofenceVerified?: (result: {
    lat: number;
    lng: number;
    accuracy: number;
    distanceMeters: number;
    withinRadius: boolean;
    checkedAt: string;
    suspiciousFlags: string[];
  }) => void;
}

export function GpsVerificationPanel({
  mode,
  centreName,
  centreCode,
  gpsStatus,
  approvedGps,
  pendingGps,
  radiusMeters,
  maxAccuracyMeters,
  accentColor,
  onInitialGpsSubmit,
  onGeofenceVerified,
}: GpsVerificationPanelProps) {
  const [mapsKey, setMapsKey] = useState<string>('');
  const [quotaBlocked, setQuotaBlocked] = useState<boolean>(() =>
    Boolean((window as unknown as { __gmpQuotaTriggered?: boolean }).__gmpQuotaTriggered)
  );
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [liveCapture, setLiveCapture] = useState<{
    lat: number;
    lng: number;
    accuracy: number;
    distanceMeters: number;
    withinRadius: boolean;
    suspiciousFlags: string[];
    capturedAt: string;
  } | null>(null);

  useEffect(() => {
    void fetchMapsApiKey().then((k) => setMapsKey(k));
    const onQuota = () => setQuotaBlocked(true);
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuota);
  }, []);

  const handleCaptureAndCheck = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const point = await captureCurrentBrowserGps();
      const verified = await verifyGeofenceWithServer({
        targetLat: approvedGps?.lat,
        targetLng: approvedGps?.lng,
        currentLat: point.lat,
        currentLng: point.lng,
        accuracyMeters: point.accuracy,
        maxRadiusMeters: radiusMeters,
        maxAccuracyMeters,
      });

      const payload = {
        lat: point.lat,
        lng: point.lng,
        accuracy: point.accuracy,
        distanceMeters: verified.distanceMeters,
        withinRadius: verified.withinRadius,
        suspiciousFlags: verified.suspiciousFlags || [],
        capturedAt: verified.verifiedAt,
      };
      setLiveCapture(payload);

      if (mode === 'director_geofence' && onGeofenceVerified) {
        onGeofenceVerified({
          lat: payload.lat,
          lng: payload.lng,
          accuracy: payload.accuracy,
          distanceMeters: payload.distanceMeters,
          withinRadius: payload.withinRadius,
          checkedAt: payload.capturedAt,
          suspiciousFlags: payload.suspiciousFlags,
        });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to capture live GPS.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitInitial = async () => {
    if (!liveCapture || !onInitialGpsSubmit) return;
    setBusy(true);
    try {
      await onInitialGpsSubmit({
        lat: liveCapture.lat,
        lng: liveCapture.lng,
        accuracy: liveCapture.accuracy,
        suspiciousFlags: liveCapture.suspiciousFlags,
      });
    } finally {
      setBusy(false);
    }
  };

  const mapTarget =
    liveCapture
      ? { lat: liveCapture.lat, lng: liveCapture.lng }
      : approvedGps
      ? { lat: approvedGps.lat, lng: approvedGps.lng }
      : pendingGps
      ? { lat: pendingGps.lat, lng: pendingGps.lng }
      : null;

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Compass className="w-4 h-4" style={{ color: accentColor }} />
            {mode === 'director_initial'
              ? 'Initial Centre GPS Registration'
              : mode === 'director_geofence'
              ? 'Live Premises Geofence Check'
              : 'Centre GPS Coordinates Map Preview'}
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            {centreName} ({centreCode}) — Authorized geofence radius: {radiusMeters}m
          </p>
        </div>

        <span
          className={`text-xs font-bold px-2.5 py-1 rounded border ${
            gpsStatus === 'APPROVED'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : gpsStatus === 'PENDING_VERIFICATION'
              ? 'bg-amber-50 border-amber-200 text-amber-800'
              : gpsStatus === 'REJECTED'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-slate-100 border-slate-200 text-slate-700'
          }`}
        >
          GPS Status: {gpsStatus}
        </span>
      </div>

      {errorMsg && (
        <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2.5 text-xs text-red-900 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Existing GPS Status Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
        <div className="border border-slate-200 rounded-lg p-3 bg-slate-50 space-y-1">
          <div className="font-semibold text-slate-700">Approved Origin Coordinates</div>
          {approvedGps ? (
            <>
              <div className="font-mono text-slate-900">
                {approvedGps.lat}, {approvedGps.lng}
              </div>
              <div className="text-slate-500">
                Accuracy: {approvedGps.accuracy}m | Radius Limit: {radiusMeters}m
              </div>
            </>
          ) : (
            <div className="text-slate-500">Not approved yet by Organization Admin.</div>
          )}
        </div>

        <div className="border border-slate-200 rounded-lg p-3 bg-slate-50 space-y-1">
          <div className="font-semibold text-slate-700">Latest Live GPS Verification</div>
          {liveCapture ? (
            <>
              <div className="font-mono text-slate-900">
                {liveCapture.lat}, {liveCapture.lng} (Acc {liveCapture.accuracy}m)
              </div>
              {approvedGps ? (
                <div
                  className={`font-semibold ${
                    liveCapture.withinRadius ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  Distance: {liveCapture.distanceMeters}m —{' '}
                  {liveCapture.withinRadius ? 'WITHIN RADIUS' : 'OUT OF LOCATION'}
                </div>
              ) : (
                <div className="text-slate-600">
                  Captured at {new Date(liveCapture.capturedAt).toLocaleTimeString()}
                </div>
              )}
            </>
          ) : pendingGps ? (
            <>
              <div className="font-mono text-slate-900">
                Pending Review: {pendingGps.lat}, {pendingGps.lng}
              </div>
              {pendingGps.adminNote && (
                <div className="text-red-700">Admin Note: {pendingGps.adminNote}</div>
              )}
            </>
          ) : (
            <div className="text-slate-500">Click the capture button below while standing at the centre.</div>
          )}
        </div>
      </div>

      {/* Out of Location Alert */}
      {liveCapture && approvedGps && !liveCapture.withinRadius && (
        <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-3 text-xs text-red-900 flex items-start gap-2.5">
          <ShieldAlert className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">OUT OF LOCATION ({liveCapture.distanceMeters}m away)</p>
            <p className="mt-0.5">
              You are outside the authorized {radiusMeters}m geofence around the registered centre coordinates. Inspection photo capture and final submission are locked until you are physically inside the centre premises.
            </p>
          </div>
        </div>
      )}

      {liveCapture && liveCapture.suspiciousFlags.length > 0 && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900 space-y-1">
          <p className="font-semibold">GPS Signal Warnings Detected:</p>
          <ul className="list-disc pl-4">
            {liveCapture.suspiciousFlags.map((flag, i) => (
              <li key={i}>{flag}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Interactive Google Map Preview */}
      {mapTarget && mapsKey && !quotaBlocked ? (
        <div className="h-64 rounded-xl overflow-hidden border border-slate-200">
          <APIProvider apiKey={mapsKey}>
            <GoogleMap
              defaultCenter={mapTarget}
              center={mapTarget}
              defaultZoom={17}
              mapId="DEMO_MAP_ID"
              internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
              gestureHandling="cooperative"
              disableDefaultUI={false}
            >
              {approvedGps && (
                <AdvancedMarker position={{ lat: approvedGps.lat, lng: approvedGps.lng }} title="Approved Centre GPS">
                  <Pin background="#0B1F3A" borderColor="#C59B27" glyphColor="#FFFFFF" />
                </AdvancedMarker>
              )}
              {(liveCapture || pendingGps) && (
                <AdvancedMarker
                  position={{
                    lat: (liveCapture || pendingGps)!.lat,
                    lng: (liveCapture || pendingGps)!.lng,
                  }}
                  title="Current / Pending GPS Pin"
                >
                  <Pin background="#059669" borderColor="#FFFFFF" glyphColor="#FFFFFF" />
                </AdvancedMarker>
              )}
            </GoogleMap>
          </APIProvider>
        </div>
      ) : mapTarget ? (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex items-center gap-2.5">
            <MapPin className="w-5 h-5 text-slate-500 shrink-0" />
            <div>
              <p className="font-semibold text-slate-800">
                Verified Coordinate Telemetry ({mapTarget.lat}, {mapTarget.lng})
              </p>
              <p>
                {quotaBlocked
                  ? 'Google Maps interactive tile preview paused due to API quota.'
                  : 'Google Maps visual preview loads automatically when API key is active.'}
              </p>
            </div>
          </div>
        </div>
      ) : null}

      {/* Actions */}
      {mode !== 'admin_review' && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={handleCaptureAndCheck}
            style={{ backgroundColor: accentColor }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-white text-xs font-semibold hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            {mode === 'director_initial'
              ? 'Capture Current Centre GPS'
              : 'Verify Live Location Within Radius'}
          </button>

          {mode === 'director_initial' && liveCapture && onInitialGpsSubmit && (
            <button
              type="button"
              disabled={busy}
              onClick={handleSubmitInitial}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              Submit GPS For Admin Verification
            </button>
          )}
        </div>
      )}
    </div>
  );
}
