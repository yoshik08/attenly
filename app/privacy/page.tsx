import Link from 'next/link';
import { OPEN_TAB_SYNC } from '@/lib/schedule';

export const metadata = {
  title: 'Privacy · Attenly',
};

export default function PrivacyPage() {
  return (
    <article className="page-in max-w-[700px] pt-6 lg:pt-12">
      <h1 className="display">Privacy</h1>
      <p className="mt-3 text-[17px] leading-relaxed text-fg-2 pretty">
        Attenly is a student-built front for the KL University ERP. This is what it keeps, and why.
      </p>

      <h2 className="h2 mt-12">What Attenly stores</h2>
      <ul className="mt-3 flex list-disc flex-col gap-2 pl-5 text-[15px] leading-relaxed text-fg marker:text-fg-3">
        <li>Your Google name and email, to know whose data is whose.</li>
        <li>
          Your KL University ID and ERP password, so Attenly can sign into the ERP and sync for you. Attenly encrypts the
          password (AES-256-GCM) before sending it to its MongoDB database, and only Attenly’s server holds the key to
          open it.
        </li>
        <li>What each sync pulls from the ERP: attendance counts, timetable, internal marks, results and grades.</li>
        <li>
          When your Google sign-in ends. Attenly syncs in the background only while you’re signed in: it stops when you sign
          out, or 30 days after you last signed in.
        </li>
        <li>Your holidays, room changes and class timings, so every device you sign in on sees them.</li>
        <li>
          For trimester (PBL) students: which trimester your courses are in. Attenly’s server reads KL’s public
          programme-structure page for your batch (y25btech.klef.in, y26btech.klef.in) about once a day to work it out;
          nothing about you is sent to it. The same page gives each course’s credits, which the ERP’s grade list shows as
          0 for a failed course: Attenly keeps the page’s credit list (courses and credits only, nothing about anyone).
        </li>
        <li>
          Teachers’ photos: Attenly’s server reads KL’s public staff pages (klh.edu.in, kluniversity.in) about once a week and
          keeps names and photo addresses. Your browser loads a photo from KL’s site when you
          open a teacher’s card.
        </li>
        <li>In your browser: a copy of the last sync, your settings, theme and saved calculator results.</li>
      </ul>

      <h2 className="h2 mt-12">Signing in without Google</h2>
      <ul className="mt-3 flex list-disc flex-col gap-2 pl-5 text-[15px] leading-relaxed text-fg marker:text-fg-3">
        <li>
          Attenly logs the University ID for every sign-in this way, and the name on your ERP profile too once you’ve
          opened Profile at least once. It does not log or store the password.
        </li>
        <li>Beyond that log entry, Attenly’s database stores nothing else about you: no account, no synced data.</li>
        <li>
          Your University ID and ERP password are kept in your browser, sealed by Attenly’s server so the browser can’t
          read them back. The server opens them only to sign into the ERP, {OPEN_TAB_SYNC ? 'every three minutes while Attenly is open in a tab or when you tap Sync' : 'when you open Attenly or tap Sync'}, and forgets
          them after.
        </li>
        <li>
          Everything Attenly reads from the ERP is kept in your browser too, with your holidays, room changes and class timings. Nothing
          syncs once every Attenly tab is closed.
        </li>
        <li>Signing out forgets the browser copy on that device. The login log entry above isn’t part of that and stays on the server.</li>
      </ul>

      <h2 className="h2 mt-12">What Attenly never does</h2>
      <ul className="mt-3 flex list-disc flex-col gap-2 pl-5 text-[15px] leading-relaxed text-fg marker:text-fg-3">
        <li>It never stores your password unencrypted, shows it back to you, or sends it anywhere except the KL ERP login.</li>
        <li>It never shares, sells or rents your data, and never uses it for advertising.</li>
        <li>It only shows your data to your own Google account.</li>
        <li>It never changes anything on the ERP, except the feedback forms you submit yourself from the Feedback screen.</li>
      </ul>

      <h2 className="h2 mt-12">Removing your data</h2>
      <p className="mt-3 text-[15px] leading-relaxed text-fg pretty">
        <Link href="/settings#accounts" className="link">
          Settings → ERP accounts → Remove
        </Link>{' '}
        deletes that account’s saved password and every synced snapshot of it. “Forget data on this device” clears the
        browser copy.
      </p>

      <p className="mt-12 text-[12.5px] text-fg-3">Unofficial, not affiliated with KL University. Updated December 2026.</p>
    </article>
  );
}
