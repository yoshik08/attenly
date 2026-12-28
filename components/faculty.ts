'use client';

import { useCallback, useMemo } from 'react';
import { courseFacts, type CourseFacts } from '@/lib/course-facts';
import { facultyOf, type FacultyMap } from '@/lib/faculty';
import { useRecord } from './records';
import { useStoreData } from './store';

/**
 * Faculty per course and class type for the shown account's synced term, and each course's
 * section, credits and teachers' photos, from the ERP's Courses tab. Borrows that screen's copy on this device
 * (good for six hours) and only reads the ERP when there is none; until then faculty is empty.
 */
export function useCourseInfo(): { faculty: FacultyMap; factsOf: (code: string) => CourseFacts; photos?: Record<string, string> } {
  const { snapshot } = useStoreData();
  const rec = useRecord('courses', {}, Boolean(snapshot), { cacheFirst: true });
  const term = useMemo(() => {
    const t = snapshot?.term;
    const yearLabel = t?.yearLabel || snapshot?.termOptions?.years.find((y) => y.id === t?.academicyear)?.label || '';
    return t ? { yearLabel, semester: t.semester } : null;
  }, [snapshot]);
  const faculty = useMemo(() => facultyOf(rec.data?.classes, term, snapshot?.timetable), [rec.data, term, snapshot]);
  const factsOf = useCallback(
    (code: string) =>
      courseFacts(code, { classes: rec.data?.classes, credits: rec.data?.credits, term, timetable: snapshot?.timetable, results: snapshot?.cgpaRows }),
    [rec.data, term, snapshot],
  );
  return { faculty, factsOf, photos: rec.data?.photos };
}

export function useFaculty(): FacultyMap {
  return useCourseInfo().faculty;
}
