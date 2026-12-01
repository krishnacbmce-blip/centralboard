import { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { DEFAULT_ORGANIZATIONS } from '../data/defaultOrganizations';
import {
  AppNotification,
  AppReleaseConfig,
  AuditLogEntry,
  CentreRecord,
  CertificateRecord,
  EmailDeliveryJob,
  GpsVerificationEvent,
  InspectionMediaAsset,
  InspectionReportRecord,
  InspectionSubmission,
  OrganizationConfig,
  OrganizationId,
  PhysicalInspectionReport,
  TermsAcceptanceRecord,
  UserAccount,
  UserRole,
  calculateOverallScore,
} from '../types/dualOrg';
import {
  auth,
  db,
  FirebaseDiagnosticError,
  handleFirestoreError,
  OperationType,
  storage,
  verifyActiveAuthSession,
} from './firebase';
import {
  classifyFirebaseError,
  incrementFailedSyncCount,
  incrementFailedUploadCount,
  markSuccessfulCloudSync,
  recordDiagnosticEvent,
} from './firebaseDiagnostics';
import { APP_VERSION_NAME, isNativeAndroidApp } from './nativeBridge';
import { getWorkspaceAccessToken, uploadMediaToGoogleDrive } from './workspaceBridge';

export const SUPER_ADMIN_BOOTSTRAP_EMAIL = 'krishnamondal5452@gmail.com';
const MAX_FIRESTORE_MEDIA_LEN = 545_000;
const MAX_STORAGE_BYTES = 5 * 1024 * 1024;
const MAX_APK_STORAGE_BYTES = 150 * 1024 * 1024;

export interface RoleInviteRecord {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  assignedOrgId: 'all' | OrganizationId;
  assignedCentreIds?: string[];
  designation?: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SyncQueueItem {
  id: string;
  itemType: 'inspection' | 'media';
  inspectionId: string;
  mediaId?: string;
  centreId?: string;
  attempts: number;
  lastError?: string;
  queuedAt: string;
  updatedAt: string;
}

export function computeInviteKey(email: string): string {
  return email.trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
}

export function normalizeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`.replace(
    /[^a-zA-Z0-9_-]/g,
    '_'
  );
}

function toIsoString(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'object' && val !== null && 'toDate' in val) {
    try {
      return (val as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return new Date().toISOString();
    }
  }
  return new Date().toISOString();
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64] = dataUrl.split(',');
  const mimeMatch = header?.match(/data:([^;]+);base64/i);
  const mimeType = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
  const binary = atob(base64 || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to encode file to base64'));
    reader.readAsDataURL(blob);
  });
}

// ============================================================================
// IndexedDB Dual-Layer Local Persistence + Offline Sync Queue
// ============================================================================
const IDB_NAME = 'cbmce_cbvsd_dual_portal_v1';
const IDB_VERSION = 2;
const STORE_INSPECTIONS = 'inspections';
const STORE_MEDIA = 'media';
const STORE_SYNC_QUEUE = 'sync_queue';

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const database = req.result;
      if (!database.objectStoreNames.contains(STORE_INSPECTIONS)) {
        database.createObjectStore(STORE_INSPECTIONS, { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains(STORE_MEDIA)) {
        const mediaStore = database.createObjectStore(STORE_MEDIA, { keyPath: 'id' });
        mediaStore.createIndex('inspectionId', 'inspectionId', { unique: false });
      }
      if (!database.objectStoreNames.contains(STORE_SYNC_QUEUE)) {
        database.createObjectStore(STORE_SYNC_QUEUE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed opening IndexedDB'));
  });
}

export async function saveInspectionLocal(sub: InspectionSubmission): Promise<void> {
  const database = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(STORE_INSPECTIONS, 'readwrite');
    tx.objectStore(STORE_INSPECTIONS).put(sub);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed local inspection save'));
  });
}

export async function getLocalInspectionById(id: string): Promise<InspectionSubmission | null> {
  try {
    const database = await openIdb();
    return await new Promise((resolve, reject) => {
      const tx = database.transaction(STORE_INSPECTIONS, 'readonly');
      const req = tx.objectStore(STORE_INSPECTIONS).get(id);
      req.onsuccess = () => resolve((req.result as InspectionSubmission) || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function getLocalInspectionsForEmail(
  email: string
): Promise<InspectionSubmission[]> {
  try {
    const database = await openIdb();
    const norm = email.toLowerCase();
    return await new Promise((resolve, reject) => {
      const tx = database.transaction(STORE_INSPECTIONS, 'readonly');
      const req = tx.objectStore(STORE_INSPECTIONS).getAll();
      req.onsuccess = () => {
        const rows = (req.result as InspectionSubmission[]) || [];
        resolve(rows.filter((r) => r.directorEmail.toLowerCase() === norm));
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function deleteLocalInspection(id: string): Promise<void> {
  try {
    const database = await openIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction(
        [STORE_INSPECTIONS, STORE_MEDIA, STORE_SYNC_QUEUE],
        'readwrite'
      );
      tx.objectStore(STORE_INSPECTIONS).delete(id);
      const mediaStore = tx.objectStore(STORE_MEDIA);
      const idx = mediaStore.index('inspectionId');
      const req = idx.getAllKeys(id);
      req.onsuccess = () => {
        for (const k of req.result || []) {
          mediaStore.delete(k);
        }
      };
      const queueStore = tx.objectStore(STORE_SYNC_QUEUE);
      const qReq = queueStore.getAll();
      qReq.onsuccess = () => {
        for (const item of (qReq.result as SyncQueueItem[]) || []) {
          if (item.inspectionId === id) {
            queueStore.delete(item.id);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export async function saveMediaLocal(asset: InspectionMediaAsset): Promise<void> {
  const database = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(STORE_MEDIA, 'readwrite');
    tx.objectStore(STORE_MEDIA).put(asset);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getMediaLocalForInspection(
  inspectionId: string
): Promise<InspectionMediaAsset[]> {
  try {
    const database = await openIdb();
    return await new Promise((resolve, reject) => {
      const tx = database.transaction(STORE_MEDIA, 'readonly');
      const idx = tx.objectStore(STORE_MEDIA).index('inspectionId');
      const req = idx.getAll(inspectionId);
      req.onsuccess = () => resolve((req.result as InspectionMediaAsset[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function deleteMediaLocal(mediaId: string): Promise<void> {
  try {
    const database = await openIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction([STORE_MEDIA, STORE_SYNC_QUEUE], 'readwrite');
      tx.objectStore(STORE_MEDIA).delete(mediaId);
      tx.objectStore(STORE_SYNC_QUEUE).delete(`media_${mediaId}`);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export async function enqueueSyncItem(
  item: Omit<SyncQueueItem, 'attempts' | 'queuedAt' | 'updatedAt'> & { lastError?: string }
): Promise<void> {
  try {
    const database = await openIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction(STORE_SYNC_QUEUE, 'readwrite');
      const store = tx.objectStore(STORE_SYNC_QUEUE);
      const getReq = store.get(item.id);
      getReq.onsuccess = () => {
        const prev = getReq.result as SyncQueueItem | undefined;
        const now = new Date().toISOString();
        const next: SyncQueueItem = {
          id: item.id,
          itemType: item.itemType,
          inspectionId: item.inspectionId,
          mediaId: item.mediaId,
          centreId: item.centreId,
          attempts: prev ? prev.attempts + 1 : 0,
          lastError: item.lastError ?? prev?.lastError,
          queuedAt: prev?.queuedAt || now,
          updatedAt: now,
        };
        store.put(next);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export async function dequeueSyncItem(id: string): Promise<void> {
  try {
    const database = await openIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction(STORE_SYNC_QUEUE, 'readwrite');
      tx.objectStore(STORE_SYNC_QUEUE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export async function listSyncQueue(): Promise<SyncQueueItem[]> {
  try {
    const database = await openIdb();
    return await new Promise((resolve, reject) => {
      const tx = database.transaction(STORE_SYNC_QUEUE, 'readonly');
      const req = tx.objectStore(STORE_SYNC_QUEUE).getAll();
      req.onsuccess = () => resolve((req.result as SyncQueueItem[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

// ============================================================================
// RBAC User Resolution & Role Invites
// ============================================================================
export async function resolveUserAccount(firebaseUser: User): Promise<UserAccount> {
  const email = (firebaseUser.email || '').trim().toLowerCase();
  if (!firebaseUser.emailVerified || !email) {
    throw new FirebaseDiagnosticError({
      category: 'Email not verified',
      code: 'auth/email-not-verified',
      message: 'Your Google account email is not verified. Please sign in with a verified email.',
      requiresReauth: true,
      operation: 'auth',
      path: `users/${firebaseUser.uid}`,
    });
  }
  const isBootstrapSuper = email === SUPER_ADMIN_BOOTSTRAP_EMAIL;
  const userRef = doc(db, 'users', firebaseUser.uid);

  try {
    const existingSnap = await getDoc(userRef);
    const detectedPlatform: 'web' | 'android' = isNativeAndroidApp() ? 'android' : 'web';
    const nowIso = new Date().toISOString();

    if (existingSnap.exists()) {
      const d = existingSnap.data();
      // Always keep bootstrapped Super Admin active as super_admin
      if (isBootstrapSuper && (d.role !== 'super_admin' || d.assignedOrgId !== 'all' || !d.active)) {
        await updateDoc(userRef, {
          role: 'super_admin',
          assignedOrgId: 'all',
          active: true,
          platform: detectedPlatform,
          appVersion: APP_VERSION_NAME,
          lastLoginAt: nowIso,
          updatedAt: serverTimestamp(),
        });
        return {
          uid: firebaseUser.uid,
          email,
          displayName: String(d.displayName || firebaseUser.displayName || 'Super Admin'),
          role: 'super_admin',
          assignedOrgId: 'all',
          assignedCentreIds: Array.isArray(d.assignedCentreIds) ? (d.assignedCentreIds as string[]) : undefined,
          designation: String(d.designation || 'Chief Platform Administrator'),
          active: true,
          fcmToken: d.fcmToken ? String(d.fcmToken) : undefined,
          platform: detectedPlatform,
          appVersion: APP_VERSION_NAME,
          lastLoginAt: nowIso,
          createdAt: toIsoString(d.createdAt),
          updatedAt: nowIso,
        };
      }
      if (!Boolean(d.active)) {
        throw new FirebaseDiagnosticError({
          category: 'User role not assigned',
          code: 'auth/role-unassigned',
          message: 'Your account is currently deactivated. Contact the Super Administrator.',
          requiresReauth: false,
          operation: 'auth',
          path: `users/${firebaseUser.uid}`,
        });
      }
      // Record lightweight platform & login telemetry (non-blocking)
      void updateDoc(userRef, {
        platform: detectedPlatform,
        appVersion: APP_VERSION_NAME,
        lastLoginAt: nowIso,
        updatedAt: serverTimestamp(),
      }).catch(() => {});

      return {
        uid: firebaseUser.uid,
        email: String(d.email || email).toLowerCase(),
        displayName: String(d.displayName || firebaseUser.displayName || email),
        role: d.role as UserRole,
        assignedOrgId: (d.assignedOrgId || 'all') as 'all' | OrganizationId,
        assignedCentreIds: Array.isArray(d.assignedCentreIds)
          ? (d.assignedCentreIds as string[])
          : undefined,
        designation: d.designation ? String(d.designation) : undefined,
        active: Boolean(d.active),
        fcmToken: d.fcmToken ? String(d.fcmToken) : undefined,
        platform: detectedPlatform,
        appVersion: APP_VERSION_NAME,
        lastLoginAt: nowIso,
        createdAt: toIsoString(d.createdAt),
        updatedAt: toIsoString(d.updatedAt),
      };
    }

    // New user: check role_invites by inviteKey
    let resolvedRole: UserRole = isBootstrapSuper ? 'super_admin' : 'director';
    let resolvedOrg: 'all' | OrganizationId = 'all';
    let resolvedDesignation = isBootstrapSuper ? 'Chief Platform Administrator' : 'Centre Director';
    let resolvedCentreIds: string[] | undefined;

    if (!isBootstrapSuper && email) {
      const key = computeInviteKey(email);
      try {
        const inviteSnap = await getDoc(doc(db, 'role_invites', key));
        if (inviteSnap.exists() && inviteSnap.data().active === true) {
          const inv = inviteSnap.data();
          resolvedRole = inv.role as UserRole;
          resolvedOrg = (inv.assignedOrgId || 'all') as 'all' | OrganizationId;
          if (inv.designation) resolvedDesignation = String(inv.designation);
          if (Array.isArray(inv.assignedCentreIds)) {
            resolvedCentreIds = inv.assignedCentreIds.map((c) => String(c)).slice(0, 100);
          }
        }
      } catch {
        // No invite found or not permitted; default to director
      }
    }

    const payload = {
      uid: firebaseUser.uid,
      email,
      displayName: (firebaseUser.displayName || email.split('@')[0] || 'User').slice(0, 120),
      role: resolvedRole,
      assignedOrgId: resolvedOrg,
      ...(resolvedCentreIds ? { assignedCentreIds: resolvedCentreIds } : {}),
      designation: resolvedDesignation,
      active: true,
      platform: detectedPlatform,
      appVersion: APP_VERSION_NAME,
      lastLoginAt: nowIso,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(userRef, payload);

    return {
      uid: firebaseUser.uid,
      email,
      displayName: payload.displayName,
      role: resolvedRole,
      assignedOrgId: resolvedOrg,
      ...(resolvedCentreIds ? { assignedCentreIds: resolvedCentreIds } : {}),
      designation: resolvedDesignation,
      active: true,
      platform: detectedPlatform,
      appVersion: APP_VERSION_NAME,
      lastLoginAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  } catch (err) {
    if (err instanceof FirebaseDiagnosticError) throw err;
    handleFirestoreError(err, OperationType.WRITE, `users/${firebaseUser.uid}`);
  }
}

export async function updateUserMobileTelemetry(
  uid: string,
  updates: { fcmToken?: string; appVersion?: string; platform?: 'web' | 'android'; lastLoginAt?: string }
): Promise<void> {
  try {
    const clean: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.fcmToken) clean.fcmToken = updates.fcmToken.slice(0, 512);
    if (updates.appVersion) clean.appVersion = updates.appVersion.slice(0, 40);
    if (updates.platform) clean.platform = updates.platform;
    if (updates.lastLoginAt) clean.lastLoginAt = updates.lastLoginAt.slice(0, 64);
    await updateDoc(doc(db, 'users', uid), clean);
  } catch {
    // Non-critical telemetry update
  }
}

export async function listRoleInvites(): Promise<RoleInviteRecord[]> {
  try {
    const snap = await getDocs(collection(db, 'role_invites'));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        email: String(data.email || ''),
        displayName: String(data.displayName || ''),
        role: data.role as UserRole,
        assignedOrgId: (data.assignedOrgId || 'all') as 'all' | OrganizationId,
        assignedCentreIds: Array.isArray(data.assignedCentreIds)
          ? (data.assignedCentreIds as string[])
          : undefined,
        designation: data.designation ? String(data.designation) : '',
        active: Boolean(data.active),
        createdAt: toIsoString(data.createdAt),
        updatedAt: toIsoString(data.updatedAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'role_invites');
  }
}

export async function listUserAccounts(): Promise<UserAccount[]> {
  try {
    const snap = await getDocs(collection(db, 'users'));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        uid: d.id,
        email: String(data.email || ''),
        displayName: String(data.displayName || ''),
        role: data.role as UserRole,
        assignedOrgId: (data.assignedOrgId || 'all') as 'all' | OrganizationId,
        assignedCentreIds: Array.isArray(data.assignedCentreIds)
          ? (data.assignedCentreIds as string[])
          : undefined,
        designation: data.designation ? String(data.designation) : '',
        active: Boolean(data.active),
        fcmToken: data.fcmToken ? String(data.fcmToken) : undefined,
        appVersion: data.appVersion ? String(data.appVersion) : undefined,
        platform: (data.platform === 'android' || data.platform === 'web'
          ? data.platform
          : undefined) as UserAccount['platform'],
        lastLoginAt: data.lastLoginAt ? String(data.lastLoginAt) : undefined,
        createdAt: toIsoString(data.createdAt),
        updatedAt: toIsoString(data.updatedAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'users');
  }
}

export async function saveRoleInviteAndSyncAccess(params: {
  email: string;
  displayName: string;
  role: UserRole;
  assignedOrgId: 'all' | OrganizationId;
  assignedCentreIds?: string[];
  designation: string;
  active: boolean;
}): Promise<void> {
  const emailNorm = params.email.trim().toLowerCase();
  const key = computeInviteKey(emailNorm);
  const cleanCentreIds = Array.isArray(params.assignedCentreIds)
    ? params.assignedCentreIds.map((c) => c.trim()).filter(Boolean).slice(0, 100)
    : undefined;
  try {
    await setDoc(doc(db, 'role_invites', key), {
      id: key,
      email: emailNorm,
      displayName: params.displayName.trim().slice(0, 120) || emailNorm,
      role: params.role,
      assignedOrgId: params.assignedOrgId,
      ...(cleanCentreIds ? { assignedCentreIds: cleanCentreIds } : {}),
      designation: params.designation.trim().slice(0, 120),
      active: params.active,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const usersSnap = await getDocs(query(collection(db, 'users'), where('email', '==', emailNorm)));
    for (const uDoc of usersSnap.docs) {
      await updateDoc(uDoc.ref, {
        role: params.role,
        assignedOrgId: params.assignedOrgId,
        ...(cleanCentreIds ? { assignedCentreIds: cleanCentreIds } : {}),
        designation: params.designation.trim().slice(0, 120),
        active: params.active,
        updatedAt: serverTimestamp(),
      });
    }

    const targetOrgs: OrganizationId[] =
      params.assignedOrgId === 'all' ? ['cbmce', 'cbvsd'] : [params.assignedOrgId];
    for (const orgId of targetOrgs) {
      await refreshOrgAccessEmailsForOrg(orgId).catch(() => {});
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `role_invites/${key}`);
  }
}

export async function toggleUserAccountStatus(
  uid: string,
  updates: Partial<
    Pick<UserAccount, 'role' | 'assignedOrgId' | 'assignedCentreIds' | 'active' | 'designation'>
  >
): Promise<void> {
  try {
    const cleanUpdates: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.role !== undefined) cleanUpdates.role = updates.role;
    if (updates.assignedOrgId !== undefined) cleanUpdates.assignedOrgId = updates.assignedOrgId;
    if (updates.assignedCentreIds !== undefined) {
      cleanUpdates.assignedCentreIds = updates.assignedCentreIds.slice(0, 100);
    }
    if (updates.active !== undefined) cleanUpdates.active = updates.active;
    if (updates.designation !== undefined) cleanUpdates.designation = updates.designation.slice(0, 120);

    await updateDoc(doc(db, 'users', uid), cleanUpdates);
    const orgId = updates.assignedOrgId;
    if (orgId === 'cbmce' || orgId === 'cbvsd') {
      await refreshOrgAccessEmailsForOrg(orgId).catch(() => {});
    } else if (orgId === 'all') {
      await refreshOrgAccessEmailsForOrg('cbmce').catch(() => {});
      await refreshOrgAccessEmailsForOrg('cbvsd').catch(() => {});
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
  }
}

async function computeOrgAccessEmails(
  orgId: OrganizationId,
  actorRole?: UserRole
): Promise<string[]> {
  const emails = new Set<string>([SUPER_ADMIN_BOOTSTRAP_EMAIL]);
  const defaultOrgEmail = DEFAULT_ORGANIZATIONS[orgId]?.config?.email?.toLowerCase();
  if (defaultOrgEmail) emails.add(defaultOrgEmail);

  // Only query role_invites & users when acting as super_admin (or unknown legacy caller),
  // avoiding spurious PERMISSION_DENIED requests for Directors and Org Admins.
  if (actorRole === 'super_admin') {
    try {
      const [invitesSnap, usersSnap] = await Promise.all([
        getDocs(collection(db, 'role_invites')),
        getDocs(collection(db, 'users')),
      ]);
      for (const d of invitesSnap.docs) {
        const data = d.data();
        if (
          data.active === true &&
          (data.role === 'super_admin' ||
            ((data.role === 'org_admin' || data.role === 'reviewer' || data.role === 'inspector') &&
              (data.assignedOrgId === orgId || data.assignedOrgId === 'all')))
        ) {
          emails.add(String(data.email || '').toLowerCase());
        }
      }
      for (const d of usersSnap.docs) {
        const data = d.data();
        if (
          data.active === true &&
          (data.role === 'super_admin' ||
            ((data.role === 'org_admin' || data.role === 'reviewer' || data.role === 'inspector') &&
              (data.assignedOrgId === orgId || data.assignedOrgId === 'all')))
        ) {
          emails.add(String(data.email || '').toLowerCase());
        }
      }
      return Array.from(emails).filter(Boolean).slice(0, 30);
    } catch {
      // Fallback below
    }
  }

  try {
    const orgSnap = await getDoc(doc(db, 'organizations', orgId));
    if (orgSnap.exists()) {
      const data = orgSnap.data();
      if (Array.isArray(data.orgAccessEmails)) {
        for (const e of data.orgAccessEmails as string[]) {
          emails.add(String(e).toLowerCase());
        }
      }
      if (data.config && typeof data.config.email === 'string' && data.config.email) {
        emails.add(data.config.email.toLowerCase());
      }
    }
  } catch {
    // Fallback to bootstrap email + default org email
  }

  return Array.from(emails).filter(Boolean).slice(0, 30);
}

async function refreshOrgAccessEmailsForOrg(orgId: OrganizationId): Promise<void> {
  const emails = await computeOrgAccessEmails(orgId, 'super_admin');
  const orgRef = doc(db, 'organizations', orgId);
  const orgSnap = await getDoc(orgRef);
  if (orgSnap.exists()) {
    await updateDoc(orgSnap.ref, {
      orgAccessEmails: emails,
      updatedAt: serverTimestamp(),
    });
  } else {
    const baseOrg = DEFAULT_ORGANIZATIONS[orgId];
    await setDoc(orgRef, {
      id: orgId,
      organization_id: orgId,
      fullName: baseOrg.fullName,
      shortName: baseOrg.shortName,
      logoUrl: baseOrg.logoUrl,
      website: baseOrg.website,
      orgAccessEmails: emails,
      config: baseOrg.config,
      updatedAt: serverTimestamp(),
    });
  }

  const cols = ['centres', 'inspections', 'certificates', 'notifications', 'audit_logs', 'gps_events'];
  for (const colName of cols) {
    const snap = await getDocs(
      query(collection(db, colName), where('organization_id', '==', orgId))
    );
    for (const docItem of snap.docs) {
      await updateDoc(docItem.ref, {
        orgAccessEmails: emails,
        ...(colName === 'centres' || colName === 'inspections'
          ? { updatedAt: serverTimestamp() }
          : {}),
      }).catch(() => {});
    }
  }
}

// ============================================================================
// Organizations Configuration
// ============================================================================
export async function loadOrganizations(): Promise<Record<OrganizationId, OrganizationConfig>> {
  const result: Record<OrganizationId, OrganizationConfig> = {
    cbmce: structuredClone(DEFAULT_ORGANIZATIONS.cbmce),
    cbvsd: structuredClone(DEFAULT_ORGANIZATIONS.cbvsd),
  };

  try {
    const snap = await getDocs(collection(db, 'organizations'));
    for (const d of snap.docs) {
      const id = d.id as OrganizationId;
      if (id === 'cbmce' || id === 'cbvsd') {
        const data = d.data();
        const mergedConfig = {
          ...result[id].config,
          ...(data.config || {}),
        };
        // Upgrade untouched legacy teal default to unified corporate Navy Blue (#0B1F3A)
        if (mergedConfig.primaryColor === '#0F3D3E') {
          mergedConfig.primaryColor = '#0B1F3A';
        }
        if (mergedConfig.pdfTheme?.primaryHex === '#0F3D3E') {
          mergedConfig.pdfTheme = { ...mergedConfig.pdfTheme, primaryHex: '#0B1F3A', accentHex: '#C59B27' };
        }
        if (mergedConfig.certificateTheme?.borderColorHex === '#0F3D3E') {
          mergedConfig.certificateTheme = { ...mergedConfig.certificateTheme, borderColorHex: '#0B1F3A' };
        }
        if (mergedConfig.accentColor === '#D97706') {
          mergedConfig.accentColor = '#C59B27';
        }
        if (
          mergedConfig.email === 'info@cbmceindia.com' ||
          mergedConfig.email === 'support@cbvsdindia.com'
        ) {
          mergedConfig.email = SUPER_ADMIN_BOOTSTRAP_EMAIL;
        }
        result[id] = {
          ...result[id],
          fullName: String(data.fullName || result[id].fullName),
          shortName: String(data.shortName || result[id].shortName),
          logoUrl: String(data.logoUrl || result[id].logoUrl),
          website: String(data.website || result[id].website),
          orgAccessEmails: Array.isArray(data.orgAccessEmails)
            ? (data.orgAccessEmails as string[])
            : [],
          config: mergedConfig,
          updatedAt: toIsoString(data.updatedAt),
        };
      }
    }
  } catch (err) {
    console.warn('Could not fetch organizations from Firestore, using defaults:', err);
  }
  return result;
}

export async function saveOrganizationConfig(
  org: OrganizationConfig,
  userEmail: string,
  actorRole: UserRole = 'org_admin'
): Promise<OrganizationConfig> {
  try {
    const orgAccessEmails = await computeOrgAccessEmails(org.id, actorRole);
    if (!orgAccessEmails.includes(userEmail.toLowerCase())) {
      orgAccessEmails.push(userEmail.toLowerCase());
    }
    const payload = {
      id: org.id,
      organization_id: org.id,
      fullName: org.config.fullName.trim().slice(0, 200),
      shortName: org.config.shortName.trim().slice(0, 20),
      logoUrl: org.config.logoUrl.trim().slice(0, 500),
      website: org.config.website.trim().slice(0, 200),
      orgAccessEmails: orgAccessEmails.slice(0, 30),
      config: org.config,
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'organizations', org.id), payload);
    return {
      ...org,
      fullName: payload.fullName,
      shortName: payload.shortName,
      logoUrl: payload.logoUrl,
      website: payload.website,
      orgAccessEmails: payload.orgAccessEmails,
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `organizations/${org.id}`);
  }
}

// ============================================================================
// Centres Management & Director Lookup
// ============================================================================
function mapCentreDoc(id: string, data: Record<string, unknown>): CentreRecord {
  return {
    id,
    organization_id: data.organization_id as OrganizationId,
    centreCode: String(data.centreCode || ''),
    tempRegNumber: String(data.tempRegNumber || ''),
    centreName: String(data.centreName || ''),
    directorEmail: String(data.directorEmail || '').toLowerCase(),
    centreStatus: (data.centreStatus || 'PENDING') as CentreRecord['centreStatus'],
    gpsStatus: (data.gpsStatus || 'NOT_SUBMITTED') as CentreRecord['gpsStatus'],
    gpsRadiusMeters: Number(data.gpsRadiusMeters || 50),
    orgAccessEmails: Array.isArray(data.orgAccessEmails) ? (data.orgAccessEmails as string[]) : [],
    data: data.data as CentreRecord['data'],
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export async function listCentresForAccount(account: UserAccount): Promise<CentreRecord[]> {
  try {
    let snap;
    if (account.role === 'super_admin') {
      snap = await getDocs(collection(db, 'centres'));
    } else if (
      account.role === 'org_admin' ||
      account.role === 'reviewer' ||
      account.role === 'inspector'
    ) {
      if (account.assignedOrgId === 'all') {
        snap = await getDocs(collection(db, 'centres'));
      } else {
        snap = await getDocs(
          query(collection(db, 'centres'), where('organization_id', '==', account.assignedOrgId))
        );
      }
    } else {
      snap = await getDocs(
        query(collection(db, 'centres'), where('directorEmail', '==', account.email))
      );
    }
    return snap.docs
      .map((d) => mapCentreDoc(d.id, d.data()))
      .filter((c) => {
        if (
          account.role === 'org_admin' ||
          account.role === 'reviewer' ||
          account.role === 'inspector'
        ) {
          return account.assignedOrgId === 'all' || c.organization_id === account.assignedOrgId;
        }
        return true;
      })
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'centres');
  }
}

export async function lookupDirectorCentreByCode(
  directorEmail: string,
  codeOrTempReg: string,
  role?: UserRole
): Promise<{
  status: 'FOUND' | 'NOT_FOUND';
  centre: CentreRecord | null;
  allDirectorCentres: CentreRecord[];
}> {
  const normEmail = directorEmail.trim().toLowerCase();
  const normCode = codeOrTempReg.trim().toUpperCase();
  try {
    const snap =
      role === 'super_admin' || role === 'org_admin'
        ? await getDocs(collection(db, 'centres'))
        : await getDocs(
            query(collection(db, 'centres'), where('directorEmail', '==', normEmail))
          );
    const list = snap.docs
      .map((d) => mapCentreDoc(d.id, d.data()))
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    const match =
      list.find(
        (c) =>
          c.centreCode.trim().toUpperCase() === normCode ||
          (c.tempRegNumber && c.tempRegNumber.trim().toUpperCase() === normCode)
      ) || null;
    return {
      status: match ? 'FOUND' : 'NOT_FOUND',
      centre: match,
      allDirectorCentres: list,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'centres');
  }
}

export async function saveCentreRecord(
  centre: CentreRecord,
  isNew: boolean,
  actorRole: UserRole = 'org_admin'
): Promise<CentreRecord> {
  try {
    const orgAccessEmails = await computeOrgAccessEmails(centre.organization_id, actorRole);
    const payload = {
      id: centre.id,
      organization_id: centre.organization_id,
      centreCode: centre.centreCode.trim().toUpperCase(),
      tempRegNumber: centre.tempRegNumber.trim().toUpperCase(),
      centreName: centre.centreName.trim(),
      directorEmail: centre.directorEmail.trim().toLowerCase(),
      centreStatus: centre.centreStatus,
      gpsStatus: centre.gpsStatus,
      gpsRadiusMeters: Math.max(10, Math.min(5000, Number(centre.gpsRadiusMeters || 50))),
      orgAccessEmails,
      data: centre.data,
      createdAt: isNew ? serverTimestamp() : Timestamp.fromDate(new Date(centre.createdAt)),
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'centres', centre.id), payload);
    return {
      ...centre,
      centreCode: payload.centreCode,
      tempRegNumber: payload.tempRegNumber,
      directorEmail: payload.directorEmail,
      gpsRadiusMeters: payload.gpsRadiusMeters,
      orgAccessEmails,
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `centres/${centre.id}`);
  }
}

export async function submitDirectorInitialGps(
  centre: CentreRecord,
  coords: { lat: number; lng: number; accuracy: number; suspiciousFlags?: string[] },
  directorEmail: string
): Promise<CentreRecord> {
  const session = await verifyActiveAuthSession(false);
  if (!session.ok) {
    throw new FirebaseDiagnosticError({
      category: session.category || 'Authentication required',
      code: 'auth/session-invalid',
      message: session.message || 'Authentication required before GPS submission.',
      requiresReauth: true,
      operation: OperationType.UPDATE,
      path: `centres/${centre.id}`,
    });
  }
  const nowIso = new Date().toISOString();
  const nextData = {
    ...centre.data,
    pendingGps: {
      lat: coords.lat,
      lng: coords.lng,
      accuracy: coords.accuracy,
      capturedAt: nowIso,
      capturedByEmail: directorEmail.toLowerCase(),
      suspiciousFlags: coords.suspiciousFlags || [],
    },
  };
  try {
    await updateDoc(doc(db, 'centres', centre.id), {
      gpsStatus: 'PENDING_VERIFICATION',
      data: nextData,
      updatedAt: serverTimestamp(),
    });
    return {
      ...centre,
      gpsStatus: 'PENDING_VERIFICATION',
      data: nextData,
      updatedAt: nowIso,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `centres/${centre.id}`);
  }
}

// ============================================================================
// Firebase Storage Helper (Canonical Organization/Centre/Inspection Tree)
// ============================================================================
function storageCategoryForAsset(kind: InspectionMediaAsset['kind']): string {
  if (kind === 'identity_doc') return 'identity_docs';
  if (kind === 'signature') return 'signatures';
  return 'photos';
}

async function uploadMediaToServerApi(params: {
  orgId: OrganizationId;
  centreId: string;
  inspectionId: string;
  category: 'photos' | 'identity_docs' | 'signatures' | 'reports';
  fileName: string;
  blob: Blob;
}): Promise<{ uploaded: boolean; storagePath?: string; downloadUrl?: string; reason?: string }> {
  if (typeof window === 'undefined' || !auth.currentUser) {
    return { uploaded: false, reason: 'No signed-in user for server upload.' };
  }
  try {
    const idToken = await auth.currentUser.getIdToken();
    const base64Data = await blobToBase64(params.blob);
    const res = await fetch('/api/media/upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        orgId: params.orgId,
        centreId: params.centreId,
        inspectionId: params.inspectionId,
        category: params.category,
        fileName: params.fileName,
        contentType: params.blob.type || 'image/jpeg',
        base64Data,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      storagePath?: string;
      downloadUrl?: string;
      error?: string;
    };
    if (!res.ok || !json.ok || !json.downloadUrl) {
      return {
        uploaded: false,
        reason: json.error || `Server media upload HTTP ${res.status}`,
      };
    }
    return {
      uploaded: true,
      storagePath: json.storagePath,
      downloadUrl: json.downloadUrl,
    };
  } catch (err) {
    return {
      uploaded: false,
      reason: err instanceof Error ? err.message : 'Server media upload network failure.',
    };
  }
}

export async function uploadBlobToStorageSafe(params: {
  orgId: OrganizationId;
  centreId: string;
  inspectionId: string;
  category: 'photos' | 'identity_docs' | 'signatures' | 'reports';
  fileName: string;
  blob: Blob;
}): Promise<{
  uploaded: boolean;
  storagePath?: string;
  downloadUrl?: string;
  driveFileId?: string;
  driveWebViewLink?: string;
  reason?: string;
}> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { uploaded: false, reason: 'Offline — Storage upload deferred.' };
  }
  if (params.blob.size > 10 * 1024 * 1024) {
    return {
      uploaded: false,
      reason: `File size ${Math.round(params.blob.size / 1024)}KB exceeds 10MB upload limit.`,
    };
  }

  // 1. Primary reliable Server Upload (/api/media/upload) + Optional Google Drive backup in parallel
  const [serverRes, driveRes] = await Promise.all([
    uploadMediaToServerApi(params),
    getWorkspaceAccessToken()
      ? uploadMediaToGoogleDrive({
          orgId: params.orgId,
          inspectionId: params.inspectionId,
          category: params.category,
          fileName: params.fileName,
          blob: params.blob,
        })
      : Promise.resolve({ uploaded: false } as {
          uploaded: boolean;
          fileId?: string;
          webViewLink?: string;
        }),
  ]);

  const driveExtra =
    driveRes.uploaded && driveRes.fileId
      ? { driveFileId: driveRes.fileId, driveWebViewLink: driveRes.webViewLink }
      : {};

  // 2. Also attempt Firebase Storage if file <= 5MB (non-blocking if server upload succeeded)
  if (params.blob.size <= MAX_STORAGE_BYTES) {
    const safeName = params.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `organizations/${params.orgId}/centres/${params.centreId}/inspections/${params.inspectionId}/${params.category}/${safeName}`;
    const storageRef = ref(storage, storagePath);

    try {
      const downloadUrl = await Promise.race([
        uploadBytes(storageRef, params.blob, {
          contentType: params.blob.type || 'application/octet-stream',
        }).then((snap) => getDownloadURL(snap.ref)),
        new Promise<string>((_, reject) =>
          setTimeout(() => reject(new Error('Storage upload timeout')), serverRes.uploaded ? 2500 : 5000)
        ),
      ]);
      return { uploaded: true, storagePath, downloadUrl, ...driveExtra };
    } catch (err) {
      if (serverRes.uploaded) {
        return { ...serverRes, ...driveExtra };
      }
      if (driveRes.uploaded && driveRes.webViewLink) {
        return {
          uploaded: true,
          storagePath: `gdrive://${driveRes.fileId}`,
          downloadUrl: driveRes.webViewLink,
          ...driveExtra,
        };
      }
      const classified = classifyFirebaseError(err, 'storage_upload', storagePath);
      recordDiagnosticEvent({
        ok: false,
        category: classified.category,
        code: classified.code,
        operation: 'storage_upload',
        target: storagePath,
        inspectionId: params.inspectionId,
        message: classified.userMessage,
      });
      return { uploaded: false, reason: serverRes.reason || classified.userMessage };
    }
  }

  return { ...serverRes, ...driveExtra };
}

