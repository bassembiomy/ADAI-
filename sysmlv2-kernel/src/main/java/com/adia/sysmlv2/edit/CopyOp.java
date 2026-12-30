package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Resolver;

/** Writes an element a second time, beside itself or into another owner, with a free name of its own. */
final class CopyOp {
	private static final String FIX = "Copy what it refers to along with it, or paste it where those names are known.";

	private final EditContext context;

	CopyOp(EditContext context) {
		this.context = context;
	}

	EditResult run(Map<?, ?> op) {
		Element e = context.element(op, "id");
		if (e.inUsedLibrary()) throw EditEngine.readOnly(e.file.path);
		Element owner = context.target(op, "ownerId");
		Element after = op.get("after") == null ? null : context.target(op, "after");
		if (after != null && after.owner != owner) throw Edits.invalid("'after' is not a member of the new owner");
		Placement.requireParsed(context.before, e, owner);
		for (Element up = owner; up != null; up = up.owner) {
			if (up == e) throw cannot("an element cannot be copied into itself");
		}
		if ("effect".equals(e.role) || "payload".equals(e.role)) {
			throw cannot("this is written as a part of its owner; copy the owner instead");
		}
		if (after == null && owner == e.owner) after = e;

		String member = renamed(e, owner);
		Layout.Insertion insertion = after != null ? Placement.behind(after, member)
				: Layout.into(owner, member, false);
		Snapshot now;
		try {
			now = context.apply(List.of(insertion.splice()));
		} catch (ApiException refusal) {
			throw cannot("it cannot be written in that place");
		}
		Element made = find(now, e, insertion);
		requireUnchanged(now, e, made);
		for (int qualification = 0; qualification <= 1; qualification++) {
			List<Splice> splices = broken(now, e, made, qualification);
			if (splices.isEmpty()) {
				Placement.requireNoNewError(context.before, now, "NAME_CONFLICT");
				return EditContext.result(now, made.id, null);
			}
			int position = now.ordinal(made);
			now = context.apply(now, splices);
			made = now.all.get(position);
		}
		throw cannot("a name in it would mean something else there");
	}

	private static ApiException cannot(String reason) {
		return Placement.refused("NAME_CONFLICT", "the element cannot be copied there",
				"A copy has to mean the same as the original: " + reason + ".", FIX);
	}

	/** The element's text with a free name and without its short name, which has to stay the only one. */
	private String renamed(Element e, Element owner) {
		StringBuilder text = new StringBuilder(e.file.text.substring(e.start, e.end));
		if (e.declaredName != null && e.nameStart >= 0) {
			String name = e.declaredName;
			if (owner.index != null && owner.index.containsKey(name)) {
				int number = 2;
				while (owner.index.containsKey(name + number)) number++;
				name = name + number;
			}
			text.replace(e.nameStart - e.start, e.nameEnd - e.start, new Fragments(e.file.path).name(name));
		}
		if (e.shortNameStart >= 0) {
			int open = e.file.text.lastIndexOf('<', e.shortNameStart);
			int close = e.file.text.indexOf('>', e.shortNameEnd) + 1;
			if (close < e.end && e.file.text.charAt(close) == ' ') close++;
			// The short name stands before the name, so it is cut after the name has been exchanged.
			text.delete(open - e.start, close - e.start);
		}
		String indent = Layout.indentAt(e.file.text, e.start);
		return text.toString().replace("\n" + indent, "\n").replace("\r\n", "\n");
	}

	private Element find(Snapshot now, Element e, Layout.Insertion insertion) {
		String file = insertion.splice().file();
		return now.all.stream()
				.filter(x -> x.file.path.equals(file) && x.start >= insertion.memberStart()
						&& x.metaclass.equals(e.metaclass))
				.findFirst().orElseThrow(() -> cannot("it means something else in that place"));
	}

	private void requireUnchanged(Snapshot now, Element e, Element made) {
		List<Element> a = Placement.subtree(e);
		List<Element> b = Placement.subtree(made);
		if (a.size() != b.size() || !context.before.skeleton(null, true).equals(now.skeleton(made, true))) {
			throw cannot("the text would change other elements");
		}
	}

	/** The splices that make the references of the copy denote what those of the original denote. */
	private List<Splice> broken(Snapshot now, Element original, Element made, int qualification) {
		Map<Element, Element> inside = new java.util.IdentityHashMap<>();
		List<Element> a = Placement.subtree(original);
		List<Element> b = Placement.subtree(made);
		References.pair(a, b, inside);
		Map<Element, Element> outside = new java.util.IdentityHashMap<>();
		References.pair(context.before.all, now.all.stream().filter(x -> !b.contains(x)).toList(), outside);
		Map<Element, List<Ref>> old = References.of(context.before);
		Map<Element, List<Ref>> current = References.of(now);
		List<Splice> splices = new ArrayList<>();
		for (Element writer : a) {
			List<Ref> was = old.getOrDefault(writer, List.of());
			Element copy = inside.get(writer);
			List<Ref> is = current.getOrDefault(copy, List.of());
			if (was.size() != is.size()) throw cannot("its references would change");
			for (int i = 0; i < was.size(); i++) {
				List<List<Ref.Segment>> steps = References.steps(was.get(i));
				List<List<Ref.Segment>> written = References.steps(is.get(i));
				if (steps.size() != written.size()) throw cannot("its references would change");
				for (int s = 0; s < steps.size(); s++) {
					Element target = References.denoted(steps.get(s));
					if (target == null) continue;
					requireCarried(target, original, made);
					Element wanted = target.isLibrary ? target : inside.getOrDefault(target, outside.get(target));
					if (References.denoted(written.get(s)) == wanted) continue;
					if (wanted == null) throw cannot("something it refers to is not there");
					List<Ref.Segment> step = written.get(s);
					splices.add(new Splice(copy.file.path, step.get(0).start, step.get(step.size() - 1).end, Targets
							.write(now.workspace.resolver, wanted, Resolver.referenceScope(copy), copy.file.path,
									qualification)));
					break;
				}
			}
		}
		return splices;
	}

	/** A feature of another definition or usage is not there to be named from outside of it. */
	private void requireCarried(Element target, Element original, Element made) {
		Element holder = target.owner;
		if (target.isLibrary || !target.isFeature() || holder == null || holder.owner == null
				|| !holder.isDefinition() && !holder.isFeature()) {
			return;
		}
		for (Element up = target; up != null; up = up.owner) {
			if (up == original) return;
		}
		if (holder != original.owner) return;
		for (Element up = made.owner; up != null; up = up.owner) {
			if (holder.id.equals(up.id)) return;
		}
		throw cannot("'" + target.name + "' belongs to '" + holder.name + "' and is not part of the new owner");
	}
}
