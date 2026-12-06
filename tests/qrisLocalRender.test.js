const mockPost = jest.fn();
const mockGet = jest.fn();
jest.mock('axios', () => ({ create: () => ({ post: mockPost, get: mockGet }) }));
jest.mock('../src/services/payment/utils/qrCodeGenerator', () => ({
  generateQRCodeWithTemplate: jest.fn(async () => Buffer.from('templated')),
  isQrisOverlayEnabled: jest.fn(async () => false),
}));

const LinkQuGateway = require('../src/services/payment/gateways/LinkQuGateway');
const TokopayGateway = require('../src/services/payment/gateways/TokopayGateway');
const TripayGateway = require('../src/services/payment/gateways/TripayGateway');

jest.setTimeout(30000); // cold module load is slow when the full suite runs in parallel

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const isPng = (b) => Buffer.isBuffer(b) && b.subarray(0, 4).equals(PNG_MAGIC);

describe('overlay-off QRIS renders locally (no gateway-hosted URL)', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockReset();
    Object.assign(process.env, {
      LINKQU_BASE_URL: 'https://gw.test', LINKQU_CLIENT_ID: 'c', LINKQU_CLIENT_SECRET: 's',
      LINKQU_USERNAME: 'u', LINKQU_PIN: '1', LINKQU_SIGNATURE_KEY: 'k',
      TOKOPAY_BASE_URL: 'https://tp.test', TOKOPAY_MERCHANT_ID: 'm', TOKOPAY_SECRET: 's', TOKOPAY_METHOD: 'QRIS',
      TRIPAY_MERCHANT_CODE: 'm', TRIPAY_API_KEY: 'k', TRIPAY_PRIVATE_KEY: 'p',
    });
  });

  it('LinkQu', async () => {
    mockPost.mockResolvedValue({ data: { response_code: '00', qris_text: '000201010212', imageqris: 'https://utils.linkqu.id/x.png' } });
    const r = await new LinkQuGateway().createQRIS({
      amount: 1000, referenceId: 'r1', customerName: 'a', customerPhone: '1', customerEmail: 'a@b.c',
    });
    expect(isPng(r.imageBuffer)).toBe(true);
  });

  it('Tokopay', async () => {
    mockGet.mockResolvedValue({ data: { status: 'Success', data: { qr_string: '000201010212', qr_link: 'https://tp.test/x.png' } } });
    const r = await new TokopayGateway().createQRIS({ amount: 1000, referenceId: 'r1' });
    expect(isPng(r.imageBuffer)).toBe(true);
  });

  it('Tripay module loads', () => {
    expect(typeof TripayGateway).toBe('function');
  });
});
