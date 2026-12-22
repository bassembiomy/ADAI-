package com.adia.sysmlv2.library;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.stream.Stream;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.Ids;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Linker;
import com.adia.sysmlv2.resolve.Resolver;
import com.adia.sysmlv2.syntax.Parsers;

/** The standard libraries, parsed and linked once; read-only afterwards. */
public final class Library {
	private final List<Element> roots = new ArrayList<>();
	private final List<Diagnostic> diagnostics = new ArrayList<>();
	private final List<Element> elements = new ArrayList<>();
	private int files;

	public static Library load(List<Path> directories) {
		Library library = new Library();
		for (Path directory : directories) library.parseDirectory(directory);
		library.link();
		return library;
	}

	private void parseDirectory(Path directory) {
		if (!Files.isDirectory(directory)) throw new IllegalArgumentException("Not a library folder: " + directory);
		try (Stream<Path> paths = Files.walk(directory)) {
			paths.filter(Library::isModel).sorted().forEach(path -> parse(directory, path));
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
	}

	private static boolean isModel(Path path) {
		String name = path.toString();
		return name.endsWith(".sysml") || name.endsWith(".kerml");
	}

	private void parse(Path directory, Path path) {
		try {
			String text = Files.readString(path, StandardCharsets.UTF_8);
			String name = directory.relativize(path).toString().replace('\\', '/');
			roots.add(Parsers.parse(new SourceFile(name, text), true, diagnostics));
			files++;
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
	}

	private void link() {
		Linker linker = new Linker(new Resolver(roots), diagnostics);
		roots.forEach(linker::link);
		for (Element root : roots) {
			Elements.walk(root, true, Library::seal);
			Ids.assign(root);
			for (Element child : root.children) Elements.walk(child, false, elements::add);
		}
	}

	private static void seal(Element e) {
		Stream.of(e.types, e.specializes, e.redefines, e.references, e.chains, e.otherRefs)
				.forEach(refs -> refs.forEach(Library::seal));
		e.ends.forEach(end -> seal(end.ref));
		seal(e.target);
	}

	private static void seal(Ref ref) {
		if (ref != null) ref.resolved = true;
	}

	public List<Element> roots() {
		return Collections.unmodifiableList(roots);
	}

	/** Every named or unnamed library element, in file order. */
	public List<Element> elements() {
		return Collections.unmodifiableList(elements);
	}

	public List<Diagnostic> diagnostics() {
		return Collections.unmodifiableList(diagnostics);
	}

	public int fileCount() {
		return files;
	}
}
