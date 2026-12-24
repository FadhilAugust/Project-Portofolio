import './commentsWidget.css';
import {
  PublicComment,
  RateLimitState,
  evaluateRateLimit,
  formatIndonesianDate,
  isValidOtpCode,
  maskEmailForConfirmation,
  recordRateLimitHit,
  sanitizePlainText,
  validateCommentForm,
} from '../utils/commentsLogic';

export interface CommentsWidgetConfig {
  /**
   * URL backend API komentar.
   * Biarkan '' (kosong) untuk memakai server Express bawaan (/api/comments/*),
   * atau isi URL Cloudflare Worker Anda (mis. 'https://augusta-comments.workers.dev').
   * Jika halaman berjalan statis murni (GitHub Pages) tanpa Worker, komentar tetap
   * dikirim nyata ke ownerEmail melalui FormSubmit AJAX.
   */
  apiEndpoint: string;
  /**
   * Alamat email pemilik portofolio penerima notifikasi komentar.
   */
  ownerEmail: string;
  /**
   * Set false jika ingin hanya menerima pesan ke email tanpa tab komentar publik.
   */
  showPublicComments: boolean;
  /**
   * Daftar proyek/halaman yang bisa dipilih pengunjung.
   */
  projects: string[];
  /**
   * Mengambil nama proyek/halaman yang sedang aktif di portofolio.
   */
  getCurrentProject: () => string;
}

export interface CommentsWidgetController {
  open: (tab?: 'write' | 'list' | 'moderate') => void;
  close: () => void;
  isOpen: () => boolean;
}

interface AdminCommentItem {
  id: string;
  name: string;
  initials: string;
  email: string;
  project: string;
  message: string;
  createdAt: string;
  status: 'pending' | 'approved' | 'rejected';
}

interface ServerStatus {
  live: boolean;
  otpEnabled: boolean;
  emailChannel: 'resend' | 'formsubmit';
  ownerEmail: string;
  adminConfigured: boolean;
}

const STORAGE_THEME_KEY = 'augusta_comments_theme_v1';
const STORAGE_RL_KEY = 'augusta_comments_rl_v1';

function loadRateLimitState(): RateLimitState {
  try {
    const raw = localStorage.getItem(STORAGE_RL_KEY);
    if (!raw) return { lastSubmitAt: 0, recentTimestamps: [] };
    const parsed = JSON.parse(raw);
    return {
      lastSubmitAt: Number(parsed.lastSubmitAt) || 0,
      recentTimestamps: Array.isArray(parsed.recentTimestamps) ? parsed.recentTimestamps.map(Number) : [],
    };
  } catch {
    return { lastSubmitAt: 0, recentTimestamps: [] };
  }
}

