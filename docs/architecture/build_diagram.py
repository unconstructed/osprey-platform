#!/usr/bin/env python3
"""Draws Osprey's layer diagram as a Visio file and an SVG preview.

Edit the data below (LAYERS, OUTSIDE, CHAIN, LINKS, WHERE_IT_RUNS, RULES, CHECKED), then run:

    python3 docs/architecture/build_diagram.py

It rewrites osprey-architecture.vsdx (open in Visio) and osprey-architecture.svg (the preview shown in
docs/architecture.md) next to this file. Standard library only. Don't edit the two outputs by hand: the next run
replaces them. visio-no-style.xml holds Visio's default style settings, copied from a file saved by Visio.
"""

import math
import textwrap
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

HERE = Path(__file__).resolve().parent
CHECKED = '2026-12-04'

BUILT, PARTLY, PLANNED = 'built', 'partly', 'planned'

# The left stack, top to bottom: (number, name, what it is, rows).
# A row is (caption, items); an item is (name, detail, status, shape), shape 'box' or 'store' (a cylinder).
LAYERS = [
    ('1', 'APPLICATION', 'what people use', [('', [
        ('Mobile app', 'iOS and Android, built with Expo', BUILT, 'box'),
        ('Web app', 'the same code in a browser', BUILT, 'box'),
        ('Phone storage', 'the Demo portfolio', BUILT, 'store'),
        ('Admin dashboard', 'for you: halt, revoke, kill switch', PLANNED, 'box'),
    ])]),
    ('2', 'HOSTING', 'where it runs', [('', [
        ('Testing today', 'Expo Go on your phone, from your build server', BUILT, 'box'),
        ('App stores', 'App Store and Google Play, via Expo EAS', PLANNED, 'box'),
        ('Web hosting', 'serves the web app', PLANNED, 'box'),
        ('Front door', 'domain, HTTPS, firewall', PLANNED, 'box'),
        ('Servers', 'run our services; AWS dev box set up', PARTLY, 'box'),
    ])]),
    ('3', 'OUR SERVICES', 'code we write and run', [
        ('Customer side: what the app asks for', [
            ('App API', "the app's only way in; checks the login", PLANNED, 'box'),
            ('Permissions', 'turns auto-trading on and off', PLANNED, 'box'),
            ('Ramps service', 'cash in and cash out', PLANNED, 'box'),
            ('Notifications', 'push, inbox, email', PLANNED, 'box'),
        ]),
        ('Trading side: from a decision to a swap', [
            ('Nautilus engine', 'our strategies decide what to trade', PLANNED, 'box'),
            ('Rules service', 'customer rules, Hold this mix', PLANNED, 'box'),
            ('Trade router', 'one right-sized trade per customer', PLANNED, 'box'),
            ('Risk engine', 'checks every trade; fails closed', PLANNED, 'box'),
            ('Chain watcher', 'confirms swaps, checks balances', PLANNED, 'box'),
        ]),
    ]),
    ('4', 'DATA', 'what we store', [('', [
        ('Postgres', 'users, rules, trades, ledger', PARTLY, 'store'),
        ('Redis', 'signals, live prices', PARTLY, 'store'),
        ('Trade queue', 'one job per customer', PARTLY, 'store'),
        ('Secret store', 'keys, never in code', PARTLY, 'store'),
        ('Locked archive', 'ledger copies no one can change', PLANNED, 'store'),
    ])]),
]
# The right column: (number, name, what it is, items).
OUTSIDE = ('5', 'OUTSIDE SERVICES', "other companies' services we call", [
    ('Privy', 'login and wallets; enforces the auto-trading limits', PARTLY, 'box'),
    ('Coinbase Exchange', 'free live prices', BUILT, 'box'),
    ('RPC provider', 'reads balances, sends transactions', BUILT, 'box'),
    ('0x Swap API', 'finds the best swap route', PLANNED, 'box'),
    ('Coinbase Onramp and MoonPay', 'cash in and out, ID checks', PLANNED, 'box'),
    ('Expo push', 'notifications to Apple and Google', PLANNED, 'box'),
])
CHAIN = ('6', 'BLOCKCHAIN', '', [
    ('Base', "customers' wallets and coins; testnet for now", BUILT, 'store'),
])
# Arrows between layers: (from, to, label, happens today?).
LINKS = [
    ('1', '2', 'runs on', True),
    ('2', '3', 'requests come in through the front door', False),
    ('3', '4', 'read and write', False),
    ('1', '5', 'today: login,\nprices, balances', True),
    ('3', '5', 'API calls', False),
    ('5', '6', 'wallets, swaps, balances', True),
]
WHERE_IT_RUNS = [
    ('AWS (the lab plan):', 'containers on ECS, RDS Postgres, ElastiCache Redis, SQS queue, Secrets Manager '
     'and KMS, S3 archive.'),
    ('Simpler option:', 'one server running Docker, Supabase Postgres (with its queue), Redis on the server, '
     'secrets in a locked-down .env. The auto-trading key needs a safer home before real money.'),
]
RULES = [
    'We never hold customer money. Customers own their wallets.',
    "Nautilus decides what to trade; the trade router makes each customer's trade.",
    'The app talks only to the App API, never to the database.',
]

