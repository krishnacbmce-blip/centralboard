import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Database,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  AuthSessionCheckResult,
  testFirestoreConnection,
  testStorageConnectivity,
  verifyActiveAuthSession,
} from '../lib/firebase';
import {
  DiagnosticSnapshot,
  getDiagnosticSnapshot,
  resetDiagnosticCounters,
} from '../lib/firebaseDiagnostics';
import { flushOfflineSyncQueue, listSyncQueue, SyncQueueItem } from '../lib/platformDb';
import {
  CentreRecord,
  InspectionSubmission,
  OrganizationId,
  UserAccount,
} from '../types/dualOrg';

interface AdminFirebaseDiagnosticsPanelProps {
  account: UserAccount;
  orgScope: 'all' | OrganizationId;
  centres: CentreRecord[];
  inspections: InspectionSubmission[];
  onRefreshWorkspace: () => Promise<void>;
}

export function AdminFirebaseDiagnosticsPanel({
  account,
  orgScope,
  centres,
  inspections,
  onRefreshWorkspace,
}: AdminFirebaseDiagnosticsPanelProps) {
  const isAuthorized = account.role === 'super_admin' || account.role === 'org_admin';

  const [probing, setProbing] = useState(false);
  const [authProbe, setAuthProbe] = useState<AuthSessionCheckResult | null>(null);
  const [firestoreProbe, setFirestoreProbe] = useState<{
    ok: boolean;
    latencyMs: number;
    error?: string;
  } | null>(null);
  const [storageProbe, setStorageProbe] = useState<{
    status: 'CONNECTED' | 'RULES_OR_AUTH_BLOCKED' | 'BUCKET_UNAVAILABLE' | 'OFFLINE';
    bucket: string;
    message: string;
  } | null>(null);
  const [snapshot, setSnapshot] = useState<DiagnosticSnapshot>(() => getDiagnosticSnapshot());
  const [queueItems, setQueueItems] = useState<SyncQueueItem[]>([]);
  const [flushNotice, setFlushNotice] = useState<string | null>(null);

  const runLiveProbes = useCallback(async () => {
    if (!isAuthorized) return;
    setProbing(true);
    try {
      const [authRes, fsRes, stRes, q] = await Promise.all([
        verifyActiveAuthSession(false),
        testFirestoreConnection(true),
        testStorageConnectivity(account.uid),
        listSyncQueue(),
      ]);
      setAuthProbe(authRes);
      setFirestoreProbe(fsRes);
      setStorageProbe(stRes);
      setQueueItems(q);
      setSnapshot(getDiagnosticSnapshot());
    } finally {
      setProbing(false);
    }
  }, [account.uid, isAuthorized]);

  useEffect(() => {
    void runLiveProbes();
  }, [runLiveProbes]);

  if (!isAuthorized) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="rounded-xl bg-red-50 border border-red-200 p-4 text-xs text-red-900 font-bold">
          ACCESS DENIED: Firebase Diagnostics is strictly restricted to Organization Admins and Super Administrators.
        </div>
      </div>
    );
  }

  const syncedInspCount = inspections.filter((i) => i.syncStatus === 'cloud').length;
  const pendingDraftCount = inspections.filter(
    (i) => i.status === 'draft' && i.syncStatus !== 'cloud'
  ).length;
  const approvedGpsCentres = centres.filter((c) => c.gpsStatus === 'APPROVED').length;
  const readinessOk =
    Boolean(authProbe?.ok) &&
    Boolean(firestoreProbe?.ok) &&
    account.active &&
    centres.length > 0 &&
    approvedGpsCentres > 0;

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#0B1F3A]" />
              Firebase Cloud Health &amp; Sync Diagnostics (Admin Only)
            </h2>
            <p className="text-xs text-slate-500">
              Live Auth token, Firestore Rules, Firebase Storage, IndexedDB sync queue, and submission readiness telemetry. Private identity docs &amp; credentials are excluded.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={probing}
              onClick={() => void runLiveProbes()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0B1F3A] text-white text-xs font-bold cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} />
              {probing ? 'Probing...' : 'Run Live Probe'}
            </button>
            <button
              type="button"
              onClick={async () => {
                const res = await flushOfflineSyncQueue(account.role);
                setFlushNotice(
                  `Queue flush complete: ${res.flushedCount} synced, ${res.remainingCount} remaining.${
                    res.lastError ? ` Last note: ${res.lastError}` : ''
                  }`
                );
                await runLiveProbes();
                if (res.flushedCount > 0) await onRefreshWorkspace();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
            >
              <Cloud className="w-3.5 h-3.5" />
              Flush Offline Queue ({queueItems.length})
            </button>
            <button
              type="button"
              onClick={() => {
                resetDiagnosticCounters();
                setSnapshot(getDiagnosticSnapshot());
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Reset Counters
            </button>
          </div>
        </div>

        {flushNotice && (
          <div className="rounded-lg bg-blue-50 border border-blue-200 px-3.5 py-2.5 text-xs text-blue-900 font-semibold">
            {flushNotice}
          </div>
        )}

        {/* Primary Telemetry Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
          {/* 1. Auth Status */}
          <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-1">
            <div className="font-bold text-slate-700 flex items-center justify-between">
              <span>Firebase Auth Status</span>
              {authProbe?.ok ? (
                <span className="text-emerald-700 font-bold flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" /> VERIFIED
                </span>
              ) : (
                <span className="text-red-700 font-bold flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" /> ATTENTION
                </span>
              )}
            </div>
            <div className="text-slate-600">
              Email Verified: <strong>{authProbe?.emailVerified ? 'Yes' : 'No'}</strong>
            </div>
            <div className="text-slate-500 text-[11px] truncate">
              Token Expires:{' '}
              {authProbe?.tokenExpiresAt
                ? new Date(authProbe.tokenExpiresAt).toLocaleString()
                : 'N/A'}
            </div>
          </div>

          {/* 2. Firestore Connectivity */}
          <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-1">
            <div className="font-bold text-slate-700 flex items-center justify-between">
              <span className="flex items-center gap-1">
                <Database className="w-3.5 h-3.5" /> Firestore Connectivity
              </span>
              {firestoreProbe?.ok ? (
                <span className="text-emerald-700 font-bold">
                  CONNECTED ({firestoreProbe.latencyMs}ms)
                </span>
              ) : (
                <span className="text-red-700 font-bold">DISCONNECTED</span>
              )}
            </div>
            <div className="text-slate-600">
              Rule Target: <span className="font-mono">test/connection</span>
            </div>
            {firestoreProbe?.error && (
              <div className="text-[11px] text-red-700">{firestoreProbe.error}</div>
            )}
          </div>

          {/* 3. Storage Connectivity */}
          <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-1">
            <div className="font-bold text-slate-700 flex items-center justify-between">
              <span className="flex items-center gap-1">
                <HardDrive className="w-3.5 h-3.5" /> Storage Connectivity
              </span>
              <span
                className={`font-bold ${
                  storageProbe?.status === 'CONNECTED'
                    ? 'text-emerald-700'
                    : 'text-amber-700'
                }`}
              >
                {storageProbe?.status || 'CHECKING'}
              </span>
            </div>
            <div className="text-[11px] font-mono text-slate-600 truncate">
              Bucket: {storageProbe?.bucket || '—'}
            </div>
            <div className="text-[11px] text-slate-500">{storageProbe?.message || ''}</div>
          </div>

          {/* 4. Current UID & Role */}
          <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-1">
            <div className="font-bold text-slate-700">Authenticated Identity &amp; Role</div>
            <div className="font-mono text-[11px] text-slate-800 break-all">
              UID: {account.uid}
            </div>
            <div className="text-slate-700">
              Role: <strong className="uppercase">{account.role}</strong> • Active:{' '}
              <strong>{account.active ? 'Yes' : 'No'}</strong>
            </div>
          </div>

          {/* 5. Active Org / Centre Scope */}
          <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-1">
            <div className="font-bold text-slate-700">Organization &amp; Centre Scope</div>
            <div className="text-slate-700">
              Scope: <strong className="uppercase">{orgScope}</strong> (Assigned:{' '}
              <span className="uppercase">{account.assignedOrgId}</span>)
            </div>
            <div className="text-slate-600">
              Scoped Centres: <strong>{centres.length}</strong> ({approvedGpsCentres} GPS Approved)
            </div>
          </div>

          {/* 6. Draft Sync & Queue Status */}
          <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-1">
            <div className="font-bold text-slate-700">Draft Sync &amp; Offline Queue</div>
            <div className="text-slate-700">
              Cloud Synced: <strong>{syncedInspCount}/{inspections.length}</strong> • Pending Local:{' '}
              <strong>{pendingDraftCount}</strong>
            </div>
            <div className="text-slate-600">
              Offline Queue Items: <strong>{queueItems.length}</strong>
            </div>
          </div>

          {/* 7. Failed Upload & Sync Counts */}
          <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-1">
            <div className="font-bold text-slate-700">Failed Upload &amp; Sync Counts</div>
            <div className="text-slate-700">
              Failed Media Uploads: <strong className="tabular-nums">{snapshot.failedUploadCount}</strong>
            </div>
            <div className="text-slate-700">
              Failed Draft Syncs: <strong className="tabular-nums">{snapshot.failedSyncCount}</strong>
            </div>
          </div>

          {/* 8. Last Sync Timestamp & Last Error Code */}
          <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-1">
            <div className="font-bold text-slate-700">Last Sync &amp; Last Error Code</div>
            <div className="text-slate-600">
              Last Sync:{' '}
              <strong>
                {snapshot.lastSuccessfulSyncAt
                  ? new Date(snapshot.lastSuccessfulSyncAt).toLocaleString()
                  : 'No sync recorded yet'}
              </strong>
            </div>
            <div className="text-[11px] font-mono text-slate-700">
              Last Error Code: {snapshot.lastErrorCode || 'NONE'}
              {snapshot.lastErrorCategory ? ` (${snapshot.lastErrorCategory})` : ''}
            </div>
          </div>

          {/* 9. Final Submission Readiness */}
          <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-1">
            <div className="font-bold text-slate-700 flex items-center justify-between">
              <span>Final Submission Readiness</span>
              <span className={readinessOk ? 'text-emerald-700 font-bold' : 'text-amber-700 font-bold'}>
                {readinessOk ? 'READY' : 'CHECK REQUIRED'}
              </span>
            </div>
            <div className="text-[11px] text-slate-600">
              {readinessOk
                ? 'Auth verified, Firestore live, and GPS-approved centres active for atomic transaction submission.'
                : 'Ensure at least 1 active centre has Approved GPS and live Firestore connectivity.'}
            </div>
          </div>
        </div>

        {/* Last Error Details Banner */}
        {snapshot.lastErrorMessage && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 text-xs text-amber-950 space-y-1">
            <div className="font-bold">
              Latest Recorded Diagnostic ({snapshot.lastErrorCategory} · {snapshot.lastErrorCode})
            </div>
            <div>{snapshot.lastErrorMessage}</div>
            {snapshot.lastErrorAt && (
              <div className="text-[11px] text-amber-800">
                Recorded at: {new Date(snapshot.lastErrorAt).toLocaleString()}
              </div>
            )}
          </div>
        )}

        {/* Dedicated Failed Cloud Synchronization Attempts View */}
        {(() => {
          const inspById = new Map(inspections.map((ins) => [ins.id, ins]));
          const failedEvents = snapshot.recentEvents
            .filter((ev) => !ev.ok)
            .map((ev) => {
              const rawInspId = ev.inspectionId || '—';
              const matched = rawInspId !== '—' ? inspById.get(rawInspId) : undefined;
              return {
                id: ev.id,
                timestamp: ev.timestamp,
                inspectionId: matched ? `${matched.inspectionId} (${matched.id})` : rawInspId,
                organizationId: matched?.organization_id,
                code: ev.code,
                category: ev.category,
                errorMessage: ev.message,
              };
            })
            .filter((row) => orgScope === 'all' || !row.organizationId || row.organizationId === orgScope);

          const failedQueueRows = queueItems
            .filter((q) => Boolean(q.lastError))
            .map((q) => {
              const matched = inspById.get(q.inspectionId);
              return {
                id: `queue_${q.id}`,
                timestamp: q.updatedAt,
                inspectionId: matched ? `${matched.inspectionId} (${q.inspectionId})` : q.inspectionId,
                organizationId: matched?.organization_id,
                code: `queued (${q.attempts} retries)`,
                category: q.itemType === 'media' ? 'Offline Media Queue' : 'Offline Draft Queue',
                errorMessage: q.lastError || 'Pending retry in offline queue',
              };
            })
            .filter((row) => orgScope === 'all' || !row.organizationId || row.organizationId === orgScope);

          const failedSyncRows = [...failedEvents, ...failedQueueRows].sort(
            (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
          );

          return (
            <div className="space-y-2 rounded-xl border border-red-200 bg-red-50/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-red-900 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-red-600" />
                  Recent Failed Cloud Synchronization Attempts ({failedSyncRows.length})
                </h3>
                <span className="text-[11px] text-red-800">
                  Shows error message, timestamp &amp; associated Inspection ID
                </span>
              </div>
              <div className="overflow-x-auto bg-white rounded-lg border border-red-200">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-red-50 text-red-950 text-left">
                      <th className="p-2 border-b border-red-200">Timestamp</th>
                      <th className="p-2 border-b border-red-200">Inspection ID</th>
                      <th className="p-2 border-b border-red-200">Category / Code</th>
                      <th className="p-2 border-b border-red-200">Error Message</th>
                    </tr>
                  </thead>
                  <tbody>
                    {failedSyncRows.map((row) => (
                      <tr key={row.id} className="hover:bg-red-50/30">
                        <td className="p-2 border-b border-red-100 font-mono text-[11px] whitespace-nowrap">
                          {new Date(row.timestamp).toLocaleString()}
                        </td>
                        <td className="p-2 border-b border-red-100 font-mono text-[11px] font-bold text-slate-900">
                          {row.inspectionId}
                        </td>
                        <td className="p-2 border-b border-red-100">
                          <div className="font-semibold text-red-900">{row.category}</div>
                          <div className="font-mono text-[11px] text-red-700">{row.code}</div>
                        </td>
                        <td className="p-2 border-b border-red-100 text-slate-800">{row.errorMessage}</td>
                      </tr>
                    ))}
                    {failedSyncRows.length === 0 && (
                      <tr>
                        <td colSpan={4} className="p-4 text-center text-slate-500">
                          No failed cloud synchronization attempts recorded.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })()}

        {/* Telemetry Log Table */}
        <div className="space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
            Recent Cloud Sync &amp; Submission Telemetry ({snapshot.recentEvents.length})
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-100 text-slate-700 text-left">
                  <th className="p-2 border border-slate-200">Timestamp</th>
                  <th className="p-2 border border-slate-200">Inspection ID</th>
                  <th className="p-2 border border-slate-200">Status</th>
                  <th className="p-2 border border-slate-200">Category / Code</th>
                  <th className="p-2 border border-slate-200">Operation &amp; Target</th>
                  <th className="p-2 border border-slate-200">Diagnostic Note</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.recentEvents.map((ev) => (
                  <tr key={ev.id}>
                    <td className="p-2 border border-slate-200 font-mono text-[11px] whitespace-nowrap">
                      {new Date(ev.timestamp).toLocaleString()}
                    </td>
                    <td className="p-2 border border-slate-200 font-mono text-[11px] font-semibold">
                      {ev.inspectionId || '—'}
                    </td>
                    <td className="p-2 border border-slate-200 font-bold">
                      <span className={ev.ok ? 'text-emerald-700' : 'text-red-700'}>
                        {ev.ok ? 'OK' : 'ERROR'}
                      </span>
                    </td>
                    <td className="p-2 border border-slate-200">
                      <div className="font-semibold">{ev.category}</div>
                      <div className="font-mono text-[11px] text-slate-500">{ev.code}</div>
                    </td>
                    <td className="p-2 border border-slate-200 font-mono text-[11px]">
                      {ev.operation}: {ev.target}
                    </td>
                    <td className="p-2 border border-slate-200">{ev.message}</td>
                  </tr>
                ))}
                {snapshot.recentEvents.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-4 text-center text-slate-500">
                      No diagnostic events recorded in this browser session yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
