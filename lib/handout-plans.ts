/**
 * Internal evaluation plans copied from course handouts, for courses whose handout a student's
 * ERP doesn't give. They hold for one term of one batch's trimester (PBL) students and for nobody
 * else: other batches, terms and semester students get their weights from the ERP alone.
 *
 * One plan can't stand in for another: most of these give a mid-term 12, 25UC0032E gives it 18.
 * Each course's internals come to 60 of its 100. The ERP's own figures and handouts come first.
 */
import { sameTermName } from './estimate';
import { pblBatch } from './program';

export interface PlanLine {
  name: string;
  /** Share of the course's 100. */
  weight: number;
  max: number;
}

/** Whose plans these are, as the handouts are headed: "2026-2027, Even Sem". */
const FOR = { batch: '25', yearLabel: '2026-2027', semester: 'Even Sem' } as const;

const line = (name: string, weight: number, max = 60): PlanLine => ({ name, weight, max });
const midTerm = (weight: number) => line('Mid-Term Examination (Descriptive)', weight, 45);

export const HANDOUT_PLANS: Readonly<Record<string, readonly PlanLine[]>> = {
  // Advanced Object Oriented Programming
  '25CS2205E': [
    line('Global Challenges - Participation', 12),
    line('Active Learning Engagement (In-Class)', 8),
    line('Practical Continuous Evaluation', 8),
    line('Project Continuous Evaluation', 8),
    line('In-Term Practical Examination', 6, 50),
    midTerm(12),
    line('MOOCs Evaluation (Certificate + Test)', 6),
  ],
  // Cloud Infrastructure and Services
  '25CS2206E': [
    line('AI-Enabled Adaptive Learning Engagement', 20),
    line('Practical Continuous Evaluation', 8),
    line('Project Continuous Evaluation', 8),
    line('In-Term Practical Examination', 6),
    midTerm(12),
    line('MOOCs Evaluation (Certificate + Test)', 6),
  ],
  // Generative AI and AI Platform Engineering
  '25CS2207E': [
    line('AI-Enabled Adaptive Learning Engagement', 20),
    line('Project Continuous Evaluation', 8),
    line('Skilling Continuous Evaluation', 8),
    line('MOOCs Completion & Certification', 6),
    line('In-Term Practical Examination', 6),
    midTerm(12),
  ],
  // Computer Networks and Network Programming
  '25CS2208E': [
    line('Active Learning Engagement (In-Class)', 20),
    line('Skill Continuous Evaluation', 8),
    line('Project Continuous Evaluation', 8),
    line('In-Term Skill-based Examination', 6),
    midTerm(12),
    line('MOOCs Evaluation (Certificate + Test)', 6),
  ],
  // Insights to Sustainable Development Goals
  '25UC0032E': [
    line('MOOCs Progress Review', 12, 90),
    line('AI-Enabled Adaptive Learning Engagement', 20, 90),
    midTerm(18),
    line('MOOCs Certification', 10, 90),
  ],
};

/** The plans that apply to a term with these courses: all of them, or none when the student or the term is another. */
export function handoutPlansFor(
  term: { yearLabel: string; semester: string } | null | undefined,
  codes: readonly string[],
): Readonly<Record<string, readonly PlanLine[]>> {
  return term && sameTermName(term, FOR) && pblBatch(codes) === FOR.batch ? HANDOUT_PLANS : {};
}
