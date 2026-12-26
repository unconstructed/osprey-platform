import type { BrokerLinks } from '@osprey/shared';

import links from '../../../../../../packages/shared/fixtures/api/broker-links.json';
import { accountDetail, brokersToAdd, holdingDetail, holdingValue } from '../linkedBrokers';

const d = links as Extract<BrokerLinks, { available: true }>;

it('offers only the brokers not connected yet', () => {
  expect(brokersToAdd(d).map((b) => b.name)).toEqual(['E*TRADE', 'Webull']);
});

it('says what is in the account, and what has no price', () => {
  const [a] = d.links[0].accounts;
  expect(accountDetail(a)).toBe('Primary ****8443');
  expect(accountDetail({ ...a, loaded: false })).toBe('Primary ****8443: loading');
  expect(holdingDetail(a.holdings[0])).toBe('0.001 Bitcoin');
  expect(a.holdings.map(holdingValue)).toEqual(['$50.00', '$22.22', 'No price']);
});