# ---- Look ----------------------------------------------------------------------------------------------------
PAGE_W, PAGE_H = 17.0, 11.0  # inches, landscape tabloid
FONT = 'Calibri'
INK, SOFT, FAINT = '#1E2B38', '#55606E', '#8A94A1'
TAB, TAB_SOFT = '#243447', '#C9D4E0'
BAND_FILL, BAND_LINE = '#F4F6F9', '#CBD3DD'
STATUS = {  # fill, line, dashed
    BUILT: ('#E3F1DF', '#4E8A3E', False),
    PARTLY: ('#FFF3CD', '#C49A1A', False),
    PLANNED: ('#FFFFFF', '#9AA4B1', True),
}
ARROW = '#3A4756'

LEFT_X, LEFT_W, TAB_W = 0.5, 11.6, 1.7
RIGHT_X, RIGHT_W = 13.0, 3.5
BOX_W, BOX_H, STORE_H, GAP = 1.74, 0.66, 0.84, 0.2


# ---- Drawing: every call adds a Visio shape and the matching SVG ------------------------------------------------
class Drawing:
    def __init__(self):
        self.shapes, self.svg = [], []

    def _id(self):
        return len(self.shapes) + 1

    def box(self, x, y, w, h, fill=None, line=None, dashed=False, weight=1.0, rounding=0.0, lines=(), align='center',
            store=False):
        """A rectangle (or a cylinder when store=True) at (x, y) from the page's top-left, in inches."""
        e = min(0.09, h * 0.14) if store else 0
        self.shapes.append(_vshape(self._id(), x, y, w, h, fill, line, dashed, weight, rounding, lines, align, e))
        stroke = f'stroke="{line}" stroke-width="{weight * 4 / 3:.2f}"' if line else 'stroke="none"'
        dash = ' stroke-dasharray="5 3.5"' if dashed else ''
        fill_attr = f'fill="{fill}"' if fill else 'fill="none"'
        X, Y, W, H, E = (_px(v) for v in (x, y, w, h, e))
        if store:
            self.svg.append(f'<path d="M{X:.1f},{Y + E:.1f} L{X:.1f},{Y + H - E:.1f} A{W / 2:.1f},{E:.1f} 0 0 0 '
                            f'{X + W:.1f},{Y + H - E:.1f} L{X + W:.1f},{Y + E:.1f} A{W / 2:.1f},{E:.1f} 0 0 0 '
                            f'{X:.1f},{Y + E:.1f} Z" {fill_attr} {stroke}{dash}/>')
            self.svg.append(f'<ellipse cx="{X + W / 2:.1f}" cy="{Y + E:.1f}" rx="{W / 2:.1f}" ry="{E:.1f}" '
                            f'fill="none" {stroke}{dash}/>')
        elif fill or line:
            self.svg.append(f'<rect x="{X:.1f}" y="{Y:.1f}" width="{W:.1f}" height="{H:.1f}" rx="{_px(rounding):.1f}" '
                            f'{fill_attr} {stroke}{dash}/>')
        self.svg.append(_svg_text(x, y + (2 * e if store else 0) * 0.6, w, h - (2 * e if store else 0) * 0.6,
                                  lines, align))

    def text(self, x, y, w, h, lines, align='left'):
        self.box(x, y, w, h, lines=lines, align=align)

    def arrow(self, x1, y1, x2, y2, dashed=False):
        self.shapes.append(_varrow(self._id(), x1, y1, x2, y2, dashed))
        dash = ' stroke-dasharray="6 4"' if dashed else ''
        self.svg.append(f'<line x1="{_px(x1):.1f}" y1="{_px(y1):.1f}" x2="{_px(x2):.1f}" y2="{_px(y2):.1f}" '
                        f'stroke="{ARROW}" stroke-width="1.7"{dash} marker-end="url(#head)"/>')


