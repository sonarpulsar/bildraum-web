// Image addresses: net.js points them at Supabase Storage.
function assetUrl(id) { return window.ASSET_URL ? window.ASSET_URL(id) : "/assets/" + id + ".webp"; }
function thumbUrl(id) { return window.THUMB_URL ? window.THUMB_URL(id) : "/thumbs/" + id + ".webp"; }
// 3D room: fixed camera, flat pictures that can be turned in space (e.g. a blackboard on a wall).
// Every picture is one <img> with a CSS matrix3d that is computed here, so the browser only has to
// move flat layers (fast on the tablets). Draw order is by distance from the camera.
//
// World: x = left/right (0 in the middle), y = up (0 = floor), z = depth (0 = open front, D = back wall).
// Units are centimetres. The numbers below must match server.js.

var R = { W: 600, H: 300, D: 500, camY: 170, camZ: 450, f: 1100, cx: 800, cy: 450 };   // canvas 1600 x 900
var ELEM = 320;   // longest side of a picture element in CSS px (the transform scales it)

function mul3(A, B) {
  var C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (var i = 0; i < 3; i++) for (var j = 0; j < 3; j++) for (var k = 0; k < 3; k++) C[i][j] += A[i][k] * B[k][j];
  return C;
}
// yaw around the vertical axis, then pitch, then roll in the picture's own plane (degrees)
function rot3(yaw, pitch, roll) {
  var d = Math.PI / 180, cy = Math.cos(yaw * d), sy = Math.sin(yaw * d), cp = Math.cos(pitch * d), sp = Math.sin(pitch * d), cr = Math.cos(roll * d), sr = Math.sin(roll * d);
  var Y = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], X = [[1, 0, 0], [0, cp, -sp], [0, sp, cp]], Z = [[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]];
  return mul3(Y, mul3(X, Z));
}
function proj(X, Y, Z) {   // world -> canvas units; third value is the distance from the camera
  var zc = Math.max(Z + R.camZ, 60);
  return [R.cx + R.f * X / zc, R.cy - R.f * (Y - R.camY) / zc, zc];
}
function planeSize(it, a) {   // size of the picture in the room; "w" is its longest side
  var m = Math.max(a.w, a.h);
  return { w: a.w / m * it.w, h: a.h / m * it.w };
}
// The four corners on the canvas: top left, top right, bottom right, bottom left.
function quadOf(it, a) {
  var s = planeSize(it, a), M = rot3(it.yaw || 0, it.pitch || 0, it.roll || 0);
  return [[-s.w / 2, s.h / 2], [s.w / 2, s.h / 2], [s.w / 2, -s.h / 2], [-s.w / 2, -s.h / 2]].map(function (p) {
    return proj(it.x + M[0][0] * p[0] + M[0][1] * p[1], it.y + M[1][0] * p[0] + M[1][1] * p[1], it.z + M[2][0] * p[0] + M[2][1] * p[1]);
  });
}
// Unit square -> quad (perspective), after Heckbert: X = (a u + c v + e) / (g u + h v + 1), Y = (b u + d v + f) / (...)
function homography(q) {
  var x0 = q[0][0], y0 = q[0][1], x1 = q[1][0], y1 = q[1][1], x2 = q[2][0], y2 = q[2][1], x3 = q[3][0], y3 = q[3][1];
  var sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  if (Math.abs(sx) < 1e-9 && Math.abs(sy) < 1e-9) return { a: x1 - x0, b: y1 - y0, c: x3 - x0, d: y3 - y0, e: x0, f: y0, g: 0, h: 0 };
  var dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, det = dx1 * dy2 - dx2 * dy1;
  var g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det;
  return { a: x1 - x0 + g * x1, b: y1 - y0 + g * y1, c: x3 - x0 + h * x3, d: y3 - y0 + h * y3, e: x0, f: y0, g: g, h: h };
}
// Which spot of the picture (0..1, 0..1) is at this canvas point? null if the corners are degenerate.
function unitAt(H, sx, sy) {
  var A = [[H.a, H.c, H.e], [H.b, H.d, H.f], [H.g, H.h, 1]];
  var c00 = A[1][1] * A[2][2] - A[1][2] * A[2][1], c01 = A[1][2] * A[2][0] - A[1][0] * A[2][2], c02 = A[1][0] * A[2][1] - A[1][1] * A[2][0];
  var det = A[0][0] * c00 + A[0][1] * c01 + A[0][2] * c02;
  if (Math.abs(det) < 1e-12) return null;
  var i00 = c00, i01 = A[0][2] * A[2][1] - A[0][1] * A[2][2], i02 = A[0][1] * A[1][2] - A[0][2] * A[1][1];
  var i10 = c01, i11 = A[0][0] * A[2][2] - A[0][2] * A[2][0], i12 = A[0][2] * A[1][0] - A[0][0] * A[1][2];
  var i20 = c02, i21 = A[0][1] * A[2][0] - A[0][0] * A[2][1], i22 = A[0][0] * A[1][1] - A[0][1] * A[1][0];
  var u = i00 * sx + i01 * sy + i02, v = i10 * sx + i11 * sy + i12, w = i20 * sx + i21 * sy + i22;
  return w === 0 ? null : [u / w, v / w];
}
// Where does the floor lie under this canvas point? (clamped near the horizon)
function floorAt(sx, sy) {
  var zc = R.camY * R.f / Math.max(sy - R.cy, 8);
  return { x: (sx - R.cx) * zc / R.f, z: zc - R.camZ };
}
function clampv(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

// ---------- drawing ----------
function Room(el) {
  this.el = el;
  this.assets = {};   // id -> {id, w, h}
  this.items = [];
  this.nodes = {};
  this.k = 1;
  this.bg = "white";
  this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  this.svg.setAttribute("viewBox", "0 0 1600 900");
  this.svg.style.cssText = "position:absolute;left:0;top:0;width:100%;height:100%;z-index:0;pointer-events:none";
  el.appendChild(this.svg);
  this.lines();
}
Room.prototype.setAssets = function (list) {
  var map = {};
  list.forEach(function (a) { map[a.id] = a; });
  this.assets = map;
};
Room.prototype.setBg = function (v) {
  this.bg = v === "black" ? "black" : "white";
  this.el.style.background = this.bg === "black" ? "#000" : "#fff";
  this.lines();
};
// The room as lines: front frame, back wall, the four edges between them and the floor grid.
Room.prototype.lines = function () {
  var dark = this.bg === "white", edge = dark ? "#333" : "#ddd", grid = dark ? "#bbb" : "#555", out = "";
  function line(a, b, color, w) {
    out += '<line x1="' + a[0].toFixed(1) + '" y1="' + a[1].toFixed(1) + '" x2="' + b[0].toFixed(1) + '" y2="' + b[1].toFixed(1) + '" stroke="' + color + '" stroke-width="' + w + '" stroke-linecap="round"/>';
  }
  var hw = R.W / 2, i;
  for (i = -hw + 100; i < hw; i += 100) line(proj(i, 0, 0), proj(i, 0, R.D), grid, 2);
  for (i = 100; i < R.D; i += 100) line(proj(-hw, 0, i), proj(hw, 0, i), grid, 2);
  [0, R.D].forEach(function (z) {
    var c = [proj(-hw, R.H, z), proj(hw, R.H, z), proj(hw, 0, z), proj(-hw, 0, z)];
    for (var n = 0; n < 4; n++) line(c[n], c[(n + 1) % 4], edge, 4);
  });
  [[-hw, R.H], [hw, R.H], [hw, 0], [-hw, 0]].forEach(function (p) { line(proj(p[0], p[1], 0), proj(p[0], p[1], R.D), edge, 4); });
  this.svg.innerHTML = out;
};
Room.prototype.fit = function (maxW, maxH) {
  this.k = Math.min(maxW / 1600, maxH / 900);
  this.el.style.width = 1600 * this.k + "px";
  this.el.style.height = 900 * this.k + "px";
  this.draw();
};
Room.prototype.find = function (id) {
  return this.items.find(function (i) { return i.id === id; });
};
Room.prototype.place = function (it, noSort) {
  var n = this.nodes[it.id], a = this.assets[it.asset];
  if (!n || !a) return;
  var m = ELEM / Math.max(a.w, a.h), ew = a.w * m, eh = a.h * m;
  if (n._ew !== ew) { n.style.width = ew + "px"; n.style.height = eh + "px"; n._ew = ew; }
  var q = quadOf(it, a), H = homography(q), k = this.k;
  n.style.transform = "matrix3d(" + [H.a * k / ew, H.b * k / ew, 0, H.g / ew, H.c * k / eh, H.d * k / eh, 0, H.h / eh, 0, 0, 1, 0, H.e * k, H.f * k, 0, 1].join(",") + ")";
  it._depth = (q[0][2] + q[1][2] + q[2][2] + q[3][2]) / 4;
  if (!noSort) this.order();
};
// Farther pictures are drawn first.
Room.prototype.order = function () {
  var nodes = this.nodes;
  this.items.slice().sort(function (a, b) { return (b._depth || 0) - (a._depth || 0); }).forEach(function (it, rank) {
    if (nodes[it.id]) nodes[it.id].style.zIndex = rank + 1;
  });
};
Room.prototype.draw = function () {
  var self = this, seen = {};
  this.items.forEach(function (it) {
    var n = self.nodes[it.id];
    if (!n) {
      n = self.nodes[it.id] = document.createElement("img");
      n.className = "item";
      n.draggable = false;
      n.crossOrigin = "anonymous";
      n.src = assetUrl(it.asset);
      self.el.appendChild(n);
    }
    seen[it.id] = true;
    self.place(it, true);
  });
  Object.keys(this.nodes).forEach(function (id) {
    if (!seen[id]) { self.nodes[id].remove(); delete self.nodes[id]; }
  });
  this.order();
};
Room.prototype.applyMoves = function (moves, ownId) {
  var self = this;
  moves.forEach(function (m) {
    if (m.by === ownId) return;
    var it = self.find(m.id);
    if (!it) return;
    ["x", "y", "z", "yaw", "pitch", "roll", "w"].forEach(function (f) { it[f] = m[f]; });
    self.place(it, true);
  });
  this.order();
};
// Read-only live view (projector, operator preview).
function followRoom(socket, room, resize) {
  socket.on("hello", function (s) { room.setBg(s.bg); room.setAssets(s.assets); room.items = s.items; resize(); });
  socket.on("bg", function (v) { room.setBg(v); });
  socket.on("assets", function (a) { room.setAssets(a); });
  socket.on("items", function (items) { room.items = items; room.draw(); });
  socket.on("moves", function (m) { room.applyMoves(m); });
  window.addEventListener("resize", resize);
}

// Draws one picture into a 2D canvas context with the perspective of its four corners (for saved images).
function drawWarped(ctx, img, q, k) {
  var H = homography(q), N = 14;
  function at(u, v) {
    var w = H.g * u + H.h * v + 1;
    return [(H.a * u + H.c * v + H.e) / w * k, (H.b * u + H.d * v + H.f) / w * k];
  }
  function tri(s0, s1, s2, d0, d1, d2) {   // affine map of one triangle of the picture
    var det = (s1[0] - s0[0]) * (s2[1] - s0[1]) - (s2[0] - s0[0]) * (s1[1] - s0[1]);
    if (!det) return;
    var a = ((d1[0] - d0[0]) * (s2[1] - s0[1]) - (d2[0] - d0[0]) * (s1[1] - s0[1])) / det;
    var c = ((d2[0] - d0[0]) * (s1[0] - s0[0]) - (d1[0] - d0[0]) * (s2[0] - s0[0])) / det;
    var b = ((d1[1] - d0[1]) * (s2[1] - s0[1]) - (d2[1] - d0[1]) * (s1[1] - s0[1])) / det;
    var d = ((d2[1] - d0[1]) * (s1[0] - s0[0]) - (d1[1] - d0[1]) * (s2[0] - s0[0])) / det;
    ctx.save();
    ctx.beginPath();
    var cx = (d0[0] + d1[0] + d2[0]) / 3, cy = (d0[1] + d1[1] + d2[1]) / 3;
    [d0, d1, d2].forEach(function (p, i) {   // grown by half a pixel so no seams show
      var dx = p[0] - cx, dy = p[1] - cy, l = Math.hypot(dx, dy) || 1, x = p[0] + dx / l * 0.6, y = p[1] + dy / l * 0.6;
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    });
    ctx.closePath();
    ctx.clip();
    ctx.setTransform(a, b, c, d, d0[0] - a * s0[0] - c * s0[1], d0[1] - b * s0[0] - d * s0[1]);
    ctx.drawImage(img, 0, 0);
    ctx.restore();
  }
  var W = img.naturalWidth, Hh = img.naturalHeight;
  for (var i = 0; i < N; i++) for (var j = 0; j < N; j++) {
    var u0 = i / N, u1 = (i + 1) / N, v0 = j / N, v1 = (j + 1) / N;
    var p00 = at(u0, v0), p10 = at(u1, v0), p11 = at(u1, v1), p01 = at(u0, v1);
    tri([u0 * W, v0 * Hh], [u1 * W, v0 * Hh], [u1 * W, v1 * Hh], p00, p10, p11);
    tri([u0 * W, v0 * Hh], [u1 * W, v1 * Hh], [u0 * W, v1 * Hh], p00, p11, p01);
  }
}
