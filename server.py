#!/usr/bin/env python3
"""Proximity chat: tiny signaling + presence server (Python stdlib only).

Audio, video and positions flow peer-to-peer over WebRTC. This server only:
  - generates the room layout (side rooms with doors, random furniture)
  - tracks who is in the space and which doors are open
  - relays WebRTC setup messages, nudges, reactions and knocks (long-poll)

Run:  python3 server.py   then open http://localhost:3000 in two or more tabs.
"""
import json
import os
import random
import threading
import time
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PORT = int(os.environ.get("PORT", 3000))
PUBLIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public")
STALE_AFTER = 30  # seconds without a poll before a peer is dropped

# ---------------------------------------------------------------- world layout
W, H = 2400, 1600
ROOM_H = 460
WALL = 16
DOOR = 120
ROOM_NAMES = ["The Library", "Fireside Den", "Greenhouse", "Jazz Lounge", "Game Room", "Tea Room",
              "Map Room", "Record Shop", "Observatory", "Workshop", "Studio", "Wine Cellar"]
FLOORS = ["#e6efe8", "#f3e7d9", "#ebe5f1", "#e3edf0", "#f5edd6", "#f0e1dc", "#e9ecdf"]
WOODS = ["#b98b5e", "#a0764f", "#c49a6c", "#8c6845"]
FABRICS = ["#369693", "#de846a", "#a27c9b", "#415a5f", "#f1b57a", "#8eb39b"]


def bbox(f):
    if f["shape"] == "circle":
        r = f["r"] + f.get("reach", 0)
        return (f["x"] - r, f["y"] - r, 2 * r, 2 * r)
    return (f["x"], f["y"], f["w"], f["h"])


def overlaps(a, b, pad=0):
    return not (a[0] + a[2] + pad <= b[0] or b[0] + b[2] + pad <= a[0] or
                a[1] + a[3] + pad <= b[1] or b[1] + b[3] + pad <= a[1])


def inside(b, area):
    return b[0] >= area[0] and b[1] >= area[1] and b[0] + b[2] <= area[0] + area[2] and b[1] + b[3] <= area[1] + area[3]


def rand_pt(rnd, area, mw=0, mh=0):
    return rnd.uniform(area[0], area[0] + area[2] - mw), rnd.uniform(area[1], area[1] + area[3] - mh)


def make_table(rnd, a):
    x, y = rand_pt(rnd, a)
    return {"kind": "table", "shape": "circle", "x": x, "y": y, "r": rnd.randint(34, 46), "reach": 24,
            "seats": rnd.randint(3, 6), "color": rnd.choice(WOODS), "solid": True}


def make_sofa(rnd, a):
    w, h = (150, 52) if rnd.random() < 0.6 else (52, 150)
    x, y = rand_pt(rnd, a, w, h)
    return {"kind": "sofa", "shape": "rect", "x": x, "y": y, "w": w, "h": h, "color": rnd.choice(FABRICS), "solid": True}


def make_armchair(rnd, a):
    x, y = rand_pt(rnd, a, 58, 58)
    return {"kind": "armchair", "shape": "rect", "x": x, "y": y, "w": 58, "h": 58, "color": rnd.choice(FABRICS), "solid": True}


def make_shelf(rnd, a):
    side = rnd.choice(["top", "bottom", "left", "right"])
    if side in ("top", "bottom"):
        w, h = rnd.randint(110, 170), 26
        x = rnd.uniform(a[0], a[0] + a[2] - w)
        y = a[1] if side == "top" else a[1] + a[3] - h
    else:
        w, h = 26, rnd.randint(110, 170)
        y = rnd.uniform(a[1], a[1] + a[3] - h)
        x = a[0] if side == "left" else a[0] + a[2] - w
    return {"kind": "shelf", "shape": "rect", "x": x, "y": y, "w": w, "h": h, "color": "#7a5a3d", "solid": True}


def make_plant(rnd, a):
    x, y = rand_pt(rnd, a)
    return {"kind": "plant", "shape": "circle", "x": x, "y": y, "r": rnd.randint(14, 20), "reach": 4, "solid": True}


