const mockGet = jest.fn();
jest.mock('axios', () => ({ get: (...args) => mockGet(...args) }));

const { fetchRemoteImage, isHttpUrl } = require('../src/utils/fetchRemoteImage');

describe('fetchRemoteImage', () => {
  beforeEach(() => mockGet.mockReset());

  it('sends a browser UA and image Accept header', async () => {
    mockGet.mockResolvedValue({ data: Buffer.from('png') });
    const buf = await fetchRemoteImage('https://utils.linkqu.id/qr.png');
    expect(buf.toString()).toBe('png');
    const opts = mockGet.mock.calls[0][1];
    expect(opts.headers['User-Agent']).toMatch(/Mozilla\/5\.0.*Chrome/);
    expect(opts.headers.Accept).toMatch(/image\//);
    expect(opts.responseType).toBe('arraybuffer');
  });

  it('throws with host and status on 403', async () => {
    mockGet.mockRejectedValue(Object.assign(new Error('forbidden'), { response: { status: 403 } }));
    await expect(fetchRemoteImage('https://utils.linkqu.id/qr.png'))
      .rejects.toThrow('utils.linkqu.id (HTTP 403)');
  });

  it('rejects an empty body', async () => {
    mockGet.mockResolvedValue({ data: Buffer.alloc(0) });
    await expect(fetchRemoteImage('https://x.test/a.png')).rejects.toThrow('empty body');
  });

  it('isHttpUrl only matches http(s) strings', () => {
    expect(isHttpUrl('https://a.b')).toBe(true);
    expect(isHttpUrl('data:image/png;base64,AA')).toBe(false);
    expect(isHttpUrl(Buffer.from('x'))).toBe(false);
  });
});
