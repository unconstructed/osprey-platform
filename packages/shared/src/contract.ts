// Checks the API's example responses (fixtures/api/*.json, written by services/api's tests) against api.ts, so the
// two halves can't drift. Run by `pnpm typecheck`; not exported from the package.
//
// JSON imports widen string and number literals ('device' becomes string), so a fixture is checked against
// Wide<T>: every field of T, with the right kind of value. NoExtra also refuses fields that T doesn't declare.
import type {
  Account, AccountMove, ActivityEntry, Coins, ApiError, Approval, ApprovalResult, Bank, Health, HistoryPoint, InboxMessage,
  Me, Permission, PriceHistory, Prices, RecurringBuy, RiskLevel, Rule, RuleTemplate, Strategy,
  BrokerLinks, BrokerStatus, StockAccount, StockLevels, StockMix, StockOrder, StockProfile, StockQuote, StockRecurringBuy, StockRebalance,
  StockSubscription, StockTest, MarketHours, Subscription, TradeResponse, StockRule, StockRuleTest,
  RealMoneyStatus, RealMoneyUnavailable, RealCryptoStatus, RealTradeResponse, LiveBroker,
} from './api';
import account from '../fixtures/api/account.json';
import activity from '../fixtures/api/activity.json';
import approvalResult from '../fixtures/api/approval-result.json';
import approvals from '../fixtures/api/approvals.json';
import bank from '../fixtures/api/bank.json';
import error from '../fixtures/api/error.json';
import health from '../fixtures/api/health.json';
import history from '../fixtures/api/history.json';
import inbox from '../fixtures/api/inbox.json';
import me from '../fixtures/api/me.json';
import permission from '../fixtures/api/permission.json';
import priceHistory from '../fixtures/api/price-history.json';
import coins from '../fixtures/api/coins.json';
import prices from '../fixtures/api/prices.json';
import recurring from '../fixtures/api/recurring.json';
import riskLevelsServed from '../fixtures/api/risk-levels.json';
import ruleTemplates from '../fixtures/api/rule-templates.json';
import rules from '../fixtures/api/rules.json';
import strategies from '../fixtures/api/strategies.json';
import strategy from '../fixtures/api/strategy.json';
import subscription from '../fixtures/api/subscription.json';
import subscriptions from '../fixtures/api/subscriptions.json';
import trade from '../fixtures/api/trade.json';
import riskLevelsFile from '../risk-levels.json';
import broker from '../fixtures/api/broker.json';
import accountHistory from '../fixtures/api/account-history.json';
import brokerLinks from '../fixtures/api/broker-links.json';
import brokerLive from '../fixtures/api/broker-live.json';
import stockAccount from '../fixtures/api/stock-account.json';
import stockLevels from '../fixtures/api/stock-levels.json';
import stockMarket from '../fixtures/api/stock-market.json';
import stockOrders from '../fixtures/api/stock-orders.json';
import stockProfile from '../fixtures/api/stock-profile.json';
import stockRecurring from '../fixtures/api/stock-recurring.json';
import stockSearch from '../fixtures/api/stock-search.json';
import stockAccountMixes from '../fixtures/api/stock-account-mixes.json';
import stockMixes from '../fixtures/api/stock-mixes.json';
import stockRebalances from '../fixtures/api/stock-rebalances.json';
import stockSubscription from '../fixtures/api/stock-subscription.json';
import stockSubscriptions from '../fixtures/api/stock-subscriptions.json';
import stockTest from '../fixtures/api/stock-test.json';
import stockRuleTemplates from '../fixtures/api/stock-rule-templates.json';
import stockRules from '../fixtures/api/stock-rules.json';
import stockRule from '../fixtures/api/stock-rule.json';
import stockRuleTest from '../fixtures/api/stock-rule-test.json';
import realMoney from '../fixtures/api/real-money.json';
import realMoneyUnavailable from '../fixtures/api/real-money-unavailable.json';
import realMoneyOwnCaps from '../fixtures/api/real-money-own-caps.json';
import stockAccountReal from '../fixtures/api/stock-account-real.json';
import meReal from '../fixtures/api/me-real.json';
import realCrypto from '../fixtures/api/real-crypto.json';
import realCryptoOffBook from '../fixtures/api/real-crypto-off-book.json';
import realCryptoReconciled from '../fixtures/api/real-crypto-reconciled.json';
import realTrade from '../fixtures/api/real-trade.json';
import realApproval from '../fixtures/api/real-approval.json';