// ============================================================================
// Inspections & Media Assets (Dual Layer + Offline Queue + Atomic Submit)
// ============================================================================
function mapInspectionDoc(id: string, data: Record<string, unknown>): InspectionSubmission {
  const isoUpdated = toIsoString(data.updatedAt);
  return {
    id,
    inspectionId: String(data.inspectionId || id),
    organization_id: data.organization_id as OrganizationId,
    centreId: String(data.centreId || ''),
    centreCode: String(data.centreCode || ''),
    centreName: String(data.centreName || ''),
    ownerUid: String(data.ownerUid || ''),
    directorEmail: String(data.directorEmail || '').toLowerCase(),
    status: data.status as InspectionSubmission['status'],
    formVersion: Number(data.formVersion || 1),
    overallScore: Number(data.overallScore || 0),
    syncStatus: 'cloud',
    lastSyncedAt: isoUpdated,
    assignedInspectorEmail: data.assignedInspectorEmail
      ? String(data.assignedInspectorEmail).toLowerCase()
      : undefined,
    assignedInspectorName: data.assignedInspectorName
      ? String(data.assignedInspectorName)
      : undefined,
    inspectorStatus: (data.inspectorStatus ||
      (data.assignedInspectorEmail ? 'ASSIGNED' : 'UNASSIGNED')) as InspectionSubmission['inspectorStatus'],
    emailDeliveryStatus: (data.emailDeliveryStatus ||
      'NOT_SENT') as InspectionSubmission['emailDeliveryStatus'],
    orgAccessEmails: Array.isArray(data.orgAccessEmails) ? (data.orgAccessEmails as string[]) : [],
    reportData: data.reportData as InspectionSubmission['reportData'],
    createdAt: toIsoString(data.createdAt),
    updatedAt: isoUpdated,
    submittedAt: data.submittedAt ? String(data.submittedAt) : null,
  };
}

