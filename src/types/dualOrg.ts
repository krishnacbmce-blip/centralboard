export type OrganizationId = 'cbmce' | 'cbvsd';

export type UserRole = 'super_admin' | 'org_admin' | 'inspector' | 'reviewer' | 'director';

export type CentreStatus = 'ACTIVE' | 'PENDING' | 'SUSPENDED' | 'EXPIRED';

export type GpsVerificationStatus =
  | 'NOT_SUBMITTED'
  | 'PENDING_VERIFICATION'
  | 'APPROVED'
  | 'REJECTED';

export type InspectionWorkflowStatus =
  | 'draft'
  | 'submitted'
  | 'clarification_required'
  | 'admin_reviewed'
  | 'approved'
  | 'rejected';

export type RatingValue = 'Excellent' | 'Good' | 'Average' | 'Poor' | 'Not Available' | '';

export type DynamicFieldType =
  | 'text'
  | 'number'
  | 'yes_no'
  | 'dropdown'
  | 'date'
  | 'remarks'
  | 'conditional_photo';

export interface UserAccount {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  assignedOrgId: 'all' | OrganizationId;
  assignedCentreIds?: string[];
  designation?: string;
  active: boolean;
  fcmToken?: string;
  appVersion?: string;
  platform?: 'web' | 'android';
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TermsClause {
  id: string;
  order: number;
  title: string;
  text: string;
  mandatory: boolean;
  enabled: boolean;
}

export interface TermsConfig {
  version: string;
  effectiveDate: string;
  publishedAt: string;
  clauses: TermsClause[];
}

export interface PhotoRequirementRule {
  id: string;
  key: string;
  name: string;
  description: string;
  instructions: string;
  mandatory: boolean;
  minCount: number;
  maxCount: number;
  section: 'CENTRE' | 'OFFICE' | 'COMPUTER LAB' | 'DIRECTOR' | 'EQUIPMENT' | 'LABS';
  conditionalOnKey?: string;
  conditionalOnValue?: string;
  displayOrder: number;
  active: boolean;
}

export interface EquipmentSubField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'dropdown';
  options?: string[];
}

export interface EquipmentFieldConfig {
  id: string;
  key: string;
  label: string;
  type: DynamicFieldType;
  required: boolean;
  options?: string[];
  yesSubFields?: EquipmentSubField[];
  requiresPhotoOnYes?: boolean;
  noReasonRequired?: boolean;
  order: number;
  active: boolean;
}

export interface LabTemplateConfig {
  id: string;
  labName: string;
  associatedCourse: string;
  description: string;
  requiredEquipment: string;
  minEquipmentQuantity: number;
  minSeatingCapacity: number;
  checklist: string[];
  photoRequired: boolean;
  mandatory: boolean;
  active: boolean;
}

export interface DocumentRequirementConfig {
  id: string;
  key: string;
  name: string;
  mandatory: boolean;
  requireFrontAndBack: boolean;
  maskIdInGeneralPdf: boolean;
  retentionDays: number;
  verificationRule: string;
  active: boolean;
}

export interface DynamicFormField {
  id: string;
  section: string;
  key: string;
  label: string;
  description: string;
  type: DynamicFieldType;
  required: boolean;
  options?: string[];
  conditionalFieldKey?: string;
  conditionalValue?: string;
  photoPrompt?: string;
  visible: boolean;
  order: number;
}

export interface DraftRetentionSettings {
  retentionDays: number;
  expiryWarningDays: number;
  reminderFrequencyDays: number;
  autoDeleteExpiredDrafts: boolean;
  allowExtension: boolean;
  maxExtensionDays: number;
}

export interface OrganizationBrandingConfig {
  fullName: string;
  shortName: string;
  logoUrl: string;
  website: string;
  email: string;
  contactNumber: string;
  officialAddress: string;
  headerBranding: string;
  footerBranding: string;
  primaryColor: string;
  accentColor: string;
  pdfTheme: {
    primaryHex: string;
    accentHex: string;
    headerTitle: string;
    footerConfidentialNote: string;
  };
  certificateTheme: {
    borderColorHex: string;
    titleText: string;
    subtitleText: string;
    authorizedSignatoryTitle: string;
    authorizedSignatoryName: string;
    sealText: string;
  };
  emailTemplate: {
    senderName: string;
    subjectPrefix: string;
    signatureLine: string;
  };
  inspectionReportHeader: string;
  docNumberFormat: {
    inspectionPrefix: string;
    certificatePrefix: string;
  };
  defaultGpsRadiusMeters: number;
  maxGpsAccuracyMeters: number;
  formVersion: number;
  terms: TermsConfig;
  photoRequirements: PhotoRequirementRule[];
  equipmentFields: EquipmentFieldConfig[];
  labConfigs: LabTemplateConfig[];
  documentRequirements: DocumentRequirementConfig[];
  customFormFields: DynamicFormField[];
  draftRetention: DraftRetentionSettings;
}

