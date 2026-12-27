package com.adia.sysmlv2.cm;

import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Predicate;

/**
 * Joins a history from elsewhere into the stored one. Nothing stored is ever removed or moved
 * backwards: a branch head only advances, and what cannot advance is kept under another name.
 */
final class HistoryJoin {
	private static final int MAX_NAME = 200;

	/** What became of one branch or tag of the incoming history. */
	record Outcome(String name, String action, String importedName) {
		Map<String, Object> json() {
			Map<String, Object> out = Codec.pairs("name", name, "action", action);
			if (importedName != null) out.put("importedName", importedName);
			return out;
		}
	}

	private final ProjectState state;
	private final Map<String, List<String>> previous = new HashMap<>();

	/** {@code state} is changed in place; {@code commits} are those of both histories. */
	HistoryJoin(ProjectState state, List<Commit> commits) {
		this.state = state;
		commits.forEach(c -> previous.put(c.id(), c.previous()));
	}

	List<Outcome> branches(ProjectState incoming) {
		List<Outcome> outcomes = new ArrayList<>();
		// New branches first, so that a commit they already hold is not imported a second time.
		Set<String> added = new HashSet<>();
		for (ProjectState.Branch branch : incoming.branches.values()) {
			if (state.branches.containsKey(branch.id())) continue;
			outcomes.add(add(branch, branch.id(), "added"));
			added.add(branch.id());
		}
		for (ProjectState.Branch branch : incoming.branches.values()) {
			if (!added.contains(branch.id())) outcomes.add(join(state.branches.get(branch.id()), branch));
		}
		return outcomes;
	}

	private Outcome join(ProjectState.Branch local, ProjectState.Branch theirs) {
		if (theirs.head() == null || descends(local.head(), theirs.head())) return unchanged(theirs.name());
		if (local.head() == null || descends(theirs.head(), local.head())) {
			advance(local, theirs.head());
			return new Outcome(theirs.name(), "fast-forwarded", null);
		}
		if (state.branches.values().stream().anyMatch(b -> descends(b.head(), theirs.head()))) {
			return unchanged(theirs.name());
		}
		// The split side gets an id derived from the branch, so that its later news advances it.
		String id = derived(theirs.id());
		for (ProjectState.Branch kept = state.branches.get(id); kept != null; kept = state.branches.get(id)) {
			if (descends(theirs.head(), kept.head())) {
				advance(kept, theirs.head());
				return new Outcome(theirs.name(), "imported-as", kept.name());
			}
			id = derived(id);
		}
		return add(theirs, id, "imported-as");
	}

	private Outcome add(ProjectState.Branch theirs, String id, String action) {
		String name = free(theirs.name(), n -> state.branches.values().stream().anyMatch(b -> b.name().equals(n)));
		state.branches.put(id, new ProjectState.Branch(id, name, theirs.head(), theirs.created()));
		return name.equals(theirs.name()) && action.equals("added") ? new Outcome(name, action, null)
				: new Outcome(theirs.name(), "imported-as", name);
	}

	private void advance(ProjectState.Branch branch, String head) {
		state.branches.put(branch.id(), new ProjectState.Branch(branch.id(), branch.name(), head, branch.created()));
	}

	/** A tag never moves: one that says something else is kept beside the stored one. */
	List<Outcome> tags(ProjectState incoming) {
		List<Outcome> outcomes = new ArrayList<>();
		for (ProjectState.Tag tag : incoming.tags.values()) {
			String id = tag.id();
			ProjectState.Tag local = state.tags.get(id);
			while (local != null && !local.commit().equals(tag.commit())) {
				id = derived(id);
				local = state.tags.get(id);
			}
			boolean same = local != null || state.tags.values().stream()
					.anyMatch(t -> t.name().equals(tag.name()) && t.commit().equals(tag.commit()));
			if (same) {
				outcomes.add(unchanged(tag.name()));
				continue;
			}
			String name = free(tag.name(), n -> state.tags.values().stream().anyMatch(t -> t.name().equals(n)));
			state.tags.put(id, new ProjectState.Tag(id, name, tag.commit(), tag.created()));
			outcomes.add(name.equals(tag.name()) ? new Outcome(name, "added", null)
					: new Outcome(tag.name(), "imported-as", name));
		}
		return outcomes;
	}

	private static Outcome unchanged(String name) {
		return new Outcome(name, "unchanged", null);
	}

	private static String derived(String id) {
		return UUID.nameUUIDFromBytes(("imported:" + id).getBytes(StandardCharsets.UTF_8)).toString();
	}

	private static String free(String name, Predicate<String> taken) {
		if (!taken.test(name)) return name;
		String stem = name.substring(0, Math.min(name.length(), MAX_NAME - 16));
		String candidate = stem + "-imported";
		for (int i = 2; taken.test(candidate); i++) candidate = stem + "-imported-" + i;
		return candidate;
	}

	/** True if {@code ancestor} is {@code head} or one of its previous commits; false for no head. */
	private boolean descends(String head, String ancestor) {
		if (head == null) return false;
		Deque<String> pending = new ArrayDeque<>(List.of(head));
		Set<String> seen = new HashSet<>();
		while (!pending.isEmpty()) {
			String id = pending.pop();
			if (id.equals(ancestor)) return true;
			if (seen.add(id)) pending.addAll(previous.getOrDefault(id, List.of()));
		}
		return false;
	}
}
