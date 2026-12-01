import 'dotenv/config';
import crypto from 'crypto';
import express, { Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { DecodedIdToken, getAuth } from 'firebase-admin/auth';
import fs from 'fs';
import nodemailer from 'nodemailer';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load Firebase projectId cleanly so verifyIdToken validates against the provisioned project
const firebaseConfigPath = path.resolve(__dirname, 'firebase-applet-config.json');
let firebaseProjectId = process.env.GOOGLE_CLOUD_PROJECT || '';
try {
  if (fs.existsSync(firebaseConfigPath)) {
    const raw = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf-8')) as {
      projectId?: string;
    };
    if (raw.projectId) firebaseProjectId = raw.projectId;
  }
} catch {
  // ignore config read error
}

const adminApp = getApps().length
  ? getApp()
  : initializeApp(firebaseProjectId ? { projectId: firebaseProjectId } : undefined);

interface GeofenceVerifyBody {
  targetLat?: number;
  targetLng?: number;
  currentLat?: number;
  currentLng?: number;
  accuracyMeters?: number;
  maxRadiusMeters?: number;
  maxAccuracyMeters?: number;
  previousLat?: number;
  previousLng?: number;
  previousTimestamp?: string;
}

interface EmailDispatchBody {
  idempotencyKey?: string;
  inspectionId?: string;
  inspectionDisplayId?: string;
  organizationId?: string;
  centreCode?: string;
  centreName?: string;
  senderName?: string;
  recipients?: string[];
  subject?: string;
  htmlBody?: string;
  textBody?: string;
  pdfFileName?: string;
  pdfBase64?: string;
  forceResend?: boolean;
}

interface ProviderDeliveryResult {
  ok: boolean;
  provider: 'gmail' | 'resend' | 'sendgrid' | 'smtp' | 'none';
  emailStatus: 'EMAIL_SENT' | 'EMAIL_FAILED';
  messageId?: string;
  error?: string;
  sentAt?: string;
}

const deliveredIdempotencyCache = new Map<string, ProviderDeliveryResult>();

function getActiveEmailProvider(): 'resend' | 'sendgrid' | 'smtp' | 'none' {
  if (process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim()) return 'resend';
  if (process.env.SENDGRID_API_KEY && process.env.SENDGRID_API_KEY.trim()) return 'sendgrid';
  if (
    process.env.SMTP_HOST &&
    process.env.SMTP_USER &&
    process.env.SMTP_PASS
  ) {
    return 'smtp';
  }
  return 'none';
}

function sanitizeRecipients(input?: string[]): string[] {
  if (!Array.isArray(input)) return [];
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const set = new Set<string>();
  for (const r of input) {
    const clean = String(r || '').trim().toLowerCase();
    if (emailRegex.test(clean)) set.add(clean);
  }
  return Array.from(set).slice(0, 10);
}

function wrapBase64(b64: string): string {
  return b64.replace(/(.{76})/g, '$1\r\n');
}

