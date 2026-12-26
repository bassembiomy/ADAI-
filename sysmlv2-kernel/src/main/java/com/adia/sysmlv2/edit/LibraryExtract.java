package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.library.Library;
import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ids;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Resolver;
import com.adia.sysmlv2.syntax.Lexer;
import com.adia.sysmlv2.syntax.Token;
import com.adia.sysmlv2.validate.Validator;

/**
 * Takes a package of the model out as a library: a text of its own in which every reference denotes
 * what it denoted in the model. What it needs from the model outside the package is reported as
 * missing; a text that would not mean the same is refused.
 */
public final class LibraryExtract {
	private final Library library;
	private final Snapshot before;
	private final Element source;
	/** The elements of the package, expression bodies included, in document order. */
	private final List<Element> content = new ArrayList<>();
	private final Set<Element> inside = Collections.newSetFromMap(new IdentityHashMap<>());
	private final Map<Element, List<Ref>> refs;
	private final String path;
	/** The files of the used libraries that the text can be read with. */
	private final List<SourceFile> libraries = new ArrayList<>();

	private LibraryExtract(Library library, Snapshot before, Element source) {
		this.library = library;
		this.before = before;
		this.source = source;
		Elements.walk(source, true, e -> {
			content.add(e);
			inside.add(e);
		});
		this.refs = References.of(before);
		this.path = "extract/library." + (source.file.isKerml() ? "kerml" : "sysml");
		for (SourceFile file : before.files) {
			if (file.isUsedLibrary() && !source.name.equals(used(file.path).name())) libraries.add(file);
		}
	}

	/** {@code {name, text, uses, missing}}; a refusal says why and what to do instead. */
	public static Map<String, Object> run(Library library, List<SourceFile> files, String elementId) {
		try {
			Snapshot before = new Snapshot(library, files);
			Element e = before.element(elementId);
			if (e == null) throw Edits.refused("UNKNOWN_ELEMENT", "no element with id " + elementId);
			if (e.inUsedLibrary()) throw EditEngine.readOnly(e.file.path);
			boolean pack = e.metaclass.equals("Package") || e.metaclass.equals("LibraryPackage");
			if (!pack || e.name == null) throw Edits.refused("NOT_A_PACKAGE", "only a named package can become a library");
			if (library.roots().stream().anyMatch(root -> root.index.containsKey(e.name))) {
				throw Edits.refused("NAME_CONFLICT", "the standard library already has a package named '" + e.name + "'");
			}
			return new LibraryExtract(library, before, e).extract();
		} catch (ApiException e) {
			throw EditEngine.explained(e);
		}
	}

	/* ---- what is used ---- */

	private record Used(String name, String version) {
	}

	/** The library of a file at '@libraries/<Name>@<version>/<file>'. */
	private static Used used(String path) {
		String rest = path.substring(SourceFile.LIBRARIES.length());
		int slash = rest.indexOf('/');
		String folder = slash < 0 ? rest : rest.substring(0, slash);
		int at = folder.lastIndexOf('@');
		return at < 0 ? new Used(folder, "") : new Used(folder.substring(0, at), folder.substring(at + 1));
	}

	private boolean outside(Element target) {
		return !target.isLibrary && !target.inUsedLibrary() && !inside.contains(target);
	}

	private List<Object> missing() {
		Map<List<Object>, Object> result = new LinkedHashMap<>();
		for (Element writer : content) {
			for (Ref ref : refs.getOrDefault(writer, List.of())) {
				for (List<Ref.Segment> step : References.steps(ref)) {
					Element target = References.denoted(step);
					if (target == null || !outside(target)) continue;
					String by = describe(writer);
					String name = target.name != null ? target.name : ref.text;
					result.putIfAbsent(List.of(target, by), entry(name, target.qualifiedName, by));
					// What follows in a chain is reached through the element that is missing.
					break;
				}
			}
		}
		return new ArrayList<>(result.values());
	}

	private static Map<String, Object> entry(String name, String qualifiedName, String usedBy) {
		Map<String, Object> out = new LinkedHashMap<>();
		out.put("name", name);
		out.put("qualifiedName", qualifiedName != null ? qualifiedName : name);
		out.put("usedBy", usedBy);
		return out;
	}

	private static String describe(Element writer) {
		Element named = writer;
		while (named.qualifiedName == null && named.owner != null) named = named.owner;
		return named.qualifiedName != null ? named.qualifiedName : writer.file.path;
	}

	/* ---- the text ---- */