def line(text, size=9.0, bold=False, color=INK):
    return (text, size, bold, color)


def wrapped(text, width, size, bold=False, color=SOFT):
    """Breaks text into lines that fit the width, so Visio and the SVG show the same lines."""
    chars = max(8, int(width / (size / 72 * (0.56 if bold else 0.5))))
    out = []
    for part in text.split('\n'):
        out += [line(t, size, bold, color) for t in textwrap.wrap(part, chars)]
    return out


def item_lines(name, detail, width):
    return wrapped(name, width, 10.5, True, INK) + wrapped(detail, width, 8.5, False, SOFT)


# ---- Layout ----------------------------------------------------------------------------------------------------
def build():
    d = Drawing()
    d.text(0.5, 0.42, 12, 0.42, [line('Osprey: system architecture', 20, True, INK)])
    d.text(0.5, 0.86, 12, 0.3, [line('Testnet alpha on Base Sepolia. Each layer, from the app people use down to '
                                     'the blockchain.', 10.5, False, SOFT)])

    bands = {}  # layer number -> (x, y, w, h)
    heights = {1: 1.05, 2: 2.25}  # by number of rows
    y = 1.35
    for number, name, what, rows in LAYERS:
        all_stores = all(shape == 'store' for _, items in rows for *_, shape in items)
        h = heights[len(rows)] + (0.1 if all_stores else 0)
        bands[number] = (LEFT_X, y, LEFT_W, h)
        d.box(LEFT_X + TAB_W, y, LEFT_W - TAB_W, h, BAND_FILL, BAND_LINE, weight=0.75)
        d.box(LEFT_X, y, TAB_W, h, TAB, lines=[line(f'{number}  {name}', 11, True, '#FFFFFF'),
                                               line(what, 9, False, TAB_SOFT)])
        body_x, body_w = LEFT_X + TAB_W, LEFT_W - TAB_W
        if len(rows) == 1:
            _row(d, rows[0][1], body_x, body_w, y + h / 2)
        else:
            ry = y + 0.1
            for caption, items in rows:
                d.text(body_x + 0.2, ry, 6, 0.22, [line(caption, 9, True, SOFT)])
                _row(d, items, body_x, body_w, ry + 0.32 + BOX_H / 2)
                ry += 1.06
        y += h + 0.45

    # The right column: outside services from layer 1's top to layer 3's bottom, the blockchain beside layer 4.
    top, bottom = bands['1'][1], bands['3'][1] + bands['3'][3]
    _column(d, OUTSIDE, top, bottom - top, bands)
    _column(d, CHAIN, bands['4'][1], bands['4'][3], bands)

    for a, b, label, today in LINKS:
        ax, ay, aw, ah = bands[a]
        bx, by, bw, bh = bands[b]
        if ax + aw <= bx:  # b is to the right: a level arrow from a's middle
            yy = ay + ah / 2
            d.arrow(ax + aw, yy, bx, yy, dashed=not today)
            parts = label.split('\n')
            d.text(ax + aw, yy - 0.1 - 0.17 * len(parts), bx - ax - aw, 0.17 * len(parts),
                   [line(p, 8.5, False, SOFT) for p in parts], align='center')
        else:  # b is below: a straight-down arrow in the gap
            xx = (max(ax + (TAB_W if ax == LEFT_X else 0), bx) + min(ax + aw, bx + bw)) / 2
            d.arrow(xx, ay + ah, xx, by, dashed=not today)
            d.text(xx + 0.12, ay + ah, 4, by - ay - ah, [line(label.replace('\n', ' '), 8.5, False, SOFT)])

    _notes(d, y)
    d.text(0.5, PAGE_H - 0.42, 16, 0.22, [line(
        f'Checked {CHECKED}. Source: docs/architecture.md. Made by docs/architecture/build_diagram.py: edit that '
        'file and run it, rather than editing this drawing.', 8, False, FAINT)])
    return d


