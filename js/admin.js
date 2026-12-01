// ============================================================================
//  ADMIN MODE  (edit the map from the website itself, no code needed)
//
//  What it does
//    - Everybody sees the arrows and events you add (stored in Firestore).
//    - You sign in with Google and get an Admin panel with three tabs:
//        Arrows : draw troop / movement arrows by clicking on the map
//        Events : add events by clicking on the map (title, date, text, image, video)
//        Inbox  : visitor suggestions waiting for approval (Approve / Reject / Make event)
//    - Only your account can change anything. This is enforced by firestore.rules,
//      not by this file, so visitors cannot write even if they open the console.
//
//  Setup (once)
//    1. Firebase console > Authentication > Sign-in method > enable Google.
//    2. Authentication > Settings > Authorized domains: add your site domain
//       (for example traditionalmapping.github.io).
//    3. Open your site with  ?admin  at the end of the address, click Admin,
//       sign in. The first time it shows your UID: paste it into ADMIN_UID below
//       AND into firestore.rules (function isAdmin), then publish the rules.
//    4. From then on, the Admin button appears in your browser whenever you
//       have opened the site with ?admin once. Visitors never see it.
//
//  Timeline hook
//    Arrows only show on the dates you set. To make them follow the timeline /
//    year buttons, call   tmSetViewDate('1941-06-22')   whenever the date
//    changes (or dispatch a 'tm:date' event with the date as detail).
//    Until that is wired, all arrows are shown.
// ============================================================================
const ADMIN_UID = 'mwJ2uqJoB2h2pyKGm6h9hJun5AJ3';

const ADMIN_SIDES = [
  ['Germany', '#8b8f98'],
  ['USSR', '#d64541'],
  ['Western Allies', '#3b82c4'],
  ['Italy', '#3f9b5f'],
  ['Japan', '#c9a24b']
];

// ----------------------------------------------------------------------------
//  Videos added from the Admin panel are stored in Firestore ('videos') and merged
//  into PLACES (js/places.js) before the map builds its markers and the Videos list.
//  map.js calls this once, before the map is created:
//      if (typeof loadAdminVideos === 'function') await loadAdminVideos();
//  It never blocks the site for more than a couple of seconds and never throws.
// ----------------------------------------------------------------------------
function loadAdminVideos() {
  if (window.ADMIN_VIDEOS_PROMISE) return window.ADMIN_VIDEOS_PROMISE;
  const work = (async () => {
    try {
      if (typeof firebase === 'undefined' || typeof SUGGEST_FIREBASE === 'undefined'
          || !SUGGEST_FIREBASE.projectId || typeof PLACES === 'undefined') return;
      const app = firebase.apps.find(a => a.name === 'suggest') || firebase.initializeApp(SUGGEST_FIREBASE, 'suggest');
      const snap = await app.firestore().collection('videos').get();
      const list = snap.docs.map(d => d.data()).filter(v =>
        v && typeof v.url === 'string' && typeof v.title === 'string' &&
        typeof v.lat === 'number' && typeof v.lng === 'number');
      list.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
      list.forEach(v => {
        const vid = { title: v.title, url: v.url };
        if (v.date) vid.date = v.date;
        if (Array.isArray(v.tags) && v.tags.length) vid.tags = v.tags;
        if (v.author) vid.author = v.author;
        const key = String(v.name || '').trim().toLowerCase();
        const place = key ? PLACES.find(p => String(p.name || '').trim().toLowerCase() === key) : null;
        if (place) place.videos.push(vid);
        else PLACES.push({ coords: v.lat.toFixed(5) + ', ' + v.lng.toFixed(5), name: v.name || '', videos: [vid] });
      });
    } catch (err) {
      console.error('Admin: could not load videos:', err);
    }
  })();
  const timeout = new Promise(res => setTimeout(res, 2500));
  window.ADMIN_VIDEOS_PROMISE = Promise.race([work, timeout]);
  return window.ADMIN_VIDEOS_PROMISE;
}

