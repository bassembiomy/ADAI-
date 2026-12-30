package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Refs;

/** The written references of a snapshot and the comparison of what they denote before and after. */
final class References {
	private References() {
	}

	static Map<Element, List<Ref>> of(Snapshot snapshot) {
		Map<Element, List<Ref>> result = new IdentityHashMap<>();
		for (Element root : snapshot.workspace.roots) {
			Refs.forEach(root, (e, ref) -> result.computeIfAbsent(e, k -> new ArrayList<>()).add(ref));
		}
		return result;
	}

	/** A chain step that no longer denotes what it did, with the element it should name. */
	record Broken(Element writer, List<Ref.Segment> step, Element wanted) {
	}

	/** The steps of a feature chain; each is a possibly qualified name. */
	static List<List<Ref.Segment>> steps(Ref ref) {
		List<List<Ref.Segment>> result = new ArrayList<>(1);
		int from = 0;
		for (int i = 1; i <= ref.segments.size(); i++) {
			if (i == ref.segments.size() || ref.segments.get(i).chained) {
				result.add(ref.segments.subList(from, i));
				from = i;
			}
		}
		return result;
	}

	static Element denoted(List<Ref.Segment> step) {
		return step.get(step.size() - 1).target;
	}

	/**
	 * Compares what the references of corresponding elements denote, however they are qualified. A
	 * library target is the same object in both snapshots; a user target corresponds through
	 * {@code pairs}.
	 */
	static List<Broken> broken(Snapshot before, Snapshot after, Map<Element, Element> pairs) {
		return broken(before, after, pairs, null);
	}

	/** As above, where {@code typed} had no type before and the type it has now is meant to be new. */
	static List<Broken> broken(Snapshot before, Snapshot after, Map<Element, Element> pairs, Element typed) {
		Map<Element, List<Ref>> old = of(before);
		Map<Element, List<Ref>> now = of(after);
		List<Broken> result = new ArrayList<>();
		for (Element writer : before.all) {
			List<Ref> was = old.getOrDefault(writer, List.of());
			Element counterpart = pairs.get(writer);
			List<Ref> is = now.getOrDefault(counterpart, List.of());
			if (counterpart != null && counterpart == typed) {
				is = is.stream().filter(r -> !typed.types.contains(r)).toList();
			}
			if (was.size() != is.size()) throw Edits.refused("NAME_CONFLICT", "the change would alter references");
			for (int i = 0; i < was.size(); i++) {
				List<List<Ref.Segment>> a = steps(was.get(i));
				List<List<Ref.Segment>> b = steps(is.get(i));
				if (a.size() != b.size()) throw Edits.refused("NAME_CONFLICT", "the change would alter references");
				for (int s = 0; s < a.size(); s++) {
					Element target = denoted(a.get(s));
					if (target == null) continue;
					Element wanted = target.isLibrary ? target : pairs.get(target);
					if (denoted(b.get(s)) != wanted) {
						result.add(new Broken(counterpart, b.get(s), wanted));
						break;
					}
				}
			}
		}
		return result;
	}

	/** Pairs two element lists position by position. */
	static void pair(List<Element> before, List<Element> after, Map<Element, Element> into) {
		if (before.size() != after.size()) throw Edits.invalid("the text would change other elements");
		for (int i = 0; i < before.size(); i++) into.put(before.get(i), after.get(i));
	}

	static Map<String, String> idMap(Map<Element, Element> pairs, Snapshot before) {
		Map<String, String> result = new LinkedHashMap<>();
		for (Element e : before.workspace.elements) {
			Element other = pairs.get(e);
			if (other != null && e.id != null && !e.id.equals(other.id)) result.put(e.id, other.id);
		}
		return result;
	}
}