export async function listInspectionsForAccount(
  account: UserAccount
): Promise<InspectionSubmission[]> {
  try {
    let snap;
    if (account.role === 'super_admin') {
      snap = await getDocs(collection(db, 'inspections'));
    } else if (
      account.role === 'org_admin' ||
      account.role === 'reviewer' ||
      account.role === 'inspector'
    ) {
      if (account.assignedOrgId === 'all') {
        snap = await getDocs(collection(db, 'inspections'));
      } else {
        snap = await getDocs(
          query(collection(db, 'inspections'), where('organization_id', '==', account.assignedOrgId))
        );
      }
    } else {
      snap = await getDocs(
        query(collection(db, 'inspections'), where('directorEmail', '==', account.email))
      );
    }
    const cloudRows = snap.docs
      .map((d) => mapInspectionDoc(d.id, d.data()))
      .filter((row) => {
        if (account.role === 'org_admin' || account.role === 'reviewer') {
          return account.assignedOrgId === 'all' || row.organization_id === account.assignedOrgId;
        }
        if (account.role === 'inspector') {
          const orgOk =
            account.assignedOrgId === 'all' || row.organization_id === account.assignedOrgId;
          if (!orgOk) return false;
          const explicitlyAssignedToMe =
            row.assignedInspectorEmail?.toLowerCase() === account.email.toLowerCase();
          const hasCentreScope =
            Array.isArray(account.assignedCentreIds) && account.assignedCentreIds.length > 0;
          if (hasCentreScope) {
            return explicitlyAssignedToMe || account.assignedCentreIds!.includes(row.centreId);
          }
          // If no per-centre filter configured, show inspections explicitly assigned or all submitted org inspections
          return explicitlyAssignedToMe || row.status !== 'draft';
        }
        return true;
      });

    // Merge local IndexedDB drafts for Director & Super Admin without overwriting unsynced local changes
    if (account.role === 'director' || account.role === 'super_admin') {
      const localRows = await getLocalInspectionsForEmail(account.email);
      const merged: Record<string, InspectionSubmission> = {};
      for (const l of localRows) merged[l.id] = l;
      for (const c of cloudRows) {
        const existing = merged[c.id];
        if (
          !existing ||
          c.status !== 'draft' ||
          existing.syncStatus === 'cloud' ||
          new Date(c.updatedAt).getTime() >= new Date(existing.updatedAt).getTime()
        ) {
          merged[c.id] = c;
        }
      }
      return Object.values(merged).sort(
        (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      );
    }

    return cloudRows.sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
  } catch (err) {
    if (account.role === 'director' || account.role === 'super_admin') {
      return await getLocalInspectionsForEmail(account.email);
    }
    handleFirestoreError(err, OperationType.LIST, 'inspections');
  }
}

export async function syncSingleMediaAsset(params: {
  asset: InspectionMediaAsset;
  centreId: string;
  orgAccessEmails: string[];
}): Promise<InspectionMediaAsset> {
  const { asset, centreId, orgAccessEmails } = params;
  if (!asset.dataUrl || asset.dataUrl.length < 10) {
    throw new FirebaseDiagnosticError({
      category: 'Validation failed',
      code: 'media/empty-payload',
      message: `Attachment "${asset.metadata.label}" has empty image data. Please recapture it.`,
      requiresReauth: false,
      operation: OperationType.WRITE,
      path: `inspections/${asset.inspectionId}/media/${asset.id}`,
    });
  }
  if (asset.dataUrl.length > MAX_FIRESTORE_MEDIA_LEN) {
    incrementFailedUploadCount();
    throw new FirebaseDiagnosticError({
      category: 'Validation failed',
      code: 'media/payload-too-large',
      message: `Attachment "${asset.metadata.label}" (${Math.round(asset.dataUrl.length / 1024)}KB) exceeds the 545KB limit. Please retake at lower size.`,
      requiresReauth: false,
      operation: OperationType.WRITE,
      path: `inspections/${asset.inspectionId}/media/${asset.id}`,
    });
  }

  let storagePath = asset.storagePath;
  let downloadUrl = asset.downloadUrl;
  let updatedMetadata = asset.metadata;

  if (!storagePath || !downloadUrl || (!asset.metadata.driveFileId && Boolean(getWorkspaceAccessToken()))) {
    const category = storageCategoryForAsset(asset.kind) as
      | 'photos'
      | 'identity_docs'
      | 'signatures';
    const ext = asset.dataUrl.startsWith('data:image/png') ? 'png' : 'jpg';
    const blob = dataUrlToBlob(asset.dataUrl);
    const upRes = await uploadBlobToStorageSafe({
      orgId: asset.organization_id,
      centreId,
      inspectionId: asset.inspectionId,
      category,
      fileName: `${asset.categoryKey}_${asset.id}.${ext}`,
      blob,
    });
    if (upRes.uploaded && upRes.storagePath && upRes.downloadUrl) {
      storagePath = storagePath || upRes.storagePath;
      downloadUrl = downloadUrl || upRes.downloadUrl;
    }
    if (upRes.driveFileId) {
      updatedMetadata = {
        ...asset.metadata,
        driveFileId: upRes.driveFileId,
        ...(upRes.driveWebViewLink ? { driveWebViewLink: upRes.driveWebViewLink } : {}),
      };
    }
  }

  const currentUid = auth.currentUser?.uid || asset.ownerUid;
  const mediaRef = doc(db, 'inspections', asset.inspectionId, 'media', asset.id);
  try {
    const mSnap = await getDoc(mediaRef);
    if (!mSnap.exists()) {
      await setDoc(mediaRef, {
        id: asset.id,
        inspectionId: asset.inspectionId,
        organization_id: asset.organization_id,
        ownerUid: currentUid,
        directorEmail: asset.directorEmail.toLowerCase(),
        kind: asset.kind,
        categoryKey: asset.categoryKey,
        isSensitive: asset.isSensitive,
        dataUrl: asset.dataUrl,
        ...(storagePath ? { storagePath } : {}),
        ...(downloadUrl ? { downloadUrl } : {}),
        metadata: updatedMetadata,
        orgAccessEmails,
        createdAt: serverTimestamp(),
      });
    } else if (
      (storagePath && !mSnap.data().storagePath) ||
      (downloadUrl && !mSnap.data().downloadUrl) ||
      (updatedMetadata.driveFileId && !mSnap.data().metadata?.driveFileId)
    ) {
      await updateDoc(mediaRef, {
        ...(storagePath ? { storagePath } : {}),
        ...(downloadUrl ? { downloadUrl } : {}),
        metadata: updatedMetadata,
        orgAccessEmails,
      });
    }

    const updatedAsset: InspectionMediaAsset = {
      ...asset,
      ownerUid: currentUid,
      ...(storagePath ? { storagePath } : {}),
      ...(downloadUrl ? { downloadUrl } : {}),
      metadata: updatedMetadata,
      orgAccessEmails,
    };
    await saveMediaLocal(updatedAsset);
    await dequeueSyncItem(`media_${asset.id}`);
    return updatedAsset;
  } catch (err) {
    incrementFailedUploadCount();
    await enqueueSyncItem({
      id: `media_${asset.id}`,
      itemType: 'media',
      inspectionId: asset.inspectionId,
      mediaId: asset.id,
      centreId,
      lastError: err instanceof Error ? err.message : 'Media upload failed',
    });
    handleFirestoreError(err, OperationType.WRITE, `inspections/${asset.inspectionId}/media/${asset.id}`);
  }
}

export async function syncInspectionToCloud(
  sub: InspectionSubmission,
  mediaList: InspectionMediaAsset[],
  options?: { actorRole?: UserRole }
): Promise<InspectionSubmission> {
  // Always persist locally first — never lose user work
  await saveInspectionLocal(sub);

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const offlineMsg = 'Network unavailable: Changes saved locally and queued for automatic cloud sync.';
    await enqueueSyncItem({
      id: `insp_${sub.id}`,
      itemType: 'inspection',
      inspectionId: sub.id,
      centreId: sub.centreId,
      lastError: offlineMsg,
    });
    incrementFailedSyncCount();
    const localMarked: InspectionSubmission = {
      ...sub,
      syncStatus: 'sync_error',
      syncErrorMessage: offlineMsg,
    };
    await saveInspectionLocal(localMarked);
    throw new FirebaseDiagnosticError({
      category: 'Network unavailable',
      code: 'network-unavailable',
      message: offlineMsg,
      requiresReauth: false,
      operation: OperationType.WRITE,
      path: `inspections/${sub.id}`,
    });
  }

  const session = await verifyActiveAuthSession(true);
  if (!session.ok || !session.uid || !session.email) {
    const authErrMsg = session.message || 'Authentication required to sync inspection draft.';
    incrementFailedSyncCount();
    await enqueueSyncItem({
      id: `insp_${sub.id}`,
      itemType: 'inspection',
      inspectionId: sub.id,
      centreId: sub.centreId,
      lastError: authErrMsg,
    });
    await saveInspectionLocal({
      ...sub,
      syncStatus: 'sync_error',
      syncErrorMessage: authErrMsg,
    });
    throw new FirebaseDiagnosticError({
      category: session.category || 'Authentication required',
      code: 'auth/session-invalid',
      message: authErrMsg,
      requiresReauth: true,
      operation: OperationType.WRITE,
      path: `inspections/${sub.id}`,
    });
  }

  try {
    const orgAccessEmails = await computeOrgAccessEmails(sub.organization_id, options?.actorRole || 'director');
    const inspRef = doc(db, 'inspections', sub.id);
    const existingSnap = await getDoc(inspRef);

    // Draft sync ALWAYS keeps editable status ('draft' or 'clarification_required');
    // transitioning to 'submitted' is exclusively handled atomically in submitInspectionAtomically().
    const editableStatus: 'draft' | 'clarification_required' =
      sub.status === 'clarification_required' ? 'clarification_required' : 'draft';
    const isSuperAdminActor =
      options?.actorRole === 'super_admin' || session.email === SUPER_ADMIN_BOOTSTRAP_EMAIL;
    let resolvedDirectorEmail = sub.directorEmail.toLowerCase();

    if (!existingSnap.exists()) {
      // Verify centre ownership before create so any mismatch surfaces a clear diagnostic message
      const centreRef = doc(db, 'centres', sub.centreId);
      const centreSnap = await getDoc(centreRef);
      if (!centreSnap.exists()) {
        throw new FirebaseDiagnosticError({
          category: 'Centre access denied',
          code: 'permission-denied/centre-not-found',
          message: 'Centre access denied: Registered centre record not found in cloud.',
          requiresReauth: false,
          operation: OperationType.CREATE,
          path: `inspections/${sub.id}`,
        });
      }
      const cData = centreSnap.data();
      if (cData.organization_id !== sub.organization_id) {
        throw new FirebaseDiagnosticError({
          category: 'Organization mismatch',
          code: 'permission-denied/org-mismatch',
          message: 'Organization mismatch between inspection draft and assigned centre.',
          requiresReauth: false,
          operation: OperationType.CREATE,
          path: `inspections/${sub.id}`,
        });
      }
      const centreDirectorEmail = String(cData.directorEmail || '').toLowerCase();
      if (!isSuperAdminActor && centreDirectorEmail !== session.email) {
        throw new FirebaseDiagnosticError({
          category: 'Centre access denied',
          code: 'permission-denied/centre-email-mismatch',
          message: 'Centre access denied: Your logged-in email does not match the registered Director email.',
          requiresReauth: false,
          operation: OperationType.CREATE,
          path: `inspections/${sub.id}`,
        });
      }
      resolvedDirectorEmail = isSuperAdminActor
        ? centreDirectorEmail || session.email
        : session.email;

      await setDoc(inspRef, {
        id: sub.id,
        inspectionId: sub.inspectionId,
        organization_id: sub.organization_id,
        centreId: sub.centreId,
        centreCode: sub.centreCode,
        centreName: sub.centreName,
        ownerUid: session.uid,
        directorEmail: resolvedDirectorEmail,
        status: editableStatus,
        formVersion: sub.formVersion,
        overallScore: sub.overallScore,
        orgAccessEmails,
        reportData: sub.reportData,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        submittedAt: null,
      });
    } else {
      const cloudData = existingSnap.data();
      resolvedDirectorEmail = String(cloudData.directorEmail || sub.directorEmail).toLowerCase();
      const cloudStatus = cloudData.status as InspectionSubmission['status'];
      if (cloudStatus !== 'draft' && cloudStatus !== 'clarification_required') {
        const lockedSynced = mapInspectionDoc(existingSnap.id, cloudData);
        await saveInspectionLocal(lockedSynced);
        await dequeueSyncItem(`insp_${sub.id}`);
        throw new FirebaseDiagnosticError({
          category: 'Validation failed',
          code: 'failed-precondition/already-submitted',
          message: `This inspection is already in "${cloudStatus.toUpperCase()}" status and cannot be modified as a draft.`,
          requiresReauth: false,
          operation: OperationType.UPDATE,
          path: `inspections/${sub.id}`,
        });
      }

      const updateFields: Record<string, unknown> = {
        status: cloudStatus === 'clarification_required' ? 'clarification_required' : editableStatus,
        formVersion: sub.formVersion,
        overallScore: sub.overallScore,
        reportData: sub.reportData,
        orgAccessEmails,
        updatedAt: serverTimestamp(),
        submittedAt: sub.submittedAt ?? null,
      };
      if (cloudData.ownerUid !== session.uid) {
        updateFields.ownerUid = session.uid;
      }

      await updateDoc(inspRef, updateFields);
    }

    // Sync all media items strictly while parent inspection is still in editable status
    for (const asset of mediaList) {
      await syncSingleMediaAsset({
        asset: {
          ...asset,
          directorEmail: resolvedDirectorEmail,
        },
        centreId: sub.centreId,
        orgAccessEmails,
      });
    }

    const nowIso = new Date().toISOString();
    const synced: InspectionSubmission = {
      ...sub,
      ownerUid: session.uid,
      directorEmail: resolvedDirectorEmail,
      status: existingSnap.exists()
        ? ((existingSnap.data().status as InspectionSubmission['status']) === 'clarification_required'
            ? 'clarification_required'
            : editableStatus)
        : editableStatus,
      syncStatus: 'cloud',
      syncErrorMessage: undefined,
      lastSyncedAt: nowIso,
      orgAccessEmails,
      updatedAt: nowIso,
    };
    await saveInspectionLocal(synced);
    await dequeueSyncItem(`insp_${sub.id}`);
    markSuccessfulCloudSync(nowIso);
    recordDiagnosticEvent({
      ok: true,
      category: 'Sync succeeded',
      code: 'ok',
      operation: 'sync_draft',
      target: `inspections/${sub.id}`,
      inspectionId: sub.id,
      message: `Draft synced with ${mediaList.length} attachment(s).`,
    });
    return synced;
  } catch (err) {
    incrementFailedSyncCount();
    const classified =
      err instanceof FirebaseDiagnosticError
        ? {
            category: err.category,
            code: err.code,
            userMessage: err.message,
            requiresReauth: err.requiresReauth,
          }
        : classifyFirebaseError(err, OperationType.WRITE, `inspections/${sub.id}`);

    await enqueueSyncItem({
      id: `insp_${sub.id}`,
      itemType: 'inspection',
      inspectionId: sub.id,
      centreId: sub.centreId,
      lastError: classified.userMessage,
    });
    await saveInspectionLocal({
      ...sub,
      syncStatus: 'sync_error',
      syncErrorMessage: classified.userMessage,
    });
    recordDiagnosticEvent({
      ok: false,
      category: classified.category,
      code: classified.code,
      operation: OperationType.WRITE,
      target: `inspections/${sub.id}`,
      inspectionId: sub.id,
      message: classified.userMessage,
    });
    if (err instanceof FirebaseDiagnosticError) throw err;
    throw new FirebaseDiagnosticError({
      category: classified.category,
      code: classified.code,
      message: classified.userMessage,
      requiresReauth: classified.requiresReauth,
      operation: OperationType.WRITE,
      path: `inspections/${sub.id}`,
    });
  }
}

