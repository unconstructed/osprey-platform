import type { GodMode, RiskLevelId, StockAccess, StockKind, StockLevels, StockProfile, StockQuote, StockTier } from '@osprey/shared';

import { formatDay } from '../strategies/logic';

// Stocks access in words: what your stock level and God mode let you buy (docs/stocks-plan.md section 4). Training
// wheels holds only the index funds on Osprey's list, Standard adds single stocks and every other fund, God mode adds
// leveraged and inverse funds. The API decides (stocklevels.py) and checks every order again; this only says it.
// Stocks only: crypto has no customer level. Pure.

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "15 Dec 14:05", in the device's time zone. */
export function dayTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The tier with this id. */
export function tierOf(guide: StockLevels, access: StockAccess): StockTier {
  return guide.tiers.find((t) => t.id === access) ?? guide.tiers[0];
}

/** A level's name, as the API gives it ("Steady"). */
export function levelName(guide: StockLevels, level: RiskLevelId): string {
  return guide.levels.find((l) => l.id === level)?.name ?? level;
}

/** God mode now: the API's status, and 'on' once its onAt has passed (no need to ask the API again). */
export function godModeNow(god: GodMode, now = new Date()): GodMode['status'] {
  if (god.status === 'waiting' && god.onAt !== null && Date.parse(god.onAt) <= now.getTime()) return 'on';
  return god.status;
}

/** Your access now: God mode once it's on, else what the API says (from your level). */
export function accessNow(profile: StockProfile, now = new Date()): StockAccess {
  return godModeNow(profile.godMode, now) === 'on' ? 'god' : profile.access;
}

/** The access a level gives, God mode aside. */
function levelAccess(guide: StockLevels, level: RiskLevelId | null): StockAccess {
  return guide.levels.find((l) => l.id === level)?.access ?? 'training';
}

/** The first level that allows single stocks, and Auto-trade for stock mixes ("Balanced"). */
export function firstStandard(guide: StockLevels): string {
  return guide.levels.find((l) => l.access === 'standard')?.name ?? 'Balanced';
}

const allows = (guide: StockLevels, access: StockAccess, kind: StockKind) => tierOf(guide, access).kinds.includes(kind);

/** What Training wheels may buy: a fund not on Osprey's list counts as a single stock (stocklevels.kind_of). */
const LISTED = 'funds on Osprey’s list';

/** What a locked row says: "Unlocks at Balanced", "Unlocks in God mode", or null when you can buy it. */
export function unlocksAt(kind: StockKind, profile: StockProfile, guide: StockLevels, now = new Date()): string | null {
  if (allows(guide, accessNow(profile, now), kind)) return null;
  return allows(guide, 'standard', kind) ? `Unlocks at ${firstStandard(guide)}` : 'Unlocks in God mode';
}

const LEVERAGED_NOTE = 'Leveraged and inverse funds need God mode (Account).';

/** Why Buy is off for a stock you can't buy yet, or null. Selling is never locked. */
export function lockedReason(kind: StockKind, profile: StockProfile, guide: StockLevels, now = new Date()): string | null {
  if (!unlocksAt(kind, profile, guide, now)) return null;
  if (!allows(guide, 'standard', kind)) return LEVERAGED_NOTE;
  if (profile.level === null) return trainingNote(guide);
  return `Single stocks and other funds unlock at ${firstStandard(guide)}. Change your stock level or unlock God mode in Account.`;
}

function trainingNote(guide: StockLevels): string {
  return `Training wheels: ${LISTED} only until you take the quiz (Strategies, Stocks). Single stocks and other funds unlock at ${firstStandard(guide)}, or in God mode (Account).`;
}

