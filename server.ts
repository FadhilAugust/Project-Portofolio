import 'dotenv/config';
import express, { Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  escapeHtml,
  validateCommentForm,
  isValidOtpCode,
} from './src/utils/commentsLogic.ts';
import { CommentsStore, StoredComment, sha256Hex } from './src/server/commentsStore.ts';

const PORT = Number(process.env.PORT || 3000);
const BASE_PATH = '/Project-Portofolio';
const OWNER_EMAIL = (process.env.OWNER_EMAIL || 'fadhilnadif46@gmail.com').trim();
const FROM_EMAIL = (process.env.FROM_EMAIL || 'Augusta Portfolio <onboarding@resend.dev>').trim();
const RESEND_API_KEY = (process.env.RESEND_API_KEY || '').trim();
const ADMIN_PASSCODE = (process.env.ADMIN_PASSCODE || '').trim();
const ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGIN || 'https://fadhilaugust.github.io')
    .split(',')
    .map(s => s.trim().replace(/\/$/, ''))
    .filter(Boolean)
);

const store = new CommentsStore(
  path.resolve(process.cwd(), 'data'),
  process.env.MODERATOR_SECRET || undefined
);

function formatWibAndUtc(iso: string): string {
  const date = new Date(iso);
  const wib = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
  return `${wib} WIB (${date.toISOString()})`;
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function isLocalHost(host: string): boolean {
  const clean = host.toLowerCase().split(':')[0];
  return clean === 'localhost' || clean === '127.0.0.1' || clean === '0.0.0.0' || clean === '::1';
}

function getBaseUrl(req: Request): string {
  const configuredPublicUrl = (process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
  if (configuredPublicUrl && /^https?:\/\//i.test(configuredPublicUrl)) {
    return configuredPublicUrl;
  }

  const rawProto = typeof req.headers['x-forwarded-proto'] === 'string'
    ? req.headers['x-forwarded-proto'].split(',')[0].trim()
    : req.protocol || 'http';
  const rawHost = typeof req.headers['x-forwarded-host'] === 'string'
    ? req.headers['x-forwarded-host'].split(',')[0].trim()
    : (req.get('host') || '').trim();

  if (rawHost && !isLocalHost(rawHost)) {
    const safeProto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https';
    return `${safeProto}://${rawHost}`;
  }

  const envAppUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envAppUrl && /^https?:\/\//i.test(envAppUrl)) {
    return envAppUrl;
  }

  return `http://${rawHost || `localhost:${PORT}`}`;
}

function getRequestOriginUrl(req: Request): string {
  const rawProto = typeof req.headers['x-forwarded-proto'] === 'string'
    ? req.headers['x-forwarded-proto'].split(',')[0].trim()
    : req.protocol || 'http';
  const rawHost = typeof req.headers['x-forwarded-host'] === 'string'
    ? req.headers['x-forwarded-host'].split(',')[0].trim()
    : (req.get('host') || `localhost:${PORT}`).trim();
  const safeProto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'http';
  return `${safeProto}://${rawHost}`;
}

function getBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  return authHeader.slice(7).trim() || null;
}

function applyCors(req: Request, res: Response): void {
  const origin = req.headers.origin;
  if (!origin) return;
  const normalized = origin.replace(/\/$/, '');
  const selfOrigin = getRequestOriginUrl(req).replace(/\/$/, '');
  const publicOrigin = getBaseUrl(req).replace(/\/$/, '');
  if (normalized === selfOrigin || normalized === publicOrigin || ALLOWED_ORIGINS.has(normalized)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }
}