export interface OrganizationConfig {
  id: OrganizationId;
  organization_id: OrganizationId;
  fullName: string;
  shortName: string;
  logoUrl: string;
  website: string;
  orgAccessEmails?: string[];
  config: OrganizationBrandingConfig;
  updatedAt: string;
}

export interface GpsCoordinateRecord {
  lat: number;
  lng: number;
  accuracy: number;
  capturedAt: string;
  capturedByEmail: string;
  suspiciousFlags?: string[];
  adminNote?: string;
  reviewedBy?: string;
  reviewedAt?: string;
}

export interface CentrePaymentDetails {
  plan: string;
  planAmount: string;
  amountInWords: string;
  paymentDate: string;
  paymentBy: string;
  transactionRef: string;
  paymentMethod: string;
  onlineRegNumber: string;
  tcCode: string;
  registrationDate: string;
  receivedPayment: string;
  registeredPlan: string;
}

export interface CentreDetailsPayload {
  registrationNumber: string;
  affiliationPlan: string;
  establishmentYear: string;
  directorName: string;
  mobileNumber: string;
  whatsappNumber: string;
  registeredAddress: string;
  village: string;
  postOffice: string;
  policeStation: string;
  city: string;
  district: string;
  state: string;
  pinCode: string;
  registrationDate: string;
  expiryDate: string;
  paymentDetails: CentrePaymentDetails;
  pendingGps: GpsCoordinateRecord | null;
  approvedGps: GpsCoordinateRecord | null;
}

export interface CentreRecord {
  id: string;
  organization_id: OrganizationId;
  centreCode: string;
  tempRegNumber: string;
  centreName: string;
  directorEmail: string;
  centreStatus: CentreStatus;
  gpsStatus: GpsVerificationStatus;
  gpsRadiusMeters: number;
  orgAccessEmails?: string[];
  data: CentreDetailsPayload;
  createdAt: string;
  updatedAt: string;
}

export interface DirectorProfileData {
  fullName: string;
  email: string;
  gender: string;
  maritalStatus: string;
  qualification: string;
  experience: string;
  dateOfBirth: string;
  mobile: string;
  whatsapp: string;
  residentialAddress: string;
  designation: string;
  aadhaarMasked: string;
  voterIdMasked: string;
  identityConsentAccepted: boolean;
}

export interface FacultyEmployeeRow {
  id: string;
  serialNo: number;
  employeeName: string;
  qualification: string;
  emailId: string;
  loginIdRequired: boolean;
  customValues: Record<string, string>;
}

export interface EquipmentResponseEntry {
  key: string;
  label: string;
  value: string;
  subValues: Record<string, string>;
  remarks: string;
}

export interface LabResponseEntry {
  labId: string;
  labName: string;
  associatedCourse: string;
  available: boolean;
  unavailableReason: string;
  roomArea: string;
  equipmentQuantity: string;
  workingEquipment: string;
  nonWorkingEquipment: string;
  seatingCapacity: string;
  practicalClassAvailable: boolean;
  labCondition: RatingValue;
  checklistChecked: Record<string, boolean>;
  remarks: string;
}

export interface InspectionSectionRating {
  code: string;
  title: string;
  rating: RatingValue;
  remarks: string;
}

export interface SignatureRecordMeta {
  fullSignatureConfirmed: boolean;
  shortSignature1Confirmed: boolean;
  shortSignature2Confirmed: boolean;
  finalDeclarationConfirmed: boolean;
  finalDeclarationText: string;
  signedByName: string;
  signedAt: string;
}