def make_rug(rnd, a):
    w, h = rnd.randint(180, 260), rnd.randint(120, 170)
    x, y = rand_pt(rnd, a, w, h)
    return {"kind": "rug", "shape": "rect", "x": x, "y": y, "w": w, "h": h, "color": rnd.choice(FABRICS), "solid": False}


def make_lamp(rnd, a):
    x, y = rand_pt(rnd, a)
    return {"kind": "lamp", "shape": "circle", "x": x, "y": y, "r": 14, "reach": 8, "solid": True}


def make_hightable(rnd, a):
    x, y = rand_pt(rnd, a)
    return {"kind": "hightable", "shape": "circle", "x": x, "y": y, "r": 22, "reach": 10, "color": rnd.choice(WOODS), "solid": True}


def place(rnd, area, items, maker, keepout, pad=60, tries=120):
    """Try to drop one piece of furniture where it fits, leaving walking room around it."""
    for _ in range(tries):
        f = maker(rnd, area)
        b = bbox(f)
        if not inside(b, area) or any(overlaps(b, k) for k in keepout):
            continue
        same_layer = [o for o in items if (o["kind"] == "rug") == (f["kind"] == "rug")]
        if any(overlaps(b, bbox(o), pad) for o in same_layer):
            continue
        items.append(f)
        return f
    return None


def gen_world(seed=None):
    rnd = random.Random(seed)
    names = rnd.sample(ROOM_NAMES, len(ROOM_NAMES))
    rooms, lobby_keepout = [], []
    for row in (0, 1):
        n = rnd.choice([2, 3, 3])
        cuts = [0] + [round(i * W / n + rnd.randint(-120, 120)) for i in range(1, n)] + [W]
        y = 0 if row == 0 else H - ROOM_H
        for i in range(n):
            x, w = cuts[i], cuts[i + 1] - cuts[i]
            dx = rnd.randint(x + 90, x + w - 90 - DOOR)
            dy = y + ROOM_H - WALL if row == 0 else y
            if row == 0:  # door on the bottom wall, facing the lobby
                keep = [(dx - 40, dy - 150, DOOR + 80, 150 + WALL)]
                lobby_keepout.append((dx - 40, dy + WALL, DOOR + 80, 160))
            else:         # door on the top wall
                keep = [(dx - 40, dy, DOOR + 80, 150 + WALL)]
                lobby_keepout.append((dx - 40, dy - 160, DOOR + 80, 160))
            inner = (x + WALL + 6, y + WALL + 6, w - 2 * WALL - 12, ROOM_H - 2 * WALL - 12)
            furniture = []
            if rnd.random() < 0.8:
                place(rnd, inner, furniture, make_rug, keep)
            for _ in range(rnd.randint(1, 2)):
                place(rnd, inner, furniture, make_shelf, keep, pad=20)
            for _ in range(rnd.randint(3, 5)):
                place(rnd, inner, furniture, rnd.choice([make_table, make_table, make_sofa, make_sofa, make_armchair]), keep)
            for _ in range(rnd.randint(1, 3)):
                place(rnd, inner, furniture, make_plant, keep, pad=30)
            for _ in range(rnd.randint(1, 2)):
                place(rnd, inner, furniture, make_lamp, keep, pad=40)
            rooms.append({
                "id": f"r{len(rooms)}", "name": names[len(rooms)], "x": x, "y": y, "w": w, "h": ROOM_H,
                "floor": rnd.choice(FLOORS), "door": {"x": dx, "y": dy, "w": DOOR, "h": WALL},
                "furniture": furniture,
            })

    # the open lobby in the middle: a bar, a few standing tables, plants
    lobby_area = (60, ROOM_H + 50, W - 120, H - 2 * ROOM_H - 100)
    lobby = []
    bw = rnd.randint(260, 360)
    bx = rnd.choice([rnd.uniform(120, 600), rnd.uniform(W - 600 - bw, W - 120 - bw)])
    by = rnd.uniform(ROOM_H + 140, H - ROOM_H - 200)
    lobby.append({"kind": "bar", "shape": "rect", "x": bx, "y": by, "w": bw, "h": 50, "color": "#6b4f38", "solid": True})
    for _ in range(rnd.randint(3, 5)):
        place(rnd, lobby_area, lobby, make_hightable, lobby_keepout, pad=160)
    for _ in range(rnd.randint(4, 7)):
        place(rnd, lobby_area, lobby, make_plant, lobby_keepout, pad=120)
    for _ in range(rnd.randint(2, 4)):
        place(rnd, lobby_area, lobby, make_lamp, lobby_keepout, pad=140)

    return {"w": W, "h": H, "wall": WALL, "rooms": rooms,
            "lobby": {"x": 0, "y": ROOM_H, "w": W, "h": H - 2 * ROOM_H, "furniture": lobby}}