async function sendResendEmail(payload: {
  from: string;
  to: string[];
  reply_to?: string;
  subject: string;
  html: string;
  text: string;
}): Promise<void> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Resend API error (${res.status}): ${errText.slice(0, 180)}`);
  }
}

async function dispatchOwnerEmailViaFormSubmit(
  comment: StoredComment,
  approveUrl: string,
  rejectUrl: string,
  moderationPanelUrl: string,
  refererUrl: string
): Promise<{ delivered: boolean; channel: 'formsubmit'; note?: string }> {
  // Hardcoded trusted host (FormSubmit) — never accepts user-controlled URLs
  const endpoint = `https://formsubmit.co/ajax/${encodeURIComponent(OWNER_EMAIL)}`;
  const timestamp = formatWibAndUtc(comment.createdAt);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Referer: refererUrl,
      },
      body: JSON.stringify({
        Nama: comment.fullName,
        'Email Pengirim': comment.email,
        'Halaman / Proyek': `${comment.project}${comment.pageUrl ? ` (${comment.pageUrl})` : ''}`,
        Timestamp: timestamp,
        'Isi Komentar': comment.message,
        'ACC & Tampilkan Publik (Klik Link)': approveUrl,
        'Tolak / Sembunyikan (Klik Link)': rejectUrl,
        'Panel Moderasi (Alternatif)': moderationPanelUrl,
        _replyto: comment.email,
        _subject: `[Komentar Portofolio] ${comment.fullName} — ${comment.project}`,
        _template: 'table',
        _captcha: 'false',
      }),
      signal: AbortSignal.timeout(7000),
    });
    const data = (await res.json().catch(() => ({}))) as { success?: string | boolean; message?: string };
    const ok = res.ok && (data.success === true || data.success === 'true');
    return {
      delivered: ok,
      channel: 'formsubmit',
      note: data.message,
    };
  } catch (err) {
    return {
      delivered: false,
      channel: 'formsubmit',
      note: err instanceof Error ? err.message : 'Timeout mengirim email',
    };
  }
}

async function notifyOwnerOfComment(
  comment: StoredComment,
  req: Request
): Promise<{ delivered: boolean; channel: 'resend' | 'formsubmit'; note?: string }> {
  const baseUrl = getBaseUrl(req);
  const { approveToken, rejectToken } = store.createModerationTokens(comment.id);
  // Path-based URLs (no ? or & characters) prevent email clients / FormSubmit from breaking or escaping query strings
  const approveUrl = `${baseUrl}/api/comments/acc/${encodeURIComponent(comment.id)}/${encodeURIComponent(approveToken)}`;
  const rejectUrl = `${baseUrl}/api/comments/tolak/${encodeURIComponent(comment.id)}/${encodeURIComponent(rejectToken)}`;
  const moderationPanelUrl = `${baseUrl}${BASE_PATH}/#moderasi`;
  const formattedTime = formatWibAndUtc(comment.createdAt);

  if (RESEND_API_KEY) {
    await sendResendEmail({
      from: FROM_EMAIL,
      to: [OWNER_EMAIL],
      reply_to: comment.email,
      subject: `[Komentar Portofolio Terverifikasi] ${comment.fullName} — ${comment.project}`,
      html: `
        <div style="font-family:Inter,Arial,sans-serif;background:#f4f7f5;padding:24px;color:#0d1f17;">
          <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #d5e3dc;border-radius:12px;overflow:hidden;">
            <div style="background:#062116;color:#f3faf6;padding:20px 24px;">
              <p style="margin:0 0 6px;font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#9edbc0;">Notifikasi Komentar Terverifikasi</p>
              <h2 style="margin:0;font-size:19px;">Pesan Baru dari ${escapeHtml(comment.fullName)}</h2>
            </div>
            <div style="padding:22px 24px;font-size:14px;line-height:1.6;">
              <table style="width:100%;border-collapse:collapse;margin-bottom:18px;">
                <tr><td style="padding:6px 0;color:#4a665a;width:150px;"><strong>Nama</strong></td><td style="padding:6px 0;">${escapeHtml(comment.fullName)}</td></tr>
                <tr><td style="padding:6px 0;color:#4a665a;"><strong>Email Pengirim</strong></td><td style="padding:6px 0;"><a href="mailto:${escapeHtml(comment.email)}" style="color:#0b5d3b;">${escapeHtml(comment.email)}</a></td></tr>
                <tr><td style="padding:6px 0;color:#4a665a;"><strong>Halaman / Proyek</strong></td><td style="padding:6px 0;">${escapeHtml(comment.project)}</td></tr>
                <tr><td style="padding:6px 0;color:#4a665a;"><strong>Timestamp</strong></td><td style="padding:6px 0;">${escapeHtml(formattedTime)}</td></tr>
              </table>
              <div style="background:#f2f8f5;border:1px solid #d7e8df;border-radius:8px;padding:14px 16px;margin-bottom:20px;white-space:pre-wrap;">${escapeHtml(comment.message)}</div>
              <div>
                <a href="${approveUrl}" style="display:inline-block;background:#0b5d3b;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:8px;font-weight:600;font-size:13px;margin-right:8px;">ACC &amp; Tampilkan Publik</a>
                <a href="${rejectUrl}" style="display:inline-block;background:#f3e4e4;color:#8e1e1e;text-decoration:none;padding:10px 16px;border-radius:8px;font-weight:600;font-size:13px;">Tolak / Sembunyikan</a>
              </div>
            </div>
          </div>
        </div>
      `,
      text: [
        'Notifikasi Komentar Portofolio',
        `Nama: ${comment.fullName}`,
        `Email Pengirim: ${comment.email}`,
        `Halaman / Proyek: ${comment.project}`,
        `Timestamp: ${formattedTime}`,
        '',
        comment.message,
        '',
        `ACC & Tampilkan Publik: ${approveUrl}`,
        `Tolak / Sembunyikan: ${rejectUrl}`,
        `Panel Moderasi: ${moderationPanelUrl}`,
      ].join('\n'),
    });
    return { delivered: true, channel: 'resend' };
  }

  return dispatchOwnerEmailViaFormSubmit(
    comment,
    approveUrl,
    rejectUrl,
    moderationPanelUrl,
    `${baseUrl}${BASE_PATH}/`
  );
}

