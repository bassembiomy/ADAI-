package com.adia.sysmlv2.validate;

import java.util.ArrayList;
import java.util.List;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Repair;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Workspace;
import com.adia.sysmlv2.syntax.SureRepairs;

/**
 * The parser only guesses a repair of a syntax error, so each guess is tried on the changed text and kept
 * only if it leaves fewer errors. A few trials per analysis, fewer for a large model, keep this cheap.
 */
public final class SyntaxRepairs {
	private static final int TRIALS = 5;
	/** Characters of model text up to which all trials, and up to which one, are made. */
	private static final int SMALL = 40_000;
	private static final int LARGE = 200_000;

	private final Workspace workspace;

	public SyntaxRepairs(Workspace workspace) {
		this.workspace = workspace;
	}

	public void run() {
		List<Diagnostic> all = workspace.diagnostics;
		if (all.stream().noneMatch(d -> d.code().equals("SYNTAX") && !d.repairs().isEmpty())) return;
		long length = workspace.roots.stream().mapToLong(r -> r.file.text.length()).sum();
		int trials = length <= SMALL ? TRIALS : length <= LARGE ? 1 : 0;
		long errors = errors(all);
		long syntax = syntax(all);
		for (int i = 0; i < all.size(); i++) {
			Diagnostic d = all.get(i);
			if (!d.code().equals("SYNTAX") || d.repairs().isEmpty()) continue;
			List<Repair> kept = new ArrayList<>(1);
			for (Repair repair : d.repairs()) {
				if (trials == 0) break;
				trials--;
				Workspace changed = apply(repair);
				if (syntax(changed.diagnostics) < syntax && helps(repair, errors(changed.diagnostics), errors)) {
					kept.add(repair);
				}
			}
			all.set(i, d.withRepairs(kept));
		}
	}

	/**
	 * A sure repair lets names be looked up where they were meant, so as many mistakes may show up as go; the syntax
	 * error is gone all the same.
	 */
	private static boolean helps(Repair repair, long now, long before) {
		return now < before || now == before && SureRepairs.contains(repair);
	}

	private Workspace apply(Repair repair) {
		List<SourceFile> files = workspace.roots.stream().map(root -> {
			String text = root.file.text;
			for (Repair.Edit edit : repair.edits()) {
				if (edit.file().equals(root.file.path)) {
					text = text.substring(0, edit.start()) + edit.text() + text.substring(edit.end());
				}
			}
			return new SourceFile(root.file.path, text);
		}).toList();
		Workspace changed = new Workspace(workspace.library, files);
		Validator.validate(changed);
		return changed;
	}

	private static long errors(List<Diagnostic> diagnostics) {
		return diagnostics.stream().filter(d -> d.severity().equals("error")).count();
	}

	private static long syntax(List<Diagnostic> diagnostics) {
		return diagnostics.stream().filter(d -> d.code().equals("SYNTAX")).count();
	}
}