let flushInProgress = false;
export async function flushOfflineSyncQueue(actorRole: UserRole = 'director'): Promise<{
  flushedCount: number;
  remainingCount: number;
  lastError?: string;
}> {
  if (flushInProgress || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    const q = await listSyncQueue();
    return { flushedCount: 0, remainingCount: q.length };
  }
  flushInProgress = true;
  let flushedCount = 0;
  let lastError: string | undefined;
  try {
    const queue = await listSyncQueue();
    const inspItems = queue.filter((q) => q.itemType === 'inspection');
    for (const item of inspItems) {
      const localInsp = await getLocalInspectionById(item.inspectionId);
      if (!localInsp) {
        await dequeueSyncItem(item.id);
        continue;
      }
      const localMedia = await getMediaLocalForInspection(item.inspectionId);
      try {
        await syncInspectionToCloud(localInsp, localMedia, { actorRole });
        flushedCount += 1;
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Retry failed';
      }
    }

    // Flush any standalone queued media assets
    const remainingAfterInsp = (await listSyncQueue()).filter((q) => q.itemType === 'media');
    for (const mItem of remainingAfterInsp) {
      if (!mItem.mediaId) {
        await dequeueSyncItem(mItem.id);
        continue;
      }
      const mediaList = await getMediaLocalForInspection(mItem.inspectionId);
      const asset = mediaList.find((m) => m.id === mItem.mediaId);
      const localInsp = await getLocalInspectionById(mItem.inspectionId);
      if (!asset || !localInsp) {
        await dequeueSyncItem(mItem.id);
        continue;
      }
      try {
        const orgAccessEmails = await computeOrgAccessEmails(localInsp.organization_id, actorRole);
        await syncSingleMediaAsset({
          asset,
          centreId: localInsp.centreId,
          orgAccessEmails,
        });
        flushedCount += 1;
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Media retry failed';
      }
    }

    const finalQueue = await listSyncQueue();
    return { flushedCount, remainingCount: finalQueue.length, lastError };
  } finally {
    flushInProgress = false;
  }
}

