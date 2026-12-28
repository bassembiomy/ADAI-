import type { HelpPageType, HelpSection, HelpTopic } from '../helpTypes';

type Extra = Partial<Omit<HelpSection, 'id' | 'title' | 'body'>>;

export const sec = (id: string, title: string, body: string, extra: Extra = {}): HelpSection => ({ id, title, body, ...extra });

/** One page of the Help Center. The first paragraph is the description; the sections follow it. */
export function page(
  title: string, category: string, pageType: HelpPageType, description: string, sections: HelpSection[],
  related: string[], sources: string[], content = description,
): HelpTopic {
  return { title, category, pageType, description, content, sections, related, sources };
}

export const table = (columns: string[], rows: string[][]) => ({ columns, rows });
