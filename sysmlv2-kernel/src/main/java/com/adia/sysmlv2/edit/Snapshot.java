package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.library.Library;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Workspace;

/** One parsed and linked state of the files, with the lookups edits need. */
final class Snapshot {
	final List<SourceFile> files;
	final Workspace workspace;
	/** All user elements, expression bodies included, in document order. */
	final List<Element> all = new ArrayList<>();
	private final Map<Element, Integer> ordinals = new IdentityHashMap<>();
	private final Map<String, Element> byId = new HashMap<>();

	Snapshot(Library library, List<SourceFile> files) {
		this.files = files;
		this.workspace = new Workspace(library, files);
		for (Element root : workspace.roots) {
			for (Element child : root.children) Elements.walk(child, true, all::add);
		}
		for (int i = 0; i < all.size(); i++) ordinals.put(all.get(i), i);
		for (Element e : workspace.elements) byId.put(e.id, e);
	}

	Element element(String id) {
		return byId.get(id);
	}

	int ordinal(Element e) {
		return ordinals.getOrDefault(e, -1);
	}

	SourceFile file(String path) {
		return files.stream().filter(f -> f.path.equals(path)).findFirst().orElse(null);
	}

	Element root(String path) {
		return workspace.roots.stream().filter(r -> r.file.path.equals(path)).findFirst().orElse(null);
	}

	long errors(String code) {
		return workspace.diagnostics.stream().filter(d -> d.code().equals(code)).count();
	}

	/**
	 * The elements of the trees as a list of depth, metaclass and name, leaving out the subtree of
	 * {@code skip}.
	 */
	List<String> skeleton(Element skip, boolean names) {
		List<String> out = new ArrayList<>();
		for (Element root : workspace.roots) skeleton(root, 0, skip, names, out);
		return out;
	}

	private static void skeleton(Element e, int depth, Element skip, boolean names, List<String> out) {
		if (e == skip) return;
		out.add(depth + " " + e.metaclass + (names && e.declaredName != null ? " " + e.declaredName : ""));
		for (Element child : e.children) skeleton(child, depth + 1, skip, names, out);
	}
}