/** The footnote under a list of stocks when any shown is locked, or null. `shownKinds`: the kinds on screen. */
export function accessNote(profile: StockProfile, guide: StockLevels, shownKinds: readonly StockKind[], now = new Date()): string | null {
  const locked = shownKinds.filter((k) => unlocksAt(k, profile, guide, now) !== null);
  if (!locked.length) return null;
  if (!locked.some((k) => allows(guide, 'standard', k))) return LEVERAGED_NOTE;
  if (profile.level === null) return trainingNote(guide);
  return `${levelName(guide, profile.level)} holds ${LISTED} only. Single stocks and other funds unlock at ${firstStandard(guide)}, or in God mode (Account).`;
}

/** Before the quiz, what you can buy until then: Training wheels, unless God mode is on (it needs no quiz). */
export function untilQuiz(profile: StockProfile, guide: StockLevels, now = new Date()): string {
  if (accessNow(profile, now) === 'god') return `${tierOf(guide, 'god').name} is on: Osprey’s caps are off for stocks.`;
  const until = `Until then you have ${tierOf(guide, 'training').name}: ${LISTED} only.`;
  const onAt = profile.godMode.onAt;
  return godModeNow(profile.godMode, now) === 'waiting' && onAt ? `${until} God mode turns on ${dayTime(onAt)}.` : until;
}

/** Above the stocks list: "Your level: Steady", or "Training wheels" before the quiz, or "God mode". */
export function levelMeta(profile: StockProfile, guide: StockLevels, now = new Date()): string {
  if (accessNow(profile, now) === 'god') return tierOf(guide, 'god').name;
  return profile.level === null ? tierOf(guide, 'training').name : `Your level: ${levelName(guide, profile.level)}`;
}

/** Account's row: "Steady · Training wheels", "Not set yet · Training wheels", "Steady · God mode turns on 15 Dec 14:05". */
export function levelLine(profile: StockProfile, guide: StockLevels, now = new Date()): string {
  const level = profile.level === null ? 'Not set yet' : levelName(guide, profile.level);
  const god = godModeNow(profile.godMode, now);
  if (god === 'waiting' && profile.godMode.onAt) return `${level} · God mode turns on ${dayTime(profile.godMode.onAt)}`;
  return `${level} · ${tierOf(guide, accessNow(profile, now)).name}`;
}

/** True when your level is the one the quiz set (not one you picked since). */
export function fromQuiz(profile: StockProfile): boolean {
  return profile.levelAt === profile.quizAt && profile.level === profile.suggested;
}

/** Where your level came from: "From your quiz" or "You picked it · Osprey suggested Steady" (`withDay` adds the date). */
export function levelSource(profile: StockProfile, guide: StockLevels, withDay = false): string {
  const day = (iso: string | null) => (withDay && iso ? `, ${formatDay(iso)}` : '');
  if (fromQuiz(profile)) return `From your quiz${day(profile.quizAt)}`;
  const suggested = profile.suggested ? ` · Osprey suggested ${levelName(guide, profile.suggested)}` : '';
  return `You picked it${day(profile.levelAt)}${suggested}`;
}

/** The quiz's reason, as the quiz's: as it is for a level from the quiz, labelled for one you picked since, or null. */
export function whyLine(profile: StockProfile, guide: StockLevels): string | null {
  if (!profile.why) return null;
  if (fromQuiz(profile) || !profile.suggested) return profile.why;
  return `Why Osprey suggested ${levelName(guide, profile.suggested)}: ${profile.why.charAt(0).toLowerCase()}${profile.why.slice(1)}`;
}

/** One line on what a tier lets you buy: "Training wheels: funds on Osprey’s list only. By hand, at most 50% in one
 * and one trade a day in each. Stock mixes trade with Approve each trade." The cap and the daily count are for hand
 * orders only; a stock mix's trades skip them (stocklevels.check_locked). */