function buildRawGmailPayload(params: {
  fromHeader: string;
  recipients: string[];
  subject: string;
  textBody: string;
  htmlBody: string;
  pdfFileName?: string;
  pdfBase64?: string;
}): string {
  const mixBoundary = `cbmce_mix_${Date.now().toString(36)}`;
  const altBoundary = `cbmce_alt_${Date.now().toString(36)}`;
  const encodedSubject = `=?UTF-8?B?${Buffer.from(params.subject, 'utf8').toString('base64')}?=`;

  const lines: string[] = [
    `From: ${params.fromHeader}`,
    `To: ${params.recipients.join(', ')}`,
    `Subject: ${encodedSubject}`,
    `MIME-Version: 1.0`,
  ];

  const hasPdf = Boolean(params.pdfBase64 && params.pdfFileName);
  const altParts = [
    `--${altBoundary}`,
    `Content-Type: text/plain; charset="UTF-8"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    wrapBase64(Buffer.from(params.textBody, 'utf8').toString('base64')),
    `--${altBoundary}`,
    `Content-Type: text/html; charset="UTF-8"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    wrapBase64(Buffer.from(params.htmlBody, 'utf8').toString('base64')),
    `--${altBoundary}--`,
  ];

  if (hasPdf) {
    const safeName = String(params.pdfFileName).replace(/[^a-zA-Z0-9._-]/g, '_');
    lines.push(`Content-Type: multipart/mixed; boundary="${mixBoundary}"`);
    lines.push('');
    lines.push(`--${mixBoundary}`);
    lines.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
    lines.push('');
    lines.push(...altParts);
    lines.push(`--${mixBoundary}`);
    lines.push(`Content-Type: application/pdf; name="${safeName}"`);
    lines.push(`Content-Disposition: attachment; filename="${safeName}"`);
    lines.push(`Content-Transfer-Encoding: base64`);
    lines.push('');
    lines.push(wrapBase64(params.pdfBase64!));
    lines.push(`--${mixBoundary}--`);
  } else {
    lines.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
    lines.push('');
    lines.push(...altParts);
  }

  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

async function sendEmailViaGmailApi(params: {
  gmailAccessToken: string;
  senderEmail: string;
  senderName?: string;
  recipients: string[];
  subject: string;
  htmlBody: string;
  textBody: string;
  pdfFileName?: string;
  pdfBase64?: string;
}): Promise<ProviderDeliveryResult> {
  const safeSenderName = String(params.senderName || 'CBMCE & CBVSD Inspection').replace(/["\r\n]/g, '');
  const fromHeader = `"${safeSenderName}" <${params.senderEmail}>`;
  const raw = buildRawGmailPayload({
    fromHeader,
    recipients: params.recipients,
    subject: params.subject,
    textBody: params.textBody,
    htmlBody: params.htmlBody,
    pdfFileName: params.pdfFileName,
    pdfBase64: params.pdfBase64,
  });

  try {
    const resp = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.gmailAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ raw }),
    });
    const json = (await resp.json().catch(() => ({}))) as {
      id?: string;
      error?: { message?: string; status?: string };
    };
    if (!resp.ok || !json.id) {
      return {
        ok: false,
        provider: 'gmail',
        emailStatus: 'EMAIL_FAILED',
        error: json.error?.message || `Gmail API HTTP ${resp.status}`,
      };
    }
    return {
      ok: true,
      provider: 'gmail',
      emailStatus: 'EMAIL_SENT',
      messageId: json.id,
      sentAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      ok: false,
      provider: 'gmail',
      emailStatus: 'EMAIL_FAILED',
      error: err instanceof Error ? err.message : 'Gmail API dispatch failed.',
    };
  }
}

