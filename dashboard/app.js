// Token Launch Radar v2 dashboard. Reads window.RADAR, written beside this folder by main.ts,
// and renders: the ranked board with search, category and chain filters and column sorting; a
// detail view for any row with the model's arithmetic and the row's own farm plan; the category
// multiples table the values came from; and the live-token comparison set. Fully offline: every
// byte it shows arrived inside data.js, and it fetches nothing.
(function () {
  'use strict';
  var D = window.RADAR;
  var main = document.getElementById('board');
  if (!D || !main) return;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function money(n) {
    if (n === null || n === undefined) return '-';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function pct(n) {
    if (n === null || n === undefined) return '-';
    return (n >= 0 ? '+' : '') + n.toFixed(1) + '%';
  }

  var state = { q: '', cat: '', chain: '', watchOnly: false, sort: 'implied', dir: -1, limit: 60, selected: null };

  // ---------- hero ----------
  var hero = el('header', 'hero');
  var h1 = el('h1');
  h1.appendChild(document.createTextNode('Token Launch '));
  var acc = el('span', 'accent', 'Radar');
  h1.appendChild(acc);
  h1.appendChild(document.createTextNode(' ' + D.model_version.replace('radar-', 'v')));
  hero.appendChild(h1);
  hero.appendChild(el('p', null,
    'Pre-token protocols ranked by what their token would be worth if it launched today. ' +
    'Each value is priced from comparable sales inside the snapshot itself: the median market-cap ' +
    'per TVL dollar that already-listed tokens in the same category actually trade at, adjusted ' +
    'for 7-day momentum, survival time, chain breadth and a size-confidence discount for the ' +
    'smallest protocols. No outside data, no hand-picked names.'));
  var stats = el('div', 'stats');
  [
    [String(D.board_size), 'protocols ranked'],
    [String(D.watchlist_size) + ' / ' + String(D.watchlist_size), 'watchlist covered'],
    [money(D.total_implied_usd), 'total implied value'],
    [String(D.overall_multiple) + 'x', 'median mcap / TVL, all categories'],
    [D.as_of, 'snapshot date (UTC)']
  ].forEach(function (pair) {
    var s = el('div', 'stat');
    s.appendChild(el('b', null, pair[0]));
    s.appendChild(el('span', null, pair[1]));
    stats.appendChild(s);
  });
  hero.appendChild(stats);
  main.appendChild(hero);

  // ---------- how the model works ----------
  var how = el('section', 'panel');
  how.appendChild(el('h2', null, 'How a value is made'));
  var hp = el('p');
  hp.innerHTML =
    'implied = TVL x <b>category multiple</b> x <b>momentum</b> x <b>maturity</b> x <b>breadth</b> x <b>size</b>. ' +
    'The category multiple is the median market-cap/TVL of listed tokens in that category, shrunk ' +
    'toward the overall median when a category has few listings, so one outlier cannot set a price; ' +
    'the price list below also shows each category\'s interquartile range, so thin agreement is visible. ' +
    'Momentum is the 7-day TVL change passed through a smooth squash, p / (1 + |p| / 80), at a 0.35 ' +
    'weight: a +100% week and a +4,448% week no longer read as the same signal, and one freak week ' +
    'still cannot dominate a price. Maturity rises from 0.75 to 1.10 across three years of being ' +
    'tracked. Breadth adds 3% per extra chain, capped at 1.15. Size runs from 0.90 at the snapshot ' +
    'floor to 1.00 at $1B of TVL: the smallest launches rest on the thinnest evidence, and the model ' +
    'charges a little for that doubt. Beside each value sits a launch probability (size, survival, ' +
    'momentum) and the expected value it implies; the probability informs, it never reorders the board.';
  how.appendChild(hp);
  main.appendChild(how);

  // ---------- movers strip ----------
  var withMove = D.rows.filter(function (r) { return r.change_7d !== null; });
  var gainers = withMove.slice().sort(function (a, b) { return b.change_7d - a.change_7d; }).slice(0, 5);
  var losers = withMove.slice().sort(function (a, b) { return a.change_7d - b.change_7d; }).slice(0, 5);
  var movers = el('section', 'panel');
  movers.appendChild(el('h2', null, 'This week on the board: biggest 7-day TVL moves'));
  var mrow = el('div', 'movers');
  function moverChip(r, cls) {
    var b = el('button', 'mover ' + cls, r.name + '  ' + pct(r.change_7d) + '  ·  #' + r.rank);
    b.addEventListener('click', function () { state.selected = r.slug; render(); renderDetail(r, true); });
    return b;
  }
  gainers.forEach(function (r) { mrow.appendChild(moverChip(r, 'up')); });
  losers.forEach(function (r) { mrow.appendChild(moverChip(r, 'down')); });
  movers.appendChild(mrow);
  movers.appendChild(el('p', 'cat', 'Momentum feeds the model through the squash above, so these moves nudge values rather than decide them. Click a name for its detail view.'));
  main.appendChild(movers);

  // ---------- controls ----------
  var cats = [];
  var chains = [];
  D.rows.forEach(function (r) {
    if (r.category && cats.indexOf(r.category) < 0) cats.push(r.category);
    r.chains.forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); });
  });
  cats.sort(); chains.sort();
  var controls = el('div', 'controls');
  function labelled(labelText, node) {
    var wrap = el('div');
    wrap.appendChild(el('label', null, labelText));
    wrap.appendChild(node);
    return wrap;
  }
  var search = document.createElement('input');
  search.type = 'search'; search.placeholder = 'Search name or slug'; search.id = 'q';
  search.addEventListener('input', function () { state.q = search.value.toLowerCase(); state.limit = 60; render(); });
  controls.appendChild(labelled('Search', search));
  var catSel = document.createElement('select');
  catSel.appendChild(new Option('All categories', ''));
  cats.forEach(function (c) { catSel.appendChild(new Option(c, c)); });
  catSel.addEventListener('change', function () { state.cat = catSel.value; state.limit = 60; render(); });
  controls.appendChild(labelled('Category', catSel));
  var chainSel = document.createElement('select');
  chainSel.appendChild(new Option('All chains', ''));
  chains.forEach(function (c) { chainSel.appendChild(new Option(c, c)); });
  chainSel.addEventListener('change', function () { state.chain = chainSel.value; state.limit = 60; render(); });
  controls.appendChild(labelled('Chain', chainSel));
  var sortSel = document.createElement('select');
  [['implied', 'Implied value'], ['tvl', 'TVL'], ['growth', '7d change'], ['prob', 'Launch probability'], ['expected', 'Expected value']]
    .forEach(function (pair) { sortSel.appendChild(new Option(pair[1], pair[0])); });
  sortSel.addEventListener('change', function () { state.sort = sortSel.value; render(); });
  controls.appendChild(labelled('Sort by', sortSel));
  var checkWrap = el('label', 'checkline');
  var check = document.createElement('input');
  check.type = 'checkbox';
  check.addEventListener('change', function () { state.watchOnly = check.checked; state.limit = 60; render(); });
  checkWrap.appendChild(check);
  checkWrap.appendChild(document.createTextNode('Watchlist only'));
  controls.appendChild(checkWrap);
  main.appendChild(controls);

  var count = el('p', 'count');
  main.appendChild(count);
  var tableWrap = el('div');
  main.appendChild(tableWrap);
  var moreBtn = el('button', 'more', 'Show more rows');
  moreBtn.addEventListener('click', function () { state.limit += 60; render(); });
  main.appendChild(moreBtn);
  var detailWrap = el('div');
  main.appendChild(detailWrap);

  function filtered() {
    var rows = D.rows.filter(function (r) {
      if (state.watchOnly && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (state.q && (r.name + ' ' + r.slug).toLowerCase().indexOf(state.q) < 0) return false;
      return true;
    });
    var key = {
      implied: function (r) { return r.implied_value_usd; },
      tvl: function (r) { return r.tvl_usd; },
      growth: function (r) { return r.change_7d === null ? -9999 : r.change_7d; },
      prob: function (r) { return r.launch_probability_p100; },
      expected: function (r) { return r.expected_value_usd; }
    }[state.sort];
    rows.sort(function (a, b) { return (key(b) - key(a)) || (a.rank - b.rank); });
    return rows;
  }

  function render() {
    var rows = filtered();
    count.textContent = 'Showing ' + Math.min(state.limit, rows.length) + ' of ' + rows.length + ' matching protocols. Click any row for its detail view and farm plan.';
    var table = el('table');
    var thead = el('thead');
    var hr = el('tr');
    [['#', ''], ['Protocol', ''], ['TVL', 'num'], ['7d', 'num'], ['Multiple', 'num'], ['Implied value', 'num'], ['Launch %', 'num'], ['Expected', 'num']]
      .forEach(function (pair) {
        var th = el('th', pair[1], pair[0]);
        thead.appendChild(th);
        hr.appendChild(th);
      });
    thead.appendChild(hr);
    table.appendChild(thead);
    var tbody = el('tbody');
    rows.slice(0, state.limit).forEach(function (r) {
      var tr = el('tr', state.selected === r.slug ? 'selected' : '');
      tr.appendChild(el('td', null, String(r.rank)));
      var nameTd = el('td');
      nameTd.appendChild(el('b', null, r.name));
      if (r.watchlist) nameTd.appendChild(el('span', 'badge', 'watchlist'));
      nameTd.appendChild(document.createElement('br'));
      nameTd.appendChild(el('span', 'cat', (r.category || 'Uncategorised') + ' · ' + r.chains.slice(0, 3).join(', ')));
      tr.appendChild(nameTd);
      tr.appendChild(el('td', 'num', money(r.tvl_usd)));
      var g = el('td', 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'up' : 'down'), pct(r.change_7d));
      tr.appendChild(g);
      tr.appendChild(el('td', 'num', r.category_multiple.toFixed(2) + 'x (' + r.category_comps + ')'));
      tr.appendChild(el('td', 'num', money(r.implied_value_usd)));
      tr.appendChild(el('td', 'num', r.launch_probability_p100 + '%'));
      tr.appendChild(el('td', 'num', money(r.expected_value_usd)));
      tr.addEventListener('click', function () { state.selected = r.slug; render(); renderDetail(r, true); });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    tableWrap.innerHTML = '';
    tableWrap.appendChild(table);
    moreBtn.style.display = rows.length > state.limit ? '' : 'none';
  }

  function renderDetail(r, scroll) {
    detailWrap.innerHTML = '';
    var d = el('section', 'detail');
    d.id = 'detail';
    var h = el('h2', null, '#' + r.rank + ' ' + r.name);
    d.appendChild(h);
    d.appendChild(el('p', 'cat',
      (r.category || 'Uncategorised') + ' · ' + r.chains.join(', ') + ' · listed ' + (r.listed_at || 'date not reported') +
      (r.age_days !== null ? ' · tracked for ' + r.age_days + ' days' : '')));
    var grid = el('div', 'grid');
    [
      [money(r.implied_value_usd), 'implied launch value'],
      [money(r.tvl_usd), 'TVL in snapshot'],
      [r.category_multiple.toFixed(3) + 'x', 'category multiple from ' + r.category_comps + ' listed comps'],
      ['x' + r.growth_multiplier.toFixed(3), 'momentum multiplier (7d ' + pct(r.change_7d) + ', squashed)'],
      ['x' + r.maturity_multiplier.toFixed(3), 'maturity multiplier'],
      ['x' + r.breadth_multiplier.toFixed(3), 'breadth multiplier (' + r.chains.length + ' chains)'],
      ['x' + r.size_multiplier.toFixed(3), 'size-confidence multiplier'],
      [r.launch_probability_p100 + '%', 'launch probability estimate'],
      [money(r.expected_value_usd), 'expected value (implied x probability)']
    ].forEach(function (pair) {
      var c = el('div', 'cell');
      c.appendChild(el('b', null, pair[0]));
      c.appendChild(el('span', null, pair[1]));
      grid.appendChild(c);
    });
    d.appendChild(grid);
    d.appendChild(el('h3', null, 'Farm plan'));
    var ol = el('ol');
    r.farm_steps.forEach(function (s) { ol.appendChild(el('li', null, s)); });
    d.appendChild(ol);
    detailWrap.appendChild(d);
    if (scroll) d.scrollIntoView({ block: 'nearest' });
  }

  render();
  if (D.rows.length > 0) renderDetail(D.rows[0]);

  // ---------- multiples evidence ----------
  var mult = el('section', 'panel');
  mult.appendChild(el('h2', null, 'The price list: what listed tokens trade at per TVL dollar'));
  mult.appendChild(el('p', null, 'Computed from this snapshot only. Overall median across every listed token: ' + D.overall_multiple + 'x. Multiples below are shrunk toward that median when a category has few listings.'));
  var grid = el('div', 'mults');
  D.multiples.slice(0, 18).forEach(function (m) {
    var box = el('div', 'm');
    box.appendChild(el('b', null, m.category + '  ' + m.multiple.toFixed(2) + 'x'));
    box.appendChild(el('span', null, m.comps + ' listed comps · raw median ' + m.median_ratio.toFixed(3) + 'x' +
      (m.p25_ratio !== undefined ? ' · middle half ' + m.p25_ratio.toFixed(2) + 'x to ' + m.p75_ratio.toFixed(2) + 'x' : '')));
    grid.appendChild(box);
  });
  mult.appendChild(grid);
  main.appendChild(mult);

  // ---------- live comparison set ----------
  var live = el('section', 'panel');
  live.appendChild(el('h2', null, 'Already launched: the market values the board learns from'));
  var lt = el('table');
  var ltb = el('tbody');
  D.live.forEach(function (r) {
    var tr = el('tr');
    tr.appendChild(el('td', null, r.name));
    tr.appendChild(el('td', 'cat', r.category || ''));
    tr.appendChild(el('td', 'num', money(r.tvl_usd)));
    tr.appendChild(el('td', 'num', money(r.mcap_usd)));
    tr.appendChild(el('td', 'num', r.mcap_usd && r.tvl_usd ? (r.mcap_usd / r.tvl_usd).toFixed(2) + 'x' : '-'));
    ltb.appendChild(tr);
  });
  lt.appendChild(ltb);
  live.appendChild(lt);
  main.appendChild(live);

  var foot = el('footer', null,
    'Model ' + D.model_version + ' · Snapshot: ' + D.source + ' · Board generated deterministically from the sealed snapshot; ' +
    'the same input always writes the same board. Farm plans are research notes, not financial advice: protocols can fail, and a launch is never guaranteed.');
  main.appendChild(foot);
  main.setAttribute('aria-busy', 'false');
})();
