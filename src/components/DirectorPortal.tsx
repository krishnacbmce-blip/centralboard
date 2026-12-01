import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Award,
  Camera,
  CheckCircle2,
  Cloud,
  CloudOff,
  Download,
  FileCheck2,
  HardDrive,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  WifiOff,
} from 'lucide-react';
import {
  CentreRecord,
  CertificateRecord,
  DynamicFormField,
  InspectionMediaAsset,
  InspectionSubmission,
  OrganizationConfig,
  RATING_OPTIONS,
  RatingValue,
  UserAccount,
  calculateOverallScore,
  maskSensitiveId,
} from '../types/dualOrg';
import { FirebaseDiagnosticError } from '../lib/firebase';
import {
  computeDraftRetentionStatus,
  createAndDispatchEmailOutbox,
  emitNotificationAndEmail,
  flushOfflineSyncQueue,
  getMediaLocalForInspection,
  listSyncQueue,
  normalizeId,
  recordGpsEvent,
  recordTermsAcceptance,
  removeMediaAssetDual,
  saveInspectionLocal,
  saveMediaAssetDual,
  submitDirectorInitialGps,
  submitInspectionAtomically,
  syncInspectionToCloud,
} from '../lib/platformDb';
import {
  hasWorkspaceAccessToken,
  reconnectGoogleWorkspace,
  subscribeWorkspaceTokenChange,
} from '../lib/workspaceBridge';
import { GpsVerificationPanel } from './GpsVerificationPanel';
import { LiveCameraCaptureModal, LiveCaptureResult } from './LiveCameraCaptureModal';
import { OrgLogo } from './OrgLogo';
import { SignaturePadCard } from './SignaturePadCard';

interface DirectorPortalProps {
  account: UserAccount;
  org: OrganizationConfig;
  centre: CentreRecord;
  inspection: InspectionSubmission;
  initialMedia: InspectionMediaAsset[];
  sessionExpired?: boolean;
  certificate: CertificateRecord | null;
  onUpdateCentre: (updated: CentreRecord) => void;
  onUpdateInspection: (updated: InspectionSubmission) => void;
  onPreviewPdf: (
    inspection: InspectionSubmission,
    media: InspectionMediaAsset[],
    copyMode: 'director_copy' | 'admin_copy'
  ) => Promise<void>;
  onGeneratePdf: (
    inspection: InspectionSubmission,
    media: InspectionMediaAsset[]
  ) => Promise<{ blob: Blob; url: string; fileName: string }>;
  onOpenGeneratedPdf: (
    inspection: InspectionSubmission,
    out: { blob: Blob; url: string; fileName: string }
  ) => void;
  onReauthenticate: () => Promise<boolean>;
  onDownloadCertificate: (org: OrganizationConfig, cert: CertificateRecord) => Promise<void>;
  onExitPortal: () => void;
}

const STEPS = [
  '1. Terms & Cond.',
  '2. GPS Lock',
  '3. Director & IDs',
  '4. Infra & Equip.',
  '5. Labs & Courses',
  '6. Faculty & Fees',
  '7. Self Inspection & Photos',
  '8. Signatures & Submit',
];