async function sendEmailViaConfiguredProvider(params: {
  recipients: string[];
  subject: string;
  htmlBody: string;
  textBody: string;
  pdfFileName?: string;
  pdfBase64?: string;
  gmailAccessToken?: string;
  senderEmail?: string;
  senderName?: string;
}): Promise<ProviderDeliveryResult> {
  const serverProvider = getActiveEmailProvider();

  if (params.gmailAccessToken && params.senderEmail && serverProvider === 'none') {
    return sendEmailViaGmailApi({
      gmailAccessToken: params.gmailAccessToken,
      senderEmail: params.senderEmail,
      senderName: params.senderName,
      recipients: params.recipients,
      subject: params.subject,
      htmlBody: params.htmlBody,
      textBody: params.textBody,
      pdfFileName: params.pdfFileName,
      pdfBase64: params.pdfBase64,
    });
  }

  const provider = serverProvider;
  const fromAddress =
    process.env.EMAIL_FROM?.trim() ||
    process.env.SMTP_FROM?.trim() ||
    'CBMCE & CBVSD Verification <noreply@cbmce.org>';

  const hasPdf = Boolean(params.pdfBase64 && params.pdfFileName);

  if (provider === 'none') {
    return {
      ok: false,
      provider: 'none',
      emailStatus: 'EMAIL_FAILED',
      error:
        'Gmail session permission needed. Click "Connect Google Drive & Gmail" and retry sending.',
    };
  }

  if (provider === 'resend') {
    try {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY!.trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromAddress,
          to: params.recipients,
          subject: params.subject,
          html: params.htmlBody,
          text: params.textBody,
          ...(hasPdf
            ? {
                attachments: [
                  {
                    filename: params.pdfFileName,
                    content: params.pdfBase64,
                  },
                ],
              }
            : {}),
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
      if (!resp.ok || !json.id) {
        return {
          ok: false,
          provider: 'resend',
          emailStatus: 'EMAIL_FAILED',
          error: json.message || `Resend HTTP ${resp.status}`,
        };
      }
      return {
        ok: true,
        provider: 'resend',
        emailStatus: 'EMAIL_SENT',
        messageId: json.id,
        sentAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        ok: false,
        provider: 'resend',
        emailStatus: 'EMAIL_FAILED',
        error: err instanceof Error ? err.message : 'Resend network dispatch failure',
      };
    }
  }

  if (provider === 'sendgrid') {
    try {
      const resp = await fetch('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.SENDGRID_API_KEY!.trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          personalizations: [{ to: params.recipients.map((email) => ({ email })) }],
          from: { email: fromAddress.includes('<') ? fromAddress.match(/<([^>]+)>/)?.[1] || fromAddress : fromAddress },
          subject: params.subject,
          content: [
            { type: 'text/plain', value: params.textBody },
            { type: 'text/html', value: params.htmlBody },
          ],
          ...(hasPdf
            ? {
                attachments: [
                  {
                    content: params.pdfBase64,
                    filename: params.pdfFileName,
                    type: 'application/pdf',
                    disposition: 'attachment',
                  },
                ],
              }
            : {}),
        }),
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        return {
          ok: false,
          provider: 'sendgrid',
          emailStatus: 'EMAIL_FAILED',
          error: errText.slice(0, 300) || `SendGrid HTTP ${resp.status}`,
        };
      }
      return {
        ok: true,
        provider: 'sendgrid',
        emailStatus: 'EMAIL_SENT',
        messageId: resp.headers.get('x-message-id') || `sg_${Date.now()}`,
        sentAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        ok: false,
        provider: 'sendgrid',
        emailStatus: 'EMAIL_FAILED',
        error: err instanceof Error ? err.message : 'SendGrid request failed',
      };
    }
  }

  // SMTP via Nodemailer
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
      from: fromAddress,
      to: params.recipients.join(', '),
      subject: params.subject,
      text: params.textBody,
      html: params.htmlBody,
      ...(hasPdf
        ? {
            attachments: [
              {
                filename: params.pdfFileName!,
                content: Buffer.from(params.pdfBase64!, 'base64'),
                contentType: 'application/pdf',
              },
            ],
          }
        : {}),
    });
    return {
      ok: true,
      provider: 'smtp',
      emailStatus: 'EMAIL_SENT',
      messageId: info.messageId,
      sentAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      ok: false,
      provider: 'smtp',
      emailStatus: 'EMAIL_FAILED',
      error: err instanceof Error ? err.message : 'SMTP relay sendMail failed',
    };
  }
}

async function verifyBearerToken(
  req: Request,
  res: Response
): Promise<DecodedIdToken | null> {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    res.status(401).json({ ok: false, error: 'Missing Authorization Bearer token.' });
    return null;
  }
  try {
    const decoded = await getAuth(adminApp).verifyIdToken(match[1]);
    if (!decoded.email || !decoded.email_verified) {
      res.status(403).json({
        ok: false,
        error: 'Verified email required to trigger official dispatch.',
      });
      return null;
    }
    return decoded;
  } catch (err) {
    res.status(401).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid or expired Firebase ID token.',
    });
    return null;
  }
}

function calculateHaversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '15mb' }));

  const SERVER_UPLOADS_ROOT = path.resolve(__dirname, 'server_uploads');
  const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,100}$/;
  const SAFE_FILE_REGEX = /^[a-zA-Z0-9._-]{1,160}$/;
  const ALLOWED_ORGS = new Set(['cbmce', 'cbvsd']);
  const ALLOWED_CATEGORIES = new Set(['photos', 'identity_docs', 'signatures', 'reports']);
  const ALLOWED_MIME_EXT: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'application/pdf': 'pdf',
  };

  app.get('/api/health', (_req, res) => {
    const activeProvider = getActiveEmailProvider();
    res.json({
      ok: true,
      service: 'dual-org-inspection-platform',
      emailProvider: activeProvider,
      mediaUploadEnabled: true,
      timestamp: new Date().toISOString(),
    });
  });

  // Protected Server-Side Photo / Document / Signature / PDF Upload Endpoint
  app.post('/api/media/upload', async (req, res) => {
    const decoded = await verifyBearerToken(req, res);
    if (!decoded) return;

    const body = (req.body || {}) as {
      orgId?: string;
      centreId?: string;
      inspectionId?: string;
      category?: string;
      fileName?: string;
      dataUrl?: string;
      base64Data?: string;
      contentType?: string;
    };

    const orgId = String(body.orgId || '').trim().toLowerCase();
    const centreId = String(body.centreId || '').trim();
    const inspectionId = String(body.inspectionId || '').trim();
    const category = String(body.category || '').trim();

    if (!ALLOWED_ORGS.has(orgId)) {
      res.status(400).json({ ok: false, error: 'Invalid organization ID.' });
      return;
    }
    if (!SAFE_ID_REGEX.test(inspectionId) || (centreId && !SAFE_ID_REGEX.test(centreId))) {
      res.status(400).json({ ok: false, error: 'Invalid inspectionId or centreId format.' });
      return;
    }
    if (!ALLOWED_CATEGORIES.has(category)) {
      res.status(400).json({ ok: false, error: 'Invalid media category.' });
      return;
    }

    let mimeType = String(body.contentType || '').trim().toLowerCase();
    let rawBase64 = String(body.base64Data || '').trim();

    if (typeof body.dataUrl === 'string' && body.dataUrl.includes(',')) {
      const [header, b64] = body.dataUrl.split(',', 2);
      const mimeMatch = header.match(/data:([^;]+);base64/i);
      if (mimeMatch) mimeType = mimeMatch[1].toLowerCase();
      rawBase64 = b64 || '';
    }

    const ext = ALLOWED_MIME_EXT[mimeType];
    if (!ext || !rawBase64) {
      res.status(400).json({
        ok: false,
        error: 'Unsupported media format or empty payload. Allowed: JPEG, PNG, WEBP, PDF.',
      });
      return;
    }

    const buffer = Buffer.from(rawBase64, 'base64');
    if (buffer.length === 0 || buffer.length > 10 * 1024 * 1024) {
      res.status(400).json({
        ok: false,
        error: 'Uploaded file is empty or exceeds the 10MB server limit.',
      });
      return;
    }

    const rawBaseName = path.basename(String(body.fileName || 'capture'), path.extname(String(body.fileName || '')));
    const cleanBase = rawBaseName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'media';
    const token = crypto.randomBytes(6).toString('hex');
    const finalFileName = `${cleanBase}_${token}.${ext}`;

    const targetDir = path.resolve(SERVER_UPLOADS_ROOT, orgId, inspectionId, category);
    if (!targetDir.startsWith(SERVER_UPLOADS_ROOT + path.sep)) {
      res.status(400).json({ ok: false, error: 'Invalid upload directory path.' });
      return;
    }

    try {
      fs.mkdirSync(targetDir, { recursive: true });
      const targetFile = path.resolve(targetDir, finalFileName);
      if (!targetFile.startsWith(targetDir + path.sep)) {
        res.status(400).json({ ok: false, error: 'Invalid target file path.' });
        return;
      }
      fs.writeFileSync(targetFile, buffer);

      const downloadUrl = `/api/media/files/${orgId}/${inspectionId}/${category}/${finalFileName}`;
      const storagePath = `server://organizations/${orgId}/centres/${centreId || 'centre'}/inspections/${inspectionId}/${category}/${finalFileName}`;
      res.json({
        ok: true,
        storagePath,
        downloadUrl,
        byteSize: buffer.length,
        contentType: mimeType,
        uploadedBy: decoded.email,
        uploadedAt: new Date().toISOString(),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to persist uploaded file on server.',
      });
    }
  });

  // Serve Uploaded Inspection Media Files Securely
  app.get('/api/media/files/:orgId/:inspectionId/:category/:fileName', (req, res) => {
    const { orgId, inspectionId, category, fileName } = req.params;
    if (
      !ALLOWED_ORGS.has(orgId) ||
      !SAFE_ID_REGEX.test(inspectionId) ||
      !ALLOWED_CATEGORIES.has(category) ||
      !SAFE_FILE_REGEX.test(fileName) ||
      fileName.includes('..')
    ) {
      res.status(400).json({ ok: false, error: 'Invalid file request.' });
      return;
    }

    const filePath = path.resolve(SERVER_UPLOADS_ROOT, orgId, inspectionId, category, fileName);
    if (!filePath.startsWith(SERVER_UPLOADS_ROOT + path.sep) || !fs.existsSync(filePath)) {
      res.status(404).json({ ok: false, error: 'Media file not found.' });
      return;
    }

    const ext = path.extname(fileName).toLowerCase();
    const mimeMap: Record<string, string> = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp',
      '.pdf': 'application/pdf',
    };
    res.setHeader('Content-Type', mimeMap[ext] || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(filePath);
  });

  app.get('/api/maps-config', (_req, res) => {
    const apiKey =
      process.env.VITE_GOOGLE_MAPS_API_KEY ||
      process.env.GOOGLE_MAPS_API_KEY ||
      '';
    res.json({ apiKey });
  });

  app.get('/api/emails/provider-status', (_req, res) => {
    const serverProvider = getActiveEmailProvider();
    res.json({
      configured: serverProvider !== 'none',
      gmailOAuthSupported: true,
      provider: serverProvider !== 'none' ? serverProvider : 'gmail',
      activeProvider: serverProvider,
      senderFrom:
        process.env.EMAIL_FROM?.trim() ||
        process.env.SUPER_ADMIN_ALERT_EMAIL?.trim() ||
        'krishnamondal5452@gmail.com',
      superAdminAlertEmail:
        process.env.SUPER_ADMIN_ALERT_EMAIL || 'krishnamondal5452@gmail.com',
    });
  });

  // Server-side geofence calculation and suspicious signal heuristic review
  app.post('/api/geofence/verify', (req, res) => {
    const body = (req.body || {}) as GeofenceVerifyBody;
    const {
      targetLat,
      targetLng,
      currentLat,
      currentLng,
      accuracyMeters,
      maxRadiusMeters = 50,
      maxAccuracyMeters = 120,
      previousLat,
      previousLng,
      previousTimestamp,
    } = body;

    if (
      typeof currentLat !== 'number' ||
      typeof currentLng !== 'number' ||
      !Number.isFinite(currentLat) ||
      !Number.isFinite(currentLng)
    ) {
      res.status(400).json({
        valid: false,
        error: 'Valid GPS coordinates (currentLat, currentLng) are required.',
      });
      return;
    }

    const suspiciousFlags: string[] = [];
    const acc =
      typeof accuracyMeters === 'number' && Number.isFinite(accuracyMeters)
        ? accuracyMeters
        : 9999;

    if (acc > maxAccuracyMeters) {
      suspiciousFlags.push(
        `Low GPS precision (${Math.round(acc)}m exceeds ${maxAccuracyMeters}m threshold)`
      );
    }
    if (acc === 0) {
      suspiciousFlags.push('Zero-meter synthetic accuracy reported');
    }
    if (Math.abs(currentLat) < 0.0001 && Math.abs(currentLng) < 0.0001) {
      suspiciousFlags.push('Null Island (0,0) coordinates detected');
    }

    if (
      typeof previousLat === 'number' &&
      typeof previousLng === 'number' &&
      previousTimestamp
    ) {
      const elapsedSec =
        (Date.now() - new Date(previousTimestamp).getTime()) / 1000;
      if (elapsedSec > 0 && elapsedSec < 600) {
        const jumpDist = calculateHaversineMeters(
          previousLat,
          previousLng,
          currentLat,
          currentLng
        );
        const speedMps = jumpDist / elapsedSec;
        if (speedMps > 80 && jumpDist > 500) {
          suspiciousFlags.push(
            `Impossible location jump detected (${Math.round(jumpDist)}m in ${Math.round(elapsedSec)}s)`
          );
        }
      }
    }

    if (
      typeof targetLat !== 'number' ||
      typeof targetLng !== 'number' ||
      !Number.isFinite(targetLat) ||
      !Number.isFinite(targetLng)
    ) {
      res.json({
        valid: acc <= maxAccuracyMeters,
        mode: 'initial_capture',
        distanceMeters: 0,
        withinRadius: true,
        accuracyMeters: acc,
        suspiciousFlags,
        verifiedAt: new Date().toISOString(),
      });
      return;
    }

    const distanceMeters = calculateHaversineMeters(
      targetLat,
      targetLng,
      currentLat,
      currentLng
    );
    const withinRadius = distanceMeters <= maxRadiusMeters;
    const valid = withinRadius && acc <= maxAccuracyMeters;

    res.json({
      valid,
      mode: 'geofence_check',
      distanceMeters,
      maxRadiusMeters,
      withinRadius,
      accuracyMeters: acc,
      suspiciousFlags,
      statusLabel: withinRadius ? 'WITHIN_RADIUS' : 'OUT_OF_LOCATION',
      verifiedAt: new Date().toISOString(),
    });
  });

  // Protected Automatic PDF Email Dispatch & Manual Resend Endpoint
  app.post('/api/submissions/email-dispatch', async (req, res) => {
    const decoded = await verifyBearerToken(req, res);
    if (!decoded) return;

    const body = (req.body || {}) as EmailDispatchBody;
    const gmailAccessToken = String(req.headers['x-workspace-access-token'] || '').trim() || undefined;
    const idempotencyKey = String(body.idempotencyKey || `${body.inspectionId}_submission`).trim();
    const recipients = sanitizeRecipients(body.recipients);
    if (recipients.length === 0) {
      res.status(400).json({ ok: false, error: 'At least one valid recipient email is required.' });
      return;
    }

    if (!body.forceResend && deliveredIdempotencyCache.has(idempotencyKey)) {
      const cached = deliveredIdempotencyCache.get(idempotencyKey)!;
      res.json({ ...cached, idempotentHit: true });
      return;
    }

    const subject =
      String(body.subject || '').trim() ||
      `Centre Inspection Submitted Successfully – ${body.centreCode || 'CENTRE'} – ${body.inspectionDisplayId || body.inspectionId || 'ID'}`;

    const textBody =
      String(body.textBody || '').trim() ||
      `Inspection ${body.inspectionDisplayId || body.inspectionId} for ${body.centreName || body.centreCode} has been submitted and archived.`;

    const htmlBody =
      String(body.htmlBody || '').trim() ||
      `<p>${textBody.replace(/\n/g, '<br/>')}</p>`;

    const result = await sendEmailViaConfiguredProvider({
      recipients,
      subject,
      htmlBody,
      textBody,
      pdfFileName: body.pdfFileName,
      pdfBase64: body.pdfBase64,
      gmailAccessToken,
      senderEmail: decoded.email,
      senderName: body.senderName,
    });

    if (result.ok) {
      deliveredIdempotencyCache.set(idempotencyKey, result);
    }

    res.json({
      ...result,
      providerMessageId: result.messageId,
      idempotencyKey,
      idempotentHit: false,
    });
  });

  app.post('/api/emails/resend', async (req, res) => {
    const decoded = await verifyBearerToken(req, res);
    if (!decoded) return;

    const body = (req.body || {}) as EmailDispatchBody;
    const gmailAccessToken = String(req.headers['x-workspace-access-token'] || '').trim() || undefined;
    const recipients = sanitizeRecipients(body.recipients);
    if (recipients.length === 0) {
      res.status(400).json({ ok: false, error: 'At least one valid recipient email is required.' });
      return;
    }
    const idempotencyKey = String(body.idempotencyKey || `${body.inspectionId}_submission`).trim();
    const subject =
      String(body.subject || '').trim() ||
      `Centre Inspection Submitted Successfully – ${body.centreCode || 'CENTRE'} – ${body.inspectionDisplayId || body.inspectionId || 'ID'}`;
    const textBody = String(body.textBody || 'Official inspection submission notification.');
    const htmlBody = String(body.htmlBody || `<p>${textBody}</p>`);

    const result = await sendEmailViaConfiguredProvider({
      recipients,
      subject,
      htmlBody,
      textBody,
      pdfFileName: body.pdfFileName,
      pdfBase64: body.pdfBase64,
      gmailAccessToken,
      senderEmail: decoded.email,
      senderName: body.senderName,
    });

    if (result.ok) {
      deliveredIdempotencyCache.set(idempotencyKey, result);
    }

    res.json({
      ...result,
      providerMessageId: result.messageId,
      idempotencyKey,
      forcedResend: true,
    });
  });

  // Honest general email notification route
  app.post('/api/notifications/email', async (req, res) => {
    const { to, subject, body } = (req.body || {}) as {
      to?: string;
      subject?: string;
      body?: string;
    };
    const recipients = sanitizeRecipients(to ? [to] : []);
    const activeProvider = getActiveEmailProvider();
    if (activeProvider === 'none' || recipients.length === 0) {
      res.json({
        delivered: false,
        provider: activeProvider,
        smtpConfigured: activeProvider !== 'none',
        recipient: to || '',
        subject: subject || '',
        reason:
          activeProvider === 'none'
            ? 'Email provider secrets (RESEND_API_KEY / SENDGRID_API_KEY / SMTP_*) are not configured. Saved as in-app notification.'
            : 'No valid recipient email specified.',
      });
      return;
    }

    const delivery = await sendEmailViaConfiguredProvider({
      recipients,
      subject: subject || 'CBMCE & CBVSD Notification',
      textBody: body || '',
      htmlBody: `<p>${String(body || '').replace(/\n/g, '<br/>')}</p>`,
    });

    res.json({
      delivered: delivery.ok,
      provider: delivery.provider,
      messageId: delivery.messageId,
      recipient: recipients[0],
      subject: subject || '',
      reason: delivery.ok
        ? `Delivered via ${delivery.provider} (${delivery.messageId}).`
        : delivery.error || 'Email delivery failed.',
    });
  });

  // Optional Resend Webhook receiver for delivery receipts
  app.post('/api/webhooks/resend', (req, res) => {
    const expectedSecret = process.env.RESEND_WEBHOOK_SECRET;
    if (expectedSecret) {
      const sig = req.headers['svix-signature'] || req.headers['x-webhook-secret'];
      if (!sig) {
        res.status(401).json({ ok: false, error: 'Missing webhook signature header.' });
        return;
      }
    }
    res.json({ received: true, type: (req.body as { type?: string })?.type || 'unknown' });
  });

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
