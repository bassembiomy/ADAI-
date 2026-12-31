package com.adia.sysmlv2.resolve;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

import com.adia.sysmlv2.library.Library;
import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.Ids;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.syntax.Parsers;

/** A parsed and linked set of user files over the shared library. */
public final class Workspace {
	public final List<Element> roots = new ArrayList<>();
	/** All user elements except the per-file root namespaces, in document order. */
	public final List<Element> elements = new ArrayList<>();
	public final List<Diagnostic> diagnostics = new ArrayList<>();
	public final Resolver resolver;
	public final Library library;

	private final Map<Class<?>, Object> derived = new HashMap<>();

	/** An index computed from this workspace, built once and shared by everything that evaluates it. */
	public <T> T derived(Class<T> type, Function<Workspace, T> build) {
		return type.cast(derived.computeIfAbsent(type, k -> build.apply(this)));
	}

	/** Drops what was computed from the workspace, after its elements were changed and put back. */
	public void forgetDerived() {
		derived.clear();
	}

	public Workspace(Library library, List<SourceFile> files) {
		this.library = library;
		for (SourceFile file : files) roots.add(Parsers.parse(file, false, diagnostics));
		List<Element> visible = new ArrayList<>(roots);
		visible.addAll(library.roots());
		resolver = new Resolver(visible);
		Linker linker = new Linker(resolver, diagnostics);
		roots.forEach(linker::link);
		Ids.assignFiles(roots);
		for (Element root : roots) {
			for (Element child : root.children) Elements.walk(child, false, elements::add);
		}
		resolver.linked(elements);
	}
}
