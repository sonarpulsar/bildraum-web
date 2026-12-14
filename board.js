// Draws the shared canvas (used by the tablet, projector and operator pages).
// Items are positioned with CSS transforms only; the tablets are slow with anything else.
// Image addresses: net.js points them at Supabase Storage.
function assetUrl(id) { return window.ASSET_URL ? window.ASSET_URL(id) : "/assets/" + id + ".webp"; }
function thumbUrl(id) { return window.THUMB_URL ? window.THUMB_URL(id) : "/thumbs/" + id + ".webp"; }
var BASE = 300;   // item size (longest side, canvas units) at scale 1
var TB = 100;     // text nodes are laid out at this font size (canvas units); item.w is the real font size
var TEXT_STYLES = {   // the three text styles
  h: { name: "Überschrift", css: "font-weight:700;font-style:normal;font-family:Arial,Helvetica,sans-serif", font: "bold {s}px Arial, Helvetica, sans-serif" },
  b: { name: "Text", css: "font-weight:400;font-style:normal;font-family:Arial,Helvetica,sans-serif", font: "{s}px Arial, Helvetica, sans-serif" },
  i: { name: "Kursiv", css: "font-weight:400;font-style:italic;font-family:Georgia,'Times New Roman',serif", font: "italic {s}px Georgia, 'Times New Roman', serif" }
};

(function () {
  var st = document.createElement("style");
  st.textContent = ".item.text { white-space: pre; text-align: center; line-height: 1.2; padding: 0.1em 0.25em; transform-origin: 0 0; }";
  document.head.appendChild(st);
})();

