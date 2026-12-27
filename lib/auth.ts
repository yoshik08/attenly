import { getServerSession, type NextAuthOptions } from 'next-auth';
import GoogleProvider from 'next-auth/providers/google';
import { HOME } from './api';
import { markSignedOut } from './db/sign-ins';

/**
 * Google sign-in (NextAuth v4). The Google account is the user's identity;
 * their ERP accounts are stored against it in the `users` collection.
 *
 * Required env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, NEXTAUTH_SECRET and
 * NEXTAUTH_URL, which is <origin><basePath>/api/auth for each project (lib/site.ts).
 * The Google client has one redirect URI per project: NEXTAUTH_URL + /callback/google.
 */
export const authOptions: NextAuthOptions = {
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID ?? '',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
    }),
  ],
  // Failures and stray visits to NextAuth's own pages land back in the app,
  // which explains the problem in its own words.
  pages: { signIn: HOME, error: HOME },
  callbacks: {
    async session({ session, token }) {
      if (session.user && token.sub) {
        (session.user as { id?: string }).id = token.sub;
      }
      // When this sign-in really ends. NextAuth's own `expires` counts 30 days from now each time,
      // but the cookie is never renewed (the app reads /api/data, not /api/auth/session).
      if (typeof token.exp === 'number') (session as { signedInUntil?: number }).signedInUntil = token.exp * 1000;
      return session;
    },
  },
  events: {
    // The backend sync leaves out people who signed out. A failure here never blocks signing out.
    async signOut({ token }) {
      if (!token?.sub) return;
      await markSignedOut(token.sub).catch((e: unknown) => console.error('[auth] signOut', e instanceof Error ? e.message : e));
    },
  },
};

export function isGoogleConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

export interface GoogleUser {
  googleId: string;
  name: string | null;
  email: string | null;
  image: string | null;
  /** When this sign-in ends. */
  signedInUntil: Date | null;
}

/** The signed-in Google user, or null. */
export async function getGoogleUser(): Promise<GoogleUser | null> {
  const session = await getServerSession(authOptions);
  const googleId = (session?.user as { id?: string } | undefined)?.id;
  if (!googleId) return null;
  const until = (session as { signedInUntil?: number } | null)?.signedInUntil;
  return {
    googleId,
    name: session?.user?.name ?? null,
    email: session?.user?.email ?? null,
    image: session?.user?.image ?? null,
    signedInUntil: until ? new Date(until) : null,
  };
}

export function unauthorized(): Response {
  return Response.json({ ok: false, error: 'Sign in with Google first.', code: 'auth_required' }, { status: 401 });
}
