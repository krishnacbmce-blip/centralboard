import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Camera, CameraDirection, CameraResultType, CameraSource } from '@capacitor/camera';
import { Geolocation } from '@capacitor/geolocation';
import { Network } from '@capacitor/network';
import { Preferences } from '@capacitor/preferences';
import { PushNotifications } from '@capacitor/push-notifications';

export const APP_VERSION_NAME = '1.0.0';
export const APP_VERSION_CODE = 100;

export function isNativeAndroidApp(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export function isNativeMobilePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export interface NativeGpsResult {
  lat: number;
  lng: number;
  accuracy: number;
  capturedAt: string;
}

/**
 * Acquires live high-accuracy GPS using Capacitor Geolocation on native Android
 * with automatic fallback to standard browser navigator.geolocation on web.
 */
export async function getAccurateDeviceGps(): Promise<NativeGpsResult> {
  if (isNativeMobilePlatform()) {
    try {
      const perm = await Geolocation.checkPermissions();
      if (perm.location !== 'granted') {
        const req = await Geolocation.requestPermissions();
        if (req.location !== 'granted' && req.coarseLocation !== 'granted') {
          throw new Error('Android Location permission denied. Enable GPS for this app in Settings.');
        }
      }
      const pos = await Geolocation.getCurrentPosition({
        enableHighAccuracy: true,
        timeout: 18000,
        maximumAge: 0,
      });
      return {
        lat: Number(pos.coords.latitude.toFixed(7)),
        lng: Number(pos.coords.longitude.toFixed(7)),
        accuracy: Math.round(pos.coords.accuracy || 999),
        capturedAt: new Date(pos.timestamp || Date.now()).toISOString(),
      };
    } catch (err) {
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        throw err instanceof Error ? err : new Error('Failed to capture native GPS location.');
      }
    }
  }

  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('GPS geolocation is not supported on this device.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: Number(pos.coords.latitude.toFixed(7)),
          lng: Number(pos.coords.longitude.toFixed(7)),
          accuracy: Math.round(pos.coords.accuracy || 999),
          capturedAt: new Date(pos.timestamp || Date.now()).toISOString(),
        });
      },
      (err) => {
        switch (err.code) {
          case err.PERMISSION_DENIED:
            reject(new Error('Location permission denied. Enable GPS/Location access to continue.'));
            break;
          case err.POSITION_UNAVAILABLE:
            reject(new Error('Unable to acquire GPS fix. Move near an open sky view and retry.'));
            break;
          case err.TIMEOUT:
            reject(new Error('GPS lock timed out. Retry with High-Accuracy Location enabled.'));
            break;
          default:
            reject(new Error(err.message || 'GPS acquisition failed.'));
        }
      },
      { enableHighAccuracy: true, timeout: 18000, maximumAge: 0 }
    );
  });
}

/**
 * Strictly opens the live hardware camera on Capacitor Android (never gallery).
 */
export async function captureNativeLiveCameraDataUrl(
  facing: 'environment' | 'user' = 'environment'
): Promise<string> {
  const perm = await Camera.requestPermissions({ permissions: ['camera'] });
  if (perm.camera !== 'granted') {
    throw new Error('Android Camera permission denied. Enable Camera access to take live evidence.');
  }
  const photo = await Camera.getPhoto({
    quality: 75,
    allowEditing: false,
    resultType: CameraResultType.DataUrl,
    source: CameraSource.Camera, // Strictly Live Camera only — gallery blocked
    direction: facing === 'user' ? CameraDirection.Front : CameraDirection.Rear,
    width: 1280,
    correctOrientation: true,
  });
  if (!photo.dataUrl) {
    throw new Error('Camera did not return image data.');
  }
  return photo.dataUrl;
}

export async function saveNativePreference(key: string, value: string): Promise<void> {
  try {
    if (isNativeMobilePlatform()) {
      await Preferences.set({ key, value });
    } else {
      localStorage.setItem(key, value);
    }
  } catch {
    // ignore storage quota errors
  }
}

export async function readNativePreference(key: string): Promise<string | null> {
  try {
    if (isNativeMobilePlatform()) {
      const res = await Preferences.get({ key });
      return res.value ?? null;
    }
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export async function checkNetworkConnected(): Promise<boolean> {
  try {
    if (isNativeMobilePlatform()) {
      const status = await Network.getStatus();
      return status.connected;
    }
    return typeof navigator !== 'undefined' ? navigator.onLine : true;
  } catch {
    return true;
  }
}

export async function registerAndroidPushAndBackButton(params: {
  onFcmToken: (token: string) => Promise<void>;
  onNotificationReceived?: (title: string, body: string) => void;
  onHardwareBack?: () => boolean;
}): Promise<() => void> {
  const cleanups: (() => void)[] = [];

  if (isNativeMobilePlatform()) {
    try {
      const perm = await PushNotifications.requestPermissions();
      if (perm.receive === 'granted') {
        await PushNotifications.register();
        const regHandle = await PushNotifications.addListener('registration', (token) => {
          void params.onFcmToken(token.value);
        });
        const msgHandle = await PushNotifications.addListener(
          'pushNotificationReceived',
          (notif) => {
            params.onNotificationReceived?.(notif.title || 'Notification', notif.body || '');
          }
        );
        cleanups.push(() => {
          void regHandle.remove();
          void msgHandle.remove();
        });
      }
    } catch {
      // FCM plugin unavailable if google-services.json not yet bundled
    }

    try {
      const backHandle = await CapApp.addListener('backButton', ({ canGoBack }) => {
        const handled = params.onHardwareBack?.();
        if (handled) return;
        if (canGoBack) {
          window.history.back();
        } else {
          void CapApp.minimizeApp();
        }
      });
      cleanups.push(() => {
        void backHandle.remove();
      });
    } catch {
      // ignore backButton listener errors
    }
  }

  return () => {
    cleanups.forEach((fn) => fn());
  };
}
