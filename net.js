// Replaces the socket.io server of the local Bildraum (collage/server.js) with Supabase.
// It offers the same io() / on() / emit() interface and the same events, so the pages
// (index.html, raum.html, projector pages) work unchanged.
//   - items, locks, assets, saved, bg  live in Postgres tables (see supabase/schema.sql), changes arrive through Realtime
//   - live movements are sent as Realtime "broadcast" messages (not stored, every 80 ms) and written to the table every 0.7 s
//   - locks (one person per picture) are handled by the grab_item() database function
// ES5 on purpose, like the rest of the pages.
(function () {
  var cfg = window.BILDRAUM || {};
  if (!cfg.url || !cfg.key || /DEIN-PROJEKT|YOUR/i.test(cfg.url + cfg.key)) {
    document.addEventListener("DOMContentLoaded", function () {
      document.body.insertAdjacentHTML("afterbegin", "<div style='position:fixed;z-index:99;left:0;right:0;top:0;padding:14px;background:#c62828;color:#fff;font:16px sans-serif'>config.js ist noch nicht ausgefüllt (Supabase URL und Key).</div>");
    });
    return;
  }
  var sb = window.supabase.createClient(cfg.url, cfg.key);
  var LOCK_MS = 12000, PERSIST_MS = 700;
  var WORLD = { x0: -3200, y0: -1800, x1: 4800, y1: 2700 };
  var POS_FIELDS = ["x", "y", "z", "rot", "w", "yaw", "pitch", "roll"];
  var serverOffset = 0;   // server clock minus this computer's clock
  var assetExt = {};      // asset id -> file extension

  function rid() {
    var a = new Uint8Array(5); crypto.getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
  }
  var CLIENT = rid();
  function clamp(v, lo, hi) { v = Number(v); return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo; }
  function angle(v) { v = Number(v); return isFinite(v) ? ((v % 360) + 360) % 360 : 0; }
  function serverNow() { return Date.now() + serverOffset; }
  function fail(what) { return function (e) { console.error(what, e && e.message || e); }; }
  function check(r) { if (r && r.error) throw new Error(r.error.message || String(r.error)); return r; }

  var storage = cfg.url + "/storage/v1/object/public/";
  window.ASSET_URL = function (id) { return storage + "assets/" + id + "." + (assetExt[id] || "webp"); };
  window.THUMB_URL = function (id) { return storage + "thumbs/" + id + "." + (assetExt[id] || "webp"); };

  function cleanText(d) {
    var text = String(d.text == null ? "" : d.text).replace(/\r/g, "").slice(0, 400);
    if (!text.trim()) return null;
    return { text: text, color: /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : "#000000", style: ["h", "b", "i"].indexOf(d.style) > -1 ? d.style : "b" };
  }

  // ---------- one connection per board ("bild" = Bildraum, "raum" = Raum 3D) ----------
  function Sock(board) {
    this.id = CLIENT;
    this.board = board;
    this.h = {};
    this.rows = [];         // items table rows of this board: {id, z, data, locked_by, locked_at}
    this.assets = [];
    this.saved = [];
    this.bg = "white";
    this.sigItems = null;
    this.sigLocks = null;
    this.dirty = {};
    this.persistTimer = null;
    this.hadConnection = false;
    this.init();
  }
  Sock.prototype.on = function (ev, fn) { (this.h[ev] = this.h[ev] || []).push(fn); return this; };
  Sock.prototype.fire = function (ev) {
    var args = Array.prototype.slice.call(arguments, 1);
    (this.h[ev] || []).forEach(function (f) { f.apply(null, args); });
  };

  Sock.prototype.items = function () {
    return this.rows.slice().sort(function (a, b) { return a.z - b.z; }).map(function (r) { return Object.assign({ id: r.id }, r.data); });
  };
  Sock.prototype.locks = function () {
    var o = {}, now = serverNow();
    this.rows.forEach(function (r) {
      if (r.locked_by && now - Date.parse(r.locked_at) < LOCK_MS) o[r.id] = r.locked_by;
    });
    return o;
  };
  Sock.prototype.row = function (id) { return this.rows.find(function (r) { return r.id === id; }); };
  Sock.prototype.mine = function (id) { var r = this.row(id); return r && r.locked_by === CLIENT ? r : null; };

  Sock.prototype.hello = function () {
    var h = { assets: this.assets, items: this.items(), locks: this.locks(), bg: this.bg };
    if (this.board === "bild") { h.saved = this.saved; h.size = { w: 1600, h: 900 }; h.world = WORLD; }
    return h;
  };

  Sock.prototype.loadAssets = function () {
    var self = this;
    return sb.from("assets").select("*").order("created").then(check).then(function (r) {
      self.assets = r.data.map(function (a) { assetExt[a.id] = a.ext || "webp"; return { id: a.id, w: a.w, h: a.h }; });
    });
  };
  Sock.prototype.loadItems = function () {
    var self = this;
    return sb.from("items").select("*").eq("board", this.board).then(check).then(function (r) {
      var held = {};   // keep what this browser is moving right now
      self.rows.forEach(function (x) { if (x.locked_by === CLIENT) held[x.id] = x; });
      self.rows = r.data.map(function (x) { return held[x.id] && self.dirty[x.id] ? held[x.id] : x; });
    });
  };
  Sock.prototype.loadSettings = function () {
    var self = this;
    return sb.from("settings").select("*").eq("key", "bg").then(check).then(function (r) {
      self.bg = r.data[0] && r.data[0].value === "black" ? "black" : "white";
    });
  };
  Sock.prototype.loadSaved = function () {
    var self = this;
    return sb.from("saved").select("*").order("created").then(check).then(function (r) {
      self.saved = r.data.map(function (s) { return { id: s.id, name: s.name, created: Date.parse(s.created) }; });
    });
  };

  // Tell the page what changed. Positions alone are not re-sent as "items" (they arrive live as "moves").
  Sock.prototype.emitDiff = function () {
    var items = this.items();
    var sig = JSON.stringify(items.map(function (it) {
      var c = Object.assign({}, it); POS_FIELDS.forEach(function (k) { delete c[k]; }); return c;
    }));
    if (sig !== this.sigItems) { var first = this.sigItems === null; this.sigItems = sig; if (!first) this.fire("items", items); }
    var l = this.locks(), ls = JSON.stringify(l);
    if (ls !== this.sigLocks) { var firstL = this.sigLocks === null; this.sigLocks = ls; if (!firstL) this.fire("locks", l); }
  };

  Sock.prototype.init = function () {
    var self = this;
    sb.rpc("server_now").then(check).then(function (r) { serverOffset = Date.parse(r.data) - Date.now(); }).catch(function () { /* clocks assumed equal */ })
      .then(function () { return Promise.all([self.loadAssets(), self.loadItems(), self.loadSettings(), self.loadSaved()]); })
      .then(function () {
        self.fire("hello", self.hello());
        self.emitDiff();
        self.subscribe();
      })
      .catch(function (e) { console.error("Verbindung zu Supabase fehlgeschlagen", e); self.fire("disconnect"); setTimeout(function () { self.init(); }, 5000); });
    setInterval(function () { self.emitDiff(); }, 2000);   // locks run out without any database change
    window.addEventListener("beforeunload", function () {
      fetch(cfg.url + "/rest/v1/rpc/release_client", { method: "POST", keepalive: true,
        headers: { apikey: cfg.key, Authorization: "Bearer " + cfg.key, "Content-Type": "application/json" }, body: JSON.stringify({ p_client: CLIENT }) });
    });
  };

  Sock.prototype.subscribe = function () {
    var self = this, timer = {};
    function later(key, fn) { clearTimeout(timer[key]); timer[key] = setTimeout(fn, 60); }
    this.channel = sb.channel("bildraum-" + this.board, { config: { broadcast: { self: false } } })
      .on("postgres_changes", { event: "*", schema: "public", table: "items" }, function () {
        later("items", function () { self.loadItems().then(function () { self.emitDiff(); }).catch(fail("items")); });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "assets" }, function () {
        later("assets", function () { self.loadAssets().then(function () { self.fire("assets", self.assets); }).catch(fail("assets")); });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "settings" }, function () {
        later("bg", function () { self.loadSettings().then(function () { self.fire("bg", self.bg); }).catch(fail("bg")); });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "saved" }, function () {
        later("saved", function () { self.loadSaved().then(function () { self.fire("saved", self.saved); }).catch(fail("saved")); });
      })
      .on("broadcast", { event: "moves" }, function (msg) {
        var moves = msg.payload || [];
        moves.forEach(function (m) {
          var r = self.row(m.id);
          if (r) Object.keys(m).forEach(function (k) { if (k !== "id" && k !== "by") r.data[k] = m[k]; });
        });
        self.fire("moves", moves);
      })
      .subscribe(function (status) {
        if (status === "SUBSCRIBED") {
          if (self.hadConnection) {   // came back: reload everything
            Promise.all([self.loadAssets(), self.loadItems(), self.loadSettings(), self.loadSaved()]).then(function () {
              self.sigItems = self.sigLocks = null;
              self.fire("hello", self.hello());
              self.emitDiff();
            }).catch(fail("reconnect"));
          }
          self.hadConnection = true;
        } else if (status === "CLOSED" || status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          self.fire("disconnect");
        }
      });
  };

  // ---------- writing to the database ----------
  Sock.prototype.persistNow = function () {
    var self = this, ids = Object.keys(this.dirty);
    clearTimeout(this.persistTimer); this.persistTimer = null;
    this.dirty = {};
    ids.forEach(function (id) {
      var r = self.mine(id);
      if (r) sb.rpc("persist_item", { p_id: id, p_client: CLIENT, p_data: r.data }).then(check).catch(fail("persist"));
    });
  };
  Sock.prototype.queuePersist = function (id) {
    var self = this;
    this.dirty[id] = true;
    if (!this.persistTimer) this.persistTimer = setTimeout(function () { self.persistNow(); }, PERSIST_MS);
  };
  Sock.prototype.unlockMine = function (except) {
    this.rows.forEach(function (r) { if (r.locked_by === CLIENT && r.id !== except) { r.locked_by = null; r.locked_at = null; } });
  };

  var LIMIT = { bild: 80, raum: 60 };
  var ERR_FULL = { bild: "Die Leinwand ist voll", raum: "Der Raum ist voll" };

  Sock.prototype.emit = function (ev, d, ack) {
    var self = this;
    if (typeof d === "function") { ack = d; d = undefined; }
    d = d || {};
    var bild = this.board === "bild";

    if (ev === "add") {
      if (typeof ack !== "function") return;
      if (this.rows.length >= LIMIT[this.board]) return ack({ error: ERR_FULL[this.board] });
      var data;
      if (bild && d.type === "text") {
        var f = cleanText(d);
        if (!f) return ack({ error: "Kein Text" });
        data = { type: "text", text: f.text, color: f.color, style: f.style, x: clamp(d.x, WORLD.x0, WORLD.x1), y: clamp(d.y, WORLD.y0, WORLD.y1), rot: 0, w: clamp(d.size, 12, 600) };
      } else {
        var a = this.assets.find(function (x) { return x.id === d.asset; });
        if (!a) return ack({ error: "Bild gibt es nicht mehr" });
        data = bild ? { asset: a.id, x: clamp(d.x, WORLD.x0, WORLD.x1), y: clamp(d.y, WORLD.y0, WORLD.y1), rot: 0, w: 300 }
                    : { asset: a.id, x: clamp(d.x, -300, 300), y: clamp(d.y, 0, 300), z: clamp(d.z, 0, 500), yaw: 0, pitch: 0, roll: 0, w: 160 };
      }
      var id = rid(), z = this.rows.reduce(function (m, r) { return Math.max(m, r.z); }, 0) + 1;
      this.unlockMine();
      this.rows.push({ id: id, z: z, data: data, locked_by: CLIENT, locked_at: new Date(serverNow()).toISOString() });
      sb.rpc("add_item", { p_id: id, p_board: this.board, p_z: z, p_data: data, p_client: CLIENT }).then(check).catch(fail("add"));
      this.emitDiff();
      return ack({ id: id });
    }

    if (ev === "grab") {
      if (typeof ack !== "function") return;
      var r0 = this.row(d.id);
      if (!r0) return ack(false);
      var l = this.locks()[d.id];
      if (l && l !== CLIENT) return ack(false);
      sb.rpc("grab_item", { p_id: d.id, p_client: CLIENT }).then(check).then(function (res) {
        if (res.data) {
          self.unlockMine(d.id);
          var r = self.row(d.id);
          if (r) { r.locked_by = CLIENT; r.locked_at = new Date(serverNow()).toISOString(); }
          self.emitDiff();
        }
        ack(!!res.data);
      }).catch(function (e) { fail("grab")(e); ack(false); });
      return;
    }

    if (ev === "move") {
      var r = this.mine(d.id);
      if (!r) return;
      var m = { id: d.id, by: CLIENT };
      if (bild) {
        r.data.x = m.x = clamp(d.x, WORLD.x0, WORLD.x1); r.data.y = m.y = clamp(d.y, WORLD.y0, WORLD.y1);
        r.data.w = m.w = r.data.type === "text" ? clamp(d.w, 12, 600) : clamp(d.w, 60, 1600);
        r.data.rot = m.rot = clamp(d.rot, -36000, 36000) % 360;
      } else {
        r.data.x = m.x = clamp(d.x, -300, 300); r.data.y = m.y = clamp(d.y, 0, 300); r.data.z = m.z = clamp(d.z, 0, 500);
        r.data.yaw = m.yaw = angle(d.yaw); r.data.pitch = m.pitch = angle(d.pitch); r.data.roll = m.roll = angle(d.roll);
        r.data.w = m.w = clamp(d.w, 30, 500);
      }
      r.locked_at = new Date(serverNow()).toISOString();
      this.channel.send({ type: "broadcast", event: "moves", payload: [m] });
      this.queuePersist(d.id);
      return;
    }

    if (ev === "release") {
      this.persistNow();
      this.unlockMine();
      sb.rpc("release_client", { p_client: CLIENT }).then(check).catch(fail("release"));
      this.emitDiff();
      return;
    }

    if (ev === "remove") {
      if (!this.mine(d.id)) return;
      this.rows = this.rows.filter(function (x) { return x.id !== d.id; });
      sb.from("items").delete().eq("id", d.id).eq("locked_by", CLIENT).then(check).catch(fail("remove"));
      this.emitDiff();
      return;
    }

    if (ev === "layer" && bild) {   // one step past the next picture that really overlaps
      var me = this.mine(d.id);
      if (!me) return;
      var list = this.rows.slice().sort(function (a, b) { return a.z - b.z; });
      var from = list.indexOf(me), step = d.dir > 0 ? 1 : -1, to = -1;
      for (var i = from + step; i >= 0 && i < list.length; i += step) {
        var o = list[i];
        if (Math.hypot(o.data.x - me.data.x, o.data.y - me.data.y) < (o.data.w + me.data.w) / 2) { to = i; break; }
      }
      if (to < 0) return;
      var target = list[to], beyond = list[to + step];
      me.z = beyond ? (target.z + beyond.z) / 2 : target.z + step;
      sb.from("items").update({ z: me.z }).eq("id", me.id).eq("locked_by", CLIENT).then(check).catch(fail("layer"));
      this.emitDiff();
      return;
    }

    if (ev === "edit" && bild) {
      var t = this.mine(d.id), ft = t && t.data.type === "text" && cleanText(d);
      if (!ft) return;
      t.data.text = ft.text; t.data.color = ft.color; t.data.style = ft.style;
      if (d.size !== undefined) t.data.w = clamp(d.size, 12, 600);
      sb.rpc("persist_item", { p_id: t.id, p_client: CLIENT, p_data: t.data }).then(check).catch(fail("edit"));
      this.emitDiff();
      return;
    }

    if (ev === "bg") {
      this.bg = d === "black" ? "black" : "white";
      this.fire("bg", this.bg);
      sb.from("settings").upsert({ key: "bg", value: this.bg }).then(check).catch(fail("bg"));
      return;
    }
  };

  window.io = function (ns) { return new Sock(ns === "/raum3d" ? "raum" : "bild"); };

  // ---------- export, upload and cleanup (export button, library page) ----------
  function blobFromBase64(b64, type) {
    var bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: type });
  }
  window.apiExport = function (name, pngBase64) {
    var id = rid();
    return sb.storage.from("saved").upload(id + ".png", blobFromBase64(pngBase64, "image/png"), { contentType: "image/png" }).then(check)
      .then(function () { return sb.from("saved").insert({ id: id, name: String(name || "Collage").slice(0, 60) }); }).then(check);
  };

  function scaled(img, max) {
    var f = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    var c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * f)); c.height = Math.max(1, Math.round(img.naturalHeight * f));
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c;
  }
  function toBlob(canvas) {
    return new Promise(function (resolve) { canvas.toBlob(resolve, "image/webp", 0.85); });
  }
  window.BildraumAdmin = {
    // A picture from a file: 512 px and 160 px copies. Transparent PNGs are best (there is no cut-out here).
    uploadImage: function (file) {
      var url = URL.createObjectURL(file), id = rid();
      return new Promise(function (resolve, reject) {
        var img = new Image();
        img.onload = function () { resolve(img); };
        img.onerror = function () { reject(new Error("Kein Bild: " + file.name)); };
        img.src = url;
      }).then(function (img) {
        var big = scaled(img, 512), small = scaled(img, 160);
        return Promise.all([toBlob(big), toBlob(small)]).then(function (b) {
          var ext = b[0].type === "image/webp" ? "webp" : "png";
          if (ext === "png") return Promise.all([new Promise(function (res) { big.toBlob(res, "image/png"); }), new Promise(function (res) { small.toBlob(res, "image/png"); })]).then(function (p) { return { ext: ext, big: p[0], small: p[1], w: big.width, h: big.height }; });
          return { ext: ext, big: b[0], small: b[1], w: big.width, h: big.height };
        });
      }).then(function (p) {
        var opt = { contentType: p.big.type };
        return sb.storage.from("assets").upload(id + "." + p.ext, p.big, opt).then(check)
          .then(function () { return sb.storage.from("thumbs").upload(id + "." + p.ext, p.small, opt); }).then(check)
          .then(function () { return sb.from("assets").insert({ id: id, w: p.w, h: p.h, ext: p.ext }); }).then(check);
      }).then(function () { URL.revokeObjectURL(url); });
    },
    // Remove one picture (or all of them) and everything that shows it.
    deleteAsset: function (a) {
      var ext = a.ext || "webp";
      return sb.from("items").delete().eq("data->>asset", a.id).then(check)
        .then(function () { return sb.storage.from("assets").remove([a.id + "." + ext]); }).then(check)
        .then(function () { return sb.storage.from("thumbs").remove([a.id + "." + ext]); }).then(check)
        .then(function () { return sb.from("assets").delete().eq("id", a.id); }).then(check);
    },
    deleteSaved: function (s) {
      return sb.storage.from("saved").remove([s.id + ".png"]).then(check)
        .then(function () { return sb.from("saved").delete().eq("id", s.id); }).then(check);
    },
    clearBoard: function (board) { return sb.from("items").delete().eq("board", board).then(check); },
    assetsFull: function () { return sb.from("assets").select("*").order("created").then(check).then(function (r) { return r.data; }); }
  };
})();
