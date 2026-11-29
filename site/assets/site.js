(function () {
  var html = document.documentElement;
  var lang = html.lang === "it" ? "it" : "en";
  /* Remember the reader's explicit choice; on the English home, send Italian browsers to /it/ once. */
  var links = document.querySelectorAll("[data-lang-switch]");
  for (var i = 0; i < links.length; i++) {
    links[i].addEventListener("click", function (e) {
      try { localStorage.setItem("sbk-lang", e.currentTarget.getAttribute("data-lang-switch")); } catch (err) {}
    });
  }
  if (lang === "en") {
    var saved = null;
    try { saved = localStorage.getItem("sbk-lang"); } catch (err) {}
    var prefers = (navigator.languages && navigator.languages[0]) || navigator.language || "";
    if (!saved && /^it\b/i.test(prefers) && !location.hash) { location.replace("it/"); return; }
  }
  var btn = document.getElementById("copy-btn");
  var code = document.getElementById("install-cmd");
  if (!btn || !code) return;
  var label = btn.textContent;
  var text = "npx create-second-brain";
  function selectText() {
    var r = document.createRange(); r.selectNodeContents(code);
    var s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
    btn.textContent = btn.getAttribute("data-fallback") || "Press Ctrl+C";
  }
  btn.addEventListener("click", function () {
    var done = function () {
      btn.textContent = btn.getAttribute("data-done") || "Copied";
      setTimeout(function () { btn.textContent = label; }, 1800);
    };
    try { navigator.clipboard.writeText(text).then(done, selectText); } catch (e) { selectText(); }
  });
})();

/* The brain: notes as points on a slowly turning sphere. A dense linked core (cyan), people (amber), and a halo of
   loose notes not linked yet (white), like the graph view of a real vault. Hover names a note; a click flies into it
   and lights up its links. Canvas 2D, no libraries. */