/** T with its literal types widened to string, number and boolean, as a JSON import types them. */
type Wide<T> = T extends string ? string
  : T extends number ? number
  : T extends boolean ? boolean
  : T extends readonly (infer U)[] ? Wide<U>[]
  : T extends object ? { [K in keyof T]: Wide<T[K]> }
  : T;
/** The names of fields in J (at any depth) that T doesn't declare. */
type Extra<J, T> = J extends readonly (infer JU)[] ? (T extends readonly (infer TU)[] ? Extra<JU, TU> : never)
  : J extends object ? (T extends object ? { [K in keyof J]-?: K extends keyof T ? Extra<J[K], T[K]> : K }[keyof J]
    : never)
  : never;
type NoExtra<J, T> = [Extra<J, T>] extends [never] ? true : { extraFields: Extra<J, T> };

account satisfies Wide<Account>;
true satisfies NoExtra<typeof account, Account>;
activity satisfies Wide<ActivityEntry[]>;
true satisfies NoExtra<typeof activity, ActivityEntry[]>;
approvalResult satisfies Wide<ApprovalResult>;
true satisfies NoExtra<typeof approvalResult, ApprovalResult>;
approvals satisfies Wide<Approval[]>;
true satisfies NoExtra<typeof approvals, Approval[]>;
bank satisfies Wide<Bank>;
true satisfies NoExtra<typeof bank, Bank>;
error satisfies Wide<ApiError>;
true satisfies NoExtra<typeof error, ApiError>;
health satisfies Wide<Health>;
true satisfies NoExtra<typeof health, Health>;
history satisfies Wide<HistoryPoint[]>;
true satisfies NoExtra<typeof history, HistoryPoint[]>;
inbox satisfies Wide<InboxMessage[]>;
true satisfies NoExtra<typeof inbox, InboxMessage[]>;
me satisfies Wide<Me>;
true satisfies NoExtra<typeof me, Me>;
permission satisfies Wide<Permission>;
true satisfies NoExtra<typeof permission, Permission>;
coins satisfies Wide<Coins>;
true satisfies NoExtra<typeof coins, Coins>;
prices satisfies Wide<Prices>;
true satisfies NoExtra<typeof prices, Prices>;
priceHistory satisfies Wide<PriceHistory>;
true satisfies NoExtra<typeof priceHistory, PriceHistory>;
recurring satisfies Wide<RecurringBuy[]>;
true satisfies NoExtra<typeof recurring, RecurringBuy[]>;
riskLevelsServed satisfies Wide<RiskLevel[]>;
true satisfies NoExtra<typeof riskLevelsServed, RiskLevel[]>;
riskLevelsFile satisfies Wide<RiskLevel[]>;
true satisfies NoExtra<typeof riskLevelsFile, RiskLevel[]>;
ruleTemplates satisfies Wide<RuleTemplate[]>;
true satisfies NoExtra<typeof ruleTemplates, RuleTemplate[]>;
rules satisfies Wide<Rule[]>;
true satisfies NoExtra<typeof rules, Rule[]>;
strategies satisfies Wide<Strategy[]>;
true satisfies NoExtra<typeof strategies, Strategy[]>;
strategy satisfies Wide<Strategy>;
true satisfies NoExtra<typeof strategy, Strategy>;
subscription satisfies Wide<Subscription>;
true satisfies NoExtra<typeof subscription, Subscription>;
subscriptions satisfies Wide<Subscription[]>;
true satisfies NoExtra<typeof subscriptions, Subscription[]>;
trade satisfies Wide<TradeResponse>;
true satisfies NoExtra<typeof trade, TradeResponse>;
stockAccount satisfies Wide<StockAccount>;
true satisfies NoExtra<typeof stockAccount, StockAccount>;
stockMarket satisfies Wide<MarketHours>;
true satisfies NoExtra<typeof stockMarket, MarketHours>;
stockOrders satisfies Wide<StockOrder[]>;
true satisfies NoExtra<typeof stockOrders, StockOrder[]>;
stockSearch satisfies Wide<StockQuote[]>;
true satisfies NoExtra<typeof stockSearch, StockQuote[]>;
broker satisfies Wide<BrokerStatus>;
true satisfies NoExtra<typeof broker, BrokerStatus>;
accountHistory satisfies Wide<AccountMove[]>;
true satisfies NoExtra<typeof accountHistory, AccountMove[]>;
brokerLinks satisfies Wide<BrokerLinks>;
true satisfies NoExtra<typeof brokerLinks, Extract<BrokerLinks, { available: true }>>;
brokerLive satisfies Wide<BrokerStatus>;
// LiveBroker is a union, whose keyof is only the shared `available`: check the connected side by itself.
true satisfies NoExtra<typeof brokerLive, Omit<BrokerStatus, 'live'> & { live: Extract<LiveBroker, { available: true }> }>;
stockLevels satisfies Wide<StockLevels>;
true satisfies NoExtra<typeof stockLevels, StockLevels>;
stockProfile satisfies Wide<StockProfile>;
true satisfies NoExtra<typeof stockProfile, StockProfile>;
stockAccountMixes satisfies Wide<StockAccount>;
true satisfies NoExtra<typeof stockAccountMixes, StockAccount>;
stockMixes satisfies Wide<{ mixes: StockMix[] }>;
true satisfies NoExtra<typeof stockMixes, { mixes: StockMix[] }>;
stockSubscription satisfies Wide<StockSubscription>;
true satisfies NoExtra<typeof stockSubscription, StockSubscription>;
stockSubscriptions satisfies Wide<{ subscriptions: StockSubscription[] }>;
true satisfies NoExtra<typeof stockSubscriptions, { subscriptions: StockSubscription[] }>;
stockRebalances satisfies Wide<{ rebalances: StockRebalance[] }>;
true satisfies NoExtra<typeof stockRebalances, { rebalances: StockRebalance[] }>;
stockTest satisfies Wide<StockTest>;
true satisfies NoExtra<typeof stockTest, StockTest>;
stockRuleTemplates satisfies Wide<RuleTemplate[]>;
true satisfies NoExtra<typeof stockRuleTemplates, RuleTemplate[]>;
stockRules satisfies Wide<{ rules: StockRule[] }>;
true satisfies NoExtra<typeof stockRules, { rules: StockRule[] }>;
stockRule satisfies Wide<StockRule>;
true satisfies NoExtra<typeof stockRule, StockRule>;
stockRuleTest satisfies Wide<StockRuleTest>;
true satisfies NoExtra<typeof stockRuleTest, StockRuleTest>;
stockRecurring satisfies Wide<StockRecurringBuy[]>;
true satisfies NoExtra<typeof stockRecurring, StockRecurringBuy[]>;
realMoney satisfies Wide<RealMoneyStatus>;
true satisfies NoExtra<typeof realMoney, RealMoneyStatus>;
realMoneyOwnCaps satisfies Wide<RealMoneyStatus>;
true satisfies NoExtra<typeof realMoneyOwnCaps, RealMoneyStatus>;
realMoneyUnavailable satisfies Wide<RealMoneyUnavailable>;
true satisfies NoExtra<typeof realMoneyUnavailable, RealMoneyUnavailable>;
stockAccountReal satisfies Wide<StockAccount>;
true satisfies NoExtra<typeof stockAccountReal, StockAccount>;
meReal satisfies Wide<Me>;
true satisfies NoExtra<typeof meReal, Me>;
realCrypto satisfies Wide<RealCryptoStatus>;
true satisfies NoExtra<typeof realCrypto, RealCryptoStatus>;
realCryptoOffBook satisfies Wide<RealCryptoStatus>;
true satisfies NoExtra<typeof realCryptoOffBook, RealCryptoStatus>;
realCryptoReconciled satisfies Wide<RealCryptoStatus>;
true satisfies NoExtra<typeof realCryptoReconciled, RealCryptoStatus>;
realTrade satisfies Wide<RealTradeResponse>;
true satisfies NoExtra<typeof realTrade, RealTradeResponse>;
realApproval satisfies Wide<ApprovalResult>;
true satisfies NoExtra<typeof realApproval, ApprovalResult>;
