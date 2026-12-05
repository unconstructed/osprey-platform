import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';

/**
 * Face ID or fingerprint before an approval or a permission grant. True when the person confirmed, or when this
 * device has no biometrics set up (or is the web: the screen's own confirm is the check there). Pretend money only.
 */
export async function confirmWithBiometrics(reason: string): Promise<boolean> {
  if (Platform.OS === 'web') return true;
  try {
    const [hardware, enrolled] = await Promise.all([LocalAuthentication.hasHardwareAsync(), LocalAuthentication.isEnrolledAsync()]);
    if (!hardware || !enrolled) return true;
    const result = await LocalAuthentication.authenticateAsync({ promptMessage: reason, cancelLabel: 'Cancel' });
    return result.success;
  } catch {
    // The module isn't available on this device: nothing to check with.
    return true;
  }
}
