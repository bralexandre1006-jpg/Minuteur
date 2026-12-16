(() => {
  const T = window.__TAURI__;
  const invoke = T?.core?.invoke;
  const win = T?.window?.getCurrentWindow?.();
  const VIEW = document.body.dataset.view || 'main';
  const IS_WIDGET = VIEW === 'widget';

  const KEY = 'minuteur.v1';
  const MAX = (23 * 3600 + 59 * 60 + 59) * 1000;
  const PRESETS = [1, 5, 10, 25];
  const BASE = IS_WIDGET ? [340, 120] : [620, 320];
  const SCALE_KEY = IS_WIDGET ? 'wscale' : 'scale';
  const ICON_PLAY = '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
  const ICON_PAUSE = '<svg viewBox="0 0 24 24"><path d="M8 5.5v13M16 5.5v13"/></svg>';
  const ICON_OK = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const ICON_CANCEL = '<svg viewBox="0 0 24 24"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>';
  const ICON_REPEAT = '<svg viewBox="0 0 24 24"><path d="M4.5 12a7.5 7.5 0 0 1 13-5.1L20 9.5"/><path d="M20 4.5v5h-5"/><path d="M19.5 12a7.5 7.5 0 0 1-13 5.1L4 14.5"/><path d="M4 19.5v-5h5"/></svg>';
  const BELL = '<svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/></svg>';

  const $ = id => document.getElementById(id);
  const on = (id, ev, fn, opt) => $(id)?.addEventListener(ev, fn, opt);
  const shell = $('shell'), prog = $('prog'), timeEl = $('time'), sub = $('sub');
  const btnMain = $('btnMain'), btnReset = $('btnReset'), label = $('label'), wlabel = $('wlabel');
  const segs = { h: timeEl.querySelector('.seg[data-k="h"]'), m: timeEl.querySelector('.seg[data-k="m"]'), s: timeEl.querySelector('.seg[data-k="s"]') };
  const colonH = timeEl.querySelector('[data-c="h"]');

  const DEFAULTS = {
    setMs: 300000, label: '', sound: true, pin: false,
    widget: false, wlocked: true, scale: 1, wscale: 1,
    status: 'idle', total: 0, endAt: 0, remaining: 0,
  };
  const s = load();
  let raf = 0, lastKey = '', alarm = null, ac = null, buf = '', labelTimer = 0, autostart = false;

  function load() {
    try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULTS }; }
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {}
    T?.event?.emit('minuteur-sync', VIEW).catch(() => {});
  }

  const pad = n => String(n).padStart(2, '0');
  const split = ms => { const t = Math.ceil(ms / 1000); return [Math.floor(t / 3600), Math.floor(t % 3600 / 60), t % 60]; };
  const clock = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  function human(ms) {
    const [h, m, sec] = split(ms);
    return [h && `${h} h`, m && `${m} min`, sec && `${sec} s`].filter(Boolean).join(' ') || '0 s';
  }

  function remaining() {
    if (s.status === 'running') return Math.max(0, s.endAt - Date.now());
    if (s.status === 'paused') return s.remaining;
    if (s.status === 'done') return 0;
    return s.setMs;
  }

  // ---------- native bridge ----------
  function arm() {
    const title = s.label.trim() || 'Minuteur';
    const body = `Le temps est écoulé (${human(s.total)}).`;
    invoke?.('arm', { endMs: Math.round(s.endAt), title, body }).catch(() => {});
  }
  function disarm() { invoke?.('disarm').catch(() => {}); }

  // Only one window rings: the app when it is open, otherwise the widget.
  async function shouldRing() {
    if (!invoke) return true;
    if (!IS_WIDGET) return win.isVisible().catch(() => true);
    return !(await invoke('main_visible').catch(() => false));
  }

  // ---------- sound ----------
  function ensureAudio() {
    try {
      ac ||= new AudioContext();
      if (ac.state === 'suspended') ac.resume();
    } catch {}
  }
  function chime() {
    if (!ac) return;
    const t0 = ac.currentTime + .02;
    [[1318.5, 0], [1975.5, .15], [2637, .3]].forEach(([f, d]) => {
      [[1, .16], [2.76, .035], [5.4, .012]].forEach(([mul, peak]) => {
        const o = ac.createOscillator(), g = ac.createGain(), t = t0 + d;
        o.type = 'sine';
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
  function stopAlarm() { clearInterval(alarm); alarm = null; }

  // ---------- state transitions ----------
  function go(ms) {
    s.total = ms;
    s.endAt = Date.now() + ms;
    s.status = 'running';
    arm();
    commit();
  }
  function start() {
    ensureAudio();
    if (s.setMs <= 0) return;
    buf = '';
    go(s.setMs);
  }
  function pause() {
    s.remaining = Math.max(0, s.endAt - Date.now());
    s.status = 'paused';
    disarm();
    commit();
  }
  function resume() {
    ensureAudio();
    s.endAt = Date.now() + s.remaining;
    s.status = 'running';
    arm();
    commit();
  }
  function reset() {
    disarm();
    stopAlarm();
    s.status = 'idle';
    commit();
  }
  function repeat() { stopAlarm(); go(s.total); }
  async function finish() {
    if (s.status !== 'running') return;
    s.status = 'done';
    commit();
    if (await shouldRing()) startAlarm();
  }
  function addTime(ms) {
    if (s.status === 'running') {
      s.endAt += ms; s.total += ms; arm();
    } else if (s.status === 'paused') {
      s.remaining += ms; s.total += ms;
    } else if (s.status === 'done') {
      stopAlarm(); return go(ms);
    } else return;
    commit();
  }
  function commit() { save(); render(); loop(); }

  function setParts(h, m, sec) {
    s.setMs = Math.min(MAX, Math.max(0, ((h * 60 + m) * 60 + sec) * 1000));
    save();
    render();
  }

  // ---------- rendering ----------
  function render() {
    shell.dataset.status = s.status;
    const mainTitle = { idle: 'Démarrer', running: 'Pause', paused: 'Reprendre', done: 'OK' }[s.status];
    if (btnMain.title !== mainTitle) {
      btnMain.title = mainTitle;
      btnMain.setAttribute('aria-label', mainTitle);
      btnMain.innerHTML = s.status === 'running' ? ICON_PAUSE : s.status === 'done' ? ICON_OK : ICON_PLAY;
    }
    const rep = !IS_WIDGET && s.status === 'done';
    if (btnReset && btnReset.dataset.mode !== String(rep)) {
      btnReset.dataset.mode = String(rep);
      btnReset.innerHTML = rep ? ICON_REPEAT : ICON_CANCEL;
      btnReset.title = rep ? 'Répéter' : 'Annuler';
      btnReset.setAttribute('aria-label', btnReset.title);
    }
    if (btnReset) btnReset.disabled = s.status === 'idle';
    btnMain.disabled = s.status === 'idle' && s.setMs <= 0;
    document.querySelectorAll('#presets .chip').forEach(c => c.classList.toggle('on', +c.dataset.min * 60000 === s.setMs));
    $('btnPin')?.classList.toggle('on', s.pin);
    $('btnWidget')?.classList.toggle('on', s.widget);
    $('btnSound')?.classList.toggle('muted', !s.sound);
    document.querySelectorAll('.opt').forEach(o => {
      const k = o.dataset.opt;
      o.classList.toggle('on', k === 'autostart' ? autostart : !!s[k]);
      if (k === 'wlocked') o.disabled = !s.widget;
    });
    if (wlabel) wlabel.textContent = s.label.trim() || 'Minuteur';
    if (label && document.activeElement !== label) label.value = s.label;
    lastKey = '';
    tick();
  }

  function tick() {
    const ms = remaining();
    const frac = s.status === 'idle' || s.status === 'done' ? 1 : s.total ? ms / s.total : 0;
    prog.style.setProperty('--p', Math.min(1, frac).toFixed(4));

    const [h, m, sec] = split(ms);
    const key = `${s.status}|${h}:${m}:${sec}`;
    if (key !== lastKey) {
      lastKey = key;
      const idle = s.status === 'idle';
      const showH = (idle && !IS_WIDGET) || h > 0;
      segs.h.parentElement.hidden = colonH.hidden = !showH;
      timeEl.classList.toggle('long', showH);
      segs.h.textContent = pad(h);
      segs.m.textContent = pad(m);
      segs.s.textContent = pad(sec);
      segs.h.classList.toggle('zero', idle && h === 0);
      segs.m.classList.toggle('zero', idle && h === 0 && m === 0);
      segs.s.classList.toggle('zero', idle && ms === 0);

      if (s.status === 'running') sub.innerHTML = `${BELL}<span>${clock(s.endAt)}</span>`;
      else if (s.status === 'paused') sub.textContent = 'En pause';
      else if (s.status === 'done') sub.textContent = 'Terminé';
      else sub.textContent = '';

      if (!IS_WIDGET) {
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

  // ---------- shared controls ----------
  btnMain.addEventListener('click', () => ({ idle: start, running: pause, paused: resume, done: reset })[s.status]());
  btnReset?.addEventListener('click', () => (!IS_WIDGET && s.status === 'done' ? repeat() : reset()));

  // ---------- main window only ----------
  if (!IS_WIDGET) {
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
    on('extras', 'click', e => {
      const c = e.target.closest('[data-add]');
      if (c) addTime(+c.dataset.add * 1000);
    });
  }

    const adjust = (k, dir, big) => {
      if (s.status !== 'idle') return;
      buf = '';
      let [h, m, sec] = split(s.setMs);
      if (k === 'h') h = (h + dir + 24) % 24;
      if (k === 'm') m = (m + dir * (big ? 5 : 1) + 60) % 60;
      if (k === 's') sec = (sec + dir * (big ? 15 : 1) + 60) % 60;
      setParts(h, m, sec);
    };

    timeEl.addEventListener('wheel', e => {
      const seg = e.target.closest('.unit');
      if (!seg || s.status !== 'idle' || e.ctrlKey) return;
      e.preventDefault();
      adjust(seg.dataset.u, e.deltaY < 0 ? 1 : -1, e.shiftKey);
    }, { passive: false });

    let holdT = 0, holdI = 0;
    const stopHold = () => { clearTimeout(holdT); clearInterval(holdI); };
    timeEl.addEventListener('pointerdown', e => {
      const b = e.target.closest('.step');
      if (!b || e.button !== 0) return;
      e.preventDefault();
      const go1 = () => adjust(b.dataset.k, +b.dataset.dir, false);
      go1();
      stopHold();
      holdT = setTimeout(() => { holdI = setInterval(go1, 70); }, 380);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(t => timeEl.addEventListener(t, stopHold));
    window.addEventListener('blur', stopHold);

  if (!IS_WIDGET) {

    document.addEventListener('keydown', e => {
      if (e.target === label) {
        if (e.key === 'Enter' || e.key === 'Escape') label.blur();
        return;
      }
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); btnMain.click(); return; }
      if (e.key === 'Escape') { if (!menu.hidden) closeMenu(); else if (s.status !== 'idle') reset(); return; }
      if (s.status !== 'idle') return;
      if (/^[0-9]$/.test(e.key)) {
        buf = (buf + e.key).replace(/^0+/, '').slice(-6);
      } else if (e.key === 'Backspace') {
        buf = buf.slice(0, -1);
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        buf = '';
        s.setMs = Math.min(MAX, Math.max(0, s.setMs + (e.key === 'ArrowUp' ? 60000 : -60000)));
        save(); render();
        return;
      } else return;
      const d = buf.padStart(6, '0');
      setParts(+d.slice(0, 2), +d.slice(2, 4), +d.slice(4));
    });

    label.addEventListener('input', () => {
      s.label = label.value;
      save();
      if (wlabel) wlabel.textContent = s.label;
      if (s.status === 'running') { clearTimeout(labelTimer); labelTimer = setTimeout(arm, 400); }
    });

    on('btnClose', 'click', () => (win ? win.close() : window.close()));
    on('btnMin', 'click', () => win?.minimize());
    on('btnPin', 'click', () => {
      s.pin = !s.pin;
      win?.setAlwaysOnTop(s.pin).catch(() => {});
      save(); render();
    });
    on('btnSound', 'click', () => {
      s.sound = !s.sound;
      if (!s.sound) stopAlarm(); else { ensureAudio(); chime(); }
      save(); render();
    });

    // widget menu
    const menu = $('menu');
    const closeMenu = () => { menu.hidden = true; };
    on('btnWidget', 'click', e => {
      e.stopPropagation();
      menu.hidden = !menu.hidden;
      if (!menu.hidden) refreshAutostart();
    });
    document.addEventListener('pointerdown', e => { if (!menu.hidden && !menu.contains(e.target) && !e.target.closest('#btnWidget')) closeMenu(); });
    menu.addEventListener('click', async e => {
      const o = e.target.closest('.opt');
      if (!o || o.disabled) return;
      const k = o.dataset.opt;
      if (k === 'autostart') {
        await setAutostart(!autostart);
      } else {
        s[k] = !s[k];
        if (k === 'widget' && s.widget && !autostart) await setAutostart(true);
        save();
      }
      applyWidget();
      render();
    });

    if (s.pin) win?.setAlwaysOnTop(true).catch(() => {});
  }

  async function refreshAutostart() {
    if (!invoke) return;
    autostart = await invoke('plugin:autostart|is_enabled').catch(() => false);
    render();
  }
  async function setAutostart(v) {
    if (!invoke) { autostart = v; return; }
    await invoke(v ? 'plugin:autostart|enable' : 'plugin:autostart|disable').catch(() => {});
    autostart = await invoke('plugin:autostart|is_enabled').catch(() => v);
  }

  // ---------- desktop widget only ----------
  const dragEls = [...document.querySelectorAll('[data-tauri-drag-region]')];
  const isLocked = () => s.wlocked && (IS_WIDGET || s.widget);
  function applyWidget() {
    shell.classList.toggle('locked', isLocked());
    if (!IS_WIDGET) return;
    dragEls.forEach(el => (s.wlocked ? el.removeAttribute('data-tauri-drag-region') : el.setAttribute('data-tauri-drag-region', '')));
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
    if (win && T.dpi?.LogicalSize) win.setSize(new T.dpi.LogicalSize(Math.round(BASE[0] * s[SCALE_KEY]), Math.round(BASE[1] * s[SCALE_KEY]))).then(clip).catch(() => {});
    if (persist) save();
  }
  const RADIUS = IS_WIDGET ? 40 : 38;
  const clip = () => invoke?.('round', { radius: RADIUS * (s[SCALE_KEY] || 1) }).catch(() => {});
  win?.onResized?.(clip);
  win?.onScaleChanged?.(clip);
  clip();
  const canResize = () => !isLocked();
  const grip = $('grip');
  grip?.addEventListener('pointerdown', e => {
    if (!canResize() || e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const x0 = e.screenX, y0 = e.screenY, sc0 = s[SCALE_KEY];
    let pending = 0;
    const move = ev => {
      const d = Math.max((ev.screenX - x0) / BASE[0], (ev.screenY - y0) / BASE[1]);
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => applyScale(sc0 + d, false));
    };
    const up = () => { grip.removeEventListener('pointermove', move); save(); };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up, { once: true });
    grip.addEventListener('pointercancel', up, { once: true });
  });
  document.addEventListener('wheel', e => {
    if (!e.ctrlKey || !canResize()) return;
    e.preventDefault();
    applyScale(s[SCALE_KEY] + (e.deltaY < 0 ? .1 : -.1), true);
  }, { passive: false });

  let moveTimer = 0;
  win?.onMoved?.(() => {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => invoke?.('plugin:window-state|save_window_state', { flags: 2 }).catch(() => {}), 500);
  });

  // ---------- sync between app and widget ----------
  function syncFromStorage() {
    const wasWidget = s.widget, wasLocked = s.wlocked, prevScale = s[SCALE_KEY];
    Object.assign(s, load());
    s[SCALE_KEY] = prevScale;
    if (s.status !== 'done') stopAlarm();
    if (wasWidget !== s.widget || wasLocked !== s.wlocked) applyWidget();
    render();
    loop();
  }
  window.addEventListener('storage', e => { if (e.key === KEY) syncFromStorage(); });
  T?.event?.listen('minuteur-sync', e => { if (e.payload !== VIEW) syncFromStorage(); });

  document.addEventListener('contextmenu', e => { if (e.target !== label) e.preventDefault(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { lastKey = ''; tick(); loop(); } });
  setInterval(() => { if (s.status === 'running') tick(); }, 1000);

  T?.event?.listen('timer-fired', e => {
    if (s.status === 'running' && e.payload === Math.round(s.endAt)) finish();
  });

  // ---------- restore ----------
  if (s.status === 'running') {
    if (s.endAt <= Date.now()) s.status = 'done';
    else arm();
  }
  if (s[SCALE_KEY] !== 1) applyScale(s[SCALE_KEY], false);
  applyWidget();
  refreshAutostart();
  render();
  loop();
})();
