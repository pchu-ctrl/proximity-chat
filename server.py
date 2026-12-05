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
# Guests can vote someone out. Enough votes and they're removed and can't rejoin from the same
# connection (IP) for a day. Votes from people who have since left don't count.
BAN_FOR = 24 * 3600
banned = {}  # ip -> time the ban ends

# ---------------------------------------------------------------- world layout
H = 1600  # (the width is set by the house plan below)
ROOM_H = 460
WALL = 16
DOOR = 120
# Rooms you'd find at a good house party. Names are only used inside (for music and lighting);
# they aren't shown on screen.
ROOM_NAMES = ["The Library", "Fireside Den", "Jazz Lounge", "Game Room", "Tea Room",
              "Record Shop", "Studio", "Wine Cellar"]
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
    "The Library": {"dark": 0.3, "tint": "warm"},
    "Tea Room": {"dark": 0.15, "tint": "warm"},
}
# Every space has these rooms (plus the Game Room and Pool Hall); the last two are random.
FEATURED = ["Jazz Lounge", "Fireside Den"]


def on_far_wall(room, row):
    """The y of the wall opposite the door (rooms on the top row have their door at the bottom)."""
    return room[1] + WALL if row == 0 else room[1] + ROOM_H - WALL


def place_fireplace(rnd, inner, keep, room, row):
    w, h = 130, 36
    door_cx = keep[0][0] + keep[0][2] / 2  # keep[0] is the path in from the door
    for t in range(200):
        x = rnd.uniform(inner[0] + 40, inner[0] + inner[2] - w - 40)
        y = on_far_wall(room, row) if row == 0 else on_far_wall(room, row) - h
        if any(overlaps((x, y, w, h), k) for k in keep):
            continue
        if t < 150 and abs(x + w / 2 - door_cx) < 250:  # leave room for a sofa facing the fire
            continue
        # keep the hearth clear so you can stand by the fire
        keep.append((x - 30, y + h, w + 60, 70) if row == 0 else (x - 30, y - 70, w + 60, 70))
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


# ---------------------------------------------------------------- the house
# The space is laid out like a house at a party. Party rooms line the top and bottom; between them
# runs the shared part of the house: an entry hall (where you arrive, no music), the kitchen (the
# island has the drinks) and a dining room, joined by wide archways. The dining room opens onto a
# patio outside with a fire pit and string lights. Furniture goes in groups that make sense: a sofa
# facing a coffee table with armchairs and a lamp, a reading chair by a bookshelf, and so on.

def orient(items, facing, gw, gh):
    """Items are laid out for seats facing 'down' in a gw x gh box. Turn them to face another way."""
    flip_y = {"top": "bottom", "bottom": "top"}
    swap = {"top": "left", "left": "top", "bottom": "right", "right": "bottom"}
    flip_x = {"left": "right", "right": "left"}
    out = []
    for f in items:
        f = dict(f)
        circ = f["shape"] == "circle"
        if facing == "up":
            f["y"] = gh - f["y"] if circ else gh - f["y"] - f["h"]
            if "back" in f: f["back"] = flip_y.get(f["back"], f["back"])
        elif facing in ("right", "left"):
            f["x"], f["y"] = f["y"], f["x"]
            if not circ: f["w"], f["h"] = f["h"], f["w"]
            if "back" in f: f["back"] = swap[f["back"]]
            if facing == "left":
                f["x"] = gh - f["x"] if circ else gh - f["x"] - f["w"]
                if "back" in f: f["back"] = flip_x.get(f["back"], f["back"])
        out.append(f)
    return out


def lounge(rnd, facing="down"):
    """Sofa facing a coffee table, an armchair or two at the sides, a lamp, all on a rug."""
    gw, gh = 270, 240
    items = [
        {"kind": "rug", "shape": "rect", "x": 0, "y": 34, "w": gw, "h": 196, "color": rnd.choice(FABRICS), "solid": False},
        {"kind": "sofa", "shape": "rect", "x": 60, "y": 0, "w": 150, "h": 52, "back": "top", "color": rnd.choice(FABRICS), "solid": True},
        {"kind": "coffeetable", "shape": "rect", "x": 85, "y": 100, "w": 100, "h": 50, "color": rnd.choice(WOODS), "solid": True},
        {"kind": "armchair", "shape": "rect", "x": 0, "y": 96, "w": 58, "h": 58, "back": "left", "color": rnd.choice(FABRICS), "solid": True},
        {"kind": "lamp", "shape": "circle", "x": 240, "y": 20, "r": 14, "reach": 8, "solid": True},
    ]
    if rnd.random() < 0.6:
        items.append({"kind": "armchair", "shape": "rect", "x": 212, "y": 96, "w": 58, "h": 58, "back": "right",
                      "color": items[3]["color"], "solid": True})
    if rnd.random() < 0.5:  # mirror left-right
        for f in items:
            f["x"] = gw - f["x"] if f["shape"] == "circle" else gw - f["x"] - f["w"]
            if f.get("back") in ("left", "right"): f["back"] = "right" if f["back"] == "left" else "left"
    items = orient(items, facing, gw, gh)
    return items, (gh, gw) if facing in ("left", "right") else (gw, gh)


def nook(rnd, side):
    """A bookshelf against the wall with a reading chair in front of it and a lamp beside."""
    gw, gh = 150, 150
    items = [
        {"kind": "shelf", "shape": "rect", "x": 0, "y": 0, "w": 150, "h": 26, "color": "#7a5a3d", "solid": True},
        {"kind": "armchair", "shape": "rect", "x": 30, "y": 78, "w": 58, "h": 58, "back": "top", "color": rnd.choice(FABRICS), "solid": True},
        {"kind": "lamp", "shape": "circle", "x": 122, "y": 104, "r": 14, "reach": 8, "solid": True},
    ]
    facing = {"top": "down", "bottom": "up", "left": "right", "right": "left"}[side]
    return orient(items, facing, gw, gh), (gh, gw) if side in ("left", "right") else (gw, gh)


def shift(items, x, y):
    return [{**f, "x": f["x"] + x, "y": f["y"] + y} for f in items]


def fits(items, area, placed, keep, pad=40):
    for f in items:
        b = bbox(f)
        if not inside(b, area):
            return False
        if f["solid"] and any(overlaps(b, k) for k in keep):
            return False
        rug = f["kind"] == "rug"
        if any(overlaps(b, bbox(o), pad) for o in placed if (o["kind"] == "rug") == rug and (o["solid"] or rug)):
            return False
    return True


