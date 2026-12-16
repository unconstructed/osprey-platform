import { useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useRun } from '../../api/hooks';
import { SuccessMark } from '../../components/Celebrate';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Meta, Section } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { text } from '../../theme';
import { useSession } from '../../state/session';
import { Readout } from '../trade/parts';
import { countCsvRows } from './logic';
import { saveCsv } from './saveCsv';

// Every pretend fill as a CSV (GET /tax-export.csv): a download on the web, the share sheet on the phone.

const WEB = Platform.OS === 'web';

const tradesText = (n: number) => (n === 0 ? 'No trades yet' : `${n} trade${n === 1 ? '' : 's'}`);

export function TaxExportScreen() {
  const { run, busy } = useRun();
  const toast = useToast();
  const [done, setDone] = useState<{ at: number; trades: number } | null>(null);
  // REAL MONEY mode: the real book's trades, in their own file headed "Real money on Base mainnet".
  const real = useSession().mode === 'real';
  const filename = real ? api.REAL_TAX_EXPORT_FILENAME : api.TAX_EXPORT_FILENAME;

  async function exportCsv() {
    const csv = await run(api.getTaxExportCsv);
    if (csv === undefined) return;
    const trades = countCsvRows(csv);
    try {
      const saved = await saveCsv(csv, filename);
      if (!saved) {
        toast.show("This phone can't share files, so the export can't be saved here. Try the web version.", 'error');
        return;
      }
      setDone({ at: Date.now(), trades });
      toast.show(`${WEB ? 'Downloaded' : 'Saved'} your CSV. ${tradesText(trades)} in it.`, 'success');
    } catch {
      toast.show("Couldn't save the file on this device. Please try again.", 'error');
    }
  }

  return (
    <ScreenFrame
      title="Tax export"
      pinned={
        <Button label={WEB ? 'Download CSV' : 'Save or share CSV'} variant="primary" onPress={() => void exportCsv()} loading={busy} />
      }
    >
      <Section n="01" title="Tax export" meta={<Meta>CSV file</Meta>}>
        <Card padded>
          <Text style={text.heading}>{real ? 'Every real trade, in one file' : 'Every pretend trade, in one file'}</Text>
          <Text style={[text.body, styles.gap8]}>
            For each trade: the date, coin, buy or sell, quantity, price, amount and fee. Sells also show the cost basis and the gain or
            loss (first in, first out, per coin). Each line says where the trade came from and why.
          </Text>
          <Text style={[text.fine, styles.gap8]}>
            {real
              ? 'Your swaps on Base, and the file’s first line says so. Coins that came from outside Osprey have no cost basis here, so their gain shows as unknown. Check it with a tax professional.'
              : 'Pretend money only, and the file’s first line says so. It’s not for a real tax return.'}
          </Text>
        </Card>
      </Section>

      <Section n="02" title="The file" meta={<Meta>{done ? 'Saved' : 'What you get'}</Meta>}>
        <Card padded>
          {done ? (
            // A new key each export, so the check draws again.
            <View key={done.at} style={styles.done} accessibilityLiveRegion="polite" aria-live="polite">
              <SuccessMark size={40} />
              <View style={styles.grow}>
                <Text style={text.name}>{WEB ? 'Downloaded' : 'Ready to share'}</Text>
                <Text style={[text.fine, styles.gap4]}>{`${filename}: ${tradesText(done.trades).toLowerCase()}`}</Text>
              </View>
            </View>
          ) : (
            <Readout
              lines={[
                { label: 'Format', value: 'CSV, one line a trade' },
                { label: 'Covers', value: real ? 'Every real trade' : 'Every pretend trade' },
                { label: 'Gains', value: 'First in, first out' },
              ]}
            />
          )}
        </Card>
      </Section>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  grow: { flex: 1 },
  done: { flexDirection: 'row', alignItems: 'center', gap: 16 },
});