def _row(d, items, body_x, body_w, cy):
    total = len(items) * BOX_W + (len(items) - 1) * GAP
    x = body_x + (body_w - total) / 2
    for name, detail, status, shape in items:
        fill, stroke, dashed = STATUS[status]
        h = STORE_H if shape == 'store' else BOX_H
        d.box(x, cy - h / 2, BOX_W, h, fill, stroke, dashed, rounding=0.06 if shape == 'box' else 0,
              lines=item_lines(name, detail, BOX_W - 0.16), store=shape == 'store')
        x += BOX_W + GAP


def _column(d, layer, y, h, bands):
    number, name, what, items = layer
    head = 0.5 if what else 0.36
    bands[number] = (RIGHT_X, y, RIGHT_W, h)
    d.box(RIGHT_X, y, RIGHT_W, h, BAND_FILL, BAND_LINE, weight=0.75)
    d.box(RIGHT_X, y, RIGHT_W, head, TAB, lines=[line(f'{number}  {name}', 11, True, '#FFFFFF')]
          + ([line(what, 9, False, TAB_SOFT)] if what else []))
    w = RIGHT_W - 0.4
    body_top, body_h = y + head + 0.12, h - head - 0.24
    box_h = 0.6 if len(items) > 1 else min(0.72, body_h)
    gap = (body_h - len(items) * box_h) / max(1, len(items) - 1) if len(items) > 1 else 0
    by = body_top + (0 if len(items) > 1 else (body_h - box_h) / 2)
    for item_name, detail, status, shape in items:
        fill, stroke, dashed = STATUS[status]
        d.box(RIGHT_X + 0.2, by, w, box_h, fill, stroke, dashed, rounding=0.06 if shape == 'box' else 0,
              lines=item_lines(item_name, detail, w - 0.2), store=shape == 'store')
        by += box_h + gap