export interface InspectionReportPayload {
  lastCompletedStep: number;
  termsAcceptedVersion: string;
  termsAcceptedAt: string;
  gpsLockCheck: {
    lat: number;
    lng: number;
    accuracy: number;
    distanceMeters: number;
    withinRadius: boolean;
    checkedAt: string;
    suspiciousFlags: string[];
  } | null;
  directorProfile: DirectorProfileData;
  infrastructureBaseline: {
    establishmentYear: string;
    numberOfMachines: string;
    workingComputers: string;
    nonWorkingComputers: string;
    cctvAvailable: 'Yes' | 'No' | '';
    powerBackupAvailable: 'Yes' | 'No' | '';
    broadbandAvailable: 'Yes' | 'No' | '';
    bigScreenTv: 'Yes' | 'No' | '';
    projector: 'Yes' | 'No' | '';
    receptionRooms: string;
    studentSeatingCapacity: string;
    numberOfRooms: string;
  };
  equipmentResponses: Record<string, EquipmentResponseEntry>;
  labResponses: Record<string, LabResponseEntry>;
  academicInfo: {
    totalRegisteredStudents: string;
    totalActiveStudents: string;
    currentBatches: string;
    monthlyNewAdmissions: string;
    admissionTarget: string;
  };
  financialInfo: {
    monthlyIncomeInr: string;
    monthlyExpensesInr: string;
    pendingFeesInr: string;
    paymentCorrectionRequested: boolean;
    paymentCorrectionNote: string;
  };
  facultyList: FacultyEmployeeRow[];
  customFieldValues: Record<string, string>;
  sectionRatings: InspectionSectionRating[];
  developmentPlan: {
    positiveObservations: string;
    majorProblems: string;
    developmentSuggestions: string;
    currentChallenges: string;
    supportRequired: string;
    immediateAction: string;
    target30Days: string;
    target60Days: string;
    target90Days: string;
  };
  signatures: SignatureRecordMeta;
  adminReview: {
    recommendation: 'PENDING' | 'RECOMMEND_APPROVAL' | 'RECOMMEND_REJECTION' | 'CLARIFICATION';
    internalRemarks: string;
    clarificationMessage: string;
    reviewedBy: string;
    reviewedAt: string;
  };
  superAdminDecision: {
    decision: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CLARIFICATION' | 'RETURNED_TO_ADMIN';
    remarks: string;
    decidedBy: string;
    decidedAt: string;
  };
  certificateId?: string;
}

export interface InspectionSubmission {
  id: string;
  inspectionId: string;
  organization_id: OrganizationId;
  centreId: string;
  centreCode: string;
  centreName: string;
  ownerUid: string;
  directorEmail: string;
  status: InspectionWorkflowStatus;
  formVersion: number;
  overallScore: number;
  syncStatus: 'local' | 'syncing' | 'cloud' | 'sync_error';
  syncErrorMessage?: string;
  lastSyncedAt?: string;
  assignedInspectorEmail?: string;
  assignedInspectorName?: string;
  inspectorStatus?: 'UNASSIGNED' | 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED';
  emailDeliveryStatus?: 'NOT_SENT' | 'EMAIL_PENDING' | 'EMAIL_SENT' | 'EMAIL_FAILED' | 'RETRYING';
  orgAccessEmails?: string[];
  reportData: InspectionReportPayload;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
}

export interface PhysicalChecklistItem {
  key: string;
  label: string;
  verification: 'verified' | 'not_verified' | 'na';
  remarks: string;
}

