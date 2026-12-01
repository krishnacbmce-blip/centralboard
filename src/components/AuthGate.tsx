import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Award,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Clock,
  FileCheck2,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  XCircle,
} from 'lucide-react';
import {
  CentreRecord,
  CertificateRecord,
  InspectionSubmission,
  OrganizationConfig,
  OrganizationId,
  UserAccount,
} from '../types/dualOrg';
import { isNativeAndroidApp } from '../lib/nativeBridge';
import { lookupDirectorCentreByCode } from '../lib/platformDb';
import { OrgLogo } from './OrgLogo';

const PENDING_CENTRE_CODE_KEY = 'cbmce_cbvsd_pending_centre_code';

interface AuthGateProps {
  account: UserAccount | null;
  authLoading: boolean;
  isAdminRoute?: boolean;
  unverifiedEmail?: string | null;
  authNotice?: string | null;
  organizations: Record<OrganizationId, OrganizationConfig>;
  centres?: CentreRecord[];
  directorInspections: InspectionSubmission[];
  directorCertificates: CertificateRecord[];
  onSignIn: () => Promise<void>;
  onEmailSignIn?: (email: string, password: string) => Promise<void>;
  onEmailRegister?: (email: string, password: string, displayName: string) => Promise<void>;
  onPasswordReset?: (email: string) => Promise<void>;
  onResendVerification?: () => Promise<void>;
  onRefreshSession?: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onEnterAdminPortal: () => void;
  onOpenAdminCentreReg?: () => void;
  onEnterInspectorPortal?: () => void;
  onSwitchToPublicPortal?: () => void;
  onSwitchToAdminRoute?: () => void;
  onStartSelfInspection: (centre: CentreRecord) => void;
  onResumeInspection: (centre: CentreRecord, inspection: InspectionSubmission) => void;
  onViewInspectionPdf: (
    centre: CentreRecord,
    inspection: InspectionSubmission
  ) => Promise<void>;
  onDownloadCertificate: (org: OrganizationConfig, cert: CertificateRecord) => Promise<void>;
}

