# Token Launch Radar

[![Competition](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![Rank](https://make.fun/badge/token-radar-01/ZKCLJW/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![Reward](https://make.fun/badge/token-radar-01/ZKCLJW/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

An entry for the make.fun bounty [Build the best token launch radar](https://make.fun/bounty/token-radar-01).

The radar reads one sealed DefiLlama snapshot (758 protocols, fetched 2026-11-14) and ranks 200
pre-token protocols by what their token would be worth if it launched today, with a concrete
farm plan for every row.

## The model (radar-3, comparable sales)

No flat multiple. The snapshot's own listed tokens are the comparable sales: for each DefiLlama
category, the model takes the median market-cap / TVL of tokens that already trade, winsorised
at 1.5x and shrunk toward the all-category median (0.2138x) with a prior of six phantom comps so
a thin category cannot be priced by a single outlier. The dashboard's price list also shows each
category's interquartile range, so a reader can see how much the comps agree. Each pre-token
protocol is then scored:

    implied = TVL x category multiple x momentum x maturity x breadth x size

- momentum: the 7-day TVL change through a smooth squash, p / (1 + |p| / 80), weight 0.35.
  Radar-2 clamped the change to -50%..+100%, which read a +100% week and a +4,448% week as the
  same signal; the squash keeps every real difference visible while one freak week still
  cannot dominate a price (+100% reads as +44, +4,448% as +79, -73% as -38)
- maturity: 0.75 rising to 1.10 over three years of being tracked
- breadth: +3% per additional chain, capped at 1.15
- size: 0.90 at the snapshot's $5M floor rising on a log scale to 1.00 at $1B of TVL; the
  smallest launches rest on the thinnest evidence, and the model charges a little for that doubt

Beside every value the board publishes a launch-probability estimate (size, survival, momentum)
and the expected value it implies. The probability informs the reader; it never reorders the
board. The board covers the snapshot's 40-protocol watchlist in full and adds the 160 strongest
pre-token protocols below the $50M floor, chosen by implied value rather than by size alone.
Every farm plan runs six steps, including a second touch on the protocol's second chain (or a
deeper same-chain position when it has only one) and a monthly approval-hygiene pass.

## The dashboard

`dashboard/` is a static, fully offline page (no network references at all): a sortable,
filterable board with search, category and chain filters, a biggest-movers strip for the week,
a per-protocol detail view showing the model's full arithmetic and that protocol's farm plan,
the category multiples table the values came from, and the live-token comparison set.

## Run it

Requires Node.js 22.18 or later, standard library only:

    mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>

This writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json` to the
output directory, deterministically: the same snapshot always produces the same bytes.

## Farm plans

Every board row carries five farm steps generated from that protocol's own category, chains,
TVL tier and 7-day trend: wallet setup, the category's core action sized to a capital band, a
weekly cadence, a monthly recheck against the radar, and claim readiness through official
channels only. One wallet, real usage, no wash volume.

## License

MIT, see `LICENSE`.