function saveRateLimitState(state: RateLimitState): void {
  try {
    localStorage.setItem(STORAGE_RL_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota restrictions
  }
}

function loadTheme(): 'dark' | 'light' {
  try {
    return localStorage.getItem(STORAGE_THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (typeof text === 'string') el.textContent = text;
  return el;
}

export function initCommentsWidget(
  mountEl: HTMLElement,
  config: CommentsWidgetConfig
): CommentsWidgetController {
  const explicitEndpoint = config.apiEndpoint.trim().replace(/\/+$/, '');
  const apiBase =
    explicitEndpoint && !explicitEndpoint.includes('YOUR_API_KEY')
      ? `${explicitEndpoint}/api/comments`
      : '/api/comments';

  let openState = false;
  let activeTab: 'write' | 'list' | 'moderate' = 'write';
  let step: 'form' | 'otp' | 'success' = 'form';
  let theme: 'dark' | 'light' = loadTheme();
  let publicComments: PublicComment[] = [];
  let listLoading = false;
  let listError = '';
  let submitting = false;

  // Live backend status
  let serverStatus: ServerStatus | null = null;
  let backendAvailable = true;

  // OTP state (used when RESEND_API_KEY is active on server/Worker)
  let pendingChallengeId = '';
  let pendingEmail = '';
  let otpExpiresAt = 0;
  let timerInterval = 0;

  // Moderator auth token — strictly kept in JS memory (never localStorage/sessionStorage)
  let adminToken: string | null = null;
  let adminComments: AdminCommentItem[] = [];
  let adminLoading = false;
  let adminError = '';
  let adminNotice = '';

  let lastSubmittedSummary: {
    name: string;
    maskedEmail: string;
    project: string;
    timestamp: string;
    message: string;
    ownerEmail: string;
    emailDelivered: boolean;
    emailChannel: string;
    emailNote?: string | null;
    savedToServer: boolean;
  } | null = null;

  // Trigger button
  const triggerBtn = createEl('button', 'cm-trigger');
  triggerBtn.type = 'button';
  triggerBtn.id = 'btnOpenComments';
  triggerBtn.setAttribute('aria-haspopup', 'dialog');
  triggerBtn.setAttribute('aria-expanded', 'false');

  const svgNS = 'http://www.w3.org/2000/svg';
  const iconSvg = document.createElementNS(svgNS, 'svg');
  iconSvg.setAttribute('viewBox', '0 0 24 24');
  iconSvg.setAttribute('fill', 'none');
  iconSvg.setAttribute('stroke', 'currentColor');
  iconSvg.setAttribute('stroke-width', '2');
  iconSvg.setAttribute('stroke-linecap', 'round');
  iconSvg.setAttribute('stroke-linejoin', 'round');
  iconSvg.setAttribute('aria-hidden', 'true');
  const iconPath = document.createElementNS(svgNS, 'path');
  iconPath.setAttribute('d', 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z');
  iconSvg.appendChild(iconPath);

  const trigLabel = createEl('span', '', 'Komentar');
  const trigCount = createEl('span', 'cm-trigger-count', '');
  triggerBtn.append(iconSvg, trigLabel, trigCount);

  // Drawer root
  const root = createEl('div', 'cm-root');
  root.dataset.commentsTheme = theme;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'cmDrawerTitle');
  root.setAttribute('aria-hidden', 'true');

  const backdrop = createEl('div', 'cm-backdrop');
  const panel = createEl('section', 'cm-panel');

  // Header
  const header = createEl('header', 'cm-header');
  const titleWrap = createEl('div', 'cm-title-wrap');
  const titleEl = createEl('h2', '', 'Pesan & Komentar');
  titleEl.id = 'cmDrawerTitle';
  const subEl = createEl(
    'p',
    'cm-subtitle',
    'Tinggalkan kesan, pertanyaan, atau rencana kolaborasi. Alamat email Anda dijaga kerahasiaannya.'
  );
  titleWrap.append(titleEl, subEl);

  const headerActions = createEl('div', 'cm-header-actions');

  const createThemeSvg = (kind: 'sun' | 'moon'): SVGSVGElement => {
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', `cm-theme-svg is-${kind}`);
    if (kind === 'sun') {
      const circle = document.createElementNS(svgNS, 'circle');
      circle.setAttribute('cx', '12');
      circle.setAttribute('cy', '12');
      circle.setAttribute('r', '4');
      svg.appendChild(circle);
      const rays = [
        'M12 2v2',
        'M12 20v2',
        'm4.93 4.93 1.41 1.41',
        'm17.66 17.66 1.41 1.41',
        'M2 12h2',
        'M20 12h2',
        'm6.34 17.66-1.41 1.41',
        'm19.07 4.93-1.41 1.41',
      ];
      rays.forEach(d => {
        const p = document.createElementNS(svgNS, 'path');
        p.setAttribute('d', d);
        svg.appendChild(p);
      });
    } else {
      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute('d', 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z');
      svg.appendChild(path);
    }
    return svg;
  };

  const themeBtn = createEl('button', 'cm-icon-btn cm-theme-toggle');
  themeBtn.type = 'button';
  const syncThemeBtnLabel = () => {
    const label = theme === 'dark' ? 'Ubah ke tema terang' : 'Ubah ke tema gelap';
    themeBtn.setAttribute('aria-label', label);
    themeBtn.title = label;
    themeBtn.setAttribute('aria-pressed', String(theme === 'light'));
  };
  syncThemeBtnLabel();
  const themeIconStage = createEl('span', 'cm-theme-icon');
  themeIconStage.setAttribute('aria-hidden', 'true');
  themeIconStage.append(createThemeSvg('sun'), createThemeSvg('moon'));
  themeBtn.appendChild(themeIconStage);

  const closeBtn = createEl('button', 'cm-icon-btn', '✕');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Tutup panel komentar');
  closeBtn.title = 'Tutup';

  headerActions.append(themeBtn, closeBtn);
  header.append(titleWrap, headerActions);

  // Tabs
  const tabsWrap = createEl('div', config.showPublicComments ? 'cm-tabs' : 'cm-tabs is-single');
  tabsWrap.setAttribute('role', 'tablist');

  const tabWrite = createEl('button', 'cm-tab', 'Tulis Komentar');
  tabWrite.type = 'button';
  tabWrite.setAttribute('role', 'tab');
  tabWrite.setAttribute('aria-selected', 'true');

  const tabList = createEl('button', 'cm-tab', 'Komentar Publik');
  tabList.type = 'button';
  tabList.setAttribute('role', 'tab');
  tabList.setAttribute('aria-selected', 'false');

  tabsWrap.append(tabWrite);
  if (config.showPublicComments) tabsWrap.append(tabList);

  // Body & Footer (clean public privacy note — no developer telemetry or visible admin button)
  const body = createEl('div', 'cm-body');
  const footer = createEl('footer', 'cm-footer');
  const footerLeft = createEl('span', '', 'Privasi email terjaga · Tidak pernah dipublikasikan');
  const footerRight = createEl('span', '', 'Augusta Studio');
  footer.append(footerLeft, footerRight);

  panel.append(header, tabsWrap, body, footer);
  root.append(backdrop, panel);

  mountEl.innerHTML = '';
  mountEl.append(triggerBtn, root);

  const formValues = {
    fullName: '',
    email: '',
    project: config.getCurrentProject(),
    message: '',
    privacyConsent: false,
    honeypot: '',
  };

  function updateCountLabels(): void {
    const count = publicComments.length;
    trigCount.textContent = config.showPublicComments && count > 0 ? `(${count})` : '';
    tabList.textContent = count > 0 ? `Komentar Publik (${count})` : 'Komentar Publik';
  }

  function clearOtpTimer(): void {
    if (timerInterval) {
      window.clearInterval(timerInterval);
      timerInterval = 0;
    }
  }

  async function refreshStatus(): Promise<void> {
    try {
      const res = await fetch(`${apiBase}/status`, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error('status_unavailable');
      const data = (await res.json()) as ServerStatus;
      serverStatus = data;
      backendAvailable = true;
      subEl.textContent = data.otpEnabled
        ? 'Tinggalkan kesan atau rencana kolaborasi. Email diverifikasi via kode OTP dan tidak pernah dipublikasikan.'
        : 'Tinggalkan kesan, pertanyaan, atau rencana kolaborasi. Alamat email Anda dijaga kerahasiaannya.';
    } catch {
      backendAvailable = false;
      serverStatus = null;
    }
  }

  let lastPublicSyncAt = 0;

  async function fetchPublicComments(): Promise<void> {
    if (!config.showPublicComments) return;
    lastPublicSyncAt = Date.now();
    listLoading = publicComments.length === 0;
    listError = '';
    if (activeTab === 'list') renderBody();

    try {
      const res = await fetch(apiBase, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { comments?: PublicComment[] };
      publicComments = Array.isArray(data.comments) ? data.comments : [];
      backendAvailable = true;
    } catch {
      backendAvailable = false;
      publicComments = [];
      listError = '';
    } finally {
      listLoading = false;
      updateCountLabels();
      if (activeTab === 'list') renderBody();
    }
  }

  async function submitDirectFormSubmit(payload: {
    fullName: string;
    email: string;
    project: string;
    message: string;
    pageUrl: string;
  }): Promise<{ delivered: boolean; note?: string }> {
    const endpoint = `https://formsubmit.co/ajax/${encodeURIComponent(config.ownerEmail)}`;
    const nowIso = new Date().toISOString();
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        Nama: payload.fullName,
        'Email Pengirim': payload.email,
        'Halaman / Proyek': `${payload.project} (${payload.pageUrl})`,
        Timestamp: `${formatIndonesianDate(nowIso)} (${nowIso})`,
        'Isi Komentar': payload.message,
        _replyto: payload.email,
        _subject: `[Komentar Portofolio] ${payload.fullName} — ${payload.project}`,
        _template: 'table',
        _captcha: 'false',
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { success?: string | boolean; message?: string };
    const ok = res.ok && (data.success === true || data.success === 'true');
    if (!res.ok && !ok) {
      throw new Error(data.message || 'Gagal mengirim pesan email. Coba lagi beberapa saat.');
    }
    return { delivered: ok, note: data.message };
  }

  function renderWriteForm(
    fieldErrors: Partial<Record<'fullName' | 'email' | 'message' | 'privacyConsent', string>> = {},
    bannerError = ''
  ): void {
    clearOtpTimer();
    body.innerHTML = '';

    const form = createEl('form', 'cm-form');
    form.noValidate = true;

    if (bannerError) {
      const alertBox = createEl('div', 'cm-alert is-error', bannerError);
      alertBox.setAttribute('role', 'alert');
      form.appendChild(alertBox);
    }

    // 1. Nama Lengkap
    const nameField = createEl('div', 'cm-field');
    const nameLabel = createEl('label', 'cm-label');
    nameLabel.htmlFor = 'cmFullName';
    nameLabel.append(document.createTextNode('Nama lengkap'), createEl('span', 'cm-req', '*'));
    const nameInput = createEl('input', 'cm-input');
    nameInput.type = 'text';
    nameInput.id = 'cmFullName';
    nameInput.name = 'fullName';
    nameInput.required = true;
    nameInput.maxLength = 80;
    nameInput.autocomplete = 'name';
    nameInput.placeholder = 'Contoh: Fadhil Pratama';
    nameInput.value = formValues.fullName;
    if (fieldErrors.fullName) nameInput.setAttribute('aria-invalid', 'true');
    nameInput.addEventListener('input', () => {
      formValues.fullName = nameInput.value;
    });
    nameField.append(nameLabel, nameInput);
    if (fieldErrors.fullName) nameField.appendChild(createEl('p', 'cm-error-text', fieldErrors.fullName));

    // 2. Email
    const emailField = createEl('div', 'cm-field');
    const emailLabel = createEl('label', 'cm-label');
    emailLabel.htmlFor = 'cmEmail';
    emailLabel.append(document.createTextNode('Email aktif'), createEl('span', 'cm-req', '*'));
    const emailInput = createEl('input', 'cm-input');
    emailInput.type = 'email';
    emailInput.id = 'cmEmail';
    emailInput.name = 'email';
    emailInput.required = true;
    emailInput.maxLength = 160;
    emailInput.autocomplete = 'email';
    emailInput.placeholder = 'nama@domain.com';
    emailInput.value = formValues.email;
    if (fieldErrors.email) emailInput.setAttribute('aria-invalid', 'true');
    emailInput.addEventListener('input', () => {
      formValues.email = emailInput.value;
    });
    emailField.append(
      emailLabel,
      emailInput,
      createEl(
        'p',
        'cm-help-text',
        serverStatus?.otpEnabled
          ? 'Kode OTP 6 digit akan dikirim ke email ini. Email sekali pakai (disposable) ditolak.'
          : 'Gunakan email aktif agar balasan pemilik dapat diterima. Email sekali pakai (disposable) otomatis ditolak.'
      )
    );
    if (fieldErrors.email) emailField.appendChild(createEl('p', 'cm-error-text', fieldErrors.email));

    // 3. Halaman / Proyek asal
    const projField = createEl('div', 'cm-field');
    const projLabel = createEl('label', 'cm-label', 'Halaman / Proyek terkait');
    projLabel.htmlFor = 'cmProject';
    const projSelect = createEl('select', 'cm-select');
    projSelect.id = 'cmProject';
    projSelect.name = 'project';
    const projectOptions = Array.from(new Set([...config.projects, config.getCurrentProject()]));
    projectOptions.forEach(p => {
      const opt = createEl('option', '', p);
      opt.value = p;
      if (p === formValues.project) opt.selected = true;
      projSelect.appendChild(opt);
    });
    projSelect.addEventListener('change', () => {
      formValues.project = projSelect.value;
    });
    projField.append(projLabel, projSelect);

    // 4. Isi Komentar
    const msgField = createEl('div', 'cm-field');
    const msgLabel = createEl('label', 'cm-label');
    msgLabel.htmlFor = 'cmMessage';
    msgLabel.append(document.createTextNode('Isi komentar / pesan'), createEl('span', 'cm-req', '*'));
    const msgInput = createEl('textarea', 'cm-textarea');
    msgInput.id = 'cmMessage';
    msgInput.name = 'message';
    msgInput.required = true;
    msgInput.maxLength = 1000;
    msgInput.placeholder = 'Tulis masukan, pertanyaan, atau rencana kolaborasi Anda...';
    msgInput.value = formValues.message;
    if (fieldErrors.message) msgInput.setAttribute('aria-invalid', 'true');
    const counter = createEl('p', 'cm-help-text', `${formValues.message.length} / 1000 karakter`);
    msgInput.addEventListener('input', () => {
      formValues.message = msgInput.value;
      counter.textContent = `${msgInput.value.length} / 1000 karakter`;
    });
    msgField.append(msgLabel, msgInput, counter);
    if (fieldErrors.message) msgField.appendChild(createEl('p', 'cm-error-text', fieldErrors.message));

    // 5. Honeypot anti-bot (off-screen visually hidden)
    const hpWrap = createEl('div', 'cm-hp-wrap');
    hpWrap.setAttribute('aria-hidden', 'true');
    const hpLabel = createEl('label', '', 'Website perusahaan (kosongkan jika Anda manusia)');
    hpLabel.htmlFor = 'cmCompanyWebsite';
    const hpInput = createEl('input');
    hpInput.type = 'text';
    hpInput.id = 'cmCompanyWebsite';
    hpInput.name = 'company_website';
    hpInput.tabIndex = -1;
    hpInput.autocomplete = 'off';
    hpInput.value = formValues.honeypot;
    hpInput.addEventListener('input', () => {
      formValues.honeypot = hpInput.value;
    });
    hpWrap.append(hpLabel, hpInput);

    // 6. Checkbox Persetujuan Privasi / Anti-Spam
    const consentField = createEl('div', 'cm-field');
    const consentWrap = createEl('label', 'cm-consent-label');
    const consentInput = createEl('input', 'cm-check');
    consentInput.type = 'checkbox';
    consentInput.id = 'cmPrivacyConsent';
    consentInput.name = 'privacyConsent';
    consentInput.checked = formValues.privacyConsent;
    consentInput.addEventListener('change', () => {
      formValues.privacyConsent = consentInput.checked;
    });
    const consentText = createEl(
      'span',
      '',
      'Saya menyetujui kebijakan privasi & anti-spam. Alamat email saya hanya digunakan untuk verifikasi dan notifikasi pemilik, serta tidak akan ditampilkan ke publik.'
    );
    consentWrap.append(consentInput, consentText);
    consentField.appendChild(consentWrap);
    if (fieldErrors.privacyConsent) {
      consentField.appendChild(createEl('p', 'cm-error-text', fieldErrors.privacyConsent));
    }

    const submitBtn = createEl(
      'button',
      'cm-btn-primary',
      submitting
        ? 'Mengirim pesan...'
        : serverStatus?.otpEnabled
          ? 'Kirim Kode Verifikasi (OTP)'
          : 'Kirim Komentar Sekarang'
    );
    submitBtn.type = 'submit';
    submitBtn.disabled = submitting;

    form.append(nameField, emailField, projField, msgField, hpWrap, consentField, submitBtn);

    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (submitting) return;

      const validation = validateCommentForm(formValues);
      if (validation.isBotTrap) {
        lastSubmittedSummary = {
          name: 'Terkirim',
          maskedEmail: '***',
          project: formValues.project,
          timestamp: new Date().toISOString(),
          message: 'Terima kasih atas pesan Anda.',
          ownerEmail: config.ownerEmail,
          emailDelivered: true,
          emailChannel: 'filtered',
          savedToServer: false,
        };
        step = 'success';
        renderBody();
        return;
      }

      if (!validation.valid) {
        renderWriteForm(validation.errors);
        return;
      }

      const rlState = loadRateLimitState();
      const rlCheck = evaluateRateLimit(rlState, Date.now());
      if (!rlCheck.allowed) {
        renderWriteForm({}, rlCheck.reason);
        return;
      }

      submitting = true;
      renderWriteForm();

      try {
        const cleanPayload = {
          fullName: validation.sanitized.fullName,
          email: validation.sanitized.email,
          message: validation.sanitized.message,
          project: validation.sanitized.project,
          privacyConsent: true,
          company_website: formValues.honeypot,
          pageUrl: window.location.href,
        };

        if (backendAvailable) {
          const res = await fetch(`${apiBase}/request-otp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(cleanPayload),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.error || `Gagal mengirim komentar (HTTP ${res.status}).`);
          }

          saveRateLimitState(recordRateLimitHit(rlState, Date.now()));

          if (data.mode === 'otp' && data.challengeId) {
            pendingChallengeId = String(data.challengeId);
            pendingEmail = cleanPayload.email;
            otpExpiresAt = Date.now() + Number(data.expiresInSec || 600) * 1000;
            step = 'otp';
            submitting = false;
            renderBody();
            return;
          }

          // Saved directly to server DB + dispatched to owner email
          lastSubmittedSummary = {
            name: cleanPayload.fullName,
            maskedEmail: maskEmailForConfirmation(cleanPayload.email),
            project: cleanPayload.project,
            timestamp: String(data.createdAt || new Date().toISOString()),
            message: cleanPayload.message,
            ownerEmail: String(data.ownerEmail || config.ownerEmail),
            emailDelivered: Boolean(data.emailDelivered),
            emailChannel: String(data.emailChannel || 'formsubmit'),
            emailNote: data.emailNote || null,
            savedToServer: true,
          };
        } else {
          // Pure static hosting fallback (GitHub Pages without Worker) -> Direct FormSubmit email to owner
          const fsResult = await submitDirectFormSubmit(cleanPayload);
          saveRateLimitState(recordRateLimitHit(rlState, Date.now()));
          lastSubmittedSummary = {
            name: cleanPayload.fullName,
            maskedEmail: maskEmailForConfirmation(cleanPayload.email),
            project: cleanPayload.project,
            timestamp: new Date().toISOString(),
            message: cleanPayload.message,
            ownerEmail: config.ownerEmail,
            emailDelivered: fsResult.delivered,
            emailChannel: 'formsubmit',
            emailNote: fsResult.note || null,
            savedToServer: false,
          };
        }

        // Clear sensitive form inputs
        formValues.fullName = '';
        formValues.email = '';
        formValues.message = '';
        formValues.privacyConsent = false;
        formValues.honeypot = '';

        step = 'success';
        submitting = false;
        renderBody();
      } catch (err) {
        submitting = false;
        const msg = err instanceof Error ? err.message : 'Gagal terhubung ke server komentar.';
        renderWriteForm({}, msg);
      }
    });

    body.appendChild(form);
  }

  function renderOtpStep(errorMsg = ''): void {
    clearOtpTimer();
    body.innerHTML = '';

    const wrap = createEl('div', 'cm-otp-box');
    const info = createEl(
      'div',
      'cm-alert is-info',
      `Kami telah mengirim kode verifikasi 6 digit ke ${maskEmailForConfirmation(pendingEmail)}. Masukkan kode tersebut untuk menyelesaikan pengiriman komentar.`
    );
    wrap.appendChild(info);

    if (errorMsg) {
      const errBox = createEl('div', 'cm-alert is-error', errorMsg);
      errBox.setAttribute('role', 'alert');
      wrap.appendChild(errBox);
    }

    const otpForm = createEl('form', 'cm-form');
    otpForm.noValidate = true;

    const otpField = createEl('div', 'cm-field');
    const otpLabel = createEl('label', 'cm-label', 'Kode verifikasi 6 digit');
    otpLabel.htmlFor = 'cmOtpInput';
    const otpInput = createEl('input', 'cm-input cm-otp-input');
    otpInput.type = 'text';
    otpInput.id = 'cmOtpInput';
    otpInput.inputMode = 'numeric';
    otpInput.autocomplete = 'one-time-code';
    otpInput.maxLength = 6;
    otpInput.placeholder = '000000';

    const timerText = createEl('p', 'cm-help-text', '');
    const updateTimer = () => {
      const rem = Math.max(0, Math.ceil((otpExpiresAt - Date.now()) / 1000));
      const m = Math.floor(rem / 60);
      const s = String(rem % 60).padStart(2, '0');
      timerText.textContent =
        rem > 0 ? `Kode berlaku ${m}:${s} lagi.` : 'Kode kedaluwarsa. Silakan kembali untuk mengirim ulang.';
    };
    updateTimer();
    timerInterval = window.setInterval(updateTimer, 1000);
    otpField.append(otpLabel, otpInput, timerText);

    const actions = createEl('div', 'cm-otp-actions');
    const backBtn = createEl('button', 'cm-btn-secondary', 'Ubah Data');
    backBtn.type = 'button';
    backBtn.addEventListener('click', () => {
      step = 'form';
      renderBody();
    });

    const verifyBtn = createEl('button', 'cm-btn-primary', submitting ? 'Memverifikasi...' : 'Verifikasi & Kirim');
    verifyBtn.type = 'submit';
    verifyBtn.disabled = submitting;
    actions.append(backBtn, verifyBtn);

    otpForm.append(otpField, actions);

    otpForm.addEventListener('submit', async e => {
      e.preventDefault();
      if (submitting) return;
      const code = otpInput.value.trim();
      if (!isValidOtpCode(code)) {
        renderOtpStep('Masukkan tepat 6 digit angka kode OTP.');
        return;
      }

      submitting = true;
      renderOtpStep();

      try {
        const res = await fetch(`${apiBase}/verify-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ challengeId: pendingChallengeId, otp: code }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || 'Kode OTP tidak valid atau sudah kedaluwarsa.');
        }

        lastSubmittedSummary = {
          name: sanitizePlainText(formValues.fullName, { maxLength: 80 }),
          maskedEmail: maskEmailForConfirmation(pendingEmail),
          project: formValues.project,
          timestamp: String(data.createdAt || new Date().toISOString()),
          message: sanitizePlainText(formValues.message, { allowNewlines: true, maxLength: 1000 }),
          ownerEmail: String(data.ownerEmail || config.ownerEmail),
          emailDelivered: Boolean(data.emailDelivered),
          emailChannel: String(data.emailChannel || 'resend'),
          savedToServer: true,
        };

        formValues.fullName = '';
        formValues.email = '';
        formValues.message = '';
        formValues.privacyConsent = false;
        formValues.honeypot = '';

        step = 'success';
        submitting = false;
        renderBody();
      } catch (err) {
        submitting = false;
        renderOtpStep(err instanceof Error ? err.message : 'Verifikasi OTP gagal.');
      }
    });

    wrap.appendChild(otpForm);
    body.appendChild(wrap);
    otpInput.focus();
  }

  function renderSuccessStep(): void {
    clearOtpTimer();
    body.innerHTML = '';

    const wrap = createEl('div', 'cm-otp-box');
    const summaryData = lastSubmittedSummary;
    const statusText =
      'Terima kasih! Pesan Anda telah diterima dan akan segera ditinjau sebelum ditampilkan di daftar komentar.';

    const okBox = createEl('div', 'cm-alert is-success', statusText);
    okBox.setAttribute('role', 'status');
    wrap.appendChild(okBox);

    if (summaryData) {
      const summary = createEl('div', 'cm-summary-list');
      const rows: [string, string][] = [
        ['Nama', summaryData.name],
        ['Email', summaryData.maskedEmail],
        ['Proyek', summaryData.project],
        ['Waktu', formatIndonesianDate(summaryData.timestamp)],
        ['Pesan', summaryData.message],
      ];
      rows.forEach(([k, v]) => {
        const row = createEl('div', 'cm-summary-row');
        row.append(createEl('span', '', k), createEl('strong', '', v));
        summary.appendChild(row);
      });
      wrap.appendChild(summary);
    }

    const actions = createEl('div', 'cm-otp-actions');
    const writeAgainBtn = createEl('button', 'cm-btn-secondary', 'Tulis Pesan Lain');
    writeAgainBtn.type = 'button';
    writeAgainBtn.addEventListener('click', () => {
      step = 'form';
      renderBody();
    });
    actions.appendChild(writeAgainBtn);

    if (config.showPublicComments) {
      const viewListBtn = createEl('button', 'cm-btn-primary', 'Lihat Komentar Publik');
      viewListBtn.type = 'button';
      viewListBtn.addEventListener('click', () => {
        setTab('list');
      });
      actions.appendChild(viewListBtn);
    }

    wrap.appendChild(actions);
    body.appendChild(wrap);
  }

  function renderPublicList(): void {
    clearOtpTimer();
    body.innerHTML = '';

    const head = createEl('div', 'cm-list-head');
    head.appendChild(
      createEl(
        'p',
        'cm-list-note',
        'Hanya komentar yang sudah disetujui pemilik yang tampil di sini. Alamat email pengunjung tidak pernah dipublikasikan.'
      )
    );
    body.appendChild(head);

    if (listLoading) {
      body.appendChild(createEl('div', 'cm-empty', 'Memuat komentar...'));
      return;
    }

    if (publicComments.length === 0) {
      body.appendChild(
        createEl('div', 'cm-empty', 'Belum ada komentar yang ditampilkan. Jadilah yang pertama menulis pesan.')
      );
      return;
    }

    const list = createEl('div', 'cm-list');
    list.dataset.testid = 'public-comments-list';

    publicComments.forEach(item => {
      const article = createEl('article', 'cm-item');
      const itemHead = createEl('div', 'cm-item-head');
      const avatar = createEl('div', 'cm-avatar', item.initials);
      avatar.setAttribute('aria-hidden', 'true');

      const metaWrap = createEl('div');
      const author = createEl('div', 'cm-item-author', item.name);
      const meta = createEl('div', 'cm-item-meta', `${item.project} · ${formatIndonesianDate(item.createdAt)}`);
      metaWrap.append(author, meta);
      itemHead.append(avatar, metaWrap);

      // Strictly textContent (never innerHTML) to guarantee XSS immunity
      const msg = createEl('p', 'cm-item-body', item.message);
      article.append(itemHead, msg);
      list.appendChild(article);
    });

    body.appendChild(list);
  }

  async function fetchAdminComments(): Promise<void> {
    if (!adminToken) return;
    adminLoading = true;
    adminError = '';
    if (activeTab === 'moderate') renderBody();

    try {
      const res = await fetch(`${apiBase}/admin/comments`, {
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
      });
      if (res.status === 401) {
        adminToken = null;
        adminComments = [];
        adminError = 'Sesi moderator berakhir. Silakan masuk kembali.';
        return;
      }
      const data = (await res.json()) as { comments?: AdminCommentItem[] };
      adminComments = Array.isArray(data.comments) ? data.comments : [];
    } catch {
      adminError = 'Gagal memuat antrean moderasi dari server.';
    } finally {
      adminLoading = false;
      if (activeTab === 'moderate') renderBody();
    }
  }

  async function runModerationAction(id: string, action: 'approve' | 'reject' | 'delete'): Promise<void> {
    if (!adminToken) return;
    adminError = '';
    adminNotice = '';
    try {
      const res = await fetch(`${apiBase}/admin/moderate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ id, action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Gagal memperbarui status komentar.');
      }
      adminNotice =
        action === 'approve'
          ? 'Komentar disetujui dan langsung tampil di Komentar Publik.'
          : action === 'reject'
            ? 'Komentar ditolak / disembunyikan dari publik.'
            : 'Komentar dihapus permanen.';
      await Promise.all([fetchAdminComments(), fetchPublicComments()]);
    } catch (err) {
      adminError = err instanceof Error ? err.message : 'Gagal memperbarui moderasi.';
      if (activeTab === 'moderate') renderBody();
    }
  }

  function renderModerationPanel(): void {
    clearOtpTimer();
    body.innerHTML = '';

    if (!backendAvailable) {
      body.appendChild(
        createEl(
          'div',
          'cm-alert is-info',
          'Panel moderasi langsung tersedia saat aplikasi berjalan di server backend. Pada mode GitHub Pages statis, moderasi dilakukan lewat tautan email Cloudflare Worker.'
        )
      );
      return;
    }

    const ownerEmailDisplay = serverStatus?.ownerEmail || config.ownerEmail;

    if (!adminToken) {
      const needsSetup = serverStatus ? !serverStatus.adminConfigured : false;
      const info = createEl(
        'div',
        'cm-alert is-info',
        needsSetup
          ? `Pengaturan awal moderator untuk ${ownerEmailDisplay}: buat kata sandi moderator Anda sekali saja agar bisa menyetujui atau menolak komentar langsung dari sini.`
          : `Masuk sebagai moderator (${ownerEmailDisplay}) untuk meninjau email pengirim dan menyetujui komentar publik.`
      );
      body.appendChild(info);

      if (adminError) {
        const errBox = createEl('div', 'cm-alert is-error', adminError);
        errBox.setAttribute('role', 'alert');
        body.appendChild(errBox);
      }

      const authForm = createEl('form', 'cm-form');
      authForm.style.marginTop = '14px';
      const passField = createEl('div', 'cm-field');
      const passLabel = createEl(
        'label',
        'cm-label',
        needsSetup ? 'Buat kata sandi moderator baru (min. 6 karakter)' : 'Kata sandi moderator'
      );
      passLabel.htmlFor = 'cmAdminPasscode';
      const passInput = createEl('input', 'cm-input');
      passInput.type = 'password';
      passInput.id = 'cmAdminPasscode';
      passInput.autocomplete = needsSetup ? 'new-password' : 'current-password';
      passInput.placeholder = needsSetup ? 'Minimal 6 karakter' : 'Masukkan kata sandi moderator';
      passField.append(passLabel, passInput);

      const submitBtn = createEl(
        'button',
        'cm-btn-primary',
        needsSetup ? 'Simpan Kata Sandi & Masuk' : 'Masuk Panel Moderasi'
      );
      submitBtn.type = 'submit';
      authForm.append(passField, submitBtn);

      authForm.addEventListener('submit', async e => {
        e.preventDefault();
        const passcode = passInput.value.trim();
        if (!passcode) {
          adminError = 'Masukkan kata sandi terlebih dahulu.';
          renderModerationPanel();
          return;
        }
        submitBtn.disabled = true;
        adminError = '';
        try {
          const path = needsSetup ? `${apiBase}/admin/setup` : `${apiBase}/admin/login`;
          const res = await fetch(path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ passcode }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.token) {
            throw new Error(data.error || 'Autentikasi gagal.');
          }
          adminToken = String(data.token);
          if (serverStatus) serverStatus.adminConfigured = true;
          await fetchAdminComments();
        } catch (err) {
          adminError = err instanceof Error ? err.message : 'Gagal masuk.';
          renderModerationPanel();
        }
      });

      body.appendChild(authForm);
      return;
    }

    // Authenticated moderator header
    const modHead = createEl('div', 'cm-mod-header');
    const emailLabel = createEl('div', 'cm-mod-email');
    emailLabel.append(document.createTextNode('Pemilik: '), createEl('strong', '', ownerEmailDisplay));
    const logoutBtn = createEl('button', 'cm-mod-btn', 'Keluar');
    logoutBtn.type = 'button';
    logoutBtn.addEventListener('click', async () => {
      const tok = adminToken;
      adminToken = null;
      adminComments = [];
      adminNotice = '';
      if (tok) {
        fetch(`${apiBase}/admin/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${tok}` },
        }).catch(() => {});
      }
      renderModerationPanel();
    });
    modHead.append(emailLabel, logoutBtn);
    body.appendChild(modHead);

    if (adminNotice) {
      const okBox = createEl('div', 'cm-alert is-success', adminNotice);
      okBox.style.marginBottom = '12px';
      body.appendChild(okBox);
    }
    if (adminError) {
      const errBox = createEl('div', 'cm-alert is-error', adminError);
      errBox.style.marginBottom = '12px';
      body.appendChild(errBox);
    }

    if (adminLoading) {
      body.appendChild(createEl('div', 'cm-empty', 'Memuat antrean moderasi...'));
      return;
    }

    if (adminComments.length === 0) {
      body.appendChild(createEl('div', 'cm-empty', 'Belum ada komentar masuk.'));
      return;
    }

    const list = createEl('div', 'cm-list');
    list.dataset.testid = 'admin-moderation-list';

    adminComments.forEach(item => {
      const article = createEl('article', 'cm-item');
      const itemHead = createEl('div', 'cm-item-head');
      const avatar = createEl('div', 'cm-avatar', item.initials);
      avatar.setAttribute('aria-hidden', 'true');

      const metaWrap = createEl('div');
      const author = createEl('div', 'cm-item-author', item.name);
      const statusText =
        item.status === 'approved' ? 'Publik' : item.status === 'rejected' ? 'Ditolak' : 'Menunggu Moderasi';
      const statusSpan = createEl(
        'span',
        `cm-mod-status ${item.status === 'approved' ? 'is-approved' : item.status === 'rejected' ? 'is-rejected' : ''}`,
        statusText
      );
      const meta = createEl('div', 'cm-item-meta', `${item.project} · ${formatIndonesianDate(item.createdAt)} · `);
      meta.appendChild(statusSpan);
      metaWrap.append(author, meta);
      itemHead.append(avatar, metaWrap);

      const privateEmail = createEl('div', 'cm-mod-private-email', `Email privat: ${item.email}`);
      const msg = createEl('p', 'cm-item-body', item.message);

      const actions = createEl('div', 'cm-mod-actions');
      if (item.status !== 'approved') {
        const approveBtn = createEl('button', 'cm-mod-btn is-approve', 'Setujui Publik');
        approveBtn.type = 'button';
        approveBtn.addEventListener('click', () => runModerationAction(item.id, 'approve'));
        actions.appendChild(approveBtn);
      }
      if (item.status !== 'rejected') {
        const rejectBtn = createEl('button', 'cm-mod-btn', 'Sembunyikan');
        rejectBtn.type = 'button';
        rejectBtn.addEventListener('click', () => runModerationAction(item.id, 'reject'));
        actions.appendChild(rejectBtn);
      }
      const delBtn = createEl('button', 'cm-mod-btn is-danger', 'Hapus');
      delBtn.type = 'button';
      delBtn.addEventListener('click', () => runModerationAction(item.id, 'delete'));
      actions.appendChild(delBtn);

      article.append(itemHead, privateEmail, msg, actions);
      list.appendChild(article);
    });

    body.appendChild(list);
  }

  function renderBody(): void {
    if (activeTab === 'moderate') {
      renderModerationPanel();
      return;
    }
    if (activeTab === 'list' && config.showPublicComments) {
      renderPublicList();
      return;
    }
    if (step === 'otp') renderOtpStep();
    else if (step === 'success') renderSuccessStep();
    else renderWriteForm();
  }

  function setTab(nextTab: 'write' | 'list' | 'moderate'): void {
    if (nextTab === 'list' && !config.showPublicComments) return;
    activeTab = nextTab;
    tabWrite.setAttribute('aria-selected', String(nextTab === 'write'));
    tabList.setAttribute('aria-selected', String(nextTab === 'list'));
    renderBody();
    if (nextTab === 'list') {
      fetchPublicComments();
    } else if (nextTab === 'moderate' && adminToken) {
      fetchAdminComments();
    }
  }

  function open(tab: 'write' | 'list' | 'moderate' = 'write'): void {
    formValues.project = config.getCurrentProject() || formValues.project;
    openState = true;
    document.body.classList.add('comments-open');
    root.classList.add('is-open');
    root.setAttribute('aria-hidden', 'false');
    triggerBtn.setAttribute('aria-expanded', 'true');
    setTab(tab);
    refreshStatus().then(() => {
      if (openState && activeTab === 'moderate') renderBody();
    });
    fetchPublicComments();
  }

  function close(): void {
    openState = false;
    clearOtpTimer();
    document.body.classList.remove('comments-open');
    root.classList.remove('is-open');
    root.setAttribute('aria-hidden', 'true');
    triggerBtn.setAttribute('aria-expanded', 'false');
    triggerBtn.focus();
  }

  // Event listeners
  triggerBtn.addEventListener('click', () => open('write'));
  closeBtn.addEventListener('click', close);
  backdrop.addEventListener('click', close);
  tabWrite.addEventListener('click', () => setTab('write'));
  tabList.addEventListener('click', () => setTab('list'));

  // Hash triggers: #komentar-publik (from email ACC confirmation) and private #moderasi
  const checkUrlHash = () => {
    const h = window.location.hash.toLowerCase();
    if (h === '#moderasi') {
      open('moderate');
    } else if (h === '#komentar-publik' && config.showPublicComments) {
      open('list');
    }
  };
  window.addEventListener('hashchange', checkUrlHash);

  // Auto-sync public comments when returning to the portfolio tab after approving in email
  const syncOnReturn = () => {
    if (document.visibilityState === 'hidden') return;
    if (Date.now() - lastPublicSyncAt < 2500) return;
    fetchPublicComments();
  };
  window.addEventListener('focus', syncOnReturn);
  document.addEventListener('visibilitychange', syncOnReturn);

  themeBtn.addEventListener('click', () => {
    theme = theme === 'dark' ? 'light' : 'dark';
    root.dataset.commentsTheme = theme;
    syncThemeBtnLabel();
    themeBtn.classList.remove('is-pulsing');
    void themeBtn.offsetWidth;
    themeBtn.classList.add('is-pulsing');
    try {
      localStorage.setItem(STORAGE_THEME_KEY, theme);
    } catch {
      // Ignore storage error
    }
  });

  window.addEventListener('keydown', e => {
    if (openState && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });

  // Initial background load of live comment count
  refreshStatus().then(checkUrlHash);
  fetchPublicComments();

  return {
    open,
    close,
    isOpen: () => openState,
  };
}
