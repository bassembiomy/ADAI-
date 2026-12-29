package com.adia.sysmlv2.resolve;

import java.util.List;
import java.util.function.Function;

import com.adia.sysmlv2.library.Library;
import com.adia.sysmlv2.model.SourceFile;

/**
 * The last parsed workspace, kept by content, because the panel and its choosers ask about the same text many times.
 * A workspace remembers what it resolved, so it serves one request at a time.
 */
public final class WorkspaceCache {
	private final Library library;
	private List<SourceFile> files;
	private Workspace workspace;

	public WorkspaceCache(Library library) {
		this.library = library;
	}

	public synchronized <T> T with(List<SourceFile> wanted, Function<Workspace, T> use) {
		if (workspace == null || !same(files, wanted)) put(wanted, new Workspace(library, wanted));
		boolean done = false;
		try {
			T result = use.apply(workspace);
			done = true;
			return result;
		} finally {
			// A request that failed halfway may have left half an answer behind.
			if (!done) workspace = null;
		}
	}

	/** Keeps a workspace that was parsed anyway, as after an analysis or an edit. */
	public synchronized void put(List<SourceFile> from, Workspace parsed) {
		files = List.copyOf(from);
		workspace = parsed;
	}

	private static boolean same(List<SourceFile> a, List<SourceFile> b) {
		if (a.size() != b.size()) return false;
		for (int i = 0; i < a.size(); i++) {
			if (!a.get(i).path.equals(b.get(i).path) || !a.get(i).text.equals(b.get(i).text)) return false;
		}
		return true;
	}
}
