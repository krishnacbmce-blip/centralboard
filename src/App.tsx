import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onIdTokenChanged,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { AdminPortal, AdminSectionKey } from './components/AdminPortal';
import { AuthGate } from './components/AuthGate';
import { DirectorPortal } from './components/DirectorPortal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { InspectorPortal } from './components/InspectorPortal';
import { PdfPreviewModal } from './components/PdfPreviewModal';
import {
  createNewInspectionSubmission,
  DEFAULT_ORGANIZATIONS,
} from './data/defaultOrganizations';
import {
  generateDualOrgVerificationPdf,
  generateOfficialCertificatePdf,
} from './lib/dualOrgPdf';
import { auth, googleProvider, testFirestoreConnection } from './lib/firebase';
import {
  captureWorkspaceCredential,
  clearWorkspaceAccessToken,
} from './lib/workspaceBridge';
import {
  APP_VERSION_CODE,
  APP_VERSION_NAME,
  isNativeAndroidApp,
  registerAndroidPushAndBackButton,
} from './lib/nativeBridge';
import {
  fetchMediaForInspection,
  flushOfflineSyncQueue,
  getAppReleaseConfig,
  listAuditLogsForAccount,
  listCentresForAccount,
  listCertificatesForAccount,
  listInspectionsForAccount,
  listRoleInvites,
  listUserAccounts,
  loadOrganizations,
  resolveUserAccount,
  RoleInviteRecord,
  saveInspectionLocal,
  syncInspectionToCloud,
  updateUserMobileTelemetry,
} from './lib/platformDb';
import {
  AppReleaseConfig,
  AuditLogEntry,
  CentreRecord,
  CertificateRecord,
  InspectionMediaAsset,
  InspectionSubmission,
  OrganizationConfig,
  OrganizationId,
  UserAccount,
} from './types/dualOrg';

type PortalView = 'gate' | 'director' | 'inspector' | 'admin';

function detectAdminPathname(): boolean {
  if (typeof window === 'undefined' || isNativeAndroidApp()) return false;
  return window.location.pathname.startsWith('/admin');
}

