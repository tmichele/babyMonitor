import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomTopic, normalizePush, publishUrl, subscribeLink, pushMessageFor, isValidTopic, normalizeServer } from '../js/push.js';

test('randomTopic: prefisso, lunghezza, caratteri sicuri, diverso ogni volta', () => {
  const a = randomTopic();
  const b = randomTopic();
  assert.match(a, /^bm-[a-z2-9]{20}$/);
  assert.notEqual(a, b);
  assert.ok(isValidTopic(a));
  assert.ok(!isValidTopic('con spazi'));
  assert.ok(!isValidTopic(''));
});

test('normalizePush e normalizeServer', () => {
  assert.deepEqual(normalizePush(null), { enabled: false, server: 'https://ntfy.sh', topic: '', motionLevel: 2, cryLevel: 2, battery: true });
  const p = normalizePush({ enabled: true, server: 'ntfy.example.org/', topic: 'bm-abc', motionLevel: 9, cryLevel: 0, battery: false });
  assert.equal(p.server, 'https://ntfy.example.org');
  assert.equal(p.motionLevel, 3);
  assert.equal(p.cryLevel, 1);
  assert.equal(p.battery, false);
  assert.equal(normalizeServer('  https://ntfy.sh//  '), 'https://ntfy.sh');
});

test('publishUrl mette i metadati in query string e codifica il titolo', () => {
  const url = publishUrl({ topic: 'bm-x', server: 'https://ntfy.sh' }, { title: 'Pianto · Cameretta', priority: 5, tags: ['sob'], click: 'https://a.b/c#/viewer' });
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, 'https://ntfy.sh/bm-x');
  assert.equal(u.searchParams.get('title'), 'Pianto · Cameretta');
  assert.equal(u.searchParams.get('priority'), '5');
  assert.equal(u.searchParams.get('tags'), 'sob');
  assert.equal(u.searchParams.get('click'), 'https://a.b/c#/viewer');
  assert.equal(subscribeLink({ topic: 'bm-x' }), 'https://ntfy.sh/bm-x');
  assert.equal(subscribeLink({}), '');
});

test('pushMessageFor: priorità crescente con il livello', () => {
  assert.equal(pushMessageFor('cry', 3, 'Cameretta').priority, 5);
  assert.equal(pushMessageFor('cry', 2, 'Cameretta').priority, 4);
  assert.equal(pushMessageFor('motion', 2).priority, 3);
  assert.match(pushMessageFor('battery', 0, 'Cam', { level: 12 }).title, /12%/);
  assert.match(pushMessageFor('test').message, /prova/);
});
