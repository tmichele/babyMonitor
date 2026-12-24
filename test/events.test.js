import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayLabel, groupEventsByDay, eventListHtml } from '../js/ui.js';

const now = new Date(2026, 11, 24, 15, 0, 0).getTime();
const at = (daysAgo, h = 10) => new Date(2026, 11, 24 - daysAgo, h, 0, 0).getTime();

test('dayLabel', () => {
  assert.equal(dayLabel(at(0), now), 'Oggi');
  assert.equal(dayLabel(at(0, 0), now), 'Oggi');
  assert.equal(dayLabel(at(1, 23), now), 'Ieri');
  assert.match(dayLabel(at(3), now), /21 dicembre/);
});

test('groupEventsByDay mantiene l\'ordine e separa i giorni', () => {
  const events = [{ t: at(0, 14) }, { t: at(0, 9) }, { t: at(1) }, { t: at(3) }, { t: at(3, 8) }];
  const groups = groupEventsByDay(events, (e) => e.t, now);
  assert.deepEqual(groups.map((g) => [g.label.split(' ')[0], g.events.length]), [['Oggi', 2], ['Ieri', 1], ['lunedì', 2]]);
});

test('eventListHtml: separatori, ora relativa solo nell\'ultima ora, vuoto', () => {
  const html = eventListHtml([
    { type: 'cry', level: 3, label: 'Pianto', t: now - 5 * 60000 },
    { type: 'nap', level: 0, label: 'durata 42 min', t: at(1) },
  ], (e) => e.t, now);
  assert.match(html, /class="ev-day">Oggi</);
  assert.match(html, /class="ev-day">Ieri</);
  assert.match(html, /5 min fa/);
  assert.ok(!/42 min<\/span><span class="ev-ago"/.test(html));
  assert.match(html, /😴 Riposino/);
  assert.equal(eventListHtml([], (e) => e.t, now), '<li class="muted">Nessun evento.</li>');
});