export function AuthGate({
  account,
  authLoading,
  isAdminRoute = false,
  unverifiedEmail = null,
  authNotice = null,
  organizations,
  centres = [],
  directorInspections,
  directorCertificates,
  onSignIn,
  onEmailSignIn,
  onEmailRegister,
  onPasswordReset,
  onResendVerification,
  onRefreshSession,
  onSignOut,
  onEnterAdminPortal,
  onOpenAdminCentreReg,
  onEnterInspectorPortal,
  onSwitchToPublicPortal,
  onSwitchToAdminRoute,
  onStartSelfInspection,
  onResumeInspection,
  onViewInspectionPdf,
  onDownloadCertificate,
}: AuthGateProps) {
  const [preLoginCentreId, setPreLoginCentreId] = useState<string>(() => {
    try {
      return sessionStorage.getItem(PENDING_CENTRE_CODE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [codeInput, setCodeInput] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [identifiedCentre, setIdentifiedCentre] = useState<CentreRecord | null>(null);
  const [extraCentres, setExtraCentres] = useState<CentreRecord[] | null>(null);

  const [showEmailForm, setShowEmailForm] = useState(false);
  const [authTab, setAuthTab] = useState<'signin' | 'register' | 'reset'>('signin');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [formMsg, setFormMsg] = useState<string | null>(null);

  const nativeAndroid = isNativeAndroidApp();

  const availableCentres = useMemo(() => {
    const merged = new Map<string, CentreRecord>();
    for (const c of centres) merged.set(c.id, c);
    for (const c of extraCentres || []) merged.set(c.id, c);
    return Array.from(merged.values()).sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
  }, [centres, extraCentres]);

  const filteredCentres = useMemo(() => {
    const q = codeInput.trim().toLowerCase();
    if (!q) return availableCentres;
    return availableCentres.filter(
      (c) =>
        c.centreCode.toLowerCase().includes(q) ||
        c.tempRegNumber.toLowerCase().includes(q) ||
        c.centreName.toLowerCase().includes(q) ||
        c.directorEmail.toLowerCase().includes(q)
    );
  }, [availableCentres, codeInput]);

  // Auto-select Centre if user pre-entered Centre ID before sign-in or has a single linked centre
  useEffect(() => {
    if (!account) {
      setIdentifiedCentre(null);
      return;
    }
    let pendingCode = '';
    try {
      pendingCode = sessionStorage.getItem(PENDING_CENTRE_CODE_KEY) || '';
    } catch {
      pendingCode = '';
    }

    if (pendingCode && availableCentres.length > 0) {
      const norm = pendingCode.trim().toUpperCase();
      const match = availableCentres.find(
        (c) =>
          c.centreCode.trim().toUpperCase() === norm ||
          c.tempRegNumber.trim().toUpperCase() === norm
      );
      if (match) {
        setCodeInput(match.centreCode);
        setIdentifiedCentre(match);
        setLookupError(null);
        try {
          sessionStorage.removeItem(PENDING_CENTRE_CODE_KEY);
        } catch {
          // ignore
        }
        return;
      }
    }

    if (!identifiedCentre && availableCentres.length === 1) {
      setIdentifiedCentre(availableCentres[0]);
      setCodeInput(availableCentres[0].centreCode);
    }
  }, [account, availableCentres, identifiedCentre]);

  const persistPendingCentreCode = (val: string) => {
    setPreLoginCentreId(val);
    try {
      if (val.trim()) {
        sessionStorage.setItem(PENDING_CENTRE_CODE_KEY, val.trim().toUpperCase());
      } else {
        sessionStorage.removeItem(PENDING_CENTRE_CODE_KEY);
      }
    } catch {
      // ignore
    }
  };

  const handleGoogleSignIn = async () => {
    if (preLoginCentreId.trim()) {
      persistPendingCentreCode(preLoginCentreId);
    }
    await onSignIn();
  };

  const handleEmailAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormMsg(null);
    const cleanEmail = emailInput.trim();
    if (!cleanEmail) {
      setFormMsg('Please enter your registered email address.');
      return;
    }
    if (preLoginCentreId.trim()) {
      persistPendingCentreCode(preLoginCentreId);
    }
    try {
      if (authTab === 'signin' && onEmailSignIn) {
        if (!passwordInput) {
          setFormMsg('Please enter your password.');
          return;
        }
        await onEmailSignIn(cleanEmail, passwordInput);
      } else if (authTab === 'register' && onEmailRegister) {
        if (passwordInput.length < 6) {
          setFormMsg('Password must be at least 6 characters.');
          return;
        }
        await onEmailRegister(cleanEmail, passwordInput, nameInput.trim());
      } else if (authTab === 'reset' && onPasswordReset) {
        await onPasswordReset(cleanEmail);
        setFormMsg(`Password reset link sent to ${cleanEmail}. Check your inbox.`);
      }
    } catch (err) {
      setFormMsg(err instanceof Error ? err.message : 'Authentication failed.');
    }
  };

  const handleLookupCentre = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!account) return;
    const normCode = codeInput.trim().toUpperCase();
    if (!normCode) {
      setLookupError('Enter your Centre Code, Temp Registration No., or select a centre below.');
      return;
    }
    setLookupError(null);

    // First check already-loaded accessible centres instantly
    const localMatch = availableCentres.find(
      (c) =>
        c.centreCode.trim().toUpperCase() === normCode ||
        (c.tempRegNumber && c.tempRegNumber.trim().toUpperCase() === normCode)
    );
    if (localMatch) {
      setIdentifiedCentre(localMatch);
      return;
    }

    setLookupBusy(true);
    setIdentifiedCentre(null);
    try {
      const res = await lookupDirectorCentreByCode(account.email, normCode, account.role);
      setExtraCentres(res.allDirectorCentres);
      if (res.status === 'NOT_FOUND' || !res.centre) {
        setLookupError(
          `No centre matching "${normCode}" found for ${account.email}. Verify the Centre Code or register the centre in Admin Console.`
        );
      } else {
        setIdentifiedCentre(res.centre);
      }
    } catch (err) {
      setLookupError(
        err instanceof Error ? err.message : 'Unable to verify centre registration.'
      );
    } finally {
      setLookupBusy(false);
    }
  };

  const cbmce = organizations.cbmce;
  const cbvsd = organizations.cbvsd;

  const isAdminStaff =
    account && (account.role === 'super_admin' || account.role === 'org_admin');
  const isInspector =
    account &&
    (account.role === 'inspector' ||
      account.role === 'reviewer' ||
      account.role === 'super_admin');

  const centreInspections = identifiedCentre
    ? directorInspections.filter((i) => i.centreId === identifiedCentre.id)
    : [];
  const activeDraftOrClarification = centreInspections.find(
    (i) => i.status === 'draft' || i.status === 'clarification_required'
  );
  const latestSubmitted = centreInspections.find((i) => i.status !== 'draft');
  const approvedCert = identifiedCentre
    ? directorCertificates.find((c) => c.centreCode === identifiedCentre.centreCode)
    : undefined;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-between">
      {/* Top Official Dual-Organization Masthead */}
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3.5 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 flex-1">
            <div className="flex items-center gap-3">
              <OrgLogo org={cbmce} size="md" />
              <div>
                <div className="text-xs font-bold tracking-wide text-[#0B1F3A]">
                  {cbmce.fullName}
                </div>
                <div className="text-[11px] text-slate-500">
                  {cbmce.shortName} · {cbmce.website}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <OrgLogo org={cbvsd} size="md" />
              <div>
                <div className="text-xs font-bold tracking-wide text-[#0B1F3A]">
                  {cbvsd.fullName}
                </div>
                <div className="text-[11px] text-slate-500">
                  {cbvsd.shortName} · {cbvsd.website}
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0 border-t md:border-t-0 pt-2.5 md:pt-0 border-slate-100">
            {!isAdminRoute && !nativeAndroid && onSwitchToAdminRoute && (
              <button
                type="button"
                onClick={onSwitchToAdminRoute}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[#0B1F3A] hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Admin Console (/admin)
              </button>
            )}
            {isAdminRoute && onSwitchToPublicPortal && (
              <button
                type="button"
                onClick={onSwitchToPublicPortal}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[#0B1F3A] hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Centre &amp; Inspector Portal
              </button>
            )}
            {account && (
              <>
                <div className="text-right">
                  <div className="text-xs font-bold text-slate-900">{account.displayName}</div>
                  <div className="text-[11px] text-slate-500">
                    {account.email} ·{' '}
                    <span className="font-semibold uppercase text-[#0B1F3A]">
                      {account.role.replace('_', ' ')}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign Out
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        {unverifiedEmail ? (
          <div className="max-w-lg w-full bg-white border border-amber-300 rounded-2xl p-6 space-y-4 shadow-sm">
            <div className="flex items-center gap-2.5 text-[#0B1F3A]">
              <Mail className="w-6 h-6 text-[#C59B27] shrink-0" />
              <h2 className="text-lg font-bold">Verify Your Email Address to Continue</h2>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              A verification link has been sent to <strong>{unverifiedEmail}</strong>. Security rules require verified email accounts before accessing centre inspections, GPS locks, or admin tools.
            </p>
            {authNotice && (
              <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-800">
                {authNotice}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {onRefreshSession && (
                <button
                  type="button"
                  disabled={authLoading}
                  onClick={() => void onRefreshSession()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0B1F3A] text-white text-xs font-bold hover:bg-[#132d52] cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${authLoading ? 'animate-spin' : ''}`} />
                  I Verified My Email — Refresh Session
                </button>
              )}
              {onResendVerification && (
                <button
                  type="button"
                  disabled={authLoading}
                  onClick={() => void onResendVerification()}
                  className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Resend Verification Email
                </button>
              )}
              <button
                type="button"
                onClick={onSignOut}
                className="px-4 py-2 rounded-xl border border-red-200 text-red-700 text-xs font-semibold cursor-pointer"
              >
                Sign Out
              </button>
            </div>
          </div>
        ) : !account ? (
          <div className="max-w-4xl w-full bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
            <div className="bg-[#0B1F3A] text-white p-6 sm:p-8 space-y-2 border-b border-[#C59B27]/30">
              <p className="text-xs uppercase tracking-widest text-[#C59B27] font-semibold flex items-center gap-2">
                {isAdminRoute
                  ? 'CBMCE & CBVSD Web Admin Console'
                  : nativeAndroid
                  ? 'CBMCE & CBVSD Field Android Application'
                  : 'Official Multi-Board Verification Portal'}
                {nativeAndroid && <Smartphone className="w-3.5 h-3.5 text-[#C59B27]" />}
              </p>
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-balance">
                {isAdminRoute
                  ? 'Administration, Governance & Certificate Panel'
                  : 'Centre Inspection & Verification Management System'}
              </h1>
              <p className="text-sm text-slate-200 max-w-2xl leading-relaxed">
                {isAdminRoute
                  ? 'Manage CBMCE and CBVSD centres, assign field inspectors, monitor automated PDF email delivery, and issue verified certificates.'
                  : 'Sign in with your Google or registered Email account to open your Centre Self-Inspection, Field Inspector Console, or Admin Dashboard.'}
              </p>
            </div>

            <div className="p-6 sm:p-8 grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
              <div className="space-y-4 text-xs text-slate-600 pt-1">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-[#0B1F3A] shrink-0 mt-0.5" />
                  <span>
                    <strong>Quick Centre ID + Email Access:</strong> Sign in with your registered email (e.g. Google Sign-In) and your linked centres load immediately for 1-click inspection launch.
                  </span>
                </div>
                <div className="flex items-start gap-2.5">
                  <FileCheck2 className="w-4 h-4 text-[#0B1F3A] shrink-0 mt-0.5" />
                  <span>
                    <strong>Live GPS Geofence &amp; Direct Camera Capture:</strong> All on-site centre photos and director ID captures lock GPS distance and block gallery uploads.
                  </span>
                </div>
                <div className="flex items-start gap-2.5">
                  <Award className="w-4 h-4 text-[#C59B27] shrink-0 mt-0.5" />
                  <span>
                    <strong>Automatic A4 PDF &amp; Certificate Issuance:</strong> Final submissions generate official PDF reports, send automated email alerts, and support two-stage approval.
                  </span>
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-4">
                {!isAdminRoute && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Centre ID / Code (Optional — Auto-Opens After Sign In)
                    </label>
                    <div className="relative">
                      <Building2 className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={preLoginCentreId}
                        onChange={(e) => persistPendingCentreCode(e.target.value)}
                        placeholder="e.g. CBMCE-101 or CBVSD-TMP-2026-01"
                        className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono uppercase focus:outline-none focus:ring-2 focus:ring-[#0B1F3A]"
                      />
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  disabled={authLoading}
                  onClick={() => void handleGoogleSignIn()}
                  className="w-full py-3 px-4 rounded-xl bg-white border border-slate-300 text-slate-900 text-sm font-bold hover:bg-slate-100 disabled:opacity-60 flex items-center justify-center gap-2.5 whitespace-nowrap cursor-pointer shadow-xs"
                >
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                  </svg>
                  <span>{authLoading ? 'Signing in...' : 'Sign in with Google'}</span>
                  <ArrowRight className="w-4 h-4 text-[#0B1F3A]" />
                </button>

                <div className="border-t border-slate-200 pt-3">
                  <button
                    type="button"
                    onClick={() => setShowEmailForm((s) => !s)}
                    className="w-full flex items-center justify-between text-xs font-semibold text-slate-600 hover:text-[#0B1F3A] cursor-pointer"
                  >
                    <span>Or sign in / activate with Email &amp; Password</span>
                    {showEmailForm ? (
                      <ChevronUp className="w-4 h-4" />
                    ) : (
                      <ChevronDown className="w-4 h-4" />
                    )}
                  </button>

                  {showEmailForm && onEmailSignIn && (
                    <div className="mt-3 space-y-3">
                      <div className="flex border-b border-slate-200 text-xs font-bold">
                        <button
                          type="button"
                          onClick={() => {
                            setAuthTab('signin');
                            setFormMsg(null);
                          }}
                          className={`flex-1 py-2 border-b-2 cursor-pointer ${
                            authTab === 'signin'
                              ? 'border-[#0B1F3A] text-[#0B1F3A]'
                              : 'border-transparent text-slate-500'
                          }`}
                        >
                          Email Sign In
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAuthTab('register');
                            setFormMsg(null);
                          }}
                          className={`flex-1 py-2 border-b-2 cursor-pointer ${
                            authTab === 'register'
                              ? 'border-[#0B1F3A] text-[#0B1F3A]'
                              : 'border-transparent text-slate-500'
                          }`}
                        >
                          Activate Account
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAuthTab('reset');
                            setFormMsg(null);
                          }}
                          className={`flex-1 py-2 border-b-2 cursor-pointer ${
                            authTab === 'reset'
                              ? 'border-[#0B1F3A] text-[#0B1F3A]'
                              : 'border-transparent text-slate-500'
                          }`}
                        >
                          Reset
                        </button>
                      </div>

                      <form onSubmit={handleEmailAuthSubmit} className="space-y-2.5 text-xs">
                        {authTab === 'register' && (
                          <div>
                            <label className="block font-semibold text-slate-700 mb-1">Full Name</label>
                            <input
                              type="text"
                              value={nameInput}
                              onChange={(e) => setNameInput(e.target.value)}
                              placeholder="Director or Inspector Full Name"
                              className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                            />
                          </div>
                        )}
                        <div>
                          <label className="block font-semibold text-slate-700 mb-1">
                            Registered Email
                          </label>
                          <div className="relative">
                            <Mail className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="email"
                              required
                              value={emailInput}
                              onChange={(e) => setEmailInput(e.target.value)}
                              placeholder="name@domain.com"
                              className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-300 bg-white"
                            />
                          </div>
                        </div>
                        {authTab !== 'reset' && (
                          <div>
                            <label className="block font-semibold text-slate-700 mb-1">Password</label>
                            <div className="relative">
                              <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                              <input
                                type="password"
                                required
                                value={passwordInput}
                                onChange={(e) => setPasswordInput(e.target.value)}
                                placeholder="••••••••"
                                className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-300 bg-white"
                              />
                            </div>
                          </div>
                        )}
                        {formMsg && (
                          <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-amber-950 font-semibold">
                            {formMsg}
                          </div>
                        )}
                        <button
                          type="submit"
                          disabled={authLoading}
                          className="w-full py-2 px-4 rounded-xl border border-[#0B1F3A] bg-white text-[#0B1F3A] font-bold hover:bg-slate-100 disabled:opacity-60 flex items-center justify-center gap-2 cursor-pointer"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                          {authTab === 'signin'
                            ? 'Sign In with Email & Password'
                            : authTab === 'register'
                            ? 'Create Account & Send Verification'
                            : 'Send Password Reset Link'}
                        </button>
                      </form>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="max-w-5xl w-full space-y-5">
            {isAdminRoute && !isAdminStaff && (
              <div className="rounded-2xl bg-amber-50 border border-amber-300 p-5 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-bold text-sm">
                    Admin Web Console Restricted to Organization &amp; Super Admins
                  </div>
                  <p className="mt-1">
                    Signed in as <strong>{account.email}</strong> ({account.role.replace('_', ' ')}). Use your assigned {isInspector ? 'Field Inspector Console' : 'Centre Director Self-Inspection Portal'} below.
                  </p>
                </div>
                {onSwitchToPublicPortal && (
                  <button
                    type="button"
                    onClick={onSwitchToPublicPortal}
                    className="px-4 py-2 rounded-xl bg-[#0B1F3A] text-white font-bold cursor-pointer"
                  >
                    Go to Assigned Portal
                  </button>
                )}
              </div>
            )}

            {/* Unified Role Launchers */}
            {(isAdminStaff || isInspector) && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {isAdminStaff && (
                  <div className="bg-[#0B1F3A] text-white rounded-2xl p-5 flex flex-col justify-between gap-4 border border-[#0B1F3A]">
                    <div className="space-y-1">
                      <div className="text-[11px] uppercase tracking-wider text-[#C59B27] font-bold">
                        {account.role === 'super_admin'
                          ? 'Super Administrator Console'
                          : `Organization Admin (${account.assignedOrgId.toUpperCase()})`}
                      </div>
                      <h2 className="text-lg font-bold">Admin &amp; Verification Dashboard</h2>
                      <p className="text-xs text-slate-200 leading-relaxed">
                        Register centres, approve GPS, review submitted inspections, monitor email delivery, and issue official certificates.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={onEnterAdminPortal}
                      className="self-start px-4 py-2.5 rounded-xl bg-[#C59B27] text-slate-950 font-bold text-xs hover:brightness-105 inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
                    >
                      Launch Admin Console
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {isInspector && onEnterInspectorPortal && (
                  <div className="bg-[#132D52] text-white rounded-2xl p-5 flex flex-col justify-between gap-4 border border-[#0B1F3A]">
                    <div className="space-y-1">
                      <div className="text-[11px] uppercase tracking-wider text-[#C59B27] font-bold flex items-center gap-1.5">
                        <ClipboardCheck className="w-3.5 h-3.5" />
                        Field Inspector Workspace ({account.assignedOrgId.toUpperCase()})
                      </div>
                      <h2 className="text-lg font-bold">Physical Inspection Audit Console</h2>
                      <p className="text-xs text-slate-200 leading-relaxed">
                        Open assigned centres, navigate via Google Maps, verify on-site GPS, capture live audit photos, and submit findings.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={onEnterInspectorPortal}
                      className="self-start px-4 py-2.5 rounded-xl bg-white text-[#0B1F3A] font-bold text-xs hover:bg-slate-100 inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
                    >
                      Open Inspector Console
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Director Centre Identification & Direct Launch Box */}
            <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-[#0B1F3A]">
                    Centre Identification &amp; Self-Inspection Launch
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Select any registered centre below or enter a <strong>Centre Code / Registration No.</strong> (Signed in as <span className="font-semibold text-slate-700">{account.email}</span>).
                  </p>
                </div>
                {isAdminStaff && onOpenAdminCentreReg && (
                  <button
                    type="button"
                    onClick={onOpenAdminCentreReg}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#0B1F3A] text-[#0B1F3A] bg-white text-xs font-bold hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Register New Centre
                  </button>
                )}
              </div>

              <form onSubmit={handleLookupCentre} className="flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={codeInput}
                    onChange={(e) => setCodeInput(e.target.value)}
                    placeholder="Type Centre Code, Name, or Temp Reg No. (e.g. CBMCE-101)"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#0B1F3A]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={lookupBusy}
                  className="px-5 py-2.5 rounded-xl bg-[#0B1F3A] text-white text-sm font-bold hover:bg-[#132d52] disabled:opacity-50 whitespace-nowrap cursor-pointer shrink-0"
                >
                  {lookupBusy ? 'Verifying...' : 'Verify Centre ID'}
                </button>
              </form>

              {lookupError && (
                <div className="rounded-xl bg-red-50 border border-red-200 p-4 text-xs text-red-900 flex items-start gap-2.5">
                  <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{lookupError}</span>
                </div>
              )}

              {/* Ready-to-click Centres List (Immediately Visible!) */}
              {availableCentres.length > 0 ? (
                <div className="border-t border-slate-100 pt-4 space-y-2.5">
                  <div className="text-xs font-semibold text-slate-600 flex items-center justify-between">
                    <span>
                      Available Centres ({filteredCentres.length}
                      {codeInput.trim() ? ` matching "${codeInput.trim()}"` : ''})
                    </span>
                    {identifiedCentre && (
                      <button
                        type="button"
                        onClick={() => {
                          setIdentifiedCentre(null);
                          setCodeInput('');
                        }}
                        className="text-[#0B1F3A] underline font-semibold cursor-pointer"
                      >
                        Show All Centres
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {filteredCentres.slice(0, 12).map((c) => {
                      const selected = identifiedCentre?.id === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setCodeInput(c.centreCode);
                            setIdentifiedCentre(c);
                            setLookupError(null);
                          }}
                          className={`p-3 rounded-xl border text-left text-xs transition-colors cursor-pointer ${
                            selected
                              ? 'border-[#0B1F3A] bg-[#0B1F3A]/5 ring-1 ring-[#0B1F3A]'
                              : 'border-slate-200 bg-slate-50/70 hover:bg-slate-100'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-[#0B1F3A] font-mono">
                              {c.organization_id.toUpperCase()} · {c.centreCode}
                            </span>
                            <span
                              className={`text-[10px] font-bold uppercase ${
                                c.centreStatus === 'ACTIVE' ? 'text-emerald-700' : 'text-amber-700'
                              }`}
                            >
                              {c.centreStatus}
                            </span>
                          </div>
                          <div className="font-semibold text-slate-900 mt-1 truncate">
                            {c.centreName}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                            {c.directorEmail}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="border-t border-slate-100 pt-4">
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-bold text-slate-900">
                        No Registered Centres Linked to {account.email} Yet
                      </div>
                      <p className="mt-0.5">
                        {isAdminStaff
                          ? 'Create your first CBMCE or CBVSD centre using Section 4 (Centre Registration) to launch inspections immediately.'
                          : 'Ask your CBMCE / CBVSD Organization Admin to register your Centre Code under your email address.'}
                      </p>
                    </div>
                    {isAdminStaff && onOpenAdminCentreReg && (
                      <button
                        type="button"
                        onClick={onOpenAdminCentreReg}
                        className="px-4 py-2 rounded-xl bg-[#0B1F3A] text-white font-bold hover:bg-[#132d52] whitespace-nowrap cursor-pointer"
                      >
                        Register First Centre
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Verified Centre Action Panel */}
              {identifiedCentre && (
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <div
                    className="p-4 text-white flex flex-wrap items-center justify-between gap-3"
                    style={{
                      backgroundColor:
                        organizations[identifiedCentre.organization_id].config.primaryColor ||
                        '#0B1F3A',
                    }}
                  >
                    <div className="flex items-center gap-3">
                      <OrgLogo org={organizations[identifiedCentre.organization_id]} size="md" />
                      <div>
                        <div className="text-xs uppercase tracking-wider text-white/80 font-semibold">
                          {organizations[identifiedCentre.organization_id].fullName}
                        </div>
                        <h3 className="text-base font-bold">
                          {identifiedCentre.centreName} ({identifiedCentre.centreCode})
                        </h3>
                      </div>
                    </div>

                    <span
                      className={`px-3 py-1 rounded text-xs font-bold ${
                        identifiedCentre.centreStatus === 'ACTIVE'
                          ? 'bg-emerald-600 text-white'
                          : identifiedCentre.centreStatus === 'PENDING'
                          ? 'bg-[#C59B27] text-slate-950'
                          : 'bg-red-600 text-white'
                      }`}
                    >
                      CENTRE STATUS: {identifiedCentre.centreStatus}
                    </span>
                  </div>

                  <div className="p-5 space-y-4 bg-white">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                      <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                        <div className="text-slate-500">Director Name</div>
                        <div className="font-bold text-slate-900 mt-0.5">
                          {identifiedCentre.data.directorName}
                        </div>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                        <div className="text-slate-500">GPS Verification Status</div>
                        <div className="font-bold text-slate-900 mt-0.5">
                          {identifiedCentre.gpsStatus}
                        </div>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                        <div className="text-slate-500">Validity / Expiry Date</div>
                        <div className="font-bold text-slate-900 mt-0.5 tabular-nums">
                          {identifiedCentre.data.expiryDate || 'Per Affiliation Plan'}
                        </div>
                      </div>
                    </div>

                    {identifiedCentre.centreStatus !== 'ACTIVE' && (
                      <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-xs text-amber-900 flex items-start gap-2.5">
                        <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <div>
                          <strong>
                            Centre Status is {identifiedCentre.centreStatus}:
                          </strong>{' '}
                          New self-inspections are disabled until your centre is activated by the{' '}
                          {organizations[identifiedCentre.organization_id].shortName} Administration.
                        </div>
                      </div>
                    )}

                    {/* Action Buttons per Centre Status */}
                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      {identifiedCentre.centreStatus === 'ACTIVE' && (
                        <>
                          {activeDraftOrClarification ? (
                            <button
                              type="button"
                              onClick={() =>
                                onResumeInspection(identifiedCentre, activeDraftOrClarification)
                              }
                              style={{
                                backgroundColor:
                                  organizations[identifiedCentre.organization_id].config
                                    .primaryColor || '#0B1F3A',
                              }}
                              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-white text-sm font-bold hover:opacity-90 whitespace-nowrap cursor-pointer"
                            >
                              <Clock className="w-4 h-4" />
                              {activeDraftOrClarification.status === 'clarification_required'
                                ? 'OPEN CLARIFICATION REQUEST'
                                : 'RESUME SAVED INSPECTION'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onStartSelfInspection(identifiedCentre)}
                              style={{
                                backgroundColor:
                                  organizations[identifiedCentre.organization_id].config
                                    .primaryColor || '#0B1F3A',
                              }}
                              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-white text-sm font-bold hover:opacity-90 whitespace-nowrap cursor-pointer"
                            >
                              <CheckCircle2 className="w-4 h-4" />
                              START SELF INSPECTION
                            </button>
                          )}
                        </>
                      )}

                      {latestSubmitted && (
                        <button
                          type="button"
                          onClick={() => onViewInspectionPdf(identifiedCentre, latestSubmitted)}
                          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-800 text-sm font-semibold hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                        >
                          <FileCheck2 className="w-4 h-4" />
                          VIEW INSPECTION STATUS ({latestSubmitted.status.toUpperCase()})
                        </button>
                      )}

                      {approvedCert && (
                        <button
                          type="button"
                          onClick={() =>
                            onDownloadCertificate(
                              organizations[identifiedCentre.organization_id],
                              approvedCert
                            )
                          }
                          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-700 text-white text-sm font-bold hover:bg-emerald-800 whitespace-nowrap cursor-pointer"
                        >
                          <Award className="w-4 h-4" />
                          DOWNLOAD OFFICIAL CERTIFICATE
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      <footer className="bg-white border-t border-slate-200 py-3 px-4 text-center text-xs text-slate-500">
        Dual-Organization Inspection &amp; Verification System · CBMCE &amp; CBVSD
      </footer>
    </div>
  );
}
