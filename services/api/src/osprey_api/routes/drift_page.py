"""GET /api/drift-check: the owner's page for the live vs backtest check. The page holds no data and no secret: it asks
for the admin token, keeps it in the browser tab only (sessionStorage), and reads GET /api/admin/drift with it."""

from fastapi import APIRouter
from fastapi.responses import HTMLResponse

router = APIRouter()

PAGE = """<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Osprey: live vs backtest</title>
<style>
 body{font:15px/1.45 system-ui,sans-serif;margin:0;background:#0f1420;color:#e8ecf4}
 main{max-width:920px;margin:0 auto;padding:20px}
 h1{font-size:20px;margin:0 0 4px} p.note{color:#9aa6bd;margin:0 0 16px}
 form{display:flex;gap:8px;margin-bottom:16px} input{flex:1;padding:8px;border-radius:6px;border:1px solid #33405a;
 background:#151c2c;color:inherit} button{padding:8px 14px;border-radius:6px;border:0;background:#4a7dff;color:#fff}
 section{background:#151c2c;border:1px solid #26304a;border-radius:10px;padding:14px;margin-bottom:14px}
 .dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px}
 .grey{background:#7c879c}.green{background:#35c37a}.amber{background:#f0b03c}.red{background:#ef5a5a}
 table{width:100%;border-collapse:collapse;font-size:13px;margin-top:8px}
 td{padding:3px 6px;border-top:1px solid #26304a}
 svg{width:100%;height:auto;margin-top:8px} .muted{color:#9aa6bd}
</style></head>
<body><main>
<h1>Live vs backtest</h1>
<p class="note">Each model account against the range its backtest expected after the same number of days. Judged from
day 1 (marked early until day 14); grey: no band yet. Thresholds are placeholders.</p>
<form id="f"><input id="t" type="password" placeholder="Admin token" autocomplete="off"><button>Show</button></form>
<div id="out" class="muted">Enter the admin token.</div>
</main>
<script>
const out = document.getElementById('out'), tok = document.getElementById('t');
tok.value = sessionStorage.getItem('osprey-admin') || '';
document.getElementById('f').onsubmit = e => { e.preventDefault(); sessionStorage.setItem('osprey-admin', tok.value);
  load(); };
const ENT = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'};
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ENT[c]); }
function chart(s) {
  const b = s.band; if (!b) return '<p class="muted">No band for this version yet.</p>';
  const W = 860, H = 240, P = 36, n = b.p50.length;
  const vals = [...b.p1, ...b.p95, ...s.live.map(p => p.returnPct), 0];
  const lo = Math.min(...vals), hi = Math.max(...vals), y = v => P + (hi - v) / ((hi - lo) || 1) * (H - 2 * P);
  const x = d => P + (d - 1) / Math.max(n - 1, 1) * (W - 2 * P);
  const line = (a, f) => a.map((v, i) => (i ? 'L' : 'M') + x(i + 1).toFixed(1) + ' ' + y(f(v)).toFixed(1)).join(' ');
  const area = line(b.p95, v => v) + ' ' + b.p5.map((v, i) => 'L' + x(n - i).toFixed(1) + ' ' +
    y(b.p5[n - 1 - i]).toFixed(1)).join(' ') + ' Z';
  const live = s.live.filter(p => p.day <= n).map((p, i) => (i ? 'L' : 'M') + x(p.day).toFixed(1) + ' ' +
    y(p.returnPct).toFixed(1)).join(' ');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Live return over the expected band">
    <line x1="${P}" x2="${W - P}" y1="${y(0)}" y2="${y(0)}" stroke="#33405a"/>
    <path d="${area}" fill="#4a7dff" fill-opacity="0.18"/>
    <path d="${line(b.p50, v => v)}" fill="none" stroke="#7c9cff" stroke-width="1.5"/>
    <path d="${line(b.p1, v => v)}" fill="none" stroke="#ef5a5a" stroke-dasharray="4 4"/>
    <path d="${live}" fill="none" stroke="#f3f6fb" stroke-width="2.5"/>
    <text x="${P}" y="14" fill="#9aa6bd" font-size="12">${hi.toFixed(1)}%</text>
    <text x="${P}" y="${H - 6}" fill="#9aa6bd" font-size="12">${lo.toFixed(1)}%  ·  day 1 to ${n}</text>
  </svg><p class="muted">White: live. Blue: 5th to 95th percentile, median line. Red dashes: 1st percentile.</p>`;
}
async function load() {
  out.textContent = 'Loading…';
  const r = await fetch('/api/admin/drift', {headers: {Authorization: 'Bearer ' + tok.value}});
  if (!r.ok) { out.textContent = r.status === 401 || r.status === 403 ? 'Wrong token.' : 'Could not load.'; return; }
  const {strategies} = await r.json();
  if (!strategies.length) { out.textContent = 'No model account has reported yet.'; return; }
  out.innerHTML = strategies.map(s => {
    const c = s.check || {colour: 'grey', summary: 'Not checked yet', checks: [], day: 0};
    const rows = (c.checks || []).map(k => `<tr><td><span class="dot ${k.colour}"></span>${esc(k.key)}</td>
      <td>${esc(k.live)}</td><td>${esc(k.text)}</td></tr>`).join('');
    return `<section><strong><span class="dot ${c.colour}"></span>${esc(s.name)}</strong>
      <span class="muted"> · day ${esc(c.day)} · version ${esc(s.version || 'unknown')}
      · checked ${esc(c.checkedOn || '-')}</span>
      <div>${esc(c.summary)}${c.betterThanExpected ? ' (better than expected: worth a look too)' : ''}</div>
      ${rows ? `<table>${rows}</table>` : ''}${chart(s)}</section>`;
  }).join('');
}
if (tok.value) load();
</script></body></html>
"""


@router.get("/drift-check", response_class=HTMLResponse, include_in_schema=False)
def drift_page() -> str:
    return PAGE
