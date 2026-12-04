import type { RiskLevel, RiskLevelId } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun, type ApiKey } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Appear, Button, Card, ConfirmSheet, Loaded, PlaceholderBadge, Row, Section, Tap } from '../../components/ui';
import { useLayout } from '../../hooks/layout';
import { haptics } from '../../lib/haptics';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { isAboveLevel, LEVEL_NAMES, levelRank, listText } from './logic';
import { LevelScale, LevelTag, shared } from './parts';
import { FormSkeleton } from './skeletons';

const AFTER_CHANGE: ApiKey[] = ['me', 'permission', 'activity', 'strategies', 'strategy'];

/**
 * The five risk levels: who each is for and its limits. Tap one to compare it with yours, then switch with the
 * pinned button. Raising yours asks you to confirm first.
 */
export function LevelScreen() {
  const { me } = useSession();
  const q = useApi('riskLevels', api.getRiskLevels);
  const { run, busy } = useRun();
  const [raising, setRaising] = useState<RiskLevel | null>(null);
  const [picked, setPicked] = useState<RiskLevelId>(me.riskLevel);
  const pickedLevel = q.data?.find((l) => l.id === picked);

  const change = async (level: RiskLevel, confirmAbove: boolean) => {
    const done = await run(() => api.setRiskLevel(level.id, confirmAbove), { invalidates: AFTER_CHANGE, success: `Your level is now ${level.name}` });
    setRaising(null);
    if (done) haptics.success();
  };
  const switchTo = (level: RiskLevel) => (isAboveLevel(level.id, me.riskLevel) ? setRaising(level) : void change(level, false));

  // The one action, once you've picked a level that isn't yours.
  const pinned =
    pickedLevel && picked !== me.riskLevel ? (
      <Appear>
        <Button label={`Switch to ${pickedLevel.name}`} variant="primary" onPress={() => switchTo(pickedLevel)} loading={busy} />
      </Appear>
    ) : undefined;

  return (
    <ScreenFrame title="Risk level" pinned={pinned}>
      <Loaded q={q} label="Loading the levels" skeleton={<FormSkeleton label="Loading the levels" sections={2} />}>
        {(levels) => {
          const sorted = [...levels].sort((a, b) => levelRank(a.id) - levelRank(b.id));
          return (
            <>
              <Section n="01" title="Risk level" meta={<PlaceholderBadge />}>
                <Card padded>
                  <LevelScale mine={me.riskLevel} picked={picked} />
                  <Text style={[text.body, shared.gap16]}>
                    Your level sets which coins your rules may buy, how much cash they keep, and which strategies need an extra confirm.
                  </Text>
                  <Text style={[text.fine, shared.gap8]}>
                    {"Tap a level to compare it with yours, then switch below. Values marked Placeholder aren't tested by the lab yet."}
                  </Text>
                </Card>
              </Section>
              <Section n="02" title="The five levels">
                <View style={styles.stack} accessibilityRole="radiogroup" accessibilityLabel="Risk levels">
                  {sorted.map((level) => (
                    <LevelCard
                      key={level.id}
                      level={level}
                      current={level.id === me.riskLevel}
                      picked={level.id === picked}
                      onPick={() => {
                        if (level.id !== picked) haptics.select();
                        setPicked(level.id);
                      }}
                    />
                  ))}
                </View>
              </Section>
            </>
          );
        }}
      </Loaded>

      <ConfirmSheet
        visible={raising !== null}
        title={raising ? `Raise your level to ${raising.name}?` : ''}
        body={
          raising
            ? `${raising.name} means bigger swings in value: down to ${raising.minCashPct}% cash, up to ${raising.maxCoinPct}% in one coin, and falls of up to ${raising.drawdownBudgetPct}% are within its budget. Pretend money.`
            : undefined
        }
        confirmLabel={raising ? `Switch to ${raising.name}` : 'Switch'}
        cancelLabel={`Keep ${LEVEL_NAMES[me.riskLevel]}`}
        busy={busy}
        onCancel={() => setRaising(null)}
        onConfirm={() => raising && void change(raising, true)}
      />
    </ScreenFrame>
  );
}

/** One level as a radio card: its gauge and name, who it's for, its limits. Picked: an ink edge and a filled mark. */
function LevelCard({ level, current, picked, onPick }: { level: RiskLevel; current: boolean; picked: boolean; onPick: () => void }) {
  const { cardPad } = useLayout();
  const ph = (field: string) => (level.placeholderFields.includes(field) ? <PlaceholderBadge /> : undefined);
  const coins = level.coins.filter((c) => c !== 'USDC');
  return (
    <Card style={[styles.clip, picked && styles.picked]}>
      <Tap
        onPress={onPick}
        feedback="highlight"
        insetRing
        accessibilityRole="radio"
        accessibilityState={{ checked: picked, selected: picked }}
        aria-checked={picked}
        accessibilityLabel={`${level.name}${current ? ', your level' : ''}. ${level.forWho}`}
      >
        <View style={{ padding: cardPad }}>
          <View style={shared.between}>
            <View style={[shared.head, shared.grow]}>
              <View style={[styles.mark, picked && styles.markOn]}>{picked ? <View style={styles.markDot} /> : null}</View>
              <Text style={text.heading}>{level.name}</Text>
            </View>
            {current ? <Text style={[text.label, shared.ink]}>Your level</Text> : <LevelTag level={level.id} />}
          </View>
          <Text style={[text.body, shared.gap8]}>{level.forWho}</Text>
        </View>
        <Row label="Coins" detail={listText(coins)} right={ph('coins')} />
        <Row label="Cash kept" value={`at least ${level.minCashPct}%`} right={ph('minCashPct')} />
        <Row label="One coin" value={`at most ${level.maxCoinPct}%`} right={ph('maxCoinPct')} />
        <Row label="Falls it accepts" value={`up to ${level.drawdownBudgetPct}%`} right={ph('drawdownBudgetPct')} />
        <Row label="Stop-loss on every strategy" value={level.stopLossRequired ? 'Yes' : 'No'} right={ph('stopLossRequired')} />
      </Tap>
    </Card>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 12 },
  clip: { overflow: 'hidden' },
  picked: { borderColor: color.ink },
  mark: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: color.ink2, alignItems: 'center', justifyContent: 'center' },
  markOn: { borderColor: color.ink },
  markDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: color.ink },
});
