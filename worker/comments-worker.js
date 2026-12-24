/**
 * Cloudflare Worker — Visitor Comments with 6-Digit OTP Verification,
 * Owner Email Notification (Resend), Private Moderation, and Public Feed.
 *
 * Environment bindings (wrangler.toml / Cloudflare Dashboard):
 *  - COMMENTS_KV (KV Namespace)
 *  - RESEND_API_KEY (Secret)
 *  - MODERATOR_SECRET (Secret — random 32+ char string for HMAC-SHA256)
 *  - OWNER_EMAIL (Var, e.g. "YOUR_OWNER_EMAIL@example.com")
 *  - FROM_EMAIL (Var, e.g. "Portfolio Comments <onboarding@resend.dev>")
 *  - ALLOWED_ORIGIN (Var, e.g. "https://fadhilaugust.github.io")
 *  - PUBLIC_BASE_URL (Var, e.g. "YOUR_API_KEY_OR_ENDPOINT")
 */

const OTP_TTL_SECONDS = 600; // 10 minutes
const OTP_MAX_ATTEMPTS = 5;
const RATE_WINDOW_SECONDS = 900; // 15 minutes
const RATE_MAX_REQUESTS = 3;
const MAX_PUBLIC_COMMENTS = 50;

const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;

const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com',
  'guerrillamail.com',
  'guerrillamail.net',
  'guerrillamail.org',
  'sharklasers.com',
  'grr.la',
  '10minutemail.com',
  '10minutemail.net',
  'temp-mail.org',
  'tempmail.com',
  'tempmail.net',
  'throwawaymail.com',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
  'trashmail.com',
  'trashmail.net',
  'getnada.com',
  'nada.email',
  'dispostable.com',
  'maildrop.cc',
  'mintemail.com',
  'fakeinbox.com',
  'moakt.com',
  'emailondeck.com',
  'mohmal.com',
  'tempinbox.com',
  'burnermail.io',
  'inboxbear.com',
  'mytemp.email',
  'mailnesia.com',
  'harakirimail.com',
  'spamgourmet.com',
  'tmail.ws',
  'dropmail.me',
  'tempr.email',
  'crazymailing.com',
]);

function sanitizePlainText(input, maxLen) {
  if (typeof input !== 'string') return '';
  const cleaned = input
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

function escapeHtml(input) {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getInitials(name) {
  const parts = sanitizePlainText(name, 80)
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '??';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function isDisposableEmail(email) {
  const at = email.lastIndexOf('@');
  if (at === -1) return false;
  const domain = email.slice(at + 1).toLowerCase();
  if (DISPOSABLE_DOMAINS.has(domain)) return true;
  for (const blocked of DISPOSABLE_DOMAINS) {
    if (domain.endsWith('.' + blocked)) return true;
  }
  return false;
}

function generateSixDigitOtp() {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(arr[0] % 1_000_000).padStart(6, '0');
}

async function sha256Hex(value) {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function hmacSha256Hex(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function getCorsHeaders(request, env) {
  const allowedOrigin = (env.ALLOWED_ORIGIN || 'https://fadhilaugust.github.io').replace(/\/$/, '');
  const reqOrigin = request.headers.get('Origin') || '';
  const allow = reqOrigin === allowedOrigin ? reqOrigin : allowedOrigin;
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonResponse(body, status, corsHeaders) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders,
    },
  });
}

function htmlResponse(html, status = 200) {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

async function checkAndIncrementRateLimit(kv, key) {
  const nowSec = Math.floor(Date.now() / 1000);
  const raw = await kv.get(key);
  let hits = [];
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        hits = parsed.filter((t) => typeof t === 'number' && nowSec - t < RATE_WINDOW_SECONDS);
      }
    } catch {
      hits = [];
    }
  }
  if (hits.length >= RATE_MAX_REQUESTS) {
    const oldest = hits[0];
    const retryAfterSec = Math.max(1, RATE_WINDOW_SECONDS - (nowSec - oldest));
    return { allowed: false, retryAfterSec };
  }
  hits.push(nowSec);
  await kv.put(key, JSON.stringify(hits), { expirationTtl: RATE_WINDOW_SECONDS });
  return { allowed: true, retryAfterSec: 0 };
}

