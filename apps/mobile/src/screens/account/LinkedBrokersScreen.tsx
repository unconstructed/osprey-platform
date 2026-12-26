import { ScreenFrame } from '../../components/ScreenFrame';
import { LinkedBrokersSection } from './LinkedBrokersSection';

/** Account > your own brokers (Coinbase, Kraken, ...): connect one, and see what it holds. */
export function LinkedBrokersScreen() {
  return (
    <ScreenFrame title="Your brokers" bothSides>
      <LinkedBrokersSection n="01" />
    </ScreenFrame>
  );
}