def place_group(rnd, area, placed, keep, items, size, at=None, tries=150, pad=40):
    gw, gh = size
    for _ in range(tries):
        if at:
            x, y = at(rnd, gw, gh)
        else:
            x = rnd.uniform(area[0], area[0] + area[2] - gw)
            y = rnd.uniform(area[1], area[1] + area[3] - gh)
        moved = shift(items, x, y)
        if fits(moved, area, placed, keep, pad):
            placed += moved
            return moved
    return None


def place_lounge(rnd, area, placed, keep, facing=None, at=None):
    items, size = lounge(rnd, facing or rnd.choice(["down", "up", "left", "right"]))
    return place_group(rnd, area, placed, keep, items, size, at)


def place_nook(rnd, area, placed, keep, sides=("top", "bottom", "left", "right")):
    for _ in range(4):
        side = rnd.choice(sides)
        items, (gw, gh) = nook(rnd, side)

        def at(rnd, gw, gh, side=side):
            if side == "top": return rnd.uniform(area[0], area[0] + area[2] - gw), area[1]
            if side == "bottom": return rnd.uniform(area[0], area[0] + area[2] - gw), area[1] + area[3] - gh
            if side == "left": return area[0], rnd.uniform(area[1], area[1] + area[3] - gh)
            return area[0] + area[2] - gw, rnd.uniform(area[1], area[1] + area[3] - gh)
        if place_group(rnd, area, placed, keep, items, (gw, gh), at, tries=60):
            return True
    return False


def against_wall(rnd, area, placed, keep, kind, length, depth, sides=("top", "bottom", "left", "right"), extra=None, pad=30):
    """One piece (counter, sideboard, bench...) pushed up against a wall."""
    for _ in range(150):
        side = rnd.choice(sides)
        L = rnd.randint(*length) if isinstance(length, tuple) else length
        if side in ("top", "bottom"):
            w, h = L, depth
            x = rnd.uniform(area[0], area[0] + area[2] - w)
            y = area[1] if side == "top" else area[1] + area[3] - h
        else:
            w, h = depth, L
            y = rnd.uniform(area[1], area[1] + area[3] - h)
            x = area[0] if side == "left" else area[0] + area[2] - w
        f = {"kind": kind, "shape": "rect", "x": x, "y": y, "w": w, "h": h, "side": side, "solid": True, **(extra or {})}
        if fits([f], area, placed, keep, pad):
            placed.append(f)
            return f
    return None


def corner_plants(rnd, area, placed, keep, n, big=False):
    corners = [(0, 0), (1, 0), (0, 1), (1, 1)]
    rnd.shuffle(corners)
    for cx, cy in corners[:n]:
        r = rnd.randint(22, 28) if big else rnd.randint(15, 20)
        m = r + 10
        x = area[0] + m if cx == 0 else area[0] + area[2] - m
        y = area[1] + m if cy == 0 else area[1] + area[3] - m
        f = {"kind": "plant", "shape": "circle", "x": x, "y": y, "r": r, "reach": 4, "solid": True}
        if fits([f], area, placed, keep, 20):
            placed.append(f)


def free_lamps(rnd, area, placed, keep, n):
    for _ in range(n):
        place(rnd, area, placed, make_lamp, keep, pad=40)


def furnish_room(rnd, name, inner, keep, room_box, row, vibe):
    furniture = []
    special = None
    if name == "Game Room":
        special = place_shuffleboard(rnd, inner, keep)
    elif name == "Pool Hall":
        special = place_pooltable(rnd, inner, keep)
    elif name == "Fireside Den":
        special = place_fireplace(rnd, inner, keep, room_box, row)
    elif name == "Jazz Lounge":
        special = place_piano(rnd, inner, keep)
    if special:
        furniture.append(special)
    if vibe.get("signs"):
        furniture += neon_signs(rnd, room_box, row, vibe)

    if name == "Fireside Den" and special:
        # the sofa faces the fire, with the coffee table between
        fc = special["x"] + special["w"] / 2
        facing = "up" if row == 0 else "down"

        def at(rnd, gw, gh):
            x = fc - gw / 2 + rnd.uniform(-60, 60)
            gap = rnd.uniform(70, 130)
            y = special["y"] + special["h"] + gap if row == 0 else special["y"] - gap - gh
            return x, y
        if not place_lounge(rnd, inner, furniture, keep, facing, at):
            place_lounge(rnd, inner, furniture, keep)
        place_nook(rnd, inner, furniture, keep)
    elif name == "Jazz Lounge":
        place_lounge(rnd, inner, furniture, keep)
        for _ in range(2):
            place(rnd, inner, furniture, make_table, keep, pad=50)
    elif name == "Game Room":
        place_lounge(rnd, inner, furniture, keep)
        for _ in range(2):
            place(rnd, inner, furniture, make_hightable, keep, pad=60)
    elif name == "Pool Hall":
        for _ in range(rnd.randint(2, 3)):
            place(rnd, inner, furniture, make_hightable, keep, pad=60)
        against_wall(rnd, inner, furniture, keep, "bench", (120, 160), 36)
    elif name == "The Library":
        for _ in range(rnd.randint(2, 3)):
            place_nook(rnd, inner, furniture, keep)
        place_lounge(rnd, inner, furniture, keep)
        place(rnd, inner, furniture, make_table, keep, pad=50)
    elif name == "Tea Room":
        for _ in range(rnd.randint(2, 3)):
            place(rnd, inner, furniture, make_table, keep, pad=60)
        place_nook(rnd, inner, furniture, keep)
    elif name == "Wine Cellar":
        for _ in range(2):
            against_wall(rnd, inner, furniture, keep, "winerack", (120, 170), 30)
        for _ in range(2):
            place(rnd, inner, furniture, make_hightable, keep, pad=60)
        place_lounge(rnd, inner, furniture, keep)
    elif name == "Record Shop":
        for _ in range(2):
            against_wall(rnd, inner, furniture, keep, "shelf", (120, 170), 26, extra={"color": "#7a5a3d"})
        place_lounge(rnd, inner, furniture, keep)
        place(rnd, inner, furniture, make_hightable, keep, pad=60)
    else:  # Studio and anything else
        place_lounge(rnd, inner, furniture, keep)
        place_nook(rnd, inner, furniture, keep)
        place(rnd, inner, furniture, make_table, keep, pad=50)
    corner_plants(rnd, inner, furniture, keep, rnd.randint(1, 3))
    # dim rooms get more lamps, so they're cosy rather than just dark
    want = rnd.randint(2, 3) if vibe["dark"] >= 0.4 else rnd.randint(1, 2)
    free_lamps(rnd, inner, furniture, keep, max(0, want - sum(f["kind"] == "lamp" for f in furniture)))
    return furniture