function buildCommentsRouter(): express.Router {
  const router = express.Router();

  router.use((req, res, next) => {
    applyCors(req, res);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Public capabilities & status (no secrets exposed)
  router.get('/status', (_req, res) => {
    res.json({
      live: true,
      otpEnabled: Boolean(RESEND_API_KEY),
      emailChannel: RESEND_API_KEY ? 'resend' : 'formsubmit',
      ownerEmail: OWNER_EMAIL,
      adminConfigured: store.hasAdminConfigured(ADMIN_PASSCODE),
    });
  });

  // Public approved comments — NEVER includes visitor emails
  router.get('/', (_req, res) => {
    res.json({ comments: store.getPublicComments(50) });
  });

  // Step 1 (or Direct Submit when Resend OTP is not configured)
  router.post('/request-otp', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const validation = validateCommentForm({
      fullName: String(body.fullName ?? ''),
      email: String(body.email ?? ''),
      message: String(body.message ?? ''),
      project: String(body.project ?? 'Studio Hero'),
      privacyConsent: body.privacyConsent === true,
      honeypot: String(body.company_website ?? ''),
    });

    // Silent bot trap
    if (validation.isBotTrap) {
      res.json({ mode: 'direct', status: 'pending_moderation', emailDelivered: true });
      return;
    }
    if (!validation.valid) {
      const firstErr = Object.values(validation.errors)[0] || 'Data komentar tidak valid.';
      res.status(400).json({ error: firstErr, errors: validation.errors });
      return;
    }

    const ipKey = `ip:${sha256Hex(getClientIp(req))}`;
    const emailKey = `em:${sha256Hex(validation.sanitized.email)}`;
    const ipLimit = store.checkAndRecordRateLimit(ipKey);
    if (!ipLimit.allowed) {
      res.status(429).json({
        error: `Terlalu banyak permintaan dari koneksi ini. Coba lagi dalam ${Math.ceil(ipLimit.retryAfterSec / 60)} menit.`,
      });
      return;
    }
    const emailLimit = store.checkAndRecordRateLimit(emailKey);
    if (!emailLimit.allowed) {
      res.status(429).json({
        error: `Batas pengiriman untuk email ini tercapai. Coba lagi dalam ${Math.ceil(emailLimit.retryAfterSec / 60)} menit.`,
      });
      return;
    }

    const payload = {
      ...validation.sanitized,
      pageUrl: typeof body.pageUrl === 'string' ? body.pageUrl.slice(0, 300) : '',
    };

    // If Resend API key is configured -> full 6-digit OTP email verification flow
    if (RESEND_API_KEY) {
      const { challengeId, otp, expiresInSec } = store.createOtpChallenge(payload);
      try {
        await sendResendEmail({
          from: FROM_EMAIL,
          to: [payload.email],
          subject: `Kode Verifikasi Komentar Anda: ${otp}`,
          html: `
            <div style="font-family:Inter,Arial,sans-serif;background:#062116;color:#f3faf6;padding:28px;border-radius:12px;max-width:520px;margin:0 auto;">
              <p style="font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:#a9dec7;margin:0 0 12px;">Verifikasi Email Pengunjung</p>
              <h2 style="margin:0 0 12px;font-size:20px;color:#ffffff;">Halo ${escapeHtml(payload.fullName)},</h2>
              <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#d6eee3;">
                Masukkan kode 6 digit berikut untuk memverifikasi email asli Anda sebelum komentar untuk <strong>${escapeHtml(payload.project)}</strong> dikirimkan:
              </p>
              <div style="background:#0c2e1f;border:1px solid rgba(207,238,224,0.28);border-radius:10px;padding:18px;text-align:center;margin:0 0 18px;">
                <span style="font-size:32px;font-weight:700;letter-spacing:0.28em;color:#cfeee0;">${escapeHtml(otp)}</span>
              </div>
              <p style="margin:0;font-size:12px;color:#9cc2b1;">Kode berlaku 10 menit. Alamat email Anda tidak pernah dipublikasikan.</p>
            </div>
          `,
          text: `Halo ${payload.fullName},\n\nKode verifikasi komentar Anda (berlaku 10 menit): ${otp}\nProyek: ${payload.project}`,
        });
        res.json({ mode: 'otp', challengeId, expiresInSec });
        return;
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Gagal mengirim email OTP melalui Resend.',
        });
        return;
      }
    }

    // Otherwise -> persist immediately in server DB (pending moderation) + dispatch real owner email to fadhilnadif46@gmail.com via FormSubmit
    const saved = store.addPendingComment(payload);
    const emailResult = await notifyOwnerOfComment(saved, req);

    res.json({
      mode: 'direct',
      status: 'pending_moderation',
      id: saved.id,
      createdAt: saved.createdAt,
      ownerEmail: OWNER_EMAIL,
      emailDelivered: emailResult.delivered,
      emailChannel: emailResult.channel,
      emailNote: emailResult.note || null,
    });
  });

  // Step 2: Verify 6-digit OTP when RESEND_API_KEY is active
  router.post('/verify-otp', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const challengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
    const otp = typeof body.otp === 'string' ? body.otp.trim() : '';
    if (!challengeId || !isValidOtpCode(otp)) {
      res.status(400).json({ error: 'Kode verifikasi harus terdiri dari 6 digit angka.' });
      return;
    }

    const verified = store.verifyOtpChallenge(challengeId, otp);
    if (!verified.ok) {
      res.status(verified.status).json({ error: verified.error });
      return;
    }

    const emailResult = await notifyOwnerOfComment(verified.comment, req);
    res.json({
      status: 'pending_moderation',
      id: verified.comment.id,
      createdAt: verified.comment.createdAt,
      ownerEmail: OWNER_EMAIL,
      emailDelivered: emailResult.delivered,
      emailChannel: emailResult.channel,
    });
  });

  function renderModerationPage(opts: {
    status: number;
    kicker: string;
    title: string;
    bodyHtml: string;
    portfolioHref: string;
    ctaLabel?: string;
  }): string {
    const cta = opts.ctaLabel
      ? `<div style="margin-top:20px;"><a href="${escapeHtml(opts.portfolioHref)}" style="display:inline-block;background:#cfeee0;color:#062116;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:700;font-size:13.5px;">${escapeHtml(opts.ctaLabel)}</a></div>`
      : '';
    return `<!doctype html>
<html lang="id"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>${escapeHtml(opts.title)} — Augusta Studio</title></head>
<body style="font-family:Inter,system-ui,-apple-system,sans-serif;background:#062116;color:#f3faf6;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px;box-sizing:border-box;">
  <main style="width:100%;max-width:500px;background:#0c2e1f;border:1px solid rgba(207,238,224,0.22);border-radius:10px;padding:26px;box-shadow:0 20px 50px rgba(0,0,0,0.36);">
    <p style="margin:0 0 8px;font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#9edbc0;">${escapeHtml(opts.kicker)}</p>
    <h1 style="margin:0 0 12px;font-size:21px;line-height:1.25;">${escapeHtml(opts.title)}</h1>
    ${opts.bodyHtml}
    ${cta}
  </main>
</body></html>`;
  }

  function handleSignedEmailModeration(
    req: Request,
    res: Response,
    id: string,
    action: 'approve' | 'reject' | null,
    token: string
  ): void {
    // Never mutate state on HEAD requests (protects against email link scanners / prefetchers)
    if (req.method === 'HEAD') {
      res.status(200).end();
      return;
    }

    const publicCommentsHref = `${BASE_PATH}/#komentar-publik`;
    const moderationHref = `${BASE_PATH}/#moderasi`;

    if (!id || !action || !token) {
      res.status(400).type('html').send(
        renderModerationPage({
          status: 400,
          kicker: 'Moderasi Komentar',
          title: 'Tautan Moderasi Tidak Lengkap',
          bodyHtml:
            '<p style="margin:0;font-size:14px;line-height:1.55;color:#c2e1d2;">Pastikan Anda membuka seluruh tautan dari email tanpa terpotong, atau gunakan panel moderasi.</p>',
          portfolioHref: moderationHref,
          ctaLabel: 'Buka Panel Moderasi',
        })
      );
      return;
    }

    if (!store.verifyModerationToken(id, action, token)) {
      res.status(403).type('html').send(
        renderModerationPage({
          status: 403,
          kicker: 'Moderasi Komentar',
          title: 'Token Moderasi Tidak Sah',
          bodyHtml:
            '<p style="margin:0;font-size:14px;line-height:1.55;color:#c2e1d2;">Tautan ini tidak cocok dengan komentar yang tersimpan. Anda tetap dapat menyetujui komentar melalui panel moderasi pemilik.</p>',
          portfolioHref: moderationHref,
          ctaLabel: 'Buka Panel Moderasi',
        })
      );
      return;
    }

    const updated = store.moderateComment(id, action);
    if (!updated) {
      res.status(404).type('html').send(
        renderModerationPage({
          status: 404,
          kicker: 'Moderasi Komentar',
          title: 'Komentar Tidak Ditemukan',
          bodyHtml:
            '<p style="margin:0;font-size:14px;line-height:1.55;color:#c2e1d2;">Komentar mungkin sudah dihapus sebelumnya.</p>',
          portfolioHref: publicCommentsHref,
          ctaLabel: 'Kembali ke Portofolio',
        })
      );
      return;
    }

    const isApprove = action === 'approve';
    const title = isApprove
      ? 'Komentar Disetujui & Tampil di Publik'
      : 'Komentar Ditolak / Disembunyikan';
    const statusNote = isApprove
      ? 'Komentar ini kini sudah muncul di daftar Komentar Publik portofolio. Email pengirim tetap privat.'
      : 'Komentar ini disembunyikan dan tidak ditampilkan ke pengunjung publik.';

    res.status(200).type('html').send(
      renderModerationPage({
        status: 200,
        kicker: `Moderasi Portofolio · ${OWNER_EMAIL}`,
        title,
        bodyHtml: `
          <div style="background:#071e14;border:1px solid rgba(207,238,224,0.16);border-radius:6px;padding:14px 16px;margin:0 0 14px;">
            <p style="margin:0 0 6px;font-size:14px;color:#eef7f2;"><strong>${escapeHtml(updated.fullName)}</strong> · <span style="color:#9ec0b0;">${escapeHtml(updated.project)}</span></p>
            <p style="margin:0;font-size:13.5px;line-height:1.55;color:#d6eee3;white-space:pre-wrap;word-break:break-word;">${escapeHtml(updated.message)}</p>
          </div>
          <p style="margin:0;font-size:12.5px;line-height:1.5;color:#9ec0b0;">${escapeHtml(statusNote)}</p>
        `,
        portfolioHref: publicCommentsHref,
        ctaLabel: isApprove ? 'Lihat di Komentar Publik' : 'Kembali ke Portofolio',
      })
    );
  }

  // Clean path-based one-click email moderation routes (email-client & FormSubmit safe)
  router.get('/acc/:id/:token', (req, res) => {
    handleSignedEmailModeration(req, res, String(req.params.id || ''), 'approve', String(req.params.token || ''));
  });

  router.get('/tolak/:id/:token', (req, res) => {
    handleSignedEmailModeration(req, res, String(req.params.id || ''), 'reject', String(req.params.token || ''));
  });

  // Backwards-compatible query-based signed email moderation link
  router.get('/moderate', (req, res) => {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    const action = req.query.action === 'approve' || req.query.action === 'reject' ? req.query.action : null;
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    handleSignedEmailModeration(req, res, id, action, token);
  });

  // --- Owner Moderator Auth & Live Moderation Panel (in-memory Bearer token) ---
  router.post('/admin/setup', (req, res) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const result = store.claimFirstRunAdminPasscode(passcode, ADMIN_PASSCODE);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ token: result.token, ownerEmail: OWNER_EMAIL });
  });

  router.post('/admin/login', (req, res) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const result = store.loginAdmin(passcode, ADMIN_PASSCODE);
    if (!result.ok) {
      res.status(401).json({ error: result.error });
      return;
    }
    res.json({ token: result.token, ownerEmail: OWNER_EMAIL });
  });

  router.post('/admin/logout', (req, res) => {
    store.revokeAdminToken(getBearerToken(req));
    res.json({ ok: true });
  });

  router.get('/admin/comments', (req, res) => {
    const token = getBearerToken(req);
    if (!store.verifyAdminToken(token)) {
      res.status(401).json({ error: 'Sesi moderator tidak valid atau sudah berakhir.' });
      return;
    }
    res.json({
      ownerEmail: OWNER_EMAIL,
      comments: store.getAllCommentsForAdmin(100),
    });
  });

  router.post('/admin/moderate', (req, res) => {
    const token = getBearerToken(req);
    if (!store.verifyAdminToken(token)) {
      res.status(401).json({ error: 'Sesi moderator tidak valid atau sudah berakhir.' });
      return;
    }
    const id = typeof req.body?.id === 'string' ? req.body.id : '';
    const action = req.body?.action;
    if (!id || (action !== 'approve' && action !== 'reject' && action !== 'delete')) {
      res.status(400).json({ error: 'Permintaan moderasi tidak valid.' });
      return;
    }
    if (action === 'delete') {
      const deleted = store.deleteComment(id);
      if (!deleted) {
        res.status(404).json({ error: 'Komentar tidak ditemukan.' });
        return;
      }
      res.json({ ok: true, id, action });
      return;
    }
    const updated = store.moderateComment(id, action);
    if (!updated) {
      res.status(404).json({ error: 'Komentar tidak ditemukan.' });
      return;
    }
    res.json({
      ok: true,
      comment: {
        id: updated.id,
        fullName: updated.fullName,
        email: updated.email,
        project: updated.project,
        message: updated.message,
        pageUrl: updated.pageUrl,
        createdAt: updated.createdAt,
        status: updated.status,
        moderatedAt: updated.moderatedAt,
      },
    });
  });

  return router;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '32kb' }));

  const commentsRouter = buildCommentsRouter();
  app.use('/api/comments', commentsRouter);
  app.use(`${BASE_PATH}/api/comments`, commentsRouter);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(BASE_PATH, express.static(distDir));
    app.get('/', (_req, res) => res.redirect(`${BASE_PATH}/`));
    app.get(`${BASE_PATH}/*`, (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Portfolio server running at http://localhost:${PORT}${BASE_PATH}/ (owner: ${OWNER_EMAIL})`);
  });
}

startServer().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
