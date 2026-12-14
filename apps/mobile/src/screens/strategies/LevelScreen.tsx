import type { RiskLevel, RiskLevelId } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Card, Loaded, Section, Tap } from '../../components/ui';
import { color, text } from '../../theme';
import { LEVEL_NAMES, levelRank, listText } from './logic';
import { shared } from './parts';
import { FormSkeleton } from './skeletons';

/**
 * What the five risk levels mean for crypto strategies, side by side: read only. Every strategy has a level; for crypto,
 * customers don't pick one for themselves (owner, 2026-12-05). Stocks use the customer's own level, from the quiz
 * (decisions 7 and 18; Account's StockLevelScreen). Tap a level to read who it suits.
 */
export function LevelScreen() {
  const q = useApi('riskLevels', api.getRiskLevels);
  const [at, setAt] = useState<RiskLevelId | null>(null);
  const picked = q.data?.find((l) => l.id === at);

  return (
    <ScreenFrame title="What the levels mean">
      <Loaded q={q} label="Loading the levels" skeleton={<FormSkeleton label="Loading the levels" sections={2} />}>
        {(levels) => {
          const sorted = [...levels].sort((a, b) => levelRank(a.id) - levelRank(b.id));
          return (
            <>
              <Section n="01" title="A strategy's level">
                <Card padded>
                  <Text style={text.body}>
                    Every strategy has a risk level, from Cash-first (the smallest ups and downs) to Explorer (the biggest). Its level sets how much it keeps
                    in cash, the most it puts in one coin, which coins it buys, and the biggest fall to expect from its best.
                  </Text>
                  <Text style={[text.body, shared.gap8]}>
                    For crypto you don’t set a level for yourself: pick the strategies whose level suits you. Stocks use your own level, from a short quiz
                    (Account, Stock risk level).
                  </Text>
                </Card>
              </Section>
              <Section n="02" title="The five side by side">
                <Card style={styles.clip}>
                  <View style={[styles.line, styles.head]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
                    <Text style={[text.small, styles.nameCol]}>Level</Text>
                    <Text style={[text.small, styles.numCol]}>Cash kept</Text>
                    <Text style={[text.small, styles.fallCol]}>Biggest fall</Text>
                    <Text style={[text.small, styles.coinCol]}>Coins</Text>
                  </View>
                  {sorted.map((level) => (
                    <LevelLine key={level.id} level={level} picked={level.id === at} onPick={() => setAt(level.id === at ? null : level.id)} />
                  ))}
                </Card>
                <Text style={[text.fine, shared.gap8]}>
                  Biggest fall: how far a strategy at this level may drop from its best value. It is also the loss limit we suggest: there it pauses, and
                  you keep your coins. Tap a level to read who it suits.
                </Text>
              </Section>
              {picked ? (
                <Section n="03" title={LEVEL_NAMES[picked.id]}>
                  <Card padded>
                    <Text style={text.body}>{picked.forWho}</Text>
                    <Text style={[text.fine, shared.gap8]}>{`Coins: ${listText(picked.coins.filter((c) => c !== 'USDC'))}.`}</Text>
                  </Card>
                </Section>
              ) : null}
            </>
          );
        }}
      </Loaded>
    </ScreenFrame>
  );
}

/** One level in the side-by-side table: tap it to read about it. The numbers grow down the columns, so the steps show. */
function LevelLine({ level, picked, onPick }: { level: RiskLevel; picked: boolean; onPick: () => void }) {
  const coins = level.coins.filter((c) => c !== 'USDC').length;
  return (
    <Tap
      onPress={onPick}
      feedback="highlight"
      accessibilityRole="radio"
      accessibilityState={{ checked: picked, selected: picked }}
      aria-checked={picked}
      accessibilityLabel={`${level.name}: cash kept at least ${level.minCashPct}%, biggest fall ${level.drawdownBudgetPct}%, ${coins} coins`}
      style={styles.rule}
    >
      <View style={[styles.line, picked && styles.lineOn]}>
        <View style={styles.nameCol}>
          <Text style={[text.name, picked && styles.onInk]}>{level.name}</Text>
        </View>
        <Text style={[text.readout, styles.numCol, picked && styles.onInk]}>{`${level.minCashPct}%+`}</Text>
        <View style={styles.fallCol}>
          <Text style={[text.readout, picked && styles.onInk]}>{`${level.drawdownBudgetPct}%`}</Text>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${level.drawdownBudgetPct}%` }, picked && styles.fillOn]} />
          </View>
        </View>
        <Text style={[text.readout, styles.coinCol, picked && styles.onInk]}>{coins}</Text>
      </View>
    </Tap>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  line: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
  head: { minHeight: 36 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  lineOn: { backgroundColor: color.ink },
  onInk: { color: color.onDisplay },
  nameCol: { flex: 1.4 },
  numCol: { flex: 1 },
  fallCol: { flex: 1.3, gap: 4 },
  coinCol: { flex: 0.6, textAlign: 'right' },
  track: { height: 4, borderRadius: 2, backgroundColor: color.sunk },
  fill: { height: 4, borderRadius: 2, backgroundColor: color.loss },
  fillOn: { backgroundColor: color.onDisplay },
});
