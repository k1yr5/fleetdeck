import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDiscount, cartTotal } from '../src/cart.js';

test('cartTotal adds price times quantity for every item', () => {
  const items = [
    { name: 'keyboard', price: 10, qty: 2 },
    { name: 'mouse', price: 5, qty: 1 },
  ];
  assert.equal(cartTotal(items), 25);
});

test('applyDiscount subtracts a percentage', () => {
  assert.equal(applyDiscount(200, 15), 170);
});
