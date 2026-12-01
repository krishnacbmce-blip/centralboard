import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Award,
  BarChart3,
  Building2,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Compass,
  Database,
  Download,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  FolderLock,
  LayoutDashboard,
  Mail,
  MapPin,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Send,
  Settings,
  Shield,
  Sliders,
  Smartphone,
  Upload,
  UserPlus,
  Users,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  AppReleaseConfig,
  AuditLogEntry,
  CentreRecord,
  CentreStatus,
  CertificateRecord,
  EmailDeliveryJob,
  InspectionMediaAsset,
  InspectionSubmission,
  OrganizationConfig,
  OrganizationId,
  PhysicalInspectionReport,
  UserAccount,
  UserRole,
} from '../types/dualOrg';
import { AnalyticsExportRow, exportReportToCsv, exportReportToExcel } from '../lib/exportUtils';
import { processAttachmentFile } from '../lib/imageUtils';
import {
  assignInspectorToInspection,
  emitNotificationAndEmail,
  fetchMediaForInspection,
  getAppReleaseConfig,
  issueCertificateRecord,
  listEmailOutboxForAccount,
  listPhysicalInspectionsForAccount,
  normalizeId,
  recordGpsEvent,
  resendEmailOutboxJob,
  RoleInviteRecord,
  saveAppReleaseConfig,
  saveCentreRecord,
  saveOrganizationConfig,
  saveRoleInviteAndSyncAccess,
  toggleUserAccountStatus,
  updateInspectionWorkflowByStaff,
  uploadApkBinaryToStorage,
  writeAuditLog,
} from '../lib/platformDb';
import {
  hasWorkspaceAccessToken,
  reconnectGoogleWorkspace,
  subscribeWorkspaceTokenChange,
} from '../lib/workspaceBridge';
import { AdminConfigPanels } from './AdminConfigPanels';
import { AdminFirebaseDiagnosticsPanel } from './AdminFirebaseDiagnosticsPanel';
import { GpsVerificationPanel } from './GpsVerificationPanel';
import { OrgLogo } from './OrgLogo';

interface AdminPortalProps {
  account: UserAccount;
  organizations: Record<OrganizationId, OrganizationConfig>;
  centres: CentreRecord[];
  inspections: InspectionSubmission[];
  certificates: CertificateRecord[];
  auditLogs: AuditLogEntry[];
  usersList: UserAccount[];
  invitesList: RoleInviteRecord[];
  onRefreshAll: () => Promise<void>;
  onUpdateOrganizations: (next: Record<OrganizationId, OrganizationConfig>) => void;
  onPreviewPdf: (
    org: OrganizationConfig,
    centre: CentreRecord | null,
    inspection: InspectionSubmission,
    media: InspectionMediaAsset[],
    copyMode: 'director_copy' | 'admin_copy'
  ) => Promise<void>;
  onBuildPdfBlob?: (
    org: OrganizationConfig,
    centre: CentreRecord | null,
    inspection: InspectionSubmission,
    media: InspectionMediaAsset[]
  ) => Promise<{ blob: Blob; fileName: string }>;
  onDownloadCertificate: (org: OrganizationConfig, cert: CertificateRecord) => Promise<void>;
  onExitToGate: () => void;
  initialSection?: AdminSectionKey;
}

export type AdminSectionKey =
  | 'dashboard'
  | 'org_settings'
  | 'centre_database'
  | 'centre_registration'
  | 'gps_verification'
  | 'inspection_records'
  | 'pending_review'
  | 'photo_verification'
  | 'identity_documents'
  | 'equipment_config'
  | 'lab_config'
  | 'photo_requirements'
  | 'doc_requirements'
  | 'terms_manager'
  | 'form_builder'
  | 'draft_retention'
  | 'certificate_management'
  | 'reports_analytics'
  | 'user_management'
  | 'audit_logs'
  | 'firebase_diagnostics'
  | 'email_delivery'
  | 'mobile_app';

const MENU_ITEMS: { key: AdminSectionKey; label: string; icon: typeof LayoutDashboard }[] = [
  { key: 'dashboard', label: '1. Dashboard', icon: LayoutDashboard },
  { key: 'org_settings', label: '2. Organization Settings', icon: Settings },
  { key: 'centre_database', label: '3. Centre Database', icon: Database },
  { key: 'centre_registration', label: '4. Centre Registration', icon: Building2 },
  { key: 'gps_verification', label: '5. Initial GPS Verification', icon: MapPin },
  { key: 'inspection_records', label: '6. Inspection Records', icon: FileText },
  { key: 'pending_review', label: '7. Pending Review', icon: ClipboardCheck },
  { key: 'photo_verification', label: '8. Photo Verification', icon: Camera },
  { key: 'identity_documents', label: '9. Identity Documents', icon: FolderLock },
  { key: 'equipment_config', label: '10. Equipment Configuration', icon: Wrench },
  { key: 'lab_config', label: '11. Lab Configuration', icon: FlaskConical },
  { key: 'photo_requirements', label: '12. Photo Requirements', icon: Camera },
  { key: 'doc_requirements', label: '13. Document Requirements', icon: ScrollText },
  { key: 'terms_manager', label: '14. Terms & Conditions', icon: Shield },
  { key: 'form_builder', label: '15. Dynamic Form Builder', icon: Sliders },
  { key: 'draft_retention', label: '16. Draft Retention Settings', icon: Clock },
  { key: 'certificate_management', label: '17. Certificate Management', icon: Award },
  { key: 'reports_analytics', label: '18. Reports & Analytics', icon: BarChart3 },
  { key: 'user_management', label: '19. User Management', icon: Users },
  { key: 'audit_logs', label: '20. Audit Logs', icon: Activity },
  { key: 'firebase_diagnostics', label: '21. Firebase Diagnostics', icon: Shield },
  { key: 'email_delivery', label: '22. Email Delivery & Outbox', icon: Mail },
  { key: 'mobile_app', label: '23. Mobile App & APK', icon: Smartphone },
];