HOUSE_W, PATIO_W = 2400, 520
W = HOUSE_W + PATIO_W
AREA_VIBE = {
    "Entry Hall": {"dark": 0.25, "tint": "warm"},
    "Kitchen": {"dark": 0.12, "tint": "warm"},
    "Dining Room": {"dark": 0.32, "tint": "warm"},
    "Patio": {"dark": 0.5, "tint": "cool", "outdoor": True},
}


def gen_house(seed=None):
    rnd = random.Random(seed)
    Y0, Y1 = ROOM_H, H - ROOM_H          # the shared middle of the house
    c1 = rnd.randint(560, 660)            # hall | kitchen
    c2 = c1 + rnd.randint(860, 960)       # kitchen | dining room
    cuts_by_row = [[0] + [round(i * HOUSE_W / 3 + rnd.randint(-120, 120)) for i in (1, 2)] + [HOUSE_W] for _ in (0, 1)]
    by_width = sorted(((row, i) for row in (0, 1) for i in range(3)),
                      key=lambda ri: cuts_by_row[ri[0]][ri[1] + 1] - cuts_by_row[ri[0]][ri[1]], reverse=True)
    extra = rnd.sample([n for n in ROOM_NAMES if n not in FEATURED + ["Game Room", "Pool Hall"]], 2)
    rest = FEATURED + extra
    rnd.shuffle(rest)
    name_at = {by_width[0]: "Game Room", by_width[1]: "Pool Hall"}
    for slot, name in zip(by_width[2:], rest):
        name_at[slot] = name

    rooms, common_keep = [], []
    for row in (0, 1):
        cuts = cuts_by_row[row]
        y = 0 if row == 0 else H - ROOM_H
        for i in range(3):
            x, w = cuts[i], cuts[i + 1] - cuts[i]
            name = name_at[(row, i)]
            vibe = ROOM_VIBE.get(name, {"dark": 0.15, "tint": "warm"})
            # the door opens onto the middle of the house, away from where its rooms meet
            for _ in range(200):
                dx = rnd.randint(x + 90, x + w - 90 - DOOR)
                if all(abs(dx + DOOR / 2 - c) > DOOR / 2 + 70 for c in (c1, c2)):
                    break
            dy = y + ROOM_H - WALL if row == 0 else y
            if row == 0:
                keep = [(dx - 40, dy - 150, DOOR + 80, 150 + WALL)]
                common_keep.append((dx - 40, dy + WALL, DOOR + 80, 150))
            else:
                keep = [(dx - 40, dy, DOOR + 80, 150 + WALL)]
                common_keep.append((dx - 40, dy - 150, DOOR + 80, 150))
            if name == "Pool Hall":  # the pool table needs more of the room: a narrower path from the door
                keep[0] = (dx - 40, dy - 110, DOOR + 80, 110 + WALL) if row == 0 else (dx - 40, dy, DOOR + 80, 110 + WALL)
            inner = (x + WALL + 6, y + WALL + 6, w - 2 * WALL - 12, ROOM_H - 2 * WALL - 12)
            rooms.append({
                "id": f"r{len(rooms)}", "name": name, "vibe": vibe, "x": x, "y": y, "w": w, "h": ROOM_H,
                "floor": rnd.choice(FLOORS), "door": {"x": dx, "y": dy, "w": DOOR, "h": WALL},
                "furniture": furnish_room(rnd, name, inner, keep, (x, y, w, ROOM_H), row, vibe),
            })

    # walls of the shared middle, with wide archways between its parts and a door out to the patio
    walls, ARCH = [], 210
    walls.append({"x": 0, "y": Y0, "w": WALL, "h": Y1 - Y0})

    def wall_with_gap(x, gap_y, gap_h):
        walls.append({"x": x, "y": Y0, "w": WALL, "h": gap_y - Y0})
        walls.append({"x": x, "y": gap_y + gap_h, "w": WALL, "h": Y1 - gap_y - gap_h})
        common_keep.append((x - 110, gap_y - 10, WALL + 220, gap_h + 20))
    for c in (c1, c2):
        wall_with_gap(c - WALL / 2, rnd.randint(Y0 + 70, Y1 - 70 - ARCH), ARCH)
    patio_gap = rnd.randint(Y0 + 80, Y1 - 80 - 180)
    wall_with_gap(HOUSE_W - WALL, patio_gap, 180)

    areas = []

    def area(name, x, y, w, h, floor):
        a = {"id": f"a{len(areas)}", "name": name, "x": x, "y": y, "w": w, "h": h, "floor": floor, "vibe": AREA_VIBE[name]}
        areas.append(a)
        return a
    hall = area("Entry Hall", 0, Y0, c1 - WALL / 2, Y1 - Y0, "#f3e7d9")
    kitchen = area("Kitchen", c1 + WALL / 2, Y0, c2 - c1 - WALL, Y1 - Y0, "#e3edf0")
    dining = area("Dining Room", c2 + WALL / 2, Y0, HOUSE_W - WALL - c2 - WALL / 2, Y1 - Y0, "#f5edd6")
    patio = area("Patio", HOUSE_W, 0, PATIO_W, H, "deck")
    inner_of = lambda a, m=10: (a["x"] + m + (WALL if a is hall else 0), a["y"] + m, a["w"] - 2 * m - (WALL if a is hall else 0), a["h"] - 2 * m)
    common = []

    # entry hall: a runner rug, console table, coat rack, a bench, plants
    hi = inner_of(hall)
    common.append({"kind": "rug", "shape": "rect", "x": hi[0] + 30, "y": hall["y"] + hall["h"] / 2 - 50, "w": hi[2] - 60, "h": 100,
                   "color": rnd.choice(FABRICS), "solid": False})
    against_wall(rnd, hi, common, common_keep, "console", (110, 140), 30, sides=("left",))
    against_wall(rnd, hi, common, common_keep, "bench", (110, 140), 36, sides=("top", "bottom"))
    for _ in range(80):
        cx, cy = rnd.choice([hi[0] + 30, hi[0] + hi[2] - 30]), rnd.choice([hi[1] + 30, hi[1] + hi[3] - 30])
        rack = {"kind": "coatrack", "shape": "circle", "x": cx, "y": cy, "r": 14, "reach": 6, "solid": True}
        if fits([rack], hi, common, common_keep, 30):
            common.append(rack)
            break
    corner_plants(rnd, hi, common, common_keep, 2, big=True)
    free_lamps(rnd, hi, common, common_keep, 1)

    # kitchen: the island (drinks on it, stools both sides), counters and a fridge along the walls
    ki = inner_of(kitchen)
    iw, ih = rnd.randint(300, 360), 70
    island = {"kind": "island", "shape": "rect", "x": kitchen["x"] + kitchen["w"] / 2 - iw / 2 + rnd.uniform(-60, 60),
              "y": kitchen["y"] + kitchen["h"] / 2 - ih / 2 + rnd.uniform(-40, 40), "w": iw, "h": ih, "solid": True}
    common.append(island)
    common_keep.append((island["x"] - 20, island["y"] - 60, iw + 40, ih + 120))  # room for the stools
    for _ in range(rnd.randint(2, 3)):
        against_wall(rnd, ki, common, common_keep, "counter", (160, 260), 42, sides=("top", "bottom"))
    against_wall(rnd, ki, common, common_keep, "fridge", 62, 52, sides=("top", "bottom"))
    corner_plants(rnd, ki, common, common_keep, 1)

    # dining room: a long table in the middle, a sideboard, plants in the corners
    di = inner_of(dining)
    tw, th = rnd.randint(260, 320), 90
    table = {"kind": "diningtable", "shape": "rect", "x": dining["x"] + dining["w"] / 2 - tw / 2 + rnd.uniform(-40, 40),
             "y": dining["y"] + dining["h"] / 2 - th / 2 + rnd.uniform(-60, 60), "w": tw, "h": th,
             "seats": rnd.choice([3, 4]), "color": rnd.choice(WOODS), "solid": True}
    if fits([table], di, common, common_keep, 0):
        common.append(table)
        common_keep.append((table["x"] - 30, table["y"] - 50, tw + 60, th + 100))  # the chairs
    against_wall(rnd, di, common, common_keep, "sideboard", (140, 190), 36, sides=("top", "bottom"))
    corner_plants(rnd, di, common, common_keep, rnd.randint(2, 3), big=True)
    free_lamps(rnd, di, common, common_keep, 1)

    # patio: a fire pit with chairs round it, string lights overhead, bushes along the fence
    px, pw = HOUSE_W, PATIO_W
    fy = rnd.uniform(Y0 + 60, Y1 - 60)
    pit = {"kind": "firepit", "shape": "circle", "x": px + pw / 2 + rnd.uniform(-30, 30), "y": fy, "r": 38, "reach": 4, "solid": True}
    common.append(pit)
    for k in range(rnd.randint(3, 4)):
        a = k / 4 * math.pi * 2 + rnd.uniform(-0.3, 0.3)
        cx, cy = pit["x"] + math.cos(a) * 120, pit["y"] + math.sin(a) * 120
        back = ["right", "bottom", "left", "top"][round(((a % (2 * math.pi)) / (math.pi / 2))) % 4]
        common.append({"kind": "armchair", "shape": "rect", "x": cx - 29, "y": cy - 29, "w": 58, "h": 58, "back": back,
                       "color": rnd.choice(FABRICS), "solid": True, "outdoor": True})
    pi = (px + 20, 20, pw - 40, H - 40)
    patio_keep = common_keep + [(HOUSE_W - 10, patio_gap - 20, 140, 220), (pit["x"] - 170, pit["y"] - 170, 340, 340)]
    for _ in range(rnd.randint(7, 10)):
        place(rnd, pi, common, lambda r, a: {"kind": "bush", "shape": "circle", "x": rnd.choice([a[0] + 26, a[0] + a[2] - 26, r.uniform(a[0] + 30, a[0] + a[2] - 30)]),
                                             "y": r.uniform(a[1] + 26, a[1] + a[3] - 26), "r": r.randint(22, 32), "reach": 4, "solid": True},
              patio_keep, pad=30)
    for _ in range(2):
        against_wall(rnd, pi, common, patio_keep, "bench", (110, 150), 36, sides=("right",))
    # string lights zig-zag between posts along both long sides
    posts = []
    for k, yy in enumerate(range(60, H - 40, 220)):
        posts.append([px + (36 if k % 2 == 0 else pw - 36), yy])
    common.append({"kind": "stringlights", "shape": "rect", "x": px, "y": 0, "w": 0, "h": 0, "points": posts, "solid": False})
    for x0, y0, w0, h0 in ((px, 0, pw, 8), (px, H - 8, pw, 8), (W - 8, 0, 8, H)):
        common.append({"kind": "fence", "shape": "rect", "x": x0, "y": y0, "w": w0, "h": h0, "solid": False})

    return {"w": W, "h": H, "wall": WALL, "rooms": rooms, "walls": walls, "areas": areas,
            "lobby": {"x": hall["x"] + WALL, "y": hall["y"], "w": hall["w"] - WALL, "h": hall["h"], "furniture": common}}



