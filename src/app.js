(() => {
  'use strict';

  const T = window.__TAURI__;
  const invoke = T?.core?.invoke;
  const win = T?.window?.getCurrentWindow?.();
  const WIDGET = document.body.dataset.view === 'widget';
  const VIEW = WIDGET ? 'widget' : 'main';

  const KEY = 'minuteur.v1';
  const MAX = (23 * 3600 + 59 * 60 + 59) * 1000;
  const PRESETS = [1, 5, 10, 25];
  const BASE = WIDGET ? [340, 120] : [620, 320];
  const RADIUS = WIDGET ? 40 : 38;
  const SCALE_KEY = WIDGET ? 'wscale' : 'scale';

  const ICON = {
    play: '<svg viewBox="0 0 24 24"><path class="fill" d="M8 5.5v13l10.5-6.5z"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13M16 5.5v13"/></svg>',
    ok: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    cancel: '<svg viewBox="0 0 24 24"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
    repeat: '<svg viewBox="0 0 24 24"><path d="M4.5 12a7.5 7.5 0 0 1 13-5.1L20 9.5"/><path d="M20 4.5v5h-5"/><path d="M19.5 12a7.5 7.5 0 0 1-13 5.1L4 14.5"/><path d="M4 19.5v-5h5"/></svg>',
    bell: '<svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/></svg>',
  };

  const $ = id => document.getElementById(id);
  const on = (id, ev, fn, opt) => $(id)?.addEventListener(ev, fn, opt);
  const shell = $('shell'), timeEl = $('time'), sub = $('sub'), prog = $('prog');
  const btnMain = $('btnMain'), btnReset = $('btnReset'), label = $('label'), menu = $('menu'), grip = $('grip'), picker = $('picker');
  const seg = k => timeEl.querySelector(`.seg[data-k="${k}"]`);
  const segs = { h: seg('h'), m: seg('m'), s: seg('s') };
  const unitH = timeEl.querySelector('.unit[data-u="h"]'), colonH = timeEl.querySelector('.colon[data-c="h"]');

  // ---------- state ----------
  const DEFAULTS = {
    setMs: 300000, label: '', sound: true, pin: false,
    widget: false, wlocked: true, scale: 1, wscale: 1,
    status: 'idle', total: 0, endAt: 0, remaining: 0,
  };
  const load = () => {
    try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULTS }; }
  };
  const s = load();
  let raf = 0, lastKey = '', alarm = 0, ac = null, buf = '', autostart = false;

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {}
    T?.event?.emit('minuteur-sync', VIEW).catch(() => {});
  }

  const pad = n => String(n).padStart(2, '0');
  const split = ms => { const t = Math.ceil(ms / 1000); return [Math.floor(t / 3600), Math.floor(t % 3600 / 60), t % 60]; };
  const clock = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const human = ms => {
    const [h, m, sec] = split(ms);
    return [h && `${h} h`, m && `${m} min`, sec && `${sec} s`].filter(Boolean).join(' ') || '0 s';
  };
  const remaining = () => ({
    running: Math.max(0, s.endAt - Date.now()),
    paused: s.remaining,
    done: 0,
  })[s.status] ?? s.setMs;
  const isLocked = () => s.wlocked && (WIDGET || s.widget);

  // ---------- native timer ----------
  const arm = () => invoke?.('arm', {
    endMs: Math.round(s.endAt),
    title: s.label.trim() || 'Minuteur',
    body: `Le temps est écoulé (${human(s.total)}).`,
  }).catch(() => {});
  const disarm = () => invoke?.('disarm').catch(() => {});

  // Only one window rings: the app when it is open, otherwise the widget.
  async function shouldRing() {
    if (!invoke) return true;
    if (!WIDGET) return win.isVisible().catch(() => true);
    return !(await invoke('main_visible').catch(() => false));
  }

  // ---------- sound ----------
  function ensureAudio() {
    try { ac ||= new AudioContext(); if (ac.state === 'suspended') ac.resume(); } catch {}
  }
  function chime() {
    if (!ac) return;
    const t0 = ac.currentTime + .02;
    [[1318.5, 0], [1975.5, .15], [2637, .3]].forEach(([f, d]) => {
      [[1, .16], [2.76, .035], [5.4, .012]].forEach(([mul, peak]) => {
        const o = ac.createOscillator(), g = ac.createGain(), t = t0 + d;
        o.frequency.value = f * mul;
        g.gain.setValueAtTime(.0001, t);
        g.gain.exponentialRampToValueAtTime(peak, t + .008);
        g.gain.exponentialRampToValueAtTime(.0001, t + (mul === 1 ? 1.6 : .6));
        o.connect(g).connect(ac.destination);
        o.start(t);
        o.stop(t + 1.7);
      });
    });
  }
  function startAlarm() {
    stopAlarm();
    if (!s.sound) return;
    ensureAudio();
    chime();
    let n = 0;
    alarm = setInterval(() => (++n >= 30 || s.status !== 'done' ? stopAlarm() : chime()), 2000);
  }
  function stopAlarm() { clearInterval(alarm); alarm = 0; }

  // ---------- transitions ----------
  function commit() { save(); render(); loop(); }
  function go(ms) {
    s.total = ms;
    s.endAt = Date.now() + ms;
    s.status = 'running';
    arm();
    commit();
  }
  function start() { ensureAudio(); buf = ''; if (s.setMs > 0) go(s.setMs); }
  function pause() { s.remaining = Math.max(0, s.endAt - Date.now()); s.status = 'paused'; disarm(); commit(); }
  function resume() { ensureAudio(); s.endAt = Date.now() + s.remaining; s.status = 'running'; arm(); commit(); }
  function reset() { disarm(); stopAlarm(); s.status = 'idle'; commit(); }
  function repeat() { stopAlarm(); go(s.total); }
  async function finish() {
    if (s.status !== 'running') return;
    s.status = 'done';
    commit();
    if (await shouldRing()) startAlarm();
  }
  function addTime(ms) {
    if (s.status === 'running') { s.endAt += ms; s.total += ms; arm(); }
    else if (s.status === 'paused') { s.remaining += ms; s.total += ms; }
    else if (s.status === 'done') { stopAlarm(); return go(ms); }
    else return;
    commit();
  }
  function setParts(h, m, sec) {
    s.setMs = Math.min(MAX, Math.max(0, ((h * 60 + m) * 60 + sec) * 1000));
    save();
    render();
  }
  function adjust(k, dir, big) {
    if (s.status !== 'idle') return;
    buf = '';
    let [h, m, sec] = split(s.setMs);
    if (k === 'h') h = (h + dir + 24) % 24;
    if (k === 'm') m = (m + dir * (big ? 5 : 1) + 60) % 60;
    if (k === 's') sec = (sec + dir * (big ? 15 : 1) + 60) % 60;
    setParts(h, m, sec);
  }

  // ---------- rendering ----------
  function setIcon(btn, html, title) {
    if (btn.dataset.icon === title) return;
    btn.dataset.icon = title;
    btn.innerHTML = html;
    btn.title = title;
    btn.setAttribute('aria-label', title);
  }

  function render() {
    shell.dataset.status = s.status;
    shell.classList.toggle('locked', isLocked());
    if (picker && s.status !== 'idle') picker.hidden = true;
    const [mainIcon, mainTitle] = {
      idle: [ICON.play, 'Démarrer'], running: [ICON.pause, 'Pause'], paused: [ICON.play, 'Reprendre'], done: [ICON.ok, 'OK'],
    }[s.status];
    setIcon(btnMain, mainIcon, mainTitle);
    btnMain.disabled = s.status === 'idle' && s.setMs <= 0;

    const rep = !WIDGET && s.status === 'done';
    setIcon(btnReset, rep ? ICON.repeat : ICON.cancel, rep ? 'Répéter' : 'Annuler');
    btnReset.disabled = s.status === 'idle';

    document.querySelectorAll('#presets .chip').forEach(c => c.classList.toggle('on', +c.dataset.min * 60000 === s.setMs));
    $('btnPin')?.classList.toggle('on', s.pin);
    $('btnWidget')?.classList.toggle('on', s.widget);
    $('btnSound')?.classList.toggle('muted', !s.sound);
    document.querySelectorAll('.opt').forEach(o => {
      const k = o.dataset.opt;
      o.classList.toggle('on', k === 'autostart' ? autostart : !!s[k]);
      if (k === 'wlocked') o.disabled = !s.widget;
    });
    if (label && document.activeElement !== label) label.value = s.label;
    lastKey = '';
    tick();
  }

  function tick() {
    const ms = remaining();
    const frac = s.status === 'running' || s.status === 'paused' ? (s.total ? ms / s.total : 0) : 1;
    prog.style.setProperty('--p', Math.min(1, frac).toFixed(4));

    const [h, m, sec] = split(ms);
    const key = `${s.status}|${h}:${m}:${sec}`;
    if (key !== lastKey) {
      lastKey = key;
      const idle = s.status === 'idle';
      const showH = (idle && !WIDGET) || h > 0;
      unitH.hidden = colonH.hidden = !showH;
      timeEl.classList.toggle('long', showH);
      segs.h.textContent = pad(h);
      segs.m.textContent = pad(m);
      segs.s.textContent = pad(sec);
      segs.h.classList.toggle('zero', idle && h === 0);
      segs.m.classList.toggle('zero', idle && h === 0 && m === 0);
      segs.s.classList.toggle('zero', idle && ms === 0);

      if (s.status === 'running') sub.textContent = `Fin à ${clock(s.endAt)}`;
      else sub.textContent = { paused: 'En pause', done: 'Terminé' }[s.status] || '';

      if (!WIDGET) {
        const t = (h ? `${h}:` : '') + `${h ? pad(m) : m}:${pad(sec)}`;
        const title = s.status === 'running' || s.status === 'paused' ? `${t} · Minuteur` : 'Minuteur';
        if (document.title !== title) { document.title = title; win?.setTitle(title).catch(() => {}); }
      }
    }
    if (s.status === 'running' && ms <= 0) finish();
  }

  function loop() {
    cancelAnimationFrame(raf);
    if (s.status !== 'running') return;
    const frame = () => { tick(); if (s.status === 'running') raf = requestAnimationFrame(frame); };
    raf = requestAnimationFrame(frame);
  }

  // ---------- controls shared by both windows ----------
  btnMain.addEventListener('click', () => ({ idle: start, running: pause, paused: resume, done: reset })[s.status]());
  btnReset.addEventListener('click', () => (!WIDGET && s.status === 'done' ? repeat() : reset()));

  timeEl.addEventListener('wheel', e => {
    const u = e.target.closest('.unit');
    if (!u || e.ctrlKey || s.status !== 'idle') return;
    e.preventDefault();
    adjust(u.dataset.u, e.deltaY < 0 ? 1 : -1, e.shiftKey);
  }, { passive: false });

  let holdT = 0, holdI = 0;
  const stopHold = () => { clearTimeout(holdT); clearInterval(holdI); };
  timeEl.addEventListener('pointerdown', e => {
    const u = e.target.closest('.unit');
    if (WIDGET || !u || e.button !== 0 || s.status !== 'idle') return;
    e.preventDefault();
    const r = u.getBoundingClientRect();
    const dir = e.clientY < r.top + r.height / 2 ? 1 : -1;
    const once = () => adjust(u.dataset.u, dir, false);
    once();
    stopHold();
    holdT = setTimeout(() => { holdI = setInterval(once, 70); }, 380);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(t => timeEl.addEventListener(t, stopHold));
  window.addEventListener('blur', stopHold);

  // ---------- widget: iPhone-style wheel picker (looping, mouse + keyboard) ----------
  if (WIDGET) {
    const ROW = 32, COPIES = 5;
    const wheels = [...picker.querySelectorAll('.wheel')];
    let active = 1;
    const size = w => (w.dataset.k === 'h' ? 24 : 60);
    const idx = w => Math.max(0, Math.min(size(w) * COPIES - 1, Math.round(w.scrollTop / ROW)));
    const val = w => idx(w) % size(w);
    const mark = w => { const i = idx(w) + 1; [...w.children].forEach((c, j) => c.classList.toggle('sel', j === i)); };
    const jump = (w, i) => {
      w.classList.add('drag');
      w.scrollTop = i * ROW;
      mark(w);
      requestAnimationFrame(() => w.classList.remove('drag'));
    };
    const setVal = (w, v) => jump(w, size(w) * 2 + v);
    const recenter = w => { const n = size(w), i = idx(w); if (i < n * 2 || i >= n * 3) setVal(w, i % n); };
    const snap = (w, i) => w.scrollTo({ top: i * ROW, behavior: 'smooth' });
    const focusWheel = i => { active = (i + 3) % 3; wheels.forEach((w, j) => w.classList.toggle('active', j === active)); };

    wheels.forEach((w, wi) => {
      const n = size(w);
      w.innerHTML = '<i></i>' + Array.from({ length: n * COPIES }, (_, i) => `<b>${pad(i % n)}</b>`).join('') + '<i></i>';
      let idle = 0;
      w.addEventListener('scroll', () => {
        mark(w);
        clearTimeout(idle);
        idle = setTimeout(() => { if (!w.classList.contains('drag')) recenter(w); }, 160);
      }, { passive: true });
      w.addEventListener('wheel', e => {
        e.preventDefault();
        e.stopPropagation();
        focusWheel(wi);
        if (!e.ctrlKey) snap(w, idx(w) + (e.deltaY > 0 ? 1 : -1));
      }, { passive: false });
      w.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        e.preventDefault();
        focusWheel(wi);
        w.setPointerCapture(e.pointerId);
        w.classList.add('drag');
        const y0 = e.clientY, top0 = w.scrollTop;
        let moved = false;
        const move = ev => { const dy = ev.clientY - y0; if (Math.abs(dy) > 3) moved = true; w.scrollTop = top0 - dy; };
        const up = ev => {
          w.removeEventListener('pointermove', move);
          w.classList.remove('drag');
          let i = idx(w);
          const b = !moved && document.elementFromPoint(ev.clientX, ev.clientY)?.closest('b');
          if (b && b.parentElement === w) i = [...w.children].indexOf(b) - 1;
          snap(w, i);
        };
        w.addEventListener('pointermove', move);
        w.addEventListener('pointerup', up, { once: true });
        w.addEventListener('pointercancel', up, { once: true });
      });
    });

    const openPicker = () => {
      if (s.status !== 'idle') return;
      picker.hidden = false;
      split(s.setMs).forEach((v, i) => setVal(wheels[i], v));
      focusWheel(split(s.setMs)[0] ? 0 : 1);
    };
    const closePicker = ok => {
      if (ok) { buf = ''; setParts(...wheels.map(val)); }
      picker.hidden = true;
    };
    timeEl.addEventListener('click', openPicker);
    on('pickOk', 'click', () => closePicker(true));
    document.addEventListener('keydown', e => {
      if (picker.hidden) {
        if (s.status === 'idle' && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Enter')) { e.preventDefault(); openPicker(); }
        return;
      }
      const w = wheels[active];
      const k = e.key;
      if (k === 'Escape') closePicker(false);
      else if (k === 'Enter') closePicker(true);
      else if (k === 'ArrowDown' || k === 'ArrowUp') { recenter(w); jump(w, idx(w) + (k === 'ArrowDown' ? 1 : -1)); }
      else if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Tab') focusWheel(active + (k === 'ArrowLeft' || e.shiftKey ? -1 : 1));
      else return;
      e.preventDefault();
    });
  }

  // ---------- main window ----------
  if (!WIDGET) {
    $('presets').innerHTML = PRESETS.map(min => `<button class="chip" data-min="${min}">${min} min</button>`).join('');
    on('presets', 'click', e => {
      const c = e.target.closest('.chip');
      if (!c || s.status !== 'idle') return;
      buf = '';
      s.setMs = +c.dataset.min * 60000;
      save();
      render();
    });
    on('presets', 'dblclick', e => { if (e.target.closest('.chip') && s.status === 'idle') start(); });
    on('extras', 'click', e => { const c = e.target.closest('[data-add]'); if (c) addTime(+c.dataset.add * 1000); });

    on('btnSound', 'click', () => { s.sound = !s.sound; if (!s.sound) stopAlarm(); save(); render(); });
    on('btnMin', 'click', () => win?.minimize());
    on('btnClose', 'click', () => win?.close());
    on('btnPin', 'click', () => { s.pin = !s.pin; win?.setAlwaysOnTop(s.pin).catch(() => {}); save(); render(); });
    if (s.pin) win?.setAlwaysOnTop(true).catch(() => {});

    let labelTimer = 0;
    label.addEventListener('input', () => {
      s.label = label.value;
      clearTimeout(labelTimer);
      labelTimer = setTimeout(() => { save(); if (s.status === 'running') arm(); }, 300);
    });

    const closeMenu = () => { menu.hidden = true; };
    on('btnWidget', 'click', () => { menu.hidden = !menu.hidden; if (!menu.hidden) refreshAutostart(); });
    document.addEventListener('pointerdown', e => {
      if (!menu.hidden && !menu.contains(e.target) && !e.target.closest('#btnWidget')) closeMenu();
    });
    menu.addEventListener('click', async e => {
      const o = e.target.closest('.opt');
      if (!o || o.disabled) return;
      const k = o.dataset.opt;
      if (k === 'autostart') { await setAutostart(!autostart); s.autostartOff = !autostart; save(); }
      else {
        s[k] = !s[k];
        if (k === 'widget' && s.widget && !autostart) await setAutostart(true);
        save();
      }
      render();
    });

    document.addEventListener('keydown', e => {
      if (e.target === label) { if (e.key === 'Enter' || e.key === 'Escape') label.blur(); return; }
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); btnMain.click(); return; }
      if (e.key === 'Escape') { if (!menu.hidden) closeMenu(); else if (s.status !== 'idle') reset(); return; }
      if (s.status !== 'idle') return;
      if (/^[0-9]$/.test(e.key)) buf = (buf + e.key).replace(/^0+/, '').slice(-6);
      else if (e.key === 'Backspace') buf = buf.slice(0, -1);
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') return adjust('m', e.key === 'ArrowUp' ? 1 : -1, e.shiftKey);
      else return;
      const d = buf.padStart(6, '0');
      setParts(Math.min(23, +d.slice(0, 2)), Math.min(59, +d.slice(2, 4)), Math.min(59, +d.slice(4)));
    });
  }

  async function refreshAutostart() {
    if (!invoke) return;
    autostart = await invoke('plugin:autostart|is_enabled').catch(() => false);
    render();
  }
  // Re-register at every launch while the widget is on, so the entry always points at the installed exe.
  async function ensureAutostart() {
    if (!invoke || !s.widget || s.autostartOff) return;
    await setAutostart(true);
    render();
  }
  async function setAutostart(v) {
    if (!invoke) return;
    await invoke(v ? 'plugin:autostart|enable' : 'plugin:autostart|disable').catch(() => {});
    autostart = await invoke('plugin:autostart|is_enabled').catch(() => v);
  }

  // ---------- rounded window ----------
  const clip = () => invoke?.('round', { radius: RADIUS * (s[SCALE_KEY] || 1) }).catch(() => {});

  // ---------- desktop widget ----------
  const dragEls = [...document.querySelectorAll('[data-drag]')];
  function applyWidget() {
    shell.classList.toggle('locked', isLocked());
    if (!WIDGET) return;
    dragEls.forEach(el => el.toggleAttribute('data-tauri-drag-region', !s.wlocked));
    if (!win) return;
    if (s.widget) {
      win.show().then(clip).catch(() => {});
      win.setAlwaysOnBottom(true).catch(() => {});
    } else {
      win.hide().then(() => invoke?.('quit_if_hidden')).catch(() => {});
    }
  }

  // ---------- size ----------
  function applyScale(sc, persist) {
    s[SCALE_KEY] = Math.min(1.8, Math.max(.6, Math.round(sc * 100) / 100));
    document.documentElement.style.zoom = s[SCALE_KEY];
    if (win && T.dpi?.LogicalSize) {
      win.setSize(new T.dpi.LogicalSize(Math.round(BASE[0] * s[SCALE_KEY]), Math.round(BASE[1] * s[SCALE_KEY]))).then(clip).catch(() => {});
    }
    if (persist) save();
  }
  grip.addEventListener('pointerdown', e => {
    if (isLocked() || e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const x0 = e.screenX, y0 = e.screenY, sc0 = s[SCALE_KEY];
    let frame = 0;
    const move = ev => {
      const d = Math.max((ev.screenX - x0) / BASE[0], (ev.screenY - y0) / BASE[1]);
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => applyScale(sc0 + d, false));
    };
    const up = () => { grip.removeEventListener('pointermove', move); save(); };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up, { once: true });
    grip.addEventListener('pointercancel', up, { once: true });
  });
  document.addEventListener('wheel', e => {
    if (!e.ctrlKey || isLocked()) return;
    e.preventDefault();
    applyScale(s[SCALE_KEY] + (e.deltaY < 0 ? .1 : -.1), true);
  }, { passive: false });

  let moveTimer = 0;
  win?.onMoved?.(() => {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => invoke?.('plugin:window-state|save_window_state', { flags: 2 }).catch(() => {}), 500);
  });

  // ---------- sync between the app and the widget ----------
  function syncFromStorage() {
    const before = [s.widget, s.wlocked], scale = s[SCALE_KEY];
    Object.assign(s, load());
    s[SCALE_KEY] = scale;
    if (s.status !== 'done') stopAlarm();
    if (before[0] !== s.widget || before[1] !== s.wlocked) applyWidget();
    render();
    loop();
  }
  window.addEventListener('storage', e => { if (e.key === KEY) syncFromStorage(); });
  T?.event?.listen('minuteur-sync', e => { if (e.payload !== VIEW) syncFromStorage(); });
  T?.event?.listen('timer-fired', e => { if (s.status === 'running' && e.payload === Math.round(s.endAt)) finish(); });

  document.addEventListener('contextmenu', e => { if (e.target !== label) e.preventDefault(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { lastKey = ''; tick(); loop(); } });
  setInterval(() => { if (s.status === 'running') tick(); }, 1000);

  // ---------- start ----------
  if (s.status === 'running') {
    if (s.endAt <= Date.now()) s.status = 'done';
    else arm();
  }
  if (s[SCALE_KEY] !== 1) applyScale(s[SCALE_KEY], false);
  clip();
  applyWidget();
  refreshAutostart().then(ensureAutostart);
  render();
  loop();

  // At logon the desktop may appear after us: show the widget again a few times.
  if (WIDGET) [2000, 6000, 15000].forEach(t => setTimeout(() => { if (s.widget) applyWidget(); }, t));

  if (WIDGET) invoke?.('demo_mode').then(d => {
    if (!d) return;
    s.widget = true;
    save();
    applyWidget();
    ensureAutostart();
  }).catch(() => {});
})();
