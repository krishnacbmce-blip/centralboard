export type FirebaseErrorCategory =
  | 'Authentication required'
  | 'Session expired'
  | 'Email not verified'
  | 'User role not assigned'
  | 'Centre access denied'
  | 'Organization mismatch'
  | 'Firestore permission denied'
  | 'Storage upload permission denied'
  | 'Network unavailable'
  | 'Validation failed';

export interface ClassifiedFirebaseError {
  category: FirebaseErrorCategory;
  code: string;
  userMessage: string;
  technicalHint: string;
  requiresReauth: boolean;
}

export interface DiagnosticEventRecord {
  id: string;
  timestamp: string;
  ok: boolean;
  category: string;
  code: string;
  operation: string;
  target: string;
  inspectionId?: string;
  message: string;
}

export interface DiagnosticSnapshot {
  lastErrorCode: string | null;
  lastErrorCategory: string | null;
  lastErrorMessage: string | null;
  lastErrorAt: string | null;
  lastSuccessfulSyncAt: string | null;
  failedUploadCount: number;
  failedSyncCount: number;
  recentEvents: DiagnosticEventRecord[];
}

const STORAGE_DIAG_KEY = 'cbmce_cbvsd_diag_meta_v1';

const state: DiagnosticSnapshot = (() => {
  try {
    const raw = localStorage.getItem(STORAGE_DIAG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DiagnosticSnapshot>;
      return {
        lastErrorCode: parsed.lastErrorCode || null,
        lastErrorCategory: parsed.lastErrorCategory || null,
        lastErrorMessage: parsed.lastErrorMessage || null,
        lastErrorAt: parsed.lastErrorAt || null,
        lastSuccessfulSyncAt: parsed.lastSuccessfulSyncAt || null,
        failedUploadCount: Number(parsed.failedUploadCount || 0),
        failedSyncCount: Number(parsed.failedSyncCount || 0),
        recentEvents: Array.isArray(parsed.recentEvents) ? parsed.recentEvents.slice(0, 25) : [],
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    lastErrorCode: null,
    lastErrorCategory: null,
    lastErrorMessage: null,
    lastErrorAt: null,
    lastSuccessfulSyncAt: null,
    failedUploadCount: 0,
    failedSyncCount: 0,
    recentEvents: [],
  };
})();

function persistState() {
  try {
    localStorage.setItem(STORAGE_DIAG_KEY, JSON.stringify(state));
  } catch {
    // ignore quota errors
  }
}

export function sanitizeTargetPath(path: string | null | undefined): string {
  if (!path) return 'unknown';
  return path
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[email]')
    .slice(0, 120);
}

export function extractInspectionIdFromTarget(path?: string | null): string | undefined {
  if (!path) return undefined;
  const match = path.match(/inspections\/([a-zA-Z0-9_\-]+)/);
  return match ? match[1] : undefined;
}

export function recordDiagnosticEvent(params: {
  ok: boolean;
  category: string;
  code: string;
  operation: string;
  target: string;
  inspectionId?: string;
  message: string;
}): void {
  const now = new Date().toISOString();
  const resolvedInspectionId =
    params.inspectionId || extractInspectionIdFromTarget(params.target);
  const evt: DiagnosticEventRecord = {
    id: `diag_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: now,
    ok: params.ok,
    category: params.category,
    code: params.code,
    operation: params.operation,
    target: sanitizeTargetPath(params.target),
    ...(resolvedInspectionId ? { inspectionId: resolvedInspectionId } : {}),
    message: params.message.slice(0, 240),
  };
  state.recentEvents = [evt, ...state.recentEvents].slice(0, 40);
  if (!params.ok) {
    state.lastErrorCode = params.code;
    state.lastErrorCategory = params.category;
    state.lastErrorMessage = params.message.slice(0, 240);
    state.lastErrorAt = now;
  }
  persistState();
}

export function markSuccessfulCloudSync(iso?: string): void {
  state.lastSuccessfulSyncAt = iso || new Date().toISOString();
  persistState();
}

export function incrementFailedUploadCount(): void {
  state.failedUploadCount += 1;
  persistState();
}

export function incrementFailedSyncCount(): void {
  state.failedSyncCount += 1;
  persistState();
}

export function resetDiagnosticCounters(): void {
  state.failedUploadCount = 0;
  state.failedSyncCount = 0;
  state.lastErrorCode = null;
  state.lastErrorCategory = null;
  state.lastErrorMessage = null;
  state.lastErrorAt = null;
  state.recentEvents = [];
  persistState();
}

export function getDiagnosticSnapshot(): DiagnosticSnapshot {
  return {
    ...state,
    recentEvents: [...state.recentEvents],
  };
}

export function extractFirebaseErrorCode(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    return String((err as { code: unknown }).code || 'unknown');
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  const codeMatch = msg.match(/\b(auth\/[a-z0-9-]+|storage\/[a-z0-9-]+|permission-denied|unauthenticated|unavailable|failed-precondition|already-exists|not-found)\b/i);
  if (codeMatch) return codeMatch[1].toLowerCase();
  if (msg.toLowerCase().includes('missing or insufficient permissions')) return 'permission-denied';
  if (msg.toLowerCase().includes('offline') || msg.toLowerCase().includes('network')) return 'unavailable';
  return 'unknown';
}

export function classifyFirebaseError(
  err: unknown,
  operation: string,
  targetPath?: string | null
): ClassifiedFirebaseError {
  const code = extractFirebaseErrorCode(err);
  const rawMsg = err instanceof Error ? err.message : String(err || '');
  const lower = rawMsg.toLowerCase();
  const path = targetPath || '';

  // Try unpacking legacy JSON FirestoreErrorInfo if present
  let innerMsg = rawMsg;
  if (rawMsg.startsWith('{') && rawMsg.includes('"operationType"')) {
    try {
      const parsed = JSON.parse(rawMsg) as { error?: string; path?: string };
      if (parsed.error) innerMsg = parsed.error;
    } catch {
      // ignore
    }
  }
  const innerLower = innerMsg.toLowerCase();

  if (
    code === 'auth/no-current-user' ||
    code === 'unauthenticated' ||
    lower.includes('not signed in') ||
    lower.includes('authentication required')
  ) {
    return {
      category: 'Authentication required',
      code,
      userMessage: 'Authentication required: Please sign in with your authorized Google account to sync or submit.',
      technicalHint: innerMsg.slice(0, 180),
      requiresReauth: true,
    };
  }

  if (
    code.startsWith('auth/id-token-expired') ||
    code.startsWith('auth/user-token-expired') ||
    code.startsWith('auth/requires-recent-login') ||
    code.startsWith('auth/invalid-user-token') ||
    lower.includes('session expired')
  ) {
    return {
      category: 'Session expired',
      code,
      userMessage: 'Your login session expired while working on the inspection form. Please re-authenticate; your local draft is safely preserved.',
      technicalHint: innerMsg.slice(0, 180),
      requiresReauth: true,
    };
  }

  if (lower.includes('email not verified') || lower.includes('email_verified')) {
    return {
      category: 'Email not verified',
      code: 'auth/email-not-verified',
      userMessage: 'Email verification required: Sign in with a verified Google Workspace / Gmail account.',
      technicalHint: innerMsg.slice(0, 180),
      requiresReauth: true,
    };
  }

  if (lower.includes('user role not assigned') || lower.includes('account is inactive')) {
    return {
      category: 'User role not assigned',
      code: 'auth/role-unassigned',
      userMessage: 'User role not assigned or inactive. Contact your Organization Admin or Super Admin.',
      technicalHint: innerMsg.slice(0, 180),
      requiresReauth: false,
    };
  }

  if (lower.includes('organization mismatch') || lower.includes('org mismatch')) {
    return {
      category: 'Organization mismatch',
      code: 'permission-denied/org-mismatch',
      userMessage: 'Organization mismatch: This inspection belongs to a different board/organization than the selected centre.',
      technicalHint: innerMsg.slice(0, 180),
      requiresReauth: false,
    };
  }

  if (lower.includes('centre access denied') || lower.includes('assigned centre')) {
    return {
      category: 'Centre access denied',
      code: 'permission-denied/centre-mismatch',
      userMessage: 'Centre access denied: Your logged-in Google email does not match the Director Email registered for this centre.',
      technicalHint: innerMsg.slice(0, 180),
      requiresReauth: false,
    };
  }

  if (
    code.startsWith('storage/') ||
    path.startsWith('organizations/')
  ) {
    return {
      category: 'Storage upload permission denied',
      code: code === 'unknown' ? 'storage/unauthorized' : code,
      userMessage: 'Storage upload permission denied or Firebase Storage bucket unavailable. Media metadata will remain backed up safely while Storage rules are verified.',
      technicalHint: innerMsg.slice(0, 180),
      requiresReauth: false,
    };
  }

  if (
    code === 'unavailable' ||
    code === 'auth/network-request-failed' ||
    innerLower.includes('offline') ||
    innerLower.includes('network') ||
    innerLower.includes('failed to fetch') ||
    (typeof navigator !== 'undefined' && navigator.onLine === false)
  ) {
    return {
      category: 'Network unavailable',
      code: code === 'unknown' ? 'network-unavailable' : code,
      userMessage: 'Network unavailable: Your changes are saved safely in local IndexedDB and will auto-sync as soon as connectivity returns.',
      technicalHint: innerMsg.slice(0, 180),
      requiresReauth: false,
    };
  }

  if (code === 'permission-denied' || innerLower.includes('missing or insufficient permissions')) {
    const hint =
      path.includes('/media') || path.includes('media/')
        ? 'Media attachment upload blocked by Firestore security rules (parent inspection must be in Draft or Clarification status, and image must be under 550KB).'
        : path.includes('inspections/') || path.includes('/inspections')
        ? 'Firestore permission denied on inspection record. Verify your centre Director Email matches your signed-in Google account and the inspection is not already locked in submitted status.'
        : 'Firestore permission denied for this operation.';
    return {
      category: 'Firestore permission denied',
      code: 'permission-denied',
      userMessage: hint,
      technicalHint: innerMsg.slice(0, 180),
      requiresReauth: false,
    };
  }

  if (code === 'failed-precondition' || lower.includes('already submitted')) {
    return {
      category: 'Validation failed',
      code,
      userMessage: innerMsg.slice(0, 220),
      technicalHint: innerMsg.slice(0, 180),
      requiresReauth: false,
    };
  }

  return {
    category: 'Firestore permission denied',
    code,
    userMessage: innerMsg.slice(0, 220) || `Operation "${operation}" could not be completed.`,
    technicalHint: innerMsg.slice(0, 180),
    requiresReauth: false,
  };
}
