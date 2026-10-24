// Website account flows: create account, download links, delete account.
// Uses Firebase Authentication's REST API (same project as the mobile app),
// so an account created here signs in to the app with the same email/password.
(() => {
  const cfg = window.DRM_SITE || {};
  const IDENTITY = 'https://identitytoolkit.googleapis.com/v1';
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const MESSAGES = {
    EMAIL_EXISTS: 'An account with this email already exists. Open the app and sign in.',
    INVALID_EMAIL: 'Enter a valid email address.',
    WEAK_PASSWORD: 'Use a password with at least 8 characters.',
    EMAIL_NOT_FOUND: 'Email or password is incorrect.',
    INVALID_PASSWORD: 'Email or password is incorrect.',
    INVALID_LOGIN_CREDENTIALS: 'Email or password is incorrect.',
    TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many attempts. Try again in a few minutes.',
    OPERATION_NOT_ALLOWED: 'Account creation is temporarily unavailable.',
    USER_DISABLED: 'This account has been disabled.',
    CONFIGURATION_NOT_FOUND: 'Account sign-up is not set up yet (Firebase Authentication is not enabled). Please try again later.',
    API_KEY_INVALID: 'Account sign-up is misconfigured (invalid API key). Please contact support.',
    API_KEY_HTTP_REFERRER_BLOCKED: 'Account sign-up is not allowed from this website yet. Please contact support.',
    PERMISSION_DENIED: 'Account sign-up is not allowed from this website yet. Please contact support.',
    PASSWORD_DOES_NOT_MEET_REQUIREMENTS: 'Your password does not meet the requirements. Try a longer password with letters and numbers.',
  };

  async function firebase(path, body) {
    if (!cfg.firebaseApiKey) throw new Error('Accounts are not configured yet.');
    let response;
    try {
      response = await fetch(`${IDENTITY}/${path}?key=${encodeURIComponent(cfg.firebaseApiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error('Could not reach the sign-in service. Check your connection.');
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const raw = String(payload?.error?.message || payload?.error?.status || `HTTP ${response.status}`);
      const code = raw.split(' ')[0].split(':')[0];
      const reason = payload?.error?.details?.find?.((d) => d?.reason)?.reason;
      const known = MESSAGES[code] || (reason && MESSAGES[reason]);
      if (!known) console.error('Firebase Auth error', raw, payload);
      throw new Error(known || `Something went wrong (${reason || code}). Please try again or contact support.`);
    }
    return payload;
  }

  function credentials(form) {
    const email = form.email.value.trim();
    const password = form.password.value;
    if (!EMAIL.test(email)) throw new Error('Enter a valid email address.');
    if (password.length < 8) throw new Error('Use a password with at least 8 characters.');
    return { email, password };
  }

  function status(el, message, kind = 'info') {
    if (!el) return;
    el.textContent = message;
    el.dataset.kind = kind;
    el.hidden = !message;
  }

  // ----- Download buttons -----
  document.querySelectorAll('[data-store]').forEach((link) => {
    const store = link.dataset.store;
    const url = store === 'ios' ? cfg.iosUrl : cfg.androidUrl;
    const note = link.querySelector('[data-store-note]');
    if (url) {
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener';
      if (store === 'android' && cfg.androidNote && note) note.textContent = cfg.androidNote;
    } else {
      link.removeAttribute('href');
      link.setAttribute('aria-disabled', 'true');
      link.classList.add('is-soon');
      if (note) note.textContent = 'Coming soon';
    }
  });

  // ----- Create account -----
  const signup = document.querySelector('#signup-form');
  if (signup) {
    const out = signup.querySelector('[data-status]');
    signup.addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = signup.querySelector('button[type="submit"]');
      status(out, '');
      if (!signup.terms.checked) return status(out, 'Please accept the privacy policy to continue.', 'error');
      let creds;
      try { creds = credentials(signup); } catch (error) { return status(out, error.message, 'error'); }
      button.disabled = true;
      button.textContent = 'Creating account…';
      try {
        const session = await firebase('accounts:signUp', { ...creds, returnSecureToken: true });
        await firebase('accounts:sendOobCode', { requestType: 'VERIFY_EMAIL', idToken: session.idToken }).catch(() => {});
        signup.reset();
        signup.querySelector('.form-fields').hidden = true;
        status(out, `Account created for ${creds.email}. We sent you a verification email. Download the app and sign in with this email and password.`, 'success');
      } catch (error) {
        status(out, error.message, 'error');
      } finally {
        button.disabled = false;
        button.textContent = 'Create my account';
      }
    });
  }

  // ----- Delete account -----
  const removal = document.querySelector('#delete-form');
  if (removal) {
    const out = removal.querySelector('[data-status]');
    removal.addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = removal.querySelector('button[type="submit"]');
      status(out, '');
      let creds;
      try { creds = credentials(removal); } catch (error) { return status(out, error.message, 'error'); }
      if (!removal.confirm.checked) return status(out, 'Tick the box to confirm permanent deletion.', 'error');
      button.disabled = true;
      button.textContent = 'Deleting…';
      try {
        const session = await firebase('accounts:signInWithPassword', { ...creds, returnSecureToken: true });
        const api = (cfg.apiUrl || '').replace(/\/$/, '');
        const response = await fetch(`${api}/v1/mobile/account`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${session.idToken}`, Accept: 'application/json' },
        }).catch(() => null);
        if (!response || !response.ok) {
          throw new Error(`We could not delete your driving data right now. Please try again later or email ${cfg.supportEmail}.`);
        }
        await firebase('accounts:delete', { idToken: session.idToken });
        removal.reset();
        removal.querySelector('.form-fields').hidden = true;
        status(out, 'Your account, synced trips and driving profile have been permanently deleted.', 'success');
      } catch (error) {
        status(out, error.message, 'error');
      } finally {
        button.disabled = false;
        button.textContent = 'Permanently delete my account';
      }
    });
  }

  document.querySelectorAll('[data-support-href]').forEach((el) => { el.href = `mailto:${cfg.supportEmail}`; });
  document.querySelectorAll('[data-support-email]').forEach((el) => {
    el.textContent = cfg.supportEmail;
    if (el.tagName === 'A') el.href = `mailto:${cfg.supportEmail}`;
  });
})();