	/** The package as a library package of its own, without the indentation it had. */
	private String body() {
		String text = source.file.text.substring(source.start, source.end);
		int hash = -1;
		int word = -1;
		for (Token token : Lexer.lex(text)) {
			if (token.is("#") && hash < 0) hash = token.start();
			if (token.is("package")) {
				word = token.start();
				break;
			}
		}
		if (word < 0) throw Edits.refused("LIBRARY_INCOMPLETE", "the package cannot be read");
		String result = "library " + text.substring(hash < 0 ? word : hash);
		if (source.bodyStart < 0) result = result.substring(0, result.lastIndexOf(';')).stripTrailing() + " {\n}";
		String indent = Layout.indentAt(source.file.text, source.start);
		if (!indent.isEmpty()) result = result.replace("\n" + indent, "\n");
		return result + "\n";
	}

	/** The imports of the enclosing namespaces that reach into a library, outermost first. */
	private List<String> enclosingImports() {
		List<Element> owners = new ArrayList<>();
		for (Element up = source.owner; up != null; up = up.owner) owners.add(0, up);
		Set<String> result = new LinkedHashSet<>();
		for (Element owner : owners) {
			for (Element imp : owner.children) {
				if (!imp.metaclass.endsWith("Import") || imp.target == null) continue;
				Element target = imp.target.target;
				if (target == null || !target.isLibrary && !target.inUsedLibrary()) continue;
				String written = written(imp);
				if (written == null) continue;
				StringBuilder line = new StringBuilder(imp.visibility).append(" import ");
				if (imp.importAll) line.append("all ");
				line.append(written);
				if (imp.importNamespace) line.append("::*");
				if (imp.importRecursive) line.append("::**");
				for (Expr filter : imp.extraExpressions) {
					line.append('[').append(imp.file.text, filter.start, filter.end).append(']');
				}
				result.add(line.append(';').toString());
			}
		}
		return new ArrayList<>(result);
	}

	/** The imported name as it can be read from anywhere. */
	private String written(Element imp) {
		Element first = imp.target.segments.get(0).target;
		boolean fromRoot = first != null && (first.isLibrary || first.inUsedLibrary()) && first.owner != null
				&& first.owner.owner == null;
		if (fromRoot) return imp.target.text;
		Fragments names = new Fragments(path);
		List<String> segments = new ArrayList<>();
		for (Element e = imp.target.target; e != null && e.owner != null; e = e.owner) {
			if (e.name == null) return null;
			segments.add(0, names.name(e.name));
		}
		return String.join("::", segments);
	}

	/**
	 * A step that denotes something else than in the model: the {@code step} of the {@code ref} of the
	 * element of the content with this number. A redefinition follows from the types and generals of its
	 * owner, so it is rewritten only when those are right.
	 */
	private record Differing(int element, int ref, int step, boolean follows, Element writer,
			List<Ref.Segment> segments, Element wanted) {
		List<Integer> place() {
			return List.of(element, ref, step);
		}
	}

	/** One reading of the text: with its imports, compared with the model. */
	private final class Reading {
		final String text;
		final int importsLength;
		final Snapshot snapshot;
		final Element root;
		final Map<Element, Element> pairs = new IdentityHashMap<>();
		/** The steps written as names that differ. */
		final List<Differing> broken = new ArrayList<>();
		/** Steps that differ, members selected from another step included, which follow from it. */
		int differences;

		Reading(String body, List<String> imports) {
			Element plain = root(read(body));
			int at = plain.bodyStart;
			StringBuilder block = new StringBuilder();
			imports.forEach(line -> block.append("\n\t").append(line));
			// A body on one line continues on a line of its own after the imports.
			if (!imports.isEmpty() && !body.substring(at).startsWith("\n") && !body.substring(at).startsWith("\r")) {
				block.append('\n');
			}
			this.importsLength = block.length();
			this.text = body.substring(0, at) + block + body.substring(at);
			this.snapshot = read(text);
			this.root = root(snapshot);
			pair();
			compare();
		}

		private void pair() {
			List<Element> now = new ArrayList<>();
			Set<Element> added = Collections.newSetFromMap(new IdentityHashMap<>());
			for (Element child : root.children) {
				if (child.start >= root.bodyStart && child.start < root.bodyStart + importsLength) {
					Elements.walk(child, true, added::add);
				}
			}
			Elements.walk(root, true, e -> {
				if (!added.contains(e)) now.add(e);
			});
			if (now.size() != content.size()) throw unreadable();
			for (int i = 0; i < now.size(); i++) {
				if (i > 0 && !now.get(i).metaclass.equals(content.get(i).metaclass)) throw unreadable();
				pairs.put(content.get(i), now.get(i));
			}
		}