def _notes(d, y):
    y += 0.05
    # Legend
    d.box(0.5, y, 4.3, 1.75, '#FFFFFF', BAND_LINE, weight=0.75)
    d.text(0.7, y + 0.12, 3, 0.22, [line('LEGEND', 9, True, SOFT)])
    rows = [(BUILT, 'Built and working'), (PARTLY, 'Partly built, or set up but not used yet'),
            (PLANNED, 'Planned')]
    for i, (status, label) in enumerate(rows):
        fill, stroke, dashed = STATUS[status]
        ry = y + 0.45 + i * 0.3
        d.box(0.75, ry, 0.42, 0.2, fill, stroke, dashed, rounding=0.03)
        d.text(1.3, ry - 0.02, 3.4, 0.24, [line(label, 9, False, INK)])
    for i, (dashed, label) in enumerate([(False, 'Happens today'), (True, 'Planned connection')]):
        ry = y + 1.37 + i * 0.27
        d.arrow(0.75, ry, 1.17, ry, dashed=dashed)
        d.text(1.3, ry - 0.12, 3.4, 0.24, [line(label, 9, False, INK)])

    # Where it runs
    d.box(5.2, y, 6.9, 1.75, '#FFFFFF', BAND_LINE, weight=0.75)
    d.text(5.4, y + 0.12, 6, 0.22, [line('WHERE IT RUNS (NOT DECIDED YET)', 9, True, SOFT)])
    ty = y + 0.42
    for head, body in WHERE_IT_RUNS:
        lines = [line(head, 9.5, True, INK)] + wrapped(body, 6.4, 9, False, INK)
        h = 0.16 * len(lines) + 0.04
        d.text(5.4, ty, 6.5, h, lines)
        ty += h + 0.1

    # Three rules
    d.box(RIGHT_X, y, RIGHT_W, 1.75, '#FFFFFF', BAND_LINE, weight=0.75)
    d.text(RIGHT_X + 0.2, y + 0.12, 3, 0.22, [line('THREE RULES', 9, True, SOFT)])
    ty = y + 0.42
    for i, rule in enumerate(RULES, 1):
        lines = wrapped(f'{i}. {rule}', RIGHT_W - 0.45, 9, False, INK)
        h = 0.15 * len(lines) + 0.02
        d.text(RIGHT_X + 0.2, ty, RIGHT_W - 0.35, h, lines)
        ty += h + 0.1


# ---- Visio XML -------------------------------------------------------------------------------------------------
NS = ("xmlns='http://schemas.microsoft.com/office/visio/2012/main' "
      "xmlns:r='http://schemas.openxmlformats.org/officeDocument/2006/relationships' xml:space='preserve'")


def _cell(name, value, formula=None):
    if isinstance(value, float):
        value = f'{value:.6f}'.rstrip('0').rstrip('.') or '0'
    f = f" F='{escape(formula)}'" if formula else ''
    return f"<Cell N='{name}' V='{escape(str(value))}'{f}/>"


def _row_xml(kind, ix, **cells):
    return f"<Row T='{kind}' IX='{ix}'>" + ''.join(_cell(k, *v) if isinstance(v, tuple) else _cell(k, v)
                                                  for k, v in cells.items()) + '</Row>'


