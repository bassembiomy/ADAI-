import type { NotationItem } from './notationReference';

export interface HelpDiagram {
  kind: 'flow' | 'sequence' | 'usecase' | 'blocks';
  nodes: { id: string; label: string; role?: 'actor' | 'usecase'; x?: number; y?: number }[];
  edges: { from: string; to: string; label?: string; notation?: 'call' | 'reply' | 'async' | 'association' | 'dependency' | 'generalization' | 'conserving' }[];
  fragments?: { operator: string; startEdge: number; endEdge: number; operands: { guard: string; startEdge: number; endEdge: number }[] }[];
  subject?: string;
  caption?: string;
}
export interface HelpSection {
  id?: string;
  title: string;
  body: string;
  code?: string;
  list?: string[];
  diagram?: HelpDiagram;
  notation?: NotationItem[];
  sources?: string[];
  table?: { columns: string[]; rows: string[][] };
  /** Numbered steps of a procedure. */
  steps?: string[];
  /** A remark that is set off from the text. */
  note?: string;
  /** Something that can give a wrong result or lose work. */
  warning?: string;
}
/** Kinds of pages, as in a product documentation: they are shown with the title and in the search results. */
export type HelpPageType = 'Get Started' | 'Concept' | 'How To' | 'Reference' | 'Example' | 'Release Notes';
export interface HelpTopic {
  title: string;
  category: string;
  description: string;
  content: string;
  /** Absent: the catalog decides from the group of the page. */
  pageType?: HelpPageType;
  image?: string;
  sections?: HelpSection[];
  related?: string[];
  sources?: string[];
}
