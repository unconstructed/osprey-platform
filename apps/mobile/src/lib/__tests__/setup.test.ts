import { setupSteps } from '../setup';

describe('setupSteps', () => {
  it('starts a new user at 1 of 4, with the Demo account done', () => {
    const p = setupSteps({ demoReady: true, earned: [], wallet: 'out' });
    expect(p.done).toBe(1);
    expect(p.total).toBe(4);
    expect(p.steps[0]).toMatchObject({ id: 'demo', done: true });
    expect(p.next?.id).toBe('review');
    expect(p.complete).toBe(false);
  });

  it('counts nothing until the Demo account has opened', () => {
    const p = setupSteps({ demoReady: false, earned: [], wallet: 'loading' });
    expect(p.done).toBe(0);
    expect(p.next?.id).toBe('demo');
  });

  it('leaves login out of the count where it is not built yet', () => {
    const p = setupSteps({ demoReady: true, earned: ['review'], wallet: 'unavailable' });
    const login = p.steps.find((s) => s.id === 'login');
    expect(login).toMatchObject({ available: false, done: false, detail: 'Comes with the phone app' });
    expect(p.total).toBe(3);
    expect(p.done).toBe(2);
    expect(p.next?.id).toBe('trade');
  });

  it('keeps an earned login counted even where login is not built', () => {
    const p = setupSteps({ demoReady: true, earned: ['login'], wallet: 'unavailable' });
    expect(p.total).toBe(4);
    expect(p.steps[3]).toMatchObject({ available: true, done: true });
  });

  it('skips done steps when picking the next one', () => {
    const p = setupSteps({ demoReady: true, earned: ['trade'], wallet: 'out' });
    expect(p.next?.id).toBe('review');
    expect(setupSteps({ demoReady: true, earned: ['review', 'trade'], wallet: 'out' }).next?.id).toBe('login');
  });

  it('counts the login step once logged in, earned or not', () => {
    const p = setupSteps({ demoReady: true, earned: ['review', 'trade'], wallet: 'in' });
    expect(p).toMatchObject({ done: 4, total: 4, next: null, complete: true });
  });

  it('is complete at 3 of 3 on a phone without login', () => {
    const p = setupSteps({ demoReady: true, earned: ['review', 'trade'], wallet: 'unavailable' });
    expect(p).toMatchObject({ done: 3, total: 3, next: null, complete: true });
  });
});
