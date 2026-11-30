import { useState } from 'react';
import { Platform, StyleSheet, Text } from 'react-native';

import * as api from '../../api/client';
import { useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Meta, Section, useToast } from '../../components/ui';
import { text } from '../../theme';
import { countCsvRows } from './logic';
import { saveCsv } from './saveCsv';

// Every pretend fill as a CSV (GET /tax-export.csv): a download on the web, the share sheet on the phone.

const WEB = Platform.OS === 'web';

export function TaxExportScreen() {
  const { run, busy } = useRun();
  const toast = useToast();
  const [done, setDone] = useState<string | null>(null);

  async function exportCsv() {
    const csv = await run(api.getTaxExportCsv);
    if (csv === undefined) return;
    const trades = countCsvRows(csv);
    try {
      const saved = await saveCsv(csv, api.TAX_EXPORT_FILENAME);
      if (!saved) {
        toast.show("This phone can't share files, so the export can't be saved here. Try the web version.", 'error');
        return;
      }
      setDone(`${WEB ? 'Downloaded' : 'Made'} ${api.TAX_EXPORT_FILENAME} with ${trades} trade${trades === 1 ? '' : 's'}.`);
    } catch {
      toast.show("Couldn't save the file on this device. Please try again.", 'error');
    }
  }

  return (
    <ScreenFrame title="Tax export">
      <Section n="01" title="Tax export" meta={<Meta>CSV file</Meta>}>
        <Card padded>
          <Text style={text.heading}>Every pretend trade, in one file</Text>
          <Text style={[text.body, styles.gap8]}>
            For each trade: the date, coin, buy or sell, quantity, price, amount and fee. Sells also show the cost basis and the gain or
            loss (first in, first out, per coin). Each line says where the trade came from and why.
          </Text>
          <Text style={[text.fine, styles.gap8]}>
            Pretend money only, and the file&apos;s first line says so. It&apos;s not for a real tax return.
          </Text>
          <Button
            label={WEB ? 'Download CSV' : 'Save or share CSV'}
            variant="primary"
            onPress={() => void exportCsv()}
            loading={busy}
            style={styles.gap16}
          />
          {done ? <Text style={[text.fine, styles.gap8]}>{done}</Text> : null}
        </Card>
      </Section>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
});