export async function submitInspectionAtomically(params: {
  draft: InspectionSubmission;
  media: InspectionMediaAsset[];
  centre: CentreRecord;
  org: OrganizationConfig;
  account: UserAccount;
  onStepProgress?: (stepMessage: string) => void;
  generatePdfFn: (
    submittedInsp: InspectionSubmission,
    media: InspectionMediaAsset[]
  ) => Promise<{ blob: Blob; url: string; fileName: string }>;
}): Promise<{
  submittedInspection: InspectionSubmission;
  pdfResult: { blob: Blob; url: string; fileName: string };
  reportRecord: InspectionReportRecord | null;
  warnings: string[];
}> {
  const { draft, media, centre, org, account, onStepProgress, generatePdfFn } = params;
  const warnings: string[] = [];

  // 1. Verify fresh Firebase Auth session & role/centre match
  onStepProgress?.('Step 1/5: Verifying authenticated session & centre permissions...');
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new FirebaseDiagnosticError({
      category: 'Network unavailable',
      code: 'network-unavailable',
      message: 'Internet connection required for Final Submission. Your draft and captures are safely backed up locally.',
      requiresReauth: false,
      operation: 'submit',
      path: `inspections/${draft.id}`,
    });
  }

  const session = await verifyActiveAuthSession(true);
  if (!session.ok || !session.uid || !session.email) {
    throw new FirebaseDiagnosticError({
      category: session.category || 'Authentication required',
      code: 'auth/session-invalid',
      message: session.message || 'Session expired. Please re-authenticate; your local draft is preserved.',
      requiresReauth: true,
      operation: 'submit',
      path: `inspections/${draft.id}`,
    });
  }

  if (centre.organization_id !== org.id || draft.organization_id !== org.id) {
    throw new FirebaseDiagnosticError({
      category: 'Organization mismatch',
      code: 'permission-denied/org-mismatch',
      message: 'Organization mismatch detected between active centre and inspection draft.',
      requiresReauth: false,
      operation: 'submit',
      path: `inspections/${draft.id}`,
    });
  }

  const isSuperAdminActor =
    account.role === 'super_admin' || session.email === SUPER_ADMIN_BOOTSTRAP_EMAIL;

  if (!isSuperAdminActor && centre.directorEmail.toLowerCase() !== session.email) {
    throw new FirebaseDiagnosticError({
      category: 'Centre access denied',
      code: 'permission-denied/centre-email-mismatch',
      message: 'Centre access denied: Authenticated user email does not match the registered Director Email for this centre.',
      requiresReauth: false,
      operation: 'submit',
      path: `inspections/${draft.id}`,
    });
  }

  // 2. Sync draft & ALL media assets while parent status is still editable ('draft' or 'clarification_required')
  onStepProgress?.('Step 2/5: Syncing draft & verifying all photos, ID docs & 4 signatures...');
  const syncedEditable = await syncInspectionToCloud(
    {
      ...draft,
      status: draft.status === 'clarification_required' ? 'clarification_required' : 'draft',
    },
    media,
    { actorRole: account.role }
  );

  // Verify every required media asset is actually persisted in Firestore before locking status
  const cloudMediaSnap = await getDocs(
    isSuperAdminActor
      ? collection(db, 'inspections', syncedEditable.id, 'media')
      : query(
          collection(db, 'inspections', syncedEditable.id, 'media'),
          where('directorEmail', '==', syncedEditable.directorEmail)
        )
  );
  const persistedIds = new Set(cloudMediaSnap.docs.map((d) => d.id));
  const missingMedia = media.filter((m) => !persistedIds.has(m.id));
  if (missingMedia.length > 0) {
    throw new FirebaseDiagnosticError({
      category: 'Validation failed',
      code: 'media/incomplete-sync',
      message: `${missingMedia.length} attachment(s) could not be verified in cloud storage (${missingMedia[0].metadata.label}). Submission paused to prevent incomplete records.`,
      requiresReauth: false,
      operation: OperationType.WRITE,
      path: `inspections/${syncedEditable.id}/media`,
    });
  }

  // 3. Atomic Firestore Transaction transitioning status -> 'submitted' (prevents duplicates & partial failure)
  onStepProgress?.('Step 3/5: Committing atomic submission transaction...');
  const nowIso = new Date().toISOString();
  const finalScore = calculateOverallScore(syncedEditable.reportData.sectionRatings);
  const orgAccessEmails =
    syncedEditable.orgAccessEmails && syncedEditable.orgAccessEmails.length > 0
      ? syncedEditable.orgAccessEmails
      : await computeOrgAccessEmails(org.id, account.role);

  const inspRef = doc(db, 'inspections', syncedEditable.id);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(inspRef);
      if (!snap.exists()) {
        throw new FirebaseDiagnosticError({
          category: 'Validation failed',
          code: 'not-found/inspection',
          message: 'Inspection document could not be located during transaction.',
          requiresReauth: false,
          operation: OperationType.UPDATE,
          path: `inspections/${syncedEditable.id}`,
        });
      }
      const data = snap.data();
      if (data.status === 'submitted' || data.status === 'admin_reviewed' || data.status === 'approved') {
        throw new FirebaseDiagnosticError({
          category: 'Validation failed',
          code: 'already-exists/duplicate-submission',
          message: `Duplicate submission blocked: Inspection ${syncedEditable.inspectionId} is already "${String(data.status).toUpperCase()}".`,
          requiresReauth: false,
          operation: OperationType.UPDATE,
          path: `inspections/${syncedEditable.id}`,
        });
      }
      if (
        !isSuperAdminActor &&
        data.ownerUid !== session.uid &&
        String(data.directorEmail || '').toLowerCase() !== session.email
      ) {
        throw new FirebaseDiagnosticError({
          category: 'Centre access denied',
          code: 'permission-denied/owner-mismatch',
          message: 'Centre access denied: Authenticated user does not match the inspection owner.',
          requiresReauth: false,
          operation: OperationType.UPDATE,
          path: `inspections/${syncedEditable.id}`,
        });
      }

      tx.update(inspRef, {
        status: 'submitted',
        ownerUid: session.uid,
        overallScore: finalScore,
        reportData: syncedEditable.reportData,
        orgAccessEmails,
        submittedAt: nowIso,
        updatedAt: serverTimestamp(),
      });
    });
  } catch (err) {
    if (err instanceof FirebaseDiagnosticError) throw err;
    handleFirestoreError(err, OperationType.UPDATE, `inspections/${syncedEditable.id}`);
  }

  const submittedInspection: InspectionSubmission = {
    ...syncedEditable,
    status: 'submitted',
    overallScore: finalScore,
    submittedAt: nowIso,
    updatedAt: nowIso,
    lastSyncedAt: nowIso,
    syncStatus: 'cloud',
    syncErrorMessage: undefined,
  };
  await saveInspectionLocal(submittedInspection);
  markSuccessfulCloudSync(nowIso);

  // 4. Generate official A4 PDF & persist report metadata record
  onStepProgress?.('Step 4/5: Generating A4 PDF report & recording submission archive...');
  const pdfResult = await generatePdfFn(submittedInspection, media);
  let reportRecord: InspectionReportRecord | null = null;
  try {
    const reportId = normalizeId('rep');
    const storageUpload = await uploadBlobToStorageSafe({
      orgId: org.id,
      centreId: centre.id,
      inspectionId: submittedInspection.id,
      category: 'reports',
      fileName: pdfResult.fileName,
      blob: pdfResult.blob,
    });
    if (!storageUpload.uploaded && storageUpload.reason) {
      warnings.push(`PDF archived in local download; Storage archive note: ${storageUpload.reason}`);
    }

    await setDoc(doc(db, 'inspections', submittedInspection.id, 'reports', reportId), {
      id: reportId,
      inspectionId: submittedInspection.id,
      organization_id: org.id,
      centreId: centre.id,
      centreCode: centre.centreCode,
      ownerUid: session.uid,
      directorEmail: session.email,
      fileName: pdfResult.fileName.slice(0, 200),
      copyMode: 'director_copy',
      ...(storageUpload.storagePath ? { storagePath: storageUpload.storagePath } : {}),
      ...(storageUpload.downloadUrl ? { downloadUrl: storageUpload.downloadUrl } : {}),
      generatedAt: nowIso,
      orgAccessEmails,
      createdAt: serverTimestamp(),
    });

    reportRecord = {
      id: reportId,
      inspectionId: submittedInspection.id,
      organization_id: org.id,
      centreId: centre.id,
      centreCode: centre.centreCode,
      ownerUid: session.uid,
      directorEmail: session.email,
      fileName: pdfResult.fileName,
      copyMode: 'director_copy',
      storagePath: storageUpload.storagePath,
      downloadUrl: storageUpload.downloadUrl,
      generatedAt: nowIso,
      orgAccessEmails,
      createdAt: nowIso,
    };
  } catch (err) {
    warnings.push(
      `Report metadata record skipped: ${err instanceof Error ? err.message : 'Unknown error'}`
    );
  }

  // 5. Audit GPS check, Audit Log, and Org Admin Notification
  onStepProgress?.('Step 5/5: Logging submission audit trail & notifying Organization Admin...');
  if (submittedInspection.reportData.gpsLockCheck) {
    await recordGpsEvent({
      organization_id: org.id,
      centreCode: centre.centreCode,
      directorEmail: session.email,
      inspectionId: submittedInspection.id,
      eventType: 'SUBMISSION_CHECK',
      lat: submittedInspection.reportData.gpsLockCheck.lat,
      lng: submittedInspection.reportData.gpsLockCheck.lng,
      accuracy: submittedInspection.reportData.gpsLockCheck.accuracy,
      distanceMeters: submittedInspection.reportData.gpsLockCheck.distanceMeters,
      withinRadius: submittedInspection.reportData.gpsLockCheck.withinRadius,
    });
  }

  await writeAuditLog({
    organization_id: org.id,
    actorEmail: session.email,
    actorRole: account.role,
    action: 'INSPECTION_SUBMITTED',
    targetType: 'inspection',
    targetId: submittedInspection.id,
    details: `${centre.centreCode} (${centre.centreName}) submitted self-inspection ${submittedInspection.inspectionId} with score ${finalScore}%.`,
  });

  await emitNotificationAndEmail({
    org,
    recipientEmail: org.config.email,
    recipientRole: 'org_admin',
    title: `New Inspection Submitted: ${centre.centreCode}`,
    message: `${centre.centreName} (${centre.centreCode}) submitted inspection ${submittedInspection.inspectionId} (${finalScore}%) for Stage 1 Admin Review.`,
  });

  recordDiagnosticEvent({
    ok: true,
    category: 'Submission confirmed',
    code: 'ok',
    operation: 'atomic_submit',
    target: `inspections/${submittedInspection.id}`,
    inspectionId: submittedInspection.id,
    message: `Inspection ${submittedInspection.inspectionId} submitted atomically.`,
  });

  return { submittedInspection, pdfResult, reportRecord, warnings };
}

export async function updateInspectionWorkflowByStaff(params: {
  inspection: InspectionSubmission;
  nextStatus: InspectionSubmission['status'];
  reportData: InspectionSubmission['reportData'];
  actorRole?: UserRole;
}): Promise<InspectionSubmission> {
  try {
    const orgAccessEmails = await computeOrgAccessEmails(
      params.inspection.organization_id,
      params.actorRole || 'org_admin'
    );
    await updateDoc(doc(db, 'inspections', params.inspection.id), {
      status: params.nextStatus,
      reportData: params.reportData,
      orgAccessEmails,
      updatedAt: serverTimestamp(),
    });
    return {
      ...params.inspection,
      status: params.nextStatus,
      reportData: params.reportData,
      orgAccessEmails,
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `inspections/${params.inspection.id}`);
  }
}

export async function deleteDraftInspectionEverywhere(
  inspectionId: string
): Promise<void> {
  await deleteLocalInspection(inspectionId);
  try {
    const mediaSnap = await getDocs(collection(db, 'inspections', inspectionId, 'media'));
    for (const m of mediaSnap.docs) {
      await deleteDoc(m.ref).catch(() => {});
    }
    await deleteDoc(doc(db, 'inspections', inspectionId));
  } catch {
    // May not exist in cloud yet if local-only draft
  }
}

