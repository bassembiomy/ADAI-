package com.adia.sysmlv2.cm;

import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;

import com.adia.sysmlv2.model.SourceFile;

/** Projects, branches, tags, commits and merges, each operation alone on its project. */
public final class Repository {
	private static final int MAX_NAME = 200;

	/** Either the merge (or already containing) commit, or the conflicts that prevent it. */
	public record MergeOutcome(Commit commit, List<Merge.Conflict> conflicts) {
	}

	public final Store store;

	public Repository(Store store) {
		this.store = store;
	}

	private static String newId() {
		return UUID.randomUUID().toString();
	}

	private static String now() {
		return Instant.now().toString();
	}

	private static String name(String name) {
		if (name == null || name.isBlank() || name.length() > MAX_NAME) {
			throw CmException.invalid("a name of 1 to 200 characters is required");
		}
		return name;
	}

	public ProjectState createProject(String name, String description) {
		String id = newId();
		ProjectState state = new ProjectState(id, name(name), description, now(), newId());
		state.branches.put(state.defaultBranch,
				new ProjectState.Branch(state.defaultBranch, "main", null, state.created));
		return store.locked(id, () -> {
			store.save(state);
			return state;
		});
	}

	public List<ProjectState> projects() {
		return store.projectIds().stream().map(id -> store.locked(id, () -> store.state(id))).toList();
	}

	public ProjectState project(String id) {
		return store.locked(id, () -> store.state(id));
	}

	/** Changes what is given; a null leaves the property as it is. */
	public ProjectState updateProject(String id, String name, String description, String defaultBranch) {
		return store.locked(id, () -> {
			ProjectState state = store.state(id);
			if (name != null) state.name = name(name);
			if (description != null) state.description = description;
			if (defaultBranch != null) state.defaultBranch = branch(state, defaultBranch).id();
			store.save(state);
			return state;
		});
	}

	public void deleteProject(String id) {
		store.locked(id, () -> {
			store.state(id);
			store.delete(id);
			return null;
		});
	}

	public Commit commit(String project, String id) {
		return store.locked(project, () -> {
			if (!store.state(project).commits.contains(id)) throw CmException.notFound("commit");
			return store.commit(project, id);
		});
	}

	public List<Commit> commits(String project) {
		return store.locked(project,
				() -> store.state(project).commits.stream().map(id -> store.commit(project, id)).toList());
	}

	private static ProjectState.Branch branch(ProjectState state, String id) {
		ProjectState.Branch branch = state.branches.get(id == null ? state.defaultBranch : id);
		if (branch == null) throw CmException.notFound("branch");
		return branch;
	}

	private static void advance(ProjectState state, ProjectState.Branch branch, String head) {
		state.branches.put(branch.id(), new ProjectState.Branch(branch.id(), branch.name(), head, branch.created()));
	}

	private Commit add(ProjectState state, ProjectState.Branch branch, String description, String author,
			List<String> previous, List<SourceFile> files, Map<String, Object> attachments) {
		Commit commit = new Commit(newId(), now(), description, author, previous, files, attachments);
		// The commit is on disk before anything points to it.
		store.save(state.id, commit);
		state.commits.add(commit.id());
		advance(state, branch, commit.id());
		store.save(state);
		return commit;
	}

	public Commit commitFiles(String project, String branchId, String description, String author,
			List<SourceFile> files, Object attachments) {
		return commitFiles(project, branchId, description, author, files, attachments, false, null);
	}

	/** With {@code checkBase}, the commit is refused unless the branch head is still {@code base}. */
	public Commit commitFiles(String project, String branchId, String description, String author,
			List<SourceFile> files, Object attachments, boolean checkBase, Object base) {
		Map<String, Object> kept = Attachments.of(attachments);
		return store.locked(project, () -> {
			ProjectState state = store.state(project);
			ProjectState.Branch branch = branch(state, branchId);
			if (checkBase && !Objects.equals(base, branch.head())) {
				Map<String, Object> details = new LinkedHashMap<>();
				details.put("headCommitId", branch.head());
				throw new CmException(409, "STALE_BASE", "the branch has moved since the model was read", details);
			}
			List<String> previous = branch.head() == null ? List.of() : List.of(branch.head());
			return add(state, branch, description, author, previous, files, kept);
		});
	}