def _vshape(sid, x, y, w, h, fill, line_color, dashed, weight, rounding, lines, align, e):
    c = [_cell('PinX', x + w / 2), _cell('PinY', PAGE_H - y - h / 2), _cell('Width', w), _cell('Height', h),
         _cell('LocPinX', w / 2, 'Width*0.5'), _cell('LocPinY', h / 2, 'Height*0.5'), _cell('Angle', 0)]
    if fill:
        c += [_cell('FillForegnd', fill), _cell('FillBkgnd', fill), _cell('FillPattern', 1)]
    else:
        c += [_cell('FillPattern', 0)]
    if line_color:
        c += [_cell('LineColor', line_color), _cell('LinePattern', 2 if dashed else 1),
              _cell('LineWeight', weight / 72)]
    else:
        c += [_cell('LinePattern', 0)]
    c += [_cell('Rounding', rounding), _cell('VerticalAlign', 1), _cell('LeftMargin', 0.06),
          _cell('RightMargin', 0.06), _cell('TopMargin', 0.02 + 2 * e), _cell('BottomMargin', 0.02)]
    sections = ''
    if fill or line_color:
        if e:  # a cylinder: body with the bottom arc and the back of the top, then the front of the top
            ef, d_ratio = e / h, (w / 2) / e
            sections += ("<Section N='Geometry' IX='0'>" + _cell('NoFill', 0) + _cell('NoLine', 0)
                         + _cell('NoShow', 0) + _cell('NoSnap', 0)
                         + _row_xml('MoveTo', 1, X=(0, 'Width*0'), Y=(h - e, f'Height*{1 - ef:.6f}'))
                         + _row_xml('LineTo', 2, X=(0, 'Width*0'), Y=(e, f'Height*{ef:.6f}'))
                         + _row_xml('EllipticalArcTo', 3, X=(w, 'Width*1'), Y=(e, f'Height*{ef:.6f}'),
                                    A=(w / 2, 'Width*0.5'), B=(0, 'Height*0'), C=0,
                                    D=(d_ratio, f'Width*0.5/(Height*{ef:.6f})'))
                         + _row_xml('LineTo', 4, X=(w, 'Width*1'), Y=(h - e, f'Height*{1 - ef:.6f}'))
                         + _row_xml('EllipticalArcTo', 5, X=(0, 'Width*0'), Y=(h - e, f'Height*{1 - ef:.6f}'),
                                    A=(w / 2, 'Width*0.5'), B=(h, 'Height*1'), C=0,
                                    D=(d_ratio, f'Width*0.5/(Height*{ef:.6f})'))
                         + '</Section>'
                         + "<Section N='Geometry' IX='1'>" + _cell('NoFill', 1) + _cell('NoLine', 0)
                         + _cell('NoShow', 0) + _cell('NoSnap', 0)
                         + _row_xml('MoveTo', 1, X=(0, 'Width*0'), Y=(h - e, f'Height*{1 - ef:.6f}'))
                         + _row_xml('EllipticalArcTo', 2, X=(w, 'Width*1'), Y=(h - e, f'Height*{1 - ef:.6f}'),
                                    A=(w / 2, 'Width*0.5'), B=(h - 2 * e, f'Height*{1 - 2 * ef:.6f}'), C=0,
                                    D=(d_ratio, f'Width*0.5/(Height*{ef:.6f})'))
                         + '</Section>')
        else:
            corners = [(0, 0), (1, 0), (1, 1), (0, 1), (0, 0)]
            sections += ("<Section N='Geometry' IX='0'>" + _cell('NoFill', 0) + _cell('NoLine', 0)
                         + _cell('NoShow', 0) + _cell('NoSnap', 0)
                         + ''.join(_row_xml('MoveTo' if i == 0 else 'LineTo', i + 1, X=(w * a, f'Width*{a}'),
                                            Y=(h * b, f'Height*{b}')) for i, (a, b) in enumerate(corners))
                         + '</Section>')
    text = ''
    if lines:
        sections += "<Section N='Character'>" + ''.join(
            f"<Row IX='{i}'>" + _cell('Font', FONT) + _cell('Color', color) + _cell('Style', 1 if bold else 0)
            + _cell('Size', size / 72) + '</Row>' for i, (_, size, bold, color) in enumerate(lines)) + '</Section>'
        sections += ("<Section N='Paragraph'><Row IX='0'>"
                     + _cell('HorzAlign', {'left': 0, 'center': 1, 'right': 2}[align]) + _cell('SpLine', -1.15)
                     + '</Row></Section>')
        text = '<Text>' + '\n'.join(f"<cp IX='{i}'/>{escape(t)}" for i, (t, *_) in enumerate(lines)) + '</Text>'
    return (f"<Shape ID='{sid}' NameU='Shape{sid}' Name='Shape{sid}' Type='Shape' LineStyle='0' FillStyle='0' "
            f"TextStyle='0'>" + ''.join(c) + sections + text + '</Shape>')


