import { NextResponse } from 'next/server';
import { staffPhoto } from '@/lib/staff-photos';

/** The first read of KL's staff pages, about once a week, takes a few seconds. */
export const maxDuration = 45;

/**
 * GET /api/staff-photo?name=… — a teacher's photo from KL's public staff pages (lib/staff-photos.ts),
 * and their name as KL prints it, or nulls. The same for everyone, so Vercel's CDN keeps the answer.
 */
export async function GET(req: Request) {
  const name = (new URL(req.url).searchParams.get('name') ?? '').trim();
  if (!name || name.length > 120) return NextResponse.json({ error: 'A teacher’s name is needed.' }, { status: 400 });
  const found = await staffPhoto(name);
  return NextResponse.json(
    { photo: found?.photo ?? null, listedAs: found?.name ?? null },
    { headers: { 'Cache-Control': found === undefined ? 'no-store' : `public, max-age=3600, s-maxage=${found ? 86_400 : 3600}` } },
  );
}