# ---------------------------------------------------------------- the open plan
# One big room, so the only thing between you and anyone else is distance. It's split into areas by
# what's in them (and the floor underneath), not by walls: a library corner, the fireside, the pool
# table, the shuffleboard, the jazz corner with the piano, and the kitchen island in the middle where
# the drinks are. Each area has its own music, which fades as you walk away from it. For a private
# chat there are three small snugs with doors: one at each end and one in the middle of the top wall.
OPEN_W, OPEN_H = 2800, 1700
SNUG_W, SNUG_H = 340, 360
ZONE_VIBE = {
    "Pool Hall": {"tint": "warm", "neon": ["#ff4fa3", "#00e5ff"], "signs": ["POOL", "8 BALL", "CUES"]},
    "Game Room": {"tint": "cool", "neon": ["#00e5ff", "#b46cff"], "signs": ["GAME ON", "ARCADE"]},
    "Fireside Den": {"tint": "warm"},
    "The Library": {"tint": "warm"},
    "Jazz Lounge": {"tint": "warm"},
}
ZONE_FLOOR = {"Pool Hall": "#ebe5f1", "Game Room": "#e3edf0", "Fireside Den": "#f0e1dc",
              "The Library": "#f5edd6", "Jazz Lounge": "#e9ecdf", "Kitchen": "#e3edf0"}