export default function App() {
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState<boolean>(() =>
    Boolean((window as unknown as { __gmpQuotaTriggered?: boolean }).__gmpQuotaTriggered)
  );
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);
  const [sessionExpiredPrompt, setSessionExpiredPrompt] = useState(false);
  const [account, setAccount] = useState<UserAccount | null>(null);

  const [isAdminRoute, setIsAdminRoute] = useState<boolean>(detectAdminPathname);
  const [portalView, setPortalView] = useState<PortalView>('gate');
  const [adminInitialSection, setAdminInitialSection] = useState<AdminSectionKey>('dashboard');
  const didAutoRouteUidRef = useRef<string | null>(null);

  const [organizations, setOrganizations] =
    useState<Record<OrganizationId, OrganizationConfig>>(DEFAULT_ORGANIZATIONS);
  const [centres, setCentres] = useState<CentreRecord[]>([]);
  const [inspections, setInspections] = useState<InspectionSubmission[]>([]);
  const [certificates, setCertificates] = useState<CertificateRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [usersList, setUsersList] = useState<UserAccount[]>([]);
  const [invitesList, setInvitesList] = useState<RoleInviteRecord[]>([]);

  const [activeCentre, setActiveCentre] = useState<CentreRecord | null>(null);
  const [activeInspection, setActiveInspection] = useState<InspectionSubmission | null>(null);
  const [activeMedia, setActiveMedia] = useState<InspectionMediaAsset[]>([]);

  const [pushBanner, setPushBanner] = useState<{ title: string; body: string } | null>(null);
  const [apkUpdate, setApkUpdate] = useState<AppReleaseConfig | null>(null);
  const [apkBannerDismissed, setApkBannerDismissed] = useState(false);

  const [pdfPreview, setPdfPreview] = useState<{
    isOpen: boolean;
    pdfUrl: string | null;
    fileName: string;
    title: string;
    subtitle?: string;
  }>({
    isOpen: false,
    pdfUrl: null,
    fileName: '',
    title: '',
  });

  useEffect(() => {
    const onQuota = () => setMapsQuotaExceeded(true);
    const onPopState = () => {
      const nextAdmin = detectAdminPathname();
      setIsAdminRoute(nextAdmin);
      if (!nextAdmin) {
        setPortalView((prev) => (prev === 'admin' ? 'gate' : prev));
      }
    };
    window.addEventListener('gmp-quota-exceeded', onQuota);
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('gmp-quota-exceeded', onQuota);
      window.removeEventListener('popstate', onPopState);
    };
  }, []);

  const switchToAdminRoute = useCallback(() => {
    if (typeof window !== 'undefined' && !isNativeAndroidApp()) {
      window.history.pushState({}, '', '/admin');
    }
    setIsAdminRoute(true);
    if (account && (account.role === 'super_admin' || account.role === 'org_admin')) {
      setPortalView('admin');
    }
  }, [account]);

  const switchToPublicPortal = useCallback(() => {
    if (typeof window !== 'undefined' && !isNativeAndroidApp()) {
      window.history.pushState({}, '', '/');
    }
    setIsAdminRoute(false);
    setPortalView('gate');
  }, []);

  const loadWorkspaceData = useCallback(async (userAcc: UserAccount) => {
    const [orgs, loadedCentres, loadedInsps, loadedCerts] = await Promise.all([
      loadOrganizations().catch(() => DEFAULT_ORGANIZATIONS),
      listCentresForAccount(userAcc).catch(() => [] as CentreRecord[]),
      listInspectionsForAccount(userAcc).catch(() => [] as InspectionSubmission[]),
      listCertificatesForAccount(userAcc).catch(() => [] as CertificateRecord[]),
    ]);
    setOrganizations(orgs);
    setCentres(loadedCentres);
    setInspections(loadedInsps);
    setCertificates(loadedCerts);

    if (userAcc.role === 'super_admin' || userAcc.role === 'org_admin') {
      const logs = await listAuditLogsForAccount(userAcc).catch(() => [] as AuditLogEntry[]);
      setAuditLogs(logs);
    } else {
      setAuditLogs([]);
    }

    if (userAcc.role === 'super_admin' || userAcc.role === 'org_admin') {
      const [uList, iList] = await Promise.all([
        listUserAccounts().catch(() => [] as UserAccount[]),
        listRoleInvites().catch(() => [] as RoleInviteRecord[]),
      ]);
      setUsersList(uList);
      setInvitesList(iList);
    } else {
      setUsersList([]);
      setInvitesList([]);
    }
  }, []);

  useEffect(() => {
    void testFirestoreConnection();
    void loadOrganizations().then(setOrganizations).catch(() => {});

    const unsub = onIdTokenChanged(auth, async (fbUser) => {
      if (!fbUser || !fbUser.email) {
        clearWorkspaceAccessToken();
        setUnverifiedEmail(null);
        didAutoRouteUidRef.current = null;
        // If Director is currently editing an inspection, keep their local state intact and prompt re-auth
        setAccount((prevAcc) => {
          if (prevAcc && portalView === 'director' && activeInspection) {
            setSessionExpiredPrompt(true);
            setAuthLoading(false);
            return prevAcc;
          }
          setCentres([]);
          setInspections([]);
          setCertificates([]);
          setAuditLogs([]);
          setUsersList([]);
          setInvitesList([]);
          setActiveCentre(null);
          setActiveInspection(null);
          setActiveMedia([]);
          setPortalView('gate');
          setAuthLoading(false);
          return null;
        });
        return;
      }

      if (!fbUser.emailVerified) {
        setUnverifiedEmail(fbUser.email);
        setAccount(null);
        setPortalView('gate');
        setAuthLoading(false);
        return;
      }

      setUnverifiedEmail(null);
      setSessionExpiredPrompt(false);
      setAuthLoading(true);
      setAuthError(null);
      try {
        const resolved = await resolveUserAccount(fbUser);
        setAccount(resolved);
        await loadWorkspaceData(resolved);

        if (isNativeAndroidApp()) {
          void updateUserMobileTelemetry(resolved.uid, {
            platform: 'android',
            appVersion: `${APP_VERSION_NAME} (${APP_VERSION_CODE})`,
          });
          void getAppReleaseConfig().then((cfg) => {
            if (cfg && cfg.currentVersionCode > APP_VERSION_CODE) {
              setApkUpdate(cfg);
            }
          });
        }

        if (didAutoRouteUidRef.current !== resolved.uid) {
          didAutoRouteUidRef.current = resolved.uid;
          if (
            isAdminRoute &&
            (resolved.role === 'super_admin' || resolved.role === 'org_admin')
          ) {
            setPortalView('admin');
          } else if (resolved.role === 'inspector' || resolved.role === 'reviewer') {
            setPortalView('inspector');
          }
        }
      } catch (err) {
        setAuthError(
          err instanceof Error ? err.message : 'Unable to authenticate user profile.'
        );
      } finally {
        setAuthLoading(false);
      }
    });

    return () => unsub();
  }, [loadWorkspaceData, portalView, activeInspection, isAdminRoute]);

  useEffect(() => {
    if (!account) return;
    const onOnline = () => {
      void flushOfflineSyncQueue(account.role).then((res) => {
        if (res.flushedCount > 0) {
          void loadWorkspaceData(account);
        }
      });
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [account, loadWorkspaceData]);

  // Native Android Push Notification Registration & Hardware Back Button
  useEffect(() => {
    if (!account || !isNativeAndroidApp()) return;
    let cleanup: (() => void) | null = null;
    void registerAndroidPushAndBackButton({
      onFcmToken: async (token) => {
        await updateUserMobileTelemetry(account.uid, { fcmToken: token });
      },
      onNotificationReceived: (title, body) => {
        setPushBanner({ title, body });
      },
      onHardwareBack: () => {
        if (pdfPreview.isOpen) {
          setPdfPreview((p) => ({ ...p, isOpen: false }));
          return true;
        }
        if (portalView !== 'gate') {
          setPortalView('gate');
          return true;
        }
        return false;
      },
    }).then((fn) => {
      cleanup = fn;
    });

    return () => {
      cleanup?.();
    };
  }, [account, pdfPreview.isOpen, portalView]);

  const handleSignIn = async () => {
    setAuthError(null);
    setAuthNotice(null);
    setAuthLoading(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      captureWorkspaceCredential(cred);
      setSessionExpiredPrompt(false);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Google Sign-In failed or was cancelled.'
      );
      setAuthLoading(false);
    }
  };

  const handleEmailSignIn = async (email: string, password: string) => {
    setAuthError(null);
    setAuthNotice(null);
    setAuthLoading(true);
    try {
      const cred = await signInWithEmailAndPassword(auth, email, password);
      if (!cred.user.emailVerified) {
        setUnverifiedEmail(cred.user.email || email);
        setAuthNotice(
          'Your account exists, but your email is not yet verified. Open the verification link in your inbox, then click "I Verified My Email".'
        );
        setAuthLoading(false);
      } else {
        setSessionExpiredPrompt(false);
      }
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Email/Password sign-in failed.'
      );
      setAuthLoading(false);
    }
  };

  const handleEmailRegister = async (
    email: string,
    password: string,
    displayName: string
  ) => {
    setAuthError(null);
    setAuthNotice(null);
    setAuthLoading(true);
    try {
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      if (displayName.trim()) {
        await updateProfile(cred.user, { displayName: displayName.trim() }).catch(() => {});
      }
      await sendEmailVerification(cred.user);
      setUnverifiedEmail(cred.user.email || email);
      setAuthNotice(
        `Account created and verification email sent to ${email}. Verify your email address and click "I Verified My Email" to enter the portal.`
      );
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to activate Email/Password account.'
      );
    } finally {
      setAuthLoading(false);
    }
  };

  const handlePasswordReset = async (email: string) => {
    setAuthError(null);
    setAuthNotice(null);
    try {
      await sendPasswordResetEmail(auth, email);
      setAuthNotice(`Password reset link sent to ${email}. Check your inbox or spam folder.`);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Failed to send password reset email.'
      );
    }
  };

  const handleResendVerification = async () => {
    setAuthError(null);
    if (!auth.currentUser) return;
    try {
      await sendEmailVerification(auth.currentUser);
      setAuthNotice(`Verification link re-sent to ${auth.currentUser.email}.`);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Could not resend verification email right now.'
      );
    }
  };

  const handleRefreshSession = async () => {
    setAuthError(null);
    if (!auth.currentUser) return;
    setAuthLoading(true);
    try {
      await reload(auth.currentUser);
      await auth.currentUser.getIdToken(true);
      if (auth.currentUser.emailVerified) {
        setUnverifiedEmail(null);
        setAuthNotice(null);
        const resolved = await resolveUserAccount(auth.currentUser);
        setAccount(resolved);
        await loadWorkspaceData(resolved);
      } else {
        setAuthNotice(
          'Email is still marked unverified. Please click the verification link in your email inbox first.'
        );
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to refresh verification state.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleReauthenticate = async (): Promise<boolean> => {
    setAuthError(null);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      captureWorkspaceCredential(cred);
      setSessionExpiredPrompt(false);
      return true;
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Re-authentication was cancelled or failed.'
      );
      return false;
    }
  };

  const handleSignOut = async () => {
    clearWorkspaceAccessToken();
    setSessionExpiredPrompt(false);
    setUnverifiedEmail(null);
    setAuthNotice(null);
    didAutoRouteUidRef.current = null;
    setPortalView('gate');
    setActiveCentre(null);
    setActiveInspection(null);
    await signOut(auth);
  };

  const handleStartSelfInspection = async (centre: CentreRecord) => {
    if (!account) return;
    const org = organizations[centre.organization_id];
    const fresh = createNewInspectionSubmission({
      org,
      centreId: centre.id,
      centreCode: centre.centreCode,
      centreName: centre.centreName,
      ownerUid: account.uid,
      directorEmail: account.email,
      directorName: centre.data.directorName || account.displayName,
      establishmentYear: centre.data.establishmentYear || '',
      mobile: centre.data.mobileNumber || '',
      whatsapp: centre.data.whatsappNumber || '',
      address: centre.data.registeredAddress || '',
    });

    await saveInspectionLocal(fresh);
    try {
      const synced = await syncInspectionToCloud(fresh, [], { actorRole: account.role });
      setActiveInspection(synced);
      setInspections((prev) => [synced, ...prev]);
    } catch {
      setActiveInspection(fresh);
      setInspections((prev) => [fresh, ...prev]);
    }
    setActiveCentre(centre);
    setActiveMedia([]);
    setPortalView('director');
  };

  const handleResumeInspection = async (
    centre: CentreRecord,
    inspection: InspectionSubmission
  ) => {
    const media = account
      ? await fetchMediaForInspection(inspection.id, account).catch(
          () => [] as InspectionMediaAsset[]
        )
      : [];
    setActiveCentre(centre);
    setActiveInspection(inspection);
    setActiveMedia(media);
    setPortalView('director');
  };

  const handlePreviewPdf = async (
    org: OrganizationConfig,
    centre: CentreRecord | null,
    inspection: InspectionSubmission,
    media: InspectionMediaAsset[],
    copyMode: 'director_copy' | 'admin_copy'
  ) => {
    const out = await generateDualOrgVerificationPdf({
      org,
      centre,
      inspection,
      media,
      copyMode,
    });
    setPdfPreview({
      isOpen: true,
      pdfUrl: out.url,
      fileName: out.fileName,
      title: `${org.shortName} Official Inspection Report`,
      subtitle: `${inspection.inspectionId} · ${copyMode === 'admin_copy' ? 'Admin Verification Copy' : 'Director Submission Copy'}`,
    });
  };

  const handleDownloadCertificate = async (
    org: OrganizationConfig,
    cert: CertificateRecord
  ) => {
    if (cert.uploadedFileDataUrl) {
      setPdfPreview({
        isOpen: true,
        pdfUrl: cert.uploadedFileDataUrl,
        fileName: cert.uploadedFileName || `${cert.certificateNumber}.pdf`,
        title: `${org.shortName} Official Certificate`,
        subtitle: `${cert.certificateNumber} · ${cert.centreName}`,
      });
      return;
    }
    const out = await generateOfficialCertificatePdf({ org, certificate: cert });
    setPdfPreview({
      isOpen: true,
      pdfUrl: out.url,
      fileName: out.fileName,
      title: `${org.shortName} Official Certificate`,
      subtitle: `${cert.certificateNumber} · ${cert.centreName}`,
    });
  };

  const isForcedApkUpdate = Boolean(
    isNativeAndroidApp() &&
      apkUpdate &&
      (apkUpdate.forceUpdate || APP_VERSION_CODE < apkUpdate.minSupportedVersionCode)
  );

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-slate-50 text-slate-900">
        {mapsQuotaExceeded && (
          <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
            <span>
              Google Maps Platform quota reached. If you are the app owner, visit{' '}
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-amber-950 hover:text-amber-800"
              >
                maps developer site
              </a>{' '}
              for instructions to update your account.
            </span>
          </div>
        )}

        {pushBanner && (
          <div className="bg-[#0B1F3A] text-white px-4 py-2.5 text-xs sticky top-0 z-50 shadow-sm">
            <div className="max-w-6xl mx-auto flex items-center justify-between gap-3">
              <div>
                <strong>{pushBanner.title}:</strong> {pushBanner.body}
              </div>
              <button
                type="button"
                onClick={() => setPushBanner(null)}
                className="px-2.5 py-1 rounded bg-white/15 hover:bg-white/25 font-bold cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {isNativeAndroidApp() &&
          apkUpdate &&
          (!apkBannerDismissed || isForcedApkUpdate) && (
            <div className="bg-amber-50 border-b border-amber-300 text-amber-950 px-4 py-2.5 text-xs sticky top-0 z-40">
              <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong>
                    {isForcedApkUpdate ? 'Mandatory Android App Update Required:' : 'New Android APK Available:'}
                  </strong>{' '}
                  v{apkUpdate.currentVersionName} ({apkUpdate.currentVersionCode}).{' '}
                  {apkUpdate.releaseNotes}
                </div>
                <div className="flex items-center gap-2">
                  {apkUpdate.apkDownloadUrl && (
                    <a
                      href={apkUpdate.apkDownloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3 py-1 rounded-lg bg-[#0B1F3A] text-white font-bold"
                    >
                      Download APK
                    </a>
                  )}
                  {!isForcedApkUpdate && (
                    <button
                      type="button"
                      onClick={() => setApkBannerDismissed(true)}
                      className="px-2.5 py-1 rounded border border-amber-300 bg-white font-semibold cursor-pointer"
                    >
                      Later
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

        {sessionExpiredPrompt && (
          <div className="bg-amber-50 border-b border-amber-300 text-amber-950 px-4 py-3 text-xs sticky top-0 z-50 shadow-sm">
            <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold">
                Your authentication session expired while editing. Your local inspection draft and media are safely preserved in IndexedDB.
              </span>
              <button
                type="button"
                onClick={() => void handleReauthenticate()}
                className="px-3.5 py-1.5 rounded-lg bg-[#0B1F3A] text-white font-bold cursor-pointer"
              >
                Re-Authenticate Session
              </button>
            </div>
          </div>
        )}

        {authError && (
          <div className="max-w-4xl mx-auto mt-4 px-4">
            <div className="rounded-lg bg-rose-50 border border-rose-200 text-rose-900 px-4 py-3 text-xs">
              {authError}
            </div>
          </div>
        )}

        {portalView === 'admin' &&
        account &&
        (account.role === 'super_admin' ||
          account.role === 'org_admin' ||
          account.role === 'reviewer') ? (
          <AdminPortal
            account={account}
            organizations={organizations}
            centres={centres}
            inspections={inspections}
            certificates={certificates}
            auditLogs={auditLogs}
            usersList={usersList}
            invitesList={invitesList}
            initialSection={adminInitialSection}
            onRefreshAll={() => loadWorkspaceData(account)}
            onUpdateOrganizations={setOrganizations}
            onPreviewPdf={handlePreviewPdf}
            onBuildPdfBlob={async (org, centre, insp, media) => {
              const out = await generateDualOrgVerificationPdf({
                org,
                centre,
                inspection: insp,
                media,
                copyMode: 'admin_copy',
              });
              URL.revokeObjectURL(out.url);
              return { blob: out.blob, fileName: out.fileName };
            }}
            onDownloadCertificate={handleDownloadCertificate}
            onExitToGate={() => {
              setPortalView('gate');
              setAdminInitialSection('dashboard');
              if (isAdminRoute && !isNativeAndroidApp() && typeof window !== 'undefined') {
                window.history.pushState({}, '', '/');
                setIsAdminRoute(false);
              }
            }}
          />
        ) : portalView === 'inspector' &&
          account &&
          (account.role === 'inspector' ||
            account.role === 'reviewer' ||
            account.role === 'org_admin' ||
            account.role === 'super_admin') ? (
          <InspectorPortal
            account={account}
            organizations={organizations}
            centres={centres}
            inspections={inspections}
            onRefreshWorkspace={() => loadWorkspaceData(account)}
            onBackToGate={() => setPortalView('gate')}
            onSignOut={handleSignOut}
          />
        ) : portalView === 'director' && account && activeCentre && activeInspection ? (
          <DirectorPortal
            account={account}
            org={organizations[activeCentre.organization_id]}
            centre={activeCentre}
            inspection={activeInspection}
            initialMedia={activeMedia}
            sessionExpired={sessionExpiredPrompt}
            certificate={
              certificates.find(
                (c) =>
                  c.organization_id === activeCentre.organization_id &&
                  (c.inspectionId === activeInspection.id ||
                    c.centreCode === activeCentre.centreCode)
              ) || null
            }
            onUpdateCentre={(updated) => {
              setActiveCentre(updated);
              setCentres((prev) =>
                prev.some((c) => c.id === updated.id)
                  ? prev.map((c) => (c.id === updated.id ? updated : c))
                  : [updated, ...prev]
              );
            }}
            onUpdateInspection={(updated) => {
              setActiveInspection(updated);
              setInspections((prev) =>
                prev.some((i) => i.id === updated.id)
                  ? prev.map((i) => (i.id === updated.id ? updated : i))
                  : [updated, ...prev]
              );
            }}
            onPreviewPdf={(insp, media, copyMode) =>
              handlePreviewPdf(
                organizations[activeCentre.organization_id],
                activeCentre,
                insp,
                media,
                copyMode
              )
            }
            onGeneratePdf={(insp, media) =>
              generateDualOrgVerificationPdf({
                org: organizations[activeCentre.organization_id],
                centre: activeCentre,
                inspection: insp,
                media,
                copyMode: 'director_copy',
              })
            }
            onOpenGeneratedPdf={(insp, out) => {
              const activeOrg = organizations[activeCentre.organization_id];
              setPdfPreview({
                isOpen: true,
                pdfUrl: out.url,
                fileName: out.fileName,
                title: `${activeOrg.shortName} Official Inspection Report`,
                subtitle: `${insp.inspectionId} · Director Submission Copy`,
              });
            }}
            onReauthenticate={handleReauthenticate}
            onDownloadCertificate={handleDownloadCertificate}
            onExitPortal={() => {
              setPortalView('gate');
              setActiveCentre(null);
              setActiveInspection(null);
            }}
          />
        ) : (
          <AuthGate
            account={account}
            authLoading={authLoading}
            isAdminRoute={isAdminRoute}
            unverifiedEmail={unverifiedEmail}
            authNotice={authNotice}
            organizations={organizations}
            centres={centres}
            directorInspections={inspections}
            directorCertificates={certificates}
            onSignIn={handleSignIn}
            onEmailSignIn={handleEmailSignIn}
            onEmailRegister={handleEmailRegister}
            onPasswordReset={handlePasswordReset}
            onResendVerification={handleResendVerification}
            onRefreshSession={handleRefreshSession}
            onSignOut={handleSignOut}
            onEnterAdminPortal={() => {
              setAdminInitialSection('dashboard');
              setPortalView('admin');
            }}
            onOpenAdminCentreReg={() => {
              setAdminInitialSection('centre_registration');
              setPortalView('admin');
            }}
            onEnterInspectorPortal={() => setPortalView('inspector')}
            onSwitchToPublicPortal={switchToPublicPortal}
            onSwitchToAdminRoute={switchToAdminRoute}
            onStartSelfInspection={(c) => void handleStartSelfInspection(c)}
            onResumeInspection={(c, insp) => void handleResumeInspection(c, insp)}
            onViewInspectionPdf={async (c, insp) => {
              const media = account
                ? await fetchMediaForInspection(insp.id, account).catch(
                    () => [] as InspectionMediaAsset[]
                  )
                : [];
              await handlePreviewPdf(
                organizations[c.organization_id],
                c,
                insp,
                media,
                'director_copy'
              );
            }}
            onDownloadCertificate={handleDownloadCertificate}
          />
        )}

        <PdfPreviewModal
          isOpen={pdfPreview.isOpen}
          pdfUrl={pdfPreview.pdfUrl}
          fileName={pdfPreview.fileName}
          title={pdfPreview.title}
          subtitle={pdfPreview.subtitle}
          onClose={() => {
            if (pdfPreview.pdfUrl && pdfPreview.pdfUrl.startsWith('blob:')) {
              URL.revokeObjectURL(pdfPreview.pdfUrl);
            }
            setPdfPreview({ isOpen: false, pdfUrl: null, fileName: '', title: '' });
          }}
        />
      </div>
    </ErrorBoundary>
  );
}
