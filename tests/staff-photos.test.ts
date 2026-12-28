import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeStaffPhotos, nameKey, parseStaffPhotos } from '../lib/staff-photos';

const card = (name: string, src: string) =>
  `<div class="mega_team_case"><div class="member-image"><a><img src="${src}"></a></div><div class="member-name">\n ${name} <span>Assistant Professor</span></div></div>`;
const row = (name: string, src: string) => `<tr><td data-title="Name">${name}</td><td data-title="Photo"><img src="${src}" /></td></tr>`;

test('staff photos: a name matches whatever its order, case and title, and never on initials alone', () => {
  assert.equal(nameKey('Dr. SANIKOMMU  MADHAVI'), nameKey('Madhavi Sanikommu'));
  assert.notEqual(nameKey('Madhavi Guttikonda'), nameKey('Sanikommu Madhavi'));
  for (const vague of ['Mrs. Madhavi', 'S Madhavi', 'Mrs. MADHAVI G', '']) assert.equal(nameKey(vague), null, vague);
});

test('staff photos: both of KL’s page layouts, without shared pictures or names with two photos', () => {
  const klh = parseStaffPhotos(
    card('Dr.Sita Lakshmi', 'https://klh.edu.in/a.jpg') + card('Ravi Kumar', 'x.png') + card('Anil Varma', 'x.png') + card('Meena Rao', 'm1.jpg') + card('Meena Rao', 'm2.jpg'),
    'https://klh.edu.in/bhp-faculty/',
  );
  assert.deepEqual(klh, { 'lakshmi sita': 'https://klh.edu.in/a.jpg' });
  const kl = parseStaffPhotos(`<table>${row('DR.KIRAN BABU', 'fphotos/10.jpg')}${row('SITA LAKSHMI', 'fphotos/11.jpg')}</table>`, 'https://www.kluniversity.in/Show-Faculty-List.aspx?id=CSE');
  assert.equal(kl['babu kiran'], 'https://www.kluniversity.in/fphotos/10.jpg');
  // On both sites with a photo on each: maybe two people, so neither.
  assert.deepEqual(mergeStaffPhotos([klh, kl]), { 'babu kiran': 'https://www.kluniversity.in/fphotos/10.jpg' });
  assert.deepEqual(mergeStaffPhotos([klh, { 'lakshmi sita': 'https://klh.edu.in/b.jpg' }]), klh);
});