export function DirectorPortal({
  account,
  org,
  centre,
  inspection,
  initialMedia,
  sessionExpired = false,
  certificate,
  onUpdateCentre,
  onUpdateInspection,
  onPreviewPdf,
  onGeneratePdf,
  onOpenGeneratedPdf,
  onReauthenticate,
  onDownloadCertificate,
  onExitPortal,
}: DirectorPortalProps) {
  const [step, setStep] = useState<number>(inspection.reportData.lastCompletedStep || 0);
  const [draft, setDraft] = useState<InspectionSubmission>(inspection);
  const [media, setMedia] = useState<InspectionMediaAsset[]>(initialMedia);
  const [syncBadge, setSyncBadge] = useState<'SAVED LOCALLY' | 'SYNCING' | 'SYNCED TO CLOUD' | 'SYNC FAILED'>(
    inspection.syncStatus === 'cloud'
      ? 'SYNCED TO CLOUD'
      : inspection.syncStatus === 'sync_error'
      ? 'SYNC FAILED'
      : 'SAVED LOCALLY'
  );
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(
    inspection.lastSyncedAt || (inspection.syncStatus === 'cloud' ? inspection.updatedAt : null)
  );
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [queuedCount, setQueuedCount] = useState<number>(0);
  const [syncWarning, setSyncWarning] = useState<{
    message: string;
    requiresReauth?: boolean;
  } | null>(
    inspection.syncStatus === 'sync_error' && inspection.syncErrorMessage
      ? { message: inspection.syncErrorMessage }
      : null
  );

  const [aadhaarRaw, setAadhaarRaw] = useState('');
  const [voterRaw, setVoterRaw] = useState('');
  const [termsChecked, setTermsChecked] = useState(
    Boolean(inspection.reportData.termsAcceptedVersion === org.config.terms.version)
  );
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitRequiresReauth, setSubmitRequiresReauth] = useState(false);
  const [submitProgress, setSubmitProgress] = useState<string | null>(null);
  const [submitConfirmedBanner, setSubmitConfirmedBanner] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [workspaceConnected, setWorkspaceConnected] = useState<boolean>(() =>
    hasWorkspaceAccessToken()
  );

  useEffect(() => {
    setWorkspaceConnected(hasWorkspaceAccessToken());
    return subscribeWorkspaceTokenChange(() => {
      setWorkspaceConnected(hasWorkspaceAccessToken());
    });
  }, []);

  const [cameraModal, setCameraModal] = useState<{
    open: boolean;
    kind: 'photo' | 'identity_doc';
    categoryKey: string;
    label: string;
    section?: string;
    instructions?: string;
    isSensitive: boolean;
    defaultFacing: 'environment' | 'user';
    maskedNumber?: string;
    consentAccepted?: boolean;
  } | null>(null);

  const autoSaveRef = useRef<number | null>(null);
  const autoCloudSyncRef = useRef<number | null>(null);
  const latestDraftRef = useRef<InspectionSubmission>(inspection);
  const latestMediaRef = useRef<InspectionMediaAsset[]>(initialMedia);

  useEffect(() => {
    latestDraftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    latestMediaRef.current = media;
  }, [media]);

  useEffect(() => {
    setDraft(inspection);
    setMedia(initialMedia);
    latestDraftRef.current = inspection;
    latestMediaRef.current = initialMedia;
    setSyncBadge(
      inspection.syncStatus === 'cloud'
        ? 'SYNCED TO CLOUD'
        : inspection.syncStatus === 'sync_error'
        ? 'SYNC FAILED'
        : 'SAVED LOCALLY'
    );
    if (inspection.lastSyncedAt || inspection.syncStatus === 'cloud') {
      setLastSyncedAt(inspection.lastSyncedAt || inspection.updatedAt);
    }
  }, [inspection.id, initialMedia]);

  const refreshQueueCount = useCallback(async () => {
    const q = await listSyncQueue();
    setQueuedCount(q.filter((item) => item.inspectionId === latestDraftRef.current.id).length);
  }, []);

  useEffect(() => {
    void refreshQueueCount();
  }, [refreshQueueCount, syncBadge]);

  const retentionStatus = useMemo(
    () => computeDraftRetentionStatus(draft, org),
    [draft, org]
  );

  const isReadOnly =
    draft.status === 'submitted' ||
    draft.status === 'admin_reviewed' ||
    draft.status === 'approved' ||
    draft.status === 'rejected';

  const performCloudSync = useCallback(
    async (silent = false) => {
      if (isReadOnly) return;
      setSyncBadge('SYNCING');
      if (!silent) {
        setSubmitError(null);
      }
      try {
        const synced = await syncInspectionToCloud(
          latestDraftRef.current,
          latestMediaRef.current,
          { actorRole: account.role }
        );
        await flushOfflineSyncQueue(account.role).catch(() => {});
        const refreshedMedia = await getMediaLocalForInspection(synced.id).catch(
          () => latestMediaRef.current
        );
        if (refreshedMedia.length > 0) {
          setMedia(refreshedMedia);
          latestMediaRef.current = refreshedMedia;
        }
        setDraft(synced);
        onUpdateInspection(synced);
        setSyncBadge('SYNCED TO CLOUD');
        setLastSyncedAt(synced.lastSyncedAt || synced.updatedAt);
        setSyncWarning(null);
        await refreshQueueCount();
      } catch (err) {
        const requiresReauth =
          err instanceof FirebaseDiagnosticError ? err.requiresReauth : false;
        const msg = err instanceof Error ? err.message : 'Cloud sync failed';
        setSyncBadge('SYNC FAILED');
        setSyncWarning({ message: msg, requiresReauth });
        if (!silent) {
          setSubmitError(msg);
          setSubmitRequiresReauth(requiresReauth);
        }
        await refreshQueueCount();
      }
    },
    [account.role, isReadOnly, onUpdateInspection, refreshQueueCount]
  );

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      void flushOfflineSyncQueue(account.role).then(() => {
        if (!isReadOnly && latestDraftRef.current.syncStatus !== 'cloud') {
          void performCloudSync(true);
        } else {
          void refreshQueueCount();
        }
      });
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (autoSaveRef.current) window.clearTimeout(autoSaveRef.current);
      if (autoCloudSyncRef.current) window.clearTimeout(autoCloudSyncRef.current);
    };
  }, [account.role, isReadOnly, performCloudSync, refreshQueueCount]);

  const mutateReport = useCallback(
    (updater: (prev: InspectionSubmission['reportData']) => InspectionSubmission['reportData']) => {
      if (isReadOnly) return;
      setDraft((prev) => {
        const nextReport = updater(prev.reportData);
        const nextScore = calculateOverallScore(nextReport.sectionRatings);
        const nextDraft: InspectionSubmission = {
          ...prev,
          overallScore: nextScore,
          syncStatus: 'local',
          updatedAt: new Date().toISOString(),
          reportData: {
            ...nextReport,
            lastCompletedStep: step,
          },
        };
        latestDraftRef.current = nextDraft;
        setSyncBadge('SAVED LOCALLY');
        if (autoSaveRef.current) window.clearTimeout(autoSaveRef.current);
        autoSaveRef.current = window.setTimeout(() => {
          void saveInspectionLocal(nextDraft).then(() => onUpdateInspection(nextDraft));
        }, 350);

        if (autoCloudSyncRef.current) window.clearTimeout(autoCloudSyncRef.current);
        if (typeof navigator === 'undefined' || navigator.onLine) {
          autoCloudSyncRef.current = window.setTimeout(() => {
            void performCloudSync(true);
          }, 2200);
        }
        return nextDraft;
      });
    },
    [isReadOnly, onUpdateInspection, performCloudSync, step]
  );

  const handleManualCloudSync = async () => {
    await performCloudSync(false);
  };

  const handleExtendDraft = async () => {
    const bumped: InspectionSubmission = {
      ...draft,
      updatedAt: new Date().toISOString(),
      syncStatus: 'local',
    };
    await saveInspectionLocal(bumped);
    setDraft(bumped);
    onUpdateInspection(bumped);
    setSyncBadge('SAVED LOCALLY');
  };

  const handleAcceptTerms = async () => {
    if (!termsChecked) return;
    const nowIso = new Date().toISOString();
    mutateReport((prev) => ({
      ...prev,
      termsAcceptedVersion: org.config.terms.version,
      termsAcceptedAt: nowIso,
    }));
    await recordTermsAcceptance({
      organization_id: org.id,
      centreCode: centre.centreCode,
      directorEmail: account.email,
      acceptedVersion: org.config.terms.version,
      acceptedAt: nowIso,
      status: 'ACCEPTED',
    });
    setStep(1);
  };

  const handleLiveCaptureSave = async (res: LiveCaptureResult) => {
    if (!cameraModal) return;
    const asset: InspectionMediaAsset = {
      id: normalizeId('med'),
      inspectionId: draft.id,
      organization_id: org.id,
      ownerUid: account.uid,
      directorEmail: account.email,
      kind: cameraModal.kind,
      categoryKey: cameraModal.categoryKey,
      isSensitive: cameraModal.isSensitive,
      dataUrl: res.dataUrl,
      metadata: {
        label: cameraModal.label,
        section: cameraModal.section,
        captureTimestamp: res.captureTimestamp,
        lat: res.lat,
        lng: res.lng,
        accuracy: res.accuracy,
        distanceMeters: res.distanceMeters,
        withinRadius: res.withinRadius,
        cameraFacing: res.cameraFacing,
        maskedNumber: cameraModal.maskedNumber,
        consentAccepted: cameraModal.consentAccepted,
        verificationStatus: 'PENDING',
      },
      createdAt: res.captureTimestamp,
    };
    const uploadRes = await saveMediaAssetDual(asset, true, centre.id, account.role);
    const persistedAsset = uploadRes.asset || asset;
    await recordGpsEvent(
      {
        organization_id: org.id,
        centreCode: centre.centreCode,
        directorEmail: account.email,
        inspectionId: draft.id,
        eventType: 'PHOTO_CAPTURE_CHECK',
        lat: res.lat,
        lng: res.lng,
        accuracy: res.accuracy,
        distanceMeters: res.distanceMeters,
        withinRadius: res.withinRadius,
      },
      account.role
    );
    setMedia((prev) => {
      const next = [...prev, persistedAsset];
      latestMediaRef.current = next;
      return next;
    });
    if (uploadRes.synced) {
      setSyncWarning(null);
      setSyncBadge('SYNCED TO CLOUD');
      setLastSyncedAt(new Date().toISOString());
    } else if (uploadRes.error) {
      setSyncWarning({ message: `Saved locally; cloud attachment retry pending: ${uploadRes.error}` });
    }
    await refreshQueueCount();
  };

  const handleSaveSignature = async (
    slotKey: 'full_signature' | 'short_signature_1' | 'short_signature_2' | 'final_declaration_signature',
    label: string,
    dataUrl: string
  ) => {
    // Replace existing signature for slot
    const old = media.find((m) => m.kind === 'signature' && m.categoryKey === slotKey);
    if (old) {
      await removeMediaAssetDual(draft.id, old.id);
    }
    const asset: InspectionMediaAsset = {
      id: normalizeId('sig'),
      inspectionId: draft.id,
      organization_id: org.id,
      ownerUid: account.uid,
      directorEmail: account.email,
      kind: 'signature',
      categoryKey: slotKey,
      isSensitive: false,
      dataUrl,
      metadata: {
        label,
        captureTimestamp: new Date().toISOString(),
      },
      createdAt: new Date().toISOString(),
    };
    const sigRes = await saveMediaAssetDual(asset, true, centre.id, account.role);
    const persistedSig = sigRes.asset || asset;
    setMedia((prev) => {
      const next = [...prev.filter((m) => m.id !== old?.id), persistedSig];
      latestMediaRef.current = next;
      return next;
    });
    await refreshQueueCount();

    mutateReport((prev) => ({
      ...prev,
      signatures: {
        ...prev.signatures,
        fullSignatureConfirmed:
          slotKey === 'full_signature' ? true : prev.signatures.fullSignatureConfirmed,
        shortSignature1Confirmed:
          slotKey === 'short_signature_1' ? true : prev.signatures.shortSignature1Confirmed,
        shortSignature2Confirmed:
          slotKey === 'short_signature_2' ? true : prev.signatures.shortSignature2Confirmed,
        finalDeclarationConfirmed:
          slotKey === 'final_declaration_signature'
            ? true
            : prev.signatures.finalDeclarationConfirmed,
        signedAt: new Date().toISOString(),
      },
    }));
  };

  const handleClearSignature = async (
    slotKey: 'full_signature' | 'short_signature_1' | 'short_signature_2' | 'final_declaration_signature'
  ) => {
    const old = media.find((m) => m.kind === 'signature' && m.categoryKey === slotKey);
    if (old) {
      await removeMediaAssetDual(draft.id, old.id);
      setMedia((prev) => prev.filter((m) => m.id !== old.id));
    }
    mutateReport((prev) => ({
      ...prev,
      signatures: {
        ...prev.signatures,
        fullSignatureConfirmed:
          slotKey === 'full_signature' ? false : prev.signatures.fullSignatureConfirmed,
        shortSignature1Confirmed:
          slotKey === 'short_signature_1' ? false : prev.signatures.shortSignature1Confirmed,
        shortSignature2Confirmed:
          slotKey === 'short_signature_2' ? false : prev.signatures.shortSignature2Confirmed,
        finalDeclarationConfirmed:
          slotKey === 'final_declaration_signature'
            ? false
            : prev.signatures.finalDeclarationConfirmed,
      },
    }));
  };

  // Visible active photo rules considering conditional equipment answers
  const applicablePhotoRules = useMemo(() => {
    return org.config.photoRequirements
      .filter((r) => r.active)
      .filter((r) => {
        if (!r.conditionalOnKey) return true;
        const eqAns = draft.reportData.equipmentResponses[r.conditionalOnKey]?.value;
        return eqAns === (r.conditionalOnValue || 'Yes');
      })
      .sort((a, b) => a.displayOrder - b.displayOrder);
  }, [draft.reportData.equipmentResponses, org.config.photoRequirements]);

  const preSubmitValidation = useMemo(() => {
    const errors: string[] = [];
    const r = draft.reportData;

    if (r.termsAcceptedVersion !== org.config.terms.version) {
      errors.push('Terms & Conditions acceptance required (Step 1).');
    }
    if (centre.gpsStatus !== 'APPROVED') {
      errors.push('Initial Centre GPS must be Approved by Org Admin (Step 2).');
    }
    if (!r.gpsLockCheck || !r.gpsLockCheck.withinRadius) {
      errors.push('Live GPS check must confirm you are WITHIN approved radius (Step 2).');
    }
    if (!r.directorProfile.identityConsentAccepted) {
      errors.push('Director identity verification consent is required (Step 3).');
    }
    for (const docRule of org.config.documentRequirements.filter((d) => d.active && d.mandatory)) {
      if (docRule.requireFrontAndBack) {
        const hasFront = media.some(
          (m) => m.kind === 'identity_doc' && m.categoryKey === `${docRule.key}_front`
        );
        const hasBack = media.some(
          (m) => m.kind === 'identity_doc' && m.categoryKey === `${docRule.key}_back`
        );
        if (!hasFront || !hasBack) {
          errors.push(`Mandatory Identity Doc missing live front & back camera capture: ${docRule.name} (Step 3).`);
        }
      } else {
        const hasDoc = media.some(
          (m) => m.kind === 'identity_doc' && m.categoryKey === docRule.key
        );
        if (!hasDoc) {
          errors.push(`Mandatory Identity Doc missing: ${docRule.name} (Step 3).`);
        }
      }
    }
    for (const eq of org.config.equipmentFields.filter((e) => e.active)) {
      const ans = r.equipmentResponses[eq.key];
      if (eq.required && !ans?.value) {
        errors.push(`Equipment availability selection required for ${eq.label} (Step 4).`);
      }
      if (ans?.value === 'No' && eq.noReasonRequired && !ans.remarks.trim()) {
        errors.push(`Reason required for unavailable equipment: ${eq.label} (Step 4).`);
      }
    }
    for (const lab of Object.values(r.labResponses)) {
      if (!lab.available && !lab.unavailableReason.trim()) {
        errors.push(`Provide reason for unavailable lab: ${lab.labName} (Step 5).`);
      }
    }
    for (const pRule of applicablePhotoRules) {
      const isMandatory = pRule.mandatory || Boolean(pRule.conditionalOnKey);
      const count = media.filter(
        (m) => m.kind === 'photo' && m.categoryKey === pRule.key
      ).length;
      if (isMandatory && count < Math.max(1, pRule.minCount)) {
        errors.push(`Live photo required for: ${pRule.name} (Step 7).`);
      }
    }
    const unrated = r.sectionRatings.filter((s) => !s.rating);
    if (unrated.length > 0) {
      errors.push(`${unrated.length} Self-Inspection sections (A–N) are not rated yet (Step 7).`);
    }
    if (
      !r.signatures.fullSignatureConfirmed ||
      !r.signatures.shortSignature1Confirmed ||
      !r.signatures.shortSignature2Confirmed ||
      !r.signatures.finalDeclarationConfirmed
    ) {
      errors.push('All 4 digital signatures must be confirmed (Step 8).');
    }
    return errors;
  }, [applicablePhotoRules, centre.gpsStatus, draft.reportData, media, org]);

  const handleFinalSubmit = async () => {
    if (preSubmitValidation.length > 0 || isReadOnly) {
      setSubmitError(preSubmitValidation[0] || 'Please resolve all checklist items before submitting.');
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    setSubmitRequiresReauth(false);
    setSubmitConfirmedBanner(null);
    setSubmitProgress('Preparing verified submission...');
    setSyncBadge('SYNCING');
    try {
      if (autoSaveRef.current) window.clearTimeout(autoSaveRef.current);
      if (autoCloudSyncRef.current) window.clearTimeout(autoCloudSyncRef.current);

      const res = await submitInspectionAtomically({
        draft: latestDraftRef.current,
        media: latestMediaRef.current,
        centre,
        org,
        account,
        onStepProgress: (msg) => setSubmitProgress(msg),
        generatePdfFn: (submittedInsp, mList) => onGeneratePdf(submittedInsp, mList),
      });

      setSubmitProgress('Step 5/5: Dispatching official A4 PDF report via email...');
      const emailJob = await createAndDispatchEmailOutbox({
        submittedInspection: res.submittedInspection,
        org,
        centre,
        pdfBlob: res.pdfResult.blob,
        pdfFileName: res.pdfResult.fileName,
        pdfStoragePath: res.reportRecord?.storagePath,
        pdfDownloadUrl: res.reportRecord?.downloadUrl,
      });

      const finalSubmitted: InspectionSubmission = {
        ...res.submittedInspection,
        emailDeliveryStatus: emailJob.emailStatus,
      };
      await saveInspectionLocal(finalSubmitted);

      setDraft(finalSubmitted);
      latestDraftRef.current = finalSubmitted;
      onUpdateInspection(finalSubmitted);
      setSyncBadge('SYNCED TO CLOUD');
      setLastSyncedAt(finalSubmitted.lastSyncedAt || finalSubmitted.updatedAt);
      setSyncWarning(null);
      await refreshQueueCount();

      const emailNotice =
        emailJob.emailStatus === 'EMAIL_SENT'
          ? ` Email delivered to ${emailJob.recipients.join(', ')}.`
          : ` Email delivery FAILED (${emailJob.lastError || 'Mail provider not configured on server'}). Admin can retry from Email Outbox.`;

      setSubmitConfirmedBanner(
        `Inspection ${finalSubmitted.inspectionId} officially submitted & confirmed (${finalSubmitted.overallScore}%).${emailNotice}` +
          (res.warnings.length > 0 ? ` Note: ${res.warnings.join(' ')}` : '')
      );
      onOpenGeneratedPdf(finalSubmitted, res.pdfResult);
    } catch (err) {
      const requiresReauth =
        err instanceof FirebaseDiagnosticError ? err.requiresReauth : false;
      const msg = err instanceof Error ? err.message : 'Submission failed.';
      setSyncBadge('SYNC FAILED');
      setSubmitError(msg);
      setSubmitRequiresReauth(requiresReauth);
      setSyncWarning({ message: msg, requiresReauth });
      await refreshQueueCount();
    } finally {
      setSubmitProgress(null);
      setSubmitting(false);
    }
  };

  const themePrimary = org.config.primaryColor;
  const themeAccent = org.config.accentColor;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Branded Organization Top Bar */}
      <header
        className="text-white border-b border-white/15 sticky top-0 z-30"
        style={{ backgroundColor: themePrimary }}
      >
        <div className="max-w-6xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <OrgLogo org={org} size="sm" />
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-white/80">
                {org.fullName} ({org.shortName})
              </div>
              <div className="text-sm font-bold flex flex-wrap items-center gap-2">
                <span>{centre.centreName}</span>
                <span className="text-xs font-mono bg-white/15 px-2 py-0.5 rounded">
                  {centre.centreCode}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isOnline && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold bg-amber-500 text-slate-950">
                <WifiOff className="w-3.5 h-3.5" />
                OFFLINE MODE
              </span>
            )}

            {/* Truthful Sync Status Badge */}
            <div className="flex flex-col items-end">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-bold ${
                  syncBadge === 'SYNCED TO CLOUD'
                    ? 'bg-emerald-500 text-white'
                    : syncBadge === 'SYNCING'
                    ? 'bg-amber-400 text-slate-950'
                    : syncBadge === 'SYNC FAILED'
                    ? 'bg-red-500 text-white'
                    : 'bg-white/20 text-white'
                }`}
              >
                {syncBadge === 'SYNCED TO CLOUD' ? (
                  <Cloud className="w-3.5 h-3.5" />
                ) : syncBadge === 'SYNCING' ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : syncBadge === 'SYNC FAILED' ? (
                  <CloudOff className="w-3.5 h-3.5" />
                ) : (
                  <HardDrive className="w-3.5 h-3.5" />
                )}
                {syncBadge}
                {queuedCount > 0 ? ` (${queuedCount} queued)` : ''}
              </span>
              {lastSyncedAt && (
                <span className="text-[10px] text-white/75 mt-0.5">
                  Last synced: {new Date(lastSyncedAt).toLocaleTimeString()}
                </span>
              )}
            </div>

            {!isReadOnly && (
              <button
                type="button"
                disabled={syncBadge === 'SYNCING'}
                onClick={handleManualCloudSync}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 disabled:opacity-60 text-xs font-semibold cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncBadge === 'SYNCING' ? 'animate-spin' : ''}`} />
                {syncBadge === 'SYNCING' ? 'Syncing...' : 'Save Draft to Cloud'}
              </button>
            )}

            {!isReadOnly && !workspaceConnected && (
              <button
                type="button"
                onClick={async () => {
                  const res = await reconnectGoogleWorkspace();
                  if (!res.ok && res.error) {
                    setSyncWarning({ message: res.error, requiresReauth: false });
                  }
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#C59B27] text-slate-950 text-xs font-bold hover:brightness-105 cursor-pointer"
              >
                <Cloud className="w-3.5 h-3.5" />
                Connect Drive &amp; Gmail
              </button>
            )}

            <button
              type="button"
              onClick={onExitPortal}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white text-slate-900 text-xs font-bold hover:bg-slate-100 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Centre Home
            </button>
          </div>
        </div>

        {/* Step Navigation */}
        <div className="bg-black/20 border-t border-white/10">
          <div className="max-w-6xl mx-auto px-4 py-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {STEPS.map((label, idx) => (
              <button
                key={label}
                type="button"
                onClick={() => setStep(idx)}
                style={
                  step === idx
                    ? { backgroundColor: themeAccent, color: '#0F172A' }
                    : undefined
                }
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                  step === idx ? 'font-bold shadow-xs' : 'text-white/80 hover:bg-white/10'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 py-6 space-y-5">
        {(syncWarning || sessionExpired) && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-900 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">
                  {sessionExpired || syncWarning?.requiresReauth
                    ? 'Session Verification Required (Local Draft Preserved)'
                    : 'Cloud Sync Diagnostic'}
                </div>
                <div>
                  {syncWarning?.message ||
                    'Your login session expired while filling the inspection form. Please re-authenticate to sync to Firebase.'}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {(sessionExpired || syncWarning?.requiresReauth) && (
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await onReauthenticate();
                    if (ok) void handleManualCloudSync();
                  }}
                  className="px-3 py-1.5 rounded-lg bg-[#0B1F3A] text-white font-bold cursor-pointer"
                >
                  Re-Authenticate &amp; Sync
                </button>
              )}
              {!isReadOnly && (
                <button
                  type="button"
                  onClick={() => void handleManualCloudSync()}
                  className="px-3 py-1.5 rounded-lg border border-red-300 bg-white text-red-900 font-bold cursor-pointer"
                >
                  Retry Sync Now
                </button>
              )}
            </div>
          </div>
        )}

        {submitConfirmedBanner && (
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs text-emerald-950 flex items-center gap-2 font-semibold">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>{submitConfirmedBanner}</span>
          </div>
        )}

        {/* Draft Retention Expiry Banner */}
        {draft.status === 'draft' && (
          <div
            className={`rounded-xl border px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
              retentionStatus.isExpiringSoon || retentionStatus.isExpired
                ? 'bg-amber-50 border-amber-300 text-amber-950'
                : 'bg-white border-slate-200 text-slate-600'
            }`}
          >
            <div>
              <strong>Inspection ID:</strong>{' '}
              <span className="font-mono">{draft.inspectionId}</span> | Draft Retention:{' '}
              <strong>
                {retentionStatus.daysRemaining >= 0
                  ? `${retentionStatus.daysRemaining} days remaining`
                  : 'Draft past retention window'}
              </strong>{' '}
              (Configured policy: {org.config.draftRetention.retentionDays} days)
            </div>
            {org.config.draftRetention.allowExtension && (
              <button
                type="button"
                onClick={handleExtendDraft}
                className="px-2.5 py-1 rounded border border-slate-300 bg-white font-semibold hover:bg-slate-50 cursor-pointer"
              >
                Extend Retention (+{org.config.draftRetention.maxExtensionDays}d)
              </button>
            )}
          </div>
        )}

        {/* Submitted / Two-Stage Approval Status Card */}
        {(isReadOnly || draft.status === 'clarification_required') && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Official Workflow Status
                </div>
                <h2 className="text-lg font-bold text-slate-900 mt-0.5">
                  Status: {draft.status.replace(/_/g, ' ').toUpperCase()} • Score: {draft.overallScore}%
                </h2>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onPreviewPdf(draft, media, 'director_copy')}
                  style={{ backgroundColor: themePrimary }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-white text-xs font-bold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Director PDF Copy
                </button>
                {draft.status === 'approved' && certificate && (
                  <button
                    type="button"
                    onClick={() => onDownloadCertificate(org, certificate)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                  >
                    <Award className="w-3.5 h-3.5" />
                    DOWNLOAD OFFICIAL CERTIFICATE
                  </button>
                )}
              </div>
            </div>

            {draft.reportData.adminReview.clarificationMessage && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-xs text-amber-950">
                <strong>Admin Clarification Note:</strong>{' '}
                {draft.reportData.adminReview.clarificationMessage}
              </div>
            )}
            {draft.reportData.superAdminDecision.remarks && (
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs text-slate-800">
                <strong>Super Admin Decision ({draft.reportData.superAdminDecision.decision}):</strong>{' '}
                {draft.reportData.superAdminDecision.remarks}
              </div>
            )}
          </div>
        )}

        {/* STEP 1: Dynamic Terms & Conditions */}
        {step === 0 && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  {org.shortName} Terms &amp; Conditions ({org.config.terms.version})
                </h2>
                <p className="text-xs text-slate-500">
                  Effective Date: {org.config.terms.effectiveDate}
                </p>
              </div>
              {draft.reportData.termsAcceptedVersion === org.config.terms.version && (
                <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700">
                  <CheckCircle2 className="w-4 h-4" /> Accepted ({draft.reportData.termsAcceptedVersion})
                </span>
              )}
            </div>

            <div className="space-y-3">
              {org.config.terms.clauses
                .filter((c) => c.enabled)
                .sort((a, b) => a.order - b.order)
                .map((clause) => (
                  <div
                    key={clause.id}
                    className="p-3.5 rounded-lg border border-slate-200 bg-slate-50 space-y-1"
                  >
                    <div className="text-xs font-bold text-slate-900 flex items-center justify-between">
                      <span>
                        {clause.order}. {clause.title}
                      </span>
                      {clause.mandatory && (
                        <span className="text-[10px] font-bold uppercase text-red-700">
                          Mandatory
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">{clause.text}</p>
                  </div>
                ))}
            </div>

            {!isReadOnly && (
              <div className="pt-2 space-y-3">
                <label className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={termsChecked}
                    onChange={(e) => setTermsChecked(e.target.checked)}
                    className="mt-0.5 rounded"
                  />
                  <span>
                    I have read and accept all Terms &amp; Conditions of{' '}
                    <strong>{org.fullName}</strong> for centre verification.
                  </span>
                </label>

                <button
                  type="button"
                  disabled={!termsChecked}
                  onClick={handleAcceptTerms}
                  style={{ backgroundColor: termsChecked ? themePrimary : undefined }}
                  className="px-5 py-2.5 rounded-xl text-white text-xs font-bold disabled:bg-slate-300 cursor-pointer inline-flex items-center gap-2"
                >
                  Accept Terms &amp; Proceed to GPS Verification
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* STEP 2: Initial GPS Registration & Geofence Check */}
        {step === 1 && (
          <div className="space-y-4">
            <GpsVerificationPanel
              mode={centre.gpsStatus === 'APPROVED' ? 'director_geofence' : 'director_initial'}
              centreName={centre.centreName}
              centreCode={centre.centreCode}
              gpsStatus={centre.gpsStatus}
              approvedGps={centre.data.approvedGps}
              pendingGps={centre.data.pendingGps}
              radiusMeters={centre.gpsRadiusMeters || org.config.defaultGpsRadiusMeters}
              maxAccuracyMeters={org.config.maxGpsAccuracyMeters}
              accentColor={themePrimary}
              onInitialGpsSubmit={async (coords) => {
                const updated = await submitDirectorInitialGps(centre, coords, account.email);
                onUpdateCentre(updated);
                await recordGpsEvent({
                  organization_id: org.id,
                  centreCode: centre.centreCode,
                  directorEmail: account.email,
                  eventType: 'INITIAL_REGISTRATION',
                  lat: coords.lat,
                  lng: coords.lng,
                  accuracy: coords.accuracy,
                  distanceMeters: 0,
                  withinRadius: true,
                  suspiciousFlags: coords.suspiciousFlags,
                });
                await emitNotificationAndEmail({
                  org,
                  recipientEmail: org.config.email,
                  recipientRole: 'org_admin',
                  title: `Initial GPS Pending Verification: ${centre.centreCode}`,
                  message: `${centre.centreName} submitted initial centre GPS coordinates (${coords.lat}, ${coords.lng}) for Admin approval.`,
                });
              }}
              onGeofenceVerified={(res) => {
                mutateReport((prev) => ({
                  ...prev,
                  gpsLockCheck: res,
                }));
              }}
            />

            {centre.gpsStatus !== 'APPROVED' && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-xs text-amber-900 flex items-start gap-2.5">
                <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <strong>GPS Approval Gate:</strong> You may continue filling text details and saving your draft locally/in the cloud, but live inspection camera photos and final submission remain locked until an Organization Admin approves your initial centre GPS coordinates.
                </div>
              </div>
            )}
          </div>
        )}

        {/* STEP 3: Director Profile & Private Identity Documents */}
        {step === 2 && (
          <div className="space-y-5">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">Director Personal Profile</h2>
                <p className="text-xs text-slate-500">
                  Identity document numbers are automatically masked in all general PDF reports.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Full Name *</label>
                  <input
                    disabled={isReadOnly}
                    value={draft.reportData.directorProfile.fullName}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        directorProfile: { ...p.directorProfile, fullName: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Gender</label>
                  <select
                    disabled={isReadOnly}
                    value={draft.reportData.directorProfile.gender}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        directorProfile: { ...p.directorProfile, gender: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                  >
                    <option value="">Select</option>
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Marital Status</label>
                  <select
                    disabled={isReadOnly}
                    value={draft.reportData.directorProfile.maritalStatus}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        directorProfile: { ...p.directorProfile, maritalStatus: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                  >
                    <option value="">Select</option>
                    <option value="Single">Single</option>
                    <option value="Married">Married</option>
                  </select>
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Qualification</label>
                  <input
                    disabled={isReadOnly}
                    value={draft.reportData.directorProfile.qualification}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        directorProfile: { ...p.directorProfile, qualification: e.target.value },
                      }))
                    }
                    placeholder="e.g. MCA / B.Tech / Graduate"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Experience (Years)</label>
                  <input
                    disabled={isReadOnly}
                    value={draft.reportData.directorProfile.experience}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        directorProfile: { ...p.directorProfile, experience: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Date of Birth</label>
                  <input
                    type="date"
                    disabled={isReadOnly}
                    value={draft.reportData.directorProfile.dateOfBirth}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        directorProfile: { ...p.directorProfile, dateOfBirth: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Mobile *</label>
                  <input
                    disabled={isReadOnly}
                    value={draft.reportData.directorProfile.mobile}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        directorProfile: { ...p.directorProfile, mobile: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">WhatsApp</label>
                  <input
                    disabled={isReadOnly}
                    value={draft.reportData.directorProfile.whatsapp}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        directorProfile: { ...p.directorProfile, whatsapp: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">
                    Aadhaar Number (Auto-Masked Preview:{' '}
                    <span className="font-mono">{draft.reportData.directorProfile.aadhaarMasked || 'XXXX'}</span>)
                  </label>
                  <input
                    disabled={isReadOnly}
                    value={aadhaarRaw}
                    onChange={(e) => {
                      const val = e.target.value;
                      setAadhaarRaw(val);
                      mutateReport((p) => ({
                        ...p,
                        directorProfile: {
                          ...p.directorProfile,
                          aadhaarMasked: maskSensitiveId(val),
                        },
                      }));
                    }}
                    placeholder="Enter 12-digit Aadhaar (masked on save)"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300"
                  />
                </div>
                <div className="sm:col-span-2 lg:col-span-3">
                  <label className="font-semibold text-slate-700 block mb-1">Residential Address</label>
                  <input
                    disabled={isReadOnly}
                    value={draft.reportData.directorProfile.residentialAddress}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        directorProfile: {
                          ...p.directorProfile,
                          residentialAddress: e.target.value,
                        },
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300"
                  />
                </div>
              </div>
            </div>

            {/* Private Identity Document Live Camera Capture */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-700" />
                    Private Identity Verification Documents (Direct Live Camera Only)
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Strictly restricted to Organization Admin &amp; Super Admin review. Never visible to Reviewers or in general PDF reports.
                  </p>
                </div>
              </div>

              <label className="flex items-start gap-2.5 text-xs text-slate-800 bg-slate-50 border border-slate-200 rounded-lg p-3 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={isReadOnly}
                  checked={draft.reportData.directorProfile.identityConsentAccepted}
                  onChange={(e) =>
                    mutateReport((p) => ({
                      ...p,
                      directorProfile: {
                        ...p.directorProfile,
                        identityConsentAccepted: e.target.checked,
                      },
                    }))
                  }
                  className="mt-0.5"
                />
                <span>
                  I consent to submit live camera captures of my official identity documents strictly for centre accreditation verification by {org.fullName}.
                </span>
              </label>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {org.config.documentRequirements
                  .filter((d) => d.active)
                  .map((docReq) => {
                    const slots = docReq.requireFrontAndBack
                      ? [
                          { key: `${docReq.key}_front`, title: `${docReq.name} — Front Side` },
                          { key: `${docReq.key}_back`, title: `${docReq.name} — Back Side` },
                        ]
                      : [{ key: docReq.key, title: docReq.name }];

                    return slots.map((slot) => {
                      const existing = media.find(
                        (m) => m.kind === 'identity_doc' && m.categoryKey === slot.key
                      );
                      return (
                        <div
                          key={slot.key}
                          className="border border-slate-200 rounded-xl p-3.5 space-y-2.5 bg-slate-50/50"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-xs font-bold text-slate-900">{slot.title}</div>
                            {docReq.mandatory && (
                              <span className="text-[10px] font-bold uppercase text-red-700">
                                Mandatory
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500">{docReq.verificationRule}</p>

                          {existing ? (
                            <div className="space-y-2">
                              <img
                                src={existing.downloadUrl || existing.dataUrl}
                                alt={slot.title}
                                className="w-full h-36 object-cover rounded-lg border border-slate-200"
                              />
                              <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500">
                                <span className="inline-flex items-center gap-1">
                                  {existing.downloadUrl ? (
                                    <span className="text-emerald-700 font-semibold">
                                      Uploaded &amp; Synced
                                    </span>
                                  ) : (
                                    <span className="text-amber-700 font-semibold">
                                      Local Backup
                                    </span>
                                  )}
                                  <span>
                                    · {new Date(existing.metadata.captureTimestamp).toLocaleTimeString()}
                                  </span>
                                </span>
                                {!isReadOnly && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      await removeMediaAssetDual(draft.id, existing.id);
                                      setMedia((prev) => prev.filter((m) => m.id !== existing.id));
                                    }}
                                    className="text-red-700 font-semibold hover:underline cursor-pointer"
                                  >
                                    Remove / Retake
                                  </button>
                                )}
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={
                                isReadOnly || !draft.reportData.directorProfile.identityConsentAccepted
                              }
                              onClick={() =>
                                setCameraModal({
                                  open: true,
                                  kind: 'identity_doc',
                                  categoryKey: slot.key,
                                  label: slot.title,
                                  isSensitive: true,
                                  defaultFacing: 'environment',
                                  maskedNumber:
                                    docReq.key === 'aadhaar_card'
                                      ? draft.reportData.directorProfile.aadhaarMasked
                                      : maskSensitiveId(voterRaw),
                                  consentAccepted: true,
                                })
                              }
                              className="w-full py-2.5 px-3 rounded-lg border border-dashed border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 disabled:opacity-50 inline-flex items-center justify-center gap-2 cursor-pointer"
                            >
                              <Camera className="w-4 h-4" />
                              Capture Live {slot.title}
                            </button>
                          )}
                        </div>
                      );
                    });
                  })}
              </div>
            </div>
          </div>
        )}

        {/* STEP 4: Centre Infrastructure & Equipment */}
        {step === 3 && (
          <div className="space-y-5">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h2 className="text-base font-bold text-slate-900">
                Centre Infrastructure &amp; Computer Baseline ({org.shortName})
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                {[
                  { key: 'establishmentYear', label: 'Year of Establishment' },
                  { key: 'numberOfMachines', label: 'Number of Machines' },
                  { key: 'workingComputers', label: 'Working Computers' },
                  { key: 'nonWorkingComputers', label: 'Non-Working Computers' },
                  { key: 'numberOfRooms', label: 'Number of Rooms' },
                  { key: 'receptionRooms', label: 'Reception Rooms' },
                  { key: 'studentSeatingCapacity', label: 'Student Seating Capacity' },
                ].map((f) => (
                  <div key={f.key}>
                    <label className="font-semibold text-slate-700 block mb-1">{f.label}</label>
                    <input
                      type="number"
                      min={0}
                      disabled={isReadOnly}
                      value={
                        draft.reportData.infrastructureBaseline[
                          f.key as keyof typeof draft.reportData.infrastructureBaseline
                        ]
                      }
                      onChange={(e) =>
                        mutateReport((p) => ({
                          ...p,
                          infrastructureBaseline: {
                            ...p.infrastructureBaseline,
                            [f.key]: e.target.value,
                          },
                        }))
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 tabular-nums"
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Equipment Inventory &amp; Conditional Photo Verification
                </h3>
                <p className="text-xs text-slate-500">
                  Selecting YES unlocks equipment specifications and conditional live camera capture. Selecting NO requires a clear reason.
                </p>
              </div>

              <div className="space-y-4">
                {org.config.equipmentFields
                  .filter((ef) => ef.active)
                  .sort((a, b) => a.order - b.order)
                  .map((ef) => {
                    const resp = draft.reportData.equipmentResponses[ef.key] || {
                      key: ef.key,
                      label: ef.label,
                      value: '',
                      subValues: {},
                      remarks: '',
                    };
                    const linkedPhotoRule = org.config.photoRequirements.find(
                      (pr) => pr.conditionalOnKey === ef.key && pr.active
                    );
                    const capturedCount = linkedPhotoRule
                      ? media.filter(
                          (m) => m.kind === 'photo' && m.categoryKey === linkedPhotoRule.key
                        ).length
                      : 0;

                    return (
                      <div
                        key={ef.id}
                        className="border border-slate-200 rounded-xl p-4 space-y-3 bg-slate-50/40"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-sm font-bold text-slate-900">{ef.label}</div>
                          <div className="flex items-center gap-2">
                            {(['Yes', 'No'] as const).map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                disabled={isReadOnly}
                                onClick={() =>
                                  mutateReport((p) => ({
                                    ...p,
                                    equipmentResponses: {
                                      ...p.equipmentResponses,
                                      [ef.key]: { ...resp, value: opt },
                                    },
                                  }))
                                }
                                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                                  resp.value === opt
                                    ? opt === 'Yes'
                                      ? 'bg-emerald-700 border-emerald-700 text-white'
                                      : 'bg-red-700 border-red-700 text-white'
                                    : 'bg-white border-slate-300 text-slate-700'
                                }`}
                              >
                                {opt.toUpperCase()}
                              </button>
                            ))}
                          </div>
                        </div>

                        {resp.value === 'Yes' && (
                          <div className="space-y-3 pt-1">
                            {ef.yesSubFields && ef.yesSubFields.length > 0 && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                                {ef.yesSubFields.map((sf) => (
                                  <div key={sf.key}>
                                    <label className="font-semibold text-slate-700 block mb-1">
                                      {sf.label}
                                    </label>
                                    {sf.type === 'dropdown' ? (
                                      <select
                                        disabled={isReadOnly}
                                        value={resp.subValues[sf.key] || ''}
                                        onChange={(e) =>
                                          mutateReport((p) => ({
                                            ...p,
                                            equipmentResponses: {
                                              ...p.equipmentResponses,
                                              [ef.key]: {
                                                ...resp,
                                                subValues: {
                                                  ...resp.subValues,
                                                  [sf.key]: e.target.value,
                                                },
                                              },
                                            },
                                          }))
                                        }
                                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                                      >
                                        <option value="">Select</option>
                                        {(sf.options || []).map((o) => (
                                          <option key={o} value={o}>
                                            {o}
                                          </option>
                                        ))}
                                      </select>
                                    ) : (
                                      <input
                                        type={sf.type === 'number' ? 'number' : 'text'}
                                        disabled={isReadOnly}
                                        value={resp.subValues[sf.key] || ''}
                                        onChange={(e) =>
                                          mutateReport((p) => ({
                                            ...p,
                                            equipmentResponses: {
                                              ...p.equipmentResponses,
                                              [ef.key]: {
                                                ...resp,
                                                subValues: {
                                                  ...resp.subValues,
                                                  [sf.key]: e.target.value,
                                                },
                                              },
                                            },
                                          }))
                                        }
                                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300"
                                      />
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}

                            {ef.requiresPhotoOnYes && linkedPhotoRule && (
                              <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg p-3 text-xs">
                                <div>
                                  <span className="font-bold text-slate-900">
                                    Conditional Live Photo Required: {linkedPhotoRule.name}
                                  </span>
                                  <span className="ml-2 text-slate-500">
                                    Captured: {capturedCount}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  disabled={isReadOnly || centre.gpsStatus !== 'APPROVED'}
                                  onClick={() =>
                                    setCameraModal({
                                      open: true,
                                      kind: 'photo',
                                      categoryKey: linkedPhotoRule.key,
                                      label: linkedPhotoRule.name,
                                      section: linkedPhotoRule.section,
                                      instructions: linkedPhotoRule.instructions,
                                      isSensitive: false,
                                      defaultFacing: 'environment',
                                    })
                                  }
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0B1F3A] text-white font-semibold disabled:bg-slate-300 cursor-pointer"
                                >
                                  <Camera className="w-3.5 h-3.5" />
                                  {centre.gpsStatus !== 'APPROVED'
                                    ? 'GPS Approval Needed'
                                    : 'Capture Live Photo'}
                                </button>
                              </div>
                            )}
                          </div>
                        )}

                        {resp.value === 'No' && (
                          <div className="text-xs">
                            <label className="font-semibold text-red-800 block mb-1">
                              Reason / Remarks for Unavailable {ef.label} *
                            </label>
                            <input
                              disabled={isReadOnly}
                              value={resp.remarks}
                              onChange={(e) =>
                                mutateReport((p) => ({
                                  ...p,
                                  equipmentResponses: {
                                    ...p.equipmentResponses,
                                    [ef.key]: { ...resp, remarks: e.target.value },
                                  },
                                }))
                              }
                              placeholder="Explain why this equipment is unavailable or planned purchase date"
                              className="w-full px-3 py-2 rounded-lg border border-red-200 bg-white"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>
        )}

        {/* STEP 5: Dynamic Labs & Courses Selection */}
        {step === 4 && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Vocational &amp; Computer Labs Verification ({org.shortName})
              </h2>
              <p className="text-xs text-slate-500">
                Toggle labs available at your centre. Provide equipment counts &amp; practical readiness or reason if unavailable.
              </p>
            </div>

            <div className="space-y-3">
              {org.config.labConfigs
                .filter((l) => l.active)
                .map((labCfg) => {
                  const labEntry = draft.reportData.labResponses[labCfg.id] || {
                    labId: labCfg.id,
                    labName: labCfg.labName,
                    associatedCourse: labCfg.associatedCourse,
                    available: labCfg.mandatory,
                    unavailableReason: '',
                    roomArea: '',
                    equipmentQuantity: '',
                    workingEquipment: '',
                    nonWorkingEquipment: '',
                    seatingCapacity: '',
                    practicalClassAvailable: true,
                    labCondition: '',
                    checklistChecked: {},
                    remarks: '',
                  };

                  return (
                    <div
                      key={labCfg.id}
                      className="border border-slate-200 rounded-xl p-4 space-y-3 bg-slate-50/40"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-bold text-slate-900">{labCfg.labName}</div>
                          <div className="text-xs text-slate-500">
                            Course: {labCfg.associatedCourse} | Min Equipment: {labCfg.minEquipmentQuantity} | Min Seating: {labCfg.minSeatingCapacity}
                          </div>
                        </div>

                        <label className="inline-flex items-center gap-2 text-xs font-bold cursor-pointer">
                          <input
                            type="checkbox"
                            disabled={isReadOnly}
                            checked={labEntry.available}
                            onChange={(e) =>
                              mutateReport((p) => ({
                                ...p,
                                labResponses: {
                                  ...p.labResponses,
                                  [labCfg.id]: { ...labEntry, available: e.target.checked },
                                },
                              }))
                            }
                          />
                          Lab Available
                        </label>
                      </div>

                      {labEntry.available ? (
                        <div className="space-y-3 text-xs">
                          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                            <div>
                              <label className="font-semibold text-slate-700 block mb-1">
                                Room Area (sq ft)
                              </label>
                              <input
                                disabled={isReadOnly}
                                value={labEntry.roomArea}
                                onChange={(e) =>
                                  mutateReport((p) => ({
                                    ...p,
                                    labResponses: {
                                      ...p.labResponses,
                                      [labCfg.id]: { ...labEntry, roomArea: e.target.value },
                                    },
                                  }))
                                }
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                              />
                            </div>
                            <div>
                              <label className="font-semibold text-slate-700 block mb-1">
                                Total Equipment
                              </label>
                              <input
                                type="number"
                                disabled={isReadOnly}
                                value={labEntry.equipmentQuantity}
                                onChange={(e) =>
                                  mutateReport((p) => ({
                                    ...p,
                                    labResponses: {
                                      ...p.labResponses,
                                      [labCfg.id]: {
                                        ...labEntry,
                                        equipmentQuantity: e.target.value,
                                      },
                                    },
                                  }))
                                }
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                              />
                            </div>
                            <div>
                              <label className="font-semibold text-slate-700 block mb-1">
                                Working
                              </label>
                              <input
                                type="number"
                                disabled={isReadOnly}
                                value={labEntry.workingEquipment}
                                onChange={(e) =>
                                  mutateReport((p) => ({
                                    ...p,
                                    labResponses: {
                                      ...p.labResponses,
                                      [labCfg.id]: {
                                        ...labEntry,
                                        workingEquipment: e.target.value,
                                      },
                                    },
                                  }))
                                }
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                              />
                            </div>
                            <div>
                              <label className="font-semibold text-slate-700 block mb-1">
                                Seating Capacity
                              </label>
                              <input
                                type="number"
                                disabled={isReadOnly}
                                value={labEntry.seatingCapacity}
                                onChange={(e) =>
                                  mutateReport((p) => ({
                                    ...p,
                                    labResponses: {
                                      ...p.labResponses,
                                      [labCfg.id]: {
                                        ...labEntry,
                                        seatingCapacity: e.target.value,
                                      },
                                    },
                                  }))
                                }
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                              />
                            </div>
                            <div>
                              <label className="font-semibold text-slate-700 block mb-1">
                                Condition
                              </label>
                              <select
                                disabled={isReadOnly}
                                value={labEntry.labCondition}
                                onChange={(e) =>
                                  mutateReport((p) => ({
                                    ...p,
                                    labResponses: {
                                      ...p.labResponses,
                                      [labCfg.id]: {
                                        ...labEntry,
                                        labCondition: e.target.value as RatingValue,
                                      },
                                    },
                                  }))
                                }
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                              >
                                <option value="">Select</option>
                                {RATING_OPTIONS.map((o) => (
                                  <option key={o} value={o}>
                                    {o}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>

                          {labCfg.checklist.length > 0 && (
                            <div className="flex flex-wrap gap-3 pt-1">
                              {labCfg.checklist.map((item) => (
                                <label
                                  key={item}
                                  className="inline-flex items-center gap-1.5 text-slate-700"
                                >
                                  <input
                                    type="checkbox"
                                    disabled={isReadOnly}
                                    checked={Boolean(labEntry.checklistChecked[item])}
                                    onChange={(e) =>
                                      mutateReport((p) => ({
                                        ...p,
                                        labResponses: {
                                          ...p.labResponses,
                                          [labCfg.id]: {
                                            ...labEntry,
                                            checklistChecked: {
                                              ...labEntry.checklistChecked,
                                              [item]: e.target.checked,
                                            },
                                          },
                                        },
                                      }))
                                    }
                                  />
                                  {item}
                                </label>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="text-xs">
                          <label className="font-semibold text-red-800 block mb-1">
                            Reason Why {labCfg.labName} Is Not Available *
                          </label>
                          <input
                            disabled={isReadOnly}
                            value={labEntry.unavailableReason}
                            onChange={(e) =>
                              mutateReport((p) => ({
                                ...p,
                                labResponses: {
                                  ...p.labResponses,
                                  [labCfg.id]: {
                                    ...labEntry,
                                    unavailableReason: e.target.value,
                                  },
                                },
                              }))
                            }
                            placeholder="Explain whether course is not offered or lab setup is pending"
                            className="w-full px-3 py-2 rounded-lg border border-red-200 bg-white"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {/* STEP 6: Dynamic Faculty Table & Official Payment Read-Only Card */}
        {step === 5 && (
          <div className="space-y-5">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Faculty &amp; Employee Directory
                  </h2>
                  <p className="text-xs text-slate-500">
                    Add all active instructors and administrative staff.
                  </p>
                </div>
                {!isReadOnly && (
                  <button
                    type="button"
                    onClick={() =>
                      mutateReport((p) => ({
                        ...p,
                        facultyList: [
                          ...p.facultyList,
                          {
                            id: `fac_${Date.now()}`,
                            serialNo: p.facultyList.length + 1,
                            employeeName: '',
                            qualification: '',
                            emailId: '',
                            loginIdRequired: false,
                            customValues: {},
                          },
                        ],
                      }))
                    }
                    style={{ backgroundColor: themePrimary }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-white text-xs font-bold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Faculty Row
                  </button>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-100 text-slate-700 text-left">
                      <th className="p-2.5 border border-slate-200 w-12">S.No</th>
                      <th className="p-2.5 border border-slate-200">Employee Name</th>
                      <th className="p-2.5 border border-slate-200">Qualification</th>
                      <th className="p-2.5 border border-slate-200">Email ID</th>
                      <th className="p-2.5 border border-slate-200">Login ID Req</th>
                      {!isReadOnly && <th className="p-2.5 border border-slate-200 w-14">Action</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {draft.reportData.facultyList.map((row, idx) => (
                      <tr key={row.id}>
                        <td className="p-2 border border-slate-200 text-center font-mono">
                          {idx + 1}
                        </td>
                        <td className="p-1.5 border border-slate-200">
                          <input
                            disabled={isReadOnly}
                            value={row.employeeName}
                            onChange={(e) =>
                              mutateReport((p) => ({
                                ...p,
                                facultyList: p.facultyList.map((r) =>
                                  r.id === row.id ? { ...r, employeeName: e.target.value } : r
                                ),
                              }))
                            }
                            className="w-full px-2 py-1.5 rounded border border-slate-200"
                          />
                        </td>
                        <td className="p-1.5 border border-slate-200">
                          <input
                            disabled={isReadOnly}
                            value={row.qualification}
                            onChange={(e) =>
                              mutateReport((p) => ({
                                ...p,
                                facultyList: p.facultyList.map((r) =>
                                  r.id === row.id ? { ...r, qualification: e.target.value } : r
                                ),
                              }))
                            }
                            className="w-full px-2 py-1.5 rounded border border-slate-200"
                          />
                        </td>
                        <td className="p-1.5 border border-slate-200">
                          <input
                            type="email"
                            disabled={isReadOnly}
                            value={row.emailId}
                            onChange={(e) =>
                              mutateReport((p) => ({
                                ...p,
                                facultyList: p.facultyList.map((r) =>
                                  r.id === row.id ? { ...r, emailId: e.target.value } : r
                                ),
                              }))
                            }
                            className="w-full px-2 py-1.5 rounded border border-slate-200"
                          />
                        </td>
                        <td className="p-1.5 border border-slate-200 text-center">
                          <input
                            type="checkbox"
                            disabled={isReadOnly}
                            checked={row.loginIdRequired}
                            onChange={(e) =>
                              mutateReport((p) => ({
                                ...p,
                                facultyList: p.facultyList.map((r) =>
                                  r.id === row.id ? { ...r, loginIdRequired: e.target.checked } : r
                                ),
                              }))
                            }
                          />
                        </td>
                        {!isReadOnly && (
                          <td className="p-1.5 border border-slate-200 text-center">
                            <button
                              type="button"
                              onClick={() =>
                                mutateReport((p) => ({
                                  ...p,
                                  facultyList: p.facultyList
                                    .filter((r) => r.id !== row.id)
                                    .map((r, i) => ({ ...r, serialNo: i + 1 })),
                                }))
                              }
                              className="text-red-600 hover:bg-red-50 p-1 rounded cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Official Read-Only Registration & Payment Details */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Official Registration &amp; Affiliation Payment Details (Read-Only)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Official ledger maintained by {org.shortName}. Submit a correction request below if any figure needs Admin review.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                {[
                  ['Plan', centre.data.paymentDetails.plan],
                  ['Plan Amount (INR)', centre.data.paymentDetails.planAmount],
                  ['Amount In Words', centre.data.paymentDetails.amountInWords],
                  ['Payment Date', centre.data.paymentDetails.paymentDate],
                  ['Payment By', centre.data.paymentDetails.paymentBy],
                  ['Transaction / Ref No', centre.data.paymentDetails.transactionRef],
                  ['Payment Method', centre.data.paymentDetails.paymentMethod],
                  ['Online Reg Number', centre.data.paymentDetails.onlineRegNumber],
                  ['TC Code', centre.data.paymentDetails.tcCode || centre.centreCode],
                  ['Registration Date', centre.data.paymentDetails.registrationDate || centre.data.registrationDate],
                  ['Received Payment', centre.data.paymentDetails.receivedPayment],
                  ['Registered Plan', centre.data.paymentDetails.registeredPlan],
                ].map(([label, val]) => (
                  <div
                    key={label}
                    className="p-2.5 rounded-lg bg-slate-50 border border-slate-200"
                  >
                    <div className="text-slate-500 text-[11px]">{label}</div>
                    <div className="font-bold text-slate-900 mt-0.5">{val || '—'}</div>
                  </div>
                ))}
              </div>

              <div className="border-t border-slate-100 pt-3 space-y-2 text-xs">
                <label className="inline-flex items-center gap-2 font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={isReadOnly}
                    checked={draft.reportData.financialInfo.paymentCorrectionRequested}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        financialInfo: {
                          ...p.financialInfo,
                          paymentCorrectionRequested: e.target.checked,
                        },
                      }))
                    }
                  />
                  Request Official Payment / Registration Correction from Admin
                </label>

                {draft.reportData.financialInfo.paymentCorrectionRequested && (
                  <textarea
                    rows={2}
                    disabled={isReadOnly}
                    value={draft.reportData.financialInfo.paymentCorrectionNote}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        financialInfo: {
                          ...p.financialInfo,
                          paymentCorrectionNote: e.target.value,
                        },
                      }))
                    }
                    placeholder="Specify transaction reference or payment correction details for Admin review..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-300"
                  />
                )}
              </div>
            </div>
          </div>
        )}

        {/* STEP 7: Self Inspection A-N, Development Plan, Custom Fields & Live Photo Requirements */}
        {step === 6 && (
          <div className="space-y-5">
            {/* Academic & Monthly Financials */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h2 className="text-base font-bold text-slate-900">
                Academic Strength &amp; Monthly Financial Metrics
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Registered Students</label>
                  <input
                    type="number"
                    disabled={isReadOnly}
                    value={draft.reportData.academicInfo.totalRegisteredStudents}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        academicInfo: { ...p.academicInfo, totalRegisteredStudents: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 tabular-nums"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Active Students</label>
                  <input
                    type="number"
                    disabled={isReadOnly}
                    value={draft.reportData.academicInfo.totalActiveStudents}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        academicInfo: { ...p.academicInfo, totalActiveStudents: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 tabular-nums"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Monthly Income (Rs.)</label>
                  <input
                    type="number"
                    disabled={isReadOnly}
                    value={draft.reportData.financialInfo.monthlyIncomeInr}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        financialInfo: { ...p.financialInfo, monthlyIncomeInr: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 tabular-nums"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Monthly Expenses (Rs.)</label>
                  <input
                    type="number"
                    disabled={isReadOnly}
                    value={draft.reportData.financialInfo.monthlyExpensesInr}
                    onChange={(e) =>
                      mutateReport((p) => ({
                        ...p,
                        financialInfo: { ...p.financialInfo, monthlyExpensesInr: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 tabular-nums"
                  />
                </div>
              </div>
            </div>

            {/* Sections A-N */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-900">
                  Self Inspection Sections (A – N)
                </h2>
                <span
                  className="px-3 py-1 rounded-lg text-xs font-bold text-white tabular-nums"
                  style={{ backgroundColor: themePrimary }}
                >
                  Auto Overall Score: {draft.overallScore}%
                </span>
              </div>

              <div className="space-y-3">
                {draft.reportData.sectionRatings.map((sec) => (
                  <div
                    key={sec.code}
                    className="border border-slate-200 rounded-xl p-3.5 space-y-2.5 bg-slate-50/40"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-bold text-slate-900">
                        Section {sec.code}: {sec.title}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {RATING_OPTIONS.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            disabled={isReadOnly}
                            onClick={() =>
                              mutateReport((p) => ({
                                ...p,
                                sectionRatings: p.sectionRatings.map((s) =>
                                  s.code === sec.code ? { ...s, rating: opt } : s
                                ),
                              }))
                            }
                            style={
                              sec.rating === opt
                                ? { backgroundColor: themePrimary, borderColor: themePrimary }
                                : undefined
                            }
                            className={`px-2.5 py-1 rounded text-[11px] font-semibold border cursor-pointer ${
                              sec.rating === opt
                                ? 'text-white'
                                : 'bg-white border-slate-300 text-slate-700'
                            }`}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      disabled={isReadOnly}
                      value={sec.remarks}
                      onChange={(e) =>
                        mutateReport((p) => ({
                          ...p,
                          sectionRatings: p.sectionRatings.map((s) =>
                            s.code === sec.code ? { ...s, remarks: e.target.value } : s
                          ),
                        }))
                      }
                      placeholder={`Remarks for Section ${sec.code} (${sec.title})...`}
                      className="w-full px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Development Plan & Observations */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h2 className="text-base font-bold text-slate-900">
                Observations &amp; 30 / 60 / 90-Day Development Planning
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                {(
                  [
                    ['positiveObservations', 'Positive Observations'],
                    ['majorProblems', 'Major Problems Identified'],
                    ['developmentSuggestions', 'Development Suggestions'],
                    ['currentChallenges', 'Current Challenges'],
                    ['supportRequired', `Support Required from ${org.shortName}`],
                    ['immediateAction', 'Immediate Action Required'],
                    ['target30Days', '30-Day Target'],
                    ['target60Days', '60-Day Target'],
                    ['target90Days', '90-Day Target'],
                  ] as const
                ).map(([k, label]) => (
                  <div key={k} className={k === 'target90Days' ? 'md:col-span-2' : ''}>
                    <label className="font-semibold text-slate-700 block mb-1">{label}</label>
                    <textarea
                      rows={2}
                      disabled={isReadOnly}
                      value={draft.reportData.developmentPlan[k]}
                      onChange={(e) =>
                        mutateReport((p) => ({
                          ...p,
                          developmentPlan: {
                            ...p.developmentPlan,
                            [k]: e.target.value,
                          },
                        }))
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300"
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Dynamic Custom Form Builder Fields */}
            {org.config.customFormFields.filter((f) => f.visible).length > 0 && (
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <h2 className="text-base font-bold text-slate-900">
                  Additional {org.shortName} Form Questions (v{org.config.formVersion})
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  {org.config.customFormFields
                    .filter((f: DynamicFormField) => f.visible)
                    .filter((f: DynamicFormField) => {
                      if (!f.conditionalFieldKey) return true;
                      return (
                        draft.reportData.customFieldValues[f.conditionalFieldKey] ===
                        (f.conditionalValue || 'Yes')
                      );
                    })
                    .sort((a, b) => a.order - b.order)
                    .map((cf) => (
                      <div key={cf.id}>
                        <label className="font-semibold text-slate-700 block mb-1">
                          [{cf.section}] {cf.label} {cf.required ? '*' : ''}
                        </label>
                        {cf.type === 'dropdown' || cf.type === 'yes_no' ? (
                          <select
                            disabled={isReadOnly}
                            value={draft.reportData.customFieldValues[cf.key] || ''}
                            onChange={(e) =>
                              mutateReport((p) => ({
                                ...p,
                                customFieldValues: {
                                  ...p.customFieldValues,
                                  [cf.key]: e.target.value,
                                },
                              }))
                            }
                            className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                          >
                            <option value="">Select</option>
                            {(cf.type === 'yes_no' ? ['Yes', 'No'] : cf.options || []).map(
                              (opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              )
                            )}
                          </select>
                        ) : (
                          <input
                            type={cf.type === 'number' ? 'number' : cf.type === 'date' ? 'date' : 'text'}
                            disabled={isReadOnly}
                            value={draft.reportData.customFieldValues[cf.key] || ''}
                            onChange={(e) =>
                              mutateReport((p) => ({
                                ...p,
                                customFieldValues: {
                                  ...p.customFieldValues,
                                  [cf.key]: e.target.value,
                                },
                              }))
                            }
                            className="w-full px-3 py-2 rounded-lg border border-slate-300"
                          />
                        )}
                      </div>
                    ))}
                </div>
              </div>
            )}

            {/* Dynamic Live Camera Photo Requirements Manager */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Live Geo-Tagged Inspection Photographs (Direct Camera Only)
                </h2>
                <p className="text-xs text-slate-500">
                  Every capture automatically verifies your GPS distance inside {centre.gpsRadiusMeters}m and embeds GPS telemetry.
                </p>
              </div>

              {centre.gpsStatus !== 'APPROVED' && (
                <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-xs text-red-900 font-semibold">
                  Live inspection photos cannot be captured until your initial GPS location is approved by Organization Admin.
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {applicablePhotoRules.map((rule) => {
                  const captured = media.filter(
                    (m) => m.kind === 'photo' && m.categoryKey === rule.key
                  );
                  const isMandatory = rule.mandatory || Boolean(rule.conditionalOnKey);
                  return (
                    <div
                      key={rule.id}
                      className="border border-slate-200 rounded-xl p-3.5 space-y-2.5 bg-slate-50/40 flex flex-col justify-between"
                    >
                      <div className="space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-bold text-slate-900">{rule.name}</span>
                          <span
                            className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                              isMandatory
                                ? 'bg-red-100 text-red-800'
                                : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            {isMandatory ? 'MANDATORY' : 'OPTIONAL'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {rule.section} • Captured {captured.length}/{rule.maxCount}
                        </div>
                        <p className="text-[11px] text-slate-600">{rule.instructions}</p>
                      </div>

                      {captured.length > 0 && (
                        <div className="grid grid-cols-2 gap-2">
                          {captured.map((img) => (
                            <div key={img.id} className="relative group">
                              <img
                                src={img.downloadUrl || img.dataUrl}
                                alt={img.metadata.label}
                                className="w-full h-24 object-cover rounded-lg border border-slate-200"
                              />
                              {!isReadOnly && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await removeMediaAssetDual(draft.id, img.id);
                                    setMedia((prev) => prev.filter((m) => m.id !== img.id));
                                  }}
                                  className="absolute top-1 right-1 p-1 rounded bg-red-700 text-white cursor-pointer"
                                  title="Delete photo"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )}
                              <div className="flex items-center justify-between gap-1 mt-0.5 text-[10px]">
                                <span className="text-slate-500 font-mono truncate">
                                  {img.metadata.lat}, {img.metadata.lng}
                                </span>
                                <span
                                  className={
                                    img.downloadUrl
                                      ? 'text-emerald-700 font-bold shrink-0'
                                      : 'text-amber-700 font-semibold shrink-0'
                                  }
                                >
                                  {img.metadata.driveWebViewLink ? (
                                    <a
                                      href={img.metadata.driveWebViewLink}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="underline"
                                    >
                                      Drive + Server
                                    </a>
                                  ) : img.downloadUrl ? (
                                    'Uploaded'
                                  ) : (
                                    'Queued'
                                  )}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {!isReadOnly && captured.length < rule.maxCount && (
                        <button
                          type="button"
                          disabled={centre.gpsStatus !== 'APPROVED'}
                          onClick={() =>
                            setCameraModal({
                              open: true,
                              kind: 'photo',
                              categoryKey: rule.key,
                              label: rule.name,
                              section: rule.section,
                              instructions: rule.instructions,
                              isSensitive: false,
                              defaultFacing:
                                rule.section === 'DIRECTOR' ? 'user' : 'environment',
                            })
                          }
                          style={{
                            backgroundColor:
                              centre.gpsStatus === 'APPROVED' ? themePrimary : undefined,
                          }}
                          className="w-full py-2 px-3 rounded-lg text-white text-xs font-semibold disabled:bg-slate-300 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <Camera className="w-3.5 h-3.5" />
                          Capture Live Photo
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* STEP 8: 4 Digital Signatures & Final Submit */}
        {step === 7 && (
          <div className="space-y-5">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Digital Signatures &amp; Final Declaration (4 Required Pads)
                </h2>
                <p className="text-xs text-slate-500">
                  Draw each signature using finger, stylus, or mouse and click Confirm Signature.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {(
                  [
                    ['full_signature', '1. Full Director Signature', 'Primary official signature matching ID records'],
                    ['short_signature_1', '2. Short Signature 1', 'Initials for infrastructure & equipment pages'],
                    ['short_signature_2', '3. Short Signature 2', 'Initials for faculty & lab schedules'],
                    ['final_declaration_signature', '4. Final Declaration Signature', 'Binding authenticity declaration signature'],
                  ] as const
                ).map(([slotKey, title, subtitle]) => {
                  const sig = media.find((m) => m.kind === 'signature' && m.categoryKey === slotKey);
                  return (
                    <SignaturePadCard
                      key={slotKey}
                      title={title}
                      subtitle={subtitle}
                      savedDataUrl={sig?.dataUrl || null}
                      confirmed={Boolean(sig)}
                      accentColor={themePrimary}
                      onSaveSignature={(dataUrl) => handleSaveSignature(slotKey, title, dataUrl)}
                      onClearSignature={() => handleClearSignature(slotKey)}
                    />
                  );
                })}
              </div>
            </div>

            {/* Pre-Submit Completeness Checklist */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <FileCheck2 className="w-4 h-4" style={{ color: themePrimary }} />
                Final Submission Verification Checklist
              </h3>

              {preSubmitValidation.length === 0 ? (
                <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-3.5 text-xs text-emerald-900 flex items-center gap-2 font-semibold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  All mandatory T&amp;C, GPS geofence, identity docs, equipment, sections, live photos, and 4 digital signatures are complete. Ready for Final Submission.
                </div>
              ) : (
                <div className="rounded-lg bg-amber-50 border border-amber-200 p-3.5 text-xs text-amber-950 space-y-1.5">
                  <div className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600" />
                    Remaining Items Required Before Final Submit ({preSubmitValidation.length}):
                  </div>
                  <ul className="list-disc pl-5 space-y-0.5">
                    {preSubmitValidation.map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                </div>
              )}

              {submitProgress && (
                <div className="rounded-lg bg-blue-50 border border-blue-200 p-3 text-xs text-blue-900 flex items-center gap-2 font-semibold">
                  <RefreshCw className="w-4 h-4 animate-spin text-blue-700 shrink-0" />
                  <span>{submitProgress}</span>
                </div>
              )}

              {submitError && (
                <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-xs text-red-800 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold">Final Submission Blocked</div>
                    <div>{submitError}</div>
                  </div>
                  {submitRequiresReauth && (
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await onReauthenticate();
                        if (ok) setSubmitError(null);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-[#0B1F3A] text-white font-bold cursor-pointer"
                    >
                      Re-Authenticate &amp; Retry
                    </button>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => onPreviewPdf(draft, media, 'director_copy')}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  Preview Draft PDF
                </button>

                {!isReadOnly && (
                  <button
                    type="button"
                    disabled={submitting || preSubmitValidation.length > 0}
                    onClick={() => setConfirmSubmitOpen(true)}
                    style={{
                      backgroundColor: preSubmitValidation.length === 0 ? themePrimary : undefined,
                    }}
                    className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-white text-sm font-bold disabled:bg-slate-300 cursor-pointer"
                  >
                    {submitting ? (
                      <RefreshCw className="w-4 h-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4" />
                    )}
                    {submitting ? 'Submitting & Generating PDF...' : 'FINAL SUBMIT & GENERATE REPORT'}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Step Navigation Footer */}
        <div className="flex items-center justify-between pt-2">
          <button
            type="button"
            disabled={step === 0}
            onClick={() => setStep((s) => Math.max(0, s - 1))}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 disabled:opacity-40 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Previous Step
          </button>

          <button
            type="button"
            disabled={step === STEPS.length - 1}
            onClick={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}
            style={{ backgroundColor: step < STEPS.length - 1 ? themePrimary : undefined }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-white text-xs font-bold disabled:bg-slate-300 cursor-pointer"
          >
            Next Step
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </main>

      {cameraModal && (
        <LiveCameraCaptureModal
          isOpen={cameraModal.open}
          title={cameraModal.label}
          instructions={cameraModal.instructions}
          approvedGps={centre.data.approvedGps}
          maxRadiusMeters={centre.gpsRadiusMeters || org.config.defaultGpsRadiusMeters}
          maxAccuracyMeters={org.config.maxGpsAccuracyMeters}
          requireGeofenceMatch={centre.gpsStatus === 'APPROVED'}
          defaultFacing={cameraModal.defaultFacing}
          onConfirm={handleLiveCaptureSave}
          onClose={() => setCameraModal(null)}
        />
      )}

      {confirmSubmitOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-5 space-y-4 shadow-xl">
            <div className="space-y-1">
              <h3 className="text-base font-bold text-[#0B1F3A]">
                Confirm Final Submission &amp; Email Dispatch
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Submitting inspection <strong>{draft.inspectionId}</strong> will lock this report, upload the official A4 PDF, and send confirmation emails{' '}
                {workspaceConnected ? 'via Gmail ' : ''}to{' '}
                <strong>{draft.directorEmail}</strong>, <strong>{org.config.email}</strong>, and Board HQ.
              </p>
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmSubmitOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmSubmitOpen(false);
                  void handleFinalSubmit();
                }}
                className="px-4 py-2 rounded-xl bg-[#0B1F3A] text-white text-xs font-bold hover:bg-[#132d52] cursor-pointer"
              >
                Confirm &amp; Final Submit
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