export async function saveMediaAssetDual(
  asset: InspectionMediaAsset,
  syncToCloudNow: boolean,
  centreId?: string,
  actorRole: UserRole = 'director'
): Promise<{ synced: boolean; asset: InspectionMediaAsset; error?: string }> {
  await saveMediaLocal(asset);
  await enqueueSyncItem({
    id: `media_${asset.id}`,
    itemType: 'media',
    inspectionId: asset.inspectionId,
    mediaId: asset.id,
    centreId,
  });

  if (!syncToCloudNow || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return { synced: false, asset };
  }

  try {
    const inspRef = doc(db, 'inspections', asset.inspectionId);
    const inspSnap = await getDoc(inspRef);
    if (!inspSnap.exists()) {
      const localInsp = await getLocalInspectionById(asset.inspectionId);
      if (localInsp) {
        await syncInspectionToCloud(localInsp, [asset], { actorRole });
        const refreshed = (await getMediaLocalForInspection(asset.inspectionId)).find(
          (m) => m.id === asset.id
        );
        return { synced: true, asset: refreshed || asset };
      }
      return { synced: false, asset };
    }
    const inspStatus = inspSnap.data().status;
    if (inspStatus !== 'draft' && inspStatus !== 'clarification_required') {
      return { synced: false, asset, error: 'Parent inspection is already submitted and locked.' };
    }
    const orgAccessEmails = await computeOrgAccessEmails(asset.organization_id, actorRole);
    const syncedAsset = await syncSingleMediaAsset({
      asset: {
        ...asset,
        directorEmail: String(inspSnap.data().directorEmail || asset.directorEmail).toLowerCase(),
      },
      centreId: centreId || String(inspSnap.data().centreId || ''),
      orgAccessEmails,
    });
    return { synced: true, asset: syncedAsset };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Cloud media upload deferred to draft sync.';
    console.warn('Cloud media upload deferred to draft sync:', msg);
    return { synced: false, asset, error: msg };
  }
}

export async function removeMediaAssetDual(
  inspectionId: string,
  mediaId: string
): Promise<void> {
  await deleteMediaLocal(mediaId);
  try {
    await deleteDoc(doc(db, 'inspections', inspectionId, 'media', mediaId));
  } catch {
    // May be local only
  }
}

export async function fetchMediaForInspection(
  inspectionId: string,
  account: UserAccount
): Promise<InspectionMediaAsset[]> {
  try {
    const colRef = collection(db, 'inspections', inspectionId, 'media');
    let q;
    if (account.role === 'super_admin') {
      q = query(colRef);
    } else if (account.role === 'reviewer' || account.role === 'inspector') {
      q = query(colRef, where('isSensitive', '==', false));
    } else if (account.role === 'org_admin') {
      q = query(colRef, where('orgAccessEmails', 'array-contains', account.email));
    } else {
      q = query(colRef, where('directorEmail', '==', account.email));
    }
    const snap = await getDocs(q);
    const cloudMedia: InspectionMediaAsset[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        inspectionId: String(data.inspectionId || inspectionId),
        organization_id: data.organization_id as OrganizationId,
        ownerUid: String(data.ownerUid || ''),
        directorEmail: String(data.directorEmail || ''),
        kind: data.kind as InspectionMediaAsset['kind'],
        categoryKey: String(data.categoryKey || ''),
        isSensitive: Boolean(data.isSensitive),
        dataUrl: String(data.dataUrl || ''),
        storagePath: data.storagePath ? String(data.storagePath) : undefined,
        downloadUrl: data.downloadUrl ? String(data.downloadUrl) : undefined,
        metadata: data.metadata as InspectionMediaAsset['metadata'],
        orgAccessEmails: Array.isArray(data.orgAccessEmails)
          ? (data.orgAccessEmails as string[])
          : [],
        createdAt: toIsoString(data.createdAt),
      };
    });

    if (account.role === 'director' || account.role === 'super_admin') {
      const local = await getMediaLocalForInspection(inspectionId);
      const mapObj: Record<string, InspectionMediaAsset> = {};
      for (const m of cloudMedia) mapObj[m.id] = m;
      for (const m of local) {
        const prev = mapObj[m.id];
        mapObj[m.id] = {
          ...m,
          ...(prev?.storagePath && !m.storagePath ? { storagePath: prev.storagePath } : {}),
          ...(prev?.downloadUrl && !m.downloadUrl ? { downloadUrl: prev.downloadUrl } : {}),
        };
      }
      return Object.values(mapObj);
    }
    return cloudMedia;
  } catch {
    if (account.role === 'director' || account.role === 'super_admin') {
      return await getMediaLocalForInspection(inspectionId);
    }
    return [];
  }
}

// ============================================================================
// GPS Events, T&C Acceptances, Certificates, Notifications, Audit Logs
// ============================================================================
export async function recordGpsEvent(
  event: Omit<GpsVerificationEvent, 'id' | 'createdAt'>,
  actorRole: UserRole = 'director'
): Promise<void> {
  const id = normalizeId('gps');
  try {
    const orgAccessEmails = await computeOrgAccessEmails(event.organization_id, actorRole);
    await setDoc(doc(db, 'gps_events', id), {
      id,
      organization_id: event.organization_id,
      centreCode: event.centreCode,
      directorEmail: event.directorEmail.toLowerCase(),
      ...(event.inspectionId ? { inspectionId: event.inspectionId } : {}),
      eventType: event.eventType,
      lat: event.lat,
      lng: event.lng,
      accuracy: event.accuracy,
      distanceMeters: event.distanceMeters,
      withinRadius: event.withinRadius,
      suspiciousFlags: event.suspiciousFlags || [],
      orgAccessEmails,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Could not log GPS event:', err);
  }
}

export async function recordTermsAcceptance(
  rec: Omit<TermsAcceptanceRecord, 'id' | 'createdAt'>,
  actorRole: UserRole = 'director'
): Promise<void> {
  const id = normalizeId('tc');
  try {
    const orgAccessEmails = await computeOrgAccessEmails(rec.organization_id, actorRole);
    await setDoc(doc(db, 'terms_acceptances', id), {
      id,
      organization_id: rec.organization_id,
      centreCode: rec.centreCode,
      directorEmail: rec.directorEmail.toLowerCase(),
      acceptedVersion: rec.acceptedVersion,
      acceptedAt: rec.acceptedAt,
      status: rec.status,
      orgAccessEmails,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Terms acceptance log skipped:', err);
  }
}

export async function listCertificatesForAccount(
  account: UserAccount
): Promise<CertificateRecord[]> {
  try {
    let snap;
    if (account.role === 'super_admin') {
      snap = await getDocs(collection(db, 'certificates'));
    } else if (account.role === 'org_admin' || account.role === 'reviewer') {
      snap = await getDocs(
        query(collection(db, 'certificates'), where('orgAccessEmails', 'array-contains', account.email))
      );
    } else {
      snap = await getDocs(
        query(collection(db, 'certificates'), where('directorEmail', '==', account.email))
      );
    }
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        organization_id: data.organization_id as OrganizationId,
        centreCode: String(data.centreCode || ''),
        centreName: String(data.centreName || ''),
        registrationNumber: String(data.registrationNumber || ''),
        certificateNumber: String(data.certificateNumber || ''),
        inspectionId: String(data.inspectionId || ''),
        directorEmail: String(data.directorEmail || '').toLowerCase(),
        issueDate: String(data.issueDate || ''),
        validUntil: String(data.validUntil || ''),
        authorizedSignatory: String(data.authorizedSignatory || ''),
        uploadedFileDataUrl: data.uploadedFileDataUrl ? String(data.uploadedFileDataUrl) : null,
        uploadedFileName: data.uploadedFileName ? String(data.uploadedFileName) : undefined,
        orgAccessEmails: Array.isArray(data.orgAccessEmails) ? (data.orgAccessEmails as string[]) : [],
        createdAt: toIsoString(data.createdAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'certificates');
  }
}

export async function issueCertificateRecord(
  cert: Omit<CertificateRecord, 'createdAt'>
): Promise<CertificateRecord> {
  try {
    const orgAccessEmails = await computeOrgAccessEmails(cert.organization_id, 'super_admin');
    await setDoc(doc(db, 'certificates', cert.id), {
      id: cert.id,
      organization_id: cert.organization_id,
      centreCode: cert.centreCode,
      centreName: cert.centreName,
      registrationNumber: cert.registrationNumber,
      certificateNumber: cert.certificateNumber,
      inspectionId: cert.inspectionId,
      directorEmail: cert.directorEmail.toLowerCase(),
      issueDate: cert.issueDate,
      validUntil: cert.validUntil,
      authorizedSignatory: cert.authorizedSignatory,
      uploadedFileDataUrl: cert.uploadedFileDataUrl || null,
      uploadedFileName: cert.uploadedFileName || '',
      orgAccessEmails,
      createdAt: serverTimestamp(),
    });
    return {
      ...cert,
      orgAccessEmails,
      createdAt: new Date().toISOString(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `certificates/${cert.id}`);
  }
}

export async function emitNotificationAndEmail(params: {
  org: OrganizationConfig;
  recipientEmail: string;
  recipientRole: string;
  title: string;
  message: string;
  actorRole?: UserRole;
}): Promise<{ emailStatus: string }> {
  const id = normalizeId('notif');
  let emailStatus = 'In-app notification saved.';
  try {
    const orgAccessEmails = await computeOrgAccessEmails(
      params.org.id,
      params.actorRole || 'director'
    );
    await setDoc(doc(db, 'notifications', id), {
      id,
      organization_id: params.org.id,
      recipientEmail: params.recipientEmail.toLowerCase(),
      recipientRole: params.recipientRole,
      title: params.title.slice(0, 160),
      message: params.message.slice(0, 500),
      read: false,
      orgAccessEmails,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Notification save error:', err);
  }

  try {
    const res = await fetch('/api/notifications/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: params.recipientEmail,
        subject: `${params.org.config.emailTemplate.subjectPrefix} ${params.title}`,
        body: params.message,
        orgShortName: params.org.shortName,
      }),
    });
    if (res.ok) {
      const json = (await res.json()) as { reason?: string };
      if (json.reason) emailStatus = json.reason;
    }
  } catch {
    // ignore network fail on optional email probe
  }
  return { emailStatus };
}

export async function listNotificationsForAccount(
  account: UserAccount
): Promise<AppNotification[]> {
  try {
    let snap;
    if (account.role === 'super_admin') {
      snap = await getDocs(collection(db, 'notifications'));
    } else if (account.role === 'org_admin' || account.role === 'reviewer') {
      snap = await getDocs(
        query(collection(db, 'notifications'), where('orgAccessEmails', 'array-contains', account.email))
      );
    } else {
      snap = await getDocs(
        query(collection(db, 'notifications'), where('recipientEmail', '==', account.email))
      );
    }
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          organization_id: data.organization_id as OrganizationId,
          recipientEmail: String(data.recipientEmail || ''),
          recipientRole: data.recipientRole ? String(data.recipientRole) : undefined,
          title: String(data.title || ''),
          message: String(data.message || ''),
          read: Boolean(data.read),
          createdAt: toIsoString(data.createdAt),
        };
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 50);
  } catch {
    return [];
  }
}

export async function markNotificationRead(notifId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'notifications', notifId), { read: true });
  } catch {
    // ignore
  }
}

export async function writeAuditLog(params: {
  organization_id: 'all' | OrganizationId;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType?: string;
  targetId?: string;
  details: string;
}): Promise<void> {
  const id = normalizeId('audit');
  try {
    const orgAccessEmails =
      params.organization_id === 'all'
        ? [SUPER_ADMIN_BOOTSTRAP_EMAIL]
        : await computeOrgAccessEmails(
            params.organization_id,
            params.actorRole as UserRole
          );
    await setDoc(doc(db, 'audit_logs', id), {
      id,
      organization_id: params.organization_id,
      actorEmail: params.actorEmail.toLowerCase(),
      actorRole: params.actorRole.slice(0, 40),
      action: params.action.slice(0, 100),
      targetType: (params.targetType || 'system').slice(0, 40),
      targetId: (params.targetId || '').slice(0, 80),
      details: params.details.slice(0, 600),
      orgAccessEmails,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Audit log write skipped:', err);
  }
}

export async function listAuditLogsForAccount(account: UserAccount): Promise<AuditLogEntry[]> {
  try {
    let snap;
    if (account.role === 'super_admin') {
      snap = await getDocs(collection(db, 'audit_logs'));
    } else if (account.role === 'org_admin') {
      snap = await getDocs(
        query(collection(db, 'audit_logs'), where('orgAccessEmails', 'array-contains', account.email))
      );
    } else {
      return [];
    }
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          organization_id: (data.organization_id || 'all') as 'all' | OrganizationId,
          actorEmail: String(data.actorEmail || ''),
          actorRole: String(data.actorRole || ''),
          action: String(data.action || ''),
          targetType: data.targetType ? String(data.targetType) : undefined,
          targetId: data.targetId ? String(data.targetId) : undefined,
          details: String(data.details || ''),
          createdAt: toIsoString(data.createdAt),
        };
      })
      .filter((l) =>
        account.role === 'org_admin'
          ? account.assignedOrgId === 'all' || l.organization_id === account.assignedOrgId
          : true
      )
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 120);
  } catch {
    return [];
  }
}

export function computeDraftRetentionStatus(
  sub: InspectionSubmission,
  org: OrganizationConfig
): {
  daysSinceUpdate: number;
  daysRemaining: number;
  isExpiringSoon: boolean;
  isExpired: boolean;
} {
  if (sub.status !== 'draft') {
    return { daysSinceUpdate: 0, daysRemaining: 999, isExpiringSoon: false, isExpired: false };
  }
  const retention = org.config.draftRetention;
  const elapsedMs = Date.now() - new Date(sub.updatedAt).getTime();
  const daysSinceUpdate = Math.max(0, Math.floor(elapsedMs / (1000 * 60 * 60 * 24)));
  const daysRemaining = retention.retentionDays - daysSinceUpdate;
  return {
    daysSinceUpdate,
    daysRemaining,
    isExpiringSoon: daysRemaining <= retention.expiryWarningDays && daysRemaining >= 0,
    isExpired: daysRemaining < 0,
  };
}

