import type { Rule, StockMixSettings } from '@osprey/shared';
import type { ReactNode } from 'react';

import { OWN_MIX, type LimitTexts } from './logic';
import { LevelScreen } from './LevelScreen';
import { QuizScreen } from './QuizScreen';
import { RuleNewScreen } from './RuleNewScreen';
import { RuleScreen } from './RuleScreen';
import { RulesScreen } from './RulesScreen';
import { StockBuildScreen } from './StockBuildScreen';
import { StockMixScreen } from './StockMixScreen';
import { StockRuleNewScreen } from './StockRuleNewScreen';
import { StockRuleScreen } from './StockRuleScreen';
import { StockRunScreen } from './StockRunScreen';
import { StockStartScreen } from './StockStartScreen';
import { StrategiesScreen } from './StrategiesScreen';
import { StrategyScreen } from './StrategyScreen';
import { SubscribeScreen } from './SubscribeScreen';
import { SubscriptionScreen } from './SubscriptionScreen';

// The Strategies tab's screens: its routes and their params. Push one from any tab with useNav().push(route). Other tabs push 'level' and 'stockQuiz' too.

export type StrategiesRoute =
  | { name: 'strategies' }
  | { name: 'strategy'; slug: string }
  | { name: 'subscribe'; slug: string; settings?: Record<string, number>; amount?: string; limits?: LimitTexts }
  | { name: 'subscription'; id: string }
  | { name: 'level' }
  | { name: 'stockQuiz' }
  | { name: 'stockMix'; slug: string }
  | { name: 'stockStart'; mix: string; settings?: StockMixSettings; testId?: string; amount?: string; named?: string; loss?: string }
  | { name: 'stockBuild'; from?: string; amount?: string }
  | { name: 'stockRun'; id: string }
  | { name: 'stockRuleNew' }
  | { name: 'stockRule'; id: string }
  | { name: 'rules' }
  | { name: 'ruleNew'; template: Rule['template'] }
  | { name: 'rule'; id: string };

/** Every route name of this tab: the app finds a route's screen by these. Add new routes here and below. */
export const STRATEGIES_ROUTES = { strategies: true, strategy: true, subscribe: true, subscription: true, level: true, stockQuiz: true, stockMix: true, stockStart: true, stockBuild: true, stockRun: true, stockRuleNew: true, stockRule: true, rules: true, ruleNew: true, rule: true } satisfies Record<StrategiesRoute['name'], true>;

export function renderStrategiesRoute(route: StrategiesRoute): ReactNode {
  switch (route.name) {
    case 'strategies':
      return <StrategiesScreen />;
    case 'strategy':
      // Your own mix has nothing to read up on first: its page is the form that starts it.
      return route.slug === OWN_MIX ? <SubscribeScreen slug={route.slug} /> : <StrategyScreen slug={route.slug} />;
    case 'subscribe':
      return <SubscribeScreen slug={route.slug} settings={route.settings} amount={route.amount} limits={route.limits} />;
    case 'subscription':
      return <SubscriptionScreen id={route.id} />;
    case 'level':
      return <LevelScreen />;
    case 'stockQuiz':
      return <QuizScreen />;
    case 'stockMix':
      return <StockMixScreen slug={route.slug} />;
    case 'stockStart':
      return <StockStartScreen mix={route.mix} settings={route.settings} testId={route.testId} amount={route.amount} named={route.named} loss={route.loss} />;
    case 'stockBuild':
      return <StockBuildScreen from={route.from} amount={route.amount} />;
    case 'stockRun':
      return <StockRunScreen id={route.id} />;
    case 'stockRuleNew':
      return <StockRuleNewScreen />;
    case 'stockRule':
      return <StockRuleScreen id={route.id} />;
    case 'rules':
      return <RulesScreen />;
    case 'ruleNew':
      return <RuleNewScreen template={route.template} />;
    case 'rule':
      return <RuleScreen id={route.id} />;
  }
}
