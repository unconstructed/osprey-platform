import type { RiskLevel } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Loaded, Row, Section } from '../../components/ui';
import { useLayout } from '../../hooks/layout';
import { color, text } from '../../theme';
import { LEVEL_NAMES, levelRank, listText } from './logic';
import { AboveLevelNote, LevelScale, LevelTag, shared } from './parts';
import { FormSkeleton } from './skeletons';
import { raiseText, useLevelPick } from './useLevelPick';

/** The five risk levels: who each is for and its limits. Move the slider or choose a card, then Confirm below. */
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
                  <Text style={[text.body, shared.gap16]}>
                    Drag the dot or tap a mark, then confirm below. Your level sets which coins your rules may buy, how much cash they keep, and which
                    strategies need an extra confirm.
                  </Text>
                  {lp.raising && picked ? (
                    <View style={shared.gap16}>
                      <AboveLevelNote text={raiseText(picked)} />
                    </View>
                  ) : null}
                </Card>
              </Section>
              <Section n="02" title="The five levels">
                <View style={styles.stack}>
                  {sorted.map((level) => (
                    <LevelCard key={level.id} level={level} mine={level.id === lp.mine} picked={level.id === lp.at} busy={lp.busy} onPick={() => lp.pick(level.id)} />
                  ))}
                </View>
              </Section>
            </>
          );
        }}
      </Loaded>
    </ScreenFrame>
  );
}

/** One level: its mark and name, who it's for, its limits, and Choose (the one picked: an ink edge and a filled mark). */
function LevelCard({ level, mine, picked, busy, onPick }: { level: RiskLevel; mine: boolean; picked: boolean; busy: boolean; onPick: () => void }) {
  const { cardPad } = useLayout();
  const coins = level.coins.filter((c) => c !== 'USDC');
  return (
    <Card style={[styles.clip, picked && styles.picked]}>
      <View style={{ padding: cardPad }}>
        <View style={shared.between}>
          <View style={[shared.head, shared.grow]}>
            <View style={[styles.mark, picked && styles.markOn]}>{picked ? <View style={styles.markDot} /> : null}</View>
            <Text style={text.heading}>{level.name}</Text>
          </View>
          {mine ? <Text style={[text.label, shared.ink]}>Your level</Text> : picked ? <Text style={[text.label, shared.ink]}>Picked · confirm below</Text> : <LevelTag level={level.id} />}
        </View>
        <Text style={[text.body, shared.gap8]}>{level.forWho}</Text>
      </View>
      <Row label="Coins" detail={listText(coins)} />
      <Row label="Cash kept" value={`at least ${level.minCashPct}%`} />
      <Row label="One coin" value={`at most ${level.maxCoinPct}%`} />
      <Row label="Falls it accepts" value={`up to ${level.drawdownBudgetPct}%`} />
      <Row label="Stop-loss on every strategy" value={level.stopLossRequired ? 'Yes' : 'No'} />
      {picked ? null : (
        <View style={[styles.foot, { padding: cardPad }]}>
          <Button label={`Choose ${level.name}`} variant="secondary" onPress={onPick} disabled={busy} />
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 12 },
  clip: { overflow: 'hidden' },
  picked: { borderColor: color.ink },
  mark: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: color.ink2, alignItems: 'center', justifyContent: 'center' },
  markOn: { borderColor: color.ink },
  foot: { borderTopWidth: 1, borderTopColor: color.line },
  markDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: color.ink },
});
