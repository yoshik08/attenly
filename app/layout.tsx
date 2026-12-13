import type { Metadata, Viewport } from 'next';
import { Archivo, IBM_Plex_Mono } from 'next/font/google';
import './globals.css';
import { AuthProvider } from '@/components/auth-provider';
import { StoreProvider } from '@/components/store';
import { AppShell } from '@/components/shell';
import { BASE_PATH } from '@/lib/api';
import { LOCAL_KEY } from '@/components/local';
import { THEME_SCRIPT } from '@/lib/theme';
import { Analytics } from '@vercel/analytics/next';

/**
 * Vercel Web Analytics. Vercel serves its script and intake at /_vercel/insights on the
 * deployment's own root, and never adds the Next.js basePath. At the root (attenly-kl) the
 * defaults work. Under /attenly the requests go to yoshik.xyz/attenly/_vercel/insights/*,
 * which the main site must rewrite to this project's /_vercel/insights/* (a Next.js rewrite
 * here can't do it: Vercel answers /_vercel/* before the app runs).
 */
const ANALYTICS = BASE_PATH
  ? { scriptSrc: `${BASE_PATH}/_vercel/insights/script.js`, endpoint: `${BASE_PATH}/_vercel/insights` }
  : {};

/**
 * Starts the app's data request while the HTML is still parsing, so it runs alongside the
 * JavaScript download instead of after hydration. The store picks the response up
 * (components/store.tsx, takeEarlyData); the cached copy still paints first. Not when
 * this browser is signed in without Google: it already holds everything.
 */
const EARLY_DATA = `(function(){try{if(localStorage.getItem('${LOCAL_KEY}'))return;var a=localStorage.getItem('attenly-active-account');if(!a||!/^[A-Za-z0-9]+$/.test(a))a=null;window.__attenlyEarly={account:a,at:Date.now(),res:fetch('${BASE_PATH}/api/data'+(a?'?account='+encodeURIComponent(a):''),{cache:'no-store'}).then(function(r){return r.json().then(function(d){return{ok:r.ok,d:d}})})};window.__attenlyEarly.res.catch(function(){})}catch(e){}})();`;

const archivo = Archivo({
  subsets: ['latin'],
  axes: ['wdth'],
  variable: '--font-archivo',
  display: 'swap',
});
const plexMono = IBM_Plex_Mono({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-plex-mono', display: 'swap' });

export const metadata: Metadata = {
  title: 'Attenly · KL attendance',
  description:
    'Attenly signs into the KL University ERP for you, keeps attendance, timetable and CGPA synced, and shows how many classes you can still skip.',
  applicationName: 'Attenly',
  appleWebApp: { capable: true, title: 'Attenly', statusBarStyle: 'black-translucent' },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: '#000000',
  colorScheme: 'dark',
  viewportFit: 'cover',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${archivo.variable} ${plexMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: EARLY_DATA }} />
      </head>
      <body>
        <AuthProvider>
          <StoreProvider>
            <AppShell>{children}</AppShell>
          </StoreProvider>
        </AuthProvider>
        <Analytics {...ANALYTICS} />
      </body>
    </html>
  );
}
