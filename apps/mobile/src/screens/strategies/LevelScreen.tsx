import type { RiskLevel } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Loaded, Section, Tap } from '../../components/ui';
import { color, text } from '../../theme';
import { LEVEL_NAMES, levelRank, listText } from './logic';
import { AboveLevelNote, LevelScale, shared } from './parts';
import { FormSkeleton } from './skeletons';
import { raiseText, useLevelPick } from './useLevelPick';

/** The five risk levels side by side, and what a level does. Move the slider or tap a level, then Confirm below. */
export function LevelScreen() {
  const q = useApi('riskLevels', api.getRiskLevels);
  const lp = useLevelPick();
  const picked = q.data?.find((l) => l.id === lp.at);

  return (
    <ScreenFrame
      title="Risk level"
      pinned={
        lp.changed ? (
          <View style={shared.buttons}>
            <Button label={`Keep ${LEVEL_NAMES[lp.mine]}`} variant="secondary" onPress={lp.cancel} disabled={lp.busy} style={shared.grow} />
            <Button label={`Confirm ${LEVEL_NAMES[lp.at]}`} variant="primary" onPress={() => void lp.confirm()} loading={lp.busy} style={shared.grow} />
          </View>
        ) : undefined
      }
    >
      <Loaded q={q} label="Loading the levels" skeleton={<FormSkeleton label="Loading the levels" sections={2} />}>
        {(levels) => {
          const sorted = [...levels].sort((a, b) => levelRank(a.id) - levelRank(b.id));
          return (
            <>
              <Section n="01" title="Risk level">
                <Card padded>
                  <Text style={text.title}>{LEVEL_NAMES[lp.at]}</Text>
                  <View style={shared.gap16}>
                    <LevelScale mine={lp.mine} picked={lp.at} onPick={lp.pick} />
                  </View>
                  <Text style={[text.body, shared.gap16]}>Drag the dot or tap a level below, then confirm. Your level:</Text>
                  <View style={shared.gap8}>
                    {LEVEL_DOES.map((line) => (
                      <Text key={line} style={[text.body, shared.ink]}>{`·  ${line}`}</Text>
                    ))}
                  </View>
                  {lp.raising && picked ? (
                    <View style={shared.gap16}>
                      <AboveLevelNote text={raiseText(picked)} />
                    </View>
                  ) : null}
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
                    <LevelLine key={level.id} level={level} mine={level.id === lp.mine} picked={level.id === lp.at} busy={lp.busy} onPick={() => lp.pick(level.id)} />
                  ))}
                </Card>
                <Text style={[text.fine, shared.gap8]}>
                  Biggest fall: how far a strategy at this level may drop from its best value. It is also the loss limit we suggest: there it pauses, and
                  you keep your coins.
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

/** What a risk level does, in plain words (the API enforces each). */
export const LEVEL_DOES = [
  'Strategies above it ask you to confirm before they start.',
  'Your own rules buy only its coins and keep at least its cash.',
  'It suggests your loss limits.',
];

/** One level in the side-by-side table: tap it to pick it. The numbers grow down the columns, so the steps show. */
function LevelLine({ level, mine, picked, busy, onPick }: { level: RiskLevel; mine: boolean; picked: boolean; busy: boolean; onPick: () => void }) {
  const coins = level.coins.filter((c) => c !== 'USDC').length;
  return (
    <Tap
      onPress={onPick}
      disabled={busy}
      feedback="highlight"
      accessibilityRole="radio"
      accessibilityState={{ checked: picked, selected: picked }}
      aria-checked={picked}
      accessibilityLabel={`${level.name}${mine ? ', your level' : ''}: cash kept at least ${level.minCashPct}%, biggest fall ${level.drawdownBudgetPct}%, ${coins} coins`}
      style={styles.rule}
    >
      <View style={[styles.line, picked && styles.lineOn]}>
        <View style={styles.nameCol}>
          <Text style={[text.name, picked && styles.onInk]}>{level.name}</Text>
          {mine ? <Text style={[text.small, picked && styles.onInk]}>Yours</Text> : null}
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
