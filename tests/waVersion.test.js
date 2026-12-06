const { resolveWaVersion, invalidateWaVersion, _reset } = require('../src/whatsapp/waVersion');

const ok = (v) => ({ version: v, isLatest: true });
const stale = () => ({ version: [2, 3000, 1], isLatest: false, error: new Error('fetch failed') });

describe('resolveWaVersion', () => {
  beforeEach(() => {
    _reset();
    delete process.env.WA_VERSION;
    delete process.env.WA_VERSION_TTL_MS;
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('uses WA_VERSION env override without fetching', async () => {
    process.env.WA_VERSION = '2,3000,999';
    const b = { fetchLatestWaWebVersion: jest.fn(), fetchLatestBaileysVersion: jest.fn() };
    expect(await resolveWaVersion(b)).toEqual([2, 3000, 999]);
    expect(b.fetchLatestWaWebVersion).not.toHaveBeenCalled();
  });

  it('prefers the live WA web version', async () => {
    const b = {
      fetchLatestWaWebVersion: jest.fn(async () => ok([2, 3000, 20])),
      fetchLatestBaileysVersion: jest.fn(async () => ok([2, 3000, 10])),
    };
    expect(await resolveWaVersion(b)).toEqual([2, 3000, 20]);
    expect(b.fetchLatestBaileysVersion).not.toHaveBeenCalled();
  });

  it('falls to baileys repo when wa-web reports isLatest=false (no throw)', async () => {
    const b = {
      fetchLatestWaWebVersion: jest.fn(async () => stale()),
      fetchLatestBaileysVersion: jest.fn(async () => ok([2, 3000, 10])),
    };
    expect(await resolveWaVersion(b)).toEqual([2, 3000, 10]);
  });

  it('returns undefined (not the stale default) when everything fails', async () => {
    const b = {
      fetchLatestWaWebVersion: jest.fn(async () => stale()),
      fetchLatestBaileysVersion: jest.fn(async () => stale()),
    };
    expect(await resolveWaVersion(b)).toBeUndefined();
  });

  it('reuses last good version after a later failure', async () => {
    await resolveWaVersion({ fetchLatestWaWebVersion: async () => ok([2, 3000, 20]) });
    const bad = { fetchLatestWaWebVersion: async () => stale(), fetchLatestBaileysVersion: async () => stale() };
    expect(await resolveWaVersion(bad, { force: true })).toEqual([2, 3000, 20]);
  });

  it('caches within TTL and refetches after invalidate/force', async () => {
    const fn = jest.fn(async () => ok([2, 3000, 20]));
    const b = { fetchLatestWaWebVersion: fn };
    await resolveWaVersion(b);
    await resolveWaVersion(b);
    expect(fn).toHaveBeenCalledTimes(1);
    invalidateWaVersion();
    await resolveWaVersion(b);
    expect(fn).toHaveBeenCalledTimes(2);
    await resolveWaVersion(b, { force: true });
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('dedupes concurrent resolves into one fetch', async () => {
    const fn = jest.fn(async () => ok([2, 3000, 20]));
    const b = { fetchLatestWaWebVersion: fn };
    await Promise.all([resolveWaVersion(b), resolveWaVersion(b), resolveWaVersion(b)]);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('treats a hanging fetch as a failure after the timeout', async () => {
    jest.useFakeTimers();
    const b = {
      fetchLatestWaWebVersion: () => new Promise(() => {}),
      fetchLatestBaileysVersion: async () => ok([2, 3000, 10]),
    };
    const p = resolveWaVersion(b);
    await jest.advanceTimersByTimeAsync(8100);
    expect(await p).toEqual([2, 3000, 10]);
    jest.useRealTimers();
  });
});
