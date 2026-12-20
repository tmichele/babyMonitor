import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDuration, formatDurationWords } from '../js/ui.js';

test('formatDuration', () => {
  assert.equal(formatDuration(0), '00:00');
  assert.equal(formatDuration(59 * 1000), '00:59');
  assert.equal(formatDuration(42 * 60 * 1000 + 13 * 1000), '42:13');
  assert.equal(formatDuration(3600 * 1000 + 5 * 60 * 1000 + 7 * 1000), '1:05:07');
  assert.equal(formatDuration(-5000), '00:00');
  assert.equal(formatDuration(NaN), '00:00');
});

test('formatDurationWords', () => {
  assert.equal(formatDurationWords(20 * 1000), 'meno di un minuto');
  assert.equal(formatDurationWords(42 * 60 * 1000), '42 min');
  assert.equal(formatDurationWords(65 * 60 * 1000), '1 h 05 min');
  assert.equal(formatDurationWords(2 * 3600 * 1000), '2 h 00 min');
});
