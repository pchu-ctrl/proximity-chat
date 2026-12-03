#!/usr/bin/env python3
"""Proximity chat: tiny signaling + presence server (Python stdlib only).

Audio, video and positions flow peer-to-peer over WebRTC. This server only:
  - generates the room layout (side rooms with doors, random furniture)
  - tracks who is in the space and which doors are open
  - relays WebRTC setup messages, nudges, reactions and knocks (long-poll)

Run:  python3 server.py   then open http://localhost:3000 in two or more tabs.
"""
import json
import math
import os
import random
import threading
import time
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse
from urllib.request import Request, urlopen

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


def place_shuffleboard(rnd, inner, keep):
    """A long shuffleboard table, with room at its left end for the player to stand and throw."""
    L, TW = SB["L"], SB["W"]
    for _ in range(200):
        x = rnd.uniform(inner[0] + 110, inner[0] + inner[2] - L - 30)
        y = rnd.uniform(inner[1] + 70, inner[1] + inner[3] - TW - 70)
        b = (x, y, L, TW)
        stand = (x - 110, y - 40, 110, TW + 80)  # where the thrower stands
        if any(overlaps(b, k) or overlaps(stand, k) for k in keep):
            continue
        keep.append(stand)
        return {"kind": "shuffleboard", "shape": "rect", "x": x, "y": y, "w": L, "h": TW, "solid": True}
    return None


def place_pooltable(rnd, inner, keep):
    """A pool table with room all round it for leaning in to take a shot."""
    rail = PC["RAIL"]
    w, h = PC["L"] + 2 * rail, PC["W"] + 2 * rail
    m = 58  # walking room around the table
    if inner[2] < w + 2 * m or inner[3] < h + 2 * m:
        return None
    for _ in range(200):
        x = rnd.uniform(inner[0] + m, inner[0] + inner[2] - w - m)
        y = rnd.uniform(inner[1] + m, inner[1] + inner[3] - h - m)
        around = (x - m, y - m, w + 2 * m, h + 2 * m)
        if any(overlaps((x, y, w, h), k) for k in keep):
            continue
        keep.append(around)
        return {"kind": "pooltable", "shape": "rect", "x": x, "y": y, "w": w, "h": h, "rail": rail, "solid": True}
    return None


# Each room has its own lighting: how dark it is, the colour of its shadows, and any neon glow.
# (The rest of the space keeps whatever style you've picked.)
ROOM_VIBE = {
    "Jazz Lounge": {"dark": 0.5, "tint": "warm"},
    "Pool Hall": {"dark": 0.55, "tint": "warm", "neon": ["#ff4fa3", "#00e5ff"], "signs": ["POOL", "8 BALL", "CUES"]},
    "Fireside Den": {"dark": 0.5, "tint": "warm"},
    "Wine Cellar": {"dark": 0.55, "tint": "warm"},
    "Studio": {"dark": 0.45, "tint": "warm"},
    "Game Room": {"dark": 0.4, "tint": "cool", "neon": ["#00e5ff", "#b46cff"], "signs": ["GAME ON", "ARCADE"]},
    "Record Shop": {"dark": 0.35, "tint": "cool", "neon": ["#ff4fa3", "#ffb347"], "signs": ["VINYL", "LIVE"]},
    "Observatory": {"dark": 0.6, "tint": "cool"},
    "The Library": {"dark": 0.3, "tint": "warm"},
    "Tea Room": {"dark": 0.15, "tint": "warm"},
    "Map Room": {"dark": 0.25, "tint": "warm"},
    "Workshop": {"dark": 0.2, "tint": "warm"},
    "Greenhouse": {"dark": 0.0, "tint": "warm"},
}
# Every space has these rooms (plus the Game Room and Pool Hall); the last room is a random one.
FEATURED = ["Jazz Lounge", "Fireside Den", "Greenhouse"]


def on_far_wall(room, row):
    """The y of the wall opposite the door (rooms on the top row have their door at the bottom)."""
    return room[1] + WALL if row == 0 else room[1] + ROOM_H - WALL


