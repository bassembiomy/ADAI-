package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Resolver;

/** Moves an element's text into another owner and rewrites the references the move breaks. */
final class MoveOp {
	private final EditContext context;

	MoveOp(EditContext context) {
		this.context = context;
	}

	EditResult run(Map<?, ?> op) {
		Snapshot before = context.before;
		Element e = context.target(op, "id");
		Element owner = op.get("ownerId") == null ? null : context.target(op, "ownerId");
		for (Element up = owner; up != null; up = up.owner) {
			if (up == e) throw Edits.invalid("an element cannot be moved into itself");
		}
		if (owner == e.owner || owner == null && e.owner.owner == null) {
			return EditContext.result(before, null, Map.of());
		}
		String source = e.file.text;
		String indent = Layout.indentAt(source, e.start);
		String member = source.substring(e.start, e.end).replace("\n" + indent, "\n");
		Splice removal = Layout.removal(e);
		Layout.Insertion insertion = owner != null ? Layout.into(owner, member, false) : append(op, e, member);
		Snapshot after = context.apply(List.of(removal, insertion.splice()));
		int start = insertion.memberStart();
		boolean removedBefore = removal.file().equals(insertion.splice().file())
				&& removal.start() < insertion.splice().start();
		if (removedBefore) start -= removal.end() - removal.start();
		Element moved = find(after, insertion.splice().file(), start, e.metaclass);
		if (!before.skeleton(e, true).equals(after.skeleton(moved, true))) {
			throw Edits.invalid("the element cannot be moved without changing others");
		}
		return retarget(before, after, e, moved);
	}

	private Layout.Insertion append(Map<?, ?> op, Element e, String member) {
		String path = Edits.optionalString(op, "file");
		if (path == null) path = e.file.path;
		if (path.startsWith(SourceFile.LIBRARIES)) throw EditEngine.readOnly(path);
		SourceFile file = context.before.file(path);
		if (file == null) throw Edits.invalid("no file " + path);
		return Layout.append(path, file.text, member);
	}

	private static Element find(Snapshot snapshot, String file, int start, String metaclass) {
		return snapshot.all.stream()
				.filter(x -> x.file.path.equals(file) && x.start >= start && x.metaclass.equals(metaclass)).findFirst()
				.orElseThrow(() -> Edits.invalid("the element cannot be moved there"));
	}

	private static Map<Element, Element> pairs(Snapshot before, Snapshot after, Element old, Element moved) {
		Set<Element> oldTree = Collections.newSetFromMap(new IdentityHashMap<>());
		Set<Element> newTree = Collections.newSetFromMap(new IdentityHashMap<>());
		List<Element> oldOrder = new ArrayList<>();
		List<Element> newOrder = new ArrayList<>();
		Elements.walk(old, true, x -> {
			oldTree.add(x);
			oldOrder.add(x);
		});
		Elements.walk(moved, true, x -> {
			newTree.add(x);
			newOrder.add(x);
		});
		Map<Element, Element> result = new IdentityHashMap<>();
		References.pair(oldOrder, newOrder, result);
		References.pair(before.all.stream().filter(x -> !oldTree.contains(x)).toList(),
				after.all.stream().filter(x -> !newTree.contains(x)).toList(), result);
		return result;
	}

	private EditResult retarget(Snapshot before, Snapshot moved, Element old, Element movedElement) {
		Snapshot current = moved;
		Element root = movedElement;
		for (int qualification = 0; qualification <= 2; qualification++) {
			Map<Element, Element> pairs = pairs(before, current, old, root);
			List<References.Broken> broken = References.broken(before, current, pairs);
			if (broken.isEmpty()) {
				if (current.errors("UNRESOLVED") > before.errors("UNRESOLVED")) break;
				return EditContext.result(current, null, References.idMap(pairs, before));
			}
			if (qualification == 2) break;
			List<Splice> splices = new ArrayList<>();
			for (References.Broken b : broken) splices.add(rewrite(current, b, Math.min(qualification, 1)));
			int position = current.ordinal(root);
			current = context.apply(current, splices);
			root = current.all.get(position);
		}
		throw Edits.refused("NAME_CONFLICT", "a reference cannot be kept after the move");
	}

	private static Splice rewrite(Snapshot snapshot, References.Broken broken, int qualification) {
		if (broken.wanted() == null) throw Edits.refused("NAME_CONFLICT", "a reference cannot be kept after the move");
		Element writer = broken.writer();
		String file = writer.file.path;
		String text = Targets.write(snapshot.workspace.resolver, broken.wanted(), Resolver.referenceScope(writer), file,
				qualification);
		List<Ref.Segment> step = broken.step();
		return new Splice(file, step.get(0).start, step.get(step.size() - 1).end, text);
	}
}
