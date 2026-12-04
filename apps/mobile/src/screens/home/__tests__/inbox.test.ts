import { kindLabel, opensApprovals, unreadMeta } from '../inbox';

describe('the inbox', () => {
  it('opens the approvals only from a trade still waiting', () => {
    expect(opensApprovals({ kind: 'approval_waiting' })).toBe(true);
    expect(opensApprovals({ kind: 'approval_handled' })).toBe(false);
    expect(opensApprovals({ kind: 'auto_fill' })).toBe(false);
  });

  it('tags each message with what it is about, and an unknown kind as a notice', () => {
    expect(kindLabel('approval_waiting')).toBe('Approval');
    expect(kindLabel('approval_handled')).toBe('Approval');
    expect(kindLabel('transfer_done')).toBe('Transfer');
    expect(kindLabel('catch_up_stopped')).toBe('Not traded');
    expect(kindLabel('something_new')).toBe('Notice');
  });

  it('counts unread, and says so when everything is read', () => {
    expect(unreadMeta(0)).toBe('All read');
    expect(unreadMeta(3)).toBe('3 unread');
  });
});
