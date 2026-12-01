import { initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { getStorage } from 'firebase-admin/storage';
import {
  onDocumentCreated,
  onDocumentUpdated,
  onDocumentWritten,
} from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import nodemailer from 'nodemailer';

initializeApp();

const DATABASE_ID = 'ai-studio-122651d8-7150-4f0e-b105-5fd13a2551c5';
const db = getFirestore(DATABASE_ID);

interface DispatchParams {
  recipients: string[];
  subject: string;
  htmlBody: string;
  textBody: string;
  pdfFileName?: string;
  pdfBuffer?: Buffer;
}

async function dispatchRealEmail(params: DispatchParams): Promise<{
  ok: boolean;
  provider: 'resend' | 'smtp' | 'none';
  messageId?: string;
  error?: string;
}> {
  const fromEmail =
    process.env.MAIL_FROM_EMAIL ||
    process.env.SMTP_FROM ||
    process.env.SMTP_USER ||
    'noreply@cbmce-cbvsd.org';

  if (process.env.RESEND_API_KEY) {
    try {
      const attachments =
        params.pdfBuffer && params.pdfFileName
          ? [
              {
                filename: params.pdfFileName,
                content: params.pdfBuffer.toString('base64'),
              },
            ]
          : undefined;

      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: `CBMCE & CBVSD Portal <${fromEmail}>`,
          to: params.recipients,
          subject: params.subject,
          html: params.htmlBody,
          text: params.textBody,
          attachments,
        }),
      });
      const json = (await resp.json()) as { id?: string; message?: string };
      if (!resp.ok) {
        return {
          ok: false,
          provider: 'resend',
          error: json.message || `Resend returned HTTP ${resp.status}`,
        };
      }
      return { ok: true, provider: 'resend', messageId: json.id };
    } catch (err) {
      return {
        ok: false,
        provider: 'resend',
        error: err instanceof Error ? err.message : 'Resend request error',
      };
    }
  }

  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    try {
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        secure: Number(process.env.SMTP_PORT || 587) === 465,
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS,
        },
      });
      const info = await transporter.sendMail({
        from: `"CBMCE & CBVSD Portal" <${fromEmail}>`,
        to: params.recipients.join(', '),
        subject: params.subject,
        text: params.textBody,
        html: params.htmlBody,
        attachments:
          params.pdfBuffer && params.pdfFileName
            ? [
                {
                  filename: params.pdfFileName,
                  content: params.pdfBuffer,
                  contentType: 'application/pdf',
                },
              ]
            : undefined,
      });
      return { ok: true, provider: 'smtp', messageId: info.messageId };
    } catch (err) {
      return {
        ok: false,
        provider: 'smtp',
        error: err instanceof Error ? err.message : 'SMTP transport failed',
      };
    }
  }

  return {
    ok: false,
    provider: 'none',
    error: 'No Cloud Functions email provider configured (set RESEND_API_KEY or SMTP_* secrets).',
  };
}

async function processOutboxDocument(
  jobId: string,
  data: FirebaseFirestore.DocumentData
): Promise<void> {
  if (data.emailStatus === 'EMAIL_SENT') {
    return;
  }

  const jobRef = db.collection('email_outbox').doc(jobId);

  // If the client web/mobile proxy already initiated dispatch seconds earlier, allow brief grace
  // or check if Cloud Functions provider is configured before overwriting.
  let pdfBuffer: Buffer | undefined;
  if (typeof data.pdfStoragePath === 'string' && data.pdfStoragePath.trim()) {
    try {
      const [buf] = await getStorage().bucket().file(data.pdfStoragePath).download();
      pdfBuffer = buf;
    } catch {
      // Attachment fallback to download URL link in email body
    }
  }

  const recipients = Array.isArray(data.recipients)
    ? data.recipients.map((r: unknown) => String(r)).filter(Boolean)
    : [];
  if (recipients.length === 0) return;

  const pdfLinkHtml =
    typeof data.pdfDownloadUrl === 'string' && data.pdfDownloadUrl
      ? `<p><a href="${data.pdfDownloadUrl}">Download Official Inspection PDF</a></p>`
      : '';

  const htmlBody = `
    <div style="font-family:Arial,sans-serif;color:#0f172a;">
      <h2>CBMCE &amp; CBVSD Official Inspection Submission</h2>
      <p><strong>Inspection ID:</strong> ${String(data.inspectionDisplayId || data.inspectionId || '')}</p>
      <p><strong>Centre:</strong> ${String(data.centreName || '')} (${String(data.centreCode || '')})</p>
      <p><strong>Director:</strong> ${String(data.directorEmail || '')}</p>
      ${pdfLinkHtml}
    </div>
  `;

  const result = await dispatchRealEmail({
    recipients,
    subject: String(data.subject || `Inspection Report ${data.inspectionDisplayId || ''}`),
    htmlBody,
    textBody: `Inspection ${String(data.inspectionDisplayId || '')} for ${String(data.centreName || '')} (${String(data.centreCode || '')}).`,
    pdfFileName: typeof data.pdfFileName === 'string' ? data.pdfFileName : undefined,
    pdfBuffer,
  });

  if (result.provider === 'none' && data.emailStatus === 'EMAIL_PENDING') {
    // Wait for Express /api/submissions/email-dispatch if Cloud Functions has no separate secrets
    return;
  }

  const nextStatus = result.ok ? 'EMAIL_SENT' : 'EMAIL_FAILED';
  const sentAt = result.ok ? new Date().toISOString() : null;

  await jobRef.update({
    emailStatus: nextStatus,
    provider: result.provider,
    ...(result.messageId ? { providerMessageId: result.messageId } : {}),
    lastError: result.error ? result.error.slice(0, 500) : '',
    sentAt,
    updatedAt: FieldValue.serverTimestamp(),
  });

  if (typeof data.inspectionId === 'string' && data.inspectionId) {
    await db
      .collection('inspections')
      .doc(data.inspectionId)
      .update({
        emailDeliveryStatus: nextStatus,
        updatedAt: FieldValue.serverTimestamp(),
      })
      .catch(() => {});
  }
}