		private void compare() {
			Map<Element, List<Ref>> now = References.of(snapshot);
			Set<Ref> members = members();
			Map<String, Map<Element, Element>> used = new HashMap<>();
			for (int number = 0; number < content.size(); number++) {
				Element writer = content.get(number);
				List<Ref> was = refs.getOrDefault(writer, List.of());
				List<Ref> is = now.getOrDefault(pairs.get(writer), List.of());
				if (writer == source) {
					is = is.stream().filter(r -> r.start() < root.bodyStart || r.start() >= root.bodyStart + importsLength)
							.toList();
				}
				if (was.size() != is.size()) throw unreadable();
				for (int i = 0; i < was.size(); i++) {
					List<List<Ref.Segment>> a = References.steps(was.get(i));
					List<List<Ref.Segment>> b = References.steps(is.get(i));
					if (a.size() != b.size()) throw unreadable();
					for (int s = 0; s < a.size(); s++) {
						Element target = References.denoted(a.get(s));
						if (target == null) continue;
						if (outside(target)) break;
						Element wanted = target.isLibrary ? target
								: inside.contains(target) ? pairs.get(target) : same(target, used);
						if (References.denoted(b.get(s)) != wanted) {
							differences++;
							// A plain name after '.' is looked up in what stands before it.
							if (!members.contains(is.get(i)) && (s == 0 || b.get(s).size() > 1)) {
								Element written = pairs.get(writer);
								broken.add(new Differing(number, i, s, written.redefines.contains(is.get(i)),
										written,
										b.get(s), wanted));
							}
							break;
						}
					}
				}
			}
		}

		/** References to a member of what another expression gives, which are not written as names. */
		private Set<Ref> members() {
			Set<Ref> result = Collections.newSetFromMap(new IdentityHashMap<>());
			for (Element e : snapshot.all) {
				Elements.forEachExpression(e, x -> members(x, result));
			}
			return result;
		}

		private void members(Expr x, Set<Ref> into) {
			if (x.kind == Expr.Kind.CHAIN || x.kind == Expr.Kind.ARROW && ".".equals(x.op)) into.add(x.ref);
			if (x.argRefs != null) x.argRefs.stream().filter(r -> r != null).forEach(into::add);
			x.args.forEach(arg -> members(arg, into));
		}

		/** The element of a used library in this reading that a library element of the model is. */
		private Element same(Element target, Map<String, Map<Element, Element>> known) {
			return known.computeIfAbsent(target.file.path, file -> {
				Map<Element, Element> result = new IdentityHashMap<>();
				List<Element> old = before.all.stream().filter(e -> e.file.path.equals(file)).toList();
				List<Element> now = snapshot.all.stream().filter(e -> e.file.path.equals(file)).toList();
				for (int i = 0; i < Math.min(old.size(), now.size()); i++) result.put(old.get(i), now.get(i));
				return result;
			}).get(target);
		}
	}

	private Snapshot read(String text) {
		List<SourceFile> files = new ArrayList<>(List.of(new SourceFile(path, text)));
		files.addAll(libraries);
		return new Snapshot(library, files);
	}

	private Element root(Snapshot snapshot) {
		return snapshot.root(path).children.stream().filter(c -> c.metaclass.equals("LibraryPackage")).findFirst()
				.orElseThrow(this::unreadable);
	}

	private ApiException unreadable() {
		return Edits.refused("LIBRARY_INCOMPLETE", "the text of '" + source.name + "' does not read the same on its own");
	}

	/**
	 * Rewrites what a reading takes differently, each name at most three times: shortest name, full name,
	 * then from the root.
	 */
	private Reading rewrite(String body, List<String> imports) {
		Reading reading = new Reading(body, imports);
		Map<List<Integer>, Integer> tries = new HashMap<>();
		while (!reading.broken.isEmpty()) {
			List<Differing> open = reading.broken.stream()
					.filter(b -> b.wanted() != null && tries.getOrDefault(b.place(), 0) < 3).toList();
			List<Differing> first = open.stream().filter(b -> !b.follows()).toList();
			Map<Integer, Splice> splices = new LinkedHashMap<>();
			for (Differing b : first.isEmpty() ? open : first) {
				int qualification = tries.merge(b.place(), 1, Integer::sum) - 1;
				Splice splice = splice(reading, b, qualification);
				if (splice != null) splices.putIfAbsent(splice.start(), splice);
			}
			if (open.isEmpty()) break;
			String text = Splice.apply(reading.snapshot.files, new ArrayList<>(splices.values())).get(0).text;
			// The imports are put in again, so take them out of the rewritten text.
			int at = root(read(text)).bodyStart;
			reading = new Reading(text.substring(0, at) + text.substring(at + reading.importsLength), imports);
		}
		return reading;
	}

