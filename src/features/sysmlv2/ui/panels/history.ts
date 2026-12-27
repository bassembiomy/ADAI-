/** Comparing two history bundles of one repository project: the kernel's and the one in the project file. */
export interface Bundle {
    project?: { branches?: { id: string; head: string | null }[]; tags?: { id: string }[] };
    commits?: { id: string; previous?: string[] }[];
}

/** True when `a` has something `b` lacks: a commit, a branch, a tag, or a branch head further along. */
export function hasNews(a: Bundle, b: Bundle): boolean {
    const ids = (list: { id: string }[] | undefined) => new Set((list ?? []).map(item => item.id));
    const commits = ids(b.commits);
    const branches = new Map((b.project?.branches ?? []).map(item => [item.id, item.head]));
    const tags = ids(b.project?.tags);
    if ((a.commits ?? []).some(item => !commits.has(item.id))) return true;
    if ((a.project?.tags ?? []).some(item => !tags.has(item.id))) return true;
    const previous = new Map((a.commits ?? []).map(item => [item.id, item.previous ?? []]));
    const descends = (from: string, ancestor: string) => {
        const open = [from];
        const seen = new Set<string>();
        while (open.length) {
            const id = open.pop()!;
            if (id === ancestor) return true;
            if (!seen.has(id)) { seen.add(id); open.push(...(previous.get(id) ?? [])); }
        }
        return false;
    };
    return (a.project?.branches ?? []).some(item => !branches.has(item.id)
        || (!!item.head && item.head !== branches.get(item.id) && (!branches.get(item.id) || descends(item.head, branches.get(item.id)!))));
}
