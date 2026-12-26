package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.library.Library;
import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.validate.Advice;

/** The state an operation starts from and the checks every text change has to pass. */
final class EditContext {
	final Library library;
	final Map<String, Element> libraryById;
	final Snapshot before;

	EditContext(Library library, Map<String, Element> libraryById, List<SourceFile> files) {
		this.library = library;
		this.libraryById = libraryById;
		this.before = new Snapshot(library, files);
	}

	/** A user element named by the operation, which the operation is going to change. */
	Element target(Map<?, ?> op, String key) {
		Element e = element(op, key);
		if (e.inUsedLibrary()) throw EditEngine.readOnly(e.file.path);
		return e;
	}

	/** A user element named by the operation, wherever it is. */
	Element element(Map<?, ?> op, String key) {
		String id = Edits.requiredString(op, key);
		Element e = before.element(id);
		if (e == null) {
			throw Edits.refused("UNKNOWN_ELEMENT", libraryById.containsKey(id)
					? "library elements cannot be edited" : "no element with id " + id);
		}
		return e;
	}

	Snapshot parse(List<SourceFile> files) {
		return new Snapshot(library, files);
	}

	/** Applies the splices and refuses the result if it has a syntax error that was not there before. */
	Snapshot apply(Snapshot base, List<Splice> splices) {
		Snapshot after = parse(Splice.apply(base.files, splices));
		for (SourceFile file : after.files) {
			if (syntaxErrors(after, file.path).size() > syntaxErrors(base, file.path).size()) {
				throw new ApiException(422, "SYNTAX", "the edit would not parse", Map.of(),
						Map.of("diagnostics", syntaxErrors(after, file.path)));
			}
		}
		return after;
	}

	Snapshot apply(List<Splice> splices) {
		return apply(before, splices);
	}

	private static List<Object> syntaxErrors(Snapshot snapshot, String path) {
		List<Object> out = new ArrayList<>();
		for (Diagnostic d : snapshot.workspace.diagnostics) {
			if (!d.code().equals("SYNTAX") || !d.file().path.equals(path)) continue;
			int[] position = d.file().position(d.start());
			Map<String, Object> entry = new LinkedHashMap<>();
			entry.put("severity", d.severity());
			entry.put("code", d.code());
			entry.put("message", d.message());
			entry.put("file", path);
			entry.put("line", position[0]);
			entry.put("column", position[1]);
			Advice.Entry advice = Advice.of(d.code());
			entry.put("title", advice.title());
			entry.put("category", advice.category());
			entry.put("reason", advice.reason());
			entry.put("fix", d.fix() != null ? d.fix() : advice.fix());
			out.add(entry);
		}
		return out;
	}

	/** Refuses a change that reaches further than the subtree it was meant for. */
	static void requireUnchanged(Snapshot before, Element oldTarget, Snapshot after, Element newTarget) {
		if (!before.skeleton(oldTarget, true).equals(after.skeleton(newTarget, true))) {
			throw Edits.invalid("the text would change other elements");
		}
	}

	static EditResult result(Snapshot after, String createdId, Map<String, String> idMap) {
		return new EditResult(after.files, after.workspace, createdId, idMap);
	}
}