export interface PhysicalInspectionReport {
  id: string;
  inspectionId: string;
  organization_id: OrganizationId;
  centreId: string;
  centreCode: string;
  centreName: string;
  inspectorUid: string;
  inspectorEmail: string;
  inspectorName: string;
  status: 'draft' | 'submitted';
  gpsVerification: {
    lat: number;
    lng: number;
    accuracy: number;
    distanceMeters: number;
    withinRadius: boolean;
    checkedAt: string;
    suspiciousFlags: string[];
  } | null;
  checklistItems: PhysicalChecklistItem[];
  findingsSummary: string;
  recommendation: 'RECOMMEND_APPROVAL' | 'RECOMMEND_REJECTION' | 'FOLLOW_UP_REQUIRED';
  inspectorSignatureDataUrl: string;
  photoCount: number;
  orgAccessEmails?: string[];
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type EmailLifecycleStatus =
  | 'EMAIL_PENDING'
  | 'EMAIL_SENT'
  | 'EMAIL_FAILED'
  | 'RETRYING';

export interface EmailDeliveryJob {
  id: string;
  idempotencyKey: string;
  inspectionId: string;
  inspectionDisplayId: string;
  organization_id: OrganizationId;
  centreId: string;
  centreCode: string;
  centreName: string;
  directorEmail: string;
  recipients: string[];
  subject: string;
  pdfStatus: 'PENDING' | 'PDF_GENERATED' | 'FAILED';
  pdfFileName: string;
  pdfStoragePath?: string;
  pdfDownloadUrl?: string;
  emailStatus: EmailLifecycleStatus;
  attempts: number;
  provider?: 'gmail' | 'resend' | 'sendgrid' | 'smtp' | 'none';
  providerMessageId?: string;
  lastError?: string;
  orgAccessEmails?: string[];
  createdAt: string;
  updatedAt: string;
  sentAt?: string | null;
}

export interface AppReleaseConfig {
  id: 'mobile_apk';
  currentVersionName: string;
  currentVersionCode: number;
  minSupportedVersionCode: number;
  apkDownloadUrl: string;
  releaseNotes: string;
  forceUpdate: boolean;
  updatedAt: string;
  updatedBy: string;
}

export interface InspectionMediaAsset {
  id: string;
  inspectionId: string;
  organization_id: OrganizationId;
  ownerUid: string;
  directorEmail: string;
  kind: 'photo' | 'signature' | 'identity_doc';
  categoryKey: string;
  isSensitive: boolean;
  dataUrl: string;
  storagePath?: string;
  downloadUrl?: string;
  metadata: {
    label: string;
    section?: string;
    captureTimestamp: string;
    lat?: number;
    lng?: number;
    accuracy?: number;
    distanceMeters?: number;
    withinRadius?: boolean;
    cameraFacing?: 'environment' | 'user';
    maskedNumber?: string;
    consentAccepted?: boolean;
    verificationStatus?: 'PENDING' | 'VERIFIED' | 'FLAGGED';
    driveFileId?: string;
    driveWebViewLink?: string;
  };
  orgAccessEmails?: string[];
  createdAt: string;
}

export interface InspectionReportRecord {
  id: string;
  inspectionId: string;
  organization_id: OrganizationId;
  centreId: string;
  centreCode: string;
  ownerUid: string;
  directorEmail: string;
  fileName: string;
  copyMode: 'director_copy' | 'admin_copy';
  storagePath?: string;
  downloadUrl?: string;
  generatedAt: string;
  orgAccessEmails?: string[];
  createdAt: string;
}

export interface GpsVerificationEvent {
  id: string;
  organization_id: OrganizationId;
  centreCode: string;
  directorEmail: string;
  inspectionId?: string;
  eventType:
    | 'INITIAL_REGISTRATION'
    | 'ADMIN_APPROVED_GPS'
    | 'ADMIN_REJECTED_GPS'
    | 'PHOTO_CAPTURE_CHECK'
    | 'SUBMISSION_CHECK';
  lat: number;
  lng: number;
  accuracy: number;
  distanceMeters: number;
  withinRadius: boolean;
  suspiciousFlags?: string[];
  orgAccessEmails?: string[];
  createdAt: string;
}

export interface TermsAcceptanceRecord {
  id: string;
  organization_id: OrganizationId;
  centreCode: string;
  directorEmail: string;
  acceptedVersion: string;
  acceptedAt: string;
  status: 'ACCEPTED';
  orgAccessEmails?: string[];
  createdAt: string;
}

export interface CertificateRecord {
  id: string;
  organization_id: OrganizationId;
  centreCode: string;
  centreName: string;
  registrationNumber: string;
  certificateNumber: string;
  inspectionId: string;
  directorEmail: string;
  issueDate: string;
  validUntil: string;
  authorizedSignatory: string;
  uploadedFileDataUrl?: string | null;
  uploadedFileName?: string;
  orgAccessEmails?: string[];
  createdAt: string;
}

export interface AppNotification {
  id: string;
  organization_id: OrganizationId;
  recipientEmail: string;
  recipientRole?: string;
  title: string;
  message: string;
  read: boolean;
  orgAccessEmails?: string[];
  createdAt: string;
}

export interface AuditLogEntry {
  id: string;
  organization_id: 'all' | OrganizationId;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType?: string;
  targetId?: string;
  details: string;
  orgAccessEmails?: string[];
  createdAt: string;
}

export const RATING_OPTIONS: Exclude<RatingValue, ''>[] = [
  'Excellent',
  'Good',
  'Average',
  'Poor',
  'Not Available',
];

export const SELF_INSPECTION_SECTIONS: { code: string; title: string }[] = [
  { code: 'A', title: 'Infrastructure Inspection' },
  { code: 'B', title: 'Classroom Management' },
  { code: 'C', title: 'Computer Equipment' },
  { code: 'D', title: 'Lab Facilities' },
  { code: 'E', title: 'Academic Quality' },
  { code: 'F', title: 'Student Attendance' },
  { code: 'G', title: 'Practical Classes' },
  { code: 'H', title: 'Teacher Performance' },
  { code: 'I', title: 'Student Strength' },
  { code: 'J', title: 'Admission & Marketing' },
  { code: 'K', title: 'Financial & Administrative Management' },
  { code: 'L', title: 'Staff Management' },
  { code: 'M', title: 'Student Feedback' },
  { code: 'N', title: 'Future Development Planning' },
];

export function calculateOverallScore(ratings: InspectionSectionRating[]): number {
  const weights: Record<Exclude<RatingValue, '' | 'Not Available'>, number> = {
    Excellent: 100,
    Good: 80,
    Average: 60,
    Poor: 30,
  };
  let sum = 0;
  let count = 0;
  for (const r of ratings) {
    if (r.rating && r.rating !== 'Not Available') {
      sum += weights[r.rating];
      count += 1;
    }
  }
  return count > 0 ? Math.round((sum / count) * 10) / 10 : 0;
}

export function maskSensitiveId(raw: string): string {
  const cleaned = raw.replace(/\s+/g, '');
  if (cleaned.length <= 4) return cleaned;
  return `${'X'.repeat(cleaned.length - 4)}${cleaned.slice(-4)}`;
}
