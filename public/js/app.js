// Flowr web app. Plain JS, no build step (fleet "Plannr stack").
(function () {
  'use strict';

  const INTENSITY = {
    low: { label: 'Low', note: 'Heats 10 minutes, rests 30. A light background scent.' },
    medium: { label: 'Medium', note: 'Heats 15 minutes, rests 15. Noticeable without taking over.' },
    high: { label: 'High', note: 'Heats 30 minutes, rests 10. Fills the room.' },
    max: { label: 'Max', note: 'Heats all the time, like a normal Wallflower. Uses the bulb fastest.' },
  };
  const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const state = { user: null, csrf: '', diffusers: [], loaded: false, timer: null, refills: {}, bridge: null, scroll: {} };
  const TABS = [['home', 'Home', 'home'], ['history', 'History', 'history'], ['setup', 'Setup', 'plug'], ['profile', 'Profile', '']];
  const route = () => { const r = (location.hash.replace(/^#\/?/, '') || 'home').split('/')[0]; return ['home', 'history', 'setup', 'profile'].includes(r) ? r : 'home'; };
  history.scrollRestoration = 'manual';
  const app = document.getElementById('app');
  const sheetRoot = document.getElementById('sheet-root');

  // ---------- helpers ----------
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Same icon helper shape as Buttermilk (fleet standard): Lucide-weight line paths, 24px, 2px stroke.
  const P = {
    home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
    history: 'M3 12a9 9 0 1 0 3-6.7M3 4v4h4M12 7v5l3 2',
    plug: 'M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z',
    plus: 'M12 5v14M5 12h14',
    chev: 'M9 6l6 6-6 6',
    back: 'M15 5l-7 7 7 7',
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
    out: 'M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H4',
    check: 'M5 12l5 5L20 7',
  };
  const icon = (n, cls = '') => `<svg class="${cls}" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${P[n] || ''}"/></svg>`;
  const initials = (name) => (String(name || '').trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2) || 'F').toUpperCase();
  const avatarHtml = (u, cls = 'avatar') => u && u.avatar
    ? `<span class="${cls}"><img src="${esc(u.avatar)}" alt="" referrerpolicy="no-referrer"></span>`
    : `<span class="${cls} initials">${esc(initials(u && u.name))}</span>`;

  async function api(path, opts = {}) {
    const init = { method: opts.method || 'GET', credentials: 'same-origin', cache: 'no-store', headers: {} };
    if (opts.body !== undefined) { init.body = JSON.stringify(opts.body); init.headers['Content-Type'] = 'application/json'; }
    if (init.method !== 'GET') init.headers['X-CSRF-Token'] = state.csrf;
    const res = await fetch('/api' + path, init);
    let data = {};
    try { data = await res.json(); } catch (e) { /* empty body */ }
    if (res.status === 401 && path !== '/auth/login') { state.user = null; render(); }
    if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
    return data;
  }

  let toastTimer;
  function toast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  const fmtTime = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    const ap = h >= 12 ? 'PM' : 'AM';
    return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${ap}`;
  };
  function daysText(mask) {
    if (mask === 127) return 'Every Day';
    if (mask === 62) return 'Weekdays';
    if (mask === 65) return 'Weekends';
    return DAY_NAMES.filter((_, i) => mask & (1 << i)).join(', ');
  }
  function ago(utc) {
    if (!utc) return 'never';
    const s = Math.max(0, (Date.now() - new Date(utc.replace(' ', 'T') + 'Z').getTime()) / 1000);
    if (s < 90) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} hr ago`;
    return `${Math.round(s / 86400)} days ago`;
  }

  function status(d) {
    if (d.never_seen) return { cls: 'idle', text: 'Waiting for Plug' };
    if (!d.online) return { cls: 'warn', text: 'Plug Offline' };
    if (!d.enabled) return { cls: 'idle', text: d.paused_by === 'home' ? 'Paused in Apple Home' : 'Off' };
    if (d.away) return { cls: 'idle', text: 'Away' };
    if (d.heating) return { cls: 'heating', text: `Heating · ${d.watts.toFixed(1)} W` };
    return { cls: '', text: 'Resting' };
  }

  // ---------- rendering ----------
  let lastRoute = null;
  function render() {
    if (!state.user) return renderLogin();
    const r = route();
    if (lastRoute && lastRoute !== r) state.scroll[lastRoute] = window.scrollY;
    const title = { home: 'Flowr', history: 'History', setup: 'Setup', profile: 'Profile' }[r];
    const views = { home: viewHome, history: viewHistory, setup: viewSetup, profile: viewProfile };
    app.innerHTML = `
      <header class="appbar"><div class="appbar-in center">
        ${r === 'home' ? '<img class="brand-mark" src="/img/mark.png" alt="">' : ''}<h1 class="${r === 'home' ? 'brand' : 'title'}">${title}</h1>
      </div></header>
      <main class="wrap">${views[r]()}</main>
      <nav class="tabbar"><div class="tabbar-in">${TABS.map(([k, l, i]) => `<a href="#/${k}" class="${k === r ? 'on' : ''}" ${k === r ? 'aria-current="page"' : ''}>${k === 'profile' ? avatarHtml(state.user, 'avatar tab') : icon(i)}<span>${l}</span></a>`).join('')}</div></nav>`;
    if (lastRoute !== r) { window.scrollTo(0, state.scroll[r] || 0); lastRoute = r; }
    if (r === 'history') loadRefills();
    if (r === 'setup' && !state.bridge) api('/me/bridge').then((b) => { state.bridge = b; if (route() === 'setup' && !sheetRoot.innerHTML) render(); }).catch(() => {});
  }

  const empty = () => `
    <div class="empty card">
      <h2>Make a Wallflower Smart</h2>
      <p>Add the Wallflower you plugged into a Shelly plug, then put Flowr on the plug.</p>
      <button class="btn primary" data-act="add">Add a Diffuser</button>
      <p class="buy-note">Need a plug? <a href="https://www.amazon.com/s?k=Shelly+Plug+US+Gen4&tag=flowrgear-20" target="_blank" rel="sponsored noopener">Get a Shelly Plug US Gen4 on Amazon</a>.<br><small>As an Amazon Associate, Flowr earns from qualifying purchases.</small></p>
    </div>`;

  function viewHome() {
    if (!state.loaded) return '';
    if (!state.diffusers.length) return empty();
    return state.diffusers.map(card).join('') + `<button class="btn block ghost-add" data-act="add">${icon('plus')}Add Another Diffuser</button>`;
  }

  function viewHistory() {
    if (!state.loaded) return '';
    if (!state.diffusers.length) return empty();
    return state.diffusers.map((d) => {
      const hist = lastDays(d.history, 14);
      const maxH = Math.max(1, ...hist.map((h) => h.hours));
      const week = hist.slice(-7).reduce((a, h) => a + h.hours, 0);
      const today = new Date().toISOString().slice(0, 10);
      const refills = state.refills[d.id];
      return `
        <section class="card">
          <h2 class="card-title">${esc(d.name)}</h2>
          <div class="scent">${d.scent ? esc(d.scent) : 'No scent named yet'}</div>
          <div class="stat-row">
            <div><b>${week.toFixed(1)} h</b><span>Heating This Week</span></div>
            <div><b>${Math.round(d.fill * 100)}%</b><span>Bulb Left</span></div>
            <div><b>${d.days_left === null ? '...' : d.days_left > 120 ? '120+' : d.days_left}</b><span>Days Left</span></div>
          </div>
          <div class="section-label">Heating, Last Two Weeks</div>
          <div class="bars big" aria-label="Heating hours per day">${hist.map((h) => `<span class="${h.day === today ? 'today' : ''}" style="height:${Math.max(3, (h.hours / maxH) * 100)}%" title="${h.day}: ${h.hours} h"></span>`).join('')}</div>
          <div class="bar-axis"><span>${shortDay(hist[0].day)}</span><span>Today</span></div>
          <div class="section-label">Bulbs</div>
          <div class="list">
            <div class="list-row"><div><div>${d.scent ? esc(d.scent) : 'Current bulb'}</div><div class="row-sub">In since ${esc(longDate(d.refilled_at))}</div><div class="row-sub">${esc(mixText(d.mix))}${d.ran_dry_hours !== null ? `. Ran dry at ${d.ran_dry_hours} h` : ''}</div></div><span class="row-val">${d.heat_hours} h so far</span></div>
            ${refills ? refills.map((x) => `<div class="list-row"><div><div>${x.scent ? esc(x.scent) : 'Unnamed bulb'}</div><div class="row-sub">Replaced ${esc(longDate(x.at))}${x.ran_dry_hours !== null ? `, ran dry at ${x.ran_dry_hours} h` : ''}</div>${x.mix && Object.keys(x.mix).some((k) => k !== 'before') ? `<div class="row-sub">${esc(mixText(x.mix))}</div>` : ''}</div><span class="row-val">${x.hours} h</span></div>`).join('') : '<div class="list-row muted">Loading...</div>'}
          </div>
          ${d.ran_dry_at ? '' : `<button class="btn block" data-act="ran-dry" data-id="${d.id}">It Ran Dry</button>
          <p class="hint">Tap when this bulb runs out, then refill. Its real heating hours, split by strength, show how strength affects bulb life.</p>`}
        </section>`;
    }).join('');
  }

  function viewSetup() {
    const b = state.bridge;
    return `
      <section class="card">
        <h2 class="card-title">Your Diffusers</h2>
        <div class="list">
          ${state.diffusers.map((d) => `<button class="list-row tap" data-act="plug" data-id="${d.id}"><div><div>${esc(d.name)}</div><div class="row-sub">${d.never_seen ? 'Plug not connected yet' : (d.online ? 'Plug connected' : 'Plug offline') + (d.missed_7d ? ` · ${d.missed_7d} missed check-in${d.missed_7d === 1 ? '' : 's'} this week` : '')}</div></div>${icon('chev', 'chev')}</button>`).join('') || '<div class="list-row muted">None yet.</div>'}
        </div>
        <button class="btn primary block" data-act="add" style="margin-top:14px">${icon('plus')}Add a Diffuser</button>
      </section>
      <section class="card">
        <h2 class="card-title">Apple Home</h2>
        <p class="hint">Your plug already works in Apple Home as an on/off switch. For every control in Home (strength, schedule, bulb left), add the Flowr plugin to Homebridge and paste these in:</p>
        <div class="field"><label>Server</label><div class="code-row"><code>${esc(b ? b.server : '...')}</code></div></div>
        <div class="field"><label>Bridge Token</label><div class="code-row"><code>${esc(b ? b.bridge_token : '...')}</code><button class="icon-btn bare" data-act="copy-token" aria-label="Copy token">${icon('copy')}</button></div>
          <div class="hint">Keep this private. Anyone with it can control your diffusers.</div></div>
      </section>`;
  }

  function viewProfile() {
    const u = state.user;
    const si = u.sign_ins || {};
    const yes = (on) => on ? `<span class="row-val on">${icon('check')}Connected</span>` : '<span class="row-val">Not connected</span>';
    return `
      <section class="profile-head">
        ${avatarHtml(u, 'avatar xl')}
        <div class="photo-actions">
          <label class="btn small">Change Photo<input type="file" accept="image/*" id="photo" hidden></label>
          ${u.avatar ? '<button class="btn small ghost" data-act="photo-remove">Remove</button>' : ''}
        </div>
      </section>
      <section class="card">
        <div class="field"><label for="pname">Name</label><input id="pname" value="${esc(u.name)}" maxlength="120"></div>
        <div class="field"><label>Email</label><div class="readonly">${esc(u.email)}</div></div>
        <button class="btn primary block" data-act="save-name">Save</button>
      </section>
      <section class="card">
        <h2 class="card-title small">Sign-In</h2>
        <div class="list">
          <div class="list-row"><div>Google</div>${yes(si.google)}</div>
          <div class="list-row"><div>Apple</div>${yes(si.apple)}</div>
          <div class="list-row"><div>Password</div>${si.password ? '<span class="row-val on">' + icon('check') + 'Set</span>' : '<span class="row-val">Not set</span>'}</div>
        </div>
      </section>
      <section class="card">
        <div class="list">
          <a class="list-row tap" href="/privacy/" target="_blank" rel="noopener"><div>Privacy</div>${icon('chev', 'chev')}</a>
          <a class="list-row tap" href="/terms/" target="_blank" rel="noopener"><div>Terms</div>${icon('chev', 'chev')}</a>
          <a class="list-row tap" href="mailto:support@kithold.com"><div>Contact Support</div>${icon('chev', 'chev')}</a>
        </div>
      </section>
      <button class="btn block" data-act="logout">${icon('out')}Sign Out</button>
      <button class="btn block danger plain" data-act="delete-account">Delete Account</button>`;
  }

  const shortDay = (ymd) => new Date(ymd + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const longDate = (utc) => utc ? new Date(utc.replace(' ', 'T') + 'Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  async function loadRefills() {
    for (const d of state.diffusers) {
      if (state.refills[d.id]) continue;
      state.refills[d.id] = null;
      api(`/diffusers/${d.id}/refills`).then((r) => { state.refills[d.id] = r.refills; if (route() === 'history' && !sheetRoot.innerHTML) render(); }).catch(() => {});
    }
  }

  function card(d) {
    const st = status(d);
    const pct = Math.round(d.fill * 100);
    const C = 2 * Math.PI * 56;
    const sched = d.schedule.enabled ? `${fmtTime(d.schedule.start)} to ${fmtTime(d.schedule.end)}, ${daysText(d.schedule.days)}` : 'No schedule. Runs whenever Power is on.';
    const left = d.days_left === null ? 'Learning how fast this bulb goes' : d.days_left > 120 ? '<b>Months</b> left at this pace' : `About <b>${d.days_left} ${d.days_left === 1 ? 'day' : 'days'}</b> left at this pace`;
    return `
      <section class="card" data-id="${d.id}">
        <div class="card-head">
          <div>
            <h2 class="card-title">${esc(d.name)}</h2>
            <div class="scent">${d.scent ? esc(d.scent) : 'No scent named yet'}</div>
          </div>
          <span class="pill ${st.cls}"><span class="dot"></span>${esc(st.text)}</span>
        </div>

        <div class="hero">
          <div class="ring ${pct <= 15 ? 'low' : ''}" aria-label="Bulb about ${pct} percent full">
            <svg viewBox="0 0 132 132"><circle class="track" cx="66" cy="66" r="56" fill="none" stroke-width="10"/>
              <circle class="fill" cx="66" cy="66" r="56" fill="none" stroke-width="10" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - d.fill)}"/></svg>
            <div class="ring-label"><div class="ring-pct">${pct}%</div><div class="ring-sub">Bulb Left</div></div>
          </div>
          <div class="hero-facts">
            <div>${left}</div>
            <div><b>${d.heat_hours}</b> of ${Math.round(d.bulb_hours)} heating hours used</div>
            <div>Refilled ${esc(ago(d.refilled_at))}</div>
          </div>
        </div>

        <div class="power">
          <div><div class="power-label">Power</div><div class="row-sub">${d.online || d.never_seen ? '' : 'Last heard from ' + esc(ago(d.last_seen_at))}</div></div>
          <button class="switch" role="switch" aria-checked="${d.enabled}" aria-label="Power" data-act="power"></button>
        </div>

        <div class="section-label">Intensity</div>
        <div class="seg" role="group" aria-label="Intensity">
          ${Object.keys(INTENSITY).map((k) => `<button data-act="intensity" data-val="${k}" aria-pressed="${d.intensity === k}">${INTENSITY[k].label}</button>`).join('')}
        </div>
        <div class="seg-note">${INTENSITY[d.intensity].note}</div>

        <button class="row" data-act="schedule" style="margin-top:12px">
          <div class="row-main"><div>Schedule</div><div class="row-sub">${esc(sched)}</div></div>${icon('chev', 'chev')}
        </button>
        <div class="power">
          <div><div class="power-label">Away</div><div class="row-sub">Stops heating until you're back. Your settings stay.</div></div>
          <button class="switch" role="switch" aria-checked="${d.away}" aria-label="Away" data-act="away"></button>
        </div>

        <div class="actions">
          <button class="btn primary" data-act="refill">Refilled</button>
          <button class="btn" data-act="settings">Settings</button>
        </div>
      </section>`;
  }

  // Heating hours per strength for one bulb: "Max 3.2 h, Medium 1.0 h, before logging 6.1 h".
  const MIX_ORDER = ['max', 'high', 'medium', 'low', 'unknown', 'before'];
  const MIX_LABEL = { max: 'Max', high: 'High', medium: 'Medium', low: 'Low', unknown: 'unknown strength', before: 'before logging' };
  function mixText(mix) {
    const parts = MIX_ORDER.filter((k) => mix && mix[k]).map((k) => `${MIX_LABEL[k]} ${mix[k].toFixed(1)} h`);
    return parts.length ? parts.join(', ') : 'No heating logged yet';
  }

  function lastDays(history, n) {
    const by = Object.fromEntries(history.map((h) => [h.day, h.hours]));
    const out = [];
    for (let i = n - 1; i >= 0; i--) {
      const day = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
      out.push({ day, hours: by[day] || 0 });
    }
    return out;
  }

  function renderLogin(error = '') {
    stopPolling();
    app.innerHTML = `
      <div class="wrap login">
        <form id="login" style="width:min(360px,88vw)">
          <img class="login-logo" src="/img/logo.webp" alt="Flowr" width="200" height="196">
          <div class="tag">Your Wallflower, on your schedule.</div>
          <div class="field"><label for="email">Email</label><input id="email" type="email" autocomplete="username" required></div>
          <div class="field"><label for="password">Password</label><input id="password" type="password" autocomplete="current-password" required></div>
          <div class="error">${esc(error)}</div>
          <button class="btn primary block" type="submit">Sign In</button>
          <div id="social" class="social" hidden>
            <div class="or"><span>or</span></div>
            <div id="g-btn" class="g-btn"></div>
            <div id="appleid-signin" class="a-btn" data-color="black" data-border="false" data-type="sign-in" data-border-radius="12" data-height="46"></div>
          </div>
        </form>
      </div>`;
    document.getElementById('login').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button'); btn.disabled = true;
      try {
        const r = await api('/auth/login', { method: 'POST', body: { email: e.target.email.value, password: e.target.password.value } });
        state.user = r.user; state.csrf = r.csrf_token;
        await refresh(); startPolling();
      } catch (err) { renderLogin(err.message); }
      finally { btn.disabled = false; }
    });
    setupSocial();
  }

  // ---------- Sign in with Google + Apple (web) ----------
  const loadScript = (src) => new Promise((ok, fail) => {
    if (document.querySelector(`script[src="${src}"]`)) return ok();
    const el = document.createElement('script'); el.src = src; el.async = true; el.onload = ok; el.onerror = fail;
    document.head.appendChild(el);
  });
  const tz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return ''; } };

  async function socialSignin(path, body) {
    try {
      const r = await api(path, { method: 'POST', body: { ...body, timezone: tz() } });
      state.user = r.user; state.csrf = r.csrf_token;
      await refresh(); startPolling();
    } catch (err) { renderLogin(err.message); }
  }

  async function setupSocial() {
    let cfg;
    try { cfg = await api('/auth/social-config'); } catch (e) { return; }
    const box = document.getElementById('social');
    if (!box || (!cfg.google_client_id && !cfg.apple_services_id)) return;
    box.hidden = false;
    if (cfg.google_client_id) {
      loadScript('https://accounts.google.com/gsi/client').then(() => {
        const el = document.getElementById('g-btn');
        if (!el || !window.google) return;
        google.accounts.id.initialize({ client_id: cfg.google_client_id, callback: (r) => socialSignin('/auth/google', { credential: r.credential }) });
        google.accounts.id.renderButton(el, { theme: 'outline', size: 'large', shape: 'rectangular', text: 'signin_with', logo_alignment: 'center', width: Math.min(400, el.clientWidth || 320) });
      }).catch(() => {});
    } else document.getElementById('g-btn')?.remove();
    if (cfg.apple_services_id) {
      loadScript('https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js').then(() => {
        if (!window.AppleID) return;
        AppleID.auth.init({ clientId: cfg.apple_services_id, scope: 'name email', redirectURI: location.origin + '/app/', usePopup: true });
        // Apple's script owns the button: it opens the popup itself on click. Calling signIn() here
        // too opened a SECOND popup and the first one's result never arrived. Listen for its events.
        if (!window.__flowrAppleWired) {
          window.__flowrAppleWired = true;
          document.addEventListener('AppleIDSignInOnSuccess', (ev) => {
            const d = ev.detail || {};
            const nm = d.user && d.user.name ? `${d.user.name.firstName || ''} ${d.user.name.lastName || ''}`.trim() : '';
            if (d.authorization && d.authorization.id_token) socialSignin('/auth/apple', { identity_token: d.authorization.id_token, name: nm });
          });
          document.addEventListener('AppleIDSignInOnFailure', (ev) => {
            const e = (ev.detail && ev.detail.error) || '';
            if (e !== 'popup_closed_by_user' && e !== 'user_cancelled_authorize') renderLogin(`Apple sign-in didn't finish (${e || 'no code'}). Try again.`);
          });
        }
      }).catch(() => {});
    } else document.getElementById('appleid-signin')?.remove();
  }

  // ---------- sheets ----------
  // Every sheet is one history step: Back, the edge swipe and the scrim all close it the same way.
  function openSheet(html, onMount) {
    const replacing = !!sheetRoot.innerHTML;
    sheetRoot.innerHTML = `<div class="scrim"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grabber"></div>${html}</div>`;
    const scrim = sheetRoot.querySelector('.scrim'), sheet = sheetRoot.querySelector('.sheet');
    requestAnimationFrame(() => { scrim.classList.add('open'); sheet.classList.add('open'); });
    scrim.addEventListener('click', closeSheet);
    if (!replacing) history.pushState({ sheet: true }, '');
    onMount && onMount(sheet);
  }
  function hideSheet() {
    const scrim = sheetRoot.querySelector('.scrim'), sheet = sheetRoot.querySelector('.sheet');
    if (!sheet) return;
    scrim.classList.remove('open'); sheet.classList.remove('open');
    setTimeout(() => { sheetRoot.innerHTML = ''; render(); }, 260);
  }
  function closeSheet() { if (history.state && history.state.sheet) history.back(); else hideSheet(); }
  window.addEventListener('popstate', () => { if (sheetRoot.innerHTML) hideSheet(); else render(); });
  window.addEventListener('hashchange', () => { if (!sheetRoot.innerHTML) render(); });

  function addSheet() {
    openSheet(`
      <h2>Add a Diffuser</h2>
      <form id="add">
        <div class="field"><label for="name">Room</label><input id="name" placeholder="Living Room" required maxlength="80"></div>
        <div class="field"><label for="scent">Scent</label><input id="scent" placeholder="Mahogany Teakwood" maxlength="80"></div>
        <div class="error"></div>
        <button class="btn primary block" type="submit">Add Diffuser</button>
      </form>`, (sheet) => {
      sheet.querySelector('form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const r = await api('/diffusers', { method: 'POST', body: { name: e.target.name.value, scent: e.target.scent.value } });
          await refresh(); setupSheet(r.diffuser.id);
        } catch (err) { sheet.querySelector('.error').textContent = err.message; }
      });
    });
  }

  async function setupSheet(id) {
    const s = await api(`/diffusers/${id}/setup`);
    openSheet(`
      ${s.seen ? connectionHtml(s) : ''}
      <h2>${s.seen ? 'Reinstall on the Plug' : 'Connect the Plug'}</h2>
      <p class="hint">Plug the Shelly into the wall and the Wallflower into the Shelly, and join the Shelly to your Wi-Fi with the Shelly app. Then, from a Mac on the same Wi-Fi, run this in the Flowr folder:</p>
      <div class="code">${esc(s.install)}</div>
      <p class="hint">The plug checks in within a minute. The card will switch from Waiting for Plug to Heating or Resting.</p>
      <p class="hint">Don't have the plug yet? <a href="https://www.amazon.com/s?k=Shelly+Plug+US+Gen4&tag=flowrgear-20" target="_blank" rel="sponsored noopener">Get a Shelly Plug US Gen4 on Amazon</a>. <small>(Flowr earns from qualifying purchases.)</small></p>
      <button class="btn block" data-close>Done</button>`, (sheet) => sheet.querySelector('[data-close]').addEventListener('click', closeSheet));
  }

  // Missed check-ins: stretches when the plug went quiet for more than two minutes.
  function connectionHtml(s) {
    const when = (utc) => new Date(utc.replace(' ', 'T') + 'Z').toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    const why = (r) => (r === true ? 'Plug restarted (power cut or crash)' : r === false ? 'Plug stayed on, lost its connection' : 'Cause not known yet');
    const dur = (m) => (m < 60 ? `${Math.max(1, m)} min` : `${Math.round(m / 6) / 10} hr`);
    const rows = s.gaps.map((g) => `<div class="list-row"><div><div>${esc(when(g.started_at))}, offline ${dur(g.minutes)}</div><div class="row-sub">${why(g.restarted)}</div></div></div>`).join('');
    return `
      <h2>Connection</h2>
      <p class="hint">${s.gaps.length ? `${s.gaps.length} missed check-in${s.gaps.length === 1 ? '' : 's'} in the last ${s.gap_days} days.` : `No missed check-ins in the last ${s.gap_days} days.`} The plug checks in every 30 seconds. Going quiet for more than two minutes counts as a miss.</p>
      ${rows ? `<div class="list">${rows}</div>` : ''}`;
  }

  function scheduleSheet(d) {
    let mask = d.schedule.days;
    openSheet(`
      <h2>Schedule</h2>
      <div class="power" style="border-top:0">
        <div><div class="power-label">Use a Schedule</div><div class="row-sub">When this is off, it runs whenever Power is on.</div></div>
        <button class="switch" role="switch" aria-checked="${d.schedule.enabled}" id="sched-on"></button>
      </div>
      <div class="two">
        <div class="field"><label for="start">Starts</label><input id="start" type="time" value="${d.schedule.start}"></div>
        <div class="field"><label for="end">Stops</label><input id="end" type="time" value="${d.schedule.end}"></div>
      </div>
      <div class="field"><label>Days</label><div class="days">${DAYS.map((l, i) => `<button type="button" data-day="${i}" aria-pressed="${!!(mask & (1 << i))}" aria-label="${DAY_NAMES[i]}">${l}</button>`).join('')}</div></div>
      <div class="error"></div>
      <button class="btn primary block" id="save">Save Schedule</button>`, (sheet) => {
      const tog = sheet.querySelector('#sched-on');
      tog.addEventListener('click', () => tog.setAttribute('aria-checked', tog.getAttribute('aria-checked') !== 'true'));
      sheet.querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => {
        mask ^= 1 << Number(b.dataset.day); b.setAttribute('aria-pressed', !!(mask & (1 << Number(b.dataset.day))));
      }));
      sheet.querySelector('#save').addEventListener('click', async () => {
        try {
          await patch(d.id, { schedule: { enabled: tog.getAttribute('aria-checked') === 'true', start: sheet.querySelector('#start').value, end: sheet.querySelector('#end').value, days: mask } });
          closeSheet(); toast('Schedule saved. The plug picks it up within 30 seconds.');
        } catch (err) { sheet.querySelector('.error').textContent = err.message; }
      });
    });
  }

  function refillSheet(d) {
    openSheet(`
      <h2>New Bulb</h2>
      <p class="hint">This resets the bulb to full and starts counting again. The old bulb lasted ${d.heat_hours} heating hours.</p>
      <div class="field"><label for="rscent">Scent</label><input id="rscent" value="${esc(d.scent)}" maxlength="80"></div>
      <div class="error"></div>
      <button class="btn primary block" id="go">Mark as Refilled</button>`, (sheet) => {
      sheet.querySelector('#go').addEventListener('click', async () => {
        try {
          const r = await api(`/diffusers/${d.id}/refilled`, { method: 'POST', body: { scent: sheet.querySelector('#rscent').value } });
          upsert(r.diffuser); delete state.refills[d.id]; closeSheet(); toast('Bulb reset to full.');
        } catch (err) { sheet.querySelector('.error').textContent = err.message; }
      });
    });
  }

  function settingsSheet(d) {
    const days = Math.round(d.bulb_hours / 24);
    openSheet(`
      <h2>Settings</h2>
      <div class="field"><label for="sname">Room</label><input id="sname" value="${esc(d.name)}" maxlength="80"></div>
      <div class="field"><label for="sscent">Scent</label><input id="sscent" value="${esc(d.scent)}" maxlength="80"></div>
      <div class="field"><label for="life">Bulb Life</label>
        <select id="life">${[20, 25, 30, 35, 40, 45, 60].map((n) => `<option value="${n * 24}" ${n === days ? 'selected' : ''}>${n} days of heating</option>`).join('')}${[20, 25, 30, 35, 40, 45, 60].includes(days) ? '' : `<option value="${d.bulb_hours}" selected>${days} days of heating</option>`}</select>
        <div class="hint">How many days of nonstop heating one bulb gives you. Flowr only counts time the heater is actually on.</div>
      </div>
      <div class="error"></div>
      <button class="btn primary block" id="save">Save</button>
      <div style="height:10px"></div>
      <button class="btn block" id="plug">Plug Setup</button>
      <div style="height:10px"></div>
      <button class="btn block danger" id="del">Remove Diffuser</button>`, (sheet) => {
      sheet.querySelector('#save').addEventListener('click', async () => {
        try {
          await patch(d.id, { name: sheet.querySelector('#sname').value, scent: sheet.querySelector('#sscent').value, bulb_hours: Number(sheet.querySelector('#life').value) });
          closeSheet(); toast('Saved.');
        } catch (err) { sheet.querySelector('.error').textContent = err.message; }
      });
      sheet.querySelector('#plug').addEventListener('click', () => setupSheet(d.id));
      sheet.querySelector('#del').addEventListener('click', async () => {
        if (!confirm(`Remove ${d.name}? Its history goes with it. The plug will stop following Flowr.`)) return;
        await api(`/diffusers/${d.id}`, { method: 'DELETE' });
        closeSheet(); await refresh();
      });
    });
  }

  // ---------- data ----------
  function upsert(d) {
    const i = state.diffusers.findIndex((x) => x.id === d.id);
    if (i >= 0) state.diffusers[i] = d; else state.diffusers.push(d);
    render();
  }
  async function patch(id, body) {
    const r = await api(`/diffusers/${id}`, { method: 'PATCH', body });
    upsert(r.diffuser);
    return r.diffuser;
  }
  async function refresh() {
    const r = await api('/diffusers');
    state.diffusers = r.diffusers; state.loaded = true;
    if (!sheetRoot.innerHTML) render(); // don't redraw under an open sheet
  }
  function startPolling() { stopPolling(); state.timer = setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 15000); }
  function stopPolling() { clearInterval(state.timer); }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.user) refresh().catch(() => {}); });

  // ---------- events ----------
  app.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    if (act === 'add') return addSheet();
            if (act === 'logout') { await api('/auth/logout', { method: 'POST' }).catch(() => {}); state.user = null; location.hash = '#/home'; return render(); }
    if (act === 'copy-token' && state.bridge) { navigator.clipboard?.writeText(state.bridge.bridge_token).then(() => toast('Token copied.')).catch(() => {}); return; }
    if (act === 'save-name') {
      try { const r = await api('/me', { method: 'PATCH', body: { name: document.getElementById('pname').value } }); state.user = r.user; render(); toast('Saved.'); } catch (err) { toast(err.message); }
      return;
    }
    if (act === 'photo-remove') {
      try { const r = await api('/me/avatar', { method: 'DELETE' }); state.user = r.user; render(); } catch (err) { toast(err.message); }
      return;
    }
    if (act === 'delete-account') {
      if (!confirm('Delete your Flowr account? Your diffusers and their history are deleted too. This can\'t be undone.')) return;
      try { await api('/me', { method: 'DELETE' }); state.user = null; state.diffusers = []; location.hash = '#/home'; render(); } catch (err) { toast(err.message); }
      return;
    }
    const id = Number(el.dataset.id || el.closest('[data-id]')?.dataset.id);
    const d = state.diffusers.find((x) => x.id === id);
    if (!d) return;
    try {
      if (act === 'power') await patch(id, { enabled: !d.enabled });
      if (act === 'away') await patch(id, { away: !d.away });
      if (act === 'intensity') await patch(id, { intensity: el.dataset.val });
      if (act === 'schedule') scheduleSheet(d);
      if (act === 'refill') refillSheet(d);
      if (act === 'ran-dry') {
        if (!confirm(`Mark ${d.scent || 'this bulb'} as run dry at ${d.heat_hours} heating hours?`)) return;
        const r = await api(`/diffusers/${id}/ran-dry`, { method: 'POST' });
        upsert(r.diffuser); render(); toast('Logged. Refill it when you are ready.');
      }
      if (act === 'settings') settingsSheet(d);
      if (act === 'plug') setupSheet(d.id);
    } catch (err) { toast(err.message); }
  });

  // Profile photo: read the file, let the server crop + shrink it.
  app.addEventListener('change', (e) => {
    if (e.target.id !== 'photo' || !e.target.files[0]) return;
    const f = e.target.files[0];
    const rd = new FileReader();
    rd.onload = async () => {
      toast('Uploading photo...');
      try { const r = await api('/me/avatar', { method: 'POST', body: { image: rd.result } }); state.user = r.user; render(); toast('Photo updated.'); }
      catch (err) { toast(err.message); }
    };
    rd.readAsDataURL(f);
  });

  // ---------- boot ----------
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { scope: '/app/' }).catch(() => {});
  api('/auth/me').then(async (r) => {
    state.user = r.user; state.csrf = r.csrf_token;
    await refresh(); startPolling();
  }).catch(() => render());
})();
