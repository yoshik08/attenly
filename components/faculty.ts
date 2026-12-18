'use client';

import { useMemo } from 'react';
import { facultyOf, type FacultyMap } from '@/lib/faculty';
import { useRecord } from './records';
import { useStoreData } from './store';

/**
 * Faculty per course and class type for the shown account's synced term, from the
 * ERP's Courses tab. Borrows that screen's copy on this device (good for six hours)
 * and only reads the ERP when there is none; until then it is empty.
 */
export function useFaculty(): FacultyMap {
  const { snapshot } = useStoreData();
  const rec = useRecord('courses', {}, Boolean(snapshot), { cacheFirst: true });
  return useMemo(() => {
    const t = snapshot?.term;
    const yearLabel = t?.yearLabel || snapshot?.termOptions?.years.find((y) => y.id === t?.academicyear)?.label || '';
    return facultyOf(rec.data?.classes, t ? { yearLabel, semester: t.semester } : null, snapshot?.timetable);
  }, [rec.data, snapshot]);
}