// ============================================================================
// Inspector Assignment & Independent Physical Inspection Reports
// ============================================================================
export async function assignInspectorToInspection(params: {
  inspection: InspectionSubmission;
  inspectorEmail: string;
  inspectorName: string;
  actorRole?: UserRole;
}): Promise<InspectionSubmission> {
  const emailNorm = params.inspectorEmail.trim().toLowerCase();
  const nameClean = params.inspectorName.trim().slice(0, 120);
  try {
    const orgAccessEmails = await computeOrgAccessEmails(
      params.inspection.organization_id,
      params.actorRole || 'org_admin'
    );
    if (emailNorm && !orgAccessEmails.includes(emailNorm)) {
      orgAccessEmails.push(emailNorm);
    }
    await updateDoc(doc(db, 'inspections', params.inspection.id), {
      assignedInspectorEmail: emailNorm || null,
      assignedInspectorName: nameClean || null,
      inspectorStatus: emailNorm ? 'ASSIGNED' : 'UNASSIGNED',
      orgAccessEmails: orgAccessEmails.slice(0, 30),
      updatedAt: serverTimestamp(),
    });
    return {
      ...params.inspection,
      assignedInspectorEmail: emailNorm || undefined,
      assignedInspectorName: nameClean || undefined,
      inspectorStatus: emailNorm ? 'ASSIGNED' : 'UNASSIGNED',
      orgAccessEmails: orgAccessEmails.slice(0, 30),
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `inspections/${params.inspection.id}`);
  }
}

function mapPhysicalInspectionDoc(
  id: string,
  data: Record<string, unknown>
): PhysicalInspectionReport {
  return {
    id,
    inspectionId: String(data.inspectionId || ''),
    organization_id: data.organization_id as OrganizationId,
    centreId: String(data.centreId || ''),
    centreCode: String(data.centreCode || ''),
    centreName: String(data.centreName || ''),
    inspectorUid: String(data.inspectorUid || ''),
    inspectorEmail: String(data.inspectorEmail || '').toLowerCase(),
    inspectorName: String(data.inspectorName || ''),
    status: (data.status === 'submitted' ? 'submitted' : 'draft') as 'draft' | 'submitted',
    gpsVerification: (data.gpsVerification || null) as PhysicalInspectionReport['gpsVerification'],
    checklistItems: Array.isArray(data.checklistItems)
      ? (data.checklistItems as PhysicalInspectionReport['checklistItems'])
      : [],
    findingsSummary: String(data.findingsSummary || ''),
    recommendation: (data.recommendation ||
      'RECOMMEND_APPROVAL') as PhysicalInspectionReport['recommendation'],
    inspectorSignatureDataUrl: String(data.inspectorSignatureDataUrl || ''),
    photoCount: Number(data.photoCount || 0),
    orgAccessEmails: Array.isArray(data.orgAccessEmails) ? (data.orgAccessEmails as string[]) : [],
    submittedAt: data.submittedAt ? String(data.submittedAt) : null,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export async function listPhysicalInspectionsForAccount(
  account: UserAccount
): Promise<PhysicalInspectionReport[]> {
  try {
    let snap;
    if (account.role === 'super_admin') {
      snap = await getDocs(collection(db, 'physical_inspections'));
    } else if (account.role === 'org_admin') {
      snap = await getDocs(
        account.assignedOrgId === 'all'
          ? collection(db, 'physical_inspections')
          : query(
              collection(db, 'physical_inspections'),
              where('organization_id', '==', account.assignedOrgId)
            )
      );
    } else if (account.role === 'inspector' || account.role === 'reviewer') {
      snap = await getDocs(
        query(collection(db, 'physical_inspections'), where('inspectorUid', '==', account.uid))
      );
    } else {
      return [];
    }
    return snap.docs
      .map((d) => mapPhysicalInspectionDoc(d.id, d.data()))
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  } catch {
    return [];
  }
}

export async function savePhysicalInspectionReport(
  report: PhysicalInspectionReport,
  submitNow: boolean
): Promise<PhysicalInspectionReport> {
  const session = await verifyActiveAuthSession(true);
  if (!session.ok || !session.uid || !session.email) {
    throw new FirebaseDiagnosticError({
      category: session.category || 'Authentication required',
      code: 'auth/session-invalid',
      message: session.message || 'Please re-authenticate to save physical inspection.',
      requiresReauth: true,
      operation: OperationType.WRITE,
      path: `physical_inspections/${report.id}`,
    });
  }

  const refDoc = doc(db, 'physical_inspections', report.id);
  const nowIso = new Date().toISOString();
  const targetStatus: 'draft' | 'submitted' = submitNow ? 'submitted' : 'draft';
  try {
    const existingSnap = await getDoc(refDoc);
    const orgAccessEmails = await computeOrgAccessEmails(report.organization_id, 'inspector');
    if (!orgAccessEmails.includes(session.email)) orgAccessEmails.push(session.email);

    if (!existingSnap.exists()) {
      await setDoc(refDoc, {
        id: report.id,
        inspectionId: report.inspectionId,
        organization_id: report.organization_id,
        centreId: report.centreId,
        centreCode: report.centreCode,
        centreName: report.centreName,
        inspectorUid: session.uid,
        inspectorEmail: session.email,
        inspectorName: report.inspectorName.trim().slice(0, 120) || session.email,
        status: targetStatus,
        gpsVerification: report.gpsVerification,
        checklistItems: report.checklistItems,
        findingsSummary: report.findingsSummary.slice(0, 2000),
        recommendation: report.recommendation,
        ...(report.inspectorSignatureDataUrl
          ? { inspectorSignatureDataUrl: report.inspectorSignatureDataUrl }
          : {}),
        photoCount: report.photoCount,
        orgAccessEmails: orgAccessEmails.slice(0, 30),
        submittedAt: submitNow ? nowIso : null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(refDoc, {
        status: targetStatus,
        gpsVerification: report.gpsVerification,
        checklistItems: report.checklistItems,
        findingsSummary: report.findingsSummary.slice(0, 2000),
        recommendation: report.recommendation,
        ...(report.inspectorSignatureDataUrl
          ? { inspectorSignatureDataUrl: report.inspectorSignatureDataUrl }
          : {}),
        photoCount: report.photoCount,
        orgAccessEmails: orgAccessEmails.slice(0, 30),
        submittedAt: submitNow ? nowIso : null,
        updatedAt: serverTimestamp(),
      });
    }

    if (submitNow) {
      await writeAuditLog({
        organization_id: report.organization_id,
        actorEmail: session.email,
        actorRole: 'inspector',
        action: 'PHYSICAL_INSPECTION_SUBMITTED',
        targetType: 'physical_inspection',
        targetId: report.id,
        details: `Inspector ${report.inspectorName} submitted physical inspection (${report.recommendation}) for ${report.centreCode}.`,
      });
    }

    return {
      ...report,
      inspectorUid: session.uid,
      inspectorEmail: session.email,
      status: targetStatus,
      orgAccessEmails: orgAccessEmails.slice(0, 30),
      submittedAt: submitNow ? nowIso : null,
      updatedAt: nowIso,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `physical_inspections/${report.id}`);
  }
}

export async function uploadPhysicalInspectionPhoto(params: {
  report: PhysicalInspectionReport;
  asset: InspectionMediaAsset;
}): Promise<InspectionMediaAsset> {
  const { report, asset } = params;
  const session = await verifyActiveAuthSession(false);
  if (!session.ok || !session.uid || !session.email) {
    throw new Error('Authentication required before uploading inspection photo.');
  }
  const orgAccessEmails = await computeOrgAccessEmails(report.organization_id, 'inspector');
  if (!orgAccessEmails.includes(session.email)) orgAccessEmails.push(session.email);

  const ext = asset.dataUrl.startsWith('data:image/png') ? 'png' : 'jpg';
  const blob = dataUrlToBlob(asset.dataUrl);
  const up = await uploadBlobToStorageSafe({
    orgId: report.organization_id,
    centreId: report.centreId,
    inspectionId: report.id,
    category: 'photos',
    fileName: `${asset.categoryKey}_${asset.id}.${ext}`,
    blob,
  });

  const updatedMetadata = up.driveFileId
    ? {
        ...asset.metadata,
        driveFileId: up.driveFileId,
        ...(up.driveWebViewLink ? { driveWebViewLink: up.driveWebViewLink } : {}),
      }
    : asset.metadata;

  const mediaRef = doc(db, 'physical_inspections', report.id, 'media', asset.id);
  try {
    await setDoc(mediaRef, {
      id: asset.id,
      inspectionId: report.id,
      organization_id: report.organization_id,
      ownerUid: session.uid,
      directorEmail: session.email,
      kind: 'photo',
      categoryKey: asset.categoryKey,
      isSensitive: false,
      dataUrl: asset.dataUrl,
      ...(up.storagePath ? { storagePath: up.storagePath } : {}),
      ...(up.downloadUrl ? { downloadUrl: up.downloadUrl } : {}),
      metadata: updatedMetadata,
      orgAccessEmails: orgAccessEmails.slice(0, 30),
      createdAt: serverTimestamp(),
    });
    return {
      ...asset,
      inspectionId: report.id,
      ownerUid: session.uid,
      ...(up.storagePath ? { storagePath: up.storagePath } : {}),
      ...(up.downloadUrl ? { downloadUrl: up.downloadUrl } : {}),
      metadata: updatedMetadata,
      orgAccessEmails: orgAccessEmails.slice(0, 30),
    };
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.WRITE,
      `physical_inspections/${report.id}/media/${asset.id}`
    );
  }
}

export async function fetchMediaForPhysicalInspection(
  reportId: string
): Promise<InspectionMediaAsset[]> {
  try {
    const snap = await getDocs(collection(db, 'physical_inspections', reportId, 'media'));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        inspectionId: String(data.inspectionId || reportId),
        organization_id: data.organization_id as OrganizationId,
        ownerUid: String(data.ownerUid || ''),
        directorEmail: String(data.directorEmail || ''),
        kind: 'photo',
        categoryKey: String(data.categoryKey || ''),
        isSensitive: Boolean(data.isSensitive),
        dataUrl: String(data.dataUrl || ''),
        storagePath: data.storagePath ? String(data.storagePath) : undefined,
        downloadUrl: data.downloadUrl ? String(data.downloadUrl) : undefined,
        metadata: data.metadata as InspectionMediaAsset['metadata'],
        orgAccessEmails: Array.isArray(data.orgAccessEmails) ? (data.orgAccessEmails as string[]) : [],
        createdAt: toIsoString(data.createdAt),
      };
    });
  } catch {
    return [];
  }
}

