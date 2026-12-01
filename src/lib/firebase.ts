import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, User } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import { deleteObject, getStorage, ref, uploadString } from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  classifyFirebaseError,
  FirebaseErrorCategory,
  recordDiagnosticEvent,
} from './firebaseDiagnostics';

const app = initializeApp(firebaseConfig);
const configuredDatabaseId = (
  firebaseConfig as { firestoreDatabaseId?: string }
).firestoreDatabaseId;

export const db = configuredDatabaseId
  ? getFirestore(app, configuredDatabaseId)
  : getFirestore(app);
export const auth = getAuth(app);
export const storage = getStorage(app);
export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/gmail.send',
] as const;

export const googleProvider = new GoogleAuthProvider();
for (const scope of WORKSPACE_SCOPES) {
  googleProvider.addScope(scope);
}
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export class FirebaseDiagnosticError extends Error {
  category: FirebaseErrorCategory;
  code: string;
  requiresReauth: boolean;
  operation: OperationType | string;
  path: string | null;

  constructor(params: {
    category: FirebaseErrorCategory;
    code: string;
    message: string;
    requiresReauth: boolean;
    operation: OperationType | string;
    path: string | null;
  }) {
    super(params.message);
    this.name = 'FirebaseDiagnosticError';
    this.category = params.category;
    this.code = params.code;
    this.requiresReauth = params.requiresReauth;
    this.operation = params.operation;
    this.path = params.path;
  }
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const classified = classifyFirebaseError(error, operationType, path);
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify({ ...errInfo, category: classified.category }));

  recordDiagnosticEvent({
    ok: false,
    category: classified.category,
    code: classified.code,
    operation: operationType,
    target: path || 'firestore',
    message: classified.userMessage,
  });

  throw new FirebaseDiagnosticError({
    category: classified.category,
    code: classified.code,
    message: classified.userMessage,
    requiresReauth: classified.requiresReauth,
    operation: operationType,
    path,
  });
}

export interface AuthSessionCheckResult {
  ok: boolean;
  user: User | null;
  uid: string | null;
  email: string | null;
  emailVerified: boolean;
  tokenExpiresAt: string | null;
  category?: FirebaseErrorCategory;
  message?: string;
}

/**
 * Verifies the active Firebase Auth session, email verification, and token freshness.
 * Refreshes the ID token when `forceRefresh` is requested (e.g., before cloud sync or final submit).
 */
export async function verifyActiveAuthSession(
  forceRefresh = false
): Promise<AuthSessionCheckResult> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.email) {
    const msg = 'Authentication required: Your session is no longer active. Please sign in again.';
    recordDiagnosticEvent({
      ok: false,
      category: 'Authentication required',
      code: 'auth/no-current-user',
      operation: 'auth_check',
      target: 'auth/session',
      message: msg,
    });
    return {
      ok: false,
      user: null,
      uid: null,
      email: null,
      emailVerified: false,
      tokenExpiresAt: null,
      category: 'Authentication required',
      message: msg,
    };
  }

  if (!currentUser.emailVerified) {
    const msg = 'Email verification required: Please verify your email address (or sign in with Google) to continue.';
    recordDiagnosticEvent({
      ok: false,
      category: 'Email not verified',
      code: 'auth/email-not-verified',
      operation: 'auth_check',
      target: 'auth/session',
      message: msg,
    });
    return {
      ok: false,
      user: currentUser,
      uid: currentUser.uid,
      email: currentUser.email.toLowerCase(),
      emailVerified: false,
      tokenExpiresAt: null,
      category: 'Email not verified',
      message: msg,
    };
  }

  try {
    const tokenResult = await currentUser.getIdTokenResult(forceRefresh);
    const expMs = new Date(tokenResult.expirationTime).getTime();
    if (!Number.isNaN(expMs) && expMs <= Date.now() + 60_000) {
      // Force refresh if expiring within 60 seconds
      const refreshed = await currentUser.getIdTokenResult(true);
      return {
        ok: true,
        user: currentUser,
        uid: currentUser.uid,
        email: currentUser.email.toLowerCase(),
        emailVerified: true,
        tokenExpiresAt: refreshed.expirationTime,
      };
    }
    return {
      ok: true,
      user: currentUser,
      uid: currentUser.uid,
      email: currentUser.email.toLowerCase(),
      emailVerified: true,
      tokenExpiresAt: tokenResult.expirationTime,
    };
  } catch (err) {
    const classified = classifyFirebaseError(err, 'auth_token_refresh', 'auth/session');
    recordDiagnosticEvent({
      ok: false,
      category: classified.category,
      code: classified.code,
      operation: 'auth_token_refresh',
      target: 'auth/session',
      message: classified.userMessage,
    });
    return {
      ok: false,
      user: currentUser,
      uid: currentUser.uid,
      email: currentUser.email.toLowerCase(),
      emailVerified: currentUser.emailVerified,
      tokenExpiresAt: null,
      category: classified.category,
      message: classified.userMessage,
    };
  }
}

let connectionTested = false;
export async function testFirestoreConnection(forceProbe = false): Promise<{
  ok: boolean;
  latencyMs: number;
  error?: string;
}> {
  const start = performance.now();
  if (connectionTested && !forceProbe) {
    return { ok: true, latencyMs: 0 };
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    connectionTested = true;
    return { ok: true, latencyMs: Math.round(performance.now() - start) };
  } catch (error) {
    const classified = classifyFirebaseError(error, 'get', 'test/connection');
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - start),
      error: classified.userMessage,
    };
  }
}

export async function testStorageConnectivity(uid?: string): Promise<{
  status: 'CONNECTED' | 'RULES_OR_AUTH_BLOCKED' | 'BUCKET_UNAVAILABLE' | 'OFFLINE';
  bucket: string;
  message: string;
}> {
  const bucket = firebaseConfig.storageBucket || 'unconfigured';
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      status: 'OFFLINE',
      bucket,
      message: 'Browser is offline.',
    };
  }
  if (!uid) {
    return {
      status: 'RULES_OR_AUTH_BLOCKED',
      bucket,
      message: 'No authenticated UID for Storage probe.',
    };
  }
  try {
    const probeRef = ref(storage, `diagnostics/${uid}/probe_${Date.now()}.txt`);
    await Promise.race([
      uploadString(probeRef, 'ok', 'raw', { contentType: 'text/plain' }).then(async () => {
        await deleteObject(probeRef).catch(() => {});
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Storage probe timeout (4s) — CORS or bucket not provisioned')), 4000)
      ),
    ]);
    return {
      status: 'CONNECTED',
      bucket,
      message: 'Firebase Storage read/write probe succeeded.',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code = (typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : '');
    if (code.includes('unauthorized') || code.includes('permission')) {
      return {
        status: 'RULES_OR_AUTH_BLOCKED',
        bucket,
        message: 'Storage bucket reachable, but storage.rules need deployment in Firebase Console.',
      };
    }
    return {
      status: 'BUCKET_UNAVAILABLE',
      bucket,
      message: `Storage probe warning (${code || 'network/cors'}): ${msg.slice(0, 140)}`,
    };
  }
}
