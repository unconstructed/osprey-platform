// The ⓘ hints: a title and a few plain sentences for each part of the app, written for someone new to crypto.
// Keep each one true to what the app does (docs/alpha-spec.md) and short enough to read at a glance.

export type HintText = { title: string; body: string };

export const HINTS = {
  // Home
  balance: {
    title: 'Balance',
    body: 'What everything you have is worth right now: your cash plus your coins at live prices, in every pot. The line shows how that changed over the range you pick under it.',
  },
  approvals: {
    title: 'Approvals',
    body: 'Trades waiting for your yes. Anything set to Approve each trade asks here first. Approve and it trades at the live price; Skip and nothing happens.',
  },
  myStrategies: {
    title: 'Your strategies',
    body: "The strategies you started. Each one trades only with the money you gave it, in its own pot, so they never use each other's money. Tap one to change, pause or stop it.",
  },
  myRules: {
    title: 'Rules and recurring buys',
    body: 'Things you set up yourself. A rule watches the coins you pick and trades when a price does what you said. A recurring buy buys the same amount on a schedule. Both use your free cash.',
  },
  holdings: {
    title: 'Holdings',
    body: 'What you own. Crypto shows your coins; Cash shows your cash and which pot it sits in. The bubble shows the other total: tap it to switch. Where it sits splits everything into your free pool and each strategy’s pot.',
  },
  guardrails: {
    title: 'Guardrails',
    body: 'Your safety limits. A loss limit pauses everything automatic if your account falls that much in a day or a week. Pause everything does the same by hand. Neither one sells: you keep your coins.',
  },

  // Strategies
  strategies: {
    title: 'Strategies',
    body: 'Ready-made plans that trade for you. Each has a level, from Cash first (calmest) to Explorer (wildest): a higher level can win more and lose more. Past results never promise future ones.',
  },
  ownMix: {
    title: 'Your own mix',
    body: 'You pick the coins, how much goes into each, and how much stays cash. As prices move the mix drifts, and it trades to put it back (rebalancing). More crypto, more in one coin, or smaller coins is a higher level.',
  },
  rules: {
    title: 'Rules',
    body: 'Your own “if this, then that” trades. Buy rules buy when a coin falls or hits your price, with a stop-loss. Take profit sells part when a coin is up from what you paid; a trailing stop sells all when it falls from its high.',
  },
  strategySettings: {
    title: 'Settings',
    body: 'Our picks are where we’d start. Changing them changes when it trades and how much. Not sure? Keep ours.',
  },
  howMuch: {
    title: 'How much',
    body: 'This money moves from your free cash into the strategy’s own pot, and the strategy only ever trades with it. Stop the strategy and its cash and coins come back to your free pool.',
  },
  stockHowMuch: {
    title: 'How much',
    body: 'It stays in your stock cash, kept for this mix; hand trades can’t use it. Stop the mix and its cash is free stock cash again; its shares stay yours to sell by hand.',
  },
  howItTrades: {
    title: 'How it trades',
    body: 'Auto-trade makes trades on its own, inside your limits, once the auto-trading permission is on. Approve each trade asks you first, on Home: nothing trades until you tap Approve.',
  },
  strategyLossLimit: {
    title: 'Loss limit',
    body: 'If this strategy’s pot falls this far below its highest value, the strategy pauses itself. It doesn’t sell: you keep what it holds, and you can resume it any time.',
  },
  pauseOrStop: {
    title: 'Pause or stop',
    body: 'Pause stops new trades and keeps what it holds; resume any time. Stop ends the strategy and moves its cash and coins back to your free pool. Neither one sells anything.',
  },
  stopLoss: {
    title: 'Stop-loss',
    body: 'A safety net. If a coin the rule bought falls this far below what the rule paid, the rule sells it, so a small loss doesn’t turn into a big one.',
  },
  openLots: {
    title: 'Open lots',
    body: 'Each buy the rule makes is a lot. A lot stays open until its stop-loss (or take-profit, if set) sells it. A rule only ever sells its own lots.',
  },
  stockQuiz: {
    title: 'The risk quiz',
    body: 'Six questions about your time, savings, experience and how you’d take a fall. Osprey suggests a level for stocks; you can pick another any time. Crypto isn’t affected.',
  },
  stockMixes: {
    title: 'Osprey stock mixes',
    body: 'Ready-made mixes of index funds, one per risk level. They rebalance themselves; with Approve each trade you OK every change.',
  },
  gainProtection: {
    title: 'Gain protection',
    body: 'Moves part of the stocks to T-bills when the S&P 500 closes below its 200-day average. Osprey tested it on past prices and it did not pass: it cost about 2 points a year. Osprey’s mixes leave it off.',
  },
  ownStockMix: {
    title: 'Your own stock mix',
    body: 'Pick funds and stocks and their shares, test the mix on real past prices, then start it. It rebalances the way Osprey’s mixes do.',
  },
  stockTestFirst: {
    title: 'Test it first',
    body: 'Runs your mix on real past prices, with trading costs, against the S&P 500. It is hypothetical: past results don’t promise future ones. Your own mix starts only after a test of exactly these holdings.',
  },
  stockRules: {
    title: 'Stock rules',
    body: 'Rules you set on funds and stocks, checked once a day on closing prices. A rule that buys uses money kept for it, and each buy has a stop-loss. Take profit and Trailing stop sell only your own shares.',
  },
  stockRuleCheck: {
    title: 'Checked once a day',
    body: 'A rule looks at each trading day’s close and trades the next trading day, from 10:00 AM New York time. A fast fall, or a lower open after news, can go past a stop-loss before it sells.',
  },
  stockLevel: {
    title: 'Your stock level',
    body: 'One of the five levels, from Cash-first to Explorer. It sets what you can buy in stocks: Cash-first and Steady hold funds on Osprey’s list only; Balanced and up add single stocks and other funds.',
  },

  // Trade
  pretendMoney: {
    title: 'Pretend money',
    body: 'Demo gives you 10,000 pretend dollars and uses real, live prices. Nothing here is real money, so it’s a safe place to practise.',
  },
  coins: {
    title: 'Coins',
    body: 'Tap a coin to buy or sell it at the live price, or to open its price chart. Every trade pays a 0.3% fee (a placeholder for now).',
  },
  recurring: {
    title: 'Recurring buys',
    body: 'Buy the same dollar amount of a coin every hour, day, week or month, whatever the price. Buying a little at a time smooths out the ups and downs.',
  },
  cash: {
    title: 'Cash',
    body: 'Add pretend cash from a pretend bank, or cash out to it. Like a real bank transfer, it takes a little while to arrive.',
  },

  // Account
  limits: {
    title: 'Limits',
    body: 'Caps you can set: the most one trade may spend, and the most all trades may spend in a day. Slippage stops a strategy’s trade if the price moved too far after it decided.',
  },
  lossLimits: {
    title: 'Loss limits',
    body: 'If your whole account falls this much in a day (or a week), everything automatic pauses: strategies, rules and recurring buys. Nothing is sold, and you resume when you’re ready.',
  },
  permission: {
    title: 'Auto-trading permission',
    body: 'Lets Auto-trade strategies and rules swap coins for you without asking each time. Swaps only: money can never leave your wallet. It lasts 90 days, and you can turn it off any time.',
  },
  accessTiers: {
    title: 'Access',
    body: 'Training wheels: the funds on Osprey’s list; by hand, a cap on each holding and one trade a day in each; stock mixes ask first. Standard adds single stocks and other funds. God mode removes Osprey’s caps, after a 24-hour wait.',
  },
  godMode: {
    title: 'God mode',
    body: 'For people who want full access: any stock or fund, leveraged ones too, with no caps. You type “I understand”, then wait 24 hours. The kill switch and your limits stay on.',
  },
  demo: {
    title: 'Demo account',
    body: 'Pretend money with live prices, to try things out safely. Reset Demo starts again with 10,000 pretend dollars.',
  },

  // Activity
  activity: {
    title: 'Activity',
    body: 'Everything that happened, newest first: trades, cash in and out, approvals and changes, each with why. Tap one for the details.',
  },
} satisfies Record<string, HintText>;

export type HintId = keyof typeof HINTS;