def _varrow(sid, x1, y1, x2, y2, dashed):
    bx, by, ex, ey = x1, PAGE_H - y1, x2, PAGE_H - y2
    length = math.hypot(ex - bx, ey - by)
    cells = [
        _cell('PinX', (bx + ex) / 2, '(BeginX+EndX)/2'), _cell('PinY', (by + ey) / 2, '(BeginY+EndY)/2'),
        _cell('Width', length, 'SQRT((EndX-BeginX)^2+(EndY-BeginY)^2)'), _cell('Height', 0),
        _cell('LocPinX', length / 2, 'Width*0.5'), _cell('LocPinY', 0, 'Height*0.5'),
        _cell('Angle', math.atan2(ey - by, ex - bx), 'ATAN2(EndY-BeginY,EndX-BeginX)'),
        _cell('BeginX', bx), _cell('BeginY', by), _cell('EndX', ex), _cell('EndY', ey),
        _cell('FillPattern', 0), _cell('LineColor', ARROW), _cell('LinePattern', 2 if dashed else 1),
        _cell('LineWeight', 1.25 / 72), _cell('EndArrow', 4), _cell('EndArrowSize', 2),
    ]
    geometry = ("<Section N='Geometry' IX='0'>" + _cell('NoFill', 1) + _cell('NoLine', 0) + _cell('NoShow', 0)
                + _cell('NoSnap', 0) + _row_xml('MoveTo', 1, X=(0, 'Width*0'), Y=(0, 'Height*0'))
                + _row_xml('LineTo', 2, X=(length, 'Width*1'), Y=(0, 'Height*0')) + '</Section>')
    return (f"<Shape ID='{sid}' NameU='Arrow{sid}' Name='Arrow{sid}' Type='Shape' LineStyle='0' FillStyle='0' "
            f"TextStyle='0'>" + ''.join(cells) + geometry + '</Shape>')


def write_vsdx(d, path):
    xml = "<?xml version='1.0' encoding='utf-8' ?>\n"
    no_style = (HERE / 'visio-no-style.xml').read_text().strip()
    parts = {
        '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/visio/document.xml" ContentType="application/vnd.ms-visio.drawing.main+xml"/>'
        '<Override PartName="/visio/pages/pages.xml" ContentType="application/vnd.ms-visio.pages+xml"/>'
        '<Override PartName="/visio/pages/page1.xml" ContentType="application/vnd.ms-visio.page+xml"/>'
        '<Override PartName="/visio/windows.xml" ContentType="application/vnd.ms-visio.windows+xml"/>'
        '<Override PartName="/docProps/core.xml" '
        'ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
        '<Override PartName="/docProps/app.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>',
        '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" '
        'Target="visio/document.xml"/>'
        '<Relationship Id="rId2" '
        'Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" '
        'Target="docProps/core.xml"/>'
        '<Relationship Id="rId3" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" '
        'Target="docProps/app.xml"/></Relationships>',
        'docProps/core.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        'xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Osprey: system architecture</dc:title>'
        '</cp:coreProperties>',
        'docProps/app.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">'
        '<Application>Microsoft Visio</Application><Template></Template></Properties>',
        'visio/_rels/document.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" '
        'Target="pages/pages.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/windows" '
        'Target="windows.xml"/></Relationships>',
        'visio/document.xml': xml + f'<VisioDocument {NS}>'
        "<DocumentSettings TopPage='0' DefaultTextStyle='0' DefaultLineStyle='0' DefaultFillStyle='0' "
        "DefaultGuideStyle='0'><GlueSettings>9</GlueSettings><SnapSettings>65847</SnapSettings>"
        '<SnapExtensions>34</SnapExtensions><SnapAngles/><DynamicGridEnabled>1</DynamicGridEnabled>'
        '<ProtectStyles>0</ProtectStyles><ProtectShapes>0</ProtectShapes><ProtectMasters>0</ProtectMasters>'
        '<ProtectBkgnds>0</ProtectBkgnds></DocumentSettings>'
        f"<Colors/><FaceNames><FaceName NameU='{FONT}'/></FaceNames>"
        f'<StyleSheets>{no_style}</StyleSheets>'
        "<DocumentSheet NameU='TheDoc' Name='TheDoc' LineStyle='0' FillStyle='0' TextStyle='0'>"
        + _cell('DocLangID', 'en-US') + '</DocumentSheet></VisioDocument>',
        'visio/windows.xml': xml + f"<Windows ClientWidth='1600' ClientHeight='900' {NS}>"
        "<Window ID='0' WindowType='Drawing' WindowState='1073741824' ContainerType='Page' Page='0' "
        f"ViewScale='-1' ViewCenterX='{PAGE_W / 2}' ViewCenterY='{PAGE_H / 2}'><ShowRulers>1</ShowRulers>"
        '<ShowGrid>0</ShowGrid><ShowPageBreaks>0</ShowPageBreaks><ShowGuides>1</ShowGuides>'
        '<ShowConnectionPoints>1</ShowConnectionPoints></Window></Windows>',
        'visio/pages/_rels/pages.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" '
        'Target="page1.xml"/></Relationships>',
        'visio/pages/pages.xml': xml + f'<Pages {NS}>'
        f"<Page ID='0' NameU='Layers' Name='Layers' ViewScale='-1' ViewCenterX='{PAGE_W / 2}' "
        f"ViewCenterY='{PAGE_H / 2}'><PageSheet LineStyle='0' FillStyle='0' TextStyle='0'>"
        + _cell('PageWidth', PAGE_W) + _cell('PageHeight', PAGE_H) + "<Cell N='PageScale' V='1' U='IN'/>"
        + "<Cell N='DrawingScale' V='1' U='IN'/>" + _cell('DrawingSizeType', 3) + _cell('DrawingScaleType', 0)
        + _cell('PrintPageOrientation', 2) + "</PageSheet><Rel r:id='rId1'/></Page></Pages>",
        'visio/pages/page1.xml': xml + f'<PageContents {NS}><Shapes>' + ''.join(d.shapes)
        + '</Shapes></PageContents>',
    }
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for name in ['[Content_Types].xml'] + [n for n in parts if n != '[Content_Types].xml']:
            z.writestr(zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0)), parts[name], zipfile.ZIP_DEFLATED)


