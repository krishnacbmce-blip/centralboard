import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Eye,
  FileCheck2,
  LogOut,
  MapPin,
  Navigation,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
} from 'lucide-react';
import {
  CentreRecord,
  InspectionMediaAsset,
  InspectionSubmission,
  OrganizationConfig,
  OrganizationId,
  PhysicalChecklistItem,
  PhysicalInspectionReport,
  UserAccount,
} from '../types/dualOrg';
import {
  fetchMediaForInspection,
  fetchMediaForPhysicalInspection,
  listPhysicalInspectionsForAccount,
  normalizeId,
  savePhysicalInspectionReport,
  uploadPhysicalInspectionPhoto,
} from '../lib/platformDb';
import { GpsVerificationPanel } from './GpsVerificationPanel';
import { LiveCameraCaptureModal } from './LiveCameraCaptureModal';
import { OrgLogo } from './OrgLogo';
import { SignaturePadCard } from './SignaturePadCard';

const DEFAULT_PHYSICAL_CHECKLIST: { key: string; label: string }[] = [
  { key: 'signboard_existence', label: 'Centre Existence & Authorized Signboard Display' },
  { key: 'classroom_environment', label: 'Classroom Environment, Furniture & Cleanliness' },
  { key: 'computer_lab_systems', label: 'Computer Lab Systems Count & Working Condition' },
  { key: 'internet_power_backup', label: 'Broadband Internet & Power Backup Functional' },
  { key: 'attendance_registers', label: 'Student Attendance & Practical Lab Registers' },
  { key: 'faculty_verification', label: 'Teaching Faculty Presence & Qualification Check' },
  { key: 'cctv_security', label: 'CCTV Cameras & Premises Security Arrangement' },
  { key: 'branding_compliance', label: 'Official Board Branding & Certificate Display' },
];

interface InspectorPortalProps {
  account: UserAccount;
  organizations: Record<OrganizationId, OrganizationConfig>;
  centres: CentreRecord[];
  inspections: InspectionSubmission[];
  onRefreshWorkspace: () => Promise<void>;
  onBackToGate: () => void;
  onSignOut: () => Promise<void>;
}