	public ProjectState.Branch createBranch(String project, String name, String head) {
		return store.locked(project, () -> {
			ProjectState state = store.state(project);
			requireUnused(state.branches.values().stream().map(ProjectState.Branch::name).toList(), name(name));
			if (head != null && !state.commits.contains(head)) throw CmException.notFound("commit");
			ProjectState.Branch branch = new ProjectState.Branch(newId(), name, head, now());
			state.branches.put(branch.id(), branch);
			store.save(state);
			return branch;
		});
	}

	private static void requireUnused(List<String> names, String name) {
		if (names.contains(name)) throw new CmException(409, "NAME_TAKEN", "the name is already used");
	}

	public void deleteBranch(String project, String id) {
		store.locked(project, () -> {
			ProjectState state = store.state(project);
			if (state.defaultBranch.equals(id)) {
				throw new CmException(409, "DEFAULT_BRANCH", "the default branch cannot be deleted");
			}
			if (state.branches.remove(id) == null) throw CmException.notFound("branch");
			store.save(state);
			return null;
		});
	}

	public ProjectState.Tag createTag(String project, String name, String commit) {
		return store.locked(project, () -> {
			ProjectState state = store.state(project);
			requireUnused(state.tags.values().stream().map(ProjectState.Tag::name).toList(), name(name));
			if (commit == null || !state.commits.contains(commit)) throw CmException.notFound("commit");
			ProjectState.Tag tag = new ProjectState.Tag(newId(), name, commit, now());
			state.tags.put(tag.id(), tag);
			store.save(state);
			return tag;
		});
	}

	public void deleteTag(String project, String id) {
		store.locked(project, () -> {
			ProjectState state = store.state(project);
			if (state.tags.remove(id) == null) throw CmException.notFound("tag");
			store.save(state);
			return null;
		});
	}

	public Map<String, Object> saveQuery(String project, Map<?, ?> query) {
		return store.locked(project, () -> {
			ProjectState state = store.state(project);
			Map<String, Object> stored = new LinkedHashMap<>();
			query.forEach((k, v) -> stored.put(String.valueOf(k), v));
			String id = newId();
			stored.put("@id", id);
			stored.put("@type", "Query");
			state.queries.put(id, stored);
			store.save(state);
			return stored;
		});
	}

	public void deleteQuery(String project, String id) {
		store.locked(project, () -> {
			ProjectState state = store.state(project);
			if (state.queries.remove(id) == null) throw CmException.notFound("query");
			store.save(state);
			return null;
		});
	}

	public MergeOutcome merge(String project, String sourceId, String targetId, String author,
			Function<List<SourceFile>, List<String>> errors) {
		return store.locked(project, () -> {
			ProjectState state = store.state(project);
			if (sourceId == null || targetId == null) throw CmException.invalid("both branches are required");
			ProjectState.Branch source = branch(state, sourceId);
			ProjectState.Branch target = branch(state, targetId);
			if (source.head() == null) throw CmException.invalid("the source branch has no commit");
			Commit theirs = store.commit(project, source.head());
			if (target.head() == null) {
				return new MergeOutcome(add(state, target, "merge " + source.name(), author, List.of(theirs.id()),
						theirs.files(), theirs.attachments()), List.of());
			}
			Commit ours = store.commit(project, target.head());
			Set<String> mine = ancestors(project, ours.id());
			if (mine.contains(theirs.id())) return new MergeOutcome(ours, List.of());
			Set<String> common = ancestors(project, theirs.id());
			common.retainAll(mine);
			// A commit always follows its ancestors, so the newest common one is a lowest one.
			String base = common.stream().max((a, b) -> state.commits.indexOf(a) - state.commits.indexOf(b))
					.orElse(null);
			Commit old = base == null ? null : store.commit(project, base);
			Merge.Result result = Merge.merge(old == null ? List.of() : old.files(), ours.files(), theirs.files(), errors);
			List<Merge.Conflict> conflicts = new ArrayList<>(result.conflicts());
			Map<String, Object> attachments = Attachments.merge(old == null ? null : old.attachments(),
					ours.attachments(), theirs.attachments(), conflicts);
			if (!conflicts.isEmpty()) return new MergeOutcome(null, conflicts);
			return new MergeOutcome(add(state, target, "merge " + source.name() + " into " + target.name(), author,
					List.of(ours.id(), theirs.id()), result.files(), attachments), List.of());
		});
	}

	private Set<String> ancestors(String project, String from) {
		Set<String> seen = new HashSet<>();
		Deque<String> pending = new ArrayDeque<>(List.of(from));
		while (!pending.isEmpty()) {
			String id = pending.pop();
			if (seen.add(id)) pending.addAll(new ArrayList<>(store.commit(project, id).previous()));
		}
		return seen;
	}
}