# ---- SVG preview -----------------------------------------------------------------------------------------------
def _px(inches):
    return inches * 96


def _svg_text(x, y, w, h, lines, align):
    if not lines:
        return ''
    heights = [size * 1.18 / 72 for _, size, _, _ in lines]
    ty = y + (h - sum(heights)) / 2
    anchor, tx = {'left': ('start', x + 0.06), 'center': ('middle', x + w / 2), 'right': ('end', x + w - 0.06)}[align]
    out = []
    for (text, size, bold, color), lh in zip(lines, heights):
        ty += lh
        out.append(f'<text x="{_px(tx):.1f}" y="{_px(ty - lh * 0.24):.1f}" font-size="{size * 4 / 3:.1f}" '
                   f'font-weight="{700 if bold else 400}" fill="{color}" text-anchor="{anchor}">{escape(text)}</text>')
    return ''.join(out)


def write_svg(d, path):
    W, H = _px(PAGE_W), _px(PAGE_H)
    path.write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W:.0f} {H:.0f}" width="{W:.0f}" height="{H:.0f}" '
        f'font-family="{FONT}, Carlito, \'Segoe UI\', Arial, sans-serif">'
        f'<defs><marker id="head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" '
        f'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="{ARROW}"/></marker></defs>'
        f'<rect width="{W:.0f}" height="{H:.0f}" fill="#FFFFFF"/>' + ''.join(d.svg) + '</svg>\n')


if __name__ == '__main__':
    drawing = build()
    write_vsdx(drawing, HERE / 'osprey-architecture.vsdx')
    write_svg(drawing, HERE / 'osprey-architecture.svg')
    print('Wrote osprey-architecture.vsdx and osprey-architecture.svg')