def gen_open(seed=None):
    rnd = random.Random(seed)
    Wd, Hd = OPEN_W, OPEN_H
    walls = [{"x": 0, "y": 0, "w": Wd, "h": WALL}, {"x": 0, "y": Hd - WALL, "w": Wd, "h": WALL},
             {"x": 0, "y": 0, "w": WALL, "h": Hd}, {"x": Wd - WALL, "y": 0, "w": WALL, "h": Hd}]
    keep_all = []   # paths into the snugs, kept clear in the big room

    # ---- the snugs: small private rooms with doors
    rooms = []

    def snug(x, y, w, h, door):
        dx, dy, dw, dh = door
        rooms.append({"id": f"r{len(rooms)}", "name": "Snug", "quiet": True, "vibe": {"dark": 0.4, "tint": "warm"},
                      "x": x, "y": y, "w": w, "h": h, "floor": rnd.choice(FLOORS),
                      "door": {"x": dx, "y": dy, "w": dw, "h": dh}, "furniture": []})
        return rooms[-1]
    cy = Hd / 2 + rnd.randint(-60, 60)
    sy = cy - SNUG_H / 2
    left = snug(0, sy, SNUG_W, SNUG_H, (SNUG_W - WALL, cy - DOOR / 2, WALL, DOOR))
    right = snug(Wd - SNUG_W, sy, SNUG_W, SNUG_H, (Wd - SNUG_W, cy - DOOR / 2, WALL, DOOR))
    mx = Wd / 2 - SNUG_W / 2 + rnd.randint(-80, 80)
    mid = snug(mx, 0, SNUG_W, SNUG_H - 40, (mx + SNUG_W / 2 - DOOR / 2, SNUG_H - 40 - WALL, DOOR, WALL))
    keep_all += [(SNUG_W, cy - 100, 160, 200), (Wd - SNUG_W - 160, cy - 100, 160, 200),
                 (mx + SNUG_W / 2 - 100, SNUG_H - 40, 200, 160)]
    for r in rooms:
        inner = (r["x"] + WALL + 6, r["y"] + WALL + 6, r["w"] - 2 * WALL - 12, r["h"] - 2 * WALL - 12)
        d = r["door"]
        keep = [(d["x"] - 110, d["y"] - 40, 220 + d["w"], d["h"] + 80)] if d["h"] > d["w"] else \
               [(d["x"] - 40, d["y"] - 110, d["w"] + 80, 220 + d["h"])]
        furn = r["furniture"]
        if not place_lounge(rnd, inner, furn, keep):
            place(rnd, inner, furn, make_sofa, keep)
            place(rnd, inner, furn, make_armchair, keep)
        corner_plants(rnd, inner, furn, keep, 1)
        free_lamps(rnd, inner, furn, keep, max(0, 1 - sum(f["kind"] == "lamp" for f in furn)))

    # ---- the areas of the big room
    M = WALL + 8
    top_y, bot_y = M, Hd - 600 + 20
    zh = 600 - 20 - M
    corners = {"TL": (M, top_y, mx - 40 - M, zh), "TR": (mx + SNUG_W + 40, top_y, Wd - M - (mx + SNUG_W + 40), zh),
               "BL": (M, bot_y, 1080 - M, zh), "BR": (1720, bot_y, Wd - M - 1720, zh)}
    names = ["The Library", "Fireside Den", "Pool Hall", "Game Room"]
    rnd.shuffle(names)
    zone_rect = dict(zip(names, corners.values()))
    zone_rect["Jazz Lounge"] = (1080, bot_y, 640, zh)
    common, zones, areas = [], [], []
    areas.append({"id": "a0", "name": "Hall", "x": 0, "y": 0, "w": Wd, "h": Hd, "floor": "#f3e7d9",
                  "vibe": {"dark": 0.4, "tint": "warm"}})

    for name, (zx, zy, zw, zh_) in zone_rect.items():
        top = zy < Hd / 2
        wall_side = "top" if top else "bottom"
        area = (zx, zy, zw, zh_)
        keep = list(keep_all)
        placed = []
        if name == "Pool Hall":
            f = place_pooltable(rnd, area, keep)
            if f: placed.append(f)
            for _ in range(2):
                place(rnd, area, placed, make_hightable, keep, pad=60)
            against_wall(rnd, area, placed, keep, "bench", (120, 160), 36, sides=(wall_side,))
        elif name == "Game Room":
            f = place_shuffleboard(rnd, area, keep)
            if f: placed.append(f)
            place_lounge(rnd, area, placed, keep)
            place(rnd, area, placed, make_hightable, keep, pad=60)
        elif name == "Fireside Den":
            w, h = 130, 36
            fx = zx + zw / 2 - w / 2 + rnd.uniform(-zw * 0.2, zw * 0.2)
            fy = WALL if top else Hd - WALL - h
            fire = {"kind": "fireplace", "shape": "rect", "x": fx, "y": fy, "w": w, "h": h,
                    "facing": "down" if top else "up", "solid": True}
            placed.append(fire)
            fc = fx + w / 2

            def at(rnd, gw, gh):
                gap = rnd.uniform(70, 130)
                return fc - gw / 2 + rnd.uniform(-50, 50), (fy + h + gap if top else fy - gap - gh)
            if not place_lounge(rnd, area, placed, keep, "up" if top else "down", at):
                place_lounge(rnd, area, placed, keep)
            place_nook(rnd, area, placed, keep, sides=(wall_side,))
        elif name == "The Library":
            for _ in range(3):
                place_nook(rnd, area, placed, keep, sides=(wall_side, "left" if zx < Wd / 2 else "right"))
            place_lounge(rnd, area, placed, keep)
        elif name == "Jazz Lounge":
            f = place_piano(rnd, area, keep)
            if f: placed.append(f)
            place_lounge(rnd, area, placed, keep)  # somewhere to sit and listen
        # the area's stereo: its music comes from here, and anyone can turn it up or down
        # (kept clear of where the neon signs will hang)
        if ZONE_VIBE[name].get("signs"):
            wy = 0 if top else Hd - 120
            keep += [(zx + zw * f - 120, wy, 240, 120) for f in (0.3, 0.72)]
        stereo = against_wall(rnd, area, placed, keep, "stereo", 80, 34, sides=(wall_side,), pad=40) or \
            against_wall(rnd, area, placed, keep, "stereo", 80, 34, pad=40)
        corner_plants(rnd, area, placed, keep, 1)
        free_lamps(rnd, area, placed, keep, max(0, 2 - sum(f["kind"] == "lamp" for f in placed)))
        vibe = ZONE_VIBE[name]
        if vibe.get("signs"):  # glowing signs on the wall behind the area
            texts = rnd.sample(vibe["signs"], 2)
            for i, t in enumerate(texts):
                placed.append({"kind": "neonsign", "shape": "rect", "x": zx + zw * (0.3 + 0.42 * i),
                               "y": WALL / 2 if top else Hd - WALL / 2, "w": 0, "h": 0, "text": t,
                               "color": vibe["neon"][i % 2], "solid": False})
        common += placed
        # where the area's music comes from, and a patch of floor that marks it out
        mus = stereo or next((f for f in placed if f["kind"] in ("piano", "fireplace", "pooltable", "shuffleboard")), None)
        cx_, cy_ = (mus["x"] + mus["w"] / 2, mus["y"] + mus["h"] / 2) if mus else (zx + zw / 2, zy + zh_ / 2)
        if stereo:
            stereo["zone"] = f"z{len(zones)}"
        zones.append({"id": f"z{len(zones)}", "name": name, "x": cx_, "y": cy_, "r": 260, "vibe": vibe,
                      "rect": [zx, zy, zw, zh_], "strip": [zx + 30, WALL + 4 if top else Hd - WALL - 4, zx + zw - 30]})
        areas.append({"id": f"a{len(areas)}", "name": name, "x": zx - 8, "y": zy - 8 if top else zy, "w": zw + 16,
                      "h": zh_ + 8, "floor": ZONE_FLOOR[name]})

    # ---- the middle: the kitchen island with the drinks, standing tables round it
    iw, ih = rnd.randint(300, 360), 70
    ix, iy = Wd / 2 - iw / 2 + rnd.uniform(-120, 120), Hd / 2 - ih / 2 + rnd.uniform(-30, 30)
    island = {"kind": "island", "shape": "rect", "x": ix, "y": iy, "w": iw, "h": ih, "solid": True}
    common.append(island)
    areas.append({"id": f"a{len(areas)}", "name": "Kitchen", "x": ix - 120, "y": iy - 110, "w": iw + 240, "h": ih + 220,
                  "floor": ZONE_FLOOR["Kitchen"]})
    mid_band = (SNUG_W + 40, 620, Wd - 2 * SNUG_W - 80, Hd - 1240)
    keep = keep_all + [(ix - 30, iy - 70, iw + 60, ih + 140)]
    for _ in range(rnd.randint(4, 6)):
        place(rnd, mid_band, common, make_hightable, keep, pad=110)
    for _ in range(rnd.randint(4, 6)):  # plants along the walls between the areas
        p = {"kind": "plant", "shape": "circle", "x": rnd.uniform(M + 30, Wd - M - 30), "y": rnd.choice([M + 30, Hd - M - 30]), "r": rnd.randint(18, 24),
             "reach": 4, "solid": True}
        if fits([p], (M, M, Wd - 2 * M, Hd - 2 * M), common, keep_all + [(r["x"], r["y"], r["w"], r["h"]) for r in rooms], 40):
            common.append(p)

    return {"w": Wd, "h": Hd, "wall": WALL, "layout": "open", "rooms": rooms, "walls": walls, "areas": areas,
            "zones": zones, "lobby": {"x": SNUG_W + 80, "y": 640, "w": Wd - 2 * SNUG_W - 160, "h": Hd - 1280,
                                      "furniture": common}}