def place_fireplace(rnd, inner, keep, room, row):
    w, h = 130, 36
    for _ in range(200):
        x = rnd.uniform(inner[0] + 40, inner[0] + inner[2] - w - 40)
        y = on_far_wall(room, row) if row == 0 else on_far_wall(room, row) - h
        if any(overlaps((x, y, w, h), k) for k in keep):
            continue
        # keep the hearth clear so you can stand by the fire
        keep.append((x - 30, y + h, w + 60, 110) if row == 0 else (x - 30, y - 110, w + 60, 110))
        return {"kind": "fireplace", "shape": "rect", "x": x, "y": y, "w": w, "h": h, "facing": "down" if row == 0 else "up",
                "solid": True}
    return None


def place_piano(rnd, inner, keep):
    w, h, m = 120, 96, 60
    for _ in range(200):
        x = rnd.uniform(inner[0] + m, inner[0] + inner[2] - w - m)
        y = rnd.uniform(inner[1] + m, inner[1] + inner[3] - h - m)
        if any(overlaps((x, y, w, h), k) for k in keep):
            continue
        keep.append((x - m, y - m, w + 2 * m, h + 2 * m))
        return {"kind": "piano", "shape": "rect", "x": x, "y": y, "w": w, "h": h, "solid": True}
    return None


def neon_signs(rnd, room, row, vibe):
    """Glowing signs mounted on the wall opposite the door (decoration only)."""
    texts = rnd.sample(vibe["signs"], min(2, len(vibe["signs"])))
    y = room[1] + WALL / 2 if row == 0 else room[1] + ROOM_H - WALL / 2
    slots = [room[0] + room[2] * f for f in ((0.3, 0.72) if len(texts) == 2 else (0.5,))]
    return [{"kind": "neonsign", "shape": "rect", "x": sx, "y": y, "w": 0, "h": 0, "text": t,
             "color": vibe["neon"][i % len(vibe["neon"])], "solid": False} for i, (sx, t) in enumerate(zip(slots, texts))]


def make_bigplant(rnd, a):
    x, y = rand_pt(rnd, a)
    return {"kind": "plant", "shape": "circle", "x": x, "y": y, "r": rnd.randint(24, 34), "reach": 6, "solid": True}