async function sendResendEmail(env, payload) {
  if (!env.RESEND_API_KEY) {
    throw new Error('RESEND_API_KEY belum dikonfigurasi di environment Worker.');
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Resend API error (${res.status}): ${errText.slice(0, 200)}`);
  }
  return res.json();
}

function formatWibAndUtc(iso) {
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

async function handleGetPublicComments(env, corsHeaders) {
  const indexRaw = await env.COMMENTS_KV.get('approved_ids');
  let ids = [];
  if (indexRaw) {
    try {
      const parsed = JSON.parse(indexRaw);
      if (Array.isArray(parsed)) ids = parsed.slice(0, MAX_PUBLIC_COMMENTS);
    } catch {
      ids = [];
    }
  }

  const records = await Promise.all(
    ids.map(async (id) => {
      const raw = await env.COMMENTS_KV.get(`comment:${id}`);
      if (!raw) return null;
      try {
        const doc = JSON.parse(raw);
        if (doc.status !== 'approved') return null;
        // PRIVACY GUARANTEE: NEVER return visitor email, IP hash, or internal fields
        return {
          id: doc.id,
          name: doc.name,
          initials: doc.initials || getInitials(doc.name),
          project: doc.project,
          message: doc.message,
          createdAt: doc.createdAt,
        };
      } catch {
        return null;
      }
    })
  );

  return jsonResponse({ comments: records.filter(Boolean) }, 200, corsHeaders);
}

async function handleRequestOtp(request, env, corsHeaders) {
  const allowedOrigin = (env.ALLOWED_ORIGIN || 'https://fadhilaugust.github.io').replace(/\/$/, '');
  const reqOrigin = request.headers.get('Origin') || '';
  if (reqOrigin && reqOrigin !== allowedOrigin) {
    return jsonResponse({ error: 'Origin tidak diizinkan.' }, 403, corsHeaders);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Format payload JSON tidak valid.' }, 400, corsHeaders);
  }

  // Silent honeypot rejection (looks successful to bots without emailing anyone)
  if (typeof body.company_website === 'string' && body.company_website.trim().length > 0) {
    return jsonResponse({ challengeId: 'ok-' + crypto.randomUUID(), expiresInSec: OTP_TTL_SECONDS }, 200, corsHeaders);
  }

  const fullName = sanitizePlainText(body.fullName, 80);
  const email = sanitizePlainText(body.email, 160).toLowerCase();
  const message = sanitizePlainText(body.message, 1200);
  const project = sanitizePlainText(body.project || 'Studio Hero', 80) || 'Studio Hero';
  const pageUrl = sanitizePlainText(body.pageUrl || '', 300);
  const privacyConsent = body.privacyConsent === true;

  if (fullName.length < 2) {
    return jsonResponse({ error: 'Nama lengkap minimal 2 karakter.' }, 400, corsHeaders);
  }
  if (!EMAIL_REGEX.test(email)) {
    return jsonResponse({ error: 'Format alamat email tidak valid.' }, 400, corsHeaders);
  }
  if (isDisposableEmail(email)) {
    return jsonResponse(
      { error: 'Domain email sekali pakai (disposable) tidak diizinkan. Gunakan email aktif Anda.' },
      400,
      corsHeaders
    );
  }
  if (message.length < 10) {
    return jsonResponse({ error: 'Isi komentar minimal 10 karakter.' }, 400, corsHeaders);
  }
  if (!privacyConsent) {
    return jsonResponse({ error: 'Anda wajib menyetujui kebijakan privasi dan anti-spam.' }, 400, corsHeaders);
  }

  // Sliding-window rate limit by IP hash and email hash
  const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
  const [ipHash, emailHash] = await Promise.all([sha256Hex(clientIp), sha256Hex(email)]);

  const ipLimit = await checkAndIncrementRateLimit(env.COMMENTS_KV, `rl:ip:${ipHash}`);
  if (!ipLimit.allowed) {
    return jsonResponse(
      { error: `Terlalu banyak permintaan. Coba lagi dalam ${Math.ceil(ipLimit.retryAfterSec / 60)} menit.` },
      429,
      corsHeaders
    );
  }
  const emailLimit = await checkAndIncrementRateLimit(env.COMMENTS_KV, `rl:em:${emailHash}`);
  if (!emailLimit.allowed) {
    return jsonResponse(
      { error: `Batas pengiriman OTP untuk email ini tercapai. Coba lagi dalam ${Math.ceil(emailLimit.retryAfterSec / 60)} menit.` },
      429,
      corsHeaders
    );
  }

  const otp = generateSixDigitOtp();
  const challengeId = crypto.randomUUID();
  const otpHash = await sha256Hex(`${challengeId}:${otp}`);

  const challengeRecord = {
    challengeId,
    otpHash,
    attempts: 0,
    fullName,
    email,
    message,
    project,
    pageUrl,
    createdAt: new Date().toISOString(),
  };

  await env.COMMENTS_KV.put(`otp:${challengeId}`, JSON.stringify(challengeRecord), {
    expirationTtl: OTP_TTL_SECONDS,
  });

  const fromEmail = env.FROM_EMAIL || 'Augusta Portfolio <onboarding@resend.dev>';
  await sendResendEmail(env, {
    from: fromEmail,
    to: [email],
    subject: `Kode Verifikasi Komentar Anda: ${otp}`,
    html: `
      <div style="font-family:Inter,Arial,sans-serif;background:#062116;color:#f3faf6;padding:28px;border-radius:12px;max-width:520px;margin:0 auto;">
        <p style="font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:#a9dec7;margin:0 0 12px;">Verifikasi Email Pengunjung</p>
        <h2 style="margin:0 0 12px;font-size:20px;color:#ffffff;">Halo ${escapeHtml(fullName)},</h2>
        <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#d6eee3;">
          Gunakan kode 6 digit berikut untuk memverifikasi email asli Anda sebelum komentar pada proyek <strong>${escapeHtml(project)}</strong> dikirimkan:
        </p>
        <div style="background:#0c2e1f;border:1px solid rgba(207,238,224,0.28);border-radius:10px;padding:18px;text-align:center;margin:0 0 18px;">
          <span style="font-size:32px;font-weight:700;letter-spacing:0.28em;color:#cfeee0;">${escapeHtml(otp)}</span>
        </div>
        <p style="margin:0;font-size:12px;line-height:1.5;color:#9cc2b1;">
          Kode berlaku selama 10 menit. Alamat email Anda tidak akan pernah ditampilkan ke publik. Jika Anda tidak merasa mengirim pesan ini, abaikan email ini.
        </p>
      </div>
    `,
    text: `Halo ${fullName},\n\nKode verifikasi komentar Anda (berlaku 10 menit): ${otp}\nProyek: ${project}\n\nEmail Anda tidak akan pernah dipublikasikan.`,
  });

  return jsonResponse({ challengeId, expiresInSec: OTP_TTL_SECONDS }, 200, corsHeaders);
}

async function handleVerifyOtp(request, env, corsHeaders) {
  const allowedOrigin = (env.ALLOWED_ORIGIN || 'https://fadhilaugust.github.io').replace(/\/$/, '');
  const reqOrigin = request.headers.get('Origin') || '';
  if (reqOrigin && reqOrigin !== allowedOrigin) {
    return jsonResponse({ error: 'Origin tidak diizinkan.' }, 403, corsHeaders);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Format payload JSON tidak valid.' }, 400, corsHeaders);
  }

  const challengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
  const otp = typeof body.otp === 'string' ? body.otp.trim() : '';

  if (!challengeId || !/^\d{6}$/.test(otp)) {
    return jsonResponse({ error: 'Kode verifikasi harus berupa 6 digit angka.' }, 400, corsHeaders);
  }

  const kvKey = `otp:${challengeId}`;
  const raw = await env.COMMENTS_KV.get(kvKey);
  if (!raw) {
    return jsonResponse({ error: 'Kode OTP sudah kedaluwarsa atau tidak ditemukan. Silakan kirim ulang.' }, 400, corsHeaders);
  }

  const record = JSON.parse(raw);
  if ((record.attempts || 0) >= OTP_MAX_ATTEMPTS) {
    await env.COMMENTS_KV.delete(kvKey);
    return jsonResponse({ error: 'Batas percobaan OTP terlampaui. Silakan minta kode baru.' }, 429, corsHeaders);
  }

  const candidateHash = await sha256Hex(`${challengeId}:${otp}`);
  if (!timingSafeEqualHex(candidateHash, record.otpHash)) {
    record.attempts = (record.attempts || 0) + 1;
    await env.COMMENTS_KV.put(kvKey, JSON.stringify(record), { expirationTtl: OTP_TTL_SECONDS });
    return jsonResponse(
      { error: `Kode OTP salah. Sisa percobaan: ${Math.max(0, OTP_MAX_ATTEMPTS - record.attempts)}.` },
      400,
      corsHeaders
    );
  }

  // OTP verified — consume challenge immediately
  await env.COMMENTS_KV.delete(kvKey);

  const commentId = crypto.randomUUID();
  const verifiedAt = new Date().toISOString();
  const commentDoc = {
    id: commentId,
    name: record.fullName,
    initials: getInitials(record.fullName),
    email: record.email, // Private: stored in KV for owner records only, NEVER returned by GET /api/comments
    project: record.project,
    pageUrl: record.pageUrl,
    message: record.message,
    status: 'pending',
    createdAt: verifiedAt,
  };

  await env.COMMENTS_KV.put(`comment:${commentId}`, JSON.stringify(commentDoc));

  // Build HMAC-signed one-click moderation URLs for the portfolio owner
  const modSecret = env.MODERATOR_SECRET || env.RESEND_API_KEY || 'replace-with-strong-secret';
  const [approveToken, rejectToken] = await Promise.all([
    hmacSha256Hex(modSecret, `${commentId}:approve`),
    hmacSha256Hex(modSecret, `${commentId}:reject`),
  ]);

  const baseUrl = (env.PUBLIC_BASE_URL || new URL(request.url).origin).replace(/\/$/, '');
  const approveUrl = `${baseUrl}/api/comments/moderate?id=${encodeURIComponent(commentId)}&action=approve&token=${approveToken}`;
  const rejectUrl = `${baseUrl}/api/comments/moderate?id=${encodeURIComponent(commentId)}&action=reject&token=${rejectToken}`;

  const ownerEmail = env.OWNER_EMAIL || 'fadhilnadif46@gmail.com';
  const fromEmail = env.FROM_EMAIL || 'Augusta Portfolio <onboarding@resend.dev>';
  const formattedTime = formatWibAndUtc(verifiedAt);

  await sendResendEmail(env, {
    from: fromEmail,
    to: [ownerEmail],
    reply_to: record.email,
    subject: `[Komentar Portofolio Terverifikasi] ${record.fullName} — ${record.project}`,
    html: `
      <div style="font-family:Inter,Arial,sans-serif;background:#f4f7f5;padding:24px;color:#0d1f17;">
        <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #d5e3dc;border-radius:12px;overflow:hidden;">
          <div style="background:#062116;color:#f3faf6;padding:20px 24px;">
            <p style="margin:0 0 6px;font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#9edbc0;">Notifikasi Komentar Terverifikasi OTP</p>
            <h2 style="margin:0;font-size:19px;">Pesan Baru dari ${escapeHtml(record.fullName)}</h2>
          </div>
          <div style="padding:22px 24px;font-size:14px;line-height:1.6;">
            <table style="width:100%;border-collapse:collapse;margin-bottom:18px;">
              <tr><td style="padding:6px 0;color:#4a665a;width:150px;"><strong>Nama</strong></td><td style="padding:6px 0;">${escapeHtml(record.fullName)}</td></tr>
              <tr><td style="padding:6px 0;color:#4a665a;"><strong>Email Pengirim</strong></td><td style="padding:6px 0;"><a href="mailto:${escapeHtml(record.email)}" style="color:#0b5d3b;">${escapeHtml(record.email)}</a> (Terverifikasi OTP)</td></tr>
              <tr><td style="padding:6px 0;color:#4a665a;"><strong>Halaman / Proyek</strong></td><td style="padding:6px 0;">${escapeHtml(record.project)}${record.pageUrl ? ` — <span style="color:#5c746a;font-size:12px;">${escapeHtml(record.pageUrl)}</span>` : ''}</td></tr>
              <tr><td style="padding:6px 0;color:#4a665a;"><strong>Timestamp</strong></td><td style="padding:6px 0;">${escapeHtml(formattedTime)}</td></tr>
            </table>
            <div style="background:#f2f8f5;border:1px solid #d7e8df;border-radius:8px;padding:14px 16px;margin-bottom:20px;white-space:pre-wrap;">${escapeHtml(record.message)}</div>
            <p style="margin:0 0 12px;font-size:13px;color:#445c52;">Moderasi untuk daftar komentar publik (alamat email pengirim tidak pernah ditampilkan ke publik):</p>
            <div style="display:flex;gap:10px;flex-wrap:wrap;">
              <a href="${approveUrl}" style="display:inline-block;background:#0b5d3b;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:8px;font-weight:600;font-size:13px;">Setujui &amp; Tampilkan Publik</a>
              <a href="${rejectUrl}" style="display:inline-block;background:#f3e4e4;color:#8e1e1e;text-decoration:none;padding:10px 16px;border-radius:8px;font-weight:600;font-size:13px;">Tolak / Arsipkan</a>
            </div>
          </div>
        </div>
      </div>
    `,
    text: [
      'Notifikasi Komentar Portofolio (Email Terverifikasi OTP)',
      `Nama: ${record.fullName}`,
      `Email Pengirim: ${record.email}`,
      `Halaman / Proyek: ${record.project} (${record.pageUrl || '-'})`,
      `Timestamp: ${formattedTime}`,
      '',
      'Isi Komentar:',
      record.message,
      '',
      `Setujui (Tampilkan Publik): ${approveUrl}`,
      `Tolak / Arsipkan: ${rejectUrl}`,
    ].join('\n'),
  });

  return jsonResponse({ status: 'pending_moderation', id: commentId }, 200, corsHeaders);
}

async function handleModeration(request, env) {
  const url = new URL(request.url);
  const id = url.searchParams.get('id') || '';
  const action = url.searchParams.get('action') || '';
  const token = url.searchParams.get('token') || '';

  if (!id || (action !== 'approve' && action !== 'reject') || !token) {
    return htmlResponse('<h2>Tautan moderasi tidak valid.</h2>', 400);
  }

  const modSecret = env.MODERATOR_SECRET || env.RESEND_API_KEY || 'replace-with-strong-secret';
  const expected = await hmacSha256Hex(modSecret, `${id}:${action}`);
  if (!timingSafeEqualHex(token, expected)) {
    return htmlResponse('<h2>Token moderasi tidak sah atau sudah kedaluwarsa.</h2>', 403);
  }

  const raw = await env.COMMENTS_KV.get(`comment:${id}`);
  if (!raw) {
    return htmlResponse('<h2>Komentar tidak ditemukan.</h2>', 404);
  }

  const doc = JSON.parse(raw);
  doc.status = action === 'approve' ? 'approved' : 'rejected';
  doc.moderatedAt = new Date().toISOString();
  await env.COMMENTS_KV.put(`comment:${id}`, JSON.stringify(doc));

  const indexRaw = await env.COMMENTS_KV.get('approved_ids');
  let ids = [];
  if (indexRaw) {
    try {
      const parsed = JSON.parse(indexRaw);
      if (Array.isArray(parsed)) ids = parsed;
    } catch {
      ids = [];
    }
  }
  ids = ids.filter((item) => item !== id);
  if (action === 'approve') {
    ids.unshift(id);
    if (ids.length > MAX_PUBLIC_COMMENTS) ids = ids.slice(0, MAX_PUBLIC_COMMENTS);
  }
  await env.COMMENTS_KV.put('approved_ids', JSON.stringify(ids));

  const statusLabel = action === 'approve' ? 'Disetujui & Dipublikasikan' : 'Ditolak / Diarsipkan';
  return htmlResponse(`<!doctype html>
<html lang="id">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>Moderasi Komentar</title></head>
<body style="font-family:Inter,Arial,sans-serif;background:#062116;color:#f3faf6;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px;">
  <div style="max-width:480px;background:#0c2e1f;border:1px solid rgba(207,238,224,0.22);border-radius:14px;padding:24px;">
    <p style="margin:0 0 8px;font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#9edbc0;">Moderasi Portofolio</p>
    <h1 style="margin:0 0 12px;font-size:20px;">${escapeHtml(statusLabel)}</h1>
    <p style="margin:0 0 10px;font-size:14px;color:#d6eee3;"><strong>${escapeHtml(doc.name)}</strong> · ${escapeHtml(doc.project)}</p>
    <p style="margin:0 0 16px;font-size:13px;line-height:1.55;color:#c2e1d2;white-space:pre-wrap;">${escapeHtml(doc.message)}</p>
    <p style="margin:0;font-size:12px;color:#8db5a2;">Alamat email pengunjung tetap tersembunyi dan tidak pernah dikirim ke tampilan publik.</p>
  </div>
</body>
</html>`);
}

export default {
  async fetch(request, env) {
    const corsHeaders = getCorsHeaders(request, env);
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    try {
      if (request.method === 'GET' && url.pathname === '/api/comments') {
        return await handleGetPublicComments(env, corsHeaders);
      }
      if (request.method === 'POST' && url.pathname === '/api/comments/request-otp') {
        return await handleRequestOtp(request, env, corsHeaders);
      }
      if (request.method === 'POST' && url.pathname === '/api/comments/verify-otp') {
        return await handleVerifyOtp(request, env, corsHeaders);
      }
      if (request.method === 'GET' && url.pathname === '/api/comments/moderate') {
        return await handleModeration(request, env);
      }
      return jsonResponse({ error: 'Endpoint tidak ditemukan.' }, 404, corsHeaders);
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : 'Terjadi kesalahan pada server komentar.' },
        500,
        corsHeaders
      );
    }
  },
};