LAYOUT = os.environ.get("LAYOUT", "open")   # "open" (one big room) or "house"


def gen_world(seed=None):
    return gen_house(seed) if LAYOUT == "house" else gen_open(seed)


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
    for r in world["rooms"] + [None]:
        for f in (r["furniture"] if r else world["lobby"]["furniture"]):
            if f["kind"] == "shuffleboard":
                return r, f
    return None, None


WORLD = gen_world(os.environ.get("WORLD_SEED"))
WORLD["id"] = uuid.uuid4().hex[:8]  # changes on every restart, so clients know the layout changed
ROOM_IDS = {r["id"] for r in WORLD["rooms"]}

# Every piece of furniture gets an id; the lighter pieces can be pushed around, and where they end
# up is shared with everyone (and given to people who join later).
MOVABLE = {"armchair", "sofa", "coffeetable", "table", "hightable", "plant", "lamp", "bench"}
ITEMS = {}
for _f in [f for r in WORLD["rooms"] for f in r["furniture"]] + WORLD["lobby"]["furniture"]:
    _f["id"] = f"f{len(ITEMS)}"
    _f["movable"] = _f["kind"] in MOVABLE
    ITEMS[_f["id"]] = _f
# stereo volume for each area (0 = off, 1 = loud)
STEREO = {z["id"]: 0.7 for z in WORLD.get("zones", [])}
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


def votes_needed():
    """Votes to remove someone: a third of everyone else in the room, but never fewer than 2."""
    others = len(peers) - 1
    return max(2, math.ceil(others / 3))


def vote_out(voter, target):
    """Count a vote to remove someone. Returns a message for the voter."""
    t = peers.get(target)
    if t is None or target == voter:
        return {"ok": False}
    t["votes"].add(voter)
    t["votes"] &= set(peers)  # people who left don't count
    got, need = len(t["votes"]), votes_needed()
    print(f"REPORT {peers[voter]['info']['name']!r} voted to remove {t['info']['name']!r} "
          f"(ip {t['ip']}) {got}/{need}", flush=True)
    if got < need:
        return {"ok": True, "removed": False, "votes": got, "need": need}
    if t["ip"]:
        banned[t["ip"]] = time.time() + BAN_FOR
    print(f"REMOVED {t['info']['name']!r} (ip {t['ip']})", flush=True)
    name = t["info"]["name"]
    remove_peer(target)
    broadcast({"type": "removed", "name": name})
    return {"ok": True, "removed": True}


def reaper():
    while True:
        time.sleep(5)
        with lock:
            now = time.time()
            for pid in [k for k, v in peers.items() if now - v["seen"] > STALE_AFTER]:
                remove_peer(pid)


# ---------------------------------------------------------------- cats
# A few cats live here. They wander about, sit and wash, curl up somewhere cosy for a nap (by the
# fire, on a sofa, on a rug) and come over to people now and then. Click one to pet it: it purrs,
# and for a while it follows whoever petted it. The server decides where they go so everyone sees
# the same cats; each move is sent as "walk from A to B between these times" and clients animate it.
CAT_KINDS = [("Miso", "ginger"), ("Pepper", "black"), ("Biscuit", "grey"), ("Mochi", "white"), ("Toast", "tabby")]
CAT_COUNT = 3


def _blocked_point(x, y):
    m = WALL + 20
    if x < m or y < m or x > WORLD["w"] - m or y > WORLD["h"] - m:
        return True
    for r in WORLD["rooms"]:
        if r["x"] - 30 < x < r["x"] + r["w"] + 30 and r["y"] - 30 < y < r["y"] + r["h"] + 30:
            return True
    for w in WORLD.get("walls", []):
        if w["x"] - 20 < x < w["x"] + w["w"] + 20 and w["y"] - 20 < y < w["y"] + w["h"] + 20:
            return True
    for f in WORLD["lobby"]["furniture"]:  # cats hop onto most things, but not the game tables
        if f["kind"] in ("pooltable", "shuffleboard", "island", "counter", "fridge") and \
                f["x"] - 10 < x < f["x"] + f["w"] + 10 and f["y"] - 10 < y < f["y"] + f["h"] + 10:
            return True
    return False


