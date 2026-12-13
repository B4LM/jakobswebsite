// Live telemetry dashboard: reads the Server-Sent Events stream of telemetry_web_node
// (ROS package letitrip_bringup) and draws it. All text goes in with textContent.
(() => {
  'use strict';

  const WINDOW_S = 60;          // chart width in seconds
  const STALE_S = 1.5;          // no line for this long -> stale
  const LOG_ROWS = 20;
  const SVG = 'http://www.w3.org/2000/svg';
  const $ = (id) => document.getElementById(id);

  const history = [];           // {t (ms), rpm, m1, m2}
  const log = [];
  let lastMsgAt = 0;
  let lineCount = 0;
  let source = null;
  let demoTimer = null;
  let streamOpen = false;

  // ---------- helpers ----------
  const fmt = (v, digits = 0) => Number.isFinite(v)
    ? v.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits }).replace(/,/g, ' ')
    : '–';
  function setValue(id, value, unit) {
    const el = $(id);
    el.textContent = value;
    if (unit) { const s = document.createElement('small'); s.textContent = unit; el.appendChild(s); }
  }
  function svg(tag, attrs, parent) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    if (parent) parent.appendChild(el);
    return el;
  }
  function niceMax(v) {
    if (v <= 0) return 100;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }

  // ---------- line chart with crosshair ----------
  function makeChart(container, series) {
    const el = svg('svg', { role: 'img', 'aria-label': series.map((s) => s.name).join(' and ') + ' over the last 60 seconds' }, container);
    const tip = document.createElement('div');
    tip.className = 'tip'; tip.hidden = true;
    container.appendChild(tip);
    const chart = { el, tip, series, hoverX: null };

    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      chart.hoverX = e.clientX - r.left;
      drawChart(chart);
    });
    el.addEventListener('pointerleave', () => { chart.hoverX = null; drawChart(chart); });
    new ResizeObserver(() => drawChart(chart)).observe(container);
    return chart;
  }

  function drawChart(chart) {
    const { el, tip, series } = chart;
    const W = el.clientWidth || 600, H = 220;
    const pad = { l: 44, r: 70, t: 10, b: 24 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    el.setAttribute('viewBox', `0 0 ${W} ${H}`);
    el.replaceChildren();

    const now = history.length ? history[history.length - 1].t : Date.now();
    const t0 = now - WINDOW_S * 1000;
    const pts = history.filter((p) => p.t >= t0);
    let maxV = 0;
    for (const p of pts) for (const s of series) if (Number.isFinite(p[s.key])) maxV = Math.max(maxV, p[s.key]);
    const yMax = niceMax(maxV * 1.08);
    const x = (t) => pad.l + ((t - t0) / (WINDOW_S * 1000)) * iw;
    const y = (v) => pad.t + ih - (v / yMax) * ih;

    const grid = svg('g', { class: 'grid' }, el);
    const axis = svg('g', { class: 'axis' }, el);
    for (let i = 0; i <= 4; i++) {
      const v = (yMax / 4) * i, yy = y(v);
      svg('line', { x1: pad.l, x2: pad.l + iw, y1: yy, y2: yy }, grid);
      const tx = svg('text', { x: pad.l - 8, y: yy + 4, 'text-anchor': 'end' }, axis);
      tx.textContent = fmt(v);
    }
    for (let s = 0; s <= WINDOW_S; s += 15) {
      const tx = svg('text', { x: x(t0 + s * 1000), y: H - 6, 'text-anchor': s === 0 ? 'start' : s === WINDOW_S ? 'end' : 'middle' }, axis);
      tx.textContent = s === WINDOW_S ? 'now' : `−${WINDOW_S - s} s`;
    }

    if (pts.length < 2) {
      const tx = svg('text', { x: pad.l + iw / 2, y: pad.t + ih / 2, 'text-anchor': 'middle', class: 'empty' }, el);
      tx.textContent = 'Waiting for data';
      tip.hidden = true;
      return;
    }

    // lines; a gap of more than 1 s breaks the line instead of bridging an outage
    const ends = [];
    for (const s of series) {
      let d = '', prev = null;
      for (const p of pts) {
        if (!Number.isFinite(p[s.key])) { prev = null; continue; }
        d += (prev && p.t - prev.t < 1000 ? 'L' : 'M') + x(p.t).toFixed(1) + ' ' + y(p[s.key]).toFixed(1);
        prev = p;
      }
      svg('path', { d, class: 'series ' + s.cls }, el);
      const last = pts[pts.length - 1];
      if (Number.isFinite(last[s.key])) ends.push({ s, y: y(last[s.key]), x: x(last.t) });
    }
    // end labels, pushed apart when they would overlap
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 14) ends[i].y = ends[i - 1].y + 14;
    for (const e of ends) {
      const tx = svg('text', { x: e.x + 8, y: e.y + 4, class: 'endlabel' }, el);
      tx.textContent = e.s.short || e.s.name;
    }

    // crosshair + tooltip
    if (chart.hoverX == null || chart.hoverX < pad.l || chart.hoverX > pad.l + iw) { tip.hidden = true; return; }
    const tHover = t0 + ((chart.hoverX - pad.l) / iw) * WINDOW_S * 1000;
    let best = pts[0];
    for (const p of pts) if (Math.abs(p.t - tHover) < Math.abs(best.t - tHover)) best = p;
    const cx = x(best.t);
    svg('line', { x1: cx, x2: cx, y1: pad.t, y2: pad.t + ih, class: 'cross' }, el);
    tip.replaceChildren();
    const tl = document.createElement('div'); tl.className = 't';
    tl.textContent = `${((now - best.t) / 1000).toFixed(1)} s ago`;
    tip.appendChild(tl);
    for (const s of series) {
      const v = best[s.key];
      if (Number.isFinite(v)) svg('circle', { cx, cy: y(v), r: 4, class: 'dot', style: `fill: var(--${s.cls})` }, el);
      const row = document.createElement('div'); row.className = 'row';
      const k = document.createElement('span'); k.className = 'key ' + s.cls; row.appendChild(k);
      const b = document.createElement('b'); b.textContent = fmt(v) + ' rpm'; row.appendChild(b);
      const n = document.createElement('span'); n.textContent = s.name; row.appendChild(n);
      tip.appendChild(row);
    }
    tip.hidden = false;
    const tw = tip.offsetWidth;
    tip.style.left = (cx + 12 + tw > W ? cx - 12 - tw : cx + 12) + 'px';
    tip.style.top = pad.t + 'px';
  }

  const spinChart = makeChart($('chart-spin'), [{ key: 'rpm', name: 'Spin', short: 'Spin', cls: 's1' }]);
  const motorChart = makeChart($('chart-motors'), [
    { key: 'm1', name: 'Motor 1', short: 'M1', cls: 's1' },
    { key: 'm2', name: 'Motor 2', short: 'M2', cls: 's2' },
  ]);

  // ---------- state chips, meters ----------
  const CHIP_ICON = { ok: '✓', warn: '!', crit: '✕', info: '•' };
  function chip(name, level, text) {
    const li = document.createElement('li');
    li.className = 'chip'; li.dataset.level = level;
    const ic = document.createElement('span'); ic.className = 'ic'; ic.setAttribute('aria-hidden', 'true'); ic.textContent = CHIP_ICON[level];
    const n = document.createElement('span'); n.className = 'n'; n.textContent = name;
    const s = document.createElement('span'); s.className = 's'; s.textContent = text;
    li.append(ic, n, s);
    return li;
  }

  function meter(name, value, min, max) {
    const dt = document.createElement('dt'); dt.textContent = name;
    const dd = document.createElement('dd');
    const track = document.createElement('div'); track.className = 'track';
    const fill = document.createElement('div'); fill.className = 'fill';
    const span = Math.max(Math.abs(min), Math.abs(max));
    const f = Math.max(-1, Math.min(1, value / span));
    fill.style.left = (f < 0 ? 50 + f * 50 : 50) + '%';
    fill.style.width = Math.abs(f) * 50 + '%';
    track.appendChild(fill); dd.appendChild(track);
    const num = document.createElement('dd'); num.className = 'num'; num.textContent = fmt(value);
    const row = document.createElement('div'); row.className = 'meter';
    row.append(dt, dd, num);
    return row;
  }

  const LED = { '-1': 'Off', 0: 'Globe', 1: 'Skull' };

  function render(d) {
    const rpm = d.rpm;
    setValue('v-rpm', d.spinning ? fmt(rpm) : (rpm ? fmt(rpm) : '0'), 'rpm');
    $('v-rps').textContent = d.spinning ? `${fmt(rpm / 60, 1)} turns/s` : 'below 510 rpm, no projection';
    setValue('v-m1', d.erpm0_fresh ? fmt(d.motor_rpm[0]) : '–', d.erpm0_fresh ? 'rpm' : '');
    setValue('v-m2', d.erpm1_fresh ? fmt(d.motor_rpm[1]) : '–', d.erpm1_fresh ? 'rpm' : '');
    $('v-esc1').textContent = d.erpm0_fresh ? `${fmt(d.erpm[0])} eRPM` : 'no eRPM answer';
    $('v-esc2').textContent = d.erpm1_fresh ? `${fmt(d.erpm[1])} eRPM` : 'no eRPM answer';
    setValue('v-link', fmt(d.link_quality), '%');
    $('v-link-sub').textContent = 'of the last 50 lines';
    setValue('v-loop', fmt(d.loop_hz / 1000), 'k/s');
    $('v-loop-sub').textContent = `longest ${fmt(d.loop_max_us)} µs`;

    const rcLevel = d.failsafe ? 'crit' : d.rc ? 'ok' : 'crit';
    const chips = [
      chip('Transmitter', rcLevel, d.failsafe ? 'Failsafe' : d.rc ? 'Link ok' : 'Lost'),
      chip('In control', 'info', d.ros ? 'ROS (CH7 up)' : 'Transmitter'),
      chip('ROS drive', d.ros ? (d.cmd ? 'ok' : 'crit') : 'info', d.ros ? (d.cmd ? 'Fresh' : 'Timed out') : 'Not used'),
      chip('ROS weapon', d.ros ? (d.wpn ? 'ok' : 'crit') : 'info', d.ros ? (d.wpn ? 'Fresh' : 'Timed out') : 'Not used'),
      chip('IMU', d.imu ? 'ok' : 'crit', d.imu ? 'Found' : 'Missing'),
      chip('DSHOT', d.dshot ? 'ok' : 'crit', d.dshot ? 'Running' : 'Not started'),
      chip('Projection', d.spinning ? 'ok' : 'info', d.spinning ? 'On' : 'Too slow'),
      chip('ESC 1 eRPM', d.erpm0_fresh ? 'ok' : 'warn', d.erpm0_fresh ? 'Answering' : 'No answer'),
      chip('ESC 2 eRPM', d.erpm1_fresh ? 'ok' : 'warn', d.erpm1_fresh ? 'Answering' : 'No answer'),
      chip('Orientation', d.flipped ? 'warn' : 'info', d.flipped ? 'Flipped' : 'Upright'),
      chip('Radio link', d.link_quality >= 90 ? 'ok' : d.link_quality >= 60 ? 'warn' : 'crit', `${fmt(d.link_quality)} % received`),
    ];
    $('chips').replaceChildren(...chips);

    $('inputs-src').textContent = d.ros ? 'from ROS' : 'from the transmitter';
    $('meters-in').replaceChildren(
      meter('Throttle', d.throttle, -999, 999),
      meter('Forward/back', d.forward_backward, -100, 100),
      meter('Steering', d.steering, -100, 100),
      meter('Melty tune', d.melty_tune, -100, 100),
    );
    $('meters-out').replaceChildren(meter('ESC 1', d.esc[0], -999, 999), meter('ESC 2', d.esc[1], -999, 999));
    $('d-dir').textContent = d.ros ? `${d.direction_deg}°` : 'along heading';
    $('d-led').textContent = LED[d.led] ?? String(d.led);

    $('d-seq').textContent = d.seq;
    $('d-count').textContent = fmt(lineCount);
    $('d-badrobot').textContent = fmt(d.robot_bad_lines);
    $('d-badlaptop').textContent = fmt(d.laptop_bad_lines);
    $('d-loopmax').textContent = `${fmt(d.loop_max_us)} µs`;
  }

  function renderLog() {
    const rows = log.slice(-LOG_ROWS).reverse().map((e) => {
      const tr = document.createElement('tr');
      const cells = [
        new Date(e.t).toLocaleTimeString('en-GB'), e.d.seq, fmt(e.d.rpm),
        e.d.erpm0_fresh ? fmt(e.d.motor_rpm[0]) : '–', e.d.erpm1_fresh ? fmt(e.d.motor_rpm[1]) : '–',
        e.d.throttle, e.d.ros ? 'ROS' : 'Transmitter', `${fmt(e.d.link_quality)} %`,
      ];
      for (const c of cells) { const td = document.createElement('td'); td.className = 'mono'; td.textContent = c; tr.appendChild(td); }
      return tr;
    });
    $('log').replaceChildren(...rows);
  }

  // ---------- incoming data ----------
  let lastLogRender = 0;
  function handle(d) {
    const t = Date.now();
    lastMsgAt = t; lineCount++;
    history.push({
      t, rpm: d.rpm,
      m1: d.erpm0_fresh ? d.motor_rpm[0] : NaN,
      m2: d.erpm1_fresh ? d.motor_rpm[1] : NaN,
    });
    while (history.length && history[0].t < t - (WINDOW_S + 5) * 1000) history.shift();
    log.push({ t, d });
    if (log.length > LOG_ROWS) log.shift();
    render(d);
    drawChart(spinChart); drawChart(motorChart);
    if (t - lastLogRender > 1000) { renderLog(); lastLogRender = t; }
    updateConn();
  }

  function setConn(state, text) {
    $('conn').dataset.state = state;
    $('conn-text').textContent = text;
  }
  function updateConn() {
    const age = (Date.now() - lastMsgAt) / 1000;
    if (demoTimer) { setConn('demo', 'Demo data'); $('conn-age').textContent = ''; return; }
    if (!source) { setConn('off', 'Not connected'); $('conn-age').textContent = ''; return; }
    if (lastMsgAt && age <= STALE_S) { setConn('live', 'Live'); $('conn-age').textContent = `${fmt(age * 1000)} ms ago`; return; }
    if (!streamOpen) { setConn('waiting', 'Bridge not reachable, retrying'); $('conn-age').textContent = lastMsgAt ? `last line ${fmt(age, 1)} s ago` : ''; return; }
    if (!lastMsgAt) { setConn('waiting', 'Bridge connected, no answer from the robot'); $('conn-age').textContent = ''; return; }
    setConn('stale', 'Robot silent'); $('conn-age').textContent = `last line ${fmt(age, 1)} s ago`;
  }
  setInterval(updateConn, 250);

  function connect() {
    stopDemo();
    if (source) source.close();
    const base = $('url').value.trim().replace(/\/+$/, '');
    try { localStorage.setItem('letitrip-telemetry-url', base); } catch (e) { /* private mode */ }
    streamOpen = false; lastMsgAt = 0;
    source = new EventSource(base + '/events');
    source.onopen = () => { streamOpen = true; updateConn(); };
    source.onerror = () => { streamOpen = false; updateConn(); };
    source.onmessage = (e) => {
      let d;
      try { d = JSON.parse(e.data); } catch (err) { return; }
      if (d && typeof d === 'object' && 'rpm' in d) handle(d);
    };
    $('btn-connect').textContent = 'Reconnect';
    updateConn();
  }

  // ---------- demo ----------
  function startDemo() {
    if (source) { source.close(); source = null; }
    history.length = 0; log.length = 0; lineCount = 0;
    $('btn-demo').setAttribute('aria-pressed', 'true');
    $('demo-note').hidden = false;
    $('btn-connect').textContent = 'Connect';
    let seq = 0;
    const start = Date.now();
    // pre-fill the last 60 s so the charts are not empty
    const fake = (s) => {
      const target = s < 4 ? 0 : 1400 + 500 * Math.sin(s / 9) + 150 * Math.sin(s / 2.3);
      const rpm = Math.max(0, Math.round(target + 30 * Math.sin(s * 7)));
      const m = rpm * 6.1;
      return {
        rc: true, failsafe: false, imu: true, ros: s % 40 > 25, cmd: true, wpn: true, dshot: true,
        spinning: rpm > 510, flipped: false, erpm0_fresh: true, erpm1_fresh: s % 17 > 0.6,
        seq: seq++ % 256, rpm, erpm: [m * 7, m * 7 * 0.985], motor_rpm: [m, m * 0.985],
        throttle: Math.round(rpm / 2.2), forward_backward: Math.round(60 * Math.sin(s / 3)),
        steering: Math.round(40 * Math.sin(s / 5)), direction_deg: Math.round((s * 20) % 360),
        melty_tune: 12, esc: [Math.round(rpm / 2.2 * 0.8), Math.round(rpm / 2.2)], led: 0,
        loop_hz: 312000, loop_max_us: 280 + Math.round(15 * Math.random()), robot_bad_lines: 2,
        link_quality: 96 + 4 * Math.sin(s / 6), laptop_bad_lines: 1,
      };
    };
    for (let s = -WINDOW_S; s < 0; s += 0.2) {
      const d = fake(s + WINDOW_S);
      history.push({ t: start + s * 1000, rpm: d.rpm, m1: d.motor_rpm[0], m2: d.erpm1_fresh ? d.motor_rpm[1] : NaN });
    }
    demoTimer = setInterval(() => handle(fake((Date.now() - start) / 1000 + WINDOW_S)), 200);
    handle(fake(WINDOW_S));
  }
  function stopDemo() {
    if (!demoTimer) return;
    clearInterval(demoTimer); demoTimer = null;
    history.length = 0; log.length = 0; lineCount = 0;
    $('btn-demo').setAttribute('aria-pressed', 'false');
    $('demo-note').hidden = true;
    drawChart(spinChart); drawChart(motorChart);
  }

  $('btn-connect').addEventListener('click', connect);
  $('btn-demo').addEventListener('click', () => (demoTimer ? (stopDemo(), updateConn()) : startDemo()));
  $('url').addEventListener('keydown', (e) => { if (e.key === 'Enter') connect(); });
  try { const saved = localStorage.getItem('letitrip-telemetry-url'); if (saved) $('url').value = saved; } catch (e) { /* ignore */ }

  // ?demo shows the simulated data right away, otherwise try the bridge
  if (new URLSearchParams(location.search).has('demo')) startDemo(); else connect();
})();