def gen_world(seed=None):
    rnd = random.Random(seed)
    rooms, lobby_keepout = [], []
    cuts_by_row = []
    for row in (0, 1):
        n = 3
        cuts_by_row.append([0] + [round(i * W / n + rnd.randint(-120, 120)) for i in range(1, n)] + [W])
    # the widest room becomes the Game Room (shuffleboard), the next widest the Pool Hall; the rest
    # are the featured rooms plus one random one
    by_width = sorted(((row, i) for row in (0, 1) for i in range(len(cuts_by_row[row]) - 1)),
                      key=lambda ri: cuts_by_row[ri[0]][ri[1] + 1] - cuts_by_row[ri[0]][ri[1]], reverse=True)
    extra = rnd.choice([n for n in ROOM_NAMES if n not in FEATURED + ["Game Room", "Pool Hall"]])
    rest = FEATURED + [extra]
    rnd.shuffle(rest)
    name_at = {by_width[0]: "Game Room", by_width[1]: "Pool Hall"}
    for slot, name in zip(by_width[2:], rest):
        name_at[slot] = name
    for row in (0, 1):
        cuts = cuts_by_row[row]
        n = len(cuts) - 1
        y = 0 if row == 0 else H - ROOM_H
        for i in range(n):
            x, w = cuts[i], cuts[i + 1] - cuts[i]
            name = name_at[(row, i)]
            vibe = ROOM_VIBE.get(name, {"dark": 0.15, "tint": "warm"})
            dx = rnd.randint(x + 90, x + w - 90 - DOOR)
            dy = y + ROOM_H - WALL if row == 0 else y
            if row == 0:  # door on the bottom wall, facing the lobby
                keep = [(dx - 40, dy - 150, DOOR + 80, 150 + WALL)]
                lobby_keepout.append((dx - 40, dy + WALL, DOOR + 80, 160))
            else:         # door on the top wall
                keep = [(dx - 40, dy, DOOR + 80, 150 + WALL)]
                lobby_keepout.append((dx - 40, dy - 160, DOOR + 80, 160))
            inner = (x + WALL + 6, y + WALL + 6, w - 2 * WALL - 12, ROOM_H - 2 * WALL - 12)
            room_box = (x, y, w, ROOM_H)
            furniture = []
            special = None
            if name == "Game Room":
                special = place_shuffleboard(rnd, inner, keep)
            elif name == "Pool Hall":  # the pool table needs more of the room, so leave a narrower path from the door
                keep[0] = (dx - 40, dy - 110, DOOR + 80, 110 + WALL) if row == 0 else (dx - 40, dy, DOOR + 80, 110 + WALL)
                special = place_pooltable(rnd, inner, keep)
            elif name == "Fireside Den":
                special = place_fireplace(rnd, inner, keep, room_box, row)
            elif name == "Jazz Lounge":
                special = place_piano(rnd, inner, keep)
            if special:
                furniture.append(special)
            if vibe.get("signs"):
                furniture += neon_signs(rnd, room_box, row, vibe)

            if name == "Greenhouse":  # a jungle: big leafy plants everywhere, a couple of places to sit
                for _ in range(rnd.randint(5, 7)):
                    place(rnd, inner, furniture, make_bigplant, keep, pad=24)
                for _ in range(rnd.randint(12, 16)):
                    place(rnd, inner, furniture, make_plant, keep, pad=16)
                for _ in range(rnd.randint(1, 2)):
                    place(rnd, inner, furniture, rnd.choice([make_table, make_armchair]), keep)
            else:
                if rnd.random() < 0.8 or name == "Fireside Den":
                    place(rnd, inner, furniture, make_rug, keep)
                if name != "Fireside Den":
                    for _ in range(rnd.randint(1, 2)):
                        place(rnd, inner, furniture, make_shelf, keep, pad=20)
                seats = [make_sofa, make_armchair, make_armchair] if name == "Fireside Den" else \
                        [make_table, make_table, make_sofa, make_sofa, make_armchair]
                for _ in range(rnd.randint(3, 5)):
                    place(rnd, inner, furniture, rnd.choice(seats), keep)
                for _ in range(rnd.randint(1, 3)):
                    place(rnd, inner, furniture, make_plant, keep, pad=30)
            # dim rooms get more lamps, so they're cosy rather than just dark
            lamps = rnd.randint(2, 3) if vibe["dark"] >= 0.4 else rnd.randint(0 if name == "Greenhouse" else 1, 2)
            for _ in range(lamps):
                place(rnd, inner, furniture, make_lamp, keep, pad=40)
            rooms.append({
                "id": f"r{len(rooms)}", "name": name, "vibe": vibe, "x": x, "y": y, "w": w, "h": ROOM_H,
                "floor": "#e6efe8" if name == "Greenhouse" else rnd.choice(FLOORS),
                "door": {"x": dx, "y": dy, "w": DOOR, "h": WALL},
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


# ---------------------------------------------------------------- shuffleboard
# Table coordinates: x runs along the table from the thrower's end (0) to the far end (L), y across it.
# The server runs the physics for every shot and keeps the score, so everyone sees the same game.
# public/shuffleboard.js runs the same steps, in the same order, to animate the shot.
SB = {"L": 420, "W": 70, "R": 10, "MU": 300.0, "DT": 1 / 120, "E": 0.9, "START": 30, "FOUL": 250,
      "VMAX": 600.0, "PUCKS": 4, "TO_WIN": 15, "WOBBLE": 0.03, "WOBBLE_ANGLE": 0.02}


def sb_step(pucks):
    """Advance one tick. Returns (pucks still on the table, anything still moving)."""
    R, MU, DT, E = SB["R"], SB["MU"], SB["DT"], SB["E"]
    moving = False
    for p in pucks:
        vx, vy = p["vx"], p["vy"]
        if vx != 0 or vy != 0:
            sp = math.sqrt(vx * vx + vy * vy)
            dec = MU * DT
            if sp <= dec:
                p["vx"] = 0.0
                p["vy"] = 0.0
            else:
                f = (sp - dec) / sp
                p["vx"] = vx * f
                p["vy"] = vy * f
                moving = True
            p["x"] = p["x"] + p["vx"] * DT
            p["y"] = p["y"] + p["vy"] * DT
    n = len(pucks)
    for i in range(n):
        a = pucks[i]
        for j in range(i + 1, n):
            b = pucks[j]
            dx = b["x"] - a["x"]
            dy = b["y"] - a["y"]
            d2 = dx * dx + dy * dy
            if 0 < d2 < 4 * R * R:
                d = math.sqrt(d2)
                nx = dx / d
                ny = dy / d
                rv = (b["vx"] - a["vx"]) * nx + (b["vy"] - a["vy"]) * ny
                if rv < 0:
                    imp = -(1 + E) * rv / 2
                    a["vx"] = a["vx"] - imp * nx
                    a["vy"] = a["vy"] - imp * ny
                    b["vx"] = b["vx"] + imp * nx
                    b["vy"] = b["vy"] + imp * ny
                    moving = True
                ov = (2 * R - d) / 2
                a["x"] = a["x"] - nx * ov
                a["y"] = a["y"] - ny * ov
                b["x"] = b["x"] + nx * ov
                b["y"] = b["y"] + ny * ov
    # off the far end or into a side gutter: gone
    pucks = [p for p in pucks if p["x"] <= SB["L"] and 0 <= p["y"] <= SB["W"]]
    return pucks, moving


def sb_simulate(pucks):
    pucks = [dict(p) for p in pucks]
    for _ in range(2400):
        pucks, moving = sb_step(pucks)
        if not moving:
            break
    # anything that didn't make it past the foul line comes off the table
    return [{**p, "vx": 0.0, "vy": 0.0} for p in pucks if p["x"] >= SB["FOUL"]]


def sb_points(x):
    L = SB["L"]
    if x > L - SB["R"]:
        return 4   # hanging over the edge
    if x >= L - 40:
        return 3
    if x >= L - 80:
        return 2
    if x >= L - 120:
        return 1
    return 0


def sb_round_result(pucks):
    """Classic table rules: only the player with the furthest puck scores, for each of their
    pucks further than the other player's best one."""
    best = [max((p["x"] for p in pucks if p["s"] == s), default=None) for s in (0, 1)]
    if best[0] is None and best[1] is None:
        return None, 0
    leader = 0 if best[1] is None or (best[0] is not None and best[0] > best[1]) else 1
    other = best[1 - leader] if best[1 - leader] is not None else -1
    return leader, sum(sb_points(p["x"]) for p in pucks if p["s"] == leader and p["x"] > other)


# ---------------------------------------------------------------- pool
# Table coordinates: (0, 0) is the top-left corner of the cloth, x along the long side.
# Like shuffleboard, the server runs every shot; public/pool.js replays the same steps to animate it.
PC = {"L": 360, "W": 180, "RAIL": 16, "R": 7, "MU": 130.0, "DT": 1 / 120, "E": 0.95, "CE": 0.75,
      "VMAX": 1000.0, "WOBBLE": 0.01, "WOBBLE_ANGLE": 0.004,
      # pocket centres and how close a ball's centre must get to drop in
      "POCKETS": [[0, 0, 16], [180, -3, 13], [360, 0, 16], [0, 180, 16], [180, 183, 13], [360, 180, 16]]}
SOLIDS, STRIPES = set(range(1, 8)), set(range(9, 16))


def pool_step(balls):
    """Advance one tick. Returns (balls still on the table, potted ball numbers, moving, hardest hit)."""
    R, MU, DT, E, CE, L, Wd = PC["R"], PC["MU"], PC["DT"], PC["E"], PC["CE"], PC["L"], PC["W"]
    moving = False
    hit = 0.0
    for b in balls:
        vx, vy = b["vx"], b["vy"]
        if vx != 0 or vy != 0:
            sp = math.sqrt(vx * vx + vy * vy)
            dec = MU * DT
            if sp <= dec:
                b["vx"] = 0.0
                b["vy"] = 0.0
            else:
                f = (sp - dec) / sp
                b["vx"] = vx * f
                b["vy"] = vy * f
                moving = True
            b["x"] = b["x"] + b["vx"] * DT
            b["y"] = b["y"] + b["vy"] * DT
    n = len(balls)
    for i in range(n):
        a = balls[i]
        for j in range(i + 1, n):
            c = balls[j]
            dx = c["x"] - a["x"]
            dy = c["y"] - a["y"]
            d2 = dx * dx + dy * dy
            if 0 < d2 < 4 * R * R:
                d = math.sqrt(d2)
                nx = dx / d
                ny = dy / d
                rv = (c["vx"] - a["vx"]) * nx + (c["vy"] - a["vy"]) * ny
                if rv < 0:
                    imp = -(1 + E) * rv / 2
                    a["vx"] = a["vx"] - imp * nx
                    a["vy"] = a["vy"] - imp * ny
                    c["vx"] = c["vx"] + imp * nx
                    c["vy"] = c["vy"] + imp * ny
                    moving = True
                    if -rv > hit:
                        hit = -rv
                ov = (2 * R - d) / 2
                a["x"] = a["x"] - nx * ov
                a["y"] = a["y"] - ny * ov
                c["x"] = c["x"] + nx * ov
                c["y"] = c["y"] + ny * ov
    potted = []
    left = []
    for b in balls:
        dropped = False
        for px, py, pr in PC["POCKETS"]:
            ddx = b["x"] - px
            ddy = b["y"] - py
            if ddx * ddx + ddy * ddy < pr * pr:
                dropped = True
                break
        if dropped:
            potted.append(b["n"])
            continue
        if b["x"] < R:
            b["x"] = R
            if b["vx"] < 0:
                b["vx"] = -b["vx"] * CE
        elif b["x"] > L - R:
            b["x"] = L - R
            if b["vx"] > 0:
                b["vx"] = -b["vx"] * CE
        if b["y"] < R:
            b["y"] = R
            if b["vy"] < 0:
                b["vy"] = -b["vy"] * CE
        elif b["y"] > Wd - R:
            b["y"] = Wd - R
            if b["vy"] > 0:
                b["vy"] = -b["vy"] * CE
        left.append(b)
    return left, potted, moving, hit


def pool_simulate(balls):
    balls = [dict(b) for b in balls]
    potted = []
    for _ in range(120 * 20):
        balls, p, moving, _ = pool_step(balls)
        potted += p
        if not moving:
            break
    return [{**b, "vx": 0.0, "vy": 0.0} for b in balls], potted


def pool_rack():
    R, L, Wd = PC["R"], PC["L"], PC["W"]
    d = 2 * R + 0.4
    spots = [(L * 0.72 + row * d * math.sqrt(3) / 2, Wd / 2 + (k - row / 2) * d) for row in range(5) for k in range(row + 1)]
    others = [n for n in range(1, 16) if n != 8]
    random.shuffle(others)
    # the 8 goes in the middle; the two back corners get one solid and one stripe
    solid = next(n for n in others if n in SOLIDS)
    stripe = next(n for n in others if n in STRIPES)
    others.remove(solid)
    others.remove(stripe)
    if random.random() < 0.5:
        solid, stripe = stripe, solid
    order = others[:4] + [8] + others[4:9] + [solid] + others[9:] + [stripe]
    balls = [{"n": n, "x": x, "y": y, "vx": 0.0, "vy": 0.0} for n, (x, y) in zip(order, spots)]
    return [cue_ball()] + balls


def cue_ball(balls=()):
    """Put the cue ball back at the head spot, sliding it along if something is in the way."""
    R = PC["R"]
    x, y = PC["L"] * 0.25, PC["W"] / 2
    for _ in range(40):
        if all((b["x"] - x) ** 2 + (b["y"] - y) ** 2 >= (2 * R + 1) ** 2 for b in balls):
            break
        x -= 2 * R + 1
        if x < R:
            x, y = PC["L"] * 0.25, y + 2 * R + 1
    return {"n": 0, "x": x, "y": y, "vx": 0.0, "vy": 0.0}


pool = {"seats": [None, None], "names": ["", ""], "balls": pool_rack(), "groups": [None, None], "turn": 0,
        "phase": "waiting", "winner": None, "note": "", "shots": 0}


def pool_reset():
    seated = [i for i in (0, 1) if pool["seats"][i]]
    pool.update(balls=pool_rack(), groups=[None, None], winner=None, note="", shots=0,
                phase="playing" if seated else "waiting", turn=seated[0] if seated else 0)


def pool_public():
    return {k: pool[k] for k in ("seats", "names", "balls", "groups", "turn", "phase", "winner", "note", "shots")}


def group_left(group, balls):
    want = SOLIDS if group == "solids" else STRIPES
    return sum(1 for b in balls if b["n"] in want)


def pool_action(pid, name, data):
    act = data.get("action")
    seats = pool["seats"]
    if act == "join":
        if pid in seats or None not in seats:
            return None
        i = seats.index(None)
        seats[i] = pid
        pool["names"][i] = name
        pool_reset()
        return {"type": "pool", "pool": pool_public(), "note": f"{name} joined the pool table"}
    if act == "leave":
        if pid not in seats:
            return None
        i = seats.index(pid)
        seats[i] = None
        pool["names"][i] = ""
        pool_reset()
        return {"type": "pool", "pool": pool_public(), "note": f"{name} left the pool table"}
    if act == "reset":
        if pid not in seats:
            return None
        pool_reset()
        return {"type": "pool", "pool": pool_public(), "note": f"{name} racked up a new game"}
    if act != "shoot" or pool["phase"] != "playing" or seats[pool["turn"]] != pid:
        return None
    try:
        vx, vy = float(data.get("vx")), float(data.get("vy"))
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(vx) and math.isfinite(vy)):
        return None
    sp = math.sqrt(vx * vx + vy * vy)
    if sp < 15:
        return None
    if sp > PC["VMAX"]:
        vx, vy = vx * PC["VMAX"] / sp, vy * PC["VMAX"] / sp
    wob = max(-0.03, min(0.03, random.gauss(0, PC["WOBBLE"])))
    ang = max(-0.012, min(0.012, random.gauss(0, PC["WOBBLE_ANGLE"])))
    c, sn = math.cos(ang), math.sin(ang)
    vx, vy = (vx * c - vy * sn) * (1 + wob), (vx * sn + vy * c) * (1 + wob)

    me_ = pool["turn"]
    other = 1 - me_
    two = seats[other] is not None
    before = pool["balls"]
    start = [dict(b, vx=vx, vy=vy) if b["n"] == 0 else b for b in before]
    after, potted = pool_simulate(start)
    pool["shots"] += 1
    scratch = 0 in potted
    sunk = [n for n in potted if n not in (0, 8)]
    groups = pool["groups"]
    if groups[me_] is None and sunk and not scratch:  # open table: first ball potted picks your group
        groups[me_] = "solids" if sunk[0] in SOLIDS else "stripes"
        groups[other] = "stripes" if groups[me_] == "solids" else "solids"
    mine = SOLIDS if groups[me_] == "solids" else STRIPES if groups[me_] == "stripes" else SOLIDS | STRIPES
    who = name
    if 8 in potted:
        cleared = groups[me_] is not None and group_left(groups[me_], after) == 0
        if cleared and not scratch:
            pool.update(phase="won", winner=me_, note=f"{who} sank the 8 and wins! 🎱")
        elif two:
            pool.update(phase="won", winner=other,
                        note=f"{who} sank the 8 too early. {pool['names'][other]} wins!" if not scratch
                        else f"{who} scratched on the 8. {pool['names'][other]} wins!")
        else:
            pool.update(phase="won", winner=None, note="The 8 went down early. Rack them up again!")
    else:
        keep_going = not scratch and any(n in mine for n in sunk)
        if scratch:
            note = f"Scratch! {who} potted the cue ball."
        elif sunk:
            note = f"{who} potted " + ", ".join(map(str, sunk)) + "."
        else:
            note = ""
        if not keep_going and two:
            pool["turn"] = other
        if keep_going:
            note += f" {who} goes again."
        pool["note"] = note.strip()
    if scratch:
        after = [cue_ball(after)] + after
    pool["balls"] = after
    return {"type": "pool", "pool": pool_public(), "shot": {"before": before, "vx": vx, "vy": vy, "by": name}}


def find_table(world):
    for r in world["rooms"]:
        for f in r["furniture"]:
            if f["kind"] == "shuffleboard":
                return r, f
    return None, None


WORLD = gen_world(os.environ.get("WORLD_SEED"))
WORLD["id"] = uuid.uuid4().hex[:8]  # changes on every restart, so clients know the layout changed
ROOM_IDS = {r["id"] for r in WORLD["rooms"]}
GAME_ROOM, TABLE = find_table(WORLD)

# ---------------------------------------------------------------- presence
lock = threading.Condition()
peers = {}   # id -> {"info": {...}, "queue": [...], "seen": float}
doors = {rid: True for rid in ROOM_IDS}  # True = open
seq = 0      # every queued message gets a number, and stays queued until the client confirms it
game = {"seats": [None, None], "names": ["", ""], "pucks": [], "thrown": [0, 0], "turn": 0, "starter": 0,
        "score": [0, 0], "phase": "waiting", "result": None, "shots": 0}


def game_reset(keep_seats=True):
    game.update(pucks=[], thrown=[0, 0], turn=0, starter=0, score=[0, 0], result=None, shots=0)
    seated = [i for i in (0, 1) if game["seats"][i]]
    game["phase"] = "playing" if seated else "waiting"
    if seated:
        game["turn"] = game["starter"] = seated[0]


def game_public():
    return {k: game[k] for k in ("seats", "names", "pucks", "thrown", "turn", "score", "phase", "result", "shots")}


def game_action(pid, name, data):
    """Apply one action. Returns a message to broadcast, or None if nothing changed."""
    act = data.get("action")
    seats = game["seats"]
    if act == "join":
        if pid in seats or None not in seats:
            return None
        seats[seats.index(None)] = pid
        game["names"][seats.index(pid)] = name
        game_reset()
        return {"type": "game", "game": game_public(), "note": f"{name} joined the shuffleboard"}
    if act == "leave":
        if pid not in seats:
            return None
        i = seats.index(pid)
        seats[i] = None
        game["names"][i] = ""
        game_reset()
        return {"type": "game", "game": game_public(), "note": f"{name} left the shuffleboard"}
    if act == "reset":
        if pid not in seats:
            return None
        game_reset()
        return {"type": "game", "game": game_public(), "note": f"{name} started a new game"}
    if act == "shoot":
        if game["phase"] not in ("playing", "scored") or seats[game["turn"]] != pid:
            return None
        try:
            vx, vy = float(data.get("vx")), float(data.get("vy"))
        except (TypeError, ValueError):
            return None
        if not (math.isfinite(vx) and math.isfinite(vy)) or vx <= 0:
            return None
        sp = math.sqrt(vx * vx + vy * vy)
        if sp > SB["VMAX"]:
            vx, vy = vx * SB["VMAX"] / sp, vy * SB["VMAX"] / sp
        # A human hand isn't a machine: wobble the speed and angle a little, so the same pull
        # doesn't always land in the same spot. (Done here, so everyone sees the same wobble.)
        wobble = max(-0.07, min(0.07, random.gauss(0, SB["WOBBLE"])))
        turn = max(-0.05, min(0.05, random.gauss(0, SB["WOBBLE_ANGLE"])))
        c, sn = math.cos(turn), math.sin(turn)
        vx, vy = (vx * c - vy * sn) * (1 + wobble), (vx * sn + vy * c) * (1 + wobble)
        if vx <= 0:
            return None
        if game["phase"] == "scored":  # first throw of a new round clears the table
            game.update(pucks=[], thrown=[0, 0], result=None, phase="playing")
        s = game["turn"]
        before = game["pucks"]
        puck = {"x": float(SB["START"]), "y": SB["W"] / 2, "vx": vx, "vy": vy, "s": s}
        game["pucks"] = sb_simulate(before + [puck])
        game["thrown"][s] += 1
        game["shots"] += 1
        active = [i for i in (0, 1) if seats[i]]
        left = [i for i in active if game["thrown"][i] < SB["PUCKS"]]
        if left:
            other = 1 - s
            game["turn"] = other if other in left else s
        else:  # everyone has thrown: score the round
            leader, pts = sb_round_result(game["pucks"])
            if leader is not None:
                game["score"][leader] += pts
            game["result"] = {"leader": leader, "points": pts}
            won = leader is not None and game["score"][leader] >= SB["TO_WIN"]
            game["phase"] = "won" if won else "scored"
            if len(active) == 2:
                game["starter"] = 1 - game["starter"]
            game["turn"] = game["starter"] if seats[game["starter"]] else active[0]
        return {"type": "game", "game": game_public(), "shot": {"before": before, "puck": puck, "by": name}}
    return None


# ---------------------------------------------------------------- relay (TURN) servers
# Phones on mobile data, and some office/school networks, can't connect directly to each other.
# A TURN relay fixes that. Either set ICE_SERVERS to a JSON list (e.g. from Metered or Twilio), or
# set CF_TURN_KEY_ID + CF_TURN_KEY_TOKEN to use Cloudflare's TURN service (credentials are fetched
# here and refreshed every few hours).
_ice_cache = {"at": 0, "servers": None}


def ice_servers():
    stun = [{"urls": ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"]}]
    if os.environ.get("ICE_SERVERS"):
        try:
            return json.loads(os.environ["ICE_SERVERS"])
        except ValueError:
            print("ICE_SERVERS is not valid JSON; ignoring it", flush=True)
    kid, tok = os.environ.get("CF_TURN_KEY_ID"), os.environ.get("CF_TURN_KEY_TOKEN")
    if not (kid and tok):
        return stun
    if _ice_cache["servers"] and time.time() - _ice_cache["at"] < 6 * 3600:
        return _ice_cache["servers"]
    try:
        req = Request(f"https://rtc.live.cloudflare.com/v1/turn/keys/{kid}/credentials/generate-ice-servers",
                      data=json.dumps({"ttl": 86400}).encode(), method="POST",
                      headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"})
        with urlopen(req, timeout=5) as r:
            got = json.loads(r.read())["iceServers"]
        servers = got if isinstance(got, list) else [got]
        _ice_cache.update(at=time.time(), servers=stun + servers)
        return _ice_cache["servers"]
    except Exception as e:  # fall back to direct connections only
        print("TURN credentials failed:", e, flush=True)
        return stun


def enqueue(peer_id, msg):
    global seq
    p = peers.get(peer_id)
    if p is not None:
        seq += 1
        p["queue"].append({**msg, "seq": seq})


def broadcast(msg, except_id=None):
    for pid in peers:
        if pid != except_id:
            enqueue(pid, msg)


def remove_peer(peer_id):
    if peers.pop(peer_id, None) is not None:
        broadcast({"type": "peer-left", "id": peer_id})
        if peer_id in game["seats"]:
            msg = game_action(peer_id, "", {"action": "leave"})
            if msg:
                broadcast({**msg, "note": None})
        if peer_id in pool["seats"]:
            msg = pool_action(peer_id, "", {"action": "leave"})
            if msg:
                broadcast({**msg, "note": None})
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
        if not getattr(self, "_cacheable", False):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _music(self, path):
        """Serve a music file, supporting byte ranges: Safari won't play audio without them, and
        they let players jump into the middle of a track. Tracks never change, so cache them."""
        name = os.path.basename(path)
        full = os.path.join(PUBLIC, "music", name)
        if not name.endswith(".m4a") or not os.path.isfile(full):
            return self.send_error(404)
        size = os.path.getsize(full)
        start, end = 0, size - 1
        rng = self.headers.get("Range", "")
        if rng.startswith("bytes="):
            a, _, b = rng[6:].split(",")[0].partition("-")
            try:
                if a:
                    start, end = int(a), (int(b) if b else size - 1)
                else:  # "bytes=-N": the last N bytes
                    start = max(0, size - int(b))
            except ValueError:
                start, end = 0, size - 1
            end = min(end, size - 1)
            if start > end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.end_headers()
                return
        self._cacheable = True
        self.send_response(206 if rng else 200)
        self.send_header("Content-Type", "audio/mp4")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "public, max-age=86400")
        if rng:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.end_headers()
        with open(full, "rb") as f:
            f.seek(start)
            left = end - start + 1
            while left > 0:
                chunk = f.read(min(65536, left))
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    return  # the player stopped or skipped ahead
                left -= len(chunk)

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
        if url.path.startswith("/music/"):
            return self._music(url.path)
        if url.path != "/poll":
            return super().do_GET()
        q = parse_qs(url.query)
        pid = (q.get("id") or [""])[0]
        try:
            ack = int((q.get("ack") or ["0"])[0])
        except ValueError:
            ack = 0
        deadline = time.time() + 20
        with lock:
            if pid not in peers:
                return self._json({"error": "unknown peer"}, 410)
            # Messages stay queued until the client confirms it got them (the next poll's "ack"),
            # so a response lost on a flaky phone connection is simply sent again.
            p = peers[pid]
            p["queue"] = [m for m in p["queue"] if m["seq"] > ack]
            while not peers.get(pid, {}).get("queue") and time.time() < deadline:
                peers[pid]["seen"] = time.time()
                lock.wait(timeout=deadline - time.time())
                if pid not in peers:
                    return self._json({"error": "unknown peer"}, 410)
            p = peers[pid]
            p["seen"] = time.time()
            msgs = list(p["queue"])
        self._json({"messages": msgs})

    def do_POST(self):
        path = urlparse(self.path).path
        data = self._body()
        ice = ice_servers() if path == "/join" else None  # may call out to the TURN provider: not under the lock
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
                return self._json({"id": pid, "peers": existing, "world": WORLD, "doors": doors,
                                   "game": game_public(), "sb": SB, "pool": pool_public(), "pc": PC, "ice": ice})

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
            elif path == "/game":
                msg = game_action(data["from"], name, data)
                if msg:
                    broadcast(msg)
            elif path == "/pool":
                msg = pool_action(data["from"], name, data)
                if msg:
                    broadcast(msg)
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
