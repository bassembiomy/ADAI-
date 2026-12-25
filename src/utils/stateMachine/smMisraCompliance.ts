/**
 * MISRA C:2012 (with Amendments 1 and 2) guideline categories and the reviewed deviation list.
 * Rule texts are licensed and deliberately not included.
 */
export type MisraCategory = 'Mandatory' | 'Required' | 'Advisory';

const M = 'Mandatory';
const R = 'Required';
const A = 'Advisory';

/** Keys: '17.2' for rules, 'D4.1' for directives. */
export const MISRA_C2012_CATEGORIES: Readonly<Record<string, MisraCategory>> = Object.freeze({
  'D1.1': R,
  'D2.1': R,
  'D3.1': R,
  'D4.1': R, 'D4.2': A, 'D4.3': R, 'D4.4': A, 'D4.5': A, 'D4.6': A, 'D4.7': R,
  'D4.8': A, 'D4.9': A, 'D4.10': R, 'D4.11': R, 'D4.12': R, 'D4.13': A, 'D4.14': R,
  '1.1': R, '1.2': A, '1.3': R, '1.4': R,
  '2.1': R, '2.2': R, '2.3': A, '2.4': A, '2.5': A, '2.6': A, '2.7': A,
  '3.1': R, '3.2': R,
  '4.1': R, '4.2': A,
  '5.1': R, '5.2': R, '5.3': R, '5.4': R, '5.5': R, '5.6': R, '5.7': R,
  '5.8': R, '5.9': A,
  '6.1': R, '6.2': R,
  '7.1': R, '7.2': R, '7.3': R, '7.4': R,
  '8.1': R, '8.2': R, '8.3': R, '8.4': R, '8.5': R, '8.6': R, '8.7': A,
  '8.8': R, '8.9': A, '8.10': R, '8.11': A, '8.12': R, '8.13': A, '8.14': R,
  '9.1': M, '9.2': R, '9.3': R, '9.4': R, '9.5': R,
  '10.1': R, '10.2': R, '10.3': R, '10.4': R, '10.5': A, '10.6': R, '10.7': R,
  '10.8': R,
  '11.1': R, '11.2': R, '11.3': R, '11.4': A, '11.5': A, '11.6': R, '11.7': R,
  '11.8': R, '11.9': R,
  '12.1': A, '12.2': R, '12.3': A, '12.4': A, '12.5': M,
  '13.1': R, '13.2': R, '13.3': A, '13.4': A, '13.5': R, '13.6': M,
  '14.1': R, '14.2': R, '14.3': R, '14.4': R,
  '15.1': A, '15.2': R, '15.3': R, '15.4': A, '15.5': A, '15.6': R, '15.7': R,
  '16.1': R, '16.2': R, '16.3': R, '16.4': R, '16.5': R, '16.6': R, '16.7': R,
  '17.1': R, '17.2': R, '17.3': M, '17.4': M, '17.5': A, '17.6': M, '17.7': R,
  '17.8': A,
  '18.1': R, '18.2': R, '18.3': R, '18.4': A, '18.5': A, '18.6': R, '18.7': R,
  '18.8': R,
  '19.1': M, '19.2': A,
  '20.1': A, '20.2': R, '20.3': R, '20.4': R, '20.5': A, '20.6': R, '20.7': R,
  '20.8': R, '20.9': R, '20.10': A, '20.11': R, '20.12': R, '20.13': R, '20.14': R,
  '21.1': R, '21.2': R, '21.3': R, '21.4': R, '21.5': R, '21.6': R, '21.7': R,
  '21.8': R, '21.9': R, '21.10': R, '21.11': R, '21.12': A, '21.13': M, '21.14': R,
  '21.15': R, '21.16': R, '21.17': M, '21.18': M, '21.19': M, '21.20': M, '21.21': R,
  '22.1': R, '22.2': M, '22.3': R, '22.4': M, '22.5': M, '22.6': M, '22.7': R,
  '22.8': R, '22.9': R, '22.10': R,
});

export interface MisraDeviation {
  id: string;
  /** 'Rule 8.7' or 'Dir 4.6'. */
  guideline: string;
  category: MisraCategory;
  scope: string;
  rationale: string;
  riskMitigation: string;
}

/**
 * Reviewed deviations applied by the MISRA gate. Empty until a deviation is justified.
 * Never deviate: Mandatory guidelines, or Rules 2.1, 5.5, 10.8, 15.5, 15.7, 16.3, 17.2, 17.3
 * (certificationReadiness CR-1).
 */
export const MISRA_DEVIATIONS: readonly MisraDeviation[] = Object.freeze([]);