export function AdminPortal({
  account,
  organizations,
  centres,
  inspections,
  certificates,
  auditLogs,
  usersList,
  invitesList,
  onRefreshAll,
  onUpdateOrganizations,
  onPreviewPdf,
  onBuildPdfBlob,
  onDownloadCertificate,
  onExitToGate,
  initialSection = 'dashboard',
}: AdminPortalProps) {
  const isSuperAdmin = account.role === 'super_admin';
  const isOrgAdmin = account.role === 'org_admin';
  const isReviewer = account.role === 'reviewer';

  const defaultScope: 'all' | OrganizationId =
    account.assignedOrgId === 'cbmce' || account.assignedOrgId === 'cbvsd'
      ? account.assignedOrgId
      : 'all';

  const [orgScope, setOrgScope] = useState<'all' | OrganizationId>(defaultScope);
  const [activeSection, setActiveSection] = useState<AdminSectionKey>(initialSection);

  useEffect(() => {
    setActiveSection(initialSection);
  }, [initialSection]);
  const [busyAction, setBusyAction] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Inspection Search & Multi-Platform Operations State
  const [inspSearchText, setInspSearchText] = useState('');
  const [inspStatusFilter, setInspStatusFilter] = useState('all');
  const [inspDateFilter, setInspDateFilter] = useState('');
  const [inspInspectorFilter, setInspInspectorFilter] = useState('all');
  const [assignInspectorEmail, setAssignInspectorEmail] = useState('');

  const [emailOutboxJobs, setEmailOutboxJobs] = useState<EmailDeliveryJob[]>([]);
  const [physicalReports, setPhysicalReports] = useState<PhysicalInspectionReport[]>([]);
  const [emailProviderStatus, setEmailProviderStatus] = useState<{
    configured: boolean;
    gmailOAuthSupported?: boolean;
    provider: string;
    senderFrom?: string;
  } | null>(null);
  const [workspaceConnected, setWorkspaceConnected] = useState<boolean>(() =>
    hasWorkspaceAccessToken()
  );
  const [pendingResendJob, setPendingResendJob] = useState<EmailDeliveryJob | null>(null);

  useEffect(() => {
    setWorkspaceConnected(hasWorkspaceAccessToken());
    return subscribeWorkspaceTokenChange(() => {
      setWorkspaceConnected(hasWorkspaceAccessToken());
    });
  }, []);
  const [appReleaseForm, setAppReleaseForm] = useState<Omit<AppReleaseConfig, 'id' | 'updatedAt'>>({
    currentVersionName: '1.0.0',
    currentVersionCode: 100,
    minSupportedVersionCode: 100,
    apkDownloadUrl: '',
    releaseNotes: 'Initial production release for Centre Directors & Field Inspectors.',
    forceUpdate: false,
    updatedBy: account.email,
  });
  const [apkUploading, setApkUploading] = useState(false);

  const loadExtendedOps = useCallback(async () => {
    const [jobs, phys, releaseCfg] = await Promise.all([
      listEmailOutboxForAccount(account),
      listPhysicalInspectionsForAccount(account),
      getAppReleaseConfig(),
    ]);
    setEmailOutboxJobs(jobs);
    setPhysicalReports(phys);
    if (releaseCfg) {
      setAppReleaseForm({
        currentVersionName: releaseCfg.currentVersionName,
        currentVersionCode: releaseCfg.currentVersionCode,
        minSupportedVersionCode: releaseCfg.minSupportedVersionCode,
        apkDownloadUrl: releaseCfg.apkDownloadUrl,
        releaseNotes: releaseCfg.releaseNotes,
        forceUpdate: releaseCfg.forceUpdate,
        updatedBy: releaseCfg.updatedBy,
      });
    }
    try {
      const res = await fetch('/api/emails/provider-status');
      if (res.ok) {
        setEmailProviderStatus(
          (await res.json()) as { configured: boolean; provider: string; senderFrom?: string }
        );
      }
    } catch {
      // ignore
    }
  }, [account]);

  useEffect(() => {
    void loadExtendedOps();
  }, [loadExtendedOps]);

  // Scoped data strictly filtered by selected Org
  const scopedCentres = useMemo(
    () => (orgScope === 'all' ? centres : centres.filter((c) => c.organization_id === orgScope)),
    [centres, orgScope]
  );
  const scopedInspections = useMemo(
    () =>
      orgScope === 'all'
        ? inspections
        : inspections.filter((i) => i.organization_id === orgScope),
    [inspections, orgScope]
  );
  const scopedCerts = useMemo(
    () =>
      orgScope === 'all'
        ? certificates
        : certificates.filter((c) => c.organization_id === orgScope),
    [certificates, orgScope]
  );

  // 10 Dashboard KPI Metrics
  const kpis = useMemo(() => {
    return [
      { label: 'Total Registered Centres', value: centres.length },
      { label: 'Active Centres', value: centres.filter((c) => c.centreStatus === 'ACTIVE').length },
      { label: 'CBMCE Centres', value: centres.filter((c) => c.organization_id === 'cbmce').length },
      { label: 'CBVSD Centres', value: centres.filter((c) => c.organization_id === 'cbvsd').length },
      {
        label: 'Total Submitted Inspections',
        value: scopedInspections.filter((i) => i.status !== 'draft').length,
      },
      {
        label: 'Pending Stage 1 Admin Review',
        value: scopedInspections.filter((i) => i.status === 'submitted').length,
      },
      {
        label: 'Waiting Super Admin Approval',
        value: scopedInspections.filter((i) => i.status === 'admin_reviewed').length,
      },
      {
        label: 'Approved & Certified',
        value: scopedInspections.filter((i) => i.status === 'approved').length,
      },
      {
        label: 'Pending GPS Verifications',
        value: scopedCentres.filter((c) => c.gpsStatus === 'PENDING_VERIFICATION').length,
      },
      {
        label: 'Rejected / Clarification Req',
        value: scopedInspections.filter(
          (i) => i.status === 'rejected' || i.status === 'clarification_required'
        ).length,
      },
    ];
  }, [centres, scopedCentres, scopedInspections]);

  // --- Section 4: Centre Registration State ---
  const [regOrgId, setRegOrgId] = useState<OrganizationId>(
    orgScope === 'all' ? 'cbmce' : orgScope
  );
  const [regForm, setRegForm] = useState({
    centreCode: '',
    tempRegNumber: '',
    registrationNumber: '',
    centreName: '',
    affiliationPlan: 'Standard Annual Affiliation',
    establishmentYear: '2026',
    directorName: account.displayName || '',
    directorEmail: account.email || 'krishnamondal5452@gmail.com',
    mobileNumber: '',
    whatsappNumber: '',
    registeredAddress: '',
    village: '',
    postOffice: '',
    policeStation: '',
    city: '',
    district: '',
    state: '',
    pinCode: '',
    registrationDate: new Date().toISOString().slice(0, 10),
    expiryDate: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
    centreStatus: 'ACTIVE' as CentreStatus,
    gpsRadiusMeters: 50,
    planAmount: '15000',
    amountInWords: 'Fifteen Thousand Rupees Only',
    paymentDate: new Date().toISOString().slice(0, 10),
    paymentBy: 'Online / NEFT',
    transactionRef: '',
    paymentMethod: 'UPI / Bank Transfer',
    onlineRegNumber: '',
  });

  // --- Section 5/7/8/9 Selected Inspection / Media Inspection ---
  const [selectedInsp, setSelectedInsp] = useState<InspectionSubmission | null>(null);
  const [inspMedia, setInspMedia] = useState<InspectionMediaAsset[]>([]);
  const [reviewRemark, setReviewRemark] = useState('');
  const [reviewRec, setReviewRec] = useState<'RECOMMEND_APPROVAL' | 'RECOMMEND_REJECTION' | 'CLARIFICATION'>('RECOMMEND_APPROVAL');
  const [gpsRejectNote, setGpsRejectNote] = useState('');

  // --- Section 17 Certificate Form ---
  const [certForm, setCertForm] = useState<{
    issueDate: string;
    validUntil: string;
    authorizedSignatory: string;
    uploadedFileDataUrl: string | null;
    uploadedFileName: string;
  }>({
    issueDate: new Date().toISOString().slice(0, 10),
    validUntil: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
    authorizedSignatory: '',
    uploadedFileDataUrl: null,
    uploadedFileName: '',
  });

  // --- Section 19 User Invite Form ---
  const [inviteForm, setInviteForm] = useState<{
    email: string;
    displayName: string;
    role: UserRole;
    assignedOrgId: 'all' | OrganizationId;
    assignedCentreIdsText: string;
    designation: string;
  }>({
    email: '',
    displayName: '',
    role: 'org_admin',
    assignedOrgId: 'cbmce',
    assignedCentreIdsText: '',
    designation: 'Organization Verification Officer',
  });

  // --- Section 18 Reports Filter ---
  const [reportFilterDistrict, setReportFilterDistrict] = useState('');
  const [reportFilterStatus, setReportFilterStatus] = useState('all');

  const inspectorDirectory = useMemo(() => {
    const map = new Map<string, { email: string; displayName: string; assignedOrgId: string }>();
    for (const u of usersList) {
      if (u.active && (u.role === 'inspector' || u.role === 'reviewer')) {
        map.set(u.email.toLowerCase(), {
          email: u.email.toLowerCase(),
          displayName: u.displayName,
          assignedOrgId: u.assignedOrgId,
        });
      }
    }
    for (const inv of invitesList) {
      if (inv.active && (inv.role === 'inspector' || inv.role === 'reviewer')) {
        const key = inv.email.toLowerCase();
        if (!map.has(key)) {
          map.set(key, {
            email: key,
            displayName: inv.displayName || key,
            assignedOrgId: inv.assignedOrgId,
          });
        }
      }
    }
    return Array.from(map.values());
  }, [invitesList, usersList]);

  const configOrgId: OrganizationId = orgScope === 'all' ? 'cbmce' : orgScope;
  const activeOrg = organizations[configOrgId];

  const handleLoadInspectionMedia = async (insp: InspectionSubmission) => {
    setSelectedInsp(insp);
    setAssignInspectorEmail(insp.assignedInspectorEmail || '');
    setReviewRemark(
      isSuperAdmin
        ? insp.reportData.superAdminDecision.remarks
        : insp.reportData.adminReview.internalRemarks
    );
    const list = await fetchMediaForInspection(insp.id, account);
    setInspMedia(list);
  };

  const handleGenerateCode = () => {
    const num = Math.floor(1000 + Math.random() * 9000);
    setRegForm((p) => ({
      ...p,
      centreCode: `${regOrgId.toUpperCase()}-${num}`,
    }));
  };

  const handleGenerateTempReg = () => {
    const num = Math.floor(10000 + Math.random() * 90000);
    setRegForm((p) => ({
      ...p,
      tempRegNumber: `${regOrgId.toUpperCase()}-TMP-${new Date().getFullYear()}-${num}`,
    }));
  };

  const handleRegisterCentre = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regForm.centreCode.trim() || !regForm.centreName.trim() || !regForm.directorEmail.trim()) {
      setToast('Centre Code, Centre Name, and Director Email are required.');
      return;
    }
    setBusyAction(true);
    try {
      const id = normalizeId(`ctr_${regOrgId}`);
      const record: CentreRecord = {
        id,
        organization_id: regOrgId,
        centreCode: regForm.centreCode.trim().toUpperCase(),
        tempRegNumber: regForm.tempRegNumber.trim().toUpperCase(),
        centreName: regForm.centreName.trim(),
        directorEmail: regForm.directorEmail.trim().toLowerCase(),
        centreStatus: regForm.centreStatus,
        gpsStatus: 'NOT_SUBMITTED',
        gpsRadiusMeters: Number(regForm.gpsRadiusMeters || 50),
        data: {
          registrationNumber: regForm.registrationNumber,
          affiliationPlan: regForm.affiliationPlan,
          establishmentYear: regForm.establishmentYear,
          directorName: regForm.directorName,
          mobileNumber: regForm.mobileNumber,
          whatsappNumber: regForm.whatsappNumber,
          registeredAddress: regForm.registeredAddress,
          village: regForm.village,
          postOffice: regForm.postOffice,
          policeStation: regForm.policeStation,
          city: regForm.city,
          district: regForm.district,
          state: regForm.state,
          pinCode: regForm.pinCode,
          registrationDate: regForm.registrationDate,
          expiryDate: regForm.expiryDate,
          paymentDetails: {
            plan: regForm.affiliationPlan,
            planAmount: regForm.planAmount,
            amountInWords: regForm.amountInWords,
            paymentDate: regForm.paymentDate,
            paymentBy: regForm.paymentBy,
            transactionRef: regForm.transactionRef,
            paymentMethod: regForm.paymentMethod,
            onlineRegNumber: regForm.onlineRegNumber,
            tcCode: regForm.centreCode.trim().toUpperCase(),
            registrationDate: regForm.registrationDate,
            receivedPayment: regForm.planAmount,
            registeredPlan: regForm.affiliationPlan,
          },
          pendingGps: null,
          approvedGps: null,
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await saveCentreRecord(record, true, account.role);
      await writeAuditLog({
        organization_id: regOrgId,
        actorEmail: account.email,
        actorRole: account.role,
        action: 'CENTRE_REGISTERED',
        targetType: 'centre',
        targetId: record.id,
        details: `Registered ${record.centreCode} (${record.centreName}) for Director ${record.directorEmail}`,
      });
      await emitNotificationAndEmail({
        org: organizations[regOrgId],
        recipientEmail: record.directorEmail,
        recipientRole: 'director',
        title: `Study Centre Registered: ${record.centreCode}`,
        message: `Your Study Centre ${record.centreName} (${record.centreCode}) is registered under ${organizations[regOrgId].fullName}. Log in with your Google email to begin verification.`,
        actorRole: account.role,
      });
      setToast(`Registered centre ${record.centreCode} under ${regOrgId.toUpperCase()}.`);
      await onRefreshAll();
      setActiveSection('centre_database');
    } finally {
      setBusyAction(false);
    }
  };

  const handleToggleCentreStatus = async (c: CentreRecord, status: CentreStatus) => {
    setBusyAction(true);
    try {
      await saveCentreRecord({ ...c, centreStatus: status }, false, account.role);
      await writeAuditLog({
        organization_id: c.organization_id,
        actorEmail: account.email,
        actorRole: account.role,
        action: `CENTRE_STATUS_${status}`,
        targetType: 'centre',
        targetId: c.id,
        details: `Updated ${c.centreCode} status to ${status}`,
      });
      setToast(`${c.centreCode} updated to ${status}.`);
      await onRefreshAll();
    } finally {
      setBusyAction(false);
    }
  };

  const handleGpsDecision = async (centre: CentreRecord, approve: boolean) => {
    if (!centre.data.pendingGps) return;
    setBusyAction(true);
    try {
      const nowIso = new Date().toISOString();
      const nextCentre: CentreRecord = {
        ...centre,
        gpsStatus: approve ? 'APPROVED' : 'REJECTED',
        data: {
          ...centre.data,
          approvedGps: approve
            ? {
                ...centre.data.pendingGps,
                reviewedBy: account.email,
                reviewedAt: nowIso,
              }
            : centre.data.approvedGps,
          pendingGps: approve
            ? null
            : {
                ...centre.data.pendingGps,
                adminNote: gpsRejectNote || 'GPS accuracy or site location rejected. Please recapture on site.',
                reviewedBy: account.email,
                reviewedAt: nowIso,
              },
        },
      };
      await saveCentreRecord(nextCentre, false, account.role);
      await recordGpsEvent(
        {
          organization_id: centre.organization_id,
          centreCode: centre.centreCode,
          directorEmail: centre.directorEmail,
          eventType: approve ? 'ADMIN_APPROVED_GPS' : 'ADMIN_REJECTED_GPS',
          lat: centre.data.pendingGps.lat,
          lng: centre.data.pendingGps.lng,
          accuracy: centre.data.pendingGps.accuracy,
          distanceMeters: 0,
          withinRadius: approve,
        },
        account.role
      );
      await emitNotificationAndEmail({
        org: organizations[centre.organization_id],
        recipientEmail: centre.directorEmail,
        recipientRole: 'director',
        title: approve ? `GPS Location Approved: ${centre.centreCode}` : `GPS Recapture Requested: ${centre.centreCode}`,
        message: approve
          ? `Your registered centre GPS (${centre.data.pendingGps.lat}, ${centre.data.pendingGps.lng}) has been approved.`
          : `Admin requested GPS recapture: ${gpsRejectNote || 'Please re-capture at centre main gate.'}`,
        actorRole: account.role,
      });
      await writeAuditLog({
        organization_id: centre.organization_id,
        actorEmail: account.email,
        actorRole: account.role,
        action: approve ? 'GPS_APPROVED' : 'GPS_REJECTED',
        targetType: 'centre',
        targetId: centre.id,
        details: `${approve ? 'Approved' : 'Rejected'} GPS for ${centre.centreCode}`,
      });
      setToast(`GPS ${approve ? 'approved' : 'rejected'} for ${centre.centreCode}.`);
      setGpsRejectNote('');
      await onRefreshAll();
    } finally {
      setBusyAction(false);
    }
  };

  // Stage 1 (Org Admin) & Stage 2 (Super Admin) Review Handlers
  const handleStage1Action = async (
    insp: InspectionSubmission,
    nextStatus: 'admin_reviewed' | 'clarification_required'
  ) => {
    setBusyAction(true);
    try {
      const nextReport = {
        ...insp.reportData,
        adminReview: {
          recommendation:
            nextStatus === 'clarification_required' ? 'CLARIFICATION' : reviewRec,
          internalRemarks: nextStatus === 'admin_reviewed' ? reviewRemark : insp.reportData.adminReview.internalRemarks,
          clarificationMessage: nextStatus === 'clarification_required' ? reviewRemark : '',
          reviewedBy: account.email,
          reviewedAt: new Date().toISOString(),
        },
      };
      const updated = await updateInspectionWorkflowByStaff({
        inspection: insp,
        nextStatus,
        reportData: nextReport,
      });
      await emitNotificationAndEmail({
        org: organizations[insp.organization_id],
        recipientEmail:
          nextStatus === 'clarification_required'
            ? insp.directorEmail
            : 'krishnamondal5452@gmail.com',
        recipientRole: nextStatus === 'clarification_required' ? 'director' : 'super_admin',
        title:
          nextStatus === 'admin_reviewed'
            ? `Stage 1 Review Completed: ${insp.centreCode}`
            : `Clarification Requested: ${insp.centreCode}`,
        message:
          nextStatus === 'admin_reviewed'
            ? `Admin review completed for ${insp.centreName} (${insp.inspectionId}) — Waiting for Super Admin Final Approval.`
            : `Admin requested clarification: ${reviewRemark}`,
      });
      await writeAuditLog({
        organization_id: insp.organization_id,
        actorEmail: account.email,
        actorRole: account.role,
        action:
          nextStatus === 'admin_reviewed'
            ? 'STAGE1_ADMIN_REVIEWED'
            : 'STAGE1_CLARIFICATION_REQUESTED',
        targetType: 'inspection',
        targetId: insp.id,
        details: `${insp.inspectionId} moved to ${nextStatus}. Remark: ${reviewRemark}`,
      });
      setSelectedInsp(updated);
      setToast(
        nextStatus === 'admin_reviewed'
          ? 'ADMIN REVIEW COMPLETED – WAITING FOR SUPER ADMIN.'
          : 'Clarification request sent to Centre Director.'
      );
      await onRefreshAll();
    } finally {
      setBusyAction(false);
    }
  };

  const handleStage2SuperDecision = async (
    insp: InspectionSubmission,
    decision: 'APPROVED' | 'REJECTED' | 'CLARIFICATION' | 'RETURNED_TO_ADMIN'
  ) => {
    if (!isSuperAdmin) return;
    setBusyAction(true);
    try {
      const nextStatus: InspectionSubmission['status'] =
        decision === 'APPROVED'
          ? 'approved'
          : decision === 'REJECTED'
          ? 'rejected'
          : decision === 'CLARIFICATION'
          ? 'clarification_required'
          : 'submitted';

      const nextReport = {
        ...insp.reportData,
        superAdminDecision: {
          decision,
          remarks: reviewRemark,
          decidedBy: account.email,
          decidedAt: new Date().toISOString(),
        },
      };
      const updated = await updateInspectionWorkflowByStaff({
        inspection: insp,
        nextStatus,
        reportData: nextReport,
      });
      await emitNotificationAndEmail({
        org: organizations[insp.organization_id],
        recipientEmail: insp.directorEmail,
        recipientRole: 'director',
        title: `Super Admin Decision (${decision}): ${insp.centreCode}`,
        message: `Inspection ${insp.inspectionId} is now ${nextStatus.toUpperCase()}. Remarks: ${reviewRemark || 'Verified'}`,
      });
      await writeAuditLog({
        organization_id: insp.organization_id,
        actorEmail: account.email,
        actorRole: account.role,
        action: `STAGE2_${decision}`,
        targetType: 'inspection',
        targetId: insp.id,
        details: `Super Admin decided ${decision} for ${insp.inspectionId}. Remarks: ${reviewRemark}`,
      });
      setSelectedInsp(updated);
      setToast(`Super Admin decision saved: ${decision}`);
      await onRefreshAll();
    } finally {
      setBusyAction(false);
    }
  };

  const handleIssueCertificate = async (insp: InspectionSubmission) => {
    if (!isSuperAdmin) return;
    setBusyAction(true);
    try {
      const org = organizations[insp.organization_id];
      const centre = centres.find((c) => c.id === insp.centreId);
      const certId = normalizeId('cert');
      const certNo = `${org.config.docNumberFormat.certificatePrefix}-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
      const issued = await issueCertificateRecord({
        id: certId,
        organization_id: insp.organization_id,
        centreCode: insp.centreCode,
        centreName: insp.centreName,
        registrationNumber: centre?.data.registrationNumber || insp.centreCode,
        certificateNumber: certNo,
        inspectionId: insp.id,
        directorEmail: insp.directorEmail,
        issueDate: certForm.issueDate,
        validUntil: certForm.validUntil,
        authorizedSignatory:
          certForm.authorizedSignatory || org.config.certificateTheme.authorizedSignatoryName,
        uploadedFileDataUrl: certForm.uploadedFileDataUrl,
        uploadedFileName: certForm.uploadedFileName,
      });
      await updateInspectionWorkflowByStaff({
        inspection: insp,
        nextStatus: 'approved',
        reportData: {
          ...insp.reportData,
          certificateId: issued.id,
        },
      });
      await emitNotificationAndEmail({
        org,
        recipientEmail: insp.directorEmail,
        recipientRole: 'director',
        title: `Official Certificate Issued: ${certNo}`,
        message: `Congratulations! Your official ${org.shortName} certificate (${certNo}) is now available for download inside your Centre Portal.`,
      });
      await writeAuditLog({
        organization_id: insp.organization_id,
        actorEmail: account.email,
        actorRole: account.role,
        action: 'CERTIFICATE_ISSUED',
        targetType: 'certificate',
        targetId: issued.id,
        details: `Issued official certificate ${certNo} for ${insp.centreCode}`,
      });
      setToast(`Certificate ${certNo} issued & unlocked for Director download!`);
      await onRefreshAll();
    } finally {
      setBusyAction(false);
    }
  };

  // Export Analytics Rows
  const analyticsRows: AnalyticsExportRow[] = useMemo(() => {
    return scopedInspections
      .filter((i) => {
        if (reportFilterStatus !== 'all' && i.status !== reportFilterStatus) return false;
        const c = centres.find((ctr) => ctr.id === i.centreId);
        if (
          reportFilterDistrict &&
          !(c?.data.district || '').toLowerCase().includes(reportFilterDistrict.toLowerCase())
        ) {
          return false;
        }
        return true;
      })
      .map((i) => {
        const c = centres.find((ctr) => ctr.id === i.centreId);
        return {
          Organization: i.organization_id.toUpperCase(),
          Inspection_ID: i.inspectionId,
          Centre_Code: i.centreCode,
          Centre_Name: i.centreName,
          District: c?.data.district || '-',
          State: c?.data.state || '-',
          Director_Name: i.reportData.directorProfile.fullName,
          Director_Email: i.directorEmail,
          GPS_Status: c?.gpsStatus || 'UNKNOWN',
          Workflow_Status: i.status.toUpperCase(),
          Overall_Score: i.overallScore,
          Total_Students: i.reportData.academicInfo.totalRegisteredStudents || '0',
          Active_Students: i.reportData.academicInfo.totalActiveStudents || '0',
          Total_Machines: i.reportData.infrastructureBaseline.numberOfMachines || '0',
          Submitted_At: i.submittedAt || 'Draft',
          Updated_At: i.updatedAt,
        };
      });
  }, [centres, reportFilterDistrict, reportFilterStatus, scopedInspections]);

  const headerOrg = orgScope === 'all' ? organizations.cbmce : organizations[orgScope];

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Admin Header */}
      <header
        className="text-white border-b border-white/15 sticky top-0 z-30"
        style={{ backgroundColor: headerOrg.config.primaryColor }}
      >
        <div className="px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <OrgLogo org={headerOrg} size="sm" />
            <div>
              <div className="text-[11px] uppercase tracking-wider text-white/80 font-semibold">
                {orgScope === 'all'
                  ? 'Unified Multi-Board Governance (CBMCE & CBVSD)'
                  : `${headerOrg.fullName} (${headerOrg.shortName})`}
              </div>
              <div className="text-sm font-bold flex items-center gap-2">
                <span>
                  {isSuperAdmin
                    ? 'Super Administrator Console'
                    : isOrgAdmin
                    ? 'Organization Admin Console'
                    : 'Inspection Reviewer Console'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Organization Selector */}
            {isSuperAdmin ? (
              <div className="bg-black/25 rounded-lg p-1 flex items-center gap-1 text-xs font-bold">
                {(['all', 'cbmce', 'cbvsd'] as const).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setOrgScope(opt)}
                    className={`px-3 py-1 rounded-md cursor-pointer transition-colors ${
                      orgScope === opt
                        ? 'bg-white text-slate-900'
                        : 'text-white/80 hover:text-white'
                    }`}
                  >
                    {opt === 'all' ? 'ALL ORGANIZATIONS' : opt.toUpperCase()}
                  </button>
                ))}
              </div>
            ) : (
              <span className="px-3 py-1.5 rounded-lg bg-white/15 text-xs font-bold">
                Scope: {account.assignedOrgId.toUpperCase()} Only
              </span>
            )}

            <button
              type="button"
              onClick={onExitToGate}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white text-slate-900 text-xs font-bold cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Portal Home
            </button>
          </div>
        </div>
      </header>

      <div className="flex-1 flex flex-col lg:flex-row">
        {/* 20-Item Left Navigation Sidebar */}
        <aside className="lg:w-64 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 p-2.5 overflow-x-auto lg:overflow-y-auto shrink-0">
          <nav className="flex lg:flex-col gap-1">
            {MENU_ITEMS.filter(
              (item) => !(item.key === 'firebase_diagnostics' && isReviewer)
            ).map((item) => {
              // Hide User Management & Certificate Management from non-super-admins (or show lock note)
              const Icon = item.icon;
              const active = activeSection === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setActiveSection(item.key)}
                  style={
                    active
                      ? { backgroundColor: headerOrg.config.primaryColor, color: '#FFFFFF' }
                      : undefined
                  }
                  className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap text-left cursor-pointer transition-colors ${
                    active ? 'font-bold' : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Main Workspace */}
        <main className="flex-1 p-4 sm:p-6 space-y-5 overflow-x-hidden">
          {toast && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-xs text-emerald-900 flex items-center justify-between">
              <span className="font-semibold">{toast}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="underline font-bold cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* 1. DASHBOARD KPIs */}
          {activeSection === 'dashboard' && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                {kpis.map((kpi) => (
                  <div
                    key={kpi.label}
                    className="bg-white border border-slate-200 rounded-xl p-4 space-y-1"
                  >
                    <div className="text-[11px] font-semibold text-slate-500">{kpi.label}</div>
                    <div className="text-2xl font-extrabold text-slate-900 tabular-nums">
                      {kpi.value}
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-slate-900">
                      Pending Initial GPS Approvals
                    </h3>
                    <button
                      type="button"
                      onClick={() => setActiveSection('gps_verification')}
                      className="text-xs font-bold text-blue-700 hover:underline cursor-pointer"
                    >
                      Open GPS Queue →
                    </button>
                  </div>
                  {scopedCentres.filter((c) => c.gpsStatus === 'PENDING_VERIFICATION').length ===
                  0 ? (
                    <p className="text-xs text-slate-500">No pending GPS registrations.</p>
                  ) : (
                    scopedCentres
                      .filter((c) => c.gpsStatus === 'PENDING_VERIFICATION')
                      .slice(0, 5)
                      .map((c) => (
                        <div
                          key={c.id}
                          className="p-2.5 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-between text-xs"
                        >
                          <div>
                            <div className="font-bold text-slate-900">
                              [{c.organization_id.toUpperCase()}] {c.centreCode} — {c.centreName}
                            </div>
                            <div className="font-mono text-slate-500">
                              {c.data.pendingGps?.lat}, {c.data.pendingGps?.lng}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setActiveSection('gps_verification')}
                            className="px-2.5 py-1 rounded bg-[#0B1F3A] text-white font-semibold cursor-pointer"
                          >
                            Review
                          </button>
                        </div>
                      ))
                  )}
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-slate-900">
                      Inspections Awaiting Action
                    </h3>
                    <button
                      type="button"
                      onClick={() => setActiveSection('pending_review')}
                      className="text-xs font-bold text-blue-700 hover:underline cursor-pointer"
                    >
                      Open Review Queue →
                    </button>
                  </div>
                  {scopedInspections.filter(
                    (i) => i.status === 'submitted' || i.status === 'admin_reviewed'
                  ).length === 0 ? (
                    <p className="text-xs text-slate-500">No pending inspection reviews.</p>
                  ) : (
                    scopedInspections
                      .filter((i) => i.status === 'submitted' || i.status === 'admin_reviewed')
                      .slice(0, 5)
                      .map((i) => (
                        <div
                          key={i.id}
                          className="p-2.5 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-between text-xs"
                        >
                          <div>
                            <div className="font-bold text-slate-900">
                              [{i.organization_id.toUpperCase()}] {i.inspectionId} — {i.centreName}
                            </div>
                            <div className="text-slate-500">
                              Status: {i.status.toUpperCase()} • Score: {i.overallScore}%
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              void handleLoadInspectionMedia(i);
                              setActiveSection('pending_review');
                            }}
                            className="px-2.5 py-1 rounded bg-[#0B1F3A] text-white font-semibold cursor-pointer"
                          >
                            Review
                          </button>
                        </div>
                      ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Organization Configuration Panels (Sections 2, 10, 11, 12, 13, 14, 15, 16) */}
          {[
            'org_settings',
            'equipment_config',
            'lab_config',
            'photo_requirements',
            'doc_requirements',
            'terms_manager',
            'form_builder',
            'draft_retention',
          ].includes(activeSection) && (
            <div className="space-y-3">
              {orgScope === 'all' && isSuperAdmin && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Currently editing <strong>{activeOrg.shortName}</strong> configuration. Switch between CBMCE and CBVSD above or here:
                  </span>
                  <div className="flex gap-1.5">
                    {(['cbmce', 'cbvsd'] as const).map((id) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setOrgScope(id)}
                        className="px-3 py-1 rounded bg-[#0B1F3A] text-white font-bold cursor-pointer"
                      >
                        Configure {id.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <AdminConfigPanels
                activeSection={activeSection}
                org={activeOrg}
                canEditConfig={isSuperAdmin || isOrgAdmin}
                onSaveOrg={async (updated, auditDetails) => {
                  const saved = await saveOrganizationConfig(updated, account.email, account.role);
                  onUpdateOrganizations({
                    ...organizations,
                    [saved.id]: saved,
                  });
                  await writeAuditLog({
                    organization_id: saved.id,
                    actorEmail: account.email,
                    actorRole: account.role,
                    action: 'ORG_CONFIG_UPDATED',
                    targetType: 'organization',
                    targetId: saved.id,
                    details: auditDetails,
                  });
                }}
              />
            </div>
          )}

          {/* 3. CENTRE DATABASE */}
          {activeSection === 'centre_database' && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Registered Study Centres ({scopedCentres.length})
                  </h2>
                  <p className="text-xs text-slate-500">
                    Activate, suspend, mark expired, or inspect GPS &amp; inspection records.
                  </p>
                </div>
                {(isSuperAdmin || isOrgAdmin) && (
                  <button
                    type="button"
                    onClick={() => setActiveSection('centre_registration')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0B1F3A] text-white text-xs font-bold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Register New Centre
                  </button>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-100 text-slate-700 text-left">
                      <th className="p-2.5 border border-slate-200">Org</th>
                      <th className="p-2.5 border border-slate-200">Centre Code / Temp Reg</th>
                      <th className="p-2.5 border border-slate-200">Centre &amp; Director</th>
                      <th className="p-2.5 border border-slate-200">Location</th>
                      <th className="p-2.5 border border-slate-200">Status &amp; GPS</th>
                      <th className="p-2.5 border border-slate-200">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scopedCentres.map((c) => (
                      <tr key={c.id} className="hover:bg-slate-50">
                        <td className="p-2.5 border border-slate-200 font-bold">
                          {c.organization_id.toUpperCase()}
                        </td>
                        <td className="p-2.5 border border-slate-200 font-mono">
                          <div className="font-bold text-slate-900">{c.centreCode}</div>
                          <div className="text-slate-500">{c.tempRegNumber || '-'}</div>
                        </td>
                        <td className="p-2.5 border border-slate-200">
                          <div className="font-bold text-slate-900">{c.centreName}</div>
                          <div className="text-slate-600">
                            {c.data.directorName} ({c.directorEmail})
                          </div>
                        </td>
                        <td className="p-2.5 border border-slate-200">
                          {c.data.district}, {c.data.state}
                        </td>
                        <td className="p-2.5 border border-slate-200 space-y-1">
                          <div>
                            <span
                              className={`px-2 py-0.5 rounded font-bold ${
                                c.centreStatus === 'ACTIVE'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : c.centreStatus === 'PENDING'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-red-100 text-red-800'
                              }`}
                            >
                              {c.centreStatus}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500">
                            GPS: {c.gpsStatus} ({c.gpsRadiusMeters}m)
                          </div>
                        </td>
                        <td className="p-2.5 border border-slate-200">
                          {(isSuperAdmin || isOrgAdmin) && (
                            <div className="flex flex-wrap gap-1.5">
                              {c.centreStatus !== 'ACTIVE' && (
                                <button
                                  type="button"
                                  disabled={busyAction}
                                  onClick={() => handleToggleCentreStatus(c, 'ACTIVE')}
                                  className="px-2 py-1 rounded bg-emerald-700 text-white font-semibold cursor-pointer"
                                >
                                  Activate
                                </button>
                              )}
                              {c.centreStatus === 'ACTIVE' && (
                                <button
                                  type="button"
                                  disabled={busyAction}
                                  onClick={() => handleToggleCentreStatus(c, 'SUSPENDED')}
                                  className="px-2 py-1 rounded bg-red-700 text-white font-semibold cursor-pointer"
                                >
                                  Suspend
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                    {scopedCentres.length === 0 && (
                      <tr>
                        <td colSpan={6} className="p-6 text-center text-slate-500">
                          No study centres registered yet in this view.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 4. CENTRE REGISTRATION (All 21 Fields + Payment Details) */}
          {activeSection === 'centre_registration' && (
            <form
              onSubmit={handleRegisterCentre}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-5"
            >
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Register New Study Centre (All 21 Official Fields)
                </h2>
                <p className="text-xs text-slate-500">
                  Select target organization first (CBMCE or CBVSD). All payment and affiliation details are stored read-only for the Director.
                </p>
              </div>

              {!isSuperAdmin && !isOrgAdmin ? (
                <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 p-3 rounded-lg">
                  Reviewer accounts cannot register new centres.
                </div>
              ) : (
                <>
                  {/* Organization Selection First */}
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center gap-4 text-xs">
                    <span className="font-bold text-slate-900">1. Organization Assignment *:</span>
                    {(['cbmce', 'cbvsd'] as const).map((oid) => (
                      <label
                        key={oid}
                        className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg border cursor-pointer font-bold ${
                          regOrgId === oid
                            ? 'bg-[#0B1F3A] text-white border-[#0B1F3A]'
                            : 'bg-white text-slate-700 border-slate-300'
                        }`}
                      >
                        <input
                          type="radio"
                          name="regOrgId"
                          disabled={isOrgAdmin && account.assignedOrgId !== oid}
                          checked={regOrgId === oid}
                          onChange={() => setRegOrgId(oid)}
                        />
                        {organizations[oid].fullName} ({organizations[oid].shortName})
                      </label>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">Centre Code *</label>
                      <div className="flex gap-1.5">
                        <input
                          required
                          value={regForm.centreCode}
                          onChange={(e) => setRegForm({ ...regForm, centreCode: e.target.value })}
                          placeholder="e.g. CBMCE-1024"
                          className="flex-1 px-3 py-2 rounded-lg border border-slate-300 font-mono"
                        />
                        <button
                          type="button"
                          onClick={handleGenerateCode}
                          className="px-2.5 py-2 rounded-lg border border-slate-300 bg-slate-50 font-semibold cursor-pointer"
                        >
                          Generate
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">
                        Temp Registration No
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          value={regForm.tempRegNumber}
                          onChange={(e) =>
                            setRegForm({ ...regForm, tempRegNumber: e.target.value })
                          }
                          placeholder="e.g. CBMCE-TMP-2026-101"
                          className="flex-1 px-3 py-2 rounded-lg border border-slate-300 font-mono"
                        />
                        <button
                          type="button"
                          onClick={handleGenerateTempReg}
                          className="px-2.5 py-2 rounded-lg border border-slate-300 bg-slate-50 font-semibold cursor-pointer"
                        >
                          Generate
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">
                        Official Registration Number
                      </label>
                      <input
                        value={regForm.registrationNumber}
                        onChange={(e) =>
                          setRegForm({ ...regForm, registrationNumber: e.target.value })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-300"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="font-semibold text-slate-700 block mb-1">Centre Name *</label>
                      <input
                        required
                        value={regForm.centreName}
                        onChange={(e) => setRegForm({ ...regForm, centreName: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300"
                      />
                    </div>

                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">Affiliation Plan</label>
                      <input
                        value={regForm.affiliationPlan}
                        onChange={(e) =>
                          setRegForm({ ...regForm, affiliationPlan: e.target.value })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-300"
                      />
                    </div>

                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">
                        Establishment Year
                      </label>
                      <input
                        value={regForm.establishmentYear}
                        onChange={(e) =>
                          setRegForm({ ...regForm, establishmentYear: e.target.value })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-300"
                      />
                    </div>

                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">
                        Centre Director Name *
                      </label>
                      <input
                        required
                        value={regForm.directorName}
                        onChange={(e) => setRegForm({ ...regForm, directorName: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300"
                      />
                    </div>

                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">
                        Director Google Email (Auth Match) *
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          required
                          type="email"
                          value={regForm.directorEmail}
                          onChange={(e) =>
                            setRegForm({ ...regForm, directorEmail: e.target.value })
                          }
                          placeholder="krishnamondal5452@gmail.com"
                          className="flex-1 px-3 py-2 rounded-lg border border-slate-300"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setRegForm({
                              ...regForm,
                              directorEmail: account.email || 'krishnamondal5452@gmail.com',
                              directorName: regForm.directorName || account.displayName,
                            })
                          }
                          className="px-2.5 py-2 rounded-lg border border-slate-300 bg-slate-50 font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap cursor-pointer"
                        >
                          Use My Email
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">Mobile Number</label>
                      <input
                        value={regForm.mobileNumber}
                        onChange={(e) => setRegForm({ ...regForm, mobileNumber: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300"
                      />
                    </div>

                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">WhatsApp Number</label>
                      <input
                        value={regForm.whatsappNumber}
                        onChange={(e) =>
                          setRegForm({ ...regForm, whatsappNumber: e.target.value })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-300"
                      />
                    </div>

                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">
                        Geofence Radius (Meters)
                      </label>
                      <input
                        type="number"
                        min={10}
                        max={5000}
                        value={regForm.gpsRadiusMeters}
                        onChange={(e) =>
                          setRegForm({
                            ...regForm,
                            gpsRadiusMeters: Number(e.target.value || 50),
                          })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-300"
                      />
                    </div>

                    <div className="sm:col-span-3">
                      <label className="font-semibold text-slate-700 block mb-1">
                        Registered Address
                      </label>
                      <input
                        value={regForm.registeredAddress}
                        onChange={(e) =>
                          setRegForm({ ...regForm, registeredAddress: e.target.value })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-300"
                      />
                    </div>

                    {[
                      ['village', 'Village'],
                      ['postOffice', 'Post Office'],
                      ['policeStation', 'Police Station'],
                      ['city', 'City'],
                      ['district', 'District'],
                      ['state', 'State'],
                      ['pinCode', 'Pin Code'],
                    ].map(([k, lbl]) => (
                      <div key={k}>
                        <label className="font-semibold text-slate-700 block mb-1">{lbl}</label>
                        <input
                          value={regForm[k as keyof typeof regForm] as string}
                          onChange={(e) => setRegForm({ ...regForm, [k]: e.target.value })}
                          className="w-full px-3 py-2 rounded-lg border border-slate-300"
                        />
                      </div>
                    ))}

                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">
                        Registration Date
                      </label>
                      <input
                        type="date"
                        value={regForm.registrationDate}
                        onChange={(e) =>
                          setRegForm({ ...regForm, registrationDate: e.target.value })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-300"
                      />
                    </div>

                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">Expiry Date</label>
                      <input
                        type="date"
                        value={regForm.expiryDate}
                        onChange={(e) => setRegForm({ ...regForm, expiryDate: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300"
                      />
                    </div>

                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">Initial Status</label>
                      <select
                        value={regForm.centreStatus}
                        onChange={(e) =>
                          setRegForm({
                            ...regForm,
                            centreStatus: e.target.value as CentreStatus,
                          })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                      >
                        <option value="ACTIVE">ACTIVE</option>
                        <option value="PENDING">PENDING</option>
                        <option value="SUSPENDED">SUSPENDED</option>
                      </select>
                    </div>
                  </div>

                  {/* Payment Ledger Fields */}
                  <div className="border-t border-slate-200 pt-4 space-y-3">
                    <h3 className="text-sm font-bold text-slate-900">
                      Official Registration Payment Details
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                      {[
                        ['planAmount', 'Plan Amount (INR)'],
                        ['amountInWords', 'Amount In Words'],
                        ['paymentDate', 'Payment Date'],
                        ['paymentBy', 'Payment By'],
                        ['transactionRef', 'Transaction / Ref No'],
                        ['paymentMethod', 'Payment Method'],
                        ['onlineRegNumber', 'Online Reg Number'],
                      ].map(([k, lbl]) => (
                        <div key={k}>
                          <label className="font-semibold text-slate-700 block mb-1">{lbl}</label>
                          <input
                            type={k === 'paymentDate' ? 'date' : 'text'}
                            value={regForm[k as keyof typeof regForm] as string}
                            onChange={(e) => setRegForm({ ...regForm, [k]: e.target.value })}
                            className="w-full px-3 py-2 rounded-lg border border-slate-300"
                          />
                        </div>
                      ))}
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={busyAction}
                    className="px-6 py-3 rounded-xl bg-[#0B1F3A] text-white text-sm font-bold hover:opacity-90 cursor-pointer"
                  >
                    {busyAction ? 'Registering Centre...' : 'Register Study Centre'}
                  </button>
                </>
              )}
            </form>
          )}

          {/* 5. INITIAL GPS VERIFICATION */}
          {activeSection === 'gps_verification' && (
            <div className="space-y-4">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <h2 className="text-base font-bold text-slate-900">
                  Initial Centre GPS Coordinates Verification Queue
                </h2>
                {scopedCentres.filter((c) => c.data.pendingGps || c.data.approvedGps).length ===
                0 ? (
                  <p className="text-xs text-slate-500">
                    No centres have submitted GPS coordinates yet. Directors submit GPS coordinates in Step 2 of their portal.
                  </p>
                ) : (
                  <div className="space-y-5">
                    {scopedCentres
                      .filter((c) => c.data.pendingGps || c.data.approvedGps)
                      .map((c) => (
                        <div key={c.id} className="space-y-3 border-b border-slate-200 pb-5 last:border-b-0">
                          <GpsVerificationPanel
                            mode="admin_review"
                            centreName={c.centreName}
                            centreCode={c.centreCode}
                            gpsStatus={c.gpsStatus}
                            approvedGps={c.data.approvedGps}
                            pendingGps={c.data.pendingGps}
                            radiusMeters={c.gpsRadiusMeters}
                            maxAccuracyMeters={organizations[c.organization_id].config.maxGpsAccuracyMeters}
                            accentColor={organizations[c.organization_id].config.primaryColor}
                          />

                          {c.gpsStatus === 'PENDING_VERIFICATION' &&
                            (isSuperAdmin || isOrgAdmin) && (
                              <div className="flex flex-wrap items-center gap-2 bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs">
                                <input
                                  value={gpsRejectNote}
                                  onChange={(e) => setGpsRejectNote(e.target.value)}
                                  placeholder="Optional reason if rejecting / requesting recapture..."
                                  className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white"
                                />
                                <button
                                  type="button"
                                  disabled={busyAction}
                                  onClick={() => handleGpsDecision(c, true)}
                                  className="inline-flex items-center gap-1 px-3.5 py-2 rounded-lg bg-emerald-700 text-white font-bold cursor-pointer"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" /> Approve Initial GPS
                                </button>
                                <button
                                  type="button"
                                  disabled={busyAction}
                                  onClick={() => handleGpsDecision(c, false)}
                                  className="inline-flex items-center gap-1 px-3.5 py-2 rounded-lg bg-red-700 text-white font-bold cursor-pointer"
                                >
                                  <XCircle className="w-3.5 h-3.5" /> Reject &amp; Request Recapture
                                </button>
                              </div>
                            )}
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 6 & 7. INSPECTION RECORDS & TWO-STAGE PENDING REVIEW */}
          {(activeSection === 'inspection_records' || activeSection === 'pending_review') && (
            <div className="space-y-4">
              {/* Multi-Field Filter Bar */}
              <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    value={inspSearchText}
                    onChange={(e) => setInspSearchText(e.target.value)}
                    placeholder="Search Inspection ID, Centre Code, Name, Director..."
                    className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-300"
                  />
                </div>
                <select
                  value={inspStatusFilter}
                  onChange={(e) => setInspStatusFilter(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-300 bg-white"
                >
                  <option value="all">All Statuses</option>
                  <option value="draft">Draft</option>
                  <option value="submitted">Submitted</option>
                  <option value="admin_reviewed">Admin Reviewed</option>
                  <option value="clarification_required">Clarification Required</option>
                  <option value="approved">Approved</option>
                  <option value="rejected">Rejected</option>
                </select>
                <select
                  value={inspInspectorFilter}
                  onChange={(e) => setInspInspectorFilter(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-300 bg-white"
                >
                  <option value="all">All Inspectors</option>
                  <option value="unassigned">Unassigned Only</option>
                  {inspectorDirectory.map((ins) => (
                    <option key={ins.email} value={ins.email}>
                      {ins.displayName} ({ins.email})
                    </option>
                  ))}
                </select>
                <input
                  type="date"
                  value={inspDateFilter}
                  onChange={(e) => setInspDateFilter(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-300"
                  title="Filter by Submission Date"
                />
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                  <h2 className="text-sm font-bold text-slate-900">
                    {activeSection === 'pending_review'
                      ? 'Two-Stage Review Queue'
                      : 'All Inspection Records'}
                  </h2>
                  <div className="space-y-2 max-h-[70vh] overflow-y-auto">
                    {scopedInspections
                      .filter((i) => {
                        if (
                          activeSection === 'pending_review' &&
                          !['submitted', 'admin_reviewed', 'clarification_required'].includes(
                            i.status
                          )
                        ) {
                          return false;
                        }
                        if (inspStatusFilter !== 'all' && i.status !== inspStatusFilter) {
                          return false;
                        }
                        if (inspInspectorFilter === 'unassigned' && i.assignedInspectorEmail) {
                          return false;
                        }
                        if (
                          inspInspectorFilter !== 'all' &&
                          inspInspectorFilter !== 'unassigned' &&
                          i.assignedInspectorEmail?.toLowerCase() !== inspInspectorFilter
                        ) {
                          return false;
                        }
                        if (inspDateFilter) {
                          const dateStr = (i.submittedAt || i.updatedAt || '').slice(0, 10);
                          if (dateStr !== inspDateFilter) return false;
                        }
                        if (inspSearchText.trim()) {
                          const q = inspSearchText.trim().toLowerCase();
                          const hay = `${i.inspectionId} ${i.centreCode} ${i.centreName} ${i.directorEmail} ${i.reportData.directorProfile.fullName} ${i.assignedInspectorName || ''} ${i.assignedInspectorEmail || ''}`.toLowerCase();
                          if (!hay.includes(q)) return false;
                        }
                        return true;
                      })
                      .map((insp) => (
                        <button
                          key={insp.id}
                          type="button"
                          onClick={() => handleLoadInspectionMedia(insp)}
                          className={`w-full text-left p-3 rounded-xl border transition-colors cursor-pointer text-xs space-y-1 ${
                            selectedInsp?.id === insp.id
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-slate-50 border-slate-200 hover:bg-slate-100 text-slate-800'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold">
                              [{insp.organization_id.toUpperCase()}] {insp.inspectionId}
                            </span>
                            <span className="font-mono font-bold">{insp.overallScore}%</span>
                          </div>
                          <div className="font-semibold">
                            {insp.centreName} ({insp.centreCode})
                          </div>
                          <div className="text-[11px] opacity-80">
                            Status: {insp.status.toUpperCase()} • Director: {insp.directorEmail}
                          </div>
                          <div className="text-[10px] opacity-80 flex flex-wrap gap-2">
                            <span>
                              Inspector:{' '}
                              {insp.assignedInspectorEmail
                                ? `${insp.assignedInspectorName || insp.assignedInspectorEmail}`
                                : 'Unassigned'}
                            </span>
                            {insp.emailDeliveryStatus && (
                              <span>• Email: {insp.emailDeliveryStatus}</span>
                            )}
                          </div>
                        </button>
                      ))}
                    {scopedInspections.length === 0 && (
                      <p className="text-xs text-slate-500 p-4 text-center">
                        No inspection submissions found yet.
                      </p>
                    )}
                  </div>
                </div>

                <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  {!selectedInsp ? (
                    <div className="text-xs text-slate-500 py-16 text-center">
                      Select an inspection on the left to inspect answers, photos, PDF copy, assign an Inspector, or perform Stage 1 / Stage 2 approval actions.
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
                        <div>
                          <div className="text-xs font-bold uppercase text-slate-500">
                            {organizations[selectedInsp.organization_id].fullName}
                          </div>
                          <h3 className="text-base font-bold text-slate-900">
                            {selectedInsp.inspectionId} — {selectedInsp.centreName}
                          </h3>
                          <div className="text-xs text-slate-500">
                            Status: <strong>{selectedInsp.status.toUpperCase()}</strong> • Score:{' '}
                            <strong>{selectedInsp.overallScore}%</strong> • Email:{' '}
                            <strong>{selectedInsp.emailDeliveryStatus || 'NOT_SENT'}</strong>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              onPreviewPdf(
                                organizations[selectedInsp.organization_id],
                                centres.find((c) => c.id === selectedInsp.centreId) || null,
                                selectedInsp,
                                inspMedia,
                                'admin_copy'
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0B1F3A] text-white text-xs font-bold cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" /> Admin PDF Copy
                          </button>
                        </div>
                      </div>

                      {/* GPS & Photos Snapshot */}
                      <div className="grid grid-cols-2 gap-3 text-xs">
                        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                          <div className="font-bold text-slate-700">GPS Geofence Check</div>
                          <div className="font-mono mt-1">
                            {selectedInsp.reportData.gpsLockCheck
                              ? `${selectedInsp.reportData.gpsLockCheck.lat}, ${selectedInsp.reportData.gpsLockCheck.lng} (${selectedInsp.reportData.gpsLockCheck.distanceMeters}m)`
                              : 'Not captured'}
                          </div>
                        </div>
                        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                          <div className="font-bold text-slate-700">Media Captured</div>
                          <div className="mt-1">
                            {inspMedia.filter((m) => m.kind === 'photo').length} Live Photos •{' '}
                            {inspMedia.filter((m) => m.kind === 'signature').length}/4 Signatures
                          </div>
                        </div>
                      </div>

                      {/* Field Inspector Assignment & Physical Audit Status */}
                      {(isSuperAdmin || isOrgAdmin) && (
                        <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-2.5 text-xs">
                          <div className="font-bold text-slate-800">
                            Assign Field Inspector for On-Site Verification
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <select
                              value={assignInspectorEmail}
                              onChange={(e) => setAssignInspectorEmail(e.target.value)}
                              className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white"
                            >
                              <option value="">Unassigned</option>
                              {inspectorDirectory
                                .filter(
                                  (ins) =>
                                    ins.assignedOrgId === 'all' ||
                                    ins.assignedOrgId === selectedInsp.organization_id
                                )
                                .map((ins) => (
                                  <option key={ins.email} value={ins.email}>
                                    {ins.displayName} ({ins.email})
                                  </option>
                                ))}
                            </select>
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={async () => {
                                setBusyAction(true);
                                try {
                                  const match = inspectorDirectory.find(
                                    (i) => i.email === assignInspectorEmail.toLowerCase()
                                  );
                                  const updated = await assignInspectorToInspection({
                                    inspection: selectedInsp,
                                    inspectorEmail: assignInspectorEmail,
                                    inspectorName: match?.displayName || assignInspectorEmail,
                                    actorRole: account.role,
                                  });
                                  setSelectedInsp(updated);
                                  if (assignInspectorEmail) {
                                    await emitNotificationAndEmail({
                                      org: organizations[selectedInsp.organization_id],
                                      recipientEmail: assignInspectorEmail,
                                      recipientRole: 'inspector',
                                      title: `New Field Inspection Assigned: ${selectedInsp.centreCode}`,
                                      message: `You have been assigned physical verification for ${selectedInsp.centreName} (${selectedInsp.inspectionId}). Open the Field Inspector Console on your Android app.`,
                                      actorRole: account.role,
                                    });
                                  }
                                  await writeAuditLog({
                                    organization_id: selectedInsp.organization_id,
                                    actorEmail: account.email,
                                    actorRole: account.role,
                                    action: 'INSPECTOR_ASSIGNED',
                                    targetType: 'inspection',
                                    targetId: selectedInsp.id,
                                    details: `Assigned inspector ${assignInspectorEmail || 'None'} to ${selectedInsp.inspectionId}`,
                                  });
                                  setToast(
                                    assignInspectorEmail
                                      ? `Assigned ${assignInspectorEmail} to ${selectedInsp.inspectionId}.`
                                      : 'Inspector unassigned.'
                                  );
                                  await onRefreshAll();
                                } finally {
                                  setBusyAction(false);
                                }
                              }}
                              className="px-3.5 py-1.5 rounded-lg bg-[#0B1F3A] text-white font-bold hover:bg-[#132d52] cursor-pointer"
                            >
                              Save Assignment
                            </button>
                          </div>

                          {(() => {
                            const linkedPhysical = physicalReports.find(
                              (r) => r.inspectionId === selectedInsp.id
                            );
                            if (!linkedPhysical) return null;
                            return (
                              <div className="mt-2 p-3 rounded-lg bg-white border border-emerald-200 space-y-1">
                                <div className="font-bold text-emerald-900">
                                  Inspector Physical Audit Report ({linkedPhysical.status.toUpperCase()})
                                </div>
                                <div className="text-slate-700">
                                  Inspector: <strong>{linkedPhysical.inspectorName}</strong> •
                                  Recommendation:{' '}
                                  <strong className="uppercase">
                                    {linkedPhysical.recommendation.replace(/_/g, ' ')}
                                  </strong>{' '}
                                  • Live Photos: <strong>{linkedPhysical.photoCount}</strong>
                                </div>
                                {linkedPhysical.findingsSummary && (
                                  <div className="text-slate-600">
                                    Findings: {linkedPhysical.findingsSummary}
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      )}

                      {/* Two-Stage Action Controls */}
                      {!isReviewer && (
                        <div className="border-t border-slate-200 pt-4 space-y-3 text-xs">
                          <h4 className="font-bold text-slate-900">
                            Two-Stage Approval Controls (
                            {isSuperAdmin
                              ? 'Stage 2 Super Admin Authority'
                              : 'Stage 1 Org Admin Review'}
                            )
                          </h4>

                          {!isSuperAdmin && (
                            <div className="flex flex-wrap gap-2">
                              {(
                                [
                                  'RECOMMEND_APPROVAL',
                                  'RECOMMEND_REJECTION',
                                  'CLARIFICATION',
                                ] as const
                              ).map((rec) => (
                                <button
                                  key={rec}
                                  type="button"
                                  onClick={() => setReviewRec(rec)}
                                  className={`px-3 py-1.5 rounded-lg border font-bold cursor-pointer ${
                                    reviewRec === rec
                                      ? 'bg-[#0B1F3A] text-white border-[#0B1F3A]'
                                      : 'bg-white border-slate-300 text-slate-700'
                                  }`}
                                >
                                  {rec.replace(/_/g, ' ')}
                                </button>
                              ))}
                            </div>
                          )}

                          <textarea
                            rows={3}
                            value={reviewRemark}
                            onChange={(e) => setReviewRemark(e.target.value)}
                            placeholder="Enter Stage 1 review remarks / clarification notes / Super Admin decision notes..."
                            className="w-full px-3 py-2 rounded-lg border border-slate-300"
                          />

                          {isOrgAdmin && (
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => handleStage1Action(selectedInsp, 'admin_reviewed')}
                                className="px-4 py-2 rounded-lg bg-emerald-700 text-white font-bold cursor-pointer"
                              >
                                Complete Stage 1 Review (Forward to Super Admin)
                              </button>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() =>
                                  handleStage1Action(selectedInsp, 'clarification_required')
                                }
                                className="px-4 py-2 rounded-lg bg-amber-600 text-white font-bold cursor-pointer"
                              >
                                Request Clarification from Director
                              </button>
                            </div>
                          )}

                          {isSuperAdmin && (
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => handleStage2SuperDecision(selectedInsp, 'APPROVED')}
                                className="px-4 py-2 rounded-lg bg-emerald-700 text-white font-bold cursor-pointer"
                              >
                                FINAL APPROVE
                              </button>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() =>
                                  handleStage2SuperDecision(selectedInsp, 'CLARIFICATION')
                                }
                                className="px-4 py-2 rounded-lg bg-amber-600 text-white font-bold cursor-pointer"
                              >
                                Request Clarification
                              </button>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() =>
                                  handleStage2SuperDecision(selectedInsp, 'RETURNED_TO_ADMIN')
                                }
                                className="px-4 py-2 rounded-lg border border-slate-300 bg-white font-bold cursor-pointer"
                              >
                                Return to Org Admin
                              </button>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => handleStage2SuperDecision(selectedInsp, 'REJECTED')}
                                className="px-4 py-2 rounded-lg bg-red-700 text-white font-bold cursor-pointer"
                              >
                                FINAL REJECT
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 8. PHOTO VERIFICATION & 9. IDENTITY DOCUMENTS */}
          {(activeSection === 'photo_verification' || activeSection === 'identity_documents') && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {activeSection === 'identity_documents'
                      ? 'Private Identity Documents Verification (Restricted)'
                      : 'Live Camera Geo-Tagged Photo Verification'}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {activeSection === 'identity_documents'
                      ? 'Only Org Admins & Super Admins can inspect private Aadhaar/Voter ID live captures.'
                      : 'Verify capture timestamp, camera facing, and GPS coordinates per inspection.'}
                  </p>
                </div>

                <select
                  value={selectedInsp?.id || ''}
                  onChange={(e) => {
                    const found = scopedInspections.find((i) => i.id === e.target.value);
                    if (found) void handleLoadInspectionMedia(found);
                  }}
                  className="px-3 py-2 rounded-lg border border-slate-300 text-xs bg-white"
                >
                  <option value="">Select Inspection...</option>
                  {scopedInspections.map((i) => (
                    <option key={i.id} value={i.id}>
                      [{i.organization_id.toUpperCase()}] {i.inspectionId} — {i.centreName}
                    </option>
                  ))}
                </select>
              </div>

              {activeSection === 'identity_documents' && isReviewer ? (
                <div className="rounded-xl bg-red-50 border border-red-200 p-4 text-xs text-red-900 font-bold">
                  ACCESS DENIED: Reviewers cannot view private Director identity documents.
                </div>
              ) : !selectedInsp ? (
                <p className="text-xs text-slate-500">
                  Choose an inspection above to inspect captured media.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {inspMedia
                    .filter((m) =>
                      activeSection === 'identity_documents'
                        ? m.kind === 'identity_doc'
                        : m.kind === 'photo'
                    )
                    .map((asset) => (
                      <div
                        key={asset.id}
                        className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50 text-xs"
                      >
                        <img
                          src={asset.dataUrl}
                          alt={asset.metadata.label}
                          className="w-full h-48 object-cover bg-slate-200"
                        />
                        <div className="p-3 space-y-1">
                          <div className="font-bold text-slate-900">{asset.metadata.label}</div>
                          {asset.metadata.maskedNumber && (
                            <div className="font-mono text-slate-700">
                              Masked ID: {asset.metadata.maskedNumber}
                            </div>
                          )}
                          <div className="text-slate-500">
                            {new Date(asset.metadata.captureTimestamp).toLocaleString()}
                          </div>
                          {asset.metadata.lat !== undefined && (
                            <div className="font-mono text-[11px] text-slate-600">
                              GPS: {asset.metadata.lat}, {asset.metadata.lng} ({asset.metadata.distanceMeters ?? 0}m)
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  {inspMedia.filter((m) =>
                    activeSection === 'identity_documents'
                      ? m.kind === 'identity_doc'
                      : m.kind === 'photo'
                  ).length === 0 && (
                    <div className="col-span-full text-xs text-slate-500 p-6 text-center border border-dashed border-slate-300 rounded-xl">
                      No assets captured under this category for {selectedInsp.inspectionId}.
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 17. CERTIFICATE MANAGEMENT (SUPER ADMIN ONLY) */}
          {activeSection === 'certificate_management' && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Official Certificate Management (Super Admin Authority)
                </h2>
                <p className="text-xs text-slate-500">
                  Only the Super Administrator can issue official certificates for approved inspections.
                </p>
              </div>

              {!isSuperAdmin ? (
                <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-xs text-amber-950 font-semibold">
                  Restricted: Certificate issuance is locked strictly to Super Admin role.
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs border border-slate-200 rounded-xl p-4 bg-slate-50">
                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">Issue Date</label>
                      <input
                        type="date"
                        value={certForm.issueDate}
                        onChange={(e) => setCertForm({ ...certForm, issueDate: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                      />
                    </div>
                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">Valid Until</label>
                      <input
                        type="date"
                        value={certForm.validUntil}
                        onChange={(e) => setCertForm({ ...certForm, validUntil: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                      />
                    </div>
                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">
                        Authorized Signatory Override
                      </label>
                      <input
                        value={certForm.authorizedSignatory}
                        onChange={(e) =>
                          setCertForm({ ...certForm, authorizedSignatory: e.target.value })
                        }
                        placeholder="Default Org Signatory"
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                      />
                    </div>
                    <div>
                      <label className="font-semibold text-slate-700 block mb-1">
                        Optional Custom Certificate (PDF/JPG &le;370KB)
                      </label>
                      <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white cursor-pointer w-full justify-center font-semibold">
                        <Upload className="w-3.5 h-3.5" />
                        {certForm.uploadedFileName || 'Upload PDF / JPG'}
                        <input
                          type="file"
                          accept=".pdf,image/*"
                          className="hidden"
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            try {
                              const processed = await processAttachmentFile(file);
                              setCertForm((p) => ({
                                ...p,
                                uploadedFileDataUrl: processed.dataUrl,
                                uploadedFileName: processed.fileName,
                              }));
                            } catch (err) {
                              setToast(err instanceof Error ? err.message : 'File too large.');
                            }
                          }}
                        />
                      </label>
                    </div>
                  </div>

                  <div className="space-y-2.5 text-xs">
                    <h3 className="font-bold text-slate-900">Approved Inspections &amp; Certificates</h3>
                    {scopedInspections
                      .filter((i) => i.status === 'approved')
                      .map((insp) => {
                        const existingCert = scopedCerts.find(
                          (c) => c.inspectionId === insp.id || c.centreCode === insp.centreCode
                        );
                        return (
                          <div
                            key={insp.id}
                            className="p-3.5 rounded-xl border border-slate-200 flex flex-wrap items-center justify-between gap-3"
                          >
                            <div>
                              <div className="font-bold text-slate-900">
                                [{insp.organization_id.toUpperCase()}] {insp.centreName} ({insp.centreCode})
                              </div>
                              <div className="text-slate-500">
                                Inspection: {insp.inspectionId} • Score: {insp.overallScore}%
                                {existingCert && (
                                  <span className="ml-2 font-bold text-emerald-700">
                                    • Cert No: {existingCert.certificateNumber}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="flex gap-2">
                              {existingCert ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onDownloadCertificate(
                                      organizations[insp.organization_id],
                                      existingCert
                                    )
                                  }
                                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 text-white font-bold cursor-pointer"
                                >
                                  <Download className="w-3.5 h-3.5" /> Download Certificate
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busyAction}
                                  onClick={() => handleIssueCertificate(insp)}
                                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0B1F3A] text-white font-bold cursor-pointer"
                                >
                                  <Award className="w-3.5 h-3.5" /> Issue Official Certificate
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    {scopedInspections.filter((i) => i.status === 'approved').length === 0 && (
                      <p className="text-slate-500">
                        Approve an inspection in Stage 2 (Pending Review) to issue its official certificate here.
                      </p>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* 18. REPORTS & ANALYTICS */}
          {activeSection === 'reports_analytics' && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Reports &amp; Analytics Export ({analyticsRows.length} Records)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Filter by Organization, District, and Workflow Status. Export to Excel (.xlsx) or CSV.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={analyticsRows.length === 0}
                    onClick={() =>
                      exportReportToExcel(
                        analyticsRows,
                        `${orgScope.toUpperCase()}_Report`,
                        `${orgScope}_Inspection_Analytics_${new Date().toISOString().slice(0, 10)}.xlsx`
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 text-white text-xs font-bold disabled:bg-slate-300 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" /> Export Excel (.xlsx)
                  </button>
                  <button
                    type="button"
                    disabled={analyticsRows.length === 0}
                    onClick={() =>
                      exportReportToCsv(
                        analyticsRows,
                        `${orgScope}_Inspection_Analytics_${new Date().toISOString().slice(0, 10)}.csv`
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-slate-800 text-xs font-bold disabled:opacity-50 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" /> Export CSV
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-3 text-xs">
                <input
                  value={reportFilterDistrict}
                  onChange={(e) => setReportFilterDistrict(e.target.value)}
                  placeholder="Filter by District..."
                  className="px-3 py-2 rounded-lg border border-slate-300"
                />
                <select
                  value={reportFilterStatus}
                  onChange={(e) => setReportFilterStatus(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-300 bg-white"
                >
                  <option value="all">All Statuses</option>
                  <option value="draft">Draft</option>
                  <option value="submitted">Submitted (Stage 1 Pending)</option>
                  <option value="admin_reviewed">Admin Reviewed (Stage 2 Pending)</option>
                  <option value="approved">Approved</option>
                  <option value="rejected">Rejected</option>
                </select>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-100 text-slate-700 text-left">
                      <th className="p-2 border border-slate-200">Org</th>
                      <th className="p-2 border border-slate-200">Inspection ID</th>
                      <th className="p-2 border border-slate-200">Centre</th>
                      <th className="p-2 border border-slate-200">District</th>
                      <th className="p-2 border border-slate-200">Score</th>
                      <th className="p-2 border border-slate-200">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analyticsRows.map((row) => (
                      <tr key={row.Inspection_ID}>
                        <td className="p-2 border border-slate-200 font-bold">{row.Organization}</td>
                        <td className="p-2 border border-slate-200 font-mono">{row.Inspection_ID}</td>
                        <td className="p-2 border border-slate-200">
                          {row.Centre_Name} ({row.Centre_Code})
                        </td>
                        <td className="p-2 border border-slate-200">{row.District}</td>
                        <td className="p-2 border border-slate-200 font-mono">{row.Overall_Score}%</td>
                        <td className="p-2 border border-slate-200 font-bold">{row.Workflow_Status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 19. USER MANAGEMENT (SUPER ADMIN ONLY) */}
          {activeSection === 'user_management' && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  User &amp; Role Management (Super Admin Authority)
                </h2>
                <p className="text-xs text-slate-500">
                  Invite Organization Admins or Reviewers for CBMCE or CBVSD by Google Email. Roles auto-bind immediately on login.
                </p>
              </div>

              {!isSuperAdmin ? (
                <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-xs text-amber-950 font-semibold">
                  Only the Super Administrator can invite staff or modify user privileges.
                </div>
              ) : (
                <>
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!inviteForm.email.trim()) return;
                      setBusyAction(true);
                      try {
                        const centreIds = inviteForm.assignedCentreIdsText
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean);
                        await saveRoleInviteAndSyncAccess({
                          email: inviteForm.email,
                          displayName: inviteForm.displayName,
                          role: inviteForm.role,
                          assignedOrgId: inviteForm.assignedOrgId,
                          assignedCentreIds: centreIds.length > 0 ? centreIds : undefined,
                          designation: inviteForm.designation,
                          active: true,
                        });
                        await writeAuditLog({
                          organization_id: inviteForm.assignedOrgId,
                          actorEmail: account.email,
                          actorRole: account.role,
                          action: 'USER_ROLE_INVITED',
                          targetType: 'role_invite',
                          targetId: inviteForm.email,
                          details: `Assigned ${inviteForm.role} (${inviteForm.assignedOrgId}) to ${inviteForm.email}`,
                        });
                        setToast(`Saved role invite for ${inviteForm.email}.`);
                        setInviteForm({
                          ...inviteForm,
                          email: '',
                          displayName: '',
                          assignedCentreIdsText: '',
                        });
                        await onRefreshAll();
                      } finally {
                        setBusyAction(false);
                      }
                    }}
                    className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl p-4"
                  >
                    <input
                      required
                      type="email"
                      value={inviteForm.email}
                      onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })}
                      placeholder="Staff / Inspector Email *"
                      className="lg:col-span-2 px-3 py-2 rounded-lg border border-slate-300 bg-white"
                    />
                    <input
                      value={inviteForm.displayName}
                      onChange={(e) =>
                        setInviteForm({ ...inviteForm, displayName: e.target.value })
                      }
                      placeholder="Full Name"
                      className="px-3 py-2 rounded-lg border border-slate-300 bg-white"
                    />
                    <select
                      value={inviteForm.role}
                      onChange={(e) =>
                        setInviteForm({ ...inviteForm, role: e.target.value as UserRole })
                      }
                      className="px-3 py-2 rounded-lg border border-slate-300 bg-white"
                    >
                      <option value="inspector">Field Inspector</option>
                      <option value="org_admin">Org Admin</option>
                      <option value="reviewer">Reviewer</option>
                      <option value="director">Centre Director</option>
                      <option value="super_admin">Super Admin</option>
                    </select>
                    <select
                      value={inviteForm.assignedOrgId}
                      onChange={(e) =>
                        setInviteForm({
                          ...inviteForm,
                          assignedOrgId: e.target.value as 'all' | OrganizationId,
                        })
                      }
                      className="px-3 py-2 rounded-lg border border-slate-300 bg-white"
                    >
                      <option value="cbmce">CBMCE Only</option>
                      <option value="cbvsd">CBVSD Only</option>
                      <option value="all">Both Organizations (All)</option>
                    </select>
                    <button
                      type="submit"
                      disabled={busyAction}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#0B1F3A] text-white font-bold cursor-pointer"
                    >
                      <UserPlus className="w-3.5 h-3.5" /> Assign Role
                    </button>
                    {inviteForm.role === 'inspector' && (
                      <input
                        value={inviteForm.assignedCentreIdsText}
                        onChange={(e) =>
                          setInviteForm({ ...inviteForm, assignedCentreIdsText: e.target.value })
                        }
                        placeholder="Optional comma-separated Centre Doc IDs for Inspector scope"
                        className="sm:col-span-2 lg:col-span-6 px-3 py-2 rounded-lg border border-slate-300 bg-white"
                      />
                    )}
                  </form>

                  <div className="space-y-3 text-xs">
                    <h3 className="font-bold text-slate-900">Configured Staff Invites ({invitesList.length})</h3>
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse">
                        <thead>
                          <tr className="bg-slate-100 text-left">
                            <th className="p-2 border border-slate-200">Email</th>
                            <th className="p-2 border border-slate-200">Name</th>
                            <th className="p-2 border border-slate-200">Role</th>
                            <th className="p-2 border border-slate-200">Organization</th>
                            <th className="p-2 border border-slate-200">Active</th>
                          </tr>
                        </thead>
                        <tbody>
                          {invitesList.map((inv) => (
                            <tr key={inv.id}>
                              <td className="p-2 border border-slate-200 font-mono">{inv.email}</td>
                              <td className="p-2 border border-slate-200">{inv.displayName}</td>
                              <td className="p-2 border border-slate-200 font-bold uppercase">
                                {inv.role}
                              </td>
                              <td className="p-2 border border-slate-200 uppercase">
                                {inv.assignedOrgId}
                              </td>
                              <td className="p-2 border border-slate-200">
                                {inv.active ? 'Active' : 'Disabled'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <h3 className="font-bold text-slate-900 pt-2">
                      Authenticated Users ({usersList.length})
                    </h3>
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse">
                        <thead>
                          <tr className="bg-slate-100 text-left">
                            <th className="p-2 border border-slate-200">Email</th>
                            <th className="p-2 border border-slate-200">Role</th>
                            <th className="p-2 border border-slate-200">Org Scope</th>
                            <th className="p-2 border border-slate-200">Platform / App Version</th>
                            <th className="p-2 border border-slate-200">Last Login</th>
                            <th className="p-2 border border-slate-200">Status &amp; Toggle</th>
                          </tr>
                        </thead>
                        <tbody>
                          {usersList.map((u) => (
                            <tr key={u.uid}>
                              <td className="p-2 border border-slate-200 font-mono">{u.email}</td>
                              <td className="p-2 border border-slate-200 font-bold uppercase">
                                {u.role}
                              </td>
                              <td className="p-2 border border-slate-200 uppercase">
                                {u.assignedOrgId}
                              </td>
                              <td className="p-2 border border-slate-200 font-mono text-[11px]">
                                {u.platform || 'web'} {u.appVersion ? `v${u.appVersion}` : ''}
                              </td>
                              <td className="p-2 border border-slate-200 text-[11px]">
                                {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : '—'}
                              </td>
                              <td className="p-2 border border-slate-200">
                                {u.email !== account.email && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      await toggleUserAccountStatus(u.uid, { active: !u.active });
                                      await onRefreshAll();
                                    }}
                                    className={`px-2.5 py-1 rounded font-bold cursor-pointer ${
                                      u.active
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : 'bg-red-100 text-red-800'
                                    }`}
                                  >
                                    {u.active ? 'Active (Click to Disable)' : 'Disabled (Activate)'}
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* 20. AUDIT LOGS */}
          {activeSection === 'audit_logs' && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Immutable Compliance Audit Logs ({auditLogs.length})
                </h2>
                <p className="text-xs text-slate-500">
                  Tamper-resistant timestamped record of all centre registrations, GPS approvals, submissions, and Super Admin decisions.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-100 text-slate-700 text-left">
                      <th className="p-2 border border-slate-200">Timestamp</th>
                      <th className="p-2 border border-slate-200">Org</th>
                      <th className="p-2 border border-slate-200">Actor</th>
                      <th className="p-2 border border-slate-200">Action</th>
                      <th className="p-2 border border-slate-200">Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditLogs
                      .filter((l) =>
                        orgScope === 'all' ? true : l.organization_id === orgScope || l.organization_id === 'all'
                      )
                      .map((log) => (
                        <tr key={log.id}>
                          <td className="p-2 border border-slate-200 font-mono text-[11px] whitespace-nowrap">
                            {new Date(log.createdAt).toLocaleString()}
                          </td>
                          <td className="p-2 border border-slate-200 font-bold uppercase">
                            {log.organization_id}
                          </td>
                          <td className="p-2 border border-slate-200">
                            {log.actorEmail} ({log.actorRole})
                          </td>
                          <td className="p-2 border border-slate-200 font-bold">{log.action}</td>
                          <td className="p-2 border border-slate-200">{log.details}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 21. FIREBASE DIAGNOSTICS (ADMIN ONLY) */}
          {activeSection === 'firebase_diagnostics' && (
            <AdminFirebaseDiagnosticsPanel
              account={account}
              orgScope={orgScope}
              centres={scopedCentres}
              inspections={scopedInspections}
              onRefreshWorkspace={onRefreshAll}
            />
          )}

          {/* 22. EMAIL DELIVERY & OUTBOX */}
          {activeSection === 'email_delivery' && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                    <Mail className="w-4 h-4 text-[#0B1F3A]" />
                    Automatic PDF &amp; Email Delivery Outbox ({emailOutboxJobs.length})
                  </h2>
                  <p className="text-xs text-slate-500">
                    Tracks idempotent PDF generation and email delivery attempts (`EMAIL_PENDING` → `EMAIL_SENT` / `EMAIL_FAILED`).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadExtendedOps()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-bold cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Refresh Outbox
                </button>
              </div>

              {(emailProviderStatus || true) && (
                <div
                  className={`rounded-xl border p-3.5 text-xs flex flex-wrap items-center justify-between gap-3 ${
                    emailProviderStatus?.configured || workspaceConnected
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                      : 'bg-blue-50 border-blue-200 text-blue-950'
                  }`}
                >
                  {emailProviderStatus?.configured ? (
                    <span>
                      Active Email Transport:{' '}
                      <strong className="uppercase">{emailProviderStatus.provider}</strong> (
                      {emailProviderStatus.senderFrom})
                    </span>
                  ) : workspaceConnected ? (
                    <span>
                      <strong>Gmail &amp; Google Drive Connected:</strong> Automated PDF emails send directly via your verified Google account ({account.email}) with Drive backup active.
                    </span>
                  ) : (
                    <>
                      <span>
                        <strong>Gmail Ready (No API Keys Needed):</strong> Connect your Google account permission for this session so outbox emails and PDF attachments send directly via Gmail.
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await reconnectGoogleWorkspace();
                          setToast(
                            res.ok
                              ? 'Google Drive & Gmail connected for this session.'
                              : res.error || 'Could not connect Google Drive & Gmail.'
                          );
                        }}
                        className="px-3.5 py-1.5 rounded-lg bg-[#0B1F3A] text-white font-bold hover:bg-[#132d52] cursor-pointer shrink-0"
                      >
                        Connect Google Drive &amp; Gmail
                      </button>
                    </>
                  )}
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-100 text-slate-700 text-left">
                      <th className="p-2 border border-slate-200">Updated</th>
                      <th className="p-2 border border-slate-200">Org / Inspection</th>
                      <th className="p-2 border border-slate-200">Recipients</th>
                      <th className="p-2 border border-slate-200">PDF Status</th>
                      <th className="p-2 border border-slate-200">Email Status</th>
                      <th className="p-2 border border-slate-200">Provider / Error</th>
                      <th className="p-2 border border-slate-200">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {emailOutboxJobs
                      .filter((j) => orgScope === 'all' || j.organization_id === orgScope)
                      .map((job) => (
                        <tr key={job.id}>
                          <td className="p-2 border border-slate-200 font-mono text-[11px] whitespace-nowrap">
                            {new Date(job.updatedAt).toLocaleString()}
                          </td>
                          <td className="p-2 border border-slate-200">
                            <div className="font-bold">
                              [{job.organization_id.toUpperCase()}] {job.inspectionDisplayId}
                            </div>
                            <div className="text-slate-500">
                              {job.centreName} ({job.centreCode})
                            </div>
                          </td>
                          <td className="p-2 border border-slate-200 font-mono text-[11px]">
                            {job.recipients.join(', ')}
                          </td>
                          <td className="p-2 border border-slate-200 font-semibold">
                            {job.pdfStatus}
                          </td>
                          <td className="p-2 border border-slate-200 font-bold">
                            <span
                              className={`px-2 py-0.5 rounded ${
                                job.emailStatus === 'EMAIL_SENT'
                                  ? 'bg-emerald-100 text-emerald-900'
                                  : job.emailStatus === 'EMAIL_FAILED'
                                  ? 'bg-red-100 text-red-900'
                                  : 'bg-amber-100 text-amber-900'
                              }`}
                            >
                              {job.emailStatus}
                            </span>
                          </td>
                          <td className="p-2 border border-slate-200 text-[11px]">
                            <div>
                              Provider: <strong>{job.provider || 'none'}</strong> (Attempts:{' '}
                              {job.attempts})
                            </div>
                            {job.providerMessageId && (
                              <div className="font-mono text-emerald-800">
                                ID: {job.providerMessageId}
                              </div>
                            )}
                            {job.lastError && (
                              <div className="text-red-700">{job.lastError}</div>
                            )}
                          </td>
                          <td className="p-2 border border-slate-200">
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={() => setPendingResendJob(job)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#0B1F3A] text-white font-bold cursor-pointer"
                            >
                              <Send className="w-3 h-3" /> Resend
                            </button>
                          </td>
                        </tr>
                      ))}
                    {emailOutboxJobs.length === 0 && (
                      <tr>
                        <td colSpan={7} className="p-5 text-center text-slate-500">
                          No email outbox records logged yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 23. MOBILE APP & APK MANAGEMENT */}
          {activeSection === 'mobile_app' && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
              <div className="border-b border-slate-100 pb-3">
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-[#0B1F3A]" />
                  Android APK Release Config &amp; Mobile User Fleet
                </h2>
                <p className="text-xs text-slate-500">
                  Manage the unified Director &amp; Inspector Android APK (`com.cbmce.cbvsd.inspection`), publish release notes, and monitor connected mobile devices.
                </p>
              </div>

              {isSuperAdmin && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-xl p-4">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Current APK Version Name
                    </label>
                    <input
                      value={appReleaseForm.currentVersionName}
                      onChange={(e) =>
                        setAppReleaseForm((p) => ({ ...p, currentVersionName: e.target.value }))
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Current Version Code (Integer)
                    </label>
                    <input
                      type="number"
                      value={appReleaseForm.currentVersionCode}
                      onChange={(e) =>
                        setAppReleaseForm((p) => ({
                          ...p,
                          currentVersionCode: Number(e.target.value || 100),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Min Supported Version Code
                    </label>
                    <input
                      type="number"
                      value={appReleaseForm.minSupportedVersionCode}
                      onChange={(e) =>
                        setAppReleaseForm((p) => ({
                          ...p,
                          minSupportedVersionCode: Number(e.target.value || 100),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-700 mb-1">
                      Signed APK Download URL (or upload .apk below)
                    </label>
                    <input
                      value={appReleaseForm.apkDownloadUrl}
                      onChange={(e) =>
                        setAppReleaseForm((p) => ({ ...p, apkDownloadUrl: e.target.value }))
                      }
                      placeholder="https://firebasestorage.googleapis.com/..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Upload Built APK (&le;150MB)
                    </label>
                    <label className="inline-flex items-center justify-center gap-1.5 w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-bold cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      {apkUploading ? 'Uploading APK...' : 'Select .apk File'}
                      <input
                        type="file"
                        accept=".apk,application/vnd.android.package-archive"
                        className="hidden"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          setApkUploading(true);
                          try {
                            const res = await uploadApkBinaryToStorage(
                              f,
                              appReleaseForm.currentVersionName
                            );
                            setAppReleaseForm((p) => ({ ...p, apkDownloadUrl: res.downloadUrl }));
                            setToast('APK uploaded to Firebase Storage.');
                          } catch (err) {
                            setToast(
                              err instanceof Error ? err.message : 'APK upload failed.'
                            );
                          } finally {
                            setApkUploading(false);
                          }
                        }}
                      />
                    </label>
                  </div>
                  <div className="sm:col-span-2 lg:col-span-3">
                    <label className="block font-semibold text-slate-700 mb-1">
                      Release Notes
                    </label>
                    <textarea
                      rows={2}
                      value={appReleaseForm.releaseNotes}
                      onChange={(e) =>
                        setAppReleaseForm((p) => ({ ...p, releaseNotes: e.target.value }))
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                    />
                  </div>
                  <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap items-center justify-between gap-3">
                    <label className="inline-flex items-center gap-2 font-semibold text-slate-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={appReleaseForm.forceUpdate}
                        onChange={(e) =>
                          setAppReleaseForm((p) => ({ ...p, forceUpdate: e.target.checked }))
                        }
                      />
                      Require Force Update when APK Version Code is below minimum
                    </label>
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={async () => {
                        setBusyAction(true);
                        try {
                          await saveAppReleaseConfig(appReleaseForm, account.email);
                          await writeAuditLog({
                            organization_id: 'all',
                            actorEmail: account.email,
                            actorRole: account.role,
                            action: 'MOBILE_APK_CONFIG_UPDATED',
                            targetType: 'app_config',
                            targetId: 'mobile_apk',
                            details: `Published APK config v${appReleaseForm.currentVersionName} (${appReleaseForm.currentVersionCode})`,
                          });
                          setToast(
                            `Saved mobile APK release v${appReleaseForm.currentVersionName}.`
                          );
                        } finally {
                          setBusyAction(false);
                        }
                      }}
                      className="px-4 py-2 rounded-lg bg-[#0B1F3A] text-white font-bold cursor-pointer"
                    >
                      Save Mobile Release Config
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2 text-xs">
                <h3 className="font-bold text-slate-900">
                  Registered Director &amp; Inspector Devices
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse">
                    <thead>
                      <tr className="bg-slate-100 text-left">
                        <th className="p-2 border border-slate-200">User</th>
                        <th className="p-2 border border-slate-200">Role</th>
                        <th className="p-2 border border-slate-200">Platform</th>
                        <th className="p-2 border border-slate-200">Version</th>
                        <th className="p-2 border border-slate-200">FCM Push</th>
                        <th className="p-2 border border-slate-200">Last Login</th>
                      </tr>
                    </thead>
                    <tbody>
                      {usersList.map((u) => (
                        <tr key={u.uid}>
                          <td className="p-2 border border-slate-200 font-mono">{u.email}</td>
                          <td className="p-2 border border-slate-200 font-bold uppercase">
                            {u.role}
                          </td>
                          <td className="p-2 border border-slate-200 uppercase">
                            {u.platform || 'web'}
                          </td>
                          <td className="p-2 border border-slate-200 font-mono">
                            {u.appVersion || '—'}
                          </td>
                          <td className="p-2 border border-slate-200">
                            {u.fcmToken ? 'Registered' : 'Not registered'}
                          </td>
                          <td className="p-2 border border-slate-200">
                            {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {pendingResendJob && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-5 space-y-4 shadow-xl">
            <div className="space-y-1">
              <h3 className="text-base font-bold text-[#0B1F3A]">
                Confirm Sending Inspection PDF Email
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Send official inspection PDF (<strong>{pendingResendJob.pdfFileName}</strong>) for{' '}
                <strong>{pendingResendJob.centreName}</strong> ({pendingResendJob.inspectionDisplayId}) to{' '}
                <strong>{pendingResendJob.recipients.join(', ')}</strong>?
              </p>
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={busyAction}
                onClick={() => setPendingResendJob(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={async () => {
                  const job = pendingResendJob;
                  setPendingResendJob(null);
                  setBusyAction(true);
                  try {
                    if (!emailProviderStatus?.configured && !hasWorkspaceAccessToken()) {
                      const authRes = await reconnectGoogleWorkspace();
                      if (!authRes.ok) {
                        setToast(authRes.error || 'Gmail authorization required before sending.');
                        return;
                      }
                    }
                    let pdfBlob: Blob | undefined;
                    const matchedInsp = inspections.find((i) => i.id === job.inspectionId);
                    if (matchedInsp && onBuildPdfBlob) {
                      const media = await fetchMediaForInspection(matchedInsp.id, account);
                      const built = await onBuildPdfBlob(
                        organizations[matchedInsp.organization_id],
                        centres.find((c) => c.id === matchedInsp.centreId) || null,
                        matchedInsp,
                        media
                      );
                      pdfBlob = built.blob;
                    }
                    const updated = await resendEmailOutboxJob({
                      job,
                      org: organizations[job.organization_id],
                      pdfBlob,
                    });
                    await loadExtendedOps();
                    setToast(
                      updated.emailStatus === 'EMAIL_SENT'
                        ? `Email successfully delivered for ${job.inspectionDisplayId}.`
                        : `Resend failed: ${updated.lastError}`
                    );
                  } finally {
                    setBusyAction(false);
                  }
                }}
                className="px-4 py-2 rounded-xl bg-[#0B1F3A] text-white text-xs font-bold hover:bg-[#132d52] cursor-pointer"
              >
                Confirm &amp; Send Email
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