export function accessLine(tier: StockTier): string {
  if (tier.id === 'god') return `${tier.name}: any stock or fund, leveraged and inverse ones too, with no caps.`;
  if (tier.id === 'standard') return `${tier.name}: funds and single stocks, with no caps. Leveraged and inverse funds need God mode.`;
  const hand: string[] = [];
  if (tier.holdingCapPct !== null) hand.push(`at most ${tier.holdingCapPct}% in one`);
  if (tier.tradesPerDayPerHolding !== null) hand.push(`${tier.tradesPerDayPerHolding === 1 ? 'one trade' : `${tier.tradesPerDayPerHolding} trades`} a day in each`);
  const byHand = hand.length ? ` By hand, ${hand.join(' and ')}.` : '';
  return `${tier.name}: ${LISTED} only.${byHand} Stock mixes trade with Approve each trade.`;
}

/** Account's God mode line, for off, waiting and on. */
export function godModeText(god: GodMode, now = new Date()): string {
  const status = godModeNow(god, now);
  if (status === 'on') return 'God mode is on. Osprey’s caps are off for stocks; the kill switch, your limits and your broker’s limits still apply.';
  if (status === 'waiting' && god.onAt) return `God mode turns on ${dayTime(god.onAt)}. You can cancel until then.`;
  return 'God mode removes Osprey’s caps on stocks. Anyone can ask; it turns on 24 hours later.';
}

/** True a year after the quiz: time for a gentle "retake the quiz?". Nothing expires. */
export function quizDue(profile: Pick<StockProfile, 'quizAt'>, now = new Date()): boolean {
  return profile.quizAt !== null && now.getTime() - Date.parse(profile.quizAt) >= 365 * DAY_MS;
}

const CURLY: Record<string, string> = { '‘': "'", '’': "'", '“': '"', '”': '"' };
const TRIM = /^[ \t\r\n'"]+|[ \t\r\n'"]+$/g;

/** True when the typed text reads "I understand": case, outer spaces and quotes (curly too) and one final period
 * don't matter. The API's normalize_typed does the same. */
export function typedIt(s: string): boolean {
  const straight = s.replace(/[‘’“”]/g, (c) => CURLY[c]).toLowerCase().replace(TRIM, '');
  const once = straight.endsWith('.') ? straight.slice(0, -1) : straight;
  return once.replace(TRIM, '') === 'i understand';
}

/** True when `level` sits above Osprey's suggestion, in the guide's order. */
export function isAbove(level: RiskLevelId, suggested: RiskLevelId | null, guide: StockLevels): boolean {
  if (suggested === null) return false;
  const rank = (id: RiskLevelId) => guide.levels.findIndex((l) => l.id === id);
  return rank(level) > rank(suggested);
}

/** What switching from your level to `to` means, for the confirm sheet. */
export function switchText(profile: StockProfile, to: RiskLevelId, guide: StockLevels, now = new Date()): string {
  const name = levelName(guide, to);
  const standard = levelAccess(guide, to) === 'standard';
  const what = standard ? `${name} allows single stocks (${tierOf(guide, 'standard').name} access)` : `${name} holds ${LISTED} only (${tierOf(guide, 'training').name})`;
  const god = accessNow(profile, now) === 'god' ? ' While God mode is on, Osprey’s caps stay off.' : '';
  if (profile.suggested && isAbove(to, profile.suggested, guide)) {
    return `Osprey suggested ${levelName(guide, profile.suggested)}. ${what}, with bigger falls. You can switch back any time.${god}`;
  }
  return `${what}.${standard ? ' You can switch back any time.' : ' Stocks you hold stay; you can still sell them.'}${god}`;
}

/** The access you drop back to when God mode is turned off: your level's. */
export function afterGodMode(profile: StockProfile, guide: StockLevels): StockTier {
  return tierOf(guide, levelAccess(guide, profile.level));
}

/** The popular list in two groups, each in the API's order: funds, then stocks (and anything else). */
export function splitPopular(quotes: readonly StockQuote[]): { funds: StockQuote[]; stocks: StockQuote[] } {
  return { funds: quotes.filter((q) => q.kind === 'fund'), stocks: quotes.filter((q) => q.kind !== 'fund') };
}