export const onInspectionSubmitted = onDocumentUpdated(
  {
    document: 'inspections/{inspectionId}',
    database: DATABASE_ID,
  },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;

    const inspectionId = event.params.inspectionId;

    // Trigger when inspection transitions to submitted
    if (before.status !== 'submitted' && after.status === 'submitted') {
      const jobId = `em_${inspectionId}`.replace(/[^a-zA-Z0-9_-]/g, '_');
      const jobRef = db.collection('email_outbox').doc(jobId);
      const snap = await jobRef.get();

      if (!snap.exists) {
        const recipients = [
          String(after.directorEmail || '').toLowerCase(),
          'krishnamondal5452@gmail.com',
        ].filter(Boolean);

        await jobRef.set({
          id: jobId,
          idempotencyKey: `submit_${inspectionId}_v1`,
          inspectionId,
          inspectionDisplayId: String(after.inspectionId || inspectionId),
          organization_id: String(after.organization_id || 'CBMCE'),
          centreId: String(after.centreId || ''),
          centreCode: String(after.centreCode || ''),
          centreName: String(after.centreName || ''),
          directorEmail: String(after.directorEmail || '').toLowerCase(),
          recipients,
          subject: `[${String(after.organization_id || 'CBMCE')}] Inspection Submitted: ${String(after.centreCode || '')}`,
          pdfStatus: 'PENDING',
          pdfFileName: `${String(after.inspectionId || inspectionId)}.pdf`,
          emailStatus: 'EMAIL_PENDING',
          attempts: 0,
          orgAccessEmails: Array.isArray(after.orgAccessEmails) ? after.orgAccessEmails : [],
          sentAt: null,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    }

    // Push alert when an inspector is assigned
    if (
      after.assignedInspectorUid &&
      after.assignedInspectorUid !== before.assignedInspectorUid
    ) {
      const userDoc = await db
        .collection('users')
        .doc(String(after.assignedInspectorUid))
        .get()
        .catch(() => null);
      const fcmToken = userDoc?.data()?.fcmToken;
      if (typeof fcmToken === 'string' && fcmToken) {
        await getMessaging()
          .send({
            token: fcmToken,
            notification: {
              title: 'New Physical Inspection Assigned',
              body: `${String(after.centreName || '')} (${String(after.centreCode || '')}) — ${String(after.inspectionId || inspectionId)}`,
            },
          })
          .catch(() => {});
      }
    }
  }
);

export const onEmailOutboxCreated = onDocumentCreated(
  {
    document: 'email_outbox/{jobId}',
    database: DATABASE_ID,
  },
  async (event) => {
    const data = event.data?.data();
    if (!data) return;
    await processOutboxDocument(event.params.jobId, data);
  }
);

export const retryFailedEmails = onSchedule('every 15 minutes', async () => {
  const snap = await db
    .collection('email_outbox')
    .where('emailStatus', '==', 'EMAIL_FAILED')
    .limit(25)
    .get();

  for (const docSnap of snap.docs) {
    const d = docSnap.data();
    if (Number(d.attempts || 0) >= 5) continue;
    await docSnap.ref.update({
      attempts: Number(d.attempts || 0) + 1,
      updatedAt: FieldValue.serverTimestamp(),
    });
    await processOutboxDocument(docSnap.id, d);
  }
});

export const onPhysicalInspectionSubmitted = onDocumentUpdated(
  {
    document: 'physical_inspections/{reportId}',
    database: DATABASE_ID,
  },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;

    if (before.status !== 'submitted' && after.status === 'submitted') {
      const notifId = `notif_phys_${event.params.reportId}`;
      await db
        .collection('notifications')
        .doc(notifId)
        .set({
          id: notifId,
          organization_id: String(after.organization_id || 'CBMCE'),
          recipientEmail: 'krishnamondal5452@gmail.com',
          recipientRole: 'super_admin',
          title: `Physical Verification Report Submitted: ${String(after.centreCode || '')}`,
          message: `Inspector ${String(after.inspectorName || after.inspectorEmail || '')} submitted physical inspection recommendation (${String(after.recommendation || '')}) for ${String(after.centreName || '')}.`,
          channel: 'in_app',
          emailStatus: 'pending',
          read: false,
          createdAt: FieldValue.serverTimestamp(),
        })
        .catch(() => {});
    }
  }
);

export const onAppConfigUpdated = onDocumentWritten(
  {
    document: 'app_config/mobile_apk',
    database: DATABASE_ID,
  },
  async (event) => {
    const after = event.data?.after.data();
    const before = event.data?.before.data();
    if (!after) return;
    if (before && Number(before.currentVersionCode) === Number(after.currentVersionCode)) {
      return;
    }

    const usersSnap = await db
      .collection('users')
      .where('platform', '==', 'android')
      .limit(200)
      .get()
      .catch(() => null);

    if (!usersSnap) return;
    const tokens = usersSnap.docs
      .map((d) => d.data().fcmToken)
      .filter((t): t is string => typeof t === 'string' && t.length > 10);

    if (tokens.length > 0) {
      await getMessaging()
        .sendEachForMulticast({
          tokens: tokens.slice(0, 500),
          notification: {
            title: `CBMCE & CBVSD App Update v${String(after.currentVersionName || '')}`,
            body: String(after.releaseNotes || 'A new Android APK version is available for download.'),
          },
        })
        .catch(() => {});
    }
  }
);
