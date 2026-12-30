package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;

/** Renames a declared name or short name and every reference written with it. */
final class RenameOp {
	private final EditContext context;

	RenameOp(EditContext context) {
		this.context = context;
	}

	EditResult rename(Map<?, ?> op) {
		return rename(context.target(op, "id"), Edits.requiredString(op, "name"));
	}

	EditResult rename(Element e, String name) {
		String written = new Fragments(e.file.path).name(name);
		if (e.nameStart < 0) {
			// An unnamed redefinition gets its name in front of its specialization part.
			if (e.typingStart < 0) throw Edits.invalid("this element has no place for a name");
			return finish(e, e.name, written, new Splice(e.file.path, e.typingStart, e.typingStart, written + " "));
		}
		return finish(e, e.declaredName, written, new Splice(e.file.path, e.nameStart, e.nameEnd, written));
	}

	/** Changes the existing short name of an element. */
	EditResult shortName(Element e, String name) {
		String written = new Fragments(e.file.path).name(name);
		return finish(e, e.declaredShortName, written,
				new Splice(e.file.path, e.shortNameStart, e.shortNameEnd, written));
	}

	private EditResult finish(Element renamed, String oldName, String written, Splice declaration) {
		Snapshot before = context.before;
		Map<Element, List<Ref>> refs = References.of(before);
		Set<Element> targets = targets(renamed, refs);
		List<Splice> splices = new ArrayList<>(List.of(declaration));
		Set<String> done = new HashSet<>();
		for (Element writer : before.all) {
			for (Ref ref : refs.getOrDefault(writer, List.of())) {
				for (Ref.Segment segment : ref.segments) {
					if (segment.target == null || !targets.contains(segment.target) || !segment.name.equals(oldName)
							|| !done.add(writer.file.path + ':' + segment.start)) continue;
					splices.add(new Splice(writer.file.path, segment.start, segment.end, written));
				}
			}
		}
		Snapshot after = context.apply(splices);
		if (!before.skeleton(null, false).equals(after.skeleton(null, false))) {
			throw Edits.invalid("the new name would change the structure");
		}
		requireFreeName(renamed, after, before);
		Map<Element, Element> pairs = new IdentityHashMap<>();
		References.pair(before.all, after.all, pairs);
		if (!References.broken(before, after, pairs).isEmpty()
				|| after.errors("UNRESOLVED") > before.errors("UNRESOLVED")) {
			throw Edits.refused("NAME_CONFLICT", "the new name would change what a reference means");
		}
		Map<String, String> idMap = References.idMap(pairs, before);
		return EditContext.result(after, null, new LinkedHashMap<>(idMap));
	}

	/** Refuses a name or short name that a sibling of the renamed element already has. */
	private static void requireFreeName(Element renamed, Snapshot after, Snapshot before) {
		Element now = after.all.get(before.ordinal(renamed));
		for (Element sibling : now.owner.children) {
			if (sibling == now) continue;
			for (String own : new String[] { now.declaredName, now.declaredShortName }) {
				if (own != null && (own.equals(sibling.declaredName) || own.equals(sibling.declaredShortName))) {
					throw Edits.refused("NAME_CONFLICT", "'" + own + "' is already used in this namespace");
				}
			}
		}
	}

	/**
	 * The elements a reference may name by the changed name: the element itself and the unnamed
	 * elements that take their name from it; for an alias, the aliased element.
	 */
	private Set<Element> targets(Element renamed, Map<Element, List<Ref>> refs) {
		Set<Element> result = new HashSet<>();
		if (renamed.target != null && !renamed.isImport()) {
			if (renamed.target.target != null) result.add(renamed.target.target);
			return result;
		}
		result.add(renamed);
		boolean grew = true;
		while (grew) {
			grew = false;
			for (Element e : context.before.all) {
				if (e.declaredName != null || result.contains(e)) continue;
				List<Ref> from = !e.redefines.isEmpty() ? e.redefines : e.references;
				if (!from.isEmpty() && result.contains(from.get(0).target)) grew = result.add(e);
			}
		}
		return result;
	}
}