WORLD = gen_world(os.environ.get("WORLD_SEED"))
ROOM_IDS = {r["id"] for r in WORLD["rooms"]}

# ---------------------------------------------------------------- presence
lock = threading.Condition()
peers = {}   # id -> {"info": {...}, "queue": [...], "seen": float}
doors = {rid: True for rid in ROOM_IDS}  # True = open


def enqueue(peer_id, msg):
    p = peers.get(peer_id)
    if p is not None:
        p["queue"].append(msg)


def broadcast(msg, except_id=None):
    for pid in peers:
        if pid != except_id:
            enqueue(pid, msg)


def remove_peer(peer_id):
    if peers.pop(peer_id, None) is not None:
        broadcast({"type": "peer-left", "id": peer_id})
        lock.notify_all()


def reaper():
    while True:
        time.sleep(5)
        with lock:
            now = time.time()
            for pid in [k for k, v in peers.items() if now - v["seen"] > STALE_AFTER]:
                remove_peer(pid)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=PUBLIC, **kw)

    def log_message(self, *a):
        pass  # keep the console quiet

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        try:
            return json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            return {}

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/health":
            return self._json({"ok": True, "people": len(peers)})
        if url.path != "/poll":
            return super().do_GET()
        pid = (parse_qs(url.query).get("id") or [""])[0]
        deadline = time.time() + 20
        with lock:
            if pid not in peers:
                return self._json({"error": "unknown peer"}, 410)
            while not peers.get(pid, {}).get("queue") and time.time() < deadline:
                peers[pid]["seen"] = time.time()
                lock.wait(timeout=deadline - time.time())
                if pid not in peers:
                    return self._json({"error": "unknown peer"}, 410)
            p = peers[pid]
            p["seen"] = time.time()
            msgs, p["queue"] = p["queue"], []
        self._json({"messages": msgs})

    def do_POST(self):
        path = urlparse(self.path).path
        data = self._body()
        with lock:
            if path == "/join":
                pid = uuid.uuid4().hex[:8]
                info = {
                    "id": pid,
                    "name": str(data.get("name") or "Guest")[:24],
                    "color": str(data.get("color") or "#369693")[:16],
                }
                existing = [p["info"] for p in peers.values()]
                peers[pid] = {"info": info, "queue": [], "seen": time.time()}
                broadcast({"type": "peer-joined", "peer": info}, except_id=pid)
                lock.notify_all()
                return self._json({"id": pid, "peers": existing, "world": WORLD, "doors": doors})

            sender = peers.get(data.get("from"))
            if sender is None:
                return self._json({"error": "unknown peer"}, 410)
            sender["seen"] = time.time()
            name = sender["info"]["name"]

            if path == "/signal":      # WebRTC setup and nudges, to one person
                enqueue(data.get("to"), {"type": "signal", "from": data["from"], "data": data.get("data")})
            elif path == "/broadcast":  # emoji reactions, to everyone
                broadcast({"type": "event", "from": data["from"], "data": data.get("data")}, except_id=data["from"])
            elif path == "/door" and data.get("room") in ROOM_IDS:
                doors[data["room"]] = bool(data.get("open"))
                broadcast({"type": "door", "room": data["room"], "open": doors[data["room"]], "name": name},
                          except_id=data["from"])
            elif path == "/knock" and data.get("room") in ROOM_IDS:
                broadcast({"type": "knock", "room": data["room"], "name": name}, except_id=data["from"])
            elif path == "/leave":
                remove_peer(data["from"])
            else:
                return self._json({"error": "not found"}, 404)
            lock.notify_all()
        self._json({"ok": True})


if __name__ == "__main__":
    threading.Thread(target=reaper, daemon=True).start()
    print(f"Proximity chat running at http://localhost:{PORT}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
