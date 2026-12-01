import { GoogleAuthProvider, signInWithPopup, UserCredential } from 'firebase/auth';
import { auth, googleProvider } from './firebase';

/**
 * In-memory OAuth access token cache for Google Workspace (Drive & Gmail).
 * Never persisted to localStorage or sessionStorage.
 */
let cachedWorkspaceAccessToken: string | null = null;
let cachedWorkspaceEmail: string | null = null;
const cachedFolderIds = new Map<string, string>();
const listeners = new Set<() => void>();

function notifyWorkspaceListeners() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeWorkspaceTokenChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function captureWorkspaceCredential(cred: UserCredential | null | undefined): string | null {
  if (!cred) return null;
  const oauthCred = GoogleAuthProvider.credentialFromResult(cred);
  if (oauthCred?.accessToken) {
    cachedWorkspaceAccessToken = oauthCred.accessToken;
    cachedWorkspaceEmail = cred.user.email?.toLowerCase() || null;
    notifyWorkspaceListeners();
    return oauthCred.accessToken;
  }
  return null;
}

export function clearWorkspaceAccessToken() {
  if (cachedWorkspaceAccessToken !== null || cachedWorkspaceEmail !== null) {
    cachedWorkspaceAccessToken = null;
    cachedWorkspaceEmail = null;
    cachedFolderIds.clear();
    notifyWorkspaceListeners();
  }
}

export function getWorkspaceAccessToken(): string | null {
  const currentEmail = auth.currentUser?.email?.toLowerCase() || null;
  if (!currentEmail) {
    return null;
  }
  if (cachedWorkspaceEmail && cachedWorkspaceEmail !== currentEmail) {
    return null;
  }
  return cachedWorkspaceAccessToken;
}

export function hasWorkspaceAccessToken(): boolean {
  return Boolean(getWorkspaceAccessToken());
}

/**
 * Prompts the signed-in Google user to grant/refresh the in-memory
 * Google Drive & Gmail access token (e.g. after a page reload).
 */
export async function reconnectGoogleWorkspace(): Promise<{
  ok: boolean;
  accessToken?: string;
  error?: string;
}> {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    const token = captureWorkspaceCredential(result);
    if (!token) {
      return {
        ok: false,
        error: 'Google sign-in completed, but Drive & Gmail access permission was not granted.',
      };
    }
    return { ok: true, accessToken: token };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Google Workspace authorization was cancelled.',
    };
  }
}

async function ensureDriveFolder(
  accessToken: string,
  folderName: string,
  parentId?: string
): Promise<string | null> {
  const cacheKey = `${parentId || 'root'}::${folderName}`;
  const existingCached = cachedFolderIds.get(cacheKey);
  if (existingCached) return existingCached;

  const escapedName = folderName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const qParts = [
    `name = '${escapedName}'`,
    `mimeType = 'application/vnd.google-apps.folder'`,
    `trashed = false`,
  ];
  if (parentId) {
    qParts.push(`'${parentId}' in parents`);
  }

  const searchUrl = new URL('https://www.googleapis.com/drive/v3/files');
  searchUrl.searchParams.set('q', qParts.join(' and '));
  searchUrl.searchParams.set('fields', 'files(id,name)');
  searchUrl.searchParams.set('pageSize', '1');

  const searchRes = await fetch(searchUrl.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (searchRes.status === 401) {
    clearWorkspaceAccessToken();
    return null;
  }
  if (searchRes.ok) {
    const data = (await searchRes.json()) as { files?: { id: string }[] };
    if (data.files && data.files.length > 0) {
      cachedFolderIds.set(cacheKey, data.files[0].id);
      return data.files[0].id;
    }
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
      ...(parentId ? { parents: [parentId] } : {}),
    }),
  });
  if (!createRes.ok) {
    return null;
  }
  const created = (await createRes.json()) as { id?: string };
  if (created.id) {
    cachedFolderIds.set(cacheKey, created.id);
    return created.id;
  }
  return null;
}

export async function uploadMediaToGoogleDrive(params: {
  orgId: string;
  inspectionId: string;
  category: string;
  fileName: string;
  blob: Blob;
}): Promise<{
  uploaded: boolean;
  fileId?: string;
  webViewLink?: string;
  reason?: string;
}> {
  const accessToken = getWorkspaceAccessToken();
  if (!accessToken) {
    return { uploaded: false, reason: 'Google Drive session not connected.' };
  }

  try {
    const rootFolderId = await ensureDriveFolder(accessToken, 'CBMCE & CBVSD Inspections');
    if (!rootFolderId) {
      return { uploaded: false, reason: 'Could not access Google Drive app folder.' };
    }
    const inspFolderName = `${params.orgId.toUpperCase()}_${params.inspectionId}`;
    const inspFolderId =
      (await ensureDriveFolder(accessToken, inspFolderName, rootFolderId)) || rootFolderId;

    const metadata = {
      name: `${params.category}_${params.fileName}`,
      parents: [inspFolderId],
      description: `CBMCE & CBVSD Inspection Asset (${params.inspectionId} / ${params.category})`,
    };

    const boundary = `cbmce_drive_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const metaPart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(
      metadata
    )}\r\n`;
    const mediaHeader = `--${boundary}\r\nContent-Type: ${
      params.blob.type || 'application/octet-stream'
    }\r\n\r\n`;
    const endBoundary = `\r\n--${boundary}--`;

    const multipartBody = new Blob([metaPart, mediaHeader, params.blob, endBoundary], {
      type: `multipart/related; boundary=${boundary}`,
    });

    const uploadRes = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        body: multipartBody,
      }
    );

    if (uploadRes.status === 401) {
      clearWorkspaceAccessToken();
      return { uploaded: false, reason: 'Google Drive permission token expired.' };
    }
    if (!uploadRes.ok) {
      const errText = await uploadRes.text().catch(() => '');
      return {
        uploaded: false,
        reason: `Google Drive HTTP ${uploadRes.status}: ${errText.slice(0, 120)}`,
      };
    }

    const uploadedJson = (await uploadRes.json()) as {
      id?: string;
      webViewLink?: string;
    };
    return {
      uploaded: Boolean(uploadedJson.id),
      fileId: uploadedJson.id,
      webViewLink:
        uploadedJson.webViewLink ||
        (uploadedJson.id ? `https://drive.google.com/file/d/${uploadedJson.id}/view` : undefined),
    };
  } catch (err) {
    return {
      uploaded: false,
      reason: err instanceof Error ? err.message : 'Google Drive upload failed.',
    };
  }
}
