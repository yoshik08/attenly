/**
 * The ERP's five feedback options, best first. Its results list numbers them 1 (Excellent)
 * to 5 (Unsatisfactory), and every form lists them in that order. No imports: the
 * Feedback screen shows them too, without pulling the server's ERP code into the page.
 */
export const FEEDBACK_OPTIONS = ['Excellent', 'Very good', 'Good', 'Satisfactory', 'Unsatisfactory'] as const;
export type FeedbackAnswer = (typeof FEEDBACK_OPTIONS)[number];
/** The answer every question gets unless another is picked. */
export const FEEDBACK_ANSWER: FeedbackAnswer = 'Good';

/** One of the ERP's options, whatever the case or spacing it came in; else the default. */
export function cleanAnswer(v: unknown): FeedbackAnswer {
  if (typeof v !== 'string') return FEEDBACK_ANSWER;
  const want = v.replace(/\s+/g, ' ').trim().toLowerCase();
  return FEEDBACK_OPTIONS.find((o) => o.toLowerCase() === want) ?? FEEDBACK_ANSWER;
}
