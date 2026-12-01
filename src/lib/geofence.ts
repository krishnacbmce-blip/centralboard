import { getAccurateDeviceGps } from './nativeBridge';

export interface CapturedGpsPoint {
  lat: number;
  lng: number;
  accuracy: number;
  capturedAt: string;
}

export interface GeofenceVerifyResponse {
  valid: boolean;
  mode: 'initial_capture' | 'geofence_check';
  distanceMeters: number;
  maxRadiusMeters?: number;
  withinRadius: boolean;
  accuracyMeters: number;
  suspiciousFlags: string[];
  statusLabel?: 'WITHIN_RADIUS' | 'OUT_OF_LOCATION';
  verifiedAt: string;
  error?: string;
}

export function captureCurrentBrowserGps(): Promise<CapturedGpsPoint> {
  return getAccurateDeviceGps();
}

export async function verifyGeofenceWithServer(params: {
  targetLat?: number;
  targetLng?: number;
  currentLat: number;
  currentLng: number;
  accuracyMeters: number;
  maxRadiusMeters?: number;
  maxAccuracyMeters?: number;
  previousLat?: number;
  previousLng?: number;
  previousTimestamp?: string;
}): Promise<GeofenceVerifyResponse> {
  const res = await fetch('/api/geofence/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = (await res.json()) as GeofenceVerifyResponse;
  if (!res.ok) {
    throw new Error(data.error || 'Server geofence verification failed.');
  }
  return data;
}

let cachedMapsKey: string | null = null;

export async function fetchMapsApiKey(): Promise<string> {
  const envKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  if (envKey && typeof envKey === 'string' && envKey.trim()) {
    return envKey.trim();
  }
  if (cachedMapsKey !== null) {
    return cachedMapsKey;
  }
  try {
    const res = await fetch('/api/maps-config');
    if (!res.ok) {
      cachedMapsKey = '';
      return '';
    }
    const json = (await res.json()) as { apiKey?: string };
    cachedMapsKey = json.apiKey || '';
    return cachedMapsKey;
  } catch {
    return '';
  }
}
