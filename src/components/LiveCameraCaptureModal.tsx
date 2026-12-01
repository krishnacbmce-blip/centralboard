import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  MapPin,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SwitchCamera,
  X,
} from 'lucide-react';
import { captureCurrentBrowserGps, verifyGeofenceWithServer } from '../lib/geofence';
import { processAttachmentFile } from '../lib/imageUtils';
import { captureNativeLiveCameraDataUrl, isNativeMobilePlatform } from '../lib/nativeBridge';

export interface LiveCaptureResult {
  dataUrl: string;
  captureTimestamp: string;
  lat: number;
  lng: number;
  accuracy: number;
  distanceMeters: number;
  withinRadius: boolean;
  cameraFacing: 'environment' | 'user';
}

interface LiveCameraCaptureModalProps {
  isOpen: boolean;
  title: string;
  instructions?: string;
  approvedGps: { lat: number; lng: number } | null;
  maxRadiusMeters: number;
  maxAccuracyMeters: number;
  requireGeofenceMatch: boolean;
  defaultFacing?: 'environment' | 'user';
  onConfirm: (result: LiveCaptureResult) => Promise<void> | void;
  onClose: () => void;
}

export function LiveCameraCaptureModal({
  isOpen,
  title,
  instructions,
  approvedGps,
  maxRadiusMeters,
  maxAccuracyMeters,
  requireGeofenceMatch,
  defaultFacing = 'environment',
  onConfirm,
  onClose,
}: LiveCameraCaptureModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>(defaultFacing);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);

  const [gpsChecking, setGpsChecking] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [gpsState, setGpsState] = useState<{
    lat: number;
    lng: number;
    accuracy: number;
    distanceMeters: number;
    withinRadius: boolean;
    suspiciousFlags: string[];
  } | null>(null);

  const [capturedPreview, setCapturedPreview] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraReady(false);
  }, []);

  const startCamera = useCallback(
    async (mode: 'environment' | 'user') => {
      stopStream();
      setCameraError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Live camera API (getUserMedia) is unavailable in this browser. Gallery uploads are strictly disabled.'
        );
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: mode }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraReady(true);
      } catch (err) {
        setCameraError(
          err instanceof Error
            ? `Camera access denied or unavailable: ${err.message}`
            : 'Unable to open live camera. Please grant camera permission.'
        );
      }
    },
    [stopStream]
  );

  const runLiveGpsRecheck = useCallback(async () => {
    setGpsChecking(true);
    setGpsError(null);
    try {
      const point = await captureCurrentBrowserGps();
      const verified = await verifyGeofenceWithServer({
        targetLat: approvedGps?.lat,
        targetLng: approvedGps?.lng,
        currentLat: point.lat,
        currentLng: point.lng,
        accuracyMeters: point.accuracy,
        maxRadiusMeters,
        maxAccuracyMeters,
      });
      setGpsState({
        lat: point.lat,
        lng: point.lng,
        accuracy: point.accuracy,
        distanceMeters: verified.distanceMeters,
        withinRadius: requireGeofenceMatch ? verified.withinRadius : true,
        suspiciousFlags: verified.suspiciousFlags || [],
      });
    } catch (err) {
      setGpsError(err instanceof Error ? err.message : 'GPS verification failed.');
      setGpsState(null);
    } finally {
      setGpsChecking(false);
    }
  }, [approvedGps, maxAccuracyMeters, maxRadiusMeters, requireGeofenceMatch]);

  useEffect(() => {
    if (!isOpen) {
      stopStream();
      setCapturedPreview(null);
      setGpsState(null);
      setGpsError(null);
      return;
    }
    setFacingMode(defaultFacing);
    void startCamera(defaultFacing);
    void runLiveGpsRecheck();
    return () => {
      stopStream();
    };
  }, [isOpen, defaultFacing, startCamera, runLiveGpsRecheck, stopStream]);

  if (!isOpen) return null;

  const nativeApp = isNativeMobilePlatform();
  const gpsSatisfied =
    !gpsChecking &&
    gpsState !== null &&
    (!requireGeofenceMatch || (gpsState.withinRadius && gpsState.accuracy <= maxAccuracyMeters));
  const canCaptureNow = cameraReady && gpsSatisfied;

  const handleNativeCameraCapture = async () => {
    if (!gpsSatisfied) return;
    setCameraError(null);
    try {
      const rawDataUrl = await captureNativeLiveCameraDataUrl(facingMode);
      const res = await fetch(rawDataUrl);
      const blob = await res.blob();
      const file = new File([blob], `native_live_${Date.now()}.jpg`, { type: blob.type || 'image/jpeg' });
      const processed = await processAttachmentFile(file);
      setCapturedPreview(processed.dataUrl);
    } catch (err) {
      setCameraError(
        err instanceof Error ? err.message : 'Unable to capture live photo from Android camera.'
      );
    }
  };

  const handleToggleCamera = () => {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    setCapturedPreview(null);
    void startCamera(next);
  };

  const handleCaptureFrame = async () => {
    const video = videoRef.current;
    if (!video || !canCaptureNow) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.9)
    );
    if (!blob) return;
    const file = new File([blob], `live_capture_${Date.now()}.jpg`, { type: 'image/jpeg' });
    const processed = await processAttachmentFile(file);
    setCapturedPreview(processed.dataUrl);
  };

  const handleConfirmCapture = async () => {
    if (!capturedPreview || !gpsState) return;
    setSubmitting(true);
    try {
      await onConfirm({
        dataUrl: capturedPreview,
        captureTimestamp: new Date().toISOString(),
        lat: gpsState.lat,
        lng: gpsState.lng,
        accuracy: gpsState.accuracy,
        distanceMeters: gpsState.distanceMeters,
        withinRadius: gpsState.withinRadius,
        cameraFacing: facingMode,
      });
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5">
      <div className="bg-white rounded-xl border border-slate-200 w-full max-w-2xl overflow-hidden shadow-2xl">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Camera className="w-4 h-4 text-slate-700" />
              Direct Live Camera Capture — {title}
            </h3>
            <p className="text-xs text-slate-500">
              Gallery upload is disabled. Real-time GPS & live camera required.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200/70 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          {instructions && (
            <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
              {instructions}
            </p>
          )}

          {/* Mandatory Pre-Capture GPS Geofence Bar */}
          <div
            className={`rounded-lg border px-3 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
              gpsError || (gpsState && !gpsState.withinRadius && requireGeofenceMatch)
                ? 'bg-red-50 border-red-200 text-red-900'
                : gpsState
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <div className="flex items-center gap-2">
              {gpsError || (gpsState && !gpsState.withinRadius && requireGeofenceMatch) ? (
                <ShieldAlert className="w-4 h-4 shrink-0 text-red-600" />
              ) : (
                <MapPin className="w-4 h-4 shrink-0" />
              )}
              <div>
                {gpsChecking ? (
                  <span className="font-semibold">Verifying live GPS geofence before capture...</span>
                ) : gpsError ? (
                  <span className="font-semibold">{gpsError}</span>
                ) : gpsState ? (
                  <span>
                    <strong>
                      {requireGeofenceMatch
                        ? gpsState.withinRadius
                          ? 'WITHIN RADIUS'
                          : 'OUT OF LOCATION — CAPTURE BLOCKED'
                        : 'LIVE GPS LOCKED'}
                    </strong>{' '}
                    | Coords: <span className="font-mono">{gpsState.lat}, {gpsState.lng}</span> | Acc:{' '}
                    <span className="tabular-nums">{gpsState.accuracy}m</span>
                    {approvedGps && (
                      <>
                        {' '}
                        | Distance:{' '}
                        <span className="tabular-nums font-semibold">
                          {gpsState.distanceMeters}m / {maxRadiusMeters}m
                        </span>
                      </>
                    )}
                  </span>
                ) : (
                  <span>Waiting for GPS check...</span>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={runLiveGpsRecheck}
              disabled={gpsChecking}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-current/25 bg-white/80 font-semibold hover:bg-white cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${gpsChecking ? 'animate-spin' : ''}`} />
              Recheck GPS
            </button>
          </div>

          {gpsState && gpsState.accuracy > maxAccuracyMeters && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
              GPS accuracy is {gpsState.accuracy}m (must be &le; {maxAccuracyMeters}m). Move outside or enable high-accuracy GPS and click Recheck GPS.
            </div>
          )}

          {/* Camera Feed or Preview */}
          <div className="relative rounded-xl overflow-hidden bg-slate-900 aspect-video flex items-center justify-center border border-slate-300">
            {cameraError ? (
              <div className="p-6 text-center text-white space-y-2 max-w-md">
                <AlertTriangle className="w-8 h-8 text-amber-400 mx-auto" />
                <p className="text-sm font-semibold">Live Camera Required</p>
                <p className="text-xs text-slate-300">{cameraError}</p>
              </div>
            ) : capturedPreview ? (
              <img
                src={capturedPreview}
                alt="Captured Preview"
                className="w-full h-full object-contain bg-black"
              />
            ) : (
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className="w-full h-full object-cover"
              />
            )}

            <div className="absolute top-3 right-3 flex items-center gap-2">
              <button
                type="button"
                onClick={handleToggleCamera}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-900/80 text-white text-xs font-semibold hover:bg-slate-900 cursor-pointer border border-white/20"
              >
                <SwitchCamera className="w-3.5 h-3.5" />
                {facingMode === 'environment' ? 'Rear Camera' : 'Front Camera'}
              </button>
            </div>
          </div>

          {/* Action Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-xs text-slate-500">
              Mode: {facingMode === 'environment' ? 'Rear Camera' : 'Front Camera'} (Timestamp & GPS auto-embedded)
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {capturedPreview ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setCapturedPreview(null);
                      void startCamera(facingMode);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Retake
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleConfirmCapture}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {submitting ? 'Saving Photo...' : 'Confirm & Save Photo'}
                  </button>
                </>
              ) : (
                <>
                  {(nativeApp || Boolean(cameraError)) && (
                    <button
                      type="button"
                      disabled={!gpsSatisfied}
                      onClick={() => void handleNativeCameraCapture()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 disabled:bg-slate-300 cursor-pointer"
                    >
                      <Camera className="w-4 h-4" />
                      Capture via Native Device Camera
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!canCaptureNow}
                    onClick={handleCaptureFrame}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0B1F3A] text-white text-xs font-semibold hover:opacity-90 disabled:bg-slate-300 cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    Capture Live Photo
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
