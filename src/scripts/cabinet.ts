// Client cabinet: login, abonements, freeze, profile and visits.
// apiUrl comes from the data-api-url attribute on #cab (set from PUBLIC_CABINET_API_URL at build time).
  (() => {
    const apiUrl = document.getElementById('cab')?.dataset.apiUrl ?? '';
    const TOKEN_KEY = 'revat-cabinet-token';
    const EMAIL_KEY = 'revat-cabinet-email';
    const SOON_DAYS = 7;

    const $ = (id) => document.getElementById(id);
    const loginEl = $('cab-login');
    const appEl = $('cab-app');
    const cabEl = $('cab');
    const emailStep = $('cab-email-step');
    const codeStep = $('cab-code-step');
    const emailForm = $('cab-email-form');
    const codeForm = $('cab-code-form');
    const cardsEl = $('cab-cards');
    const freezeEl = $('cab-freeze');
    let freezeTarget = null;
    let freezeMax = 1;

    // localStorage keeps the login across browser restarts; it can throw in private windows or with blocked storage
    const store = {
      get: (key) => { try { return localStorage.getItem(key); } catch { return null; } },
      set: (key, value) => { try { localStorage.setItem(key, value); } catch { /* not persisted */ } },
      del: (key) => { try { localStorage.removeItem(key); } catch { /* nothing to clear */ } },
    };

    const setStatus = (form, message, isError = false) => {
      const el = form.querySelector('.form-status');
      el.textContent = message;
      el.classList.toggle('is-error', isError);
    };

    const setBusy = (form, busy) => {
      form.classList.toggle('is-loading', busy);
      form.querySelector('.btn').classList.toggle('is-loading', busy);
    };

    const errorText = (status) => {
      if (status === 429) return 'Забагато спроб. Спробуйте пізніше.';
      if (status === 400) return 'Перевірте дані у формі.';
      return 'Немає зв’язку з сервером. Спробуйте ще раз.';
    };

    const formatDate = (iso) => {
      if (!iso) return null;
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return null;
      return date.toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv', day: 'numeric', month: 'long', year: 'numeric' });
    };

    const daysUntil = (iso) => {
      if (!iso) return null;
      const end = new Date(iso).getTime();
      if (Number.isNaN(end)) return null;
      return Math.ceil((end - Date.now()) / 86400000);
    };

    const el = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };

    const plural = (n, one, few, many) => {
      const mod10 = n % 10;
      const mod100 = n % 100;
      if (mod10 === 1 && mod100 !== 11) return one;
      if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
      return many;
    };

    // Card state: frozen wins, then expiring soon, otherwise active
    const cardState = (item) => {
      if (item.is_frozen) return { key: 'frozen', label: 'Заморожено' };
      const left = daysUntil(item.expires_at);
      if (left !== null && left <= SOON_DAYS) return { key: 'soon', label: 'Скоро закінчиться' };
      return { key: 'active', label: 'Активний' };
    };

    const renderCard = (item) => {
      const state = cardState(item);
      const li = el('li', `cab-card cab-card--${state.key}`);

      const top = el('div', 'cab-card-top');
      top.appendChild(el('span', 'cab-card-kind', item.title));
      top.appendChild(el('span', `cab-badge cab-badge--${state.key}`, state.label));
      li.appendChild(top);

      const remaining = item.remaining_visits;
      if (remaining !== null) {
        li.appendChild(el('h3', 'cab-card-title', `${remaining} ${plural(remaining, 'заняття', 'заняття', 'занять')}`));
      } else {
        li.appendChild(el('h3', 'cab-card-title', 'Без обмежень'));
      }

      const expires = formatDate(item.expires_at);
      const bought = formatDate(item.created_at);
      // Freeze days still available, computed by the API (type limit minus days already frozen)
      const freezeLeft = item.allow_freeze ? item.freeze_days_left : null;
      if (expires || bought || freezeLeft !== null) {
        const box = el('div', 'cab-card-box');
        if (item.location) box.appendChild(el('span', null, item.location));
        if (bought) box.appendChild(el('span', null, `Куплено ${bought}`));
        if (expires) {
          box.appendChild(el('strong', null, `Діє до ${expires}`));
          const left = daysUntil(item.expires_at);
          if (left !== null && left > 0) box.appendChild(el('span', null, `Ще ${left} ${plural(left, 'день', 'дні', 'днів')}`));
        }
        if (freezeLeft !== null) box.appendChild(el('span', null, `Днів для заморозки: ${freezeLeft}`));
        li.appendChild(box);
      }

      const actions = el('div', 'cab-card-actions');
      if (item.is_frozen) {
        const unfreezeBtn = el('button', 'cab-btn-outline', 'Розморозити');
        unfreezeBtn.type = 'button';
        unfreezeBtn.addEventListener('click', () => unfreeze(item, unfreezeBtn));
        actions.appendChild(unfreezeBtn);
      } else if (item.allow_freeze && freezeLeft === 0) {
        actions.appendChild(el('p', 'cab-card-note', 'Днів для заморозки немає'));
      } else if (item.allow_freeze) {
        const freezeBtn = el('button', 'cab-btn-outline', 'Заморозити');
        freezeBtn.type = 'button';
        freezeBtn.addEventListener('click', () => openFreeze(item));
        actions.appendChild(freezeBtn);
      } else {
        // Types without freezing (e.g. single visits) show a note instead of the button
        actions.appendChild(el('p', 'cab-card-note', 'Цей абонемент не заморожується'));
      }
      const renew = el('a', 'btn btn--red cab-btn-renew', 'Купити новий');
      renew.href = '/#price';
      actions.appendChild(renew);
      li.appendChild(actions);

      return li;
    };

    // Removes the freeze from a card's abonement, then reloads the list
    const unfreeze = async (item, button) => {
      const token = store.get(TOKEN_KEY);
      if (!token) return showLogin();

      button.disabled = true;
      button.textContent = 'Знімаємо паузу…';
      try {
        const res = await fetch(`${apiUrl}/cabinet-api/me/abonements/${item.id}/unfreeze`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          store.del(TOKEN_KEY);
          return showLogin();
        }
        if (!res.ok) throw new Error(String(res.status));
        await loadAbonements();
      } catch {
        button.disabled = false;
        button.textContent = 'Розморозити';
        $('cab-error').textContent = 'Не вдалося розморозити абонемент. Спробуйте ще раз.';
        $('cab-error').hidden = false;
      }
    };

    const renderAbonements = (abonements) => {
      cardsEl.removeAttribute('aria-busy');
      cardsEl.replaceChildren(...abonements.map(renderCard));
      $('cab-empty').hidden = abonements.length > 0;
      const active = abonements.filter((a) => !a.is_frozen).length;
      const frozen = abonements.length - active;
      const parts = [];
      if (active) parts.push(`${active} ${plural(active, 'активний абонемент', 'активні абонементи', 'активних абонементів')}`);
      if (frozen) parts.push(`${frozen} ${plural(frozen, 'на паузі', 'на паузі', 'на паузі')}`);
      $('cab-summary').textContent = parts.join(', ') || 'Немає активних абонементів';
    };

    // Name from Altegio: greeting, header button and avatar; email is the fallback
    const applyAccount = (name, email) => {
      const parts = (name || '').trim().split(/\s+/).filter(Boolean);
      $('cab-greeting').textContent = parts.length ? `Привіт, ${parts[0]}!` : 'Привіт!';
      $('site-user-name').textContent = parts.length ? parts[0] : 'Кабінет';
      $('cab-side-user-name').textContent = parts.length ? parts.join(' ') : 'Кабінет';
      const initials = parts.length
        ? parts.slice(0, 2).map((w) => w[0]).join('')
        : (email || '?')[0];
      $('site-user-avatar').textContent = initials.toUpperCase();
      $('cab-avatar').textContent = initials.toUpperCase();
    };

    const showLogin = () => {
      cabEl.removeAttribute('data-view');
      document.documentElement.removeAttribute('data-session');
      appEl.hidden = true;
      loginEl.hidden = false;
      codeStep.hidden = true;
      emailStep.hidden = false;
    };

    const showApp = (email) => {
      cabEl.dataset.view = 'app';
      document.documentElement.dataset.session = 'in';
      loginEl.hidden = true;
      appEl.hidden = false;
      $('cab-email-view').textContent = email;
      $('site-user-mail').textContent = email;
    };

    const loadAbonements = async () => {
      const token = store.get(TOKEN_KEY);
      if (!token) return showLogin();

      try {
        const res = await fetch(`${apiUrl}/cabinet-api/me/abonements`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          store.del(TOKEN_KEY);
          return showLogin();
        }
        if (!res.ok) throw new Error(String(res.status));
        const data = await res.json();
        showApp(store.get(EMAIL_KEY) || '');
        applyAccount(data.name, store.get(EMAIL_KEY) || '');
        $('cab-error').hidden = true;
        renderAbonements(data.abonements ?? []);
      } catch {
        showApp(store.get(EMAIL_KEY) || '');
        cardsEl.removeAttribute('aria-busy');
        cardsEl.replaceChildren();
        $('cab-empty').hidden = true;
        $('cab-error').hidden = false;
      }
    };

    emailForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const email = emailForm.email.value.trim();
      if (!emailForm.email.checkValidity()) {
        setStatus(emailForm, 'Введіть коректний email.', true);
        return;
      }
      setBusy(emailForm, true);
      try {
        const res = await fetch(`${apiUrl}/cabinet-api/auth/request-code`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        });
        if (!res.ok) throw new Error(String(res.status));
        store.set(EMAIL_KEY, email);
        emailStep.hidden = true;
        codeStep.hidden = false;
        setStatus(codeForm, 'Якщо адреса є в нашій базі, код прийде на пошту.');
        codeForm.code.focus();
      } catch (err) {
        setStatus(emailForm, errorText(Number(err.message)), true);
      } finally {
        setBusy(emailForm, false);
      }
    });

    codeForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const code = codeForm.code.value.trim();
      if (!/^\d{6}$/.test(code)) {
        setStatus(codeForm, 'Код складається з 6 цифр.', true);
        return;
      }
      setBusy(codeForm, true);
      try {
        const res = await fetch(`${apiUrl}/cabinet-api/auth/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: store.get(EMAIL_KEY) || '', code }),
        });
        if (res.status === 401) {
          setStatus(codeForm, 'Код неправильний або прострочений. Запросіть новий.', true);
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        const data = await res.json();
        store.set(TOKEN_KEY, data.token);
        codeForm.reset();
        await loadAbonements();
      } catch (err) {
        setStatus(codeForm, errorText(Number(err.message)), true);
      } finally {
        setBusy(codeForm, false);
      }
    });

    $('cab-change-email').addEventListener('click', () => {
      codeForm.reset();
      codeStep.hidden = true;
      emailStep.hidden = false;
    });

    const logout = () => {
      const token = store.get(TOKEN_KEY);
      store.del(TOKEN_KEY);
      store.del(EMAIL_KEY);
      if (token) {
        fetch(`${apiUrl}/cabinet-api/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => { /* the token is already gone from this browser */ });
      }
      cardsEl.replaceChildren();
      showLogin();
    };
    // Push for abonement expiry notices (optional; email is always sent)
    const vapidKey = cabEl?.dataset.vapidKey ?? '';
    const pushEl = $('cab-notify');
    const pushBtn = $('cab-push-toggle');
    const pushStatus = $('cab-push-status');
    const pushSupported = Boolean(vapidKey) && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

    const urlBase64ToUint8Array = (base64) => {
      const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
      const raw = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
      return Uint8Array.from(raw, (c) => c.charCodeAt(0));
    };

    const pushRequest = async (method, body) => {
      const res = await fetch(`${apiUrl}/cabinet-api/me/push-subscription`, {
        method,
        headers: { Authorization: `Bearer ${store.get(TOKEN_KEY)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return res.ok;
    };

    // Enabled and disabled look different on purpose: red "enable" call to action, dark "on" state
    const setPushState = (on, text = '') => {
      pushBtn.textContent = on ? 'Вимкнути push-сповіщення' : 'Увімкнути push-сповіщення';
      pushBtn.classList.toggle('is-on', on);
      pushBtn.classList.toggle('btn--red', !on);
      pushBtn.setAttribute('aria-pressed', String(on));
      pushStatus.textContent = text;
    };

    const setPushLoading = (loading) => {
      pushBtn.classList.toggle('is-loading', loading);
      pushBtn.disabled = loading;
      pushBtn.setAttribute('aria-busy', String(loading));
    };

    const togglePush = async () => {
      setPushLoading(true);
      try {
        const reg = await navigator.serviceWorker.ready;
        const existing = await reg.pushManager.getSubscription();
        if (existing) {
          await pushRequest('DELETE', { endpoint: existing.endpoint });
          await existing.unsubscribe();
          setPushState(false, 'Push-сповіщення вимкнено.');
          return;
        }
        if ((await Notification.requestPermission()) !== 'granted') {
          setPushState(false, 'Дозвіл на сповіщення не надано.');
          return;
        }
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapidKey) });
        const json = sub.toJSON();
        if (!(await pushRequest('POST', { endpoint: json.endpoint, keys: json.keys }))) {
          await sub.unsubscribe();
          setPushState(false, 'Не вдалося увімкнути. Спробуйте пізніше.');
          return;
        }
        setPushState(true, 'Push-сповіщення увімкнено.');
      } catch {
        setPushState(false, 'Не вдалося змінити налаштування.');
      } finally {
        setPushLoading(false);
      }
    };

    if (pushSupported) {
      pushEl.hidden = false;
      setPushLoading(true);
      navigator.serviceWorker.ready
        .then((reg) => reg.pushManager.getSubscription())
        .then((sub) => setPushState(Boolean(sub)))
        .catch(() => { pushEl.hidden = true; })
        .finally(() => setPushLoading(false));
      pushBtn.addEventListener('click', togglePush);
    }

    $('cab-logout').addEventListener('click', logout);
    document.querySelectorAll('[data-logout]').forEach((btn) => btn.addEventListener('click', logout));


    // Profile data: name, phone and email from the client card in the studio
    const fillProfile = (profile) => {
      $('cab-profile-fullname').textContent = profile.name || '—';
      $('cab-profile-phone').textContent = profile.phone || '—';
      $('cab-profile-email').textContent = profile.email || '—';
      $('cab-profile-card').removeAttribute('aria-busy');
    };
    const loadProfile = async () => {
      const token = store.get(TOKEN_KEY);
      if (!token) return showLogin();

      $('cab-profile-error').hidden = true;
      try {
        const res = await fetch(`${apiUrl}/cabinet-api/me/profile`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          store.del(TOKEN_KEY);
          return showLogin();
        }
        if (!res.ok) throw new Error(String(res.status));
        const data = await res.json();
        fillProfile(data.profile ?? {});
      } catch {
        $('cab-profile-error').hidden = false;
      }
    };

    // Visits: attended trainings of the last 3 months, grouped by month, newest first
    const visitsGroupsEl = $('cab-visits-groups');
    const weekday = (date, style) => date.toLocaleDateString('uk-UA', { weekday: style }).replace('.', '');

    const renderVisitRow = (item) => {
      const date = new Date(item.date.replace(' ', 'T'));
      const li = el('li', 'cab-visit');
      const badge = el('span', 'cab-visit-badge');
      li.appendChild(badge);
      badge.appendChild(el('strong', null, String(date.getDate())));
      badge.appendChild(el('span', null, weekday(date, 'short').toUpperCase()));

      const dateEl = el('span', 'cab-visit-date');
      dateEl.appendChild(el('strong', null, date.toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' })));
      dateEl.appendChild(el('span', null, `, ${weekday(date, 'long')}`));
      li.appendChild(dateEl);

      const head = el('div', 'cab-visit-head');
      head.appendChild(el('span', 'cab-visit-time', date.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' })));
      const trainer = el('span', 'cab-visit-trainer');
      if (item.trainer?.avatar) {
        const img = el('img', 'cab-visit-avatar');
        img.src = item.trainer.avatar;
        img.alt = '';
        img.loading = 'lazy';
        trainer.appendChild(img);
      }
      trainer.appendChild(el('span', null, item.trainer?.name ?? ''));
      head.appendChild(trainer);
      li.appendChild(head);

      const place = el('span', 'cab-visit-place');
      place.innerHTML = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>';
      place.appendChild(document.createTextNode(item.location ?? ''));
      li.appendChild(place);

      li.appendChild(el('span', 'cab-visit-type', item.title));
      return li;
    };

    const renderVisits = (items) => {
      const cutoff = new Date();
      cutoff.setMonth(cutoff.getMonth() - 3);
      const visits = items.filter((i) => i.type === 'visit' && i.status === 'arrived'
        && new Date(i.date.replace(' ', 'T')) >= cutoff);

      const months = new Map();
      for (const item of visits) {
        const date = new Date(item.date.replace(' ', 'T'));
        const key = `${date.getFullYear()}-${date.getMonth()}`;
        if (!months.has(key)) months.set(key, { title: date.toLocaleDateString('uk-UA', { month: 'long', year: 'numeric' }), items: [] });
        months.get(key).items.push(item);
      }

      visitsGroupsEl.removeAttribute('aria-busy');
      $('cab-visits-empty').hidden = visits.length > 0;
      visitsGroupsEl.replaceChildren(...[...months.values()].map((month) => {
        const section = el('section', 'cab-visits-month');
        const head = el('div', 'cab-visits-month-head');
        head.appendChild(el('h2', 'cab-section-title', month.title));
        head.appendChild(el('span', 'cab-visits-count', `${month.items.length} ${plural(month.items.length, 'тренування', 'тренування', 'тренувань')}`));
        section.appendChild(head);

        const card = el('div', 'cab-visits-card');
        const thead = el('div', 'cab-visits-thead');
        ['Дата', 'Час', 'Тренер', 'Локація', 'Тип тренування'].forEach((label) => thead.appendChild(el('span', null, label)));
        card.appendChild(thead);
        const list = el('ul', 'cab-visits-list');
        list.replaceChildren(...month.items.map(renderVisitRow));
        card.appendChild(list);
        section.appendChild(card);
        return section;
      }));
    };

    const loadVisits = async () => {
      const token = store.get(TOKEN_KEY);
      if (!token) return showLogin();

      $('cab-visits-error').hidden = true;
      try {
        const res = await fetch(`${apiUrl}/cabinet-api/me/visits`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          store.del(TOKEN_KEY);
          return showLogin();
        }
        if (!res.ok) throw new Error(String(res.status));
        const data = await res.json();
        renderVisits(data.items ?? []);
      } catch {
        $('cab-visits-error').hidden = false;
        visitsGroupsEl.removeAttribute('aria-busy');
      }
    };

    // Tabs switch between the abonements, visits and profile sections
    const showTab = (tab) => {
      document.querySelectorAll('[data-tab]').forEach((l) => l.classList.toggle('is-active', l.dataset.tab === tab));
      $('abonements').hidden = tab !== 'abonements';
      $('visits').hidden = tab !== 'visits';
      $('profile').hidden = tab !== 'profile';
      if (tab === 'visits') loadVisits();
      if (tab === 'profile') loadProfile();
    };
    document.querySelectorAll('[data-tab]').forEach((link) => {
      link.addEventListener('click', (event) => {
        event.preventDefault();
        showTab(link.dataset.tab);
      });
    });

    // Freeze modal (UI only): 1 to 5 days per design, confirm stays disabled until the API exists
    // Max days come from the abonement (freeze_period from Altegio), not a fixed number
    const clampDays = (value) => Math.min(freezeMax, Math.max(1, Number.parseInt(value, 10) || 1));
    // Preview of the freeze: starts today, the expiration moves by the chosen days
    const updateFreezeInfo = () => {
      if (!freezeTarget) return;
      const days = clampDays($('cab-days').value);
      $('cab-freeze-from').textContent = formatDate(new Date().toISOString()) ?? '—';
      const until = freezeTarget.expires_at ? new Date(freezeTarget.expires_at) : null;
      if (until && !Number.isNaN(until.getTime())) until.setDate(until.getDate() + days);
      $('cab-freeze-until').textContent = (until && formatDate(until.toISOString())) || '—';
    };
    const openFreeze = (item) => {
      freezeTarget = item;
      freezeMax = Math.max(1, item.freeze_days_left);
      $('cab-freeze-sub').textContent = item.title;
      $('cab-days').max = String(freezeMax);
      $('cab-days').value = String(freezeMax);
      $('cab-freeze-error').hidden = true;
      $('cab-freeze-confirm').disabled = false;
      updateFreezeInfo();
      freezeEl.hidden = false;
      $('cab-days').focus();
    };
    const closeFreeze = () => { freezeEl.hidden = true; freezeTarget = null; };
    $('cab-freeze-close').addEventListener('click', closeFreeze);
    $('cab-freeze-cancel').addEventListener('click', closeFreeze);
    freezeEl.addEventListener('click', (event) => { if (event.target === freezeEl) closeFreeze(); });
    $('cab-days-minus').addEventListener('click', () => { $('cab-days').value = clampDays(Number($('cab-days').value) - 1); updateFreezeInfo(); });
    $('cab-days-plus').addEventListener('click', () => { $('cab-days').value = clampDays(Number($('cab-days').value) + 1); updateFreezeInfo(); });
    $('cab-days').addEventListener('change', () => { $('cab-days').value = clampDays($('cab-days').value); updateFreezeInfo(); });

    const freezeErrors = {
      not_found: 'Абонемент не знайдено. Оновіть сторінку.',
      freeze_not_allowed: 'Цей абонемент не можна заморозити.',
      already_frozen: 'Абонемент уже на паузі.',
      limit_exceeded: 'Стільки днів недоступно. Зменште кількість.',
      rejected: 'Заморозку не прийнято. Перевірте кількість днів.',
      try_later: 'Не вдалося заморозити. Спробуйте пізніше.',
    };
    $('cab-freeze-confirm').addEventListener('click', async () => {
      if (!freezeTarget) return;
      const token = store.get(TOKEN_KEY);
      if (!token) return showLogin();

      const confirmBtn = $('cab-freeze-confirm');
      const errorEl = $('cab-freeze-error');
      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Заморожуємо…';
      errorEl.hidden = true;
      try {
        const res = await fetch(`${apiUrl}/cabinet-api/me/abonements/${freezeTarget.id}/freeze`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ days: clampDays($('cab-days').value) }),
        });
        if (res.status === 401) {
          store.del(TOKEN_KEY);
          closeFreeze();
          return showLogin();
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error('freeze'), { code: data.code });
        closeFreeze();
        await loadAbonements();
      } catch (err) {
        errorEl.textContent = freezeErrors[err.code] || freezeErrors.try_later;
        errorEl.hidden = false;
      } finally {
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Заморозити';
      }
    });

    // Pull to refresh: dragging down from the top reloads the open section in place.
    // Native pull-to-refresh does not exist in the iOS home-screen app, so this is done here.
    const ptr = $('cab-ptr');
    const PULL_MAX = 110;
    const PULL_TRIGGER = 70;
    let pullStartY = null;
    let pullDist = 0;
    let refreshing = false;

    const refreshActive = () => {
      if (!$('visits').hidden) return loadVisits();
      if (!$('profile').hidden) return loadProfile();
      return loadAbonements();
    };
    const setPullDistance = (dist) => {
      ptr.hidden = dist === 0;
      ptr.style.transform = `translate(-50%, ${dist - 48}px)`;
    };

    document.addEventListener('touchstart', (event) => {
      if (window.scrollY > 0 || refreshing || !store.get(TOKEN_KEY)) return;
      pullStartY = event.touches[0].clientY;
      pullDist = 0;
    }, { passive: true });

    document.addEventListener('touchmove', (event) => {
      if (pullStartY === null) return;
      pullDist = Math.max(0, Math.min(PULL_MAX, event.touches[0].clientY - pullStartY));
      setPullDistance(pullDist);
    }, { passive: true });

    document.addEventListener('touchend', async () => {
      if (pullStartY === null) return;
      pullStartY = null;
      if (pullDist < PULL_TRIGGER) return setPullDistance(0);
      refreshing = true;
      ptr.classList.add('is-loading');
      setPullDistance(PULL_TRIGGER);
      try {
        await refreshActive();
      } finally {
        refreshing = false;
        ptr.classList.remove('is-loading');
        setPullDistance(0);
      }
    });

    if (!apiUrl) {
      $('cab-config').hidden = false;
      emailStep.hidden = true;
      return;
    }
    loadAbonements();
  })();