export function InspectorPortal({
  account,
  organizations,
  centres,
  inspections,
  onRefreshWorkspace,
  onBackToGate,
  onSignOut,
}: InspectorPortalProps) {
  const [activeTab, setActiveTab] = useState<'tasks' | 'history'>('tasks');
  const [physicalReports, setPhysicalReports] = useState<PhysicalInspectionReport[]>([]);
  const [loadingReports, setLoadingReports] = useState(false);

  const [selectedInspId, setSelectedInspId] = useState<string | null>(null);
  const [directorMedia, setDirectorMedia] = useState<InspectionMediaAsset[]>([]);
  const [physicalDraft, setPhysicalDraft] = useState<PhysicalInspectionReport | null>(null);
  const [physicalPhotos, setPhysicalPhotos] = useState<InspectionMediaAsset[]>([]);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadPhysicalReports = useCallback(async () => {
    setLoadingReports(true);
    try {
      const list = await listPhysicalInspectionsForAccount(account);
      setPhysicalReports(list);
    } finally {
      setLoadingReports(false);
    }
  }, [account]);

  useEffect(() => {
    void loadPhysicalReports();
  }, [loadPhysicalReports]);

  const centreMap = useMemo(() => new Map(centres.map((c) => [c.id, c])), [centres]);

  const selectedInspection = useMemo(
    () => inspections.find((i) => i.id === selectedInspId) || null,
    [inspections, selectedInspId]
  );

  const selectedCentre = useMemo(
    () => (selectedInspection ? centreMap.get(selectedInspection.centreId) || null : null),
    [centreMap, selectedInspection]
  );

  const selectedOrg = selectedInspection ? organizations[selectedInspection.organization_id] : null;

  const openInspectionWorkspace = async (insp: InspectionSubmission) => {
    setBanner(null);
    setSelectedInspId(insp.id);
    const media = await fetchMediaForInspection(insp.id, account);
    setDirectorMedia(media);

    const existingPhysical = physicalReports.find(
      (r) => r.inspectionId === insp.id && r.inspectorEmail.toLowerCase() === account.email.toLowerCase()
    );
    if (existingPhysical) {
      setPhysicalDraft(existingPhysical);
      const photos = await fetchMediaForPhysicalInspection(existingPhysical.id);
      setPhysicalPhotos(photos);
    } else {
      const nowIso = new Date().toISOString();
      const freshChecklist: PhysicalChecklistItem[] = DEFAULT_PHYSICAL_CHECKLIST.map((item) => ({
        key: item.key,
        label: item.label,
        verification: 'verified',
        remarks: '',
      }));
      setPhysicalDraft({
        id: normalizeId('phys'),
        inspectionId: insp.id,
        organization_id: insp.organization_id,
        centreId: insp.centreId,
        centreCode: insp.centreCode,
        centreName: insp.centreName,
        inspectorUid: account.uid,
        inspectorEmail: account.email,
        inspectorName: account.displayName,
        status: 'draft',
        gpsVerification: null,
        checklistItems: freshChecklist,
        findingsSummary: '',
        recommendation: 'RECOMMEND_APPROVAL',
        inspectorSignatureDataUrl: '',
        photoCount: 0,
        submittedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      setPhysicalPhotos([]);
    }
  };

  const handleSaveOrSubmitPhysical = async (submitNow: boolean) => {
    if (!physicalDraft || !selectedOrg) return;
    if (submitNow) {
      if (!physicalDraft.gpsVerification) {
        setBanner({
          type: 'error',
          text: 'GPS check required: Verify your live coordinates at the centre before submitting.',
        });
        return;
      }
      if (
        selectedCentre?.data.approvedGps &&
        !physicalDraft.gpsVerification.withinRadius
      ) {
        setBanner({
          type: 'error',
          text: `Out of geofence (${physicalDraft.gpsVerification.distanceMeters}m away). Stand within ${selectedCentre.gpsRadiusMeters}m of the centre to submit.`,
        });
        return;
      }
      if (physicalPhotos.length < 1) {
        setBanner({
          type: 'error',
          text: 'At least 1 live camera inspection photo is required before submitting.',
        });
        return;
      }
      if (!physicalDraft.findingsSummary.trim()) {
        setBanner({
          type: 'error',
          text: 'Please enter physical inspection findings summary before submitting.',
        });
        return;
      }
      if (!physicalDraft.inspectorSignatureDataUrl) {
        setBanner({
          type: 'error',
          text: 'Inspector digital signature confirmation is required before submitting.',
        });
        return;
      }
    }

    setSaving(true);
    setBanner(null);
    try {
      const saved = await savePhysicalInspectionReport(
        {
          ...physicalDraft,
          photoCount: physicalPhotos.length,
        },
        submitNow
      );
      setPhysicalDraft(saved);
      await loadPhysicalReports();
      setBanner({
        type: 'success',
        text: submitNow
          ? `Physical inspection report ${saved.id} submitted to ${selectedOrg.shortName} Admin Console.`
          : 'Physical inspection draft saved to cloud.',
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save physical inspection report.',
      });
    } finally {
      setSaving(false);
    }
  };

  const sortedTasks = useMemo(() => {
    return [...inspections].sort((a, b) => {
      const aMine = a.assignedInspectorEmail?.toLowerCase() === account.email.toLowerCase() ? 1 : 0;
      const bMine = b.assignedInspectorEmail?.toLowerCase() === account.email.toLowerCase() ? 1 : 0;
      if (aMine !== bMine) return bMine - aMine;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
  }, [account.email, inspections]);

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Bar */}
      <header className="bg-[#0B1F3A] text-white border-b border-white/15 sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <ClipboardCheck className="w-6 h-6 text-[#C59B27] shrink-0" />
            <div>
              <div className="text-sm font-bold tracking-tight">
                Field Inspector Console — CBMCE &amp; CBVSD
              </div>
              <div className="text-[11px] text-slate-300">
                {account.displayName} ({account.email}) · Scope: {account.assignedOrgId.toUpperCase()}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={async () => {
                await onRefreshWorkspace();
                await loadPhysicalReports();
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 font-semibold cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingReports ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={onBackToGate}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 font-semibold cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Portal Home
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-600/80 hover:bg-red-600 font-semibold cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl w-full mx-auto px-4 py-5 space-y-5 flex-1">
        {/* Tabs */}
        {!selectedInspection && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setActiveTab('tasks')}
                className={`px-4 py-2 rounded-xl text-xs font-bold cursor-pointer ${
                  activeTab === 'tasks'
                    ? 'bg-[#0B1F3A] text-white'
                    : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                Assigned Centre Inspections ({sortedTasks.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('history')}
                className={`px-4 py-2 rounded-xl text-xs font-bold cursor-pointer ${
                  activeTab === 'history'
                    ? 'bg-[#0B1F3A] text-white'
                    : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                My Physical Reports ({physicalReports.length})
              </button>
            </div>
          </div>
        )}

        {banner && (
          <div
            className={`rounded-xl border px-4 py-3 text-xs font-semibold flex items-center gap-2 ${
              banner.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
        )}

        {/* List View */}
        {!selectedInspection && activeTab === 'tasks' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {sortedTasks.map((insp) => {
              const org = organizations[insp.organization_id];
              const centre = centreMap.get(insp.centreId);
              const existingReport = physicalReports.find((r) => r.inspectionId === insp.id);
              const isAssigned =
                insp.assignedInspectorEmail?.toLowerCase() === account.email.toLowerCase();

              return (
                <div
                  key={insp.id}
                  className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 shadow-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <OrgLogo org={org} size="sm" />
                      <div>
                        <div className="text-[11px] font-bold uppercase text-slate-500">
                          {org.shortName} • {insp.centreCode}
                        </div>
                        <h3 className="text-sm font-bold text-slate-900">{insp.centreName}</h3>
                      </div>
                    </div>
                    {isAssigned && (
                      <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-bold uppercase">
                        Assigned to You
                      </span>
                    )}
                  </div>

                  <div className="text-xs text-slate-600 space-y-1">
                    <div>
                      Inspection ID: <span className="font-mono font-semibold">{insp.inspectionId}</span>
                    </div>
                    <div>
                      Director: <strong>{insp.reportData.directorProfile.fullName}</strong> (Score:{' '}
                      <strong>{insp.overallScore}%</strong>)
                    </div>
                    {centre && (
                      <div>
                        Location: {centre.data.city}, {centre.data.district}, {centre.data.state}
                      </div>
                    )}
                    <div>
                      Director Status:{' '}
                      <strong className="uppercase">{insp.status.replace('_', ' ')}</strong>
                      {existingReport && (
                        <>
                          {' '}
                          • Physical Audit:{' '}
                          <strong
                            className={
                              existingReport.status === 'submitted'
                                ? 'text-emerald-700'
                                : 'text-amber-700'
                            }
                          >
                            {existingReport.status.toUpperCase()}
                          </strong>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void openInspectionWorkspace(insp)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0B1F3A] text-white text-xs font-bold hover:bg-[#132d52] cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      {existingReport?.status === 'submitted'
                        ? 'View Submitted Audit'
                        : existingReport
                        ? 'Resume Physical Inspection'
                        : 'Start Physical Inspection'}
                    </button>

                    {centre?.data.approvedGps && (
                      <a
                        href={`https://www.google.com/maps/dir/?api=1&destination=${centre.data.approvedGps.lat},${centre.data.approvedGps.lng}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Navigation className="w-3.5 h-3.5" />
                        Directions
                      </a>
                    )}
                  </div>
                </div>
              );
            })}

            {sortedTasks.length === 0 && (
              <div className="col-span-full bg-white border border-slate-200 rounded-xl p-8 text-center text-xs text-slate-500">
                No centre inspections are currently assigned to your account or organization scope.
              </div>
            )}
          </div>
        )}

        {/* Physical Report History View */}
        {!selectedInspection && activeTab === 'history' && (
          <div className="bg-white border border-slate-200 rounded-xl p-4 overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-100 text-slate-700 text-left">
                  <th className="p-2.5 border border-slate-200">Report ID</th>
                  <th className="p-2.5 border border-slate-200">Org / Centre</th>
                  <th className="p-2.5 border border-slate-200">Recommendation</th>
                  <th className="p-2.5 border border-slate-200">Photos</th>
                  <th className="p-2.5 border border-slate-200">Status</th>
                  <th className="p-2.5 border border-slate-200">Updated</th>
                </tr>
              </thead>
              <tbody>
                {physicalReports.map((rep) => (
                  <tr key={rep.id}>
                    <td className="p-2.5 border border-slate-200 font-mono">{rep.id}</td>
                    <td className="p-2.5 border border-slate-200">
                      <span className="font-bold uppercase">{rep.organization_id}</span> •{' '}
                      {rep.centreName} ({rep.centreCode})
                    </td>
                    <td className="p-2.5 border border-slate-200 font-semibold">
                      {rep.recommendation.replace(/_/g, ' ')}
                    </td>
                    <td className="p-2.5 border border-slate-200 tabular-nums">{rep.photoCount}</td>
                    <td className="p-2.5 border border-slate-200 font-bold uppercase">
                      {rep.status}
                    </td>
                    <td className="p-2.5 border border-slate-200">
                      {new Date(rep.updatedAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
                {physicalReports.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-6 text-center text-slate-500">
                      You have not started any physical inspection reports yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Active Inspection Workspace */}
        {selectedInspection && selectedOrg && physicalDraft && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setSelectedInspId(null);
                  setPhysicalDraft(null);
                  setBanner(null);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to Assigned Inspections
              </button>

              {selectedCentre?.data.approvedGps && (
                <a
                  href={`https://www.google.com/maps/dir/?api=1&destination=${selectedCentre.data.approvedGps.lat},${selectedCentre.data.approvedGps.lng}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-700 text-white text-xs font-bold hover:bg-blue-800"
                >
                  <Navigation className="w-3.5 h-3.5" />
                  Navigate via Google Maps
                </a>
              )}
            </div>

            {/* 1. Director Submission Read-Only Summary */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2.5">
                  <OrgLogo org={selectedOrg} size="sm" />
                  <div>
                    <div className="text-xs font-bold text-slate-500 uppercase">
                      Director Self-Inspection Summary (Strictly Read-Only)
                    </div>
                    <h2 className="text-base font-bold text-slate-900">
                      {selectedInspection.centreName} ({selectedInspection.centreCode}) —{' '}
                      {selectedInspection.inspectionId}
                    </h2>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded bg-slate-100 border border-slate-200 text-xs font-bold text-slate-800">
                  Self-Score: {selectedInspection.overallScore}%
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Director</div>
                  <div className="font-bold text-slate-900">
                    {selectedInspection.reportData.directorProfile.fullName}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Machines (Working)</div>
                  <div className="font-bold text-slate-900">
                    {selectedInspection.reportData.infrastructureBaseline.workingComputers || '0'} /{' '}
                    {selectedInspection.reportData.infrastructureBaseline.numberOfMachines || '0'}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Active Students</div>
                  <div className="font-bold text-slate-900">
                    {selectedInspection.reportData.academicInfo.totalActiveStudents || '0'}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Faculty Count</div>
                  <div className="font-bold text-slate-900">
                    {selectedInspection.reportData.facultyList.length}
                  </div>
                </div>
              </div>

              {directorMedia.length > 0 && (
                <div>
                  <div className="text-xs font-bold text-slate-700 mb-2">
                    Director Live Facility Photos ({directorMedia.length} non-sensitive assets)
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {directorMedia
                      .filter((m) => m.kind === 'photo')
                      .slice(0, 8)
                      .map((m) => (
                        <div key={m.id} className="border border-slate-200 rounded-lg overflow-hidden">
                          <img
                            src={m.downloadUrl || m.dataUrl}
                            alt={m.metadata.label}
                            className="w-full h-24 object-cover"
                          />
                          <div className="p-1.5 text-[10px] font-semibold text-slate-700 truncate">
                            {m.metadata.label}
                          </div>
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </div>

            {/* 2. Live GPS Geofence Verification */}
            <GpsVerificationPanel
              mode="director_geofence"
              centreName={selectedInspection.centreName}
              centreCode={selectedInspection.centreCode}
              gpsStatus={selectedCentre?.gpsStatus || 'APPROVED'}
              approvedGps={selectedCentre?.data.approvedGps || null}
              pendingGps={selectedCentre?.data.pendingGps || null}
              radiusMeters={selectedCentre?.gpsRadiusMeters || selectedOrg.config.defaultGpsRadiusMeters}
              maxAccuracyMeters={selectedOrg.config.maxGpsAccuracyMeters}
              accentColor={selectedOrg.config.primaryColor}
              onGeofenceVerified={(res) => {
                setPhysicalDraft((prev) => (prev ? { ...prev, gpsVerification: res } : prev));
              }}
            />

            {/* 3. Physical Checklist */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#0B1F3A]" />
                  Independent Physical Inspection Verification Checklist
                </h3>
                {physicalDraft.status === 'submitted' && (
                  <span className="px-2.5 py-1 rounded bg-emerald-100 text-emerald-900 text-xs font-bold">
                    SUBMITTED &amp; LOCKED
                  </span>
                )}
              </div>

              <div className="space-y-3">
                {physicalDraft.checklistItems.map((item, idx) => (
                  <div
                    key={item.key}
                    className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-slate-900">
                        {idx + 1}. {item.label}
                      </span>
                      <div className="flex gap-1.5">
                        {(['verified', 'not_verified', 'na'] as const).map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            disabled={physicalDraft.status === 'submitted'}
                            onClick={() =>
                              setPhysicalDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      checklistItems: prev.checklistItems.map((it) =>
                                        it.key === item.key ? { ...it, verification: opt } : it
                                      ),
                                    }
                                  : prev
                              )
                            }
                            className={`px-2.5 py-1 rounded font-bold uppercase cursor-pointer ${
                              item.verification === opt
                                ? opt === 'verified'
                                  ? 'bg-emerald-700 text-white'
                                  : opt === 'not_verified'
                                  ? 'bg-red-700 text-white'
                                  : 'bg-slate-700 text-white'
                                : 'bg-white border border-slate-300 text-slate-700'
                            }`}
                          >
                            {opt === 'verified'
                              ? 'Verified'
                              : opt === 'not_verified'
                              ? 'Not Verified'
                              : 'N/A'}
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      type="text"
                      disabled={physicalDraft.status === 'submitted'}
                      value={item.remarks}
                      onChange={(e) =>
                        setPhysicalDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                checklistItems: prev.checklistItems.map((it) =>
                                  it.key === item.key ? { ...it, remarks: e.target.value } : it
                                ),
                              }
                            : prev
                        )
                      }
                      placeholder="Physical verification remarks..."
                      className="w-full px-3 py-1.5 rounded border border-slate-300 bg-white"
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* 4. Inspector Live Camera Evidence */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <Camera className="w-4 h-4 text-[#0B1F3A]" />
                    On-Site Live Inspection Photos ({physicalPhotos.length})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Gallery upload is blocked. Capture at least 1 live photo while present at the centre.
                  </p>
                </div>
                {physicalDraft.status === 'draft' && (
                  <button
                    type="button"
                    onClick={() => setCameraOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0B1F3A] text-white text-xs font-bold hover:bg-[#132d52] cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    Capture Live Photo
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {physicalPhotos.map((p) => (
                  <div key={p.id} className="border border-slate-200 rounded-lg overflow-hidden">
                    <img src={p.downloadUrl || p.dataUrl} alt={p.metadata.label} className="w-full h-28 object-cover" />
                    <div className="p-2 text-[11px] space-y-0.5">
                      <div className="font-bold text-slate-800 truncate">{p.metadata.label}</div>
                      <div className="text-slate-500 flex items-center justify-between gap-1">
                        <span className="flex items-center gap-1">
                          <MapPin className="w-3 h-3" />
                          {p.metadata.distanceMeters ?? 0}m
                        </span>
                        {p.downloadUrl && (
                          <span className="text-[10px] font-semibold text-emerald-700">Uploaded</span>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 5. Recommendation, Findings & Signature */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <FileCheck2 className="w-4 h-4 text-[#0B1F3A]" />
                Inspector Findings &amp; Final Recommendation
              </h3>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Field Recommendation
                  </label>
                  <select
                    disabled={physicalDraft.status === 'submitted'}
                    value={physicalDraft.recommendation}
                    onChange={(e) =>
                      setPhysicalDraft((prev) =>
                        prev
                          ? {
                              ...prev,
                              recommendation: e.target
                                .value as PhysicalInspectionReport['recommendation'],
                            }
                          : prev
                      )
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                  >
                    <option value="RECOMMEND_APPROVAL">Recommend Approval</option>
                    <option value="FOLLOW_UP_REQUIRED">Follow-Up Inspection Required</option>
                    <option value="RECOMMEND_REJECTION">Recommend Rejection</option>
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">
                    Physical Inspection Findings Summary
                  </label>
                  <textarea
                    rows={3}
                    disabled={physicalDraft.status === 'submitted'}
                    value={physicalDraft.findingsSummary}
                    onChange={(e) =>
                      setPhysicalDraft((prev) =>
                        prev ? { ...prev, findingsSummary: e.target.value } : prev
                      )
                    }
                    placeholder="Summarize classroom readiness, lab equipment accuracy, attendance audit, and compliance notes..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                  />
                </div>
              </div>

              {physicalDraft.status === 'draft' ? (
                <SignaturePadCard
                  title="Field Inspector Digital Signature"
                  subtitle={`Signed by ${account.displayName} (${account.email})`}
                  savedDataUrl={physicalDraft.inspectorSignatureDataUrl || null}
                  confirmed={Boolean(physicalDraft.inspectorSignatureDataUrl)}
                  accentColor={selectedOrg.config.primaryColor}
                  onSaveSignature={(dataUrl) =>
                    setPhysicalDraft((prev) =>
                      prev ? { ...prev, inspectorSignatureDataUrl: dataUrl } : prev
                    )
                  }
                  onClearSignature={() =>
                    setPhysicalDraft((prev) =>
                      prev ? { ...prev, inspectorSignatureDataUrl: '' } : prev
                    )
                  }
                />
              ) : (
                physicalDraft.inspectorSignatureDataUrl && (
                  <div className="p-3 border border-slate-200 rounded-lg bg-slate-50 inline-block">
                    <div className="text-xs font-semibold text-slate-600 mb-1">
                      Submitted Inspector Signature
                    </div>
                    <img
                      src={physicalDraft.inspectorSignatureDataUrl}
                      alt="Inspector Signature"
                      className="h-20 object-contain"
                    />
                  </div>
                )
              )}

              {physicalDraft.status === 'draft' && (
                <div className="flex flex-wrap justify-end gap-3 pt-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveOrSubmitPhysical(false)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Save Physical Draft
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveOrSubmitPhysical(true)}
                    className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {saving ? 'Submitting...' : 'Submit Physical Inspection Report'}
                  </button>
                </div>
              )}
            </div>

            <LiveCameraCaptureModal
              isOpen={cameraOpen}
              title="Inspector On-Site Evidence"
              instructions="Stand inside the centre premises and capture live verification evidence."
              approvedGps={selectedCentre?.data.approvedGps || null}
              maxRadiusMeters={
                selectedCentre?.gpsRadiusMeters || selectedOrg.config.defaultGpsRadiusMeters
              }
              maxAccuracyMeters={selectedOrg.config.maxGpsAccuracyMeters}
              requireGeofenceMatch={Boolean(selectedCentre?.data.approvedGps)}
              onClose={() => setCameraOpen(false)}
              onConfirm={async (result) => {
                // Ensure physical draft exists in Firestore before subcollection write
                const ensuredDraft = await savePhysicalInspectionReport(physicalDraft, false);
                setPhysicalDraft(ensuredDraft);

                const asset: InspectionMediaAsset = {
                  id: normalizeId('pimg'),
                  inspectionId: ensuredDraft.id,
                  organization_id: ensuredDraft.organization_id,
                  ownerUid: account.uid,
                  directorEmail: account.email,
                  kind: 'photo',
                  categoryKey: `inspector_site_${physicalPhotos.length + 1}`,
                  isSensitive: false,
                  dataUrl: result.dataUrl,
                  metadata: {
                    label: `Site Verification #${physicalPhotos.length + 1}`,
                    section: 'INSPECTOR_AUDIT',
                    captureTimestamp: result.captureTimestamp,
                    lat: result.lat,
                    lng: result.lng,
                    accuracy: result.accuracy,
                    distanceMeters: result.distanceMeters,
                    withinRadius: result.withinRadius,
                    cameraFacing: result.cameraFacing,
                    verificationStatus: result.withinRadius ? 'VERIFIED' : 'FLAGGED',
                  },
                  createdAt: new Date().toISOString(),
                };
                const uploaded = await uploadPhysicalInspectionPhoto({
                  report: ensuredDraft,
                  asset,
                });
                setPhysicalPhotos((prev) => [...prev, uploaded]);
              }}
            />
          </div>
        )}
      </main>
    </div>
  );
}
