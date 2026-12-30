package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.library.Library;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.validate.Advice;

/** Performs one edit operation as text splices followed by a fresh parse. */
public final class EditEngine {
	private final Library library;
	private final Map<String, Element> libraryById = new HashMap<>();

	public EditEngine(Library library) {
		this.library = library;
		library.elements().forEach(e -> libraryById.put(e.id, e));
	}

	/** Applies one operation; a refusal says why and what to do instead. */
	public EditResult apply(List<SourceFile> files, Map<?, ?> op) {
		try {
			EditResult result = perform(files, op);
			requireLibrariesUnchanged(files, result.files());
			return result;
		} catch (ApiException e) {
			throw explained(e);
		}
	}

	static ApiException explained(ApiException e) {
		Advice.Refusal advice = Advice.refusal(e.code);
		if (advice == null) return e;
		Map<String, Object> details = new LinkedHashMap<>(e.details);
		details.putIfAbsent("reason", advice.reason());
		details.putIfAbsent("fix", advice.fix());
		return new ApiException(e.status, e.code, e.getMessage(), details, e.extra);
	}

	static ApiException readOnly(String path) {
		return Edits.refused("LIBRARY_READ_ONLY", "'" + path + "' belongs to a used library, which is read-only");
	}

	/** Whatever an operation did, no file of a used library may have been changed, added or removed. */
	private static void requireLibrariesUnchanged(List<SourceFile> before, List<SourceFile> after) {
		Map<String, String> old = libraryTexts(before);
		Map<String, String> now = libraryTexts(after);
		if (old.equals(now)) return;
		Set<String> paths = new LinkedHashSet<>(old.keySet());
		paths.addAll(now.keySet());
		throw readOnly(paths.stream().filter(p -> !Objects.equals(old.get(p), now.get(p))).findFirst().orElseThrow());
	}

	private static Map<String, String> libraryTexts(List<SourceFile> files) {
		Map<String, String> result = new LinkedHashMap<>();
		for (SourceFile file : files) {
			if (file.isUsedLibrary()) result.put(file.path, file.text);
		}
		return result;
	}

	private EditResult perform(List<SourceFile> files, Map<?, ?> op) {
		String type = Edits.requiredString(op, "type");
		return switch (type) {
			case "replaceText" -> replaceText(files, op);
			case "addFile" -> addFile(files, op);
			case "removeFile" -> removeFile(files, op);
			case "create" -> new CreateOp(context(files), op).run();
			case "rename" -> new RenameOp(context(files)).rename(op);
			case "delete" -> new DeleteOp(context(files)).run(op);
			case "move" -> new MoveOp(context(files)).run(op);
			case "copy" -> new CopyOp(context(files)).run(op);
			case "reorder" -> new ReorderOp(context(files)).run(op);
			case "definitionFrom" -> new DefinitionFromOp(context(files)).run(op);
			case "set" -> new SetOp(context(files)).run(op);
			case "setMetadata" -> new MetadataOp(context(files)).set(op);
			case "removeMetadata" -> new MetadataOp(context(files)).remove(op);
			case "replaceBody" -> new SetOp(context(files)).replaceBody(op);
			default -> throw Edits.invalid("unknown edit operation '" + type + "'");
		};
	}

	private EditContext context(List<SourceFile> files) {
		return new EditContext(library, libraryById, files);
	}

	private EditResult reparsed(List<SourceFile> files) {
		return EditContext.result(new Snapshot(library, files), null, null);
	}

	private static int indexOf(List<SourceFile> files, String path) {
		for (int i = 0; i < files.size(); i++) {
			if (files.get(i).path.equals(path)) return i;
		}
		return -1;
	}

	/** The text editor's own change is kept as typed, errors included. */
	private EditResult replaceText(List<SourceFile> files, Map<?, ?> op) {
		String path = Edits.requiredString(op, "file");
		int at = indexOf(files, path);
		if (at < 0) throw Edits.invalid("no file " + path);
		if (!(op.get("text") instanceof String text)) throw Edits.invalid("'text' must be a string");
		if (files.get(at).isUsedLibrary() && !files.get(at).text.equals(text)) throw readOnly(path);
		List<SourceFile> result = new ArrayList<>(files);
		result.set(at, new SourceFile(path, text));
		return reparsed(result);
	}

	private EditResult addFile(List<SourceFile> files, Map<?, ?> op) {
		String path = Edits.requiredString(op, "path");
		if (path.startsWith(SourceFile.LIBRARIES)) throw readOnly(path);
		boolean extension = path.endsWith(".sysml") || path.endsWith(".kerml");
		if (!extension || path.startsWith("/") || path.contains("\\") || path.contains("..") || path.contains(":")) {
			throw Edits.invalid("a file needs a relative .sysml or .kerml path");
		}
		if (indexOf(files, path) >= 0) throw Edits.invalid("the file already exists");
		List<SourceFile> result = new ArrayList<>(files);
		result.add(new SourceFile(path, ""));
		return reparsed(result);
	}

	private EditResult removeFile(List<SourceFile> files, Map<?, ?> op) {
		int at = indexOf(files, Edits.requiredString(op, "path"));
		if (at < 0) throw Edits.invalid("no such file");
		if (files.get(at).isUsedLibrary()) throw readOnly(files.get(at).path);
		List<SourceFile> result = new ArrayList<>(files);
		result.remove(at);
		return reparsed(result);
	}
}
