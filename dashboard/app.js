// Token Radar v3 (radar-3.0) — Offline Dark Radar Terminal Dashboard.
(() => {
  'use strict';

  const D = window.RADAR;
  if (!D || !Array.isArray(D.rows)) return;

  const app = document.getElementById('app');
  const SVG_NS = (document.getElementById('svg-ns') || {}).namespaceURI || null;
  const M = D.model, BT = D.backtest;

  const S = {
    view: 'board', q: '', tier: 'all', category: 'all', chain: 'all', conf: 'all', minTvl: 0,
    sort: 'rank', dir: 1, selected: null, pinned: [], checked: {},
    liveQ: '', liveCat: 'all', liveSort: 'mcap', liveDir: -1, sb: { mult: 1, lp: 1 },
  };

  // Formatters & safe DOM helpers
  const usdFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const fmtUsd = (n) => {
    if (n == null || !isFinite(n)) return 'n/a';
    const a = Math.abs(n);
    return a >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : a >= 1e3 ? `$${Math.round(n / 1e3)}K` : usdFmt.format(n);
  };
  const fmtPct = (n) => (n == null || !isFinite(n)) ? 'n/a' : `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;
  const fmtAge = (d) => d == null ? 'unknown' : d >= 730 ? `${(d / 365).toFixed(1)}y` : d >= 60 ? `${Math.round(d / 30.4)}m` : `${Math.max(0, Math.round(d))}d`;
  const fmtMult = (x) => (x == null || !isFinite(x)) ? 'n/a' : `${x.toFixed(3)}x`;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids) {
      if (c === null || c === undefined || c === false) continue;
      if (Array.isArray(c)) c.forEach((x) => x && n.appendChild(x));
      else n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return n;
  }
  const tx = (t, c, s) => el(t, c ? { class: c, text: s } : { text: s });
  const sp = (c, s) => tx('span', c, s), td = (c, s) => tx('td', c, s), th = (c, s) => tx('th', c, s);
  const box = (c, ...k) => el('div', c ? { class: c } : null, ...k);
  const btn = (c, t, fn, x) => el('button', { type: 'button', class: c, text: t, onclick: fn, ...x });
  const fld = (id, l, ctrl) => box('field', el('label', { for: id, text: l }), ctrl);
  const sel = (id, val, opts, fn) => el('select', { id, onchange: (e) => fn(e.target.value) }, opts.map(([v, l]) => el('option', { value: v, text: l, selected: String(v) === String(val) })));
  const tbl = (head, body, cls) => el('table', cls ? { class: cls } : null, el('thead', null, el('tr', null, head)), el('tbody', null, body));
  const dsec = (title, ...kids) => el('section', { class: 'd-sec' }, tx('h3', null, title), ...kids);

  function svgEl(tag, attrs, text) {
    const n = SVG_NS ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
    if (attrs) for (const k of Object.keys(attrs)) if (attrs[k] != null) n.setAttribute(k, String(attrs[k]));
    if (text != null) n.textContent = String(text);
    return n;
  }
  function iconSvg(kind) {
    const s = svgEl('svg', { viewBox: '0 0 16 16', class: 'ico', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    if (kind === 'warn') { s.appendChild(svgEl('path', { d: 'M8 2.2L14.2 13.2H1.8Z' })); s.appendChild(svgEl('line', { x1: 8, y1: 6.2, x2: 8, y2: 9.6 })); s.appendChild(svgEl('circle', { cx: 8, cy: 11.6, r: .6, fill: 'currentColor' })); }
    else if (kind === 'check') s.appendChild(svgEl('path', { d: 'M3.2 8.4L6.4 11.6L12.8 4.8' }));
    else s.appendChild(svgEl('path', { d: 'M8 2.5v7.5M5 7.2L8 10.2L11 7.2M2.5 12.8h11' }));
    return s;
  }

  // Value model mirror (verifies canonical parity + drives live Sandbox)
  function computeGrowthMultiplier(c7) { return (c7 == null || !isFinite(c7)) ? 1 : 1 + M.growth_weight * Math.tanh(clamp(c7, M.growth_floor, M.growth_cap) / M.growth_scale); }
  function computeMaturityMultiplier(age) {
    if (age == null) return M.maturity_unknown;
    if (age < M.maturity_peak_start_days) return M.maturity_young_floor + (Math.max(0, age) / M.maturity_peak_start_days) * (M.maturity_peak - M.maturity_young_floor);
    if (age <= M.maturity_peak_end_days) return M.maturity_peak;
    return Math.max(M.maturity_old_floor, M.maturity_peak - ((age - M.maturity_peak_end_days) / M.maturity_decay_span_days) * (M.maturity_peak - M.maturity_old_floor));
  }
  function computeBreadthMultiplier(ch) { return Math.min(M.breadth_cap, 1 + M.breadth_step * (Math.log(Math.max(1, ch ? ch.length : 1)) / Math.LN2)); }
  function computeImpliedValues(r, sb) {
    const cm = r.model.category_multiple * sb.mult, p25 = r.model.multiple_p25 * sb.mult, p75 = r.model.multiple_p75 * sb.mult;
    const lp = clamp(r.launch_likelihood * sb.lp, .05, .95);
    const gm = computeGrowthMultiplier(r.change_7d), mm = computeMaturityMultiplier(r.age_days), bm = computeBreadthMultiplier(r.chains);
    const base = r.tvl_usd * M.base_scale * gm * mm * bm;
    const implied = Math.max(1, Math.round(base * cm * lp));
    return { implied, low: Math.max(1, Math.min(implied, Math.round(base * p25 * lp))), high: Math.max(implied, Math.round(base * p75 * lp)), cond: Math.max(implied, Math.round(implied / lp)), eff: implied / r.tvl_usd, cm, lp, gm, mm, bm };
  }

  const isSbMod = () => Math.abs(S.sb.mult - 1) > 1e-6 || Math.abs(S.sb.lp - 1) > 1e-6;

  function evaluateBoard() {
    const mod = isSbMod();
    const items = D.rows.map((r) => {
      const calc = computeImpliedValues(r, S.sb);
      return {
        ...r, category: r.category || 'Other', cRank: r.rank, cImp: r.implied_value_usd,
        launch_likelihood: mod ? calc.lp : r.launch_likelihood, implied_value_usd: mod ? calc.implied : r.implied_value_usd,
        value_low_usd: mod ? calc.low : r.value_low_usd, value_high_usd: mod ? calc.high : r.value_high_usd,
        conditional_value_usd: mod ? calc.cond : r.conditional_value_usd, implied_multiple: mod ? calc.eff : r.implied_multiple, calc,
      };
    });
    if (mod) items.sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
    let shifts = 0;
    items.forEach((it, i) => { it.rank = mod ? i + 1 : it.cRank; it.rank_delta = it.cRank - it.rank; if (it.rank_delta) shifts++; });
    return { items, mod, shifts };
  }

  const parityN = D.rows.filter((r) => computeImpliedValues(r, { mult: 1, lp: 1 }).implied === r.implied_value_usd).length;

  // Routing: ?shot=board|detail|filtered|methodology and hash #/p/<slug>
  function readRoute() {
    const shot = new URLSearchParams(window.location.search).get('shot'), h = window.location.hash.replace(/^#/, '');
    if (h.startsWith('/p/')) { S.view = 'board'; S.selected = decodeURIComponent(h.slice(3)); }
    else if (h === '/methodology' || h === '/live') { S.view = h.slice(1); S.selected = null; }
    else if (h === '/filtered') { S.view = 'board'; S.tier = 'watchlist'; S.selected = null; }
    else if (h) {
      const p = new URLSearchParams(h), v = p.get('v'), tr = p.get('tier'), mt = Number(p.get('mintvl') || 0);
      if (v === 'board' || v === 'live' || v === 'methodology') S.view = v;
      if (p.get('q') !== null) S.q = p.get('q');
      if (tr === 'all' || tr === 'watchlist' || tr === 'early') S.tier = tr;
      if (p.get('wl') === '1') S.tier = 'watchlist';
      ['category', 'chain', 'conf', 'sort'].forEach((k) => { if (p.get(k)) S[k] = p.get(k); });
      S.minTvl = isFinite(mt) && mt >= 0 ? mt : 0;
      if (p.get('dir') === '1' || p.get('dir') === '-1') S.dir = Number(p.get('dir'));
      if (p.get('p')) S.selected = p.get('p');
    }
    const shots = { board: ['board', null], detail: ['board', D.rows[0] ? D.rows[0].slug : null], filtered: ['board', null, 'watchlist'], methodology: ['methodology', null] };
    if (shots[shot]) { S.view = shots[shot][0]; S.selected = shots[shot][1]; if (shots[shot][2]) S.tier = shots[shot][2]; }
  }

  function writeHash() {
    if (S.selected) { window.history.replaceState(null, '', `#/p/${encodeURIComponent(S.selected)}`); return; }
    const p = new URLSearchParams();
    if (S.view !== 'board') p.set('v', S.view);
    if (S.q) p.set('q', S.q);
    ['tier', 'category', 'chain', 'conf'].forEach((k) => { if (S[k] !== 'all') p.set(k, S[k]); });
    if (S.minTvl > 0) p.set('mintvl', String(S.minTvl));
    if (S.sort !== 'rank') { p.set('sort', S.sort); p.set('dir', String(S.dir)); }
    const s = p.toString();
    window.history.replaceState(null, '', s ? `#${s}` : window.location.pathname + window.location.search);
  }

  const hasFilters = () => Boolean(S.q.trim() || S.tier !== 'all' || S.category !== 'all' || S.chain !== 'all' || S.conf !== 'all' || S.minTvl > 0);
  function clearFilters() { Object.assign(S, { q: '', tier: 'all', category: 'all', chain: 'all', conf: 'all', minTvl: 0 }); writeHash(); render(); }
  function togglePin(slug) { const i = S.pinned.indexOf(slug); if (i >= 0) S.pinned.splice(i, 1); else { if (S.pinned.length >= 3) S.pinned.shift(); S.pinned.push(slug); } render(); }

  function filterBoard(items) {
    const q = S.q.trim().toLowerCase();
    return items.filter((r) =>
      (S.tier === 'all' || (S.tier === 'watchlist' ? r.watchlist : !r.watchlist)) &&
      (S.category === 'all' || r.category === S.category) && (S.chain === 'all' || r.chains.includes(S.chain)) &&
      (S.conf === 'all' || r.confidence === S.conf) && (S.minTvl <= 0 || r.tvl_usd >= S.minTvl) &&
      (!q || `${r.name} ${r.slug} ${r.category} ${r.farm_archetype} ${r.chains.join(' ')} ${r.thesis}`.toLowerCase().includes(q)),
    );
  }

  function sortBoard(items) {
    const k = S.sort, d = S.dir, gr = { A: 3, B: 2, C: 1 };
    const val = (r) => k === 'name' ? r.name.toLowerCase() : k === 'implied' ? r.implied_value_usd : k === 'cond' ? r.conditional_value_usd : k === 'tvl' ? r.tvl_usd : k === 'growth' ? (r.change_7d ?? -1e9) : k === 'likelihood' ? r.launch_likelihood : k === 'grade' ? r.evidence_score * 10 + (gr[r.confidence] || 0) : k === 'risks' ? r.risks.length : r.rank;
    return items.slice().sort((a, b) => { const av = val(a), bv = val(b); return av < bv ? -d : av > bv ? d : (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0); });
  }

  function exportCsv(rows) {
    const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const hdr = 'rank,slug,name,tier,category,chains,tvl_usd,change_7d,value_low_usd,implied_value_usd,value_high_usd,conditional_value_usd,launch_likelihood,comp_count,confidence,evidence_score,risk_count,farm_archetype';
    const lines = [hdr].concat(rows.map((r) => [r.rank, r.slug, r.name, r.watchlist ? 'watchlist' : 'early', r.category, r.chains.join('|'), r.tvl_usd, r.change_7d ?? '', r.value_low_usd, r.implied_value_usd, r.value_high_usd, r.conditional_value_usd, r.launch_likelihood, r.comp_count, r.confidence, r.evidence_score, r.risks.length, r.farm_archetype].map(esc).join(',')));
    const url = URL.createObjectURL(new Blob([`${lines.join('\n')}\n`], { type: 'text/csv;charset=utf-8' }));
    const a = el('a', { href: url, download: `token-radar-${D.as_of}-${rows.length}rows.csv` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Header, Telemetry & Top 5
  function renderTopbar() {
    const nav = (id, l, n) => el('button', { type: 'button', 'aria-pressed': String(S.view === id), onclick: () => { S.view = id; writeHash(); render(); } }, l, n != null ? sp('nav-count', String(n)) : null);
    return el('header', { class: 'topbar' }, box('topbar-in',
      box('brand', el('span', { class: 'radar-mark', 'aria-hidden': 'true' }), box(null, tx('div', 'brand-title', `Token Radar // ${D.model_version}`), tx('div', 'brand-sub', 'Shrunk multiples · p25–p75 bands · LOO backtest · archetype plans'))),
      el('nav', { class: 'nav-tabs', 'aria-label': 'Radar views' }, nav('board', 'Pre-Token Board', D.board_size), nav('live', 'Live Comps', D.live_size), nav('methodology', 'Methodology & Backtest', null)),
      box('meta-chips', sp('chip', `AS OF ${D.as_of}`), sp('chip live-dot', `WL ${D.watchlist_size}/${D.watchlist_size}`), sp('chip', `MED ${fmtMult(D.global_median_multiple)} (n=${D.live_size})`)),
    ));
  }

  function renderKpis(ev) {
    const kpi = (l, v, s, c) => box('kpi card', sp('kpi-label', l), tx('b', c ? `kpi-val ${c}` : 'kpi-val', v), sp('kpi-sub', s));
    return el('section', { class: 'kpi-grid', 'aria-label': 'Radar telemetry' },
      kpi('Snapshot Scanned', String(D.total_protocols_scanned), `${D.live_total_size} live · ${D.total_protocols_scanned - D.live_total_size} pre-token`),
      kpi('Watchlist Covered', `${D.watchlist_size} / ${D.watchlist_size}`, `100% floor >= ${fmtUsd(D.floor_usd)} TVL`, 'accent'),
      kpi('Ranked Clean Board', String(D.board_size), `${D.watchlist_size} WL + ${D.early_size} early (${D.early_excluded_count} cut)`),
      kpi('Global Multiple', fmtMult(D.global_median_multiple), `n=${D.live_size} comps · p25–p75 ${D.global_p25_multiple.toFixed(3)}–${D.global_p75_multiple.toFixed(3)}x`, 'cyan'),
      kpi('LOO Backtest', `${BT.within_2x_pct}% in 2x`, `${BT.median_ape_pct}% med APE · ${BT.range_coverage_pct}% cov (n=${BT.n})`, ev.mod ? 'warn' : 'accent'),
    );
  }

  function renderTopPicks(ev) {
    return el('section', { 'aria-label': 'Top 5 picks' },
      box('sec-head', tx('h2', 'sec-title', ev.mod ? 'Top 5 Picks (Sandbox Re-Ranked)' : 'Top 5 Pre-Token Picks'), sp('sec-note', 'Base EV + p25–p75 range · click for waterfall, sensitivity, comps & farm plan')),
      box('picks-grid', ev.items.slice(0, 5).map((r) => el('button', { type: 'button', class: 'pick-card card', onclick: () => openDetail(r.slug) },
        box('pick-top', sp('pick-rank', `#${r.rank}`), box('row-flex',
          r.rank_delta ? sp(`badge ${r.rank_delta > 0 ? 'delta-up' : 'delta-dn'}`, `${r.rank_delta > 0 ? '+' : ''}${r.rank_delta}`) : null,
          sp(`badge ${r.watchlist ? 'wl' : 'early'}`, r.watchlist ? 'WL' : 'EARLY'), sp(`badge grade-${r.confidence}`, `${r.confidence} · n=${r.comp_count}`),
        )),
        box(null, tx('div', 'pick-name', r.name), tx('div', 'pick-cat', `${r.category} · ${r.farm_archetype}`)),
        box('pick-val-row', sp('pick-val', fmtUsd(r.implied_value_usd)), sp('pick-rng', `${fmtUsd(r.value_low_usd)}–${fmtUsd(r.value_high_usd)}`)),
        box('pick-metrics', box('pick-m', sp(null, 'TVL'), tx('b', null, fmtUsd(r.tvl_usd))), box('pick-m', sp(null, 'If Launch'), tx('b', 'cyan', fmtUsd(r.conditional_value_usd))), box('pick-m', sp(null, '7d / Prior'), tx('b', r.change_7d == null ? 'muted' : r.change_7d >= 0 ? 'pos' : 'neg', `${fmtPct(r.change_7d)} · ${Math.round(r.launch_likelihood * 100)}%`))),
        tx('p', 'pick-thesis', r.evidence[1] || r.evidence[0]),
      ))),
    );
  }

  function renderComparePanel(ev) {
    const rows = S.pinned.map((s) => ev.items.find((r) => r.slug === s)).filter(Boolean);
    if (!rows.length) return null;
    const row = (l, v, c) => box('cmp-row', sp('muted', l), sp(c ? `mono ${c}` : 'mono', v));
    return el('section', { class: 'cmp-panel card', 'aria-label': 'Side-by-side comparison' },
      box('cmp-head', tx('h2', 'sec-title', `Side-by-Side Compare (${rows.length}/3)`), btn('btn sm ghost', 'Clear Compare', () => { S.pinned = []; render(); })),
      box('cmp-grid', rows.map((r) => box('cmp-card',
        box('cmp-head', box('row-flex', sp('pick-rank', `#${r.rank}`), tx('b', null, r.name), sp(`badge grade-${r.confidence}`, `${r.confidence} · n=${r.comp_count}`)), box('row-flex', btn('btn sm', 'Detail', () => openDetail(r.slug)), btn('btn sm ghost', 'Unpin', () => togglePin(r.slug)))),
        row('Base (Low–High)', `${fmtUsd(r.implied_value_usd)} (${fmtUsd(r.value_low_usd)}–${fmtUsd(r.value_high_usd)})`, 'pos'),
        row('If Launch / Prior', `${fmtUsd(r.conditional_value_usd)} · ${Math.round(r.launch_likelihood * 100)}%`, 'cyan'),
        row('TVL / 7d', `${fmtUsd(r.tvl_usd)} · ${fmtPct(r.change_7d)}`),
        row('Nearest Comp', r.comp_names.length ? `${r.comp_names[0].name} (${r.comp_names[0].mcap_tvl_ratio.toFixed(2)}x)` : 'None (global)'),
        row('Risks', r.risks.length ? r.risks.map((x) => x.label).join(', ') : 'None', r.risks.length ? 'warn' : 'pos'),
        row('Farm', `${r.farm_archetype} · $${r.farm_plan.recommended_capital_usd} · ${r.farm_plan.est_weekly_time}`),
      ))),
    );
  }

  function renderSandbox(ev) {
    const sM = el('input', { type: 'range', min: '.5', max: '2', step: '.05', value: String(S.sb.mult), oninput: (e) => { S.sb.mult = Number(e.target.value); render(); } });
    const sL = el('input', { type: 'range', min: '.5', max: '1.5', step: '.05', value: String(S.sb.lp), oninput: (e) => { S.sb.lp = Number(e.target.value); render(); } });
    return el('section', { class: `sandbox card${ev.mod ? ' active' : ''}`, 'aria-label': 'Model sandbox' },
      box('sandbox-head', sp('sandbox-title', 'Model Sandbox'), ev.mod ? sp('badge flag', `Live sim · ${ev.shifts} shifts (board.json canonical)`) : sp('badge wl', `Canonical · ${parityN}/${D.board_size} parity`)),
      box('sandbox-controls',
        el('label', { class: 'slider-field' }, 'Multiple Scale', sM, sp('slider-val', `${S.sb.mult.toFixed(2)}x`)),
        el('label', { class: 'slider-field' }, 'Likelihood Scale', sL, sp('slider-val', `${S.sb.lp.toFixed(2)}x`)),
        ev.mod ? btn('btn sm ghost', 'Reset', () => { S.sb = { mult: 1, lp: 1 }; render(); }) : null,
      ),
    );
  }

  function renderControls(filtered) {
    const catC = {}, chC = {}, cfC = { A: 0, B: 0, C: 0 };
    D.rows.forEach((r) => { const c = r.category || 'Other'; catC[c] = (catC[c] || 0) + 1; cfC[r.confidence] = (cfC[r.confidence] || 0) + 1; r.chains.forEach((ch) => { chC[ch] = (chC[ch] || 0) + 1; }); });
    const cats = Object.keys(catC).sort(), chains = Object.keys(chC).sort((a, b) => chC[b] - chC[a] || (a < b ? -1 : 1));
    const set = (k) => (v) => { S[k] = k === 'minTvl' ? Number(v) : v; writeHash(); render(); };
    return box('controls card',
      fld('f-search', 'Search', el('input', { type: 'search', id: 'f-search', value: S.q, placeholder: 'Protocol, category, chain...', oninput: (e) => { S.q = e.target.value; writeHash(); render(true); } })),
      fld('f-tier', 'Tier', sel('f-tier', S.tier, [['all', `All (${D.board_size})`], ['watchlist', `Watchlist (${D.watchlist_size})`], ['early', `Early (${D.early_size})`]], set('tier'))),
      fld('f-cat', 'Category', sel('f-cat', S.category, [['all', `All (${cats.length})`], ...cats.map((c) => [c, `${c} (${catC[c]})`])], set('category'))),
      fld('f-chain', 'Chain', sel('f-chain', S.chain, [['all', `All (${chains.length})`], ...chains.map((ch) => [ch, `${ch} (${chC[ch]})`])], set('chain'))),
      fld('f-conf', 'Conf', sel('f-conf', S.conf, [['all', 'All'], ['A', `A (${cfC.A})`], ['B', `B (${cfC.B})`], ['C', `C (${cfC.C})`]], set('conf'))),
      fld('f-tvl', 'Min TVL', sel('f-tvl', S.minTvl, [[0, 'Any ($5M+)'], [10e6, '>= $10M'], [25e6, '>= $25M'], [50e6, '>= $50M'], [100e6, '>= $100M'], [250e6, '>= $250M']], set('minTvl'))),
      el('button', { type: 'button', class: 'btn', onclick: () => exportCsv(sortBoard(filtered)) }, iconSvg('csv'), 'CSV'),
      hasFilters() ? btn('btn ghost', 'Clear', clearFilters) : null,
      box('result-meta', box(null, 'Showing ', tx('b', null, String(filtered.length)), ` of ${D.board_size}`), tx('div', 'dim', `${fmtUsd(filtered.reduce((s, r) => s + r.implied_value_usd, 0))} base EV`)),
    );
  }

  const sortTh = (ck, cd, fn, k, l, r) => el('th', { scope: 'col', class: r ? 'r' : null }, el('button', { type: 'button', class: ck === k ? 'sorted' : null, onclick: () => fn(k) }, l + (ck === k ? (cd < 0 ? ' ↓' : ' ↑') : '')));

  function renderBoardTable(filtered) {
    const list = sortBoard(filtered);
    if (!list.length) return box('panel card', box('empty', tx('h3', null, 'No protocols match these filters'), tx('p', null, 'Widen filters to inspect the radar.'), btn('btn', 'Clear Filters', clearFilters, { 'aria-pressed': 'true' })));
    const maxL = Math.log10(Math.max(10, list.reduce((m, r) => Math.max(m, r.value_high_usd), 10))), minL = Math.log10(Math.max(1, list.reduce((m, r) => Math.min(m, r.value_low_usd), 1e12))), spL = Math.max(.5, maxL - minL);
    const pos = (v) => clamp(((Math.log10(Math.max(1, v)) - minL) / spL) * 100, 0, 100);
    const onSort = (k) => { S.sort === k ? (S.dir = -S.dir) : (S.sort = k, S.dir = (k === 'rank' || k === 'name') ? 1 : -1); writeHash(); render(); };
    const sTh = (k, l, r) => sortTh(S.sort, S.dir, onSort, k, l, r);

    return box('panel card', box('table-wrap', tbl(
      [th(null, 'Pin'), sTh('rank', 'Rank', 0), sTh('name', 'Protocol / Category / Rationale', 0), sTh('tvl', 'TVL', 1), sTh('growth', '7d', 1), sTh('implied', 'Base & Range (p25–p75)', 1), sTh('cond', 'If Launch', 1), sTh('likelihood', 'Prior', 1), sTh('grade', 'Conf (n)', 1), sTh('risks', 'Risks', 1)],
      list.map((r) => {
        const gCls = r.change_7d == null ? 'dim' : r.change_7d >= 0 ? 'pos' : 'neg', ch = r.chains.length ? r.chains.slice(0, 2).join(', ') + (r.chains.length > 2 ? ` +${r.chains.length - 2}` : '') : 'Unspecified';
        const lp = Math.round(r.launch_likelihood * 100), lo = pos(r.value_low_usd), hi = Math.max(lo + 3, pos(r.value_high_usd)), bp = clamp(pos(r.implied_value_usd), lo, hi);
        const pin = S.pinned.includes(r.slug), hiR = r.risks.some((x) => x.severity === 'high'), tip = r.risks.length ? r.risks.map((x) => x.label).join(' · ') : 'Clean';
        return el('tr', { class: 'clickable', 'data-selected': String(S.selected === r.slug), tabindex: '0', onclick: () => openDetail(r.slug), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } } },
          el('td', null, el('button', { type: 'button', class: 'btn pin', 'aria-pressed': String(pin), 'aria-label': `Compare ${r.name}`, onclick: (e) => { e.stopPropagation(); togglePin(r.slug); } }, pin ? 'PIN' : '+')),
          el('td', null, el('span', { class: 'rank-wrap' }, `#${r.rank}`, r.rank_delta ? sp(`badge ${r.rank_delta > 0 ? 'delta-up' : 'delta-dn'}`, `${r.rank_delta > 0 ? '+' : ''}${r.rank_delta}`) : null)),
          el('td', null, box('proto-cell', box('row-flex', sp('proto-name', r.name), sp(`badge ${r.watchlist ? 'wl' : 'early'}`, r.watchlist ? 'WL' : 'EARLY'), sp('badge arch', r.farm_archetype)), tx('div', 'proto-sub', `${r.category} · ${ch} · ${fmtAge(r.age_days)}`), tx('div', 'proto-thesis', r.thesis))),
          td('r num', fmtUsd(r.tvl_usd)), td(`r num ${gCls}`, fmtPct(r.change_7d)),
          el('td', { class: 'r' }, box('imp-cell', box('imp-top', sp('imp-usd', fmtUsd(r.implied_value_usd)), sp('imp-sub', `${fmtUsd(r.value_low_usd)}–${fmtUsd(r.value_high_usd)}`)), el('div', { class: 'rng-bar', title: `Low ${fmtUsd(r.value_low_usd)} · Base ${fmtUsd(r.implied_value_usd)} · High ${fmtUsd(r.value_high_usd)}` }, el('span', { class: 'rng-span', style: `left:${lo.toFixed(1)}%;width:${(hi - lo).toFixed(1)}%` }), el('span', { class: 'rng-dot', style: `left:calc(${bp.toFixed(1)}% - 1.5px)` })))),
          td('r num cyan', fmtUsd(r.conditional_value_usd)),
          el('td', { class: 'r' }, box('prob-wrap', el('div', { class: 'bar sm', 'aria-hidden': 'true' }, el('i', { style: `width:${lp}%;opacity:${.35 + .65 * r.launch_likelihood}` })), sp('num', `${lp}%`))),
          el('td', { class: 'r' }, sp(`badge grade-${r.confidence}`, `${r.confidence} · n=${r.comp_count}`)),
          el('td', { class: 'r' }, r.risks.length ? el('span', { class: `badge ${hiR ? 'risk-hi' : 'flag'}`, title: tip }, iconSvg('warn'), String(r.risks.length)) : el('span', { class: 'badge clean', title: tip }, iconSvg('check'), '0')),
        );
      }),
    )));
  }

  function renderLiveView() {
    const cats = [...new Set(D.live.map((r) => r.category || 'Other'))].sort(), q = S.liveQ.trim().toLowerCase();
    const kv = (x) => S.liveSort === 'tvl' ? x.tvl_usd : S.liveSort === 'ratio' ? x.mcap_tvl_ratio : S.liveSort === 'growth' ? (x.change_7d ?? -1e9) : S.liveSort === 'name' ? x.name.toLowerCase() : x.mcap_usd;
    const rows = D.live.filter((r) => (S.liveCat === 'all' || (r.category || 'Other') === S.liveCat) && (!q || `${r.name} ${r.symbol || ''} ${r.category || ''} ${(r.chains || []).join(' ')}`.toLowerCase().includes(q)))
      .sort((a, b) => { const av = kv(a), bv = kv(b); return av < bv ? -S.liveDir : av > bv ? S.liveDir : (a.slug < b.slug ? -1 : 1); });
    const onSort = (k) => { S.liveSort === k ? (S.liveDir = -S.liveDir) : (S.liveSort = k, S.liveDir = k === 'name' ? 1 : -1); render(); };
    const lTh = (k, l, r) => sortTh(S.liveSort, S.liveDir, onSort, k, l, r);

    return box('stack',
      box('banner card', box(null, tx('h2', null, 'Live-Token Comparables (Separated from Pre-Token Board)'), tx('p', null, `${D.live_size} live protocols (mcap>0, TVL>=${fmtUsd(D.floor_usd)}, non-CEX, non-versioned) of ${D.live_total_size} live tokens calibrate multiples (winsorized 0.01x..1.00x, shrunk n/(n+6), p90 cap ${fmtMult(D.global_p90_multiple)}) and power the LOO backtest.`)), sp('badge wl', `MED ${fmtMult(D.global_median_multiple)} · n=${D.live_size}`)),
      box('controls card',
        fld('l-q', 'Search Live', el('input', { type: 'search', id: 'l-q', value: S.liveQ, placeholder: 'Filter live comps...', oninput: (e) => { S.liveQ = e.target.value; render(true); } })),
        fld('l-cat', 'Category', sel('l-cat', S.liveCat, [['all', `All (${cats.length})`], ...cats.map((c) => [c, c])], (v) => { S.liveCat = v; render(); })),
        box('result-meta', 'Showing ', tx('b', null, String(rows.length)), ` of ${D.live_size} comps`),
      ),
      box('panel card', box('table-wrap', tbl(
        [lTh('name', 'Live Protocol / Ticker', 0), lTh('tvl', 'TVL', 1), lTh('mcap', 'Market Cap', 1), lTh('ratio', 'Raw MCap/TVL', 1), th('r', 'Winsorized'), lTh('growth', '7d TVL', 1)],
        rows.map((r) => el('tr', null, el('td', null, box('proto-cell', box('row-flex', sp('proto-name', r.name), r.symbol ? sp('badge', r.symbol) : null), tx('div', 'proto-sub', `${r.category || 'Other'} · ${(r.chains || []).slice(0, 2).join(', ')}`))), td('r num', fmtUsd(r.tvl_usd)), td('r num pos', fmtUsd(r.mcap_usd)), td('r num', fmtMult(r.mcap_tvl_ratio)), td('r num muted', fmtMult(r.winsorized_ratio)), td(`r num ${r.change_7d == null ? 'dim' : r.change_7d >= 0 ? 'pos' : 'neg'}`, fmtPct(r.change_7d)))),
      ))),
    );
  }

  // Inline SVG Charts
  function renderScatterSvg(rows) {
    const W = 620, H = 264, pL = 52, pR = 16, pT = 16, pB = 34, pw = W - pL - pR, ph = H - pT - pB;
    const minX = Math.log10(5e6), maxX = Math.log10(4.2e9), minY = Math.log10(5e4), maxY = Math.log10(1.2e8);
    const sx = (v) => pL + ((Math.log10(Math.max(5e6, v)) - minX) / (maxX - minX)) * pw;
    const sy = (v) => pT + ph - ((Math.log10(Math.max(5e4, v)) - minY) / (maxY - minY)) * ph;
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg', role: 'img', 'aria-label': 'Implied value vs TVL log-log scatter' });
    const add = (t, a, x) => svg.appendChild(svgEl(t, a, x));
    const txt = (x, y, f, sz, an, s) => add('text', { x, y, fill: f, 'font-size': sz, 'font-family': 'monospace', 'text-anchor': an }, s);

    [1e7, 5e7, 2.5e8, 1e9, 3e9].forEach((v) => { const x = sx(v); add('line', { x1: x, y1: pT, x2: x, y2: pT + ph, stroke: v === 5e7 ? '#2f4754' : '#18242b', 'stroke-dasharray': v === 5e7 ? '4 3' : '' }); txt(x, H - 16, v === 5e7 ? '#2ee6a6' : '#6c827c', 9.5, 'middle', fmtUsd(v)); });
    [1e5, 5e5, 2e6, 1e7, 5e7].forEach((v) => { const y = sy(v); add('line', { x1: pL, y1: y, x2: pL + pw, y2: y, stroke: '#18242b' }); txt(pL - 6, y + 3, '#6c827c', 9.5, 'end', fmtUsd(v)); });
    txt(sx(5e7) + 4, pT + 10, '#2ee6a6', 9, 'start', '$50M floor');
    [[.15, '15% TVL'], [.05, '5% TVL'], [.015, '1.5% TVL']].forEach(([m, l]) => { const x1 = Math.max(5e6, 5e4 / m), x2 = Math.min(4.2e9, 1.2e8 / m); add('line', { x1: sx(x1), y1: sy(x1 * m), x2: sx(x2), y2: sy(x2 * m), stroke: '#253943', 'stroke-dasharray': '3 4' }); txt(sx(x2) - 4, sy(x2 * m) - 4, '#677f79', 8.5, 'end', l); });
    rows.slice().reverse().forEach((r) => { const c = add('circle', { cx: sx(r.tvl_usd).toFixed(1), cy: sy(r.implied_value_usd).toFixed(1), r: r.watchlist ? (r.rank <= 5 ? 4.8 : 3.5) : 2.3, fill: r.watchlist ? (r.launch_likelihood <= .35 ? '#f2b749' : '#2ee6a6') : '#3d6f74', opacity: r.watchlist ? .92 : .65, stroke: r.rank <= 5 ? '#070b0d' : 'none' }); c.appendChild(svgEl('title', null, `#${r.rank} ${r.name}: TVL ${fmtUsd(r.tvl_usd)}, Base ${fmtUsd(r.implied_value_usd)}`)); });
    [[0, 0, -9, 'middle'], [1, -8, -5, 'end'], [2, -8, 12, 'end'], [3, -6, -9, 'end'], [4, 0, 14, 'middle']].forEach(([idx, dx, dy, an]) => { const r = rows[idx]; if (r) txt(clamp(sx(r.tvl_usd) + dx, pL + 4, W - pR - 4).toFixed(1), clamp(sy(r.implied_value_usd) + dy, pT + 10, pT + ph - 4).toFixed(1), '#dceae4', 9, an, `#${r.rank} ${r.name.length > 13 ? `${r.name.slice(0, 12)}…` : r.name}`); });
    txt(pL + pw / 2, H - 2, '#96aca6', 9, 'middle', 'Total Value Locked (log scale) · Y: Base Implied Value');
    return svg;
  }

  function renderCategoryMultiplesSvg() {
    const cats = D.empirical_multiples.filter((c) => c.board_count > 0 && (c.comp_count > 0 || c.board_count >= 4)).slice().sort((a, b) => b.shrunk_multiple - a.shrunk_multiple || b.comp_count - a.comp_count).slice(0, 12);
    const maxX = Math.max(.45, cats.reduce((m, c) => Math.max(m, c.shrunk_p75), .1) * 1.08);
    const W = 540, rowH = 21, pT = 10, pL = 152, pR = 96, H = pT + cats.length * rowH + 16, barMax = W - pL - pR;
    const xOf = (v) => pL + (v / maxX) * barMax;
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg', role: 'img', 'aria-label': 'Shrunk category multiples with p25 to p75 range and comp count' });
    const add = (t, a, x) => svg.appendChild(svgEl(t, a, x));
    const txt = (x, y, f, an, s) => add('text', { x, y, fill: f, 'font-size': 9.5, 'font-family': 'monospace', 'text-anchor': an }, s);

    const gx = xOf(D.global_median_multiple);
    add('line', { x1: gx, y1: pT - 2, x2: gx, y2: H - 14, stroke: '#2ee6a6', 'stroke-dasharray': '3 3', opacity: .7 });
    txt(gx + 3, H - 3, '#2ee6a6', 'start', `global ${fmtMult(D.global_median_multiple)}`);
    cats.forEach((c, i) => {
      const y = pT + i * rowH, f = c.comp_count >= 4 ? '#2ee6a6' : c.comp_count >= 2 ? '#56c2e6' : '#f2b749';
      txt(pL - 7, y + 12, '#cfe0da', 'end', c.category.length > 20 ? `${c.category.slice(0, 19)}…` : c.category);
      add('rect', { x: pL, y: y + 4, width: barMax, height: 10, rx: 2, fill: '#121c22' });
      add('rect', { x: xOf(c.shrunk_p25).toFixed(1), y: y + 6, width: Math.max(2, xOf(c.shrunk_p75) - xOf(c.shrunk_p25)).toFixed(1), height: 6, rx: 2, fill: f, opacity: .32 });
      add('rect', { x: pL, y: y + 4, width: Math.max(3, xOf(c.shrunk_multiple) - pL).toFixed(1), height: 10, rx: 2, fill: f, opacity: .85 });
      txt(pL + barMax + 7, y + 12, '#e8f2ee', 'start', `${fmtMult(c.shrunk_multiple)} (n=${c.comp_count})`);
    });
    return svg;
  }

  function renderMethodologyView(ev) {
    const emp = D.empirical_multiples.filter((c) => c.board_count > 0 || c.comp_count > 0);
    const fac = (t, b) => box('factor-box', tx('h4', null, t), tx('p', null, b));
    const leg = (c, l) => el('span', { class: 'legend-item' }, el('span', { class: 'dot', style: `background:${c}` }), l);
    const bts = (l, v, c) => box('bt-stat', sp(null, l), tx('b', c || null, v));

    return box('stack',
      el('section', { class: 'method-top' },
        box('formula-card card',
          box('sec-head', tx('h2', 'sec-title', `Formula & Shrinkage (${D.model_version})`), sp('sec-note', 'Zero hardcoded names · derived from snapshot')),
          tx('div', 'formula-box', 'base = TVL × mult × prior × growth × maturity × breadth  |  band: p25–p75  |  cond = base / prior'),
          box('formula-grid',
            fac('1. Shrinkage n/(n+6)', `Live $50M+ comps (n=${D.live_size}) winsorized [0.01x,1.00x], shrunk n/(n+6) toward ${fmtMult(D.global_median_multiple)} so thin n=1 categories cannot dominate.`),
            fac('2. p90 Cap & Bands', `Multiples cap at empirical comp p90 (${fmtMult(D.global_p90_multiple)}). For n<3, p25/p75 widen with global quartiles (${D.global_p25_multiple.toFixed(3)}–${D.global_p75_multiple.toFixed(3)}x).`),
            fac('3. Factors & Grade Caps', 'Priors 15–85%; growth 1+0.25·tanh(g/40); maturity 0.65→1.10→0.75; breadth <=1.15x. Grade caps: n=0→C (<=64), n=1–3→B max, A requires n>=4 & >=82.'),
          ),
          box('caveats', sp(null, 'Limitations: live comps use circulating MCap, not FDV.'), sp(null, 'Priors are judgment, not calibrated forecasts.'), sp(null, `Frozen ${D.as_of}; "records no token" != proof none exists.`), sp(null, `Early pool applies watchlist rules: ${D.early_excluded_count} junk cut (${D.early_size} kept).`)),
        ),
        box('bt-card card',
          box('sec-head', tx('h2', 'sec-title', `LOO Backtest (n=${BT.n})`), sp('sec-note', 'No launch discount')),
          box('bt-grid', bts('Median APE', `${BT.median_ape_pct}%`, 'warn'), bts('Within 2x', `${BT.within_2x_pct}% (${BT.within_2x_count}/${BT.n})`, 'accent'), bts('Within 3x', `${BT.within_3x_pct}% (${BT.within_3x_count}/${BT.n})`, 'cyan'), bts('p25–p75 Cov', `${BT.range_coverage_pct}% (${BT.range_coverage_count}/${BT.n})`, 'accent')),
          tx('p', 'bt-note', BT.interpretation),
        ),
      ),
      el('section', { class: 'charts-grid' },
        box('chart-card card', box('chart-head', tx('h3', 'chart-title', `Implied Value vs TVL (${D.board_size} Pre-Token)`), sp('chart-sub', 'Log-log + iso-multiples')), renderScatterSvg(ev.items), box('legend', leg('#2ee6a6', 'Watchlist (>=45%)'), leg('#f2b749', 'Watchlist (<=35%)'), leg('#3d6f74', 'Early (<$50M)'))),
        box('chart-card card', box('chart-head', tx('h3', 'chart-title', 'Board Category Multiples & p25–p75 Bands'), sp('chart-sub', 'Bar = shrunk med · span = p25–p75 · labeled n')), renderCategoryMultiplesSvg(), box('legend', leg('#2ee6a6', 'n>=4 comps'), leg('#56c2e6', 'n=2–3 comps'), leg('#f2b749', 'n<=1 thin'))),
      ),
      el('section', { class: 'panel card method-table' },
        box('panel-head', tx('h3', 'chart-title', 'Empirical Category Table (Shrunk n/(n+6), p90 Cap)'), sp('chart-sub', `Global med ${fmtMult(D.global_median_multiple)} · p25 ${fmtMult(D.global_p25_multiple)} · p75 ${fmtMult(D.global_p75_multiple)} · p90 ${fmtMult(D.global_p90_multiple)}`)),
        box('table-wrap', tbl(
          [th(null, 'Category'), th('r', 'n'), th('r', 'Raw Med'), th('r', 'Shrunk'), th('r', 'p25'), th('r', 'p75'), th('r', 'Prior'), th('r', 'Rows')],
          emp.map((c) => el('tr', null, td(null, c.category), td(`r num ${c.comp_count >= 4 ? 'pos' : c.comp_count < 2 ? 'warn' : ''}`, String(c.comp_count)), td('r num muted', c.raw_median == null ? 'global' : fmtMult(c.raw_median)), td('r num pos', fmtMult(c.shrunk_multiple)), td('r num muted', fmtMult(c.shrunk_p25)), td('r num cyan', fmtMult(c.shrunk_p75)), td('r num', `${Math.round(c.launch_likelihood * 100)}%`), td('r num', String(c.board_count)))),
        )),
      ),
    );
  }

  // Detail Drawer
  const dialog = el('dialog', { class: 'detail', id: 'detail-drawer', 'aria-labelledby': 'd-title' });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => {
    if (S.selected !== null) { S.selected = null; writeHash(); app.querySelectorAll('tbody tr[data-selected="true"]').forEach((tr) => tr.setAttribute('data-selected', 'false')); }
  });

  function openDetail(slug) {
    const ev = evaluateBoard(), it = ev.items.find((r) => r.slug === slug);
    if (!it) return;
    S.selected = slug; writeHash();
    const m = it.model, c = it.calc, fp = it.farm_plan, sn = it.sensitivity, chN = Math.max(1, it.chains.length);
    const gCls = it.change_7d == null ? 'dim' : it.change_7d >= 0 ? 'pos' : 'neg', pin = S.pinned.includes(it.slug);
    const eq = (l, v, cl) => box('eq-row', sp('eq-l', l), sp(cl ? `eq-v ${cl}` : 'eq-v', v));
    const dPct = (v) => fmtPct(((v - it.cImp) / it.cImp) * 100);
    const kBox = (l, v, s, vc, sc) => box('d-kpi', sp(null, l), tx('b', vc || null, v), tx('small', sc || null, s));

    const compSec = dsec(`Nearest Category Comps (${it.category}, n=${it.comp_count})`,
      it.comp_names.length
        ? [tbl([th(null, 'Comp'), th('r', 'TVL'), th('r', 'MCap'), th('r', 'Mult')], it.comp_names.map((p) => el('tr', null, el('td', null, tx('b', null, p.name), p.symbol ? sp('muted', ` (${p.symbol})`) : null), td('r num', fmtUsd(p.tvl_usd)), td('r num pos', fmtUsd(p.mcap_usd)), td('r num', fmtMult(p.mcap_tvl_ratio)))), 'sub-tbl'),
           tx('p', 'parity-note', `Shrunk n/(n+6) → ${fmtMult(m.category_multiple)} (p25 ${fmtMult(m.multiple_p25)}, p75 ${fmtMult(m.multiple_p75)}).`)]
        : tx('p', 'parity-note', `0 $50M+ live comps in ${it.category}; uses global med ${fmtMult(D.global_median_multiple)} (p25–p75 ${D.global_p25_multiple.toFixed(3)}–${D.global_p75_multiple.toFixed(3)}x).`),
    );

    dialog.textContent = '';
    dialog.appendChild(box('d-head',
      box(null,
        box('row-flex', sp('pick-rank', `RANK #${it.rank}/${D.board_size}`), sp(`badge ${it.watchlist ? 'wl' : 'early'}`, it.watchlist ? 'WATCHLIST' : 'EARLY'), sp(`badge grade-${it.confidence}`, `GRADE ${it.confidence} · ${it.evidence_score}/100 · n=${it.comp_count}`), sp('badge arch', fp.archetype)),
        el('h2', { id: 'd-title', text: it.name }),
        tx('p', 'proto-sub', `${it.category} · ${it.chains.length ? it.chains.join(', ') : 'Unspecified'} · ${it.listed_at ? `Listed ${it.listed_at}` : 'listed_at missing'}`),
      ),
      box('row-flex', btn('btn sm pin', pin ? 'Pinned' : 'Pin Compare', () => { togglePin(it.slug); openDetail(it.slug); }, { 'aria-pressed': String(pin) }), btn('btn sm', 'Close (Esc)', () => dialog.close())),
    ));

    dialog.appendChild(box('d-body',
      box('d-kpis',
        kBox('Base Implied EV', fmtUsd(it.implied_value_usd), `Range ${fmtUsd(it.value_low_usd)}–${fmtUsd(it.value_high_usd)}`, 'pos'),
        kBox('If Launch (Cond.)', fmtUsd(it.conditional_value_usd), `Base / ${Math.round(it.launch_likelihood * 100)}% prior`, 'cyan'),
        kBox('Snapshot TVL', fmtUsd(it.tvl_usd), `7d ${fmtPct(it.change_7d)} · ${fmtAge(it.age_days)}`, null, gCls),
        kBox('Category Mult', `${fmtMult(m.category_multiple)} (n=${it.comp_count})`, `Eff ${(it.implied_multiple * 100).toFixed(2)}% TVL`),
      ),
      box('d-two',
        box('stack',
          dsec('Valuation Waterfall',
            box('eq-table',
              eq('Snapshot TVL', fmtUsd(it.tvl_usd)),
              eq(m.category_comp_count ? `× Cat Mult (n=${m.category_comp_count}, raw ${fmtMult(m.category_raw_median)})` : '× Cat Mult (n=0 → global)', `${c.cm.toFixed(4)}x`),
              eq(`× Launch Prior (${it.category})`, `${c.lp.toFixed(2)}x (${Math.round(c.lp * 100)}%)`),
              eq('× Damped 7d Growth (tanh)', `${c.gm.toFixed(4)}x`),
              eq(`× Maturity (${fmtAge(it.age_days)})`, `${c.mm.toFixed(4)}x`),
              eq(`× Breadth (${chN} ${chN === 1 ? 'chain' : 'chains'})`, `${c.bm.toFixed(4)}x`),
              eq('= Base (Low–High | If Launch)', `${fmtUsd(it.implied_value_usd)} (${fmtUsd(it.value_low_usd)}–${fmtUsd(it.value_high_usd)} | ${fmtUsd(it.conditional_value_usd)})`, 'pos'),
            ),
            tx('p', 'parity-note', ev.mod ? `Sandbox active (canonical: #${it.cRank}, ${fmtUsd(it.cImp)}).` : `Live recompute = ${fmtUsd(c.implied)} (exact board.json match).`),
          ),
          dsec('Sensitivity', tbl([th(null, 'Scenario'), th('r', 'Implied USD'), th('r', 'vs Base')], [
            [`Prior -20pp (${sn.likelihood_minus_20pp_pct}%)`, sn.likelihood_minus_20pp],
            [`Prior +20pp (${sn.likelihood_plus_20pp_pct}%)`, sn.likelihood_plus_20pp],
            [`Multiple p25 (${fmtMult(m.multiple_p25)})`, sn.multiple_p25],
            [`Multiple p75 (${fmtMult(m.multiple_p75)})`, sn.multiple_p75],
          ].map(([l, v]) => el('tr', null, td(null, l), td('r num', fmtUsd(v)), td(`r num ${v >= it.cImp ? 'pos' : 'neg'}`, dPct(v)))), 'sub-tbl')),
        ),
        box('stack',
          dsec('Evidence', el('ul', { class: 'ev-list' }, it.evidence.map((b) => el('li', { text: b })))),
          dsec(`Risks (${it.risks.length})`, it.risks.length ? el('ul', { class: 'risk-list' }, it.risks.map((rk) => el('li', { class: rk.severity === 'high' ? 'hi' : null }, sp(`badge ${rk.severity === 'high' ? 'risk-hi' : 'flag'}`, rk.label), sp(null, rk.detail)))) : tx('p', 'parity-note', 'No automated risk flags.')),
          compSec,
        ),
      ),
      dsec(`Archetype Farm Plan: ${fp.archetype} (${fp.steps.length}-Step Checklist)`,
        box('farm-summary', box(null, sp(null, 'Archetype'), tx('b', 'cyan', fp.archetype)), box(null, sp(null, 'Primary Chain'), tx('b', null, it.chains[0] || 'Main')), box(null, sp(null, 'Weekly Time'), tx('b', null, fp.est_weekly_time)), box(null, sp(null, 'Hold / Review'), tx('b', null, `${fp.hold_days}d (${fp.review_by_date})`))),
        box('tiers-grid', fp.capital_tiers.map((t) => box('tier-box', tx('b', null, `${t.label} Tier`), sp(null, t.buys)))),
        el('ol', { class: 'farm-list' }, fp.steps.map((st, i) => {
          const ck = `${it.slug}:${i}`, done = Boolean(S.checked[ck]);
          const cb = el('input', { type: 'checkbox', checked: done, onchange: () => { S.checked[ck] = cb.checked; li.classList.toggle('done', cb.checked); } });
          const li = el('li', { class: `farm-item${done ? ' done' : ''}` }, el('label', { class: 'farm-check' }, cb, sp('farm-phase', `${i + 1}. ${st.phase}`)), tx('p', 'farm-action', st.action), box('farm-meta', el('span', { class: 'farm-pill' }, tx('b', null, 'COST: '), st.cost), el('span', { class: 'farm-pill' }, tx('b', null, 'TIME: '), st.time)));
          return li;
        })),
        box('hygiene-box', box(null, tx('b', 'warn', 'Exit Triggers: '), el('ul', { class: 'exit-list' }, fp.exit_triggers.map((t) => el('li', { text: t })))), box(null, tx('b', 'pos', 'Sybil Hygiene: '), sp('muted', fp.sybil_hygiene))),
      ),
    ));
    if (!dialog.isConnected) app.appendChild(dialog);
    if (typeof dialog.showModal === 'function') { if (!dialog.open) dialog.showModal(); } else dialog.setAttribute('open', '');
  }

  function render(keepFocus) {
    const fId = keepFocus && document.activeElement ? document.activeElement.id : null;
    const sAt = keepFocus && document.activeElement && typeof document.activeElement.selectionStart === 'number' ? document.activeElement.selectionStart : null;
    const ev = evaluateBoard(), filtered = filterBoard(ev.items);

    app.textContent = '';
    app.appendChild(renderTopbar());
    const main = el('main', { class: 'shell' }, renderKpis(ev));
    if (S.view === 'board') {
      if (!hasFilters()) main.appendChild(renderTopPicks(ev));
      const cmp = renderComparePanel(ev);
      if (cmp) main.appendChild(cmp);
      main.appendChild(renderSandbox(ev));
      main.appendChild(renderControls(filtered));
      main.appendChild(renderBoardTable(filtered));
    } else if (S.view === 'live') main.appendChild(renderLiveView());
    else main.appendChild(renderMethodologyView(ev));
    main.appendChild(el('footer', { class: 'footer-bar' },
      tx('span', null, `Token Radar ${D.model_version} · Frozen DefiLlama snapshot ${D.as_of} · Offline build`),
      tx('span', null, 'Records no token != confirmed tokenless · Order-of-magnitude model, not financial advice'),
    ));
    app.appendChild(main);
    if (!dialog.isConnected) app.appendChild(dialog);
    app.setAttribute('aria-busy', 'false');

    if (fId) {
      const t = document.getElementById(fId);
      if (t) { t.focus(); if (sAt !== null && typeof t.setSelectionRange === 'function') t.setSelectionRange(sAt, sAt); }
    }
  }

  readRoute();
  render(false);
  if (S.selected) openDetail(S.selected);
  window.addEventListener('hashchange', () => {
    readRoute(); render(false);
    if (S.selected) openDetail(S.selected); else if (dialog.open) dialog.close();
  });
})();