function initAdmin(map) {
  if (typeof firebase === 'undefined' || !SUGGEST_FIREBASE.projectId) {
    console.warn('Admin: Firebase is not loaded, so admin mode is off. Check the firebase scripts in index.html.');
    return;
  }

  let db, auth;
  try {
    const app = firebase.apps.find(a => a.name === 'suggest') || firebase.initializeApp(SUGGEST_FIREBASE, 'suggest');
    db = app.firestore();
    auth = typeof app.auth === 'function' ? app.auth() : null;
  } catch (err) {
    console.error('Admin: Firebase failed to start:', err);
    return;
  }

  const WANTS_ADMIN = /[?&]admin\b/.test(location.search);

  // ----- helpers -----
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };
  const btn = (text, cls, onClick) => {
    const b = el('button', 'adm-btn' + (cls ? ' ' + cls : ''), text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  };
  const input = (type, value, onInput, attrs) => {
    const i = el('input', 'adm-input');
    i.type = type;
    i.value = value == null ? '' : value;
    if (attrs) Object.assign(i, attrs);
    i.addEventListener('input', () => onInput(i.value));
    return i;
  };
  const area = (value, onInput, attrs) => {
    const a = el('textarea', 'adm-input adm-area');
    a.value = value || '';
    a.rows = 4;
    if (attrs) Object.assign(a, attrs);
    a.addEventListener('input', () => onInput(a.value));
    return a;
  };
  const field = (label, control) => {
    const w = el('label', 'adm-field');
    w.append(el('span', 'adm-label', label), control);
    return w;
  };
  const isUrl = s => /^https?:\/\/\S+$/i.test(s);
  const stamp = () => firebase.firestore.FieldValue.serverTimestamp();

  // ----- state -----
  let arrows = [];
  let events = [];
  let suggestions = null;
  let user = null;
  let isAdmin = false;
  let panelOpen = false;
  let tab = 'arrows';
  let mode = null;        // 'arrow' | 'event' while the map is being clicked
  let draft = null;       // arrow being drawn or edited
  let evDraft = null;     // event being created or edited
  let evMarker = null;    // draggable marker while placing an event or a video
  let vDraft = null;      // video being added or edited
  let videos = null;      // videos list for the Videos tab
  let showAll = false;    // admin: show arrows from every date
  let popup = null;
  const markers = new Map();

  // ============================================================================
  //  MAP LAYERS
  // ============================================================================
  const LINE_LAYERS = ['tm-arrows-casing', 'tm-arrows-solid', 'tm-arrows-dash', 'tm-arrows-hit'];
  const ALL_LAYERS = LINE_LAYERS.concat('tm-arrows-head');

  const bearing = (a, b) => {
    const r = Math.PI / 180;
    const dl = (b[0] - a[0]) * r;
    const y = Math.sin(dl) * Math.cos(b[1] * r);
    const x = Math.cos(a[1] * r) * Math.sin(b[1] * r) - Math.sin(a[1] * r) * Math.cos(b[1] * r) * Math.cos(dl);
    return (Math.atan2(y, x) / r + 360) % 360;
  };
  const visibleArrows = () => arrows.filter(a =>
    a.coords && a.coords.length > 1 && !(mode === 'arrow' && draft && draft.id === a.id));

  const arrowCollection = () => ({
    type: 'FeatureCollection',
    features: visibleArrows().map(a => ({
      type: 'Feature',
      properties: {
        id: a.id, color: a.color || '#d64541', width: a.width || 4, dash: a.dash ? 1 : 0,
        start: a.start || '0000-00-00', end: a.end || '9999-99-99'
      },
      geometry: { type: 'LineString', coordinates: a.coords.map(c => [c.lng, c.lat]) }
    }))
  });
  const headCollection = () => ({
    type: 'FeatureCollection',
    features: visibleArrows().map(a => {
      const n = a.coords.length;
      const last = [a.coords[n - 1].lng, a.coords[n - 1].lat];
      const prev = [a.coords[n - 2].lng, a.coords[n - 2].lat];
      return {
        type: 'Feature',
        properties: {
          id: a.id, color: a.color || '#d64541', bearing: bearing(prev, last),
          start: a.start || '0000-00-00', end: a.end || '9999-99-99'
        },
        geometry: { type: 'Point', coordinates: last }
      };
    })
  });
  const draftCollection = () => {
    const c = mode === 'arrow' && draft ? draft.coords : [];
    const feats = c.map(p => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: p } }));
    if (c.length > 1) {
      feats.push({ type: 'Feature', properties: { color: draft.color }, geometry: { type: 'LineString', coordinates: c } });
    }
    return { type: 'FeatureCollection', features: feats };
  };

  function ensureLayers() {
    if (!map.hasImage('tm-arrowhead')) {
      const s = 64;
      const c = document.createElement('canvas');
      c.width = c.height = s;
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.beginPath();
      g.moveTo(s / 2, 4);
      g.lineTo(s - 8, s - 6);
      g.lineTo(s / 2, s - 20);
      g.lineTo(8, s - 6);
      g.closePath();
      g.fill();
      map.addImage('tm-arrowhead', g.getImageData(0, 0, s, s), { sdf: true });
    }
    if (map.getSource('tm-arrows')) return;
    map.addSource('tm-arrows', { type: 'geojson', data: arrowCollection() });
    map.addSource('tm-arrow-heads', { type: 'geojson', data: headCollection() });
    map.addSource('tm-arrow-draft', { type: 'geojson', data: draftCollection() });

    const round = { 'line-cap': 'round', 'line-join': 'round' };
    map.addLayer({ id: 'tm-arrows-casing', type: 'line', source: 'tm-arrows', layout: round,
      paint: { 'line-color': '#000', 'line-opacity': 0.45, 'line-width': ['+', ['get', 'width'], 3] } });
    map.addLayer({ id: 'tm-arrows-solid', type: 'line', source: 'tm-arrows', layout: round,
      paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'] } });
    map.addLayer({ id: 'tm-arrows-dash', type: 'line', source: 'tm-arrows', layout: { 'line-join': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'], 'line-dasharray': [2, 1.5] } });
    map.addLayer({ id: 'tm-arrows-hit', type: 'line', source: 'tm-arrows', layout: round,
      paint: { 'line-color': '#000', 'line-opacity': 0, 'line-width': 18 } });
    map.addLayer({ id: 'tm-arrows-head', type: 'symbol', source: 'tm-arrow-heads',
      layout: {
        'icon-image': 'tm-arrowhead', 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true, 'icon-ignore-placement': true,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 2, 0.2, 8, 0.38, 12, 0.5]
      },
      paint: { 'icon-color': ['get', 'color'], 'icon-halo-color': 'rgba(0,0,0,0.6)', 'icon-halo-width': 1 } });
    map.addLayer({ id: 'tm-draft-line', type: 'line', source: 'tm-arrow-draft',
      filter: ['==', ['geometry-type'], 'LineString'], layout: round,
      paint: { 'line-color': ['coalesce', ['get', 'color'], '#c9a24b'], 'line-width': 4, 'line-dasharray': [1, 1.5] } });
    map.addLayer({ id: 'tm-draft-pts', type: 'circle', source: 'tm-arrow-draft',
      filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-radius': 5, 'circle-color': '#fff', 'circle-stroke-color': '#c9a24b', 'circle-stroke-width': 2 } });
    applyFilter();
  }

  function applyFilter() {
    if (!map.getLayer('tm-arrows-solid')) return;
    const d = window.TM_VIEW_DATE;
    const f = (showAll || !d) ? null : ['all', ['<=', ['get', 'start'], d], ['>=', ['get', 'end'], d]];
    const dashCond = n => { const c = ['==', ['get', 'dash'], n]; return f ? ['all', f, c] : c; };
    map.setFilter('tm-arrows-solid', dashCond(0));
    map.setFilter('tm-arrows-dash', dashCond(1));
    ['tm-arrows-casing', 'tm-arrows-hit', 'tm-arrows-head'].forEach(id => map.setFilter(id, f));
  }
  window.tmSetViewDate = d => { window.TM_VIEW_DATE = d || null; applyFilter(); };
  document.addEventListener('tm:date', e => window.tmSetViewDate(e.detail));

  function refreshMap() {
    const set = (id, data) => { const s = map.getSource(id); if (s) s.setData(data); };
    set('tm-arrows', arrowCollection());
    set('tm-arrow-heads', headCollection());
    set('tm-arrow-draft', draftCollection());
  }

  // ----- event markers (admin-added events) -----
  function renderEvents() {
    markers.forEach(m => m.remove());
    markers.clear();
    events.forEach(ev => {
      if (typeof ev.lng !== 'number' || typeof ev.lat !== 'number') return;
      if (evDraft && evDraft.id === ev.id) return; // being edited: the draggable marker stands in
      const d = el('div', 'adm-ev');
      d.title = ev.title || '';
      d.addEventListener('click', e => { e.stopPropagation(); openPopup('event', ev, [ev.lng, ev.lat]); });
      markers.set(ev.id, new maplibregl.Marker({ element: d }).setLngLat([ev.lng, ev.lat]).addTo(map));
    });
  }

  // ----- popups (public view; admins also get Edit / Delete) -----
  function openPopup(kind, item, lngLat) {
    if (popup) popup.remove();
    const box = el('div', 'adm-pop');
    box.append(el('div', 'adm-pop-title', kind === 'event' ? item.title : item.label));
    const when = kind === 'event' ? item.date : (item.start && item.end ? (item.start === item.end ? item.start : item.start + ' to ' + item.end) : '');
    if (when) box.append(el('div', 'adm-pop-date', when));
    if (item.desc) box.append(el('div', 'adm-pop-text', item.desc));
    if (kind === 'event') {
      if (item.image && isUrl(item.image)) {
        const img = el('img', 'adm-pop-img');
        img.src = item.image;
        img.alt = item.title || '';
        img.loading = 'lazy';
        box.append(img);
      }
      if (item.video && isUrl(item.video)) {
        const a = el('a', 'adm-pop-link', 'Watch video');
        a.href = item.video;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        box.append(a);
      }
    }
    if (isAdmin) {
      const row = el('div', 'adm-row');
      row.append(
        btn('Edit', '', () => { popup.remove(); kind === 'event' ? editEvent(item) : editArrow(item); }),
        btn('Delete', 'danger', () => { popup.remove(); kind === 'event' ? removeEvent(item) : removeArrow(item); })
      );
      box.append(row);
    }
    popup = new maplibregl.Popup({ maxWidth: '300px', className: 'adm-popup' }).setLngLat(lngLat).setDOMContent(box).addTo(map);
  }

  map.on('click', 'tm-arrows-hit', e => {
    if (mode) return;
    const f = e.features && e.features[0];
    const a = f && arrows.find(x => x.id === f.properties.id);
    if (a) openPopup('arrow', a, e.lngLat);
  });
  map.on('mouseenter', 'tm-arrows-hit', () => { if (!mode) map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'tm-arrows-hit', () => { if (!mode) map.getCanvas().style.cursor = ''; });

  // clicks on the map while drawing / placing
  map.on('click', e => {
    if (mode === 'arrow' && draft) {
      draft.coords.push([Number(e.lngLat.lng.toFixed(5)), Number(e.lngLat.lat.toFixed(5))]);
      refreshMap();
      updateCount();
    } else if (mode === 'event' && evDraft) {
      setEventPos(e.lngLat.lng, e.lngLat.lat);
    } else if (mode === 'video' && vDraft) {
      setVideoPos(e.lngLat.lng, e.lngLat.lat);
    }
  });

  function setMode(m) {
    mode = m;
    map.getCanvas().style.cursor = m ? 'crosshair' : '';
    if (m) map.doubleClickZoom.disable(); else map.doubleClickZoom.enable();
  }
  function cancelModes() {
    setMode(null);
    draft = null;
    evDraft = null;
    vDraft = null;
    if (evMarker) { evMarker.remove(); evMarker = null; }
    refreshMap();
    renderEvents();
  }

  // ============================================================================
  //  DATA
  // ============================================================================
  async function loadContent() {
    try {
      const [a, e] = await Promise.all([db.collection('arrows').get(), db.collection('events').get()]);
      arrows = a.docs.map(d => Object.assign({ id: d.id }, d.data()));
      events = e.docs.map(d => Object.assign({ id: d.id }, d.data()));
      refreshMap();
      renderEvents();
      render();
    } catch (err) {
      console.error('Admin: could not load arrows/events:', err);
    }
  }

  async function loadInbox() {
    try {
      const snap = await db.collection('suggestions').where('status', '==', 'new').limit(100).get();
      suggestions = snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
    } catch (err) {
      console.error('Admin: could not load the inbox:', err);
      suggestions = [];
      setMsg('Could not load the inbox. Check firestore.rules.', 'err');
    }
    render();
  }

  // ============================================================================
  //  PANEL
  // ============================================================================
  const panel = el('div', 'adm-panel');
  panel.hidden = true;
  document.body.append(panel);
  let msgEl = null;
  function setMsg(text, kind) {
    if (!msgEl) return;
    msgEl.textContent = text || '';
    msgEl.className = 'adm-msg' + (kind ? ' ' + kind : '');
  }
  let countEl = null;
  function updateCount() {
    if (countEl && draft) {
      const n = draft.coords.length;
      countEl.textContent = n + (n === 1 ? ' point' : ' points') + (n < 2 ? ' (need at least 2)' : '');
    }
  }

  let openBtn = null;
  let openWrap = null;
  const syncLabels = () => { if (openWrap) openWrap.hidden = !isAdmin; };

  function render() {
    syncLabels();
    panel.replaceChildren();
    panel.hidden = !panelOpen;
    msgEl = null;
    countEl = null;
    if (!panelOpen) return;

    const head = el('div', 'adm-head');
    head.append(el('strong', 'adm-title', isAdmin ? 'Admin' : 'Sign in'));
    if (user) head.append(el('span', 'adm-user', user.email || ''));
    const x = btn('\u2715', 'adm-x', () => { cancelModes(); panelOpen = false; render(); });
    x.setAttribute('aria-label', 'Close admin panel');
    if (user) head.append(btn('Sign out', 'adm-signout', () => { cancelModes(); auth.signOut(); }));
    head.append(x);
    panel.append(head);

    if (!user) { panel.append(signInView()); return; }
    if (!isAdmin) { panel.append(notAdminView()); return; }

    const tabs = el('div', 'adm-tabs');
    [['arrows', 'Arrows'], ['events', 'Events'], ['videos', 'Videos'], ['inbox', 'Inbox' + (suggestions ? ' (' + suggestions.length + ')' : '')]].forEach(([id, label]) => {
      const b = btn(label, 'adm-tab' + (tab === id ? ' on' : ''), () => {
        if (mode || draft || evDraft || vDraft) cancelModes();
        tab = id;
        if (id === 'inbox' && !suggestions) loadInbox();
        if (id === 'videos' && !videos) loadVideos();
        render();
      });
      tabs.append(b);
    });
    const body = el('div', 'adm-body');
    body.append(tab === 'arrows' ? arrowsView() : tab === 'events' ? eventsView() : tab === 'videos' ? videosView() : inboxView());
    msgEl = el('div', 'adm-msg');
    panel.append(tabs, body, msgEl);
  }

  function signInView() {
    const v = el('div', 'adm-body');
    v.append(el('p', 'adm-hint', 'Sign in to add arrows and events, and to review suggestions.'));
    const m = el('div', 'adm-msg');
    v.append(btn('Sign in', 'primary', async () => {
      if (!auth) { m.textContent = 'Add the firebase-auth-compat script to index.html first.'; m.className = 'adm-msg err'; return; }
      try {
        await auth.signInWithPopup(new firebase.auth.GoogleAuthProvider());
      } catch (err) {
        console.error('Admin: sign-in failed:', err);
        m.textContent = 'Sign-in failed: ' + (err.code || err.message);
        m.className = 'adm-msg err';
      }
    }), m);
    return v;
  }

  function notAdminView() {
    const v = el('div', 'adm-body');
    if (!ADMIN_UID) {
      v.append(el('p', 'adm-hint', 'You are signed in. Copy this UID into ADMIN_UID in js/admin.js and into isAdmin() in firestore.rules, then publish the rules and reload.'));
      const uid = el('input', 'adm-input adm-uid');
      uid.readOnly = true;
      uid.value = user.uid;
      uid.addEventListener('focus', () => uid.select());
      v.append(uid);
    } else {
      v.append(el('p', 'adm-hint', 'This account is not the admin account.'));
    }
    v.append(btn('Sign out', '', () => auth.signOut()));
    return v;
  }

  // ----- Arrows tab -----
  function arrowsView() {
    if (draft) return arrowForm();
    const v = el('div', 'adm-stack');
    v.append(btn('New arrow', 'primary', () => {
      draft = { label: '', desc: '', color: ADMIN_SIDES[0][1], width: 4, dash: false,
        start: window.TM_VIEW_DATE || '', end: window.TM_VIEW_DATE || '', coords: [] };
      setMode('arrow');
      render();
    }));
    const chk = el('label', 'adm-check');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = showAll;
    cb.addEventListener('change', () => { showAll = cb.checked; applyFilter(); });
    chk.append(cb, el('span', null, 'Show arrows from all dates'));
    v.append(chk);
    const list = el('div', 'adm-list');
    if (!arrows.length) list.append(el('div', 'adm-empty', 'No arrows yet. Click New arrow, then click points on the map.'));
    arrows.slice().sort((a, b) => (a.start || '').localeCompare(b.start || '')).forEach(a => {
      const item = el('div', 'adm-item');
      const sw = el('span', 'adm-dot');
      sw.style.background = a.color || '#d64541';
      const info = el('div', 'adm-item-main');
      info.append(el('div', 'adm-item-title', a.label || '(no label)'),
        el('div', 'adm-item-sub', (a.start || '?') + ' to ' + (a.end || '?')));
      const row = el('div', 'adm-row');
      row.append(
        btn('Show', '', () => {
          const b = new maplibregl.LngLatBounds();
          (a.coords || []).forEach(c => b.extend([c.lng, c.lat]));
          if (!b.isEmpty()) map.fitBounds(b, { padding: 80, maxZoom: 8 });
        }),
        btn('Edit', '', () => editArrow(a)),
        btn('Delete', 'danger', () => removeArrow(a))
      );
      item.append(sw, info, row);
      list.append(item);
    });
    v.append(list);
    return v;
  }

  function editArrow(a) {
    cancelModes();
    tab = 'arrows';
    panelOpen = true;
    draft = { id: a.id, label: a.label || '', desc: a.desc || '', color: a.color || ADMIN_SIDES[0][1],
      width: a.width || 4, dash: !!a.dash, start: a.start || '', end: a.end || '',
      coords: (a.coords || []).map(c => [c.lng, c.lat]) };
    setMode('arrow');
    refreshMap();
    render();
  }

  function arrowForm() {
    const f = el('div', 'adm-form');
    f.append(el('p', 'adm-hint', 'Click the map to add points. The last point gets the arrowhead.'));
    f.append(field('Label', input('text', draft.label, v => { draft.label = v; }, { maxLength: 80, placeholder: 'e.g. Army Group Centre advances on Moscow' })));

    const sw = el('div', 'adm-swatches');
    const colorIn = input('color', draft.color, v => {
      draft.color = v;
      sw.querySelectorAll('.adm-swatch').forEach(s => s.classList.remove('on'));
      refreshMap();
    });
    colorIn.className = 'adm-color';
    ADMIN_SIDES.forEach(([name, c]) => {
      const b = el('button', 'adm-swatch' + (draft.color === c ? ' on' : ''));
      b.type = 'button';
      b.style.background = c;
      b.title = name;
      b.setAttribute('aria-label', name);
      b.addEventListener('click', () => {
        draft.color = c;
        colorIn.value = c;
        sw.querySelectorAll('.adm-swatch').forEach(s => s.classList.toggle('on', s === b));
        refreshMap();
      });
      sw.append(b);
    });
    sw.append(colorIn);
    f.append(field('Colour', sw));

    const style = el('div', 'adm-inline');
    style.append(field('Thickness', input('range', draft.width, v => { draft.width = Number(v); }, { min: 2, max: 9, step: 1 })));
    const dashLbl = el('label', 'adm-check');
    const dashCb = el('input');
    dashCb.type = 'checkbox';
    dashCb.checked = draft.dash;
    dashCb.addEventListener('change', () => { draft.dash = dashCb.checked; });
    dashLbl.append(dashCb, el('span', null, 'Dashed (planned / retreat)'));
    style.append(dashLbl);
    f.append(style);

    const dates = el('div', 'adm-inline');
    dates.append(
      field('Visible from', input('date', draft.start, v => { draft.start = v; })),
      field('Visible until', input('date', draft.end, v => { draft.end = v; }))
    );
    f.append(dates);
    f.append(field('Description (optional)', area(draft.desc, v => { draft.desc = v; }, { maxLength: 600 })));

    countEl = el('div', 'adm-count');
    updateCount();
    f.append(countEl);
    const pathRow = el('div', 'adm-row');
    pathRow.append(
      btn('Undo point', '', () => { draft.coords.pop(); refreshMap(); updateCount(); }),
      btn('Clear path', '', () => { draft.coords = []; refreshMap(); updateCount(); })
    );
    f.append(pathRow);

    const actions = el('div', 'adm-row');
    actions.append(
      btn(draft.id ? 'Save changes' : 'Save arrow', 'primary', saveArrow),
      btn('Cancel', '', () => { cancelModes(); render(); })
    );
    f.append(actions);
    return f;
  }

  async function saveArrow() {
    const label = draft.label.trim();
    if (!label) return setMsg('Give the arrow a label.', 'err');
    if (draft.coords.length < 2) return setMsg('Click at least 2 points on the map.', 'err');
    if (!draft.start || !draft.end) return setMsg('Set the dates it is visible from and until.', 'err');
    if (draft.start > draft.end) return setMsg('"Visible from" must not be after "Visible until".', 'err');
    const data = {
      label: label.slice(0, 80), desc: draft.desc.trim().slice(0, 600), color: draft.color,
      width: draft.width, dash: draft.dash, start: draft.start, end: draft.end,
      coords: draft.coords.map(c => ({ lng: c[0], lat: c[1] })), // Firestore cannot store arrays of arrays
      updated: stamp()
    };
    setMsg('Saving...');
    try {
      let id = draft.id;
      if (id) {
        await db.collection('arrows').doc(id).set(data, { merge: true });
      } else {
        data.created = stamp();
        id = (await db.collection('arrows').add(data)).id;
      }
      const local = Object.assign({}, data, { id });
      delete local.updated;
      delete local.created;
      const i = arrows.findIndex(a => a.id === id);
      if (i >= 0) arrows[i] = local; else arrows.push(local);
      cancelModes();
      render();
      setMsg('Arrow saved.', 'ok');
    } catch (err) {
      console.error('Admin: could not save the arrow:', err);
      setMsg('Could not save. Are you signed in as admin, and are the rules published?', 'err');
    }
  }

  async function removeArrow(a) {
    if (!confirm('Delete the arrow "' + (a.label || '') + '"?')) return;
    try {
      await db.collection('arrows').doc(a.id).delete();
      arrows = arrows.filter(x => x.id !== a.id);
      refreshMap();
      render();
      setMsg('Arrow deleted.', 'ok');
    } catch (err) {
      console.error('Admin: could not delete:', err);
      setMsg('Could not delete.', 'err');
    }
  }

  // ----- Events tab -----
  function eventsView() {
    if (evDraft) return eventForm();
    const v = el('div', 'adm-stack');
    v.append(btn('New event', 'primary', () => {
      startEvent({ title: '', date: window.TM_VIEW_DATE || '', desc: '', image: '', video: '', pos: null });
    }));
    const list = el('div', 'adm-list');
    if (!events.length) list.append(el('div', 'adm-empty', 'No events added here yet. Events from js/events.js are not listed.'));
    events.slice().sort((a, b) => (a.date || '').localeCompare(b.date || '')).forEach(ev => {
      const item = el('div', 'adm-item');
      const info = el('div', 'adm-item-main');
      info.append(el('div', 'adm-item-title', ev.title || '(no title)'), el('div', 'adm-item-sub', ev.date || ''));
      const row = el('div', 'adm-row');
      row.append(
        btn('Show', '', () => { map.flyTo({ center: [ev.lng, ev.lat], zoom: Math.max(map.getZoom(), 6) }); }),
        btn('Edit', '', () => editEvent(ev)),
        btn('Delete', 'danger', () => removeEvent(ev))
      );
      item.append(info, row);
      list.append(item);
    });
    v.append(list);
    return v;
  }

  function startEvent(d) {
    cancelModes();
    tab = 'events';
    panelOpen = true;
    evDraft = d;
    setMode('event');
    if (d.pos) placeEventMarker();
    renderEvents();
    render();
  }
  function editEvent(ev) {
    startEvent({ id: ev.id, title: ev.title || '', date: ev.date || '', desc: ev.desc || '',
      image: ev.image || '', video: ev.video || '', pos: { lng: ev.lng, lat: ev.lat } });
  }

  let posEl = null;
  function setEventPos(lng, lat) {
    evDraft.pos = { lng: Number(lng.toFixed(5)), lat: Number(lat.toFixed(5)) };
    placeEventMarker();
    updatePos();
  }
  function placeEventMarker() { placeMarker(evDraft); }
  function placeMarker(d) {
    const p = d.pos;
    if (evMarker) { evMarker.setLngLat([p.lng, p.lat]); return; }
    const dot = el('div', 'adm-ev adm-ev-draft');
    evMarker = new maplibregl.Marker({ element: dot, draggable: true }).setLngLat([p.lng, p.lat]).addTo(map);
    evMarker.on('dragend', () => {
      const cur = evDraft || vDraft;
      if (!cur) return;
      const c = evMarker.getLngLat();
      cur.pos = { lng: Number(c.lng.toFixed(5)), lat: Number(c.lat.toFixed(5)) };
      updatePos();
    });
  }
  function updatePos() {
    const cur = evDraft || vDraft;
    if (posEl && cur && cur.pos) posEl.textContent = cur.pos.lat + ', ' + cur.pos.lng;
  }

  function eventForm() {
    const f = el('div', 'adm-form');
    f.append(el('p', 'adm-hint', 'Click the map to place the event. Drag the marker to fine-tune.'));
    posEl = el('div', 'adm-pos', evDraft.pos ? evDraft.pos.lat + ', ' + evDraft.pos.lng : 'No location yet');
    f.append(posEl);
    f.append(field('Title', input('text', evDraft.title, v => { evDraft.title = v; }, { maxLength: 100 })));
    f.append(field('Date', input('date', evDraft.date, v => { evDraft.date = v; })));
    f.append(field('Description', area(evDraft.desc, v => { evDraft.desc = v; }, { maxLength: 800 })));
    f.append(field('Image link (optional)', input('url', evDraft.image, v => { evDraft.image = v; }, { placeholder: 'https://...' })));
    f.append(field('Video link (optional)', input('url', evDraft.video, v => { evDraft.video = v; }, { placeholder: 'https://...' })));
    const actions = el('div', 'adm-row');
    actions.append(
      btn(evDraft.id ? 'Save changes' : 'Save event', 'primary', saveEvent),
      btn('Cancel', '', () => { cancelModes(); render(); })
    );
    f.append(actions);
    return f;
  }

  async function saveEvent() {
    const d = evDraft;
    const title = d.title.trim();
    if (!title) return setMsg('Give the event a title.', 'err');
    if (!d.date) return setMsg('Choose a date.', 'err');
    if (!d.pos) return setMsg('Click the map to place the event.', 'err');
    const image = d.image.trim(), video = d.video.trim();
    if (image && !isUrl(image)) return setMsg('The image link must start with http:// or https://', 'err');
    if (video && !isUrl(video)) return setMsg('The video link must start with http:// or https://', 'err');
    const data = { title: title.slice(0, 100), date: d.date, desc: d.desc.trim().slice(0, 800),
      image, video, lat: d.pos.lat, lng: d.pos.lng, updated: stamp() };
    setMsg('Saving...');
    try {
      let id = d.id;
      if (id) {
        await db.collection('events').doc(id).set(data, { merge: true });
      } else {
        data.created = stamp();
        id = (await db.collection('events').add(data)).id;
      }
      const local = Object.assign({}, data, { id });
      delete local.updated;
      delete local.created;
      const i = events.findIndex(e => e.id === id);
      if (i >= 0) events[i] = local; else events.push(local);
      if (d.fromSuggestion) {
        try { await db.collection('suggestions').doc(d.fromSuggestion).update({ status: 'done' }); } catch (e) { console.error(e); }
        suggestions = (suggestions || []).filter(s => s.id !== d.fromSuggestion);
      }
      cancelModes();
      render();
      setMsg('Event saved.', 'ok');
    } catch (err) {
      console.error('Admin: could not save the event:', err);
      setMsg('Could not save. Are you signed in as admin, and are the rules published?', 'err');
    }
  }

  async function removeEvent(ev) {
    if (!confirm('Delete the event "' + (ev.title || '') + '"?')) return;
    try {
      await db.collection('events').doc(ev.id).delete();
      events = events.filter(x => x.id !== ev.id);
      renderEvents();
      render();
      setMsg('Event deleted.', 'ok');
    } catch (err) {
      console.error('Admin: could not delete:', err);
      setMsg('Could not delete.', 'err');
    }
  }

  // ----- Videos tab -----
  async function loadVideos() {
    try {
      const snap = await db.collection('videos').get();
      videos = snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
    } catch (err) {
      console.error('Admin: could not load videos:', err);
      videos = [];
      setMsg('Could not load videos. Check firestore.rules.', 'err');
    }
    render();
  }

  const knownPlace = name => {
    const key = String(name || '').trim().toLowerCase();
    return key && typeof PLACES !== 'undefined'
      ? PLACES.find(p => String(p.name || '').trim().toLowerCase() === key) : null;
  };

  function videosView() {
    if (vDraft) return videoForm();
    const v = el('div', 'adm-stack');
    v.append(btn('New video', 'primary', () => startVideo({ title: '', url: '', name: '', from: '', until: '', tags: '', author: '', pos: null })));
    v.append(el('p', 'adm-hint', 'Videos added here join the Videos list and the map markers after the page is refreshed. The videos already in js/places.js are not listed.'));
    const list = el('div', 'adm-list');
    if (!videos) list.append(el('div', 'adm-empty', 'Loading...'));
    else if (!videos.length) list.append(el('div', 'adm-empty', 'No videos added here yet.'));
    (videos || []).slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))).forEach(vd => {
      const item = el('div', 'adm-item');
      const info = el('div', 'adm-item-main');
      info.append(el('div', 'adm-item-title', vd.title || '(no title)'),
        el('div', 'adm-item-sub', [vd.name, vd.date].filter(Boolean).join(' | ')));
      const row = el('div', 'adm-row');
      row.append(
        btn('Show', '', () => map.flyTo({ center: [vd.lng, vd.lat], zoom: Math.max(map.getZoom(), 6) })),
        btn('Edit', '', () => {
          const parts = String(vd.date || '').split(' / ');
          startVideo({ id: vd.id, title: vd.title || '', url: vd.url || '', name: vd.name || '',
            from: parts[0] || '', until: parts[1] || '', tags: (vd.tags || []).join(', '), author: vd.author || '',
            pos: { lng: vd.lng, lat: vd.lat } });
        }),
        btn('Delete', 'danger', () => removeVideo(vd))
      );
      item.append(info, row);
      list.append(item);
    });
    v.append(list);
    return v;
  }

  function startVideo(d) {
    cancelModes();
    tab = 'videos';
    panelOpen = true;
    vDraft = d;
    setMode('video');
    if (d.pos) placeMarker(vDraft);
    render();
  }
  function setVideoPos(lng, lat) {
    vDraft.pos = { lng: Number(lng.toFixed(5)), lat: Number(lat.toFixed(5)) };
    placeMarker(vDraft);
    updatePos();
  }

  function videoForm() {
    const f = el('div', 'adm-form');
    f.append(el('p', 'adm-hint', 'Paste the video link, then click the map to place it. Or type the name of a place that already exists (for example Warsaw) and the video is added to it.'));
    f.append(field('Video link', input('url', vDraft.url, v => { vDraft.url = v; }, { placeholder: 'https://www.youtube.com/watch?v=...' })));
    f.append(field('Title', input('text', vDraft.title, v => { vDraft.title = v; }, { maxLength: 150 })));

    const names = typeof PLACES !== 'undefined'
      ? Array.from(new Set(PLACES.map(p => p.name).filter(Boolean))).sort() : [];
    const dl = el('datalist');
    dl.id = 'adm-places';
    names.forEach(n => { const o = el('option'); o.value = n; dl.append(o); });
    const nameIn = input('text', vDraft.name, v => { vDraft.name = v; }, { maxLength: 60, placeholder: 'e.g. Warsaw' });
    nameIn.setAttribute('list', 'adm-places');
    f.append(field('Place name', nameIn), dl);

    posEl = el('div', 'adm-pos', vDraft.pos ? vDraft.pos.lat + ', ' + vDraft.pos.lng : 'No location yet');
    f.append(posEl);

    const dates = el('div', 'adm-inline');
    dates.append(
      field('Events start (optional)', input('date', vDraft.from, v => { vDraft.from = v; })),
      field('Events end (optional)', input('date', vDraft.until, v => { vDraft.until = v; }))
    );
    f.append(dates);
    f.append(field('Tags (optional, comma separated)', input('text', vDraft.tags, v => { vDraft.tags = v; }, { placeholder: 'Eastern Front, Every day' })));
    f.append(field('Channel name (optional)', input('text', vDraft.author, v => { vDraft.author = v; }, { maxLength: 80 })));

    const actions = el('div', 'adm-row');
    actions.append(
      btn(vDraft.id ? 'Save changes' : 'Save video', 'primary', saveVideo),
      btn('Cancel', '', () => { cancelModes(); render(); })
    );
    f.append(actions);
    return f;
  }

  async function saveVideo() {
    const d = vDraft;
    const title = d.title.trim(), url = d.url.trim(), name = d.name.trim();
    if (!isUrl(url)) return setMsg('Paste a video link that starts with http:// or https://', 'err');
    if (!title) return setMsg('Give the video a title.', 'err');
    let pos = d.pos;
    if (!pos) {
      const known = knownPlace(name);
      const m = known && String(known.coords || '').split(',').map(x => parseFloat(x));
      if (m && m.length === 2 && !isNaN(m[0]) && !isNaN(m[1])) pos = { lat: m[0], lng: m[1] };
    }
    if (!pos) return setMsg('Click the map to place the video, or type the name of an existing place.', 'err');
    if (d.from && d.until && d.from > d.until) return setMsg('"Events start" must not be after "Events end".', 'err');
    const date = d.from && d.until ? d.from + ' / ' + d.until : (d.from || d.until || '');
    const tags = d.tags.split(',').map(t => t.trim()).filter(Boolean).slice(0, 8);
    const data = { title: title.slice(0, 150), url, name: name.slice(0, 60), lat: pos.lat, lng: pos.lng,
      date, tags, author: d.author.trim().slice(0, 80), updated: stamp() };
    setMsg('Saving...');
    try {
      let id = d.id;
      if (id) {
        await db.collection('videos').doc(id).set(data, { merge: true });
      } else {
        data.created = stamp();
        id = (await db.collection('videos').add(data)).id;
      }
      const local = Object.assign({}, data, { id });
      delete local.updated;
      delete local.created;
      videos = videos || [];
      const i = videos.findIndex(x => x.id === id);
      if (i >= 0) videos[i] = local; else videos.push(local);
      cancelModes();
      render();
      setMsg('Saved. Refresh the page to see it in the Videos list and on the map.', 'ok');
    } catch (err) {
      console.error('Admin: could not save the video:', err);
      setMsg('Could not save. Are you signed in as admin, and are the rules published?', 'err');
    }
  }

  async function removeVideo(vd) {
    if (!confirm('Delete the video "' + (vd.title || '') + '"?')) return;
    try {
      await db.collection('videos').doc(vd.id).delete();
      videos = (videos || []).filter(x => x.id !== vd.id);
      render();
      setMsg('Deleted. Refresh the page to remove it from the Videos list.', 'ok');
    } catch (err) {
      console.error('Admin: could not delete:', err);
      setMsg('Could not delete.', 'err');
    }
  }

  // ----- Inbox tab -----
  function inboxView() {
    const v = el('div', 'adm-stack');
    v.append(btn('Refresh', '', () => { suggestions = null; render(); loadInbox(); }));
    const list = el('div', 'adm-list');
    if (!suggestions) {
      list.append(el('div', 'adm-empty', 'Loading...'));
    } else if (!suggestions.length) {
      list.append(el('div', 'adm-empty', 'Nothing waiting. New suggestions show up here.'));
    }
    (suggestions || []).forEach(s => {
      const item = el('div', 'adm-item adm-sug');
      const info = el('div', 'adm-item-main');
      info.append(el('div', 'adm-item-sub', (s.category || 'Idea') + (s.name ? ' from ' + s.name : '')), el('div', 'adm-sug-text', s.text || ''));
      const hasPin = typeof s.lat === 'number' && typeof s.lng === 'number';
      const row = el('div', 'adm-row');
      const setStatus = async (status, extra) => {
        try {
          await db.collection('suggestions').doc(s.id).update(Object.assign({ status }, extra || {}));
          suggestions = suggestions.filter(x => x.id !== s.id);
          render();
          setMsg(status === 'open' ? 'Approved. It now shows on the Board.' : 'Rejected.', 'ok');
        } catch (err) {
          console.error('Admin: could not update the suggestion:', err);
          setMsg('Could not update it.', 'err');
        }
      };
      if (hasPin) row.append(btn('Show', '', () => map.flyTo({ center: [s.lng, s.lat], zoom: Math.max(map.getZoom(), 6) })));
      row.append(btn('Approve', 'primary', () => setStatus('open')));
      if ((s.category || '') === 'Event') {
        row.append(btn('Make event', '', () => {
          startEvent({ title: '', date: '', desc: s.text || '', image: '', video: '', pos: hasPin ? { lng: s.lng, lat: s.lat } : null, fromSuggestion: s.id });
          if (hasPin) map.flyTo({ center: [s.lng, s.lat], zoom: Math.max(map.getZoom(), 6) });
        }));
      }
      row.append(
        btn('Reject', 'danger', () => {
          const why = prompt('Reason shown on the Board (optional):');
          if (why === null) return;
          setStatus('rejected', why.trim() ? { reason: why.trim().slice(0, 200) } : {});
        }),
        btn('Delete', 'danger', async () => {
          if (!confirm('Delete this suggestion for good?')) return;
          try {
            await db.collection('suggestions').doc(s.id).delete();
            suggestions = suggestions.filter(x => x.id !== s.id);
            render();
          } catch (err) { console.error(err); setMsg('Could not delete it.', 'err'); }
        })
      );
      item.append(info, row);
      list.append(item);
    });
    v.append(list);
    return v;
  }

  // ============================================================================
  //  START
  // ============================================================================
  onStyleReady(ensureLayers);
  loadContent();

  if (auth) {
    auth.onAuthStateChanged(u => {
      user = u;
      isAdmin = !!(u && ADMIN_UID && u.uid === ADMIN_UID);
      if (!isAdmin && WANTS_ADMIN) panelOpen = true;   // ?admin opens the sign-in panel
      if (!isAdmin && !WANTS_ADMIN) panelOpen = false;
      if (isAdmin && !suggestions) loadInbox(); else render();
    });
  }

  // Nobody sees a button by default. Open the site with ?admin to get the sign-in panel.
  // Once you are signed in as admin (Firebase remembers it), an Admin button appears for you only.
  map.addControl({
    onAdd() {
      this.el = el('div', 'maplibregl-ctrl adm-ctrl');
      const b = el('button', 'adm-open', 'Admin');
      b.type = 'button';
      b.addEventListener('click', () => { panelOpen = !panelOpen; if (!panelOpen) cancelModes(); render(); });
      this.el.append(b);
      openWrap = this.el;
      openWrap.hidden = !isAdmin;
      return this.el;
    },
    onRemove() { this.el.remove(); }
  }, 'top-left');

  if (WANTS_ADMIN) { panelOpen = true; render(); }
  if (!auth) console.warn('Admin: firebase-auth-compat.js is missing in index.html, so sign-in cannot work.');
  console.info('Admin: ready. ' + (WANTS_ADMIN ? 'Sign-in panel opened (?admin).' : 'Add ?admin to the address to sign in.'));
}