(function () {
  var stage = document.querySelector("[data-brain]");
  if (!stage) return;
  var canvas = stage.querySelector("canvas");
  var ctx = canvas.getContext("2d");
  if (!ctx) return;
  var card = stage.querySelector(".brain-card");
  var hint = stage.querySelector(".brain-hint");
  var T = {};
  try { T = JSON.parse(stage.getAttribute("data-text") || "{}"); } catch (e) {}
  var hubs = T.hubs || [], people = T.people || [], kinds = T.kinds || {}, notes = T.notes || {};
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var seed = 7;
  function rnd() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }
  function gauss() { return (rnd() + rnd() + rnd() - 1.5) / 1.5; }
  function day() { var m = 1 + Math.floor(rnd() * 11), d = 1 + Math.floor(rnd() * 28); return "2026-" + (m < 10 ? "0" : "") + m + "-" + (d < 10 ? "0" : "") + d; }

  var small = Math.min(window.innerWidth, window.innerHeight) < 600;
  var CORE = small ? 230 : 380, HALO = small ? 800 : 1500, HUBS = 14;
  var nodes = [], edges = [], i, j;
  var coreKinds = ["meeting", "meeting", "meeting", "project", "decision"];
  for (i = 0; i < CORE; i++) {
    var hub = i < HUBS, person = !hub && rnd() < 0.13;
    var n = { x: gauss() * 1.25, y: gauss() * 0.95, z: gauss() * 1.05, kind: person ? "per" : "syn",
      r: hub ? 2.4 + rnd() * 1.4 : 1.0 + rnd() * 1.2, hub: hub, phase: rnd() * 6.28, links: [] };
    if (hub) { var h = hubs[i % Math.max(1, hubs.length)] || ["Note", "project"]; n.title = h[0]; n.type = h[1]; if (h[1] === "person") n.kind = "per"; }
    else if (person) { n.title = people[i % Math.max(1, people.length)] || "Person"; n.type = "person"; }
    else {
      n.type = coreKinds[Math.floor(rnd() * coreKinds.length)];
      var pool = notes[n.type] || [], name = pool.length ? pool[Math.floor(rnd() * pool.length)] : (kinds[n.type] || n.type);
      n.title = n.type === "meeting" ? day() + " - " + name : name;
    }
    nodes.push(n);
  }
  for (i = 0; i < HALO; i++) {
    var u = rnd() * 2 - 1, t = rnd() * 6.283, s = Math.sqrt(1 - u * u), rad = 0.78 + rnd() * 0.24;
    nodes.push({ x: s * Math.cos(t) * rad * 1.35, y: u * rad * 1.3, z: s * Math.sin(t) * rad * 1.35, kind: "loo",
      r: 0.45 + rnd() * 0.8, hub: false, phase: rnd() * 6.28, links: [], type: "log", title: day() });
  }
  function link(a, b) { if (a === b) return; edges.push([a, b]); nodes[a].links.push(b); nodes[b].links.push(a); }
  for (i = 0; i < CORE; i++) {
    var a = nodes[i], best = [];
    for (j = 0; j < CORE; j++) {
      if (j === i) continue;
      var b = nodes[j];
      best.push([(a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y) + (a.z - b.z) * (a.z - b.z), j]);
    }
    best.sort(function (p, q) { return p[0] - q[0]; });
    var k = 3 + Math.floor(rnd() * 3);
    for (j = 0; j < k; j++) if (best[j][1] > i) link(i, best[j][1]);
    if (rnd() < 0.5) link(i, Math.floor(rnd() * HUBS));
    if (rnd() < 0.25) link(i, Math.floor(rnd() * CORE));
  }

  var COLORS = { syn: [255, 216, 74], per: [240, 132, 76], loo: [245, 239, 228] };
  var sprites = {};
  Object.keys(COLORS).forEach(function (key) {
    var c = document.createElement("canvas"); c.width = c.height = 64;
    var g = c.getContext("2d"), col = COLORS[key];
    var grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.12, "rgba(" + col + ",1)");
    grad.addColorStop(0.35, "rgba(" + col + ",0.35)");
    grad.addColorStop(1, "rgba(" + col + ",0)");
    g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
    sprites[key] = c;
  });

  var W = 0, H = 0, dpr = 1;
  function resize() {
    var rect = stage.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = rect.width; H = rect.height;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  var rotY = 0.6, rotX = -0.18, velY = 0.0016, dragging = false, moved = 0, lastX = 0, lastY = 0;
  var hover = -1, selected = -1, zoom = 1, zoomTarget = 1, fx = 0, fy = 0;
  var proj = new Float32Array(nodes.length * 3);
  var neighbour = new Uint8Array(nodes.length);

  function project() {
    var cy = Math.cos(rotY), sy = Math.sin(rotY), cx = Math.cos(rotX), sx = Math.sin(rotX);
    var scale = Math.min(W, H) * 0.36, cam = 3.2;
    for (var n = 0; n < nodes.length; n++) {
      var p = nodes[n];
      var x1 = p.x * cy + p.z * sy, z1 = -p.x * sy + p.z * cy;
      var y2 = p.y * cx - z1 * sx, z2 = p.y * sx + z1 * cx;
      var f = cam / (cam - z2);
      proj[n * 3] = x1 * scale * f; proj[n * 3 + 1] = y2 * scale * f; proj[n * 3 + 2] = z2;
    }
    // The camera eases toward the selected note and keeps it centred while the brain turns.
    var tx = selected >= 0 ? proj[selected * 3] : 0, ty = selected >= 0 ? proj[selected * 3 + 1] : 0;
    var ease = reduce ? 1 : 0.08;
    fx += (tx - fx) * ease; fy += (ty - fy) * ease; zoom += (zoomTarget - zoom) * ease;
    var ox = W / 2, oy = H / 2;
    for (var m = 0; m < nodes.length; m++) {
      proj[m * 3] = ox + (proj[m * 3] - fx) * zoom; proj[m * 3 + 1] = oy + (proj[m * 3 + 1] - fy) * zoom;
    }
  }

  function tag(text, x, y, strong) {
    var w = ctx.measureText(text).width;
    ctx.fillStyle = strong ? "rgba(29,26,22,0.88)" : "rgba(29,26,22,0.62)";
    ctx.fillRect(x - 4, y - 9, w + 8, 18);
    ctx.fillStyle = strong ? "#fffdf8" : "#e6dccb"; ctx.fillText(text, x, y);
  }

  function frame(t) {
    project();
    ctx.clearRect(0, 0, W, H);
    var focus = selected >= 0, zr = Math.sqrt(zoom);

    ctx.lineWidth = 0.6;
    for (var pass = 0; pass < 2; pass++) {
      ctx.beginPath();
      for (var e = 0; e < edges.length; e++) {
        var A = edges[e][0], B = edges[e][1];
        if (focus && (A === selected || B === selected)) continue;
        if ((proj[A * 3 + 2] + proj[B * 3 + 2] > 0) !== (pass === 1)) continue;
        ctx.moveTo(proj[A * 3], proj[A * 3 + 1]); ctx.lineTo(proj[B * 3], proj[B * 3 + 1]);
      }
      var al = (pass ? 0.26 : 0.09) * (focus ? 0.35 : 1);
      ctx.strokeStyle = "rgba(255,216,74," + al + ")";
      ctx.stroke();
    }
    if (focus) {
      // The selected note's own links, bright and slightly curved, like fibres.
      ctx.lineWidth = 1.3; ctx.strokeStyle = "rgba(255,226,120,0.8)";
      ctx.beginPath();
      var sx0 = proj[selected * 3], sy0 = proj[selected * 3 + 1];
      var L = nodes[selected].links;
      for (var q = 0; q < L.length; q++) {
        var bx = proj[L[q] * 3], by = proj[L[q] * 3 + 1];
        var mx = (sx0 + bx) / 2 + (by - sy0) * 0.08, my = (sy0 + by) / 2 - (bx - sx0) * 0.08;
        ctx.moveTo(sx0, sy0); ctx.quadraticCurveTo(mx, my, bx, by);
      }
      ctx.stroke();
    }

    if (!reduce) {
      var pulse = (t / 2400) % 1;
      ctx.fillStyle = "rgba(255,240,190,0.9)";
      for (var s2 = 0; s2 < edges.length; s2 += 23) {
        var a2 = edges[s2][0], b2 = edges[s2][1], pq = (pulse + (s2 % 7) / 7) % 1;
        ctx.fillRect(proj[a2 * 3] + (proj[b2 * 3] - proj[a2 * 3]) * pq - 0.9, proj[a2 * 3 + 1] + (proj[b2 * 3 + 1] - proj[a2 * 3 + 1]) * pq - 0.9, 1.8, 1.8);
      }
    }

    for (var m = 0; m < nodes.length; m++) {
      var nd = nodes[m], x = proj[m * 3], y = proj[m * 3 + 1];
      if (x < -40 || y < -40 || x > W + 40 || y > H + 40) continue;
      var depth = (proj[m * 3 + 2] + 1.4) / 2.8;
      var tw = reduce ? 1 : 0.8 + 0.2 * Math.sin(t / 900 + nd.phase);
      var size = nd.r * (0.6 + depth * 0.9) * (nd.kind === "loo" ? 5 : 9) * tw * zr;
      var alpha = Math.max(0.12, Math.min(1, 0.25 + depth * 0.85));
      if (focus) {
        if (m === selected) { size *= 2.2; alpha = 1; }
        else if (neighbour[m]) { size *= 1.3; alpha = Math.max(alpha, 0.9); }
        else alpha *= 0.35;
      }
      if (m === hover) size *= 1.6;
      ctx.globalAlpha = alpha;
      ctx.drawImage(sprites[nd.kind], x - size / 2, y - size / 2, size, size);
    }
    ctx.globalAlpha = 1;

    ctx.font = "500 11px 'JetBrains Mono', ui-monospace, monospace";
    ctx.textBaseline = "middle";
    if (focus) {
      var NL = nodes[selected].links;
      for (var r = 0; r < NL.length; r++) {
        var o = NL[r];
        if (r < 12 || nodes[o].hub) tag(nodes[o].title, proj[o * 3] + 9, proj[o * 3 + 1], false);
      }
    } else {
      for (var hb = 0; hb < HUBS; hb++) {
        var lz = proj[hb * 3 + 2];
        if (lz < 0.2) continue;
        ctx.globalAlpha = Math.min(1, (lz - 0.2) * 3);
        tag(nodes[hb].title, proj[hb * 3] + 9, proj[hb * 3 + 1], false);
      }
      ctx.globalAlpha = 1;
    }
    if (hover >= 0 && hover !== selected) tag(nodes[hover].title, proj[hover * 3] + 10, proj[hover * 3 + 1] - 14, true);
  }

  function pick(px, py) {
    var best = -1, bd = 16 * 16;
    for (var n = 0; n < nodes.length; n++) {
      if (nodes[n].kind === "loo" && proj[n * 3 + 2] < 0) continue;
      var dx = proj[n * 3] - px, dy = proj[n * 3 + 1] - py, d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }

  function select(n) {
    selected = n;
    neighbour.fill(0);
    if (n < 0) { zoomTarget = 1; if (card) card.hidden = true; if (hint) hint.hidden = false; return; }
    for (var q = 0; q < nodes[n].links.length; q++) neighbour[nodes[n].links[q]] = 1;
    zoomTarget = 2.8;
    if (card) {
      card.querySelector("b").textContent = nodes[n].title;
      var c = nodes[n].links.length;
      card.querySelector("span").textContent = (kinds[nodes[n].type] || nodes[n].type) + " · " +
        (c === 0 ? (T.nolinks || "no links yet") : c + " " + (c === 1 ? (T.link || "link") : (T.links || "links")));
      card.hidden = false;
    }
    if (hint) hint.hidden = true;
    if (!running) frame(0);
  }

  var running = false, visible = false, last = 0;
  function loop(t) {
    if (!running) return;
    var dt = last ? Math.min(t - last, 50) : 16; last = t;
    var target = selected >= 0 ? 0.0006 : 0.0016;
    if (!dragging) { rotY += velY * dt / 16; velY += (target - velY) * 0.02; }
    frame(t);
    requestAnimationFrame(loop);
  }
  function start() { if (running || reduce) return; running = true; last = 0; requestAnimationFrame(loop); }
  function stop() { running = false; }

  resize(); frame(0);
  window.addEventListener("resize", function () { resize(); if (!running) frame(0); });
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (es) { visible = es[0].isIntersecting; if (visible) start(); else stop(); }).observe(stage);
  } else { visible = true; start(); }
  document.addEventListener("visibilitychange", function () { if (document.hidden) stop(); else if (visible) start(); });

  function local(ev) { var r = stage.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; }
  stage.addEventListener("pointerdown", function (ev) {
    if (card && card.contains(ev.target)) return;
    dragging = true; moved = 0; lastX = ev.clientX; lastY = ev.clientY;
    try { stage.setPointerCapture(ev.pointerId); } catch (e) {}
  });
  stage.addEventListener("pointermove", function (ev) {
    if (dragging) {
      var dx = ev.clientX - lastX, dy = ev.clientY - lastY; lastX = ev.clientX; lastY = ev.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      rotY += dx * 0.006; velY = dx * 0.0004; rotX = Math.max(-0.9, Math.min(0.9, rotX + dy * 0.004));
    } else if (ev.pointerType === "mouse") {
      var p = local(ev); hover = pick(p[0], p[1]);
      stage.style.cursor = hover >= 0 ? "pointer" : "";
    }
    if (!running) frame(0);
  });
  stage.addEventListener("pointerleave", function () { hover = -1; if (!running) frame(0); });
  stage.addEventListener("pointerup", function (ev) {
    if (!dragging) return;
    dragging = false;
    if (moved < 6) { var p = local(ev), n = pick(p[0], p[1]); select(n === selected ? -1 : n); }
  });
  stage.addEventListener("pointercancel", function () { dragging = false; });
  if (card) card.querySelector("button").addEventListener("click", function () { select(-1); });
  document.addEventListener("keydown", function (ev) { if (ev.key === "Escape" && selected >= 0) select(-1); });
})();