function Board(el) {
  this.el = el;
  this.size = { w: 1600, h: 900 };
  this.assets = {};     // id -> {id, w, h}
  this.items = [];      // bottom to top
  this.nodes = {};      // item id -> <img>
  this.k = 1;           // screen pixels per canvas unit
  this.bg = "white";
}
Board.prototype.setBg = function (v) {
  this.bg = v === "black" ? "black" : "white";
  this.el.style.background = this.bg === "black" ? "#000" : "#fff";
};
Board.prototype.setAssets = function (list) {
  var map = {};
  list.forEach(function (a) { map[a.id] = a; });
  this.assets = map;
};
// Largest 16:9 area that fits into the given box.
Board.prototype.fit = function (maxW, maxH) {
  this.k = Math.min(maxW / this.size.w, maxH / this.size.h);
  this.el.style.width = this.size.w * this.k + "px";
  this.el.style.height = this.size.h * this.k + "px";
  this.draw();
};
// Size of an item at scale 1, in canvas units.
Board.prototype.baseSize = function (item) {
  if (item.type === "text") {
    var t = this.nodes[item.id];
    if (!t) return { w: 100, h: 40 };
    if (t._bk !== this.k + t._sig) { t._bk = this.k + t._sig; t._bw = t.offsetWidth; t._bh = t.offsetHeight; }
    return { w: t._bw / this.k * BASE / TB, h: t._bh / this.k * BASE / TB };
  }
  var a = this.assets[item.asset] || { w: 1, h: 1 };
  var f = BASE / Math.max(a.w, a.h);
  return { w: a.w * f, h: a.h * f };
};
Board.prototype.place = function (item) {
  var n = this.nodes[item.id];
  if (!n) return;
  if (item.type === "text") {
    if (n._k !== this.k) { n.style.fontSize = TB * this.k + "px"; n._k = this.k; }
    n.style.transform = "translate(" + item.x * this.k + "px," + item.y * this.k + "px) rotate(" + item.rot + "deg) scale(" + (item.w / TB) + ") translate(-50%,-50%)";
    return;
  }
  var b = this.baseSize(item), w = b.w * this.k, h = b.h * this.k;
  if (n._w !== w) { n.style.width = w + "px"; n.style.height = h + "px"; n._w = w; }
  n.style.transform = "translate(" + (item.x * this.k - w / 2) + "px," + (item.y * this.k - h / 2) + "px) rotate(" + item.rot + "deg) scale(" + (item.w / BASE) + ")";
};
Board.prototype.draw = function () {
  var self = this, seen = {};
  this.items.forEach(function (item, z) {
    var n = self.nodes[item.id];
    if (!n) {
      n = self.nodes[item.id] = document.createElement(item.type === "text" ? "div" : "img");
      n.className = item.type === "text" ? "item text" : "item";
      n.draggable = false;
      n.crossOrigin = "anonymous";
      if (item.type !== "text") n.src = assetUrl(item.asset);
      self.el.appendChild(n);
    }
    if (item.type === "text") {
      var sig = item.style + item.color + item.text;
      if (n._sig !== sig) {
        n._sig = sig;
        n.textContent = item.text;
        n.style.cssText = (TEXT_STYLES[item.style] || TEXT_STYLES.b).css + ";color:" + item.color;
        n._k = null;
      }
    }
    n.style.zIndex = z + 1;
    seen[item.id] = true;
    self.place(item);
  });
  Object.keys(this.nodes).forEach(function (id) {
    if (!seen[id]) { self.nodes[id].remove(); delete self.nodes[id]; }
  });
};
Board.prototype.find = function (id) {
  return this.items.find(function (i) { return i.id === id; });
};
Board.prototype.applyMoves = function (moves, ownId) {
  var self = this;
  moves.forEach(function (m) {
    if (m.by === ownId) return;
    var it = self.find(m.id);
    if (!it) return;
    it.x = m.x; it.y = m.y; it.w = m.w; it.rot = m.rot;
    self.place(it);
  });
};
// The frame (1600x900) as a PNG, rendered in the browser. Resolves to base64 without the data: prefix.
Board.prototype.renderPng = function (width) {
  var self = this, c = document.createElement("canvas");
  c.width = width; c.height = Math.round(width * this.size.h / this.size.w);
  var g = c.getContext("2d"), k = c.width / this.size.w;
  g.fillStyle = this.bg === "black" ? "#000" : "#fff";
  g.fillRect(0, 0, c.width, c.height);
  var items = this.items.map(function (i) { return Object.assign({}, i); });
  return Promise.all(items.map(function (it) {
    if (it.type === "text") return null;
    return new Promise(function (resolve) {
      var img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = assetUrl(it.asset);
    });
  })).then(function (images) {
    items.forEach(function (it, n) {
      g.save();
      g.translate(it.x * k, it.y * k);
      g.rotate(it.rot * Math.PI / 180);
      if (it.type === "text") {
        var sz = it.w * k, lines = String(it.text).split("\n");
        g.font = (TEXT_STYLES[it.style] || TEXT_STYLES.b).font.replace("{s}", sz);
        g.fillStyle = it.color; g.textAlign = "center"; g.textBaseline = "middle";
        lines.forEach(function (l, i) { g.fillText(l, 0, (i - (lines.length - 1) / 2) * 1.2 * sz); });
      } else if (images[n]) {
        var b = self.baseSize(it), f = it.w / BASE * k;
        g.drawImage(images[n], -b.w * f / 2, -b.h * f / 2, b.w * f, b.h * f);
      }
      g.restore();
    });
    return c.toDataURL("image/png").split(",")[1];
  });
};
// Read-only live view (projector, operator preview).
function followBoard(socket, board, resize) {
  socket.on("bg", function (v) { board.setBg(v); });
  socket.on("hello", function (s) { board.setBg(s.bg); board.size = s.size; board.setAssets(s.assets); board.items = s.items; resize(); });
  socket.on("assets", function (a) { board.setAssets(a); });
  socket.on("items", function (items) { board.items = items; board.draw(); });
  socket.on("moves", function (m) { board.applyMoves(m); });
  window.addEventListener("resize", resize);
}