def _clear_path(x0, y0, x1, y1):
    n = max(1, int(math.hypot(x1 - x0, y1 - y0) / 20))
    return all(not _blocked_point(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n) for i in range(n + 1))


def _cosy_spots():
    """Places a cat might curl up: in front of the fire, on sofas and armchairs, on rugs, the piano."""
    out = []
    for f in WORLD["lobby"]["furniture"]:
        k = f["kind"]
        if k == "fireplace":
            out += [(f["x"] + f["w"] / 2 + dx, (f["y"] + f["h"] + 55) if f.get("facing") == "down" else (f["y"] - 55)) for dx in (-40, 0, 40)]
        elif k == "firepit":
            out.append((f["x"] + 70, f["y"] + 20))
        elif k in ("sofa", "armchair", "bench", "piano", "coffeetable"):
            out.append((f["x"] + f["w"] / 2, f["y"] + f["h"] / 2))
        elif k == "rug":
            out.append((f["x"] + f["w"] * random.uniform(0.25, 0.75), f["y"] + f["h"] * random.uniform(0.25, 0.75)))
    return out


cats = []

# The cats' food bowl, on the floor at one end of the kitchen island. Cats get hungry every so often
# (hungry_at); a hungry cat hangs about the bowl and the people nearby meowing until someone fills
# it. A full bowl feeds three cats.
BOWL = {"x": 0, "y": 0, "food": 0}
BOWL_PORTIONS = 3


def place_bowl():
    isl = next((f for f in WORLD["lobby"]["furniture"] if f["kind"] in ("island", "bar")), None)
    if not isl:
        BOWL.update(x=WORLD["w"] / 2, y=WORLD["h"] / 2)
        return
    def free(x, y):
        if _blocked_point(x, y):
            return False
        return not any(f["shape"] == "rect" and f["x"] - 25 < x < f["x"] + f["w"] + 25 and f["y"] - 25 < y < f["y"] + f["h"] + 25
                       for f in WORLD["lobby"]["furniture"] if f["kind"] not in ("rug",))
    cy = isl["y"] + isl["h"] / 2
    for x, y in [(isl["x"] - 50, cy), (isl["x"] + isl["w"] + 50, cy), (isl["x"] - 50, cy + 40), (isl["x"] + isl["w"] + 50, cy - 40),
                 (isl["x"] - 90, cy), (isl["x"] + isl["w"] + 90, cy)]:
        if free(x, y):
            BOWL.update(x=x, y=y)
            return
    BOWL.update(x=isl["x"] - 50, y=cy)


def bowl_spot(c):
    """Where this cat stands to eat: round the bowl, each cat on its own side."""
    a = int(c["id"][1:]) * 2.1
    return BOWL["x"] + math.cos(a) * 26, BOWL["y"] + math.sin(a) * 26


def cat_pos(c, now):
    if now >= c["t1"] or c["t1"] <= c["t0"]:
        return c["tx"], c["ty"]
    k = (now - c["t0"]) / (c["t1"] - c["t0"])
    return c["x"] + (c["tx"] - c["x"]) * k, c["y"] + (c["ty"] - c["y"]) * k


def cat_public(c):
    return {**{k: c[k] for k in ("id", "name", "coat", "x", "y", "tx", "ty", "t0", "t1", "mode", "follow")},
            "hungry": time.time() >= c["hungry_at"]}


def cat_walk(c, now, tx, ty, then, then_for, speed=None):
    x, y = cat_pos(c, now)
    sp = speed or random.uniform(45, 75)
    c.update(x=x, y=y, tx=tx, ty=ty, t0=now, t1=now + math.hypot(tx - x, ty - y) / sp, mode="walk",
             then=then, then_for=then_for)
    c["until"] = c["t1"]


def cat_rest(c, now, mode, secs):
    x, y = cat_pos(c, now)
    c.update(x=x, y=y, tx=x, ty=y, t0=now, t1=now, mode=mode, until=now + secs)


def cat_target(c, now, near=None, radius=500):
    x, y = cat_pos(c, now)
    for _ in range(40):
        if near:
            tx, ty = near
        else:
            a = random.uniform(0, math.tau)
            d = random.uniform(120, radius)
            tx, ty = x + math.cos(a) * d, y + math.sin(a) * d
        if not _blocked_point(tx, ty) and _clear_path(x, y, tx, ty):
            return tx, ty
        near = None
    return None


def cat_toward(c, now, goal):
    """A reachable spot that gets the cat closer to goal, for when it can't walk straight there."""
    x, y = cat_pos(c, now)
    d0 = math.hypot(goal[0] - x, goal[1] - y)
    best, bd = None, d0 - 40
    for _ in range(80):
        a = random.uniform(0, math.tau)
        r = random.uniform(80, 450)
        tx, ty = x + math.cos(a) * r, y + math.sin(a) * r
        d = math.hypot(goal[0] - tx, goal[1] - ty)
        if d < bd and not _blocked_point(tx, ty) and _clear_path(x, y, tx, ty):
            best, bd = (tx, ty), d
    if best:
        return best
    return cat_target(c, now)  # stuck: shuffle somewhere else and try again from there


