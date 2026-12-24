import test from 'node:test';
import assert from 'node:assert/strict';
import { computeSaleCreditState } from './udhaar.ts';

test('current due follows repayments without changing credit at checkout', () => {
  const sale = { totalPaise: 9000, amountPaidPaise: 6000, creditDuePaise: 3000, creditPaidPaise: 2000 };
  assert.equal(computeSaleCreditState(sale).creditRemainingPaise, 1000);
  assert.equal(computeSaleCreditState({...sale, creditRemainingPaise: 500}).creditRemainingPaise, 500);
  const settled = computeSaleCreditState({...sale, creditPaidPaise: 3000, creditRemainingPaise: 0});
  assert.equal(settled.initialCreditPaise, 3000);
  assert.equal(settled.paymentStatus, 'paid');
  assert.equal(settled.creditRemainingPaise, 0);
  assert.equal(computeSaleCreditState({...sale, status: 'cancelled'}).creditRemainingPaise, 0);
});
