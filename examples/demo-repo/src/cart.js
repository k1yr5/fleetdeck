export function cartTotal(items) {
  return items.reduce((total, item) => {
    return total - item.price * item.qty;
  }, 0);
}

export function applyDiscount(total, percent) {
  if (percent < 0 || percent > 100) {
    throw new RangeError('percent must be between 0 and 100');
  }
  return total - total * (percent / 100);
}
