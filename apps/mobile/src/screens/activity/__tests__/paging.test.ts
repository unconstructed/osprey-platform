import { appendPage, canLoadMore, mergePages, PAGE } from '../paging';

// paging.ts reads errors through the API client: keep its native modules out of the test.
jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-crypto', () => ({ randomUUID: () => '11111111-1111-4111-8111-111111111111' }));
jest.mock('../../../state/toast', () => ({ useToast: () => ({ show: jest.fn() }) }));

const ids = (...xs: string[]) => xs.map((id) => ({ id }));
const idsOf = (xs: { id: string }[]) => xs.map((x) => x.id);

describe('paging back through a list', () => {
  it('joins a refreshed first page onto the older pages without repeats', () => {
    // Loaded before: e d c (page 1) and b a (load more). Two new entries arrived: page 1 is now g f e.
    const older = appendPage(ids('e', 'd', 'c'), ids('b', 'a'));
    expect(idsOf(older)).toEqual(['e', 'd', 'c', 'b', 'a']);
    expect(mergePages(ids('g', 'f', 'e'), older)).toEqual({ items: ids('g', 'f', 'e', 'd', 'c', 'b', 'a'), linked: true });
  });

  it('drops the older pages rather than leave a hole when the first page moved past them', () => {
    expect(mergePages(ids('z', 'y'), ids('b', 'a'))).toEqual({ items: ids('z', 'y'), linked: false });
    expect(mergePages(ids('b'), [])).toEqual({ items: ids('b'), linked: true });
  });

  it('offers Load more only when there may be more', () => {
    expect(canLoadMore(PAGE - 1, { count: 0, ended: false, linked: true })).toBe(false);
    expect(canLoadMore(PAGE, { count: 0, ended: false, linked: true })).toBe(true);
    expect(canLoadMore(PAGE, { count: 80, ended: true, linked: true })).toBe(false);
    expect(canLoadMore(PAGE, { count: 80, ended: true, linked: false })).toBe(true);
  });
});