	private Splice splice(Reading reading, Differing differing, int qualification) {
		String text;
		try {
			text = Targets.write(reading.snapshot.workspace.resolver, differing.wanted(),
					Resolver.referenceScope(differing.writer()), path, Math.min(qualification, 1));
		} catch (ApiException e) {
			return null;
		}
		List<Ref.Segment> step = differing.segments();
		int start = step.get(0).start;
		// A name written from the root, '$::', is replaced together with its mark.
		int mark = start - 1;
		while (mark >= 0 && (reading.text.charAt(mark) == ':' || reading.text.charAt(mark) == ' ')) mark--;
		if (mark >= 0 && reading.text.charAt(mark) == '$') start = mark;
		return new Splice(path, start, step.get(step.size() - 1).end, qualification == 2 ? "$::" + text : text);
	}

	/** The body without the imports, after the rewriting of a reading. */
	private String bodyOf(Reading reading) {
		int at = reading.root.bodyStart;
		return reading.text.substring(0, at) + reading.text.substring(at + reading.importsLength);
	}

	/* ---- the result ---- */

	private Map<String, Object> extract() {
		List<Object> missing = missing();
		List<String> imports = enclosingImports();
		Reading reading = rewrite(body(), imports);
		String body = bodyOf(reading);
		// Only the imports without which something would be read differently are kept.
		for (int i = imports.size() - 1; i >= 0; i--) {
			List<String> fewer = new ArrayList<>(imports);
			fewer.remove(i);
			Reading without = new Reading(body, fewer);
			if (without.differences <= reading.differences && errors(without.snapshot) <= errors(reading.snapshot)) {
				imports = fewer;
				reading = without;
			}
		}
		Map<String, Used> uses = usedBy(reading);
		if (missing.isEmpty()) requireSameMeaning(reading, uses);
		Map<String, Object> out = new LinkedHashMap<>();
		out.put("name", source.name);
		out.put("text", reading.text);
		out.put("uses", uses.values().stream().map(u -> {
			Map<String, Object> entry = new LinkedHashMap<>();
			entry.put("name", u.name());
			entry.put("version", u.version());
			return entry;
		}).toList());
		out.put("missing", missing);
		return out;
	}

	private static long errors(Snapshot snapshot) {
		return snapshot.workspace.diagnostics.stream().filter(d -> d.severity().equals("error")).count();
	}

	/** The used libraries that the text itself names something of. */
	private Map<String, Used> usedBy(Reading reading) {
		Map<String, Used> result = new TreeMap<>();
		Map<Element, List<Ref>> now = References.of(reading.snapshot);
		Elements.walk(reading.root, true, e -> collect(now.getOrDefault(e, List.of()), result));
		return result;
	}

	private static void collect(List<Ref> refs, Map<String, Used> into) {
		for (Ref ref : refs) {
			for (Ref.Segment segment : ref.segments) {
				if (segment.target == null || !segment.target.inUsedLibrary()) continue;
				Used used = used(segment.target.file.path);
				into.putIfAbsent(used.name(), used);
			}
		}
	}

	/**
	 * The text, read with the libraries it uses and those they use, means what the package means: every
	 * reference denotes the same and there is no error that the model did not have.
	 */
	private void requireSameMeaning(Reading reading, Map<String, Used> uses) {
		if (reading.differences > 0) throw unreadable();
		Map<String, Used> needed = new LinkedHashMap<>(uses);
		Map<Element, List<Ref>> now = References.of(reading.snapshot);
		int known = -1;
		while (known != needed.size()) {
			known = needed.size();
			Set<String> names = new LinkedHashSet<>(needed.keySet());
			for (Element e : reading.snapshot.all) {
				if (e.inUsedLibrary() && names.contains(used(e.file.path).name())) {
					collect(now.getOrDefault(e, List.of()), needed);
				}
			}
		}
		List<SourceFile> files = new ArrayList<>(List.of(new SourceFile(path, reading.text)));
		libraries.stream().filter(f -> needed.containsKey(used(f.path).name())).forEach(files::add);
		Snapshot alone = new Snapshot(library, files);
		Validator.validate(alone.workspace);
		Validator.validate(before.workspace);
		Map<String, Integer> had = new HashMap<>();
		for (Diagnostic d : before.workspace.diagnostics) {
			boolean own = d.file() == source.file && d.start() >= source.start && d.start() <= source.end;
			if (d.severity().equals("error") && (own || d.file().isUsedLibrary())) had.merge(d.code(), 1, Integer::sum);
		}
		List<String> added = new ArrayList<>();
		for (Diagnostic d : alone.workspace.diagnostics) {
			if (d.severity().equals("error") && had.merge(d.code(), -1, Integer::sum) < 0) added.add(d.message());
		}
		if (!added.isEmpty()) {
			throw Edits.refused("LIBRARY_INCOMPLETE", "on its own '" + Ids.quote(source.name) + "' has errors: "
					+ String.join("; ", added.stream().limit(5).toList()));
		}
	}
}
