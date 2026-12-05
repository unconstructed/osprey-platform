import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

/**
 * Phone: writes the CSV to the app's cache folder and opens the share sheet (save to Files, mail it, ...).
 * Returns false when this phone can't share files. The web build uses saveCsv.web.ts.
 */
export async function saveCsv(csv: string, filename: string): Promise<boolean> {
  const file = new File(Paths.cache, filename);
  file.create({ overwrite: true });
  await file.write(csv);
  if (!(await Sharing.isAvailableAsync())) return false;
  await Sharing.shareAsync(file.uri, {
    mimeType: 'text/csv',
    UTI: 'public.comma-separated-values-text',
    dialogTitle: 'Your pretend trades',
  });
  return true;
}
