import type { RiskLevel } from '@osprey/shared';
import { useState } from 'react';
import { Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun, type ApiKey } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, Led, Loaded, PlaceholderBadge, Row, Section } from '../../components/ui';
import { useSession } from '../../state/session';
import { text } from '../../theme';
import { isAboveLevel, levelRank, listText } from './logic';
import { shared } from './parts';

const AFTER_CHANGE: ApiKey[] = ['me', 'permission', 'activity', 'strategies', 'strategy'];

/** The five risk levels: who each is for and its limits. Raising yours asks you to confirm first. */
export function LevelScreen() {
  const { me } = useSession();
  const q = useApi('riskLevels', api.getRiskLevels);
  const { run, busy } = useRun();
  const [raising, setRaising] = useState<RiskLevel | null>(null);

  const change = async (level: RiskLevel, confirmAbove: boolean) => {
    await run(() => api.setRiskLevel(level.id, confirmAbove), { invalidates: AFTER_CHANGE, success: `Your level is now ${level.name}` });
    setRaising(null);
  };
  const pick = (level: RiskLevel) => (isAboveLevel(level.id, me.riskLevel) ? setRaising(level) : void change(level, false));

  return (
    <ScreenFrame title="Risk level">
      <Loaded q={q} label="Loading the levels">
        {(levels) => {
          const sorted = [...levels].sort((a, b) => levelRank(a.id) - levelRank(b.id));
          return (
            <>
              <Section n="01" title="Risk level" meta={<PlaceholderBadge />}>
                <Card padded>
                  <Text style={text.body}>
                    Your level sets which coins your rules may buy, how much cash they keep, and which strategies need an extra confirm.
                  </Text>
                  <Text style={[text.fine, shared.gap8]}>{"Values marked Placeholder aren't tested by the lab yet."}</Text>
                </Card>
              </Section>
              {sorted.map((level, i) => (
                <LevelCard key={level.id} n={String(i + 2).padStart(2, '0')} level={level} current={level.id === me.riskLevel} busy={busy} onPick={() => pick(level)} />
              ))}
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
        busy={busy}
        onCancel={() => setRaising(null)}
        onConfirm={() => raising && void change(raising, true)}
      />
    </ScreenFrame>
  );
}

function LevelCard({ n, level, current, busy, onPick }: { n: string; level: RiskLevel; current: boolean; busy: boolean; onPick: () => void }) {
  const ph = (field: string) => (level.placeholderFields.includes(field) ? <PlaceholderBadge /> : undefined);
  const coins = level.coins.filter((c) => c !== 'USDC');
  return (
    <Section n={n} title={level.name} meta={current ? <Led on /> : undefined}>
      <Card>
        <View style={{ padding: 16 }}>
          <View style={shared.between}>
            <Text style={text.heading}>{level.name}</Text>
            {current ? <Text style={text.label}>Your level</Text> : null}
          </View>
          <Text style={[text.body, shared.gap8]}>{level.forWho}</Text>
        </View>
        <Row label="Coins" detail={listText(coins)} right={ph('coins')} />
        <Row label="Cash kept" value={`at least ${level.minCashPct}%`} right={ph('minCashPct')} />
        <Row label="One coin" value={`at most ${level.maxCoinPct}%`} right={ph('maxCoinPct')} />
        <Row label="Falls it accepts" value={`up to ${level.drawdownBudgetPct}%`} right={ph('drawdownBudgetPct')} />
        <Row label="Stop-loss on every strategy" value={level.stopLossRequired ? 'Yes' : 'No'} right={ph('stopLossRequired')} />
        <View style={{ padding: 16 }}>
          <Button
            label={current ? 'Your level' : `Pick ${level.name}`}
            variant="secondary"
            onPress={onPick}
            disabled={busy}
            disabledReason={current ? 'This is your level now.' : null}
          />
        </View>
      </Card>
    </Section>
  );
}