def cat_decide(c, now):
    """The cat has finished what it was doing: what next?"""
    if c["mode"] == "walk":  # arrived
        if c.get("then") == "eat":
            if BOWL["food"] > 0 and math.hypot(c["tx"] - BOWL["x"], c["ty"] - BOWL["y"]) < 60:
                BOWL["food"] -= 1
                c["hungry_at"] = now + random.uniform(600, 1200)
                broadcast({"type": "bowl", "bowl": dict(BOWL)})
                return cat_rest(c, now, "eat", 9)
            return cat_rest(c, now, "hungry", random.uniform(6, 10))  # someone else got there first
        return cat_rest(c, now, c.get("then") or "sit", c.get("then_for") or random.uniform(3, 8))
    if c.get("follow") and now < c.get("follow_until", 0) and c.get("follow_at"):
        fx, fy = c["follow_at"]
        x, y = cat_pos(c, now)
        d = math.hypot(fx - x, fy - y)
        if d > 90:
            k = (d - 60) / d
            t = cat_target(c, now, (x + (fx - x) * k, y + (fy - y) * k))
            if t:
                return cat_walk(c, now, *t, "sit", random.uniform(1.5, 3), speed=random.uniform(90, 130))
        return cat_rest(c, now, "sit", 1.5)
    c["follow"] = None
    if now >= c["hungry_at"]:  # food first
        x, y = cat_pos(c, now)
        spot = bowl_spot(c)
        far = math.hypot(x - spot[0], y - spot[1]) > 60
        if far:  # head for the bowl, a leg at a time if there's furniture in the way
            if _clear_path(x, y, *spot) and not _blocked_point(*spot):
                return cat_walk(c, now, *spot, "eat" if BOWL["food"] > 0 else "hungry",
                                9 if BOWL["food"] > 0 else random.uniform(8, 14), speed=random.uniform(80, 110))
            t = cat_toward(c, now, spot)
            if t:
                return cat_walk(c, now, *t, "hungry", 0.6, speed=random.uniform(80, 110))
        elif BOWL["food"] > 0:
            return cat_walk(c, now, *spot, "eat", 9)
        elif random.random() < 0.3:  # empty bowl: mill about it meowing
            t = cat_target(c, now, None, radius=160)
            if t:
                return cat_walk(c, now, *t, "hungry", random.uniform(5, 9))
        return cat_rest(c, now, "hungry", random.uniform(8, 14))
    roll = random.random()
    if roll < 0.3:  # off for a nap somewhere cosy
        spots = _cosy_spots()
        random.shuffle(spots)
        for s in spots[:8]:
            t = cat_target(c, now, s)
            if t and t == s:
                return cat_walk(c, now, *t, "sleep", random.uniform(30, 80))
    if roll < 0.45:
        return cat_rest(c, now, "groom", random.uniform(4, 9))
    t = cat_target(c, now)
    if t:
        return cat_walk(c, now, *t, random.choice(["sit", "sit", "groom"]), random.uniform(3, 10))
    return cat_rest(c, now, "sit", 3)


def make_cats():
    rnd = random.Random()
    now = time.time()
    for i, (name, coat) in enumerate(rnd.sample(CAT_KINDS, CAT_COUNT)):
        for _ in range(200):
            x, y = rnd.uniform(100, WORLD["w"] - 100), rnd.uniform(100, WORLD["h"] - 100)
            if not _blocked_point(x, y):
                break
        c = {"id": f"c{i}", "name": name, "coat": coat, "x": x, "y": y, "tx": x, "ty": y, "t0": now, "t1": now,
             "mode": "sit", "until": now + rnd.uniform(1, 6), "follow": None,
             "hungry_at": now + rnd.uniform(180, 420) + i * 120}
        cats.append(c)


def cat_action(pid, name, data):
    if data.get("action") == "fill":
        BOWL["food"] = BOWL_PORTIONS
        now = time.time()
        for c in cats:  # hungry cats come running
            if c["mode"] == "hungry":
                c["until"] = now
        return {"type": "bowl", "bowl": dict(BOWL), "by": name}
    c = next((c for c in cats if c["id"] == data.get("id")), None)
    if not c:
        return None
    now = time.time()
    act = data.get("action")
    if act == "pet":
        cat_rest(c, now, "purr", 6)
        c.update(follow=pid, follow_until=now + 40, follow_at=None)
        return {"type": "cat", "cat": cat_public(c), "now": now, "petted_by": name}
    if act == "here" and c.get("follow") == pid:  # the person it's following says where they are
        try:
            c["follow_at"] = (float(data["x"]), float(data["y"]))
        except (KeyError, TypeError, ValueError):
            pass
    return None


def cat_loop():
    while True:
        time.sleep(0.25)
        with lock:
            now = time.time()
            changed = False
            for c in cats:
                if c["follow"] and c["follow"] not in peers:
                    c["follow"] = None
                if now >= c["until"]:
                    cat_decide(c, now)
                    changed = True
                    if peers:
                        broadcast({"type": "cat", "cat": cat_public(c), "now": now})
            if changed:
                lock.notify_all()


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
        if url.path == "/demo":  # the same page, with pretend guests (public/demo.js)
            self.path = "/index.html"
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

    def _ip(self):
        # Render sits behind a proxy: the visitor's address is the first one it forwards
        fwd = self.headers.get("X-Forwarded-For", "")
        return fwd.split(",")[0].strip() or self.client_address[0]

    def do_POST(self):
        path = urlparse(self.path).path
        data = self._body()
        if path == "/join":
            until = banned.get(self._ip(), 0)
            if until > time.time():
                return self._json({"error": "removed",
                                   "message": "You were removed from this party by other guests. Try again tomorrow."}, 403)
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
                peers[pid] = {"info": info, "queue": [], "seen": time.time(), "ip": self._ip(), "votes": set()}
                broadcast({"type": "peer-joined", "peer": info}, except_id=pid)
                lock.notify_all()
                return self._json({"id": pid, "peers": existing, "world": WORLD, "doors": doors,
                                   "game": game_public(), "sb": SB, "pool": pool_public(), "pc": PC, "ice": ice,
                                   "stereo": STEREO, "cats": [cat_public(c) for c in cats], "bowl": BOWL, "now": time.time()})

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
            elif path == "/item":       # someone pushed a piece of furniture
                f = ITEMS.get(data.get("id"))
                try:
                    x, y = float(data["x"]), float(data["y"])
                except (KeyError, TypeError, ValueError):
                    f = None
                if f and f["movable"]:
                    f["x"] = min(max(x, 0.0), WORLD["w"])
                    f["y"] = min(max(y, 0.0), WORLD["h"])
                    broadcast({"type": "item", "id": f["id"], "x": f["x"], "y": f["y"]}, except_id=data["from"])
            elif path == "/cat":
                msg = cat_action(data["from"], name, data)
                if msg:  # whoever filled the bowl already knows
                    broadcast(msg, except_id=data["from"] if msg["type"] == "bowl" else None)
            elif path == "/stereo" and data.get("zone") in STEREO:
                try:
                    STEREO[data["zone"]] = min(max(float(data.get("vol", 0)), 0.0), 1.0)
                except (TypeError, ValueError):
                    pass
                broadcast({"type": "stereo", "zone": data["zone"], "vol": STEREO[data["zone"]], "name": name},
                          except_id=data["from"])
            elif path == "/remove":     # a vote to remove someone
                res = vote_out(data["from"], data.get("id"))
                lock.notify_all()
                return self._json(res)
            elif path == "/leave":
                remove_peer(data["from"])
            else:
                return self._json({"error": "not found"}, 404)
            lock.notify_all()
        self._json({"ok": True})


if __name__ == "__main__":
    threading.Thread(target=reaper, daemon=True).start()
    place_bowl()
    make_cats()
    threading.Thread(target=cat_loop, daemon=True).start()
    print(f"Proximity chat running at http://localhost:{PORT}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
