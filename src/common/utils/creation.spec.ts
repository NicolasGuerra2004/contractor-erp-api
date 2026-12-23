import { contentHash } from './creation';

describe('Creation receipts', () => {
  it('ignores JSON field order and omitted optional fields', () => {
    const plan = { amount: 1190, expected_date: null };
    expect(contentHash({ amount: 1190, plan, note: undefined })).toBe(
      contentHash({
        plan: { expected_date: null, amount: 1190 },
        amount: 1190,
      }),
    );
  });

  it('distinguishes order, leading zeros and absent amounts', () => {
    expect(contentHash({ lines: [1, 2] })).not.toBe(
      contentHash({ lines: [2, 1] }),
    );
    expect(contentHash({ number: '0001' })).not.toBe(
      contentHash({ number: '1' }),
    );
    expect(contentHash({ amount: 0 })).not.toBe(contentHash({}));
  });
});