/* The hero sheet: the vault drawn in pen, nodes as small rings, the main notes filled in orange. Turns slowly. */
(function () {
  var cv = document.querySelector("[data-sketch]");
  if (!cv) return;
  var ctx = cv.getContext("2d");
  if (!ctx) return;
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var seed = 11;
  function r() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }
  var P = [], E = [], i, j, small = window.innerWidth < 600, N = small ? 110 : 160;
  for (i = 0; i < N; i++) {
    var u = r() * 2 - 1, t = r() * Math.PI * 2, rad = Math.pow(r(), 0.6) * 0.8, q = Math.sqrt(1 - u * u);
    P.push({ x: q * Math.cos(t) * rad, y: u * rad * 0.85, z: q * Math.sin(t) * rad, hub: i < 10 });
  }
  for (i = 0; i < N; i++) {
    var k = Math.floor(r() * 3) + (P[i].hub ? 6 : 0);
    for (j = 0; j < k; j++) {
      var o = Math.floor(r() * N), a = P[i], b = P[o];
      if (P[i].hub || Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 0.63) E.push([i, o]);
    }
  }
  var W = 0, H = 0, dpr = 1, ang = 0.6, visible = true;
  function size() { dpr = Math.min(2, window.devicePixelRatio || 1); W = cv.clientWidth; H = cv.clientHeight; cv.width = W * dpr; cv.height = H * dpr; }
  size(); window.addEventListener("resize", size);
  if ("IntersectionObserver" in window) new IntersectionObserver(function (e) { visible = e[0].isIntersecting; }).observe(cv);
  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    var R = Math.min(W, H) * 0.46, cx = W / 2, cy = H / 2, ca = Math.cos(ang), sa = Math.sin(ang), pr = [];
    for (var i = 0; i < N; i++) { var p = P[i], x = p.x * ca - p.z * sa, z = p.x * sa + p.z * ca, f = 2.4 / (2.4 + z); pr.push([cx + x * R * f, cy + p.y * R * f, f]); }
    ctx.lineWidth = 0.8; ctx.strokeStyle = "rgba(29,26,22,0.28)"; ctx.beginPath();
    for (i = 0; i < E.length; i++) { var a = pr[E[i][0]], b = pr[E[i][1]]; ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
    ctx.stroke();
    for (i = 0; i < N; i++) {
      var s = pr[i];
      ctx.beginPath(); ctx.arc(s[0], s[1], (P[i].hub ? 5.5 : 2.4) * s[2], 0, 6.283);
      if (P[i].hub) { ctx.fillStyle = "#c2410c"; ctx.fill(); }
      else { ctx.fillStyle = "#fffdf8"; ctx.fill(); ctx.lineWidth = 1; ctx.strokeStyle = "#1d1a16"; ctx.stroke(); }
    }
  }
  function frame() { if (visible && W > 0) { draw(); ang += 0.0018; } requestAnimationFrame(frame); }
  if (reduce) { draw(); window.addEventListener("resize", draw); } else requestAnimationFrame(frame);
})();

/* The demo video: chapters jump to their time once the video is on the page; until then they are a plain list. */
(function () {
  var box = document.querySelector("[data-demo]");
  if (!box) return;
  var video = box.querySelector("video");
  var buttons = box.querySelectorAll(".chapters button");
  if (!video) return;
  function mark() {
    var now = video.currentTime, cur = null;
    for (var i = 0; i < buttons.length; i++) if (Number(buttons[i].getAttribute("data-t")) <= now + 0.25) cur = buttons[i];
    for (i = 0; i < buttons.length; i++) buttons[i].setAttribute("aria-current", buttons[i] === cur ? "true" : "false");
  }
  for (var i = 0; i < buttons.length; i++) {
    buttons[i].disabled = false;
    buttons[i].addEventListener("click", function (e) {
      video.currentTime = Number(e.currentTarget.getAttribute("data-t")) || 0;
      var p = video.play(); if (p && p.catch) p.catch(function () {});
    });
  }
  video.addEventListener("timeupdate", mark);
})();