// ============================================================================
// Automatic PDF + Email Outbox Lifecycle (Idempotent + Honest Status)
// ============================================================================
function mapEmailOutboxDoc(id: string, data: Record<string, unknown>): EmailDeliveryJob {
  return {
    id,
    idempotencyKey: String(data.idempotencyKey || ''),
    inspectionId: String(data.inspectionId || ''),
    inspectionDisplayId: String(data.inspectionDisplayId || data.inspectionId || ''),
    organization_id: data.organization_id as OrganizationId,
    centreId: String(data.centreId || ''),
    centreCode: String(data.centreCode || ''),
    centreName: String(data.centreName || ''),
    directorEmail: String(data.directorEmail || '').toLowerCase(),
    recipients: Array.isArray(data.recipients) ? (data.recipients as string[]) : [],
    subject: String(data.subject || ''),
    pdfStatus: (data.pdfStatus || 'PENDING') as EmailDeliveryJob['pdfStatus'],
    pdfFileName: String(data.pdfFileName || ''),
    pdfStoragePath: data.pdfStoragePath ? String(data.pdfStoragePath) : undefined,
    pdfDownloadUrl: data.pdfDownloadUrl ? String(data.pdfDownloadUrl) : undefined,
    emailStatus: (data.emailStatus || 'EMAIL_PENDING') as EmailDeliveryJob['emailStatus'],
    attempts: Number(data.attempts || 0),
    provider: data.provider ? (data.provider as EmailDeliveryJob['provider']) : undefined,
    providerMessageId: data.providerMessageId ? String(data.providerMessageId) : undefined,
    lastError: data.lastError ? String(data.lastError) : undefined,
    orgAccessEmails: Array.isArray(data.orgAccessEmails) ? (data.orgAccessEmails as string[]) : [],
    sentAt: data.sentAt ? String(data.sentAt) : null,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export async function listEmailOutboxForAccount(
  account: UserAccount
): Promise<EmailDeliveryJob[]> {
  try {
    let snap;
    if (account.role === 'super_admin') {
      snap = await getDocs(collection(db, 'email_outbox'));
    } else if (account.role === 'org_admin') {
      snap = await getDocs(
        account.assignedOrgId === 'all'
          ? collection(db, 'email_outbox')
          : query(collection(db, 'email_outbox'), where('organization_id', '==', account.assignedOrgId))
      );
    } else if (account.role === 'director') {
      snap = await getDocs(
        query(collection(db, 'email_outbox'), where('directorEmail', '==', account.email))
      );
    } else {
      return [];
    }
    return snap.docs
      .map((d) => mapEmailOutboxDoc(d.id, d.data()))
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  } catch {
    return [];
  }
}

export async function createAndDispatchEmailOutbox(params: {
  submittedInspection: InspectionSubmission;
  org: OrganizationConfig;
  centre: CentreRecord;
  pdfBlob: Blob;
  pdfFileName: string;
  pdfStoragePath?: string;
  pdfDownloadUrl?: string;
  extraRecipients?: string[];
}): Promise<EmailDeliveryJob> {
  const { submittedInspection, org, centre, pdfBlob, pdfFileName } = params;
  const jobId = `em_${submittedInspection.id}`.replace(/[^a-zA-Z0-9_-]/g, '_');
  const idempotencyKey = `submit_${submittedInspection.id}_v1`;
  const jobRef = doc(db, 'email_outbox', jobId);
  const nowIso = new Date().toISOString();

  const recipientSet = new Set<string>(
    [
      org.config.email,
      submittedInspection.directorEmail,
      ...(params.extraRecipients || []),
      SUPER_ADMIN_BOOTSTRAP_EMAIL,
    ]
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
  const recipients = Array.from(recipientSet).slice(0, 10);
  const subject = `${org.config.emailTemplate.subjectPrefix} Inspection Report ${submittedInspection.inspectionId} — ${centre.centreCode}`;

  // Idempotency check in Firestore
  try {
    const existing = await getDoc(jobRef);
    if (existing.exists() && existing.data().emailStatus === 'EMAIL_SENT') {
      return mapEmailOutboxDoc(existing.id, existing.data());
    }
  } catch {
    // Proceed to create
  }

  const orgAccessEmails =
    submittedInspection.orgAccessEmails && submittedInspection.orgAccessEmails.length > 0
      ? submittedInspection.orgAccessEmails
      : await computeOrgAccessEmails(org.id, 'director');

  // Step A: Record outbox job (PDF_GENERATED + EMAIL_PENDING)
  const initialDoc = {
    id: jobId,
    idempotencyKey,
    inspectionId: submittedInspection.id,
    inspectionDisplayId: submittedInspection.inspectionId,
    organization_id: org.id,
    centreId: centre.id,
    centreCode: centre.centreCode,
    centreName: centre.centreName,
    directorEmail: submittedInspection.directorEmail.toLowerCase(),
    recipients,
    subject: subject.slice(0, 240),
    pdfStatus: 'PDF_GENERATED' as const,
    pdfFileName: pdfFileName.slice(0, 200),
    ...(params.pdfStoragePath ? { pdfStoragePath: params.pdfStoragePath } : {}),
    ...(params.pdfDownloadUrl ? { pdfDownloadUrl: params.pdfDownloadUrl } : {}),
    emailStatus: 'EMAIL_PENDING' as const,
    attempts: 1,
    orgAccessEmails: orgAccessEmails.slice(0, 30),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    sentAt: null,
  };

  try {
    const prev = await getDoc(jobRef);
    if (!prev.exists()) {
      await setDoc(jobRef, initialDoc);
    } else {
      await updateDoc(jobRef, {
        pdfStatus: 'PDF_GENERATED',
        ...(params.pdfStoragePath ? { pdfStoragePath: params.pdfStoragePath } : {}),
        ...(params.pdfDownloadUrl ? { pdfDownloadUrl: params.pdfDownloadUrl } : {}),
        emailStatus: 'EMAIL_PENDING',
        attempts: Number(prev.data().attempts || 0) + 1,
        updatedAt: serverTimestamp(),
      });
    }
    await updateDoc(doc(db, 'inspections', submittedInspection.id), {
      emailDeliveryStatus: 'EMAIL_PENDING',
      updatedAt: serverTimestamp(),
    }).catch(() => {});
  } catch (err) {
    console.warn('Could not persist email_outbox pre-dispatch:', err);
  }

  // Step B: Dispatch via authenticated server proxy with PDF attachment
  let finalEmailStatus: EmailDeliveryJob['emailStatus'] = 'EMAIL_FAILED';
  let provider: EmailDeliveryJob['provider'] = 'none';
  let providerMessageId: string | undefined;
  let lastError: string | undefined;
  let sentAt: string | null = null;

  try {
    const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : '';
    const workspaceToken = getWorkspaceAccessToken();
    const pdfBase64 = pdfBlob.size <= 8 * 1024 * 1024 ? await blobToBase64(pdfBlob) : undefined;
    const htmlSummary = `
      <div style="font-family:Arial,sans-serif;color:#0f172a;max-width:640px;">
        <h2 style="color:#0B1F3A;margin-bottom:4px;">${org.fullName} (${org.shortName})</h2>
        <p style="margin-top:0;color:#475569;">Automated Centre Inspection Report Submission</p>
        <table style="border-collapse:collapse;width:100%;font-size:13px;">
          <tr><td style="padding:6px;border:1px solid #cbd5e1;"><strong>Inspection ID</strong></td><td style="padding:6px;border:1px solid #cbd5e1;">${submittedInspection.inspectionId}</td></tr>
          <tr><td style="padding:6px;border:1px solid #cbd5e1;"><strong>Centre</strong></td><td style="padding:6px;border:1px solid #cbd5e1;">${centre.centreName} (${centre.centreCode})</td></tr>
          <tr><td style="padding:6px;border:1px solid #cbd5e1;"><strong>Director</strong></td><td style="padding:6px;border:1px solid #cbd5e1;">${submittedInspection.reportData.directorProfile.fullName} (${submittedInspection.directorEmail})</td></tr>
          <tr><td style="padding:6px;border:1px solid #cbd5e1;"><strong>Overall Score</strong></td><td style="padding:6px;border:1px solid #cbd5e1;">${submittedInspection.overallScore}%</td></tr>
          <tr><td style="padding:6px;border:1px solid #cbd5e1;"><strong>Submitted At</strong></td><td style="padding:6px;border:1px solid #cbd5e1;">${submittedInspection.submittedAt || nowIso}</td></tr>
        </table>
        <p style="font-size:12px;color:#475569;margin-top:12px;">The official A4 inspection report PDF (${pdfFileName}) is attached for administrative review.</p>
        <p style="font-size:11px;color:#64748b;">${org.config.emailTemplate.signatureLine}</p>
      </div>
    `;

    const res = await fetch('/api/submissions/email-dispatch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        ...(workspaceToken ? { 'X-Workspace-Access-Token': workspaceToken } : {}),
      },
      body: JSON.stringify({
        idempotencyKey,
        inspectionId: submittedInspection.id,
        inspectionDisplayId: submittedInspection.inspectionId,
        organizationId: org.id,
        orgShortName: org.shortName,
        senderName: org.config.emailTemplate.senderName,
        recipients,
        subject,
        htmlBody: htmlSummary,
        textBody: `${org.fullName} - Inspection ${submittedInspection.inspectionId} submitted by ${centre.centreName} (${centre.centreCode}), Score: ${submittedInspection.overallScore}%.`,
        pdfFileName,
        pdfBase64,
        pdfDownloadUrl: params.pdfDownloadUrl,
      }),
    });

    const json = (await res.json()) as {
      emailStatus?: EmailDeliveryJob['emailStatus'];
      provider?: EmailDeliveryJob['provider'];
      providerMessageId?: string;
      error?: string;
      sentAt?: string;
    };

    provider = json.provider || 'none';
    if (res.ok && json.emailStatus === 'EMAIL_SENT') {
      finalEmailStatus = 'EMAIL_SENT';
      providerMessageId = json.providerMessageId;
      sentAt = json.sentAt || new Date().toISOString();
    } else {
      finalEmailStatus = 'EMAIL_FAILED';
      lastError = json.error || `Email dispatch failed (HTTP ${res.status}).`;
    }
  } catch (err) {
    finalEmailStatus = 'EMAIL_FAILED';
    lastError = err instanceof Error ? err.message : 'Email service request failed.';
  }

  // Step C: Persist honest outcome in Firestore
  try {
    await updateDoc(jobRef, {
      emailStatus: finalEmailStatus,
      provider,
      ...(providerMessageId ? { providerMessageId } : {}),
      ...(lastError ? { lastError: lastError.slice(0, 500) } : {}),
      sentAt,
      updatedAt: serverTimestamp(),
    });
    await updateDoc(doc(db, 'inspections', submittedInspection.id), {
      emailDeliveryStatus: finalEmailStatus,
      updatedAt: serverTimestamp(),
    }).catch(() => {});
  } catch {
    // Non-fatal
  }

  return {
    id: jobId,
    idempotencyKey,
    inspectionId: submittedInspection.id,
    inspectionDisplayId: submittedInspection.inspectionId,
    organization_id: org.id,
    centreId: centre.id,
    centreCode: centre.centreCode,
    centreName: centre.centreName,
    directorEmail: submittedInspection.directorEmail.toLowerCase(),
    recipients,
    subject,
    pdfStatus: 'PDF_GENERATED',
    pdfFileName,
    pdfStoragePath: params.pdfStoragePath,
    pdfDownloadUrl: params.pdfDownloadUrl,
    emailStatus: finalEmailStatus,
    attempts: 1,
    provider,
    providerMessageId,
    lastError,
    orgAccessEmails,
    sentAt,
    createdAt: nowIso,
    updatedAt: new Date().toISOString(),
  };
}

export async function resendEmailOutboxJob(params: {
  job: EmailDeliveryJob;
  org: OrganizationConfig;
  pdfBlob?: Blob;
}): Promise<EmailDeliveryJob> {
  const { job, org, pdfBlob } = params;
  const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : '';
  const workspaceToken = getWorkspaceAccessToken();
  const pdfBase64 =
    pdfBlob && pdfBlob.size <= 8 * 1024 * 1024 ? await blobToBase64(pdfBlob) : undefined;

  let finalStatus: EmailDeliveryJob['emailStatus'] = 'EMAIL_FAILED';
  let provider: EmailDeliveryJob['provider'] = job.provider || 'none';
  let providerMessageId = job.providerMessageId;
  let lastError: string | undefined;
  let sentAt = job.sentAt || null;

  try {
    const res = await fetch('/api/emails/resend', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        ...(workspaceToken ? { 'X-Workspace-Access-Token': workspaceToken } : {}),
      },
      body: JSON.stringify({
        jobId: job.id,
        idempotencyKey: job.idempotencyKey,
        inspectionId: job.inspectionId,
        inspectionDisplayId: job.inspectionDisplayId,
        organizationId: job.organization_id,
        orgShortName: org.shortName,
        senderName: org.config.emailTemplate.senderName,
        recipients: job.recipients,
        subject: job.subject,
        textBody: `Resent official inspection report ${job.inspectionDisplayId} for ${job.centreName} (${job.centreCode}).`,
        pdfFileName: job.pdfFileName,
        pdfBase64,
        pdfDownloadUrl: job.pdfDownloadUrl,
      }),
    });

    const json = (await res.json()) as {
      emailStatus?: EmailDeliveryJob['emailStatus'];
      provider?: EmailDeliveryJob['provider'];
      providerMessageId?: string;
      error?: string;
      sentAt?: string;
    };
    provider = json.provider || 'none';
    if (res.ok && json.emailStatus === 'EMAIL_SENT') {
      finalStatus = 'EMAIL_SENT';
      providerMessageId = json.providerMessageId;
      sentAt = json.sentAt || new Date().toISOString();
      lastError = undefined;
    } else {
      finalStatus = 'EMAIL_FAILED';
      lastError = json.error || `Resend failed (HTTP ${res.status}).`;
    }
  } catch (err) {
    finalStatus = 'EMAIL_FAILED';
    lastError = err instanceof Error ? err.message : 'Resend request failed.';
  }

  const nextAttempts = (job.attempts || 0) + 1;
  try {
    await updateDoc(doc(db, 'email_outbox', job.id), {
      emailStatus: finalStatus,
      attempts: nextAttempts,
      provider,
      ...(providerMessageId ? { providerMessageId } : {}),
      ...(lastError ? { lastError: lastError.slice(0, 500) } : { lastError: '' }),
      sentAt,
      updatedAt: serverTimestamp(),
    });
    await updateDoc(doc(db, 'inspections', job.inspectionId), {
      emailDeliveryStatus: finalStatus,
      updatedAt: serverTimestamp(),
    }).catch(() => {});
  } catch {
    // ignore
  }

  return {
    ...job,
    emailStatus: finalStatus,
    attempts: nextAttempts,
    provider,
    providerMessageId,
    lastError,
    sentAt,
    updatedAt: new Date().toISOString(),
  };
}

// ============================================================================
// Mobile App & APK Release Configuration (app_config/mobile_apk)
// ============================================================================
export async function getAppReleaseConfig(): Promise<AppReleaseConfig | null> {
  try {
    const snap = await getDoc(doc(db, 'app_config', 'mobile_apk'));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      id: 'mobile_apk',
      currentVersionName: String(d.currentVersionName || '1.0.0'),
      currentVersionCode: Number(d.currentVersionCode || 100),
      minSupportedVersionCode: Number(d.minSupportedVersionCode || 100),
      apkDownloadUrl: String(d.apkDownloadUrl || ''),
      releaseNotes: String(d.releaseNotes || ''),
      forceUpdate: Boolean(d.forceUpdate),
      updatedAt: toIsoString(d.updatedAt),
      updatedBy: String(d.updatedBy || ''),
    };
  } catch {
    return null;
  }
}

export async function saveAppReleaseConfig(
  config: Omit<AppReleaseConfig, 'id' | 'updatedAt'>,
  actorEmail: string
): Promise<AppReleaseConfig> {
  try {
    await setDoc(doc(db, 'app_config', 'mobile_apk'), {
      id: 'mobile_apk',
      currentVersionName: config.currentVersionName.trim().slice(0, 40),
      currentVersionCode: Number(config.currentVersionCode || 100),
      minSupportedVersionCode: Number(config.minSupportedVersionCode || 100),
      apkDownloadUrl: config.apkDownloadUrl.trim().slice(0, 1000),
      releaseNotes: config.releaseNotes.trim().slice(0, 1000),
      forceUpdate: Boolean(config.forceUpdate),
      updatedBy: actorEmail.toLowerCase().slice(0, 180),
      updatedAt: serverTimestamp(),
    });
    return {
      ...config,
      id: 'mobile_apk',
      updatedBy: actorEmail.toLowerCase(),
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'app_config/mobile_apk');
  }
}

export async function uploadApkBinaryToStorage(
  file: File,
  versionName: string
): Promise<{ downloadUrl: string; storagePath: string }> {
  if (file.size > MAX_APK_STORAGE_BYTES) {
    throw new Error('APK file exceeds 150MB limit.');
  }
  const safeVersion = versionName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const storagePath = `app_releases/cbmce_cbvsd_v${safeVersion}_${Date.now()}.apk`;
  const storageRef = ref(storage, storagePath);
  const snap = await uploadBytes(storageRef, file, {
    contentType: 'application/vnd.android.package-archive',
  });
  const downloadUrl = await getDownloadURL(snap.ref);
  return { downloadUrl, storagePath };
}
