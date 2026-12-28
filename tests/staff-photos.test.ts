import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findStaffPhoto, parseStaffPhotos, sameName } from '../lib/staff-photos';

const card = (name: string, src: string) =>
  `<div class="mega_team_case"><div class="member-image"><a><img src="${src}"></a></div><div class="member-name">\n ${name} <span>Assistant Professor</span></div></div>`;
const row = (name: string, src: string) => `<tr><td data-title="Name">${name}</td><td data-title="Photo"><img src="${src}" /></td></tr>`;

test('staff photos: names match in any order, case, title or usual spelling, and with initials', () => {
  assert.equal(sameName('Sanikommu Madhavi', 'Dr. MADHAVI  SANIKOMMU'), 2);
  assert.equal(sameName('Payala Krishnanjaneyulu', 'Mr. P Krishnanjaneyulu'), 1);
  assert.equal(sameName('Jarajapu Sirisha Devi', 'Dr. J Sirisha Devi'), 1);
  assert.equal(sameName('Polu Venkateswara Rao', 'Dr.P Venkateshwara Rao'), 1);
  assert.equal(sameName('Avula Rama Krishna', 'Dr. A. RamaKrishna'), 1);
  assert.equal(sameName('Arpita Gupta', 'Dr. ARPITA G U P T A'), 2);
});

test('staff photos: someone else’s name never matches', () => {
  const others = ['Mrs. Madhavi', 'Mrs. MADHAVI G', 'Mrs. MADHAVI GUTTIKONDA', 'Ms.Madhavi Karumudi', 'S M', 'Dr. S Madhavi Latha', 'Sanikommu Ravi'];
  for (const other of others) assert.equal(sameName('Sanikommu Madhavi', other), 0, other);
});

test('staff photos: both of KL’s page layouts, without a picture different people share', () => {
  const klh = parseStaffPhotos(card('Dr.Sita Lakshmi', 'https://klh.edu.in/a.jpg') + card('Ravi Kumar', 'x.png') + card('Anil Varma', 'x.png'), 'https://klh.edu.in/bhp-faculty/');
  assert.deepEqual(klh, [{ name: 'Dr.Sita Lakshmi', photo: 'https://klh.edu.in/a.jpg' }]);
  const kl = parseStaffPhotos(`<table>${row('DR.KIRAN BABU', 'fphotos/10.jpg')}</table>`, 'https://www.kluniversity.in/Show-Faculty-List.aspx?id=CSE');
  assert.deepEqual(kl, [{ name: 'DR.KIRAN BABU', photo: 'https://www.kluniversity.in/fphotos/10.jpg' }]);
});

test('staff photos: a name that fits two people has none; the full name beats initials', () => {
  const at = (name: string, photo: string) => ({ name, photo });
  const klh = 'https://klh.edu.in/';
  const list = [at('S Madhavi', `${klh}1.jpg`), at('Sunkara Madhavi', `${klh}2.jpg`)];
  assert.equal(findStaffPhoto('Sunkara Madhavi', list)?.photo, `${klh}2.jpg`);
  // The same person on two pages of one site: the first page's photo.
  assert.equal(findStaffPhoto('Kolla Hema', [at('K Hema', `${klh}3.jpg`), at('Hema K', `${klh}4.jpg`)])?.photo, `${klh}3.jpg`);
  // On both campuses' sites, it may be two people.
  assert.equal(findStaffPhoto('Kolla Hema', [at('K Hema', `${klh}3.jpg`), at('K Hema', 'https://www.kluniversity.in/fphotos/5.jpg')]), null);
  assert.equal(findStaffPhoto('Nobody Here', list), null);
});
