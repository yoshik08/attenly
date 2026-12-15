import { getDb } from './mongo';

/**
 * Course credits from KL's programme-structure sites (lib/klef.ts), one document per course
 * code: `_id` is the code ('25CS2104E'), with its credits, the batch and page they were read
 * from, and when. Public curriculum data: nothing about any student is in it.
 *
 * The ERP's grade list prints a failed course with 0 credits, so a sync looks them up here
 * (lib/gpa.ts creditFailedCourses). A course's credits don't change once it is taught, so
 * nothing here expires: a lookup is one query on `_id` and never waits on a 10 MB site.
 * Every successful read of a site writes its courses again.
 */
interface CourseCreditDoc {
  _id: string;
  credits: number;
  batch: string;
  source: string;
  seenAt: Date;
}

async function collection() {
  return (await getDb()).collection<CourseCreditDoc>('courseCredits');
}

/** The stored credits of these course codes (upper case); codes never stored are left out. Never throws. */
export async function findCourseCredits(codes: readonly string[]): Promise<Record<string, number>> {
  const wanted = [...new Set(codes.map((c) => c.trim().toUpperCase()).filter(Boolean))];
  if (wanted.length === 0) return {};
  try {
    const docs = await (await collection()).find({ _id: { $in: wanted } }, { projection: { credits: 1 } }).toArray();
    return Object.fromEntries(docs.filter((d) => typeof d.credits === 'number').map((d) => [d._id, d.credits]));
  } catch (e) {
    console.warn('[course-credits] lookup failed:', e instanceof Error ? e.message : e);
    return {};
  }
}

/** Stores a site's credits, every course's (new ones added, changed ones replaced). Never throws. */
export async function saveCourseCredits(batch: string, source: string, credits: Readonly<Record<string, number>>, seenAt = new Date()): Promise<void> {
  const ops = Object.entries(credits).map(([code, cr]) => ({
    updateOne: { filter: { _id: code }, update: { $set: { credits: cr, batch, source, seenAt } }, upsert: true },
  }));
  if (ops.length === 0) return;
  try {
    await (await collection()).bulkWrite(ops, { ordered: false });
  } catch (e) {
    console.warn('[course-credits] save failed:', e instanceof Error ? e.message : e);
  }
}
