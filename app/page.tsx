import type { Metadata } from 'next';
import AttendancePage from '@/components/attendance-page';

/** Search basics for the home page. Both deployments point Google at the yoshik.xyz address. */
const URL = 'https://yoshik.xyz/attenly';
const DESCRIPTION =
  'Attenly signs into the KL University ERP for you, keeps attendance, timetable and CGPA synced, and shows how many classes you can still skip.';

export const metadata: Metadata = {
  title: 'Attenly: KL University Attendance Calculator & Tracker',
  description: DESCRIPTION,
  alternates: { canonical: URL },
  openGraph: {
    title: 'Attenly: KL University Attendance Calculator',
    description: DESCRIPTION,
    url: URL,
    siteName: 'Attenly',
    type: 'website',
  },
};

export default function Page() {
  return (
    <>
      {/* In the HTML the server sends, so search engines read it; hidden on screen, read by screen readers. */}
      <div className="sr-only">
        <h1>KL University Attendance Calculator</h1>
        <p>Attenly syncs your KLH ERP attendance, timetable and CGPA, and shows how many classes you can still skip.</p>
      </div>
      <AttendancePage />
    </>
  );
}
